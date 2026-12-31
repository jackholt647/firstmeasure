import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import vm from "node:vm";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

/**
 * The published schedule (docs/architecture/schedule-views.md): what it reads, and that a change saved through it does
 * what the same change by hand does: what sits under an item and what is linked to it moves too, warnings warn, the
 * writers' rules hold, and one undo puts all of it back.
 */
process.env.TZ = "America/New_York"; // the browser library works in the page's zone; the company's here
const ZONE = "America/New_York", dir = await mkdtemp(path.join(os.tmpdir(), "schedule-changes-"));
Object.assign(process.env, {
  NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"),
  FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), WORKFORCE_STORAGE_ROOT: path.join(dir, "workforce"), PLATFORM_HEARTBEAT_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
  WORK_SCHEDULER_DISABLED: "1", APPOINTMENT_CONFIRMATIONS_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1"
});
after(async () => { await (await import("../scheduling/changes.js")).closeScheduleChangeDatabase(); await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_schedule_changes", target = { scope: "organization" as const, organizationId: ORG };
const auth = (userId: string, permissions: Record<string, boolean>) => ({ orgId: ORG, userId, role: "owner", permissions, branchId: "default", identity: {}, organization: {}, user: {}, capabilities: { effectiveByKey: {} }, applicationAccess: { management: { enabled: true, permissions } }, accessProfile: { roles: [] } } as any);
const owner = auth("owner", { "*": true });
const viewer = { ...auth("viewer", { view_schedule: true, view_projects: true }), role: "member" };
const at = (day: string, clock = "00:00") => new Date(`${day}T${clock}:00`).toISOString();
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** A Monday a few weeks out, so nothing is in the past. */
const MON = (() => { let day = plus(new Date().toISOString().slice(0, 10), 21); while (new Date(`${day}T12:00:00Z`).getUTCDay() !== 1) day = plus(day, 1); return day; })();
const D = (days: number) => plus(MON, days);
const allDay = (from: string, days: number) => ({ start_at: at(from), end_at: at(plus(from, days)), all_day: true, schedule_granularity: "date", duration_minutes: days * 1440, status: "scheduled" });
const timed = (day: string, from: string, until: string) => ({ start_at: at(day, from), end_at: at(day, until), all_day: false, schedule_granularity: "time", duration_minutes: (Date.parse(at(day, until)) - Date.parse(at(day, from))) / 60_000, status: "scheduled" });

let ready: Promise<{ red: string; blue: string }> | null = null;
function setup() {
  return ready ||= (async () => {
    const s = await import("../platform/storage.js");
    await s.createOrganization({ id: ORG, name: "Changes" });
    await s.saveGlobal(ORG, { data: { timezone: ZONE, app_flags: { platform: { expanded_access: true } } } }, { replace: false });
    await enableExpandedPlatformFixture(ORG, {});
    for (const [id, name] of [["ana", "Ana"], ["ben", "Ben"], ["cy", "Cy"], ["owner", "Olive"], ["viewer", "Vic"]] as const) await s.upsertDocument(ORG, "users", { id, data: { name, email: `${id}@example.test`, status: "active", role_ids: ["sales_appointments"], access_role_ids: ["sales_appointments"] } });
    const workforce = await import("../workforce/storage.js");
    const red = String((await workforce.createResourceGroup(ORG, { name: "Red crew", kind_id: "crew", member_user_ids: ["ana", "cy"] })).id), blue = String((await workforce.createResourceGroup(ORG, { name: "Blue crew", kind_id: "crew", member_user_ids: ["ben"] })).id);
    const crew = (id: string, name: string) => [{ kind: "resource_group", id, name, role: "crew" }], person = (id: string, name: string) => ({ assigned_user_ids: [id], assigned_users: [{ id, name }], assigned_user_id: id, assigned_user_name: name });
    await s.upsertDocument(ORG, "projects", { id: "brandt", data: { title: "Brandt", customer_name: "Brandt", address: "1 Oak St", events: [
      { id: "visit", title: "Sales appointment", type_id: "sales_appointment", department_ids: ["sales"], ...timed(D(0), "10:00", "11:00"), ...person("ana", "Ana") }
    ] } });
    await s.upsertDocument(ORG, "projects", { id: "frank", data: { title: "Frank", customer_name: "Frank", address: "2 Elm St", events: [
      { id: "tear", title: "Tear-off", type_id: "project_work", ...allDay(D(1), 1), resource_refs: crew(red, "Red crew") },
      { id: "delivery", title: "Shingles", type_id: "material_delivery", parent_event_id: "tear", placement: { anchor: "start", offset: { value: -1, unit: "day" } }, ...allDay(D(0), 1) },
      { id: "roof", title: "Roof", type_id: "project_work", ...allDay(D(2), 2), resource_refs: crew(red, "Red crew"), depends_on: [{ id: "d", event_id: "tear", type: "finish_to_start" }] },
      { id: "gutters", title: "Gutters", type_id: "project_work", ...allDay(D(4), 1), resource_refs: crew(blue, "Blue crew"), depends_on: [{ id: "d", event_id: "roof" }], locked: true }
    ] } });
    await s.upsertDocument(ORG, "projects", { id: "gray", data: { title: "Gray", customer_name: "Gray", address: "3 Ash St", events: [
      { id: "job", title: "Siding", type_id: "project_work", status: "unscheduled", start_at: "", end_at: "", all_day: true, duration_minutes: 2880 },
      { id: "job_drop", title: "Siding boards", type_id: "material_delivery", status: "unscheduled", parent_event_id: "job", placement: { anchor: "start", offset: { value: -1, unit: "day" } }, start_at: "", end_at: "", all_day: true },
      { id: "job_paint", title: "Paint", type_id: "project_work", status: "unscheduled", parent_event_id: "job", placement: { anchor: "end", offset: { value: 0, unit: "day" } }, start_at: "", end_at: "", all_day: true, duration_minutes: 1440 }
    ] } });
    await s.upsertDocument(ORG, "projects", { id: "sold", data: { title: "Hart", customer_name: "Hart", address: "4 Fir St", lifecycle: { sold_at: at(plus(MON, -40)) }, events: [] } });
    await s.upsertDocument(ORG, "calendar_events", { id: "floating_meeting", data: { title: "Yard meeting", type_id: "custom", ...timed(D(0), "10:30", "11:30"), ...person("ben", "Ben") } });
    return { red, blue };
  })();
}
async function publication() { const { initializePublication } = await import("../platform/publication/bootstrap.js"); initializePublication(); return { ...(await import("../platform/publication/providers.js")), ...(await import("../platform/publication/actions.js")), ...(await import("../platform/publication/context.js")) }; }
async function read(name: string, args: unknown, who = owner) {
  const p = await publication(), result: any = await p.readPublishedData(p.userPublicationContext(who), { provider: "schedule", export: name, target, args } as any);
  if (result.status !== "ready") throw Error(JSON.stringify(result));
  return result.value;
}
let calls = 0;
async function act(action: string, input: unknown, who = owner, options: any = {}) { const p = await publication(); return (await p.invokeAction(p.userPublicationContext(who, { mode: "command", ...options }), { action, target }, input, { idempotencyKey: `k${++calls}` })).value as any; }
const change = (...changes: unknown[]) => act("schedule.changes.apply", { changes });
const stored = async (projectId: string) => Object.fromEntries(((await (await import("../platform/storage.js")).readDocument(ORG, "projects", projectId)).data as any).events.map((event: any) => [event.id, event])) as Record<string, any>;
const days = (event: any) => [event.start_at ? new Date(event.start_at).toLocaleDateString("en-CA", { timeZone: ZONE }) : "", event.end_at ? new Date(event.end_at).toLocaleDateString("en-CA", { timeZone: ZONE }) : ""];

test("the read answers for the range, with names, counts, filters and what each item is", async () => {
  const { red } = await setup();
  const week = await read("items", { from: MON, until: D(6), include: ["lanes", "waiting", "departments"] });
  assert.equal(week.timezone, ZONE);
  assert.deepEqual(week.items.map((item: any) => [item.id, item.kind]), [["delivery", "delivery"], ["visit", "visit"], ["floating_meeting", "other"], ["tear", "job"], ["roof", "job"], ["gutters", "job"]]);
  const visit = week.items.find((item: any) => item.id === "visit");
  assert.deepEqual([visit.title, visit.project_title, visit.address, visit.assignees[0].name, visit.can_edit], ["1 Oak St", "1 Oak St", "1 Oak St", "Ana", true], "a title that only repeats the type gives way to the job's, which without a contact is its address");
  assert.deepEqual([week.totals.items, week.totals.by_kind, week.totals.nobody], [6, { delivery: 1, visit: 1, other: 1, job: 3 }, 0]);
  assert.deepEqual(week.totals.by_assignee.map((row: any) => [row.name, row.items]), [["Red crew", 2], ["Ana", 1], ["Ben", 1], ["Blue crew", 1]]);
  assert.ok(week.lanes.some((lane: any) => lane.key === `resource_group:${red}` && lane.kind === "group" && lane.works.production));
  assert.deepEqual(week.waiting.map((row: any) => [row.id, row.title, row.days, row.children.length]), [["bundle:gray:job", "Siding", 2, 2], ["project:sold", "Hart", 1, 0]]);
  // A person finds what their crew is on; nobody finds what has no one.
  assert.deepEqual((await read("items", { from: MON, until: D(6), who: ["organization_user:ana"] })).items.map((item: any) => item.id), ["visit", "tear", "roof"]);
  assert.deepEqual((await read("items", { from: MON, until: D(6), text: "elm roof" })).items.map((item: any) => item.id), ["roof"]);
  const cut = await read("items", { from: MON, until: D(6), limit: 2 });
  assert.deepEqual([cut.items.length, cut.totals.items, cut.totals.shown], [2, 6, 2], "the count is of everything");
  assert.equal((await read("items", { project_id: "gray" })).items.length, 3, "a project is read whole, dated or not");
  assert.equal((await read("items", { from: MON, until: D(6) }, viewer)).items.find((item: any) => item.id === "visit").can_edit, false);
});

test("people are named the way they are spoken of, and a filter on them is the rows Team has", async () => {
  const { red } = await setup(), week = { from: MON, until: D(6) }, ids = (value: any) => value.items.map((item: any) => item.id);
  assert.deepEqual(ids(await read("items", { ...week, who: ["Ana"] })), ["visit", "tear", "roof"]);
  assert.deepEqual(ids(await read("items", { ...week, who: ["red crew"] })), ["tear", "roof"]);
  assert.deepEqual(ids(await read("items", { ...week, who: ["me"] }, auth("ben", { "*": true }))), ["floating_meeting", "gutters"]);
  const lanes = (await read("items", { ...week, who: ["Ana", `resource_group:${red}`], include: ["lanes"] })).lanes.map((lane: any) => lane.key);
  assert.deepEqual([...lanes].sort(), ["organization_user:ana", `resource_group:${red}`].sort());
});

test("a saved view reads the same schedule under its own filter, a page at a time", async () => {
  const { red } = await setup();
  const { runKindPage } = await import("../crm/views.js"), { scheduleKind } = await import("../crm/kinds/schedule.js");
  const range = { from: at(MON), to: at(D(7)) }, all = { match: "all", rules: [] as any[] };
  const page = (rules: any[], more: any = {}, who: any = owner) => runKindPage({ ctx: who, orgId: ORG, range } as any, "schedule", { definition: { filter: { ...all, rules } }, limit: 100, ...more } as any) as Promise<any>;
  const ids = (value: any) => value.rows.map((row: any) => row.id);
  assert.deepEqual(ids(await page([])), ["delivery", "visit", "floating_meeting", "tear", "roof", "gutters"]);
  assert.deepEqual(ids(await page([{ field: "kind", operator: "in", value: ["job"] }])), ["tear", "roof", "gutters"]);
  assert.deepEqual(ids(await page([{ field: "crew_ids", operator: "in", value: [`resource_group:${red}`] }])), ["tear", "roof"]);
  assert.deepEqual(ids(await page([{ field: "assigned_user_ids", operator: "in", value: ["$me"] }], {}, auth("ben", { "*": true }))), ["floating_meeting"]);
  assert.deepEqual(ids(await page([{ field: "locked", operator: "equals", value: true }])), ["gutters"]);
  // A view named for its days counts and lists those only; the 90 days ahead are everything else's.
  const counted = async (options: any) => (await runKindPage({ ctx: owner, orgId: ORG } as any, "schedule", { definition: { filter: { ...all, rules: [] }, options }, limit: 100 } as any) as any).total;
  assert.deepEqual([await counted({ range: "day" }), await counted({ range: "day", within: true })], [6, 0]);
  const seen: string[] = [];
  let cursor = "", turns = 0;
  do { const next = await page([], { limit: 4, cursor }); seen.push(...ids(next)); assert.equal(next.total, 6); cursor = next.next; } while (cursor && ++turns < 5);
  assert.deepEqual(seen, ["delivery", "visit", "floating_meeting", "tear", "roof", "gutters"], "pages neither repeat nor skip");
  assert.equal((await page([])).rows[1].item.title, "1 Oak St", "a row brings the item a schedule view draws");
  const said = Object.fromEntries((await page([])).rows.map((row: any) => [row.id, row.when]));
  assert.match(said.visit, /^Mon, \w{3} \d+, 10:00 AM$/); assert.match(said.delivery, /^Mon, \w{3} \d+$/); assert.match(said.roof, /^Wed, \w{3} \d+ · 2 days$/);
  assert.equal(scheduleKind.offered!(auth("nobody", { view_projects: true }) as any), false, "someone who may not see the schedule has no view of it");
});

test("a suggested question is offered while what it asks about is so", async () => {
  await setup();
  const { scheduleFacts } = await import("../scheduling/schedule-facts.js");
  const before = Date.parse(at(D(-1), "12:00")), facts = await scheduleFacts(owner as any, before);
  assert.deepEqual([facts.can_change, facts.anything_tomorrow, facts.waiting, facts.double_booked_tomorrow, facts.nobody_tomorrow], [true, true, true, false, false]);
  assert.equal((await scheduleFacts(viewer as any, before)).can_change, false);
  assert.equal((await scheduleFacts(owner as any, Date.parse(at(D(20), "12:00")))).anything_tomorrow, false);
  assert.deepEqual(await scheduleFacts(auth("nobody", {}) as any, before), {});
});

test("moving an item moves what sits under it and what is linked to it, warns, and one undo puts it all back", async () => {
  await setup();
  const before = await stored("frank");
  const preview = await act("schedule.changes.preview", { changes: [{ id: "tear", start: D(3) }] });
  assert.deepEqual(preview.changes.map((entry: any) => [entry.id, entry.because]), [["tear", "asked"], ["delivery", "under"], ["roof", "linked"]]);
  assert.ok(preview.warnings.some((entry: any) => entry.code === "linked_stays" && /Gutters.*locked/.test(entry.message)), JSON.stringify(preview.warnings));
  assert.deepEqual(await stored("frank"), before, "a preview saves nothing");
  const done = await act("schedule.changes.apply", { plan_id: preview.plan_id });
  let now = await stored("frank");
  assert.deepEqual([days(now.tear), days(now.delivery), days(now.roof), days(now.gutters)], [[D(3), D(4)], [D(2), D(3)], [D(4), D(6)], [D(4), D(5)]]);
  assert.deepEqual(done.undo, { action: "schedule.changes.undo", input: { change_id: done.change_id }, label: "Move Tear-off" });
  await assert.rejects(() => act("schedule.changes.apply", { plan_id: preview.plan_id }), /already saved/);
  await act("schedule.changes.undo", { change_id: done.change_id });
  now = await stored("frank");
  for (const id of ["tear", "delivery", "roof", "gutters"]) assert.deepEqual(days(now[id]), days(before[id]), id);
  await act("schedule.changes.undo", { change_id: done.change_id, redo: true });
  assert.deepEqual(days((await stored("frank")).roof), [D(4), D(6)], "and again");
  await act("schedule.changes.undo", { change_id: done.change_id });
});

test("a time and a person in one change; a day alone keeps the time; the company's time is meant", async () => {
  await setup();
  const done = await change({ id: "visit", start: `${D(0)}T14:00`, add: ["organization_user:ben"], remove: ["organization_user:ana"] });
  let event = (await stored("brandt")).visit;
  assert.deepEqual([event.start_at, event.end_at, event.assigned_user_ids], [at(D(0), "14:00"), at(D(0), "15:00"), ["ben"]]);
  await change({ id: "visit", start: D(1) });
  event = (await stored("brandt")).visit;
  assert.equal(event.start_at, at(D(1), "14:00"));
  await assert.rejects(() => act("schedule.changes.undo", { change_id: done.change_id }), /changed since/, "an older change is not undone over a newer one");
  const back = await change({ id: "visit", by_days: -1 });
  assert.equal(back.changes[0].before.when.includes("2:00"), true, back.changes[0].before.when);
  // Ben is on the yard meeting at 10:30.
  const twice = await act("schedule.changes.preview", { changes: [{ id: "visit", start: `${D(0)}T10:00` }] });
  assert.ok(twice.warnings.some((entry: any) => entry.code === "double_booked" && /Ben/.test(entry.message)), JSON.stringify(twice));
  // Moved out of each other's way in one go, they are not.
  const both = await act("schedule.changes.preview", { changes: [{ id: "visit", start: `${D(0)}T10:00` }, { id: "floating_meeting", start: `${D(0)}T16:00` }] });
  assert.equal(both.warnings.filter((entry: any) => entry.code === "double_booked").length, 0, JSON.stringify(both.warnings));
  await change({ id: "visit", start: `${D(0)}T10:00`, assignees: ["organization_user:ana"] });
  const meeting = await change({ id: "floating_meeting", start: `${D(0)}T16:00` });
  await act("schedule.changes.undo", { change_id: meeting.change_id });
});

test("work is said to be finished, or not after all, and one undo takes it back", async () => {
  await setup();
  const done = await change({ id: "gutters", finished: true });
  assert.equal(done.label, "Finish Gutters");
  let gutters = (await stored("frank")).gutters;
  assert.deepEqual([gutters.status, !!gutters.completed_at], ["completed", true]);
  await assert.rejects(() => change({ id: "gutters", finished: true }), /already like that/);
  await act("schedule.changes.undo", { change_id: done.change_id });
  gutters = (await stored("frank")).gutters;
  assert.deepEqual([gutters.status, !!gutters.completed_at], ["scheduled", false]);
  await change({ id: "gutters", finished: true });
  await change({ id: "gutters", finished: false });
  assert.equal(!!(await stored("frank")).gutters.completed_at, false);
  await assert.rejects(() => change({ id: "bundle:gray:job", finished: true }), /which day|no date yet/);
});

test("placing a waiting job places what is under it and gives the crew to its unassigned work", async () => {
  const { blue } = await setup();
  const done = await change({ id: "bundle:gray:job", start: D(7), add: [`resource_group:${blue}`] });
  let now = await stored("gray");
  assert.deepEqual([days(now.job), days(now.job_drop), days(now.job_paint)], [[D(7), D(9)], [D(6), D(7)], [D(9), D(10)]]);
  assert.deepEqual([now.job, now.job_paint, now.job_drop].map((event) => (event.resource_refs || []).map((ref: any) => ref.id)), [[blue], [blue], []]);
  assert.equal((await read("waiting", {})).rows.some((row: any) => row.project_id === "gray"), false);
  await act("schedule.changes.undo", { change_id: done.change_id });
  now = await stored("gray");
  assert.deepEqual([now.job.status, now.job.start_at, now.job_paint.start_at, now.job_paint.resource_refs.length, now.job.resource_refs.length], ["unscheduled", "", "", 0, 0]);
  // A sold project with nothing planned gets its work; back to waiting with the undo.
  const sold = await change({ project_id: "sold", start: D(8) });
  assert.equal(sold.changes[0].action, "added");
  assert.equal(Object.keys(await stored("sold")).length, 1);
  await act("schedule.changes.undo", { change_id: sold.change_id });
  assert.equal(Object.keys(await stored("sold")).length, 0);
});

test("back to waiting, links and locks, adding and deleting, each with its undo", async () => {
  await setup();
  const off = await change({ id: "tear", unschedule: true });
  assert.ok(off.warnings.some((entry: any) => entry.code === "others_wait"));
  assert.deepEqual([(await stored("frank")).tear.start_at, (await stored("frank")).delivery.start_at], ["", ""], "its delivery waits with it");
  await act("schedule.changes.undo", { change_id: off.change_id });
  assert.deepEqual(days((await stored("frank")).delivery), [D(0), D(1)]);
  await assert.rejects(() => change({ id: "tear", after: [{ id: "roof" }] }), /wait on each other/);
  await assert.rejects(() => change({ id: "gutters", start: D(9) }), /locked/);
  const moved = await change({ id: "gutters", start: D(9), locked: false });
  assert.deepEqual([(await stored("frank")).gutters.locked, days((await stored("frank")).gutters)[0]], [false, D(9)]);
  await act("schedule.changes.undo", { change_id: moved.change_id });
  assert.deepEqual([(await stored("frank")).gutters.locked, days((await stored("frank")).gutters)[0]], [true, D(4)]);
  const linked = await change({ id: "roof", not_after: ["tear"] });
  assert.deepEqual((await stored("frank")).roof.depends_on, []);
  await act("schedule.changes.undo", { change_id: linked.change_id });
  assert.equal((await stored("frank")).roof.depends_on[0].event_id, "tear");
  const made = await change({ create: { title: "Yard clean-up" }, start: `${D(2)}T09:00`, minutes: 120, assignees: ["me"] });
  assert.equal((await read("items", { from: D(2), until: D(2), who: ["me"] })).items[0].title, "Yard clean-up");
  await act("schedule.changes.undo", { change_id: made.change_id });
  assert.equal((await read("items", { from: D(2), until: D(2), who: ["me"] })).items.length, 0);
  const gone = await change({ id: "tear", delete: true });
  assert.deepEqual([(await stored("frank")).tear, (await stored("frank")).delivery.parent_event_id], [undefined, ""]);
  await act("schedule.changes.undo", { change_id: gone.change_id });
  assert.deepEqual([days((await stored("frank")).tear)[0], (await stored("frank")).delivery.parent_event_id], [D(1), "tear"], "and what sat under it is under it again");
});

test("a day off warns about what they are on, shows in free time, and is taken back", async () => {
  await setup();
  const preview = await act("schedule.changes.preview", { changes: [{ day_off: { assignee: "organization_user:ana", from: D(0) } }] });
  assert.ok(preview.warnings.some((entry: any) => entry.code === "still_on" && /Ana is on/.test(entry.message)), JSON.stringify(preview));
  const covered = await act("schedule.changes.preview", { changes: [{ day_off: { assignee: "organization_user:ana", from: D(0) } }, { id: "visit", assignees: ["organization_user:ben"] }] });
  assert.ok(!covered.warnings.some((entry: any) => entry.code === "still_on" && entry.event_id === "visit"), "what the same change gives to somebody else, they are no longer on");
  const free = async () => (await read("free_time", { from: D(0), until: D(0), minutes: 60, who: ["organization_user:ana", "organization_user:ben"] })).rows.map((row: any) => [row.name, row.free.map((gap: any) => `${new Date(gap.from).toLocaleTimeString("en-GB", { timeZone: ZONE, hour: "2-digit", minute: "2-digit" })}-${new Date(gap.until).toLocaleTimeString("en-GB", { timeZone: ZONE, hour: "2-digit", minute: "2-digit" })}`)]).sort();
  assert.deepEqual(await free(), [["Ana", ["08:00-10:00", "11:00-17:00"]], ["Ben", ["08:00-10:30", "11:30-17:00"]]]);
  const done = await change({ day_off: { assignee: "organization_user:ana", from: D(0), until: D(1), reason: "Dentist" } });
  assert.deepEqual((await free())[0], ["Ana", []]);
  assert.ok((await read("attention", { from: D(0), until: D(6) })).counts.off >= 1);
  const works = await change({ day_off: { assignee: "organization_user:ana", from: D(0), off: false } });
  assert.deepEqual((await free())[0]![1]!.length > 0, true, "that one day is worked");
  assert.deepEqual((await read("free_time", { from: D(1), until: D(1), minutes: 60, who: ["organization_user:ana"] })).rows[0].free, [], "the rest of the longer day off stays");
  await act("schedule.changes.undo", { change_id: works.change_id });
  await act("schedule.changes.undo", { change_id: done.change_id });
  assert.deepEqual((await free())[0], ["Ana", ["08:00-10:00", "11:00-17:00"]]);
  // Whole days: the red crew has a job Tuesday to Thursday, so three days in a row start on Friday at the latest.
  const crew = (await read("free_time", { from: D(0), until: D(8), minutes: 1440 * 3, works: "production", kind: "group" })).rows.find((row: any) => row.name === "Red crew");
  assert.deepEqual(crew.starts_on, [D(4), D(5), D(6)]);
});

test("the assistant asks once: it cannot save without a plan, nor in the turn that made it; others cannot save it", async () => {
  await setup();
  const agent = (turnId: string) => ({ executionKind: "agent", turnId });
  await assert.rejects(() => act("schedule.changes.apply", { changes: [{ id: "visit", by_days: 1 }] }, owner, agent("t1")), /Preview the change first/);
  const plan = await act("schedule.changes.preview", { changes: [{ id: "visit", by_days: 1 }] }, owner, agent("t1"));
  await assert.rejects(() => act("schedule.changes.apply", { plan_id: plan.plan_id }, owner, agent("t1")), /wait for the person/);
  await assert.rejects(() => act("schedule.changes.apply", { plan_id: plan.plan_id }, { ...owner, userId: "ben" }, agent("t2")), /not available/);
  await assert.rejects(() => act("schedule.changes.apply", { changes: [{ id: "visit", by_days: 1 }] }, viewer), /not permitted|cannot/);
  // The schedule moved on in between: what was shown is not what would be saved.
  await change({ id: "visit", start: D(2) });
  await assert.rejects(() => act("schedule.changes.apply", { plan_id: plan.plan_id }, owner, agent("t2")), /changed since this was shown/);
  const again = await act("schedule.changes.preview", { changes: [{ id: "visit", start: D(0) }] }, owner, agent("t2"));
  await act("schedule.changes.apply", { plan_id: again.plan_id }, owner, agent("t3"));
  assert.equal(days((await stored("brandt")).visit)[0], D(0));
  const nothing = await act("schedule.changes.preview", { changes: [{ id: "visit", start: D(0) }] }, owner, agent("t3"));
  assert.deepEqual([nothing.can_apply, nothing.plan_id, nothing.problems[0].code], [false, "", "nothing_changes"]);
});

test("worked out again unchanged after they answered, it is still the plan they were asked about", async () => {
  await setup();
  const turn = (id: string) => ({ executionKind: "agent", turnId: `talk/${id}` }), shown = await act("schedule.changes.preview", { changes: [{ id: "visit", by_days: 2 }] }, owner, turn("1"));
  assert.equal(shown.asked, undefined);
  // The same turn asks nothing new; another conversation has not been asked.
  assert.equal((await act("schedule.changes.preview", { changes: [{ id: "visit", by_days: 2 }] }, owner, { executionKind: "agent", turnId: "other/1" })).asked, undefined);
  const again = await act("schedule.changes.preview", { changes: [{ id: "visit", start: D(2) }], label: "Said another way" }, owner, turn("2"));
  assert.deepEqual([again.asked, again.plan_id], [true, shown.plan_id]);
  const other = await act("schedule.changes.preview", { changes: [{ id: "visit", by_days: 3 }] }, owner, turn("2"));
  assert.equal(other.asked, undefined, "something else has to be asked first");
  await assert.rejects(() => act("schedule.changes.apply", { plan_id: other.plan_id }, owner, turn("2")), /wait for the person/);
  const saved = await act("schedule.changes.apply", { plan_id: again.plan_id }, owner, turn("2"));
  assert.equal(days((await stored("brandt")).visit)[0], D(2));
  await act("schedule.changes.undo", { change_id: saved.change_id });
});

test("when one save is refused, the ones before it are taken back", async () => {
  await setup();
  const s = await import("../platform/storage.js"), settings = await import("../scheduling/occupancy.js");
  await settings.saveAssigneeSchedulingSetting(ORG, { assignee: { type: "organization_user", id: "ben" }, overlap: "block" }, owner);
  const plan = await act("schedule.changes.preview", { changes: [{ id: "tear", by_days: -1 }, { id: "visit", start: `${D(0)}T10:30`, assignees: ["organization_user:ben"] }] });
  assert.equal(plan.can_apply, false);
  assert.equal(plan.problems[0].code, "double_booking_blocked");
  await settings.saveAssigneeSchedulingSetting(ORG, { assignee: { type: "organization_user", id: "ben" }, overlap: "inherit" }, owner);
  // A writer that refuses the second save: a department this branch does not have.
  const project = await s.readDocument(ORG, "projects", "brandt"), events = (project.data as any).events;
  await s.upsertDocument(ORG, "projects", { id: "brandt", data: { events: events.map((event: any) => ({ ...event, resource_refs: [{ kind: "equipment_unit", id: "unit_gone", role: "equipment" }] })) } }, { replace: false });
  const before = days((await stored("frank")).tear);
  await change({ id: "tear", by_days: -1 }, { id: "visit", by_days: 1 }).then(async (done) => act("schedule.changes.undo", { change_id: done.change_id }), () => null);
  assert.deepEqual(days((await stored("frank")).tear), before, "saved or refused, the tear-off is where it was");
});

test("linked work moves on the server exactly as the page previews it", async () => {
  const source = await readFile(new URL("../../libraries/platform-scheduling/platform-scheduling.js", import.meta.url), "utf8");
  const window: any = { addEventListener() {}, dispatchEvent() {}, Date, Intl };
  window.window = window;
  const context = vm.createContext({ window, globalThis: window, document: undefined, console, setTimeout, clearTimeout, structuredClone, CustomEvent: class {}, Intl });
  vm.runInContext(source, context);
  const library = window.PlatformScheduling, { linkedMoves } = await import("../scheduling/links.js");
  let seed = 7; const random = (below: number) => { seed = (seed * 48271) % 2147483647; return Math.floor(seed / 7) % below; };
  // Across the autumn clock change, with whole days and times, every kind of link, lags, locks and circles.
  const start = "2026-10-26"; let moved = 0, blocked = 0;
  for (let round = 0; round < 400; round += 1) {
    const events = Array.from({ length: 6 }, (_, index) => {
      const day = plus(start, random(12)), whole = random(2) === 0;
      return { id: `e${index}`, title: `E${index}`, type_id: "project_work", ...(whole ? allDay(day, 1 + random(3)) : timed(day, `${String(7 + random(5)).padStart(2, "0")}:30`, `${13 + random(6)}:00`)), ...(random(8) === 0 ? { locked: true } : {}), ...(random(9) === 0 ? { status: "completed" } : {}),
        depends_on: Array.from({ length: random(3) }, () => ({ event_id: `e${random(6)}`, type: ["finish_to_start", "start_to_start", "finish_to_finish"][random(3)], lag_minutes: [0, 0, 60, 1440, -120][random(5)] })).filter((link) => link.event_id !== `e${index}`) };
    });
    const shift = (random(9) - 4) * 86_400_000, first = events[0]!, next = { start: new Date(Date.parse(first.start_at) + shift), end: new Date(Date.parse(first.end_at) + shift) };
    const page = library.dependencyRescheduleImpact(events, "e0", next), server = linkedMoves([{ ...first, start_at: next.start.toISOString(), end_at: next.end.toISOString() }, ...events.slice(1)], "e0", ZONE);
    const shown = Object.fromEntries(page.drafts.map((draft: any) => [draft.id, [draft.start_at, draft.end_at]])), here = Object.fromEntries([...server.moved].map(([id, range]) => [id, [new Date(range.start).toISOString(), new Date(range.end).toISOString()]]));
    assert.deepEqual(JSON.parse(JSON.stringify(here, Object.keys(here).sort())), JSON.parse(JSON.stringify(shown, Object.keys(shown).sort())), `round ${round}`);
    for (const id of Object.keys(shown)) assert.deepEqual(here[id], [...shown[id]], `round ${round} ${id}`);
    assert.deepEqual(server.blocked.map((entry) => entry.event.id).sort(), [...page.blocked].map((entry: any) => entry.event.id).sort(), `round ${round} blocked`);
    moved += page.drafts.length; blocked += page.blocked.length;
  }
  assert.ok(moved > 200 && blocked > 20, `the rounds exercise it (${moved} moved, ${blocked} blocked)`);
});

test("the assistant's tools: a day off is asked about with who covers it, a yes saves it, and a widget says what does not fit", async () => {
  await setup();
  const storage = await import("../platform/storage.js"), identity = await storage.createIdentity({ email: "olive@example.test", name: "Olive" });
  await storage.addIdentityMembership(String(identity.id), ORG, "owner", "owner");
  await storage.upsertDocument(ORG, "users", { id: "owner", data: { identity_id: identity.id, email: identity.email, status: "active", role: "owner", role_ids: ["super_admin"], access_role_ids: ["super_admin"], org_permissions: { level: "owner", items: {} } } }, { replace: false });
  const departments = await import("../workforce/departments.js"), held = await departments.readOrganizationDepartments(ORG);
  await departments.saveDepartmentSettings(owner, { departments: [...held.departments, { id: "sales", label: "Sales" }], terminology: held.terminology, revision: held.revision, legacy_token: held.legacy_token || undefined });
  const { scheduleTools } = await import("../assistant/agent/schedule-tools.js"), { authorizePanelWidget } = await import("../agents/platform_tools.js");
  const turn = (): any => ({ agentId: "assistant", orgId: ORG, userId: "owner", ctx: owner, settings: { data_scope: {} }, scratch: { threadId: "tools", actionsAllowed: true }, renders: [], changeLog: [], suggestedReplies: [] });
  const use = async (run: any, name: string, args: unknown) => await scheduleTools.find((tool) => tool.name === name)!.execute(run, args as any, `${name}:${Math.random()}`) as any;
  // Its time being over is not finished: the assistant sees which, and can say that it is.
  await change({ id: "gutters", start: D(-3), locked: false });
  const seen = async () => (await use(turn(), "get_schedule", { from: D(-7), through: D(0), text: "gutters" })).events.find((row: any) => row.id === "gutters");
  assert.ok(!("done" in await seen()) && (await seen()).finished !== true, JSON.stringify(await seen()));
  const over = await use(turn(), "schedule_change", { changes: [{ id: "gutters", finished: true }] });
  assert.match(JSON.stringify(over.changes), /finished/, JSON.stringify(over));
  assert.ok((await use(turn(), "schedule_save", {})).saved);
  assert.equal((await seen()).finished, true);
  const first = turn(), off = { day_off: { who: "Ana", from: D(0) } };
  const bare = await use(first, "schedule_change", { changes: [off] });
  assert.match(bare.next, /who takes it over/, JSON.stringify(bare));
  const covered = await use(first, "schedule_change", { changes: [off, { id: "visit", assignees: ["Ben"] }] });
  assert.ok(covered.ok && !/still on work/.test(covered.next) && !JSON.stringify(covered.warnings || []).includes("Ana is on Sales"), JSON.stringify(covered));
  assert.equal((await use(first, "schedule_save", {})).ok, false, "not in the turn that asks");
  const second = turn(), saved = await use(second, "schedule_save", {});
  assert.ok(saved.saved, JSON.stringify(saved));
  assert.deepEqual((await stored("brandt")).visit.assigned_user_ids, ["ben"]);
  assert.ok((await use(turn(), "schedule_undo", {})).ok);
  assert.deepEqual((await stored("brandt")).visit.assigned_user_ids, ["ana"], "one undo takes all of it back");
  const widget = (config: unknown) => authorizePanelWidget(turn(), { id: "schedule.view", version: "1", target: { scope: "organization" }, config } as any) as any;
  assert.deepEqual((await widget({ layout: "team", who: "Ben" })).widget.config, { layout: "team", who: ["Ben"] });
  await assert.rejects(() => widget({ layout: "day" }), /layout/);
});

test("whole days in a warning are said as days", async () => {
  const { describeInterval } = await import("../assignees/staffing-requirements.js");
  const said = (from: string, until: string) => describeInterval({ from, until }, "America/New_York");
  assert.equal(said("2027-01-06T05:00:00.000Z", "2027-01-08T05:00:00.000Z"), "Jan 6-7");
  assert.equal(said("2027-01-06T05:00:00.000Z", "2027-01-07T05:00:00.000Z"), "Jan 6");
  assert.equal(said("2027-01-30T05:00:00.000Z", "2027-02-02T05:00:00.000Z"), "Jan 30-Feb 1");
  assert.match(said("2027-01-06T14:00:00.000Z", "2027-01-06T15:00:00.000Z"), /9:00 AM-10:00 AM on Jan 6/);
});
