import { z } from "zod";
import { hasPermission } from "../../platform/auth.js";
import type { JsonObject } from "../../platform/storage.js";
import { resolveOrganizationTimezone } from "../../platform/timezone.js";
import type { CrmField, CrmRow } from "../records.js";
import type { ViewKind } from "./contracts.js";
import { kindProjectIds } from "./projects.js";
import { cursorOf, kindMatcher, kindRules, readCursor, viewerOf } from "./rules.js";

// The schedule as a kind of view (docs/architecture/schedule-views.md, "A schedule view"): what is on the schedule in the
// days a layout shows, drawn by the schedule views themselves (libraries/schedule-views/view-kind.js) as a calendar, a row
// for each person or crew, or a row for each job. The rows are scheduling/schedule.ts's own, so a saved view, a widget, the
// assistant and the Scheduling tab show the same items to the same person.

const DAY = 86_400_000, AHEAD = 90;
const str = (value: unknown) => String(value ?? "").trim();
const KINDS = { visit: "Visit", job: "Work", delivery: "Delivery", equipment: "Equipment", other: "Other" };
export const SCHEDULE_VIEW_RANGES = ["day", "3day", "4day", "week", "2week", "month", "6week", "quarter"] as const;
const RANGE_DAYS: Record<typeof SCHEDULE_VIEW_RANGES[number], number> = { day: 1, "3day": 3, "4day": 4, week: 7, "2week": 14, month: 42, "6week": 42, quarter: 91 };
/** The days a range shows around today, as the schedule views lay them out: from today, or from this week's Sunday. */
async function daysOf(range: typeof SCHEDULE_VIEW_RANGES[number], ctx: { orgId: string; branchId?: string }, now: number) {
  const { addDays, localDate, localInstant } = await import("../../assignees/availability.js"), timezone = await resolveOrganizationTimezone(ctx.orgId, ctx.branchId || "default");
  const today = localDate(now, timezone), first = RANGE_DAYS[range] < 7 ? today : addDays(today, -new Date(`${today}T12:00:00Z`).getUTCDay());
  return { from: localInstant(first, 0, timezone), until: localInstant(addDays(first, RANGE_DAYS[range]), 0, timezone) };
}

const options = z.object({
  /** How much time it opens on, when the layout has that range. */
  range: z.enum(SCHEDULE_VIEW_RANGES).optional(),
  /** The view is about that time only ("Sales today"): its count and its list keep to it as well. */
  within: z.boolean().optional(),
  /** Each layout's own settings (what its view menu offers), as the schedule view keeps them. */
  state: z.record(z.record(z.unknown())).optional()
}).strict();

/** When an item is, in the company's time: work by its days, a visit by its clock. */
export function whenOf(item: { start: string; end: string; all_day: boolean }, timezone: string) {
  const day = new Date(item.start).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: timezone });
  if (!item.all_day) return `${day}, ${new Date(item.start).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: timezone }).replace(/\s/g, " ")}`;
  const days = Math.round((Date.parse(item.end) - Date.parse(item.start)) / DAY);
  return days > 1 ? `${day} · ${days} days` : day;
}

const FIELDS: CrmField[] = [
  { key: "when", label: "When", type: "text", column: true, filterable: false },
  { key: "start_at", label: "Date", type: "date", sortable: true },
  { key: "title", label: "What", type: "text", sub: "project_title", column: true },
  { key: "project_title", label: "Project", type: "text", column: true },
  { key: "who_names", label: "Assigned to", type: "text", column: true, filterable: false },
  { key: "address", label: "Address", type: "text", column: true },
  { key: "kind", label: "Kind", type: "select", column: true, options: Object.entries(KINDS).map(([value, label]) => ({ value, label })) },
  { key: "type_id", label: "Type", type: "select" },
  { key: "assigned_user_ids", label: "Person", type: "user" },
  { key: "crew_ids", label: "Crew or company", type: "multi" },
  { key: "department_ids", label: "Department", type: "multi" },
  { key: "nobody", label: "Nobody on it", type: "bool" },
  { key: "double_booked", label: "Double-booked", type: "bool" },
  { key: "confirmation", label: "Confirmation", type: "select", options: [{ value: "confirmed", label: "Confirmed" }, { value: "pending", label: "Not confirmed" }, { value: "declined", label: "Declined" }] },
  { key: "locked", label: "Locked", type: "bool" },
  { key: "done", label: "Done", type: "bool" },
  { key: "upcoming", label: "Upcoming", type: "bool" }
];

export const scheduleKind: ViewKind = {
  id: "schedule", order: 55, many: { label: "Scheduled items" }, one: { label: "Scheduled item" }, icon: "fa-calendar-days",
  home: { app: "portal.scheduling", capability: "platform.scheduling" },
  offered: ctx => hasPermission(ctx, "view_schedule") && hasPermission(ctx, "view_projects"),
  layouts: ["calendar", "team", "jobs", "list"], usual_layouts: ["calendar", "team", "jobs", "list"],
  own_layouts: [{ id: "calendar", label: "Calendar", icon: "fa-calendar-days" }, { id: "team", label: "Team", icon: "fa-user-group" }, { id: "jobs", label: "Timeline", icon: "fa-chart-gantt" }],
  client: "schedule-views/view-kind.js", options,
  start: { sort: [{ key: "start_at", dir: "asc" }] },
  group_by: "", quick: ["kind", "assigned_user_ids", "crew_ids"], opens: "own", subject: "project",
  about: "What is on the schedule: visits, work, deliveries, equipment and events, with when and who. As a list without dates of its own it is the next 90 days, or the days of options.range when options.within is true (a view named for its days). Work with no date yet is not here.",
  fields: async from => {
    const { scheduleContext, scheduleTypes, readLanes } = await import("../../scheduling/schedule.js"), ctx = await scheduleContext(viewerOf(from)), lanes = await readLanes(ctx);
    const choices = (list: typeof lanes) => list.map(lane => ({ value: lane.kind === "person" ? lane.id : lane.key, label: lane.name }));
    const departments = (ctx.auth.organizationStructure?.catalog.departments || []).filter(entry => entry.status !== "archived").map(entry => ({ value: str(entry.id), label: str((entry as unknown as JsonObject).name) || str(entry.id) }));
    const types = scheduleTypes(ctx).map(({ id, name }) => ({ value: id, label: name }));
    const own: Record<string, CrmField["options"]> = { assigned_user_ids: choices(lanes.filter(lane => lane.kind === "person")), crew_ids: choices(lanes.filter(lane => lane.kind !== "person")), department_ids: departments, type_id: types };
    return { fields: FIELDS.map(field => own[field.key] ? { ...field, options: own[field.key] } : field), labels: {} };
  },
  page: async (from, input) => {
    const [{ doubleBookedItems, needsSomeone, readSchedule }, { MAX_SCHEDULE_RANGE_DAYS }] = await Promise.all([import("../../scheduling/schedule.js"), import("../../scheduling/event-store.js")]);
    const ctx = viewerOf(from), rules = kindRules(input), scope = from.scope || {}, now = Date.now(), between = rules.between("start_at"), upcoming = rules.flag("upcoming");
    // The days a layout shows; a list reads the days its filter names, else what is next (or, of what is past, the last 90).
    const own = options.safeParse(input.definition.options || {}).data, spans = own?.within && own.range ? await daysOf(own.range, ctx, now) : null;
    const near = spans || (upcoming === false ? { from: now - AHEAD * DAY, until: now } : { from: now, until: now + AHEAD * DAY });
    const start = from.range ? Date.parse(from.range.from) : between.from ? Date.parse(between.from) : between.until ? Date.parse(between.until) - AHEAD * DAY : near.from;
    const until = from.range ? Date.parse(from.range.to) : between.until ? Date.parse(between.until) : between.from ? start + AHEAD * DAY : near.until;
    const schedule = await readSchedule(ctx, { from: new Date(start).toISOString(), until: new Date(Math.min(start + MAX_SCHEDULE_RANGE_DAYS * DAY, Math.max(start + 60_000, until))).toISOString(), ...(scope.project_id ? { project_id: scope.project_id } : {}), ...(str(input.search || input.definition.search) ? { text: str(input.search || input.definition.search) } : {}) });
    const doubles = new Set(doubleBookedItems(schedule.items).flatMap(pair => [pair.a.id, pair.b.id])), matches = kindMatcher(FIELDS, input, ctx);
    const contact = scope.contact_id ? new Set((await kindProjectIds(ctx, scope)).ids || []) : null;
    const rows = schedule.items.filter(item => !contact || contact.has(item.project_id)).map((item): CrmRow => ({
      id: item.id, project_id: item.project_id, when: whenOf(item, schedule.timezone), start_at: item.start, end_at: item.end, title: item.title, project_title: item.project_title, address: item.address, kind: item.kind, type_id: item.type_id,
      who_names: item.assignees.map(entry => entry.name).join(", "), assigned_user_ids: item.assignees.filter(entry => entry.kind === "organization_user").map(entry => entry.id),
      crew_ids: [...item.assignees.filter(entry => entry.kind !== "organization_user"), ...item.equipment].map(entry => entry.key), department_ids: item.department_ids,
      nobody: needsSomeone(item), double_booked: doubles.has(item.id), confirmation: item.confirmation, locked: item.locked, done: item.done, upcoming: Date.parse(item.end || item.start) > now, item: item as unknown as JsonObject
    })).filter(matches);
    const order = input.definition.sort[0]?.key === "start_at" && input.definition.sort[0]?.dir === "desc" && !from.range ? -1 : 1;
    const at = (row: CrmRow) => ({ at: str(row.start_at), id: row.id }), compare = (a: { at: string; id: string }, b: { at: string; id: string }) => order * (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    rows.sort((a, b) => compare(at(a), at(b)));
    const after = readCursor(input.cursor), rest = after ? rows.filter(row => compare(at(row), after) > 0) : rows, limit = Math.max(1, Number(input.limit) || 100), page = rest.slice(0, limit), last = page.at(-1);
    return { total: rows.length, rows: page, next: last && rest.length > limit ? cursorOf(str(last.start_at), last.id) : "" };
  }
};
