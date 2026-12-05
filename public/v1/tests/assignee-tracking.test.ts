import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import {
  buildJourney, cleanPoints, distanceMeters, geofenceVisits, groupColors, memberShades, permissionState, stopForTime, type Point
} from "../assignee-tracking/core.js";

type Json = Record<string, any>;

// Pure journey rules --------------------------------------------------------------------------------------------

const BASE = Date.parse("2026-12-04T13:00:00Z");
const YARD = { lat: 40.0, lng: -75.0 };
const SUPPLIER = { lat: 40.03, lng: -75.0 };   // about 3.3 km north
/** A point `meters` north of `from`. */
function north(from: { lat: number; lng: number }, meters: number) { return { lat: from.lat + meters / 111_195, lng: from.lng }; }
function still(at: { lat: number; lng: number }, startMs: number, minutes: number, everyS = 60): Point[] {
  const out: Point[] = [];
  for (let s = 0; s <= minutes * 60; s += everyS) out.push({ t: startMs + s * 1000, lat: at.lat + ((s / everyS) % 3 - 1) * 0.00005, lng: at.lng, acc: 10, spd: 0 });
  return out;
}
function drive(from: { lat: number; lng: number }, to: { lat: number; lng: number }, startMs: number, minutes: number, everyS = 15): Point[] {
  const out: Point[] = [];
  const steps = Math.round(minutes * 60 / everyS);
  for (let k = 1; k < steps; k += 1) out.push({ t: startMs + k * everyS * 1000, lat: from.lat + (to.lat - from.lat) * k / steps, lng: from.lng + (to.lng - from.lng) * k / steps, acc: 8, spd: 9 });
  return out;
}

test("bad fixes are dropped: poor accuracy and impossible jumps", () => {
  const points: Point[] = [
    { t: BASE, ...YARD, acc: 10 },
    { t: BASE + 10_000, ...YARD, acc: 900 },
    { t: BASE + 20_000, ...north(YARD, 50_000), acc: 10 },
    { t: BASE + 30_000, ...north(YARD, 20), acc: 10 },
    { t: BASE + 30_000, ...north(YARD, 20), acc: 10 }
  ];
  const { kept, dropped } = cleanPoints(points);
  assert.deepEqual(kept.map((p) => p.t), [BASE, BASE + 30_000]);
  assert.deepEqual(dropped.map((d) => d.reason).sort(), ["accuracy", "duplicate", "speed"]);
});

test("a day becomes stops, smoothed drives and honest gaps", () => {
  const points = [
    ...still(YARD, BASE, 20),
    ...drive(YARD, SUPPLIER, BASE + 20 * 60_000, 8),
    ...still(SUPPLIER, BASE + 28 * 60_000, 12),
    // The phone says nothing for 40 minutes, then reports from the yard again.
    ...still(YARD, BASE + 80 * 60_000, 10)
  ];
  const journey = buildJourney(points);
  assert.equal(journey.stops.length, 3);
  assert.ok(distanceMeters(journey.stops[1]!, SUPPLIER) < 30, "the supplier stop is where they stopped");
  assert.equal(Math.round(journey.stops[1]!.duration_s / 60), 12);
  const drives = journey.segments.filter((s) => s.kind === "drive");
  assert.equal(drives.length, 1);
  assert.equal(drives[0]!.method, "smoothed");
  assert.ok(Math.abs(drives[0]!.distance_m - 3336) < 150, `drive was ${drives[0]!.distance_m} m`);
  const gaps = journey.segments.filter((s) => s.kind === "gap");
  assert.equal(gaps.length, 1, "the silent stretch is a gap, not a drive");
  assert.equal(gaps[0]!.method, "straight");
  assert.equal(journey.kept_points, points.length);
});

test("geofence visits merge short exits and need a minimum stay", () => {
  const site = north(YARD, 2000);
  const points = [
    ...still(site, BASE, 30),
    { t: BASE + 31 * 60_000, ...north(site, 400), acc: 10 },          // stepped out for two minutes
    ...still(site, BASE + 33 * 60_000, 20),
    ...drive(site, SUPPLIER, BASE + 54 * 60_000, 5)
  ];
  const visits = geofenceVisits(points, [{ project_id: "p1", ...site, radius_m: 150 }, { project_id: "far", ...SUPPLIER, radius_m: 50 }]);
  assert.deepEqual(visits.map((v) => v.project_id), ["p1"]);
  assert.equal(visits[0]!.arrived_at, new Date(BASE).toISOString());
  // On site 53 minutes, plus the first moments of the drive out still inside the fence.
  assert.ok(visits[0]!.duration_s / 60 >= 53 && visits[0]!.duration_s / 60 <= 56, `stayed ${visits[0]!.duration_s / 60} min`);
});

test("a receipt belongs to the stop where it was bought, even a little after leaving", () => {
  const journey = buildJourney([...still(YARD, BASE, 10), ...drive(YARD, SUPPLIER, BASE + 10 * 60_000, 8), ...still(SUPPLIER, BASE + 18 * 60_000, 15)]);
  const supplierStop = journey.stops[1]!;
  assert.equal(stopForTime(journey.stops, BASE + 25 * 60_000)?.id, supplierStop.id);
  assert.equal(stopForTime(journey.stops, BASE + 45 * 60_000)?.id, supplierStop.id, "printed time just after leaving");
  assert.equal(stopForTime(journey.stops, BASE + 5 * 3600_000), null);
});

test("groups get distinct colours and members close shades of them", () => {
  const colors = groupColors([{ id: "g1" }, { id: "g2", color: "#123456" }, { id: "g3" }]);
  assert.equal(colors.get("g2"), "#123456");
  assert.equal(new Set(colors.values()).size, 3);
  assert.deepEqual(groupColors([{ id: "g1" }, { id: "g3" }]), groupColors([{ id: "g3" }, { id: "g1" }]), "stable whatever the order");
  const shades = memberShades("#2563eb", 5);
  assert.equal(shades[0], "#2563eb");
  assert.equal(new Set(shades).size, 5);
  for (const shade of shades) assert.match(shade, /^#[0-9a-f]{6}$/);
});

test("permission reports become one state, worst first", () => {
  assert.equal(permissionState({ foreground: "granted", background: "granted", services_enabled: true }, "android"), "ok");
  assert.equal(permissionState({ foreground: "granted", background: "denied" }, "ios"), "foreground_only");
  assert.equal(permissionState({ foreground: "denied", background: "denied" }, "ios"), "denied");
  assert.equal(permissionState({ foreground: "undetermined" }, "android"), "never_granted");
  assert.equal(permissionState({ foreground: "granted", background: "granted", services_enabled: false }, "android"), "services_off");
  assert.equal(permissionState({}, "web"), "no_app");
});

test("calendar days are taken in the viewer's time zone", async () => {
  // Imported here: the service reads its storage settings when loaded, after `before` has set them.
  const { zonedDate, zonedDayStart } = await import("../assignee-tracking/service.js");
  assert.equal(new Date(zonedDayStart("2026-12-04", "America/New_York")).toISOString(), "2026-12-04T05:00:00.000Z");
  assert.equal(new Date(zonedDayStart("2026-07-04", "America/New_York")).toISOString(), "2026-07-04T04:00:00.000Z");
  assert.equal(zonedDate(Date.parse("2026-12-05T03:00:00Z"), "America/New_York"), "2026-12-04");
});

// Routes ------------------------------------------------------------------------------------------------------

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
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-assignee-tracking-test-"));
  process.env.NODE_ENV = "test";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.WORK_SCHEDULER_DISABLED = "1";
  process.env.EMAIL_OUTBOUND_DISABLED = "1";
  process.env.OPENAI_API_KEY = "";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  process.env.CRM_STORAGE_ROOT = path.join(storageRoot, "crm");
  process.env.FIRSTMEASURE_STORAGE_ROOT = path.join(storageRoot, "firstmeasure");
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(storageRoot, "pricebook");
  process.env.V1_LOG_LEVEL = "error";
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

async function setTracking(orgId: string, on: boolean) {
  const { saveGlobal } = await import("../platform/storage.js");
  await saveGlobal(orgId, { data: { app_flags: {
    platform: { expanded_access: true, money: true }, apps: { payroll: true, crew: true }, crew: { time_clock: true, receipts: true, location_tracking: on }
  } } }, { replace: false });
}

test("a clocked-in person's phone sends breadcrumbs; a manager sees the day", async () => {
  const owner = client();
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await owner.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `tracking-owner-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Tracking Owner", company: "Tracking Test Org", organization_id: `org_track_${suffix}`
  });
  const orgId = String(registered.organization.id);
  await enableExpandedPlatformFixture(orgId);
  await setTracking(orgId, false);

  const email = `tracking-member-${suffix}@example.test`, password = "tracking member password";
  const created = await owner.request("POST", `/v1/platform/organizations/${orgId}/users`, { data: { email, password, name: "Riley Roofer", status: "active", role: "viewer", send_invite: false } });
  const memberId = String(created.document.id);
  await owner.request("PATCH", `/v1/workforce/organizations/${orgId}/users/${memberId}/profile`, { access_role_ids: ["crew_member"] });
  const member = client();
  await member.request("POST", "/v1/platform/auth/login", { email, password, organization_id: orgId });
  const me = `/v1/workforce/organizations/${orgId}/crew/me`;

  // Off by default: the phone is told not to record, and anything it sends is refused.
  const off = await member.request("GET", `${me}/location-tracking`);
  assert.equal(off.tracking.enabled, false);
  assert.equal(off.tracking.reason, "tracking_off");

  await setTracking(orgId, true);
  const idle = await member.request("GET", `${me}/location-tracking`);
  assert.equal(idle.tracking.enabled, true);
  assert.equal(idle.tracking.recording, false);
  assert.equal(idle.tracking.upload_url, `${me}/location-points`);

  const clockIn = await member.request("POST", `${me}/time-clock/actions`, {
    action: "clock_in", metadata: { location: { status: "captured", latitude: YARD.lat, longitude: YARD.lng, accuracy_meters: 9 } }
  });
  assert.equal(clockIn.tracking.recording, true, "the clock answer tells the phone to start");
  assert.equal(clockIn.tracking.shift.id, clockIn.shift.id);

  const start = Date.now();
  const points = [
    ...still(YARD, start, 4, 30),
    ...drive(YARD, north(YARD, 2500), start + 4 * 60_000, 4, 15)
  ].filter((p) => p.t <= Date.now() + 9 * 60_000);
  const batch = {
    batch_id: "lb_test_1",
    device: { id: "device-1", platform: "android", app_version: "1.0.10", os_version: "15" },
    permission: { foreground: "granted", background: "denied", precise: true, services_enabled: true, changed_at: start },
    points: [...points, { t: start - 3 * 3600_000, ...YARD, acc: 10 }, { t: start + 3600_000, ...YARD, acc: 10 }]
  };
  const sent = await member.request("POST", `${me}/location-points`, batch);
  assert.equal(sent.accepted, points.length);
  assert.deepEqual(sent.rejected.map((r: Json) => r.reason).sort(), ["in_future", "not_clocked_in"]);
  assert.equal(sent.permission_recorded, true);
  const again = await member.request("POST", `${me}/location-points`, batch);
  assert.equal(again.accepted, 0, "a resent batch stores nothing twice");
  assert.equal(again.duplicates, points.length);
  assert.equal(again.permission_recorded, false);

  const csrfless = await client().raw("POST", `${me}/location-points`, batch);
  assert.equal(csrfless.statusCode, 401);

  // People without payroll access cannot see anyone's day.
  const denied = await member.raw("GET", `/v1/payroll/organizations/${orgId}/tracking/day`);
  assert.equal(denied.statusCode, 403);

  const day = await owner.request("GET", `/v1/payroll/organizations/${orgId}/tracking/day?shift_id=${encodeURIComponent(clockIn.shift.id)}&tz=UTC`);
  assert.equal(day.tracking.enabled, true);
  assert.equal(day.people.length, 1);
  const person = day.people[0];
  assert.equal(person.user_id, memberId);
  assert.equal(person.name, "Riley Roofer");
  assert.match(person.color, /^#[0-9a-f]{6}$/);
  assert.equal(person.permission.current, "foreground_only");
  assert.equal(person.app.installed, true);
  assert.equal(person.track.raw_points, points.length);
  assert.ok(person.track.segments.some((s: Json) => s.kind === "drive"));
  assert.ok(person.stops.length >= 1);
  const clockEvent = person.events.find((e: Json) => e.kind === "clock_in");
  assert.equal(clockEvent.located, "device");
  assert.ok(person.shifts[0].focus);

  // The person can see what was recorded about them, and only about them.
  const own = await member.request("GET", `${me}/location-tracking/day?tz=UTC&user_ids=someone-else`);
  assert.deepEqual(own.people.map((p: Json) => p.user_id), [memberId]);

  // Clocked out: later fixes are refused and the phone is told to stop.
  const clockOut = await member.request("POST", `${me}/time-clock/actions`, { action: "clock_out" });
  assert.equal(clockOut.tracking.recording, false);
  const late = await member.request("POST", `${me}/location-points`, { device: batch.device, points: [{ t: Date.now() + 5 * 60_000, ...YARD, acc: 5 }] });
  assert.deepEqual(late.rejected.map((r: Json) => r.reason), ["not_clocked_in"]);

  // Switched off: nothing more is kept.
  await setTracking(orgId, false);
  const offAgain = await member.request("POST", `${me}/location-points`, batch);
  assert.equal(offAgain.accepted, 0);
  assert.equal(offAgain.tracking.enabled, false);

  // Settings and group colours.
  const settings = await owner.request("PUT", `/v1/payroll/organizations/${orgId}/tracking/settings`, { retention_days: 30, excluded_user_ids: [memberId] });
  assert.equal(settings.settings.retention_days, 30);
  assert.equal(settings.settings.sampling.moving_interval_s, 15);
  const badSettings = await owner.raw("PUT", `/v1/payroll/organizations/${orgId}/tracking/settings`, { retention_days: 1 });
  assert.equal(badSettings.statusCode, 400);
});

test("road snapping keeps fix times, spreads them over added road points, and stops when refused", async () => {
  const { env } = await import("../src/config/env.js");
  const previous = env.googleMapsApiKey;
  (env as any).googleMapsApiKey = "test-key";
  try {
    const { snapPath, roadSnappingStatus } = await import("../assignee-tracking/snap.js");
    const path: [number, number, number][] = [[40, -75, 1000], [40.001, -75, 2000], [40.002, -75, 3000]];
    const answer = { snappedPoints: [
      { location: { latitude: 40, longitude: -75.0001 }, originalIndex: 0 },
      { location: { latitude: 40.0005, longitude: -75.0001 } },
      { location: { latitude: 40.001, longitude: -75.0001 }, originalIndex: 1 },
      { location: { latitude: 40.002, longitude: -75.0001 }, originalIndex: 2 }
    ] };
    const snapped = await snapPath(path, async () => ({ ok: true, status: 200, json: async () => answer }));
    assert.deepEqual(snapped!.map((p) => p[2]), [1000, 1500, 2000, 3000]);
    const refused = await snapPath(path, async () => ({ ok: false, status: 403, json: async () => ({ error: { status: "PERMISSION_DENIED" } }) }));
    assert.equal(refused, null);
    assert.equal(roadSnappingStatus().state, "refused");
  } finally {
    (env as any).googleMapsApiKey = previous;
  }
});

test("the seeded day shows two coloured groups, a peel-off with a receipt stop, project visits and permission states", async () => {
  const owner = client();
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await owner.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `tracking-seed-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Seed Owner", company: "Seed Org", organization_id: `org_seed_${suffix}`
  });
  const orgId = String(registered.organization.id);
  await enableExpandedPlatformFixture(orgId);
  await setTracking(orgId, true);
  const { seedTrackingDay } = await import("../assignee-tracking/seed.js");
  await seedTrackingDay(orgId, { date: "2026-12-03", tz: "America/New_York" });
  await seedTrackingDay(orgId, { date: "2026-12-03", tz: "America/New_York" });   // twice changes nothing

  const day = await owner.request("GET", `/v1/payroll/organizations/${orgId}/tracking/day?date=2026-12-03&tz=America/New_York`);
  assert.equal(day.people.length, 6);
  assert.deepEqual(day.groups.map((g: Json) => g.color).sort(), ["#16a34a", "#2563eb"]);
  const by = (key: string) => day.people.find((p: Json) => p.user_id === `seedtrack_user_${key}`);
  const north = ["alex", "jordan", "sam"].map(by);
  assert.equal(new Set(north.map((p: Json) => p.color)).size, 3, "each member has their own shade");
  assert.ok(north.every((p: Json) => p.group_color === "#2563eb"));

  const sam = by("sam");
  const receiptStop = sam.stops.find((s: Json) => s.place.kind === "receipt");
  assert.ok(receiptStop, "the supplier is a stop labelled by the receipt");
  assert.equal(receiptStop.place.label, "Home Depot");
  assert.equal(sam.receipts[0].stop_id, receiptStop.id);
  assert.equal(sam.receipts[0].total_cents, 18420);
  const samVisits = sam.visits.filter((v: Json) => v.project_id === "seedtrack_project_a");
  assert.equal(samVisits.length, 2, "Sam left project A and came back");

  const alex = by("alex");
  assert.ok(alex.visits.some((v: Json) => v.project_id === "seedtrack_project_a" && v.source === "geofence"));
  assert.ok(alex.events.some((e: Json) => e.kind === "checklist" && e.located === "breadcrumb"));
  assert.ok(by("jordan").events.some((e: Json) => e.kind === "photo"));
  assert.ok(alex.stops.some((s: Json) => s.place.kind === "project" && s.place.project_id === "seedtrack_project_a"));

  assert.equal(by("taylor").permission.current, "foreground_only");
  assert.equal(by("drew").permission.current, "no_app");
  assert.equal(by("drew").track.raw_points, 0);
  assert.equal(by("drew").events.find((e: Json) => e.kind === "clock_in").located, "device");
  assert.ok(by("casey").track.segments.some((s: Json) => s.kind === "gap"), "the quiet drive back is a gap");
  assert.deepEqual(day.projects.map((p: Json) => p.id).sort(), ["seedtrack_project_a", "seedtrack_project_b"]);
  assert.ok(day.projects.find((p: Json) => p.id === "seedtrack_project_a").assigned_user_ids.includes("seedtrack_user_alex"));

  const north2 = await owner.request("GET", `/v1/payroll/organizations/${orgId}/tracking/day?date=2026-12-03&tz=America/New_York&group_ids=seedtrack_group_north`);
  assert.deepEqual(north2.people.map((p: Json) => p.user_id).sort(), ["seedtrack_user_alex", "seedtrack_user_jordan", "seedtrack_user_sam"]);
  const onB = await owner.request("GET", `/v1/payroll/organizations/${orgId}/tracking/day?date=2026-12-03&tz=America/New_York&project_ids=seedtrack_project_b`);
  assert.deepEqual(onB.people.map((p: Json) => p.user_id).sort(), ["seedtrack_user_casey", "seedtrack_user_taylor"]);

  const colour = await owner.request("PUT", `/v1/payroll/organizations/${orgId}/tracking/groups/seedtrack_group_south/color`, { color: "#EA580C" });
  assert.equal(colour.group.color, "#ea580c");
  const recoloured = await owner.request("GET", `/v1/payroll/organizations/${orgId}/tracking/day?date=2026-12-03&tz=America/New_York&group_ids=seedtrack_group_south`);
  assert.equal(recoloured.groups[0].color, "#ea580c");

  const { writeFileSync } = await import("node:fs");
  if (process.env.TRACKING_FIXTURE_OUT) writeFileSync(process.env.TRACKING_FIXTURE_OUT, JSON.stringify(day, null, 2));
});

test("an empty day opens on where the organization works: the middle of its located projects", async () => {
  const { workArea } = await import("../assignee-tracking/service.js");
  assert.equal(workArea([]), null);
  assert.equal(workArea([{ lat: null, lng: null }, { lat: 0, lng: 0 }]), null, "no location, or the 0,0 placeholder");
  // Three jobs around Cincinnati and one in Florida: the map stays in Cincinnati.
  assert.deepEqual(workArea([{ lat: 39.1, lng: -84.5 }, { lat: 39.2, lng: -84.6 }, { lat: 39.15, lng: -84.4 }, { lat: 27.9, lng: -82.4 }, { lat: null, lng: null }]), { lat: 39.125, lng: -84.45 });
});
