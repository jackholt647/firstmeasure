import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, notFound } from "../platform/errors.js";
import { updateProjectData } from "../platform/project_document_mutation.js";
import { listDocuments, readBranchModule, readDocument, type JsonObject } from "../platform/storage.js";
import { cents, changeObligation, day, list, object, openCents, text, view, withProjectMoneyLock } from "./project_money.js";
import { deriveObligationStatus, PAYMENT_INVOICE_COLLECTION, PAYMENT_OBLIGATION_COLLECTION, listProjectObligations, recordPaymentEvent, saveObligation } from "./storage.js";

/**
 * Retainage (docs/architecture/payments.md, "Retainage"): a percent of an invoice's work that the customer keeps until
 * the job is accepted. The invoice still says its full amount. When it is issued, what is held back moves off the
 * amounts it bills onto one amount of its own that has no due date, so nothing that reads what is due counts it, and the
 * project's total stays what was agreed. Releasing it is an ordinary invoice for that amount.
 */
export const RETAINAGE_DUE_RULE = "retainage";

export const isRetainage = (obligation: JsonObject) => !!text(object(obligation.metadata).retainage_of);
const heldId = (invoiceId: string) => `payment_obligation_retainage_${invoiceId.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").slice(0, 140)}`;
const percent = (value: unknown) => Math.min(99, Math.max(0, Math.round((Number(value) || 0) * 100) / 100));

/** The percent a new invoice holds back: the project's own, else what the company did with new projects when it was made. */
export const projectRetainagePercent = (project: JsonObject, company = 0) => percent(object(project.money_settings).retainage_percent ?? company);

/**
 * The company's percent for new projects as it was changed over time, so a change never reaches a job already agreed.
 * One kept before this was, with no history, counts for every project.
 */
export function nextRetainageDefaults(settings: JsonObject, value: number, now = new Date().toISOString()) {
  const next = percent(value), before = list(settings.retainage_defaults).map(object);
  return { default_retainage_percent: next, retainage_defaults: percent(settings.default_retainage_percent) === next && before.length ? before : [...before, { percent: next, from: now }].slice(-50) };
}
/** What the company holds back on projects made now, or on one made at `madeAt`, unless a project says otherwise; none by default. */
export async function companyRetainagePercent(orgId: string, branchId: string, madeAt?: string) {
  for (const branch of new Set([branchId || "default", "default"])) {
    const module = await readBranchModule(orgId, branch, "payment_settings").catch(() => null);
    if (!module) continue;
    const settings = object(object(module).data), history = list(settings.retainage_defaults).map(object);
    if (madeAt === undefined || !history.length) return percent(settings.default_retainage_percent);
    return percent(history.filter((row) => text(row.from) <= madeAt).at(-1)?.percent);
  }
  return 0;
}

/** How much of each line is held back; the parts add up to the percent of the lines together, to the cent. */
export function retainedByLine(lines: { amount_cents: number }[], retainagePercent: number) {
  let running = 0, held = 0;
  return lines.map((line) => {
    running += line.amount_cents;
    const upTo = Math.round(running * retainagePercent / 100), part = upTo - held;
    held = upTo;
    return part;
  });
}

/**
 * Moves an issued invoice's held-back part onto its own amount. A line partly paid since the invoice was made can only
 * hold back what is still open. Returns what is held; doing it twice holds it once.
 */
export async function holdRetainage(orgId: string, invoice: JsonObject, chargesObligationId: string, ctx: PlatformAuthContext): Promise<number> {
  const invoiceId = text(invoice.id), planned = new Map<string, number>();
  for (const line of list(invoice.line_items).map(object)) {
    const amount = cents(line.retained_cents), target = text(line.obligation_id) || chargesObligationId;
    if (amount > 0 && target) planned.set(target, (planned.get(target) || 0) + amount);
  }
  if (!planned.size) return 0;
  const parts: { obligation_id: string; amount_cents: number }[] = [];
  let source: JsonObject = {};
  for (const [obligationId, amount] of planned) {
    const saved = await changeObligation(orgId, obligationId, (obligation) => {
      const retained = object(obligation.retained);
      if (retained[invoiceId] !== undefined) return null;
      const part = Math.min(amount, openCents(obligation));
      return { ...obligation, retained: { ...retained, [invoiceId]: part }, amount_cents: cents(obligation.amount_cents) - part };
    });
    const part = cents(object(saved.retained)[invoiceId]);
    if (!text(source.id)) source = saved;
    if (part > 0) parts.push({ obligation_id: obligationId, amount_cents: part });
  }
  const total = parts.reduce((sum, part) => sum + part.amount_cents, 0), id = heldId(invoiceId);
  if (total <= 0) return 0;
  const existing = await readDocument(orgId, PAYMENT_OBLIGATION_COLLECTION, id).catch(() => null);
  if (!existing || deriveObligationStatus(view(existing)) === "void") {
    const now = new Date().toISOString(), number = text(invoice.invoice_number);
    await saveObligation(orgId, {
      schema_version: 1, id, organization_id: orgId, branch_id: text(invoice.branch_id) || "default", project_id: text(invoice.project_id),
      contact_ref: object(source.contact_ref), source: object(source.source), schedule_id: text(source.schedule_id), sequence: Number(source.sequence || 0) + 0.5,
      label: `Retainage${number ? ` (${number})` : ""}`, direction: "inbound", kind: "retainage", amount_cents: total, currency: "USD",
      due_rule: RETAINAGE_DUE_RULE, due_at: "", grace_days: 1, allocated_cents: 0, refunded_cents: 0, credited_cents: 0, status: "scheduled",
      metadata: { retainage_of: invoiceId, retainage_invoice_number: number, parts }, created_by_user_id: ctx.userId, updated_by_user_id: ctx.userId, created_at: now
    });
    await recordPaymentEvent(orgId, "invoice.retainage_held", { project_id: text(invoice.project_id), invoice_id: invoiceId, obligation_id: id, amount_cents: total }, ctx);
  }
  return total;
}

/** The invoices that bill each amount owed; void ones don't. */
async function billedBy(orgId: string) {
  const result = new Map<string, JsonObject>();
  for (const invoice of (await listDocuments(orgId, PAYMENT_INVOICE_COLLECTION)).map(view)) {
    if (text(invoice.status) === "void") continue;
    for (const id of list(invoice.obligation_ids).map(text)) result.set(id, invoice);
  }
  return result;
}

/** An invoice is about to be voided: what it held back goes onto its own amounts again. */
export async function assertRetainageNotReleased(orgId: string, invoiceId: string) {
  const released = (await billedBy(orgId)).get(heldId(invoiceId));
  if (released) throw badRequest("retainage_released", `Its retainage is on ${text(released.invoice_number) || "another invoice"}. Void that invoice first.`);
}

export async function undoRetainage(orgId: string, invoice: JsonObject, ctx: PlatformAuthContext) {
  const invoiceId = text(invoice.id);
  // The invoice that released retainage: what it billed is held again.
  for (const row of list(invoice.obligation_ids).map(text)) {
    if (!row.startsWith("payment_obligation_retainage_")) continue;
    await changeObligation(orgId, row, (obligation) => isRetainage(obligation) && deriveObligationStatus(obligation) !== "void" ? { ...obligation, due_at: "", due_rule: RETAINAGE_DUE_RULE, updated_by_user_id: ctx.userId } : null);
  }
  const document = await readDocument(orgId, PAYMENT_OBLIGATION_COLLECTION, heldId(invoiceId)).catch(() => null);
  if (!document) return;
  const held = view(document);
  // Paid ahead of its release: it stays as its own amount.
  if (deriveObligationStatus(held) === "void" || cents(held.allocated_cents) > 0) return;
  await changeObligation(orgId, text(held.id), (obligation) => ({ ...obligation, status: "void", updated_by_user_id: ctx.userId }));
  for (const part of list(object(held.metadata).parts).map(object)) {
    await changeObligation(orgId, text(part.obligation_id), (obligation) => {
      const { [invoiceId]: amount, ...retained } = object(obligation.retained);
      return amount === undefined ? null : { ...obligation, retained, amount_cents: cents(obligation.amount_cents) + cents(amount) };
    });
  }
}

/** A project's retainage: its percent, what is held now and what was released, by invoice. */
export async function projectRetainage(orgId: string, projectId: string) {
  const document = await readDocument(orgId, "projects", projectId).catch(() => null);
  if (!document) throw notFound("project_not_found", "Project was not found.");
  const [obligations, invoices] = await Promise.all([listProjectObligations(orgId, projectId, { skipFlag: true }), billedBy(orgId)]);
  const items = obligations.filter((obligation) => isRetainage(obligation) && text(obligation.status) !== "void").map((obligation) => {
    const release = invoices.get(text(obligation.id)), metadata = object(obligation.metadata);
    return {
      obligation_id: text(obligation.id), invoice_id: text(metadata.retainage_of), invoice_number: text(metadata.retainage_invoice_number),
      amount_cents: cents(obligation.amount_cents), open_cents: openCents(obligation),
      state: release ? "released" : openCents(obligation) > 0 ? "held" : "paid",
      release_invoice_id: text(release?.id), release_invoice_number: text(release?.invoice_number)
    };
  });
  const project = object(object(document).data), branch = text(project.branch_id);
  const [company, inherited] = await Promise.all([companyRetainagePercent(orgId, branch), companyRetainagePercent(orgId, branch, text(project.created_at))]);
  return {
    project_id: projectId, retainage_percent: projectRetainagePercent(project, inherited), company_retainage_percent: company, items,
    held_cents: items.filter((item) => item.state === "held").reduce((sum, item) => sum + item.open_cents, 0),
    released_cents: items.filter((item) => item.state === "released").reduce((sum, item) => sum + item.amount_cents, 0)
  };
}

/** The percent held back on invoices made from now on; 0 is none. Invoices already made keep theirs. */
export async function setProjectRetainage(orgId: string, projectId: string, retainagePercent: number, ctx: PlatformAuthContext) {
  if (!await readDocument(orgId, "projects", projectId).catch(() => null)) throw notFound("project_not_found", "Project was not found.");
  const next = percent(retainagePercent);
  await updateProjectData(orgId, projectId, (data) => ({ ...data, money_settings: { ...object(data.money_settings), retainage_percent: next } }));
  await recordPaymentEvent(orgId, "project.retainage_set", { project_id: projectId, retainage_percent: next }, ctx);
  return projectRetainage(orgId, projectId);
}

/** Invoices what is held back, all of it or that of the named invoices, and issues the invoice. */
export async function releaseRetainage(orgId: string, projectId: string, input: { invoice_ids?: string[]; due_date?: string; notes?: string }, ctx: PlatformAuthContext) {
  const { createInvoice, markInvoiceDue } = await import("./invoices.js");
  return withProjectMoneyLock(orgId, projectId, async () => {
    const wanted = input.invoice_ids?.length ? new Set(input.invoice_ids) : null;
    const held = (await projectRetainage(orgId, projectId)).items.filter((item) => item.state === "held" && (!wanted || wanted.has(item.invoice_id)));
    if (!held.length) throw badRequest("no_retainage_held", "There is no retainage to release.");
    const dueDate = day(input.due_date);
    const draft = await createInvoice(orgId, projectId, {
      obligation_ids: held.map((item) => item.obligation_id), retainage_percent: 0, tax_enabled: false,
      ...(dueDate ? { due_date: dueDate } : {}), ...(text(input.notes) ? { notes: text(input.notes) } : {})
    }, ctx);
    const invoice = await markInvoiceDue(orgId, text(draft.id), {}, ctx);
    await recordPaymentEvent(orgId, "invoice.retainage_released", { project_id: projectId, invoice_id: text(invoice.id), amount_cents: cents(invoice.total_cents) }, ctx);
    return { invoice, retainage: await projectRetainage(orgId, projectId) };
  });
}
