import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { PlatformAuthContext } from "../platform/auth.js";
import { hasPermission } from "../platform/auth.js";
import { isCapabilityEnabled, saveCapabilityValues } from "../platform/capabilities.js";
import { PlatformError, badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { withProjectDocumentLock } from "../platform/project_document_mutation.js";
import { registerAction } from "../platform/publication/actions.js";
import type { AccessPolicy, JsonSchema, PublicationContext } from "../platform/publication/contracts.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import { registerDataProvider } from "../platform/publication/providers.js";
import { readBranchModule, saveBranchModule, type JsonObject } from "../platform/storage.js";
import { listAssigneeSchedulingSettings, saveAssigneeSchedulingSetting, type OverlapMode } from "../scheduling/occupancy.js";
import { normalizeAssignmentPolicy } from "../workforce/assignability.js";
import { normalizeCustomerSchedulingPolicy, normalizeSchedulingAvailabilitySettings, resourceAvailabilityRule } from "./availability.js";
import { appointmentConfigurationSchema, appointmentPresetSchema } from "./planning-contracts.js";
import { readAppointmentCatalog, saveAppointmentCatalog } from "./planning.js";
import { readConfirmationSettings, writeConfirmationSettings } from "./storage.js";

/**
 * Scheduling's settings (GP-786, docs/architecture/settings.md "Scheduling"): what the four pages behind the gear and in
 * Settings › Scheduling show, and the actions that save them. The pages and the assistant use the same ones.
 *
 * Everything but the messages is in the branch's `scheduling` module, which other parts of the platform keep things in
 * too. So no call here takes the whole module: each names only what it changes, and that is put on what is saved now,
 * under the catalog's lock. Two people changing different things both keep their change. `revision` is for a caller that
 * wants to be refused when anything changed since it read.
 */
const LOCK = "appointment_catalog";
// scheduling/occupancy.ts OVERLAP_MODES, spelled out: this file is loaded while that one is still loading.
const OVERLAPS = ["warn", "block", "allow"] as const satisfies readonly OverlapMode[];
const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const rows = (value: unknown): JsonObject[] => Array.isArray(value) ? value.map(obj) : [];
const text = (value: unknown) => String(value ?? "").trim();
const missing = (error: unknown) => { if (error instanceof PlatformError && error.statusCode === 404) return null; throw error; };
/** What some settings need turned on for the organization before they do anything (Settings › Apps). Setting one turns it on; one that is off reads as off. */
const NEEDS = { travel: "scheduling.travel_time", release: "scheduling.confirmation_release", portal: "scheduling.customer_rescheduling", replies: "scheduling.automated_rescheduling", agent: "scheduling.agent_availability" } as const;
type Need = keyof typeof NEEDS;
async function turnOn(orgId: string, needs: Need[]) {
  const off = (await Promise.all(needs.map(async (need) => (await isCapabilityEnabled(orgId, NEEDS[need])) ? null : NEEDS[need]))).filter(Boolean) as string[];
  if (off.length) await saveCapabilityValues(orgId, Object.fromEntries(off.map((key) => [key, true])));
}
const isOn = (orgId: string, need: Need) => isCapabilityEnabled(orgId, NEEDS[need]).catch(() => false);
async function rulesInEffect(orgId: string, scheduling: Scheduling) {
  const rules = bookingRules(scheduling);
  return { ...rules, travel: { ...rules.travel, enabled: rules.travel.enabled && await isOn(orgId, "travel") } };
}
async function reschedulingInEffect(orgId: string, scheduling: Scheduling, site: JsonObject | null) {
  const rules = reschedulingRules(scheduling, portalSays(site)), [portal, replies, agent] = await Promise.all([isOn(orgId, "portal"), isOn(orgId, "replies"), isOn(orgId, "agent")]);
  // With nowhere for a customer to do it, they cannot.
  const anywhere = (rules.portal && portal) || (rules.replies && replies) || (rules.agent_write && agent);
  return { ...rules, can_move: rules.can_move && anywhere, can_cancel: rules.can_cancel && rules.portal && portal, portal: rules.portal && portal, replies: rules.replies && replies, agent_read: rules.agent_read && agent, agent_write: rules.agent_write && agent };
}

const branchOf = (ctx: { branchId?: string }) => text(ctx.branchId) || "default";

// ── What a call may change ──────────────────────────────────────────────────
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a 24-hour time such as 09:00.");
const minutes = (max: number, min = 0) => z.number().int().min(min).max(max);
const days = z.array(z.number().int().min(0).max(6)).min(1, "Choose at least one day.").max(7);
const revision = z.number().int().nonnegative().optional();
const ids = z.array(z.string().trim().min(1).max(180)).max(200);
const ASSIGNABLE = ["organization_user", "resource_group", "organization_connection"] as const;
const policySchema = z.object({
  allow_unassigned: z.boolean().optional(),
  rules: z.array(z.object({ id: z.string().max(80).optional(), subject_types: z.array(z.enum(ASSIGNABLE)).min(1), subject_ids: ids.optional(), role_ids: ids.optional(), group_kind_ids: ids.optional(), assignment_tag_ids: ids.optional(), tag_match: z.enum(["all", "any"]).optional() }).passthrough()).max(20).optional()
}).strict();

export const rulesInputSchema = z.object({
  days: days.optional(), start: time.optional(), end: time.optional(),
  different_by_day: z.boolean().optional(),
  by_day: z.record(z.string().regex(/^[0-6]$/), z.object({ start: time.optional(), end: time.optional() }).strict()).optional(),
  limits_team: z.boolean().optional(),
  buffer_minutes: minutes(240).optional(), slot_minutes: minutes(240, 5).optional(),
  min_notice_minutes: minutes(43_200).optional(), horizon_days: z.number().int().min(1).max(365).optional(), daily_limit: z.number().int().min(0).max(50).optional(),
  hold_back_count: z.number().int().min(0).max(20).optional(), hold_back_percent: z.number().min(0).max(90).optional(),
  travel: z.object({ enabled: z.boolean(), average_speed_mph: z.number().min(5).max(80), multiplier: z.number().min(1).max(3), minimum_minutes: minutes(120), default_minutes: minutes(240), slack_minutes: minutes(360) }).partial().strict().optional(),
  overlap: z.enum(OVERLAPS).optional(),
  assignment: z.record(z.string().min(1).max(120), policySchema).optional(),
  revision
}).strict();

export const assigneeRuleInputSchema = z.object({
  assignee: z.object({ type: z.enum(ASSIGNABLE), id: z.string().trim().min(1).max(180) }).strict(),
  bookable: z.boolean().optional(), overlap: z.enum(["inherit", ...OVERLAPS]).optional(), buffer_minutes: minutes(240).optional(), travel_enabled: z.boolean().optional(),
  clear: z.boolean().optional()
}).strict();

const RESCHEDULE_WORDS = ["intro", "slot_prompt", "success", "requested", "approved", "declined", "no_slots"] as const;
const word = z.string().trim().max(1500);
export const reschedulingInputSchema = z.object({
  can_move: z.boolean().optional(), can_cancel: z.boolean().optional(),
  portal: z.boolean().optional(), replies: z.boolean().optional(), agent_read: z.boolean().optional(), agent_write: z.boolean().optional(),
  change_notice_minutes: minutes(43_200).optional(), max_changes: z.number().int().min(1).max(20).optional(), hold_minutes: minutes(30, 1).optional(),
  approval: z.enum(["automatic", "required"]).optional(), tell_customer: z.enum(["none", "sms", "email", "both"]).optional(),
  tell_team: z.boolean().optional(), review_todo: z.boolean().optional(), review_role_ids: ids.optional(),
  messages: z.object(Object.fromEntries(RESCHEDULE_WORDS.map((key) => [key, word.optional()])) as Record<typeof RESCHEDULE_WORDS[number], z.ZodOptional<typeof word>>).strict().optional(),
  revision
}).strict();

const configurationShape = (appointmentConfigurationSchema as unknown as z.ZodEffects<z.AnyZodObject>)._def.schema as z.AnyZodObject;
export const typeInputSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  copy_of: z.string().trim().min(1).max(120).optional(),
  label: z.string().trim().min(1).max(100).optional(),
  color: z.string().regex(/^#[0-9a-f]{6}$/i).nullable().optional(),
  icon: z.string().regex(/^fa-[a-z0-9-]{1,40}$/).nullable().optional(),
  // A part of the type's configuration: what is left out stays (never filled with a default here).
  configuration: z.object(Object.fromEntries(Object.entries(configurationShape.shape).map(([key, schema]) => [key, z.unknown().optional().describe(describeField(key, schema as z.ZodTypeAny))]))).strict().optional(),
  revision
}).strict();
export const typeOrderSchema = z.object({ ids: z.array(z.string().min(1).max(120)).min(1).max(200) }).strict();
export const typeArchiveSchema = z.object({ id: z.string().min(1).max(120), archived: z.boolean().default(true) }).strict();

const sendRule = z.object({ mode: z.enum(["morning_of", "time_of_day", "before_offset", "days_before"]), time_of_day: time, offset_minutes: minutes(43_200, 5), days_before: z.number().int().min(0).max(30), earliest_hour: z.number().int().min(0).max(23), latest_hour: z.number().int().min(0).max(23) }).partial().strict();
const channels = z.object({ email: z.boolean(), sms: z.boolean() }).partial().strict();
export const messagesInputSchema = z.object({
  enabled: z.boolean(), default_required: z.boolean(), channels, include_portal_link: z.boolean(),
  no_response_action: z.enum(["keep_reserved", "notify_staff", "release_to_unscheduled", "cancel"]), confirmation_deadline_minutes_before: minutes(43_200), response_window_hours: z.number().int().min(1).max(168),
  schedule: sendRule, reminder: z.object({ enabled: z.boolean(), channels, schedule: sendRule }).partial().strict(),
  messages: z.object({ sms_text: z.string().max(5000), email_subject: z.string().max(998), email_body: z.string().max(20_000), on_my_way_text: z.string().max(5000), reminder_sms_text: z.string().max(5000), reminder_email_subject: z.string().max(998), reminder_email_body: z.string().max(20_000) }).partial().strict(),
  visibility: z.object({ mode: z.enum(["everyone", "permission"]), role_ids: ids }).partial().strict(),
  revision: z.number().int().nonnegative()
}).partial().strict();

function describeField(key: string, schema: z.ZodTypeAny) {
  const said: Record<string, string> = {
    title: "What the visit is called on the calendar and in messages.", timing_mode: "timed (by the hour) or days (whole days).", duration_minutes: "How long the visit takes, 5 to 1440 minutes.",
    window_minutes: "The arrival window the customer is told, from the start, in minutes; at least duration_minutes. Equal to duration_minutes means an exact time.", duration_days: "Whole days, 1 to 31, when timing_mode is days.",
    slot_minutes: "Start times are offered every this many minutes, 5 to 240.", department_ids: "Departments it belongs to.", location: "{ mode: project | company_office | custom | none, address } — address only for custom.",
    requirements: "Who can take it: a list, all of which must be met. Each { subject_type: any | organization_user | resource_group, department_id?, mode: count | all | percent | specific, count?, percent?, subject_keys? (\"organization_user:<id>\", for specific) }. Empty: nobody is needed.",
    customer_texts: "{ confirm?, reminder, on_my_way }: which of the customer messages go out for this type. A type with no confirm follows the company; null goes back to that.", requires_project: "Whether it must be booked for a project.",
    visit_timing: "How the visit is timed: manual (the person presses I've arrived and Complete), location (their phone) or both.", delivery: "A material delivery, which nobody meets.", recurrence: "{ frequency, interval, occurrence_count } or null.", event_type_id: "sales_appointment makes its bookings advance sales work."
  };
  return said[key] || schema.description || key;
}

// ── Reading ─────────────────────────────────────────────────────────────────
type Scheduling = JsonObject;
const clock = (value: unknown, fallback: string) => time.safeParse(text(value)).success ? text(value) : fallback;

/** Two stored minutes, `fixed_buffer_minutes` and `slack_minutes`, were both added to every drive: here they are one. */
function travelRules({ fixed_buffer_minutes, slack_minutes, ...travel }: ReturnType<typeof normalizeSchedulingAvailabilitySettings>["travel"]) {
  return { ...travel, slack_minutes: slack_minutes + fixed_buffer_minutes };
}
export function bookingRules(scheduling: Scheduling) {
  const settings = normalizeSchedulingAvailabilitySettings(scheduling), availability = obj(scheduling.availability), type = obj(obj(scheduling.event_types).sales_appointment);
  const policy = settings.self_service.default_policy;
  const start = clock(availability.sales_appointment_start_time, "09:00"), end = clock(availability.sales_appointment_end_time, "17:00");
  const working = rows(availability.working_hours), of = (day: number) => working.find((row) => Array.isArray(row.days) && row.days.map(Number).includes(day));
  const by_day = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((day) => [String(day), { start: clock(of(day)?.start || of(day)?.start_time, start), end: clock(of(day)?.end || of(day)?.end_time, end) }])) as Record<string, { start: string; end: string }>;
  const open = working.length ? [0, 1, 2, 3, 4, 5, 6].filter((day) => of(day)) : [0, 1, 2, 3, 4, 5, 6];
  return {
    days: open, start, end, by_day,
    different_by_day: availability.use_day_specific_hours === true || open.some((day) => by_day[String(day)]!.start !== start || by_day[String(day)]!.end !== end),
    limits_team: settings.limits_team,
    buffer_minutes: Number(type.buffer_minutes ?? availability.sales_appointment_buffer_minutes ?? 0) || 0,
    slot_minutes: Number(type.slot_minutes || availability.sales_appointment_slot_minutes || 30) || 30,
    min_notice_minutes: policy.min_notice_minutes, horizon_days: policy.booking_horizon_days, daily_limit: settings.daily_limit,
    hold_back_count: settings.redundancy.reserve_count, hold_back_percent: settings.redundancy.reserve_percent,
    travel: travelRules(settings.travel),
    overlap: ((OVERLAPS as readonly string[]).includes(text(scheduling.assignee_overlap)) ? text(scheduling.assignee_overlap) : "warn") as OverlapMode,
    assignment: Object.fromEntries(Object.entries(obj(scheduling.event_types)).filter(([, value]) => obj(value).assignment_policy).map(([id, value]) => [id, normalizeAssignmentPolicy(obj(value).assignment_policy, { eventTypeId: id, allowUnassigned: obj(value).allow_unassigned })]))
  };
}

/** The portal's own switch for the same thing (Website › Portal): undefined until someone set it. */
async function portalSite(orgId: string) {
  const { listSites } = await import("../websites/storage.js");
  return (await listSites(orgId)).find((site) => text(site.site_kind) === "customer_portal" && text(site.status) !== "archived") || null;
}
const portalSays = (site: JsonObject | null) => { const said = obj(obj(obj(site?.settings).portal_defaults).scheduling); return said.enabled !== false && said.reschedule !== false; };

export function reschedulingRules(scheduling: Scheduling, inPortal = true) {
  const { self_service: self } = normalizeSchedulingAvailabilitySettings(scheduling), policy = self.default_policy, on = self.enabled && policy.enabled;
  const saved = obj(obj(obj(scheduling.self_service).default_policy).messages), defaults = normalizeCustomerSchedulingPolicy({}).messages;
  return {
    can_move: on && policy.actions.includes("reschedule"), can_cancel: on && policy.actions.includes("cancel"),
    portal: self.portal_enabled && inPortal, replies: self.deterministic_workflow, agent_read: self.agent_read_enabled, agent_write: self.agent_write_enabled,
    change_notice_minutes: policy.change_notice_minutes, max_changes: Math.max(1, policy.max_reschedules), hold_minutes: policy.hold_minutes,
    approval: policy.reschedule_approval, tell_customer: policy.reschedule_customer_notification, tell_team: policy.reschedule_staff_notification,
    review_todo: policy.reschedule_review_todo, review_role_ids: policy.reschedule_review_role_ids,
    messages: Object.fromEntries(RESCHEDULE_WORDS.map((key) => [key, text(saved[key])])) as Record<string, string>,
    /** What the portal and email say while a message is empty. A text is only ever the business's own words. */
    message_defaults: Object.fromEntries(RESCHEDULE_WORDS.map((key) => [key, text(defaults[key])])) as Record<string, string>
  };
}

/** The website forms that book each type. */
async function formsByType(orgId: string) {
  const { FORMS, listRecords } = await import("../forms/storage.js");
  const out: Record<string, { id: string; name: string }[]> = {};
  for (const form of await listRecords(orgId, FORMS)) {
    if (text(form.status) === "archived") continue;
    const used = new Set([obj(form.definition), obj(obj(form.published).definition)].flatMap((definition) => rows(definition.steps).flatMap((step) => rows(step.items))).filter((item) => item.kind === "appointment").map((item) => text(item.preset_id)).filter(Boolean));
    for (const id of used) (out[id] ||= []).push({ id: text(form.id), name: text(form.name || form.title) || "Form" });
  }
  return out;
}

async function assigneeRules(orgId: string, scheduling: Scheduling, names: Map<string, string>) {
  const settings = normalizeSchedulingAvailabilitySettings(scheduling), overlaps = await listAssigneeSchedulingSettings(orgId);
  const keys = new Set([...Object.keys(obj(scheduling.resource_availability)), ...overlaps.map((one) => `${one.assignee.type}:${one.assignee.id}`)]);
  return [...keys].map((key) => {
    const at = key.indexOf(":"), type = key.slice(0, at), id = key.slice(at + 1), rule = resourceAvailabilityRule(settings, { subject_type: type, id });
    return { key, type, id, name: names.get(key.toLowerCase()) || "", bookable: rule.enabled, buffer_minutes: rule.buffer_minutes, travel_enabled: rule.travel_enabled, overlap: overlaps.find((one) => `${one.assignee.type}:${one.assignee.id}` === key)?.overlap || "inherit" };
  }).filter((one) => !one.bookable || one.buffer_minutes > 0 || !one.travel_enabled || one.overlap !== "inherit").sort((a, b) => a.name.localeCompare(b.name));
}

export async function readSchedulingSettings(ctx: PlatformAuthContext) {
  const [bundle, module, forms, site] = await Promise.all([
    readAppointmentCatalog(ctx), readBranchModule(ctx.orgId, branchOf(ctx), "scheduling").catch(missing), formsByType(ctx.orgId), portalSite(ctx.orgId).catch(() => null)
  ]);
  const scheduling = obj(module?.data), names = new Map(bundle.resources.map((one) => [String(one.key).toLowerCase(), String(one.name)]));
  return {
    branch_id: branchOf(ctx), revision: bundle.revision, can_manage: bundle.can_manage,
    types: bundle.catalog.presets, archived: bundle.catalog.archived, departments: bundle.catalog.departments.map(({ id, label, color, icon, status }) => ({ id, label, color, icon: icon || "", status })),
    resources: bundle.resources.map((one) => ({ id: String(one.id), key: String(one.key), name: String(one.name), subject_type: String(one.subject_type), department_ids: one.department_ids })),
    company_office: text(bundle.company_office.address), forms, unstaffed: bundle.unstaffed.map((one) => one.id),
    rules: await rulesInEffect(ctx.orgId, scheduling), assignee_rules: await assigneeRules(ctx.orgId, scheduling, names), rescheduling: await reschedulingInEffect(ctx.orgId, scheduling, site)
  };
}

// ── Saving ──────────────────────────────────────────────────────────────────
function allowed(ctx: PlatformAuthContext) {
  if (!hasPermission(ctx, "manage_company_settings")) throw forbidden("scheduling_settings_denied", "Company settings permission is required to change scheduling.");
}
/** Changes the branch's scheduling settings as they are saved now; `change` gets them and returns them changed. */
async function changeScheduling(ctx: PlatformAuthContext, wanted: number | undefined, change: (scheduling: Scheduling) => Scheduling | Promise<Scheduling>) {
  allowed(ctx);
  return withProjectDocumentLock(ctx.orgId, LOCK, async () => {
    // Another part of the platform may save the module without this lock: then what it saved is read and the change made on it.
    for (let tries = 0; ; tries += 1) {
      const current = await readBranchModule(ctx.orgId, branchOf(ctx), "scheduling").catch(missing), at = Number(current?.revision || 0);
      if (wanted !== undefined && wanted !== at) throw conflict("scheduling_settings_stale", "These settings were changed by someone else. Reload them and try again.", { revision: at });
      try {
        const saved = await saveBranchModule(ctx.orgId, branchOf(ctx), "scheduling", { data: await change(obj(current?.data)), metadata: { ...obj(current?.metadata), kind: "branch_scheduling", source: "scheduling_settings" }, expected_revision: at }, { replace: true });
        return { scheduling: obj(saved.data), revision: Number(saved.revision || 0) };
      } catch (error) { if (tries >= 4 || !(error instanceof PlatformError) || error.statusCode !== 409) throw error; }
    }
  });
}
const withDefaults = (scheduling: Scheduling, patch: JsonObject) => ({ ...scheduling, self_service: { ...obj(scheduling.self_service), default_policy: { ...obj(obj(scheduling.self_service).default_policy), ...patch } } });

export async function saveBookingRules(ctx: PlatformAuthContext, input: unknown) {
  const { revision: wanted, ...patch } = rulesInputSchema.parse(input);
  const saved = await changeScheduling(ctx, wanted, (before) => {
    const now = bookingRules(before), next = { ...now, ...patch, by_day: Object.fromEntries(Object.entries(now.by_day).map(([day, hours]) => [day, { ...hours, ...patch.by_day?.[day] }])) };
    // Turned off, every day has the same hours again; turned on, each starts from them.
    const own = next.different_by_day, hours = (day: number) => own ? next.by_day[String(day)]! : { start: next.start, end: next.end };
    for (const day of next.days) if (hours(day).end <= hours(day).start) throw badRequest("booking_hours_order", "The end has to be after the start.");
    const open = [...new Set(next.days)].sort((a, b) => a - b), type = obj(obj(before.event_types).sales_appointment);
    const timing = { buffer_minutes: next.buffer_minutes, slot_minutes: next.slot_minutes };
    const hoursChanged = (["days", "start", "end", "by_day", "different_by_day"] as const).some((key) => patch[key] !== undefined);
    const event_types: JsonObject = { ...obj(before.event_types) };
    if (patch.buffer_minutes !== undefined || patch.slot_minutes !== undefined) event_types.sales_appointment = { id: "sales_appointment", status: "active", allow_unassigned: true, ...type, ...timing };
    for (const [id, policy] of Object.entries(patch.assignment || {})) {
      const kept = obj(event_types[id]), normalized = normalizeAssignmentPolicy({ ...(now.assignment[id] || {}), ...policy }, { eventTypeId: id, allowUnassigned: policy.allow_unassigned ?? kept.allow_unassigned });
      event_types[id] = { status: "active", ...kept, id, assignment_policy: normalized, allow_unassigned: normalized.allow_unassigned };
    }
    const changed: Scheduling = {
      ...before, event_types,
      availability: {
        ...obj(before.availability),
        ...(hoursChanged ? { sales_appointment_start_time: next.start, sales_appointment_end_time: next.end, use_day_specific_hours: own, working_hours: own ? open.map((day) => ({ days: [day], ...hours(day) })) : [{ days: open, start: next.start, end: next.end }] } : {}),
        sales_appointment_buffer_minutes: next.buffer_minutes, sales_appointment_slot_minutes: next.slot_minutes,
        apply_limits_to_internal_users: next.limits_team, daily_limit: next.daily_limit
      },
      travel: { ...obj(before.travel), ...now.travel, fixed_buffer_minutes: 0, ...patch.travel },
      redundancy: { ...obj(before.redundancy), reserve_count: next.hold_back_count, reserve_percent: next.hold_back_percent },
      assignee_overlap: next.overlap
    };
    // The change notice followed the booking notice until it was set by itself: it stays what it was.
    return patch.min_notice_minutes === undefined && patch.horizon_days === undefined ? changed
      : withDefaults(changed, { change_notice_minutes: normalizeSchedulingAvailabilitySettings(before).self_service.default_policy.change_notice_minutes, min_notice_minutes: next.min_notice_minutes, booking_horizon_days: next.horizon_days });
  });
  if (patch.travel?.enabled) await turnOn(ctx.orgId, ["travel"]);
  return { rules: await rulesInEffect(ctx.orgId, saved.scheduling), revision: saved.revision };
}

export async function saveAssigneeRule(ctx: PlatformAuthContext, input: unknown) {
  const { assignee, overlap, clear, ...patch } = assigneeRuleInputSchema.parse(input), key = `${assignee.type}:${assignee.id}`.toLowerCase();
  allowed(ctx);
  if (overlap || clear) await saveAssigneeSchedulingSetting(ctx.orgId, { assignee, overlap: clear ? "inherit" : overlap }, ctx);
  if (clear || Object.keys(patch).length) await changeScheduling(ctx, undefined, (before) => {
    const all = { ...obj(before.resource_availability) }, own = obj(all[key]);
    if (clear) delete all[key];
    else all[key] = { ...own, ...(patch.bookable === undefined ? {} : { enabled: patch.bookable }), ...(patch.buffer_minutes === undefined ? {} : { buffer_minutes: patch.buffer_minutes }), ...(patch.travel_enabled === undefined ? {} : { travel_enabled: patch.travel_enabled }) };
    return { ...before, resource_availability: all };
  });
  const { assignee_rules } = await readSchedulingSettings(ctx);
  return { rule: assignee_rules.find((one) => one.key.toLowerCase() === key) || null, assignee_rules };
}

export async function saveRescheduling(ctx: PlatformAuthContext, input: unknown) {
  const { revision: wanted, ...patch } = reschedulingInputSchema.parse(input);
  // Letting customers change visits gives them somewhere to do it: the portal, the only place they can cancel.
  if ((patch.can_move || patch.can_cancel) && patch.portal === undefined) {
    const now = (await readSchedulingSettings(ctx)).rescheduling;
    if (patch.can_cancel || !(patch.replies ?? now.replies) && !(patch.agent_write ?? now.agent_write)) patch.portal = true;
  }
  const saved = await changeScheduling(ctx, wanted, (before) => {
    const next = { ...reschedulingRules(before), ...patch }, self = obj(before.self_service), policy = obj(self.default_policy), on = next.can_move || next.can_cancel;
    return {
      ...before,
      self_service: {
        ...self, enabled: on, portal_enabled: patch.portal ?? normalizeSchedulingAvailabilitySettings(before).self_service.portal_enabled, deterministic_workflow: next.replies, agent_read_enabled: next.agent_read, agent_write_enabled: next.agent_write,
        default_policy: {
          ...policy, enabled: on, actions: [...(next.can_move ? ["reschedule"] : []), ...(next.can_cancel ? ["cancel"] : [])],
          change_notice_minutes: next.change_notice_minutes, max_reschedules: next.max_changes, hold_minutes: next.hold_minutes, reschedule_approval: next.approval,
          reschedule_customer_notification: next.tell_customer, reschedule_staff_notification: next.tell_team, reschedule_review_todo: next.review_todo, reschedule_review_role_ids: next.review_role_ids,
          messages: { ...obj(policy.messages), ...patch.messages }
        }
      }
    };
  });
  // The customer portal has a switch of its own for this; the two say the same thing.
  let site = await portalSite(ctx.orgId).catch(() => null);
  if (patch.portal !== undefined && site && portalSays(site) !== patch.portal) {
    const { patchSite } = await import("../websites/service.js");
    const defaults = obj(obj(site.settings).portal_defaults);
    site = await patchSite(ctx.orgId, text(site.id), { expected_revision: Number(site.revision || 0), settings: { portal_defaults: { ...defaults, scheduling: { ...obj(defaults.scheduling), enabled: patch.portal, reschedule: patch.portal } } } }, ctx) as JsonObject;
  }
  const needs: Need[] = [];
  if (patch.portal) needs.push("portal");
  if (patch.replies) needs.push("replies");
  if (patch.agent_read || patch.agent_write) needs.push("agent");
  await turnOn(ctx.orgId, needs);
  return { rescheduling: await reschedulingInEffect(ctx.orgId, saved.scheduling, site), revision: saved.revision };
}

/** Changes the types as they are saved now, through the catalog's own writer; again when somebody saved in between. */
async function changeTypes<T>(ctx: PlatformAuthContext, wanted: number | undefined, change: (catalog: { presets: Preset[]; archived: Preset[] }) => T) {
  allowed(ctx);
  for (let tries = 0; ; tries += 1) {
    const bundle = await readAppointmentCatalog(ctx);
    if (wanted !== undefined && wanted !== bundle.revision) throw conflict("scheduling_settings_stale", "These settings were changed by someone else. Reload them and try again.", { revision: bundle.revision });
    const catalog = { ...bundle.catalog, presets: [...bundle.catalog.presets], archived: [...(bundle.catalog.archived || [])] }, result = change(catalog);
    try { const saved = await saveAppointmentCatalog(ctx, { catalog, revision: bundle.revision }); return { result, types: saved.catalog.presets, archived: saved.catalog.archived, revision: saved.revision }; }
    catch (error) { if (tries >= 4 || !(error instanceof PlatformError) || !["stale_catalog", "revision_conflict"].includes(error.code)) throw error; }
  }
}
type Preset = z.infer<typeof appointmentPresetSchema>;
const merged = (base: JsonObject, patch: JsonObject): JsonObject => Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(patch)])].map((key) => {
  const next = patch[key];
  if (next === undefined) return [key, base[key]];
  return [key, next && typeof next === "object" && !Array.isArray(next) && base[key] && typeof base[key] === "object" && !Array.isArray(base[key]) ? merged(obj(base[key]), next as JsonObject) : next];
}));
const slug = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "type";

export async function saveAppointmentType(ctx: PlatformAuthContext, input: unknown) {
  const { revision: wanted, id, copy_of, configuration = {}, ...look } = typeInputSchema.parse(input);
  if (id && copy_of) throw badRequest("appointment_type_copy", "Give an id to change a type, or copy_of to make a new one from it.");
  const saved = await changeTypes(ctx, wanted, (catalog) => {
    const from = id || copy_of, all = [...catalog.presets, ...catalog.archived], base = from ? all.find((one) => one.id === from) : null;
    if (from && !base) throw notFound("appointment_type_not_found", "That appointment type no longer exists.");
    const label = look.label || (copy_of ? `${base!.label} copy`.slice(0, 100) : base?.label);
    if (!label) throw badRequest("appointment_type_name", "Give the appointment type a name.");
    let next = id || slug(label);
    if (!id) for (let n = 2; all.some((one) => one.id === next); n += 1) next = `${slug(label)}-${n}`;
    const before = obj(base?.configuration), change = configuration as JsonObject;
    // A type is called on the calendar what it is called here, unless it was given a title of its own.
    const titled = change.title !== undefined ? change.title : !base || text(before.title) === base.label ? label : before.title;
    const settled = merged(before, { ...change, title: titled });
    // null takes an optional choice back; `recurrence` keeps its null, which is how a visit does not repeat.
    for (const key of ["event_type_id", "requires_project", "visit_timing", "customer_texts"]) if (settled[key] === null) delete settled[key];
    // A type gets every message it does not leave out.
    if (settled.customer_texts) { settled.customer_texts = { reminder: true, on_my_way: true, ...obj(settled.customer_texts) }; if (obj(settled.customer_texts).confirm === null) delete obj(settled.customer_texts).confirm; }
    // A longer visit takes its arrival window with it; an exact time stays exact.
    if (change.duration_minutes !== undefined && change.window_minutes === undefined) settled.window_minutes = Number(before.window_minutes ?? 0) <= Number(before.duration_minutes ?? 0) ? change.duration_minutes : Math.max(Number(settled.window_minutes), Number(change.duration_minutes));
    const type = appointmentPresetSchema.parse({ id: next, label, ...paint("color", look.color, base?.color), ...paint("icon", look.icon, base?.icon), configuration: settled });
    const put = (list: Preset[]) => { const at = list.findIndex((one) => one.id === next); if (at >= 0) list[at] = type; return at >= 0; };
    if (!put(catalog.presets) && !put(catalog.archived)) { const at = copy_of ? catalog.presets.findIndex((one) => one.id === copy_of) : -1; catalog.presets.splice(at < 0 ? catalog.presets.length : at + 1, 0, type); }
    return type;
  });
  // A booking that names no type takes its length from the event type: the first sales type says how long one is.
  const length = obj(configuration).duration_minutes, sales = saved.types.find((one) => one.configuration.event_type_id === "sales_appointment");
  if (length !== undefined && sales?.id === saved.result.id) await changeScheduling(ctx, undefined, (before) => ({ ...before, availability: { ...obj(before.availability), sales_appointment_duration_minutes: length }, event_types: { ...obj(before.event_types), sales_appointment: { id: "sales_appointment", status: "active", allow_unassigned: true, ...obj(obj(before.event_types).sales_appointment), duration_minutes: length } } }));
  return { type: [...saved.types, ...saved.archived].find((one) => one.id === saved.result.id)!, types: saved.types, archived: saved.archived };
}
const paint = (key: "color" | "icon", next: string | null | undefined, was: string | undefined) => { const value = next === null ? undefined : next ?? was; return value ? { [key]: value } : {}; };

export async function orderAppointmentTypes(ctx: PlatformAuthContext, input: unknown) {
  const { ids: order } = typeOrderSchema.parse(input);
  const saved = await changeTypes(ctx, undefined, (catalog) => { const at = (id: string) => { const place = order.indexOf(id); return place < 0 ? order.length : place; }; catalog.presets.sort((a, b) => at(a.id) - at(b.id)); });
  return { types: saved.types, archived: saved.archived };
}

/** Puts a type away or brings it back. What is booked with it stays: a booking keeps its own copy of its type. */
export async function archiveAppointmentType(ctx: PlatformAuthContext, input: unknown) {
  const { id, archived } = typeArchiveSchema.parse(input);
  const forms = archived ? (await formsByType(ctx.orgId))[id] : undefined;
  if (forms?.length) throw badRequest("appointment_type_on_form", `${forms.map((form) => form.name).join(", ")} still books this type. Choose another there first.`, { forms });
  const saved = await changeTypes(ctx, undefined, (catalog) => {
    const [from, to] = archived ? [catalog.presets, catalog.archived] : [catalog.archived, catalog.presets], at = from.findIndex((one) => one.id === id);
    if (at < 0) { if (to.some((one) => one.id === id)) return; throw notFound("appointment_type_not_found", "That appointment type no longer exists."); }
    if (archived && catalog.presets.length < 2) throw badRequest("appointment_type_last", "Keep at least one appointment type.");
    to.push(...from.splice(at, 1));
  });
  return { types: saved.types, archived: saved.archived };
}

export async function saveCustomerMessages(ctx: PlatformAuthContext, input: unknown) {
  allowed(ctx);
  const { revision: wanted, ...patch } = messagesInputSchema.parse(input);
  // A time someone chose is when it goes out: the hours a message may go out in make room for it.
  const now = (await readConfirmationSettings(ctx.orgId, branchOf(ctx))).settings;
  const room = <T extends z.infer<typeof sendRule>>(rule: T | undefined, saved: JsonObject): T | undefined => {
    if (!rule?.time_of_day) return rule;
    const hour = Number(rule.time_of_day.slice(0, 2));
    return { ...rule, earliest_hour: Math.min(hour, rule.earliest_hour ?? Number(saved.earliest_hour ?? 8)), latest_hour: Math.max(hour, rule.latest_hour ?? Number(saved.latest_hour ?? 20)) };
  };
  if (patch.schedule) patch.schedule = room(patch.schedule, obj(now.schedule));
  if (patch.reminder?.schedule) patch.reminder = { ...patch.reminder, schedule: room(patch.reminder.schedule, obj(obj(now.reminder).schedule)) };
  if (patch.no_response_action === "release_to_unscheduled" || patch.no_response_action === "cancel") await turnOn(ctx.orgId, ["release"]);
  const saved = await writeConfirmationSettings(ctx.orgId, branchOf(ctx), { ...patch, source: "scheduling_settings", ...(wanted === undefined ? {} : { expected_revision: wanted }) });
  if (patch.reminder?.enabled !== undefined || patch.reminder?.schedule) await (await import("./service.js")).replanReminders(ctx.orgId, branchOf(ctx));
  return saved;
}

// ── Publication ─────────────────────────────────────────────────────────────
const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none", target: "jsonSchema7" }) as JsonSchema;
/** What is published is plain JSON: an optional choice nobody made is left out, not undefined. */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const loose: JsonSchema = { type: "object", additionalProperties: true };
const person = (ctx: PublicationContext) => { if (!ctx.auth) throw forbidden("scheduling_settings_person", "Scheduling's settings are read and changed by a person."); return ctx.auth; };
let registered = false;
export function registerSchedulingSettingsPublication() {
  if (registered) return;
  registered = true;
  const access: AccessPolicy = { scopes: ["organization"], permissions: ["manage_company_settings|manage_schedule|view_projects"], systemKinds: ["work", "module", "agent"] };
  registerDataProvider({ id: "scheduling-settings", version: "1", apps: ["scheduling"], exports: {
    current: { description: "Settings › Scheduling as it is now, for the person's branch: the appointment `types` in their order (and `archived` ones), who can be chosen for them (`resources`, `departments`), the website `forms` that book each type, the booking `rules` (hours, time between visits, notice, how far ahead, daily limit, times held back, travel, double booking and, by event type, who can be assigned), the people and groups with rules of their own (`assignee_rules`), and `rescheduling` (whether customers can move or cancel, until when and what happens then). Change them with scheduling.types.save, scheduling.rules.save, scheduling.assignee-rules.save and scheduling.rescheduling.save.",
      schema: loose, schemaVersion: "1", access,
      read: async (ctx) => { const value = plain(await readSchedulingSettings(person(ctx))); return { value, revision: String(value.revision) }; } },
    messages: { description: "The messages customers get around a visit, for the person's branch: the request to confirm (`enabled`, `channels`, `schedule`, `no_response_action`), the `reminder` before it, the text when someone is on the way, and their words (`messages`; an empty text is not sent). Change them with scheduling.messages.save.",
      schema: loose, schemaVersion: "1", access,
      read: async (ctx) => { const auth = person(ctx), found = await readConfirmationSettings(auth.orgId, branchOf(auth)); return { value: plain({ ...found.settings, revision: found.revision }), revision: String(found.revision) }; } }
  } });
  const policy = { scopes: ["organization" as const], permissions: ["manage_company_settings"], capabilities: ["platform.scheduling"] };
  const publish = (id: string, description: string, schema: z.ZodTypeAny, run: (auth: PlatformAuthContext, input: unknown) => Promise<unknown>) => registerAction({
    id, version: "1", domain: "scheduling", implementation: backendImplementationDigest(), description, inputSchema: json(schema) as Record<string, unknown>, outputSchema: { type: "object" },
    effect: "write", idempotency: "required", executionKinds: ["api", "agent", "module"], policy, validateInput: (value) => { schema.parse(value); }, execute: async (ctx, _target, value) => plain(await run(person(ctx), value))
  });
  publish("scheduling.types.save", "Add or change one appointment type. To change one give its `id` and only what changes; to add one give a `label` (and `copy_of` to start from another). `color` is #rrggbb and `icon` a Font Awesome name such as fa-house; null goes back to its department's. `configuration` takes the parts to change: how long it is, its arrival window, who can take it, where it happens and which customer messages it gets. Read scheduling-settings.current for the types and who can be chosen.", typeInputSchema, saveAppointmentType);
  publish("scheduling.types.order", "Put the appointment types in the order people choose them from: `ids`, first to last.", typeOrderSchema, orderAppointmentTypes);
  publish("scheduling.types.archive", "Put an appointment type away so it is no longer offered, or bring it back with `archived` false. Visits already booked with it stay. Refused while a website form books it.", typeArchiveSchema, archiveAppointmentType);
  publish("scheduling.rules.save", "Change when visits can be booked. Give only what changes: `days` (0 Sunday to 6 Saturday) and the hours visits fit in (`start`, `end`, 24-hour, or `by_day` with `different_by_day`), `buffer_minutes` between visits (0 is none), `slot_minutes` between start times, `min_notice_minutes` before a visit, `horizon_days` ahead, `daily_limit` a person or crew takes a day (0 is no limit), openings kept back from customers (`hold_back_count`, `hold_back_percent`), `travel`, and what a double booking does (`overlap`: warn, block or allow). Notice, how far ahead and the daily limit bind customers, and the team too when `limits_team` is on. `assignment` says who can be assigned, by event type.", rulesInputSchema, saveBookingRules);
  publish("scheduling.assignee-rules.save", "Give one person, crew or outside company booking rules of its own: `overlap` (warn, block, allow, or inherit for the company's), extra `buffer_minutes` around its visits, whether travel time counts for it (`travel_enabled`), and `bookable` false to never offer it. `clear` takes its own rules away.", assigneeRuleInputSchema, saveAssigneeRule);
  publish("scheduling.rescheduling.save", "Change what customers can do with a visit they have. Give only what changes: `can_move` and `can_cancel`, where (`portal`, `replies` to texts and emails, `agent_read` and `agent_write` for AI agents), until when (`change_notice_minutes` before the visit), how many times (`max_changes`), and what happens then: `approval` automatic or required, `tell_customer` of the decision by none, sms, email or both, `tell_team`, `review_todo`, `review_role_ids`. `messages` are the business's own words; empty uses FirstMate's in the portal and email, and sends no text.", reschedulingInputSchema, saveRescheduling);
  publish("scheduling.messages.save", "Change the messages customers get around a visit. Give only what changes. Confirmation: `enabled`, `default_required` (ask for every visit), `channels`, `schedule` (when), `no_response_action`, `confirmation_deadline_minutes_before`, `response_window_hours`, `include_portal_link`. `reminder`: its own `enabled`, `channels` and `schedule`. `messages`: the words, with {{customer_first_name}}, {{company_name}}, {{appointment_summary}} and, for a reminder, {{appointment_time}} and {{technician_name}}; the on-the-way text uses {{customer.name}}, {{technician.name}}, {{arrival.eta}}. A text left empty is not sent: never write one for the business without its yes.", messagesInputSchema, saveCustomerMessages);
}
