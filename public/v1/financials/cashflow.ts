/**
 * Money into and out of the bank by day: what moved, and what is expected to. The chart on Overview, the cash figures and
 * expenses in Stats are this one list (docs/architecture/financials-app.md).
 *
 * - A payment is in the bank the day someone marked it cleared or its payout arrived; until one of them says, the
 *   organization's clearing time after it was received, and for cash or a wire that day. Refunds and lost disputes go out the day they happened.
 * - A bill leaves when it is paid, a receipt when the purchase was made, unless someone paid it themselves: then it
 *   leaves when they are paid back. Pay leaves with its pay run.
 * - Expected in: what is open on invoices and scheduled payments, on the day it is due plus the clearing time; without a
 *   date, the start of the job for a deposit and its end for the rest. Expected out: open bills on their due date, what
 *   is still only planned on open jobs (materials on their deliveries), and pay on its next pay dates.
 * - Late money in has no day anyone can promise, so it is listed as late and is in no day, balance or projection until it
 *   comes; the same goes for money a job's dates only led us to expect, once they have passed. Late bills and pay are owed
 *   now, so they count today. What has no date, and retainage until it is released, is listed and never on the chart.
 * - A balance starts from what someone said the bank had on a day, and is worked forward from there: what is recorded for
 *   that same day after they said it counts too. Before that
 *   day there is none: what is on record here is not all that went through the bank. It is the company's: for one branch or project, or with pay the person may not see, there is none to give.
 */
import { createHash } from "node:crypto";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { listAllPayrollLedgerEntries, listPayrollBatches } from "../payroll/storage.js";
import { upcomingPayroll } from "../payroll/service.js";
import { remember, type ProjectMoney } from "./facts.js";
import { billBalance, billVendor, costKind, disputeLost, isPayrollBill, isRetainage, projectCosts, receivables, refundCounts, refundedCents, refundOf, wasReceived } from "./figures.js";
import type { CASH_GRAINS } from "./query.js";
import type { JsonObject } from "../platform/storage.js";
import { methodWord } from "./records.js";
import { readCashSettings } from "./settings.js";
import { addDays, array, cents, dayIn, object, sum, text } from "./values.js";

export type CashKind = "customer" | "refund" | "dispute" | "bill" | "purchase" | "material" | "payroll" | "planned";
export type CashMovement = {
  id: string; kind: CashKind; amount_cents: number;
  /** Who paid or is paid, and what for; "" when not known. */
  party: string; label: string;
  /** The day it moved or is expected to. "" when nobody can say, `overdue` money in among it. */
  date: string; actual: boolean; overdue: boolean; due_date: string;
  /** What a cost was for, as in the job's costs (figures.ts costKind); "" for money in and pay runs. */
  category_key: string;
  /** Where the date comes from: cleared, payout, received, due_date, project_start, project_end, delivery, paid, purchase, pay_date, or none. */
  basis: string;
  record_id: string; project: { id: string; title: string } | null;
  /** When it was entered here; "" for what has not moved yet. */
  entered_at: string;
};
/** Before `today` places it. `moved` false: expected, not gone or come yet; `late` when it was due before today. */
type Dated = Omit<CashMovement, "actual" | "overdue"> & { moved: boolean; late: boolean };

/** In the bank the day it is received. */
const AT_ONCE = new Set(["cash", "wire"]);
const later = (day: string, hours: number) => day && hours > 0 ? addDays(day, Math.ceil(hours / 24)) : day;

/** What one project's money did and is expected to do. Pay is the company's (payrollCash). */
function projectCash(money: ProjectMoney, today: string, clearingHours: number): Dated[] {
  return remember(money, `cash:${today}:${clearingHours}`, () => {
    const { project, timeZone } = money, found: Dated[] = [], place = project ? { id: project.id, title: project.title } : null, at = (value: unknown) => dayIn(value, timeZone);
    const start = at(project?.window.start), end = at(project?.window.end);
    const add = (item: Omit<Dated, "project" | "record_id" | "party" | "label" | "due_date" | "category_key" | "late" | "entered_at"> & Partial<Dated>) => { if (item.amount_cents) found.push({ entered_at: "", party: "", label: "", record_id: "", due_date: "", category_key: "", late: false, ...item, project: place }); };

    const arrived = new Map(money.payouts.filter((payout) => text(payout.arrived_at)).map((payout) => [text(payout.id), at(payout.arrived_at)])), back = refundedCents(money);
    for (const payment of money.payments) {
      const id = text(payment.id);
      if (wasReceived(payment)) {
        const cleared = at(payment.cleared_at || payment.available_at), payout = arrived.get(text(payment.payout_id)) || "", received = at(payment.received_at || payment.settled_at || payment.paid_at || payment.created_at);
        add({ id: `payment:${id}`, kind: "customer", party: text(object(payment.contact_ref).name) || project?.customer || "", amount_cents: cents(payment.amount_cents), entered_at: text(payment.cleared_at || payment.created_at), date: cleared || payout || later(received, AT_ONCE.has(methodWord(payment.method)) ? 0 : clearingHours), basis: cleared ? "cleared" : payout ? "payout" : "received", record_id: `payment:${id}`, moved: true });
        const recorded = sum(money.payments.filter((refund) => refundCounts(refund) && refundOf(refund) === id), (refund) => cents(refund.amount_cents));
        // Given back at the processor without a refund record of its own.
        add({ id: `refund:${id}`, kind: "refund", amount_cents: -Math.max(0, (back.get(id) || 0) - recorded), date: at(payment.updated_at), basis: "paid", record_id: `payment:${id}`, moved: true });
      } else if (refundCounts(payment)) add({ id: `refund:${id}`, kind: "refund", party: text(object(payment.contact_ref).name) || project?.customer || "", amount_cents: -cents(payment.amount_cents), entered_at: text(payment.created_at), date: at(payment.received_at || payment.created_at), basis: "paid", record_id: `refund:${id}`, moved: true });
    }
    for (const dispute of money.disputes) if (disputeLost(dispute)) add({ id: `dispute:${text(dispute.id)}`, kind: "dispute", amount_cents: -cents(dispute.amount_cents), date: at(dispute.closed_date || dispute.disposition_date || dispute.updated_at), basis: "paid", record_id: `dispute:${text(dispute.id)}`, moved: true });

    const owed = receivables(money, today), undated = (label: string) => /deposit|initial|start/i.test(label) ? { date: start, basis: start ? "project_start" : "none" } : { date: end || start, basis: end || start ? "project_end" : "none" };
    for (const item of owed.invoices) if (item.open_cents) add({ id: `invoice:${text(item.invoice.id)}`, kind: "customer", party: text(object(item.invoice.customer).name) || project?.customer || "", label: text(item.invoice.title), amount_cents: item.open_cents, ...(item.due_date ? { date: later(item.due_date, clearingHours), basis: "due_date" } : undated("")), due_date: item.due_date, late: item.state === "overdue", record_id: `invoice:${text(item.invoice.id)}`, moved: false });
    for (const item of owed.scheduled) if (item.open_cents) add({ id: `scheduled:${text(item.obligation.id)}`, kind: "customer", party: project?.customer || "", label: text(item.obligation.label || item.obligation.title), amount_cents: item.open_cents, ...(item.due_date ? { date: later(item.due_date, clearingHours), basis: "due_date" } : isRetainage(item.obligation) ? { date: "", basis: "none" } : undated(text(item.obligation.label || item.obligation.title))), due_date: item.due_date, late: item.state === "overdue", record_id: `scheduled:${text(item.obligation.id)}`, moved: false });

    // Pay runs are read from payroll, so a bill made from one, and what was paid on it, is not said twice.
    const payrollBills = new Set(money.payables.filter(isPayrollBill).map((bill) => text(bill.id))), billOf = new Map(money.payables.map((bill) => [text(bill.id), bill]));
    for (const paid of money.disbursements) {
      const bills = array(paid.payable_ids).map(text);
      if (["voided", "void", "failed"].includes(text(paid.status)) || /payroll|refund/.test(text(paid.kind)) || text(object(paid.metadata).payroll_batch_id) || bills.some((id) => payrollBills.has(id))) continue;
      const bill = billOf.get(bills[0] || "");
      add({ id: `paid:${text(paid.id)}`, kind: bills.length ? "bill" : "purchase", party: bill ? billVendor(bill) : "", label: text(bill?.memo || bill?.notes || paid.notes), amount_cents: -cents(paid.amount_cents), entered_at: text(paid.created_at), date: at(paid.paid_at || paid.created_at), basis: "paid", category_key: costKind(bill ? bill.category || bill.kind : paid.kind, money), record_id: bills[0] ? `bill:${bills[0]}` : `expense:${text(paid.id)}`, moved: true });
    }
    for (const bill of money.payables) if (!isPayrollBill(bill)) {
      const { open_cents, due_date, state } = billBalance(bill, timeZone, today);
      add({ id: `bill:${text(bill.id)}`, kind: "bill", party: billVendor(bill), label: text(bill.memo || bill.notes), amount_cents: -open_cents, date: due_date, basis: due_date ? "due_date" : "none", due_date, late: state === "overdue", category_key: costKind(bill.category || bill.kind, money), record_id: `bill:${text(bill.id)}`, moved: false });
    }
    const costs = projectCosts(money);
    costs.spent.forEach((item, index) => add({ id: `spent:${project?.id || "company"}:${index}`, kind: item.kind === "material" ? "material" : "purchase", label: item.label || "", amount_cents: -item.cents, entered_at: item.entered_at || "", date: item.day, basis: "purchase", category_key: item.kind, record_id: item.record_id || "", moved: true }));
    if (project?.open) for (const row of costs.rows) if (row.key !== "labor" && row.key !== "commission") {
      const still = row.expected_cents - (row.actual_cents || 0), days = row.key === "material" ? project.window.deliveries.map(at).filter(Boolean) : [];
      if (still <= 0) continue;
      const part = Math.floor(still / Math.max(1, days.length));
      (days.length ? days : [start]).forEach((day, index, all) => add({ id: `planned:${project.id}:${row.key}:${index}`, kind: row.key === "material" ? "material" : "planned", label: row.label, category_key: row.key, amount_cents: -(index === all.length - 1 ? still - part * index : part), date: day, basis: days.length ? "delivery" : day ? "project_start" : "none", moved: false }));
    }
    return found;
  });
}

const PAYROLL = { entered_at: "", project: null, record_id: "", party: "", kind: "payroll" as const, category_key: "", due_date: "", late: false };
const payRun = (run: JsonObject, today: string, timeZone: string): Dated => {
  const paid = !!text(run.paid_at) || text(run.status) === "paid", day = dayIn(run.pay_date, timeZone);
  return { ...PAYROLL, id: `pay:${text(run.id)}`, label: "", amount_cents: -cents(run.total_cents), date: (paid && dayIn(run.paid_at, timeZone)) || day, due_date: day, late: !paid && day < today, basis: "pay_date", moved: paid };
};
/** Pay runs paid, the next ones as payroll forecasts them, and what is earned with no pay date. */
async function payrollCash(orgId: string, from: string, through: string, today: string, timeZone: string): Promise<Dated[]> {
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

/** What pay runs were paid in these days; null for someone who may not see pay. */
export async function payrollPaid(ctx: PlatformAuthContext, days: { from?: string; through?: string; today: string; timeZone: string }) {
  if (!hasPermission(ctx, "manage_payroll|manage_company_settings")) return null;
  const runs = (await spending(ctx.orgId, [], days.today, days.timeZone)).filter((item) => item.kind === "payroll");
  return -runs.filter((item) => (!days.from || item.date >= days.from) && (!days.through || item.date <= days.through)).reduce((sum, item) => sum + item.amount_cents, 0);
}

/** The movements placed against today, in order of day. A payment still clearing is expected on the day it clears. */
export function cashMovements(monies: ProjectMoney[], payroll: Dated[], today: string, clearingHours: number): CashMovement[] {
  return [...monies.flatMap((money) => projectCash(money, today, clearingHours)), ...payroll].map(({ moved, late, ...item }): CashMovement => {
    if (moved) return { ...item, actual: !!item.date && item.date <= today, overdue: false };
    const passed = late || (!!item.date && item.date < today);
    if (item.amount_cents > 0) return { ...item, actual: false, overdue: late, date: passed ? "" : item.date };
    return { ...item, actual: false, overdue: late, date: passed ? today : item.date };
  }).sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999") || a.id.localeCompare(b.id));
}
/** What the bank had on a day, and when someone said so. */
export type Opening = { cents: number; on: string; at?: string };
/** Not in the balance they read: a later day, or that day but entered here after they said it. */
const since = (item: CashMovement, opening: Opening) => item.date > opening.on || (item.date === opening.on && !!opening.at && item.entered_at > opening.at);
/** Cash at the end of a day, the opening one or later. What has not moved yet is in no balance someone read, so with `expected` it counts from today on, the opening day included. */
export function cashOn(movements: CashMovement[], day: string, opening: Opening, expected = false) {
  const total = (counts: (item: CashMovement) => boolean) => sum(movements.filter((item) => !!item.date && item.date <= day && counts(item)), (item) => item.amount_cents);
  return opening.cents + total((item) => item.actual && since(item, opening)) + (expected ? total((item) => !item.actual) : 0);
}

export type CashOptions = {
  from: string; through: string; today: string; grain: typeof CASH_GRAINS[number];
  /** Null when no balance is known: then no point has one. */
  opening: Opening | null;
};
/** Days, 7-day steps from `from`, or calendar months. The balance is at the end of the point, with what is expected by then; null before the opening day. */
export type CashPoint = { from: string; through: string; in_cents: number; in_expected_cents: number; out_cents: number; out_expected_cents: number; balance_cents: number | null };

const inAndOut = (items: CashMovement[]) => ({ in: sum(items.filter((item) => item.amount_cents > 0), (item) => item.amount_cents), out: Math.abs(sum(items.filter((item) => item.amount_cents < 0), (item) => item.amount_cents)) });
const moves = (items: CashMovement[]) => {
  const moved = inAndOut(items.filter((item) => item.actual)), coming = inAndOut(items.filter((item) => !item.actual));
  return { in_cents: moved.in, in_expected_cents: coming.in, out_cents: moved.out, out_expected_cents: coming.out };
};

/** `movements` as cashMovements orders them. */
export function cashFlow(movements: CashMovement[], { from, through, today, grain, opening }: CashOptions) {
  const nextOf = (day: string) => grain === "month" ? `${addDays(`${day.slice(0, 7)}-01`, 32).slice(0, 7)}-01` : addDays(day, grain === "week" ? 7 : 1);
  // Where the balance starts within the period: the end of the day before it, or of the day the balance was given.
  const eve = addDays(from, -1), on = !opening ? "" : opening.on > eve ? opening.on : eve, starts = !!on && on <= through;
  const first = starts ? cashOn(movements, on, opening!, true) : null, points: CashPoint[] = [], period = movements.filter((item) => item.date >= from && item.date <= through);
  let balance = first, index = 0;
  for (let at = from; at <= through; at = nextOf(at)) {
    const end = addDays(nextOf(at), -1), last = end < through ? end : through, start = index;
    while (index < period.length && period[index]!.date <= last) index += 1;
    const own = period.slice(start, index);
    const known = balance != null && last >= on;
    if (known) balance! += sum(own.filter((item) => item.date > on), (item) => item.amount_cents);
    points.push({ from: at, through: last, ...moves(own), balance_cents: known ? balance : null });
  }
  const late = inAndOut(movements.filter((item) => item.overdue)), undated = inAndOut(movements.filter((item) => !item.date && !item.overdue));
  return {
    /** The balance at the end of `opening_on`, which the points go on from; null and "" when none is known in the period. */
    opening_cents: first, opening_on: starts ? on : "", balance_today_cents: opening && cashOn(movements, today, opening), points,
    /** Of the period, and apart from it what is late (bills in it count today too) and what nobody has a day for. */
    totals: { ...moves(period), late_in_cents: late.in, late_out_cents: late.out, undated_in_cents: undated.in, undated_out_cents: undated.out }
  };
}

export type CashUnknown = "" | "opening_balance" | "payroll" | "part";
/**
 * Everything a cash question about these days is answered from. `whole`: `monies` is all of the company's. Without that,
 * without a balance to start from, or with pay runs the person may not see, there is no balance: `unknown` says which.
 */
export async function readCash(ctx: PlatformAuthContext, monies: ProjectMoney[], days: { from: string; through: string; today: string; timeZone: string }, whole: boolean) {
  const { today, timeZone } = days, settings = await readCashSettings(ctx.orgId), seesPay = hasPermission(ctx, "manage_payroll|manage_company_settings");
  const since = [days.from, today, settings.opening_balance_on || today].sort()[0]!, until = [days.through, today].sort()[1]!;
  const pay = whole ? await payrollCash(ctx.orgId, since, until, today, timeZone) : [];
  const unknown: CashUnknown = !whole ? "part" : settings.opening_balance_cents == null ? "opening_balance" : pay.length && !seesPay ? "payroll" : "";
  const opening: Opening | null = unknown ? null : { cents: settings.opening_balance_cents!, on: settings.opening_balance_on, at: settings.opening_balance_at };
  return { movements: cashMovements(monies, seesPay ? pay : [], today, settings.clearing_hours), opening, unknown };
}

/** One movement as the list behind a bar shows it. */
export const cashItem = ({ actual, overdue, amount_cents, record_id, party, label, category_key: _category, entered_at: _entered, ...item }: CashMovement) => ({
  ...item, direction: amount_cents < 0 ? "out" as const : "in" as const, title: label, party: party ? { name: party } : null, record_id: record_id || null, amount_cents: Math.abs(amount_cents), expected: !actual, late: overdue
});
