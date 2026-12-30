import { closePlatformFixtureStores, enableExpandedPlatformFixture, nextTestPhone } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// Plan route (docs/architecture/schedule-views.md): who goes where on one day, and never when. What these hold down:
// - with no drive times nothing changes, and it says so;
// - everything someone holds blocks them, a visit without an address included;
// - working hours count for part of a day; locked, days off, departments and branches are respected;
// - the preview writes nothing.

let app: any = null, storageRoot = "", service: typeof import("../routing/service.js"), storage: typeof import("../platform/storage.js");
const DAY = "2027-03-10", NOW = Date.parse("2027-03-01T12:00:00Z");
/** Clock time on the day, New York (UTC-5 until March 14). */
const at = (clock: string) => new Date(`${DAY}T${clock}:00-05:00`).toISOString();

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-routing-day-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMEASURE_JOB_WORKERS: "0", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", APPOINTMENT_CONFIRMATIONS_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"), PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), MESSAGING_STORAGE_ROOT: path.join(storageRoot, "messaging")
  });
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
  service = await import("../routing/service.js");
  storage = await import("../platform/storage.js");
});
after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  for (const [file, close] of [["../equipment/storage.js", "closeEquipmentDatabase"], ["../workforce/storage.js", "closeWorkforceDatabase"], ["../appointments/storage.js", "closeAppointmentsDatabase"]] as const) await ((await import(file)) as any)[close]();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => null);
});

let count = 0;
async function company() {
  const suffix = `${Date.now().toString(36)}_${count += 1}`;
  const response = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: { email: `routing-${suffix}@example.test`, password: "correct horse battery staple", name: "Route Owner", phone: nextTestPhone(), company: "Routing Test Org", organization_id: `org_routing_${suffix}` } });
  assert.ok(response.statusCode < 400, response.body);
  const orgId = String(response.json().organization.id);
  await enableExpandedPlatformFixture(orgId);
  await storage.patchOrganization(orgId, { timezone: "America/New_York" });
  const cookies = ([] as string[]).concat(response.headers["set-cookie"] || []).map((value) => value.split(";")[0]!);
  const csrf = decodeURIComponent(cookies.find((value) => value.startsWith("fm_platform_session_csrf="))?.split("=")[1] || "");
  const call = (method: string, url: string, payload?: unknown) => app.inject({ method, url: url.startsWith("/v1/") ? url : `/v1/platform/organizations/${orgId}${url}`, payload, headers: { cookie: cookies.join("; "), "x-platform-csrf": csrf } });
  return { orgId, call };
}
/** A salesperson; `id` is also their key. */
async function person(orgId: string, id: string, extra: Record<string, unknown> = {}) {
  await storage.upsertDocument(orgId, "users", { id, data: { id, name: id, email: `${id}@example.test`, status: "active", roles: ["sales_appointments"], role_ids: ["sales_appointments"], branch_id: "default", ...extra } });
  return `organization_user:${id}`;
}
const PLACES = { north: [42.20, -72.60], north2: [42.205, -72.605], south: [42.00, -72.60], south2: [42.005, -72.605] } as const;
type Place = keyof typeof PLACES;
async function visit(orgId: string, id: string, start: string, end: string, options: { who?: string; place?: Place; address?: string; project?: Record<string, unknown>; event?: Record<string, unknown> } = {}) {
  const point = options.place ? PLACES[options.place] : null;
  await storage.upsertDocument(orgId, "projects", { id: `p_${id}`, data: {
    id: `p_${id}`, title: `Job ${id}`, address: options.address ?? (options.place ? `${id} ${options.place} Street, Springfield MA` : ""), ...(point ? { lat: point[0], lng: point[1] } : {}), ...options.project,
    events: [{ id, type_id: "sales_appointment", event_type_id: "sales_appointment", title: "Estimate", status: "scheduled", start_at: at(start), end_at: at(end), all_day: false, event_revision: 3,
      assigned_user_ids: options.who ? [options.who] : [], assigned_user_id: options.who || "", ...options.event }]
  } });
}
const plan = (orgId: string, rest: Partial<import("../routing/service.js").RoutePlanInput> = {}) => service.previewDayRoutes(orgId, { date: DAY, now: NOW, ...rest });
const whoGets = (result: Awaited<ReturnType<typeof plan>>, id: string) => result.changes.find((change) => change.event_id === id)?.to;

test("crossed routes are uncrossed: who changes, when does not, and nothing is written", async () => {
  const { orgId, call } = await company();
  await person(orgId, "ana"); await person(orgId, "bo");
  await visit(orgId, "n1", "09:00", "10:00", { who: "ana", place: "north" });
  await visit(orgId, "s1", "09:00", "10:00", { who: "bo", place: "south" });
  await visit(orgId, "s2", "11:00", "12:00", { who: "ana", place: "south2" });
  await visit(orgId, "n2", "11:00", "12:00", { who: "bo", place: "north2" });
  await visit(orgId, "free", "13:00", "14:00", { place: "south" });
  const before = JSON.stringify((await storage.listDocuments(orgId, "projects")).map((document) => document.data));
  const result = await plan(orgId, { assignees: ["organization_user:ana", "organization_user:bo"] });
  assert.equal(result.status, "ready");
  assert.equal(result.changes.length, 3, "two visits swap and the free one gets someone");
  for (const change of result.changes) {
    assert.deepEqual(Object.keys(change).sort(), ["end_at", "event_id", "event_revision", "from", "project_id", "project_title", "start_at", "to", "to_name"]);
    assert.equal(change.event_revision, 3);
  }
  assert.equal(result.changes.find((change) => change.event_id === "free")!.start_at, at("13:00"));
  assert.ok(result.drive_minutes.after < result.drive_minutes.before, JSON.stringify(result.drive_minutes));
  assert.equal(result.routes.reduce((total, route) => total + route.drive_minutes, 0), result.drive_minutes.after);
  assert.equal(JSON.stringify((await storage.listDocuments(orgId, "projects")).map((document) => document.data)), before, "a preview writes nothing");

  // The same over the API, and the drives between the day's visits.
  const reply = await call("POST", "/routing/preview", { date: DAY, assignees: ["organization_user:ana", "organization_user:bo"] });
  assert.equal(reply.statusCode, 200, reply.body);
  assert.equal(reply.json().ok, true);
  const travel = (await call("GET", `/routing/travel?date=${DAY}`)).json();
  assert.deepEqual([...travel.event_ids].sort(), ["free", "n1", "n2", "s1", "s2"]);
  const minutes = (from: string, to: string) => travel.minutes[travel.event_ids.indexOf(from)][travel.event_ids.indexOf(to)];
  assert.equal(minutes("n1", "n1"), 0);
  assert.ok(minutes("n1", "n2") < minutes("n1", "s2"));
  assert.equal((await call("POST", "/routing/preview", { date: "tomorrow" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: `/v1/platform/organizations/${orgId}/routing/travel?date=${DAY}` })).statusCode, 401);
});

test("without drive times it says so and changes nothing", async () => {
  const { orgId } = await company();
  await person(orgId, "ana"); await person(orgId, "bo");
  await visit(orgId, "only", "09:00", "10:00", { who: "bo", address: "12 Unknown Way" });
  let result = await plan(orgId);
  assert.deepEqual([result.status, result.changes], ["no_travel_times", []]);
  assert.deepEqual(result.left_out.map((entry) => entry.reason), ["not_on_map"]);
  await visit(orgId, "second", "10:30", "11:30", { address: "40 Elsewhere" });
  result = await plan(orgId);
  assert.deepEqual([result.status, result.changes], ["no_travel_times", []], "not even the visit nobody has");
  // One visit whose place is known: still nothing to drive between.
  const lone = await company();
  await person(lone.orgId, "ana"); await person(lone.orgId, "bo");
  await visit(lone.orgId, "only", "09:00", "10:00", { who: "bo", place: "north" });
  assert.deepEqual([(await plan(lone.orgId)).status, (await plan(lone.orgId)).changes], ["no_change", []]);
  assert.equal((await service.previewDayRoutes(lone.orgId, { date: "2027-03-11", now: NOW })).status, "no_visits");
});

test("whatever someone holds blocks them, with an address or without", async () => {
  const { orgId } = await company();
  await person(orgId, "ana"); await person(orgId, "bo");
  await visit(orgId, "near", "08:00", "09:00", { who: "ana", place: "north" });
  await visit(orgId, "nowhere", "10:00", "11:00", { who: "ana" });
  await visit(orgId, "open", "10:00", "11:00", { place: "north2" });
  let result = await plan(orgId, { assignees: ["organization_user:ana", "organization_user:bo"] });
  assert.equal(whoGets(result, "open"), "organization_user:bo", "ana is nearer, and busy");
  assert.deepEqual(result.left_out.map((entry) => [entry.event_id, entry.reason]), [["nowhere", "no_address"]]);
  // With only ana to choose from, nobody is free.
  result = await plan(orgId, { assignees: ["organization_user:ana"] });
  assert.deepEqual(result.changes, []);
  assert.ok(result.left_out.some((entry) => entry.event_id === "open" && entry.reason === "nobody_free"));
  // An all-day event off any project, and a job their crew is on, block the same way.
  await storage.upsertDocument(orgId, "calendar_events", { id: "training", data: { id: "training", title: "Training", status: "scheduled", all_day: true, start_at: at("00:00"), end_at: new Date(Date.parse(at("00:00")) + 864e5).toISOString(), resource_refs: [{ kind: "organization_user", id: "bo", name: "bo", role: "crew" }] } });
  result = await plan(orgId, { assignees: ["organization_user:ana", "organization_user:bo"] });
  assert.equal(whoGets(result, "open"), undefined);
});

test("a crew's job takes up the people in it", async () => {
  const { orgId, call } = await company();
  await person(orgId, "ana"); await person(orgId, "bo");
  const groups = `/v1/workforce/organizations/${orgId}/branches/default/resource-groups`;
  const made = await call("POST", groups, { name: "Crew one", kind_id: "crew" });
  assert.ok(made.statusCode < 400, made.body);
  const crewId = made.json().group.id;
  const joined = await call("PUT", `${groups}/${crewId}/members/ana`, { expected_revision: made.json().group.revision });
  assert.ok(joined.statusCode < 400, joined.body);
  await visit(orgId, "near", "07:00", "08:00", { who: "ana", place: "north" });
  await visit(orgId, "job", "09:00", "12:00", { place: "north", event: { type_id: "project_work", event_type_id: "project_work", resource_refs: [{ kind: "resource_group", id: crewId, name: "Crew one", role: "crew" }] } });
  await visit(orgId, "open", "10:00", "11:00", { place: "north2" });
  assert.equal(whoGets(await plan(orgId, { assignees: ["organization_user:ana", "organization_user:bo"] }), "open"), "organization_user:bo");
});

test("locked, shared, off, half days, other departments and other branches", async () => {
  const { orgId } = await company();
  await person(orgId, "ana"); await person(orgId, "bo");
  await visit(orgId, "n1", "09:00", "10:00", { who: "ana", place: "north" });
  await visit(orgId, "locked", "11:00", "12:00", { who: "ana", place: "south", event: { locked: true } });
  await visit(orgId, "both", "15:00", "16:00", { who: "ana", place: "south", event: { assigned_user_ids: ["ana", "bo"] } });
  await visit(orgId, "s1", "09:00", "10:00", { who: "bo", place: "south2" });
  let result = await plan(orgId);
  assert.deepEqual(result.left_out.map((entry) => [entry.event_id, entry.reason]).sort(), [["both", "several_assignees"], ["locked", "locked"]]);
  assert.ok(!result.changes.some((change) => ["locked", "both"].includes(change.event_id)));

  const { storeAvailabilityEntry } = await import("../assignees/availability.js");
  const hours = async (key: string, ranges: Array<{ start: string; end: string }>) => storeAvailabilityEntry(orgId, { id: `hours_${key}`, kind: "day_hours", date: DAY, ranges, target: { kind: "assignee", id: `organization_user:${key}` } } as never, "test");
  await visit(orgId, "late", "13:00", "14:00", { place: "south" });
  const everyone = { assignees: ["organization_user:ana", "organization_user:bo"] };
  await hours("ana", [{ start: "08:00", end: "12:30" }]);
  assert.equal(whoGets(await plan(orgId, everyone), "late"), "organization_user:bo", "ana leaves at 12:30");
  await hours("bo", [{ start: "08:00", end: "13:30" }]);
  result = await plan(orgId, everyone);
  assert.equal(whoGets(result, "late"), undefined, "half of it is not enough");
  assert.ok(result.left_out.some((entry) => entry.event_id === "late" && entry.reason === "nobody_free"));
  // A day off: what they hold goes to someone who is there.
  await hours("ana", []); await hours("bo", [{ start: "08:00", end: "18:00" }]);
  await person(orgId, "cy");
  result = await plan(orgId, { assignees: [...everyone.assignees, "organization_user:cy"] });
  assert.equal(whoGets(result, "n1"), "organization_user:cy");

  const split = await company();
  await person(split.orgId, "east"); await person(split.orgId, "west", { branch_id: "west", branch_ids: ["west"] });
  const departments = `/v1/workforce/organizations/${split.orgId}/departments`;
  const saved = (await split.call("GET", departments)).json();
  const reply = await split.call("PUT", departments, { departments: [{ id: "sales", label: "Sales", subject_keys: [] }, { id: "service", label: "Service", subject_keys: ["organization_user:east"] }], revision: saved.revision, legacy_token: saved.legacy_token });
  assert.ok(reply.statusCode < 400, reply.body);
  await visit(split.orgId, "a", "09:00", "10:00", { place: "north", event: { department_ids: ["sales"] } });
  await visit(split.orgId, "b", "11:00", "12:00", { place: "north2", event: { department_ids: ["service"] } });
  result = await plan(split.orgId, { assignees: ["organization_user:east", "organization_user:west"] });
  assert.equal(whoGets(result, "a"), undefined, "nobody of its department and branch");
  assert.equal(whoGets(result, "b"), "organization_user:east");
});

test("what has started or is over stays where it is", async () => {
  const { orgId } = await company();
  await person(orgId, "ana"); await person(orgId, "bo");
  await visit(orgId, "n1", "09:00", "10:00", { who: "ana", place: "north" });
  await visit(orgId, "s1", "09:00", "10:00", { who: "bo", place: "south" });
  await visit(orgId, "s2", "11:00", "12:00", { who: "ana", place: "south2" });
  const both = { assignees: ["organization_user:ana", "organization_user:bo"] };
  assert.deepEqual((await plan(orgId, both)).changes.map((change) => [change.event_id, change.to]), [["s2", "organization_user:bo"]]);
  assert.equal((await plan(orgId, { ...both, now: Date.parse(at("11:30")) })).status, "no_visits");
  await visit(orgId, "s2", "11:00", "12:00", { who: "ana", place: "south2", event: { status: "completed" } });
  assert.ok(!(await plan(orgId, both)).changes.some((change) => change.event_id === "s2"), "finished work is nobody else's");
});
