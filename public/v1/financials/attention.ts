/**
 * What money has waiting on a person, as one list (docs/architecture/financials-app.md): the count on the Financials
 * header, Needs attention on Overview, a project's Money tab and the assistant all read this. It works nothing out about
 * money: each kind has one reader, over the records the lists show, so what is here is what a row says.
 *
 *   dispute            a card dispute that needs an answer
 *   payment_failed     a payment that failed or came back, of the last 30 days, while the customer still owes
 *   overdue            an invoice or an agreed payment past its day, unless the customer was reminded in the last three days
 *   financing_check    the lender took back that a customer's loan was funded
 *   financing_funded   a customer's loan was funded and the project is not paid: the invoice to send, or the amount to invoice
 *   production_hold    an invoice whose job waits until it is paid
 *   bill_due           a bill past due or due within a week
 *   reimbursement      someone asks to be paid back for a receipt (only for who decides that)
 *   ready_to_invoice   a scheduled payment whose day or milestone has come and nobody has invoiced
 *   payment_unmatched  money at the processor that matches nothing here
 *   receipt_review     a receipt read and waiting to be filed
 *   receipt_no_project a receipt filed on no project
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
/** What to ask a customer for whose loan came through: the oldest open invoice, or the next amount nobody has invoiced. */
const toCollect = (rows: Row[], projectId: string) => {
  const owed = rows.filter(({ record }) => record.project?.id === projectId && record.open_cents > 0), first = (type: string) => owed.filter(({ record }) => record.type === type).sort((a, b) => (a.record.due_date || "9999").localeCompare(b.record.due_date || "9999"))[0];
  return first("invoice") || first("scheduled");
};
const allowed = (row: Row, act: RecordAction) => row.record.can.includes(act) ? act : "view" as const;

type Reader = (rows: Row[], monies: ProjectMoney[], ctx: PlatformAuthContext, today: string) => AttentionItem[] | Promise<AttentionItem[]>;
const READERS: Record<AttentionKind, Reader> = {
  dispute: (rows) => rows.filter(({ record }) => record.type === "dispute" && record.state === "needs_response").map((row) => item("dispute", row, "respond", { reason: row.record.memo })),
  payment_failed: (rows, _monies, _ctx, today) => rows.filter(({ record, money }) => record.type === "payment" && record.state === "failed" && record.date >= addDays(today, -FAILED_DAYS) && (!money.project || projectFigures(money, today).owed_cents > 0))
    .map((row) => item("payment_failed", row, "view", { reason: row.record.memo })),
  overdue: (rows, _monies, _ctx, today) => rows.filter((row) => row.record.direction === "in" && row.record.state === "overdue" && !justReminded(row, today)).map((row) => item("overdue", row, row.record.type === "invoice" ? "remind" : allowed(row, "invoice"))),
  financing_check: (rows) => rows.filter(({ record }) => record.type === "financing" && record.state === "check").map((row) => item("financing_check", row, "view")),
  financing_funded: (rows) => rows.filter(({ record }) => record.type === "financing" && record.state === "funded").map((row) => {
    const owed = toCollect(rows, row.record.project?.id || "");
    return item("financing_funded", row, owed ? allowed(owed, owed.record.type === "invoice" ? "send" : "invoice") : "view", owed ? { record_id: owed.record.id, amount_cents: owed.record.open_cents, number: owed.record.number } : {});
  }),
  production_hold: (rows) => rows.filter(({ record, item: invoice }) => record.type === "invoice" && record.open_cents > 0 && object(invoice.production_hold).enabled === true).map((row) => item("production_hold", row, allowed(row, "record_payment"), { reason: text(object(row.item.production_hold).note) })),
  bill_due: (rows, _monies, _ctx, today) => rows.filter(({ record }) => record.type === "bill" && record.open_cents > 0 && !!record.due_date && record.due_date <= addDays(today, BILL_DAYS)).map((row) => item("bill_due", row, "pay")),
  ready_to_invoice: (rows) => rows.filter(({ record }) => record.type === "scheduled" && record.state === "ready").map((row) => item("ready_to_invoice", row, allowed(row, "invoice"))),
  payment_unmatched: (rows) => rows.filter(({ record }) => record.type === "payment" && record.kind === "unmatched").map((row) => item("payment_unmatched", row, "apply")),
  reimbursement: async (rows, _monies, ctx) => await reimbursementsManagedBy(ctx) ? rows.filter(waitsToBePaidBack).map((row) => {
    const request = object(row.item.pay_back), name = text(object(request.requested_by).name);
    return item("reimbursement", row, "reimburse_approve", { amount_cents: cents(request.amount_cents), reason: text(request.note), party: name ? { name } : null });
  }) : [],
  receipt_review: async (rows, _monies, ctx) => (await toReview(rows, ctx)).filter((row) => !!row.record.project).map((row) => item("receipt_review", row, "review")),
  receipt_no_project: async (rows, _monies, ctx) => (await toReview(rows, ctx)).filter((row) => !row.record.project).map((row) => item("receipt_no_project", row, "move")),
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
