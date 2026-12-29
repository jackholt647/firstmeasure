import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// The demo company's time clock and payroll (development/demo-history/timesheets.ts): what Timesheets and Payroll show
// on every Suite copy.
const root = await mkdtemp(path.join(os.tmpdir(), "demo-timesheets-"));
Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", FIRSTMEASURE_DATA_ENVIRONMENT: "development", PLATFORM_STORAGE_ROOT: root, PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), SIGNUP_SANDBOX_STORAGE_ROOT: path.join(root, "signup_sandbox"), MESSAGING_STORAGE_ROOT: path.join(root, "messaging"), CHANNELS_STORAGE_ROOT: path.join(root, "channels"), CALLS_STORAGE_ROOT: path.join(root, "calls"), FIRSTMEASURE_STORAGE_ROOT: path.join(root, "fm"), PLATFORM_SESSION_SECRET: "demo-timesheets-test-secret", FIRSTMEASURE_DATABASE_MODE: "local", FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1" });

const ZONE = "America/New_York";
/** Thursday 1 PM in Cincinnati: a working day, so the lead is on the clock. */
const NOW = Date.parse("2026-12-03T18:00:00Z");
const DAY = 86_400_000;
const addresses = Array.from({ length: 397 }, (_, i) => ({ key: `cin-${i}`, address: `${100 + i} Example St, Cincinnati, OH 45248, USA`, lat: 39.1 + (i % 40) * 0.004, lng: -84.6 + (i % 37) * 0.005, squares: 18 + (i % 25) }));
/** One hourly group, as the demo company has it: its lead and two members. The second group has no hours. */
const PEOPLE = ["u_chris", "u_jamie", "u_dana"];
const CREWS = [{ memberIds: PEOPLE }, { memberIds: ["u_mateo", "u_ryan", "u_kevin"] }];
/** The weekly Friday schedule's pay dates (payroll/schedule.ts payrollOccurrences): paid on the day, cut off that day. */
const fridays = (from: string, count: number) => Array.from({ length: count }, (_, i) => { const day = new Date(Date.parse(`${from}T00:00:00Z`) + i * 7 * DAY).toISOString().slice(0, 10); return { pay_date: day, cutoff_at: `${day}T23:59:59.999-05:00` }; });

test("the demo time clock plan: six weeks of one group, every review state, pay runs, edge cases, deterministic", async () => {
  const { planDemoHistory } = await import("../development/demo-history/plan.js");
  const { planDemoTimesheets, timesheetPeople, _test } = await import("../development/demo-history/timesheets.js");
  const { distanceMeters } = await import("../payroll/time-clock-sources.js");
  const plans = planDemoHistory({ now: NOW, addresses });
  const people = timesheetPeople({ crews: CREWS });
  assert.deepEqual(people.map((p) => p.userId), PEOPLE, "one group, its lead and members");
  const payDates = fridays("2026-10-16", 10);
  const plan = planDemoTimesheets({ now: NOW, zone: ZONE, plans, people, payDates });
  assert.deepEqual(planDemoTimesheets({ now: NOW, zone: ZONE, plans, people, payDates }), plan, "deterministic");
  const { shifts, runs, weeks } = plan;
  assert.equal(weeks.length, 6);
  assert.equal(weeks[0], "2026-10-19");
  assert.ok(_test.holiday("2026-11-26") && _test.holiday("2026-11-27") && !_test.holiday("2026-11-25"), "Thanksgiving and the day after");
  assert.ok(!shifts.some((s) => s.date === "2026-11-26" || s.date === "2026-11-27"), "nobody clocks on Thanksgiving");
  for (const id of PEOPLE) assert.ok(shifts.filter((s) => s.userId === id).length >= 24, `${id} works most days`);
  assert.ok(shifts.every((s) => s.projectKey), "every shift is on a job");
  const byKey = new Map(plans.map((p) => [p.key, p]));
  for (const s of shifts) {
    const times = s.punches.map((p) => p.at);
    assert.deepEqual(times, times.slice().sort((a, b) => a - b), `${s.key} punches in order`);
    assert.ok(times.at(-1)! < NOW);
    const site = byKey.get(s.projectKey)!.address;
    const away = distanceMeters(s.punches[0] as never, { latitude: site.lat, longitude: site.lng })!;
    if (s.tags.includes("far")) assert.ok(away > 3_000, `far: ${away} m`);
    else assert.ok(away < 200, `${s.key} clocked in at the job (${away} m)`);
    for (const step of s.steps) assert.ok(step.at > times.at(-1)! && step.at < NOW, `${s.key} reviewed after it ended, before launch`);
  }
  const tagged = (tag: string) => shifts.filter((s) => s.tags.includes(tag));
  for (const tag of ["storm", "saturday", "short", "far", "forgot_out", "long", "no_break", "corrected", "corrected_after_pay", "offline", "no_location", "long_lunch", "auto_closed", "claim_open", "claim_location", "claim_kept", "claim_approved_edited", "on_the_clock"]) assert.ok(tagged(tag).length, `a ${tag} shift`);
  // Hours: most weeks a little over forty, the storm week well over, Thanksgiving week under.
  const hours = (s: (typeof shifts)[number]) => {
    const p = s.punches; const brk = p.find((x) => x.action === "break_start") && p.find((x) => x.action === "break_end") ? p.find((x) => x.action === "break_end")!.at - p.find((x) => x.action === "break_start")!.at : 0;
    return (p.at(-1)!.at - p[0]!.at - brk) / 3_600_000;
  };
  const weekHours = (id: string, week: string) => shifts.filter((s) => s.userId === id && s.week === week && s.review !== "active" && !s.tags.includes("forgot_out")).reduce((sum, s) => sum + hours(s), 0);
  assert.ok(weekHours("u_jamie", weeks[2]!) > 50, `storm week overtime: ${weekHours("u_jamie", weeks[2]!)}`);
  assert.ok(PEOPLE.some((id) => weeks.slice(0, 5).some((w, i) => i !== 2 && weekHours(id, w) > 40)), "an ordinary week with overtime");
  assert.ok(weekHours("u_chris", weeks[5]!) < 32, "Thanksgiving week is short");
  // Every state: approved, sent back, waiting, still on the clock.
  const state = (review: string) => shifts.filter((s) => s.review === review);
  assert.equal(state("rejected").length, 1);
  assert.match(state("rejected")[0]!.steps[0]!.note!, /lunch/i);
  // Forgotten clock-outs: one claim waits for an approver, one shift closed by the clock waits for the person.
  assert.deepEqual(state("clock_out_review").map((s) => s.tags.find((t) => t === "claim_open" || t === "auto_closed")).sort(), ["auto_closed", "claim_open"]);
  assert.deepEqual(tagged("claim_kept")[0]!.steps.map((s) => s.decision || s.action), ["claim", "reject", "approved"]);
  assert.deepEqual(tagged("claim_approved_edited")[0]!.steps.map((s) => s.decision || s.action), ["claim", "approve", "approved"]);
  assert.ok(tagged("claim_location")[0]!.track!.length > 50, "the tracker's day backs the claim");
  assert.ok(state("pending").length >= 7, "the current week and one held shift wait for approval");
  assert.ok(state("pending").some((s) => s.tags.includes("far")), "the far clock-in is held");
  assert.equal(state("active").length, 1, "the lead is on the clock today");
  assert.ok(shifts.filter((s) => s.week !== "2026-11-30" && s.review !== "active").every((s) => s.review !== "pending" || s.tags.includes("far")), "completed weeks are reviewed");
  const corrected = tagged("corrected_after_pay")[0]!;
  assert.deepEqual(corrected.steps.map((s) => s.action), ["approved", "corrected", "approved"]);
  assert.deepEqual(tagged("sent_back")[0]!.steps.map((s) => s.action), ["rejected", "corrected", "approved"]);
  // Pay runs: five paid Fridays and the next one waiting for the owner's approval.
  assert.deepEqual(runs.map((r) => `${r.pay_date} ${r.status}`), ["2026-10-30 paid", "2026-11-06 paid", "2026-11-13 paid", "2026-11-20 paid", "2026-11-27 paid", "2026-12-04 awaiting_approval"]);
  for (const r of runs) assert.ok(r.steps.every((s, i) => s.at < NOW && (!i || s.at > r.steps[i - 1]!.at)), `${r.pay_date} steps in order, before launch`);
  const paidAt = runs.find((r) => r.pay_date === "2026-11-27")!.steps.at(-1)!.at;
  assert.ok(corrected.week === "2026-11-16" && corrected.steps[1]!.at > paidAt, "corrected after its week was paid");
  assert.ok(corrected.steps[2]!.at < runs.at(-1)!.steps[0]!.at, "and before the waiting run was drafted");
  // Launched at night: nobody is on the clock. With no automatic clock-out, the forgotten one is still open.
  assert.equal(planDemoTimesheets({ now: Date.parse("2026-12-04T08:00:00Z"), zone: ZONE, plans, people, payDates }).shifts.filter((s) => s.review === "active").length, 0);
  assert.ok(planDemoTimesheets({ now: Date.parse("2026-12-04T08:00:00Z"), zone: ZONE, plans, people, payDates, autoCloseHours: 0 }).shifts.some((s) => s.review === "active" && s.tags.includes("open")));
  // A Saturday launch: last week was paid yesterday, so no run waits.
  assert.ok(planDemoTimesheets({ now: Date.parse("2026-12-05T15:00:00Z"), zone: ZONE, plans, people, payDates }).runs.every((r) => r.status === "paid"));
  // No jobs written yet (a test that writes a few projects): no shifts on jobs that do not exist.
  assert.ok(planDemoTimesheets({ now: NOW, zone: ZONE, plans, people, exists: () => false }).shifts.every((s) => !s.projectKey));
});

test("a launch at any time of the year plans whole shifts, for one group or several, and today's in the evening", async () => {
  const { planDemoHistory } = await import("../development/demo-history/plan.js");
  const { planDemoTimesheets } = await import("../development/demo-history/timesheets.js");
  const one = PEOPLE.map((userId) => ({ userId, crew: 0 }));
  const several = [...one, ...CREWS[1]!.memberIds.map((userId) => ({ userId, crew: 1 })), { userId: "u_frank", crew: null }];
  // Mid December the rained-out week is Thanksgiving's, and its short day has no lunch to forget a clock-out after.
  const plans = planDemoHistory({ now: 1797310052883, addresses });
  for (const now of [1797310052883, ...Array.from({ length: 27 }, (_, i) => Date.parse("2026-01-06T14:00:00Z") + i * 14 * DAY)]) {
    for (const people of [one, several]) {
      const { shifts } = planDemoTimesheets({ now, zone: ZONE, plans, people, payDates: [] });
      for (const s of shifts) assert.ok(s.punches[0]!.action === "clock_in" && s.punches.every((p) => p.action && Number.isFinite(p.at)), `${new Date(now).toISOString()} ${s.key}`);
      for (const member of people) assert.ok(shifts.some((s) => s.userId === member.userId), `${member.userId} has hours`);
    }
  }
  const evening = Date.parse("2026-12-29T00:30:00Z");
  const { shifts } = planDemoTimesheets({ now: evening, zone: ZONE, plans, people: several, payDates: [] });
  const today = shifts.filter((s) => s.date === "2026-12-28");
  assert.ok(today.length >= 5 && today.every((s) => s.review === "pending" && s.punches.at(-1)!.at < evening), "Monday evening: today's hours are in, waiting for approval");
});

test("the demo time clock is written through the clock, review and pay run writers at its own times, and safe to run again", { timeout: 600_000 }, async () => {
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
    // Payroll with pay runs, as the MVP runs it.
    await saveCapabilityValues(ORG, { "apps.crew": true, "crew.time_clock": true, "apps.payroll": true, "payroll.pay_runs": true, "crew.location_tracking": true,
      "crew.auto_clock_out_hours": 16, "crew.clock_out_claim_auto_accept": "location", "crew.clock_out_claim_tolerance_minutes": 15 });
    for (const id of ["u_morgan", ...PEOPLE]) await core.upsertDocument(ORG, "users", { id, data: { name: id, status: "active", worker_classification: "employee" } });
    const plans = planDemoHistory({ now: NOW, addresses });
    // The jobs the group worked on over the last two months, as the history writes them (with their map point).
    const recent = plans.filter((p) => p.work.some((w) => w.assignee.kind === "crew" && +new Date(w.end_at) > NOW - 60 * DAY && +new Date(w.start_at) < NOW));
    assert.ok(recent.length >= 3);
    for (const p of recent) await core.upsertDocument(ORG, "projects", { id: demoProjectId(ORG, p.key), data: { name: p.address.address, lat: p.address.lat, lng: p.address.lng } });
    // Pay: the sample rules, a weekly Friday schedule, and each person's hourly plan at their own rate (roofing-people.ts seedPay).
    await (await import("../payroll/sample-pay-rules.js")).seedSamplePayRules(ORG, { userId: ctx.userId });
    const schedule = await payStore.createPayrollSchedule(ORG, { name: "Weekly", recurrence: { frequency: "weekly", weekday: 5 }, timezone: ZONE } as never);
    for (const [index, id] of PEOPLE.entries()) {
      const span = { effective_from: "2026-01-01" };
      await payroll.savePaySetup(ORG, { payee: { type: "organization_user", id }, entries: [{ kind: "plan", plan_id: "hourly_staff", ...span }, { kind: "override", rule_id: "hourly_time_clock", params: { rate_cents: 2300 + index * 250 }, ...span }], schedules: [{ effective_from: "2026-01-01", earning_kind: "*", schedule_id: schedule.id }] }, { userId: ctx.userId });
    }
    const failures: Record<string, string> = {};
    const step = async <T>(name: string, run: () => Promise<T>) => { try { return await run(); } catch (error: any) { failures[name] ||= String(error?.code ? `${error.code}: ${error.message}` : error?.message || error); return undefined; } };
    const company = { ownerId: ctx.userId, officeManagerId: "u_morgan", crews: CREWS };
    const input = { ctx, now: NOW, zone: ZONE, plans, company, projectId: (key: string) => demoProjectId(ORG, key), step };
    const first = await writeDemoTimesheets(input) as any;
    assert.deepEqual(failures, {});
    assert.ok(first.written >= 80 && first.written === first.shifts, JSON.stringify(first));
    assert.equal(first.runs, 6, JSON.stringify(first.pay_runs));
    const shifts = (await clock.listCrewTimeShifts(ORG, { limit: 1000 })) as any[];
    assert.equal(shifts.length, first.shifts);
    assert.ok(!shifts.some((s) => ["u_mateo", "u_ryan", "u_kevin"].includes(s.user_id)), "the other group has no hours");
    assert.ok(shifts.every((s) => s.clocked_in_at < new Date(NOW).toISOString() && s.created_at < new Date(NOW).toISOString()), "every punch is dated in the past, by the writers themselves");
    const status = (state: string) => shifts.filter((s) => s.approval_status === state);
    assert.equal(status("active").length, 1);
    assert.equal(status("rejected").length, 1);
    assert.equal(status("rejected")[0].rejected_by_user_id, "u_morgan");
    assert.match(status("rejected")[0].manager_note, /lunch/i);
    // Forgotten clock-outs, as the time clock's own writers leave them (time-clock-edge-cases.md).
    const reviews = shifts.filter((s) => s.clock_out_review?.status).map((s) => `${s.clock_out_review.reason} ${s.clock_out_review.status} ${s.clock_out_review.evidence?.result || ""}`.trim()).sort();
    assert.deepEqual(reviews, ["auto_closed open", "claimed accepted supports", "claimed approved no_data", "claimed open no_data", "claimed rejected no_data"], reviews.join(", "));
    assert.equal(status("clock_out_review").length, 2, "a claim and an automatic clock-out wait");
    const auto = shifts.find((s) => s.clock_out_review?.reason === "auto_closed");
    assert.ok(auto.events.some((e: any) => e.action === "clock_out" && e.data?.automatic && e.data?.reason === "auto_clock_out"));
    const kept = shifts.find((s) => s.clock_out_review?.status === "rejected");
    assert.ok(kept.audit.some((a: any) => a.action === "clock_out_kept" && /6:20/.test(a.note)) && kept.approval_status === "approved");
    const edited = shifts.find((s) => s.clock_out_review?.status === "approved");
    assert.ok(edited.clock_out_review.decided_out_at !== edited.clock_out_review.claimed_out_at && edited.approval_status === "approved", "approved at another time than claimed");
    assert.ok(status("pending").length >= 7);
    assert.ok(status("approved").length > 60);
    const audited = shifts.filter((s) => (s.audit || []).some((a: any) => a.action === "corrected"));
    assert.equal(audited.length, 4, "three corrected by the office, one stop time taken on location");
    assert.ok(audited.every((s) => s.approval_status === "approved"));
    const offline = shifts.find((s) => s.events.some((e: any) => e.data?.time_source === "device"));
    assert.ok(offline, "a clock-out recorded at the phone's time");
    assert.ok(shifts.some((s) => s.events.some((e: any) => e.data?.location?.status === "unavailable")), "a punch with no location");

    // Pay runs: paid ones, and the next one waiting for the owner.
    const runs = (await payStore.listPayrollBatches(ORG, { schedule_id: schedule.id, limit: 50 })) as any[];
    const paid = runs.filter((r) => r.status === "paid");
    assert.equal(paid.length, 5, runs.map((r) => `${r.pay_date} ${r.status} ${r.approval?.status}`).join(", "));
    for (const r of paid) {
      assert.equal(r.approval?.status, "finalized", `${r.pay_date} approved and made final`);
      assert.ok(r.paid_at < new Date(NOW).toISOString() && r.items.length >= 3 && r.items.every((i: any) => i.status === "paid" && i.gross_cents > 50_000), `${r.pay_date} paid a week's hours to each`);
    }
    const waiting = runs.find((r) => r.pay_date === "2026-12-04")!;
    assert.equal(waiting.status, "draft");
    assert.equal(waiting.approval.status, "pending");
    assert.deepEqual(waiting.approval.requested_approvers.map((a: any) => a.user_id), [ctx.userId]);
    const ledger = (await payStore.listPayrollLedgerEntries(ORG, { limit: 5000 })) as any[];
    // Dana's clock-in fixed after her week was paid: the difference is back pay, in the waiting run.
    const backPay = ledger.filter((e) => e.payee?.id === "u_dana" && e.amount_cents > 0 && e.metadata?.back_pay);
    assert.equal(backPay.length, 1, "back pay for the corrected clock-in");
    assert.ok(backPay[0].amount_cents > 2_000 && backPay[0].amount_cents < 6_000, `about an hour's pay: ${backPay[0].amount_cents}`);
    const dana = waiting.items.find((i: any) => i.payee.id === "u_dana");
    assert.ok(dana && dana.gross_cents > backPay[0].amount_cents, "dana is in the waiting run, back pay included");
    const overtime = ledger.filter((e) => /overtime/.test(e.description || ""));
    assert.ok(overtime.length >= 4, `overtime lines: ${overtime.length}`);
    if (process.env.DEMO_TIMESHEETS_DEBUG) console.log(JSON.stringify({ first, runs: runs.map((r) => ({ pay_date: r.pay_date, status: r.status, approval: r.approval?.status, items: r.items.map((i: any) => `${i.payee.id} ${i.gross_cents} ${JSON.stringify(i.subgroup_totals)}`) })) }, null, 1));

    // Again: nothing new is clocked, reviewed, posted or run.
    const again = await writeDemoTimesheets(input) as any;
    assert.deepEqual(failures, {});
    assert.equal(again.written, 0);
    assert.equal(again.reviewed, 0);
    assert.equal(again.runs, 0);
    assert.equal((await clock.listCrewTimeShifts(ORG, { limit: 1000 })).length, shifts.length);
    assert.equal((await payStore.listPayrollLedgerEntries(ORG, { limit: 5000 })).length, ledger.length);
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});
