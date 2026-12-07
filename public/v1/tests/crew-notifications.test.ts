/**
 * Crew notifications (workforce/crew_notifications.ts): the people doing the work hear about their own work —
 * put on a visit, moved, taken off; a shift approved or sent back; still on the clock — once each, with push asked
 * for and their own preference key.
 */
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

type Json = Record<string, any>;
let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}
function client() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => {
    const response = await app.inject({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && method !== "GET" ? { "x-platform-csrf": csrf } : {}) } });
    const session = readCookie(response.headers["set-cookie"], "fm_platform_session"), csrfCookie = readCookie(response.headers["set-cookie"], "fm_platform_session_csrf");
    if (session || csrfCookie) {
      cookie = [session || cookie.split("; ").find((p) => p.startsWith("fm_platform_session=")) || "", csrfCookie || cookie.split("; ").find((p) => p.startsWith("fm_platform_session_csrf=")) || ""].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    let data: any = null; try { data = response.body ? JSON.parse(response.body) : null; } catch { data = null; }
    return { statusCode: response.statusCode, body: response.body, data };
  };
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.data;
  };
  return { raw, request };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-crew-notifications-test-"));
  Object.assign(process.env, {
    NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook")
  });
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  const [{ closeWorkforceDatabase }, { closeWorkDatabase }, { closePayrollDatabase }] = await Promise.all([
    import("../workforce/storage.js"), import("../work/storage.js"), import("../payroll/storage.js")
  ]);
  await closeWorkforceDatabase(); await closeWorkDatabase(); await closePayrollDatabase();
  try { await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (error: any) { if (!["EBUSY", "EPERM"].includes(error?.code)) throw error; }
});

test("crew members hear about their own visits, shifts and a long day on the clock, once each", async () => {
  const owner = client();
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await owner.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `crew-notify-owner-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Notify Owner", company: "Crew Notify Org", organization_id: `org_notify_${suffix}`
  });
  const orgId = String(registered.organization.id), ownerId = String(registered.user.id);
  await enableExpandedPlatformFixture(orgId, { "platform.scheduling": true, "apps.crew": true, "crew.time_clock": true, "apps.notifications": true });
  const created = await owner.request("POST", `/v1/platform/organizations/${orgId}/users`, { data: { email: `crew-notify-${suffix}@example.test`, password: "crew member password", name: "Riley Roofer", status: "active", role: "viewer", send_invite: false } });
  const memberId = String(created.document.id);
  const other = await owner.request("POST", `/v1/platform/organizations/${orgId}/users`, { data: { email: `crew-notify-2-${suffix}@example.test`, password: "crew member password", name: "Sam Shingle", status: "active", role: "viewer", send_invite: false } });
  const otherId = String(other.document.id);
  for (const id of [memberId, otherId]) await owner.request("PATCH", `/v1/workforce/organizations/${orgId}/users/${id}/profile`, { access_role_ids: ["crew_member"] });

  const { listDocuments } = await import("../platform/storage.js");
  const notes = async (userId: string) => (await listDocuments(orgId, "notifications")).map((doc: Json) => doc.data as Json)
    .filter((note) => (note.target_user_ids || []).includes(userId) && String(note.kind || "").startsWith("crew_"))
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));

  // ---- the schedule ----
  const project = `project_notify_${suffix}`;
  const { upsertProjectWithContacts } = await import("./helpers/project-contacts.js");
  await upsertProjectWithContacts(orgId, { id: project, data: { id: project, title: "Haddad — Roof repair", branch_id: "default", address: "5066 Bluemeadow Ln, Cincinnati, OH 45227", contacts: [{ id: `contact_${project}`, name: "Mona Haddad", primary: true }] } });
  const events = `/v1/platform/organizations/${orgId}/projects/${project}/events`;
  // An internal labor-list name on the visit, which the person must never see; an arrival window from 8 to 10.
  const visit = (start: string, people: string[], extra: Json = {}) => ({ event: { id: "evt_notify_1", title: "Roofing Labor — Haddad", kind: "project_work", event_type_default_id: "project_work", start_at: start, end_at: start.replace("T13", "T21"), arrival_window_start_at: start, arrival_window_end_at: start.replace("T13", "T15"), resource_refs: people.map((id) => ({ kind: "organization_user", id, name: id, role: "crew" })), ...extra } });
  const { visitWhen, placeOfForTests } = await import("../workforce/crew_notifications.js");
  const place = await placeOfForTests(orgId);
  const job = "Roof repair · Mona Haddad, 5066 Bluemeadow Ln";
  let saved = await owner.request("POST", events, visit("2026-12-08T13:00:00.000Z", [memberId]));
  let mine = await notes(memberId);
  assert.deepEqual(mine.map((note) => [note.title, note.body, note.preference_key, note.category, note.push]), [["New job scheduled", `${job} · ${visitWhen(place, saved.event)}`, "crew.schedule", "scheduling", true]]);
  assert.match(String(mine[0]!.body), /^Roof repair · Mona Haddad, 5066 Bluemeadow Ln · \w{3}, Dec \d+, \d+(:\d+)?(–\d+(:\d+)?)? ?[AP]M.* arrival$/);
  for (const hidden of ["Roofing Labor", "Haddad —", "Haddad roof"]) assert.ok(!String(mine[0]!.title + mine[0]!.body).includes(hidden), `no ${hidden}`);
  assert.equal(String(mine[0]!.body).split("Haddad").length - 1, 1, "the customer once");
  assert.deepEqual(mine[0]!.frontend_action, { kind: "open_project", project_id: project, project_tab: "crew_overview" }, "a tap opens the job as the crew app does");
  assert.deepEqual(await notes(ownerId), [], "the office that made the change is not told");

  // Moved: the member hears once; the other person added now hears they are on it.
  saved = await owner.request("POST", events, { ...visit("2026-12-09T13:00:00.000Z", [memberId, otherId]), expected_event_revision: saved.event.revision });
  mine = await notes(memberId);
  assert.deepEqual(mine.map((note) => note.title), ["New job scheduled", "Job rescheduled"]);
  assert.equal(mine[1]!.body, `${job} · Now ${visitWhen(place, saved.event)}`);
  assert.deepEqual(mine[1]!.frontend_action, { kind: "open_project", project_id: project, project_tab: "crew_overview" });
  assert.deepEqual((await notes(otherId)).map((note) => note.title), ["New job scheduled"]);

  // Taken off.
  const before = saved.event;
  await owner.request("POST", events, { ...visit("2026-12-09T13:00:00.000Z", [otherId]), expected_event_revision: saved.event.revision });
  mine = await notes(memberId);
  assert.deepEqual(mine.map((note) => note.title), ["New job scheduled", "Job rescheduled", "Job taken off your schedule"]);
  assert.equal(mine[2]!.body, `${job} · Was ${visitWhen(place, before)}`);
  assert.deepEqual(mine[2]!.frontend_action, { kind: "open_portal_tab", tab: "crew_schedule" }, "a job they are off opens their schedule");
  assert.equal((await notes(otherId)).length, 1, "nothing changed for the person still on it");

  // ---- a shift approved and one sent back ----
  const clock = await import("../workforce/crew_storage.js");
  const timesheets = await import("../payroll/timesheets.js");
  await clock.performCrewTimeClockAction(orgId, memberId, "clock_in");
  const out = await clock.performCrewTimeClockAction(orgId, memberId, "clock_out");
  const shiftId = String((out as Json).shift.id);
  // A shift needs worked time to be approved: move its start back an hour.
  const { getWorkforceDatabase } = await import("../workforce/storage.js");
  await getWorkforceDatabase().prepare("UPDATE crew_time_shifts SET clocked_in_at=? WHERE id=?").run(new Date(Date.now() - 3600_000).toISOString(), shiftId);
  const approved = await timesheets.approvePayrollTimesheet(orgId, shiftId, {}, ownerId);
  await timesheets.approvePayrollTimesheet(orgId, shiftId, {}, ownerId);                       // approving again tells nobody again
  await timesheets.rejectPayrollTimesheet(orgId, shiftId, { expected_revision: Number(approved.revision), manager_note: "Lunch was an hour, not 30 minutes." }, ownerId);
  const shiftNotes = (await notes(memberId)).filter((note) => note.preference_key === "crew.timesheet");
  const { dayText, rangeText } = await import("../workforce/crew_notifications.js");
  const which = `${dayText(place, String(approved.clocked_in_at))} · ${rangeText(place, String(approved.clocked_in_at), String(approved.clocked_out_at))}`;
  assert.deepEqual(shiftNotes.map((note) => [note.title, note.body]), [
    ["Shift approved", which],
    ["Shift sent back", `${which} · Note: Lunch was an hour, not 30 minutes.`]
  ]);
  assert.match(which, /^\w{3}, \w{3} \d+ · \d+(:\d+)? ?([AP]M)?–\d+(:\d+)? [AP]M$/);
  assert.deepEqual(shiftNotes[0]!.frontend_action, { kind: "open_portal_tab", tab: "crew_timesheets" });

  // ---- still clocked in long after a day's work (docs/architecture/time-clock-edge-cases.md has the rest) ----
  const { remindLongShifts } = await import("../workforce/crew_notifications.js");
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  // Hours only here: no automatic clock-out and no schedule rule, so the far-future sweeps below only remind.
  await saveCapabilityValues(orgId, { "crew.clock_reminder_hours": 10, "crew.auto_clock_out_hours": 0, "crew.clock_reminder_after_schedule_minutes": 0 });
  await clock.performCrewTimeClockAction(orgId, otherId, "clock_in");
  assert.equal((await notes(otherId)).filter((note) => note.preference_key === "crew.clock_reminder").length, 0);
  await remindLongShifts(Date.now() + 9 * 3600_000);
  assert.equal((await notes(otherId)).filter((note) => note.preference_key === "crew.clock_reminder").length, 0, "not before the organization's hours");
  await remindLongShifts(Date.now() + 11 * 3600_000);
  await remindLongShifts(Date.now() + 12 * 3600_000);
  const reminders = (await notes(otherId)).filter((note) => note.preference_key === "crew.clock_reminder");
  assert.deepEqual(reminders.map((note) => note.title), ["Did you forget to clock out?"], "one reminder per shift");
  assert.match(String(reminders[0]!.body), /^You have been on the clock since \d+:\d+ [AP]M\. Tap to clock out, or say when you stopped\.$/);
  // An organization can change the hours or turn it off.
  await saveCapabilityValues(orgId, { "crew.clock_reminder_hours": 0 });
  await clock.performCrewTimeClockAction(orgId, otherId, "clock_out");
  await clock.performCrewTimeClockAction(orgId, otherId, "clock_in");
  await remindLongShifts(Date.now() + 20 * 3600_000);
  assert.equal((await notes(otherId)).filter((note) => note.preference_key === "crew.clock_reminder").length, 1, "0 turns the reminder off");

  // ---- the person's preferences: the three are in Notifications, on for push ----
  const member = client();
  await member.request("POST", "/v1/platform/auth/login", { email: `crew-notify-${suffix}@example.test`, password: "crew member password", organization_id: orgId });
  const prefs = await member.request("GET", `/v1/platform/organizations/${orgId}/notification-preferences`);
  const keys = JSON.stringify(prefs.catalog);
  for (const key of ["crew.schedule", "crew.timesheet", "crew.clock_reminder"]) {
    assert.ok(keys.includes(key), `${key} is listed`);
    assert.equal(prefs.preferences.push[key], true, `${key} pushes unless turned off`);
  }
});

test("crew notification words: a job and when, in the organization's zone, as a crew member reads them", async () => {
  const { jobText, visitWhen, rangeText } = await import("../workforce/crew_notifications.js");
  const words = { text: (_n: string, _k: string, english: string, params: Record<string, unknown> = {}) => english.replace(/\{(\w+)\}/g, (_: string, name: string) => String(params[name] ?? "")) };
  const place = { locale: "en-US", zone: "America/New_York", words };
  // The demo job Jack saw: the board names the work, the customer once, the street.
  assert.equal(jobText({ work: "Roof Replacement", customer: "Grace Okafor", address: "3420 Erie Ave, Cincinnati, OH 45208, USA", title: "Okafor — Roof replacement" }), "Roof Replacement · Grace Okafor, 3420 Erie Ave");
  // No board: the project's title without the customer's name.
  assert.equal(jobText({ customer: "Grace Okafor", address: "3420 Erie Ave, Cincinnati", title: "Okafor — Roof replacement" }), "Roof replacement · Grace Okafor, 3420 Erie Ave");
  assert.equal(jobText({ title: "3420 Erie Ave", address: "3420 Erie Ave, Cincinnati" }), "3420 Erie Ave", "a title that is the address is said once");
  const event = { start_at: "2026-12-06T13:00:00.000Z", end_at: "2026-12-06T21:00:00.000Z", arrival_window_start_at: "2026-12-06T13:00:00.000Z", arrival_window_end_at: "2026-12-06T15:00:00.000Z" };
  assert.equal(visitWhen(place, event), "Sun, Dec 6, 8–10 AM arrival");
  assert.equal(visitWhen(place, { start_at: "2026-12-06T12:30:00.000Z", end_at: "2026-12-06T20:00:00.000Z" }), "Sun, Dec 6, 7:30 AM");
  assert.equal(visitWhen(place, { start_at: "2026-12-06T05:00:00.000Z", all_day: true }), "Sun, Dec 6");
  assert.equal(rangeText(place, "2026-12-06T16:00:00.000Z", "2026-12-06T18:00:00.000Z"), "11 AM–1 PM");
  assert.equal(rangeText(place, "2026-12-05T12:02:00.000Z", "2026-12-05T20:30:00.000Z"), "7:02 AM–3:30 PM");
});
