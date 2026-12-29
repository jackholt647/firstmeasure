/** What a record opens to: what it is made of, what paid it or what it paid, its files, its history and what belongs with it. */
import { notFound } from "../platform/errors.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { listProjectDocuments, readDocument, type JsonObject, type PlatformCollection } from "../platform/storage.js";
import { companyMoney, projectMoney, type ProjectMoney } from "./facts.js";
import { billedAmounts } from "./figures.js";
import { owedOnProject } from "./financing.js";
import { quickBooksMarks } from "./quickbooks.js";
import { invoiceByAmount, liveAllocations, methodWord, moneyRows, publicRecord, type FinanceRecord, type Row } from "./records.js";
import { RECORD_TYPES, type RecordType } from "./query.js";
import { seesProject, visibleLoose, visibleMoney } from "./scope.js";
import { array, cents, dayIn, object, objects, sum, text, texts, view } from "./values.js";

export type RecordLine = { id: string; label: string; note: string; quantity: number; unit_cents: number | null; amount_cents: number; kind: "item" | "tax" | "discount" | "fee" | "total" };
/** `record_id` "" when it is not a record of its own (a payment out on a bill). */
export type RecordAllocation = { record_id: string; title: string; number: string; date: string; amount_cents: number; state: string; method: string };
export type RecordEvent = { at: string; kind: string; by: string; note: string; amount_cents: number | null };
export type RecordFile = { id: string; name: string; url: string; content_type: string };
/** What someone who paid a receipt themselves asked for, and what was decided. `payment_timing`: "next_payroll", "off_cycle" or "" until it is approved. */
export type RecordReimbursement = { status: string; amount_cents: number; requested_by: { id: string; name: string }; note: string; payment_timing: string };
/**
 * How far a customer's loan got (docs/architecture/financing.md, "Funding"). `at` holds the days it was opened, applied for, funded
 * and paid; `funded_by` who said it came through, `name` in words. `owed_cents` is what the project still owes: never what was lent.
 */
export type RecordFinancing = { offer_id: string; product: string; provider: string; at: Record<"opened" | "submitted" | "funded" | "paid", string>; funded_by: string; name: string; owed_cents: number; agreed_on: string };
export type RecordDetail = { record: FinanceRecord; lines: RecordLine[]; allocations: RecordAllocation[]; history: RecordEvent[]; files: RecordFile[]; links: FinanceRecord[]; reimbursement?: RecordReimbursement; financing?: RecordFinancing };

const COLLECTIONS: Record<RecordType, PlatformCollection[]> = {
  invoice: ["payment_invoices"], scheduled: ["payment_obligations"], payment: ["payment_transactions"], refund: ["payment_transactions"], credit: ["payment_credits"], payout: ["payment_payouts"],
  dispute: ["payment_disputes"], bill: ["payment_payables"], expense: ["payment_expense_items", "payment_disbursements"], receipt: ["payment_receipts"],
  financing: ["financing_applications"]
};
const missing = () => notFound("record_not_found", "This record was not found.");

export async function readRecord(ctx: PlatformAuthContext, id: string, today: (timeZone: string) => string, reimburses: boolean): Promise<RecordDetail> {
  const orgId = ctx.orgId, at = id.indexOf(":"), type = id.slice(0, at) as RecordType, ourId = id.slice(at + 1);
  if (!RECORD_TYPES.includes(type) || !ourId) throw missing();
  const found = await Promise.all(COLLECTIONS[type].map((collection) => readDocument(orgId, collection, ourId).catch(() => null)));
  const item = view(found.find((document) => !!document) || {});
  if (!item.id) throw missing();
  const projectId = text(item.project_id);
  // A payout is made of payments on many projects; every other record has its project's money beside it.
  let money = projectId ? await projectMoney(orgId, projectId) : null, around: ProjectMoney[];
  if (money && type !== "payout") {
    if (!seesProject(ctx, money)) throw missing();
    around = [money];
  } else {
    const facts = await companyMoney(orgId);
    money = visibleLoose(ctx, facts.loose);
    around = type === "payout" ? visibleMoney(ctx, facts) : [money];
  }
  const day = today(money.timeZone), row = moneyRows(money, day).find((entry) => entry.record.id === id);
  const events = (await listProjectDocuments(orgId, projectId, ["payment_events"])).map((entry) => view(entry.document));
  // A schedule amount that is paid or invoiced is no longer a record of its own: the invoice or the payment is.
  if (!row) throw missing();

  const rows = around.flatMap((entry) => moneyRows(entry, day)), byId = new Map(rows.map((entry) => [entry.record.id, entry]));
  const allocations = allocationsOf(row, byId), links = linksOf(row, byId, new Set([id, ...allocations.map((entry) => entry.record_id)]));
  const shown = [row, ...links], marks = await quickBooksMarks(orgId, shown.map((entry) => ({ id: entry.record.id, part: entry.books })));
  const record = publicRecord(row, marks.get(id) ?? null, reimburses), request = type === "receipt" ? object(row.item.pay_back) : {}, asker = object(request.requested_by);
  const reimbursement = text(request.id) && { status: text(request.status), amount_cents: cents(request.amount_cents), requested_by: { id: text(asker.user_id), name: text(asker.name) }, note: text(request.note), payment_timing: text(request.payment_timing) };
  const history = type === "financing" ? await loanHistory(orgId, row) : await historyOf(orgId, row, item, events);
  return { ...(reimbursement ? { reimbursement } : {}), ...(type === "financing" ? { financing: loanOf(row, allocations, history, day) } : {}), record, lines: linesOf(row, item), allocations, history, files: filesOf(orgId, row, item), links: links.map((entry) => publicRecord(entry, marks.get(entry.record.id) ?? null, reimburses)) };
}

// ── What it is made of ───────────────────────────────────────────────────────

const line = (kind: RecordLine["kind"], id: string, label: string, amount: number, more: Partial<RecordLine> = {}): RecordLine => ({ id, label, note: "", quantity: 1, unit_cents: null, amount_cents: amount, kind, ...more });
const percent = (value: unknown) => { const n = Number(value); return Number.isFinite(n) && n > 0 ? `${Math.round(n * 1000) / 1000}%` : ""; };

function linesOf(row: Row, item: JsonObject): RecordLine[] {
  const { record } = row, total = () => line("total", "total", "Total", record.amount_cents ?? 0);
  if (record.type === "invoice") return [
    ...objects(item.line_items).map((entry, index) => line("item", text(entry.id || entry.obligation_id) || `line_${index + 1}`, text(entry.description) || "Item", cents(entry.amount_cents), { note: text(entry.note), quantity: Number(entry.quantity) || 1, unit_cents: cents(entry.unit_cents ?? entry.unit_price_cents) || null })),
    ...(cents(item.tax_cents) ? [line("tax", "tax", "Sales tax", cents(item.tax_cents), { note: percent(item.tax_percent) })] : []),
    total()
  ];
  if (record.type === "receipt") {
    const read = object(item.extraction), typed = object(item.user_overrides), value = (key: string) => cents(Object.hasOwn(typed, key) ? typed[key] : read[key]);
    const items = objects(Object.hasOwn(typed, "line_items") ? typed.line_items : read.line_items);
    if (!items.length || record.amount_cents == null) return [];
    const extra = ([["tax_cents", "tax", "Sales tax"], ["shipping_cents", "fee", "Shipping"], ["tip_cents", "fee", "Tip"]] as const).filter(([key]) => value(key)).map(([key, kind, label]) => line(kind, key, label, value(key)));
    return [
      ...items.map((entry, index) => line("item", text(entry.id) || `line_${index + 1}`, text(entry.description) || "Item", cents(entry.total_cents), { quantity: Number(entry.quantity) || 1, unit_cents: cents(entry.unit_price_cents) || null, note: text(entry.sku) })),
      ...extra, ...(value("discount_cents") ? [line("discount", "discount_cents", "Discount", -value("discount_cents"))] : []), total()
    ];
  }
  if (record.type === "bill" && array(item.line_items).length) return [
    ...objects(item.line_items).map((entry, index) => line("item", text(entry.id) || `line_${index + 1}`, text(entry.description || entry.title) || "Item", cents(entry.amount_cents ?? entry.total_cents), { quantity: Number(entry.quantity) || 1, unit_cents: cents(entry.unit_cents ?? entry.unit_price_cents) || null, note: text(entry.note) })),
    ...(cents(item.tax_cents) ? [line("tax", "tax", "Sales tax", cents(item.tax_cents))] : []), total()
  ];
  if (record.type === "payment" && record.fee_cents) return [line("item", "payment", "Payment", record.amount_cents ?? 0), line("fee", "fee", "Processing fee", -record.fee_cents), line("total", "total", "To the bank", (record.amount_cents ?? 0) - record.fee_cents)];
  // The payout's amount is what reaches the bank, after its fee.
  if (record.type === "payout" && record.fee_cents) return [line("item", "payments", "Payments", (record.amount_cents ?? 0) + record.fee_cents), line("fee", "fee", "Processing fees", -record.fee_cents), total()];
  return [];
}

// ── What paid it, or what it paid ────────────────────────────────────────────

/** What of each amount an invoice bills was paid before it: the invoice asks for less than was agreed. */
function paidAhead(invoice: JsonObject, money: ProjectMoney) {
  const amounts = new Map(money.obligations.map((entry) => [text(entry.id), cents(entry.amount_cents)]));
  return new Map(objects(invoice.line_items).filter((entry) => text(entry.obligation_id)).map((entry) => [text(entry.obligation_id), Math.max(0, (amounts.get(text(entry.obligation_id)) || 0) - cents(entry.amount_cents))]));
}

function allocationsOf({ record, item, money }: Row, byId: Map<string, Row>): RecordAllocation[] {
  const to = (id: string, amount: number, title = "", date = ""): RecordAllocation => {
    const other = byId.get(id)?.record;
    return { record_id: other ? id : "", title: other ? other.title : title, number: other?.number || "", date: other?.date || date, amount_cents: amount, state: other?.state || "", method: other?.method || "" };
  };
  /** One line per payment, however many amounts it was split over. */
  const paid = (obligationIds: string[], ahead = new Map<string, number>()) => {
    const amounts = new Map<string, number>(), left = new Map(ahead);
    for (const allocation of [...liveAllocations(money)].sort((a, b) => text(a.created_at).localeCompare(text(b.created_at)))) {
      const on = text(allocation.obligation_id), paymentId = text(allocation.payment_id), amount = Math.round(Number(allocation.amount_cents) || 0);
      if (!obligationIds.includes(on)) continue;
      // Paid before the invoice asked for the rest: that part is not on the invoice.
      const before = amount > 0 ? Math.min(amount, left.get(on) || 0) : 0;
      if (before) left.set(on, left.get(on)! - before);
      if (amount - before) amounts.set(paymentId, (amounts.get(paymentId) || 0) + amount - before);
    }
    return [...amounts].filter(([, amount]) => amount).map(([paymentId, amount]) => to(byId.has(`refund:${paymentId}`) ? `refund:${paymentId}` : `payment:${paymentId}`, amount));
  };
  const credited = (matches: (part: JsonObject) => boolean) => money.credits.filter((credit) => text(credit.status) !== "void")
    .map((credit) => to(`credit:${text(credit.id)}`, sum(objects(credit.applications).filter(matches), (part) => cents(part.amount_cents)))).filter((entry) => entry.amount_cents);
  const sorted = (entries: RecordAllocation[]) => entries.sort((a, b) => a.date.localeCompare(b.date) || a.record_id.localeCompare(b.record_id));
  const id = text(item.id), byAmount = invoiceByAmount(money), day = (value: unknown) => dayIn(value, money.timeZone);
  /** The invoice an amount is on, else the scheduled payment itself. */
  const owedOn = (parts: Array<{ obligation: string; cents: number }>) => {
    const amounts = new Map<string, { amount: number; title: string }>();
    for (const part of parts) {
      const invoice = byAmount.get(part.obligation), key = invoice ? `invoice:${text(invoice.id)}` : `scheduled:${part.obligation}`, amount = money.obligations.find((entry) => text(entry.id) === part.obligation);
      amounts.set(key, { amount: (amounts.get(key)?.amount || 0) + part.cents, title: text(amount?.label || amount?.title) });
    }
    return [...amounts].filter(([, entry]) => entry.amount).map(([key, entry]) => to(key, entry.amount, entry.title));
  };
  switch (record.type) {
    case "invoice": return sorted([...paid(billedAmounts(item), paidAhead(item, money)), ...credited((part) => text(part.invoice_id) === id)]);
    case "scheduled": return sorted(paid([id]));
    case "payment": return owedOn(liveAllocations(money).filter((allocation) => text(allocation.payment_id) === id).map((allocation) => ({ obligation: text(allocation.obligation_id), cents: Math.round(Number(allocation.amount_cents) || 0) })));
    case "refund": return record.parent_id ? [to(record.parent_id, record.amount_cents ?? 0)] : [];
    case "credit": return owedOn(objects(item.applications).map((part) => ({ obligation: text(part.obligation_id), cents: cents(part.amount_cents) })));
    case "payout": return sorted([...byId.values()].filter((row) => row.record.payout_id === record.id).map((row) => ({ ...to(row.record.id, row.record.amount_cents ?? 0), title: row.record.party?.name || row.record.title })));
    case "bill": return sorted(money.disbursements.filter((entry) => texts(entry.payable_ids).includes(id) && !["void", "voided", "failed"].includes(text(entry.status)))
      .map((entry) => ({ record_id: "", title: text(entry.notes), number: "", date: day(entry.paid_at || entry.created_at), amount_cents: Math.min(cents(entry.amount_cents), cents(item.paid_cents)), state: "paid", method: methodWord(entry.method) })));
    case "expense": return sorted(money.receipts.filter((receipt) => text(receipt.status) === "applied" && texts(receipt.target_keys).includes(`supplemental_expense:${id}`)).map((receipt) => to(`receipt:${text(receipt.id)}`, cents(receipt.total_cents))));
    // Nothing says a payment came from a loan: these are the payments since it came through, which are what settle it.
    case "financing": {
      const funded = day(item.funded_at);
      return !funded || !["funded", "paid"].includes(record.state) ? [] : sorted([...byId.values()].filter((row) => row.record.type === "payment" && ["received", "cleared", "part_refunded"].includes(row.record.state) && row.record.date >= funded).map((row) => to(row.record.id, row.record.amount_cents ?? 0)));
    }
    default: return [];
  }
}

/** What belongs with it and is not already said above: a refund's payment, a payment's payout, a receipt's bill. */
function linksOf({ record, item, money }: Row, byId: Map<string, Row>, said: Set<string>): Row[] {
  const id = text(item.id), ids: string[] = [];
  const at = (type: RecordType, items: JsonObject[], matches: (entry: JsonObject) => boolean) => { for (const entry of items) if (matches(entry)) ids.push(`${type}:${text(entry.id)}`); };
  if (record.parent_id) ids.push(record.parent_id);
  if (record.next_id) ids.push(record.next_id);
  if (record.type === "payment") {
    at("refund", money.payments, (entry) => text(object(entry.metadata).related_payment_id) === id);
    at("dispute", money.disputes, (entry) => text(entry.transaction_id) === id);
  }
  if (record.type === "invoice") {
    at("scheduled", money.obligations, (entry) => text(object(entry.metadata).retainage_of) === id);
    // Its retainage once released, and the invoice this one releases retainage of.
    const byAmount = invoiceByAmount(money);
    for (const entry of money.obligations) { const from = text(object(entry.metadata).retainage_of), on = text(byAmount.get(text(entry.id))?.id); if (from === id && on) ids.push(`invoice:${on}`); if (from && on === id) ids.push(`invoice:${from}`); }
  }
  if (record.type === "receipt") {
    at("bill", money.payables, (entry) => text(object(entry.metadata).receipt_id) === id);
    if (text(item.duplicate_of_receipt_id)) ids.push(`receipt:${text(item.duplicate_of_receipt_id)}`);
    for (const key of texts(item.target_keys)) if (key.startsWith("supplemental_expense:")) ids.push(`expense:${key.slice("supplemental_expense:".length)}`);
  }
  if (record.type === "bill" || record.type === "receipt") {
    // Papers filed on the same material list or expense.
    const keys = texts(record.type === "bill" ? item.expense_target_keys : item.target_keys).filter((key) => !key.startsWith("expense_category:")), shares = (value: unknown) => texts(value).some((key) => keys.includes(key));
    if (record.type === "bill" && text(object(item.metadata).receipt_id)) ids.push(`receipt:${text(object(item.metadata).receipt_id)}`);
    at("receipt", money.receipts, (entry) => shares(entry.target_keys)); at("bill", money.payables, (entry) => shares(entry.expense_target_keys));
  }
  // A payout is the company's; a project's facts hold the ones its payments went out with, but not as a row.
  return [...new Set(ids)].filter((entry) => !said.has(entry)).map((entry) => byId.get(entry)).filter((entry): entry is Row => !!entry);
}

// ── Files ────────────────────────────────────────────────────────────────────

function filesOf(orgId: string, { record }: Row, item: JsonObject): RecordFile[] {
  const base = `/v1/payments/organizations/${encodeURIComponent(orgId)}`, id = encodeURIComponent(text(item.id));
  if (record.type === "receipt") return record.files ? [{ id: text(object(item.file).media_id) || "file", name: text(object(item.file).file_name) || "Receipt", url: `${base}/receipts/${id}/file`, content_type: text(object(item.file).content_type) }] : [];
  const kept = record.type === "dispute" ? object(item.response).attachments : item.attachments;
  return objects(kept).map((file, index) => {
    const media = text(file.media_id || file.id), resource = { bill: "bills", expense: "expenses", payment: "payments" }[record.type as string];
    return {
      id: media || `file_${index + 1}`, name: text(file.file_name || file.name || file.label) || "File", content_type: text(file.content_type),
      url: text(file.url) || (resource ? `${base}/${resource}/${id}/attachments/${encodeURIComponent(media)}` : `/v1/platform/organizations/${encodeURIComponent(orgId)}/media/${encodeURIComponent(media)}/file`)
    };
  });
}

// ── History ──────────────────────────────────────────────────────────────────

const EVENT_IDS: Partial<Record<RecordType, string[]>> = {
  invoice: ["invoice_id"], scheduled: ["obligation_id"], payment: ["payment_id"], refund: ["refund_id"], credit: ["credit_id"], bill: ["payable_id"], expense: ["expense_id", "disbursement_id"], receipt: ["receipt_id"], dispute: ["dispute_id"], payout: ["payout_id"]
};
const EVENT_KINDS: Record<string, string> = {
  "invoice.created": "created", "invoice.emailed": "sent", "invoice.email_failed": "failed", "invoice.marked_due": "sent", "invoice.voided": "voided", "invoice.reminded": "reminded", "invoice.viewed": "viewed", "invoice.updated": "edited",
  "invoice.production_hold_set": "production_hold", "invoice.production_hold_cleared": "production_hold_cleared", "invoice.retainage_held": "retainage_held", "invoice.retainage_released": "retainage_released",
  "payment.created": "created", "payment.received": "payment", "payment.automatically_applied": "applied", "payment.cleared": "cleared", "payment.cleared_at_provider": "cleared", "payment.uncleared": "uncleared", "payment.reallocated": "applied", "payment.updated": "edited", "payment.refunded": "refunded", "payment.failed": "failed", "payment.voided": "voided", "payment.returned": "bounced", "payment.moved": "moved",
  "payment_credit.created": "created", "payment_credit.applied": "applied", "payment_credit.voided": "voided", "payment_payable.created": "created", "payment_payable.updated": "edited", "payment_payable.voided": "voided", "payment_disbursement.created": "paid", "payment_disbursement.voided": "voided",
  "payment_obligation.marked_due": "sent", "payment_obligation.recognized": "ready", "project_expense.created": "created", "project_expense.updated": "edited", "project_expense.actual_overridden": "edited",
  "receipt.uploaded": "created", "receipt.extracted": "read", "receipt.review_updated": "edited", "receipt.project_assigned": "moved", "receipt.applied": "applied", "receipt.voided": "voided",
  "dispute.response_submitted": "sent", "dispute.response_saved": "edited", "dispute.response_filed": "filed", "dispute.response_returned": "returned", "dispute.response_reopened": "reopened"
};
/** The same event on the invoice or bill it changed, which it did not create or void. */
const EVENT_KINDS_THERE: Record<string, string> = { "payment_credit.created": "credited", "payment_credit.applied": "credited", "payment_credit.voided": "credit_voided", "payment_disbursement.voided": "payment_voided", "payment.voided": "payment_voided", "payment.returned": "bounced", "payment.moved": "payment_moved" };
/** Said once: marking an invoice due also emails it, and a payment is received the moment it is recorded. */
const QUIET = new Set(["invoice.receivable_created", "receipt.upload_deduplicated"]);

async function historyOf(orgId: string, { record, item, money }: Row, document: JsonObject, events: JsonObject[]): Promise<RecordEvent[]> {
  const id = text(item.id), keys = EVENT_IDS[record.type] || [], types = (event: JsonObject) => text(event.type);
  const names = (payload: JsonObject, key: string, wanted: string) => text(payload[key]) === wanted || texts(payload[`${key}s`]).includes(wanted);
  const paidBy = record.type === "invoice" ? new Set(liveAllocations(money).filter((entry) => billedAmounts(item).includes(text(entry.obligation_id))).map((entry) => text(entry.payment_id))) : new Set<string>();
  const payouts = record.type === "bill" ? new Set(money.disbursements.filter((entry) => texts(entry.payable_ids).includes(id)).map((entry) => text(entry.id))) : new Set<string>();
  const own = events.filter((event) => {
    const payload = object(event.payload);
    if (QUIET.has(types(event))) return false;
    // An amount the invoice bills being due is the invoice being sent.
    if (record.type === "invoice" && types(event) === "payment_obligation.marked_due") return false;
    if (keys.some((key) => names(payload, key, id))) return true;
    // Money received on an invoice, and paid on a bill, is part of its story.
    return (paidBy.has(text(payload.payment_id)) && ["payment.received", "payment.refunded", "payment.failed", "payment.voided", "payment.returned", "payment.moved"].includes(types(event))) || (payouts.has(text(payload.disbursement_id)) && types(event).startsWith("payment_disbursement."));
  });
  const entries = own.map((event) => {
    const payload = object(event.payload), type = types(event);
    return { at: text(event.created_at || event.occurred_at), type, kind: (["invoice", "bill"].includes(record.type) && EVENT_KINDS_THERE[type]) || EVENT_KINDS[type] || type.split(".").pop()!, user: text(event.actor_user_id), note: text(payload.reason || payload.note || payload.from_project || payload.to || payload.email), amount_cents: payload.amount_cents == null ? null : cents(payload.amount_cents) };
  }).filter((entry) => entry.at).sort((a, b) => a.at.localeCompare(b.at) || a.type.localeCompare(b.type));
  /** Said better by another event of about the same time: due by the email it went with, failed by who voided it or the bank that sent it back. */
  const saidBy = (entry: { type: string; at: string }, types: string[], within: number) => entries.some((other) => types.includes(other.type) && Math.abs(Date.parse(other.at) - Date.parse(entry.at)) < within);
  // The same thing written twice (due and emailed, recorded and received) is one line.
  const shown = entries.filter((entry, index) => !entries.slice(0, index).some((before) => before.kind === entry.kind && Date.parse(entry.at) - Date.parse(before.at) < 5000)
    && !(entry.type === "payment.received" && record.type === "payment")
    && !(entry.type === "invoice.marked_due" && saidBy(entry, ["invoice.emailed"], 300_000)) && !(entry.type === "payment.failed" && saidBy(entry, ["payment.voided", "payment.returned"], 5000)));
  if (!shown.some((entry) => entry.kind === "created")) shown.unshift({ at: text(document.uploaded_at || document.created_at), type: "", kind: "created", user: text(document.created_by_user_id), note: "", amount_cents: null });
  const people = await userNames(orgId, shown.map((entry) => entry.user));
  return shown.filter((entry) => entry.at).map((entry) => ({ at: entry.at, kind: entry.kind, by: people.get(entry.user) || "", note: entry.note, amount_cents: entry.amount_cents }));
}
/** A loan keeps its own steps: a lender's notice is no payment event. The lender and the customer are named, a person of ours by name. */
async function loanHistory(orgId: string, { record, item }: Row): Promise<RecordEvent[]> {
  const steps = objects(item.history), people = await userNames(orgId, steps.map((step) => text(step.user_id)));
  const by = (step: JsonObject) => step.by === "lender" ? text(item.provider) : step.by === "homeowner" ? record.party?.name || "" : people.get(text(step.user_id)) || "";
  return steps.map((step) => ({ at: text(step.at), kind: LOAN_KINDS[text(step.step)] || text(step.step), by: by(step), note: "", amount_cents: null })).sort((a, b) => a.at.localeCompare(b.at));
}
const LOAN_KINDS: Record<string, string> = { opened: "loan_opened", applied: "loan_applied", funded: "loan_funded", reversed: "loan_reversed", closed: "loan_closed", reopened: "reopened" };
function loanOf({ record, item, money }: Row, paid: RecordAllocation[], history: RecordEvent[], today: string): RecordFinancing {
  const day = (value: unknown) => dayIn(value, money.timeZone), funded = history.filter((event) => event.kind === "loan_funded").at(-1);
  return {
    offer_id: text(item.offer_id), product: text(item.product), provider: text(item.provider), at: { opened: day(item.opened_at), submitted: day(item.applied_at), funded: day(item.funded_at), paid: record.state === "paid" ? paid.at(-1)?.date || "" : "" },
    funded_by: text(item.funded_by), name: funded?.by || "", owed_cents: owedOnProject(money, today), agreed_on: day(object(item.consent).at)
  };
}
async function userNames(orgId: string, ids: string[]) {
  const wanted = [...new Set(ids.filter(Boolean))].slice(0, 30);
  return new Map(await Promise.all(wanted.map(async (id) => {
    const user = object((await readDocument(orgId, "users", id).catch(() => null))?.data);
    return [id, text(user.name || user.display_name || [user.first_name, user.last_name].filter(Boolean).join(" "))] as const;
  })));
}
