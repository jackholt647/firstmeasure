// Visit timers started and stopped by location (docs/architecture/assignee-tracking.md, "Visit timers").
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import type { Point } from "../assignee-tracking/core.js";
import type { TimerCandidate } from "../assignee-tracking/visit-timers.js";

// Storage points at a temporary folder before anything that opens it is loaded.
const storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-visit-timers-test-"));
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
const { applyTimerDecision, decideVisitTimers, visitTimingOf } = await import("../assignee-tracking/visit-timers.js");
const { appointmentConfigurationSchema } = await import("../appointments/planning-contracts.js");

type Json = Record<string, any>;
const SITE = { lat: 40.0, lng: -75.0 };
const T0 = Date.parse("2026-12-04T14:00:00Z");
const north = (meters: number) => ({ lat: SITE.lat + meters / 111_195, lng: SITE.lng });
const at = (where: { lat: number; lng: number }, fromMs: number, minutes: number, everyS = 30): Point[] => {
  const out: Point[] = [];
  for (let s = 0; s <= minutes * 60; s += everyS) out.push({ t: fromMs + s * 1000, lat: where.lat, lng: where.lng, acc: 8 });
  return out;
};
const candidate = (id: string, over: Partial<TimerCandidate> = {}): TimerCandidate => ({
  project_id: "p1", event_id: id, title: id, start_ms: T0, end_ms: T0 + 3_600_000, lat: SITE.lat, lng: SITE.lng, timer: {}, completed_ms: null, ...over
});

test("an appointment type's visit timing is manual unless it says location or both", () => {
  assert.equal(visitTimingOf({}), "manual");
  assert.equal(visitTimingOf({ appointment_configuration: { visit_timing: "location" } }), "location");
  assert.equal(visitTimingOf({ appointment_configuration: { visit_timing: "both" } }), "both");
  assert.equal(visitTimingOf({ appointment_configuration: { visit_timing: "gps" } }), "manual");
  const parsed = appointmentConfigurationSchema.parse({ title: "Repair", visit_timing: "location" });
  assert.equal(parsed.visit_timing, "location");
  assert.equal(appointmentConfigurationSchema.parse({ title: "Repair" }).visit_timing, undefined, "absent is manual");
  assert.throws(() => appointmentConfigurationSchema.parse({ title: "Repair", visit_timing: "sometimes" }));
});

test("arriving needs a minute inside; leaving is known after five minutes outside", () => {
  const drive = at(north(2000), T0 - 10 * 60_000, 9);
  const inside = at(north(40), T0, 30);
  const outside = at(north(1500), T0 + 31 * 60_000, 3);
  // Inside for half an hour, then only three minutes away: arrived, not yet left.
  let outcome = decideVisitTimers([candidate("e1")], [...drive, ...inside, ...outside], { radius_m: 150 });
  assert.equal(outcome.decisions.length, 1);
  assert.equal(outcome.decisions[0]!.arrive!.at, new Date(T0).toISOString(), "the time they got there, not when the batch came");
  assert.equal(outcome.decisions[0]!.leave, undefined);
  // Away for longer than five minutes: left at the last fix inside.
  const away = at(north(1500), T0 + 31 * 60_000, 8);
  outcome = decideVisitTimers([candidate("e1")], [...drive, ...inside, ...away], { radius_m: 150 });
  assert.equal(outcome.decisions[0]!.leave!.at, new Date(T0 + 30 * 60_000).toISOString());
  // A running timer only gets its stop.
  outcome = decideVisitTimers([candidate("e1", { timer: { arrived_at: new Date(T0).toISOString(), arrived_by: "person" } })], [...inside, ...away], { radius_m: 150 });
  assert.equal(outcome.decisions[0]!.arrive, undefined);
  assert.ok(outcome.decisions[0]!.leave);
  // Thirty seconds inside is passing by.
  outcome = decideVisitTimers([candidate("e1")], [...drive, ...at(north(40), T0, 0.5), ...away], { radius_m: 150 });
  assert.equal(outcome.decisions.length, 0);
});

test("a visit outside its time, completed first, or one of two at the same place is not started by location", () => {
  const stay = [...at(north(40), T0, 20), ...at(north(1500), T0 + 21 * 60_000, 8)];
  // Six hours before the appointment.
  assert.equal(decideVisitTimers([candidate("e1", { start_ms: T0 + 6 * 3_600_000, end_ms: T0 + 7 * 3_600_000 })], stay, { radius_m: 150 }).decisions.length, 0);
  // Completed by a press before they left: the press stopped it.
  const done = decideVisitTimers([candidate("e1", { timer: { arrived_at: new Date(T0).toISOString() }, completed_ms: T0 + 10 * 60_000 })], stay, { radius_m: 150 });
  assert.equal(done.decisions.length, 0);
  // Two visits there that have not started: the person chooses by pressing.
  const two = decideVisitTimers([candidate("e1"), candidate("e2", { start_ms: T0 + 30 * 60_000 })], stay, { radius_m: 150 });
  assert.equal(two.decisions.length, 0);
  assert.deepEqual(two.ambiguous[0]!.event_ids.sort(), ["e1", "e2"]);
  // Once they pressed one, the stay is that one's.
  const chose = decideVisitTimers([candidate("e1", { timer: { arrived_at: new Date(T0).toISOString(), arrived_by: "person" } }), candidate("e2")], stay, { radius_m: 150 });
  assert.equal(chose.decisions.length, 1);
  assert.equal(chose.decisions[0]!.event_id, "e1");
});

test("the first arrival moves the visit on; each person keeps their own timer", () => {
  const decision = { project_id: "p1", event_id: "e1", arrive: { at: "2026-12-04T14:00:00.000Z", point: { lat: 40, lng: -75, acc: 8 } } };
  const first = applyTimerDecision({ status: "scheduled" }, "u1", decision, "2026-12-04T14:05:00.000Z");
  assert.equal(first.firstArrival, true);
  assert.equal(first.state!.status, "arrived");
  assert.equal(first.state!.arrived_at, "2026-12-04T14:00:00.000Z");
  assert.deepEqual([...(first.state!.completed_step_ids as string[])].sort(), ["arrived", "en_route"]);
  assert.equal((first.state!.step_results as Json).en_route.skipped, true, "no on-my-way text after they arrived");
  const second = applyTimerDecision(first.state, "u2", { ...decision, arrive: { ...decision.arrive, at: "2026-12-04T14:03:00.000Z" } }, "2026-12-04T14:06:00.000Z");
  assert.equal(second.firstArrival, false);
  assert.equal(second.state!.arrived_at, "2026-12-04T14:00:00.000Z", "the visit started with the first");
  assert.equal((second.state!.timers as Json).u2.arrived_at, "2026-12-04T14:03:00.000Z");
  assert.equal((second.state!.timers as Json).u1.arrived_by, "location");
  assert.equal(applyTimerDecision(second.state, "u2", decision, "2026-12-04T14:07:00.000Z").state, null, "a second run changes nothing");
});

// End to end through the phone's upload ---------------------------------------------------------------------------

let app: any = null;
function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}
function client() {
  let cookie = "", csrf = "";
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await app.inject({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && method !== "GET" ? { "x-platform-csrf": csrf } : {}) } });
    const session = readCookie(response.headers["set-cookie"], "fm_platform_session"), csrfCookie = readCookie(response.headers["set-cookie"], "fm_platform_session_csrf");
    if (session || csrfCookie) {
      cookie = [session || cookie.split("; ").find((p) => p.startsWith("fm_platform_session=")) || "", csrfCookie || cookie.split("; ").find((p) => p.startsWith("fm_platform_session_csrf=")) || ""].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request };
}

before(async () => {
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

test("a location-timed visit starts when the phone arrives and stops when it leaves; the day shows both", async () => {
  const owner = client();
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await owner.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `visit-timer-owner-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Timer Owner", company: "Timer Org", organization_id: `org_timer_${suffix}`
  });
  const orgId = String(registered.organization.id);
  await enableExpandedPlatformFixture(orgId);
  const storage = await import("../platform/storage.js");
  await storage.saveGlobal(orgId, { data: { app_flags: {
    platform: { expanded_access: true, money: true }, apps: { payroll: true, crew: true }, crew: { time_clock: true, receipts: true, location_tracking: true }
  } } }, { replace: false });
  const email = `visit-timer-member-${suffix}@example.test`, password = "visit timer member password";
  const created = await owner.request("POST", `/v1/platform/organizations/${orgId}/users`, { data: { email, password, name: "Robin Repair", status: "active", role: "viewer", send_invite: false } });
  const memberId = String(created.document.id);
  await owner.request("PATCH", `/v1/workforce/organizations/${orgId}/users/${memberId}/profile`, { access_role_ids: ["crew_member"] });
  const member = client();
  await member.request("POST", "/v1/platform/auth/login", { email, password, organization_id: orgId });

  const now = Date.now();
  const event = (id: string, timing: string) => ({
    id, title: `Repair ${id}`, type: "appointment", event_type_default_id: "appointment", status: "scheduled",
    start_at: new Date(now - 15 * 60_000).toISOString(), end_at: new Date(now + 60 * 60_000).toISOString(),
    assigned_user_ids: [memberId], assigned_user_id: memberId, resource_refs: [{ kind: "organization_user", id: memberId }],
    appointment_configuration: { title: "Repair", visit_timing: timing }
  });
  await storage.upsertDocument(orgId, "projects", { id: "proj_timer", data: { title: "Timer job", address: "1 Main St", lat: SITE.lat, lng: SITE.lng, status: "active", events: [event("ev_loc", "location")] } });
  await storage.upsertDocument(orgId, "projects", { id: "proj_manual", data: { title: "Manual job", address: "9 Far Rd", lat: SITE.lat + 0.05, lng: SITE.lng, status: "active", events: [event("ev_man", "manual")] } });

  const me = `/v1/workforce/organizations/${orgId}/crew/me`;
  await member.request("POST", `${me}/time-clock/actions`, { action: "clock_in" });
  const send = (id: string, points: Point[]) => member.request("POST", `${me}/location-points`, {
    batch_id: id, device: { id: "device-t", platform: "android", app_version: "1.0.10", os_version: "15" },
    permission: { foreground: "granted", background: "granted", precise: true, services_enabled: true, changed_at: now }, points
  });
  const { resetVisitTimerThrottle } = await import("../assignee-tracking/visit-timers.js");
  const start = now + 1000;
  // Drive in, then four minutes on site.
  await send("lb_t_1", [...at(north(1500), start, 1.5, 15), ...at(north(30), start + 2 * 60_000, 2)]);
  const read = async (id: string) => ((await storage.readDocument(orgId, "projects", id)) as Json).data.events[0];
  let visit = await read("proj_timer");
  assert.equal(visit.visit_state.status, "arrived");
  assert.equal(visit.visit_state.timers[memberId].arrived_by, "location");
  assert.equal(visit.visit_state.timers[memberId].arrived_at, new Date(start + 2 * 60_000).toISOString());
  assert.ok(!visit.visit_state.timers[memberId].left_at);
  assert.equal((await read("proj_manual")).visit_state, undefined, "a manual visit is never started by location");

  // Gone for over five minutes: stopped at the last fix on site.
  resetVisitTimerThrottle();
  await send("lb_t_2", at(north(1500), start + 4.5 * 60_000, 5.25));
  visit = await read("proj_timer");
  assert.equal(visit.visit_state.timers[memberId].left_by, "location");
  assert.equal(visit.visit_state.timers[memberId].left_at, new Date(start + 4 * 60_000).toISOString());
  assert.equal(visit.visit_state.status, "arrived", "leaving stops the timer; it does not complete the visit");

  const zone = "UTC";
  const date = new Date(now).toISOString().slice(0, 10);
  const day = await owner.request("GET", `/v1/payroll/organizations/${orgId}/tracking/day?date=${date}&tz=${zone}`);
  const person = day.people.find((p: Json) => p.user_id === memberId);
  assert.equal(person.visit_timers.length, 1);
  assert.equal(person.visit_timers[0].timing, "location");
  assert.equal(person.visit_timers[0].duration_s, 120);
  const kinds = person.events.filter((e: Json) => e.kind.startsWith("visit_"));
  assert.deepEqual(kinds.map((e: Json) => [e.kind, e.automatic, e.located]), [["visit_start", true, "device"], ["visit_stop", true, "device"]]);
});
