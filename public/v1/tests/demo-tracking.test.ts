import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// The demo company's breadcrumbs (development/demo-history/tracking.ts): what Timesheets › Map shows on a Suite copy.
const root = await mkdtemp(path.join(os.tmpdir(), "demo-tracking-"));
Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", FIRSTMEASURE_DATA_ENVIRONMENT: "development", PLATFORM_STORAGE_ROOT: root, PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), SIGNUP_SANDBOX_STORAGE_ROOT: path.join(root, "signup_sandbox"), MESSAGING_STORAGE_ROOT: path.join(root, "messaging"), CHANNELS_STORAGE_ROOT: path.join(root, "channels"), CALLS_STORAGE_ROOT: path.join(root, "calls"), FIRSTMEASURE_STORAGE_ROOT: path.join(root, "fm"), PLATFORM_SESSION_SECRET: "demo-tracking-test-secret", FIRSTMEASURE_DATABASE_MODE: "local", FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1" });

const ZONE = "America/New_York";
const NOW = Date.parse("2026-12-03T18:00:00Z");
const DAY = 86_400_000;
const addresses = Array.from({ length: 397 }, (_, i) => ({ key: `cin-${i}`, address: `${100 + i} Example St, Cincinnati, OH 45248, USA`, lat: 39.1 + (i % 40) * 0.004, lng: -84.6 + (i % 37) * 0.005, squares: 18 + (i % 25) }));
const PEOPLE = ["u_chris", "u_jamie", "u_dana", "u_mateo", "u_ryan", "u_kevin"];

test("demo breadcrumbs stay inside shifts, go between real places, and give each kind of phone", async () => {
  const { planDemoTracking, deviceKinds, YARD, _test } = await import("../development/demo-history/tracking.js");
  const site = { lat: 39.12, lng: -84.58 }, next = { lat: 39.15, lng: -84.52 };
  const at = (h: number, m = 0) => Date.parse(`2026-12-02T${String(h + 5).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`);
  const shifts = PEOPLE.flatMap((userId) => Array.from({ length: 10 }, (_, d) => ({
    id: `${userId}_${d}`, userId, clocked_in_at: at(7) - d * DAY, clocked_out_at: at(15, 30) - d * DAY,
    breaks: [{ start: at(12) - d * DAY, end: at(12, 30) - d * DAY }], site, next
  })));
  const devices = deviceKinds(PEOPLE);
  const tracks = planDemoTracking(shifts, devices, NOW);
  assert.deepEqual(planDemoTracking(shifts, devices, NOW), tracks, "deterministic");
  assert.equal(devices.get("u_kevin"), "no_app");
  assert.ok(!tracks.some((t) => t.userId === "u_kevin"), "no app, no fixes");
  for (const track of tracks) {
    const shift = shifts.find((s) => s.id === track.shiftId)!;
    assert.ok(track.points.every((p) => p.t >= shift.clocked_in_at && p.t <= shift.clocked_out_at), "only while clocked in");
  }
  const always = tracks.filter((t) => t.device === "always");
  const trips = always.filter((t) => t.points.some((p) => p.moving));
  assert.ok(trips.length >= 5 && trips.length < always.length, `some days have a run, most do not (${trips.length}/${always.length})`);
  const toYard = trips.filter((t) => t.points.some((p) => _test.metersBetween(p, YARD) < 60));
  const toNext = trips.filter((t) => t.points.some((p) => _test.metersBetween(p, next) < 60));
  assert.ok(toYard.length && toNext.length, "runs to the yard and to the next job");
  const mateo = tracks.filter((t) => t.userId === "u_mateo");
  assert.equal(mateo[0]!.device, "foreground_only");
  assert.ok(mateo.every((t) => t.points.length < 20), "only around the punches, when the app was open");
  // A drive follows streets (two legs), a fix every 15 s.
  const drive = _test.drive("k", site, next, 0);
  assert.ok(drive.points.length > 20 && drive.points.every((p, i) => !i || p.t - drive.points[i - 1]!.t === 15_000));
});

test("the demo writes breadcrumbs for the time clock's shifts, once, and the manager's day shows the groups", { timeout: 300_000 }, async () => {
  const core = await import("../platform/storage.js");
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await import("../platform/capability_defs.js");
  const { planDemoHistory } = await import("../development/demo-history/plan.js");
  const { demoProjectId } = await import("../development/demo-history/run.js");
  const { prepareDemoClock } = await import("../development/demo-history/clock.js");
  const { writeDemoTimesheets } = await import("../development/demo-history/timesheets.js");
  const { writeDemoTracking } = await import("../development/demo-history/tracking.js");
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  await prepareDemoClock();
  const signup = await import("../signup-sandbox/service.js"); await signup.ensureSeedData();
  const { authContext: ctx } = await signup.createTestInstance("swf_instant_full_org");
  const ORG = ctx.orgId;
  try {
    await saveCapabilityValues(ORG, { "apps.crew": true, "crew.time_clock": true, "apps.payroll": false, "apps.timesheets": true, "crew.location_tracking": true });
    for (const id of ["u_morgan", ...PEOPLE]) await core.upsertDocument(ORG, "users", { id, data: { name: id, status: "active", worker_classification: "employee" } });
    const plans = planDemoHistory({ now: NOW, addresses });
    const recent = plans.filter((p) => p.work.some((w) => w.assignee.kind === "crew" && +new Date(w.end_at) > NOW - 35 * DAY && +new Date(w.start_at) < NOW));
    for (const p of recent) await core.upsertDocument(ORG, "projects", { id: demoProjectId(ORG, p.key), data: { name: p.address.address, lat: p.address.lat, lng: p.address.lng } });
    const failures: Record<string, string> = {};
    const step = async <T>(name: string, run: () => Promise<T>) => { try { return await run(); } catch (error: any) { failures[name] ||= String(error?.message || error); return undefined; } };
    const company = { ownerId: ctx.userId, officeManagerId: "u_morgan", crews: [{ memberIds: PEOPLE.slice(0, 4) }, { memberIds: PEOPLE.slice(4) }] };
    await writeDemoTimesheets({ ctx, now: NOW, zone: ZONE, plans, company, projectId: (key: string) => demoProjectId(ORG, key), step });
    // Pay is not set up here; the clock is what the breadcrumbs follow.
    for (const name of Object.keys(failures)) if (name.startsWith("timesheets.pay")) delete failures[name];
    assert.deepEqual(failures, {});
    const input = { org: ORG, now: NOW, plans, company, projectId: (key: string) => demoProjectId(ORG, key), step };
    const first = await writeDemoTracking(input) as any;
    assert.deepEqual(failures, {});
    assert.ok(first.shifts >= 50 && first.points > first.shifts * 40, JSON.stringify({ shifts: first.shifts, points: first.points }));
    const again = await writeDemoTracking(input) as any;
    assert.equal(again.points, 0, "a second run stores nothing twice");

    // The day before launch, as a manager opens it.
    const { buildTrackingDay } = await import("../assignee-tracking/service.js");
    const day = await buildTrackingDay(ctx, { date: "2026-12-02", tz: ZONE });
    const people = new Map(day.people.map((p: any) => [p.user_id, p]));
    const groups = new Set(day.people.map((p: any) => p.group_color));
    assert.ok(day.people.length >= 4, `people on the clock that day: ${day.people.length}`);
    assert.ok(groups.size >= 1);
    const withTrack = day.people.filter((p: any) => p.track.kept_points > 20);
    assert.ok(withTrack.length >= 3, "most have a journey");
    assert.ok(withTrack.some((p: any) => p.visits.some((v: any) => v.source === "geofence")), "time on site shows as a project visit");
    if (people.has("u_kevin")) assert.equal((people.get("u_kevin") as any).permission.current, "no_app");
    if (people.has("u_mateo")) assert.equal((people.get("u_mateo") as any).permission.current, "foreground_only");
  } finally {
    const { closeTrackingStore } = await import("../assignee-tracking/store.js");
    await closeTrackingStore().catch(() => undefined);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});
