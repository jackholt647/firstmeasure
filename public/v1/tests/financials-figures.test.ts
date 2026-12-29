/** The one calculation of owed, collected, cost and profit (financials/figures.ts), on facts written by hand. */
import assert from "node:assert/strict";
import test from "node:test";

import { companyFigures, projectCosts, projectFigures, receivables } from "../financials/figures.js";
import type { ProjectMoney } from "../financials/facts.js";
import { jobRow } from "../financials/jobs.js";
import { TODAY, amount, bill, invoice, job, list, on, paid, pay, receipt, refund, row } from "./helpers/financials-facts.js";

const figures = (parts: Partial<Record<keyof ProjectMoney, unknown>>, open = true) => projectFigures(job(parts, open), TODAY);

test("a draft's own extra item is not to invoice until it is sent, so the contract still adds up", () => {
  const obligations = [amount(300_000, { id: "deposit" }), amount(700_000, { id: "final" })], draft = invoice("inv", 325_000, ["deposit"], { status: "draft", supplemental_receivable_cents: 25_000 });
  const now = figures({ obligations, invoices: [draft] });
  assert.deepEqual([now.contract_cents, now.to_invoice_cents], [1_000_000, 1_000_000]);
});

test("one small cost on a job nobody planned is what was spent so far, not what the job costs", () => {
  const parts = { obligations: [amount(210_000)], receipts: [receipt(8_050)] }, now = figures(parts);
  assert.deepEqual([now.so_far, now.profit_cents, now.margin], [true, 201_950, null]);
  assert.deepEqual([figures(parts, false).so_far, figures(parts, false).margin], [false, 0.962], "finished: that is what it cost");
  const planned = figures({ ...parts, lists: [list("shingles", 100_000)] });
  assert.deepEqual([planned.so_far, planned.margin], [false, 0.485]);
  assert.equal(figures({ obligations: parts.obligations }).so_far, false, "no cost at all is not known");
});

test("a list, its bill and its receipt are one purchase", () => {
  const lists = [list("shingles", 400_000)];
  assert.equal(figures({ lists }).cost_cents, 400_000, "only planned");
  assert.equal(figures({ lists }).cost_to_date_cents, null, "nothing recorded yet is not known, never zero");
  const all = figures({ lists, payables: [bill(410_000, { expense_target_keys: on("shingles") })], receipts: [receipt(410_000, { target_keys: on("shingles") })] });
  assert.equal(all.cost_to_date_cents, 410_000);
  assert.equal(all.cost_cents, 410_000);
  const higher = figures({ lists, payables: [bill(410_000, { expense_target_keys: on("shingles") })], receipts: [receipt(425_000, { target_keys: on("shingles") })] });
  assert.equal(higher.cost_to_date_cents, 425_000, "the larger side of the two");
  const other = figures({ lists, payables: [bill(410_000, { expense_target_keys: on("shingles") })], receipts: [receipt(6_000, { target_keys: on("shingles"), vendor_name: "Home Depot" })] });
  assert.equal(other.cost_to_date_cents, 416_000, "another supplier's receipt is another purchase");
});

test("work listed without a price is said, and there is no margin while there is", () => {
  const obligations = [amount(1_000_000)], materials = { ...list("shingles", 0), items: 12 }, labor = { ...list("crew", 200_000), resource_type: "labor", items: 3 };
  const some = figures({ obligations, lists: [materials, labor] });
  assert.deepEqual([some.unpriced, some.cost_cents, some.profit_cents, some.margin], [[{ key: "material", label: "Materials" }], 200_000, 800_000, null]);
  assert.deepEqual(figures({ obligations, lists: [{ ...materials, items: 0 }, labor] }).unpriced, [], "an empty list is nothing to buy");
  const bought = figures({ obligations, lists: [materials, labor], payables: [bill(300_000, { expense_target_keys: on("shingles") })] });
  assert.deepEqual([bought.unpriced, bought.margin], [[], 0.5], "a bill says what they came to");
  assert.deepEqual(figures({ obligations, lists: [materials, labor], payables: [bill(300_000)] }).unpriced, [], "filed on no list, it is still what materials cost");
});

test("a bill and a receipt filed on no list are one purchase when supplier and amount agree", () => {
  const payables = [bill(50_000)];
  assert.equal(figures({ payables, receipts: [receipt(50_000)] }).cost_to_date_cents, 50_000);
  assert.equal(figures({ payables, receipts: [receipt(20_000)] }).cost_to_date_cents, 70_000);
  assert.equal(figures({ payables, receipts: [receipt(50_000, { vendor_name: "Home Depot" })] }).cost_to_date_cents, 100_000);
});

test("papers that are not a cost of the job are left out", () => {
  const kept = receipt(10_000);
  assert.equal(figures({ receipts: [kept, receipt(5_000, { status: "ready" }), receipt(5_000, { status: "void" }), receipt(5_000, { credit: true }), receipt(5_000, { currency: "CAD" })] }).cost_to_date_cents, 10_000);
  assert.equal(figures({ receipts: [kept], payables: [bill(5_000, { status: "void" }), bill(10_000, { kind: "reimbursement", vendor: { name: "Riley Chen" }, metadata: { receipt_id: kept.id } })] }).cost_to_date_cents, 10_000, "paying someone back for a counted receipt");
  assert.equal(figures({ payroll: [pay("labor", 80_000)], payables: [bill(80_000, { kind: "contractor_payroll" })] }).cost_to_date_cents, 80_000, "a pay run's bill is the pay already counted");
});

test("pay counts when it is earned, and expected commission adds what payroll still projects", () => {
  const result = figures({ obligations: [amount(1_000_000)], lists: [list("crew", 200_000, { resource_type: "labor" })], payroll: [pay("labor", 150_000), pay("commission", 30_000), pay("commission", 20_000, "projected")] });
  assert.equal(result.cost_to_date_cents, 180_000);
  assert.equal(result.cost_cents, 250_000, "labor stays at its plan until more is earned, commission is earned plus projected");
  assert.deepEqual(result.costs.map((cost) => [cost.key, cost.actual_cents, cost.expected_cents]), [["labor", 150_000, 200_000], ["commission", 30_000, 50_000]]);
  assert.equal(result.profit_cents, 750_000);
  const typed = figures({ lists: [list("crew", 200_000, { resource_type: "labor" })], overrides: [{ target_key: "scope_resource_list:crew", actual_cents: 170_000, active: true }], payroll: [pay("labor", 150_000)] });
  assert.equal(typed.cost_to_date_cents, 170_000, "labor typed on the list and the pay earned for it are the same work");
});

test("an expense is a cost of the day it was spent, not of the day it was changed", () => {
  const spent = { id: "gas", title: "Gas", category: "fuel", status: "active", actual_override_cents: 4_300, spent_at: "2026-06-30T00:00:00.000Z", updated_at: "2026-07-09T15:00:00.000Z" };
  assert.deepEqual(projectCosts(job({ expenses: [spent] })).movements.map((item) => [item.day, item.cents]), [["2026-06-30", 4_300]]);
});

test("a typed actual stands until receipts are filed, and is never below the bills", () => {
  const typed = { lists: [list("shingles", 400_000)], overrides: [{ target_key: "scope_resource_list:shingles", actual_cents: 380_000, active: true }] };
  assert.equal(figures(typed).cost_cents, 380_000);
  assert.equal(figures({ ...typed, payables: [bill(395_000, { expense_target_keys: on("shingles") })] }).cost_cents, 395_000);
  assert.equal(figures({ ...typed, receipts: [receipt(390_000, { target_keys: on("shingles") })] }).cost_cents, 390_000);
});

test("what is planned counts while the job is open, and what was recorded once it is closed", () => {
  const parts = { lists: [list("shingles", 400_000)], receipts: [receipt(300_000, { target_keys: on("shingles") })] };
  assert.equal(figures(parts).cost_cents, 400_000);
  assert.equal(figures(parts, false).cost_cents, 300_000);
});

test("a paid job with no costs recorded says its costs are unknown", () => {
  const result = figures({ obligations: [amount(300_000, { allocated_cents: 300_000, status: "paid" })], payments: [paid(300_000)] });
  assert.equal(result.collected_cents, 300_000);
  assert.deepEqual([result.cost_known, result.cost_cents, result.cost_to_date_cents, result.profit_cents, result.profit_to_date_cents, result.margin], [false, null, null, null, null, null]);
  const onlyCommission = figures({ payments: [paid(300_000)], payroll: [pay("commission", 30_000)] });
  assert.deepEqual([onlyCommission.cost_known, onlyCommission.profit_cents], [false, null], "commission alone is not knowing the cost");
});

test("a job is finished when it is closed, or when the work is over and all of its money came and went", () => {
  const parts = { obligations: [amount(300_000, { allocated_cents: 300_000, status: "paid" })], payments: [paid(300_000)] };
  const state = (more: object = {}, end = "2026-07-10", open = true) => { const money = job({ ...parts, ...more }, open); money.project!.window = { start: end, end, deliveries: [], scheduled: !!end }; return jobRow(money, TODAY).state; };
  assert.equal(state(), "closed");
  assert.equal(state({}, ""), "closed", "never scheduled, and paid in full");
  assert.equal(state({}, "2026-07-20"), "open", "paid ahead, the work is still to come");
  assert.equal(state({ payables: [bill(50_000)] }), "open", "a bill is still to pay");
  assert.equal(state({ obligations: [...parts.obligations, amount(10_000)] }), "open", "the customer still owes");
  assert.equal(state({ obligations: [], payments: [] }), "open", "no money yet");
  assert.equal(state({ obligations: [], payments: [] }, "2026-07-10", false), "closed");
});

test("a refund lowers what was collected and is not a cost", () => {
  const whole = paid(500_000, { id: "pay_1", status: "partially_refunded", refunded_cents: 40_000 });
  const result = figures({ payments: [whole, refund("pay_1", 40_000)], disbursements: [row({ kind: "customer_refund", amount_cents: 40_000, status: "paid" })], receipts: [receipt(10_000)] });
  assert.equal(result.collected_cents, 460_000, "said by the payment and by its refund record, counted once");
  assert.equal(result.cost_to_date_cents, 10_000);
  const failed = figures({ payments: [paid(500_000, { id: "pay_2" }), refund("pay_2", 40_000, { status: "failed" })] });
  assert.equal(failed.collected_cents, 500_000, "a refund that failed gave nothing back");
  const voided = figures({ payments: [paid(500_000, { id: "pay_3", status: "voided" }), refund("pay_3", 500_000, {}, { void: true })] });
  assert.equal(voided.collected_cents, 0, "a charge voided before it settled never came");
});

test("only money that came counts as collected", () => {
  const result = figures({ payments: [paid(100_000), paid(200_000, { status: "pending" }), paid(200_000, { status: "failed" }), paid(200_000, { status: "returned" }), paid(200_000, { status: "voided" }), paid(200_000, { kind: "provider_payment", metadata: { provider_unmatched: true } })] });
  assert.equal(result.collected_cents, 100_000);
  const lost = figures({ payments: [paid(100_000, { id: "pay_4" })], disputes: [row({ transaction_id: "pay_4", amount_cents: 100_000, status: "lost", closed_date: "2026-07-12" }), row({ amount_cents: 9_000, status: "open" })] });
  assert.equal(lost.collected_cents, 0, "a lost dispute takes the money back, an open one does not yet");
});

test("owed is what has been asked for and is still open", () => {
  const obligations = [amount(500_000, { id: "a", allocated_cents: 200_000, status: "partially_paid" }), amount(300_000, { id: "b" }), amount(100_000, { id: "c", due_at: "2026-07-01T12:00:00.000Z" }), amount(90_000, { id: "d", due_rule: "node", due_at: "2026-07-01T12:00:00.000Z" })];
  const invoices = [invoice("inv_a", 500_000, ["a"], { due_date: "2026-07-10" }), invoice("inv_b", 300_000, ["b"], { status: "draft" })];
  const result = figures({ obligations, invoices });
  assert.equal(result.contract_cents, 990_000);
  assert.equal(result.owed_cents, 400_000, "the open invoice and the amount whose agreed day passed; not the draft, not the milestone");
  assert.equal(result.overdue_cents, 400_000);
  assert.equal(result.draft_cents, 300_000);
  assert.equal(result.to_invoice_cents, 490_000);
  assert.equal(result.remaining_cents, 790_000);
  const { scheduled } = receivables(job({ obligations, invoices }), TODAY);
  assert.deepEqual(scheduled.map((item) => [item.state, item.days_late]), [["overdue", 14], ["ready", 0]], "a milestone reached is ours to invoice, never late");
});

test("a schedule a newer one replaced and voided amounts are not in the contract", () => {
  const schedules = [row({ id: "old", status: "superseded" })];
  const parts = { schedules, obligations: [amount(100_000, { id: "a", schedule_id: "old" }), amount(120_000, { id: "b" }), amount(70_000, { status: "void" })] };
  assert.equal(figures(parts).contract_cents, 120_000);
  assert.equal(figures({ ...parts, invoices: [invoice("inv_a", 100_000, ["a"])] }).contract_cents, 220_000, "unless an invoice still bills it");
});

test("credits lower what is owed and earned, retainage waits, sales tax is not ours", () => {
  const credited = figures({
    obligations: [amount(100_000, { id: "a", allocated_cents: 10_000, credited_cents: 10_000 })], invoices: [invoice("inv_a", 100_000, ["a"])], receipts: [receipt(20_000)],
    credits: [row({ kind: "credit", status: "applied", amount_cents: 10_000, applications: [{ invoice_id: "inv_a", amount_cents: 10_000 }] }), row({ status: "void", amount_cents: 50_000 })]
  });
  assert.deepEqual([credited.owed_cents, credited.collected_cents, credited.credited_cents, credited.profit_cents], [90_000, 0, 10_000, 70_000]);
  const held = figures({ obligations: [amount(90_000, { id: "a" }), amount(10_000, { id: "r", due_rule: "retainage", metadata: { retainage_of: "inv_a" } })], invoices: [invoice("inv_a", 100_000, ["a"], { retained_cents: 10_000 })] });
  assert.deepEqual([held.contract_cents, held.owed_cents, held.retained_cents, held.to_invoice_cents], [100_000, 90_000, 10_000, 0]);
  const taxed = figures({ obligations: [amount(107_500, { id: "a", allocated_cents: 107_500, status: "paid" })], invoices: [invoice("inv_a", 107_500, ["a"], { tax_cents: 7_500, status: "paid" })], payments: [paid(107_500)], receipts: [receipt(40_000)] });
  assert.deepEqual([taxed.profit_cents, taxed.profit_to_date_cents, taxed.margin], [60_000, 60_000, 0.6]);
});

test("cost kinds add up to the whole", () => {
  const money = job({ lists: [list("a", 100_001), list("b", 50_000, { resource_type: "labor" })], receipts: [receipt(99_999, { target_keys: [...on("a"), ...on("b")] })], payables: [bill(7_777, { kind: "subcontractor" })] });
  const costs = projectCosts(money);
  assert.equal(costs.rows.reduce((total, cost) => total + (cost.actual_cents || 0), 0), costs.to_date_cents);
  assert.equal(costs.movements.reduce((total, movement) => total + movement.cents, 0), costs.to_date_cents);
  assert.equal(costs.to_date_cents, 107_776);
});

test("a category of its own is a cost of its own, and one a job is planned in is part of that", () => {
  const categories = ["permits", "subcontractors", "reimbursement", "materials_mine"].map((id) => ({ id, label: id === "permits" ? "Permits" : id, built_in: id !== "materials_mine" }));
  const rows = projectCosts(job({ categories, payables: ["permits", "subcontractors", "reimbursement", "materials_mine", "unheard_of"].map((category, at) => bill(1_000 + at, { category })) })).rows;
  assert.deepEqual(rows.map((row) => [row.key, row.actual_cents]), [["labor", 1_001], ["materials_mine", 1_003], ["other", 2_006], ["permits", 1_000]].sort((a, b) => rows.findIndex((row) => row.key === a[0]) - rows.findIndex((row) => row.key === b[0])));
  assert.equal(rows.find((row) => row.key === "permits")?.label, "Permits");
});

const kinds = (parts: Partial<Record<keyof ProjectMoney, unknown>>, open = true) => Object.fromEntries(figures(parts, open).costs.map((item) => [item.key, [item.planned_cents, item.actual_cents, item.expected_cents]]));

test("a receipt on a material list, labor and commission are all in the cost and the profit", () => {
  const parts = {
    obligations: [amount(1_000_000, { allocated_cents: 1_000_000, status: "paid" })], payments: [paid(1_000_000)], lists: [list("shingles", 300_000), list("crew", 200_000, { resource_type: "labor" })],
    receipts: [receipt(310_000, { target_keys: on("shingles") })], payroll: [pay("commission", 40_000), pay("commission", 10_000, "projected")]
  };
  assert.deepEqual(kinds(parts), { material: [300_000, 310_000, 310_000], labor: [200_000, null, 200_000], commission: [50_000, 40_000, 50_000] });
  const all = figures(parts);
  assert.deepEqual([all.cost_cents, all.profit_cents, all.cost_to_date_cents, all.profit_to_date_cents], [560_000, 440_000, 350_000, 650_000]);
});

test("a cost never stands for a plan of another kind", () => {
  const lists = [list("shingles", 300_000), list("crew", 200_000, { resource_type: "labor" })];
  const untouched = [200_000, null, 200_000];
  assert.deepEqual(kinds({ lists, receipts: [receipt(60_000, { target_keys: on("crew"), matched_by_amount: true })] }), { material: [300_000, 60_000, 300_000], labor: untouched }, "a receipt matched to the crew's list by its amount");
  assert.deepEqual(kinds({ lists, receipts: [receipt(60_000, { target_keys: ["expense_category:material_order", ...on("crew")] })] }), { material: [300_000, 60_000, 300_000], labor: untouched }, "one that says it is materials");
  assert.deepEqual(kinds({ lists, payables: [bill(60_000, { expense_target_keys: on("crew") })] }), { material: [300_000, 60_000, 300_000], labor: untouched }, "a supplier's bill");
  assert.deepEqual(kinds({ lists, receipts: [receipt(60_000, { target_keys: on("crew") })] }), { material: [300_000, null, 300_000], labor: [200_000, 60_000, 200_000] }, "one a person put there themselves is the crew's");
  assert.deepEqual(kinds({ lists, payables: [bill(210_000, { kind: "labor", expense_target_keys: on("crew") })] }), { material: [300_000, null, 300_000], labor: [200_000, 210_000, 210_000] });
});

test("a job that is paid and bought has earned to date what it was expected to", () => {
  const parts = { obligations: [amount(900_000, { allocated_cents: 900_000, status: "paid" })], payments: [paid(900_000)], lists: [list("shingles", 250_000)], receipts: [receipt(260_000, { target_keys: on("shingles"), payment_method: "card" }), receipt(15_000, { vendor_name: "Speedway", target_keys: ["expense_category:other"] })] };
  for (const open of [true, false]) { const all = figures(parts, open); assert.deepEqual([all.cost_to_date_cents, all.profit_to_date_cents, all.profit_cents], [275_000, 625_000, 625_000]); }
  assert.deepEqual(projectCosts(job(parts)).spent.map((item) => item.cents), [260_000, 15_000], "and both left the bank");
});

test("the company is the sum of its jobs and the money on none, and a period counts what happened in it", () => {
  const one = job({ payments: [paid(300_000)], receipts: [receipt(100_000)] }), two = job({ payments: [paid(50_000, { received_at: "2026-06-02T15:00:00.000Z" })] });
  const loose = { ...job({ payables: [bill(20_000, { due_at: "2026-07-01" })] }), project: null };
  const company = companyFigures([one, two, loose], TODAY);
  assert.deepEqual([company.collected_cents, company.spent_cents, company.profit_cents, company.to_pay_cents, company.to_pay_overdue_cents], [350_000, 120_000, 230_000, 20_000, 20_000]);
  assert.equal(company.jobs_without_costs, 1);
  const june = companyFigures([one, two, loose], TODAY, { from: "2026-06-01", through: "2026-06-30" });
  assert.deepEqual([june.collected_cents, june.spent_cents], [50_000, 0]);
  assert.equal(companyFigures([two], TODAY).spent_cents, null, "no cost was ever recorded");
});

test("what a customer paid above the contract is theirs, not profit", () => {
  const parts = { obligations: [amount(1_000_000, { id: "o1", allocated_cents: 1_000_000 })], payments: [paid(1_028_500)], payables: [bill(600_000)] };
  const over = figures(parts);
  assert.deepEqual([over.collected_cents, over.overpaid_cents, over.profit_cents, over.profit_to_date_cents], [1_028_500, 28_500, 400_000, 400_000]);
  const company = companyFigures([job(parts)], TODAY);
  assert.deepEqual([company.collected_cents, company.profit_cents], [1_028_500, 400_000]);
  const open = figures({ payments: [paid(30_000)], payables: [bill(10_000)] });
  assert.deepEqual([open.overpaid_cents, open.profit_cents], [0, 20_000], "with nothing agreed, what came in is what was earned");
});
