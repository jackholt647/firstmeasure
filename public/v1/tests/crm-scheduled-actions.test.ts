// Scheduled actions on CRM views (docs/architecture/crm-overview.md, "Schedule widget and scheduled actions"):
// the store and routes, who may schedule, a due run going through the text broadcast engine as its creator (once),
// a yearly one rolling forward, skips (late, lost access) and the automations inventory entry. Nothing leaves the
// process: delivery is captured and no broadcast is ticked.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

let root = "", app: any;
let storage: typeof import("../platform/storage.js"), sched: typeof import("../crm/scheduled-actions.js"), views: typeof import("../crm/views.js"), auth: typeof import("../platform/auth.js");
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
  sched = await import("../crm/scheduled-actions.js"); views = await import("../crm/views.js");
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

test("a yearly schedule's next run is its local day and time, after the given moment; Feb 29 is Feb 28 off leap years", () => {
  const christmas = { yearly: { month: 12, day: 25, time: "09:00" } };
  assert.equal(sched.nextRunAt(christmas, "America/New_York", new Date("2026-12-10T12:00:00Z")), "2026-12-25T14:00:00.000Z");
  assert.equal(sched.nextRunAt(christmas, "America/New_York", new Date("2026-12-25T14:00:00Z")), "2027-12-25T14:00:00.000Z");
  assert.equal(sched.nextRunAt({ yearly: { month: 7, day: 4, time: "09:00" } }, "America/Los_Angeles", new Date("2026-12-10T00:00:00Z")), "2027-07-04T16:00:00.000Z", "summer time");
  assert.equal(sched.nextRunAt({ yearly: { month: 2, day: 29, time: "08:30" } }, "UTC", new Date("2026-03-01T00:00:00Z")), "2027-02-28T08:30:00.000Z");
  assert.equal(sched.nextRunAt({ at: "2026-12-25T14:00:00Z" }, "UTC", new Date("2026-12-26T00:00:00Z")), "", "a one-off has no next run once past");
});

test("routes: create, list, change with the revision, delete; signed out is refused", async () => {
  const base = `/v1/crm/organizations/${org}/views/${contactsViewId}/scheduled-actions`;
  assert.equal((await call("GET", base, undefined, false)).status, 401);
  const created = await call("POST", base, { action_id: "todo", label: "Call each realtor", input: { title: "Call about the holidays", who: "" }, when: { at: inMinutes(60) } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const item = created.body.scheduled_action;
  assert.equal(item.created_by, "manager"); assert.equal(item.revision, 1); assert.ok(item.next_run_at); assert.ok(item.time_zone);
  assert.match(item.description, /Add a to-do about each of everyone in the view “Realtors”/, "a description is written when none is sent");
  const listed = await call("GET", base);
  assert.deepEqual(listed.body.scheduled_actions.map((entry: any) => entry.id), [item.id]);
  assert.ok(listed.body.schedulable.includes("text"));
  const across = await call("GET", `/v1/crm/organizations/${org}/scheduled-actions?from=${encodeURIComponent(new Date().toISOString())}&to=${encodeURIComponent(inMinutes(120))}`);
  assert.deepEqual(across.body.scheduled_actions.map((entry: any) => [entry.id, entry.view_name]), [[item.id, "Realtors"]]);
  assert.equal((await call("PATCH", `${base}/${item.id}`, { enabled: false, expected_revision: 9 })).status, 409);
  const changed = await call("PATCH", `${base}/${item.id}`, { enabled: false, label: "Holiday calls", expected_revision: 1 });
  assert.equal(changed.status, 200, JSON.stringify(changed.body)); assert.equal(changed.body.scheduled_action.enabled, false); assert.equal(changed.body.scheduled_action.revision, 2);
  assert.equal((await call("POST", base, { action_id: "todo", label: "Past", input: { title: "x" }, when: { at: inMinutes(-5) } })).status, 400, "a one-off in the past");
  assert.equal((await call("POST", base, { action_id: "tag", label: "Tag", input: {}, when: { at: inMinutes(5) } })).status, 400, "no unattended path");
  assert.equal((await call("POST", base, { action_id: "todo", label: "x", input: { title: "x" }, when: { at: inMinutes(5) }, actor: "someone" })).status, 400, "unknown fields are refused");
  assert.equal((await call("DELETE", `${base}/${item.id}?expected_revision=2`)).status, 200);
  assert.deepEqual((await call("GET", base)).body.scheduled_actions, []);
});

test("scheduling on a shared view needs company settings; a private view another person owns is not found", async () => {
  const helper = await ctxOf("helper");
  const limited = { ...helper, permissions: { ...helper.permissions, manage_company_settings: false } } as typeof helper;
  await assert.rejects(sched.createScheduledAction(limited, sharedViewId, { action_id: "todo", label: "x", input: { title: "x" }, when: { at: inMinutes(30) } }), (error: any) => error.code === "crm_schedule_shared_denied");
  await assert.rejects(sched.createScheduledAction(helper, contactsViewId, { action_id: "todo", label: "x", input: { title: "x" }, when: { at: inMinutes(30) } }), (error: any) => error.code === "crm_view_not_found");
  const noSend = { ...helper, permissions: { ...helper.permissions, send_comms: false, send_communications: false, manage_communications: false, manage_company_settings: false } } as typeof helper;
  const own = await views.saveView(helper, "", { name: "Mine", collection: "contacts", definition: {}, visibility: "private" });
  await assert.rejects(sched.createScheduledAction(noSend, own.id, { action_id: "text", label: "x", input: { sender_identity_id: "sender", template: "Hi" }, when: { at: inMinutes(30) } }), (error: any) => error.statusCode === 403, "a text needs what a clicked text needs");
});

test("a due text runs once, as its creator, through the broadcast engine; a one-off is then done", async () => {
  const manager = await ctxOf("manager");
  const item = await sched.createScheduledAction(manager, contactsViewId, { action_id: "text", label: "Merry Christmas text", input: { sender_identity_id: "sender", template: "Merry Christmas, {{first_name}}!" }, when: { at: inMinutes(2) } });
  assert.equal(await sched.runDueScheduledActions(new Date()), 0, "not due yet");
  const due = new Date(Date.parse(item.next_run_at) + 30_000);
  assert.equal(await sched.runDueScheduledActions(due), 1);
  assert.equal(await sched.runDueScheduledActions(new Date(due.getTime() + 60_000)), 0, "runs once");
  const [after] = (await sched.listScheduledActions(manager, contactsViewId)).filter(entry => entry.id === item.id);
  assert.equal(after!.last_run?.status, "done", JSON.stringify(after!.last_run));
  assert.equal(after!.last_run?.done, 2, "both realtors with a phone are on the broadcast");
  assert.equal(after!.next_run_at, "");
  const broadcast = await import("../comms/phone/broadcast.js");
  const report = await broadcast.broadcastReport(manager, after!.last_run!.ref);
  assert.equal(report.status, "running"); assert.equal(report.counts.total, 2);
  assert.equal(report.label, "Merry Christmas text");
});

test("a yearly to-do rolls forward a year; one more than a day late is skipped, and so is a creator who lost access", async () => {
  const manager = await ctxOf("manager");
  const yearly = await sched.createScheduledAction(manager, contactsViewId, { action_id: "todo", label: "Birthday cards", input: { title: "Send a card", who: "user:manager" }, when: { yearly: { month: 12, day: 25, time: "09:00" } }, time_zone: "America/New_York" });
  const first = Date.parse(yearly.next_run_at);
  assert.equal(await sched.runDueScheduledActions(new Date(first + 60_000)), 1);
  let [after] = (await sched.listScheduledActions(manager, contactsViewId)).filter(entry => entry.id === yearly.id);
  assert.equal(after!.last_run?.status, "done", JSON.stringify(after!.last_run)); assert.equal(after!.last_run?.done, 2);
  assert.equal(new Date(after!.next_run_at).getUTCFullYear(), new Date(first).getUTCFullYear() + 1);
  // Two days late: skipped, and still rolled to the following year.
  const late = Date.parse(after!.next_run_at) + 2 * 86_400_000;
  assert.equal(await sched.runDueScheduledActions(new Date(late)), 1);
  [after] = (await sched.listScheduledActions(manager, contactsViewId)).filter(entry => entry.id === yearly.id);
  assert.equal(after!.last_run?.status, "skipped"); assert.match(after!.last_run!.reason, /late/);

  const helper = await ctxOf("helper");
  const own = await views.saveView(helper, "", { name: "Helper's realtors", collection: "contacts", definition: {}, visibility: "private" });
  const theirs = await sched.createScheduledAction(helper, own.id, { action_id: "todo", label: "Check in", input: { title: "Check in" }, when: { at: inMinutes(3) } });
  const users = await storage.readDocument(org, "users", "helper");
  await storage.upsertDocument(org, "users", { id: "helper", data: { ...(users.data as object), identity_id: "" } });
  assert.equal(await sched.runDueScheduledActions(new Date(Date.parse(theirs.next_run_at) + 1000)), 1);
  const stored = await views.crmViewStore().prepare("SELECT last_run_json FROM crm_scheduled_actions WHERE organization_id=? AND id=?").get(org, theirs.id);
  const lastRun = JSON.parse(String(stored!.last_run_json));
  assert.equal(lastRun.status, "skipped"); assert.match(lastRun.reason, /no longer has an account/);
});

test("the automations inventory lists each scheduled action, grouped by its view, with words", async () => {
  const { readAutomationInventory } = await import("../automations/inventory.js");
  const inventory = await readAutomationInventory(org, "default", { source: "scheduled_action", include_inactive: true });
  const christmas = inventory.entries.find(entry => entry.title === "Merry Christmas text");
  assert.ok(christmas, JSON.stringify(inventory.entries.map(entry => entry.title)));
  assert.equal(christmas!.group.kind, "view"); assert.equal(christmas!.group.label, "Realtors");
  assert.equal(christmas!.active, false, "a one-off that ran is inactive");
  assert.match(christmas!.words.then[0]!, /^Text everyone in the view “Realtors”: “Merry Christmas/);
  const birthday = inventory.entries.find(entry => entry.title === "Birthday cards")!;
  assert.match(birthday.words.when, /^Every year on December 25 at 9:00 AM/);
  assert.equal(birthday.topic, "tasks"); assert.equal(birthday.edit.where, "crm_schedule");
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
  const listed = await call("GET", `/v1/crm/organizations/${org}/views/${contactsViewId}/scheduled-actions?dates=30`);
  assert.deepEqual(listed.body.contact_dates.map((m: any) => [m.date, m.count, m.title]), [[inTen, 1, "Birthday call"]]);
  assert.deepEqual((await call("GET", `/v1/crm/organizations/${org}/views/${contactsViewId}/scheduled-actions`)).body.contact_dates, [], "only when asked");
});

test("audience: an outreach view's actions reach another saved view, or no one; the list says how many each would reach", async () => {
  const manager = await ctxOf("manager");
  const outreach = await views.saveView(manager, "", { name: "Holiday outreach", collection: "outreach", definition: { layout: "overview" }, visibility: "private" });
  const base = `/v1/crm/organizations/${org}/views/${outreach.id}/scheduled-actions`;
  // An outreach view lists no one: its own rows are not an audience.
  const own = await call("POST", base, { action_id: "todo", label: "x", input: { title: "x" }, when: { at: inMinutes(30) }, audience: { kind: "rows" } });
  assert.equal(own.status, 400, JSON.stringify(own.body));
  // A text always goes to people.
  assert.equal((await call("POST", base, { action_id: "text", label: "x", input: { sender_identity_id: "sender", template: "Hi" }, when: { at: inMinutes(30) }, audience: { kind: "none" } })).status, 400);
  // A view the person cannot see is not an audience.
  await person("third", "schedule-third@example.test", "member");
  const third = await ctxOf("third");
  const hidden = await views.saveView(third, "", { name: "Third's only", collection: "contacts", definition: {}, visibility: "private" });
  assert.equal((await call("POST", base, { action_id: "todo", label: "x", input: { title: "x" }, when: { at: inMinutes(30) }, audience: { kind: "view", view_id: hidden.id } })).status, 400);

  const text = await call("POST", base, { action_id: "text", label: "New year text", input: { sender_identity_id: "sender", template: "Happy new year, {{first_name}}!" }, when: { at: inMinutes(4) }, audience: { kind: "view", view_id: contactsViewId } });
  assert.equal(text.status, 201, JSON.stringify(text.body));
  assert.deepEqual(text.body.scheduled_action.audience, { kind: "view", view_id: contactsViewId });
  assert.match(text.body.scheduled_action.description, /^Text everyone in the view “Realtors”/);
  const once = await call("POST", base, { action_id: "todo", label: "Post the holiday hours", input: { title: "Post our holiday hours", who: "user:manager" }, when: { at: inMinutes(5) } });
  assert.equal(once.status, 201, JSON.stringify(once.body));
  assert.deepEqual(once.body.scheduled_action.audience, { kind: "none" }, "an outreach view's action reaches no one unless it names a view");

  const listed = await call("GET", base);
  const contacts = (await (await import("../crm/api.js")).collectionFor(manager, org, "contacts")).rows.length;
  assert.equal(listed.body.reach[text.body.scheduled_action.id], contacts);
  assert.equal(listed.body.audience_names[text.body.scheduled_action.id], "Realtors");
  assert.equal(listed.body.reach[once.body.scheduled_action.id], null);
  assert.deepEqual(listed.body.audiences.todo, ["rows", "none"]); assert.deepEqual(listed.body.audiences.text, ["rows"]);
  assert.equal(listed.body.planned[0].id, "post", "Publish a post has its place and waits for a page connection");

  // Runs: the text reaches the other view's rows as its creator; the to-do is made once, about no one.
  const due = new Date(Date.parse(once.body.scheduled_action.next_run_at) + 30_000);
  assert.equal(await sched.runDueScheduledActions(due), 2);
  const after = await sched.listScheduledActions(manager, outreach.id);
  const ran = (id: string) => after.find(entry => entry.id === id)!.last_run!;
  assert.equal(ran(text.body.scheduled_action.id).status, "done", JSON.stringify(ran(text.body.scheduled_action.id)));
  assert.equal(ran(text.body.scheduled_action.id).done, 2);
  assert.equal(ran(once.body.scheduled_action.id).status, "done"); assert.equal(ran(once.body.scheduled_action.id).done, 1);

  // Changing who it reaches is checked like a new one; back to this view's rows is refused for outreach.
  const item = after.find(entry => entry.id === once.body.scheduled_action.id)!;
  const patched = await call("PATCH", `${base}/${item.id}`, { audience: { kind: "view", view_id: contactsViewId }, when: { at: inMinutes(60) }, expected_revision: item.revision });
  assert.equal(patched.status, 200, JSON.stringify(patched.body)); assert.equal(patched.body.scheduled_action.audience.view_id, contactsViewId);

  // An audience view that goes away skips the run with a reason.
  const gone = await views.saveView(manager, "", { name: "Short-lived", collection: "contacts", definition: {}, visibility: "private" });
  const lost = await sched.createScheduledAction(manager, outreach.id, { action_id: "todo", label: "Lost", input: { title: "x" }, when: { at: inMinutes(7) }, audience: { kind: "view", view_id: gone.id } });
  await views.deleteView(manager, gone.id);
  assert.equal(await sched.runDueScheduledActions(new Date(Date.parse(lost.next_run_at) + 1000)), 1);
  const skipped = (await sched.listScheduledActions(manager, outreach.id)).find(entry => entry.id === lost.id)!.last_run!;
  assert.equal(skipped.status, "skipped"); assert.match(skipped.reason, /audience/);
});

test("audience: on a view with rows the default is still the view's own rows", async () => {
  const manager = await ctxOf("manager");
  const item = await sched.createScheduledAction(manager, contactsViewId, { action_id: "todo", label: "Default audience", input: { title: "x" }, when: { at: inMinutes(90) } });
  assert.deepEqual(item.audience, { kind: "rows" });
  const stored = await views.crmViewStore().prepare("SELECT audience_json FROM crm_scheduled_actions WHERE organization_id=? AND id=?").get(org, item.id);
  assert.equal(String(stored!.audience_json), "", "today's behaviour is stored as it always was");
  await sched.deleteScheduledAction(manager, contactsViewId, item.id);
});
