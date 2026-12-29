/**
 * Every piece of money as one shape: what the Financials lists show and what a row opens (docs/architecture/
 * financials-app.md, "One record"). Rows are worked out from the facts and the figures, never stored. A project's rows are
 * kept with its facts, so a company list only builds those of the projects that changed.
 *
 * Signs: what lowers a list is negative (a refund, a credit, a supplier's credit note). `amount_cents` null is an amount
 * nobody knows yet. An empty `title` is a record with nothing of its own to say: its type and number name it.
 */
import { wasCharged } from "../payments/corrections.js";
import { badRequest } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";
import { remember, type ProjectMoney } from "./facts.js";
import {
  billBalance, billDay, billedAmounts, billVendor, costKind, costLabel, isDirectSpend, isRefund, isRetainage, isUnmatched, paymentDay, receiptDay, receiptPlace, receivables, refundCounts, refundedCents, refundOf, wasReceived
} from "./figures.js";
import type { QuickBooksMark, QuickBooksPart } from "./quickbooks.js";
import { financingState, financingSteps, toCollect } from "./financing.js";
import { RECORD_SORTS, RECORD_STATES, RECORD_TYPES, type RecordFilters, type RecordsQuery, type RecordState, type RecordType } from "./query.js";
import { array, cents, dayIn, daysBetween, object, objects, sum, text, texts } from "./values.js";

export type RecordAction = "edit" | "send" | "remind" | "invoice" | "record_payment" | "charge" | "clear" | "unclear" | "bounce" | "apply" | "pay" | "review" | "move" | "refund" | "credit" | "void" | "respond" | "quickbooks_retry" | "download" | "reimburse_approve" | "reimburse_ask" | "reimburse_decline" | "funded" | "close" | "reopen";
export type FinanceRecord = {
  id: string; type: RecordType; direction: "in" | "out";
  /** Tells apart what one type covers: `writeoff` (credit), `retainage` (scheduled), `unmatched` (payment), `payroll` (bill), `supplier_credit` (receipt). */
  kind: string;
  title: string; number: string; party: { name: string; contact_id?: string; vendor_id?: string } | null; project: { id: string; title: string; address: string } | null; branch_id: string;
  date: string; due_date: string; days_late: number; state: RecordState; amount_cents: number | null; open_cents: number; currency: string;
  method: string; method_detail: string; category: string; category_key: string; memo: string; files: number;
  payout_id?: string; invoice_ids?: string[]; parent_id?: string;
  /** The invoice or scheduled payment a customer's funded loan is to pay: what `send` and `invoice` of a financing record act on. Without one, `invoice` writes a new one. */
  next_id?: string;
  /** Money of a payment on no invoice or scheduled payment yet; what of a credit is not used yet. */
  unapplied_cents?: number; /** Who a payment recorded by hand came from, when that was said. */ payer?: string; fee_cents?: number; retained_cents?: number; credited_cents?: number;
  /** The last day the customer was reminded of an invoice with something still open. */
  reminded_on?: string;
  quickbooks: QuickBooksMark; can: RecordAction[];
  /** The one of `can` it waits for now, which a row offers as its button; "" when it waits for nothing. */
  next: RecordAction | "";
};
/** A row and what the reads need beside it. `repeats`: its amount is on other rows too, so a total leaves it out. */
export type Row = { record: FinanceRecord; item: JsonObject; money: ProjectMoney; books: QuickBooksPart | null; repeats: boolean };

// ── Words ────────────────────────────────────────────────────────────────────

export function methodWord(value: unknown) {
  const method = object(value), type = text(method.type || method.kind || (typeof value === "string" ? value : "")).toLowerCase();
  if (!type) return "";
  if (type === "manual") return "other";
  if (/financ|loan/.test(type)) return "financing";
  if (/card/.test(type)) return "card";
  if (/wire/.test(type)) return "wire";
  if (/ach|bank|echeck|e-check|transfer/.test(type)) return "ach";
  return /check|cheque/.test(type) ? "check" : /cash/.test(type) ? "cash" : type;
}
const METHOD_ONLY = /^(e-?check|check|cheque|cash|(credit |debit )?card|bank|bank (transfer|account)|transfer|ach|wire( transfer)?|other|manual|payment)$/i;
/** What tells it from others paid the same way: a check's number ("#1044"), the card ("Visa ending in 1111"). */
function methodDetail(value: unknown) {
  const method = object(value), label = text(method.label || method.detail), reference = text(method.check_number || method.reference), own = METHOD_ONLY.test(label) || label.toLowerCase() === text(method.type).toLowerCase() ? "" : label;
  if (methodWord(method) !== "check") return own || reference;
  const number = reference || /#\s*(\S+)/.exec(label)?.[1] || "";
  return number ? `#${number.replace(/^#\s*/, "")}` : own;
}
const fileCount = (item: JsonObject) => array(item.attachments).length;

// ── One project's rows ───────────────────────────────────────────────────────

const DISPUTE_WON = new Set(["won", "closed", "cancelled"]), DISPUTE_LOST = new Set(["lost", "accepted"]), ANSWERED = new Set(["submitted", "filed"]);
const PAYOUT_ARRIVED = new Set(["completed", "paid", "arrived"]), PAYOUT_FAILED = new Set(["failed", "returned", "canceled", "cancelled", "voided"]);
/** Bills that are pay or money owed to our own people: they never go to QuickBooks. */
const OWN_BILLS = new Set(["contractor_payroll", "payroll", "labor", "reimbursement"]), PEOPLE = new Set(["organization_user", "user", "resource_group", "crew", "group", "assignee"]);

/** The rows of one project, or of the money on none, in no order of their own. */
export function moneyRows(money: ProjectMoney, today: string): Row[] {
  return remember(money, `rows:${today}`, () => {
    const { project, timeZone } = money, rows: Row[] = [], at = (value: unknown) => dayIn(value, timeZone);
    const place = project ? { id: project.id, title: project.title, address: project.address } : null;
    const customer = project && (project.customer || project.contact_id) ? { name: project.customer, ...(project.contact_id ? { contact_id: project.contact_id } : {}) } : null;
    const person = (value: unknown) => { const ref = object(value), id = text(ref.contact_id || ref.id), name = text(ref.name); return name || id ? { name: name || customer?.name || "", ...(id ? { contact_id: id } : {}) } : customer; };
    const add = (type: RecordType, item: JsonObject, facts: Partial<FinanceRecord> & { state: RecordState; amount_cents: number | null }, more: { books?: QuickBooksPart | null; repeats?: boolean } = {}) => {
      const outward = type === "bill" || type === "expense" || type === "receipt";
      const record: FinanceRecord = {
        id: `${type}:${text(item.id)}`, type, direction: outward ? "out" : "in", kind: "", title: "", number: "", party: outward ? null : customer, project: place, branch_id: text(item.branch_id) || project?.branch_id || "default",
        date: at(item.created_at), due_date: "", days_late: 0, open_cents: 0, currency: text(item.currency).toUpperCase() || "USD", method: methodWord(item.method), method_detail: methodDetail(item.method), category: "", category_key: "",
        memo: text(item.notes), files: fileCount(item), quickbooks: null, can: [], next: "", ...facts
      };
      rows.push({ record, item, money, books: more.books ?? null, repeats: more.repeats === true });
    };
    // Which of the job's costs it is part of, and the category it was given itself: a subcontractor's bill is labor.
    const cost = (value: unknown, kind = costKind(value, money)) => ({ category_key: kind, category: money.categories.find((category) => category.id === text(value).toLowerCase())?.label || costLabel(kind, money) });

    const { invoices, scheduled } = receivables(money, today);
    for (const { invoice, state, amount_cents, open_cents, paid_cents, credited_cents, retained_cents, due_date, days_late } of invoices) {
      const id = text(invoice.id), issued = at(invoice.issue_date || invoice.created_at), published = !!text(invoice.portal_published_at), reminded_on = open_cents > 0 && text(invoice.reminded_at) ? at(invoice.reminded_at) : "";
      const can: RecordAction[] = state === "void" ? ["download"] : state === "draft" ? ["send", "edit", "record_payment", "download", "void"] : state === "paid" ? ["send", "download"]
        : ["remind", "send", "record_payment", "charge", ...(published ? ["credit"] as const : []), "edit", "download", ...(paid_cents || credited_cents ? [] : ["void"] as const)];
      add("invoice", invoice, {
        number: text(invoice.invoice_number), title: text(invoice.title), party: person(invoice.customer), date: issued, due_date, days_late, state, amount_cents, open_cents, can, next: state === "draft" ? "send" : reminded_on !== today && (state === "overdue" || (open_cents > 0 && !!due_date && due_date <= today)) ? "remind" : "", ...(reminded_on ? { reminded_on } : {}),
        ...(retained_cents ? { retained_cents } : {}), ...(credited_cents ? { credited_cents } : {})
      }, { books: { links: [`invoice:${id}`], sends: "invoices", date: issued, goes: state !== "void" && text(invoice.status || "draft") !== "draft" } });
    }
    for (const { obligation, state, amount_cents, open_cents, due_date, days_late } of scheduled) {
      const billable = ["proposal", "document"].includes(text(object(obligation.source).type)) && open_cents > 0;
      add("scheduled", obligation, {
        kind: isRetainage(obligation) ? "retainage" : "", title: text(obligation.label || obligation.title), party: person(obligation.contact_ref), due_date, days_late, state, amount_cents, open_cents, date: due_date, memo: text(obligation.notes || obligation.description), method: "", method_detail: "",
        can: [...(billable ? ["invoice"] as const : []), ...(open_cents ? ["record_payment", "charge"] as const : []), "edit"], next: billable ? "invoice" : ""
      });
    }

    const back = refundedCents(money), disputes = new Map(money.disputes.map((dispute) => [text(dispute.transaction_id), dispute])), applied = appliedByPayment(money);
    const paidWith = new Map(money.payments.map((payment) => [text(payment.id), payment.method]));
    for (const payment of money.payments) {
      const id = text(payment.id), status = text(payment.status), amount = cents(payment.amount_cents), date = paymentDay(payment, timeZone), meta = object(payment.metadata);
      if (isRefund(payment)) {
        const parent = refundOf(payment), counts = refundCounts(payment), method = methodWord(payment.method) ? payment.method : paidWith.get(parent);
        add("refund", payment, {
          method: methodWord(method), method_detail: methodDetail(method), memo: text(payment.notes) || text(meta.refund_reason),
          party: person(payment.contact_ref), date, amount_cents: -amount, state: text(meta.provider_refund_status) === "pending" ? "pending" : counts ? "done" : "failed", ...(parent ? { parent_id: `payment:${parent}` } : {}), can: []
        }, { books: { links: [`refund:${id}`], sends: "refunds", date, goes: counts } });
        continue;
      }
      if (text(payment.direction) !== "inbound") continue;
      const unmatched = isUnmatched(payment), received = wasReceived(payment), refunded = back.get(id) || 0, unapplied = received ? Math.max(0, amount - refunded - (applied.get(id) || 0)) : 0;
      const state: RecordState = ["voided", "void"].includes(status) ? "void" : ["failed", "returned", "canceled", "cancelled"].includes(status) ? "failed" : !received ? "pending"
        : refunded >= amount ? "refunded" : refunded ? "part_refunded" : text(payment.cleared_at) ? "cleared" : "received";
      const outside = text(meta.quickbooks_payment_id), dispute = disputes.get(id);
      // The processor says itself what cleared or came back, and QuickBooks keeps what was entered there.
      const imported = text(meta.source) === "quickbooks", byHand = !wasCharged(payment) && !imported, banked = byHand && ["check", "ach", "wire"].includes(methodWord(payment.method));
      const can: RecordAction[] = unmatched ? ["apply", ...(byHand ? ["void"] as const : [])] : state === "received" || state === "cleared" ? [
        "apply", "refund", "download", ...(byHand ? ["edit"] as const : []), ...(banked && state === "received" ? ["clear"] as const : []), ...(byHand && state === "cleared" ? ["unclear"] as const : []), ...(imported || dispute ? [] : ["move"] as const), ...(banked ? ["bounce"] as const : []), ...(byHand ? ["void"] as const : [])
      ] : state === "part_refunded" ? ["refund", "download"] : state === "refunded" ? ["download"] : state === "failed" && money.project ? ["record_payment", "charge"] : [];
      add("payment", payment, {
        kind: unmatched ? "unmatched" : dispute ? "disputed" : "", party: person(object(payment.contact_ref).id || object(payment.contact_ref).name ? payment.contact_ref : { id: payment.customer_id }), date, amount_cents: amount, state, can, next: unmatched ? "apply" : state === "failed" && money.project ? "record_payment" : "",
        ...(text(payment.payout_id) ? { payout_id: `payout:${text(payment.payout_id)}` } : {}), ...(cents(payment.fee_cents) ? { fee_cents: cents(payment.fee_cents) } : {}), ...(unapplied ? { unapplied_cents: unapplied } : {}),
        invoice_ids: invoicesPaid(money, id), memo: text(payment.failure_reason) || text(payment.notes), ...(text(meta.payer) ? { payer: text(meta.payer) } : {})
      }, { books: imported ? { links: [`payment_in:${outside}`], sends: "payments", date, goes: false } : { links: [`payment:${id}`], sends: "payments", date, goes: received && text(payment.kind) === "customer_payment" } });
    }
    for (const credit of money.credits) {
      const amount = cents(credit.amount_cents), used = cents(credit.applied_cents), state: RecordState = text(credit.status) === "void" ? "void" : used >= amount ? "applied" : "open", invoice = text(credit.invoice_id);
      add("credit", credit, {
        ...(text(credit.kind) === "writeoff" ? { kind: "writeoff", title: "Write-off" } : {}), party: person(credit.contact_ref), amount_cents: -amount, state, memo: text(credit.reason), ...(state === "open" ? { unapplied_cents: amount - used } : {}),
        ...(invoice ? { invoice_ids: [`invoice:${invoice}`] } : {}), can: state === "open" ? ["apply", "void"] : state === "applied" ? ["void"] : []
      });
    }
    for (const dispute of money.disputes) {
      const status = text(dispute.status).toLowerCase(), answer = text(object(dispute.response).status);
      const state: RecordState = DISPUTE_LOST.has(status) ? "lost" : DISPUTE_WON.has(status) ? "won" : ANSWERED.has(answer) ? "open" : "needs_response", due = state === "needs_response" ? at(dispute.respond_by) : "";
      add("dispute", dispute, {
        date: at(dispute.opened_at || dispute.created_at), due_date: at(dispute.respond_by), days_late: due ? Math.max(0, daysBetween(due, today)) : 0, amount_cents: cents(dispute.amount_cents), state, memo: text(dispute.reason), method: "card", files: array(object(dispute.response).attachments).length,
        ...(text(dispute.transaction_id) ? { parent_id: `payment:${text(dispute.transaction_id)}` } : {}), ...(state === "needs_response" ? { can: ["respond"], next: "respond" } : {})
      });
    }
    // Payouts are the company's: a project's facts only hold the ones its payments went out with.
    if (!project) for (const payout of money.payouts) {
      const status = text(payout.status).toLowerCase(), state: RecordState = PAYOUT_ARRIVED.has(status) ? "arrived" : PAYOUT_FAILED.has(status) ? "failed" : "on_the_way", date = at(payout.arrived_at || payout.expected_arrival_at || payout.created_at);
      add("payout", payout, { party: null, date, amount_cents: cents(payout.amount_cents), state, fee_cents: cents(payout.fee_cents) }, { books: { links: [`deposit:${text(payout.id)}`], sends: "deposits", date, goes: state === "arrived" } });
    }

    for (const bill of money.payables) {
      const { state, amount_cents, open_cents, paid_cents, due_date, days_late } = billBalance(bill, timeZone, today), vendor = object(bill.vendor), payee = object(bill.payee_ref), kind = text(bill.kind), date = billDay(bill, timeZone);
      const name = billVendor(bill), id = text(vendor.id) || (text(payee.kind) === "organization_connection" ? text(payee.id) : ""), own = OWN_BILLS.has(kind) || text(object(bill.source).type) === "receipt" || PEOPLE.has(text(payee.kind));
      add("bill", bill, {
        kind: /payroll/.test(kind) ? "payroll" : kind === "reimbursement" ? "reimbursement" : "", title: text(bill.title) || (name ? "" : text(bill.memo || bill.notes)), memo: text(bill.memo || bill.notes), number: text(bill.bill_number || object(bill.metadata).document_number), party: name ? { name, ...(id ? { vendor_id: id } : {}) } : null,
        date, due_date, days_late, state, amount_cents, open_cents, ...cost(bill.category || kind),
        can: state === "void" ? [] : /payroll/.test(kind) ? (state === "paid" ? [] : ["pay"]) : state === "paid" ? ["edit"] : ["pay", "edit", ...(paid_cents ? [] : ["move", "void"] as const)], next: state === "void" || state === "paid" ? "" : "pay"
      }, { books: own ? null : { links: [`bill:${text(bill.id)}`], sends: "bills", date, goes: !!name && state !== "void" } });
    }
    const counted = money.receipts.filter((receipt) => text(receipt.status) === "applied" && !receipt.credit), typed = new Map(money.overrides.filter((override) => override.active !== false && override.actual_cents != null).map((override) => [text(override.target_key), cents(override.actual_cents)]));
    for (const expense of money.expenses) {
      const key = `supplemental_expense:${text(expense.id)}`, filed = counted.filter((receipt) => texts(receipt.target_keys).includes(key)), actual = typed.get(key) ?? (expense.actual_override_cents == null ? null : cents(expense.actual_override_cents));
      const gone = ["void", "archived"].includes(text(expense.status)), paid = filed.length > 0 || actual != null, amount = filed.length ? sum(filed, (receipt) => cents(receipt.total_cents)) : actual ?? cents(expense.projected_cents), date = at(expense.spent_at || expense.created_at);
      add("expense", expense, { title: text(expense.title), party: vendorOf(expense.vendor), date, state: gone ? "void" : paid ? "paid" : "planned", amount_cents: amount, files: fileCount(expense) + filed.length, ...cost(expense.category || expense.resource_type), can: gone ? [] : ["edit", "move", "void"] },
        { repeats: filed.length > 0, books: { links: [`expense:${text(expense.id)}`], sends: "expenses", date, goes: !gone && actual != null && !filed.length } });
    }
    for (const paid of money.disbursements) if (isDirectSpend(paid)) {
      add("expense", paid, { kind: "payment_out", title: text(paid.notes), memo: "", date: at(paid.paid_at || paid.created_at), state: "paid", amount_cents: cents(paid.amount_cents), ...cost(paid.kind) });
    }
    for (const receipt of money.receipts) {
      const id = text(receipt.id), status = text(receipt.status), total = cents(receipt.total_cents), credit = receipt.credit === true, state: RecordState = status === "void" ? "void" : status === "applied" ? "applied" : status === "processing" ? "reading" : "review", date = receiptDay(receipt, timeZone);
      const place = texts(receipt.target_keys).length ? receiptPlace(receipt, money) : null, list = objects(receipt.snapshots).find((snapshot) => place?.lists.includes(text(snapshot.target_key))), files = Object.keys(object(receipt.file)).length ? 1 : 0;
      add("receipt", receipt, {
        kind: credit ? "supplier_credit" : "", title: receiptTitle(receipt), number: text(receipt.number), party: text(receipt.vendor_name) ? { name: text(receipt.vendor_name) } : null, date, state, amount_cents: total ? (credit ? -total : total) : null, files, memo: "",
        ...(place ? { ...cost(texts(receipt.target_keys).find((key) => key.startsWith("expense_category:"))?.slice(17), place.kind), ...(text(list?.title) ? { category: text(list?.title) } : {}) } : {}), currency: text(receipt.currency) || "USD",
        can: state === "void" ? [] : [...(state === "reading" ? [] : ["review"] as const), "move", ...(files ? ["download"] as const : []), "void"], next: state === "review" ? "review" : ""
      }, { books: { links: [`receipt:${id}`, `bill:${id}`], sends: "bills", date, goes: state === "applied" && total > 0 && !credit && text(receipt.currency) === "USD" && texts(receipt.target_keys).length > 0 } });
    }
    // A loan is the customer's money: no amount, and in no total.
    const next = money.financing.length ? toCollect(rows) : undefined;
    for (const loan of money.financing) {
      const state = financingState(loan, money, today);
      add("financing", loan, { kind: text(loan.type), title: text(loan.product), date: at(loan.funded_at || loan.applied_at || loan.opened_at), state, amount_cents: null, memo: "", ...financingSteps(state, next) }, { repeats: true });
    }
    return rows;
  });
}
/** What a receipt says it is. One named after its vendor ("Ace Hardware Receipt") says nothing its vendor does not. */
/** What a receipt says beyond its vendor and number, which stand beside it ("Harbor Supply Receipt 44871" says nothing more). */
const receiptTitle = (receipt: JsonObject) => {
  const title = text(receipt.title), vendor = text(receipt.vendor_name).toLowerCase(), number = text(receipt.number).toLowerCase();
  const left = vendor && title.toLowerCase().startsWith(vendor) ? title.slice(vendor.length).replace(/^[\s\-–:·,]+/, "") : title;
  const words = left.toLowerCase().replace(/^receipt\b/, "").replace(/^[\s#:]+/, "").trim();
  return !words || words === number ? "" : left;
};
const vendorOf = (value: unknown) => { const vendor = object(value), name = text(vendor.name); return name ? { name, ...(text(vendor.id) ? { vendor_id: text(vendor.id) } : {}) } : null; };
export const liveAllocations = (money: ProjectMoney) => money.allocations.filter((allocation) => !["reversed", "void"].includes(text(allocation.status)));
/** What of each payment is on an amount owed now. A refund takes it off again under its own id, so it counts with its payment. */
function appliedByPayment(money: ProjectMoney) {
  const applied = new Map<string, number>(), parent = new Map(money.payments.filter(isRefund).map((refund) => [text(refund.id), refundOf(refund)]));
  for (const allocation of liveAllocations(money)) { const id = parent.get(text(allocation.payment_id)) || text(allocation.payment_id); applied.set(id, (applied.get(id) || 0) + Math.round(Number(allocation.amount_cents) || 0)); }
  return applied;
}
/** The invoice that bills each amount, by the amount's id; the oldest when two do. */
export function invoiceByAmount(money: ProjectMoney): Map<string, JsonObject> {
  return remember(money, "invoice-by-amount", () => {
    const found = new Map<string, JsonObject>();
    for (const invoice of money.invoices) if (text(invoice.status) !== "void") for (const id of billedAmounts(invoice)) if (!found.has(id)) found.set(id, invoice);
    return found;
  });
}
function invoicesPaid(money: ProjectMoney, paymentId: string) {
  const byAmount = invoiceByAmount(money);
  return [...new Set(liveAllocations(money).filter((allocation) => text(allocation.payment_id) === paymentId && Number(allocation.amount_cents) > 0).map((allocation) => byAmount.get(text(allocation.obligation_id))).filter((invoice) => !!invoice).map((invoice) => `invoice:${text(invoice!.id)}`))];
}

// ── A question ───────────────────────────────────────────────────────────────

const SEARCH = new WeakMap<Row, string>();
function searchText(row: Row) {
  let words = SEARCH.get(row);
  if (words === undefined) {
    const { record } = row, amount = record.amount_cents == null ? "" : (Math.abs(record.amount_cents) / 100).toFixed(2);
    SEARCH.set(row, words = [record.title, record.number, record.party?.name, record.project?.title, record.project?.address, record.memo, record.category, record.method_detail, amount, amount.replace(/\B(?=(\d{3})+(?!\d))/g, ",")].filter(Boolean).join("\n").toLowerCase());
  }
  return words;
}
/** What a row must be for a question. `states` and `types` are asked apart, for the counts beside them. */
function matcher(filters: RecordFilters) {
  const words = text(filters.q).toLowerCase().split(/\s+/).filter(Boolean), party = text(filters.party).toLowerCase(), category = text(filters.category).toLowerCase(), method = text(filters.method).toLowerCase(), by = filters.date_field === "due" ? "due_date" : "date";
  return (row: Row) => {
    const { record } = row, day = record[by];
    return (!filters.direction || record.direction === filters.direction)
      && (filters.stage !== "to_invoice" || (record.type === "scheduled" ? ["upcoming", "ready", "overdue"].includes(record.state) : record.type === "invoice" && record.state === "draft"))
      && (!filters.from || (!!day && day >= filters.from)) && (!filters.through || (!!day && day <= filters.through))
      && (!party || [record.party?.contact_id, record.party?.vendor_id, record.party?.name].some((value) => text(value).toLowerCase() === party))
      && (!category || record.category_key.toLowerCase() === category || record.category.toLowerCase() === category) && (!method || record.method === method)
      && (!words.length || words.every((word) => searchText(row).includes(word.replace(/^[$#]/, ""))));
  };
}
const oneOf = (wanted: string[] | undefined, value: string) => !wanted?.length || wanted.includes(value);
const isIn = (row: Row, filters: RecordFilters) => oneOf(filters.types, row.record.type) && oneOf(filters.states, row.record.state);

type Key = string | number | null;
const KEYS: Record<typeof RECORD_SORTS[number], (record: FinanceRecord) => Key> = {
  date: (record) => record.date || null, due: (record) => record.due_date || null, amount: (record) => record.amount_cents, open: (record) => record.open_cents, name: (record) => text(record.party?.name || record.title).toLowerCase() || null,
  project: (record) => record.project?.title.toLowerCase() || null, state: (record) => RECORD_STATES.indexOf(record.state), method: (record) => record.method || null, category: (record) => record.category.toLowerCase() || null
};
/** Nothing to sort by goes last either way round; the id decides between equals, so a page always follows the one before it. */
function compare(a: { key: Key; id: string }, b: { key: Key; id: string }, direction: number) {
  if (a.key !== b.key) {
    if (a.key == null) return 1;
    if (b.key == null) return -1;
    const order = typeof a.key === "number" && typeof b.key === "number" ? a.key - b.key : String(a.key) < String(b.key) ? -1 : 1;
    if (order) return order * direction;
  }
  return a.id < b.id ? direction * -1 : a.id > b.id ? direction : 0;
}
const writeCursor = (key: Key, id: string) => Buffer.from(JSON.stringify([key, id])).toString("base64url");
function readCursor(cursor: string | undefined): { key: Key; id: string } | null {
  if (!cursor) return null;
  let read: unknown;
  try { read = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")); } catch { read = null; }
  // Never page one again: whoever asks for the next page until there is none would not stop.
  if (!Array.isArray(read) || typeof read[1] !== "string") throw badRequest("cursor_invalid", "This list could not be continued. Open it again.");
  return { key: read[0] as Key, id: read[1] };
}
/** One page of sorted items after a cursor. A row changed or gone since the last page does not shift the next one. */
export function page<T>(items: T[], keyOf: (item: T) => { key: Key; id: string }, dir: "asc" | "desc", limit: number, cursor?: string): { items: T[]; next_cursor: string | null } {
  const direction = dir === "asc" ? 1 : -1, after = readCursor(cursor);
  const keyed = items.map((item) => ({ item, ...keyOf(item) })).sort((a, b) => compare(a, b, direction));
  const start = after ? keyed.findIndex((entry) => compare(entry, after, direction) > 0) : 0;
  const shown = start < 0 ? [] : keyed.slice(start, start + limit), last = shown.at(-1);
  return { items: shown.map((entry) => entry.item), next_cursor: last && start + limit < keyed.length ? writeCursor(last.key, last.id) : null };
}

/** Types whose amounts add up to something: what was billed, what came in, what went to the bank, what is owed, what was spent. */
const SUMS: Record<RecordType, string> = { invoice: "billed", scheduled: "billed", credit: "billed", payment: "received", refund: "received", dispute: "disputed", payout: "bank", bill: "bills", expense: "spent", receipt: "spent", financing: "" };
const NOT_MONEY = new Set<RecordState>(["void", "failed"]);
export type RecordTotals = { amount_cents: number | null; open_cents: number };
/** `amount_cents` null when the rows are different things (an invoice and its payment) whose sum means nothing. Money that failed or was voided is not in it. */
export function totalsOf(rows: Row[]): RecordTotals {
  const live = rows.filter((row) => !NOT_MONEY.has(row.record.state) && !row.repeats);
  return { amount_cents: new Set(live.map((row) => SUMS[row.record.type])).size > 1 ? null : sum(live, (row) => row.record.amount_cents || 0), open_cents: sum(rows, (row) => row.record.open_cents) };
}

export type RecordsAnswer = { rows: Row[]; next_cursor: string | null; count: number; totals: RecordTotals; counts: Record<string, number>; view_counts: Record<string, number> };
/** Answers a question over these projects' money. `views` are counted within the same period and search, whatever view the question shows. */
export function answerRecords(monies: ProjectMoney[], today: string, query: RecordsQuery, views: Record<string, RecordFilters> = {}): RecordsAnswer {
  const all = monies.flatMap((money) => moneyRows(money, today)), matches = matcher(query), wide = all.filter(matches), rows = wide.filter((row) => isIn(row, query));
  const counts: Record<string, number> = {}, tally = new Map<string, number>();
  for (const { record } of wide) for (const word of [record.type, record.state]) tally.set(word, (tally.get(word) || 0) + 1);
  for (const word of [...RECORD_TYPES, ...RECORD_STATES]) if (tally.has(word)) counts[word] = tally.get(word)!;
  const sort = query.sort || "date", shown = page(rows, (row) => ({ key: KEYS[sort](row.record), id: row.record.id }), query.dir || "desc", query.limit || 100, query.cursor);
  return { rows: shown.items, next_cursor: shown.next_cursor, count: rows.length, totals: totalsOf(rows), counts, view_counts: countViews(all, query, views) };
}
/** How many rows each saved view holds within the question's period and search. */
export function countViews(rows: Row[], query: Pick<RecordFilters, "from" | "through" | "q">, views: Record<string, RecordFilters>): Record<string, number> {
  return Object.fromEntries(Object.entries(views).map(([id, filters]) => {
    const fits = matcher({ ...filters, from: query.from, through: query.through, q: query.q });
    return [id, rows.filter((row) => isIn(row, filters) && fits(row)).length];
  }));
}

/** A receipt someone paid themselves and asks to be paid back for, until that is decided. */
export const waitsToBePaidBack = (row: Row) => row.record.type === "receipt" && row.record.state !== "void" && ["submitted", "needs_clarification"].includes(text(object(row.item.pay_back).status));

/** The record as it is sent: its QuickBooks mark and what that adds, and deciding on paying someone back for who may (`reimburses`). */
export function publicRecord(row: Row, mark: QuickBooksMark, reimburses: boolean): FinanceRecord {
  const can: RecordAction[] = [...(reimburses && waitsToBePaidBack(row) ? ["reimburse_approve", "reimburse_ask", "reimburse_decline"] as const : []), ...row.record.can, ...(mark?.state === "failed" ? ["quickbooks_retry"] as const : [])];
  return { ...row.record, quickbooks: mark, can, next: row.record.next || (mark?.state === "failed" ? "quickbooks_retry" : "") };
}
