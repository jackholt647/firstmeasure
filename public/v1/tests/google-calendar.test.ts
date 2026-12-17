// Google Calendar two-way sync (integrations/google-calendar.ts, docs/architecture/google-calendar-sync.md).
// Google is not called: accounts run on the sample calendar, which keeps Google's ids, `updated`, sync tokens and
// deleted events, and stands in for a person editing their calendar in Google.
import { seedNewOrganizationAppFlags } from "./helpers/config-library.js";
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}
function sessionClient() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => {
    const response = await (app.inject as any)({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method) ? { "x-platform-csrf": csrf } : {}) } });
    const session = readCookie(response.headers["set-cookie"], "fm_platform_session"), token = readCookie(response.headers["set-cookie"], "fm_platform_session_csrf");
    if (session || token) {
      cookie = [session || cookie.split("; ").find((p) => p.startsWith("fm_platform_session=")) || "", token || cookie.split("; ").find((p) => p.startsWith("fm_platform_session_csrf=")) || ""].filter(Boolean).join("; ");
      csrf = decodeURIComponent((token || "").split("=")[1] || csrf);
    }
    return response;
  };
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request, raw };
}
const FLAGS = { platform: { connections: true, google_calendar: true } };

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-gcal-test-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMEASURE_JOB_WORKERS: "0", PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_LEAD_AI_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"), PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook") });
  if (process.env.TEST_POSTGRES_URL) Object.assign(process.env, { FIRSTMATE_ENV: "test", FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: process.env.TEST_POSTGRES_URL, POSTGRES_AUTO_MIGRATE: "true", FIRSTMEASURE_ARTIFACT_STORAGE: "local" });
  delete process.env.CONNECTIONS_PUBLIC_ORIGIN;
  await seedNewOrganizationAppFlags(FLAGS);
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});
after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

async function register(client: ReturnType<typeof sessionClient>, flags: Record<string, boolean> = { "platform.connections": true, "platform.google_calendar": true }) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple", name: "Owner User",
    company: "Calendar Test Org", organization_id: `org_gcal_${suffix}`, global: { app_flags: FLAGS } });
  await enableExpandedPlatformFixture(data.organization.id, flags);
  return { orgId: String(data.organization.id), userId: String(data.user?.id || data.organization_user?.id || "") };
}
const base = (orgId: string) => `/v1/integrations/organizations/${encodeURIComponent(orgId)}/google-calendar`;
const hour = (h: number, day = 2) => new Date(Date.UTC(2027, 0, day, h, 0, 0)).toISOString();

test("Google Calendar routes refuse anonymous callers, other organizations and organizations with the switch off", async () => {
  const owner = sessionClient(), other = sessionClient(), anonymous = sessionClient(), off = sessionClient();
  const { orgId } = await register(owner);
  await register(other);
  for (const [method, url] of [["GET", base(orgId)], ["POST", base(orgId)], ["PATCH", base(orgId)], ["DELETE", base(orgId)], ["POST", `${base(orgId)}/sync`], ["POST", `${base(orgId)}/authorize`], ["GET", `${base(orgId)}/sample/events`]] as const) {
    const body = method === "GET" || method === "DELETE" ? undefined : {};
    assert.equal((await anonymous.raw(method, url, body)).statusCode, 401, `${method} ${url} anonymous`);
    assert.equal((await other.raw(method, url, body)).statusCode, 403, `${method} ${url} another organization`);
  }
  const { orgId: offOrg } = await register(off, { "platform.connections": true, "platform.google_calendar": false });
  const refused = await off.raw("GET", base(offOrg));
  assert.equal(refused.statusCode, 403);
  assert.match(refused.body, /google_calendar/);
  // Google sign-in needs the server's OAuth client and public origin.
  const unconfigured = await owner.raw("POST", base(orgId), { mode: "google" });
  assert.equal(unconfigured.statusCode, 409);
  assert.match(unconfigured.body, /not configured/);
  // The callback needs a live state; a made-up one is refused without touching any organization.
  const callback = await anonymous.raw("GET", "/v1/integrations/google-calendar/oauth/callback?state=gcal_aaaaaaaaaaaaaaaaaaaaaaaa&code=x");
  assert.equal(callback.statusCode, 200);
  assert.match(callback.body, /was not connected/);
});

test("the sample calendar syncs both ways: ours out, Google's edits and new events in, deletions handled per origin", async () => {
  const owner = sessionClient();
  const { orgId, userId } = await register(owner);
  const me = { kind: "organization_user", id: userId, name: "Owner User", role: "crew" };
  const projectId = "proj_gcal";
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Smith roof", customer_name: "Pat Smith", address: "12 Elm St", events: [] }, metadata: { kind: "platform_project" } });
  const events = `/v1/platform/organizations/${orgId}/projects/${projectId}/events`;
  await owner.request("POST", events, { event: { id: "ev_mine", type_id: "custom", title: "Tear-off", description: "Bring the big tarp", start_at: hour(14), end_at: hour(18), resource_refs: [me] } });
  await owner.request("POST", events, { event: { id: "ev_other", type_id: "custom", title: "Someone else's", start_at: hour(14, 3), end_at: hour(15, 3), resource_refs: [] } });

  const { account } = await owner.request("POST", base(orgId), { mode: "sample", events: "mine" });
  assert.equal(account.status, "active");
  let synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal(synced.account.lastError, "", synced.account.lastError);
  let google = (await owner.request("GET", `${base(orgId)}/sample/events`)).events as any[];
  assert.equal(google.length, 1, "only the event I am on goes out");
  const wrapped = google[0];
  assert.equal(wrapped.summary, "Tear-off");
  assert.equal(wrapped.location, "12 Elm St");
  assert.match(wrapped.description, /^Bring the big tarp\n\n──────── FirstMate ────────\n/);
  assert.match(wrapped.description, /Project: Smith roof/);
  assert.equal(wrapped.extendedProperties.private.fm_event, "ev_mine");
  assert.equal(wrapped.start.dateTime, hour(14));

  // A second sync changes nothing in Google.
  await owner.request("POST", `${base(orgId)}/sync`, {});
  const unchanged = (await owner.request("GET", `${base(orgId)}/sample/events`)).events[0];
  assert.equal(unchanged.etag, wrapped.etag, "nothing is rewritten when nothing changed");

  // Edited in Google: new time, title and notes come back through the event writer; our footer is left alone.
  await owner.request("PATCH", `${base(orgId)}/sample/events/${wrapped.id}`, { summary: "Tear-off (moved)", description: `Tarp and magnets\n\n${wrapped.description.slice(wrapped.description.indexOf("────"))}`, start: hour(15), end: hour(19) });
  synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal(synced.result.counts.in, 1);
  const project = await owner.request("GET", `/v1/platform/organizations/${orgId}/projects/${projectId}`);
  const mine = project.document.data.events.find((e: any) => e.id === "ev_mine");
  assert.equal(mine.title, "Tear-off (moved)");
  assert.equal(mine.description, "Tarp and magnets");
  assert.equal(mine.start_at, hour(15));
  assert.equal(mine.end_at, hour(19));
  assert.equal(mine.resource_refs[0].id, userId, "what Google cannot show is kept");

  // Changed here: goes out.
  await owner.request("POST", events, { event: { id: "ev_mine", title: "Tear-off, day 1" } });
  await owner.request("POST", `${base(orgId)}/sync`, {});
  google = (await owner.request("GET", `${base(orgId)}/sample/events`)).events;
  assert.equal(google.find((e: any) => e.id === wrapped.id).summary, "Tear-off, day 1");

  // Made in Google: becomes a calendar event assigned to me, and is wrapped in turn.
  const added = (await owner.request("POST", `${base(orgId)}/sample/events`, { summary: "Dentist", start: hour(9, 4), end: hour(10, 4) })).event;
  synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal(synced.account.lastError, "");
  const storage = await import("../platform/storage.js");
  const calendar = (await storage.listDocuments(orgId, "calendar_events")) as any[];
  const dentist = calendar.find((d) => d.data.title === "Dentist");
  assert.ok(dentist, "the Google event is on the schedule");
  assert.equal(dentist.data.resource_refs[0].id, userId);
  assert.equal(dentist.data.start_at, hour(9, 4));
  google = (await owner.request("GET", `${base(orgId)}/sample/events`)).events;
  assert.match(google.find((e: any) => e.id === added.id).description, /FirstMate/, "it carries our details now");

  // Deleted in Google: one made there is cancelled here; one of ours only leaves that calendar.
  await owner.request("DELETE", `${base(orgId)}/sample/events/${added.id}`);
  await owner.request("DELETE", `${base(orgId)}/sample/events/${wrapped.id}`);
  await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal(((await storage.readDocument(orgId, "calendar_events", dentist.id)) as any).data.status, "cancelled");
  const after = await owner.request("GET", `/v1/platform/organizations/${orgId}/projects/${projectId}`);
  assert.equal(after.document.data.events.find((e: any) => e.id === "ev_mine").status, "scheduled", "the job stays on the schedule");
  await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal((await owner.request("GET", `${base(orgId)}/sample/events`)).events.length, 0, "and is not put back");

  // Disconnect forgets the account.
  await owner.request("DELETE", base(orgId));
  assert.equal((await owner.request("GET", base(orgId))).account, null);
});

test("a locked event's new time in Google is undone, not saved", async () => {
  const owner = sessionClient();
  const { orgId, userId } = await register(owner);
  const projectId = "proj_locked";
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Locked job", events: [] }, metadata: { kind: "platform_project" } });
  await owner.request("POST", `/v1/platform/organizations/${orgId}/projects/${projectId}/events`, { event: { id: "ev_locked", type_id: "custom", title: "Install", start_at: hour(14), end_at: hour(18), locked: true, resource_refs: [{ kind: "organization_user", id: userId, name: "Owner User", role: "crew" }] } });
  await owner.request("POST", base(orgId), { mode: "sample" });
  await owner.request("POST", `${base(orgId)}/sync`, {});
  const [wrapped] = (await owner.request("GET", `${base(orgId)}/sample/events`)).events;
  await owner.request("PATCH", `${base(orgId)}/sample/events/${wrapped.id}`, { start: hour(8), end: hour(12) });
  const synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.match(JSON.stringify(synced.account.notices), /locked/);
  const project = await owner.request("GET", `/v1/platform/organizations/${orgId}/projects/${projectId}`);
  assert.equal(project.document.data.events[0].start_at, hour(14), "the schedule keeps its time");
  const [back] = (await owner.request("GET", `${base(orgId)}/sample/events`)).events;
  assert.equal(back.start.dateTime, hour(14), "and Google is put back");
});

test("mapping: all-day events use the organization's local days and the footer is never read as notes", async () => {
  const m = await import("../integrations/google-calendar.js");
  const our = { source: "project" as const, projectId: "p1", eventId: "e1", project: { title: "Job" }, event: { id: "e1", title: "Delivery", all_day: true, start_at: "2027-01-05T05:00:00.000Z", end_at: "2027-01-06T05:00:00.000Z" } };
  const payload = m.googlePayload({ id: "acct" }, our, { origin: "https://dev.example", timezone: "America/New_York" });
  assert.deepEqual(payload.start, { date: "2027-01-05" });
  assert.deepEqual(payload.end, { date: "2027-01-06" });
  assert.match(String(payload.description), /Open in FirstMate: https:\/\/dev.example\/portal\/\?project=p1/);
  const fields = m.editableFields(payload);
  assert.equal(fields.notes, "");
  assert.equal(fields.allDay, true);
  assert.deepEqual(m.ourChangesFrom(payload, "America/New_York", our.event), {}, "our own payload is no change");
  const moved = m.ourChangesFrom({ ...payload, start: { date: "2027-01-07" }, end: { date: "2027-01-09" } }, "America/New_York", our.event);
  assert.equal(moved.start_at, "2027-01-07T05:00:00.000Z");
  assert.equal(moved.end_at, "2027-01-09T05:00:00.000Z");
  assert.equal(moved.duration_minutes, 2 * 24 * 60);
  assert.match(m.googleEventId("acct", "project:p1:e1"), /^[a-v0-9]{5,1024}$/, "a valid Google event id");
});

test("what to share: action events go out by their schedule layer, marketing is off until switched on, a change applies on the next sync", async () => {
  const owner = sessionClient();
  const { orgId, userId } = await register(owner);
  const { saveCalendarEventDocument } = await import("../platform/api.js");
  const action = async (id: string, layer: string, by: string, day: number) => saveCalendarEventDocument(orgId, id, { data: { id, title: id, kind: "scheduled_action", schedule_layer: layer, status: "scheduled", start_at: hour(15, day), end_at: hour(16, day), created_by_user_id: by, action_ref: { id: `sact_${id}`, action: "todo", paused: false } }, metadata: { kind: "calendar_event" } }, true);
  await action("sales_mine", "sales", userId, 4);
  await action("sales_theirs", "sales", "someone_else", 5);
  await action("marketing_mine", "marketing", userId, 6);

  const state = await owner.request("GET", base(orgId));
  const defaults = Object.fromEntries(state.layers.map((layer: any) => [layer.id, layer.shared_by_default]));
  assert.deepEqual(defaults, { sales: true, marketing: false }, "sales follows the connection's choice; marketing is off by default");

  const { account } = await owner.request("POST", base(orgId), { mode: "sample", events: "mine" });
  assert.deepEqual(account.layers, {});
  await owner.request("POST", `${base(orgId)}/sync`, {});
  const titles = async () => ((await owner.request("GET", `${base(orgId)}/sample/events`)).events as any[]).map((event) => event.summary).sort();
  assert.deepEqual(await titles(), ["sales_mine"], "my own sales action goes out; someone else's and marketing do not");

  const changed = await owner.request("PATCH", base(orgId), { layers: { marketing: true, sales: false } });
  assert.deepEqual(changed.account.layers, { marketing: true, sales: false });
  await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.deepEqual(await titles(), ["marketing_mine"], "the next sync takes the sales action off and puts marketing on");
  await owner.request("PATCH", base(orgId), { layers: { sales: true } });
  const back = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.deepEqual(await titles(), ["marketing_mine", "sales_mine"], `switched back on, the sales action returns: ${JSON.stringify(back.account.notices)}`);

  await assert.rejects(owner.request("PATCH", base(orgId), { layers: { nonsense: true } }), /schedule layer|400/);
});

test("calendars: one Google calendar per event type and per layer, events move with their type, a type turned off leaves Google, an old single calendar becomes Other events", async () => {
  const owner = sessionClient();
  const { orgId, userId } = await register(owner);
  const me = { kind: "organization_user", id: userId, name: "Owner User", role: "crew" };
  const projectId = "proj_types";
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Typed job", events: [] }, metadata: { kind: "platform_project" } });
  const events = `/v1/platform/organizations/${orgId}/projects/${projectId}/events`;
  await owner.request("POST", events, { event: { id: "ev_delivery", type_id: "material_delivery", event_type_default_id: "material_delivery", title: "Shingles", start_at: hour(9), end_at: hour(10), resource_refs: [me] } });
  await owner.request("POST", events, { event: { id: "ev_custom", type_id: "custom", title: "Walkthrough", start_at: hour(11), end_at: hour(12), resource_refs: [me] } });

  const state = await owner.request("GET", base(orgId));
  const ids = state.groups.map((g: any) => g.id);
  for (const id of ["type:project_work", "type:sales_appointment", "type:material_delivery", "layer:sales", "layer:marketing", "other"]) assert.ok(ids.includes(id), `${id} is offered`);
  assert.equal(state.groups.find((g: any) => g.id === "type:material_delivery").title, "Material Delivery");

  await owner.request("POST", base(orgId), { mode: "sample", events: "mine" });
  let synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal(synced.account.lastError, "");
  const calendars = new Map<string, any>(synced.account.calendars.map((c: any) => [c.group, c]));
  assert.ok(calendars.has("type:material_delivery") && calendars.has("type:project_work") && calendars.has("other"), "a calendar for every shared group");
  assert.ok(!calendars.has("layer:marketing"), "marketing is off by default, so no calendar");
  assert.equal(calendars.get("type:material_delivery").name, "Calendar Test Org · Material Delivery");
  let sample = await owner.request("GET", `${base(orgId)}/sample/events`);
  const on = (title: string) => sample.events.find((e: any) => e.summary === title)?.calendarId;
  assert.equal(on("Shingles"), calendars.get("type:material_delivery").id);
  assert.equal(on("Walkthrough"), calendars.get("other").id, "an event of no known type goes to Other events");

  // Made in Google in a type's calendar: the new event has that type.
  await owner.request("POST", `${base(orgId)}/sample/events`, { summary: "Pallet drop", start: hour(13, 5), end: hour(14, 5), calendarId: calendars.get("type:material_delivery").id });
  await owner.request("POST", `${base(orgId)}/sync`, {});
  const storage = await import("../platform/storage.js");
  const made = ((await storage.listDocuments(orgId, "calendar_events")) as any[]).find(d => d.data.title === "Pallet drop");
  assert.equal(made?.data.type_id, "material_delivery");

  // The type changes here: the event moves to the other calendar.
  await owner.request("POST", events, { event: { id: "ev_custom", type_id: "project_work", event_type_default_id: "project_work", event_type_id: "project_work" } });
  await owner.request("POST", `${base(orgId)}/sync`, {});
  sample = await owner.request("GET", `${base(orgId)}/sample/events`);
  assert.deepEqual(sample.events.filter((e: any) => e.summary === "Walkthrough").map((e: any) => e.calendarId), [calendars.get("type:project_work").id], "only in its new calendar");

  // Material Delivery turned off: its calendar and events leave Google; the schedule keeps them.
  await owner.request("PATCH", base(orgId), { groups: { "type:material_delivery": false } });
  synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.ok(!synced.account.calendars.some((c: any) => c.group === "type:material_delivery"));
  sample = await owner.request("GET", `${base(orgId)}/sample/events`);
  assert.ok(!sample.events.some((e: any) => e.summary === "Shingles" || e.summary === "Pallet drop"));
  const project = await owner.request("GET", `/v1/platform/organizations/${orgId}/projects/${projectId}`);
  assert.equal(project.document.data.events.find((e: any) => e.id === "ev_delivery").status, "scheduled");
});

test("an account from before calendars were split per type keeps its calendar as Other events and moves typed events out", async () => {
  const owner = sessionClient();
  const { orgId, userId } = await register(owner);
  const projectId = "proj_legacy";
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Old job", events: [] }, metadata: { kind: "platform_project" } });
  await owner.request("POST", `/v1/platform/organizations/${orgId}/projects/${projectId}/events`, { event: { id: "ev_old", type_id: "material_delivery", event_type_default_id: "material_delivery", title: "Old delivery", start_at: hour(9), end_at: hour(10), resource_refs: [{ kind: "organization_user", id: userId, name: "Owner User", role: "crew" }] } });
  const { account } = await owner.request("POST", base(orgId), { mode: "sample" });
  // Make it look like a connection from before: one calendar, no per-group calendars, links naming no calendar.
  await owner.request("POST", `${base(orgId)}/sync`, {});
  const integrations = await import("../integrations/storage.js");
  const stored = await integrations.read(orgId, "google-calendar", account.id) as any;
  const legacy = stored.calendars["type:material_delivery"].id;
  const { id: _id, revision, ...rest } = stored;
  await integrations.save(orgId, "google-calendar", account.id, { ...rest, calendarId: legacy, calendarName: "Old (FirstMate)", calendars: {}, syncTokens: {} }, Number(revision));
  const synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal(synced.account.lastError, "");
  const other = synced.account.calendars.find((c: any) => c.group === "other");
  assert.equal(other.id, legacy, "the old calendar is Other events now");
  assert.equal(other.name, "Calendar Test Org · Other events", "and is renamed");
  const sample = await owner.request("GET", `${base(orgId)}/sample/events`);
  const delivery = synced.account.calendars.find((c: any) => c.group === "type:material_delivery").id;
  assert.deepEqual(sample.events.filter((e: any) => e.summary === "Old delivery").map((e: any) => e.calendarId), [delivery]);
});
