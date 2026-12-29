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
const JULY = { from: "2026-07-01", through: "2026-07-31", grain: "day" as const }, OPENING = { cents: 100_000, on: "2026-06-30" };
const flow = (parts: Parts, hours = 48, today = TODAY) => cashFlow(moved(parts, hours, today), { ...JULY, today, opening: OPENING });
const ends = (answer: ReturnType<typeof flow>) => answer.points.at(-1)!.balance_cents;

test("an invoice nobody paid in time is money that is late, not money expected today", () => {
  const parts = { obligations: [amount(500_000, { id: "late", due_at: "2026-07-01" }), amount(200_000, { id: "soon", due_at: "2026-07-20" })], invoices: [invoice("inv_late", 500_000, ["late"], { due_date: "2026-07-01" }), invoice("inv_soon", 200_000, ["soon"])] };
  const answer = flow(parts);
  assert.equal(answer.balance_today_cents, 100_000);
  assert.deepEqual([answer.totals.late_in_cents, answer.totals.in_expected_cents, answer.totals.undated_in_cents, ends(answer)], [500_000, 200_000, 0, 300_000]);
  const late = moved(parts).find((item) => item.record_id === "invoice:inv_late")!;
  assert.deepEqual([late.overdue, late.date, late.due_date, late.amount_cents], [true, "", "2026-07-01", 500_000], "listed, on no day");
});

test("a bill nobody paid in time leaves today", () => {
  const parts = { payables: [bill(80_000, { id: "b1", due_date: "2026-07-06" }), bill(30_000, { due_date: "2026-07-25" })] }, answer = flow(parts);
  assert.deepEqual([answer.balance_today_cents, answer.totals.late_out_cents, answer.totals.out_expected_cents, ends(answer)], [100_000, 80_000, 110_000, -10_000]);
  assert.deepEqual(moved(parts).filter((item) => item.overdue).map((item) => [item.record_id, item.date, item.due_date]), [["bill:b1", TODAY, "2026-07-06"]]);
  // Someone who read the balance this morning still has that bill to pay out of it.
  assert.deepEqual([cashOn(moved(parts), TODAY, { cents: 50_000, on: TODAY }), cashOn(moved(parts), TODAY, { cents: 50_000, on: TODAY }, true)], [50_000, -30_000]);
});

test("the balance starts on the day someone read it, and there is none before it or without one", () => {
  const parts = { payments: [paid(40_000, { received_at: "2026-07-03T15:00:00.000Z" }), paid(25_000, { received_at: "2026-07-12T15:00:00.000Z" })], disbursements: [{ id: "d1", amount_cents: 10_000, status: "paid", paid_at: "2026-07-08T15:00:00.000Z" }] };
  const on = (day: string, answer: ReturnType<typeof flow>) => answer.points.find((point) => point.from === day)!.balance_cents;
  const answer = cashFlow(moved(parts, 0), { ...JULY, today: TODAY, opening: { cents: 200_000, on: "2026-07-10" } });
  assert.deepEqual([answer.opening_on, answer.opening_cents, on("2026-07-02", answer), on("2026-07-09", answer), on("2026-07-10", answer), on("2026-07-12", answer), answer.balance_today_cents], ["2026-07-10", 200_000, null, null, 200_000, 225_000, 225_000]);
  // In weeks it starts within one: what moved before the day it was read is already in it.
  const weeks = cashFlow(moved(parts, 0), { ...JULY, grain: "week", today: TODAY, opening: { cents: 200_000, on: "2026-07-08" } }).points.map((point) => point.balance_cents);
  assert.deepEqual(weeks.slice(0, 2), [null, 225_000]);
  const before = cashFlow(moved(parts, 0), { ...JULY, today: TODAY, opening: { cents: 200_000, on: "2026-06-20" } });
  assert.deepEqual([before.opening_on, before.opening_cents, on("2026-07-01", before), on("2026-07-31", before)], ["2026-06-30", 200_000, 200_000, 255_000]);
  const later = cashFlow(moved(parts, 0), { from: "2026-07-01", through: "2026-07-05", today: TODAY, grain: "day", opening: { cents: 200_000, on: "2026-07-10" } });
  assert.deepEqual([later.opening_on, later.opening_cents, later.points.every((point) => point.balance_cents === null)], ["", null, true], "the days before it have none");
  const unknown = cashFlow(moved(parts, 0), { ...JULY, today: TODAY, opening: null });
  assert.deepEqual([unknown.opening_cents, unknown.balance_today_cents, [...new Set(unknown.points.map((point) => point.balance_cents))], unknown.totals.in_cents], [null, null, [null], 65_000], "what moved is still said");
});

test("days, weeks and months add up to the same money and end on the same balance", () => {
  const parts = { obligations: [amount(200_000, { due_at: "2026-08-10" })], payments: [paid(40_000), paid(25_000, { received_at: "2026-07-12T15:00:00.000Z" })], payables: [bill(30_000, { due_date: "2026-08-25" })] };
  const ask = (grain: "day" | "week" | "month") => cashFlow(moved(parts), { from: "2026-07-03", through: "2026-09-10", today: TODAY, grain, opening: OPENING });
  const day = ask("day"), week = ask("week"), month = ask("month");
  assert.deepEqual([day.points.length, week.points.length, month.points.length], [70, 10, 3]);
  assert.deepEqual(week.points.slice(0, 2).map((point) => [point.from, point.through]), [["2026-07-03", "2026-07-09"], ["2026-07-10", "2026-07-16"]]);
  assert.deepEqual(month.points.map((point) => [point.from, point.through]), [["2026-07-03", "2026-07-31"], ["2026-08-01", "2026-08-31"], ["2026-09-01", "2026-09-10"]], "calendar months, cut to the period");
  for (const answer of [day, week, month]) {
    const add = (key: "in_cents" | "in_expected_cents" | "out_cents" | "out_expected_cents") => answer.points.reduce((total, point) => total + point[key], 0);
    assert.deepEqual([add("in_cents"), add("in_expected_cents"), add("out_cents"), add("out_expected_cents"), ends(answer)], [65_000, 200_000, 0, 30_000, 335_000]);
    assert.deepEqual(answer.totals, day.totals);
  }
});

test("a payment counts on the organization's day it was taken, not the day it was in London", () => {
  // 9:30 PM on July 15 in New York.
  const evening = { payments: [paid(40_000, { received_at: "2026-07-16T01:30:00.000Z" })] };
  assert.equal(moved(evening, 0)[0]!.date, TODAY);
  assert.equal(flow(evening, 0).balance_today_cents, 140_000, "in cash today when nothing has to clear");
});

test("money that has to clear is in the bank after the clearing time, or the day someone says it cleared", () => {
  const check = { payments: [paid(40_000, { received_at: "2026-07-14T15:00:00.000Z", method: { type: "check" } })] };
  assert.deepEqual([flow(check).balance_today_cents, flow(check).totals.in_expected_cents, ends(flow(check))], [100_000, 40_000, 140_000]);
  assert.equal(flow(check, 48, "2026-07-16").balance_today_cents, 140_000, "48 hours later");
  const cleared = moved({ payments: [paid(40_000, { received_at: "2026-07-14T15:00:00.000Z", cleared_at: "2026-07-15T14:00:00.000Z" })] });
  assert.deepEqual([cleared[0]!.date, cleared[0]!.actual, cleared[0]!.basis], [TODAY, true, "cleared"]);
  assert.equal(cashOn(cleared, TODAY, { cents: 0, on: "2026-06-30" }), 40_000);
});

test("cash is in hand the day it is received, whatever a check takes to clear", () => {
  const by = (type: string) => flow({ payments: [paid(40_000, { received_at: `${TODAY}T15:00:00.000Z`, method: { type } })] }).balance_today_cents;
  assert.deepEqual([by("cash"), by("check")], [140_000, 100_000]);
});

test("what is entered for the balance's own day after it was typed changes it; what was there already does not", () => {
  const at = `${TODAY}T16:00:00.000Z`, entered = (created_at: string) => moved({ disbursements: [{ id: "d1", amount_cents: 10_000, status: "paid", paid_at: `${TODAY}T15:00:00.000Z`, created_at }] }, 0);
  const now = (created_at: string) => cashOn(entered(created_at), TODAY, { cents: 100_000, on: TODAY, at });
  assert.deepEqual([now(`${TODAY}T15:30:00.000Z`), now(`${TODAY}T16:30:00.000Z`)], [100_000, 90_000]);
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

test("what is put in after the balance was read that day moves it, a payment or a purchase alike", () => {
  const at = `${TODAY}T14:00:00.000Z`, before = `${TODAY}T13:00:00.000Z`, after = `${TODAY}T15:00:00.000Z`;
  const buys = (created_at: string) => moved({ payments: [paid(50_000, { method: "cash", received_at: created_at, created_at })], disbursements: [{ id: "d1", kind: "fuel", amount_cents: 4_200, status: "paid", paid_at: created_at, created_at }], receipts: [receipt(1_000, { purchase_date: TODAY, uploaded_at: created_at })] });
  assert.equal(cashOn(buys(before), TODAY, { cents: 100_000, on: TODAY, at }), 100_000, "in the balance already");
  assert.equal(cashOn(buys(after), TODAY, { cents: 100_000, on: TODAY, at }), 144_800);
});
