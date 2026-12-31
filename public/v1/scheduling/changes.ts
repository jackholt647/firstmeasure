import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, notFound } from "../platform/errors.js";
import { contentHash } from "../platform/publication/validation.js";
import { openSqlStore, type SqlStore } from "../platform/sql_store.js";
import { deleteDocument, listDocuments, readDocument, type JsonObject } from "../platform/storage.js";
import { env } from "../src/config/env.js";
import { SCHEDULE_MANAGE, assertAppointmentDepartmentPermission, canViewAppointmentDepartment } from "../appointments/department-access.js";
import { addDays, listAvailabilityEntries, loadAvailabilityContext, localDate, localInstant, removeAvailabilityEntry, resolveFor, saveAvailabilityEntry, type AvailabilityEntry, type AvailabilityEntryInput } from "../assignees/availability.js";
import { assignmentPolicyForEventType } from "../workforce/assignability.js";
import { resolveAssignableSubjects } from "../workforce/service.js";
import { eventAssignees, eventDescendants, eventEquipment, eventIsFixed, eventIsLocked, eventIsSpan, eventParentId, eventResources, eventStatus, eventWindow } from "./event-model.js";
import { scheduleIndexReady, type ScheduleOverlay } from "./event-store.js";
import { eventIsAllDay, eventLinks, linkWouldCircle, linkedMoves, shiftLocalDays } from "./links.js";
import { placeChildren } from "./placement.js";
import { MAX_ROSTER_EVENTS, readEventRosters } from "./roster.js";
import type { AssigneeRecord } from "../assignees/contract.js";
import { eventTypeId, itemKind, readScheduleRangeItems, scheduleContext, waitingPiles, type ScheduleContext, type ScheduleProject, eventFinished } from "./schedule.js";

/**
 * Changing the schedule: everything a person does by hand, for the assistant, the widgets and outside agents
 * (docs/architecture/schedule-views.md, "Changing the published schedule").
 *
 * `planScheduleChanges` works out what a set of changes does (what sits under an item and what is linked to it moves
 * too) and what is wrong with it, and saves nothing. `applyScheduleChanges` makes the same plan again and saves it
 * through the ordinary event writers as the person, so every rule, notice and history entry is the usual one; if one
 * save is refused the ones before it are taken back. `undoScheduleChanges` puts back what one apply changed.
 */
const text = (value: unknown) => String(value ?? "").trim();
const obj = (value: unknown): JsonObject => (value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const iso = (at: number) => new Date(at).toISOString();
const MINUTE = 60_000;

// ---- What can be asked ----
const id = z.string().trim().min(1).max(300), keys = z.array(z.string().trim().min(1).max(240)).max(50);
const when = z.string().trim().refine((value) => /^\d{4}-\d{2}-\d{2}$/.test(value) || (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && Number.isFinite(Date.parse(value))), "Use YYYY-MM-DD for a whole day, or YYYY-MM-DDTHH:MM in the company's time.");
export const scheduleChangeSchema = z.object({
  /** The item: an event id, or the id of a row that waits. Left out with `create`, or to place a project's waiting work. */
  id: id.optional(),
  project_id: z.string().trim().max(200).optional(),
  /** A date places it on whole days; a time gives it that time. A time without an offset is the company's. Its length stays. */
  start: when.optional(),
  /** A date is the last day, included. */
  end: when.optional(),
  minutes: z.number().int().min(5).max(60 * 24 * 365).optional(),
  all_day: z.boolean().optional(),
  /** Moves it by whole days, keeping its time. */
  by_days: z.number().int().min(-730).max(730).optional(),
  /** Back to waiting: no date. */
  unschedule: z.literal(true).optional(),
  add: keys.optional(), remove: keys.optional(),
  /** Who is on it instead of everyone now. Empty: nobody. */
  assignees: keys.optional(),
  /** Starts after these items of the same project. */
  after: z.array(z.object({ id, type: z.enum(["finish_to_start", "start_to_start", "finish_to_finish"]).optional(), lag_minutes: z.number().int().optional() }).strict()).max(20).optional(),
  not_after: z.array(id).max(20).optional(),
  locked: z.boolean().optional(),
  /** A person says the work is done, or that it is not after all. Pays nobody and closes nothing. */
  finished: z.boolean().optional(),
  /** Linked items stay where they are. */
  leave_linked: z.boolean().optional(),
  create: z.object({ title: z.string().trim().min(1).max(200), type_id: z.string().trim().max(120).optional(), notes: z.string().trim().max(4000).optional() }).strict().optional(),
  delete: z.literal(true).optional(),
  /** An assignee is off for whole days (`until` included), or works again after all. Nothing they are on is moved. */
  day_off: z.object({ assignee: z.string().trim().min(1).max(240), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), off: z.boolean().optional(), reason: z.string().trim().max(300).optional() }).strict().optional(),
  /** The revision the change was decided on; a newer one refuses it. */
  revision: z.number().int().nonnegative().optional()
}).strict().refine((change) => !!change.id || !!change.create || !!change.project_id || !!change.day_off, "Name the item, or the project whose waiting work is placed.");
export const scheduleChangesSchema = z.object({ changes: z.array(scheduleChangeSchema).min(1).max(100), label: z.string().trim().max(200).optional() }).strict();
export type ScheduleChange = z.infer<typeof scheduleChangeSchema>;

export type HeldSide = { start: string; end: string; all_day: boolean; when: string; assignees: Array<{ key: string; name: string }>; equipment: string[]; after: string[]; locked: boolean; finished: boolean };
export type PlannedChange = { id: string; project_id: string; kind: string; title: string; project_title: string; because: "asked" | "under" | "linked"; action: "added" | "removed" | "changed"; before: HeldSide | null; after: HeldSide | null };
export type PlanNote = { code: string; message: string; event_id: string };
export type PlannedDayOff = { assignee: string; name: string; from: string; until: string; off: boolean; reason: string; when: string };
export type SchedulePlan = { timezone: string; label: string; changes: PlannedChange[]; days_off: PlannedDayOff[]; warnings: PlanNote[]; problems: PlanNote[]; can_apply: boolean; signature: string };

// ---- What an item holds: the fields a schedule change can touch ----
const HELD = ["start_at", "end_at", "all_day", "schedule_granularity", "duration_minutes", "status", "completed_at", "resource_refs", "assigned_user_ids", "assigned_users", "assigned_user_id", "assigned_user_name", "assignee_label", "depends_on", "locked", "schedule_locked", "schedule_lock", "parent_event_id", "placement"] as const;
const heldFields = (event: JsonObject): JsonObject => Object.fromEntries(HELD.map((field) => [field, event[field] === undefined ? null : structuredClone(event[field])])) as JsonObject;
const whoKeys = (event: JsonObject) => [...new Set([...eventAssignees(event).map((ref) => `${ref.kind}:${ref.id}`), ...list(event.assigned_user_ids).map((entry) => `organization_user:${text(entry)}`)])].sort();
const datesKey = (event: JsonObject) => { const window = eventWindow(event); return window ? `${window.start}-${window.end}-${event.all_day === true}` : ""; };
const restKey = (event: JsonObject) => JSON.stringify([whoKeys(event), eventEquipment(event).map((ref) => ref.id).sort(), eventLinks(event).map((link) => [link.event_id, link.type, link.lag_minutes]).sort(), eventIsLocked(event), eventFinished(event) === true]);
const heldKey = (event: JsonObject | null | undefined) => (event ? `${datesKey(event)}|${restKey(event)}` : "");

// ---- The schedule while a plan is made ----
type Slot = { id: string; projectId: string; before: JsonObject | null; because: PlannedChange["because"] };
class Working {
  projects = new Map<string, { project: ScheduleProject; before: JsonObject[]; events: JsonObject[] }>();
  calendar = new Map<string, { before: JsonObject | null; event: JsonObject | null }>();
  touched = new Map<string, PlannedChange["because"]>();
  constructor(readonly ctx: ScheduleContext) {}
  async openProject(projectId: string) {
    const open = this.projects.get(projectId);
    if (open) return open;
    const document = await readDocument(this.ctx.auth.orgId, "projects", projectId).catch(() => null);
    const project = document ? await this.ctx.project(projectId, document.data) : null;
    if (!project) return null;
    const events = list(project.data.events).map((event) => ({ ...obj(event), project_id: projectId } as JsonObject));
    const entry = { project, before: events, events: events.map((event) => ({ ...event })) };
    this.projects.set(projectId, entry);
    return entry;
  }
  /** An event wherever it is stored, or null when the person may not see it. */
  async find(eventId: string, projectId = ""): Promise<{ event: JsonObject; projectId: string } | null> {
    for (const [at, entry] of this.projects) { const event = entry.events.find((candidate) => text(candidate.id) === eventId); if (event && (!projectId || projectId === at)) return { event, projectId: at }; }
    const held = this.calendar.get(eventId);
    if (held?.event) return { event: held.event, projectId: "" };
    const at = projectId || await projectOfEvent(this.ctx.auth.orgId, eventId);
    if (at) {
      const event = (await this.openProject(at))?.events.find((candidate) => text(candidate.id) === eventId);
      return event && canViewAppointmentDepartment(this.ctx.auth, event) ? { event, projectId: at } : null;
    }
    const document = await readDocument(this.ctx.auth.orgId, "calendar_events", eventId).catch(() => null);
    if (!document || !canViewAppointmentDepartment(this.ctx.auth, document.data)) return null;
    const event = { ...document.data, id: document.id } as JsonObject;
    this.calendar.set(eventId, { before: event, event: { ...event } });
    return { event: this.calendar.get(eventId)!.event!, projectId: "" };
  }
  eventsOf(projectId: string, event: JsonObject) { return projectId ? this.projects.get(projectId)!.events : [event]; }
  put(projectId: string, event: JsonObject, because: PlannedChange["because"]) {
    const eventId = text(event.id), slot = `${projectId}:${eventId}`;
    if (projectId) { const entry = this.projects.get(projectId)!; entry.events = entry.events.some((candidate) => text(candidate.id) === eventId) ? entry.events.map((candidate) => (text(candidate.id) === eventId ? event : candidate)) : [...entry.events, event]; }
    else this.calendar.set(eventId, { before: this.calendar.get(eventId)?.before || null, event });
    if (this.touched.get(slot) !== "asked") this.touched.set(slot, because);
  }
  drop(projectId: string, eventId: string) {
    if (projectId) { const entry = this.projects.get(projectId)!; entry.events = entry.events.filter((event) => text(event.id) !== eventId).map((event) => (eventParentId(event) === eventId ? { ...event, parent_event_id: "", placement: null } : event)); }
    else this.calendar.set(eventId, { before: this.calendar.get(eventId)?.before || null, event: null });
    this.touched.set(`${projectId}:${eventId}`, "asked");
  }
  slots(): Array<Slot & { after: JsonObject | null }> {
    return [...this.touched].map(([slot, because]) => {
      const at = slot.indexOf(":"), projectId = slot.slice(0, at), eventId = slot.slice(at + 1), same = (event: JsonObject) => text(event.id) === eventId;
      const entry = projectId ? this.projects.get(projectId)! : null, held = this.calendar.get(eventId);
      return { id: eventId, projectId, because, before: (entry ? entry.before.find(same) : held?.before) || null, after: (entry ? entry.events.find(same) : held?.event) || null };
    }).filter((slot) => heldKey(slot.before) !== heldKey(slot.after));
  }
  overlay(): ScheduleOverlay {
    return { projects: new Map([...this.projects].map(([at, entry]) => [at, { title: entry.project.title, data: entry.project.data, events: entry.events }])), calendar: new Map([...this.calendar].map(([at, entry]) => [at, entry.event])) };
  }
}
async function projectOfEvent(orgId: string, eventId: string): Promise<string> {
  if (await scheduleIndexReady()) return (await import("./schedule-postgres.js")).projectOfScheduleEvent(orgId, eventId);
  return (await listDocuments(orgId, "projects")).find((document) => list(document.data.events).some((event) => text(obj(event).id) === eventId))?.id || "";
}

// ---- Planning ----
class Problem extends Error { constructor(readonly code: string, message: string) { super(message); } }
const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
function instantOf(value: string, timezone: string) {
  if (isDay(value)) return localInstant(value, 0, timezone);
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return Date.parse(value);
  const [date = "", clock = ""] = value.split("T"), [hour, minute] = clock.split(":").map(Number);
  return localInstant(date, (hour || 0) * 60 + (minute || 0), timezone);
}
/** "Thu, Oct 22, 2:00 to 4:00 PM" in the company's time, for a person (or a model) to read. */
export function whenText(event: { start: string; end: string; all_day: boolean }, timezone: string) {
  if (!event.start) return "no date";
  const start = Date.parse(event.start), end = Date.parse(event.end), date = (at: number) => new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", month: "short", day: "numeric", ...(new Date(at).getUTCFullYear() !== new Date().getUTCFullYear() ? { year: "numeric" as const } : {}) }).format(at);
  const clock = (at: number) => new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" }).format(at);
  if (event.all_day) { const last = Math.max(start, end - MINUTE); return localDate(start, timezone) === localDate(last, timezone) ? date(start) : `${date(start)} to ${date(last)}`; }
  return localDate(start, timezone) === localDate(end, timezone) ? `${date(start)}, ${clock(start)} to ${clock(end)}` : `${date(start)}, ${clock(start)} to ${date(end)}, ${clock(end)}`;
}

/** The new range of an item, or null when the change does not move it. */
function nextRange(change: ScheduleChange, event: JsonObject, timezone: string): { start: number; end: number; all_day: boolean } | null {
  const window = eventWindow(event);
  if (change.by_days && !change.start) {
    if (!window) throw new Problem("no_date", "It has no date yet, so it cannot be moved by days. Give the day.");
    return { start: shiftLocalDays(window.start, change.by_days, timezone), end: shiftLocalDays(window.end, change.by_days, timezone), all_day: eventIsAllDay(event, timezone) };
  }
  if (!change.start && !change.end && !change.minutes && change.all_day === undefined) return null;
  if (!change.start && !window) throw new Problem("start_required", "Say which day it starts.");
  const wasAllDay = window ? eventIsAllDay(event, timezone) : event.all_day !== false && text(event.schedule_granularity) !== "time";
  // Work that had no date takes whole days unless a time is given; a visit keeps its time of day when only the day is.
  const keepsClock = !!change.start && isDay(change.start) && !!window && !wasAllDay && change.all_day !== true;
  const allDay = change.all_day ?? (change.start ? isDay(change.start) && !keepsClock : wasAllDay);
  let start = change.start ? instantOf(change.start, timezone) : window!.start;
  if (keepsClock) start = shiftLocalDays(window!.start, Math.round((Date.parse(`${change.start}T00:00:00Z`) - Date.parse(`${localDate(window!.start, timezone)}T00:00:00Z`)) / 86_400_000), timezone);
  if (allDay) start = localInstant(localDate(start, timezone), 0, timezone);
  const held = Number(event.duration_minutes) || (window ? Math.round((window.end - window.start) / MINUTE) : 0);
  let end: number;
  if (change.end) end = isDay(change.end) ? localInstant(addDays(change.end, allDay ? 1 : 0), allDay ? 0 : 1439, timezone) : instantOf(change.end, timezone);
  else if (allDay) end = localInstant(addDays(localDate(start, timezone), Math.max(1, Math.round((change.minutes || held || 1440) / 1440))), 0, timezone);
  else end = start + (change.minutes || (held && !(wasAllDay && held >= 1440) ? held : itemKind(event) === "job" ? 480 : 60)) * MINUTE;
  if (allDay && end !== localInstant(localDate(end, timezone), 0, timezone)) end = localInstant(addDays(localDate(end, timezone), 1), 0, timezone);
  if (!(end > start)) throw new Problem("ends_before_start", "It would end before it starts.");
  return { start, end, all_day: allDay };
}
const withRange = (event: JsonObject, range: { start: number; end: number; all_day: boolean }): JsonObject => ({
  ...event, start_at: iso(range.start), end_at: iso(range.end), all_day: range.all_day, schedule_granularity: range.all_day ? "date" : "time",
  duration_minutes: Math.max(1, Math.round((range.end - range.start) / MINUTE)), status: ["", "unscheduled", "draft"].includes(eventStatus(event)) ? "scheduled" : text(event.status)
});

/** The event with this set of assignees, written the way the page writes them (platform-scheduling assigneeSetPayload). */
function withAssignees(ctx: ScheduleContext, event: JsonObject, wanted: string[]): JsonObject {
  const current = new Map(eventResources(event).map((ref) => [`${ref.kind}:${ref.id}`.toLowerCase(), ref]));
  const split = (key: string) => { const at = key.indexOf(":"); return { kind: key.slice(0, at), id: key.slice(at + 1) }; };
  const nameOf = (key: string) => ctx.people.get(key.toLowerCase())?.name || current.get(key.toLowerCase())?.name || text(obj(list(event.assigned_users).find((user) => text(obj(user).id) === split(key).id)).name);
  const crews = wanted.filter((key) => /^(resource_group|organization_connection):/.test(key)).map((key) => ({ ...(current.get(key.toLowerCase()) || {}), ...split(key), name: nameOf(key), role: "crew" }));
  const people = wanted.filter((key) => key.startsWith("organization_user:")).map((key) => ({ id: split(key).id, name: nameOf(key) }));
  const kept = eventResources(event).filter((ref) => ref.role === "equipment" || ref.role === "operator");
  return {
    ...event, resource_refs: [...crews, ...kept] as unknown as JsonObject[], assigned_user_ids: people.map((person) => person.id), assigned_users: people as unknown as JsonObject[],
    assigned_user_id: people[0]?.id || "", assigned_user_name: people[0]?.name || "", assignee_label: [...crews, ...people].map((entry) => entry.name).filter(Boolean).join(", ")
  };
}
/** The overlap check knows a person by id only where the event does not carry their name. */
const namedMessage = (ctx: ScheduleContext, key: string, message: string) => { const id = key.slice(key.indexOf(":") + 1), name = ctx.people.get(key.toLowerCase())?.name; return id && name && message.startsWith(`${id} `) ? `${name}${message.slice(id.length)}` : message; };
const withEquipment = (event: JsonObject, units: Array<{ id: string; name: string }>): JsonObject => ({ ...event, resource_refs: [...eventResources(event).filter((ref) => ref.role !== "equipment"), ...units.map((unit) => ({ kind: "equipment_unit", id: unit.id, name: unit.name, role: "equipment" }))] as unknown as JsonObject[] });

type Planned = { plan: SchedulePlan; work: Working };
async function makePlan(auth: PlatformAuthContext, input: unknown): Promise<Planned> {
  const parsed = scheduleChangesSchema.parse(input), ctx = await scheduleContext(auth), work = new Working(ctx), { timezone } = ctx;
  const problems: PlanNote[] = [], warnings: PlanNote[] = [];
  const warn = (code: string, message: string, event_id = "") => { if (!warnings.some((entry) => entry.code === code && entry.event_id === event_id && entry.message === message)) warnings.push({ code, message, event_id }); };
  const itemOf = (event: JsonObject, projectId: string) => ctx.item(event, projectId ? work.projects.get(projectId)!.project : null);
  const titleOf = (event: JsonObject, projectId: string) => { const item = itemOf(event, projectId); return item.project_title && item.project_title !== item.title ? `${item.title} (${item.project_title})` : item.title; };
  const allowed = new Map<string, Promise<Awaited<ReturnType<typeof resolveAssignableSubjects>>>>();
  const assignable = (type: string) => { if (!allowed.has(type)) allowed.set(type, resolveAssignableSubjects(auth.orgId, ctx.branchId, assignmentPolicyForEventType(obj(ctx.eventTypes[type]), type), { lean_users: true })); return allowed.get(type)!; };
  const daysOff: PlannedDayOff[] = [];
  const keyOf = (value: string) => (value.toLowerCase() === "me" ? `organization_user:${auth.userId}` : value);

  /** What follows an item whose dates changed: what sits under it, then what is linked to it, then what sits under those. */
  const follow = (projectId: string, eventId: string, leaveLinked: boolean) => {
    if (!projectId) return;
    const entry = work.projects.get(projectId)!;
    const under = (at: string) => {
      const placed = placeChildren(entry.events, at, { timezone, measurements: measurementsOf(entry.project.data, entry.events.find((event) => text(event.id) === at)!) });
      for (const child of placed.updated) work.put(projectId, { ...child, project_id: projectId }, "under");
      for (const child of placed.blocked) warn("under_stays", `${titleOf(child, projectId)} is ${eventIsLocked(child) ? "locked" : "finished"} and stays where it is.`, text(child.id));
    };
    under(eventId);
    const impact = linkedMoves(entry.events, eventId, timezone);
    if (leaveLinked) { if (impact.moved.size) warn("out_of_order", `${[...impact.moved.keys()].map((at) => titleOf(entry.events.find((event) => text(event.id) === at)!, projectId)).join(", ")} will be out of order.`, eventId); return; }
    for (const [at, range] of impact.moved) { const event = entry.events.find((candidate) => text(candidate.id) === at)!; work.put(projectId, withRange(event, { ...range, all_day: eventIsAllDay(event, timezone) }), "linked"); }
    for (const at of impact.moved.keys()) under(at);
    for (const stuck of impact.blocked) warn("linked_stays", `${titleOf(stuck.event, projectId)} is linked to it but ${stuck.reason === "locked" ? "locked" : "finished"}, so it stays and is now out of order.`, text(stuck.event.id));
  };

  const leaving: Array<{ person: AssigneeRecord; start: number; end: number }> = [];
  for (const change of parsed.changes) {
    if (change.day_off) {
      const { from, until = from, off = true, reason = "" } = change.day_off, key = keyOf(change.day_off.assignee), person = ctx.people.get(key.toLowerCase());
      const refuse = (code: string, message: string) => problems.push({ code, message, event_id: "" });
      if (!person) { refuse("assignee_unknown", `${key} is not a person, crew or company you can schedule.`); continue; }
      if (!hasPermission(auth, "manage_schedule")) { refuse("not_allowed", "You cannot change who is off."); continue; }
      if (until < from || until > addDays(from, 92)) { refuse("invalid_days", "Give the first and the last day, at most three months apart."); continue; }
      const start = localInstant(from, 0, timezone), end = localInstant(addDays(until, 1), 0, timezone);
      if (!off) {
        const resolved = resolveFor(await loadAvailabilityContext(auth.orgId, ctx.branchId, timezone), person.key, { from: iso(start), until: iso(end) }), wider = (resolved?.off || []).find((entry) => entry.source === "block" && entry.target?.kind !== "assignee");
        if (wider) { refuse("off_with_others", `${person.name} is off then with others (${wider.reason}); that is changed in People, Availability.`); continue; }
      }
      const days = whenText({ start: iso(start), end: iso(end), all_day: true }, timezone);
      daysOff.push({ assignee: person.key, name: person.name, from, until, off, reason, when: days });
      if (off) leaving.push({ person, start, end });
      continue;
    }
    let eventId = text(change.id).replace(/^(?:event|child):/, ""), projectId = text(change.project_id);
    try {
      // ---- Which item ----
      let found: { event: JsonObject; projectId: string } | null = null, placedPile = false;
      const waiting = /^(bundle|project):([^:]+)(?::(.+))?$/.exec(eventId);
      if (change.create) {
        if (projectId && !(await work.openProject(projectId))) throw new Problem("project_not_found", "That project is not available.");
        const type = change.create.type_id || (projectId ? "project_work" : "custom"), made = `${projectId ? "event" : "floating"}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
        found = { projectId, event: { id: made, type_id: type, event_type_id: type, event_type_default_id: type, title: change.create.title, ...(change.create.notes ? { notes: change.create.notes, description: change.create.notes } : {}), status: "unscheduled", start_at: "", end_at: "", all_day: true, project_id: projectId, branch_id: ctx.branchId, resource_refs: [], source: "platform_scheduling", ...(projectId ? {} : { floating_event: true }) } };
        if (!projectId && !change.start) throw new Problem("start_required", "Say when it is.");
      } else if (waiting || (!eventId && projectId)) {
        projectId = waiting?.[2] || projectId;
        if (!(await work.openProject(projectId))) throw new Problem("project_not_found", "That project is not available.");
        const piles = await waitingPiles(ctx, projectId), pile = waiting ? piles.find((entry) => entry.row.id === eventId) : piles.length === 1 ? piles[0] : null;
        if (!pile && piles.length > 1) throw new Problem("which_one", `Several things wait on this project: ${piles.map((entry) => `${entry.row.title} (${entry.row.id})`).join(", ")}. Name one.`);
        if (!pile) throw new Problem("nothing_waiting", "Nothing on this project is waiting to be scheduled.");
        if (pile.primary) found = await work.find(text(pile.primary.id), projectId);
        else found = { projectId, event: { id: `event_${contentHash([auth.orgId, projectId, "sold_work"]).slice(0, 16)}`, type_id: "project_work", event_type_id: "project_work", event_type_default_id: "project_work", title: pile.row.title, status: "unscheduled", start_at: "", end_at: "", all_day: true, project_id: projectId, resource_refs: [], source: "platform_scheduling" } };
        if (!change.start) throw new Problem("start_required", "Say which day it starts.");
      } else found = await work.find(eventId, projectId);
      if (!found) throw new Problem("not_found", "That item is not on the schedule any more, or you cannot see it.");
      ({ projectId } = found);
      let event = found.event;
      eventId = text(event.id);
      const name = titleOf(event, projectId), before = event;
      placedPile = !eventWindow(event);
      try { assertAppointmentDepartmentPermission(auth, event, projectId ? SCHEDULE_MANAGE : "manage_schedule"); } catch { throw new Problem("not_allowed", `You cannot change ${name}.`); }
      if (change.revision !== undefined && change.revision < (Number(event.event_revision) || 0)) throw new Problem("changed_since", `${name} was changed since. Look again and repeat the change.`);

      if (change.delete) { work.drop(projectId, eventId); continue; }
      // ---- When ----
      const moves = change.unschedule || !!nextRange(change, event, timezone);
      if (moves && eventIsLocked(event) && change.locked !== false) throw new Problem("locked", `${name} is locked. Unlock it to move it.`);
      if (change.locked === false) event = { ...event, locked: false, schedule_locked: false, schedule_lock: { ...obj(event.schedule_lock), locked: false } };
      if (change.unschedule) event = { ...event, start_at: "", end_at: "", status: "unscheduled" };
      else { const range = nextRange(change, event, timezone); if (range) event = withRange(event, range); }
      // ---- Who ----
      const isDelivery = itemKind(event) === "delivery", asked = [...(change.add || []), ...(change.assignees || [])].map(keyOf);
      const units = asked.filter((key) => /^equipment(_unit)?:/.test(key)), named = asked.filter((key) => !units.includes(key));
      if (change.add || change.remove || change.assignees) {
        const gone = new Set((change.remove || []).map((key) => keyOf(key).toLowerCase()));
        if (named.length && isDelivery) throw new Problem("delivery_nobody", `${name} is a delivery; nobody is put on it.`);
        const now = ctx.item(event, projectId ? work.projects.get(projectId)!.project : null).assignees.map((entry) => entry.key);
        for (const key of gone) if (!/^equipment/.test(key) && !now.some((held) => held.toLowerCase() === key)) warn("was_not_on", `${ctx.people.get(key)?.name || key} is not on ${name}.`, eventId);
        for (const key of named) if (!ctx.people.has(key.toLowerCase())) throw new Problem("assignee_unknown", `${key} is not a person, crew or company you can schedule.`);
        const next = change.assignees ? named : [...now.filter((key) => !gone.has(key.toLowerCase())), ...named.filter((key) => !now.some((held) => held.toLowerCase() === key.toLowerCase()))];
        const policy = named.length ? await assignable(eventTypeId(event)) : null, may = new Set((policy?.subjects || []).map((subject) => `${text(obj(subject).subject_type)}:${text(obj(subject).id)}`.toLowerCase()));
        const refused = named.filter((key) => !may.has(key.toLowerCase()));
        if (refused.length) throw new Problem("assignee_not_allowed", `${refused.map((key) => ctx.people.get(key.toLowerCase())?.name || key).join(", ")} cannot be put on ${ctx.item(event, null).type.toLowerCase() || "this"}: the company's rules leave them out.`);
        event = withAssignees(ctx, event, next);
        const fleet = eventEquipment(event), keepUnits = change.assignees ? (units.length ? [] : fleet) : fleet.filter((ref) => !gone.has(`equipment:${ref.id}`.toLowerCase()) && !gone.has(`equipment_unit:${ref.id}`.toLowerCase()));
        if (units.length || keepUnits.length !== fleet.length) {
          const { fleetUnits } = await import("../equipment/service.js"), known = units.length ? await fleetUnits(auth.orgId, {}) : [];
          const more = units.map((key) => { const unit = known.find((entry) => text(entry.id) === key.slice(key.indexOf(":") + 1)); if (!unit) throw new Problem("equipment_unknown", `${key} is not one of the company's units.`); return { id: text(unit.id), name: text(unit.name) }; });
          event = withEquipment(event, [...keepUnits.filter((ref) => !more.some((unit) => unit.id === ref.id)), ...more]);
        }
      }
      // ---- Links and lock ----
      if (change.after || change.not_after) {
        if (!projectId) throw new Problem("link_needs_project", "Only items of one project can wait on each other.");
        const drop = new Set(change.not_after || []);
        let links: Array<{ id: string; event_id: string; type: string; lag_minutes: number }> = eventLinks(event).filter((link) => !drop.has(link.event_id));
        for (const link of change.after || []) {
          const events = work.projects.get(projectId)!.events, other = events.find((candidate) => text(candidate.id) === link.id.replace(/^(?:event|child):/, ""));
          if (!other) throw new Problem("link_other_project", "Only items of one project can wait on each other.");
          if (linkWouldCircle(events, eventId, text(other.id))) throw new Problem("link_circle", `${name} and ${titleOf(other, projectId)} would wait on each other.`);
          links = [...links.filter((entry) => entry.event_id !== text(other.id)), { id: `dep_${text(other.id)}`, event_id: text(other.id), type: link.type || "finish_to_start", lag_minutes: link.lag_minutes || 0 }];
          const own = eventWindow(event), first = eventWindow(other);
          if (own && first && (link.type || "finish_to_start") === "finish_to_start" && own.start < first.end) warn("out_of_order", `${name} starts before ${titleOf(other, projectId)} ends.`, eventId);
        }
        event = { ...event, depends_on: links as unknown as JsonObject[] };
      }
      if (change.locked === true && !eventIsLocked(event)) event = { ...event, locked: true, schedule_locked: true, schedule_lock: { ...obj(event.schedule_lock), locked: true, reason: "manual" } };
      if (change.finished !== undefined && (eventFinished(event) === true) !== change.finished) {
        if (change.finished && !eventWindow(event)) throw new Problem("not_scheduled", `${name} has no date yet.`);
        event = { ...event, status: change.finished ? "completed" : "scheduled", completed_at: change.finished ? new Date().toISOString() : "" };
      }
      work.put(projectId, event, "asked");
      if (datesKey(before) !== datesKey(event)) follow(projectId, eventId, change.leave_linked === true);
      // An assignee picked for a pile goes onto the work under it that nobody holds yet.
      if (projectId && placedPile && moves && named.length) for (const child of eventDescendants(work.projects.get(projectId)!.events, eventId)) if (itemKind(child) === "job" && !eventIsSpan(child) && !eventIsFixed(child) && !whoKeys(child).length) work.put(projectId, withAssignees(ctx, child, named), "under");
      // ---- What a person would want to know ----
      const window = eventWindow(event);
      if (moves && window && window.end < Date.now()) warn("past", `${name} would be in the past.`, eventId);
      if (moves && text(event.recurrence_series_id)) warn("repeats", `${name} repeats; only this one changes.`, eventId);
      if (moves && ["confirmed", "sent"].includes(text(obj(event.confirmation).status)) && obj(event.confirmation).required !== false) warn("customer_confirmed", text(obj(event.confirmation).status) === "confirmed" ? `The customer confirmed the old time of ${name}; they are asked again.` : `The customer was already asked to confirm the old time of ${name}; they are asked again.`, eventId);
      if (change.unschedule && projectId) { const waits = work.projects.get(projectId)!.events.filter((other) => eventWindow(other) && eventLinks(other).some((link) => link.event_id === eventId)); if (waits.length) warn("others_wait", `${waits.map((other) => titleOf(other, projectId)).join(", ")} ${waits.length === 1 ? "waits" : "wait"} on it and ${waits.length === 1 ? "keeps its date" : "keep their dates"}.`, eventId); }
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      problems.push({ code: error.code, message: error.message, event_id: eventId });
    }
  }

  // ---- Who is on two things, off, or missing, with every planned move in place ----
  const slots = work.slots();
  // What somebody is still on once they are off: what this plan gives to somebody else, or moves away, is not.
  for (const { person, start, end } of leaving) {
    const reaches = new Set([person.key.toLowerCase(), ...[...ctx.people.values()].filter((record) => person.kind === "organization_user" && record.members.some((member) => member.user_id === person.ref.id)).map((record) => record.key.toLowerCase())]);
    const planned = new Set(slots.map((slot) => slot.id)), { items } = await readScheduleRangeItems(ctx, { from: start, until: end });
    const then = slots.filter((slot) => slot.after && eventWindow(slot.after)).map((slot) => itemOf(slot.after!, slot.projectId)).filter((item) => Date.parse(item.start) < end && Date.parse(item.end) > start);
    for (const item of [...items.filter((entry) => !planned.has(entry.id)), ...then]) if (item.assignees.some((held) => reaches.has(held.key.toLowerCase()))) warn("still_on", `${person.name} is on ${item.title}${item.project_title && item.project_title !== item.title ? ` (${item.project_title})` : ""}, ${whenText(item, timezone)}. It stays where it is.`, item.id);
  }
  const checked = slots.filter((slot) => slot.after && eventWindow(slot.after) && (datesKey(slot.after) !== (slot.before ? datesKey(slot.before) : "") || !slot.before || whoKeys(slot.after).join() !== whoKeys(slot.before).join())).slice(0, MAX_ROSTER_EVENTS);
  if (checked.length) {
    const rosters = await readEventRosters(auth.orgId, auth, ctx.branchId, { events: checked.map((slot) => ({ ...(slot.projectId ? { project_id: slot.projectId } : {}), event_id: slot.id })), include_children: false }, work.overlay());
    for (const entry of rosters.events) {
      const event = checked.find((slot) => slot.id === entry.event_id)!.after!, name = titleOf(event, entry.project_id), needs = !eventIsSpan(event) && ["job", "visit"].includes(itemKind(event));
      for (const warning of entry.warnings) {
        // A crew with nobody listed in it is still on the work.
        if (warning.accepted || (warning.kind === "nobody_assigned" && (!needs || whoKeys(event).length))) continue;
        const note = { code: warning.kind === "assignee_overlap" ? "double_booked" : warning.kind, message: `${name}: ${namedMessage(ctx, text(warning.assignee_id), warning.message)}`, event_id: entry.event_id };
        if (warning.mode === "block" && note.code === "double_booked") problems.push({ ...note, code: "double_booking_blocked" }); else warn(note.code, note.message, entry.event_id);
      }
      if (needs && !whoKeys(event).length) warn("nobody_assigned", `Nobody is on ${name}.`, entry.event_id);
    }
  }
  const side = (event: JsonObject | null, projectId: string): HeldSide | null => {
    if (!event) return null;
    const item = ctx.item(event, projectId ? work.projects.get(projectId)!.project : null);
    return { start: item.start, end: item.end, all_day: item.all_day, when: whenText(item, timezone), assignees: item.assignees.map((entry) => ({ key: entry.key, name: entry.name })), equipment: item.equipment.map((entry) => entry.name), after: item.depends_on.map((link) => link.id), locked: item.locked, finished: item.finished === true };
  };
  const order = { asked: 0, under: 1, linked: 2 };
  const changes = slots.map((slot): PlannedChange => {
    const event = (slot.after || slot.before)!, item = itemOf(event, slot.projectId);
    return { id: slot.id, project_id: slot.projectId, kind: item.kind, title: item.title, project_title: item.project_title, because: slot.because, action: !slot.before ? "added" : !slot.after ? "removed" : "changed", before: side(slot.before, slot.projectId), after: side(slot.after, slot.projectId) };
  }).sort((a, b) => order[a.because] - order[b.because]);
  if (!changes.length && !daysOff.length && !problems.length) problems.push({ code: "nothing_changes", message: "It is already like that; nothing would change.", event_id: "" });
  const signature = contentHash([changes.map((change) => [change.action === "added" ? "" : change.id, change.project_id, change.action, change.before && { ...change.before, when: "" }, change.after && { ...change.after, when: "" }]), problems.map((entry) => entry.code), daysOff]);
  const plan = { timezone, label: parsed.label || (!changes.length && daysOff.length ? `${daysOff[0]!.name} ${daysOff[0]!.off ? "off" : "working"} ${daysOff[0]!.when}` : labelOf(changes)), changes, days_off: daysOff, warnings, problems, can_apply: !problems.length, signature };
  return { plan, work };
}
const measurementsOf = (project: JsonObject, event: JsonObject): JsonObject => { const scope = obj(project.scope), piece = list(scope.pieces).map(obj).find((entry) => text(entry.id) === text(event?.scope_piece_id)); return { ...obj(scope.measurements), ...obj(project.measurements), ...obj(piece?.measurements) }; };
function labelOf(changes: PlannedChange[]) {
  const asked = changes.filter((change) => change.because === "asked"), first = asked[0];
  if (!first) return "Schedule change";
  if (asked.length > 1) return `${asked.length} schedule changes`;
  const verb = first.action === "added" ? "Add" : first.action === "removed" ? "Remove" : !first.before?.start && first.after?.start ? "Schedule" : first.before?.start && !first.after?.start ? "Take off the schedule:" : first.before?.start !== first.after?.start || first.before?.end !== first.after?.end ? "Move" : first.before?.finished !== first.after?.finished ? (first.after?.finished ? "Finish" : "Reopen") : "Change";
  return `${verb} ${first.title}`;
}
export async function planScheduleChanges(auth: PlatformAuthContext, input: unknown): Promise<SchedulePlan> { return (await makePlan(auth, input)).plan; }

// ---- Kept plans and changes ----
let database: SqlStore | null = null, databasePath = "";
export async function closeScheduleChangeDatabase() { const old = database; database = null; databasePath = ""; await old?.close(); }
function store() {
  const filename = path.resolve(process.cwd(), env.platformStorageRoot, "schedule-changes.sqlite");
  if (database && databasePath === filename) return database;
  void closeScheduleChangeDatabase(); databasePath = filename;
  database = openSqlStore({ id: "schedule_changes", filename, schemaVersion: 1, initialize: async (db) => {
    await db.exec(`CREATE TABLE IF NOT EXISTS schedule_change_sets (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, user_id TEXT NOT NULL, state TEXT NOT NULL, turn_id TEXT NOT NULL DEFAULT '', label TEXT NOT NULL DEFAULT '',
      input_json TEXT NOT NULL DEFAULT '{}', signature TEXT NOT NULL DEFAULT '', sides_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    await db.exec("CREATE INDEX IF NOT EXISTS schedule_change_sets_age ON schedule_change_sets(organization_id, updated_at)");
  } });
  return database;
}
/** A plan can be answered, and a change taken back, for a week. */
const UNDO_DAYS = 7;
type StoredSet = { id: string; user_id: string; state: string; turn_id: string; label: string; input: unknown; signature: string; sides: Side[]; days: DayStep[] };
async function readSet(auth: PlatformAuthContext, setId: string): Promise<StoredSet> {
  const row = await store().prepare("SELECT * FROM schedule_change_sets WHERE id=? AND organization_id=?").get(setId, auth.orgId);
  if (!row || text(row.user_id) !== auth.userId) throw notFound("schedule_change_not_found", "That schedule change is not available.");
  return { id: text(row.id), user_id: text(row.user_id), state: text(row.state), turn_id: text(row.turn_id), label: text(row.label), input: JSON.parse(text(row.input_json) || "{}"), signature: text(row.signature), ...(({ items = [], days = [] }: { items?: Side[]; days?: DayStep[] }) => ({ sides: items, days }))(obj(JSON.parse(text(row.sides_json) || "{}")) as { items?: Side[]; days?: DayStep[] }) };
}
/**
 * A plan the person is shown and asked about. `turnId`: the assistant's turn (`<conversation>/<turn>`) that made it, which
 * may not also apply it. Worked out again unchanged while it waits for their answer, it is still that plan (`asked`).
 */
export async function keepSchedulePlan(auth: PlatformAuthContext, input: unknown, turnId = ""): Promise<SchedulePlan & { plan_id: string; asked?: boolean }> {
  const plan = await planScheduleChanges(auth, input);
  if (!plan.can_apply) return { ...plan, plan_id: "" };
  const waiting = turnId.includes("/") ? await latestScheduleChange(auth, turnId.slice(0, turnId.lastIndexOf("/"))) : null;
  if (waiting?.state === "plan" && waiting.turn_id !== turnId && (await readSet(auth, waiting.id)).signature === plan.signature) return { ...plan, plan_id: waiting.id, asked: true };
  const planId = `splan_${randomUUID().replace(/-/g, "")}`, now = new Date().toISOString();
  await store().prepare("DELETE FROM schedule_change_sets WHERE organization_id=? AND updated_at<?").run(auth.orgId, new Date(Date.now() - UNDO_DAYS * 86_400_000).toISOString());
  await store().prepare("INSERT INTO schedule_change_sets(id,organization_id,user_id,state,turn_id,label,input_json,signature,created_at,updated_at) VALUES(?,?,?,'plan',?,?,?,?,?,?)").run(planId, auth.orgId, auth.userId, turnId, plan.label, JSON.stringify(input), plan.signature, now, now);
  return { ...plan, plan_id: planId };
}

/**
 * The latest plan or saved change of a conversation (its turns are `<conversation>/<turn>`), so "yes" and "undo that"
 * need no id carried from one message to the next. A plan is answered within a day.
 */
export async function latestScheduleChange(auth: PlatformAuthContext, conversation: string): Promise<{ id: string; state: "plan" | "applied" | "undone"; label: string; turn_id: string } | null> {
  if (!conversation) return null;
  const row = await store().prepare("SELECT id,state,label,turn_id FROM schedule_change_sets WHERE organization_id=? AND user_id=? AND substr(turn_id,1,?)=? AND updated_at>? ORDER BY updated_at DESC, created_at DESC LIMIT 1")
    .get(auth.orgId, auth.userId, conversation.length + 1, `${conversation}/`, new Date(Date.now() - 86_400_000).toISOString());
  return row ? { id: text(row.id), state: text(row.state) as "plan", label: text(row.label), turn_id: text(row.turn_id) } : null;
}

// ---- Saving ----
type Side = { id: string; project_id: string; before: JsonObject | null; after: JsonObject | null; before_key: string; after_key: string };
/** The event as it is stored now, or null. */
async function storedEvent(orgId: string, projectId: string, eventId: string): Promise<JsonObject | null> {
  const document = await readDocument(orgId, projectId ? "projects" : "calendar_events", projectId || eventId).catch(() => null);
  if (!document) return null;
  if (!projectId) return { ...document.data, id: document.id } as JsonObject;
  return list(document.data.events).map(obj).find((event) => text(event.id) === eventId) || null;
}
async function writeEvent(auth: PlatformAuthContext, projectId: string, eventId: string, fields: JsonObject | null, whole: boolean, expected?: number) {
  const api = await import("../platform/api.js");
  if (!fields) {
    if (projectId) { await api.removeProjectScheduleEvent(auth.orgId, projectId, eventId, auth.userId); return; }
    const event = await storedEvent(auth.orgId, "", eventId);
    if (event) { assertAppointmentDepartmentPermission(auth, event, "manage_schedule"); await deleteDocument(auth.orgId, "calendar_events", eventId); await (await import("../platform/recurrence.js")).recordRecurrenceEventRemoved(auth.orgId, event).catch(() => null); }
    return;
  }
  const { event_revision: _revision, project_id: _project, ...clean } = fields;
  const token = expected === undefined ? {} : { expected_event_revision: expected };
  if (projectId) await api.saveProjectScheduleEvent(auth.orgId, projectId, auth, { branch_id: text(auth.branchId) || "default", ...token, event: { ...clean, id: eventId, ...(clean.locked === false ? { unlock_confirmed: true } : {}) } });
  else await api.saveCalendarEventDocument(auth.orgId, eventId, { id: eventId, data: clean, ...token, metadata: { kind: "calendar_event" } }, whole, auth);
}
/** Takes back saves that were made, last first. Called when a later one was refused. */
async function takeBack(auth: PlatformAuthContext, done: Array<{ projectId: string; id: string; before: JsonObject | null }>) {
  for (const entry of [...done].reverse()) await writeEvent(auth, entry.projectId, entry.id, entry.before ? (await storedEvent(auth.orgId, entry.projectId, entry.id) ? heldFields(entry.before) : entry.before) : null, false).catch((error) => console.error("schedule change could not be taken back", error));
}

// ---- Days off ----
/** One availability entry as it was before and after; either may be missing. */
type DayStep = { before: AvailabilityEntryInput | null; after: AvailabilityEntryInput | null };
const entryInput = (entry: AvailabilityEntry): AvailabilityEntryInput => { const { revision: _revision, updated_at: _at, updated_by_user_id: _by, ...rest } = entry; return rest as AvailabilityEntryInput; };
/** Marks the days, or takes the mark off, the way a click on the day does (libraries/availability toggleDay). */
async function saveDayOff(auth: PlatformAuthContext, asked: PlannedDayOff): Promise<DayStep[]> {
  const steps: DayStep[] = [], target = { kind: "assignee" as const, id: asked.assignee }, own = (await listAvailabilityEntries(auth.orgId)).filter((entry) => entry.target.kind === "assignee" && entry.target.id === asked.assignee);
  const drop = async (entry: AvailabilityEntry) => { await removeAvailabilityEntry(auth.orgId, { id: entry.id }, auth); steps.push({ before: entryInput(entry), after: null }); };
  const add = async (input: AvailabilityEntryInput) => { const saved = await saveAvailabilityEntry(auth.orgId, input, auth); steps.push({ before: null, after: entryInput(saved) }); };
  const dayHours = (day: string) => own.find((entry) => entry.kind === "day_hours" && entry.date === day);
  const days: string[] = [];
  for (let day = asked.from; day <= asked.until; day = addDays(day, 1)) days.push(day);
  if (asked.off) {
    for (const day of days) { const hours = dayHours(day); if (hours) await drop(hours); }
    await add({ kind: "block", target, all_day: true, start_date: asked.from, end_date: asked.until, category: "day_off", reason: asked.reason || "Day off" } as AvailabilityEntryInput);
    return steps;
  }
  // Their own days off that touch these days go; what a longer one covers outside them stays.
  for (const entry of own) {
    const first = entry.kind === "block" && entry.all_day ? text(entry.start_date) : "", last = entry.kind === "block" ? entry.end_date || first : "";
    if (!first || first > asked.until || last < asked.from) continue;
    const { id: _id, ...rest } = entryInput(entry);
    await drop(entry);
    if (first < asked.from) await add({ ...rest, end_date: addDays(asked.from, -1) } as AvailabilityEntryInput);
    if (last > asked.until) await add({ ...rest, start_date: addDays(asked.until, 1), end_date: last } as AvailabilityEntryInput);
  }
  for (const day of days) { const hours = dayHours(day); if (hours) await drop(hours); }
  // Still off because they have no hours that day: they work it after all.
  const context = await loadAvailabilityContext(auth.orgId, text(auth.branchId) || "default");
  for (const day of days) {
    const resolved = resolveFor(context, asked.assignee, { from: iso(localInstant(day, 0, context.timezone)), until: iso(localInstant(addDays(day, 1), 0, context.timezone)) });
    if (resolved && !resolved.available.length) await add({ kind: "day_hours", target, date: day, ranges: [{ start: "00:00", end: "24:00" }] } as unknown as AvailabilityEntryInput);
  }
  return steps;
}
async function saveDaySteps(auth: PlatformAuthContext, steps: DayStep[], forward: boolean) {
  for (const step of forward ? steps : [...steps].reverse()) {
    const from = forward ? step.before : step.after, to = forward ? step.after : step.before;
    if (from?.id) await removeAvailabilityEntry(auth.orgId, { id: from.id }, auth).catch(() => null);
    if (to) await saveAvailabilityEntry(auth.orgId, to, auth);
  }
}

export type AppliedChange = SchedulePlan & { change_id: string; undo: { action: string; input: JsonObject; label: string } };
const undoInfo = (changeId: string, label: string) => ({ action: "schedule.changes.undo", input: { change_id: changeId } as JsonObject, label });
/**
 * Saves a set of changes, or a kept plan. A kept plan is only saved as it was shown: when the schedule has moved on so
 * that it would now do something else, it is refused with what it would do instead.
 */
export async function applyScheduleChanges(auth: PlatformAuthContext, input: { plan_id?: string; changes?: unknown; label?: string }, options: { turnId?: string; mustAsk?: boolean } = {}): Promise<AppliedChange> {
  let ask: unknown = { changes: input.changes, ...(input.label ? { label: input.label } : {}) }, kept: StoredSet | null = null;
  if (input.plan_id) {
    kept = await readSet(auth, input.plan_id);
    if (kept.state !== "plan") throw conflict("schedule_plan_used", "That plan was already saved.");
    if (options.mustAsk && kept.turn_id && kept.turn_id === options.turnId) throw conflict("schedule_plan_not_answered", "Show the plan and wait for the person's answer. It can be saved once they have said yes in their next message.");
    ask = kept.input;
  } else if (options.mustAsk) throw badRequest("schedule_plan_required", "Preview the change first (schedule.changes.preview), show it, and save it by its plan_id once the person says yes.");
  const { plan, work } = await makePlan(auth, ask);
  if (!plan.can_apply) throw conflict("schedule_change_refused", plan.problems.map((entry) => entry.message).join(" "), { problems: plan.problems });
  if (kept && kept.signature !== plan.signature) throw conflict("schedule_plan_outdated", "The schedule changed since this was shown, so nothing was saved. Preview it again.", { changes: plan.changes, warnings: plan.warnings });

  // A parent before what sits under it; children that only follow their parent are placed by its save.
  const depth = (slot: { projectId: string; after: JsonObject | null }) => { let steps = 0, at = slot.after; const events = slot.projectId ? work.projects.get(slot.projectId)!.events : []; while (at && eventParentId(at) && steps < 20) { const parent = eventParentId(at); at = events.find((event) => text(event.id) === parent) || null; steps += 1; } return steps; };
  const slots = work.slots(), changedIds = new Set(slots.map((slot) => slot.id));
  const saves = slots.filter((slot) => !(slot.because === "under" && slot.before && slot.after && restKey(slot.before) === restKey(slot.after))).sort((a, b) => depth(a) - depth(b));
  const before = new Map([...work.projects].flatMap(([projectId, entry]) => entry.before.map((event) => [`${projectId}:${text(event.id)}`, event] as const)));
  for (const [eventId, entry] of work.calendar) if (entry.before) before.set(`:${eventId}`, entry.before);
  const done: Array<{ projectId: string; id: string; before: JsonObject | null }> = [], days: DayStep[] = [];
  try {
    for (const slot of saves) {
      const fresh = done.some((entry) => entry.projectId === slot.projectId && !!slot.projectId), expected = slot.before && !fresh ? Number(slot.before.event_revision) || 0 : undefined;
      let fields: JsonObject | null = null;
      if (slot.after) {
        const wanted = heldFields(slot.after), had = slot.before ? heldFields(slot.before) : {};
        fields = slot.before ? Object.fromEntries(Object.entries(wanted).filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(had[field]))) as JsonObject : slot.after;
        // Under a parent, a date that only follows is left to the parent's save.
        if (slot.before && slot.because === "under") for (const field of ["start_at", "end_at", "all_day", "schedule_granularity", "duration_minutes", "status", "placement"]) delete fields[field];
      }
      await writeEvent(auth, slot.projectId, slot.id, fields, !slot.before, expected);
      done.push({ projectId: slot.projectId, id: slot.id, before: slot.before });
    }
    for (const entry of plan.days_off) days.push(...await saveDayOff(auth, entry));
  } catch (error) { await saveDaySteps(auth, days, false).catch(() => null); await takeBack(auth, done); throw error; }

  // What really changed, compared as it is stored: what one undo puts back.
  const sides: Side[] = [];
  for (const [projectId, entry] of work.projects) {
    const stored = await readDocument(auth.orgId, "projects", projectId).then((document) => list(document.data.events).map(obj), () => [] as JsonObject[]);
    const ids = new Set([...entry.before, ...stored].map((event) => text(event.id)));
    for (const eventId of ids) {
      if (!changedIds.has(eventId) && !entry.before.some((event) => text(event.id) === eventId)) continue;
      const was = before.get(`${projectId}:${eventId}`) || null, is = stored.find((event) => text(event.id) === eventId) || null;
      if (heldKey(was) !== heldKey(is) || text(was?.parent_event_id) !== text(is?.parent_event_id)) sides.push({ id: eventId, project_id: projectId, before: was && (is ? heldFields(was) : was), after: is && (was ? heldFields(is) : is), before_key: heldKey(was), after_key: heldKey(is) });
    }
  }
  for (const [eventId, entry] of work.calendar) if (changedIds.has(eventId)) { const is = await storedEvent(auth.orgId, "", eventId), was = entry.before; sides.push({ id: eventId, project_id: "", before: was && (is ? heldFields(was) : was), after: is && (was ? heldFields(is) : is), before_key: heldKey(was), after_key: heldKey(is) }); }
  const changeId = kept?.id || `schg_${randomUUID().replace(/-/g, "")}`, now = new Date().toISOString();
  await store().prepare("INSERT INTO schedule_change_sets(id,organization_id,user_id,state,label,sides_json,created_at,updated_at) VALUES(?,?,?,'applied',?,?,?,?) ON CONFLICT(id) DO UPDATE SET state='applied',label=excluded.label,sides_json=excluded.sides_json,updated_at=excluded.updated_at").run(changeId, auth.orgId, auth.userId, plan.label, JSON.stringify({ items: sides, days }), now, now);
  return { ...plan, change_id: changeId, undo: undoInfo(changeId, plan.label) };
}

/** Puts back what one apply changed, or (`redo`) changes it again. Refused when something it touched was changed since. */
export async function undoScheduleChanges(auth: PlatformAuthContext, input: { change_id: string; redo?: boolean }) {
  const set = await readSet(auth, input.change_id), redo = input.redo === true;
  if (set.state !== (redo ? "undone" : "applied")) throw conflict("schedule_change_state", redo ? "That change is already in place." : "That change was already taken back.");
  const depthOf = (side: Side) => (text(side.before?.parent_event_id || side.after?.parent_event_id) ? 1 : 0), sides = [...set.sides].sort((a, b) => depthOf(a) - depthOf(b));
  const current = new Map<string, JsonObject | null>();
  for (const side of sides) {
    const event = await storedEvent(auth.orgId, side.project_id, side.id);
    if (event) assertAppointmentDepartmentPermission(auth, event, side.project_id ? SCHEDULE_MANAGE : "manage_schedule");
    current.set(side.id, event);
    if (heldKey(event) !== (redo ? side.before_key : side.after_key)) throw conflict("schedule_changed_since", `${text(event?.title) || "An item"} was changed since, so nothing was put back.`);
  }
  const done: Array<{ projectId: string; id: string; before: JsonObject | null }> = [];
  try {
    for (const side of sides) {
      const target = redo ? side.after : side.before;
      await writeEvent(auth, side.project_id, side.id, target, !current.get(side.id));
      done.push({ projectId: side.project_id, id: side.id, before: current.get(side.id) || null });
    }
    await saveDaySteps(auth, set.days, redo);
  } catch (error) { await takeBack(auth, done); throw error; }
  await store().prepare("UPDATE schedule_change_sets SET state=?,updated_at=? WHERE id=?").run(redo ? "applied" : "undone", new Date().toISOString(), set.id);
  return { change_id: set.id, state: redo ? "applied" as const : "undone" as const, label: set.label, items: sides.length, project_ids: [...new Set(sides.map((side) => side.project_id).filter(Boolean))] };
}
