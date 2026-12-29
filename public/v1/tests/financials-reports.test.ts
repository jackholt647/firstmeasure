import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { financialsOrg } from "./helpers/financials-org.js";

// The reports of Financials › Export (financials/reports.ts): the page, the CSV and the lists say the same amounts.

const org = "org_financials_reports";
let place: Awaited<ReturnType<typeof financialsOrg>>;
let reports: typeof import("../financials/reports.js"), reads: typeof import("../financials/reads.js");

before(async () => { place = await financialsOrg(org); reads = await import("../financials/reads.js"); reports = await import("../financials/reports.js"); }, { timeout: 200_000 });
after(async () => { await place?.close(); });

const add = (rows: any[], key: string) => rows.reduce((total, row) => total + (Number(row[key]) || 0), 0);
const figure = (report: any, id: string) => report.figures.find((one: any) => one.id === id)?.value;

test("each report adds up to the lists it is made from", async () => {
  const auth = place.owner, read = (kind: any, args = {}) => reports.readReport(auth, kind, args);
  const [invoices, payments, costs, profit] = await Promise.all([read("invoices"), read("payments"), read("costs"), read("profit")]);

  const listed = await reads.readRecords(auth, { types: ["invoice"], states: ["due", "partial", "overdue"], limit: 500 } as never);
  assert.ok(invoices.count > 0);
  assert.equal(figure(invoices, "open"), listed.totals.open_cents);
  assert.equal(add(invoices.bars, "amount_cents"), figure(invoices, "open"), "every cent owed has an age");
  assert.equal(add(invoices.rows, "open"), invoices.total!.open);
  assert.equal(add(invoices.rows, "amount"), figure(invoices, "invoiced"));
  assert.equal(invoices.rows.find((row) => row.record_id === "invoice:inv_1008")!.amount, 360_000, "what is held back is billed by the invoice that releases it");
  assert.ok(!invoices.rows.some((row) => ["draft", "void"].includes(String(row.state))));

  assert.equal(add(payments.rows, "amount"), payments.total!.amount);
  assert.ok(payments.rows.every((row) => row.method !== "Refund" || Number(row.amount) < 0), "money given back is taken off");
  const company: any = await reads.readSummary(auth, {});
  assert.equal(figure(costs, "costs"), company.figures.spent_cents, "a bill and its receipt are one cost, as on Overview");
  assert.equal(add(costs.rows, "amount"), figure(costs, "costs"));
  assert.equal(add(costs.bars, "amount_cents"), figure(costs, "costs"));

  const jobs = await reads.readJobs(auth, { limit: 500 });
  assert.equal(profit.count, jobs.items.filter((job) => job.contract_cents || job.collected_cents || job.cost_cents).length, "a project that never sold, cost or took anything is no job");
  assert.equal(["contract", "no_costs", "less", "more"].reduce((total, id) => total + (figure(profit, id) || 0), 0) - figure(profit, "cost"), figure(profit, "profit"), "the figures lead to the profit");
  assert.equal(figure(profit, "profit"), jobs.totals.profit_cents);
  const unknown = profit.rows.filter((row) => row.cost === null);
  assert.ok(unknown.every((row) => row.profit === null && row.margin === null), "not known is never 0");

  const one = String(profit.rows.find((row) => row.cost !== null)!.project_id), project = await read("profit", { project_id: one }), summary: any = await reads.readSummary(auth, { project_id: one });
  assert.equal(figure(project, "cost"), summary.figures.cost_cents);
  assert.equal(add(project.rows, "planned"), add(summary.figures.costs, "planned_cents"));
});

test("costs and payments say who, how and on which paper", async () => {
  const costs = await reports.readReport(place.owner, "costs", {}), payments = await reports.readReport(place.owner, "payments", {});
  const paid = costs.rows.find((row) => row.record_id === "bill:bill_2202")!;
  assert.deepEqual([paid.vendor, paid.number, paid.method], ["Ortiz Siding Crew", "S-2202", "Check"]);
  const check = payments.rows.find((row) => row.record_id === "payment:pay_received")!, back = payments.rows.find((row) => row.record_id === "refund:ref_done")!;
  assert.deepEqual([check.method, check.check, check.invoice], ["Check", "4471", "INV-1002"]);
  assert.deepEqual([back.method, back.check, back.invoice], ["Refund · Card · Visa 4242", "", "INV-1006"]);
});

test("the invoices report can be only what is still open", async () => {
  const all = await reports.readReport(place.owner, "invoices", {}), open = await reports.readReport(place.owner, "invoices", { open: "1" });
  assert.ok(open.count > 0 && open.count < all.count && open.rows.every((row) => Number(row.open) > 0));
  assert.deepEqual([open.total!.open, open.bars], [all.total!.open, all.bars], "the same money is owed");
});

test("the PDF has the aging, the organization's day, and no column nobody has anything in", async () => {
  const report = await reports.readReport(place.owner, "invoices", {}), params = reports.reportParams(report, {}, "2026-12-28");
  assert.equal(params.generated_at, "2026-12-28");
  assert.deepEqual([params.bar_columns[0]!.label, params.bars.map((bar) => bar.label)], ["Aging", ["Not due", "1 to 30 days late", "31 to 60 days late", "61 to 90 days late", "Over 90 days late"]]);
  assert.equal(params.rows.at(-1)!.customer, "Total");
  const cards = reports.reportParams({ ...report, columns: [{ id: "a", label: "A", type: "text" }, { id: "check", label: "Check number", type: "text" }], rows: [{ id: "1", a: "x", check: "" }], total: null }, {}, "2026-12-28");
  assert.deepEqual(cards.columns, [{ key: "a", label: "A" }]);
});

test("a statement and the sales tax are the payments' own", async () => {
  const auth = place.owner, invoice = (await reads.readRecords(auth, { types: ["invoice"], states: ["due", "partial", "overdue"], limit: 1 } as never)).records[0]!;
  const statement = await reports.readReport(auth, "statement", { project_id: invoice.project!.id });
  assert.ok(statement.rows.some((row) => row.record_id === invoice.id));
  assert.equal(statement.rows.at(-1)!.balance, figure(statement, "closing"));
  await assert.rejects(reports.readReport(auth, "statement", {}), /Choose a customer/);
  const tax = await reports.readReport(auth, "tax", { from: "2020-01-01", through: "2030-12-31" });
  assert.equal(add(tax.rows, "tax"), figure(tax, "tax"));
  await assert.rejects(reports.readReport(auth, "invoices", { from: "2026-02-01", through: "2026-01-01" }), /ends before it starts/);
  await assert.rejects(reports.readReport(place.as({}), "tax", {}), /access to the company/);
});

test("the CSV holds every row, and nothing a spreadsheet would run", async () => {
  const report = await reports.readReport(place.owner, "invoices", {}), lines = reports.reportCsv(report).trim().split("\r\n");
  assert.equal(lines.length, report.count + 1);
  assert.match(lines[0]!, /Customer,Invoice,Due,Status,Amount,Open$/);
  const made = reports.reportCsv({ ...report, columns: [{ id: "a", label: "A", type: "text" }, { id: "b", label: "B", type: "money" }, { id: "c", label: "C", type: "money" }], rows: [{ id: "1", a: "=1+1", b: -1250, c: null }] });
  assert.match(made, /'=1\+1,-12\.50,\r\n$/);
});
