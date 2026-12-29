import { createHash } from "node:crypto";
import { z } from "zod";

import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, notFound } from "../platform/errors.js";
import { listDocuments, readDocument, type JsonObject } from "../platform/storage.js";
import { readDocumentInstance } from "../documents/storage.js";
import { createInvoice, prepareInvoiceDocument, readInvoice } from "./invoices.js";
import { assertDayCame, cents, changeObligation, changeRecord, day, list, object, openCents, text, view, withProjectMoneyLock } from "./project_money.js";
import { assertDetailsKept } from "./recorded_details.js";
import { isRetainage } from "./retainage.js";
import { createInvoiceSchema } from "./schemas.js";
import { createPayment, deriveObligationStatus, dueMoment, failRecordedPayment, listProjectObligations, patchProjectFinancialRefs, PAYMENT_ALLOCATION_COLLECTION, PAYMENT_INVOICE_COLLECTION, PAYMENT_OBLIGATION_COLLECTION, PAYMENT_TRANSACTION_COLLECTION, readPayment, reallocatePayment, recordLedger, recordPaymentEvent } from "./storage.js";

/**
 * Putting right what is already on record (docs/architecture/payments.md, "Recording and correcting"): an invoice, a
 * scheduled payment, a payment recorded by hand and what a payment pays. None of it moves money.
 */
const id = z.string().trim().min(1).max(200);
export const updateInvoiceSchema = createInvoiceSchema.partial();
export const updateScheduledSchema = z.object({ label: z.string().trim().min(1).max(300).optional(), due_date: z.string().trim().max(40).optional() }).strict();
export const recordPaymentSchema = z.object({
  project_id: id, amount_cents: z.number().int().min(1).max(1_000_000_000), method: z.enum(["cash", "check", "transfer", "other"]), reference: z.string().trim().max(120).optional(),
  received_date: z.string().trim().max(40).optional(), notes: z.string().trim().max(1000).optional(), invoice_ids: z.array(id).max(20).optional(), obligation_ids: z.array(id).max(20).optional(), request_id: id.optional()
}).strict();
export const updatePaymentSchema = z.object({
  received_date: z.string().trim().max(40).optional(), check_number: z.string().trim().max(60).optional(), payer: z.string().trim().max(200).optional(), notes: z.string().trim().max(1000).optional()
}).strict();
export const applyPaymentSchema = z.object({ allocations: z.array(z.object({ obligation_id: id.optional(), invoice_id: id.optional(), amount_cents: z.number().int().min(1).max(1_000_000_000) }).strict()).max(20) }).strict();

export const movePaymentSchema = z.object({ project_id: id }).strict();

const obligationIds = (invoice: JsonObject) => list(invoice.obligation_ids).map(text).filter(Boolean);
const invoicesOf = async (orgId: string, projectId: string) => (await listDocuments(orgId, PAYMENT_INVOICE_COLLECTION)).map(view).filter((invoice) => text(invoice.project_id) === projectId && text(invoice.status) !== "void");

/** Brings the customer's copy of an invoice up to date, where one was made. */
async function refreshDocument(orgId: string, invoice: JsonObject) {
  if (text(invoice.portal_published_at) || await readDocumentInstance(orgId, `doc_invoice_${text(invoice.id)}`).catch(() => null)) await prepareInvoiceDocument(orgId, text(invoice.id)).catch(() => null);
}

/** A draft is changed like it was made; an issued invoice only in its due date and note: the customer has its amounts. */
export async function updateInvoice(orgId: string, invoiceId: string, input: z.infer<typeof updateInvoiceSchema>, ctx: PlatformAuthContext) {
  const projectId = text((await readInvoice(orgId, invoiceId)).project_id);
  return withProjectMoneyLock(orgId, projectId, async () => {
    const stored = view(await readDocument(orgId, PAYMENT_INVOICE_COLLECTION, invoiceId));
    if (text(stored.status) === "void") throw badRequest("invoice_void", "This invoice is void.");
    if (!text(stored.portal_published_at)) {
      const ownLines = input.line_items || input.obligation_ids ? {} : { line_items: list(stored.line_items) };
      const kept = {
        ...ownLines, tax_enabled: stored.tax_enabled === true, ...(stored.tax_enabled === true ? { tax_percent: Number(stored.tax_percent) } : {}), tax_base: text(stored.tax_base) || "all", retainage_percent: Number(stored.retainage_percent || 0),
        issue_date: text(stored.issue_date), ...(stored.due_date_from_terms === true ? {} : { due_date: text(stored.due_date) }), render_paid_in_full: stored.render_paid_in_full === true, notes: text(stored.notes)
      };
      const invoice = await createInvoice(orgId, projectId, { ...kept, ...input }, ctx, { draft: stored });
      await refreshDocument(orgId, invoice);
      return invoice;
    }
    const other = Object.keys(input).filter((key) => !["due_date", "notes"].includes(key));
    if (other.length) throw badRequest("invoice_issued", "This invoice was already issued. Void it and make a new one to change its amounts.", { fields: other });
    const dueDate = day(input.due_date);
    if (input.due_date !== undefined && !dueDate) throw badRequest("invalid_due_at", "Choose a valid due date.");
    await changeRecord(orgId, PAYMENT_INVOICE_COLLECTION, invoiceId, (next) => ({ kind: "payment_invoice", project_id: projectId, status: text(next.status), invoice_number: text(next.invoice_number) }),
      (invoice) => ({ ...invoice, ...(dueDate ? { due_date: dueDate } : {}), ...(input.notes !== undefined ? { notes: text(input.notes) } : {}), updated_by_user_id: ctx.userId }));
    if (dueDate) for (const obligationId of obligationIds(stored)) {
      await changeObligation(orgId, obligationId, (obligation) => ["paid", "void"].includes(deriveObligationStatus(obligation)) ? null : { ...obligation, due_at: dueMoment(dueDate), updated_by_user_id: ctx.userId });
    }
    await recordPaymentEvent(orgId, "invoice.updated", { project_id: projectId, invoice_id: invoiceId, fields: Object.keys(input), ...(dueDate ? { due_date: dueDate } : {}) }, ctx);
    const invoice = await readInvoice(orgId, invoiceId);
    await refreshDocument(orgId, invoice);
    return invoice;
  });
}

export async function readScheduled(orgId: string, obligationId: string) {
  const document = await readDocument(orgId, PAYMENT_OBLIGATION_COLLECTION, obligationId).catch(() => null);
  if (!document) throw notFound("payment_obligation_not_found", "This payment was not found.");
  return view(document);
}

/** Renames a scheduled payment or gives it a due date while no invoice bills it. Its amount is the agreement's. */
export async function updateScheduled(orgId: string, obligationId: string, input: z.infer<typeof updateScheduledSchema>, ctx: PlatformAuthContext) {
  const projectId = text((await readScheduled(orgId, obligationId)).project_id);
  return withProjectMoneyLock(orgId, projectId, async () => {
    if ((await invoicesOf(orgId, projectId)).some((invoice) => obligationIds(invoice).includes(obligationId))) throw badRequest("payment_obligation_invoiced", "An invoice bills this payment. Change the invoice instead.");
    const dueDate = day(input.due_date);
    if (text(input.due_date) && !dueDate) throw badRequest("invalid_due_at", "Choose a valid due date.");
    const obligation = await changeObligation(orgId, obligationId, (current) => {
      if (isRetainage(current)) throw badRequest("payment_obligation_retainage", "This is retainage. Release it instead.");
      if (["paid", "void"].includes(deriveObligationStatus(current))) throw badRequest("payment_obligation_not_open", "This payment is already paid or void.");
      // Its amount is worked out when it comes due, which a date set by hand would skip.
      if (dueDate && text(current.amount_expression) && !text(current.due_at)) throw badRequest("payment_obligation_amount_pending", "Its amount is worked out once the work is done, so it has no date yet.");
      return {
        ...current, ...(input.label !== undefined ? { label: text(input.label) } : {}), ...(input.due_date !== undefined ? dueDate ? { due_at: dueMoment(dueDate), due_rule: "on_date" } : { due_at: "", due_rule: "manual" } : {}), updated_by_user_id: ctx.userId
      };
    });
    await recordPaymentEvent(orgId, "payment_obligation.updated", { project_id: projectId, obligation_id: obligationId, fields: Object.keys(input) }, ctx);
    return { ...obligation, status: deriveObligationStatus(obligation) };
  });
}

/** Puts right what was typed about a payment recorded by hand: its day, its check's number, who paid, the note. Never its amount. */
export async function updatePayment(orgId: string, paymentId: string, input: z.infer<typeof updatePaymentSchema>, ctx: PlatformAuthContext) {
  const projectId = text((await readPayment(orgId, paymentId)).project_id), received = day(input.received_date);
  if (input.received_date !== undefined && !received) throw badRequest("payment_date_invalid", "Choose a valid date.");
  await assertDayCame(orgId, received);
  return withProjectMoneyLock(orgId, projectId, async () => {
    const payment = await readPayment(orgId, paymentId);
    if (text(payment.direction) !== "inbound" || text(payment.kind) === "customer_refund" || wasCharged(payment) || text(object(payment.metadata).source) === "quickbooks") throw badRequest("payment_not_editable", "Only a payment recorded by hand can be changed.");
    if (["voided", "returned"].includes(text(payment.status))) throw badRequest("payment_not_editable", "This payment is void.");
    await assertDetailsKept(orgId, input, payment);
    await changeRecord(orgId, PAYMENT_TRANSACTION_COLLECTION, paymentId, (next) => ({ kind: "payment_transaction", project_id: projectId, direction: "inbound", payment_kind: text(next.kind), status: text(next.status) }), (current) => {
      const method = object(current.method), number = text(input.check_number).replace(/^#/, "");
      return {
        ...current, ...(received && received !== day(current.received_at) ? { received_at: `${received}T12:00:00.000Z` } : {}), ...(input.notes !== undefined ? { notes: text(input.notes) } : {}),
        ...(input.check_number !== undefined && text(method.type) === "check" ? { method: { ...method, check_number: number, label: number ? `Check #${number}` : "Check" } } : {}),
        ...(input.payer !== undefined ? { metadata: { ...object(current.metadata), payer: text(input.payer) } } : {}), updated_by_user_id: ctx.userId
      };
    });
    await recordPaymentEvent(orgId, "payment.updated", { project_id: projectId, payment_id: paymentId, fields: Object.keys(input) }, ctx);
    return paidBy(orgId, paymentId);
  });
}

/** Records money that already arrived outside FirstMate. It pays what is named, else what is due next; the rest stays unapplied. */
export async function recordPayment(orgId: string, input: z.infer<typeof recordPaymentSchema>, ctx: PlatformAuthContext) {
  const project = await readDocument(orgId, "projects", input.project_id).catch(() => null), data = object(object(project).data);
  if (!project) throw notFound("project_not_found", "Project was not found.");
  const received = day(input.received_date), requestId = text(input.request_id);
  if (text(input.received_date) && !received) throw badRequest("payment_date_invalid", "Choose a valid date.");
  await assertDayCame(orgId, received);
  const paymentId = requestId ? `payment_${createHash("sha256").update(`${input.project_id}\u0000${requestId}`).digest("hex").slice(0, 24)}` : "";
  return withProjectMoneyLock(orgId, input.project_id, async () => {
    if (paymentId && await readDocument(orgId, PAYMENT_TRANSACTION_COLLECTION, paymentId).catch(() => null)) return { ...(await paidBy(orgId, paymentId)), created: false };
    const wanted = new Set(input.obligation_ids || []);
    for (const invoiceId of input.invoice_ids || []) {
      const invoice = await readInvoice(orgId, invoiceId);
      if (text(invoice.project_id) !== input.project_id) throw badRequest("invoice_other_project", "This invoice is for another project.");
      if (!text(invoice.portal_published_at) || cents(invoice.balance_due_cents) <= 0) throw badRequest("invoice_nothing_owed", `Nothing is owed on ${text(invoice.invoice_number) || "this invoice"}.`);
      for (const obligationId of obligationIds(invoice)) wanted.add(obligationId);
    }
    for (const obligationId of input.obligation_ids || []) if (text((await readScheduled(orgId, obligationId)).project_id) !== input.project_id) throw badRequest("payment_obligation_not_open", "The selected payment is not open for this project.");
    const contact = object(list(data.contacts).map(object).find((row) => row.primary === true) || list(data.contacts)[0]);
    const { payment } = await createPayment(orgId, {
      ...(paymentId ? { id: paymentId } : {}), project_id: input.project_id, branch_id: text(data.branch_id) || "default", amount_cents: input.amount_cents, notes: text(input.notes),
      method: { type: input.method, label: { cash: "Cash", check: "Check", transfer: "Bank transfer", other: "Other" }[input.method], ...(text(input.reference) ? { reference: text(input.reference) } : {}) },
      contact_ref: { id: text(contact.contact_id || contact.id), name: text(contact.name) }, ...(received ? { received_at: `${received}T12:00:00.000Z` } : {}), ...(wanted.size ? { allocation_obligation_ids: [...wanted] } : {})
    }, ctx);
    return { ...(await paidBy(orgId, text(payment.id))), created: true };
  });
}

const allocationsOf = async (orgId: string, paymentId: string) => (await listDocuments(orgId, PAYMENT_ALLOCATION_COLLECTION)).map(view).filter((row) => text(row.payment_id) === paymentId && !["void", "reversed"].includes(text(row.status)));

/** A payment, what it pays and what of it is not on anything yet. */
async function paidBy(orgId: string, paymentId: string) {
  const payment = await readPayment(orgId, paymentId), allocations = await allocationsOf(orgId, paymentId);
  return { payment, allocations, unapplied_cents: Math.max(0, cents(payment.amount_cents) - cents(payment.refunded_cents) - allocations.reduce((sum, row) => sum + cents(row.amount_cents), 0)) };
}

/**
 * Changes what a payment pays: `allocations` is all of it. Everything is checked before the first change, so a payment is
 * never left half moved. An invoice stands for the amounts it bills, filled in their order.
 */
export async function applyPayment(orgId: string, paymentId: string, input: z.infer<typeof applyPaymentSchema>, ctx: PlatformAuthContext) {
  const projectId = text((await readPayment(orgId, paymentId)).project_id);
  return withProjectMoneyLock(orgId, projectId, async () => {
    const payment = await readPayment(orgId, paymentId), before = await allocationsOf(orgId, paymentId);
    if (text(payment.direction) !== "inbound" || text(payment.status) !== "settled") throw badRequest("payment_not_settled", "Only a received payment that was not refunded can be applied.");
    const total = input.allocations.reduce((sum, row) => sum + row.amount_cents, 0), available = cents(payment.amount_cents);
    if (total > available) throw badRequest("allocation_exceeds_payment", "This is more than the payment.", { available_cents: available });
    const open = new Map<string, number>(), next = new Map<string, number>();
    const openOf = async (obligationId: string) => {
      if (!open.has(obligationId)) {
        const obligation = await readScheduled(orgId, obligationId);
        if (text(obligation.project_id) !== projectId || deriveObligationStatus(obligation) === "void") throw badRequest("payment_obligation_not_open", "The selected payment is not open for this project.");
        // What this payment has on it now is free again.
        open.set(obligationId, openCents(obligation) + before.filter((row) => text(row.obligation_id) === obligationId).reduce((sum, row) => sum + cents(row.amount_cents), 0));
      }
      return open.get(obligationId)! - (next.get(obligationId) || 0);
    };
    for (const row of input.allocations) {
      if (!row.obligation_id === !row.invoice_id) throw badRequest("allocation_target_required", "Choose an invoice or a scheduled payment.");
      const invoice = row.invoice_id ? await readInvoice(orgId, row.invoice_id) : null;
      if (invoice && text(invoice.status) === "void") throw badRequest("invoice_void", "This invoice is void.");
      let left = row.amount_cents;
      for (const obligationId of invoice ? obligationIds(invoice) : [row.obligation_id!]) {
        const part = Math.min(left, await openOf(obligationId));
        if (part > 0) { next.set(obligationId, (next.get(obligationId) || 0) + part); left -= part; }
      }
      if (left > 0) throw badRequest("allocation_exceeds_balance", "This is more than what is owed on it.", { over_cents: left });
    }
    await reallocatePayment(orgId, paymentId, { allocations: [...next].map(([obligation_id, amount_cents]) => ({ obligation_id, amount_cents })) }, ctx);
    await refreshInvoices(orgId, projectId, [...next.keys(), ...before.map((row) => text(row.obligation_id))]);
    return paidBy(orgId, paymentId);
  });
}

async function refreshInvoices(orgId: string, projectId: string, obligations: string[]) {
  const touched = new Set(obligations), result: JsonObject[] = [];
  for (const invoice of await invoicesOf(orgId, projectId)) {
    if (!text(invoice.portal_published_at) || !obligationIds(invoice).some((obligationId) => touched.has(obligationId))) continue;
    await refreshDocument(orgId, invoice);
    result.push(await readInvoice(orgId, text(invoice.id)));
  }
  return result;
}

const contactOf = (project: JsonObject) => object(list(project.contacts).map(object).find((row) => row.primary === true) || list(project.contacts)[0]);
/** Charged by the processor, which knows it by this payment. The others were recorded by hand, or came from QuickBooks. */
export const wasCharged = (payment: JsonObject) => { const processor = object(payment.processor); return !!text(payment.provider || processor.provider || processor.provider_intent_id || processor.provider_payment_id); };

/**
 * Puts a payment on the project it was for. What it paid on the old one is owed again there; on the new one it pays what
 * is due next, as a payment recorded there would, and the rest stays unapplied. No money moves.
 */
export async function movePayment(orgId: string, paymentId: string, input: z.infer<typeof movePaymentSchema>, ctx: PlatformAuthContext) {
  const to = input.project_id, from = text((await readPayment(orgId, paymentId)).project_id);
  if (from === to) return { ...(await paidBy(orgId, paymentId)), moved: false };
  const target = await readDocument(orgId, "projects", to).catch(() => null), project = object(object(target).data);
  if (!target || text(project.merged_into) || text(project.deleted_at)) throw notFound("project_not_found", "Project was not found.");
  const [first, second] = [from, to].sort() as [string, string];
  // Both projects' money changes. Always the same one first, so two moves never wait for each other.
  return withProjectMoneyLock(orgId, first, () => withProjectMoneyLock(orgId, second, async () => {
    const payment = await readPayment(orgId, paymentId);
    if (text(payment.project_id) !== from) throw conflict("record_changed", "This changed while it was being saved. Try again.");
    if (text(payment.direction) !== "inbound" || text(payment.kind) !== "customer_payment" || text(payment.status) !== "settled" || cents(payment.refunded_cents) > 0) throw badRequest("payment_not_movable", "Only a received payment that was not refunded can be moved.");
    if (text(object(payment.metadata).source) === "quickbooks") throw badRequest("payment_from_quickbooks", "This payment was entered in QuickBooks. Change it there.");
    if ((await listDocuments(orgId, "payment_disputes")).map(view).some((dispute) => text(dispute.transaction_id) === paymentId)) throw badRequest("payment_disputed", "The customer disputed this payment, so it stays where it is.");
    const before = (await allocationsOf(orgId, paymentId)).map((row) => text(row.obligation_id)), amount = cents(payment.amount_cents), contact = contactOf(project);
    const old = from ? object(object(await readDocument(orgId, "projects", from).catch(() => null)).data) : {};
    await reallocatePayment(orgId, paymentId, { allocations: [] }, ctx);
    const { after } = await changeRecord(orgId, PAYMENT_TRANSACTION_COLLECTION, paymentId, (next) => ({ kind: "payment_transaction", project_id: to, direction: "inbound", payment_kind: text(next.kind), status: text(next.status) }), (current) => ({
      ...current, project_id: to, branch_id: text(project.branch_id) || "default", updated_by_user_id: ctx.userId,
      // Recorded by hand, its customer was the old project's. A charge says itself who paid.
      ...(wasCharged(current) || !text(contact.contact_id || contact.id) ? {} : { contact_ref: { id: text(contact.contact_id || contact.id), name: text(contact.name) } })
    }));
    const receivable = [{ account: "accounts_receivable", debit_cents: amount, credit_cents: 0 }, { account: "cash", debit_cents: 0, credit_cents: amount }];
    await recordLedger(orgId, payment, "payment.moved", receivable);
    await recordLedger(orgId, after, "payment.moved", receivable.map((line) => ({ ...line, debit_cents: line.credit_cents, credit_cents: line.debit_cents })));
    let left = amount;
    const allocations = (await listProjectObligations(orgId, to, { skipFlag: true })).filter((obligation) => text(obligation.direction) === "inbound" && !["paid", "void"].includes(deriveObligationStatus(obligation))).flatMap((obligation) => {
      const part = Math.min(left, openCents(obligation));
      left -= part;
      return part > 0 ? [{ obligation_id: text(obligation.id), amount_cents: part }] : [];
    });
    if (allocations.length) await reallocatePayment(orgId, paymentId, { allocations }, ctx);
    await recordPaymentEvent(orgId, "payment.moved", { project_id: to, payment_id: paymentId, amount_cents: amount, from_project_id: from, from_project: text(old.title || old.address) }, ctx);
    await Promise.all([from, to].map((projectId) => patchProjectFinancialRefs(orgId, projectId)));
    if (from) await refreshInvoices(orgId, from, before);
    await refreshInvoices(orgId, to, allocations.map((row) => row.obligation_id));
    return { ...(await paidBy(orgId, paymentId)), moved: true };
  }));
}

/** The reason that says the bank sent it back: a bounced check, a returned transfer. */
export const RETURNED_BY_BANK = "returned";
/**
 * Takes a payment recorded by hand off the books: what it paid is owed again. The reason `returned` says the bank sent it
 * back, which its history and the customer's keep apart from one entered by mistake. One the processor took is refunded instead.
 */
export async function voidRecordedPayment(orgId: string, paymentId: string, input: { reason?: string }, ctx: PlatformAuthContext) {
  const projectId = text((await readPayment(orgId, paymentId)).project_id);
  return withProjectMoneyLock(orgId, projectId, async () => {
    const payment = await readPayment(orgId, paymentId), returned = text(input.reason).toLowerCase() === RETURNED_BY_BANK, reason = returned ? "Returned by the bank" : text(input.reason);
    if (["voided", "returned"].includes(text(payment.status))) return { payment, invoices: [] as JsonObject[] };
    if (text(payment.direction) !== "inbound" || text(payment.kind) === "customer_refund") throw badRequest("payment_not_voidable", "Only a payment from a customer can be voided.");
    if (wasCharged(payment)) throw badRequest("payment_processor_charge", "This payment was charged. Refund it instead.");
    if (text(object(payment.metadata).source) === "quickbooks") throw badRequest("payment_from_quickbooks", "This payment was entered in QuickBooks. Void it there.");
    if (cents(payment.refunded_cents) > 0) throw badRequest("payment_refunded", "Part of this payment was refunded.");
    const paid = (await allocationsOf(orgId, paymentId)).map((row) => text(row.obligation_id));
    const saved = await failRecordedPayment(orgId, paymentId, { status: returned ? "returned" : "voided", reason, quiet: !returned });
    await recordPaymentEvent(orgId, returned ? "payment.returned" : "payment.voided", { project_id: projectId, payment_id: paymentId, reason: returned ? "" : reason, amount_cents: cents(payment.amount_cents) }, ctx);
    return { payment: saved, invoices: await refreshInvoices(orgId, projectId, paid) };
  });
}
