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

test("what to share: action events go out by their schedule layer into its calendar, and a layer taken out of Google leaves it", async () => {
  const owner = sessionClient();
  const { orgId, userId } = await register(owner);
  const { saveCalendarEventDocument } = await import("../platform/api.js");
  const action = async (id: string, layer: string, by: string, day: number) => saveCalendarEventDocument(orgId, id, { data: { id, title: id, kind: "scheduled_action", schedule_layer: layer, status: "scheduled", start_at: hour(15, day), end_at: hour(16, day), created_by_user_id: by, action_ref: { id: `sact_${id}`, action: "todo", paused: false } }, metadata: { kind: "calendar_event" } }, true);
  await action("sales_mine", "sales", userId, 4);
  await action("sales_theirs", "sales", "someone_else", 5);
  await action("marketing_mine", "marketing", userId, 6);

  const state = await owner.request("GET", base(orgId));
  assert.deepEqual(state.layout.calendars.map((c: any) => c.name), ["Sales", "Operations", "Marketing"], "three calendars by default");
  assert.equal(state.layout.assign["layer:sales"], "sales");
  assert.equal(state.layout.assign["layer:marketing"], "marketing");

  await owner.request("POST", base(orgId), { mode: "sample", events: "mine" });
  let synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  const titles = async () => ((await owner.request("GET", `${base(orgId)}/sample/events`)).events as any[]).map((event) => event.summary).sort();
  assert.deepEqual(await titles(), ["marketing_mine", "sales_mine"], "my own actions go out; someone else's do not");
  const calendarOf = async (title: string) => { const s = await owner.request("GET", `${base(orgId)}/sample/events`); const e = s.events.find((x: any) => x.summary === title); return s.calendars.find((c: any) => c.id === e.calendarId)?.name; };
  assert.equal(await calendarOf("marketing_mine"), "Calendar Test Org · Marketing");

  // Old clients still switch a layer on and off.
  await owner.request("PATCH", base(orgId), { layers: { marketing: false } });
  synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.deepEqual(await titles(), ["sales_mine"]);
  assert.ok(!synced.account.google.some((c: any) => c.calendar === "marketing"), "an emptied calendar leaves Google");
  await owner.request("PATCH", base(orgId), { layers: { marketing: true } });
  await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.deepEqual(await titles(), ["marketing_mine", "sales_mine"]);
  await assert.rejects(owner.request("PATCH", base(orgId), { layers: { nonsense: true } }), /calendar|400/);
});

test("calendars: Sales, Operations and Marketing by default; kinds move between calendars, new calendars and renames reach Google, events made in Google take the calendar's first type", async () => {
  const owner = sessionClient();
  const { orgId, userId } = await register(owner);
  const me = { kind: "organization_user", id: userId, name: "Owner User", role: "crew" };
  const projectId = "proj_types";
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Typed job", events: [] }, metadata: { kind: "platform_project" } });
  const events = `/v1/platform/organizations/${orgId}/projects/${projectId}/events`;
  await owner.request("POST", events, { event: { id: "ev_delivery", type_id: "material_delivery", event_type_default_id: "material_delivery", title: "Shingles", start_at: hour(9), end_at: hour(10), resource_refs: [me] } });
  await owner.request("POST", events, { event: { id: "ev_sale", type_id: "sales_appointment", event_type_default_id: "sales_appointment", title: "Estimate", start_at: hour(11), end_at: hour(12), resource_refs: [me] } });
  await owner.request("POST", events, { event: { id: "ev_custom", type_id: "custom", title: "Walkthrough", start_at: hour(13), end_at: hour(14), resource_refs: [me] } });

  const state = await owner.request("GET", base(orgId));
  for (const id of ["type:project_work", "type:sales_appointment", "type:material_delivery", "layer:sales", "layer:marketing", "other"]) assert.ok(state.groups.some((g: any) => g.id === id), `${id} is offered`);
  assert.equal(state.layout.assign["type:sales_appointment"], "sales");
  assert.equal(state.layout.assign["type:sales_follow_up"], "sales");
  assert.equal(state.layout.assign["type:material_delivery"], "operations");
  assert.equal(state.layout.assign["other"], "operations");

  await owner.request("POST", base(orgId), { mode: "sample", events: "mine" });
  let synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal(synced.account.lastError, "");
  const google = () => new Map<string, any>(synced.account.google.map((c: any) => [c.calendar, c]));
  assert.deepEqual([...google().keys()].sort(), ["marketing", "operations", "sales"], "each calendar with a kind of event in it is made in Google");
  assert.equal(google().get("sales").name, "Calendar Test Org · Sales");
  let sample = await owner.request("GET", `${base(orgId)}/sample/events`);
  const on = (title: string) => sample.events.filter((e: any) => e.summary === title).map((e: any) => e.calendarId);
  assert.deepEqual(on("Estimate"), [google().get("sales").id]);
  assert.deepEqual(on("Shingles"), [google().get("operations").id]);
  assert.deepEqual(on("Walkthrough"), [google().get("operations").id]);

  // Made in Google in Sales: it takes that calendar's first type.
  await owner.request("POST", `${base(orgId)}/sample/events`, { summary: "Walk the lot", start: hour(13, 5), end: hour(14, 5), calendarId: google().get("sales").id });
  await owner.request("POST", `${base(orgId)}/sync`, {});
  const storage = await import("../platform/storage.js");
  const made = ((await storage.listDocuments(orgId, "calendar_events")) as any[]).find(d => d.data.title === "Walk the lot");
  assert.equal(made?.data.type_id, "sales_appointment");

  // A calendar of my own for deliveries, Operations renamed, Other events out of Google.
  const layout = { calendars: [...state.layout.calendars.map((c: any) => c.id === "operations" ? { ...c, name: "Production" } : c), { id: "deliveries", name: "Deliveries", color: "#f97316" }], assign: { "type:material_delivery": "deliveries", other: "" } };
  await owner.request("PATCH", base(orgId), { layout });
  synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal(google().get("operations").name, "Calendar Test Org · Production", "renamed in Google");
  sample = await owner.request("GET", `${base(orgId)}/sample/events`);
  assert.deepEqual(on("Shingles"), [google().get("deliveries").id], "moved to its new calendar, and only there");
  assert.deepEqual(on("Walkthrough"), [], "out of Google");
  const project = await owner.request("GET", `/v1/platform/organizations/${orgId}/projects/${projectId}`);
  assert.equal(project.document.data.events.find((e: any) => e.id === "ev_custom").status, "scheduled", "the schedule keeps it");

  // Removing a calendar takes what was in it out of Google.
  await owner.request("PATCH", base(orgId), { layout: { calendars: layout.calendars.filter(c => c.id !== "deliveries"), assign: {} } });
  synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.ok(!google().has("deliveries"));
  sample = await owner.request("GET", `${base(orgId)}/sample/events`);
  assert.deepEqual(on("Shingles"), []);
  await assert.rejects(owner.request("PATCH", base(orgId), { layout: { calendars: [], assign: { "type:project_work": "nowhere" } } }), /no calendar|400/);
});

test("a connection from before calendars were grouped: its single calendar becomes Operations and per-type calendars leave Google", async () => {
  const owner = sessionClient();
  const { orgId, userId } = await register(owner);
  const projectId = "proj_legacy";
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Old job", events: [] }, metadata: { kind: "platform_project" } });
  await owner.request("POST", `/v1/platform/organizations/${orgId}/projects/${projectId}/events`, { event: { id: "ev_old", type_id: "material_delivery", event_type_default_id: "material_delivery", title: "Old delivery", start_at: hour(9), end_at: hour(10), resource_refs: [{ kind: "organization_user", id: userId, name: "Owner User", role: "crew" }] } });
  const { account } = await owner.request("POST", base(orgId), { mode: "sample" });
  await owner.request("POST", `${base(orgId)}/sync`, {});
  const integrations = await import("../integrations/storage.js");
  const stored = await integrations.read(orgId, "google-calendar", account.id) as any;
  const legacy = stored.calendars.operations.id;
  const { id: _id, revision, ...rest } = stored;
  await integrations.save(orgId, "google-calendar", account.id, { ...rest, calendarId: legacy, calendarName: "Old (FirstMate)", calendars: { "type:project_work": { id: "sample_gone_1", name: "x" } }, syncTokens: {}, groups: { "type:project_work": true } }, Number(revision));
  const synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal(synced.account.lastError, "");
  const operations = synced.account.google.find((c: any) => c.calendar === "operations");
  assert.equal(operations.id, legacy, "the old calendar is Operations now");
  assert.equal(operations.name, "Calendar Test Org · Operations", "and is renamed");
  assert.ok(!synced.account.google.some((c: any) => c.calendar.startsWith("type:")), "per-type calendars are gone");
  const sample = await owner.request("GET", `${base(orgId)}/sample/events`);
  assert.deepEqual(sample.events.filter((e: any) => e.summary === "Old delivery").map((e: any) => e.calendarId), [legacy]);
});

test("nothing of mine: the sync says how many events every event I can see would send", async () => {
  const owner = sessionClient();
  const { orgId } = await register(owner);
  const projectId = "proj_others";
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Their job", events: [] }, metadata: { kind: "platform_project" } });
  await owner.request("POST", `/v1/platform/organizations/${orgId}/projects/${projectId}/events`, { event: { id: "ev_theirs", type_id: "project_work", title: "Theirs", start_at: hour(9), end_at: hour(10), resource_refs: [] } });
  await owner.request("POST", base(orgId), { mode: "sample", events: "mine" });
  const synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal(synced.account.counts.linked, 0);
  assert.equal(synced.account.counts.elsewhere, 1);
});

test("whoever runs the schedule sends every event until they choose otherwise, unassigned ones included", async () => {
  const owner = sessionClient();
  const { orgId } = await register(owner);
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/proj_all`, { data: { id: "proj_all", title: "Job", events: [] }, metadata: { kind: "platform_project" } });
  await owner.request("POST", `/v1/platform/organizations/${orgId}/projects/proj_all/events`, { event: { id: "ev_nobody", type_id: "project_work", title: "Unassigned", start_at: hour(9), end_at: hour(10), resource_refs: [] } });
  const { account } = await owner.request("POST", base(orgId), { mode: "sample" });
  assert.equal(account.events, "all");
  let synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal(synced.account.counts.linked, 1);
  // A connection that never recorded a choice takes the default on its next sync; a choice made is kept.
  const { read, save } = await import("../integrations/storage.js");
  const { id, revision, eventsBy: _by, ...old } = (await read(orgId, "google-calendar", account.id))!;
  await save(orgId, "google-calendar", String(id), { ...old, events: "mine" }, Number(revision));
  synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.deepEqual([synced.account.events, synced.account.counts.linked], ["all", 1]);
  await owner.request("PATCH", base(orgId), { events: "mine" });
  synced = await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.deepEqual([synced.account.events, synced.account.counts.linked], ["mine", 0]);
});

test("events carry their calendar's color in Google, and a column's new color reaches events already there", async () => {
  const { googleColorId } = await import("../integrations/google-calendar.js");
  const offered = ["#2563eb", "#16a34a", "#db2777", "#f97316", "#7c3aed", "#0891b2", "#ca8a04", "#64748b"];
  assert.equal(new Set(offered.map(googleColorId)).size, offered.length, "no two offered colors look the same in Google");
  assert.equal(googleColorId("#d40101"), "11", "any other color takes the nearest");
  const owner = sessionClient();
  const { orgId } = await register(owner);
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/proj_color`, { data: { id: "proj_color", title: "Job", events: [] }, metadata: { kind: "platform_project" } });
  for (const [id, type] of [["ev_sale", "sales_appointment"], ["ev_work", "project_work"]])
    await owner.request("POST", `/v1/platform/organizations/${orgId}/projects/proj_color/events`, { event: { id, type_id: type, title: id, start_at: hour(9), end_at: hour(10), resource_refs: [] } });
  await owner.request("POST", base(orgId), { mode: "sample" });
  const sync = () => owner.request("POST", `${base(orgId)}/sync`, {});
  const colors = async () => Object.fromEntries(((await owner.request("GET", `${base(orgId)}/sample/events`)).events as any[]).map(e => [e.summary, e.colorId]));
  await sync();
  assert.deepEqual(await colors(), { ev_sale: "9", ev_work: "10" });
  const state = await owner.request("GET", base(orgId));
  await owner.request("PATCH", base(orgId), { layout: { calendars: state.layout.calendars.map((c: any) => c.id === "sales" ? { ...c, color: "#f97316" } : c), assign: state.layout.assign } });
  await sync();
  assert.deepEqual(await colors(), { ev_sale: "6", ev_work: "10" });
  const out = (await sync()).account.counts.out;
  assert.equal((await sync()).account.counts.out, out, "nothing is written again once the colors match");
});

test("how far back: 30 days by default, widened or forever, and a full resync reads Google again", async () => {
  const owner = sessionClient();
  const { orgId, userId } = await register(owner);
  const projectId = "proj_history";
  const daysAgo = (d: number, h: number) => new Date(Date.now() - d * 86_400_000 + h * 3_600_000).toISOString();
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "History job", events: [] }, metadata: { kind: "platform_project" } });
  const me = [{ kind: "organization_user", id: userId, name: "Owner User", role: "crew" }];
  for (const [id, days] of [["ev_recent", 20], ["ev_older", 60], ["ev_ancient", 4000]] as const)
    await owner.request("POST", `/v1/platform/organizations/${orgId}/projects/${projectId}/events`, { event: { id, type_id: "material_delivery", event_type_default_id: "material_delivery", title: id, start_at: daysAgo(days, 0), end_at: daysAgo(days, 1), resource_refs: me } });
  const { account } = await owner.request("POST", base(orgId), { mode: "sample" });
  assert.equal(account.pastDays, 30);
  const titles = async () => (await owner.request("GET", `${base(orgId)}/sample/events`)).events.map((e: any) => e.summary).sort();
  await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.deepEqual(await titles(), ["ev_recent"]);
  const widened = await owner.request("PATCH", base(orgId), { pastDays: 90 });
  assert.equal(widened.account.pastDays, 90);
  await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.deepEqual(await titles(), ["ev_older", "ev_recent"], "a wider window sends older events on the next sync");
  await owner.request("PATCH", base(orgId), { pastDays: "all" });
  const full = await owner.request("POST", `${base(orgId)}/sync`, { full: true });
  assert.equal(full.account.lastError, "");
  assert.equal(full.account.pastDays, "all");
  assert.deepEqual(await titles(), ["ev_ancient", "ev_older", "ev_recent"]);
  await assert.rejects(owner.request("PATCH", base(orgId), { pastDays: -1 }));
  await assert.rejects(owner.request("PATCH", base(orgId), { pastDays: "forever" }));
});
