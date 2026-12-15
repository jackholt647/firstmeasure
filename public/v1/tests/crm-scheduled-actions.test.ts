// Scheduled actions as action events (docs/architecture/schedule-events.md, "Action events and layers"): the routes,
// who may plan one, the event it puts on the schedule (a calendar event, or a lead's project event), a due run going
// through the text broadcast engine as its creator (once), a repeating one as a recurrence series, skips (late, lost
// access), posts, layer departments and the automations inventory entry. Nothing leaves the process: delivery is
// captured and no broadcast is ticked.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

let root = "", app: any;
let storage: typeof import("../platform/storage.js"), sched: typeof import("../scheduling/actions.js"), views: typeof import("../crm/views.js"), auth: typeof import("../platform/auth.js");
const org = "crm-schedule-fixture", line = "+12025550150";
let cookie = "", csrf = "", contactsViewId = "", sharedViewId = "";

async function person(userId: string, email: string, level = "owner") {
  const identity = await storage.createIdentity({ email, name: userId });
  await storage.addIdentityMembership(String(identity.id), org, userId, level);
  await storage.upsertDocument(org, "users", { id: userId, data: { identity_id: identity.id, email, status: "active", branch_id: "default", org_permissions: { level, items: {} } } });
  return identity;
}
const ctxOf = (userId: string) => auth.backgroundAuthContext(org, userId);
async function call(method: string, url: string, payload?: unknown, signedIn = true) {
  const response = await app.inject({ method, url, payload, headers: signedIn ? { cookie, "x-platform-csrf": csrf } : {} });
  return { status: response.statusCode, body: response.body ? JSON.parse(response.body) : null };
}
const inMinutes = (minutes: number, from = Date.now()) => new Date(from + minutes * 60_000).toISOString();

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "crm-schedule-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(root, "platform"), MESSAGING_STORAGE_ROOT: path.join(root, "messaging"), CHANNELS_STORAGE_ROOT: path.join(root, "channels"), CRM_STORAGE_ROOT: path.join(root, "crm"), PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", CUSTOMER_CALL_WORKER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", COMMUNICATIONS_DELIVERY_MODE: "capture", EMAIL_DELIVERY_MODE: "capture", EMAIL_OUTBOUND_DISABLED: "1", TELNYX_VOICE_MODE: "disabled", V1_LOG_LEVEL: "error" });
  if (process.env.TEST_POSTGRES_URL) Object.assign(process.env, { FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: process.env.TEST_POSTGRES_URL, POSTGRES_AUTO_MIGRATE: "false" });
  (await import("./helpers/config-library.js")).useLibraryStore();
  storage = await import("../platform/storage.js"); await import("../platform/capability_defs.js"); await import("../chat/capabilities.js"); await import("../comms/capabilities.js");
  auth = await import("../platform/auth.js");
  await storage.createOrganization({ id: org, name: "Fixture Roofing" });
  const identity = await person("manager", "schedule-owner@example.test");
  await person("helper", "schedule-helper@example.test");
  await (await import("./helpers/platform-fixture.js")).enableExpandedPlatformFixture(org);
  await (await import("../platform/capabilities.js")).saveCapabilityValues(org, { "apps.comms": true, "comms.sms": true, "comms.email": true, "crm.views": true });
  const projects = await import("./helpers/project-contacts.js");
  await projects.upsertProjectWithContacts(org, { id: "roof", data: { name: "Roof", branch_id: "default", contacts: [
    { id: "alice", name: "Alice Realtor", first_name: "Alice", phone: "+12025550200", email: "alice@realty-mail.com", primary: true },
    { id: "bob", name: "Bob Realtor", phone: "+12025550201" }
  ] } });
  const s = await import("../comms/calls/storage.js"), messages = await import("../messaging/communications_storage.js");
  await s.saveResource(org, "number", line, { status: "active", branch_id: "default", label: "Test line" });
  await messages.upsertSenderIdentity({ id: "sender", organization_id: org, branch_id: "default", channel: "sms", provider: "telnyx", address: line, status: "active", is_default: true, capabilities: { sms: true } });
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  sched = await import("../scheduling/actions.js"); views = await import("../crm/views.js");
  app = await (await import("../src/app.js")).buildApp(); await app.ready();
  // The platform's list actions are config library data (tools/list-actions/defaults).
  const { saveEntry } = await import("../config-library/writes.js"), { TEST_LIBRARY_AUTHOR } = await import("./helpers/config-library.js");
  for (const name of ["text", "email", "todo", "tag"]) {
    const data = JSON.parse(await readFile(new URL(`../../../tools/list-actions/defaults/${name}.json`, import.meta.url), "utf8"));
    await saveEntry({ kind: "list_action", id: data.id, data }, TEST_LIBRARY_AUTHOR, "create");
  }
  const { env } = await import("../src/config/env.js");
  const session = await storage.createAuthSession({ identity_id: identity.id, organization_id: org, user_id: "manager", role: "owner" });
  cookie = `fm_platform_session=${session.sessionId}.${createHmac("sha256", env.platformSessionSecret).update(session.sessionId).digest("base64url")}`;
  csrf = String(session.session.csrf_token);
  const manager = await ctxOf("manager");
  contactsViewId = (await views.saveView(manager, "", { name: "Realtors", collection: "contacts", definition: {}, visibility: "private" })).id;
  sharedViewId = (await views.saveView(manager, "", { name: "Everyone's realtors", collection: "contacts", definition: {}, visibility: "everyone" })).id;
});
after(async () => {
  await app?.close();
  await (await import("../messaging/communications_storage.js")).closeCommunicationsDatabase();
  await (await import("../work/storage.js")).closeWorkDatabase();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  await (await import("../src/database/postgres.js")).closePostgresPools();
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
});

const base = () => `/v1/crm/organizations/${org}/schedule-actions`;
const range = (fromMinutes: number, untilMinutes: number) => `?from=${encodeURIComponent(inMinutes(fromMinutes))}&until=${encodeURIComponent(inMinutes(untilMinutes))}`;
const calendarEvent = async (id: string) => (await storage.readDocument(org, "calendar_events", id).catch(() => null))?.data as any;

test("layers are config library data: sales actions and marketing, each type with its action and colour", async () => {
  const layers = await sched.scheduleLayers(org);
  assert.deepEqual(layers.map(layer => layer.id), ["sales", "marketing"]);
  assert.deepEqual(layers[0]!.types.map(type => [type.id, type.action]), [["crm_text", "text"], ["crm_email", "email"], ["crm_todo", "todo"]]);
  assert.deepEqual(layers[1]!.types.map(type => [type.id, type.action, type.audiences]), [["marketing_post", "post", ["none"]], ["marketing_text", "text", ["broadcast"]], ["marketing_email", "email", ["broadcast"]]]);
  const listed = await call("GET", `/v1/crm/organizations/${org}/schedule-layers`);
  assert.equal(listed.status, 200); assert.equal(listed.body.layers.length, 2);
});

test("routes: plan one on a day, see its event in range, move it, change it with the revision, delete it; signed out is refused", async () => {
  assert.equal((await call("GET", base() + range(0, 60), undefined, false)).status, 401);
  const startAt = inMinutes(60);
  const created = await call("POST", base(), { type_id: "crm_todo", label: "Call each realtor", input: { title: "Call about the holidays", who: "" }, audience: { kind: "view", view_id: contactsViewId }, start_at: startAt });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const item = created.body.action;
  assert.equal(item.created_by, "manager"); assert.equal(item.revision, 1); assert.ok(item.event_id); assert.equal(item.series_id, ""); assert.ok(item.time_zone);
  assert.match(item.description, /Adds a to-do for each of the rows of the view “Realtors”/, "a description is written when none is sent");
  const event = await calendarEvent(item.event_id);
  assert.equal(event.event_type_default_id, "crm_todo"); assert.equal(event.schedule_layer, "sales"); assert.equal(event.kind, "scheduled_action");
  assert.equal(event.start_at, new Date(startAt).toISOString()); assert.equal(event.action_ref.id, item.id);
  assert.equal(event.input, undefined, "what runs is not on the event");
  const listed = await call("GET", base() + range(0, 120));
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  assert.deepEqual(listed.body.items.map((entry: any) => [entry.event_id, entry.action.id, entry.action.audience_name, entry.action.may_change]), [[item.event_id, item.id, "Realtors", true]]);
  assert.equal(listed.body.layers.length, 2);
  assert.equal((await call("GET", base() + range(0, 90 * 24 * 60))).status, 400, "a range is at most 62 days");
  assert.equal((await call("PATCH", `${base()}/${item.id}`, { enabled: false, expected_revision: 9 })).status, 409);
  const later = inMinutes(180);
  const moved = await call("PATCH", `${base()}/${item.id}`, { start_at: later, label: "Holiday calls", enabled: false, expected_revision: 1 });
  assert.equal(moved.status, 200, JSON.stringify(moved.body)); assert.equal(moved.body.action.enabled, false); assert.equal(moved.body.action.revision, 2);
  const after = await calendarEvent(item.event_id);
  assert.equal(after.start_at, new Date(later).toISOString()); assert.equal(after.title, "Holiday calls"); assert.equal(after.action_ref.paused, true);
  assert.equal((await call("POST", base(), { type_id: "crm_todo", label: "Past", input: { title: "x" }, audience: { kind: "view", view_id: contactsViewId }, start_at: inMinutes(-5) })).status, 400, "a one-off in the past");
  assert.equal((await call("POST", base(), { type_id: "tag", label: "Tag", input: {}, audience: { kind: "view", view_id: contactsViewId }, start_at: inMinutes(5) })).status, 400, "not a layer type");
  assert.equal((await call("POST", base(), { type_id: "marketing_post", label: "Post", input: { text: "Hi" }, audience: { kind: "view", view_id: contactsViewId }, start_at: inMinutes(5) })).status, 400, "a post reaches nobody");
  assert.equal((await call("POST", base(), { type_id: "crm_todo", label: "x", input: { title: "x" }, audience: { kind: "view", view_id: contactsViewId }, start_at: inMinutes(5), actor: "someone" })).status, 400, "unknown fields are refused");
  assert.equal((await call("DELETE", `${base()}/${item.id}?expected_revision=2`)).status, 200);
  assert.equal(await calendarEvent(item.event_id), undefined, "its event leaves the calendar");
  assert.deepEqual((await call("GET", base() + range(0, 240))).body.items, []);
});

test("planning on a shared view needs company settings; a private view another person owns is not found; a text needs what a clicked text needs", async () => {
  const helper = await ctxOf("helper");
  const limited = { ...helper, permissions: { ...helper.permissions, manage_company_settings: false } } as typeof helper;
  const plan = (viewId: string, extra: Record<string, unknown> = {}) => ({ type_id: "crm_todo", label: "x", input: { title: "x" }, audience: { kind: "view", view_id: viewId }, start_at: inMinutes(30), ...extra });
  await assert.rejects(sched.createScheduleAction(limited, plan(sharedViewId)), (error: any) => error.code === "schedule_action_shared_denied");
  await assert.rejects(sched.createScheduleAction(helper, plan(contactsViewId)), (error: any) => error.code === "crm_view_not_found");
  const noSend = { ...helper, permissions: { ...helper.permissions, send_comms: false, send_communications: false, manage_communications: false, manage_company_settings: false } } as typeof helper;
  const own = await views.saveView(helper, "", { name: "Mine", collection: "contacts", definition: {}, visibility: "private" });
  await assert.rejects(sched.createScheduleAction(noSend, plan(own.id, { type_id: "crm_text", input: { sender_identity_id: "sender", template: "Hi" } })), (error: any) => error.statusCode === 403);
});

test("a due text runs once, as its creator, through the broadcast engine, and the run is written on its event", async () => {
  const manager = await ctxOf("manager");
  const item = await sched.createScheduleAction(manager, { type_id: "crm_text", label: "Merry Christmas text", input: { sender_identity_id: "sender", template: "Merry Christmas, {{first_name}}!" }, audience: { kind: "view", view_id: contactsViewId }, start_at: inMinutes(2) });
  assert.equal(await sched.runDueActionEvents(new Date()), 0, "not due yet");
  const due = new Date(Date.parse(inMinutes(2)) + 60_000);
  assert.equal(await sched.runDueActionEvents(due), 1);
  assert.equal(await sched.runDueActionEvents(new Date(due.getTime() + 60_000)), 0, "runs once");
  const event = await calendarEvent(item.event_id);
  assert.equal(event.action_run.status, "done", JSON.stringify(event.action_run));
  assert.equal(event.action_run.done, 2, "both realtors with a phone are on the broadcast");
  assert.equal(event.status, "completed", "an event whose action ran is completed");
  const broadcast = await import("../comms/phone/broadcast.js");
  const report = await broadcast.broadcastReport(manager, event.action_run.ref);
  assert.equal(report.status, "running"); assert.equal(report.counts.total, 2);
  assert.equal(report.label, "Merry Christmas text");
});

test("moving an action's event in any calendar moves its run; editing the event never changes what it sends", async () => {
  const manager = await ctxOf("manager");
  const item = await sched.createScheduleAction(manager, { type_id: "crm_todo", label: "Moved check-in", input: { title: "Check in" }, audience: { kind: "view", view_id: contactsViewId }, start_at: inMinutes(5) });
  const api = await import("../platform/api.js");
  const stored = await calendarEvent(item.event_id);
  // A generic calendar write (the Scheduling app's drag) moves it a day on, and tries to change its input.
  await api.saveCalendarEventDocument(org, item.event_id, { data: { ...stored, start_at: inMinutes(24 * 60), end_at: inMinutes(24 * 60 + 30), input: { title: "Something else" } } }, true);
  assert.equal(await sched.runDueActionEvents(new Date(Date.now() + 10 * 60_000)), 0, "not at its old time");
  assert.equal(await sched.runDueActionEvents(new Date(Date.now() + 24 * 60 * 60_000 + 60_000)), 1, "at its new time");
  const run = (await calendarEvent(item.event_id)).action_run;
  assert.equal(run.status, "done", JSON.stringify(run)); assert.equal(run.done, 2);
  const plans = JSON.stringify(await storage.listDocuments(org, "work_plans").catch(() => []));
  assert.ok(!plans.includes("Something else"), "the event's own copy of an input is never what runs");
  await sched.deleteScheduleAction(manager, item.id);
});

test("a repeating action is a recurrence series: each occurrence runs once; one more than a day late is skipped, and so is a creator who lost access", async () => {
  const manager = await ctxOf("manager");
  const first = inMinutes(10);
  const yearly = await sched.createScheduleAction(manager, { type_id: "crm_todo", label: "Birthday cards", input: { title: "Send a card", who: "user:manager" }, audience: { kind: "view", view_id: contactsViewId }, start_at: first, repeat: { frequency: "yearly", interval: 1, until: "" }, time_zone: "America/New_York" });
  assert.ok(yearly.series_id); assert.equal(yearly.event_id, "");
  const recurrence = await import("../platform/recurrence.js");
  const occurrences = await recurrence.listRecurrenceOccurrences(org, yearly.series_id);
  assert.equal(occurrences.length, 2, "this year and next, within the horizon");
  const [one, two] = occurrences.map(entry => String(entry.event_id));
  assert.equal((await calendarEvent(one!)).action_ref.id, yearly.id);
  assert.equal(await sched.runDueActionEvents(new Date(Date.parse(first) + 60_000)), 1, JSON.stringify(await calendarEvent(one!)));
  assert.equal((await calendarEvent(one!)).action_run.status, "done");
  assert.equal((await calendarEvent(one!)).action_run.done, 2);
  assert.equal((await calendarEvent(two!)).action_run, undefined, "next year's has not run");
  // Next year's, more than a day late (the sweep looks back a day and an hour): skipped, never sent.
  const late = Date.parse((await calendarEvent(two!)).start_at) + 24.5 * 3_600_000;
  assert.equal(await sched.runDueActionEvents(new Date(late)), 1);
  const skipped = (await calendarEvent(two!)).action_run;
  assert.equal(skipped.status, "skipped"); assert.match(skipped.reason, /late/);
  // A changed label reaches the occurrences already on the schedule.
  const changed = await sched.updateScheduleAction(manager, yearly.id, { label: "Holiday cards", expected_revision: 1 });
  assert.equal(changed.revision, 2);
  await sched.deleteScheduleAction(manager, yearly.id);
  assert.equal((await sched.listActionEvents(manager, { from: Date.now(), until: Date.now() + 40 * 86_400_000 })).filter(entry => entry.action?.id === yearly.id).length, 0);

  const helper = await ctxOf("helper");
  const own = await views.saveView(helper, "", { name: "Helper's realtors", collection: "contacts", definition: {}, visibility: "private" });
  const theirs = await sched.createScheduleAction(helper, { type_id: "crm_todo", label: "Check in", input: { title: "Check in" }, audience: { kind: "view", view_id: own.id }, start_at: inMinutes(3) });
  const users = await storage.readDocument(org, "users", "helper");
  await storage.upsertDocument(org, "users", { id: "helper", data: { ...(users.data as object), identity_id: "" } });
  assert.equal(await sched.runDueActionEvents(new Date(Date.now() + 4 * 60_000)), 1);
  const run = (await calendarEvent(theirs.event_id)).action_run;
  assert.equal(run.status, "skipped"); assert.match(run.reason, /no longer has an account/);
  await storage.upsertDocument(org, "users", { id: "helper", data: users.data as object });
});

test("an action for one lead sits on the lead's project and runs for that lead only", async () => {
  const manager = await ctxOf("manager");
  const item = await sched.createScheduleAction(manager, { type_id: "crm_todo", label: "Follow up with Alice", input: { title: "Follow up" }, audience: { kind: "project", project_id: "roof" }, start_at: inMinutes(4) });
  assert.equal(item.project_id, "roof");
  const project = (await storage.readDocument(org, "projects", "roof")).data as any;
  const event = project.events.find((entry: any) => entry.id === item.event_id);
  assert.equal(event.event_type_default_id, "crm_todo"); assert.equal(event.action_ref.id, item.id);
  const listed = await sched.listActionEvents(manager, { from: Date.now(), until: Date.now() + 3_600_000 });
  assert.deepEqual(listed.filter(entry => entry.action?.id === item.id).map(entry => [entry.project_id, entry.action!.audience_name]), [["roof", "Alice Realtor"]], "named as the calendar names a project (title, then customer)");
  assert.equal(await sched.runDueActionEvents(new Date(Date.now() + 5 * 60_000)), 1);
  const ran = ((await storage.readDocument(org, "projects", "roof")).data as any).events.find((entry: any) => entry.id === item.event_id);
  assert.equal(ran.action_run.status, "done", JSON.stringify(ran.action_run)); assert.equal(ran.action_run.done, 1);
  await assert.rejects(sched.updateScheduleAction(manager, item.id, { audience: { kind: "view", view_id: contactsViewId }, expected_revision: 1 }), (error: any) => error.code === "schedule_action_audience_move");
});

test("a post is a marketing event with no audience; at its time its planner gets a to-do with its text; layer departments are checked", async () => {
  const manager = await ctxOf("manager");
  const item = await sched.createScheduleAction(manager, { type_id: "marketing_post", label: "Spring roof checks", input: { text: "Book your spring roof check today.", channels: ["Facebook"] }, audience: { kind: "none" }, start_at: inMinutes(6) });
  const event = await calendarEvent(item.event_id);
  assert.equal(event.schedule_layer, "marketing");
  assert.equal(await sched.runDueActionEvents(new Date(Date.now() + 7 * 60_000)), 1);
  const ran = (await calendarEvent(item.event_id)).action_run;
  assert.equal(ran.status, "done", JSON.stringify(ran));
  assert.equal((await call("PUT", `/v1/crm/organizations/${org}/schedule-layers/marketing`, { department_ids: ["no-such-department"] })).status, 400);
  const saved = await call("PUT", `/v1/crm/organizations/${org}/schedule-layers/marketing`, { department_ids: [] });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal((await call("PUT", `/v1/crm/organizations/${org}/schedule-layers/nope`, { department_ids: [] })).status, 404);
});

test("social publishing uses private revisioned drafts, checks formats and schedules one reminder per submission", async () => {
  const invoke = (operation:string, input:unknown, key?:string) => call("POST", `/v1/publication/organizations/${org}/actions/invoke`, {
    action:"social-post."+operation, target:{scope:"organization",organizationId:org}, input, idempotencyKey:key
  });
  const post={text:"Spring roof check",accounts:{facebook:"Ridge Roofing"},channels:["facebook"],media_ids:[],title:""};
  const inspected=await invoke("inspect",post);
  assert.equal(inspected.status,200,JSON.stringify(inspected.body));
  assert.equal(inspected.body.value.ready,true);
  assert.equal(inspected.body.value.checks.length,8);
  const draft={slot:"roof",revision:0,post};
  const saved=await invoke("draft.save",draft,"save1");
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal((await invoke("draft.read",{slot:"roof"})).body.value.revision,1);
  assert.equal((await invoke("draft.save",draft,"save2")).status,409);
  const plan={post,start_at:inMinutes(35),time_zone:"America/Los_Angeles"};
  const invalid=await invoke("schedule",{...plan,post:{...post,accounts:{},channels:["instagram"]}},"bad1");
  assert.equal(invalid.status,400,JSON.stringify(invalid.body));
  const created=await invoke("schedule",plan,"schedule1");
  assert.equal(created.status,200,JSON.stringify(created.body));
  const replay=await invoke("schedule",plan,"schedule1");
  assert.equal(replay.body.value.event_id,created.body.value.event_id);
  assert.equal(created.body.value.delivery,"manual");
  assert.equal((await calendarEvent(created.body.value.event_id)).schedule_layer,"marketing");
  await sched.deleteScheduleAction(await ctxOf("manager"),created.body.value.id,1);
});

test("a prepared blast is a marketing event: its time is the event's, it starts once through the blast writer as its planner, and deleting it abandons the draft", async () => {
  const calls: string[] = [];
  let status = "draft";
  sched.setBlastWritersForTests({
    async launchPreparedBlast(ctx, channel, runId, { idempotencyKey }) {
      calls.push(`launch ${ctx.userId} ${channel} ${runId} ${idempotencyKey}`);
      if (status !== "draft") return { status, started: false };
      status = "running"; return { status, started: true };
    },
    async abandonPreparedBlast(ctx, channel, runId) { calls.push(`abandon ${ctx.userId} ${channel} ${runId}`); const was = status; if (was === "draft") status = "canceled"; return { abandoned: was === "draft", status }; }
  });
  try {
    const manager = await ctxOf("manager");
    const audience = { kind: "broadcast", channel: "sms", run_id: "bcast_spring" } as const;
    // What it is checked against: the type's channel, no message of its own, never repeating.
    await assert.rejects(sched.createScheduleAction(manager, { type_id: "marketing_email", label: "x", audience, start_at: inMinutes(30) }), /cannot start a text blast/);
    await assert.rejects(sched.createScheduleAction(manager, { type_id: "marketing_text", label: "x", input: { template: "hi" }, audience, start_at: inMinutes(30) }), /carries its own message/);
    await assert.rejects(sched.createScheduleAction(manager, { type_id: "marketing_text", label: "x", audience, start_at: inMinutes(30), repeat: { frequency: "weekly" } }), /cannot repeat/);
    await assert.rejects(sched.createScheduleAction(manager, { type_id: "crm_text", label: "x", audience, start_at: inMinutes(30) }), /cannot reach a prepared blast/);
    const created = await call("POST", base(), { type_id: "marketing_text", label: "Spring blast", input: {}, audience, start_at: inMinutes(8), repeat: null });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const item = created.body.action;
    const event = await calendarEvent(item.event_id);
    assert.deepEqual([event.schedule_layer, event.event_type_default_id, event.action_ref.action], ["marketing", "marketing_text", "text"]);
    const listed = (await call("GET", `${base()}${range(0, 60)}`)).body.items.find((entry: any) => entry.event_id === item.event_id);
    assert.equal(listed.action.audience_name, "A prepared text blast");
    // Moving the event moves the send; the audience never changes.
    const moved = await call("PATCH", `${base()}/${item.id}`, { start_at: inMinutes(12), expected_revision: item.revision });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal((await call("PATCH", `${base()}/${item.id}`, { audience: { kind: "broadcast", channel: "sms", run_id: "other" }, expected_revision: moved.body.action.revision })).status, 400);
    assert.equal(await sched.runDueActionEvents(new Date(Date.now() + 9 * 60_000)), 0, "not at its old time");
    assert.equal(await sched.runDueActionEvents(new Date(Date.now() + 13 * 60_000)), 1);
    assert.equal(await sched.runDueActionEvents(new Date(Date.now() + 14 * 60_000)), 0, "once");
    assert.deepEqual(calls, [`launch manager sms bcast_spring sact-${item.event_id}`]);
    const ran = (await calendarEvent(item.event_id)).action_run;
    assert.deepEqual([ran.status, ran.done, ran.ref], ["done", 1, "bcast_spring"]);
    // A second one on a canceled draft: deleting abandons it, and a launch that finds it gone is a skip, never a send.
    status = "draft";
    const second = (await call("POST", base(), { type_id: "marketing_text", label: "Second", input: {}, audience: { ...audience, run_id: "bcast_two" }, start_at: inMinutes(20), repeat: null })).body.action;
    assert.equal((await call("DELETE", `${base()}/${second.id}?expected_revision=${second.revision}`)).status, 200);
    assert.equal(calls.at(-1), "abandon manager sms bcast_two");
    assert.equal(status, "canceled");
  } finally { sched.setBlastWritersForTests(null); }
});

test("the automations inventory lists each scheduled action, grouped by its view, with words", async () => {
  const { readAutomationInventory } = await import("../automations/inventory.js");
  const inventory = await readAutomationInventory(org, "default", { source: "scheduled_action", include_inactive: true });
  const christmas = inventory.entries.find(entry => entry.title === "Merry Christmas text");
  assert.ok(christmas, JSON.stringify(inventory.entries.map(entry => entry.title)));
  assert.equal(christmas!.group.kind, "view"); assert.equal(christmas!.group.label, "Realtors");
  assert.match(christmas!.words.then[0]!, /^Text everyone in the view “Realtors”: “Merry Christmas/);
  assert.match(christmas!.words.when, /^Once/);
  assert.equal(christmas!.edit.where, "crm_schedule");
  const post = inventory.entries.find(entry => entry.title === "Spring roof checks")!;
  assert.equal(post.group.kind, "organization"); assert.match(post.words.then[0]!, /publish a post/);
});

test("contact date automations in range come back as light markers for the view's rows", async () => {
  const saved = await call("PUT", `/v1/crm/organizations/${org}/contact-rules`, { rules: [
    { id: "birthday", title: "Birthday call", trigger: { kind: "date", date_field: "birthday", offset_days: 0, yearly: true, time: "09:00" }, actions: [{ kind: "todo", title: "Birthday: {{contact.first_name}}" }] }
  ] });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const zone = await (await import("../platform/timezone.js")).resolveOrganizationTimezone(org, "default");
  const inTen = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + 10 * 86_400_000));
  const created = await call("POST", `/v1/platform/organizations/${org}/contacts`, { name: "Cara Broker", first_name: "Cara", birthday: `1980-${inTen.slice(5)}` });
  assert.ok(created.status < 300, JSON.stringify(created.body));
  const listed = await call("GET", base() + range(0, 60) + `&view_id=${contactsViewId}&dates=30`);
  assert.deepEqual(listed.body.contact_dates.map((m: any) => [m.date, m.count, m.title]), [[inTen, 1, "Birthday call"]]);
  assert.deepEqual((await call("GET", base() + range(0, 60))).body.contact_dates, [], "only when asked");
});
