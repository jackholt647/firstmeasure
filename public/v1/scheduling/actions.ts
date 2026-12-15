import { randomBytes } from "node:crypto";
// Every capability the platform declares, including the ones modules register as a side effect (comms, chat, assistant):
// the sweep runs on the platform worker, which never loads those modules' routes, so without these a check of
// comms.sms or comms.email there reads an unknown key as off and every text or email is skipped.
import "../platform/capability_defs.js";
import "../assistant/capabilities.js";
import "../comms/capabilities.js";
import "../chat/capabilities.js";
import { z } from "zod";
import { backgroundAuthContext, can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { PlatformError, badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { deleteDocument, readDocument, type JsonObject } from "../platform/storage.js";
import { resolveOrganizationTimezone, safeTimezone } from "../platform/timezone.js";
import { libraryEntries } from "../config-library/library.js";
import { SCHEDULE_LAYER, type ScheduleLayer, type ScheduleLayerType } from "../config-library/kinds/schedule_layer.js";
import { collectionPermission, crmViewStore, readView, type CrmView } from "../crm/views.js";
import { bodyOf, isShared, schedulable, viewSubjects, type Runner, type Subject } from "../crm/scheduled-actions.js";

/**
 * Action events (docs/architecture/schedule-events.md, "Action events and layers"). A scheduled action is an ordinary
 * schedule event, on a project when it is about one lead and in `calendar_events` otherwise, whose type belongs to a
 * schedule layer (config library kind `schedule_layer`). The event says when; what runs is the `schedule_actions` row
 * its `action_ref.id` names (the list action, its input, its audience and who planned it), so editing the event in any
 * calendar can move or cancel the run but never change what is sent, or as whom. A repeating one is a recurrence
 * series whose occurrences carry the same `action_ref`.
 *
 * The platform worker runs each due action event once (a claim per event id), as its creator with that person's access
 * as it is then, through the list action's unattended path (crm/scheduled-actions.ts), and records the run on the event.
 */

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const parse = (value: unknown, fallback: unknown) => { try { return JSON.parse(text(value)) ?? fallback; } catch { return fallback; } };
const nowIso = () => new Date().toISOString();
const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url").replace(/[^a-zA-Z0-9]/g, "x")}`;

/** A run more than this late is skipped, not sent: a Merry Christmas text does not go out on January 3. */
export const LATE_LIMIT_MS = 24 * 3_600_000;
/** How long a claimed run is held before another worker may take it again (a crash mid-run); runs are idempotent. */
const LEASE_MS = 30 * 60_000;
/** How far ahead a repeating action's occurrences are kept on the schedule. */
const HORIZON_DAYS = 400;
const MAX_ACTIVE_PER_ORG = 500;

// ---- Layers (data) ------------------------------------------------------------------------------------------------

export type Layer = ScheduleLayer & { id: string; department_ids: string[] };

/** Every layer, in order, with the organization's department limit (empty: everyone who can see the schedule). */
export async function scheduleLayers(orgId: string): Promise<Layer[]> {
  const settings = new Map((await crmViewStore().prepare("SELECT layer_id, department_ids_json FROM schedule_layer_settings WHERE organization_id=?").all(orgId))
    .map((row) => [text(row.layer_id), (parse(row.department_ids_json, []) as unknown[]).map(text).filter(Boolean)]));
  return libraryEntries<ScheduleLayer>(SCHEDULE_LAYER)
    .map((entry) => ({ ...entry.data, id: entry.id, types: [...entry.data.types].sort((a, b) => a.order - b.order), department_ids: settings.get(entry.id) || [] }))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

function typeIn(layers: Layer[], typeId: string) {
  for (const layer of layers) for (const type of layer.types) if (type.id === typeId) return { layer, type };
  return null;
}

/** Which departments see a layer. Needs managing company settings; a department must be an active one of this organization. */
export async function saveLayerDepartments(ctx: PlatformAuthContext, layerId: string, value: unknown) {
  if (!hasPermission(ctx, "manage_company_settings")) throw forbidden("schedule_layer_denied", "Only someone who manages company settings can change who sees a layer.");
  const body = bodyOf(z.object({ department_ids: z.array(z.string().trim().min(1).max(120)).max(50) }).strict(), value);
  const layer = (await scheduleLayers(ctx.orgId)).find((entry) => entry.id === layerId);
  if (!layer) throw notFound("schedule_layer_not_found", "That layer does not exist.");
  const known = new Set((ctx.organizationStructure?.catalog.departments || []).filter((department) => department.status !== "archived").map((department) => department.id));
  const ids = [...new Set(body.department_ids)];
  if (ctx.organizationStructure && ids.some((id) => !known.has(id))) throw badRequest("unknown_department", "Choose active departments of this organization.");
  await crmViewStore().prepare(`INSERT INTO schedule_layer_settings (organization_id, layer_id, department_ids_json, updated_by, updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT (organization_id, layer_id) DO UPDATE SET department_ids_json=excluded.department_ids_json, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
    .run(ctx.orgId, layer.id, JSON.stringify(ids), ctx.userId, nowIso());
  return { ...layer, department_ids: ids };
}

// ---- Shape --------------------------------------------------------------------------------------------------------

const audienceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("view"), view_id: z.string().trim().min(1).max(160) }).strict(),
  z.object({ kind: z.literal("project"), project_id: z.string().trim().min(1).max(160) }).strict(),
  z.object({ kind: z.literal("none") }).strict(),
  /**
   * A blast already prepared by the comms writers (comms/blast.ts): its recipients and message are fixed in the draft,
   * which waits unlaunched; at the event's time the sweep starts it, and deleting the event abandons it.
   */
  z.object({ kind: z.literal("broadcast"), channel: z.enum(["sms", "email"]), run_id: z.string().trim().min(1).max(200) }).strict()
]);
export type Audience = z.infer<typeof audienceSchema>;

/** The prepared blast writers (comms/blast.ts), loaded when needed; tests replace them. */
type BlastWriters = {
  launchPreparedBlast(ctx: PlatformAuthContext, channel: "sms" | "email", runId: string, options: { idempotencyKey: string }): Promise<{ status: string; started: boolean }>;
  abandonPreparedBlast(ctx: PlatformAuthContext, channel: "sms" | "email", runId: string): Promise<{ abandoned: boolean; status: string }>;
};
const loadBlastWriters = () => import("../comms/blast.js") as unknown as Promise<BlastWriters>;
let blastWriters: () => Promise<BlastWriters> = loadBlastWriters;
export function setBlastWritersForTests(writers: BlastWriters | null) {
  blastWriters = writers ? async () => writers : loadBlastWriters;
}
const BROADCAST_CHANNEL: Record<string, "sms" | "email"> = { text: "sms", email: "email" };
const repeatSchema = z.object({
  frequency: z.enum(["daily", "weekly", "monthly", "yearly"]),
  interval: z.number().int().min(1).max(52).default(1),
  /** The last day it may run (YYYY-MM-DD, in the action's zone), or "" for no end. */
  until: z.string().regex(/^(|\d{4}-\d{2}-\d{2})$/).default("")
}).strict();
export type Repeat = z.infer<typeof repeatSchema>;

const createSchema = z.object({
  type_id: z.string().trim().min(1).max(60),
  input: z.record(z.unknown()).default({}),
  audience: audienceSchema,
  label: z.string().trim().min(1).max(160),
  start_at: z.string().datetime({ offset: true }),
  repeat: repeatSchema.nullable().default(null),
  time_zone: z.string().trim().max(80).default(""),
  title: z.string().trim().max(300).default(""),
  description: z.string().trim().max(4000).default("")
}).strict();
const patchSchema = z.object({
  expected_revision: z.number().int().positive(),
  input: z.record(z.unknown()).optional(),
  audience: audienceSchema.optional(),
  label: z.string().trim().min(1).max(160).optional(),
  /** Moves it: a one-off's event, or with `event_id` one occurrence of a repeating one, or without it the whole series. */
  start_at: z.string().datetime({ offset: true }).optional(),
  event_id: z.string().trim().max(200).optional(),
  repeat: repeatSchema.nullable().optional(),
  enabled: z.boolean().optional(),
  title: z.string().trim().max(300).optional(),
  description: z.string().trim().max(4000).optional()
}).strict();

export type ActionRun = { at: string; for: string; status: "done" | "skipped" | "failed"; done: number; failed: number; skipped: number; reason: string; reasons: Record<string, number>; ref: string };
export type ScheduleAction = {
  id: string; layer_id: string; type_id: string; action_id: string; input: JsonObject; audience: Audience; label: string;
  project_id: string; event_id: string; series_id: string; repeat: Repeat | null; time_zone: string; enabled: boolean; status: string;
  created_by: string; revision: number; title: string; description: string; created_at: string; updated_at: string;
};

function fromRow(row: JsonObject): ScheduleAction {
  return {
    id: text(row.id), layer_id: text(row.layer_id), type_id: text(row.type_id), action_id: text(row.action_id), input: object(parse(row.input_json, {})),
    audience: (parse(row.audience_json, { kind: "none" }) as Audience), label: text(row.label), project_id: text(row.project_id), event_id: text(row.event_id),
    series_id: text(row.series_id), repeat: (parse(row.repeat_json, null) as Repeat | null) || null, time_zone: text(row.time_zone), enabled: Number(row.enabled) === 1,
    status: text(row.status), created_by: text(row.created_by), revision: Number(row.revision || 1), title: text(row.title), description: text(row.description),
    created_at: text(row.created_at), updated_at: text(row.updated_at)
  };
}

export async function readScheduleAction(orgId: string, actionId: string) {
  const row = await crmViewStore().prepare("SELECT * FROM schedule_actions WHERE organization_id=? AND id=? AND status='active'").get(orgId, text(actionId));
  return row ? fromRow(row) : null;
}
async function activeActions(orgId: string) {
  return (await crmViewStore().prepare("SELECT * FROM schedule_actions WHERE organization_id=? AND status='active' ORDER BY created_at LIMIT ?").all(orgId, MAX_ACTIVE_PER_ORG)).map(fromRow);
}

// ---- Who may ------------------------------------------------------------------------------------------------------

/**
 * Planning one needs what running it by hand needs, plus: for the rows of a shared view, managing company settings;
 * for one lead, managing that project. Returns the parsed input and the view, if any.
 */
async function assertMayPlan(ctx: PlatformAuthContext, type: ScheduleLayerType, audience: Audience, input: JsonObject) {
  if (!type.audiences.includes(audience.kind)) throw badRequest("schedule_action_audience", `${type.title} cannot reach ${audience.kind === "none" ? "nobody" : audience.kind === "view" ? "a view" : audience.kind === "broadcast" ? "a prepared blast" : "one lead"}.`);
  if (audience.kind === "broadcast") {
    // The draft holds the message and recipients, checked by its writer when it was prepared and again when it starts
    // (the writer's own start checks the sender's permission, the feature and the line, as this person, at that time).
    if (BROADCAST_CHANNEL[type.action] !== audience.channel) throw badRequest("schedule_action_audience", `${type.title} cannot start a ${audience.channel === "sms" ? "text" : "email"} blast.`);
    if (Object.keys(input || {}).length) throw badRequest("schedule_action_input_invalid", "A prepared blast carries its own message.");
    return { input: {} as JsonObject, view: null };
  }
  let view: CrmView | null = null;
  if (audience.kind === "view") {
    if (!await can(ctx, "crm.views").catch(() => false)) throw forbidden("schedule_action_crm_disabled", "The CRM is not available.");
    view = await readView(ctx, audience.view_id);
    if (!hasPermission(ctx, collectionPermission(view.collection))) throw forbidden("crm_collection_denied", "You cannot see that collection.");
    if (isShared(view) && !hasPermission(ctx, "manage_company_settings")) throw forbidden("schedule_action_shared_denied", "Only someone who manages company settings can schedule an action on a shared view.");
  }
  if (audience.kind === "project") {
    const { readProjectForAccess } = await import("../projects/access.js");
    await readProjectForAccess(ctx, audience.project_id, "manage_projects");
  }
  const runner = await schedulable(ctx, type.action);
  const parsed = runner.input.safeParse(input);
  if (!parsed.success) throw badRequest("schedule_action_input_invalid", parsed.error.issues[0]?.message || "Check what this action needs.", { issues: parsed.error.issues });
  await runner.check(ctx, parsed.data);
  return { input: parsed.data, view };
}
/** Changing or removing one: whoever it runs as, or someone who manages company settings. */
function assertMayChange(ctx: PlatformAuthContext, item: ScheduleAction) {
  if (item.created_by !== ctx.userId && !hasPermission(ctx, "manage_company_settings")) throw forbidden("schedule_action_change_denied", "Only the person who scheduled this, or someone who manages company settings, can change it.");
}

// ---- Events -------------------------------------------------------------------------------------------------------

/** The event fields an action event carries beside its time; the same for a one-off and a series template. */
function eventFields(item: ScheduleAction, type: ScheduleLayerType, layer: Layer, branchId: string): JsonObject {
  return {
    title: item.label, title_is_custom: true, kind: "scheduled_action",
    event_type_default_id: type.id, type_id: type.id, event_type_id: type.id, schedule_layer: layer.id,
    color: type.color, all_day: false, schedule_granularity: "time", duration_minutes: type.duration_minutes,
    department_ids: layer.department_ids, branch_id: branchId,
    action_ref: { id: item.id, action: type.action, paused: !item.enabled },
    notes: item.description, created_by_user_id: item.created_by, customer_visible: false,
    ...(item.project_id ? { project_id: item.project_id } : {})
  };
}
const endOf = (start: string, minutes: number) => new Date(Date.parse(start) + minutes * 60_000).toISOString();

async function writeEvent(ctx: PlatformAuthContext, item: ScheduleAction, eventId: string, fields: JsonObject) {
  const api = await import("../platform/api.js");
  if (item.project_id) {
    const { withChangeSource } = await import("../history/source.js");
    const project = object((await readDocument(ctx.orgId, "projects", item.project_id)).data);
    const current = (Array.isArray(project.events) ? project.events : []).map(object).find((event) => text(event.id) === eventId) || {};
    await withChangeSource({ kind: "person", user_id: ctx.userId, tool: "schedule_actions" } as never, () =>
      api.saveProjectScheduleEvent(ctx.orgId, item.project_id, ctx, { branch_id: text(fields.branch_id) || "default", event: { ...current, ...fields, id: eventId } }));
    return;
  }
  const existing = await readDocument(ctx.orgId, "calendar_events", eventId).catch(() => null);
  await api.saveCalendarEventDocument(ctx.orgId, eventId, { data: { ...object(existing?.data), ...fields, id: eventId }, metadata: { kind: "calendar_event", schedule_action_id: item.id } }, true);
}

async function removeEvent(ctx: PlatformAuthContext, item: ScheduleAction, eventId: string) {
  if (item.project_id) {
    const project = object((await readDocument(ctx.orgId, "projects", item.project_id).catch(() => ({ data: {} }))).data);
    const current = (Array.isArray(project.events) ? project.events : []).map(object).find((event) => text(event.id) === eventId);
    if (current) await writeEvent(ctx, item, eventId, { status: "cancelled" });
    return;
  }
  await deleteDocument(ctx.orgId, "calendar_events", eventId).catch(() => null);
}

function recurrenceOf(repeat: Repeat, zone: string) {
  return { frequency: repeat.frequency, interval: repeat.interval, end_at: repeat.until ? endOfLocalDay(repeat.until, zone) : "", occurrence_count: null };
}
function endOfLocalDay(day: string, zone: string) {
  // The last instant of that day in the zone: noon UTC that day, moved to 23:59 local, is close enough for an end bound.
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(year, month - 1, date, 23, 59);
  const offset = new Date(new Date(guess).toLocaleString("en-US", { timeZone: zone })).getTime() - new Date(new Date(guess).toLocaleString("en-US", { timeZone: "UTC" })).getTime();
  return new Date(guess - offset).toISOString();
}

async function placeSeries(ctx: PlatformAuthContext, item: ScheduleAction, fields: JsonObject, startAt: string) {
  const recurrence = await import("../platform/recurrence.js");
  const created = await recurrence.createRecurrenceSeries(ctx.orgId, {
    title: item.label, project_id: item.project_id, branch_id: text(fields.branch_id) || "default", start_at: startAt, timezone: item.time_zone,
    recurrence: recurrenceOf(item.repeat!, item.time_zone), event_template: { ...fields, start_at: startAt }
  }, ctx.userId);
  await recurrence.materializeRecurrenceSeries(ctx.orgId, created.series, { horizonDays: HORIZON_DAYS, occurrences: created.occurrences, timezone: item.time_zone });
  return text(created.series.id);
}

async function cancelSeries(ctx: PlatformAuthContext, seriesId: string) {
  const recurrence = await import("../platform/recurrence.js");
  await recurrence.cancelRecurrenceSeries(ctx.orgId, seriesId, ctx.userId).catch(() => null);
  // Cancelled occurrences of a floating series stay as cancelled documents; take them off the calendar.
  for (const occurrence of await recurrence.listRecurrenceOccurrences(ctx.orgId, seriesId).catch(() => [] as JsonObject[])) {
    const eventId = text(occurrence.event_id);
    if (!eventId || text(occurrence.project_id)) continue;
    const doc = await readDocument(ctx.orgId, "calendar_events", eventId).catch(() => null);
    if (doc && text(object(doc.data).status) === "cancelled") await deleteDocument(ctx.orgId, "calendar_events", eventId).catch(() => null);
  }
}

// ---- Writes -------------------------------------------------------------------------------------------------------

async function contextFor(ctx: PlatformAuthContext, typeId: string) {
  const layers = await scheduleLayers(ctx.orgId);
  const found = typeIn(layers, typeId);
  if (!found) throw badRequest("schedule_action_type", "Choose a kind of action this calendar offers.");
  return found;
}

export async function createScheduleAction(ctx: PlatformAuthContext, value: unknown) {
  const body = bodyOf(createSchema, value);
  const { layer, type } = await contextFor(ctx, body.type_id);
  const { input } = await assertMayPlan(ctx, type, body.audience, body.input);
  if (body.audience.kind === "broadcast" && body.repeat) throw badRequest("schedule_action_repeat", "A prepared blast is sent once; it cannot repeat.");
  if (!body.repeat && Date.parse(body.start_at) <= Date.now()) throw badRequest("schedule_action_past", "Choose a time in the future.");
  const count = object(await crmViewStore().prepare("SELECT COUNT(*) AS total FROM schedule_actions WHERE organization_id=? AND status='active'").get(ctx.orgId));
  if (Number(count.total) >= MAX_ACTIVE_PER_ORG) throw badRequest("schedule_action_limit", `An organization can have at most ${MAX_ACTIVE_PER_ORG} scheduled actions.`);
  const zone = safeTimezone(body.time_zone, "") || await resolveOrganizationTimezone(ctx.orgId, ctx.branchId || "default");
  const at = nowIso();
  const item: ScheduleAction = {
    id: newId("sact"), layer_id: layer.id, type_id: type.id, action_id: type.action, input, audience: body.audience, label: body.label,
    project_id: body.audience.kind === "project" ? body.audience.project_id : "", event_id: "", series_id: "", repeat: body.repeat, time_zone: zone,
    enabled: true, status: "active", created_by: ctx.userId, revision: 1, title: body.title || body.label, description: "", created_at: at, updated_at: at
  };
  item.description = body.description || await describe(ctx, item, type, body.start_at);
  const fields = eventFields(item, type, layer, ctx.branchId || "default");
  if (item.repeat) item.series_id = await placeSeries(ctx, item, fields, body.start_at);
  else {
    item.event_id = `sact_ev_${item.id.slice(5)}`;
    await writeEvent(ctx, item, item.event_id, { ...fields, status: "scheduled", start_at: body.start_at, end_at: endOf(body.start_at, type.duration_minutes) });
  }
  await crmViewStore().prepare(`INSERT INTO schedule_actions (organization_id,id,layer_id,type_id,action_id,input_json,audience_json,label,project_id,event_id,series_id,repeat_json,time_zone,enabled,status,created_by,revision,title,description,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,'active',?,1,?,?,?,?)`).run(ctx.orgId, item.id, item.layer_id, item.type_id, item.action_id, JSON.stringify(item.input), JSON.stringify(item.audience),
    item.label, item.project_id, item.event_id, item.series_id, item.repeat ? JSON.stringify(item.repeat) : "", item.time_zone, item.created_by, item.title, item.description, at, at);
  return item;
}

export async function updateScheduleAction(ctx: PlatformAuthContext, actionId: string, value: unknown) {
  const patch = bodyOf(patchSchema, value);
  const item = await readScheduleAction(ctx.orgId, actionId);
  if (!item) throw notFound("schedule_action_not_found", "That scheduled action no longer exists.");
  assertMayChange(ctx, item);
  if (patch.expected_revision !== item.revision) throw conflict("schedule_action_changed", "This scheduled action changed since it was read. Reload it.", { revision: item.revision });
  const { layer, type } = await contextFor(ctx, item.type_id);
  const audience = patch.audience ?? item.audience;
  if (patch.audience && (patch.audience.kind === "project") !== (item.audience.kind === "project")) throw badRequest("schedule_action_audience_move", "An action for one lead stays on that lead; delete it and plan a new one.");
  if (patch.audience?.kind === "project" && item.audience.kind === "project" && patch.audience.project_id !== item.audience.project_id) throw badRequest("schedule_action_audience_move", "An action for one lead stays on that lead; delete it and plan a new one.");
  if (patch.audience && (patch.audience.kind === "broadcast" || item.audience.kind === "broadcast") && JSON.stringify(patch.audience) !== JSON.stringify(item.audience)) throw badRequest("schedule_action_audience_move", "A prepared blast stays the blast it was; delete it and schedule a new one.");
  if (item.audience.kind === "broadcast" && patch.repeat) throw badRequest("schedule_action_repeat", "A prepared blast is sent once; it cannot repeat.");
  const changesWhat = patch.input !== undefined || patch.audience !== undefined || (patch.enabled === true && !item.enabled);
  // Whoever changes what it does, or switches it back on, is who it runs as from then on, with their access checked now.
  const input = changesWhat ? (await assertMayPlan(ctx, type, audience, patch.input ?? item.input)).input : item.input;
  const next: ScheduleAction = {
    ...item, input, audience, label: patch.label ?? item.label, enabled: patch.enabled ?? item.enabled,
    created_by: changesWhat ? ctx.userId : item.created_by, title: patch.title ?? item.title, description: patch.description ?? item.description,
    repeat: patch.repeat !== undefined ? patch.repeat : item.repeat
  };
  const fields = eventFields(next, type, layer, ctx.branchId || "default");
  const recurrence = await import("../platform/recurrence.js");
  const repeatChanged = patch.repeat !== undefined && JSON.stringify(patch.repeat) !== JSON.stringify(item.repeat);
  if (repeatChanged) {
    // A change of cadence (or to or from repeating) replaces the events: from the given time, or the next one.
    const startAt = patch.start_at || await nextStartOf(ctx, item) || "";
    if (!startAt) throw badRequest("schedule_action_start_required", "Choose when it starts.");
    if (item.series_id) await cancelSeries(ctx, item.series_id); else if (item.event_id) await removeEvent(ctx, item, item.event_id);
    next.series_id = ""; next.event_id = "";
    if (next.repeat) next.series_id = await placeSeries(ctx, next, fields, startAt);
    else {
      if (Date.parse(startAt) <= Date.now()) throw badRequest("schedule_action_past", "Choose a time in the future.");
      next.event_id = `sact_ev_${newId("x").slice(2)}`;
      await writeEvent(ctx, next, next.event_id, { ...fields, status: "scheduled", start_at: startAt, end_at: endOf(startAt, type.duration_minutes) });
    }
  } else if (item.series_id) {
    if (patch.start_at && patch.event_id) {
      // One occurrence moved: an exception on that event only.
      await writeEvent(ctx, next, patch.event_id, { start_at: patch.start_at, end_at: endOf(patch.start_at, type.duration_minutes) });
    } else {
      await recurrence.patchRecurrenceSeries(ctx.orgId, item.series_id, { title: next.label, event_template: { ...fields }, ...(patch.start_at ? { start_at: patch.start_at } : {}) }, ctx.userId);
      // Occurrences already on the schedule keep their own copy; bring the action's words and pause onto them.
      for (const occurrence of await recurrence.listRecurrenceOccurrences(ctx.orgId, item.series_id, { from: nowIso() })) {
        if (text(occurrence.status) !== "scheduled" || !text(occurrence.event_id)) continue;
        await writeEvent(ctx, next, text(occurrence.event_id), fields).catch(() => null);
      }
    }
  } else if (item.event_id) {
    if (patch.start_at && Date.parse(patch.start_at) <= Date.now()) throw badRequest("schedule_action_past", "Choose a time in the future.");
    await writeEvent(ctx, next, item.event_id, { ...fields, ...(patch.start_at ? { start_at: patch.start_at, end_at: endOf(patch.start_at, type.duration_minutes) } : {}) });
  }
  const result = await crmViewStore().prepare(`UPDATE schedule_actions SET input_json=?, audience_json=?, label=?, enabled=?, created_by=?, title=?, description=?, repeat_json=?, series_id=?, event_id=?, revision=revision+1, updated_at=?
    WHERE organization_id=? AND id=? AND revision=?`).run(JSON.stringify(next.input), JSON.stringify(next.audience), next.label, next.enabled ? 1 : 0, next.created_by, next.title, next.description,
    next.repeat ? JSON.stringify(next.repeat) : "", next.series_id, next.event_id, nowIso(), ctx.orgId, item.id, item.revision);
  if (!result.changes) throw conflict("schedule_action_changed", "This scheduled action changed since it was read. Reload it.");
  return (await readScheduleAction(ctx.orgId, item.id))!;
}

/** The next time a planned action is on the schedule (its own event, or its series' next occurrence). */
async function nextStartOf(ctx: PlatformAuthContext, item: ScheduleAction) {
  if (item.event_id) {
    const event = await readActionEvent(ctx.orgId, item, item.event_id);
    return text(event?.start_at);
  }
  if (item.series_id) {
    const recurrence = await import("../platform/recurrence.js");
    const next = (await recurrence.listRecurrenceOccurrences(ctx.orgId, item.series_id, { from: nowIso() })).find((entry) => text(entry.status) === "scheduled");
    return text(next?.starts_at);
  }
  return "";
}

async function readActionEvent(orgId: string, item: ScheduleAction, eventId: string): Promise<JsonObject | null> {
  if (item.project_id) {
    const project = object((await readDocument(orgId, "projects", item.project_id).catch(() => ({ data: {} }))).data);
    return (Array.isArray(project.events) ? project.events : []).map(object).find((event) => text(event.id) === eventId) || null;
  }
  const doc = await readDocument(orgId, "calendar_events", eventId).catch(() => null);
  return doc ? { ...object(doc.data), id: eventId } : null;
}

export async function deleteScheduleAction(ctx: PlatformAuthContext, actionId: string, expectedRevision?: number) {
  const item = await readScheduleAction(ctx.orgId, actionId);
  if (!item) throw notFound("schedule_action_not_found", "That scheduled action no longer exists.");
  assertMayChange(ctx, item);
  if (expectedRevision !== undefined && expectedRevision !== item.revision) throw conflict("schedule_action_changed", "This scheduled action changed since it was read. Reload it.", { revision: item.revision });
  if (item.series_id) await cancelSeries(ctx, item.series_id);
  if (item.event_id) await removeEvent(ctx, item, item.event_id);
  // Deleting the event abandons the prepared draft, so it can never start (one already sent is left alone).
  if (item.audience.kind === "broadcast") await (await blastWriters()).abandonPreparedBlast(ctx, item.audience.channel, item.audience.run_id);
  await crmViewStore().prepare("UPDATE schedule_actions SET status='deleted', revision=revision+1, updated_at=? WHERE organization_id=? AND id=?").run(nowIso(), ctx.orgId, item.id);
  return { deleted: item.id };
}

/** Plain words for the inventory and the event's notes: what it does, to whom. */
async function describe(ctx: PlatformAuthContext, item: ScheduleAction, type: ScheduleLayerType, startAt: string) {
  const who = item.audience.kind === "view" ? `the rows of ${await readView(ctx, item.audience.view_id).then((view) => `the view “${view.name}”`).catch(() => "a view")}`
    : item.audience.kind === "project" ? "this lead" : "";
  if (item.audience.kind === "broadcast") return `Sends a prepared ${item.audience.channel === "sms" ? "text" : "email"} blast at its time on the schedule.`;
  const what = type.action === "text" ? "Texts" : type.action === "email" ? "Emails" : type.action === "todo" ? "Adds a to-do for each of" : "Reminds whoever planned it to publish this post";
  // No date: the event says when, and it can be moved anywhere without this going stale.
  void startAt;
  const when = item.repeat ? ` Every ${item.repeat.interval > 1 ? `${item.repeat.interval} ` : ""}${{ daily: "day", weekly: "week", monthly: "month", yearly: "year" }[item.repeat.frequency]}${item.repeat.interval > 1 ? "s" : ""}.` : "";
  return `${what}${who ? ` ${who}` : ""}.${when}`;
}

// ---- Reads --------------------------------------------------------------------------------------------------------

export type ActionEventItem = {
  event_id: string; project_id: string; project_title: string; start_at: string; end_at: string; status: string; layer_id: string; type_id: string;
  title: string; color: string; run: ActionRun | null; paused: boolean; recurring: boolean;
  action: (Omit<ScheduleAction, "input"> & { input: JsonObject | null; audience_name: string; may_change: boolean }) | null;
};

/**
 * Every action event in `[from, until)` this person may see: a calendar event by its layer's departments, a lead's
 * by the project. Each comes with what it runs (its input only for someone who may change it).
 */
export async function listActionEvents(ctx: PlatformAuthContext, range: { from: number; until: number }) {
  const { readScheduleRange } = await import("./event-store.js");
  const { canViewAppointmentDepartment } = await import("../appointments/department-access.js");
  const actions = new Map((await activeActions(ctx.orgId)).map((item) => [item.id, item]));
  const read = await readScheduleRange(ctx.orgId, range.from, range.until);
  const viewNames = new Map<string, string>();
  const projectOk = new Map<string, boolean>();
  const mayManage = hasPermission(ctx, "manage_company_settings");
  const items: ActionEventItem[] = [];
  const add = async (event: JsonObject, projectId: string, projectTitle: string) => {
    const ref = object(event.action_ref);
    if (!text(ref.id) || ["cancelled", "unscheduled"].includes(text(event.status))) return;
    if (!canViewAppointmentDepartment(ctx, event as never)) return;
    if (projectId) {
      if (!projectOk.has(projectId)) {
        const { readProjectForAccess } = await import("../projects/access.js");
        projectOk.set(projectId, await readProjectForAccess(ctx, projectId, "view_projects").then(() => true, () => false));
      }
      if (!projectOk.get(projectId)) return;
    }
    const item = actions.get(text(ref.id));
    let action: ActionEventItem["action"] = null;
    if (item) {
      let audienceName = "";
      if (item.audience.kind === "view") {
        const viewId = item.audience.view_id;
        if (!viewNames.has(viewId)) viewNames.set(viewId, await readView(ctx, viewId).then((view) => view.name, () => ""));
        audienceName = viewNames.get(viewId) || "";
      }
      if (item.audience.kind === "project") audienceName = projectTitle;
      if (item.audience.kind === "broadcast") audienceName = item.audience.channel === "sms" ? "A prepared text blast" : "A prepared email blast";
      const mayChange = item.created_by === ctx.userId || mayManage;
      action = { ...item, input: mayChange ? item.input : null, audience_name: audienceName, may_change: mayChange };
    }
    items.push({
      event_id: text(event.id), project_id: projectId, project_title: projectTitle, start_at: text(event.start_at), end_at: text(event.end_at), status: text(event.status),
      layer_id: text(event.schedule_layer), type_id: text(event.event_type_default_id), title: text(event.title), color: text(event.color),
      run: (object(event.action_run).status ? event.action_run as unknown as ActionRun : null), paused: object(event.action_ref).paused === true || (item ? !item.enabled : false),
      recurring: !!text(event.recurrence_series_id), action
    });
  };
  for (const project of read.projects) for (const event of project.data.events as JsonObject[]) await add(object(event), text(project.id), text(object(project.data).title || object(project.data).name || object(project.data).customer_name));
  for (const doc of read.calendar) await add({ ...object(doc.data), id: text(object(doc.data).id || doc.id) }, "", "");
  items.sort((a, b) => a.start_at.localeCompare(b.start_at));
  return items;
}

// ---- Running ------------------------------------------------------------------------------------------------------

class Skip extends Error {}

/** Runs one claimed action event as its creator. Never throws: what happened is the run. */
async function runOne(orgId: string, item: ScheduleAction, event: JsonObject, now: Date): Promise<ActionRun> {
  const dueAt = text(event.start_at);
  const base = { at: now.toISOString(), for: dueAt, done: 0, failed: 0, skipped: 0, reasons: {}, ref: "" };
  try {
    if (now.getTime() - Date.parse(dueAt) > LATE_LIMIT_MS) throw new Skip("It was more than a day late, so it was not run.");
    if (!item.enabled) throw new Skip("It was paused.");
    let ctx: PlatformAuthContext;
    try { ctx = await backgroundAuthContext(orgId, item.created_by); }
    catch { throw new Skip("The person who scheduled it no longer has an account here."); }
    const types = await scheduleLayers(orgId);
    const found = typeIn(types, item.type_id);
    if (!found) throw new Skip("Its kind of action is no longer offered.");
    if (item.audience.kind === "broadcast") return await runBroadcast(ctx, found.type, item.audience, event, base);
    let runner: Runner, input: JsonObject;
    try {
      ({ input } = await assertMayPlan(ctx, found.type, item.audience, item.input));
      runner = await schedulable(ctx, found.type.action);
    } catch (error) {
      if (error instanceof PlatformError || error instanceof z.ZodError) throw new Skip(error instanceof PlatformError && error.message ? `It can no longer run: ${error.message}` : "It can no longer run as it was saved.");
      throw error;
    }
    let subjects: Subject[] = [];
    if (item.audience.kind === "view") {
      const view = await readView(ctx, item.audience.view_id);
      subjects = await viewSubjects(ctx, view);
      if (!subjects.length) return { ...base, status: "skipped", reason: "The view had no rows." };
    }
    if (item.audience.kind === "project") subjects = [{ type: "project", project_id: item.audience.project_id }];
    const runKey = `sact-${text(event.id)}`.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 120);
    const outcome = await runner.run(ctx, subjects, input, runKey, item.label);
    return { ...base, ...outcome, status: outcome.done ? (outcome.failed ? "failed" : "done") : outcome.failed ? "failed" : "skipped", reason: outcome.reason || "" };
  } catch (error) {
    if (error instanceof Skip) return { ...base, status: "skipped", reason: error.message };
    console.error("scheduled action failed", { organization_id: orgId, id: item.id, error: error instanceof Error ? error.message : String(error) });
    return { ...base, status: "failed", reason: error instanceof PlatformError && error.message ? error.message : "It could not run. Try again or change it." };
  }
}

/** A prepared blast: start the draft now, as the planner, through its writer (which checks them again). Started once. */
async function runBroadcast(ctx: PlatformAuthContext, type: ScheduleLayerType, audience: Extract<Audience, { kind: "broadcast" }>, event: JsonObject, base: Omit<ActionRun, "status" | "reason">): Promise<ActionRun> {
  if (BROADCAST_CHANNEL[type.action] !== audience.channel) return { ...base, status: "skipped", reason: "Its kind of action no longer sends this blast." };
  const runKey = `sact-${text(event.id)}`.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 120);
  try {
    const result = await (await blastWriters()).launchPreparedBlast(ctx, audience.channel, audience.run_id, { idempotencyKey: runKey });
    if (result.started) return { ...base, status: "done", done: 1, ref: audience.run_id, reason: "" };
    return { ...base, status: "skipped", ref: audience.run_id, reason: `The blast had already left its draft (${text(result.status) || "unknown"}).` };
  } catch (error) {
    if (error instanceof PlatformError) {
      const gone = error.code === "blast_abandoned" || error.statusCode === 403 || error.statusCode === 404;
      return { ...base, status: gone ? "skipped" : "failed", ref: audience.run_id, reason: error.message || "The blast could not start." };
    }
    throw error;
  }
}

/** An event whose action ran is completed (and so fixed in every calendar); a skip or failure stays scheduled. */
const ranStatus = (run: ActionRun) => run.status === "done" ? { status: "completed" } : {};

/** The run, written onto the event (outside any person's write: it is the worker's record, not a schedule change). */
async function recordRun(orgId: string, item: ScheduleAction, eventId: string, run: ActionRun) {
  if (item.project_id) {
    const { updateProjectData } = await import("../platform/project_document_mutation.js");
    const { withChangeSource } = await import("../history/source.js");
    await withChangeSource({ kind: "system" } as never, () => updateProjectData(orgId, item.project_id, (project) => {
      const events = (Array.isArray(project.events) ? project.events : []).map(object).map((event) => text(event.id) === eventId ? { ...event, action_run: run, ...ranStatus(run) } : event);
      return { ...project, events };
    }));
    return;
  }
  const { upsertDocument } = await import("../platform/storage.js");
  const doc = await readDocument(orgId, "calendar_events", eventId).catch(() => null);
  if (!doc) return;
  await upsertDocument(orgId, "calendar_events", { id: eventId, data: { ...object(doc.data), action_run: run as unknown as JsonObject, ...ranStatus(run) }, metadata: object(doc.metadata) }, { replace: true });
}

const materializedAt = new Map<string, number>();

/**
 * Runs every action event whose time has come, each once, in every organization that has planned actions: reads the
 * schedule over the last day (the event index), claims each due event by its id, runs it and records the run on it.
 * Repeating actions are kept on the schedule up to `HORIZON_DAYS` ahead (once an hour per series). Called from the
 * work scheduler's minute sweep (work/scheduler.ts) on the platform worker.
 */
export async function runDueActionEvents(now = new Date()) {
  const db = crmViewStore();
  const orgs = (await db.prepare("SELECT DISTINCT organization_id FROM schedule_actions WHERE status='active'").all()).map((row) => text(row.organization_id));
  let ran = 0;
  for (const orgId of orgs) {
    try { ran += await runOrganization(orgId, now); }
    catch (error) { console.error("scheduled actions sweep failed", { organization_id: orgId, error: error instanceof Error ? error.message : String(error) }); }
  }
  return ran;
}

async function runOrganization(orgId: string, now: Date) {
  const db = crmViewStore();
  const actions = new Map((await activeActions(orgId)).map((item) => [item.id, item]));
  const recurrence = await import("../platform/recurrence.js");
  for (const item of actions.values()) {
    if (!item.series_id || Date.now() - (materializedAt.get(item.series_id) || 0) < 3_600_000) continue;
    materializedAt.set(item.series_id, Date.now());
    const series = await readDocument(orgId, "recurrence_series", item.series_id).catch(() => null);
    if (series) await recurrence.materializeRecurrenceSeries(orgId, { ...object(series.data), id: item.series_id }, { horizonDays: HORIZON_DAYS }).catch(() => null);
  }
  const { readScheduleRange } = await import("./event-store.js");
  const read = await readScheduleRange(orgId, now.getTime() - LATE_LIMIT_MS - 3_600_000, now.getTime() + 1);
  const due: Array<{ event: JsonObject; item: ScheduleAction }> = [];
  const consider = (event: JsonObject) => {
    const item = actions.get(text(object(event.action_ref).id));
    if (!item || text(event.status) !== "scheduled" || object(event.action_run).status) return;
    const start = Date.parse(text(event.start_at));
    if (Number.isFinite(start) && start <= now.getTime()) due.push({ event, item });
  };
  for (const project of read.projects) for (const event of project.data.events as JsonObject[]) consider(object(event));
  for (const doc of read.calendar) consider({ ...object(doc.data), id: text(object(doc.data).id || doc.id) });
  let ran = 0;
  for (const { event, item } of due) {
    const eventId = text(event.id), at = now.toISOString();
    const claim = await db.prepare(`INSERT INTO schedule_action_runs (organization_id, event_id, action_ref, due_at, status, started_at) VALUES (?,?,?,?, 'running', ?)
      ON CONFLICT (organization_id, event_id) DO NOTHING`).run(orgId, eventId, item.id, text(event.start_at), at);
    if (!claim.changes) {
      // Taken before: only a run that has been 'running' past its lease (a crash) is taken again.
      const stale = await db.prepare("UPDATE schedule_action_runs SET started_at=? WHERE organization_id=? AND event_id=? AND status='running' AND started_at<?")
        .run(at, orgId, eventId, new Date(now.getTime() - LEASE_MS).toISOString());
      if (!stale.changes) continue;
    }
    const run = await runOne(orgId, item, event, now);
    await recordRun(orgId, item, eventId, run).catch((error) => console.error("scheduled action record failed", { organization_id: orgId, event_id: eventId, error: error instanceof Error ? error.message : String(error) }));
    await db.prepare("UPDATE schedule_action_runs SET status=?, result_json=?, finished_at=? WHERE organization_id=? AND event_id=?").run(run.status, JSON.stringify(run), nowIso(), orgId, eventId);
    ran++;
  }
  return ran;
}

let sweeping = false;
/** One sweep at a time in this process; the claim keeps two processes off one event. */
export async function sweepActionEvents() {
  if (sweeping) return 0;
  sweeping = true;
  try { return await runDueActionEvents(); } finally { sweeping = false; }
}

// ---- Inventory ----------------------------------------------------------------------------------------------------

/** The automations inventory reads these (automations/inventory.ts, source `scheduled_action`). */
export async function scheduleActionsForInventory(orgId: string) {
  const items = await activeActions(orgId);
  const names = new Map((await crmViewStore().prepare("SELECT id,name,deleted_at FROM crm_views WHERE organization_id=?").all(orgId)).map((row) => [text(row.id), text(row.deleted_at) ? "" : text(row.name)]));
  return items.map((item) => ({ ...item, view_name: item.audience.kind === "view" ? names.get(item.audience.view_id) || "" : "" }));
}
/** The inventory's writer for title, description and enabled; the same revision check as PATCH. */
export async function describeScheduleAction(auth: PlatformAuthContext, actionId: string, revision: number, patch: { title?: string; description?: string; enabled?: boolean }) {
  return updateScheduleAction(auth, actionId, { ...patch, expected_revision: revision });
}
