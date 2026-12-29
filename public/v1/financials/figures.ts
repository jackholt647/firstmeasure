/**
 * The one calculation of what a job, or the company, is owed, has collected, costs and earns. Pure functions over facts
 * already read (facts.ts): no reads, no clock, the caller says what day it is. The project summary, Jobs, Overview,
 * `payments.project.summary`, the project overview tile, Stats and the record list all call it, so they cannot disagree.
 *
 * MONEY IN
 * - The contract is every amount the customer agreed to pay: the payment schedule plus what invoices add to it (extra
 *   lines, tax). Voided amounts are out, and so is a schedule a newer one replaced, unless an invoice still bills it.
 * - Collected is money received and not given back. A pending, failed, returned or voided payment is not collected, nor
 *   is a processor payment nobody has matched. A refund lowers collected and is never also a cost. A lost dispute takes
 *   back what the bank took.
 * - An invoice owes what is still open on the amounts it bills. Credits and write-offs lower that and are never money
 *   received. What it retains is not on it any more: it waits as an amount of its own until it is released, is not owed
 *   until then, and is shown as retained, not as an amount to invoice.
 * - Owed is what is open on invoices the customer has been given and on schedule amounts whose agreed day has passed
 *   without an invoice. A draft is not owed: nobody has been asked. A milestone reached but not invoiced is ours to
 *   invoice, so it is never late.
 * - An invoice is overdue the day after its due date. A schedule amount has its own days of grace first.
 *
 * MONEY OUT
 * - A job under way with nothing planned costs what was spent `so_far`: its profit stands the same way, said beside it and with no margin.
 * - A list with things on it and no price anywhere is `unpriced`: the profit stands, but it is said beside it and there is
 *   no margin.
 * - A cost is counted once however many papers describe it. A material list, its bill and its receipt are one purchase:
 *   the larger of the bills and the receipts filed on the list counts, not their sum. A receipt from a different
 *   supplier than the bills names is another purchase and is added. A bill and a receipt filed on no list are one
 *   purchase when the amount is the same and so is the supplier, or the kind of cost when one of them names no supplier.
 * - A cost never stands for a plan of another kind: materials bought do not say what the crew will cost. A bill or receipt
 *   whose own kind (its category, or what the bill is for) is not the list's is a cost of its own kind beside that list.
 *   A receipt matched to a list by its amount is materials, unless the list is equipment; one a person put on a labor list
 *   themselves is labor.
 * - A bill counts when it is recorded, not when it is paid; pay counts when it is earned, not when payroll runs. So a
 *   bill made from a pay run, and money owed to someone for a receipt that is counted, are owed but are not costs again.
 * - An actual cost someone typed on a list stands until receipts are filed on it. It is never below the list's bills.
 * - Cost to date is what is recorded. Expected cost adds what is still only planned: while a job is open each list
 *   costs at least what was planned; papers filed on no list, and pay, use up what is still only planned of their kind.
 *   Once the job is closed a list with anything recorded costs what was recorded.
 * - Commission is what is earned plus what payroll still expects to be.
 *
 * PROFIT
 * - Expected profit is the contract (or what was collected, when that is more) less credits, sales tax and expected cost.
 *   Profit to date is collected less the sales tax in it and cost to date.
 * - Not known is not zero. A job with no cost planned or recorded has no cost and no profit (`cost_known` false), however
 *   much was paid; commission alone does not count as knowing the cost.
 *
 * COMPANY
 * - Company figures are the sum of the projects' plus money on no project. With a period, collected and spent count what
 *   happened on those days. Jobs that were paid and have no cost recorded are counted apart (`jobs_without_costs`): the
 *   company's profit reads high by what they cost.
 */
import type { JsonObject } from "../platform/storage.js";
import type { MoneyFacts, ProjectMoney } from "./facts.js";
import { remember } from "./facts.js";
import { array, cents, dayIn, daysBetween, object, objects, sum, text, texts } from "./values.js";

// ── Payments ─────────────────────────────────────────────────────────────────

const RECEIVED = new Set(["settled", "partially_refunded", "refunded"]);
const UNDONE = new Set(["failed", "returned", "voided", "void", "canceled", "cancelled"]);
export const isRefund = (payment: JsonObject) => text(payment.kind) === "customer_refund";
/** A processor payment that matches nothing of ours: it waits for someone to say what it was. */
export const isUnmatched = (payment: JsonObject) => text(payment.kind) === "provider_payment" && object(payment.metadata).provider_unmatched === true;
export const wasReceived = (payment: JsonObject) => text(payment.direction) === "inbound" && !isUnmatched(payment) && RECEIVED.has(text(payment.status));
export const isUndone = (payment: JsonObject) => UNDONE.has(text(payment.status));
/** Money really given back. Voiding a charge before it settled also leaves a refund record, for money that never came. */
export const refundCounts = (payment: JsonObject) => isRefund(payment) && !isUndone(payment) && object(payment.metadata).void !== true;
export const refundOf = (payment: JsonObject) => text(object(payment.metadata).related_payment_id);
export const paymentDay = (payment: JsonObject, timeZone: string) => dayIn(payment.received_at || payment.settled_at || payment.created_at, timeZone);
export const disputeLost = (dispute: JsonObject) => ["lost", "accepted"].includes(text(dispute.status).toLowerCase());

/** What happened on a day: money in (or taken back, negative), or a cost. `record_id` names the bill, receipt or expense a cost came from, `label` who was paid, `entered_at` when it was put in. */
export type Movement = { day: string; cents: number; kind: string; record_id?: string; label?: string; entered_at?: string };

/** What was given back of each payment. The payment and its refund records both say; a refund recorded on only one still counts. */
export function refundedCents(money: ProjectMoney): Map<string, number> {
  const refunds = new Map<string, number>();
  for (const payment of money.payments) if (refundCounts(payment)) refunds.set(refundOf(payment), (refunds.get(refundOf(payment)) || 0) + cents(payment.amount_cents));
  for (const payment of money.payments) if (wasReceived(payment)) refunds.set(text(payment.id), Math.min(cents(payment.amount_cents), Math.max(cents(payment.refunded_cents), refunds.get(text(payment.id)) || 0)));
  return refunds;
}

function collectedMovements(money: ProjectMoney): Movement[] {
  const movements: Movement[] = [], back = refundedCents(money), left = new Map<string, number>();
  for (const payment of money.payments) {
    if (!wasReceived(payment)) continue;
    const id = text(payment.id), amount = cents(payment.amount_cents), refunded = back.get(id) || 0;
    movements.push({ day: paymentDay(payment, money.timeZone), cents: amount, kind: "payment" });
    let recorded = 0;
    for (const refund of money.payments) if (refundCounts(refund) && refundOf(refund) === id) {
      const part = Math.min(cents(refund.amount_cents), refunded - recorded);
      recorded += part;
      movements.push({ day: paymentDay(refund, money.timeZone), cents: -part, kind: "refund" });
    }
    if (refunded > recorded) movements.push({ day: dayIn(payment.updated_at, money.timeZone), cents: recorded - refunded, kind: "refund" });
    left.set(id, amount - refunded);
  }
  for (const refund of money.payments) if (refundCounts(refund) && !money.payments.some((payment) => text(payment.id) === refundOf(refund))) {
    movements.push({ day: paymentDay(refund, money.timeZone), cents: -cents(refund.amount_cents), kind: "refund" });
  }
  for (const dispute of money.disputes) if (disputeLost(dispute)) {
    const taken = Math.min(cents(dispute.amount_cents), left.get(text(dispute.transaction_id)) || 0);
    if (taken) movements.push({ day: dayIn(dispute.closed_date || dispute.disposition_date || dispute.updated_at, money.timeZone), cents: -taken, kind: "dispute" });
    left.set(text(dispute.transaction_id), (left.get(text(dispute.transaction_id)) || 0) - taken);
  }
  return movements;
}

// ── What customers owe ───────────────────────────────────────────────────────

export type InvoiceState = "draft" | "due" | "partial" | "overdue" | "paid" | "void";
export type ScheduledState = "upcoming" | "ready" | "overdue";
export type InvoiceBalance = { invoice: JsonObject; state: InvoiceState; amount_cents: number; open_cents: number; paid_cents: number; credited_cents: number; retained_cents: number; /** Its own extra lines and tax while they are on no amount yet. */ extra_cents: number; due_date: string; days_late: number };
/** `amount_cents` null: worked out when the work is done (time and materials). */
export type ScheduledBalance = { obligation: JsonObject; state: ScheduledState; amount_cents: number | null; open_cents: number; due_date: string; days_late: number };
export type Receivables = { invoices: InvoiceBalance[]; scheduled: ScheduledBalance[]; contract_cents: number };

export const isActiveAmount = (obligation: JsonObject) => text(obligation.direction || "inbound") === "inbound" && text(obligation.status) !== "void";
const openOf = (obligation: JsonObject) => Math.max(0, cents(obligation.amount_cents) - cents(obligation.allocated_cents));
/** The amount an invoice's own extra lines and tax become once it is marked due (payments/storage.ts ensureInvoiceReceivable). */
const extraAmountId = (invoiceId: unknown) => `payment_obligation_${text(invoiceId).toLowerCase().replace(/[^a-z0-9_-]+/g, "_").slice(0, 150)}`;
/** The amounts an invoice bills, its own extra lines among them. */
export const billedAmounts = (invoice: JsonObject) => texts([...array(invoice.obligation_ids), extraAmountId(invoice.id)]);
const REPLACED = new Set(["superseded", "void", "archived"]);
/** The customer has it: sent, put in their portal or marked due. Until then it is a draft whatever its amounts say. */
export const invoiceWasGiven = (invoice: JsonObject) => text(invoice.status || "draft") !== "draft" || !!text(invoice.emailed_at) || !!text(invoice.portal_published_at);

/** What an invoice held back, once issued: an amount of its own (payments/retainage.ts). */
export const isRetainage = (obligation: JsonObject) => !!text(object(obligation.metadata).retainage_of);

/** Credits and write-offs put on each invoice. The amounts it bills already have them taken off (`allocated_cents`). */
function creditsByInvoice(money: ProjectMoney) {
  const credits = new Map<string, number>();
  for (const credit of money.credits) if (text(credit.status) !== "void") for (const part of objects(credit.applications)) credits.set(text(part.invoice_id), (credits.get(text(part.invoice_id)) || 0) + cents(part.amount_cents));
  return credits;
}

/** Every invoice and every schedule amount not invoiced yet, with what is open on it and where it stands on `today`. */
export function receivables(money: ProjectMoney, today: string): Receivables {
  return remember(money, `receivables:${today}`, () => {
    const replaced = new Set(money.schedules.filter((schedule) => REPLACED.has(text(schedule.status))).map((schedule) => text(schedule.id)));
    const active = new Map(money.obligations.filter(isActiveAmount).map((obligation) => [text(obligation.id), obligation]));
    const live = money.invoices.filter((invoice) => text(invoice.status) !== "void"), credits = creditsByInvoice(money);
    const held = new Set([...active.values()].filter(isRetainage).map((obligation) => text(object(obligation.metadata).retainage_of)));
    const billed = new Set<string>(), claimed = new Set<string>();
    for (const invoice of live) for (const id of billedAmounts(invoice)) billed.add(id);
    let contract = 0;

    const balance = (invoice: JsonObject): InvoiceBalance => {
      const amount = cents(invoice.total_cents), linked = billedAmounts(invoice).filter((id) => active.has(id)), dueDate = dayIn(invoice.due_date, money.timeZone);
      const done = (state: InvoiceState, open: number, days = 0): InvoiceBalance => ({ invoice, state, amount_cents: amount, open_cents: open, paid_cents: Math.max(0, amount - open - credited - retained), credited_cents: credited, retained_cents: retained, extra_cents: extra, due_date: dueDate, days_late: days });
      let credited = 0, retained = 0, extra = 0;
      if (text(invoice.status) === "void") return { ...done("void", 0), paid_cents: 0 };
      // An amount on two invoices is owed once: the first one has it.
      let open = sum(linked, (id) => claimed.has(id) ? 0 : openOf(active.get(id)!));
      for (const id of linked) claimed.add(id);
      // Until they are an amount of their own, only the invoice has its extra lines and tax.
      extra = active.has(extraAmountId(invoice.id)) ? 0 : cents(invoice.supplemental_receivable_cents);
      open += extra;
      if (invoiceWasGiven(invoice)) contract += extra;
      // An invoice that bills no schedule amount (imported) is owed until it is marked paid.
      if (!linked.length && !extra) { open = text(invoice.status) === "paid" ? 0 : amount; if (invoiceWasGiven(invoice)) contract += amount; }
      open = Math.min(amount, open);
      credited = Math.min(amount, credits.get(text(invoice.id)) || 0);
      retained = Math.min(amount, cents(invoice.retained_cents));
      // Not issued yet, so what it will hold back is still on the amounts it bills.
      if (retained && !held.has(text(invoice.id))) open = Math.max(0, open - retained);
      if (!open) return done("paid", 0);
      if (!invoiceWasGiven(invoice)) return done("draft", open);
      const late = dueDate ? Math.max(0, daysBetween(dueDate, today)) : 0;
      if (late) return done("overdue", open, late);
      return done(amount - open - credited - retained > 0 ? "partial" : "due", open);
    };
    const invoices = money.invoices.map(balance);

    const scheduled: ScheduledBalance[] = [];
    for (const [id, obligation] of active) {
      if (replaced.has(text(obligation.schedule_id)) && !billed.has(id)) continue;
      contract += cents(obligation.amount_cents);
      if (billed.has(id)) continue;
      const open = openOf(obligation), later = !cents(obligation.amount_cents) && !!text(obligation.amount_expression);
      if (!open && !later) continue;
      const due = dayIn(obligation.due_at, money.timeZone), ours = !!text(object(obligation.metadata).recognized_at) || ["project_completion", "node", "manual", "on_invoice", "invoice"].includes(text(obligation.due_rule));
      const late = due && !ours ? daysBetween(due, today) - Math.max(0, Math.round(Number(obligation.grace_days ?? 1) || 0)) : 0;
      scheduled.push({ obligation, amount_cents: later ? null : cents(obligation.amount_cents), open_cents: open, due_date: due, ...(late > 0 ? { state: "overdue", days_late: daysBetween(due, today) } : { state: due && due <= today ? "ready" : "upcoming", days_late: 0 }) });
    }
    return { invoices, scheduled, contract_cents: contract };
  });
}

// ── What bills are open ──────────────────────────────────────────────────────

export type BillState = "open" | "partial" | "overdue" | "paid" | "void";
export function billBalance(bill: JsonObject, timeZone: string, today: string) {
  const amount = cents(bill.amount_cents), paid = Math.min(amount, cents(bill.paid_cents)), due = dayIn(bill.due_date || bill.due_at, timeZone), open = amount - paid;
  if (text(bill.status) === "void") return { state: "void" as BillState, amount_cents: amount, open_cents: 0, paid_cents: paid, due_date: due, days_late: 0 };
  const late = open && due ? Math.max(0, daysBetween(due, today)) : 0;
  return { state: (!open ? "paid" : late ? "overdue" : paid ? "partial" : "open") as BillState, amount_cents: amount, open_cents: open, paid_cents: paid, due_date: due, days_late: late };
}

// ── What a job costs ─────────────────────────────────────────────────────────

export type CostRow = { key: string; label: string; planned_cents: number; actual_cents: number | null; expected_cents: number };
/** A kind of cost whose list has things on it and no price anywhere: what the job costs is then more than the figure says. */
export type Unpriced = { key: string; label: string };
/** `movements`: each cost on the day it was recorded. `spent`: the part of them that is money already gone without a bill to pay, on that day. */
export type ProjectCosts = { unpriced: Unpriced[]; rows: CostRow[]; expected_cents: number | null; to_date_cents: number | null; known: boolean; movements: Movement[]; spent: Movement[] };

const KIND_LABELS: Record<string, string> = { material: "Materials", labor: "Labor", equipment: "Equipment", commission: "Commission", other: "Other" };
const KIND_OF: Record<string, string> = {
  material: "material", materials: "material", material_order: "material", supplier: "material", labor: "labor", crew: "labor", payroll: "labor", subcontractor: "labor", subcontractors: "labor", contractor: "labor",
  equipment: "equipment", rental: "equipment", commission: "commission"
};
const CATEGORY = "expense_category:";
const NO_ROW = new Set(["other", "reimbursement"]);
/** The cost row a category, a bill's kind or a list's type belongs to; a category that is none of the kinds a job is planned in (permits, one the organization made) is its own row. */
export function costKind(value: unknown, money: Pick<ProjectMoney, "categories">) {
  const id = text(value).toLowerCase(), own = money.categories.find((category) => category.id === text(value) && !category.built_in);
  if (own) return own.id;
  return KIND_OF[id] || (!NO_ROW.has(id) && money.categories.some((category) => category.id === id) ? id : "other");
}
export function costLabel(kind: string, money: Pick<ProjectMoney, "categories">) {
  const named = { material: "material_order", labor: "labor", other: "other" }[kind] ?? kind;
  return money.categories.find((category) => category.id === named)?.label || KIND_LABELS[kind] || kind;
}

/** A pay run's bill: the work it pays for is already counted as pay. */
export const isPayrollBill = (bill: JsonObject) => text(bill.kind) === "contractor_payroll" || ["payroll_batch_item", "payroll"].includes(text(object(bill.source).type));
export const countsAsCost = (receipt: JsonObject) => text(receipt.status) === "applied" && cents(receipt.total_cents) > 0 && text(receipt.currency) === "USD" && receipt.credit !== true;
/** A payment out on no bill that is money spent, not pay or a refund. */
export const isDirectSpend = (disbursement: JsonObject) => !texts(disbursement.payable_ids).length && !["voided", "void", "failed"].includes(text(disbursement.status)) && !/payroll|refund|reimburse/.test(text(disbursement.kind)) && !text(object(disbursement.metadata).payroll_batch_id);
export const billVendor = (bill: JsonObject) => text(object(bill.vendor).name || object(bill.payee_ref).name || object(bill.vendor_ref).name);
export const billDay = (bill: JsonObject, timeZone: string) => dayIn(bill.bill_date || bill.created_at, timeZone);
const expenseDay = (expense: JsonObject, timeZone: string) => dayIn(expense.spent_at || expense.updated_at || expense.created_at, timeZone);
export const receiptDay = (receipt: JsonObject, timeZone: string) => dayIn(receipt.purchase_date || receipt.uploaded_at || receipt.created_at, timeZone);

const words = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ");
/** Both named and nothing alike: "ABC Supply" and "ABC Supply Co. #12" are one supplier. */
const differs = (a: string, b: string) => !!text(a) && !!text(b) && words(a)[0] !== words(b)[0];

/** `record_id`: the bill, receipt or expense in the record list (records.ts); "" for a list, which is none. */
type Paper = { record_id: string; type: "bill" | "receipt"; vendor: string; label: string; cents: number; day: string; entered_at: string; kind: string; lists: string[]; own_money?: boolean };
/** `items`: how many things are on the list, priced or not. */
type Line = { key: string; record_id: string; label: string; kind: string; items: number; planned: number; typed: number | null; paid: number; day: string; entered_at: string };

const CLEAR_KINDS = new Set(["material", "labor", "equipment"]);
/** Where a bill or receipt counts: the lists it was filed on that are of its own kind, and what kind that is. `own` is "" when it does not say. */
function costPlace(money: ProjectMoney, item: JsonObject, keys: string[], own: string) {
  const live = remember(money, "list-kinds", () => new Map(costLines(money).map((line) => [line.key, line.kind])));
  // A list that is gone: its kind was written down when the receipt was filed on it.
  const gone = new Map(objects(item.snapshots).map((snapshot) => [text(snapshot.target_key), costKind(snapshot.resource_type, money)])), listKind = (key: string) => live.get(key) ?? gone.get(key) ?? "";
  const category = keys.find((key) => key.startsWith(CATEGORY)), says = category ? costKind(category.slice(CATEGORY.length), money) : own;
  const filed = keys.filter((key) => !key.startsWith(CATEGORY)), guessed = !says && item.matched_by_amount === true;
  const lists = filed.filter((key) => guessed ? listKind(key) !== "labor" : !(CLEAR_KINDS.has(says) && CLEAR_KINDS.has(listKind(key)) && says !== listKind(key)));
  return { lists, kind: says || (lists[0] ? listKind(lists[0]) : filed.length ? "material" : "") || "other" };
}
const expenseKey = (expense: JsonObject) => `supplemental_expense:${text(expense.id)}`;
/** Expenses that paid for lists (`expense_target_keys`), by their key: what those lists came to, never a cost of their own beside them. */
const listExpenses = (money: ProjectMoney) => remember(money, "list-expenses", () => new Map(money.expenses
  .filter((expense) => !["archived", "void"].includes(text(expense.status)) && texts(expense.expense_target_keys).length).map((expense) => [expenseKey(expense), expense])));
export const receiptPlace = (receipt: JsonObject, money: ProjectMoney) =>
  costPlace(money, receipt, [...new Set(texts(receipt.target_keys).flatMap((key) => { const expense = listExpenses(money).get(key); return expense ? texts(expense.expense_target_keys) : [key]; }))], "");

function costPapers(money: ProjectMoney): Paper[] {
  const receipts = money.receipts.filter(countsAsCost), counted = new Set(receipts.map((receipt) => text(receipt.id))), filed = new Set(receipts.flatMap((receipt) => texts(receipt.target_keys)));
  return [
    // Paid already, like a receipt; its own receipts say what it came to when it has them.
    ...[...listExpenses(money)].filter(([key, expense]) => !filed.has(key) && cents(expense.actual_override_cents) > 0).map(([, expense]): Paper => ({
      record_id: `expense:${text(expense.id)}`, type: "receipt", vendor: billVendor(expense), label: billVendor(expense) || text(expense.title), cents: cents(expense.actual_override_cents), day: expenseDay(expense, money.timeZone), entered_at: text(expense.created_at),
      ...costPlace(money, expense, texts(expense.expense_target_keys), costKind(expense.category || expense.resource_type, money))
    })),
    ...money.payables.filter((bill) => text(bill.status) !== "void" && cents(bill.amount_cents) > 0 && !isPayrollBill(bill) && !counted.has(text(object(bill.metadata).receipt_id))).map((bill): Paper => ({
      record_id: `bill:${text(bill.id)}`, type: "bill", vendor: billVendor(bill), label: billVendor(bill), cents: cents(bill.amount_cents), day: billDay(bill, money.timeZone), entered_at: text(bill.created_at), ...costPlace(money, bill, texts(bill.expense_target_keys), costKind(bill.category || bill.kind, money))
    })),
    ...money.disbursements.filter(isDirectSpend).map((paid): Paper => ({ record_id: `expense:${text(paid.id)}`, type: "bill", vendor: "", label: text(paid.notes), cents: cents(paid.amount_cents), day: dayIn(paid.paid_at || paid.created_at, money.timeZone), entered_at: text(paid.created_at), kind: costKind(paid.kind, money), lists: [] })),
    ...receipts.map((receipt): Paper => ({
      record_id: `receipt:${text(receipt.id)}`, type: "receipt", vendor: text(receipt.vendor_name), label: text(receipt.vendor_name) || text(receipt.title), cents: cents(receipt.total_cents), day: receiptDay(receipt, money.timeZone), entered_at: text(receipt.uploaded_at || receipt.created_at), own_money: receipt.own_money === true, ...receiptPlace(receipt, money)
    }))
  ];
}

function costLines(money: ProjectMoney): Line[] {
  const typed = new Map(money.overrides.map((override) => [text(override.target_key), override.active === false || override.actual_cents == null ? null : cents(override.actual_cents)]));
  const day = (item: JsonObject) => dayIn(item.updated_at || item.created_at, money.timeZone);
  return [
    ...money.lists.filter((list) => text(list.status) !== "archived").map((list): Line => {
      const key = `scope_resource_list:${text(list.id)}`, kind = ["labor", "equipment"].includes(text(list.resource_type).toLowerCase()) ? text(list.resource_type).toLowerCase() : "material";
      const ordered = sum(money.orders.filter((order) => text(order.material_list_id) === text(list.id) && !/cancel|void/.test(text(order.status))), (order) => cents(order.paid_cents));
      return { key, record_id: "", label: text(list.title), kind, items: Number(list.items) || 0, planned: cents(list.planned_cents), typed: typed.get(key) ?? null, paid: kind === "labor" ? 0 : Math.max(cents(list.paid_cents), ordered), day: day(list), entered_at: text(list.updated_at || list.created_at) };
    }),
    ...money.expenses.filter((expense) => !["archived", "void"].includes(text(expense.status)) && !listExpenses(money).has(expenseKey(expense))).map((expense): Line => {
      const key = expenseKey(expense);
      return { key, record_id: `expense:${text(expense.id)}`, label: text(object(expense.vendor).name) || text(expense.title), kind: costKind(expense.category || expense.resource_type, money), items: 0, planned: cents(expense.projected_cents), typed: typed.has(key) ? typed.get(key)! : expense.actual_override_cents == null ? null : cents(expense.actual_override_cents), paid: 0, day: expenseDay(expense, money.timeZone), entered_at: text(expense.created_at) };
    })
  ];
}

/** What papers say one purchase, or several at once, came to: the larger side, plus receipts from other suppliers. */
function purchased(papers: Paper[]) {
  const bills = papers.filter((paper) => paper.type === "bill"), receipts = papers.filter((paper) => paper.type === "receipt");
  const other = bills.length ? receipts.filter((receipt) => bills.every((bill) => differs(bill.vendor, receipt.vendor))) : [], same = receipts.filter((receipt) => !other.includes(receipt));
  const total = (items: Paper[]) => sum(items, (item) => item.cents);
  // Receipts above what the bills came to, and those from someone else, were paid without a bill.
  const above = Math.max(0, total(same) - total(bills)), part = total(same) ? above / total(same) : 0;
  const paid = [...same.map((item) => ({ ...item, cents: Math.round(item.cents * part) })), ...other].filter((item) => item.cents && !item.own_money);
  return { counted: [...(total(bills) >= total(same) ? bills : same), ...other], bills: total(bills), receipts: receipts.length > 0, paid };
}

export function projectCosts(money: ProjectMoney): ProjectCosts {
  return remember(money, "costs", () => {
    const closed = money.project?.open === false, lines = costLines(money), papers = costPapers(money), movements: Movement[] = [], spent: Movement[] = [];
    const rows = new Map<string, { planned: number; recorded: number; known: boolean; loose: number; still: number; typed: number }>();
    const priceless = new Set<string>();
    const row = (kind: string) => { let found = rows.get(kind); if (!found) rows.set(kind, found = { planned: 0, recorded: 0, known: false, loose: 0, still: 0, typed: 0 }); return found; };
    const record = (kind: string, amount: number, day: string, record_id = "") => { row(kind).known = true; movements.push({ day, cents: amount, kind, record_id }); };

    // Lists that share a paper are one purchase.
    const parent = new Map(lines.map((line) => [line.key, line.key]));
    const root = (key: string): string => { const up = parent.get(key); if (up === undefined) { parent.set(key, key); return key; } return up === key ? key : root(up); };
    for (const paper of papers) for (const key of paper.lists.slice(1)) parent.set(root(key), root(paper.lists[0]!));
    const groups = new Map<string, { lines: Line[]; papers: Paper[] }>();
    const group = (key: string) => { const id = root(key); let found = groups.get(id); if (!found) groups.set(id, found = { lines: [], papers: [] }); return found; };
    for (const line of lines) group(line.key).lines.push(line);
    for (const paper of papers) if (paper.lists.length) group(paper.lists[0]!).papers.push(paper);

    for (const { lines: listed, papers: filed } of groups.values()) {
      const planned = sum(listed, (line) => line.planned), typed = listed.filter((line) => line.typed != null), found = purchased(filed);
      let counted: Array<{ cents: number; day: string; entered_at: string; record_id: string; label: string }> = found.counted, gone = found.paid as typeof counted;
      const paid = sum(listed, (line) => line.paid), said = sum(typed, (line) => line.typed!);
      const stands = typed.length > 0 && !found.receipts && said >= found.bills;
      if (stands) counted = typed.map((line) => ({ cents: line.typed!, day: line.day, entered_at: line.entered_at, record_id: line.record_id, label: line.label }));
      else if (paid > sum(counted, (item) => item.cents)) counted = listed.filter((line) => line.paid).map((line) => ({ cents: line.paid, day: line.day, entered_at: line.entered_at, record_id: line.record_id, label: line.label }));
      const recorded = sum(counted, (item) => item.cents), known = counted.length > 0;
      if (counted !== found.counted && recorded > found.bills) gone = counted.map((item) => ({ ...item, cents: Math.round(item.cents * (recorded - found.bills) / recorded) }));
      for (const item of gone) spent.push({ day: item.day, entered_at: item.entered_at, cents: item.cents, kind: (listed[0] || filed[0])!.kind, record_id: item.record_id, label: item.label });
      if (!planned && !known) for (const line of listed) if (line.items) priceless.add(line.kind);
      const still = typed.length || (closed && known) ? 0 : Math.max(0, planned - recorded);
      // A purchase across kinds of list is split as they were planned, so the kinds add up to the whole.
      const kinds = [...new Set(listed.map((line) => line.kind))];
      if (!kinds.length) kinds.push(filed[0]!.kind);
      const share = (amount: number, index: number, left: number) => index === kinds.length - 1 ? left : Math.round(amount * (planned ? sum(listed.filter((line) => line.kind === kinds[index]), (line) => line.planned) / planned : 1 / kinds.length));
      for (const item of counted) { let left = item.cents; kinds.forEach((kind, index) => { const part = share(item.cents, index, left); left -= part; if (part || kinds.length === 1) record(kind, part, item.day, item.record_id); row(kind).recorded += part; if (stands) row(kind).typed += part; }); }
      let left = still;
      kinds.forEach((kind, index) => { const part = share(still, index, left); left -= part; row(kind).still += part; });
      for (const line of listed) row(line.kind).planned += line.planned;
    }

    // Papers on no list. The same amount billed and receipted is one purchase.
    const loose = papers.filter((paper) => !paper.lists.length), matched = new Set<Paper>(), proof = new Set<Paper>();
    for (const receipt of loose) if (receipt.type === "receipt") {
      const bill = loose.find((paper) => paper.type === "bill" && !matched.has(paper) && paper.cents === receipt.cents && !differs(paper.vendor, receipt.vendor) && (paper.kind === receipt.kind || (!!paper.vendor && !!receipt.vendor)));
      if (bill) { matched.add(bill); proof.add(receipt); }
    }
    for (const paper of loose) if (!matched.has(paper)) {
      record(paper.kind, paper.cents, paper.day, paper.record_id); row(paper.kind).loose += paper.cents;
      if (paper.type === "receipt" && !paper.own_money && !proof.has(paper)) spent.push({ day: paper.day, entered_at: paper.entered_at, cents: paper.cents, kind: paper.kind, record_id: paper.record_id, label: paper.label });
    }

    const labor = money.payroll.filter((entry) => entry.type === "labor" && entry.state === "accrued"), earned = sum(labor, (entry) => entry.cents);
    if (labor.length) {
      // A labor cost typed on a list and the pay earned for it are the same work: only what was typed above the pay is added.
      const same = Math.max(0, Math.min(row("labor").typed, earned));
      for (const entry of labor) record("labor", entry.cents, entry.day);
      if (same) movements.push({ day: movements.find((movement) => movement.kind === "labor")!.day, cents: -same, kind: "labor" });
      row("labor").loose += earned - same;
    }

    const commission = money.payroll.filter((entry) => entry.type === "commission"), accrued = commission.filter((entry) => entry.state === "accrued");
    const commissionToDate = sum(accrued, (entry) => entry.cents), commissionExpected = commissionToDate + sum(commission.filter((entry) => entry.state === "projected"), (entry) => entry.cents);
    for (const entry of accrued) movements.push({ day: entry.day, cents: entry.cents, kind: "commission" });

    const order = ["material", "labor", "equipment", "commission", "other"], rank = (kind: string) => order.includes(kind) ? order.indexOf(kind) : order.length;
    const costRows: CostRow[] = [...rows].filter(([, facts]) => facts.planned || facts.known).map(([kind, facts]) => ({
      key: kind, label: costLabel(kind, money), planned_cents: facts.planned, actual_cents: facts.known ? facts.recorded + facts.loose : null, expected_cents: facts.recorded + Math.max(facts.loose, facts.still)
    }));
    const known = costRows.length > 0, recorded = costRows.some((item) => item.actual_cents != null);
    if (commission.length) costRows.push({ key: "commission", label: costLabel("commission", money), planned_cents: commissionExpected, actual_cents: accrued.length ? commissionToDate : null, expected_cents: commissionExpected });
    costRows.sort((a, b) => rank(a.key) - rank(b.key) || a.label.localeCompare(b.label));
    return {
      rows: costRows, known, movements, spent,
      unpriced: [...priceless].filter((kind) => { const facts = rows.get(kind); return !facts || (!facts.planned && !facts.known); }).sort((a, b) => rank(a) - rank(b)).map((key) => ({ key, label: costLabel(key, money) })),
      expected_cents: known ? sum(costRows, (item) => item.expected_cents) : null,
      to_date_cents: recorded ? sum(costRows, (item) => item.actual_cents || 0) : null
    };
  });
}

// ── One project ──────────────────────────────────────────────────────────────

export type ProjectFigures = {
  contract_cents: number; collected_cents: number; owed_cents: number; overdue_cents: number; invoiced_cents: number; draft_cents: number;
  /** What was agreed and is on no sent invoice yet. An extra on a draft joins the contract when it is sent. */
  to_invoice_cents: number;
  retained_cents: number; credited_cents: number; tax_cents: number; to_pay_cents: number; to_pay_overdue_cents: number;
  /** Null: not known. Never read as zero. */
  cost_cents: number | null; cost_to_date_cents: number | null; cost_known: boolean; profit_cents: number | null; profit_to_date_cents: number | null;
  /** The sales tax in what was collected. */
  tax_collected_cents: number;
  /** What was collected above what was agreed: the customer's money still, so no part of what the job made. */
  overpaid_cents: number;
  /** Everything the customer has still to pay, asked for or not: owed, drafts, amounts to invoice and retainage. */
  remaining_cents: number;
  /** Kinds of cost with work listed and no price: cost is too low and profit too high by them. */
  unpriced: Unpriced[];
  /** The job is under way and nothing was planned, so its cost is only what was spent until now: profit reads high by what is still to come. */
  so_far: boolean;
  /** Expected profit as a part of revenue: 0.324 is 32.4 %. Null too while something is not priced or only spent so far: it would only look certain. */
  margin: number | null;
  costs: CostRow[];
  next_due: { date: string; amount_cents: number; title: string; number: string; record_id: string } | null;
};

const OWED = new Set(["due", "partial", "overdue"]);

export function projectFigures(money: ProjectMoney, today: string): ProjectFigures {
  return remember(money, `figures:${today}`, () => {
    const { invoices, scheduled, contract_cents } = receivables(money, today), costs = projectCosts(money), given = invoices.filter((item) => item.state !== "void" && item.state !== "draft");
    const owed = [...given, ...scheduled].filter((item) => OWED.has(item.state)), bills = money.payables.map((bill) => billBalance(bill, money.timeZone, today));
    const collected = sum(remember(money, "collected", () => collectedMovements(money)), (movement) => movement.cents);
    const credited = sum(money.credits.filter((credit) => text(credit.status) !== "void"), (credit) => cents(credit.amount_cents));
    const tax = sum(given, (item) => cents(item.invoice.tax_cents)), taxCollected = sum(given, (item) => item.amount_cents ? Math.round(cents(item.invoice.tax_cents) * item.paid_cents / item.amount_cents) : 0);
    // Money above the contract goes back or pays for something else. With nothing agreed, what came in is what was earned.
    const agreed = contract_cents ? Math.max(0, contract_cents - credited) : collected, overpaid = Math.max(0, collected - agreed);
    const revenue = agreed - tax, nothingYet = !contract_cents && !collected && !costs.to_date_cents;
    const profit = costs.expected_cents == null || nothingYet ? null : revenue - costs.expected_cents;
    const remaining = sum([...invoices, ...scheduled], (item) => item.open_cents), toPay = sum(bills, (item) => item.open_cents), done = money.project?.open === false || (contract_cents > 0 && collected > 0 && !remaining && !toPay);
    const so_far = costs.known && !done && !costs.rows.some((row) => row.planned_cents);
    const coming = [
      ...given.filter((item) => item.open_cents && item.due_date >= today).map((item) => ({ date: item.due_date, amount_cents: item.open_cents, title: text(item.invoice.title), number: text(item.invoice.invoice_number), record_id: `invoice:${text(item.invoice.id)}` })),
      ...scheduled.filter((item) => item.open_cents && item.due_date >= today).map((item) => ({ date: item.due_date, amount_cents: item.open_cents, title: text(item.obligation.label || item.obligation.title), number: "", record_id: `scheduled:${text(item.obligation.id)}` }))
    ].sort((a, b) => a.date.localeCompare(b.date) || a.record_id.localeCompare(b.record_id));
    return {
      contract_cents, collected_cents: collected,
      owed_cents: sum(owed, (item) => item.open_cents), overdue_cents: sum(owed.filter((item) => item.state === "overdue"), (item) => item.open_cents),
      invoiced_cents: sum(given, (item) => item.amount_cents), draft_cents: sum(invoices.filter((item) => item.state === "draft"), (item) => item.open_cents), to_invoice_cents: sum(scheduled.filter((item) => !isRetainage(item.obligation)), (item) => item.open_cents) + sum(invoices.filter((item) => item.state === "draft"), (item) => Math.max(0, item.open_cents - item.extra_cents)),
      retained_cents: sum(scheduled.filter((item) => isRetainage(item.obligation)), (item) => item.open_cents), credited_cents: credited, tax_cents: tax, tax_collected_cents: taxCollected, overpaid_cents: overpaid,
      remaining_cents: remaining,
      to_pay_cents: toPay, to_pay_overdue_cents: sum(bills.filter((item) => item.state === "overdue"), (item) => item.open_cents),
      cost_cents: costs.expected_cents, cost_to_date_cents: costs.to_date_cents, cost_known: costs.known,
      profit_cents: profit, profit_to_date_cents: costs.to_date_cents == null ? null : collected - overpaid - taxCollected - costs.to_date_cents,
      unpriced: costs.unpriced, so_far, margin: profit == null || revenue <= 0 || so_far || costs.unpriced.length ? null : Math.round(profit / revenue * 1000) / 1000,
      costs: costs.rows, next_due: coming[0] || null
    };
  });
}

// ── The company ──────────────────────────────────────────────────────────────

export type CompanyFigures = {
  owed_cents: number; overdue_cents: number; to_pay_cents: number; to_pay_overdue_cents: number; collected_cents: number;
  /** Null when no cost was ever recorded: spent and profit are then not known. */
  spent_cents: number | null; profit_cents: number | null;
  /** Projects that were paid something and have no cost recorded: profit reads high by what they cost. */
  jobs_without_costs: number;
};

/** The company's figures over these projects and the money on none; collected and spent within `from` to `through`, both days included. */
export function companyFigures(monies: ProjectMoney[], today: string, period: { from?: string; through?: string } = {}): CompanyFigures {
  const figures = monies.map((money) => projectFigures(money, today));
  const within = (movements: Movement[]) => sum(movements.filter((item) => (!period.from || item.day >= period.from) && (!period.through || item.day <= period.through)), (item) => item.cents);
  const received = monies.map((money) => within(remember(money, "collected", () => collectedMovements(money)))), collected = sum(received, (amount) => amount);
  // A period's part of what a project collected that is not its own: sales tax, and what was paid above the contract.
  const others = received.reduce((total, amount, index) => { const whole = figures[index]!; return total + (whole.collected_cents ? Math.round((whole.tax_collected_cents + whole.overpaid_cents) * amount / whole.collected_cents) : 0); }, 0);
  const spent = figures.some((item) => item.cost_to_date_cents != null) ? sum(monies, (money) => within(projectCosts(money).movements)) : null;
  return {
    owed_cents: sum(figures, (item) => item.owed_cents), overdue_cents: sum(figures, (item) => item.overdue_cents), to_pay_cents: sum(figures, (item) => item.to_pay_cents), to_pay_overdue_cents: sum(figures, (item) => item.to_pay_overdue_cents),
    collected_cents: collected, spent_cents: spent, profit_cents: spent == null ? null : collected - others - spent,
    jobs_without_costs: figures.filter((item, index) => monies[index]!.project && item.collected_cents > 0 && item.cost_to_date_cents == null).length
  };
}
export const everyMoney = (facts: MoneyFacts) => [...facts.projects, facts.loose];
