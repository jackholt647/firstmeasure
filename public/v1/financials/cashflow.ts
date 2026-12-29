/**
 * Money into and out of the bank by day: what moved, and what is expected to. The chart on Overview, the cash figures and
 * the cash-flow read are this one list (docs/architecture/financials-app.md).
 *
 * - A payment is in the bank the day someone marked it cleared or its payout arrived; until one of them says, the
 *   organization's clearing time after it was received. Refunds and lost disputes go out the day they happened.
 * - A bill leaves when it is paid, a receipt when the purchase was made, unless someone paid it themselves: then it
 *   leaves when they are paid back. Pay leaves with its pay run.
 * - Expected in: what is open on invoices and scheduled payments, on the day it is due plus the clearing time; without a
 *   date, the start of the job for a deposit and its end for the rest. Expected out: open bills on their due date, what
 *   is still only planned on open jobs (materials on their deliveries), and pay on its next pay dates.
 * - Late money in has no day anyone can promise, so it is listed as late and is in no day, balance or projection until it
 *   comes; the same goes for money a job's dates only led us to expect, once they have passed. Late bills and pay are owed
 *   now, so they count today. What has no date, and retainage until it is released, is listed and never on the chart.
 */
import { createHash } from "node:crypto";
import { listAllPayrollLedgerEntries, listPayrollBatches } from "../payroll/storage.js";
import { upcomingPayroll } from "../payroll/service.js";
import { remember, type ProjectMoney } from "./facts.js";
import { billBalance, billVendor, costKind, disputeLost, isPayrollBill, isRetainage, projectCosts, receivables, refundCounts, refundedCents, refundOf, wasReceived } from "./figures.js";
import type { JsonObject } from "../platform/storage.js";
import { addDays, array, cents, dayIn, object, sum, text } from "./values.js";

export type CashKind = "customer" | "refund" | "dispute" | "bill" | "purchase" | "material" | "payroll" | "planned";
export type CashMovement = {
  id: string; kind: CashKind; label: string; amount_cents: number;
  /** The day it moved or is expected to. "" when nobody can say, `overdue` money in among it. */
  date: string; actual: boolean; overdue: boolean; due_date: string;
  /** What a cost was for, as in the job's costs (figures.ts costKind); "" for money in and pay runs. */
  category_key: string;
  /** Where the date comes from: cleared, payout, received, due_date, project_start, project_end, delivery, paid, purchase, pay_date, or none. */
  basis: string;
  record_id: string; project: { id: string; title: string } | null;
};
/** Before `today` places it. `moved` false: expected, not gone or come yet; `late` when it was due before today. */
type Dated = Omit<CashMovement, "actual" | "overdue"> & { moved: boolean; late: boolean };

const later = (day: string, hours: number) => day && hours > 0 ? addDays(day, Math.ceil(hours / 24)) : day;

/** What one project's money did and is expected to do. Pay is the company's (payrollCash). */
function projectCash(money: ProjectMoney, today: string, clearingHours: number): Dated[] {
  return remember(money, `cash:${today}:${clearingHours}`, () => {
    const { project, timeZone } = money, found: Dated[] = [], place = project ? { id: project.id, title: project.title } : null, at = (value: unknown) => dayIn(value, timeZone);
    const start = at(project?.window.start), end = at(project?.window.end);
    const add = (item: Omit<Dated, "project" | "record_id" | "label" | "due_date" | "category_key" | "late"> & Partial<Dated>) => { if (item.amount_cents) found.push({ label: "", record_id: "", due_date: "", category_key: "", late: false, ...item, project: place }); };

    const arrived = new Map(money.payouts.filter((payout) => text(payout.arrived_at)).map((payout) => [text(payout.id), at(payout.arrived_at)])), back = refundedCents(money);
    for (const payment of money.payments) {
      const id = text(payment.id);
      if (wasReceived(payment)) {
        const cleared = at(payment.cleared_at || payment.available_at), payout = arrived.get(text(payment.payout_id)) || "", received = at(payment.received_at || payment.settled_at || payment.paid_at || payment.created_at);
        add({ id: `payment:${id}`, kind: "customer", label: text(object(payment.contact_ref).name) || project?.customer || "", amount_cents: cents(payment.amount_cents), date: cleared || payout || later(received, clearingHours), basis: cleared ? "cleared" : payout ? "payout" : "received", record_id: `payment:${id}`, moved: true });
        const recorded = sum(money.payments.filter((refund) => refundCounts(refund) && refundOf(refund) === id), (refund) => cents(refund.amount_cents));
        // Given back at the processor without a refund record of its own.
        add({ id: `refund:${id}`, kind: "refund", amount_cents: -Math.max(0, (back.get(id) || 0) - recorded), date: at(payment.updated_at), basis: "paid", record_id: `payment:${id}`, moved: true });
      } else if (refundCounts(payment)) add({ id: `refund:${id}`, kind: "refund", label: text(object(payment.contact_ref).name) || project?.customer || "", amount_cents: -cents(payment.amount_cents), date: at(payment.received_at || payment.created_at), basis: "paid", record_id: `refund:${id}`, moved: true });
    }
    for (const dispute of money.disputes) if (disputeLost(dispute)) add({ id: `dispute:${text(dispute.id)}`, kind: "dispute", amount_cents: -cents(dispute.amount_cents), date: at(dispute.closed_date || dispute.disposition_date || dispute.updated_at), basis: "paid", record_id: `dispute:${text(dispute.id)}`, moved: true });

    const owed = receivables(money, today), undated = (label: string) => /deposit|initial|start/i.test(label) ? { date: start, basis: start ? "project_start" : "none" } : { date: end || start, basis: end || start ? "project_end" : "none" };
    for (const item of owed.invoices) if (item.open_cents) add({ id: `invoice:${text(item.invoice.id)}`, kind: "customer", label: text(object(item.invoice.customer).name) || project?.customer || "", amount_cents: item.open_cents, ...(item.due_date ? { date: later(item.due_date, clearingHours), basis: "due_date" } : undated("")), due_date: item.due_date, late: item.state === "overdue", record_id: `invoice:${text(item.invoice.id)}`, moved: false });
    for (const item of owed.scheduled) if (item.open_cents) add({ id: `scheduled:${text(item.obligation.id)}`, kind: "customer", label: text(item.obligation.label || item.obligation.title), amount_cents: item.open_cents, ...(item.due_date ? { date: later(item.due_date, clearingHours), basis: "due_date" } : isRetainage(item.obligation) ? { date: "", basis: "none" } : undated(text(item.obligation.label || item.obligation.title))), due_date: item.due_date, late: item.state === "overdue", record_id: `scheduled:${text(item.obligation.id)}`, moved: false });

    // Pay runs are read from payroll, so a bill made from one, and what was paid on it, is not said twice.
    const payrollBills = new Set(money.payables.filter(isPayrollBill).map((bill) => text(bill.id))), billOf = new Map(money.payables.map((bill) => [text(bill.id), bill]));
    for (const paid of money.disbursements) {
      const bills = array(paid.payable_ids).map(text);
      if (["voided", "void", "failed"].includes(text(paid.status)) || /payroll|refund/.test(text(paid.kind)) || text(object(paid.metadata).payroll_batch_id) || bills.some((id) => payrollBills.has(id))) continue;
      const bill = billOf.get(bills[0] || "");
      add({ id: `paid:${text(paid.id)}`, kind: bills.length ? "bill" : "purchase", label: (bill && billVendor(bill)) || text(paid.notes), amount_cents: -cents(paid.amount_cents), date: at(paid.paid_at || paid.created_at), basis: "paid", category_key: costKind(bill ? bill.category || bill.kind : paid.kind, money), record_id: bills[0] ? `bill:${bills[0]}` : `expense:${text(paid.id)}`, moved: true });
    }
    for (const bill of money.payables) if (!isPayrollBill(bill)) {
      const { open_cents, due_date, state } = billBalance(bill, timeZone, today);
      add({ id: `bill:${text(bill.id)}`, kind: "bill", label: billVendor(bill) || text(bill.memo || bill.notes), amount_cents: -open_cents, date: due_date, basis: due_date ? "due_date" : "none", due_date, late: state === "overdue", category_key: costKind(bill.category || bill.kind, money), record_id: `bill:${text(bill.id)}`, moved: false });
    }
    const costs = projectCosts(money);
    costs.spent.forEach((item, index) => add({ id: `spent:${project?.id || "company"}:${index}`, kind: item.kind === "material" ? "material" : "purchase", label: item.label || "", amount_cents: -item.cents, date: item.day, basis: "purchase", category_key: item.kind, record_id: item.record_id || "", moved: true }));
    if (project?.open) for (const row of costs.rows) if (row.key !== "labor" && row.key !== "commission") {
      const still = row.expected_cents - (row.actual_cents || 0), days = row.key === "material" ? project.window.deliveries.map(at).filter(Boolean) : [];
      if (still <= 0) continue;
      const part = Math.floor(still / Math.max(1, days.length));
      (days.length ? days : [start]).forEach((day, index, all) => add({ id: `planned:${project.id}:${row.key}:${index}`, kind: row.key === "material" ? "material" : "planned", label: row.label, category_key: row.key, amount_cents: -(index === all.length - 1 ? still - part * index : part), date: day, basis: days.length ? "delivery" : day ? "project_start" : "none", moved: false }));
    }
    return found;
  });
}

const PAYROLL = { project: null, record_id: "", kind: "payroll" as const, category_key: "", due_date: "", late: false };
const payRun = (run: JsonObject, today: string, timeZone: string): Dated => {
  const paid = !!text(run.paid_at) || text(run.status) === "paid", day = dayIn(run.pay_date, timeZone);
  return { ...PAYROLL, id: `pay:${text(run.id)}`, label: "", amount_cents: -cents(run.total_cents), date: (paid && dayIn(run.paid_at, timeZone)) || day, due_date: day, late: !paid && day < today, basis: "pay_date", moved: paid };
};
/** Pay runs paid, the next ones as payroll forecasts them, and what is earned with no pay date. */
export async function payrollCash(orgId: string, from: string, through: string, today: string, timeZone: string): Promise<Dated[]> {
  const [forecast, history] = await Promise.all([upcomingPayroll(orgId, { from, through, include_projected: true }), listPayrollBatches(orgId, { from, through, limit: 500, headers_only: true })]);
  const found: Dated[] = [], covered = new Set<string>(), known = new Set(history.map((run) => text(run.id)));
  for (const run of history) {
    if (text(run.status) === "void") continue;
    covered.add(text(run.schedule_id));
    found.push(payRun(run, today, timeZone));
  }
  for (const next of array(forecast.upcoming).map(object)) {
    const run = object(next.batch), schedule = text(next.schedule_id || object(next.schedule).id);
    if (known.has(text(run.id))) continue;
    const amount = text(run.id) ? cents(run.total_cents) : cents(next.accrued_total_cents) + cents(next.projected_additional_cents);
    if (!amount) continue;
    covered.add(schedule);
    const day = dayIn(next.pay_date, timeZone);
    found.push({ ...PAYROLL, id: `pay:${schedule}:${text(next.pay_date)}`, label: text(object(next.schedule).name), amount_cents: -amount, date: day, due_date: day, late: day < today, basis: "pay_date", moved: false });
  }
  for (const entry of await listAllPayrollLedgerEntries(orgId, { eligible_from: `${from}T00:00:00.000Z`, eligible_through: `${through}T23:59:59.999Z`, open_only: true, exclude_schedule_ids: [...covered] })) {
    if (text(entry.state) === "void" || (text(entry.schedule_id) && covered.has(text(entry.schedule_id)))) continue;
    found.push({ ...PAYROLL, id: `earned:${text(entry.id) || createHash("sha256").update(JSON.stringify(entry)).digest("hex").slice(0, 16)}`, label: text(entry.description || entry.kind), amount_cents: -Math.round(Number(entry.remaining_cents ?? entry.amount_cents) || 0), date: "", basis: "none", project: text(entry.project_id) ? { id: text(entry.project_id), title: text(entry.project_title) } : null, moved: false });
  }
  return found.filter((item) => item.amount_cents);
}

export type Spending = CashMovement & { money: ProjectMoney | null };
/**
 * What was spent, each cost once, on the day the money left as the cash chart has it, and the bills still to pay, which
 * have no such day yet. Money given back to customers is not spending.
 */
export async function spending(orgId: string, monies: ProjectMoney[], today: string, timeZone: string): Promise<Spending[]> {
  const runs: JsonObject[] = [], SIZE = 500;
  for (let page = 0; runs.length === page * SIZE; page += 1) runs.push(...(await listPayrollBatches(orgId, { limit: SIZE, offset: page * SIZE, headers_only: true })) as JsonObject[]);
  const costs = (money: ProjectMoney | null, items: Dated[]) => items.map(({ moved, late, ...item }): Spending => ({ ...item, date: moved ? item.date : "", actual: moved, overdue: late, money }));
  return [
    ...monies.flatMap((money) => costs(money, projectCash(money, today, 0).filter((item) => item.amount_cents < 0 && (item.moved ? ["bill", "purchase", "material"].includes(item.kind) : item.kind === "bill")))),
    ...costs(null, runs.filter((run) => text(run.status) !== "void").map((run) => payRun(run, today, timeZone)).filter((item) => item.moved && item.amount_cents))
  ];
}

export type CashOptions = { from: string; through: string; today: string; opening_cents: number; opening_on: string };
export type CashDay = {
  date: string; phase: "actual" | "today" | "projected";
  /** In the bank at the end of the day: only what moved, so after today it stays where it is. */
  available_cents: number;
  /** The same line carried on with what is expected. */
  expected_cents: number;
  actual_in_cents: number; actual_out_cents: number; projected_in_cents: number; projected_out_cents: number;
};

/** The movements placed against today, in order of day. A payment still clearing is expected on the day it clears. */
export function cashMovements(monies: ProjectMoney[], payroll: Dated[], today: string, clearingHours: number): CashMovement[] {
  return [...monies.flatMap((money) => projectCash(money, today, clearingHours)), ...payroll].map(({ moved, late, ...item }): CashMovement => {
    if (moved) return { ...item, actual: !!item.date && item.date <= today, overdue: false };
    const passed = late || (!!item.date && item.date < today);
    if (item.amount_cents > 0) return { ...item, actual: false, overdue: late, date: passed ? "" : item.date };
    return { ...item, actual: false, overdue: late, date: passed ? today : item.date };
  }).sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999") || a.id.localeCompare(b.id));
}
/** Cash at the end of a day, from the balance someone said the bank had at the end of `opening_on`. */
export const cashOn = (movements: CashMovement[], day: string, options: Pick<CashOptions, "opening_cents" | "opening_on">, expected = false) =>
  options.opening_cents + sum(movements.filter((item) => item.date && item.date > options.opening_on && item.date <= day && (expected || item.actual)), (item) => item.amount_cents);

const inAndOut = (items: CashMovement[]) => ({ in: sum(items.filter((item) => item.amount_cents > 0), (item) => item.amount_cents), out: Math.abs(sum(items.filter((item) => item.amount_cents < 0), (item) => item.amount_cents)) });

export function cashFlow(movements: CashMovement[], options: CashOptions) {
  const { from, through, today } = options, byDay = new Map<string, CashMovement[]>(), counts = (item: CashMovement) => item.date > options.opening_on;
  for (const item of movements) if (item.date >= from && item.date <= through) { const list = byDay.get(item.date); if (list) list.push(item); else byDay.set(item.date, [item]); }
  const series: CashDay[] = [];
  let available = cashOn(movements, addDays(from, -1), options), expected = cashOn(movements, addDays(from, -1), options, true);
  for (let day = from; day <= through; day = addDays(day, 1)) {
    const items = byDay.get(day) || [], moved = inAndOut(items.filter((item) => item.actual)), coming = inAndOut(items.filter((item) => !item.actual));
    available += sum(items.filter((item) => item.actual && counts(item)), (item) => item.amount_cents); expected += sum(items.filter(counts), (item) => item.amount_cents);
    series.push({ date: day, phase: day < today ? "actual" : day === today ? "today" : "projected", available_cents: available, expected_cents: expected, actual_in_cents: moved.in, actual_out_cents: moved.out, projected_in_cents: coming.in, projected_out_cents: coming.out });
  }
  const phase = through < today ? "past" as const : from > today ? "future" as const : "current" as const, asOf = phase === "past" ? through : phase === "future" ? from : today;
  const inPeriod = movements.filter((item) => item.date >= from && item.date <= through), undated = movements.filter((item) => !item.date);
  const actual = inAndOut(inPeriod.filter((item) => item.actual)), projected = inAndOut(inPeriod.filter((item) => !item.actual)), late = inAndOut(movements.filter((item) => item.overdue)), none = inAndOut(undated.filter((item) => !item.overdue));
  return {
    period: { from, through },
    totals: {
      today, period_phase: phase, as_of_date: asOf, opening_balance_cents: options.opening_cents,
      available_cents: phase === "future" ? cashOn(movements, today, options) : series.find((day) => day.date === asOf)!.available_cents, expected_cents: series.at(-1)!.expected_cents,
      actual_in_cents: actual.in, actual_out_cents: actual.out, projected_in_cents: projected.in, projected_out_cents: projected.out, overdue_in_cents: late.in, overdue_out_cents: late.out,
      expected_in_cents: actual.in + projected.in, expected_out_cents: actual.out + projected.out, undated_in_cents: none.in, undated_out_cents: none.out
    },
    series, movements: [...inPeriod, ...undated]
  };
}
