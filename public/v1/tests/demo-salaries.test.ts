import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// The demo company's salaries, paid on every past pay date (development/demo-history/salaries.ts), so the first pay run
// someone drafts on a Suite copy holds only the days since the last one.
const root = await mkdtemp(path.join(os.tmpdir(), "demo-salaries-"));
Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", FIRSTMEASURE_DATA_ENVIRONMENT: "development", PLATFORM_STORAGE_ROOT: root, PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), SIGNUP_SANDBOX_STORAGE_ROOT: path.join(root, "signup_sandbox"), MESSAGING_STORAGE_ROOT: path.join(root, "messaging"), CHANNELS_STORAGE_ROOT: path.join(root, "channels"), CALLS_STORAGE_ROOT: path.join(root, "calls"), FIRSTMEASURE_STORAGE_ROOT: path.join(root, "fm"), PLATFORM_SESSION_SECRET: "demo-salaries-test-secret", FIRSTMEASURE_DATABASE_MODE: "local", FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1" });

const ZONE = "America/New_York";
/** Thursday 1 PM, December 3. */
const NOW = Date.parse("2026-12-03T18:00:00Z");

test("the salary plan: each past pay date drafted the day before, approved, final, paid on the day", async () => {
  const { planSalaryRuns } = await import("../development/demo-history/salaries.js");
  const runs = planSalaryRuns({ now: NOW, zone: ZONE, from: "2026-01-01", payDates: ["2026-01-15", "2026-11-30", "2026-12-15"] });
  assert.deepEqual(runs.map((r) => r.pay_date), ["2026-01-15", "2026-11-30"], "the next pay date is left to come");
  for (const run of runs) {
    assert.deepEqual(run.steps.map((s) => s.action), ["draft", "submit", "approve", "finalize", "paid"]);
    assert.ok(run.steps.every((s, i) => s.at < NOW && (!i || s.at > run.steps[i - 1]!.at)));
  }
});

test("salaried people are paid on every past pay date, through the pay engine, and once", { timeout: 600_000 }, async () => {
  const core = await import("../platform/storage.js");
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await import("../platform/capability_defs.js");
  const { prepareDemoClock } = await import("../development/demo-history/clock.js");
  const { writeDemoSalaryRuns } = await import("../development/demo-history/salaries.js");
  const payroll = await import("../payroll/pay-rules.js");
  const payStore = await import("../payroll/storage.js");
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  await prepareDemoClock();
  const signup = await import("../signup-sandbox/service.js"); await signup.ensureSeedData();
  const { authContext: ctx } = await signup.createTestInstance("swf_instant_full_org");
  const ORG = ctx.orgId;
  try {
    await saveCapabilityValues(ORG, { "apps.payroll": true, "payroll.pay_runs": true });
    for (const id of ["u_morgan", "u_gm", "u_books", "u_jamie"]) await core.upsertDocument(ORG, "users", { id, data: { name: id, status: "active", worker_classification: "employee" } });
    // As roofing-people.ts seedPay sets them up: salaried on the semi-monthly schedule, hourly on a weekly one.
    await (await import("../payroll/sample-pay-rules.js")).seedSamplePayRules(ORG, { userId: ctx.userId });
    const semi = await payStore.createPayrollSchedule(ORG, { name: "Semi-monthly", recurrence: { frequency: "semi_monthly", days: [15, -1], adjust: "previous_weekday" }, timezone: ZONE } as never);
    const weekly = await payStore.createPayrollSchedule(ORG, { name: "Weekly", recurrence: { frequency: "weekly", weekday: 5 }, timezone: ZONE } as never);
    const span = { effective_from: "2026-01-01" };
    for (const [id, annual] of [["u_gm", 105_000_00], ["u_books", 56_000_00]] as const) {
      await payroll.savePaySetup(ORG, { payee: { type: "organization_user", id }, entries: [{ kind: "plan", plan_id: "salaried", ...span }, { kind: "override", rule_id: "salary", params: { annual_cents: annual }, ...span }], schedules: [{ ...span, earning_kind: "*", schedule_id: semi.id }] }, { userId: ctx.userId });
    }
    await payroll.savePaySetup(ORG, { payee: { type: "organization_user", id: "u_jamie" }, entries: [{ kind: "plan", plan_id: "hourly_staff", ...span }, { kind: "override", rule_id: "hourly_time_clock", params: { rate_cents: 2600 }, ...span }], schedules: [{ ...span, earning_kind: "*", schedule_id: weekly.id }] }, { userId: ctx.userId });

    const failures: Record<string, string> = {};
    const step = async <T>(name: string, run: () => Promise<T>) => { try { return await run(); } catch (error: any) { failures[name] ||= String(error?.code ? `${error.code}: ${error.message}` : error?.message || error); return undefined; } };
    const input = { ctx, now: NOW, zone: ZONE, company: { ownerId: ctx.userId, officeManagerId: "u_morgan" }, step };
    const first = await writeDemoSalaryRuns(input) as any;
    assert.deepEqual(failures, {});
    // The sandbox's own people may be salaried too; ours are on the semi-monthly schedule.
    assert.ok(first.payees >= 2 && first.runs >= 22, JSON.stringify(first));

    const all = (await payStore.listPayrollBatches(ORG, { limit: 500 })) as any[];
    assert.ok(all.every((r) => r.status === "paid" && r.approval?.status === "finalized"), "paid, approved and final");
    assert.ok(all.every((r) => r.items.every((i: any) => i.payee.id !== "u_jamie")), "only the salaried");
    const runs = all.filter((r) => r.schedule_id === semi.id);
    assert.equal(runs.length, 22, "Jan 15 through Nov 30");
    assert.ok(runs.every((r) => ["u_gm", "u_books"].every((id) => r.items.some((i: any) => i.payee.id === id))), "both on every run");
    // A half-month of $105,000 is about $4,375; this one runs from the day the May run was drafted (May 28) to June 14.
    const gm = runs.find((r) => r.pay_date === "2026-06-15")!.items.find((i: any) => i.payee.id === "u_gm");
    assert.ok(gm.gross_cents > 400_000 && gm.gross_cents < 520_000, `a half-month: ${gm.gross_cents}`);
    // What is left for the next run: only the days since the last one was drafted (Nov 29).
    const open = ((await payStore.listPayrollLedgerEntries(ORG, { schedule_id: semi.id, state: "accrued", open_only: true, limit: 5000 })) as any[]).filter((e) => ["u_gm", "u_books"].includes(e.payee?.id));
    assert.ok(open.length <= 2 * 6, `open salary days: ${open.length}`);
    assert.ok(open.every((e) => e.eligible_at >= "2026-11-28"), "nothing older than the last run waits");

    const again = await writeDemoSalaryRuns(input) as any;
    assert.deepEqual(failures, {});
    assert.equal(again.runs, 0);
    assert.equal((await payStore.listPayrollBatches(ORG, { limit: 500 })).length, all.length);
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});
