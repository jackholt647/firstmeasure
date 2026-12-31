import { z } from "zod";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest } from "../platform/errors.js";
import { listDocuments, readBranchModule, readDocument, readDocuments, type JsonObject } from "../platform/storage.js";
import { resolveOrganizationTimezone } from "../platform/timezone.js";
import { SCHEDULE_MANAGE, canViewAppointmentDepartment } from "../appointments/department-access.js";
import { listAssigneeRecords } from "../assignees/base.js";
import type { AssigneeRecord } from "../assignees/contract.js";
import { projectSatellitePoint } from "../projects/satellite-media.js";
import { addDays, loadAvailabilityContext, localDate, localInstant, resolveFor } from "../assignees/availability.js";
import { canViewProject } from "../projects/access.js";
import { assignmentPolicyForEventType } from "../workforce/assignability.js";
import { branchScope, canSeeBranches } from "../workforce/branch-scope.js";
import { canUseScopedPermission, hasResourcePermission, resourceDepartmentIds } from "../workforce/department-access.js";
import { resolveAssignableSubjects } from "../workforce/service.js";
import { eventAssignedUserIds, eventAssignees, eventEquipment, eventIsLocked, eventIsSpan, eventListId, eventParentId, eventResourceType, eventStatus, eventWindow } from "./event-model.js";
import { MAX_SCHEDULE_RANGE_DAYS, scheduleIndexReady, scheduleSources } from "./event-store.js";
import { eventIsAllDay, eventLinks, type LinkType } from "./links.js";
import { MAX_ROSTER_EVENTS, readEventRosters } from "./roster.js";

/**
 * The schedule as one read (docs/architecture/schedule-views.md, "The published schedule"): what is on it between two
 * moments, for whom, of which kind, and what waits for a date. The assistant, the schedule widgets and saved views all
 * ask this and nothing else. The items have the shape `libraries/schedule-views` draws, with instants as ISO text.
 * Everything here only reads, and leaves out what the person may not see.
 */
const text = (value: unknown) => String(value ?? "").trim();
const lower = (value: unknown) => text(value).toLowerCase().replace(/[\s-]+/g, "_");
const obj = (value: unknown): JsonObject => (value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const iso = (at: number) => new Date(at).toISOString();

export const ITEM_KINDS = ["job", "visit", "delivery", "equipment", "other"] as const;
export type ItemKind = typeof ITEM_KINDS[number];
export const NOBODY = "nobody", ME = "me";

/** A day (`YYYY-MM-DD`, in the company's time zone) or an exact instant. */
const moment = z.string().trim().refine((value) => /^\d{4}-\d{2}-\d{2}$/.test(value) || (/T/.test(value) && Number.isFinite(Date.parse(value))), "Use a date (YYYY-MM-DD) or an exact time.");
const key = z.string().trim().min(1).max(240);
/** What to show: a saved view stores this (minus the range) and asks again. */
export const scheduleQuerySchema = z.object({
  from: moment.optional(),
  /** A date is included whole; an exact time is where the range stops. */
  until: moment.optional(),
  /** Assignee keys (`organization_user:<id>`), names, `me`, or `nobody`. A person also finds what their groups are on. */
  who: z.array(key).max(200).optional(),
  department_ids: z.array(key).max(100).optional(),
  kinds: z.array(z.enum(ITEM_KINDS)).max(5).optional(),
  type_ids: z.array(key).max(50).optional(),
  project_id: z.string().trim().max(200).optional(),
  /** Words that must be in the title, project, address or a name on the item. */
  text: z.string().trim().max(200).optional(),
  include: z.array(z.enum(["lanes", "waiting", "departments"])).max(3).optional(),
  limit: z.number().int().min(1).max(2000).optional()
}).strict();
export type ScheduleQuery = z.infer<typeof scheduleQuerySchema>;

export type ScheduleAssignee = { key: string; kind: string; id: string; name: string; unit_id: string };
export type ScheduleStage = { id: string; label: string; color: string };
export type ScheduleItem = {
  id: string; kind: ItemKind; span: boolean; type_id: string; type: string; title: string;
  project_id: string; project_title: string; address: string; place: { lat: number; lng: number } | null; /** Where its project's work stands. */ stage: ScheduleStage | null;
  department_ids: string[]; branch_id: string; start: string; end: string; all_day: boolean; minutes: number;
  parent_id: string; depends_on: Array<{ id: string; type: LinkType; lag_minutes: number }>;
  assignees: ScheduleAssignee[]; equipment: Array<{ key: string; id: string; name: string }>;
  color: string; icon: string; status: string; locked: boolean; done: boolean; /** What a person said; null when nobody did. */ finished: boolean | null; floating: boolean; repeats: boolean;
  confirmation: string; revision: number; can_edit: boolean;
};
export type WaitingRow = {
  id: string; event_id: string; project_id: string; kind: ItemKind; title: string; project_title: string; address: string;
  /** Whole days it takes; 0 for something with a time of day, which takes `minutes`. */
  days: number; minutes: number; start: string; needs: "date" | "person"; assignees: ScheduleAssignee[];
  children: Array<{ id: string; event_id: string; kind: ItemKind; title: string }>;
};
export type ScheduleLane = { key: string; kind: "person" | "group" | "company" | "equipment"; id: string; name: string; photo: string; color: string; icon: string; type: string; department_ids: string[]; member_ids: string[]; works: { sales: boolean; production: boolean } };

// ---- What an event is ----
export const eventTypeId = (event: JsonObject) => text(event.event_type_default_id || event.type_id || event.event_type_id || event.type);
/** One of the five kinds a view tells apart, by the same rules as the office's own schedule (apps/scheduling itemKindOf). */
export function itemKind(event: JsonObject): ItemKind {
  const resource = eventResourceType(event) || ({ labor: "labor", equipment: "equipment", material_delivery: "material", materials_delivery: "material" } as Record<string, string>)[lower(event.schedule_item_kind)] || "";
  const kind = lower(event.kind || event.event_kind || eventTypeId(event)), type = lower(eventTypeId(event)), source = lower(obj(event.source_ref).type || obj(event.source).type || event.source_type);
  if (resource === "material") return "delivery";
  const equipmentType = /^equipment_(maintenance|reservation|booking)$/;
  if (!resource && (["material_delivery", "materials_delivery"].includes(kind) || type === "delivery" || type.startsWith("material_delivery") || ["material_list", "materials_list"].includes(source) || (eventListId(event) && kind !== "project_work" && type !== "project_work" && !eventIsSpan(event)))) return "delivery";
  if (event.vehicle_booking === true || equipmentType.test(kind) || equipmentType.test(type)) return "equipment";
  const departments = list(event.department_ids).map(text);
  if (departments.includes("production") || resource || kind === "project_work" || type === "project_work" || (eventIsSpan(event) && !!text(event.project_id))) return "job";
  if (departments.includes("sales") || type.startsWith("sales_") || text(event.project_id)) return "visit";
  return "other";
}
const TYPE_NAMES: Record<string, string> = { sales_appointment: "Sales appointment", sales_follow_up: "Sales follow-up", project_work: "Work", delivery: "Material delivery", equipment_booking: "Vehicle booking" };
const GENERIC_TITLES = new Set(["", "event", "new_event", "sales_appointment", "appointment", "work", "project_work", "custom"]);
const itemTitle = (event: JsonObject, kind: ItemKind, projectTitle: string) => {
  const title = text(event.title || event.name);
  if (kind === "delivery") return `${title.replace(/\s+delivery$/i, "").trim() || "Materials"} delivery`;
  return GENERIC_TITLES.has(lower(title)) ? projectTitle || title || "Event" : title;
};

// ---- Everything a read needs to know once ----
export type ScheduleProject = { id: string; title: string; address: string; place: { lat: number; lng: number } | null; stage: ScheduleStage | null; data: JsonObject };
export type ScheduleContext = {
  auth: PlatformAuthContext; branchId: string; timezone: string; eventTypes: JsonObject;
  /** Assignees this person may see, by key. */
  people: Map<string, AssigneeRecord>;
  visible: (key: string) => boolean;
  project: (id: string, data: unknown) => Promise<ScheduleProject | null>;
  item: (event: JsonObject, project: ScheduleProject | null) => ScheduleItem;
};
export async function scheduleContext(auth: PlatformAuthContext): Promise<ScheduleContext> {
  const orgId = auth.orgId, branchId = text(auth.branchId) || "default";
  const [timezone, module, records] = await Promise.all([resolveOrganizationTimezone(orgId, branchId), readBranchModule(orgId, branchId, "scheduling").catch(() => null), listAssigneeRecords(orgId)]);
  const eventTypes = obj(obj(obj(module).data).event_types), scope = branchScope(auth);
  // An appointment type's own colour and icon, the same ones the calendar takes (`eventPresentation`).
  const looks = new Map(list(obj(obj(obj(module).data).appointment_catalog).presets).map(obj).map((preset) => [text(preset.id), preset]));
  const everyone = new Map(records.map((record) => [record.key.toLowerCase(), record]));
  const people = new Map([...everyone].filter(([, record]) => canSeeBranches(scope, record.branch_ids, record.kind === "organization_connection")));
  const visible = (value: string) => people.has(value.toLowerCase()) || !everyone.has(value.toLowerCase());
  const modes = new Map<string, Promise<string>>(), projects = new Map<string, ScheduleProject | null>();
  const project = async (id: string, value: unknown) => {
    if (!id) return null;
    if (projects.has(id)) return projects.get(id)!;
    const data: JsonObject = { ...obj(value), id }, removed = data.deleted_at || data.trashed_at || data.in_trash;
    if (removed || !canViewProject(auth, data)) { projects.set(id, null); return null; }
    const { portalProjectTitle, portalProjectTitleMode } = await import("../platform/api.js");
    const branch = text(data.branch_id) || "default";
    if (!modes.has(branch)) modes.set(branch, portalProjectTitleMode(orgId, data));
    const mode = await modes.get(branch)!, named = text(portalProjectTitle(data, mode)), address = text(data.address);
    const found = { id, title: (mode !== "address" && named === address ? text(data.customer_name) : "") || named || text(data.customer_name) || "Project", address: text(data.address || data.project_address), place: projectSatellitePoint(data), stage: workStage(data), data };
    projects.set(id, found);
    return found;
  };
  const item = (event: JsonObject, owner: ScheduleProject | null): ScheduleItem => {
    const kind = itemKind(event), window = eventWindow(event), typeId = eventTypeId(event), presentation = obj(event.presentation), look = obj(looks.get(text(event.appointment_preset_id))), type = obj(eventTypes[typeId]);
    const nameOf = (refKey: string, given: string, id: string) => people.get(refKey.toLowerCase())?.name || given || id;
    const refs = kind === "delivery" ? [] : eventAssignees(event).filter((ref) => ref.role === "crew");
    const assignees = new Map<string, ScheduleAssignee>();
    const addAssignee = (refKind: string, id: string, given: string, unit = "") => { const at = `${refKind}:${id}`; if (visible(at) && !assignees.has(at.toLowerCase())) assignees.set(at.toLowerCase(), { key: at, kind: refKind, id, name: nameOf(at, given, id), unit_id: unit }); };
    for (const ref of refs) addAssignee(ref.kind, ref.id, ref.name, ref.unit_id || "");
    if (kind !== "delivery") for (const id of eventAssignedUserIds(event)) {
      // Older saves list a crew's members beside the crew; they are on it through the crew.
      if (refs.some((ref) => ref.kind === "resource_group" && people.get(`resource_group:${ref.id}`.toLowerCase())?.members.some((member) => member.user_id === id))) continue;
      addAssignee("organization_user", id, text(obj(list(event.assigned_users).find((user) => text(obj(user).id) === id)).name));
    }
    const permission = { ...event, organization_id: orgId, branch_id: event.branch_id || auth.branchId }, departments = resourceDepartmentIds(event);
    const mayManage = departments.length ? departments.every((department_id) => hasResourcePermission(auth, SCHEDULE_MANAGE, { organization_id: orgId, department_id, branch_id: permission.branch_id })) : hasResourcePermission(auth, SCHEDULE_MANAGE, permission);
    return {
      id: text(event.id), kind, span: eventIsSpan(event), type_id: typeId, type: text(type.label || type.name) || TYPE_NAMES[typeId] || typeId.replace(/[_-]+/g, " ").replace(/^./, (letter) => letter.toUpperCase()),
      title: itemTitle(event, kind, owner?.title || text(event.project_title)), project_id: owner?.id || text(event.project_id), project_title: owner?.title || "",
      address: text(owner?.address || obj(event.location).address || (typeof event.location === "string" ? event.location : "") || event.project_address), place: owner?.place || null, stage: owner?.stage || null,
      department_ids: resourceDepartmentIds(event), branch_id: text(event.branch_id || owner?.data.branch_id) || "default",
      start: window ? iso(window.start) : "", end: window ? iso(window.end) : "", all_day: eventIsAllDay(event, timezone), minutes: Number(event.duration_minutes) || (window ? Math.round((window.end - window.start) / 60_000) : 60),
      parent_id: eventParentId(event), depends_on: eventLinks(event).map((link) => ({ id: link.event_id, type: link.type, lag_minutes: link.lag_minutes })),
      assignees: [...assignees.values()], equipment: eventEquipment(event).map((ref) => ({ key: `equipment:${ref.id}`, id: ref.id, name: ref.name })),
      color: text(presentation.color || event.category_color || event.event_color || event.color || look.color), icon: text(presentation.icon || event.icon || look.icon),
      status: eventStatus(event), locked: eventIsLocked(event), done: ["completed", "complete", "done"].includes(eventStatus(event)), finished: eventFinished(event), floating: !owner,
      repeats: !!text(event.recurrence_series_id), confirmation: text(obj(event.confirmation).status), revision: Math.max(0, Math.floor(Number(event.event_revision) || 0)), can_edit: mayManage
    };
  };
  return { auth, branchId, timezone, eventTypes, people, visible, project, item };
}

/** The stage of the project's running work, as Scheduling's own Timeline reads it (apps/scheduling projectWorkStage). */
function workStage(project: JsonObject): ScheduleStage | null {
  const work = list(obj(project.work_projection).instances).map(obj).find((one) => one.sales !== true && text(one.stage_id) && !["completed", "canceled"].includes(text(one.status)));
  return work && text(work.stage_title) ? { id: text(work.stage_id), label: text(work.stage_title), color: text(work.stage_color) } : null;
}

/** Whether a person said the work is finished: true, false, or null when nobody did. The platform itself takes work for
 * done when its time is up (`completed_emitted_at`), which says nothing. The same answer as the browser's `eventFinished`. */
export function eventFinished(event: JsonObject): boolean | null {
  const visit = obj(event.visit_state), stamped = Date.parse(text(event.completed_emitted_at)), over = Number.isFinite(stamped);
  if (text(event.completed_at) || text(visit.completed_at) || text(visit.status) === "completed") return true;
  if (["completed", "complete", "done"].includes(eventStatus(event))) return over ? null : true;
  const window = eventWindow(event);
  return over && window && stamped >= window.end ? false : null;
}

/** The kinds of appointment and work this company has, by name. */
export const scheduleTypes = (ctx: ScheduleContext) => Object.entries({ ...Object.fromEntries(Object.entries(TYPE_NAMES).map(([id, name]) => [id, { label: name }])), ...ctx.eventTypes })
  .map(([id, type]) => ({ id, name: text(obj(type).label || obj(type).name) || TYPE_NAMES[id] || "" })).filter((type) => type.name).sort((a, b) => a.name.localeCompare(b.name));

const day = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
/** The range asked for in milliseconds; left out, the company's today and the six days after it. */
export function scheduleRange(input: { from?: string; until?: string }, timezone: string, now = Date.now()) {
  const fromText = input.from || localDate(now, timezone);
  const from = day(fromText) ? localInstant(fromText, 0, timezone) : Date.parse(fromText);
  const untilText = input.until || addDays(localDate(from, timezone), 6);
  const until = day(untilText) ? localInstant(addDays(untilText, 1), 0, timezone) : Date.parse(untilText);
  if (!(until > from)) throw badRequest("invalid_schedule_range", "The range must end after it starts.");
  if (until - from > MAX_SCHEDULE_RANGE_DAYS * 86_400_000) throw badRequest("schedule_range_too_long", `A schedule read covers at most ${MAX_SCHEDULE_RANGE_DAYS} days.`);
  return { from, until };
}
const cancelled = (event: JsonObject) => ["cancelled", "canceled"].includes(eventStatus(event));

/** The keys `who` stands for, in lower case: a key as it is, `me`, or a name (whole, else the one person or crew it can only be). */
export function whoKeys(ctx: ScheduleContext, who: string[] | undefined) {
  return new Set((who || []).map((entry) => {
    const said = entry.trim().toLowerCase();
    if (said === ME) return `organization_user:${ctx.auth.userId}`.toLowerCase();
    if (said === NOBODY || said.includes(":")) return said;
    const named = [...ctx.people.values()].filter((record) => record.status === "active"), exact = named.filter((record) => record.name.trim().toLowerCase() === said);
    const found = exact.length ? exact : named.filter((record) => record.name.toLowerCase().split(/\s+/).includes(said) || record.name.toLowerCase().startsWith(`${said} `));
    return found.length === 1 ? found[0]!.key.toLowerCase() : said;
  }));
}
/** The same people with the crews and teams they are in. */
function withGroups(ctx: ScheduleContext, wanted: Set<string>) {
  const keys = new Set([...wanted].filter((entry) => entry !== NOBODY));
  for (const record of ctx.people.values()) if (record.members.some((member) => keys.has(`organization_user:${member.user_id}`.toLowerCase()))) keys.add(record.key.toLowerCase());
  return keys;
}
/** Keeps the items a query's filters name. */
function itemFilter(ctx: ScheduleContext, query: ScheduleQuery) {
  const wanted = whoKeys(ctx, query.who), keys = withGroups(ctx, wanted);
  const words = lower(query.text).split("_").filter(Boolean), kinds = new Set<string>(query.kinds || []), types = new Set(query.type_ids || []), departments = new Set(query.department_ids || []);
  return (item: ScheduleItem) => (!wanted.size || (wanted.has(NOBODY) && !item.assignees.length && !item.span) || [...item.assignees, ...item.equipment].some((entry) => keys.has(entry.key.toLowerCase())))
    && (!kinds.size || kinds.has(item.kind)) && (!types.size || types.has(item.type_id))
    && (!departments.size || item.department_ids.some((id) => departments.has(id)))
    && (!words.length || (() => { const hay = lower([item.title, item.project_title, item.address, item.type, ...item.assignees.map((entry) => entry.name)].join(" ")); return words.every((word) => hay.includes(word)); })());
}

/** The items of a range, in time order. Shared by every read below. */
async function readItems(ctx: ScheduleContext, range: { from: number; until: number }, projectId = "") {
  const orgId = ctx.auth.orgId, items: ScheduleItem[] = [];
  const add = (event: JsonObject, project: ScheduleProject | null) => {
    if (cancelled(event)) return;
    const window = eventWindow(event);
    if (!projectId && !(window && window.start < range.until && range.from < window.end)) return;
    if (!project && !canViewAppointmentDepartment(ctx.auth, event)) return;
    items.push(ctx.item(event, project));
  };
  if (projectId) {
    const document = await readDocument(orgId, "projects", projectId).catch(() => null);
    const project = document ? await ctx.project(projectId, document.data) : null;
    if (project) for (const event of list(project.data.events).map(obj)) if (canViewAppointmentDepartment(ctx.auth, event)) add({ ...event, project_id: projectId }, project);
  } else {
    const sources = await scheduleSources(orgId, range);
    const indexed = await scheduleIndexReady();
    const inRange = sources.projects.filter((document) => list(document.data.events).some((event) => { const window = eventWindow(event); return !!window && window.start < range.until && range.from < window.end; }));
    // The index answers with the events and three fields; who may see a project, its name and its place are on the project.
    const whole = indexed ? new Map((await readDocuments(orgId, "projects", inRange.map((document) => document.id))).map((document) => [text(document?.id), document?.data])) : null;
    for (const document of inRange) {
      const project = await ctx.project(document.id, whole ? whole.get(document.id) : document.data);
      if (project) for (const event of list(document.data.events).map(obj)) if (canViewAppointmentDepartment(ctx.auth, event)) add({ ...event, project_id: document.id }, project);
    }
    for (const document of sources.calendar) add({ ...obj(document.data), id: document.id }, null);
  }
  return items.sort((a, b) => (a.start || "9").localeCompare(b.start || "9") || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

/** Everything on the schedule in a range that this person may see, for a caller that already holds a context. */
export async function readScheduleRangeItems(ctx: ScheduleContext, range: { from: number; until: number }) { return { items: await readItems(ctx, range) }; }

/** Two things of one assignee at the same moment, as every schedule view marks them (apps/scheduling doubleBookedItems). */
export function doubleBookedItems(items: ScheduleItem[]) {
  const pairs: Array<{ key: string; name: string; a: ScheduleItem; b: ScheduleItem }> = [], byKey = new Map<string, ScheduleItem[]>();
  for (const item of items) if (item.start) for (const { key: at } of item.assignees) byKey.set(at, [...(byKey.get(at) || []), item]);
  const family = (a: ScheduleItem, b: ScheduleItem) => a.parent_id === b.id || b.parent_id === a.id || (!!a.parent_id && a.parent_id === b.parent_id && a.all_day !== b.all_day);
  for (const [at, held] of byKey) {
    held.sort((a, b) => a.start.localeCompare(b.start));
    held.forEach((a, index) => { for (let next = index + 1; next < held.length && held[next]!.start < a.end; next += 1) if (!family(a, held[next]!)) pairs.push({ key: at, name: a.assignees.find((entry) => entry.key === at)?.name || at, a, b: held[next]! }); });
  }
  return pairs;
}

/** What is on the schedule. The counts are of everything found, also when `limit` cut the rows. */
export async function readSchedule(auth: PlatformAuthContext, input: unknown) {
  const query = scheduleQuerySchema.parse(input ?? {}), ctx = await scheduleContext(auth), range = scheduleRange(query, ctx.timezone);
  const everything = await readItems(ctx, range, query.project_id), keep = itemFilter(ctx, query), found = everything.filter(keep);
  const items = found.slice(0, query.limit || 2000), include = new Set(query.include || []);
  const doubles = doubleBookedItems(found), count = (values: string[]) => Object.fromEntries([...values.reduce((map, value) => map.set(value, (map.get(value) || 0) + 1), new Map<string, number>())]);
  const perPerson = new Map<string, { key: string; name: string; items: number }>();
  for (const item of found) for (const entry of item.assignees) { const row = perPerson.get(entry.key) || { key: entry.key, name: entry.name, items: 0 }; row.items += 1; perPerson.set(entry.key, row); }
  return {
    timezone: ctx.timezone, from: iso(range.from), until: iso(range.until), can_edit: canUseScopedPermission(auth, SCHEDULE_MANAGE), items,
    totals: {
      items: found.length, shown: items.length, by_kind: count(found.map((item) => item.kind)),
      by_day: count(found.filter((item) => item.start).map((item) => localDate(Date.parse(item.start), ctx.timezone))),
      by_assignee: [...perPerson.values()].sort((a, b) => b.items - a.items || a.name.localeCompare(b.name)),
      nobody: found.filter(needsSomeone).length, double_booked: new Set(doubles.flatMap((pair) => [pair.a.id, pair.b.id])).size
    },
    ...(include.has("lanes") ? { lanes: whoLanes(ctx, query, await readLanes(ctx)) } : {}),
    ...(include.has("waiting") ? { waiting: await waitingRows(ctx, query) } : {}),
    ...(include.has("departments") ? { departments: scheduleDepartments(ctx) } : {})
  };
}
/** A schedule of some people has their rows only; one of what nobody is on has everybody's, to hand it out. */
function whoLanes(ctx: ScheduleContext, query: ScheduleQuery, lanes: ScheduleLane[]) {
  const keys = withGroups(ctx, whoKeys(ctx, query.who));
  return keys.size ? lanes.filter((lane) => keys.has(lane.key.toLowerCase())) : lanes;
}
/** Work or a visit with nobody on it. A span holds other items, and a delivery is the supplier's. */
export const needsSomeone = (item: ScheduleItem) => !item.assignees.length && !item.span && !item.done && ["job", "visit"].includes(item.kind);
const scheduleDepartments = (ctx: ScheduleContext) => (ctx.auth.organizationStructure?.catalog.departments || []).filter((entry) => entry.status !== "archived").map((entry) => ({ id: text(entry.id), name: text((entry as unknown as JsonObject).name) || text(entry.id) }));

// ---- Who can hold work ----
export async function readLanes(ctx: ScheduleContext): Promise<ScheduleLane[]> {
  const policyOf = (type: string) => assignmentPolicyForEventType(obj(ctx.eventTypes[type]), type);
  const [sales, production] = await Promise.all(["sales_appointment", "project_work"].map((type) => resolveAssignableSubjects(ctx.auth.orgId, ctx.branchId, policyOf(type), { lean_users: true })));
  const keysOf = (resolved: typeof sales) => new Set(resolved!.subjects.map((subject) => `${text(obj(subject).subject_type)}:${text(obj(subject).id)}`.toLowerCase()));
  const canSell = keysOf(sales), canBuild = keysOf(production);
  const people = [...ctx.people.values()].filter((record) => record.status === "active" && record.name).map((record): ScheduleLane => {
    const at = record.key.toLowerCase(), data = obj(record.record);
    return {
      key: record.key, kind: record.kind === "organization_user" ? "person" : record.kind === "resource_group" ? "group" : "company", id: record.ref.id, name: record.name,
      photo: text(data.photo_url || data.avatar_url || data.logo_url), color: text(data.color), icon: text(data.icon || data.kind_icon), type: record.kind === "resource_group" ? text(data.kind_name) : "",
      department_ids: record.department_ids, member_ids: record.members.map((member) => member.user_id), works: { sales: canSell.has(at), production: canBuild.has(at) }
    };
  });
  // Equipment units come with the production catalog only while equipment scheduling is on.
  const { listAssignableResources } = await import("../workforce/service.js");
  const units = (await listAssignableResources(ctx.auth.orgId, ctx.branchId, { lean_users: true })).equipment_units.map((unit): ScheduleLane => ({ key: `equipment:${text(unit.id)}`, kind: "equipment", id: text(unit.id), name: text(unit.name), photo: "", color: "", icon: text(unit.icon), type: text(unit.type_name), department_ids: [], member_ids: [], works: { sales: false, production: true } }));
  return [...people.sort((a, b) => a.name.localeCompare(b.name)), ...units];
}

// ---- Waiting to be scheduled ----
const lifecycle = (project: JsonObject) => { const projection = obj(project.work_projection); return Object.keys(obj(projection.lifecycle)).length ? obj(projection.lifecycle) : obj(project.lifecycle); };
/** A project somebody bought (apps/scheduling projectLooksSold). */
function looksSold(project: JsonObject) {
  if (Number.isFinite(Date.parse(text(lifecycle(project).sold_at)))) return true;
  const proposal = obj(project.proposal || project.active_proposal || project.contract);
  return [project.signature_status, project.proposal_signature_status, project.contract_status, project.acceptance_status, proposal.signature_status, proposal.status, proposal.acceptance_status].some((status) => ["signed", "accepted", "approved", "contract_signed", "sold", "won"].includes(lower(status)))
    || [project.contract_signed, project.signed_contract, project.proposal_signed, project.has_signed_contract, project.accepted].includes(true);
}
const looksFinished = (project: JsonObject) => lower(lifecycle(project).status) === "completed" || !!text(lifecycle(project).completed_at || project.completed_at);

/** Projects that may hold waiting work: those with an undated event, and sold ones. Every project, where there is no index. */
async function waitingProjects(orgId: string) {
  if (!(await scheduleIndexReady())) return (await listDocuments(orgId, "projects")).map((document) => ({ id: document.id, data: obj(document.data) }));
  return (await import("./schedule-postgres.js")).readWaitingProjects(orgId);
}
type WaitingPile = { row: WaitingRow; primary: JsonObject | null; events: JsonObject[]; project: ScheduleProject };
export async function waitingPiles(ctx: ScheduleContext, projectId = ""): Promise<WaitingPile[]> {
  const documents = projectId ? await readDocument(ctx.auth.orgId, "projects", projectId).then((document) => [{ id: projectId, data: obj(document.data) }], () => []) : await waitingProjects(ctx.auth.orgId);
  const piles: WaitingPile[] = [];
  for (const document of documents) {
    const project = await ctx.project(document.id, document.data);
    if (!project) continue;
    const events = list(project.data.events).map(obj).map((event) => ({ ...event, project_id: project.id } as JsonObject)).filter((event) => canViewAppointmentDepartment(ctx.auth, event));
    const row = (id: string, event: JsonObject | null, extra: Partial<WaitingRow> = {}): WaitingRow => {
      const item = event ? ctx.item(event, project) : null, timed = !!item && (item.kind === "delivery" || !item.all_day), minutes = item?.minutes || 1440;
      return { id, event_id: item?.id || "", project_id: project.id, kind: item?.kind || "job", title: item?.title || workTitle(project), project_title: project.title, address: project.address, days: timed ? 0 : Math.max(1, Math.round(minutes / 1440)), minutes, start: item?.start || "", needs: item?.start ? "person" : "date", assignees: item?.assignees || [], children: [], ...extra };
    };
    const undated = (event: JsonObject) => !cancelled(event) && !eventWindow(event);
    // Visits: without a date, or coming up with nobody on them.
    for (const event of events) if (itemKind(event) === "visit" && !cancelled(event) && !eventParentId(event)) {
      const window = eventWindow(event);
      if (!window || (window.end > Date.now() && !ctx.item(event, project).assignees.length)) piles.push({ row: row(`event:${text(event.id)}`, event), primary: event, events: [event], project });
    }
    // Work and deliveries: what belongs together (a family, or the pieces of one scope piece) is one pile.
    const byId = new Map(events.map((event) => [text(event.id), event])), hasChildren = new Set(events.map(eventParentId).filter(Boolean));
    const rootOf = (event: JsonObject) => { const seen = new Set<string>(); let at = event; while (eventParentId(at) && byId.has(eventParentId(at)) && !seen.has(text(at.id))) { seen.add(text(at.id)); at = byId.get(eventParentId(at))!; } return text(at.id); };
    const groups = new Map<string, JsonObject[]>();
    for (const event of events) if (undated(event) && ["job", "delivery"].includes(itemKind(event)) && (!eventIsSpan(event) || hasChildren.has(text(event.id)))) {
      const root = rootOf(event), pile = root !== text(event.id) || hasChildren.has(text(event.id)) ? root : text(event.scope_piece_id || event.work_plan_id || event.id);
      groups.set(pile, [...(groups.get(pile) || []), event]);
    }
    for (const [pile, members] of groups) {
      const ids = new Set(members.map((event) => text(event.id))), waitsOn = (event: JsonObject) => eventLinks(event).some((link) => ids.has(link.event_id));
      const work = members.filter((event) => itemKind(event) === "job"), primary = members.find((event) => text(event.id) === pile) || work.find((event) => !waitsOn(event)) || work[0] || members[0]!;
      const rest = members.filter((event) => event !== primary);
      piles.push({ row: row(`bundle:${project.id}:${pile}`, primary, { children: rest.map((event) => { const item = ctx.item(event, project); return { id: `child:${item.id}`, event_id: item.id, kind: item.kind, title: item.title }; }) }), primary, events: [primary, ...rest], project });
    }
    if (looksSold(project.data) && !looksFinished(project.data) && !events.some((event) => ["job", "delivery"].includes(itemKind(event)))) piles.push({ row: row(`project:${project.id}`, null), primary: null, events: [], project });
  }
  return piles.sort((a, b) => a.row.project_title.localeCompare(b.row.project_title) || a.row.title.localeCompare(b.row.title));
}
/** What sold work with nothing planned is called: the job's own title, never the customer's name. */
function workTitle(project: ScheduleProject) {
  const own = text(project.data.project_title || project.data.project_name || project.data.title || project.data.name);
  return own && ![project.title, project.address, text(project.data.customer_name)].some((value) => lower(value) === lower(own)) ? own : "Work";
}
async function waitingRows(ctx: ScheduleContext, query: ScheduleQuery) {
  const keep = itemFilter(ctx, { ...query, who: undefined }), words = lower(query.text).split("_").filter(Boolean);
  return (await waitingPiles(ctx, query.project_id)).filter((pile) => (pile.primary ? keep(ctx.item(pile.primary, pile.project)) : (!query.kinds?.length || query.kinds.includes("job")) && !query.department_ids?.length && words.every((word) => lower(`${pile.row.title} ${pile.row.project_title} ${pile.row.address}`).includes(word)))).map((pile) => pile.row);
}
export async function readWaiting(auth: PlatformAuthContext, input: unknown) {
  const query = scheduleQuerySchema.pick({ department_ids: true, kinds: true, project_id: true, text: true, limit: true }).strict().parse(input ?? {});
  const rows = await waitingRows(await scheduleContext(auth), query);
  return { rows: rows.slice(0, query.limit || 200), total: rows.length, need_date: rows.filter((row) => row.needs === "date").length, need_person: rows.filter((row) => row.needs === "person").length };
}

// ---- What needs a look ----
/** Double bookings, visits and work with nobody on them, people who are off, and what waits: what a dispatcher checks first. */
export async function readScheduleAttention(auth: PlatformAuthContext, input: unknown) {
  const query = scheduleQuerySchema.pick({ from: true, until: true, department_ids: true, who: true }).strict().parse(input ?? {});
  const ctx = await scheduleContext(auth), range = scheduleRange(query, ctx.timezone);
  const items = (await readItems(ctx, range)).filter(itemFilter(ctx, query)).filter((item) => !item.done && Date.parse(item.end) > Date.now());
  const brief = (item: ScheduleItem) => ({ id: item.id, project_id: item.project_id, title: item.title, project_title: item.project_title, start: item.start, end: item.end, all_day: item.all_day, assignees: item.assignees.map((entry) => entry.name) });
  const checked = items.filter((item) => item.assignees.length).slice(0, MAX_ROSTER_EVENTS), byId = new Map(items.map((item) => [`${item.project_id}:${item.id}`, item]));
  const rosters = checked.length ? await readEventRosters(auth.orgId, auth, ctx.branchId, { events: checked.map((item) => ({ ...(item.floating ? {} : { project_id: item.project_id }), event_id: item.id })), include_children: false }) : null;
  const doubles = new Map<string, JsonObject>(), off: JsonObject[] = [], unmet: JsonObject[] = [];
  for (const entry of rosters?.events || []) {
    const item = byId.get(`${entry.project_id}:${entry.event_id}`);
    if (!item) continue;
    for (const conflict of entry.assignee_conflicts) for (const other of conflict.conflicts) {
      const pair = [item.id, other.event_id].sort().join("|") + conflict.assignee.id;
      if (!doubles.has(pair)) doubles.set(pair, { name: ctx.people.get(`${conflict.assignee.kind}:${conflict.assignee.id}`.toLowerCase())?.name || conflict.assignee.name, assignee: `${conflict.assignee.kind}:${conflict.assignee.id}`, item: brief(item), other: { id: other.event_id, project_id: other.project_id, title: other.title, project_title: other.project_title, start: other.start_at, end: other.end_at } });
    }
    for (const warning of entry.warnings) if (!warning.accepted) {
      if (warning.kind === "unavailable") off.push({ item: brief(item), message: warning.message });
      if (warning.kind === "staffing_requirement_unmet") unmet.push({ item: brief(item), message: warning.message });
    }
  }
  const nobody = items.filter(needsSomeone), waiting = await waitingRows(ctx, { department_ids: query.department_ids });
  return {
    timezone: ctx.timezone, from: iso(range.from), until: iso(range.until),
    counts: { double_booked: doubles.size, nobody: nobody.length, off: off.length, staffing: unmet.length, waiting: waiting.length },
    double_booked: [...doubles.values()].slice(0, 50), nobody: nobody.slice(0, 50).map(brief), off: off.slice(0, 50), staffing: unmet.slice(0, 50), waiting: waiting.slice(0, 50)
  };
}

// ---- Free time ----
export const freeTimeSchema = z.object({
  from: moment.optional(), until: moment.optional(),
  /** How long it has to be free for. Whole days: 1440 per day. */
  minutes: z.number().int().min(5).max(60 * 24 * 60).optional(),
  who: z.array(key).max(200).optional(), department_ids: z.array(key).max(100).optional(),
  works: z.enum(["sales", "production"]).optional(),
  kind: z.enum(["person", "group", "company", "equipment"]).optional(),
  /** Company hours to look in for anyone without working hours of their own, `HH:MM`. */
  day_start: z.string().regex(/^\d{2}:\d{2}$/).optional(), day_end: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  /** Leave this item out: what is being moved does not stand in its own way. */
  ignore_event_id: z.string().trim().max(200).optional()
}).strict();
const minuteOf = (value: string) => { const [hour, minute] = value.split(":").map(Number); return (hour || 0) * 60 + (minute || 0); };
/**
 * When each assignee has nothing on, inside their working hours. A whole-day item takes the day; a person is also
 * taken by what their groups are on.
 */
export async function readFreeTime(auth: PlatformAuthContext, input: unknown) {
  const query = freeTimeSchema.parse(input ?? {}), ctx = await scheduleContext(auth), range = scheduleRange(query, ctx.timezone);
  if (range.until - range.from > 93 * 86_400_000) throw badRequest("schedule_range_too_long", "Ask for at most 93 days of free time at once.");
  const minutes = query.minutes || 60, wholeDays = minutes >= 1440, from = Math.max(range.from, Math.ceil(Date.now() / 900_000) * 900_000);
  const wanted = whoKeys(ctx, query.who);
  const lanes = (await readLanes(ctx)).filter((lane) => (!wanted.size || wanted.has(lane.key.toLowerCase())) && (!query.kind || lane.kind === query.kind) && (!query.works || lane.works[query.works]) && (!query.department_ids?.length || lane.department_ids.some((id) => query.department_ids!.includes(id))));
  const [items, availability] = await Promise.all([readItems(ctx, range), loadAvailabilityContext(auth.orgId, ctx.branchId, ctx.timezone)]);
  const busy = new Map<string, Array<[number, number]>>();
  const hold = (at: string, item: ScheduleItem) => busy.set(at.toLowerCase(), [...(busy.get(at.toLowerCase()) || []), [Date.parse(item.start), Date.parse(item.end)]]);
  for (const item of items) if (item.start && item.id !== query.ignore_event_id && !item.done) {
    for (const entry of item.assignees) { hold(entry.key, item); for (const member of ctx.people.get(entry.key.toLowerCase())?.members || []) hold(`organization_user:${member.user_id}`, item); }
    for (const entry of item.equipment) hold(entry.key, item);
  }
  const days: string[] = [];
  for (let date = localDate(range.from, ctx.timezone); localInstant(date, 0, ctx.timezone) < range.until; date = addDays(date, 1)) days.push(date);
  const dayStart = minuteOf(query.day_start || "08:00"), dayEnd = minuteOf(query.day_end || "17:00");
  const rows = lanes.map((lane) => {
    const resolved = lane.kind === "equipment" ? null : resolveFor(availability, lane.key, { from: iso(range.from), until: iso(range.until) });
    const taken = (busy.get(lane.key.toLowerCase()) || []).sort((a, b) => a[0] - b[0]), free: Array<{ from: string; until: string; minutes: number }> = [], freeDays: string[] = [];
    for (const date of days) {
      const hours = resolved?.hours.find((entry) => entry.date === date), set = !!hours?.entry_id;
      const open: Array<[number, number]> = (set ? hours!.ranges.map((entry): [number, number] => [localInstant(date, minuteOf(entry.start), ctx.timezone), entry.end <= entry.start ? localInstant(addDays(date, 1), minuteOf(entry.end), ctx.timezone) : localInstant(date, minuteOf(entry.end), ctx.timezone)]) : [[localInstant(date, dayStart, ctx.timezone), localInstant(date, dayEnd, ctx.timezone)]]);
      const blocks = [...taken, ...(resolved?.off || []).filter((entry) => entry.source === "block").map((entry): [number, number] => [Date.parse(entry.from), Date.parse(entry.until)])].sort((a, b) => a[0] - b[0]);
      let whole = open.length > 0;
      for (const [opens, closes] of open) {
        let at = Math.max(opens, from);
        if (at > opens) whole = false;
        for (const [start, end] of blocks) {
          if (end <= at || start >= closes) continue;
          whole = false;
          if (!wholeDays && start - at >= minutes * 60_000) free.push({ from: iso(at), until: iso(start), minutes: Math.round((start - at) / 60_000) });
          at = Math.max(at, end);
        }
        if (!wholeDays && closes - at >= minutes * 60_000) free.push({ from: iso(at), until: iso(closes), minutes: Math.round((closes - at) / 60_000) });
      }
      if (whole) freeDays.push(date);
    }
    // A job of several days needs that many days in a row that they work.
    const needed = Math.max(1, Math.round(minutes / 1440)), starts = wholeDays ? freeDays.filter((date, index) => index + needed <= freeDays.length && freeDays[index + needed - 1] === addDays(date, needed - 1)) : [];
    return { key: lane.key, name: lane.name, kind: lane.kind, works: lane.works, free, free_days: freeDays, starts_on: starts, booked: taken.length };
  }).filter((row) => (wholeDays ? row.starts_on.length : row.free.length) || wanted.has(row.key.toLowerCase()));
  rows.sort((a, b) => a.booked - b.booked || a.name.localeCompare(b.name));
  return { timezone: ctx.timezone, from: iso(range.from), until: iso(range.until), minutes, rows: rows.slice(0, 100), free_count: rows.filter((row) => (wholeDays ? row.starts_on.length : row.free.length)).length, assumed_hours: query.day_start || query.day_end ? null : { start: "08:00", end: "17:00" } };
}
