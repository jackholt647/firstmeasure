// The schedule event index (docs/architecture/schedule-events.md, "The event index"): range reads, the overlap check,
// the rosters and equipment bookings answer from the index exactly as they do from the documents; the index never
// drifts from the documents; a backfill equals fresh writes; the indexes are used at 200,000 events in one company;
// and saving an event or reading a week no longer reads every project. Runs only on PostgreSQL:
//   node tests/run-embedded-postgres.mjs tests/schedule-event-index-postgres.test.ts
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import pg from "pg";

import { closePlatformFixtureStores, enableExpandedPlatformFixture, nextTestPhone } from "./helpers/platform-fixture.js";

const databaseUrl = String(process.env.TEST_POSTGRES_URL ?? "").trim();
const skip = !databaseUrl;
type Json = Record<string, any>;

let app: any = null;
let storageRoot = "";
let cookie = "";
let csrf = "";
let orgId = "";
let storage: typeof import("../platform/storage.js");
let database: typeof import("../src/database/postgres.js");
let store: typeof import("../scheduling/event-store.js");
let index: typeof import("../scheduling/event-index-postgres.js");
let occupancy: typeof import("../scheduling/occupancy.js");
let roster: typeof import("../scheduling/roster.js");
let assigneeRoster: typeof import("../assignees/roster.js");
let equipment: typeof import("../equipment/service.js");
let crews: { a: string; b: string; c: string };

const HOUR = 3_600_000, DAY = 24 * HOUR;
const T0 = Date.parse("2026-10-01T00:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const WEEK = { from: T0 + 11 * DAY, until: T0 + 18 * DAY };
const RANGES = [WEEK, { from: T0 + 14 * DAY, until: T0 + 15 * DAY }, { from: T0 - 5 * DAY, until: T0 + 70 * DAY }, { from: T0 + 300 * DAY, until: T0 + 307 * DAY }, { from: T0 + 12 * DAY + 3 * HOUR, until: T0 + 12 * DAY + 4 * HOUR }];

/** Every statement sent to PostgreSQL while `capture` is set, with its values. */
let capture: Array<{ text: string; values: unknown[] }> | null = null;
const originalQuery = pg.Client.prototype.query;
(pg.Client.prototype as any).query = function (this: unknown, ...args: any[]) {
  if (capture) {
    const first = args[0];
    const text = typeof first === "string" ? first : String(first?.text ?? "");
    const values = (typeof first === "string" ? args[1] : first?.values) || [];
    capture.push({ text: text.replace(/\s+/g, " ").trim(), values: Array.isArray(values) ? values : [] });
  }
  return (originalQuery as any).apply(this, args);
};
/** A read of a whole collection of projects: `listDocuments` or `listDocumentFields`. */
const listsEveryProject = (statement: { text: string; values: unknown[] }) => /LEFT JOIN platform_documents d ON d\.organization_id = o\.id AND d\.collection = \$2 WHERE o\.id = \$1/.test(statement.text) && statement.values[1] === "projects";
async function captured<T>(operation: () => Promise<T>) {
  capture = [];
  try { const result = await operation(); return { result, statements: capture }; }
  finally { capture = null; }
}

async function http(method: string, url: string, payload?: unknown) {
  const response = await app.inject({ method, url, payload, headers: { cookie, ...(["GET", "HEAD"].includes(method) ? {} : { "x-platform-csrf": csrf }) } });
  let data: any = null;
  try { data = response.body ? JSON.parse(response.body) : null; } catch { data = null; }
  return { statusCode: response.statusCode as number, body: response.body as string, data };
}
async function ok(method: string, url: string, payload?: unknown) {
  const response = await http(method, url, payload);
  assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
  return response.data;
}

/** The same call answered from the documents and from the index. The answers must be identical. */
async function both<T>(name: string, operation: () => Promise<T>): Promise<T> {
  store.resetScheduleIndexStateForTests({ forceScan: true });
  const scanned = await operation();
  store.resetScheduleIndexStateForTests();
  assert.equal(await store.scheduleIndexReady(), true, "the index is complete");
  const read = await captured(operation);
  assert.ok(!read.statements.some(listsEveryProject), `${name}: no read of every project`);
  assert.deepEqual(read.result, scanned, `${name}: the index answers as the documents do`);
  return read.result;
}

const crewRef = (id: string, name: string, unit?: string) => ({ kind: "resource_group", id, name, role: "crew", ...(unit ? { unit_id: unit } : {}) });
const userRef = (id: string) => ({ kind: "organization_user", id, name: id, role: "crew" });
const unitRef = (id: string) => ({ kind: "equipment_unit", id, name: id, role: "equipment" });

/** A fixed pseudo-random sequence, so the seeded company is the same on every run. */
function sequence(seed: number) {
  let state = seed >>> 0;
  return (below: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 0x100000000) * below); };
}

function seededEvents(project: number, next: (below: number) => number): Json[] {
  const events: Json[] = [];
  const count = 1 + next(5);
  for (let at = 0; at < count; at += 1) {
    const start = T0 + next(40 * 24) * HOUR;
    const length = [1, 2, 4, 8, 24, 72, 30 * 24, 45 * 24][next(8)]! * HOUR;
    const status = ["scheduled", "scheduled", "scheduled", "confirmed", "unscheduled", "cancelled", "completed"][next(7)]!;
    const event: Json = { id: `e${project}_${at}`, title: `Work ${project}.${at}`, status };
    const shape = next(10);
    if (shape === 0) { event.start = iso(start); event.end = iso(start + length); }                  // a legacy range, read by equipment only
    else if (shape === 1) { event.start_at = iso(start); event.duration_minutes = length / 60000; } // a start and a length
    else if (shape === 2) { event.start_at = ""; }                                                   // no range
    else { event.start_at = iso(start); event.end_at = iso(start + length); }
    const refs: Json[] = [];
    if (next(3) === 0) refs.push(crewRef(crews.a, "Crew A", ["unit_a1", "unit_a2", ""][next(3)] || undefined));
    if (next(4) === 0) refs.push(crewRef(crews.b, "Crew B"));
    if (next(5) === 0) refs.push(crewRef(crews.c, "Crew C"));
    if (next(4) === 0) refs.push(userRef(["u1", "u2", "u3", "u4"][next(4)]!));
    if (next(4) === 0) refs.push(unitRef(["lift_1", "lift_2"][next(2)]!));
    if (next(6) === 0) refs.push(crewRef("crew_gone", "Removed crew"));
    event.resource_refs = refs;
    if (next(6) === 0) event.assigned_user_ids = [["u1", "u3", "U2"][next(3)]];
    if (at > 0 && next(3) === 0) { event.parent_event_id = events[at - 1]!.id; event.placement = { anchor: "span" }; }
    if (next(12) === 0) event.kind = "schedule_group";
    events.push(event);
  }
  return events;
}

async function seed() {
  for (const id of ["u1", "u2", "u3", "u4"]) await storage.upsertDocument(orgId, "users", { id, data: { name: id.toUpperCase(), email: `${id}@example.test`, status: "active" } });
  const workforce = await import("../workforce/storage.js");
  crews = {
    a: String((await workforce.createResourceGroup(orgId, { name: "Crew A", kind_id: "crew", member_user_ids: ["u1", "u2"] })).id),
    b: String((await workforce.createResourceGroup(orgId, { name: "Crew B", kind_id: "crew", member_user_ids: ["u2", "u3"] })).id),
    c: String((await workforce.createResourceGroup(orgId, { name: "Crew C", kind_id: "crew", member_user_ids: ["u4"] })).id)
  };
  // Crew A has two units, so it can hold two jobs at once.
  for (const id of ["unit_a1", "unit_a2"]) await storage.upsertDocument(orgId, "assignee_units", { id, data: { assignee: { type: "resource_group", id: crews.a }, name: id, parent_unit_id: "" } });
  const next = sequence(20261204);
  for (let project = 0; project < 60; project += 1) {
    await storage.upsertDocument(orgId, "projects", { id: `p${String(project).padStart(2, "0")}`, data: { ...(project % 7 === 0 ? { customer_name: `Customer ${project}` } : { title: `Job ${project}` }), address: `${project} Main St`, events: seededEvents(project, next) } });
  }
  // The edges of the week: ends exactly as it starts, starts exactly as it ends, covers all of it, and one millisecond inside each end.
  await storage.upsertDocument(orgId, "projects", { id: "edges", data: { title: "Edges", events: [
    { id: "ends_at_start", status: "scheduled", start_at: iso(WEEK.from - 2 * HOUR), end_at: iso(WEEK.from), resource_refs: [crewRef(crews.a, "Crew A")] },
    { id: "starts_at_end", status: "scheduled", start_at: iso(WEEK.until), end_at: iso(WEEK.until + 2 * HOUR), resource_refs: [crewRef(crews.a, "Crew A")] },
    { id: "covers", status: "scheduled", start_at: iso(WEEK.from - 3 * DAY), end_at: iso(WEEK.until + 3 * DAY), resource_refs: [crewRef(crews.b, "Crew B")] },
    { id: "long_before", status: "scheduled", start_at: iso(WEEK.from - 90 * DAY), end_at: iso(WEEK.from + 1), resource_refs: [crewRef(crews.c, "Crew C")] },
    { id: "just_inside_end", status: "scheduled", start_at: iso(WEEK.until - 1), end_at: iso(WEEK.until + HOUR), assigned_user_ids: ["u4"] },
    { id: "thirty_one_days", status: "scheduled", start_at: iso(WEEK.from - 31 * DAY + 1), end_at: iso(WEEK.from + 1), resource_refs: [userRef("u1")] },
    "not an event"
  ] } });
  for (let at = 0; at < 12; at += 1) {
    const start = T0 + next(40 * 24) * HOUR;
    await storage.upsertDocument(orgId, "calendar_events", { id: `c${at}`, data: {
      title: `Calendar ${at}`, status: at % 5 === 4 ? "cancelled" : "scheduled", start_at: iso(start), end_at: iso(start + (1 + next(30)) * HOUR),
      resource_refs: [...(at % 2 ? [crewRef(crews.a, "Crew A")] : [userRef(["u1", "u2", "u3"][next(3)]!)]), ...(at % 4 === 0 ? [unitRef("lift_1")] : [])],
      ...(at === 3 ? { project_id: "p02" } : {})
    } });
  }
}

async function indexRows(organization = orgId) {
  const events = (await database.queryPostgres("SELECT collection, document_id, ordinal, event_id, parent_event_id, start_ms, end_ms, is_long, project, event FROM platform_schedule_events WHERE organization_id = $1 ORDER BY collection, document_id, ordinal", [organization])).rows;
  const resources = (await database.queryPostgres("SELECT collection, document_id, ordinal, resource_key, start_ms, end_ms, is_long FROM platform_schedule_event_resources WHERE organization_id = $1 ORDER BY collection, document_id, ordinal, resource_key", [organization])).rows;
  return { events, resources };
}
async function assertNoDrift(step: string) {
  const verified = await store.verifyScheduleIndex({ organizationId: orgId });
  assert.deepEqual({ mismatched: verified.mismatched, orphaned: verified.orphaned, examples: verified.examples }, { mismatched: 0, orphaned: 0, examples: [] }, `${step}: every row matches its document`);
}
async function projectEvents(projectId: string): Promise<Json[]> {
  return ((await storage.readDocument(orgId, "projects", projectId)).data.events || []) as Json[];
}

before(async () => {
  if (skip) return;
  const reset = new pg.Client({ connectionString: databaseUrl });
  await reset.connect();
  await reset.query("DROP SCHEMA IF EXISTS public CASCADE");
  await reset.query("CREATE SCHEMA public");
  await reset.end();
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-schedule-index-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", APPOINTMENT_CONFIRMATIONS_DISABLED: "1",
    FIRSTMEASURE_JOB_WORKERS: "0", EMAIL_OUTBOUND_DISABLED: "1", EMAIL_DELIVERY_MODE: "capture", OPENAI_API_KEY: "",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), WORKFORCE_STORAGE_ROOT: path.join(storageRoot, "workforce"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), V1_LOG_LEVEL: "error",
    FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: databaseUrl, POSTGRES_AUTO_MIGRATE: "false", POSTGRES_POOL_MAX: "4"
  });
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
  const registered = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: {
    phone: nextTestPhone(), email: "schedule.index@example.test", password: "correct horse battery staple",
    name: "Index Owner", company: "Schedule Index Org", organization_id: "org_schedule_index"
  } });
  assert.equal(registered.statusCode, 201, registered.body);
  const setCookie: string[] = Array.isArray(registered.headers["set-cookie"]) ? registered.headers["set-cookie"] : [String(registered.headers["set-cookie"])];
  cookie = setCookie.map((value) => value.split(";")[0]).join("; ");
  csrf = decodeURIComponent((setCookie.find((value) => value.startsWith("fm_platform_session_csrf=")) || "").split(";")[0]!.split("=")[1] || "");
  orgId = String(registered.json().organization.id);
  await enableExpandedPlatformFixture(orgId);
  storage = await import("../platform/storage.js");
  database = await import("../src/database/postgres.js");
  store = await import("../scheduling/event-store.js");
  index = await import("../scheduling/event-index-postgres.js");
  occupancy = await import("../scheduling/occupancy.js");
  roster = await import("../scheduling/roster.js");
  assigneeRoster = await import("../assignees/roster.js");
  equipment = await import("../equipment/service.js");
  await seed();
});

after(async () => {
  (pg.Client.prototype as any).query = originalQuery;
  if (skip) return;
  await app?.close();
  await closePlatformFixtureStores();
  await database?.closePostgresPools();
  await rm(storageRoot, { recursive: true, force: true }).catch(() => undefined);
});

test("until the backfill is recorded, reads use the documents; the backfill finds fresh writes already exact", { skip }, async () => {
  assert.equal(await store.scheduleIndexReady(), false, "no marker yet");
  const before = await ok("GET", `/v1/platform/organizations/${orgId}/schedule/events?from=${iso(WEEK.from)}&until=${iso(WEEK.until)}`);
  assert.equal(before.indexed, false);
  assert.ok(before.projects.length > 3 && before.calendar_events.length > 0, "the seeded week has work in it");
  await assertNoDrift("after seeding");
  const rehearsal = await store.runScheduleIndexBackfill({ markComplete: false });
  assert.equal(rehearsal.completed, false);
  assert.equal(await store.scheduleIndexReady(), false, "a rehearsal does not move readers");
  const filled = await store.runScheduleIndexBackfill();
  assert.equal(filled.completed, true);
  assert.equal(filled.mismatched, 0, "rows written with the documents needed no rewrite");
  assert.equal(filled.orphaned, 0);
  assert.ok(filled.events > 150, `the walk saw the seeded events (${filled.events})`);
  store.resetScheduleIndexStateForTests();
  assert.equal(await store.scheduleIndexReady(), true);
  const afterFill = await ok("GET", `/v1/platform/organizations/${orgId}/schedule/events?from=${iso(WEEK.from)}&until=${iso(WEEK.until)}`);
  assert.equal(afterFill.indexed, true);
  assert.deepEqual({ ...afterFill, indexed: false }, before, "the range read is the same from the index");
});

test("range reads equal the document scan", { skip }, async () => {
  for (const range of RANGES) {
    const read = await both(`range ${iso(range.from)}`, () => store.readScheduleRange(orgId, range.from, range.until).then(({ indexed: _indexed, ...rest }) => rest));
    const ids = read.projects.flatMap((project) => (project.data.events as Json[]).map((event) => `${project.id}:${event.id}`));
    if (range === WEEK) {
      for (const id of ["edges:covers", "edges:long_before", "edges:just_inside_end", "edges:thirty_one_days"]) assert.ok(ids.includes(id), `${id} is in the week`);
      for (const id of ["edges:ends_at_start", "edges:starts_at_end"]) assert.ok(!ids.includes(id), `${id} only touches the week`);
    }
    await both(`other work ${iso(range.from)}`, () => assigneeRoster.scheduledWork(orgId, { from: iso(range.from), until: iso(range.until) }, ["e3_0", "c1"]));
  }
  // A range that is not a pair of dates is not guessed at: everything is read, as before the index.
  const everything = await store.scheduleSources(orgId, { from: WEEK.from, until: Number.NaN });
  assert.equal(everything.projects.length, (await storage.listDocuments(orgId, "projects")).length);
});

test("the overlap check equals the document scan, with and without a pending write", { skip }, async () => {
  const { eventFamilyIds, eventWindow } = await import("../scheduling/event-model.js");
  let checked = 0, conflicts = 0;
  for (const projectId of [...Array.from({ length: 24 }, (_, at) => `p${String(at).padStart(2, "0")}`), "edges"]) {
    const events = await projectEvents(projectId);
    const subjects = events.filter((event) => event && typeof event === "object").map((event) => ({ event, projectId, familyIds: eventFamilyIds(events, event) }));
    if (!subjects.length) continue;
    const stored = await both(`overlap ${projectId}`, () => occupancy.assessAssigneeOverlap(orgId, "default", subjects));
    // As a save would ask: the first event with a range moved three hours, the project's events as they would be.
    const moving = events.find((event) => event && typeof event === "object" && eventWindow(event));
    if (moving) {
      const window = eventWindow(moving)!;
      const moved = { ...moving, start_at: iso(window.start + 3 * HOUR), end_at: iso(window.end + 3 * HOUR) };
      const next = events.map((event) => (event === moving ? moved : event));
      const pending = await both(`overlap ${projectId} moved`, () => occupancy.assessAssigneeOverlap(orgId, "default", [{ event: moved, projectId, familyIds: eventFamilyIds(next, moved) }], { projectId, events: next, title: "Pending" }));
      conflicts += pending.assignee_conflicts.length;
    }
    checked += subjects.length;
    conflicts += stored.assignee_conflicts.length;
  }
  for (let at = 0; at < 12; at += 1) {
    const document = await storage.readDocument(orgId, "calendar_events", `c${at}`);
    const result = await both(`overlap c${at}`, () => occupancy.assessAssigneeOverlap(orgId, "default", [{ event: { ...document.data, id: document.id }, projectId: "", familyIds: new Set<string>() }]));
    conflicts += result.assignee_conflicts.length;
  }
  assert.ok(checked > 40 && conflicts > 10, `the seeded company has overlaps to find (${checked} events, ${conflicts} conflicts)`);
  // Two units of one assignee: crew A holds two jobs at once, a third is over capacity, and the same unit twice is a unit conflict.
  const day = T0 + 200 * DAY;
  const job = (id: string, unit?: string) => ({ id, title: id, status: "scheduled", start_at: iso(day), end_at: iso(day + 4 * HOUR), resource_refs: [crewRef(crews.a, "Crew A", unit)] });
  await storage.upsertDocument(orgId, "projects", { id: "units_one", data: { title: "Units one", events: [job("first", "unit_a1")] } });
  const subject = (event: Json) => [{ event, projectId: "units_two", familyIds: new Set([String(event.id)]) }];
  assert.deepEqual((await both("second unit", () => occupancy.assessAssigneeOverlap(orgId, "default", subject(job("second", "unit_a2"))))).assignee_conflicts, []);
  assert.equal((await both("same unit", () => occupancy.assessAssigneeOverlap(orgId, "default", subject(job("second", "unit_a1"))))).assignee_conflicts[0]?.reason, "unit");
  await storage.upsertDocument(orgId, "projects", { id: "units_two", data: { title: "Units two", events: [job("second", "unit_a2")] } });
  const third = await both("third job", () => occupancy.assessAssigneeOverlap(orgId, "default", [{ event: job("third"), projectId: "units_three", familyIds: new Set(["third"]) }]));
  assert.equal(third.assignee_conflicts[0]?.reason, "overlap");
  assert.equal(third.assignee_conflicts[0]?.capacity, 2);
  assert.equal(third.assignee_conflicts[0]?.conflicts.length, 2);
});

test("rosters and equipment bookings equal the document scan", { skip }, async () => {
  const week = await store.readScheduleRange(orgId, WEEK.from, WEEK.until);
  const asked = [
    ...week.projects.flatMap((project) => (project.data.events as Json[]).map((event) => ({ project_id: project.id, event_id: String(event.id) }))),
    ...week.calendar.map((document) => ({ event_id: document.id }))
  ].slice(0, 200);
  assert.ok(asked.length > 20, `a week of events to read (${asked.length})`);
  const read = await both("week rosters", () => roster.readEventRosters(orgId, null, "default", { events: asked }));
  assert.ok(read.events.some((entry) => entry.warnings.length), "the week has warnings to compare");
  assert.ok(read.events.some((entry) => entry.assignee_conflicts.some((conflict) => conflict.reason === "person")), "a person booked through two assignees is found from the index");
  // A draft being placed, in a project and on the calendar, as a save reads it.
  for (const projectId of ["p03", "p10", "p17", "edges"]) {
    const [first] = (await projectEvents(projectId)).filter((event) => event && typeof event === "object");
    if (!first) continue;
    const draft = { ...first, status: "scheduled", start_at: iso(WEEK.from + 2 * DAY), end_at: iso(WEEK.from + 2 * DAY + 6 * HOUR), resource_refs: [crewRef(crews.a, "Crew A"), crewRef(crews.b, "Crew B")] };
    await both(`draft in ${projectId}`, () => roster.readEventRosters(orgId, null, "default", { draft: { project_id: projectId, event: draft }, include_children: true }));
  }
  // A project with nothing in the span keeps its place when its pending events are read.
  await storage.upsertDocument(orgId, "projects", { id: "quiet", data: { title: "Quiet", events: [{ id: "later", status: "unscheduled", resource_refs: [] }] } });
  await both("draft in a project with nothing scheduled", () => roster.readEventRosters(orgId, null, "default", { draft: { project_id: "quiet", event: { id: "later", status: "scheduled", start_at: iso(WEEK.from + DAY), end_at: iso(WEEK.from + DAY + 4 * HOUR), resource_refs: [crewRef(crews.b, "Crew B")] } } }));
  await both("draft on the calendar", () => roster.readEventRosters(orgId, null, "default", { draft: { event: { id: "floating_draft", status: "scheduled", start_at: iso(WEEK.from + 3 * DAY), end_at: iso(WEEK.from + 3 * DAY + 2 * HOUR), resource_refs: [crewRef(crews.c, "Crew C"), userRef("u2")] } } }));

  let bookings = 0;
  for (const range of RANGES) {
    for (const unit of ["lift_1", "lift_2"]) {
      const found = await both(`equipment ${unit} ${iso(range.from)}`, () => equipment.assessEquipmentBooking(orgId, { refs: [{ kind: "equipment_unit", id: unit }], start: range.from, end: range.until, excludeEventIds: ["e5_0"] }));
      bookings += found.reduce((total, conflict) => total + conflict.events.length, 0);
    }
    await both(`equipment availability ${iso(range.from)}`, () => equipment.availabilityForEquipment(orgId, { start: iso(range.from), end: iso(range.until) }));
  }
  assert.ok(bookings > 3, `equipment bookings were compared (${bookings})`);
});

test("the index never drifts from the documents", { skip }, async () => {
  const base = `/v1/platform/organizations/${orgId}`;
  const day = T0 + 120 * DAY;
  // Create, with a child that follows its parent.
  await ok("POST", `${base}/projects/p00/events`, { event: { id: "drift_parent", title: "Install", status: "scheduled", start_at: iso(day), end_at: iso(day + 8 * HOUR), resource_refs: [crewRef(crews.a, "Crew A")] } });
  await ok("POST", `${base}/projects/p00/events`, { event: { id: "drift_child", title: "Delivery", parent_event_id: "drift_parent", placement: { anchor: "start", offset: { value: -1, unit: "day" }, duration: { value: 2, unit: "hour" } } } });
  await assertNoDrift("create");
  assert.deepEqual(await index.readProjectScheduleIndex(orgId, "p00"), await projectEvents("p00"), "the index holds the project's events as stored, in order");
  assert.deepEqual((await index.readChildScheduleIndex(orgId, "drift_parent")).map((entry) => `${entry.projectId}:${entry.event.id}`), ["p00:drift_child"]);
  const childBefore = (await projectEvents("p00")).find((event) => event.id === "drift_child")!;
  // Move: the child is re-placed in the same save.
  const moved = await ok("POST", `${base}/projects/p00/events`, { event: { id: "drift_parent", start_at: iso(day + 5 * DAY), end_at: iso(day + 5 * DAY + 8 * HOUR) } });
  assert.equal(moved.related_events.length, 1);
  await assertNoDrift("move");
  const childAfter = (await index.readProjectScheduleIndex(orgId, "p00")).find((event) => event.id === "drift_child")!;
  assert.notEqual(childAfter.start_at, childBefore.start_at, "the re-placed child is indexed where it went");
  const inNewPlace = await store.readScheduleRange(orgId, day + 5 * DAY, day + 6 * DAY);
  assert.ok(inNewPlace.indexed && inNewPlace.projects.some((project) => project.id === "p00"), "the moved event is found in its new range");
  assert.ok(!(await store.readScheduleRange(orgId, day, day + 8 * HOUR)).projects.some((project) => project.id === "p00"), "and no longer in its old one");
  // Unschedule, then delete.
  await ok("POST", `${base}/projects/p00/events`, { event: { id: "drift_parent", status: "unscheduled", start_at: "", end_at: "" } });
  await assertNoDrift("unschedule");
  const removed = await http("DELETE", `${base}/projects/p00/events/drift_parent`);
  assert.ok(removed.statusCode < 400, removed.body);
  await assertNoDrift("delete an event");
  assert.ok(!(await index.readProjectScheduleIndex(orgId, "p00")).some((event) => event.id === "drift_parent"));
  // A project save that does not touch the schedule writes no index row.
  const untouched = await captured(() => storage.upsertDocument(orgId, "projects", { id: "p05", data: { notes: "Gate code 4411" } }));
  assert.ok(!untouched.statements.some((statement) => /platform_schedule_event/.test(statement.text)), "a save that leaves the schedule alone runs no index statement");
  const retitled = await captured(() => storage.upsertDocument(orgId, "projects", { id: "p05", data: { title: "Job 5, renamed" } }));
  assert.ok(retitled.statements.some((statement) => /platform_schedule_events/.test(statement.text)) || !(await projectEvents("p05")).length, "a new title is carried to the project's rows");
  await assertNoDrift("project saves");
  // Calendar events: create, change, delete.
  await ok("PUT", `${base}/calendar_events/drift_calendar`, { data: { title: "Yard day", status: "scheduled", start_at: iso(day), end_at: iso(day + 2 * HOUR), resource_refs: [userRef("u3")] } });
  await assertNoDrift("calendar create");
  await ok("PATCH", `${base}/calendar_events/drift_calendar`, { data: { start_at: iso(day + DAY), end_at: iso(day + DAY + 2 * HOUR) } });
  await assertNoDrift("calendar move");
  assert.ok((await store.readScheduleRange(orgId, day + DAY, day + DAY + HOUR)).calendar.some((document) => document.id === "drift_calendar"));
  const deleted = await http("DELETE", `${base}/calendar_events/drift_calendar`);
  assert.ok(deleted.statusCode < 400, deleted.body);
  await assertNoDrift("calendar delete");
  assert.ok(!(await store.readScheduleRange(orgId, day + DAY, day + DAY + HOUR)).calendar.some((document) => document.id === "drift_calendar"));
  // Project merge: the merged project's events move to the survivor, and records that named it follow (reference adapters).
  const mergedEvents = (await projectEvents("p02")).length, survivorEvents = (await projectEvents("p01")).length;
  await (await import("../projects/merge.js")).mergeProjects(orgId, "p01", "p02", { allow_committed: true });
  await assertNoDrift("project merge");
  assert.equal((await index.readProjectScheduleIndex(orgId, "p01")).length, survivorEvents + mergedEvents, "the survivor's rows include the merged project's events");
  assert.equal(String((await storage.readDocument(orgId, "calendar_events", "c3")).data.project_id), "p01", "the calendar event that named the merged project follows it");
  // Contact merge: every record that named the merged contact is rewritten through the same writers.
  const contacts = await import("../contacts/records.js");
  const kept = await contacts.createContact(orgId, { name: "Kept Contact", email: "kept@example.test" });
  const gone = await contacts.createContact(orgId, { name: "Gone Contact", email: "gone@example.test" });
  await storage.upsertDocument(orgId, "calendar_events", { id: "contact_visit", data: { title: "Visit", status: "scheduled", start_at: iso(day), end_at: iso(day + HOUR), contact_id: String(gone.id), resource_refs: [userRef("u1")] } });
  await (await import("../contacts/merge.js")).mergeContacts(orgId, String(kept.id), String(gone.id));
  await assertNoDrift("contact merge");
  // Project delete.
  await storage.deleteDocument(orgId, "projects", "p59");
  await assertNoDrift("project delete");
  assert.deepEqual(await index.readProjectScheduleIndex(orgId, "p59"), []);

  // Drift made by hand is found, and the backfill repairs it.
  await database.queryPostgres("UPDATE platform_schedule_events SET start_ms = start_ms + 1 WHERE organization_id = $1 AND collection = 'projects' AND document_id = 'edges' AND event_id = 'covers'", [orgId]);
  await database.queryPostgres("DELETE FROM platform_schedule_event_resources WHERE organization_id = $1 AND collection = 'calendar_events' AND document_id = 'c1'", [orgId]);
  await database.queryPostgres("DELETE FROM platform_documents WHERE organization_id = $1 AND collection = 'calendar_events' AND id = 'c2'", [orgId]);
  const found = await store.verifyScheduleIndex({ organizationId: orgId });
  assert.equal(found.ok, false);
  assert.equal(found.mismatched, 2);
  assert.equal(found.orphaned, 1);
  assert.deepEqual(found.examples.map((example) => example.id).sort(), ["c1", "c2", "edges"]);
  const repaired = await store.rebuildOrganizationScheduleIndex(orgId);
  assert.equal(repaired.mismatched, 2);
  assert.equal(repaired.orphaned, 1);
  await assertNoDrift("repair");
});

test("a backfill from nothing equals the rows written with the documents", { skip }, async () => {
  const fresh = await indexRows();
  assert.ok(fresh.events.length > 150 && fresh.resources.length > 50);
  await database.queryPostgres("TRUNCATE platform_schedule_events, platform_schedule_event_resources");
  await store.markScheduleIndexIncomplete("test");
  store.resetScheduleIndexStateForTests();
  assert.equal(await store.scheduleIndexReady(), false, "cleared: readers are back on the documents");
  const scanned = await store.readScheduleRange(orgId, WEEK.from, WEEK.until);
  assert.equal(scanned.indexed, false);
  assert.ok(scanned.projects.length > 3, "and still answer");
  const filled = await store.runScheduleIndexBackfill({ batchSize: 3 });
  assert.equal(filled.completed, true);
  assert.deepEqual(await indexRows(), fresh, "the backfill writes exactly the rows a fresh write does");
  assert.equal((await store.runScheduleIndexBackfill()).mismatched, 0, "and running it again changes nothing");
  store.resetScheduleIndexStateForTests();
  const indexed = await store.readScheduleRange(orgId, WEEK.from, WEEK.until);
  assert.equal(indexed.indexed, true);
  assert.deepEqual({ ...indexed, indexed: false }, scanned);
});

test("saving an event and reading a week stay within their query budgets and read no whole collection of projects", { skip }, async () => {
  const base = `/v1/platform/organizations/${orgId}`;
  const day = T0 + 13 * DAY;
  const event = (id: string, shift = 0) => ({ id, title: "Budget", status: "scheduled", start_at: iso(day + shift), end_at: iso(day + shift + 4 * HOUR), resource_refs: [crewRef(crews.a, "Crew A"), crewRef(crews.b, "Crew B")] });
  const measure = async (name: string, operation: () => Promise<unknown>) => {
    const read = await captured(() => database.measurePostgresUsage(operation));
    return { name, checkouts: read.result.usage.acquisitions, statements: read.statements.length, projectLists: read.statements.filter(listsEveryProject).length };
  };
  const report: Array<Record<string, unknown>> = [];
  for (const mode of ["documents", "index"] as const) {
    store.resetScheduleIndexStateForTests({ forceScan: mode === "documents" });
    if (mode === "index") assert.equal(await store.scheduleIndexReady(), true);
    // Warm once so one-time reads (schema checks, caches) are not counted.
    await ok("POST", `${base}/projects/p20/events`, { event: event(`warm_${mode}`) });
    const save = await measure("save", () => ok("POST", `${base}/projects/p20/events`, { event: event(`budget_${mode}`, HOUR) }));
    const move = await measure("move", () => ok("POST", `${base}/projects/p20/events`, { event: { id: `budget_${mode}`, start_at: iso(day + 6 * HOUR), end_at: iso(day + 10 * HOUR) } }));
    let asked: Json[] = [];
    const week = await measure("week", async () => {
      const read = await ok("GET", `${base}/schedule/events?from=${iso(WEEK.from)}&until=${iso(WEEK.until)}`);
      asked = [...read.projects.flatMap((project: Json) => project.data.events.map((entry: Json) => ({ project_id: project.id, event_id: String(entry.id) }))), ...read.calendar_events.map((document: Json) => ({ event_id: document.id }))];
    });
    // Rosters cost a fixed number of reads per event asked for (docs/optimization-backlog.md, "Schedule roster loads the
    // assignee directory once per event"), so the budget is for one screen of ten.
    const rosters = await measure("rosters", () => roster.readEventRosters(orgId, null, "default", { events: asked.slice(0, 10) }));
    report.push({ mode, events_in_week: asked.length, save, move, week, rosters });
    console.log(JSON.stringify({ event: "schedule_event_index_query_counts", ...report.at(-1) }));
    if (mode === "index") {
      for (const measured of [save, move, week, rosters]) assert.equal(measured.projectLists, 0, `${measured.name}: no read of every project`);
      assert.ok(save.checkouts <= SAVE_CHECKOUT_CEILING, `saving an event made ${save.checkouts} pool checkouts (ceiling ${SAVE_CHECKOUT_CEILING})`);
      assert.ok(move.checkouts <= SAVE_CHECKOUT_CEILING, `moving an event made ${move.checkouts} pool checkouts (ceiling ${SAVE_CHECKOUT_CEILING})`);
      assert.ok(week.checkouts <= WEEK_CHECKOUT_CEILING, `a week read made ${week.checkouts} pool checkouts (ceiling ${WEEK_CHECKOUT_CEILING})`);
      assert.ok(rosters.checkouts <= ROSTER_CHECKOUT_CEILING, `ten rosters made ${rosters.checkouts} pool checkouts (ceiling ${ROSTER_CHECKOUT_CEILING})`);
    } else {
      assert.ok(save.projectLists >= 3, `from the documents a save reads every project several times (${save.projectLists})`);
      assert.ok(rosters.projectLists >= 1, "and so do rosters");
    }
  }
  await assertNoDrift("budget saves");
});
// Measured on 2026-12-04 with 64 seeded projects (save 67, move 47, week read 5, ten rosters 999 pool checkouts; the
// same from the documents: 70, 50, 6, 998, with three reads of every project per save). The ceilings leave a little room
// and exist to catch a reader going back to one read per project.
const SAVE_CHECKOUT_CEILING = 85;
const WEEK_CHECKOUT_CEILING = 10;
const ROSTER_CHECKOUT_CEILING = 1200;

test("with 200,000 events in one company every read uses its index", { skip }, async () => {
  const big = "org_schedule_big";
  await storage.createOrganization({ id: big, name: "Big Schedule" });
  // 20,000 projects with ten events each over two years, four hours long, one in two hundred long; fifty assignees.
  await database.queryPostgres(`INSERT INTO platform_documents(organization_id, collection, id, document, updated_at)
    SELECT $1, 'projects', 'bp' || n, jsonb_build_object('id', 'bp' || n, 'data', jsonb_build_object('title', 'Big ' || n)), now() - n * interval '1 second' FROM generate_series(1, 20000) n`, [big]);
  await database.queryPostgres(`INSERT INTO platform_schedule_events(organization_id, collection, document_id, ordinal, event_id, parent_event_id, start_ms, end_ms, is_long, project, event)
    SELECT $1, 'projects', 'bp' || (n / 10 + 1), n % 10, 'be' || n, CASE WHEN n % 10 = 1 THEN 'be' || (n - 1) ELSE '' END,
      $2::bigint + n::bigint * 315360, $2::bigint + n::bigint * 315360 + CASE WHEN n % 200 = 0 THEN 40 * 86400000::bigint ELSE 14400000 END, n % 200 = 0,
      jsonb_build_object('title', 'Big ' || (n / 10 + 1)), jsonb_build_object('id', 'be' || n, 'status', 'scheduled', 'title', 'Event ' || n,
        'start_at', to_char(to_timestamp(($2::bigint + n::bigint * 315360) / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'end_at', to_char(to_timestamp(($2::bigint + n::bigint * 315360 + CASE WHEN n % 200 = 0 THEN 40 * 86400000::bigint ELSE 14400000 END) / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    FROM generate_series(0, 199999) n`, [big, T0 - 365 * DAY]);
  await database.queryPostgres(`INSERT INTO platform_schedule_event_resources(organization_id, resource_key, end_ms, start_ms, is_long, collection, document_id, ordinal)
    SELECT organization_id, 'resource_group:rg' || abs(hashtext(document_id || ':' || ordinal)) % 50, end_ms, start_ms, is_long, collection, document_id, ordinal FROM platform_schedule_events WHERE organization_id = $1`, [big]);
  for (const table of ["platform_documents", "platform_schedule_events", "platform_schedule_event_resources"]) await database.queryPostgres(`ANALYZE ${table}`);

  const plans: string[] = [];
  async function check(name: string, statement: { text: string; values: unknown[] }, wanted: RegExp[], minimumRows: number) {
    const plan = JSON.stringify((await database.queryPostgres(`EXPLAIN (FORMAT JSON) ${statement.text}`, statement.values)).rows);
    const used = [...new Set([...plan.matchAll(/"Index Name":"([^"]+)"/g)].map((match) => match[1]))];
    plans.push(`${name}: ${used.join(", ") || "no index"}`);
    for (const pattern of wanted) assert.match(plan, pattern, `${name} should use ${pattern}: ${used.join(", ")}`);
    assert.doesNotMatch(plan, /"Node Type":"Seq Scan","[^}]*"Relation Name":"platform_schedule_event/, `${name} scans no index table whole`);
    const started = performance.now();
    const indexed = (await database.queryPostgres(statement.text, statement.values)).rows;
    const ms = Math.round(performance.now() - started);
    const scanned = await database.withPostgresTransaction(async (client) => {
      await client.query("SET LOCAL enable_indexscan = off; SET LOCAL enable_bitmapscan = off; SET LOCAL enable_indexonlyscan = off");
      return (await client.query(statement.text, statement.values)).rows;
    });
    assert.deepEqual(indexed, scanned, `${name} returns the rows a scan returns, in the same order`);
    assert.ok(indexed.length >= minimumRows, `${name} found ${indexed.length} rows`);
    plans[plans.length - 1] += ` (${indexed.length} rows, ${ms} ms)`;
  }
  const week = { from: T0, until: T0 + 7 * DAY };
  await check("a week in the company", index.scheduleIndexReadSql(big, week)!, [/platform_schedule_events_start_idx/, /platform_schedule_events_long_idx/], 1900);
  await check("a week for two assignees", index.scheduleIndexReadSql(big, { ...week, keys: ["resource_group:rg7", "resource_group:rg21"] })!, [/platform_schedule_event_resources_start_idx/, /platform_schedule_event_resources_long_idx/], 50);
  await check("an overlap check on save", index.scheduleIndexReadSql(big, { from: T0 + DAY, until: T0 + DAY + 4 * HOUR, keys: ["resource_group:rg3"], also: [{ projectId: "bp77", eventId: "be765" }], placeProjectId: "bp5000" })!, [/platform_schedule_event_resources_start_idx/, /platform_schedule_events_pkey/], 2);
  await check("a project's events", { text: "SELECT event FROM platform_schedule_events WHERE organization_id = $1 AND collection = 'projects' AND document_id = $2 ORDER BY ordinal", values: [big, "bp1234"] }, [/platform_schedule_events_pkey/], 10);
  await check("the children of a parent", { text: "SELECT document_id, event FROM platform_schedule_events WHERE organization_id = $1 AND parent_event_id = $2 AND parent_event_id <> '' ORDER BY document_id, ordinal", values: [big, "be50000"] }, [/platform_schedule_events_parent_idx/], 1);
  console.log(JSON.stringify({ event: "schedule_event_index_plans", plans }));
  // The same week through the reader, as the calendar reads it.
  store.resetScheduleIndexStateForTests();
  const started = performance.now();
  const read = await store.readScheduleRange(big, week.from, week.until);
  assert.equal(read.indexed, true);
  assert.ok(read.projects.length > 150, `the week holds ${read.projects.length} projects`);
  console.log(JSON.stringify({ event: "schedule_event_index_week_read", projects: read.projects.length, ms: Math.round(performance.now() - started) }));
});
