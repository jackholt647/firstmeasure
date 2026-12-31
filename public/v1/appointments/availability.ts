import { randomUUID } from "node:crypto";

import { isCapabilityEnabled } from "../platform/capabilities.js";
import { badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { listDocuments, readBranchModule, readDocument, upsertDocument, type JsonObject } from "../platform/storage.js";
import { resolveOrganizationTimezone, zonedInstant, zonedParts } from "../platform/timezone.js";
import { resolveAssignableSubjects } from "../workforce/service.js";
import { normalizeAssignmentPolicy } from "../workforce/assignability.js";
import { readScopeTemplate } from "../scopes/storage.js";
import { hasTextedBefore } from "../messaging/own_words.js";
import { eventAssigneeKeys, eventEquipment } from "../scheduling/event-model.js";
import { assigneeCapacities } from "../scheduling/occupancy.js";
import { availableThroughout, loadAvailabilityContext, resolveFor, type ResolvedAvailability } from "../assignees/availability.js";
import {
  createSlotHold,
  deleteSlotHold,
  listActiveSlotHolds,
  readSlotHold,
  type AppointmentSlotHold
} from "./storage.js";

export const CUSTOMER_SCHEDULING_CAPABILITY = "scheduling.customer_rescheduling";
export const AUTOMATED_RESCHEDULING_CAPABILITY = "scheduling.automated_rescheduling";
export const RESOURCE_AVAILABILITY_CAPABILITY = "scheduling.resource_availability";
export const AGENT_AVAILABILITY_CAPABILITY = "scheduling.agent_availability";
export const CONFIRMATION_RELEASE_CAPABILITY = "scheduling.confirmation_release";

function cleanText(value: unknown) { return String(value ?? "").trim(); }
function asObject(value: unknown): JsonObject { return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {}; }
function asArray(value: unknown) { return Array.isArray(value) ? value : []; }
function unique(value: unknown) { return [...new Set(asArray(value).map(cleanText).filter(Boolean))]; }
function clamp(value: unknown, min: number, max: number, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}
function bool(value: unknown, fallback = false) { return value === true ? true : value === false ? false : fallback; }

export type CustomerSchedulingPolicy = JsonObject & {
  enabled: boolean;
  actions: string[];
  min_notice_minutes: number;
  /** How long before a visit its customer may still move or cancel it; min_notice_minutes is how soon a time may be. */
  change_notice_minutes: number;
  booking_horizon_days: number;
  max_reschedules: number;
  hold_minutes: number;
  assignment_mode: string;
  reschedule_approval: "automatic" | "required";
  reschedule_staff_notification: boolean;
  reschedule_review_todo: boolean;
  reschedule_review_role_ids: string[];
  reschedule_customer_notification: "none" | "sms" | "email" | "both";
  messages: Record<string, string>;
  text_messages: Record<string, unknown>;
};

export function normalizeCustomerSchedulingPolicy(value: unknown, defaults: unknown = {}): CustomerSchedulingPolicy {
  const base = asObject(defaults);
  const raw = asObject(value);
  const actions = unique(raw.actions ?? base.actions ?? ["reschedule"]).filter((entry) => ["schedule", "reschedule", "cancel"].includes(entry));
  return {
    ...base,
    ...raw,
    enabled: bool(raw.enabled, bool(base.enabled, false)),
    actions: actions.length ? actions : ["reschedule"],
    min_notice_minutes: Math.round(clamp(raw.min_notice_minutes ?? base.min_notice_minutes, 0, 43_200, 120)),
    change_notice_minutes: Math.round(clamp(raw.change_notice_minutes ?? base.change_notice_minutes ?? raw.min_notice_minutes ?? base.min_notice_minutes, 0, 43_200, 120)),
    booking_horizon_days: Math.round(clamp(raw.booking_horizon_days ?? base.booking_horizon_days, 1, 365, 45)),
    max_reschedules: Math.round(clamp(raw.max_reschedules ?? base.max_reschedules, 0, 20, 3)),
    hold_minutes: Math.round(clamp(raw.hold_minutes ?? base.hold_minutes, 1, 30, 5)),
    assignment_mode: ["preserve", "best_available", "customer_choice"].includes(cleanText(raw.assignment_mode || base.assignment_mode))
      ? cleanText(raw.assignment_mode || base.assignment_mode)
      : "best_available",
    reschedule_approval: cleanText(raw.reschedule_approval || base.reschedule_approval) === "required" ? "required" : "automatic",
    reschedule_staff_notification: bool(raw.reschedule_staff_notification, bool(base.reschedule_staff_notification, false)),
    reschedule_review_todo: bool(raw.reschedule_review_todo, bool(base.reschedule_review_todo, true)),
    reschedule_review_role_ids: unique(raw.reschedule_review_role_ids ?? base.reschedule_review_role_ids),
    reschedule_customer_notification: ["sms", "email", "both"].includes(cleanText(raw.reschedule_customer_notification || base.reschedule_customer_notification))
      ? cleanText(raw.reschedule_customer_notification || base.reschedule_customer_notification) as "sms" | "email" | "both"
      : "none",
    // What the business saved for texts, key by key: saved empty means no text (rescheduleWords). The portal and email keep the wording below.
    text_messages: { ...asObject(base.text_messages), ...Object.fromEntries(Object.entries(asObject(raw.text_messages || raw.messages)).filter(([, words]) => typeof words === "string")) },
    messages: {
      intro: cleanText(asObject(raw.messages).intro || asObject(base.messages).intro) || "Let's find another time that works.",
      slot_prompt: cleanText(asObject(raw.messages).slot_prompt || asObject(base.messages).slot_prompt) || "Reply with the number of the time you prefer, or use your project portal.",
      success: cleanText(asObject(raw.messages).success || asObject(base.messages).success) || "You're all set. Your appointment has been moved to {{appointment_time}}.",
      requested: cleanText(asObject(raw.messages).requested || asObject(base.messages).requested) || "Your request has been submitted. Your original appointment stays in place until our team reviews the change.",
      approved: cleanText(asObject(raw.messages).approved || asObject(base.messages).approved) || "Your appointment change has been confirmed for {{appointment_time}}.",
      declined: cleanText(asObject(raw.messages).declined || asObject(base.messages).declined) || "We couldn't approve the requested appointment change. Your original appointment is still reserved.",
      no_slots: cleanText(asObject(raw.messages).no_slots || asObject(base.messages).no_slots) || "We couldn't find an open time in that range. Our team will follow up."
    }
  } as CustomerSchedulingPolicy;
}

export function normalizeSchedulingAvailabilitySettings(value: unknown) {
  const raw = asObject(value);
  const self = asObject(raw.self_service);
  const travel = asObject(raw.travel);
  const routing = asObject(raw.routing);
  return {
    self_service: {
      enabled: bool(self.enabled, false),
      deterministic_workflow: bool(self.deterministic_workflow, false),
      // On unless it was turned off: the portal offered changes before this switch did anything (GP-786).
      portal_enabled: bool(self.portal_enabled, true),
      agent_read_enabled: bool(self.agent_read_enabled, false),
      agent_write_enabled: bool(self.agent_write_enabled, false),
      default_policy: normalizeCustomerSchedulingPolicy(self.default_policy),
      messages: asObject(self.messages)
    },
    travel: {
      enabled: bool(travel.enabled, false),
      average_speed_mph: clamp(travel.average_speed_mph, 5, 80, 28),
      multiplier: clamp(travel.multiplier, 1, 3, 1.25),
      minimum_minutes: clamp(travel.minimum_minutes, 0, 120, 10),
      fixed_buffer_minutes: clamp(travel.fixed_buffer_minutes, 0, 240, 0),
      default_minutes: clamp(travel.default_minutes ?? routing.default_travel_minutes, 0, 240, 20),
      slack_minutes: clamp(travel.slack_minutes ?? routing.travel_slack_minutes, 0, 120, 5)
    },
    redundancy: {
      reserve_count: Math.round(clamp(asObject(raw.redundancy).reserve_count, 0, 20, 0)),
      reserve_percent: clamp(asObject(raw.redundancy).reserve_percent, 0, 90, 0)
    },
    /** How many visits one assignee takes in a day; 0 is no limit. */
    daily_limit: Math.round(clamp(asObject(raw.availability).daily_limit, 0, 50, 0)),
    /** Whether notice, how far ahead and the daily limit also hold for the team's own bookings. */
    limits_team: bool(asObject(raw.availability).apply_limits_to_internal_users, false),
    resource_availability: asObject(raw.resource_availability)
  };
}

export async function readSchedulingAvailabilitySettings(orgId: string, branchId: string) {
  const module = await readBranchModule(orgId, cleanText(branchId) || "default", "scheduling").catch(() => null);
  const scheduling = asObject(asObject(module).data);
  return {
    scheduling,
    settings: normalizeSchedulingAvailabilitySettings(scheduling),
    revision: Number(asObject(module).revision || 0)
  };
}

export function effectiveCustomerSchedulingPolicy(eventValue: unknown, eventTypeValue: unknown, schedulingValue: unknown) {
  const event = asObject(eventValue);
  const eventType = asObject(eventTypeValue);
  const settings = normalizeSchedulingAvailabilitySettings(schedulingValue);
  const eventDeclared = asObject(event.customer_scheduling);
  const typeDeclared = asObject(eventType.customer_scheduling);
  const inherited = normalizeCustomerSchedulingPolicy(typeDeclared, settings.self_service.default_policy);
  return normalizeCustomerSchedulingPolicy(eventDeclared, inherited);
}

function minutes(value: unknown, fallback = 0) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(cleanText(value));
  return match ? Number(match[1]) * 60 + Number(match[2]) : fallback;
}

function localDateKey(instant: Date, timezone: string) {
  const parts = zonedParts(instant, timezone);
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function localDayNumber(dateKey: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(year || 1970, (month || 1) - 1, day || 1)).getUTCDay();
}

function instantFor(dateKey: string, minute: number, timezone: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return zonedInstant(year || 1970, month || 1, day || 1, Math.floor(minute / 60), minute % 60, timezone);
}

function addLocalDays(dateKey: string, amount: number) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const shifted = new Date(Date.UTC(year || 1970, (month || 1) - 1, (day || 1) + amount));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

function availabilityWindow(availabilityValue: unknown, eventTypeId: string, dateKey: string) {
  const availability = asObject(availabilityValue);
  const day = localDayNumber(dateKey);
  const rows = asArray(availability.working_hours).map(asObject);
  const row = rows.find((entry) => asArray(entry.days).map(Number).includes(day));
  const eventWindow = asObject(asObject(availability.event_type_windows)[eventTypeId]);
  if (!row && rows.length) return null;
  const start = minutes(eventWindow.start || eventWindow.start_time || row?.start || row?.start_time || availability[`${eventTypeId}_start_time`] || availability.sales_appointment_start_time, 9 * 60);
  const end = minutes(eventWindow.end || eventWindow.end_time || row?.end || row?.end_time || availability[`${eventTypeId}_end_time`] || availability.sales_appointment_end_time, 17 * 60);
  return end > start ? { start, end } : null;
}

function intervalsOverlap(startA: Date, endA: Date, startB: Date, endB: Date) { return startA < endB && startB < endA; }

function eventRange(eventValue: unknown) {
  const event = asObject(eventValue);
  const start = new Date(cleanText(event.start_at || event.start));
  const explicitEnd = new Date(cleanText(event.end_at || event.end));
  const duration = Math.max(1, Number(event.duration_minutes || 60));
  const end = Number.isFinite(explicitEnd.getTime()) && explicitEnd > start ? explicitEnd : new Date(start.getTime() + duration * 60_000);
  return { start, end };
}

const eventResourceKeys = eventAssigneeKeys;

function subjectKey(subjectValue: unknown) {
  const subject = asObject(subjectValue);
  return `${cleanText(subject.subject_type || subject.resource_kind)}:${cleanText(subject.id || subject.resource_id)}`.toLowerCase();
}

export function subjectMemberIds(subjectValue: unknown) {
  return asArray(asObject(subjectValue).members).map(asObject)
    .filter((member) => cleanText(member.status || "active") === "active")
    .map((member) => cleanText(member.user_id || asObject(member.user).id)).filter(Boolean);
}

/**
 * An assignee's booking settings: whether it can be booked at all, the buffer around its appointments and whether
 * travel time applies. When it works is availability (assignees/availability.ts), not these settings.
 */
export function resourceAvailabilityRule(settings: ReturnType<typeof normalizeSchedulingAvailabilitySettings>, subjectValue: unknown) {
  const subject = asObject(subjectValue);
  const key = subjectKey(subject);
  const direct = asObject(settings.resource_availability[key]);
  const embedded = asObject(subject.scheduling || asObject(subject.attributes).scheduling || asObject(subject.metadata).scheduling);
  const raw = { ...embedded, ...direct };
  return {
    enabled: raw.enabled !== false,
    buffer_minutes: clamp(raw.buffer_minutes, 0, 240, 0),
    travel_enabled: raw.travel_enabled !== false
  };
}

function coordinates(value: unknown) {
  const input = asObject(value);
  const lat = Number(input.lat || input.latitude || asObject(input.location).lat);
  const lng = Number(input.lng || input.longitude || asObject(input.location).lng);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

function travelMinutes(fromValue: unknown, toValue: unknown, settings: ReturnType<typeof normalizeSchedulingAvailabilitySettings>) {
  const from = coordinates(fromValue);
  const to = coordinates(toValue);
  if (!settings.travel.enabled) return 0;
  if (!from || !to) return settings.travel.default_minutes + settings.travel.fixed_buffer_minutes;
  const radians = (value: number) => value * Math.PI / 180;
  const dLat = radians(to.lat - from.lat);
  const dLng = radians(to.lng - from.lng);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(dLng / 2) ** 2;
  const miles = 3958.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.ceil(Math.max(settings.travel.minimum_minutes, miles / settings.travel.average_speed_mph * 60 * settings.travel.multiplier) + settings.travel.fixed_buffer_minutes);
}

type AvailabilityOptions = {
  project_id?: string;
  event_id?: string;
  event_type_id?: string;
  start_date?: string;
  end_date?: string;
  days?: number;
  duration_minutes?: number;
  min_notice_minutes?: number;
  scope_template_id?: string;
  address?: JsonObject;
  exclude_hold_id?: string;
  exclude_reschedule_request_id?: string;
  limit?: number;
};
/** `staff`: a person of the team is booking, whom the customer limits bind only when the organization says so. */
type AvailabilityInternal = { assignmentPolicy?:JsonObject; slotMinutes?:number; fullDay?:boolean; timezone?:string; staff?:boolean };
type ScheduledEntry = { event: JsonObject; project: JsonObject; project_id: string; request_id: string; start: number; end: number; keys: string[]; type_id: string };
type PreparedHold = { start_at: string; end_at: string; start: number; end: number; resource_key: string };

/**
 * Everything availability reads, loaded once (GP-471): settings, the event type and policy, the assignees with their
 * rules and capacity, every scheduled event indexed by assignee, and the active holds. It holds no dates: evaluate any
 * range against it with `evaluateAppointmentAvailability`, as many times as needed, without reading again.
 */
export async function prepareAppointmentAvailability(orgId: string, branchIdValue: string, options: AvailabilityOptions = {}, internal: AvailabilityInternal = {}) {
  const branchId = cleanText(branchIdValue) || "default";
  const projectId = cleanText(options.project_id);
  const eventId = cleanText(options.event_id);
  const [{ scheduling, settings }, timezone, projectDocument] = await Promise.all([
    readSchedulingAvailabilitySettings(orgId, branchId),
    internal.timezone || resolveOrganizationTimezone(orgId, branchId),
    projectId ? readDocument(orgId, "projects", projectId).catch(() => null) : null
  ]);
  const project = asObject(projectDocument?.data);
  const sourceEvent = asArray(project.events).map(asObject).find((event) => cleanText(event.id) === eventId) || {};
  const eventTypeId = cleanText(options.event_type_id || sourceEvent.event_type_default_id || sourceEvent.type_id) || "sales_appointment";
  const eventType = asObject(asObject(scheduling.event_types)[eventTypeId]);
  const activeScope = asArray(asObject(project.work_projection).active_instances).map(asObject)[0] || {};
  const scopeTemplateId = cleanText(options.scope_template_id || sourceEvent.scope_template_id || project.scope_template_id || project.sales_scope_template_id || activeScope.template_id || activeScope.scope_template_id);
  const assignmentPolicy = normalizeAssignmentPolicy(internal.assignmentPolicy || eventType.assignment_policy || sourceEvent.assignment_policy || {
    allow_unassigned: eventType.allow_unassigned !== false,
    rules: unique(eventType.required_role_ids || eventType.allowed_role_ids || eventType.role_ids).length
      ? [{ subject_types: ["organization_user"], role_ids: unique(eventType.required_role_ids || eventType.allowed_role_ids || eventType.role_ids) }]
      : []
  });
  // Holds are few and short-lived: every active one is read and each evaluation keeps those in its range.
  const [scopeTemplate, resolved, projectDocs, calendarDocs, allHolds, capacityOf, travelEnabled, availability] = await Promise.all([
    scopeTemplateId ? Promise.resolve().then(async () => (await readScopeTemplate(orgId, branchId, scopeTemplateId))).catch(() => null).then((template) => asObject(template?.definition)) : {},
    // Availability reads only who someone is, never their access profile (lean users, GP-471).
    resolveAssignableSubjects(orgId, branchId, assignmentPolicy, { scope_template_id: scopeTemplateId, lean_users: true }),
    listDocuments(orgId, "projects"),
    listDocuments(orgId, "calendar_events"),
    listActiveSlotHolds(orgId, branchId, new Date(0), new Date("9999-12-31T23:59:59.999Z")),
    assigneeCapacities(orgId),
    isCapabilityEnabled(orgId, "scheduling.travel_time").catch(() => false),
    // Working hours, days off, holds and recurring time off: the one availability model.
    loadAvailabilityContext(orgId, branchId, timezone)
  ]);
  const scopePolicy = asObject(asObject(scopeTemplate).customer_scheduling);
  const policy = effectiveCustomerSchedulingPolicy({ ...sourceEvent, customer_scheduling:{ ...scopePolicy, ...asObject(sourceEvent.customer_scheduling), ...(options.min_notice_minutes == null ? {} : { min_notice_minutes:options.min_notice_minutes }) } }, eventType, scheduling);
  const durationMinutes = Math.round(clamp(options.duration_minutes || sourceEvent.duration_minutes || eventType.duration_minutes, 5, 1440, 60));
  const slotMinutes = Math.round(clamp(internal.slotMinutes || eventType.slot_minutes || asObject(scheduling.availability).sales_appointment_slot_minutes, 5, 240, 30));
  const bufferMinutes = clamp(eventType.buffer_minutes ?? asObject(scheduling.availability).sales_appointment_buffer_minutes, 0, 240, 0);
  const entries: ScheduledEntry[] = [];
  const add = (event: JsonObject, project: JsonObject, project_id: string, request_id: string) => {
    if (project_id === projectId && cleanText(event.id) === eventId) return;
    if (cleanText(request_id) && cleanText(request_id) === cleanText(options.exclude_reschedule_request_id)) return;
    if (["cancelled", "canceled", "unscheduled"].includes(cleanText(event.status).toLowerCase())) return;
    const range = eventRange(event);
    const start = range.start.getTime(), end = range.end.getTime();
    // An event without a valid start or end overlaps no range.
    if (!Number.isFinite(start) || !Number.isFinite(end)) return;
    entries.push({ event, project, project_id, request_id, start, end, keys: eventResourceKeys(event), type_id: cleanText(event.event_type_default_id || event.type_id) });
  };
  for (const document of projectDocs) {
    const data = asObject(document.data);
    for (const event of asArray(data.events).map(asObject)) {
      add(event, data, cleanText(document.id), "");
      const request = asObject(event.reschedule_request);
      if (cleanText(request.status) === "pending" && cleanText(request.requested_start_at)) {
        add(applyAssignment({
          ...event,
          id: `${cleanText(event.id)}:reschedule-request:${cleanText(request.id)}`,
          start_at: cleanText(request.requested_start_at),
          end_at: cleanText(request.requested_end_at),
          status: "scheduled"
        }, cleanText(request.resource_key), [asObject(request.resource)]), data, cleanText(document.id), cleanText(request.id));
      }
    }
  }
  for (const document of calendarDocs) {
    if ((cleanText(asObject(document.data).branch_id) || "default") === branchId) add({ ...asObject(document.data), id: document.id }, {}, "", "");
  }
  // Each assignee's events, in the order they were read (the nearest neighbour for travel is the first of equals).
  const byKey = new Map<string, ScheduledEntry[]>();
  for (const entry of entries) for (const key of entry.keys) {
    const list = byKey.get(key);
    if (list) list.push(entry); else byKey.set(key, [entry]);
  }
  const subjects = resolved.subjects.map(asObject)
    .filter((subject) => cleanText(subject.status || "active") !== "disabled" && cleanText(subject.status || "active") !== "archived")
    .map((subject) => {
      const key = subjectKey(subject);
      return {
        subject,
        key,
        rule: resourceAvailabilityRule(settings, subject),
        capacity: capacityOf(cleanText(subject.subject_type), cleanText(subject.id || subject.resource_id)),
        events: byKey.get(key) || []
      };
    });
  const holds: PreparedHold[] = allHolds.filter((hold) => cleanText(hold.id) !== cleanText(options.exclude_hold_id))
    .map((hold) => ({ start_at: String(hold.start_at), end_at: String(hold.end_at), start: new Date(hold.start_at).getTime(), end: new Date(hold.end_at).getTime(), resource_key: cleanText(hold.resource_key).toLowerCase() }));
  return {
    orgId,
    branchId,
    projectId,
    eventId,
    eventTypeId,
    timezone,
    scheduling,
    settings,
    policy,
    assignmentPolicy,
    durationMinutes,
    slotMinutes,
    bufferMinutes,
    fullDay: internal.fullDay === true,
    limited: internal.staff !== true || settings.limits_team,
    subjects,
    unassigned: entries.filter((entry) => !entry.keys.length && entry.type_id === eventTypeId),
    holds,
    targetLocation: options.address || project,
    travelEnabled,
    availability,
    label: new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
  };
}
export type PreparedAvailability = Awaited<ReturnType<typeof prepareAppointmentAvailability>>;

/**
 * The slots of a date range from prepared inputs (GP-471): pure computation, no reads. Only events and holds that
 * overlap the range count, exactly as when the range is read on its own, so evaluating one day at a time gives the
 * same slots as one request per day.
 */
export function evaluateAppointmentAvailability(prepared: PreparedAvailability, options: Pick<AvailabilityOptions, "start_date" | "end_date" | "days" | "limit"> = {}) {
  const { timezone, scheduling, settings, policy, eventTypeId, durationMinutes, slotMinutes, bufferMinutes, fullDay } = prepared;
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(cleanText(options.start_date)) ? cleanText(options.start_date) : localDateKey(new Date(), timezone);
  const requestedDays = Math.round(clamp(options.days, 1, 90, 14));
  const endDate = /^\d{4}-\d{2}-\d{2}$/.test(cleanText(options.end_date)) ? cleanText(options.end_date) : addLocalDays(startDate, requestedDays - 1);
  const from = instantFor(startDate, 0, timezone).getTime();
  const to = instantFor(addLocalDays(endDate, 1), 0, timezone).getTime();
  const inRange = (entry: { start: number; end: number }) => entry.start < to && entry.end > from;
  // Holds are kept by the stored text, as the holds query compares them.
  const fromText = new Date(from).toISOString(), toText = new Date(to).toISOString();
  const holds = prepared.holds.filter((hold) => hold.start_at < toText && hold.end_at > fromText);
  const unassignedHolds = holds.filter((hold) => !hold.resource_key);
  const unassigned = prepared.unassigned.filter(inRange);
  const range = { from: new Date(from).toISOString(), until: new Date(to).toISOString() };
  const subjects = prepared.subjects.map((entry) => ({
    ...entry,
    // An assignee the directory does not know (equipment, say) has no availability entries: always available.
    availability: resolveFor(prepared.availability, entry.key, range) as ResolvedAvailability | null,
    events: entry.events.filter(inRange),
    holds: holds.filter((hold) => !hold.resource_key || hold.resource_key === entry.key)
  }));
  const now = Date.now();
  const earliest = now + (prepared.limited ? policy.min_notice_minutes * 60_000 : 0);
  const latest = prepared.limited ? instantFor(addLocalDays(localDateKey(new Date(now), timezone), policy.booking_horizon_days + 1), 0, timezone).getTime() : Infinity;
  const dailyLimit = prepared.limited ? settings.daily_limit : 0;
  const travelOn = prepared.travelEnabled && settings.travel.enabled;
  const limit = Math.round(clamp(options.limit, 1, 500, 240));
  const slots: JsonObject[] = [];
  let dateKey = startDate;
  while (dateKey <= endDate && slots.length < limit) {
    const window = availabilityWindow(scheduling.availability, eventTypeId, dateKey);
    if (window) {
      const bookingMinutes = fullDay ? window.end - window.start : durationMinutes;
      const dayStart = fullDay || dailyLimit ? instantFor(dateKey, 0, timezone).getTime() : 0;
      const dayEnd = fullDay || dailyLimit ? instantFor(addLocalDays(dateKey, 1), 0, timezone).getTime() : 0;
      const onDay = (entry: { start: number; end: number }) => entry.start < dayEnd && entry.end > dayStart;
      const working = subjects.filter((entry) => entry.rule.enabled
        && (!dailyLimit || entry.events.filter(onDay).length + entry.holds.filter((hold) => hold.resource_key && onDay(hold)).length < dailyLimit));
      for (let minute = window.start; minute + bookingMinutes <= window.end; minute += fullDay ? bookingMinutes : slotMinutes) {
        const startAt = instantFor(dateKey, minute, timezone);
        const start = startAt.getTime();
        const end = new Date(start + bookingMinutes * 60_000).getTime();
        if (start < earliest || start >= latest) continue;
        const candidateRows: JsonObject[] = [];
        for (const { subject, key, rule, capacity, events, holds: subjectHolds, availability } of working) {
          if (availability && !availableThroughout(availability, start, end)) continue;
          const padding = (bufferMinutes + rule.buffer_minutes) * 60_000;
          const expandedStart = fullDay ? dayStart : new Date(start - padding).getTime();
          const expandedEnd = fullDay ? dayEnd : new Date(end + padding).getTime();
          let conflicts = 0;
          for (const entry of events) if (expandedStart < entry.end && entry.start < expandedEnd) conflicts += 1;
          let holdConflicts = 0;
          for (const hold of subjectHolds) if (start < hold.end && hold.start < end) holdConflicts += 1;
          let availableUnits = Math.max(0, capacity - conflicts - holdConflicts);
          let travel_before_minutes = 0;
          let travel_after_minutes = 0;
          if (availableUnits > 0 && travelOn && rule.travel_enabled) {
            let previous: ScheduledEntry | null = null, next: ScheduledEntry | null = null;
            for (const entry of events) {
              if (entry.end <= start && (!previous || entry.end > previous.end)) previous = entry;
              if (entry.start >= end && (!next || entry.start < next.start)) next = entry;
            }
            if (previous) {
              travel_before_minutes = travelMinutes(previous.event.location || previous.project, prepared.targetLocation, settings);
              if (previous.end + (travel_before_minutes + settings.travel.slack_minutes) * 60_000 > start) availableUnits = 0;
            }
            if (next) {
              travel_after_minutes = travelMinutes(prepared.targetLocation, next.event.location || next.project, settings);
              if (end + (travel_after_minutes + settings.travel.slack_minutes) * 60_000 > next.start) availableUnits = 0;
            }
          }
          if (availableUnits > 0) candidateRows.push({
            resource_key: key,
            subject_type: cleanText(subject.subject_type),
            resource_id: cleanText(subject.id || subject.resource_id),
            name: cleanText(subject.name || subject.label || subject.id),
            available_units: availableUnits,
            capacity,
            travel_before_minutes,
            travel_after_minutes
          });
        }
        const reservedStart = new Date(start - bufferMinutes * 60_000).getTime();
        const reservedEnd = new Date(end + bufferMinutes * 60_000).getTime();
        let unassignedReservations = 0;
        for (const entry of unassigned) if (reservedStart < entry.end && entry.start < reservedEnd) unassignedReservations += 1;
        for (const hold of unassignedHolds) if (start < hold.end && hold.start < end) unassignedReservations += 1;
        const rawCount = candidateRows.reduce((sum, row) => sum + Number(row.available_units || 0), 0);
        const reserved = Math.max(settings.redundancy.reserve_count, Math.ceil(rawCount * settings.redundancy.reserve_percent / 100));
        const availableCount = Math.max(0, rawCount - unassignedReservations - reserved);
        slots.push({
          start_at: startAt.toISOString(),
          end_at: new Date(end).toISOString(),
          date: dateKey,
          label: prepared.label.format(startAt),
          available: availableCount > 0 || (!prepared.subjects.length && prepared.assignmentPolicy.allow_unassigned && unassignedReservations === 0),
          available_count: availableCount,
          eligible_count: rawCount,
          reserved_capacity: reserved,
          unassigned_reservations: unassignedReservations,
          candidates: candidateRows
        });
      }
    }
    dateKey = addLocalDays(dateKey, 1);
  }
  return {
    ok: true,
    organization_id: prepared.orgId,
    branch_id: prepared.branchId,
    project_id: prepared.projectId,
    event_id: prepared.eventId,
    event_type_id: eventTypeId,
    timezone,
    duration_minutes: durationMinutes,
    slot_minutes: slotMinutes,
    buffer_minutes: bufferMinutes,
    policy,
    assignment_policy: prepared.assignmentPolicy,
    slots
  };
}

/**
 * The one availability check (docs/architecture/schedule-events.md, "Availability"): reads once, then evaluates the
 * range. A caller that needs many separate days prepares once and evaluates each day (`previewAppointmentDays`).
 */
export async function appointmentAvailability(orgId: string, branchIdValue: string, options: AvailabilityOptions = {}, internal: AvailabilityInternal = {}) {
  return evaluateAppointmentAvailability(await prepareAppointmentAvailability(orgId, branchIdValue, options, internal), options);
}

export async function holdAppointmentSlot(orgId: string, branchId: string, input: JsonObject) {
  const startAt = new Date(cleanText(input.start_at));
  if (!Number.isFinite(startAt.getTime())) throw badRequest("invalid_slot", "Choose a valid appointment time.");
  const date = localDateKey(startAt, await resolveOrganizationTimezone(orgId, branchId));
  const result = await appointmentAvailability(orgId, branchId, {
    project_id: cleanText(input.project_id),
    event_id: cleanText(input.event_id),
    event_type_id: cleanText(input.event_type_id),
    start_date: date,
    end_date: date,
    duration_minutes: Number(input.duration_minutes) || undefined,
    address: asObject(input.address)
  }, { staff: cleanText(input.source) === "staff_booking" });
  const slot = result.slots.find((entry) => cleanText(asObject(entry).start_at) === startAt.toISOString() && asObject(entry).available === true);
  if (!slot) throw conflict("appointment_slot_unavailable", "That appointment time is no longer available. Choose another time.");
  const requestedKey = cleanText(input.resource_key).toLowerCase();
  const candidates = asArray(asObject(slot).candidates).map(asObject);
  const candidate = requestedKey ? candidates.find((entry) => cleanText(entry.resource_key).toLowerCase() === requestedKey) : candidates[0];
  if (requestedKey && !candidate) throw conflict("appointment_resource_unavailable", "That team is no longer available at this time.");
  const policy = asObject(result.policy);
  const hold = (await createSlotHold({
    organization_id: orgId,
    branch_id: branchId,
    project_id: cleanText(input.project_id),
    event_id: cleanText(input.event_id),
    event_type_id: result.event_type_id,
    resource_key: cleanText(candidate?.resource_key),
    start_at: cleanText(asObject(slot).start_at),
    end_at: cleanText(asObject(slot).end_at),
    expires_at: new Date(Date.now() + Number(policy.hold_minutes || 5) * 60_000).toISOString(),
    source: cleanText(input.source) || "customer_portal",
    source_id: cleanText(input.source_id)
  }));
  return { ok: true, hold, slot };
}

function applyAssignment(event: JsonObject, resourceKey: string, candidates: JsonObject[]) {
  if (!resourceKey) return event;
  const [kind, id] = resourceKey.split(":", 2);
  const candidate = candidates.find((entry) => cleanText(entry.resource_key).toLowerCase() === resourceKey.toLowerCase());
  const name = cleanText(candidate?.name || id);
  const equipment = eventEquipment(event);
  if (kind === "organization_user") return { ...event, assigned_user_id: id, assigned_user_ids: [id], resource_refs: equipment };
  return { ...event, assigned_user_id: "", assigned_user_ids: [], resource_refs: [{ kind, id, name, role: "crew" }, ...equipment] };
}

/** Staff booking uses the same capacity holds and domain writer as scheduling. */
export async function bookStaffAppointment(ctx: import('../platform/auth.js').PlatformAuthContext, input: { project_id?:string; event_id:string; start_at:string }) {
  if (!/^appointment_[a-zA-Z0-9-]{16,80}$/.test(input.event_id) || !Number.isFinite(Date.parse(input.start_at))) throw badRequest('invalid_booking', 'Choose a valid appointment time.');
  const { withProjectDocumentLock } = await import('../platform/project_document_mutation.js');
  const { saveProjectScheduleEvent, saveCalendarEventDocument } = await import('../platform/api.js');
  const projectId = cleanText(input.project_id);
  if (!projectId && !(await import('../platform/auth.js')).hasPermission(ctx, 'manage_schedule')) throw forbidden('schedule_permission_required', 'Schedule management permission is required.');
  return withProjectDocumentLock(ctx.orgId, projectId || `booking:${input.event_id}`, () => withProjectDocumentLock(ctx.orgId, '\u0000appointment_bookings', async () => {
    const document = projectId ? await readDocument(ctx.orgId, 'projects', projectId) : null;
    const project = asObject(document?.data);
    const branchId = projectId ? cleanText(project.branch_id) || 'default' : ctx.branchId || 'default';
    if (branchId !== (ctx.branchId || 'default')) throw forbidden('appointment_branch_mismatch', 'Choose a project in your current branch.');
    const standalone = projectId ? null : await readDocument(ctx.orgId, 'calendar_events', input.event_id).catch(error => { if (error.statusCode === 404) return null; throw error; });
    const existing = projectId ? asArray(project.events).map(asObject).find(event => event.id === input.event_id) : standalone?.data;
    if (existing) {
      if ((!projectId && (cleanText(existing.branch_id) || 'default') !== branchId) || existing.booking_actor !== ctx.userId || existing.start_at !== new Date(input.start_at).toISOString()) throw conflict('appointment_booking_conflict', 'This booking was already used for another appointment.');
      return { ok:true, event:existing, document:document || standalone };
    }
    const held = await holdAppointmentSlot(ctx.orgId, branchId, { project_id:projectId, event_type_id:'sales_appointment', start_at:input.start_at, source:'staff_booking' });
    try {
      const event = applyAssignment({
        id:input.event_id, title:'Appointment', event_type_default_id:'sales_appointment', type:'sales_appointment',
        start_at:held.hold.start_at, end_at:held.hold.end_at,
        duration_minutes:(Date.parse(held.hold.end_at) - Date.parse(held.hold.start_at)) / 60000,
        status:'scheduled', branch_id:branchId, customer_visible:false, booking_actor:ctx.userId
      }, held.hold.resource_key, asArray(asObject(held.slot).candidates).map(asObject));
      if (projectId) return await saveProjectScheduleEvent(ctx.orgId, projectId, ctx, { branch_id:branchId, event });
      const document = await saveCalendarEventDocument(ctx.orgId, input.event_id, {data:event, metadata:{kind:'calendar_event',branch_id:branchId}}, true,ctx);
      return {ok:true, event:document.data, document};
    } finally { await deleteSlotHold(held.hold.id); }
  }));
}

function customerName(project: JsonObject) {
  const primary = asArray(project.contacts).map(asObject).find((entry) => entry.primary === true) || asObject(asArray(project.contacts)[0]);
  return cleanText(primary.name || asObject(project.customer).name || project.customer_name || project.primary_contact_name) || "A customer";
}

function appointmentTimeLabel(value: unknown, timezone: string) {
  const date = new Date(cleanText(value));
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(date)
    : cleanText(value);
}

/** The policy's words for a channel. A text says only what the business saved, or what it was already texting. */
export async function rescheduleWords(orgId: string, policy: CustomerSchedulingPolicy, channel: string): Promise<Record<string, string>> {
  const { messages } = policy;
  if (channel !== "sms") return messages;
  const saved = policy.text_messages, before = Object.keys(messages).some((key) => typeof saved[key] !== "string") && await hasTextedBefore(orgId, "reschedule");
  return Object.fromEntries(Object.entries(messages).map(([key, words]) => [key, typeof saved[key] === "string" ? cleanText(saved[key]) : before ? words : ""]));
}

/** Whether a customer may still change this visit: until `change_notice_minutes` before it starts. */
export function changeInTime(eventValue: unknown, policy: Pick<CustomerSchedulingPolicy, "change_notice_minutes">, now = Date.now()) {
  const start = Date.parse(cleanText(asObject(eventValue).start_at || asObject(eventValue).start));
  return !Number.isFinite(start) || now + policy.change_notice_minutes * 60_000 <= start;
}
function assertChangeInTime(event: JsonObject, policy: CustomerSchedulingPolicy) {
  if (!changeInTime(event, policy)) throw forbidden("appointment_change_too_late", "It is too close to the appointment to change it online. Please contact the team.");
}

function policyMessage(policy: CustomerSchedulingPolicy, key: string, appointmentTime: string) {
  return cleanText(asObject(policy.messages)[key]).replaceAll("{{appointment_time}}", appointmentTime);
}

async function createRescheduleStaffArtifacts(orgId: string, branchId: string, projectId: string, project: JsonObject, event: JsonObject, request: JsonObject, policy: CustomerSchedulingPolicy) {
  const timezone = await resolveOrganizationTimezone(orgId, branchId);
  const from = appointmentTimeLabel(request.original_start_at, timezone);
  const to = appointmentTimeLabel(request.requested_start_at, timezone);
  const name = customerName(project);
  const body = `${name} requested to move ${cleanText(event.title) || "an appointment"} from ${from} to ${to}.`;
  if (policy.reschedule_staff_notification) {
    try {
      const { createPlatformNotification } = await import("../platform/api.js");
      await createPlatformNotification(orgId, {
        id: `notification_reschedule_${cleanText(request.id)}`,
        title: policy.reschedule_approval === "required" ? `${name} requested an appointment change` : `${name} rescheduled an appointment`,
        body,
        kind: "appointment_reschedule",
        channel: "passive",
        push: true,
        manual_dismissible: true,
        branch_id: branchId,
        source: "appointment_rescheduling",
        target_role_ids: policy.reschedule_review_role_ids,
        frontend_action: { kind: "open_project", project_id: projectId, tab: "schedule", event_id: cleanText(event.id) },
        context: { project_id: projectId, event_id: cleanText(event.id), reschedule_request_id: cleanText(request.id), approval_required: policy.reschedule_approval === "required" }
      });
    } catch (error) { console.error("appointment reschedule notification failed", error); }
  }
  if (policy.reschedule_approval === "required" && policy.reschedule_review_todo) {
    try {
      const { createWorkPlan } = await import("../work/service.js");
      await createWorkPlan({
        organization_id: orgId,
        branch_id: branchId,
        project_id: projectId,
        source_type: "appointment_reschedule_review",
        source_id: cleanText(request.id),
        source_key: `appointment_reschedule_review:${cleanText(request.id)}`,
        title: `Review ${name}'s appointment change`,
        root_nodes: [{
          id: "review_reschedule",
          title: "Review requested appointment change",
          description: body,
          terminology_key: "work.task",
          actionable: true,
          show_in_todo_list: true,
          priority: 70,
          assigned_role_ids: policy.reschedule_review_role_ids,
          metadata: {
            kind: "appointment_reschedule_review",
            reschedule_request_id: cleanText(request.id),
            event_id: cleanText(event.id),
            frontend_action: { kind: "open_project", project_id: projectId, tab: "schedule", event_id: cleanText(event.id) },
            payload: { project_id: projectId, event_id: cleanText(event.id), reschedule_request_id: cleanText(request.id) }
          }
        }],
        context: { project_id: projectId, event_id: cleanText(event.id), reschedule_request_id: cleanText(request.id) },
        metadata: { hide_from_boards: true, kind: "appointment_reschedule_review" },
        start_immediately: true
      });
    } catch (error) { console.error("appointment reschedule review to-do failed", error); }
  }
}

async function resolveRescheduleReviewTodo(orgId: string, projectId: string, requestId: string, outcome: "approved" | "declined" | "canceled", actor: string) {
  try {
    const { listWorkTodos, transitionWorkNode } = await import("../work/service.js");
    const todo = (await listWorkTodos(orgId, { project_id: projectId, include_completed: true, include_future: true }))
      .find((entry) => cleanText(asObject(entry.metadata).reschedule_request_id) === requestId);
    if (todo && !["completed", "canceled", "skipped"].includes(cleanText(todo.status))) {
      await transitionWorkNode(orgId, cleanText(todo.id), outcome === "approved" ? "completed" : "canceled", { reason: `reschedule_${outcome}`, actor_user_id: actor });
    }
  } catch (error) { console.error("appointment reschedule review to-do resolution failed", error); }
}

async function sendRescheduleDecision(orgId: string, branchId: string, projectId: string, request: JsonObject, policy: CustomerSchedulingPolicy, approved: boolean) {
  if (policy.reschedule_customer_notification === "none") return [];
  const timezone = await resolveOrganizationTimezone(orgId, branchId);
  const key = approved ? "approved" : "declined", time = appointmentTimeLabel(request.requested_start_at, timezone);
  const text = policyMessage(policy, key, time);
  const deliveries: JsonObject[] = [];
  try {
    const { sendProjectEmail, sendProjectSms } = await import("../comms/service.js");
    if (["sms", "both"].includes(policy.reschedule_customer_notification)) {
      const words = cleanText((await rescheduleWords(orgId, policy, "sms"))[key]).replaceAll("{{appointment_time}}", time);
      if (!words) deliveries.push({ channel:"sms", status:"skipped", reason:"no_message" });
      else try {
      const sent = await sendProjectSms(orgId, branchId, projectId, { text:words, source:{ type:"system", id:"appointment_reschedule_review" }, idempotency_key:`reschedule:${cleanText(request.id)}:${approved ? "approved" : "declined"}:sms` });
      deliveries.push({ channel:"sms", status:"sent", message_id:cleanText(asObject(sent.message).id) });
      } catch (error) {
        // Someone who opted out of texts still gets the email.
        if ((error as { code?: string }).code !== "sms_opted_out") throw error;
        deliveries.push({ channel:"sms", status:"skipped", reason:"sms_opted_out" });
      }
    }
    if (["email", "both"].includes(policy.reschedule_customer_notification)) {
      const sent = await sendProjectEmail(orgId, branchId, projectId, { subject:approved ? "Your appointment change is confirmed" : "Update on your appointment change", text, source:{ type:"system", id:"appointment_reschedule_review" }, idempotency_key:`reschedule:${cleanText(request.id)}:${approved ? "approved" : "declined"}:email` });
      deliveries.push({ channel:"email", status:"sent", message_id:cleanText(asObject(sent.message).id) });
    }
  } catch (error) {
    deliveries.push({ status:"failed", error:error instanceof Error ? error.message : cleanText(error) });
  }
  return deliveries;
}

export async function commitAppointmentReschedule(orgId: string, holdId: string, meta: JsonObject = {}) {
  const hold = (await readSlotHold(holdId));
  if (!hold || cleanText(hold.organization_id) !== cleanText(orgId)) throw conflict("appointment_hold_expired", "This time hold expired. Please choose the time again.");
  const document = await readDocument(orgId, "projects", cleanText(hold.project_id));
  const data = asObject(document.data);
  const events = asArray(data.events).map(asObject);
  const index = events.findIndex((event) => cleanText(event.id) === cleanText(hold.event_id));
  if (index < 0) throw notFound("appointment_not_found", "The appointment is no longer available.");
  const current = events[index]!;
  if (cleanText(asObject(current.reschedule_request).status) === "pending") throw conflict("appointment_reschedule_pending", "This appointment already has a change waiting for review.");
  const history = asArray(current.schedule_history).map(asObject);
  const byStaff = cleanText(meta.actor) === "staff" || cleanText(meta.source) === "staff";
  const date = localDateKey(new Date(hold.start_at), await resolveOrganizationTimezone(orgId, cleanText(hold.branch_id)));
  const availability = await appointmentAvailability(orgId, cleanText(hold.branch_id), {
    project_id: cleanText(hold.project_id),
    event_id: cleanText(hold.event_id),
    event_type_id: cleanText(hold.event_type_id),
    start_date: date,
    end_date: date,
    exclude_hold_id: cleanText(hold.id)
  }, { staff: byStaff });
  const policy = asObject(availability.policy) as CustomerSchedulingPolicy;
  if (!byStaff) assertChangeInTime(current, policy);
  if (!policy.enabled || !asArray(policy.actions).map(cleanText).includes("reschedule")) throw forbidden("customer_rescheduling_disabled", "This appointment cannot be rescheduled online.");
  if (Number(policy.max_reschedules) >= 0 && history.filter((entry) => cleanText(entry.action) === "customer_rescheduled").length >= Number(policy.max_reschedules)) {
    throw forbidden("appointment_reschedule_limit", "This appointment has reached its online rescheduling limit. Please contact the team.");
  }
  const slot = availability.slots.find((entry) => cleanText(asObject(entry).start_at) === cleanText(hold.start_at) && asObject(entry).available === true);
  if (!slot) throw conflict("appointment_slot_unavailable", "That appointment time was just taken. Choose another time.");
  const resourceKey = cleanText(hold.resource_key);
  const now = new Date().toISOString();
  const request: JsonObject = {
    id: `reschedule_${randomUUID()}`,
    status: "pending",
    original_start_at: cleanText(current.start_at),
    original_end_at: cleanText(current.end_at),
    requested_start_at: cleanText(hold.start_at),
    requested_end_at: cleanText(hold.end_at),
    resource_key: resourceKey,
    resource: asArray(asObject(slot).candidates).map(asObject).find((entry) => cleanText(entry.resource_key) === resourceKey) || {},
    requested_at: now,
    source: cleanText(meta.source) || cleanText(hold.source) || "customer_portal",
    actor: cleanText(meta.actor) || "customer"
  };
  const approvalRequired = policy.reschedule_approval === "required" && !byStaff;
  if (approvalRequired) {
    const nextEvent = {
      ...current,
      reschedule_request: request,
      schedule_history: [...history, { action:"customer_reschedule_requested", from_start_at:cleanText(current.start_at), to_start_at:cleanText(hold.start_at), source:request.source, actor:request.actor, request_id:request.id, at:now }]
    };
    events[index] = nextEvent;
    await upsertDocument(orgId, "projects", {
      id: cleanText(document.id),
      expected_revision: Number(document.revision || 0),
      data: { ...data, events, updated_at: now },
      metadata: document.metadata
    }, { replace: true });
    (await deleteSlotHold(cleanText(hold.id)));
    await createRescheduleStaffArtifacts(orgId, cleanText(hold.branch_id), cleanText(hold.project_id), data, nextEvent, request, policy);
    return { ok:true, status:"pending_approval", event:nextEvent, project_id:hold.project_id, hold_id:hold.id, request, message:policyMessage(policy, "requested", appointmentTimeLabel(hold.start_at, availability.timezone)) };
  }
  const nextEvent = applyAssignment({
    ...current,
    start_at: cleanText(hold.start_at),
    end_at: cleanText(hold.end_at),
    status: "scheduled",
    rescheduled_at: now,
    rescheduled_from: cleanText(current.start_at),
    schedule_history: [...history, {
      action: "customer_rescheduled",
      from_start_at: cleanText(current.start_at),
      to_start_at: cleanText(hold.start_at),
      source: cleanText(meta.source) || cleanText(hold.source) || "customer_portal",
      actor: cleanText(meta.actor) || "customer",
      request_id: cleanText(request.id),
      at: now
    }],
    confirmation: {
      ...asObject(current.confirmation),
      status: asObject(current.confirmation).required === true ? "pending" : "not_required",
      confirmed_at: "",
      declined_at: "",
      response_text: ""
    }
  }, resourceKey, asArray(asObject(slot).candidates).map(asObject));
  events[index] = nextEvent;
  await upsertDocument(orgId, "projects", {
    id: cleanText(document.id),
    expected_revision: Number(document.revision || 0),
    data: { ...data, events, updated_at: new Date().toISOString() },
    metadata: document.metadata
  }, { replace: true });
  (await deleteSlotHold(cleanText(hold.id)));
  await createRescheduleStaffArtifacts(orgId, cleanText(hold.branch_id), cleanText(hold.project_id), data, nextEvent, { ...request, status:"approved" }, policy);
  try {
    const { syncAppointmentConfirmation } = await import("./service.js");
    const confirmation = await syncAppointmentConfirmation(orgId, cleanText(hold.branch_id), cleanText(hold.project_id), nextEvent, data);
    // An appointment that was explicitly confirmation-required stays pending
    // after a move even if the company later disabled the global default.
    if (asObject(current.confirmation).required !== true || asObject(confirmation).required === true) nextEvent.confirmation = confirmation;
  } catch { /* The reschedule remains valid; the confirmation tick can reconcile later. */ }
  return { ok: true, status:"committed", event: nextEvent, project_id: hold.project_id, hold_id: hold.id };
}

export async function reviewAppointmentReschedule(orgId: string, projectId: string, eventId: string, decision: "approved" | "declined", meta: JsonObject = {}) {
  const document = await readDocument(orgId, "projects", projectId);
  const data = asObject(document.data);
  const events = asArray(data.events).map(asObject);
  const index = events.findIndex((event) => cleanText(event.id) === eventId);
  if (index < 0) throw notFound("appointment_not_found", "The appointment is no longer available.");
  const current = events[index]!;
  const request = asObject(current.reschedule_request);
  if (cleanText(request.status) !== "pending") throw conflict("reschedule_review_not_pending", "This appointment does not have a change waiting for review.");
  const branchId = cleanText(meta.branch_id || data.branch_id || "default") || "default";
  const availability = await appointmentAvailability(orgId, branchId, {
    project_id: projectId,
    event_id: eventId,
    event_type_id: cleanText(current.event_type_default_id || current.type_id),
    start_date: localDateKey(new Date(cleanText(request.requested_start_at)), await resolveOrganizationTimezone(orgId, branchId)),
    end_date: localDateKey(new Date(cleanText(request.requested_start_at)), await resolveOrganizationTimezone(orgId, branchId)),
    exclude_reschedule_request_id: cleanText(request.id)
  }, { staff: true });
  const policy = asObject(availability.policy) as CustomerSchedulingPolicy;
  const now = new Date().toISOString();
  let nextEvent: JsonObject;
  if (decision === "approved") {
    const slot = availability.slots.find((entry) => cleanText(asObject(entry).start_at) === cleanText(request.requested_start_at) && asObject(entry).available === true);
    if (!slot) throw conflict("appointment_slot_unavailable", "That requested time is no longer available. Decline the request or ask the customer to choose another time.");
    nextEvent = applyAssignment({
      ...current,
      start_at: cleanText(request.requested_start_at),
      end_at: cleanText(request.requested_end_at),
      status: "scheduled",
      rescheduled_at: now,
      rescheduled_from: cleanText(request.original_start_at),
      reschedule_request: { ...request, status:"approved", reviewed_at:now, reviewed_by:cleanText(meta.actor), review_note:cleanText(meta.note) },
      schedule_history: [...asArray(current.schedule_history).map(asObject), { action:"customer_reschedule_approved", from_start_at:cleanText(request.original_start_at), to_start_at:cleanText(request.requested_start_at), request_id:cleanText(request.id), actor:cleanText(meta.actor), at:now }],
      confirmation: { ...asObject(current.confirmation), status:asObject(current.confirmation).required === true ? "pending" : "not_required", confirmed_at:"", declined_at:"", response_text:"" }
    }, cleanText(request.resource_key), asArray(asObject(slot).candidates).map(asObject));
  } else {
    nextEvent = {
      ...current,
      reschedule_request: { ...request, status:"declined", reviewed_at:now, reviewed_by:cleanText(meta.actor), review_note:cleanText(meta.note) },
      schedule_history: [...asArray(current.schedule_history).map(asObject), { action:"customer_reschedule_declined", from_start_at:cleanText(request.original_start_at), to_start_at:cleanText(request.requested_start_at), request_id:cleanText(request.id), actor:cleanText(meta.actor), at:now }]
    };
  }
  events[index] = nextEvent;
  await upsertDocument(orgId, "projects", { id:projectId, expected_revision:Number(document.revision || 0), data:{ ...data, events, updated_at:now }, metadata:document.metadata }, { replace:true });
  await resolveRescheduleReviewTodo(orgId, projectId, cleanText(request.id), decision, cleanText(meta.actor));
  const customer_deliveries = await sendRescheduleDecision(orgId, branchId, projectId, request, policy, decision === "approved");
  if (decision === "approved") {
    try { const { syncAppointmentConfirmation } = await import("./service.js"); await syncAppointmentConfirmation(orgId, branchId, projectId, nextEvent, data); } catch { /* reconciliation will retry */ }
  }
  return { ok:true, status:decision, event:nextEvent, project_id:projectId, request:{ ...request, status:decision }, customer_deliveries };
}

export async function cancelAppointmentRescheduleRequest(orgId: string, projectId: string, eventId: string, meta: JsonObject = {}) {
  const document = await readDocument(orgId, "projects", projectId);
  const data = asObject(document.data);
  const events = asArray(data.events).map(asObject);
  const index = events.findIndex((event) => cleanText(event.id) === eventId);
  if (index < 0) throw notFound("appointment_not_found", "The appointment is no longer available.");
  const current = events[index]!;
  const request = asObject(current.reschedule_request);
  if (cleanText(request.status) !== "pending") throw conflict("reschedule_request_not_pending", "This appointment change can no longer be canceled.");
  const branchId = cleanText(meta.branch_id || data.branch_id || "default") || "default";
  const policy = await eventSchedulingPolicy(orgId, branchId, data, current);
  const now = new Date().toISOString();
  const canceledRequest = { ...request, status:"canceled", canceled_at:now, canceled_by:cleanText(meta.actor) || "customer" };
  const nextEvent = {
    ...current,
    reschedule_request:canceledRequest,
    schedule_history:[...asArray(current.schedule_history).map(asObject), {
      action:"customer_reschedule_request_canceled",
      from_start_at:cleanText(request.original_start_at),
      to_start_at:cleanText(request.requested_start_at),
      request_id:cleanText(request.id),
      source:cleanText(meta.source) || "customer_portal",
      actor:cleanText(meta.actor) || "customer",
      at:now
    }]
  };
  events[index] = nextEvent;
  await upsertDocument(orgId, "projects", { id:projectId, expected_revision:Number(document.revision || 0), data:{ ...data, events, updated_at:now }, metadata:document.metadata }, { replace:true });
  await resolveRescheduleReviewTodo(orgId, projectId, cleanText(request.id), "canceled", cleanText(meta.actor) || "customer");
  if (policy.reschedule_staff_notification) {
    try {
      const timezone = await resolveOrganizationTimezone(orgId, branchId);
      const { createPlatformNotification } = await import("../platform/api.js");
      await createPlatformNotification(orgId, {
        id:`notification_reschedule_canceled_${cleanText(request.id)}`,
        title:`${customerName(data)} canceled an appointment change request`,
        body:`The request to move ${cleanText(current.title) || "the appointment"} to ${appointmentTimeLabel(request.requested_start_at, timezone)} was canceled. The original appointment remains scheduled.`,
        kind:"appointment_reschedule_canceled",
        channel:"passive",
        push:true,
        manual_dismissible:true,
        branch_id:branchId,
        source:"appointment_rescheduling",
        target_role_ids:policy.reschedule_review_role_ids,
        frontend_action:{ kind:"open_project", project_id:projectId, tab:"schedule", event_id:eventId },
        context:{ project_id:projectId, event_id:eventId, reschedule_request_id:cleanText(request.id) }
      });
    } catch (error) { console.error("appointment reschedule cancellation notification failed", error); }
  }
  return { ok:true, status:"canceled", event:nextEvent, project_id:projectId, request:canceledRequest };
}

/**
 * A customer cancels their visit from the portal (GP-786): only where the policy's `actions` has "cancel" and in time.
 * The visit stays on the project, canceled; its confirmation and reminder are withdrawn and the team is told.
 */
export async function cancelAppointmentByCustomer(orgId: string, projectId: string, eventId: string, meta: JsonObject = {}) {
  const document = await readDocument(orgId, "projects", projectId);
  const data = asObject(document.data);
  const events = asArray(data.events).map(asObject);
  const index = events.findIndex((event) => cleanText(event.id) === eventId);
  if (index < 0) throw notFound("appointment_not_found", "The appointment is no longer available.");
  const current = events[index]!;
  const status = cleanText(current.status).toLowerCase();
  if (["cancelled", "canceled"].includes(status)) return { ok: true, status: "canceled", event: current, project_id: projectId };
  if (["completed", "complete", "done", "unscheduled"].includes(status)) throw conflict("appointment_not_open", "This appointment can no longer be canceled.");
  const branchId = cleanText(meta.branch_id || data.branch_id || "default") || "default";
  const policy = await eventSchedulingPolicy(orgId, branchId, data, current);
  if (!policy.enabled || !policy.actions.includes("cancel")) throw forbidden("customer_cancel_disabled", "This appointment cannot be canceled online.");
  assertChangeInTime(current, policy);
  const now = new Date().toISOString(), requestId = cleanText(asObject(current.reschedule_request).id);
  const pending = cleanText(asObject(current.reschedule_request).status) === "pending";
  const nextEvent: JsonObject = {
    ...current,
    status: "cancelled",
    cancelled_at: now,
    ...(pending ? { reschedule_request: { ...asObject(current.reschedule_request), status: "canceled", canceled_at: now, canceled_by: "customer" } } : {}),
    schedule_history: [...asArray(current.schedule_history).map(asObject), { action: "customer_canceled", from_start_at: cleanText(current.start_at), source: cleanText(meta.source) || "customer_portal", actor: cleanText(meta.actor) || "customer", at: now }]
  };
  events[index] = nextEvent;
  await upsertDocument(orgId, "projects", { id: projectId, expected_revision: Number(document.revision || 0), data: { ...data, events, updated_at: now }, metadata: document.metadata }, { replace: true });
  if (pending && requestId) await resolveRescheduleReviewTodo(orgId, projectId, requestId, "canceled", "customer");
  try { const { syncAppointmentConfirmation } = await import("./service.js"); await syncAppointmentConfirmation(orgId, branchId, projectId, nextEvent, data); } catch { /* the queue skips a canceled visit when it sends */ }
  // A canceled visit is always told: nobody drives to it.
  try {
    const timezone = await resolveOrganizationTimezone(orgId, branchId);
    const { createPlatformNotification } = await import("../platform/api.js");
    await createPlatformNotification(orgId, {
      id: `notification_visit_canceled_${eventId}_${Date.parse(now)}`,
      title: `${customerName(data)} canceled an appointment`,
      body: `${cleanText(current.title) || "The appointment"} on ${appointmentTimeLabel(current.start_at, timezone)} was canceled by the customer.`,
      kind: "appointment_canceled",
      channel: "passive",
      push: true,
      manual_dismissible: true,
      branch_id: branchId,
      source: "appointment_rescheduling",
      target_role_ids: policy.reschedule_review_role_ids,
      frontend_action: { kind: "open_project", project_id: projectId, tab: "schedule", event_id: eventId },
      context: { project_id: projectId, event_id: eventId }
    });
  } catch (error) { console.error("appointment cancellation notification failed", error); }
  return { ok: true, status: "canceled", event: nextEvent, project_id: projectId };
}

/** The policy one visit has: its own, over its work plan's, its event type's and the organization's. */
async function eventSchedulingPolicy(orgId: string, branchId: string, project: JsonObject, event: JsonObject) {
  const { scheduling } = await readSchedulingAvailabilitySettings(orgId, branchId);
  const eventType = asObject(asObject(scheduling.event_types)[cleanText(event.event_type_default_id || event.type_id) || "sales_appointment"]);
  const activeScope = asArray(asObject(project.work_projection).active_instances).map(asObject)[0] || {};
  const scopeTemplateId = cleanText(event.scope_template_id || project.scope_template_id || project.sales_scope_template_id || activeScope.template_id || activeScope.scope_template_id);
  const scopeTemplate = scopeTemplateId ? asObject((await Promise.resolve().then(async () => (await readScopeTemplate(orgId, branchId, scopeTemplateId))).catch(() => null))?.definition) : {};
  return effectiveCustomerSchedulingPolicy({ ...event, customer_scheduling: { ...asObject(scopeTemplate.customer_scheduling), ...asObject(event.customer_scheduling) } }, eventType, scheduling);
}

export function publicSchedulingPolicy(eventValue: unknown, eventTypeValue: unknown, schedulingValue: unknown) {
  const policy = effectiveCustomerSchedulingPolicy(eventValue, eventTypeValue, schedulingValue);
  return {
    enabled: policy.enabled && changeInTime(eventValue, policy),
    actions: policy.actions,
    min_notice_minutes: policy.min_notice_minutes,
    change_notice_minutes: policy.change_notice_minutes,
    booking_horizon_days: policy.booking_horizon_days,
    max_reschedules: policy.max_reschedules,
    assignment_mode: policy.assignment_mode,
    reschedule_approval: policy.reschedule_approval,
    reschedule_customer_notification: policy.reschedule_customer_notification
  };
}

export function slotHoldView(hold: AppointmentSlotHold) {
  return {
    id: hold.id,
    start_at: hold.start_at,
    end_at: hold.end_at,
    expires_at: hold.expires_at,
    resource_key: hold.resource_key
  };
}
