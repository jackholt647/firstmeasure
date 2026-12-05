import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// The demo company's time clock (development/demo-history/timesheets.ts): what Timesheets shows on every Suite copy.
const root = await mkdtemp(path.join(os.tmpdir(), "demo-timesheets-"));
Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", FIRSTMEASURE_DATA_ENVIRONMENT: "development", PLATFORM_STORAGE_ROOT: root, PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), SIGNUP_SANDBOX_STORAGE_ROOT: path.join(root, "signup_sandbox"), MESSAGING_STORAGE_ROOT: path.join(root, "messaging"), CHANNELS_STORAGE_ROOT: path.join(root, "channels"), CALLS_STORAGE_ROOT: path.join(root, "calls"), FIRSTMEASURE_STORAGE_ROOT: path.join(root, "fm"), PLATFORM_SESSION_SECRET: "demo-timesheets-test-secret", FIRSTMEASURE_DATABASE_MODE: "local", FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1" });

const ZONE = "America/New_York";
/** Thursday 1 PM in Cincinnati: a working day, so one foreman is on the clock. */
const NOW = Date.parse("2026-12-03T18:00:00Z");
const DAY = 86_400_000;
const addresses = Array.from({ length: 397 }, (_, i) => ({ key: `cin-${i}`, address: `${100 + i} Example St, Cincinnati, OH 45248, USA`, lat: 39.1 + (i % 40) * 0.004, lng: -84.6 + (i % 37) * 0.005, squares: 18 + (i % 25) }));
const PEOPLE = [["u_chris", 0], ["u_jamie", 0], ["u_dana", 0], ["u_mateo", 1], ["u_ryan", 1], ["u_kevin", 1]] as const;

test("the demo time clock plan: three weeks, reviewed like a real office, one far clock-in, deterministic", async () => {
  const { planDemoHistory } = await import("../development/demo-history/plan.js");
  const { planDemoTimesheets, timesheetPeople } = await import("../development/demo-history/timesheets.js");
  const { distanceMeters } = await import("../payroll/time-clock-sources.js");
  const plans = planDemoHistory({ now: NOW, addresses });
  const people = timesheetPeople({ crews: [{ memberIds: ["u_chris", "u_jamie", "u_dana"] }, { memberIds: ["u_mateo", "u_ryan", "u_kevin"] }, { memberIds: ["u_victor", "u_eli", "u_javier"] }] });
  assert.deepEqual(people.map((p) => [p.userId, p.crew]), PEOPLE.map(([id, crew]) => [id, crew]), "the first two groups, six hourly people");
  const shifts = planDemoTimesheets({ now: NOW, zone: ZONE, plans, people });
  assert.deepEqual(planDemoTimesheets({ now: NOW, zone: ZONE, plans, people }), shifts, "deterministic");
  const dates = [...new Set(shifts.map((s) => s.date))].sort();
  assert.ok(+new Date(dates.at(-1)!) - +new Date(dates[0]!) >= 14 * DAY, `about three weeks: ${dates[0]} to ${dates.at(-1)}`);
  for (const id of people.map((p) => p.userId)) assert.ok(shifts.filter((s) => s.userId === id).length >= 10, `${id} works most days`);
  assert.ok(shifts.every((s) => s.projectKey), "every shift is on a job");
  const byKey = new Map(plans.map((p) => [p.key, p]));
  const closed = shifts.filter((s) => s.review !== "active");
  for (const s of closed) {
    assert.deepEqual(s.punches.map((p) => p.action), ["clock_in", "break_start", "break_end", "clock_out"], "a lunch break every day");
    assert.deepEqual(s.punches.map((p) => p.at), s.punches.map((p) => p.at).slice().sort((a, b) => a - b));
    assert.ok(s.punches.at(-1)!.at < NOW);
    const site = byKey.get(s.projectKey)!.address;
    const away = distanceMeters(s.punches[0], { latitude: site.lat, longitude: site.lng })!;
    if (s.far) assert.ok(away > 3_000, `far: ${away} m`);
    else assert.ok(away < 200, `${s.key} clocked in at the job (${away} m)`);
  }
  assert.equal(shifts.filter((s) => s.far).length, 1, "one shift clocked in far from its job");
  const weeks = [...new Set(closed.map((s) => s.week))].sort();
  assert.ok(weeks.length >= 3);
  assert.ok(closed.filter((s) => s.week === weeks.at(-1)).every((s) => s.review === "pending"), "the latest week waits for review");
  assert.ok(closed.filter((s) => s.week !== weeks.at(-1)).every((s) => s.review === "approved" || s.review === "rejected"), "older weeks are reviewed");
  const rejected = shifts.filter((s) => s.review === "rejected");
  assert.equal(rejected.length, 1);
  assert.match(rejected[0]!.note!, /clock-out/i);
  for (const s of closed.filter((entry) => entry.reviewed_at)) assert.ok(s.reviewed_at! > s.punches.at(-1)!.at && s.reviewed_at! < NOW, "reviewed after the week, before launch");
  const active = shifts.filter((s) => s.review === "active");
  assert.equal(active.length, 1, "one foreman still on the clock");
  assert.deepEqual(active[0]!.punches.map((p) => p.action), ["clock_in"]);
  // Launched at night: nobody is on the clock.
  assert.equal(planDemoTimesheets({ now: Date.parse("2026-12-04T08:00:00Z"), zone: ZONE, plans, people }).filter((s) => s.review === "active").length, 0);
  // No jobs written yet (a test that writes a few projects): no shifts on jobs that do not exist.
  assert.ok(planDemoTimesheets({ now: NOW, zone: ZONE, plans, people, exists: () => false }).every((s) => !s.projectKey));
});

test("the demo time clock is written through the clock writers at its own times, reviewed, paid, and safe to run again", { timeout: 300_000 }, async () => {
  const core = await import("../platform/storage.js");
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await import("../platform/capability_defs.js");
  const { planDemoHistory } = await import("../development/demo-history/plan.js");
  const { demoProjectId } = await import("../development/demo-history/run.js");
  const { prepareDemoClock } = await import("../development/demo-history/clock.js");
  const { writeDemoTimesheets } = await import("../development/demo-history/timesheets.js");
  const clock = await import("../workforce/crew_storage.js");
  const payroll = await import("../payroll/pay-rules.js");
  const payStore = await import("../payroll/storage.js");
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  await prepareDemoClock();
  // A development sandbox organization, as the Suite launches one, acting as its owner (demo-history/worker.ts).
  const signup = await import("../signup-sandbox/service.js"); await signup.ensureSeedData();
  const { authContext: ctx } = await signup.createTestInstance("swf_instant_full_org");
  const ORG = ctx.orgId;
  try {
    // Timesheets without Payroll, as the demo company runs: the clock, the Timesheets app and its pay for hours.
    await saveCapabilityValues(ORG, { "apps.crew": true, "crew.time_clock": true, "apps.payroll": false, "apps.timesheets": true, "timesheets.hours_pay": true });
    for (const [id] of [["u_morgan"], ...PEOPLE]) await core.upsertDocument(ORG, "users", { id, data: { name: id, status: "active", worker_classification: "employee" } });
    const plans = planDemoHistory({ now: NOW, addresses });
    // The jobs the groups worked on over the last month, as the history writes them (with their map point).
    const recent = plans.filter((p) => p.work.some((w) => w.assignee.kind === "crew" && +new Date(w.end_at) > NOW - 35 * DAY && +new Date(w.start_at) < NOW));
    assert.ok(recent.length >= 3);
    for (const p of recent) await core.upsertDocument(ORG, "projects", { id: demoProjectId(ORG, p.key), data: { name: p.address.address, lat: p.address.lat, lng: p.address.lng } });
    // Pay: the sample rules, a weekly schedule, and each person's hourly plan at their own rate (roofing-people.ts seedPay).
    await (await import("../payroll/sample-pay-rules.js")).seedSamplePayRules(ORG, { userId: ctx.userId });
    const schedule = await payStore.createPayrollSchedule(ORG, { name: "Weekly", recurrence: { frequency: "weekly", weekday: 5 }, timezone: ZONE } as never);
    for (const [index, [id]] of PEOPLE.entries()) {
      const span = { effective_from: "2026-01-01" };
      await payroll.savePaySetup(ORG, { payee: { type: "organization_user", id }, entries: [{ kind: "plan", plan_id: "hourly_staff", ...span }, { kind: "override", rule_id: "hourly_time_clock", params: { rate_cents: 2300 + index * 250 }, ...span }], schedules: [{ effective_from: "2026-01-01", earning_kind: "*", schedule_id: schedule.id }] }, { userId: ctx.userId });
    }
    const failures: Record<string, string> = {};
    const step = async <T>(name: string, run: () => Promise<T>) => { try { return await run(); } catch (error: any) { failures[name] ||= String(error?.code ? `${error.code}: ${error.message}` : error?.message || error); return undefined; } };
    const company = { ownerId: ctx.userId, officeManagerId: "u_morgan", crews: [{ memberIds: ["u_chris", "u_jamie", "u_dana"] }, { memberIds: ["u_mateo", "u_ryan", "u_kevin"] }] };
    const input = { ctx, now: NOW, zone: ZONE, plans, company, projectId: (key: string) => demoProjectId(ORG, key), step };
    const first = await writeDemoTimesheets(input) as any;
    assert.deepEqual(failures, {});
    assert.ok(first.written >= 60 && first.written === first.shifts, JSON.stringify(first));
    assert.equal(first.far.length, 1);
    const shifts = (await clock.listCrewTimeShifts(ORG, { limit: 1000 })) as any[];
    assert.equal(shifts.length, first.shifts);
    assert.ok(shifts.every((s) => s.clocked_in_at < new Date(NOW).toISOString() && s.created_at < new Date(NOW).toISOString()), "every punch is dated in the past, by the writers themselves");
    assert.ok(shifts.every((s) => s.project_id && s.events.some((e: any) => e.data?.location?.status === "captured")), "on a job, with where the phone was");
    const status = (state: string) => shifts.filter((s) => s.approval_status === state).length;
    assert.equal(status("active"), 1);
    assert.equal(status("rejected"), 1);
    assert.ok(status("approved") > status("pending") && status("pending") >= 15);
    const rejected = shifts.find((s) => s.approval_status === "rejected");
    assert.equal(rejected.rejected_by_user_id, "u_morgan");
    assert.match(rejected.manager_note, /clock-out/i);
    // A planned 20-minute lunch can read 1,199 s: the writers keep punches a millisecond apart.
    assert.ok(shifts.filter((s) => s.status === "closed").every((s) => s.break_seconds >= 20 * 60 - 1 && s.worked_seconds > 6 * 3600), "a lunch break, and a working day");

    // The published time clock flags the far clock-in.
    const { timeClockExports } = await import("../payroll/time-clock-sources.js");
    const { userPublicationContext } = await import("../platform/publication/context.js");
    const rows = (await timeClockExports().time_shifts.list!(userPublicationContext(ctx), { provider: "payroll", export: "time_shifts" } as never, { limit: 1000 } as never)).items as any[];
    const far = rows.filter((row) => row.clock_in.distance_to_project_meters > 3_000);
    assert.equal(far.length, 1, "one shift clocked in several kilometers from its job");
    assert.ok(rows.filter((row) => row !== far[0]).every((row) => row.clock_in.distance_to_project_meters < 200));

    // The approved hours earned something, at each person's own rate.
    const ledger = (await payStore.listPayrollLedgerEntries(ORG, { limit: 5000 })) as any[];
    for (const [id] of PEOPLE) {
      const mine = ledger.filter((entry) => entry.payee?.id === id);
      assert.ok(mine.length >= 2 && mine.reduce((sum, entry) => sum + Number(entry.amount_cents || 0), 0) > 100_000, `${id} has hourly earnings (${mine.length})`);
    }

    // Again: nothing new is clocked, reviewed or posted.
    const again = await writeDemoTimesheets(input) as any;
    assert.deepEqual(failures, {});
    assert.equal(again.written, 0);
    assert.equal(again.reviewed, 0);
    assert.equal((await clock.listCrewTimeShifts(ORG, { limit: 1000 })).length, shifts.length);
    assert.equal((await payStore.listPayrollLedgerEntries(ORG, { limit: 5000 })).length, ledger.length);
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});
