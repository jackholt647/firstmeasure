import { zodToJsonSchema } from "zod-to-json-schema";
import type { PlatformAuthContext } from "../platform/auth.js";
import { forbidden, notFound } from "../platform/errors.js";
import { SCHEDULE_MANAGE } from "../appointments/department-access.js";
import { registerAction } from "../platform/publication/actions.js";
import type { JsonSchema, PublicationContext, SourceRef } from "../platform/publication/contracts.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import { registerDataProvider } from "../platform/publication/providers.js";
import { contentHash } from "../platform/publication/validation.js";
import { applyScheduleChanges, keepSchedulePlan, scheduleChangesSchema, undoScheduleChanges } from "./changes.js";
import { ITEM_KINDS, freeTimeSchema, readFreeTime, readSchedule, readScheduleAttention, readWaiting, scheduleQuerySchema } from "./schedule.js";

/**
 * The schedule for everything that is not the Scheduling app: the assistant, the widgets, custom apps and outside
 * agents (docs/architecture/schedule-views.md, "The published schedule"). Reads and changes both run as the person.
 */
const str = { type: "string" }, bool = { type: "boolean" }, int = { type: "integer" }, num = { type: "number" }, strings = { type: "array", items: str };
const object = (properties: Record<string, unknown>, optional: string[] = []) => ({ type: "object", required: Object.keys(properties).filter((key) => !optional.includes(key)), properties, additionalProperties: false });
const array = (items: unknown) => ({ type: "array", items });
const nullable = (schema: unknown) => ({ anyOf: [schema, { type: "null" }] });
const args = (schema: Parameters<typeof zodToJsonSchema>[0]) => zodToJsonSchema(schema, { $refStrategy: "none" }) as JsonSchema;
const kind = { enum: [...ITEM_KINDS] };
const assignee = object({ key: str, kind: str, id: str, name: str, unit_id: str });
const itemSchema = object({
  id: str, kind, span: bool, type_id: str, type: str, title: str, project_id: str, project_title: str, address: str, place: nullable(object({ lat: num, lng: num })), stage: nullable(object({ id: str, label: str, color: str })),
  department_ids: strings, branch_id: str, start: str, end: str, all_day: bool, minutes: num, parent_id: str, depends_on: array(object({ id: str, type: str, lag_minutes: num })),
  assignees: array(assignee), equipment: array(object({ key: str, id: str, name: str })), color: str, icon: str, status: str, locked: bool, done: bool, finished: nullable(bool), floating: bool, repeats: bool, confirmation: str, revision: int, can_edit: bool
});
const waitingSchema = object({ id: str, event_id: str, project_id: str, kind, title: str, project_title: str, address: str, days: int, minutes: num, start: str, needs: { enum: ["date", "person"] }, assignees: array(assignee), children: array(object({ id: str, event_id: str, kind, title: str })) });
const laneSchema = object({ key: str, kind: { enum: ["person", "group", "company", "equipment"] }, id: str, name: str, photo: str, color: str, icon: str, type: str, department_ids: strings, member_ids: strings, works: object({ sales: bool, production: bool }) });
const counts = { type: "object", additionalProperties: int };
export const scheduleSchema: JsonSchema = object({
  timezone: str, from: str, until: str, can_edit: bool, items: array(itemSchema),
  totals: object({ items: int, shown: int, by_kind: counts, by_day: counts, by_assignee: array(object({ key: str, name: str, items: int })), nobody: int, double_booked: int }),
  lanes: array(laneSchema), waiting: array(waitingSchema), departments: array(object({ id: str, name: str }))
}, ["lanes", "waiting", "departments"]);
const brief = object({ id: str, project_id: str, title: str, project_title: str, start: str, end: str, all_day: bool, assignees: strings });
const attentionSchema: JsonSchema = object({
  timezone: str, from: str, until: str, counts: object({ double_booked: int, nobody: int, off: int, staffing: int, waiting: int }),
  double_booked: array(object({ name: str, assignee: str, item: brief, other: object({ id: str, project_id: str, title: str, project_title: str, start: str, end: str }) })),
  nobody: array(brief), off: array(object({ item: brief, message: str })), staffing: array(object({ item: brief, message: str })), waiting: array(waitingSchema)
});
const freeSchema: JsonSchema = object({
  timezone: str, from: str, until: str, minutes: int, free_count: int, assumed_hours: nullable(object({ start: str, end: str })),
  rows: array(object({ key: str, name: str, kind: str, works: object({ sales: bool, production: bool }), free: array(object({ from: str, until: str, minutes: int })), free_days: strings, starts_on: strings, booked: int }))
});
const held = nullable(object({ start: str, end: str, all_day: bool, when: str, assignees: array(object({ key: str, name: str })), equipment: strings, after: strings, locked: bool, finished: bool }));
const note = object({ code: str, message: str, event_id: str });
const plan = {
  timezone: str, label: str, changes: array(object({ id: str, project_id: str, kind, title: str, project_title: str, because: { enum: ["asked", "under", "linked"] }, action: { enum: ["added", "removed", "changed"] }, before: held, after: held })),
  days_off: array(object({ assignee: str, name: str, from: str, until: str, off: bool, reason: str, when: str })), warnings: array(note), problems: array(note), can_apply: bool, signature: str
};
const planSchema = object({ ...plan, plan_id: str, asked: bool }, ["asked"]);
const appliedSchema = object({ ...plan, change_id: str, undo: object({ action: str, input: { type: "object" }, label: str }) });
/** GP-783's plan, as `routing/service.ts previewDayRoutes` returns it, with the changes that would save it. */
const routeSchema = { type: "object", required: ["date", "status", "drive_minutes", "changes", "left_out", "routes", "apply"], additionalProperties: true, properties: { date: str, status: str, drive_minutes: { type: "object" }, changes: { type: "array" }, left_out: { type: "array" }, routes: { type: "array" }, apply: { type: "array" } } };

const person = (ctx: PublicationContext): PlatformAuthContext => { if (!ctx.auth) throw forbidden("schedule_person_required", "The schedule is read and changed as a person."); return ctx.auth; };
type RoutePreview = { changes: Array<{ event_id: string; project_id: string; from: string; to: string; event_revision: number }> } & Record<string, unknown>;
/** Who should take which of a day's visits so the driving is shortest. Changes who goes, never when; saves nothing. */
export async function readRoutePlan(auth: PlatformAuthContext, input: { date: string; assignees?: string[] }) {
  // The planner is the Team view's (docs/architecture/schedule-views.md, "Plan route").
  const routing = await import("../routing/service.js") as unknown as { previewDayRoutes?: (orgId: string, input: { date: string; assignees?: string[]; branch_id?: string }, auth: PlatformAuthContext) => Promise<RoutePreview> };
  if (!routing.previewDayRoutes) throw notFound("route_planner_unavailable", "Planning a route is not available yet.");
  const found = await routing.previewDayRoutes(auth.orgId, { ...input, branch_id: auth.branchId || "default" }, auth);
  return { ...found, apply: found.changes.map((change) => ({ id: change.event_id, ...(change.project_id ? { project_id: change.project_id } : {}), ...(change.from ? { remove: [change.from] } : {}), add: [change.to], revision: change.event_revision })) };
}

let registered = false;
export function registerScheduleChangesPublication() {
  if (registered) return;
  registered = true;
  const access = { scopes: ["organization"] as const, permissions: ["view_schedule"] };
  const read = (run: (auth: PlatformAuthContext, input: unknown) => Promise<unknown>) => async (ctx: PublicationContext, ref: SourceRef) => { const value = await run(person(ctx), ref.args || {}); return { value: value as never, revision: `sha256:${contentHash(value)}` }; };
  registerDataProvider({ id: "schedule", version: "1", apps: ["scheduling", "project-schedule"], exports: {
    items: {
      description: "What is on the schedule between two moments: jobs, visits, deliveries, equipment and other events, each with its project, address, times, who and what is on it, what it sits under (`parent_id`) and what it waits on (`depends_on`). `from` and `until` are dates (whole days, `until` included, in the company's time zone) or exact times; left out, the coming week. Filter with `who` (assignee keys such as `organization_user:<id>`, `me`, or `nobody`; a person also finds what their groups are on), `kinds`, `type_ids`, `department_ids`, `project_id` (that whole project, dated or not) and `text`. `include` adds `lanes` (everyone who can hold work), `waiting` (work without a date) and `departments`. `totals` counts everything found, by kind, day and assignee, also when `limit` cut the rows: use it to say how many. `done` only says that an item's time is over; the work is finished only when `finished` is true. Only what the reader may see.",
      schema: scheduleSchema, schemaVersion: "1", argsSchema: args(scheduleQuerySchema), access, read: read(readSchedule)
    },
    waiting: {
      description: "What waits to be scheduled: visits with no date or nobody on them, work and deliveries without a date (what belongs together is one row, with the rest as `children`), and sold projects with nothing planned. `needs` says whether it needs a date or a person. Place a row with schedule.changes.preview and .apply, using its `id`.",
      schema: object({ rows: array(waitingSchema), total: int, need_date: int, need_person: int }), schemaVersion: "1", argsSchema: args(scheduleQuerySchema.pick({ department_ids: true, kinds: true, project_id: true, text: true, limit: true })), access, read: read(readWaiting)
    },
    attention: {
      description: "What needs a look on the schedule in a range (left out: the coming week): people and crews on two things at once, visits and work with nobody on them, people who are off, staffing requirements not met, and what waits for a date. `counts` has how many of each. Read this first when asked what is wrong, what to fix or how a week looks.",
      schema: attentionSchema, schemaVersion: "1", argsSchema: args(scheduleQuerySchema.pick({ from: true, until: true, department_ids: true, who: true })), access, read: read(readScheduleAttention)
    },
    free_time: {
      description: "Who is free, and when: for each person, crew, company and unit, the openings of at least `minutes` inside their working hours (or `assumed_hours` for anyone without hours of their own), and for work of whole days (`minutes` of 1440 or more) the dates it can start on. Narrow with `who`, `works` (sales or production), `kind` and `department_ids`; `ignore_event_id` leaves out the item being moved. Fewest things booked first.",
      schema: freeSchema, schemaVersion: "1", argsSchema: args(freeTimeSchema), access, read: read(readFreeTime)
    }
  } });
  const base = { version: "1", implementation: backendImplementationDigest(), domain: "scheduling", policy: { scopes: ["organization"] as const, permissions: [SCHEDULE_MANAGE], scopedPermissions: true, authorize: () => undefined } };
  const everywhere = ["api", "agent"] as const;
  const changesHelp = "Each change names an item by `id` (an event id, or a waiting row's id) and what changes: `start` (a date for whole days, or a time in the company's time such as 2026-10-22T14:00; its length stays), `end`, `minutes`, `by_days`, `add` / `remove` / `assignees` (assignee keys, `me`, or `equipment:<id>`; `assignees` is who has it instead of whoever has it now, which is what \"give it to Ben\" or \"assign it to Ben\" means; `add` only when the person says also, too or with), `unschedule` (back to waiting), `after` / `not_after` (it starts after those items of its project), `locked`, `finished` (a person says the work is done; its time being over, `done`, is not that; false when it is not after all), `delete`. `project_id` alone with a `start` places that project's waiting work; `create` with a title adds something new; `day_off` marks someone off for whole days (`off: false` takes it away). What sits under an item and what is linked to it moves with it.";
  registerAction({ ...base, id: "schedule.changes.preview", effect: "read", idempotency: "none", executionKinds: [...everywhere], description: `Work out what a set of schedule changes would do, without saving: every item that would change with its time and people before and after (\`because\`: asked, under or linked), warnings (double booked, off, nobody on it, in the past, out of order, repeats) and problems that stop it. Returns a \`plan_id\` to save exactly this with schedule.changes.apply. ${changesHelp}`, inputSchema: args(scheduleChangesSchema), outputSchema: planSchema, execute: (ctx, _target, input) => keepSchedulePlan(person(ctx), input, ctx.turnId) });
  registerAction({ ...base, id: "schedule.changes.apply", effect: "write", idempotency: "required", executionKinds: [...everywhere], description: `Save schedule changes as the person, as if they had made them on the schedule: a \`plan_id\` from schedule.changes.preview, or \`changes\` directly. FirstMate's assistant always previews first and saves the plan only after the person said yes in a later message: a yes saves the \`plan_id\` they were shown, without previewing again, and the same request made again is not a yes but shows the plan again. All or nothing; the answer says how to undo it. ${changesHelp}`, inputSchema: { type: "object", additionalProperties: false, properties: { plan_id: str, changes: (args(scheduleChangesSchema) as { properties: Record<string, unknown> }).properties.changes, label: str } }, outputSchema: appliedSchema, execute: (ctx, _target, input) => applyScheduleChanges(person(ctx), input, { turnId: ctx.turnId, mustAsk: ctx.executionKind === "agent" }) });
  registerAction({ ...base, id: "schedule.changes.undo", effect: "write", idempotency: "required", executionKinds: [...everywhere], description: "Take back a saved set of schedule changes by its `change_id` (`redo: true` puts it in place again). Refused when something it touched was changed since.", inputSchema: object({ change_id: str, redo: bool }, ["redo"]), outputSchema: object({ change_id: str, state: str, label: str, items: int, project_ids: strings }), execute: (ctx, _target, input) => undoScheduleChanges(person(ctx), input as { change_id: string; redo?: boolean }) });
  registerAction({ ...base, id: "schedule.route.preview", effect: "read", idempotency: "none", executionKinds: [...everywhere], description: "Plan who takes which of a day's visits so there is less driving, without saving: the changes (who goes, never when), driving minutes before and after, each person's stops, and what was left out and why. Pass `apply` to schedule.changes.preview to show and save it.", inputSchema: object({ date: str, assignees: strings }, ["assignees"]), outputSchema: routeSchema, execute: (ctx, _target, input) => readRoutePlan(person(ctx), input as { date: string; assignees?: string[] }) });
}
