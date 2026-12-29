/** One job, one answer: every screen, document and report that shows money says what financials/figures.ts and cashflow.ts worked out. */
import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { financialsOrg } from "./helpers/financials-org.js";
import { TODAY } from "./helpers/financials-fixture.js";

const org = "org_fin_agree", MAPLE = "fin_maple", today = TODAY;
let money: Awaited<ReturnType<typeof financialsOrg>>, reads: typeof import("../financials/reads.js");
before(async () => {
  money = await financialsOrg(org); reads = await import("../financials/reads.js");
  const { upsertPayrollLedgerEntry } = await import("../payroll/storage.js");
  const earned = (kind: string, state: string, amount_cents: number) => upsertPayrollLedgerEntry(org, { payee: { type: "organization_user", id: "fin_owner", name: "Riley Chen" }, kind, state, amount_cents, project_id: MAPLE, worked_at: "2026-07-08T18:00:00.000Z", eligible_at: "2026-07-10T00:00:00.000Z", source_event_id: `${kind}_${state}`, source_trigger_id: "test.manual" } as never);
  await earned("commission", "accrued", 60_000); await earned("commission", "projected", 25_000); await earned("hourly", "accrued", 84_000);
});
after(() => money.close());

test("the company list, the project, the documents and the job cost report give one cost and one profit, commission included", async () => {
  const { projectMoneySummary } = await import("../payments/storage.js"), { registerBuiltinDocumentWidgetResolvers } = await import("../documents/widgets/builtins.js"), { documentWidgetResolver } = await import("../documents/widgets/registry.js");
  registerBuiltinDocumentWidgetResolvers();
  const { figures } = await reads.readSummary(money.owner, { today, project_id: MAPLE }) as { figures: { cost_cents: number; profit_cents: number; cost_to_date_cents: number; costs: Array<{ key: string; label: string; planned_cents: number; actual_cents: number | null }> } };
  const cost = (key: string) => figures.costs.find((row) => row.key === key);
  assert.deepEqual([cost("commission")?.planned_cents, cost("commission")?.actual_cents], [85_000, 60_000]);
  assert.equal(cost("labor")?.actual_cents, 84_000);
  assert.equal(cost("material")?.actual_cents, 410_000, "the receipt on the list, once");
  assert.equal(figures.costs.reduce((total, row) => total + (row.actual_cents || 0), 0), figures.cost_to_date_cents);

  const job = (await reads.readJobs(money.owner, { today })).items.find((item) => item.id === MAPLE)!, summary = await projectMoneySummary(org, MAPLE);
  assert.deepEqual([job.cost_cents, job.profit_cents], [figures.cost_cents, figures.profit_cents]);
  assert.deepEqual([summary.forecast_expenses_cents, summary.forecast_profit_cents, summary.expenses_to_date_cents], [figures.cost_cents, figures.profit_cents, figures.cost_to_date_cents]);

  const document = (id: string) => documentWidgetResolver(id)!({ organizationId: org, document: { project_id: MAPLE }, params: {}, project: null, services: {} } as never, {}) as Promise<any>;
  const metrics = Object.fromEntries((await document("doc.money_metrics")).metrics.map((metric: any) => [metric.key, metric.amount_cents])), report = await document("doc.expense_breakdown");
  assert.deepEqual([metrics.cost_forecast, metrics.forecast_profit, metrics.expenses_to_date], [figures.cost_cents, figures.profit_cents, figures.cost_to_date_cents]);
  assert.deepEqual(report.rows.map((row: any) => [row.title, row.projected_cents, row.actual_cents]), figures.costs.map((row) => [row.label, row.planned_cents, row.actual_cents]));
  assert.deepEqual([report.totals.current_cents, report.totals.actual_cents], [figures.cost_cents, figures.cost_to_date_cents]);
});

test("expenses by month in Stats are what cash flow says left the bank", async () => {
  const { refreshOrganizationRecords } = await import("../stats/records.js"), { executeMetricSpec } = await import("../stats/metrics.js"), { closeStatsDatabase } = await import("../stats/storage.js");
  try {
    const now = new Date(`${today}T16:00:00.000Z`), refreshed = await refreshOrganizationRecords(org, { now });
    assert.equal(refreshed.kinds.expense?.error, undefined);
    const byMonth = await executeMetricSpec(org, { source: "expenses", agg: "sum", measure: "amount_cents", filters: [{ field: "status", op: "eq", value: "paid" }], time: { from: "2026-06-01", through: "2026-07-31", bucket: "month" } }, now);
    const { items } = await reads.readCashFlow(money.owner, { from: "2026-06-01", through: "2026-07-31", today, items: "period" }) as { items: Array<{ expected: boolean; direction: string; kind: string; date: string; amount_cents: number }> };
    const left = (month: string) => items.filter((item) => !item.expected && item.direction === "out" && !["refund", "dispute"].includes(item.kind) && item.date.startsWith(month)).reduce((total, item) => total + item.amount_cents, 0);
    assert.deepEqual(Object.fromEntries(byMonth.map((row) => [row.bucket, row.value])), { "2026-06": left("2026-06"), "2026-07": left("2026-07") });
    assert.ok(left("2026-07") > 0);
    const [waiting] = await executeMetricSpec(org, { source: "expenses", agg: "sum", measure: "balance_cents", time: { preset: "all_time" } }, now);
    assert.equal(waiting!.value, (await reads.readSummary(money.owner, { today })).figures.to_pay_cents, "a bill still to pay is a balance, in no month");
  } finally { await closeStatsDatabase(); }
});

test("payout fees and the payouts they came from are the same thirty days, by the day each arrived", async () => {
  const { upsertDocument } = await import("../platform/storage.js"), { financeSummary } = await import("../payments/payouts.js"), { addDays, dayIn } = await import("../financials/values.js");
  const on = dayIn(new Date().toISOString(), "America/New_York"), arrives = (id: string, days: number, fee_cents: number) => upsertDocument(org, "payment_payouts", { id, data: { id, status: "completed", amount_cents: 100_000 - fee_cents, fee_cents, created_at: `${addDays(on, -days - 5)}T15:00:00.000Z`, arrived_at: `${addDays(on, -days)}T16:00:00.000Z` } });
  await arrives("payout_first", 29, 3_000); await arrives("payout_before", 30, 9_000); await arrives("payout_now", 0, 2_000);
  const summary = await financeSummary(org), { records } = await reads.readRecords(money.owner, { today: on, types: ["payout"], from: summary.period.from, through: summary.period.through, limit: 200 } as never);
  assert.deepEqual(summary.period, { from: addDays(on, -29), through: on });
  assert.deepEqual(records.map((record) => record.id).filter((id) => /first|before|now/.test(id)).sort(), ["payout:payout_first", "payout:payout_now"]);
  assert.equal(summary.fees_30d_cents, 5_000);
  assert.equal(summary.paid_out_30d_cents, records.reduce((total, record) => total + (record.amount_cents || 0), 0));
});

test("a receipt is suggested for what is bought, never for the crew's work", async () => {
  const { suggestReceiptAttributions } = await import("../payments/expenses.js");
  const target = (target_key: string, resource_type: string, projected_cents: number, more = {}) => ({ target_key, resource_type, projected_cents, ...more }) as never;
  assert.deepEqual(suggestReceiptAttributions(200_000, [target("crew", "labor", 200_000), target("shingles", "material", 190_000)]), ["shingles"]);
  assert.deepEqual(suggestReceiptAttributions(200_000, [target("crew", "labor", 200_000), target("commission", "commission", 200_000), target("closed", "material", 200_000, { receipt_attribution_enabled: false })]), []);
});
