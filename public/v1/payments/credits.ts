import { createHash, randomBytes } from "node:crypto";

import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, notFound } from "../platform/errors.js";
import { listDocuments, readDocument, upsertDocument, type JsonObject } from "../platform/storage.js";
import { prepareInvoiceDocument, readInvoice } from "./invoices.js";
import { cents, changeObligation, list, object, openCents, text, view, withProjectMoneyLock } from "./project_money.js";
import { patchProjectFinancialRefs, recordLedger, recordPaymentEvent } from "./storage.js";

/**
 * Credits and write-offs (docs/architecture/payments.md, "Credits and write-offs"): they lower what a customer owes and
 * are never money received. An applied amount is kept on the amounts the invoice bills, per credit
 * (`obligation.credits`), and counted in `allocated_cents` so everything that reads "still open" stays right;
 * `credited_cents` beside it is what readers of money received take off.
 */
export const PAYMENT_CREDIT_COLLECTION = "payment_credits";

export type CreditInput = { kind?: "credit" | "writeoff"; project_id?: string; invoice_id?: string; amount_cents?: number; reason?: string; request_id?: string };

export const creditOpenCents = (credit: JsonObject) => text(credit.status) === "void" ? 0 : Math.max(0, cents(credit.amount_cents) - cents(credit.applied_cents));

export async function listCredits(orgId: string, filters: { project_id?: string; invoice_id?: string; status?: string } = {}) {
  return (await listDocuments(orgId, PAYMENT_CREDIT_COLLECTION)).map(view)
    .filter((credit) => !filters.project_id || text(credit.project_id) === filters.project_id)
    .filter((credit) => !filters.invoice_id || text(credit.invoice_id) === filters.invoice_id
      || list(credit.applications).some((row) => text(object(row).invoice_id) === filters.invoice_id))
    .filter((credit) => !filters.status || filters.status.split(",").includes(text(credit.status)))
    .sort((a, b) => text(b.created_at).localeCompare(text(a.created_at)));
}

export async function readCredit(orgId: string, creditId: string) {
  const document = await readDocument(orgId, PAYMENT_CREDIT_COLLECTION, creditId).catch(() => null);
  if (!document) throw notFound("credit_not_found", "This credit was not found.");
  return view(document);
}

async function saveCredit(orgId: string, credit: JsonObject, createOnly = false) {
  const { revision: _revision, ...data } = credit;
  return view(await upsertDocument(orgId, PAYMENT_CREDIT_COLLECTION, {
    id: text(credit.id), data,
    metadata: { kind: "payment_credit", project_id: text(credit.project_id), invoice_id: text(credit.invoice_id), credit_kind: text(credit.kind), status: text(credit.status) }
  }, { replace: true, createOnly }));
}

/** Sets how much of one credit an amount owed carries. Saying it twice changes nothing. */
function setObligationCredit(orgId: string, obligationId: string, creditId: string, amount: number) {
  return changeObligation(orgId, obligationId, (obligation) => {
    const credits = object(obligation.credits), before = cents(credits[creditId]);
    if (before === amount) return null;
    if (amount > before && amount - before > openCents(obligation)) throw conflict("credit_exceeds_balance", "This is more than what is still owed.");
    if (amount > 0) credits[creditId] = amount; else delete credits[creditId];
    return {
      ...obligation, credits,
      credited_cents: Object.values(credits).reduce<number>((sum, value) => sum + cents(value), 0),
      allocated_cents: Math.max(0, cents(obligation.allocated_cents) + amount - before)
    };
  });
}

async function creditableInvoice(orgId: string, invoiceId: string) {
  const invoice = await readInvoice(orgId, invoiceId), status = text(invoice.status);
  if (status === "void") throw badRequest("invoice_void", "This invoice is void.");
  if (!text(invoice.portal_published_at)) throw badRequest("invoice_not_issued", "Issue this invoice before giving a credit on it.");
  const open = list(invoice.obligations).map(object).filter((row) => text(row.status) !== "void")
    .map((row) => ({ id: text(row.id), open: openCents(row) })).filter((row) => row.open > 0);
  const balance = Math.min(cents(invoice.balance_due_cents), open.reduce((sum, row) => sum + row.open, 0));
  if (balance <= 0) throw badRequest("invoice_nothing_owed", "Nothing is owed on this invoice.");
  return { invoice, open, balance };
}

async function applyTo(orgId: string, credit: JsonObject, invoiceId: string, amount: number, ctx: PlatformAuthContext) {
  const { invoice, open, balance } = await creditableInvoice(orgId, invoiceId);
  if (text(invoice.project_id) !== text(credit.project_id)) throw badRequest("credit_other_project", "This invoice is for another project.");
  if (amount > balance) throw badRequest("credit_exceeds_balance", "This is more than what is still owed on the invoice.", { balance_due_cents: balance });
  const now = new Date().toISOString(), id = text(credit.id), added: JsonObject[] = [];
  const kept = list(credit.applications).map(object);
  let remaining = amount;
  for (const row of open) {
    if (remaining <= 0) break;
    const part = Math.min(row.open, remaining);
    const before = kept.filter((item) => item.obligation_id === row.id).reduce((sum, item) => sum + cents(item.amount_cents), 0);
    await setObligationCredit(orgId, row.id, id, before + part);
    added.push({ invoice_id: invoiceId, obligation_id: row.id, amount_cents: part, applied_at: now, applied_by_user_id: ctx.userId });
    remaining -= part;
  }
  const applied = cents(credit.applied_cents) + amount;
  const saved = await saveCredit(orgId, {
    ...credit, applications: [...kept, ...added], applied_cents: applied,
    invoice_id: text(credit.invoice_id) || invoiceId, status: applied >= cents(credit.amount_cents) ? "applied" : "open", updated_at: now, updated_by_user_id: ctx.userId
  });
  await recordLedger(orgId, credit, credit.kind === "writeoff" ? "writeoff.applied" : "credit.applied", [
    { account: credit.kind === "writeoff" ? "bad_debt" : "sales_allowances", debit_cents: amount, credit_cents: 0 },
    { account: "accounts_receivable", debit_cents: 0, credit_cents: amount }
  ]);
  await recordPaymentEvent(orgId, "payment_credit.applied", { project_id: text(credit.project_id), credit_id: id, invoice_id: invoiceId, amount_cents: amount }, ctx);
  await patchProjectFinancialRefs(orgId, text(credit.project_id));
  return { credit: saved, invoice: await refreshedInvoice(orgId, invoiceId) };
}

/** The invoice as it stands now, with the customer's copy brought up to date. */
async function refreshedInvoice(orgId: string, invoiceId: string) {
  const invoice = await readInvoice(orgId, invoiceId);
  if (text(invoice.portal_published_at) && text(invoice.status) !== "void") await prepareInvoiceDocument(orgId, invoiceId).catch(() => null);
  return invoice;
}

/**
 * Gives a credit on an invoice, or on a project to apply later; or writes an invoice's balance off (all of it when no
 * amount is named). A repeat with the same `request_id` answers with what the first one made. `refundId` names the refund
 * this credit settles: the money given back is already sent to the books as that refund, so the credit is not sent too.
 */
export async function createCredit(orgId: string, input: CreditInput, ctx: PlatformAuthContext, refundId = "") {
  const kind = input.kind === "writeoff" ? "writeoff" : "credit", invoiceId = text(input.invoice_id);
  if (kind === "writeoff" && !invoiceId) throw badRequest("writeoff_invoice_required", "Choose the invoice to write off.");
  const invoice = invoiceId ? await readInvoice(orgId, invoiceId) : null;
  const projectId = text(invoice?.project_id || input.project_id);
  if (!projectId) throw badRequest("credit_target_required", "Choose the invoice or project this credit is for.");
  if (invoice && text(input.project_id) && text(input.project_id) !== projectId) throw badRequest("credit_other_project", "This invoice is for another project.");
  const projectDocument = await readDocument(orgId, "projects", projectId).catch(() => null);
  if (!projectDocument) throw notFound("project_not_found", "Project was not found.");
  const requestId = text(input.request_id);
  const id = `payment_credit_${requestId ? createHash("sha256").update(`${projectId}\u0000${requestId}`).digest("hex").slice(0, 24) : randomBytes(12).toString("hex")}`;
  return withProjectMoneyLock(orgId, projectId, async () => {
    const existing = requestId ? await readDocument(orgId, PAYMENT_CREDIT_COLLECTION, id).catch(() => null) : null;
    if (existing) {
      const credit = view(existing), pending = text(credit.pending_invoice_id);
      // The first try stopped before it was applied: finish it.
      if (pending && text(credit.status) === "open") {
        for (const row of list((await readInvoice(orgId, pending)).obligations)) await setObligationCredit(orgId, text(object(row).id), id, 0);
        return { ...(await applyTo(orgId, { ...credit, pending_invoice_id: "" }, pending, creditOpenCents(credit), ctx)), created: false };
      }
      return { credit, invoice: text(credit.invoice_id) ? await readInvoice(orgId, text(credit.invoice_id)) : null, created: false };
    }
    const balance = invoiceId ? (await creditableInvoice(orgId, invoiceId)).balance : 0;
    const amount = input.amount_cents === undefined && kind === "writeoff" ? balance : cents(input.amount_cents);
    if (amount <= 0) throw badRequest("credit_amount_required", "Enter an amount.");
    if (invoiceId && amount > balance) throw badRequest("credit_exceeds_balance", "This is more than what is still owed on the invoice.", { balance_due_cents: balance });
    const project = object(object(projectDocument).data), contact = object(list(project.contacts).map(object).find((item) => item.primary === true) || list(project.contacts)[0]);
    const customer = object(invoice?.customer), contactId = text(customer.contact_id || customer.id || contact.contact_id || contact.id), now = new Date().toISOString();
    const credit = await saveCredit(orgId, {
      schema_version: 1, id, organization_id: orgId, branch_id: text(invoice?.branch_id || project.branch_id) || "default", kind,
      project_id: projectId, invoice_id: invoiceId, on_invoice: !!invoiceId, pending_invoice_id: invoiceId,
      contact_ref: { ...(contactId ? { id: contactId, contact_id: contactId } : {}), name: text(customer.name || contact.name) },
      ...(refundId ? { refund_id: refundId } : {}), amount_cents: amount, applied_cents: 0, currency: "USD", reason: text(input.reason), status: "open", applications: [],
      created_at: now, created_by_user_id: ctx.userId, updated_at: now, updated_by_user_id: ctx.userId
    }, true);
    await recordPaymentEvent(orgId, "payment_credit.created", { project_id: projectId, credit_id: id, invoice_id: invoiceId, amount_cents: amount, kind, reason: text(input.reason) }, ctx);
    if (!invoiceId) return { credit, invoice: null, created: true };
    return { ...(await applyTo(orgId, { ...credit, pending_invoice_id: "" }, invoiceId, amount, ctx)), created: true };
  });
}

/** Applies an open project credit to one of the project's invoices: as much as both allow, or the amount named. */
export async function applyCredit(orgId: string, creditId: string, input: { invoice_id: string; amount_cents?: number }, ctx: PlatformAuthContext) {
  const first = await readCredit(orgId, creditId);
  return withProjectMoneyLock(orgId, text(first.project_id), async () => {
    const credit = await readCredit(orgId, creditId), left = creditOpenCents(credit);
    if (text(credit.status) === "void") throw badRequest("credit_void", "This credit is void.");
    if (left <= 0) throw badRequest("credit_used", "This credit is already used.");
    const { balance } = await creditableInvoice(orgId, input.invoice_id);
    const amount = input.amount_cents === undefined ? Math.min(left, balance) : cents(input.amount_cents);
    if (amount <= 0) throw badRequest("credit_amount_required", "Enter an amount.");
    if (amount > left) throw badRequest("credit_exceeds_remaining", "This is more than what is left on the credit.", { remaining_cents: left });
    return applyTo(orgId, credit, input.invoice_id, amount, ctx);
  });
}

/** Takes a credit or a write-off back: every invoice it was applied to owes that amount again. */
export async function voidCredit(orgId: string, creditId: string, input: { reason?: string }, ctx: PlatformAuthContext) {
  const first = await readCredit(orgId, creditId), projectId = text(first.project_id);
  return withProjectMoneyLock(orgId, projectId, async () => {
    const credit = await readCredit(orgId, creditId);
    if (text(credit.status) === "void") return { credit, invoices: [] as JsonObject[] };
    const applications = list(credit.applications).map(object), now = new Date().toISOString();
    for (const obligationId of new Set(applications.map((row) => text(row.obligation_id)))) await setObligationCredit(orgId, obligationId, creditId, 0);
    const amount = applications.reduce((sum, row) => sum + cents(row.amount_cents), 0);
    const saved = await saveCredit(orgId, { ...credit, status: "void", applied_cents: 0, voided_at: now, voided_by_user_id: ctx.userId, void_reason: text(input.reason), updated_at: now, updated_by_user_id: ctx.userId });
    if (amount > 0) await recordLedger(orgId, credit, credit.kind === "writeoff" ? "writeoff.voided" : "credit.voided", [
      { account: "accounts_receivable", debit_cents: amount, credit_cents: 0 },
      { account: credit.kind === "writeoff" ? "bad_debt" : "sales_allowances", debit_cents: 0, credit_cents: amount }
    ]);
    await recordPaymentEvent(orgId, "payment_credit.voided", { project_id: projectId, credit_id: creditId, amount_cents: amount, reason: text(input.reason) }, ctx);
    await patchProjectFinancialRefs(orgId, projectId);
    const invoices = [];
    for (const invoiceId of new Set(applications.map((row) => text(row.invoice_id)))) invoices.push(await refreshedInvoice(orgId, invoiceId));
    return { credit: saved, invoices };
  });
}

/** An invoice is being voided: a credit made on it goes with it, one made on the project can be used again. */
export async function releaseInvoiceCredits(orgId: string, invoiceId: string, ctx: PlatformAuthContext) {
  for (const credit of await listCredits(orgId, { invoice_id: invoiceId })) {
    if (text(credit.status) === "void") continue;
    const applications = list(credit.applications).map(object), rows = applications.filter((row) => text(row.invoice_id) === invoiceId);
    if (!rows.length) continue;
    const left = applications.filter((row) => !rows.includes(row)), madeOnIt = credit.on_invoice === true;
    for (const obligationId of new Set(rows.map((row) => text(row.obligation_id)))) {
      await setObligationCredit(orgId, obligationId, text(credit.id), left.filter((row) => text(row.obligation_id) === obligationId).reduce((sum, row) => sum + cents(row.amount_cents), 0));
    }
    const now = new Date().toISOString(), amount = rows.reduce((sum, row) => sum + cents(row.amount_cents), 0);
    await saveCredit(orgId, {
      ...credit, ...(madeOnIt ? { voided_at: now, voided_by_user_id: ctx.userId, void_reason: "The invoice was voided." } : { applications: left, invoice_id: text(object(left[0]).invoice_id) }),
      status: madeOnIt ? "void" : "open", applied_cents: madeOnIt ? 0 : cents(credit.applied_cents) - amount, updated_at: now, updated_by_user_id: ctx.userId
    });
    await recordLedger(orgId, credit, credit.kind === "writeoff" ? "writeoff.voided" : "credit.voided", [
      { account: "accounts_receivable", debit_cents: amount, credit_cents: 0 },
      { account: credit.kind === "writeoff" ? "bad_debt" : "sales_allowances", debit_cents: 0, credit_cents: amount }
    ]);
  }
}
