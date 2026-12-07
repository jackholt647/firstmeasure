/**
 * Time clock edge cases (docs/architecture/time-clock-edge-cases.md): forgotten clock-outs (asked, claimed, accepted
 * by location or a late offline tap, approved, edited and approved, rejected), the automatic clock-out, overnight
 * shifts, overlapping shifts, a second clock-in, and the guard that nothing is approved on an unconfirmed end time.
 */
import { enableExpandedPlatformFixture, closePlatformFixtureStores, nextTestPhone } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

type Json = Record<string, any>;
let app: any = null;
let storageRoot = "";

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-time-clock-edges-"));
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
  const [{ closeWorkforceDatabase }, { closeWorkDatabase }, { closePayrollDatabase }, { closeTrackingStore }] = await Promise.all([
    import("../workforce/storage.js"), import("../work/storage.js"), import("../payroll/storage.js"), import("../assignee-tracking/store.js")
  ]);
  await closeWorkforceDatabase(); await closeWorkDatabase(); await closePayrollDatabase(); await closeTrackingStore();
  try { await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (error: any) { if (!["EBUSY", "EPERM"].includes(error?.code)) throw error; }
});

const H = 3600_000, M = 60_000;
const PROPOSED_DEFAULTS = {
  "crew.clock_reminder_hours": 10, "crew.clock_reminder_after_schedule_minutes": 30, "crew.auto_clock_out_hours": 16,
  "crew.clock_out_claim_auto_accept": "location", "crew.clock_out_claim_tolerance_minutes": 15, "crew.far_from_job_meters": 300
};
const iso = (ms: number) => new Date(ms).toISOString();

// ---- the pure rules ---------------------------------------------------------------------------------------------

test("location evidence: left the job at about the claimed time supports it; seen there later, or gone earlier, does not", async () => {
  const { judgeStop } = await import("../workforce/clock-out-review.js");
  const site = { lat: 39.1, lng: -84.4 }, home = { lat: 39.2, lng: -84.6 };
  const t0 = Date.parse("2026-12-03T13:00:00Z");
  // At the site every 5 minutes until 16:30, then driving home.
  const points = [...Array.from({ length: 43 }, (_, i) => ({ t: t0 + i * 5 * M, ...site, acc: 10 })), ...Array.from({ length: 12 }, (_, i) => ({ t: t0 + 3.5 * H + (i + 1) * 5 * M, ...home, acc: 10 }))];
  const judge = (claimed: string, list = points) => judgeStop({ points: list, place: site, work_place: "project", claimed_ms: Date.parse(claimed), radius_m: 150, tolerance_minutes: 15 });
  assert.equal(judge("2026-12-03T16:30:00Z").result, "supports");
  assert.equal(judge("2026-12-03T16:40:00Z").result, "supports", "within the window after leaving");
  assert.deepEqual([judge("2026-12-03T15:00:00Z").result, judge("2026-12-03T15:00:00Z").reason], ["contradicts", "at_work_later"]);
  assert.deepEqual([judge("2026-12-03T18:00:00Z").result, judge("2026-12-03T18:00:00Z").reason], ["contradicts", "left_earlier"], "claiming more time than location shows");
  assert.equal(judge("2026-12-03T16:30:00Z", []).result, "no_data");
  assert.equal(judge("2026-12-03T16:30:00Z", points.slice(0, 43)).reason, "never_left");
  assert.equal(judgeStop({ points, place: null, work_place: "", claimed_ms: t0, radius_m: 150, tolerance_minutes: 15 }).reason, "no_work_place");
  assert.equal(judge("2026-12-03T16:30:00Z", points.map((point) => ({ ...point, acc: 500 }))).reason, "no_points", "inaccurate fixes are not evidence");
});

test("breaks are trimmed to a new end; a break never ended runs to it", async () => {
  const { breakSecondsWithin } = await import("../workforce/clock-out-review.js");
  const events = [
    { action: "clock_in", occurred_at: "2026-12-03T13:00:00Z" },
    { action: "break_start", occurred_at: "2026-12-03T16:00:00Z" }, { action: "break_end", occurred_at: "2026-12-03T16:30:00Z" },
    { action: "break_start", occurred_at: "2026-12-03T20:00:00Z" }
  ];
  const start = Date.parse("2026-12-03T13:00:00Z");
  assert.equal(breakSecondsWithin(events, start, Date.parse("2026-12-03T21:00:00Z")), 90 * 60);
  assert.equal(breakSecondsWithin(events, start, Date.parse("2026-12-03T16:15:00Z")), 15 * 60);
  assert.equal(breakSecondsWithin(events, start, Date.parse("2026-12-03T15:00:00Z")), 0);
});

test("overnight is a later day in the shift's own zone, and far from the job follows the organization's distance", async () => {
  const { shiftFlags, clockRulesFrom } = await import("../workforce/clock-out-review.js");
  const rules = clockRulesFrom({ "crew.far_from_job_meters": 300 });
  // 6 PM to 11:30 PM in Chicago is one day there, though it crosses midnight in UTC.
  const evening = { status: "closed", clocked_in_at: "2026-12-04T00:00:00Z", clocked_out_at: "2026-12-04T05:30:00Z", metadata: { timezone: "America/Chicago" } };
  assert.equal(shiftFlags(evening, "UTC", rules).overnight, false);
  assert.equal(shiftFlags({ ...evening, metadata: {} }, "America/New_York", rules).overnight, true, "the organization's zone when the phone gave none (7 PM to 12:30 AM there)");
  const open = { status: "active", clocked_in_at: "2026-12-03T13:00:00Z", metadata: { timezone: "America/Chicago" } };
  assert.deepEqual([shiftFlags(open, "UTC", rules, Date.parse("2026-12-05T15:00:00Z")).overnight, shiftFlags(open, "UTC", rules, Date.parse("2026-12-05T15:00:00Z")).days_open], [true, 2]);
  // DST: the night clocks go back is one shift of 9 real hours, worked out from instants, never wall clocks.
  assert.equal(shiftFlags({ ...evening, clocked_in_at: "2026-11-01T04:00:00Z", clocked_out_at: "2026-11-01T13:00:00Z" }, "UTC", rules).overnight, true);
  assert.deepEqual(shiftFlags({ ...evening, clock_in_location: { distance_to_project_meters: 1250 } }, "UTC", rules).far_from_job, { clock_in_meters: 1250, clock_out_meters: null, threshold_meters: 300 });
  assert.equal(shiftFlags({ ...evening, clock_in_location: { distance_to_project_meters: 120 } }, "UTC", rules).far_from_job, null);
  assert.equal(shiftFlags({ ...evening, clock_in_location: { distance_to_project_meters: 1250 } }, "UTC", clockRulesFrom({ "crew.far_from_job_meters": 0 })).far_from_job, null, "0 marks nothing");
});

test("every rule is an organization setting; unset is off (the defaults are config library data, never code)", async () => {
  const { clockRules, clockRulesFrom } = await import("../workforce/clock-out-review.js");
  const { capabilityDefaultValues } = await import("../platform/capabilities.js");
  const library = capabilityDefaultValues() as Record<string, unknown>;
  const expected = clockRulesFrom(library);
  assert.deepEqual(await clockRules(`org_rules_${Date.now().toString(36)}`), expected, "an organization that set nothing has the library's values");
  assert.deepEqual(clockRulesFrom({}), { reminder_hours: 0, reminder_after_schedule_minutes: 0, auto_clock_out_hours: 0, auto_accept: "never", tolerance_minutes: 1, far_from_job_meters: 0 });
});

// ---- with storage -----------------------------------------------------------------------------------------------

async function setup(extra: Record<string, unknown> = {}) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const response = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: { phone: nextTestPhone(), email: `tc-owner-${suffix}@example.test`, password: "correct horse battery staple", name: "Clock Owner", company: "Clock Org", organization_id: `org_tc_${suffix}` } });
  const registered = JSON.parse(response.body);
  const orgId = String(registered.organization.id), ownerId = String(registered.user.id);
  // The values proposed as the library defaults (docs/architecture/time-clock-edge-cases.md, "Settings").
  await enableExpandedPlatformFixture(orgId, { "apps.crew": true, "crew.time_clock": true, "apps.payroll": true, "apps.notifications": true, "platform.scheduling": true, ...PROPOSED_DEFAULTS, ...extra });
  const userId = `user_tc_${suffix}`;
  const { upsertDocument } = await import("../platform/storage.js");
  await upsertDocument(orgId, "users", { id: userId, data: { id: userId, name: "Chris Field", email: `chris-${suffix}@example.test`, status: "active" } });
  return { orgId, ownerId, userId, suffix };
}

const storage = () => import("../workforce/crew_storage.js");
const review = () => import("../workforce/clock-out-review.js");
/** The workforce database, imported after the fixture's storage root is set. */
const db = async () => (await import("../workforce/storage.js")).getWorkforceDatabase();

/** Moves a shift and its events back in time, as if it had started `hours` ago. */
async function startedAgo(orgId: string, shiftId: string, hours: number) {
  const row = await (await db()).prepare("SELECT clocked_in_at FROM crew_time_shifts WHERE organization_id=? AND id=?").get(orgId, shiftId) as Json;
  const shift = Date.parse(String(row.clocked_in_at)) - (Date.now() - hours * H);
  const events = await (await db()).prepare("SELECT id, occurred_at FROM crew_time_events WHERE organization_id=? AND shift_id=?").all(orgId, shiftId) as Json[];
  for (const event of events) await (await db()).prepare("UPDATE crew_time_events SET occurred_at=?, created_at=? WHERE id=?").run(iso(Date.parse(event.occurred_at) - shift), iso(Date.parse(event.occurred_at) - shift), event.id);
  await (await db()).prepare("UPDATE crew_time_shifts SET clocked_in_at=? WHERE organization_id=? AND id=?").run(iso(Date.now() - hours * H), orgId, shiftId);
}

async function clockIn(orgId: string, userId: string, hoursAgo: number, metadata: Json = {}) {
  const result = await (await storage()).performCrewTimeClockAction(orgId, userId, "clock_in", metadata) as Json;
  const shiftId = String(result.shift.id);
  await startedAgo(orgId, shiftId, hoursAgo);
  return shiftId;
}

async function notesFor(orgId: string, userId: string) {
  const { listDocuments } = await import("../platform/storage.js");
  return (await listDocuments(orgId, "notifications")).map((doc: Json) => doc.data as Json).filter((note) => (note.target_user_ids || []).includes(userId));
}

test("a forgotten clock-out without location waits for an approver, who can edit and approve; nothing is approved before", async () => {
  const { orgId, ownerId, userId } = await setup();
  const shiftId = await clockIn(orgId, userId, 12);
  const stopped = iso(Date.now() - 4 * H);
  const out = await (await review()).clockOutWithStop(orgId, userId, { stopped_at: stopped, note: "Left the Haddad job at 4:30" }, {}) as Json;
  const claim = out.clock_out_review as Json;
  assert.equal(claim.status, "open");
  assert.equal(claim.reason, "claimed");
  assert.equal(claim.claimed_out_at, stopped);
  assert.equal(claim.evidence.result, "no_data", "no location tracking in this organization");
  const { readCrewTimeShift } = await storage();
  let shift = await readCrewTimeShift(orgId, shiftId);
  assert.equal(shift.clocked_out_at, claim.recorded_out_at, "the clock's own time stands until someone confirms another");
  assert.equal(shift.approval_status, "clock_out_review", "its own approval state while the end time is open (Needs approval with a reason)");

  const timesheets = await import("../payroll/timesheets.js");
  await assert.rejects(timesheets.approvePayrollTimesheet(orgId, shiftId, {}, ownerId), (error: any) => error.code === "timesheet_clock_out_review_open");
  const listed = await timesheets.listPayrollTimesheets(orgId, {});
  assert.equal(listed.summary.clock_out_reviews, 1);
  assert.equal(listed.summary.pending, 0, "not counted as ready to approve");

  // Edit and approve: the approver sets 4:45 instead of the claimed 4:30.
  const edited = iso(Date.now() - 3.75 * H);
  shift = await timesheets.decidePayrollClockOut(orgId, shiftId, { decision: "approve", clocked_out_at: edited, note: "Loaded the trailer first", expected_revision: Number(shift.revision) }, ownerId);
  assert.equal(shift.clocked_out_at, edited);
  assert.equal((shift.clock_out_review as Json).status, "approved");
  assert.equal((shift.clock_out_review as Json).decided_out_at, edited);
  assert.equal(shift.approval_status, "pending", "the shift itself still waits for ordinary approval");
  const correction = (shift.audit as Json[]).at(-1)!;
  assert.deepEqual([correction.action, correction.reason, correction.after.clocked_out_at], ["corrected", "forgot_clock_out", edited]);
  assert.ok(Math.abs(Number(shift.worked_seconds) - 8.25 * 3600) < 5);
  const approved = await timesheets.approvePayrollTimesheet(orgId, shiftId, {}, ownerId);
  assert.equal(approved.approval_status, "approved");
  // The person is told.
  const told = (await notesFor(orgId, userId)).filter((note) => note.kind === "crew_timesheet").map((note) => note.title);
  assert.ok(told.includes("Stop time approved"), JSON.stringify(told));
  // A settled claim cannot be claimed again, and an approved shift is the manager's to change.
  await assert.rejects((await review()).claimStop(orgId, userId, shiftId, { stopped_at: iso(Date.now() - 5 * H) }), (error: any) => error.code === "time_shift_already_approved");
});

test("an approver can reject a claim with a note and keep the recorded time; a claim must be inside the shift and after the last punch", async () => {
  const { orgId, ownerId, userId } = await setup();
  const shiftId = await clockIn(orgId, userId, 10);
  const { performCrewTimeClockAction, readCrewTimeShift } = await storage();
  await performCrewTimeClockAction(orgId, userId, "clock_out");
  const { claimStop, decideClockOutReview } = await review();
  await assert.rejects(claimStop(orgId, userId, shiftId, { stopped_at: iso(Date.now() - 11 * H) }), (error: any) => error.code === "stopped_before_clock_in");
  await assert.rejects(claimStop(orgId, userId, shiftId, { stopped_at: iso(Date.now() + H) }), (error: any) => error.code === "stopped_after_clock_out");
  await assert.rejects(claimStop(orgId, "someone_else", shiftId, { stopped_at: iso(Date.now() - 2 * H) }), (error: any) => error.code === "time_shift_not_found", "only your own shift");
  const recorded = String((await readCrewTimeShift(orgId, shiftId)).clocked_out_at);
  let shift = await claimStop(orgId, userId, shiftId, { stopped_at: iso(Date.now() - 2 * H) });
  await assert.rejects(decideClockOutReview(orgId, shiftId, { decision: "reject" }, ownerId), (error: any) => error.code === "clock_out_reject_note_required");
  shift = await decideClockOutReview(orgId, shiftId, { decision: "reject", note: "You were on the Erie Ave job until 6." }, ownerId);
  assert.equal(shift.clocked_out_at, recorded);
  assert.deepEqual([(shift.clock_out_review as Json).status, (shift.clock_out_review as Json).decision_note], ["rejected", "You were on the Erie Ave job until 6."]);
  await assert.rejects(claimStop(orgId, userId, shiftId, { stopped_at: iso(Date.now() - 3 * H) }), (error: any) => error.code === "clock_out_review_decided");

  // A break started after the claimed stop: the person's own punch says they were still there.
  const second = await clockIn(orgId, userId, 0.5);
  await (await db()).prepare("UPDATE crew_time_shifts SET clocked_in_at=? WHERE id=?").run(iso(Date.now() - 0.5 * H), second);
  await performCrewTimeClockAction(orgId, userId, "break_start");
  await performCrewTimeClockAction(orgId, userId, "clock_out");
  await assert.rejects(claimStop(orgId, userId, second, { stopped_at: iso(Date.now() - 20 * M) }), (error: any) => error.code === "stopped_before_last_punch");
});

test("location that shows the person leaving at the claimed time accepts the claim on its own, unless the organization says always ask", async () => {
  const { orgId, userId } = await setup({ "crew.location_tracking": true });
  const site = { latitude: 39.1, longitude: -84.4 };
  const shiftId = await clockIn(orgId, userId, 11, { location: { status: "captured", ...site } });
  const { insertPoints } = await import("../assignee-tracking/store.js");
  const start = Date.now() - 11 * H, left = Date.now() - 3 * H;
  const points = [];
  for (let t = start + 5 * M; t < left; t += 10 * M) points.push({ t, lat: site.latitude, lng: site.longitude, acc: 12, device_id: "phone", shift_id: shiftId });
  for (let t = left + 5 * M; t < Date.now() - M; t += 10 * M) points.push({ t, lat: 39.25, lng: -84.7, acc: 12, device_id: "phone", shift_id: shiftId });
  await insertPoints(orgId, userId, points, iso(Date.now()));
  const out = await (await review()).clockOutWithStop(orgId, userId, { stopped_at: iso(left) }, {}) as Json;
  const settled = out.clock_out_review as Json;
  assert.deepEqual([settled.status, settled.evidence.result, settled.evidence.work_place], ["accepted", "supports", "clock_in"]);
  const shift = await (await storage()).readCrewTimeShift(orgId, shiftId);
  assert.equal(shift.clocked_out_at, iso(left));
  assert.equal(out.shift.clocked_out_at, iso(left), "the clock-out answer carries the corrected shift");

  // Same day again with "always ask an approver".
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "crew.clock_out_claim_auto_accept": "never" });
  const next = await clockIn(orgId, userId, 2.9, { location: { status: "captured", ...site } });
  const later = Date.now() - 1 * H;
  await insertPoints(orgId, userId, [{ t: Date.now() - 2 * H, lat: site.latitude, lng: site.longitude, acc: 12, device_id: "phone", shift_id: next }, { t: later - 5 * M, lat: site.latitude, lng: site.longitude, acc: 12, device_id: "phone", shift_id: next }, { t: later + 5 * M, lat: 39.25, lng: -84.7, acc: 12, device_id: "phone", shift_id: next }], iso(Date.now()));
  const asked = await (await review()).clockOutWithStop(orgId, userId, { stopped_at: iso(later) }, {}) as Json;
  assert.deepEqual([asked.clock_out_review.status, asked.clock_out_review.evidence.result], ["open", "supports"]);
});

test("nobody answers: the clock closes the shift at the cap, ends a running break there, flags it and asks the person", async () => {
  const { orgId, ownerId, userId } = await setup();
  const shiftId = await clockIn(orgId, userId, 17);
  const { performCrewTimeClockAction, readCrewTimeShift } = await storage();
  await performCrewTimeClockAction(orgId, userId, "break_start");
  await (await db()).prepare("UPDATE crew_time_events SET occurred_at=? WHERE shift_id=? AND action='break_start'").run(iso(Date.now() - 2 * H), shiftId);
  await (await db()).prepare("UPDATE crew_time_shifts SET active_break_started_at=? WHERE id=?").run(iso(Date.now() - 2 * H), shiftId);
  const { remindLongShifts } = await import("../workforce/crew_notifications.js");
  await remindLongShifts();
  await remindLongShifts();
  let shift = await readCrewTimeShift(orgId, shiftId);
  const cap = Date.parse(String(shift.clocked_in_at)) + 16 * H;
  assert.equal(shift.status, "closed");
  assert.equal(shift.clocked_out_at, iso(cap), "closed at clock-in plus 16 hours, not when the sweep ran");
  assert.deepEqual([(shift.clock_out_review as Json).status, (shift.clock_out_review as Json).reason, (shift.clock_out_review as Json).claimed_out_at], ["open", "auto_closed", ""]);
  assert.ok(Math.abs(Number(shift.break_seconds) - 3600) <= 2, "the break ran to the automatic clock-out");
  const clockOut = (shift.events as Json[]).find((event) => event.action === "clock_out")!;
  assert.deepEqual([clockOut.data.automatic, clockOut.data.reason], [true, "auto_clock_out"]);
  const asked = (await notesFor(orgId, userId)).filter((note) => note.kind === "crew_clock_reminder");
  assert.deepEqual(asked.map((note) => note.title), ["You were clocked out automatically"], "once");
  assert.match(String(asked[0]!.body), /was closed after 16 hours\. Tap to say when you stopped\.$/);

  // The person answers; it now waits for an approver with their time.
  const { claimStop } = await review();
  shift = await claimStop(orgId, userId, shiftId, { stopped_at: iso(Date.now() - 1.5 * H), note: "Went home from lunch, forgot to clock out" });
  assert.deepEqual([(shift.clock_out_review as Json).status, (shift.clock_out_review as Json).reason], ["open", "auto_closed"]);
  shift = await (await import("../payroll/timesheets.js")).decidePayrollClockOut(orgId, shiftId, { decision: "approve" }, ownerId);
  assert.equal(shift.clocked_out_at, iso(Date.parse(String((shift.clock_out_review as Json).claimed_out_at))));
});

test("an offline clock-out that arrives after the automatic one is the real clock-out", async () => {
  const { orgId, userId } = await setup();
  const shiftId = await clockIn(orgId, userId, 18);
  const { remindLongShifts } = await import("../workforce/crew_notifications.js");
  await remindLongShifts();
  const { lateDeviceClockOut } = await review();
  const tapped = iso(Date.now() - 9 * H);
  const shift = await lateDeviceClockOut(orgId, userId, tapped) as Json;
  assert.deepEqual([shift.clock_out_review.status, shift.clock_out_review.evidence.reason, shift.clocked_out_at], ["accepted", "device_tap", tapped]);
  assert.equal(await lateDeviceClockOut(orgId, userId, iso(Date.now() - 20 * H)), null, "a tap outside the shift is refused as before");
  assert.equal(shift.id, shiftId);
});

test("still clocked in from yesterday: a clock-in is refused with the open shift so the app can ask when they stopped", async () => {
  const { orgId, userId } = await setup();
  const shiftId = await clockIn(orgId, userId, 20);
  const { performCrewTimeClockAction } = await storage();
  await assert.rejects(performCrewTimeClockAction(orgId, userId, "clock_in"), (error: any) => error.code === "time_clock_already_active" && error.details.open_shift.id === shiftId);
  // The app's answer: clock out with the stop time, then clock in.
  const out = await (await review()).clockOutWithStop(orgId, userId, { stopped_at: iso(Date.now() - 12 * H) }, {}) as Json;
  assert.equal(out.clock_out_review.status, "open");
  const next = await performCrewTimeClockAction(orgId, userId, "clock_in") as Json;
  assert.equal(next.active, true);
});

test("overlapping shifts are refused; a manager's correction settles an open stop time", async () => {
  const { orgId, ownerId, userId } = await setup();
  const { performCrewTimeClockAction, patchCrewTimeShift, readCrewTimeShift } = await storage();
  const first = await clockIn(orgId, userId, 30);
  await performCrewTimeClockAction(orgId, userId, "clock_out");
  await (await db()).prepare("UPDATE crew_time_shifts SET clocked_out_at=? WHERE id=?").run(iso(Date.now() - 22 * H), first);
  const second = await clockIn(orgId, userId, 10);
  await performCrewTimeClockAction(orgId, userId, "clock_out");
  await assert.rejects(patchCrewTimeShift(orgId, first, { clocked_out_at: iso(Date.now() - 9 * H) }, ownerId), (error: any) => error.code === "time_shift_overlaps" && error.details.shift_id === second);
  await assert.rejects(patchCrewTimeShift(orgId, second, { clocked_in_at: iso(Date.now() - 23 * H) }, ownerId), (error: any) => error.code === "time_shift_overlaps");
  await (await review()).claimStop(orgId, userId, second, { stopped_at: iso(Date.now() - 3 * H) });
  const end = iso(Date.now() - 2 * H);
  const corrected = await patchCrewTimeShift(orgId, second, { clocked_out_at: end, manager_note: "Called them" }, ownerId);
  assert.deepEqual([(corrected.clock_out_review as Json).status, (corrected.clock_out_review as Json).decided_out_at], ["approved", end]);
  assert.equal((await readCrewTimeShift(orgId, second)).approval_status, "pending");
});

test("a reminder comes 30 minutes after the person's last scheduled visit ends, before the hours rule", async () => {
  const { orgId, userId, suffix } = await setup();
  const { upsertProjectWithContacts } = await import("./helpers/project-contacts.js");
  const project = `project_tc_${suffix}`;
  const visitStart = Date.now() - 5 * H, visitEnd = Date.now() - 45 * M;
  await upsertProjectWithContacts(orgId, { id: project, data: { id: project, title: "Okafor — Roof replacement", branch_id: "default", events: [{ id: `evt_${suffix}`, title: "Tear-off", kind: "project_work", start_at: iso(visitStart), end_at: iso(visitEnd), assigned_user_ids: [userId] }] } });
  await clockIn(orgId, userId, 5.5);
  const { remindLongShifts } = await import("../workforce/crew_notifications.js");
  await remindLongShifts();
  const asked = (await notesFor(orgId, userId)).filter((note) => note.kind === "crew_clock_reminder");
  assert.deepEqual(asked.map((note) => note.title), ["Did you forget to clock out?"]);
  assert.deepEqual(asked[0]!.frontend_action, { kind: "open_portal_tab", tab: "crew_timesheets" });
});

test("timesheet rows carry the review and the overnight flag; an unknown auto-accept choice is the safe one", async () => {
  const { orgId, userId } = await setup();
  const { clockRulesFrom } = await review();
  assert.equal(clockRulesFrom({ "crew.clock_out_claim_auto_accept": "anything" }).auto_accept, "never", "an unknown choice is the safe one");
  // The time clock read lists shifts the clock closed by itself that wait for the person.
  const shiftId = await clockIn(orgId, userId, 17);
  const { remindLongShifts } = await import("../workforce/crew_notifications.js");
  await remindLongShifts();
  const timesheets = await import("../payroll/timesheets.js");
  const mine = await timesheets.listPayrollTimesheets(orgId, { user_id: userId });
  const row = mine.timesheets.find((entry: Json) => entry.id === shiftId) as Json;
  assert.equal(typeof row.overnight, "boolean");
  assert.equal(typeof row.days_open, "number");
  assert.equal(row.clock_out_review.reason, "auto_closed");
});
