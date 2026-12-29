/** Which day money moves on, and what is expected (financials/cashflow.ts), on facts written by hand. */
import assert from "node:assert/strict";
import test from "node:test";

import { cashFlow, cashMovements, cashOn } from "../financials/cashflow.js";
import type { ProjectMoney } from "../financials/facts.js";
import { receivables } from "../financials/figures.js";
import { dueMoment } from "../payments/storage.js";
import { TODAY, amount, bill, invoice, job, on, paid, receipt } from "./helpers/financials-facts.js";

type Parts = Partial<Record<keyof ProjectMoney, unknown>>;
const moved = (parts: Parts, hours = 48, today = TODAY) => cashMovements([job(parts)], [], today, hours);
const flow = (parts: Parts, hours = 48, today = TODAY) => cashFlow(moved(parts, hours, today), { from: "2026-07-01", through: "2026-07-31", today, opening_cents: 100_000, opening_on: "2026-06-30" });

test("an invoice nobody paid in time is money that is late, not money expected today", () => {
  const { totals, movements } = flow({ obligations: [amount(500_000, { id: "late", due_at: "2026-07-01" }), amount(200_000, { id: "soon", due_at: "2026-07-20" })], invoices: [invoice("inv_late", 500_000, ["late"], { due_date: "2026-07-01" }), invoice("inv_soon", 200_000, ["soon"])] });
  assert.equal(totals.available_cents, 100_000);
  assert.deepEqual([totals.overdue_in_cents, totals.projected_in_cents, totals.expected_cents], [500_000, 200_000, 300_000]);
  const late = movements.find((item) => item.record_id === "invoice:inv_late")!;
  assert.deepEqual([late.overdue, late.date, late.due_date, late.amount_cents], [true, "", "2026-07-01", 500_000], "listed, on no day");
});

test("a bill nobody paid in time leaves today", () => {
  const { totals, movements } = flow({ payables: [bill(80_000, { id: "b1", due_date: "2026-07-06" }), bill(30_000, { due_date: "2026-07-25" })] });
  assert.deepEqual([totals.available_cents, totals.overdue_out_cents, totals.projected_out_cents, totals.expected_cents], [100_000, 80_000, 110_000, -10_000]);
  assert.deepEqual(movements.filter((item) => item.overdue).map((item) => [item.record_id, item.date, item.due_date]), [["bill:b1", TODAY, "2026-07-06"]]);
});

test("a payment counts on the organization's day it was taken, not the day it was in London", () => {
  // 9:30 PM on July 15 in New York.
  const evening = { payments: [paid(40_000, { received_at: "2026-07-16T01:30:00.000Z" })] };
  assert.equal(moved(evening, 0)[0]!.date, TODAY);
  assert.equal(flow(evening, 0).totals.available_cents, 140_000, "in cash today when nothing has to clear");
});

test("money that has to clear is in the bank after the clearing time, or the day someone says it cleared", () => {
  const check = { payments: [paid(40_000, { received_at: "2026-07-14T15:00:00.000Z", method: { type: "check" } })] };
  assert.deepEqual([flow(check).totals.available_cents, flow(check).totals.projected_in_cents, flow(check).totals.expected_cents], [100_000, 40_000, 140_000]);
  assert.equal(flow(check, 48, "2026-07-16").totals.available_cents, 140_000, "48 hours later");
  const cleared = moved({ payments: [paid(40_000, { received_at: "2026-07-14T15:00:00.000Z", cleared_at: "2026-07-15T14:00:00.000Z" })] });
  assert.deepEqual([cleared[0]!.date, cleared[0]!.actual, cleared[0]!.basis], [TODAY, true, "cleared"]);
  assert.equal(cashOn(cleared, TODAY, { opening_cents: 0, opening_on: "2026-06-30" }), 40_000);
});

test("a due day is one day wherever it is shown", () => {
  for (const due_at of ["2026-11-12", "2026-11-12T00:00:00.000Z", dueMoment("2026-11-12")]) {
    const { invoices, scheduled } = receivables(job({ obligations: [amount(10_000, { id: "a", due_at }), amount(20_000, { id: "b", due_at })], invoices: [invoice("inv", 10_000, ["a"], { due_date: "2026-11-12" })] }), TODAY);
    assert.deepEqual([invoices[0]!.due_date, scheduled[0]!.due_date], ["2026-11-12", "2026-11-12"], due_at);
  }
});

test("one purchase leaves the bank once, on the day it was made or its bill was paid", () => {
  const lists = [{ id: "shingles", resource_type: "material", status: "active", planned_cents: 0, created_at: "2026-07-01T15:00:00.000Z" }];
  const out = moved({
    lists, payables: [bill(90_000, { id: "b1", paid_cents: 90_000, status: "paid", expense_target_keys: on("shingles") })], receipts: [receipt(90_000, { target_keys: on("shingles") }), receipt(12_000, { id: "r2", vendor_name: "Speedway" })],
    disbursements: [{ id: "d1", payable_ids: ["b1"], amount_cents: 90_000, status: "paid", kind: "bill", paid_at: "2026-07-09T15:00:00.000Z" }]
  }).filter((item) => item.amount_cents < 0);
  assert.deepEqual(out.map((item) => [item.date, item.amount_cents, item.record_id]), [["2026-07-03", -12_000, "receipt:r2"], ["2026-07-09", -90_000, "bill:b1"]]);
});
