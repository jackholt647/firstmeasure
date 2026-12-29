/**
 * What money has waiting on a person, as one list (docs/architecture/financials-app.md): the count on the Financials
 * header, Needs attention on Overview, a project's Money tab and the assistant all read this. It works nothing out about
 * money: each kind has one reader, over the records the lists show, so what is here is what a row says.
 *
 *   dispute            a card dispute that needs an answer
 *   payment_failed     a payment that failed or came back, of the last 30 days, while the customer still owes
 *   overdue            an invoice or an agreed payment past its day, unless the customer was reminded in the last three days
 *   financing_funded   a customer's loan was funded and nobody has asked for the money since: the invoice to send, or the amount to invoice
 *   financing_check    the lender took back that a customer's loan was funded: ask the customer
 *   production_hold    an invoice whose job waits until it is paid
 *   bill_due           a bill past due or due within a week
 *   reimbursement      someone asks to be paid back for a receipt (only for who decides that)
 *   ready_to_invoice   a scheduled payment whose day or milestone has come and nobody has invoiced
 *   invoice_draft      an invoice written before today and never sent
 *   payment_unmatched  money at the processor that matches nothing here
 *   receipt_review     a receipt read and waiting to be filed
 *   quickbooks         a record QuickBooks refused (only for who can fix the connection)
 *   payments_setup     taking payments is not set up, not finished or was declined, or the money cannot be paid out until a bank account is linked (`bank_…`; the same people)
 *
 * A kind that could not be read is named in `unavailable` and has no count: not known is never shown as none.
 */
export { ATTENTION_KINDS } from "./query.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { reimbursementsManagedBy } from "../payments/reimbursements.js";
import { paymentsSetupState } from "../payments/setup.js";
import type { ProjectMoney } from "./facts.js";
import { askedSince } from "./financing.js";
import { projectFigures } from "./figures.js";
import { ATTENTION_KINDS } from "./query.js";
import { quickBooksRefusals } from "./quickbooks.js";
import { moneyRows, waitsToBePaidBack, type FinanceRecord, type RecordAction, type Row } from "./records.js";
import { addDays, cents, dayIn, object, text } from "./values.js";

export type AttentionKind = typeof ATTENTION_KINDS[number];
/** At most this many of each kind are listed. `counts` and `total` always count all of them. */
export const ATTENTION_ITEMS_PER_KIND = 200;
export type AttentionItem = {
  id: string; kind: AttentionKind; title: string; number: string;
  /** What QuickBooks said, why a payment failed, or where the payments setup stands. */
  reason: string;
  count: number; amount_cents: number | null; currency: string; record_id: string; project: FinanceRecord["project"]; party: FinanceRecord["party"]; due_date: string; days_late: number;
  /** The record's action that settles it; `setup` and `view` are not a record's. */
  act: RecordAction | "setup" | "view";
};

const FAILED_DAYS = 30, BILL_DAYS = 7, REMINDED_DAYS = 3;
const item = (kind: AttentionKind, { record }: Row, act: AttentionItem["act"], more: Partial<AttentionItem> = {}): AttentionItem => ({
  id: `${kind}:${record.id}`, kind, title: record.title, number: record.number, reason: "", count: 1, amount_cents: record.open_cents || record.amount_cents, currency: record.currency, record_id: record.id, project: record.project, party: record.party, due_date: record.due_date, days_late: record.days_late, act, ...more
});
/** Receipts to look at. One that waits to be paid back is listed for that where the person decides it, unless what was read from it is in doubt too. */
const toReview = async (rows: Row[], ctx: PlatformAuthContext) => {
  const decides = await reimbursementsManagedBy(ctx);
  return rows.filter((row) => row.record.type === "receipt" && row.record.state === "review" && (!decides || !waitsToBePaidBack(row) || text(row.item.status) === "needs_review"));
};
/** Reminding the customer is what the item asks for; then it is their turn for a while. The invoice stays in Overdue. */
const justReminded = ({ item: invoice, money }: Row, today: string) => { const on = dayIn(invoice.reminded_at, money.timeZone); return !!on && on > addDays(today, -REMINDED_DAYS); };
/** Somebody took it up since the bank refused it: the project was paid in another way, or its customer was asked for the money again. */
const triedAgain = (payment: Row["item"], money: ProjectMoney) => {
  const failed = text(payment.failed_at), since = (at: unknown) => !!failed && text(at) > failed;
  return money.payments.some((other) => text(other.direction) === "inbound" && since(other.created_at) && !["failed", "returned", "voided"].includes(text(other.status))) || money.invoices.some((invoice) => since(invoice.reminded_at) || since(invoice.sent_at));
};
/** The loans that came through and nobody has asked for the money since, with what to ask it on. */
const toAskFor = (rows: Row[]) => rows.filter(({ record }) => record.type === "financing" && record.state === "funded").map((row) => ({ row, next: rows.find(({ record }) => record.id === row.record.next_id) })).filter(({ row, next }) => !askedSince(row.item, next));
/** Said once: what a loan is to pay is asked for under the loan. */
const forLoans = (rows: Row[]) => new Set(toAskFor(rows).map(({ next }) => next?.record.id));
const allowed = (row: Row, act: RecordAction) => row.record.can.includes(act) ? act : "view" as const;

type Reader = (rows: Row[], monies: ProjectMoney[], ctx: PlatformAuthContext, today: string) => AttentionItem[] | Promise<AttentionItem[]>;
const READERS: Record<AttentionKind, Reader> = {
  dispute: (rows) => rows.filter(({ record }) => record.type === "dispute" && record.state === "needs_response").map((row) => item("dispute", row, "respond", { reason: row.record.memo })),
  payment_failed: (rows, _monies, _ctx, today) => rows.filter(({ record, item, money }) => record.type === "payment" && record.state === "failed" && record.date >= addDays(today, -FAILED_DAYS) && (!money.project || projectFigures(money, today).owed_cents > 0) && !triedAgain(item, money))
    .map((row) => item("payment_failed", row, allowed(row, "record_payment"), { reason: row.record.memo })),
  overdue: (rows, _monies, _ctx, today) => {
    const named = forLoans(rows);
    return rows.filter((row) => row.record.direction === "in" && row.record.state === "overdue" && !named.has(row.record.id) && !justReminded(row, today)).map((row) => item("overdue", row, row.record.type === "invoice" ? "remind" : allowed(row, "invoice")));
  },
  financing_check: (rows) => rows.filter(({ record }) => record.type === "financing" && record.state === "check").map((row) => item("financing_check", row, "funded")),
  financing_funded: (rows) => toAskFor(rows).map(({ row, next }) => item("financing_funded", row, row.record.can.includes("send") ? "send" : "invoice", next ? { amount_cents: next.record.open_cents, number: next.record.number, due_date: next.record.due_date, days_late: next.record.days_late } : {})),
  production_hold: (rows) => rows.filter(({ record, item: invoice }) => record.type === "invoice" && record.open_cents > 0 && object(invoice.production_hold).enabled === true).map((row) => item("production_hold", row, allowed(row, "record_payment"), { reason: text(object(row.item.production_hold).note) })),
  bill_due: (rows, _monies, _ctx, today) => rows.filter(({ record }) => record.type === "bill" && record.open_cents > 0 && !!record.due_date && record.due_date <= addDays(today, BILL_DAYS)).map((row) => item("bill_due", row, "pay")),
  ready_to_invoice: (rows) => {
    const named = forLoans(rows);
    return rows.filter(({ record }) => record.type === "scheduled" && record.state === "ready" && !named.has(record.id)).map((row) => item("ready_to_invoice", row, allowed(row, "invoice")));
  },
  invoice_draft: (rows, _monies, _ctx, today) => {
    const named = forLoans(rows);
    return rows.filter(({ record, item: invoice, money }) => record.type === "invoice" && record.state === "draft" && !named.has(record.id) && dayIn(invoice.created_at, money.timeZone) < today).map((row) => item("invoice_draft", row, "send"));
  },
  payment_unmatched: (rows) => rows.filter(({ record }) => record.type === "payment" && record.kind === "unmatched").map((row) => item("payment_unmatched", row, "apply")),
  reimbursement: async (rows, _monies, ctx) => await reimbursementsManagedBy(ctx) ? rows.filter(waitsToBePaidBack).map((row) => {
    const request = object(row.item.pay_back), name = text(object(request.requested_by).name);
    return item("reimbursement", row, "reimburse_approve", { amount_cents: cents(request.amount_cents), reason: text(request.note), party: name ? { name } : null });
  }) : [],
  receipt_review: async (rows, _monies, ctx) => (await toReview(rows, ctx)).map((row) => item("receipt_review", row, "review")),
  quickbooks: async (rows, _monies, ctx) => {
    if (!hasPermission(ctx, "manage_company_settings")) return [];
    const refused = await quickBooksRefusals(ctx.orgId), byLink = new Map(rows.flatMap((row) => (row.books?.links || []).map((link) => [link, row] as const)));
    const seen = new Set<string>();
    return refused.flatMap(({ key, message }) => { const row = byLink.get(key); if (!row || seen.has(row.record.id)) return []; seen.add(row.record.id); return [item("quickbooks", row, "quickbooks_retry", { reason: message, due_date: "", days_late: 0 })]; });
  },
  payments_setup: async (_rows, monies, ctx) => {
    // The company's to do, not a project's.
    if (!hasPermission(ctx, "manage_company_settings") || !monies.some((money) => !money.project)) return [];
    const { state, readiness, bank } = await paymentsSetupState(ctx.orgId);
    if (!bank && ["ready", "waiting", "unavailable"].includes(state) || ["take_payment_off", "online_processing_off"].includes(readiness.reason)) return [];
    return [{ id: "payments_setup", kind: "payments_setup", title: "", number: "", reason: bank ? `bank_${bank}` : state, count: 1, amount_cents: null, currency: "USD", record_id: "", project: null, party: null, due_date: "", days_late: 0, act: "setup" }];
  }
};

/** What waits in these projects' money. Items are worst first, then the longest waiting, then the largest. */
export async function readAttention(ctx: PlatformAuthContext, monies: ProjectMoney[], today: string) {
  const rows = monies.flatMap((money) => moneyRows(money, today)), counts: Partial<Record<AttentionKind, number>> = {}, unavailable: AttentionKind[] = [], items: AttentionItem[] = [];
  const read = await Promise.all(ATTENTION_KINDS.map(async (kind) => { try { return await READERS[kind](rows, monies, ctx, today); } catch (error) { console.error(`[financials] attention ${kind}`, error); return null; } }));
  ATTENTION_KINDS.forEach((kind, index) => {
    const found = read[index];
    if (!found) { unavailable.push(kind); return; }
    if (!found.length) return;
    counts[kind] = found.length;
    items.push(...found.sort((a, b) => b.days_late - a.days_late || (a.due_date || "9999").localeCompare(b.due_date || "9999") || Math.abs(b.amount_cents || 0) - Math.abs(a.amount_cents || 0) || a.id.localeCompare(b.id)).slice(0, ATTENTION_ITEMS_PER_KIND));
  });
  return { total: Object.values(counts).reduce((total, count) => total + count, 0), counts, unavailable, items };
}
