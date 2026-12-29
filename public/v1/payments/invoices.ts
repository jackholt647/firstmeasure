import { createHash, randomBytes } from "node:crypto";

import { sendOrganizationTransactionalEmail } from "../email/organization_outbound.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, notFound } from "../platform/errors.js";
import {
  listDocuments,
  readBranchModule,
  readDocument,
  readGlobal,
  readMediaFile,
  readOrganization,
  upsertDocument,
  type JsonObject
} from "../platform/storage.js";
import { prepareTemplatedArtifact, publishTemplatedArtifact, renderTemplatedArtifact } from "../documents/artifacts.js";
import { isRevisionConflict } from "../platform/project_document_mutation.js";
import { voidDocumentInstance } from "../documents/service.js";
import { readDocumentInstance, saveDocumentInstance } from "../documents/storage.js";
import { readDefaultDocumentThemeId } from "../documents/settings.js";
import { dayIn } from "../financials/values.js";
import { organizationToday, resolveOrganizationTimezone } from "../platform/timezone.js";
import { emitWorkEvent } from "../work/engine.js";
import { peekInvoiceNumber, takeInvoiceNumber } from "./invoice_numbers.js";
import { releaseInvoiceCredits } from "./credits.js";
import { assertRetainageNotReleased, companyRetainagePercent, holdRetainage, isRetainage, projectRetainagePercent, retainedByLine, undoRetainage } from "./retainage.js";
import {
  deriveInvoiceStatus,
  deriveObligationStatus,
  ensureInvoiceReceivable,
  invoiceDueCents,
  listProjectObligations,
  markPaymentObligationDue,
  obligationCreditedCents,
  PAYMENT_INVOICE_COLLECTION,
  PAYMENT_OBLIGATION_COLLECTION,
  PAYMENT_SCHEDULE_COLLECTION,
  recordPaymentEvent,
  saveObligation
} from "./storage.js";

export { PAYMENT_INVOICE_COLLECTION };
const PAYMENT_INVOICE_SCHEMA_VERSION = 2;

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function asArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function nowIso() {
  return new Date().toISOString();
}

function generatedId() {
  return `invoice_${Date.now().toString(36)}${randomBytes(5).toString("hex")}`;
}

function documentView(document: unknown): JsonObject {
  const source = asObject(document);
  const data = asObject(source.data);
  return {
    ...data,
    id: cleanText(data.id || source.id),
    revision: Number(source.revision || data.revision || 0),
    created_at: cleanText(source.created_at || data.created_at),
    updated_at: cleanText(source.updated_at || data.updated_at)
  };
}

async function branchModuleData(orgId: string, branchId: string, moduleId: string) {
  const direct = await readBranchModule(orgId, branchId, moduleId).catch(() => null);
  if (direct) return asObject(asObject(direct).data);
  if (branchId !== "default") {
    const fallback = await readBranchModule(orgId, "default", moduleId).catch(() => null);
    if (fallback) return asObject(asObject(fallback).data);
  }
  return {};
}

export async function getInvoicePaymentSettings(orgId: string, branchIdValue = "default") {
  const branchId = cleanText(branchIdValue || "default") || "default";
  const [paymentSettings, presentationStyle] = await Promise.all([
    branchModuleData(orgId, branchId, "payment_settings"),
    branchModuleData(orgId, branchId, "presentation_style")
  ]);
  const proposalDefaults = asObject(presentationStyle.proposal_defaults);
  const configuredPercent = Number(paymentSettings.default_sales_tax_percent);
  const proposalPercent = Number(proposalDefaults.sales_tax_percent);
  const defaultPercent = Number.isFinite(configuredPercent)
    ? configuredPercent
    : (Number.isFinite(proposalPercent) ? proposalPercent : 0);
  const configuredDueDays = Number(paymentSettings.default_due_days);
  return {
    sales_tax_enabled: paymentSettings.sales_tax_enabled !== false,
    default_sales_tax_percent: Math.min(100, Math.max(0, defaultPercent)),
    default_due_days: Number.isFinite(configuredDueDays) ? Math.min(365, Math.max(0, Math.round(configuredDueDays))) : 0,
    // Additive pass-through surcharge flags (provider charge path + intake
    // modal line item). Off by default; "card_only" is the only mode today.
    surcharge_enabled: paymentSettings.surcharge_enabled === true,
    // Shown next to the Pay button on every online checkout (empty: a default notice).
    refund_policy: cleanText(paymentSettings.refund_policy).slice(0, 2000),
    // Printed on every new invoice that has no note of its own.
    note: cleanText(paymentSettings.invoice_note).slice(0, 2000),
    // What a project without a percent of its own holds back.
    retainage_percent: Math.min(99, Math.max(0, Number(paymentSettings.default_retainage_percent) || 0)),
    surcharge_mode: cleanText(paymentSettings.surcharge_mode) === "card_only" || !cleanText(paymentSettings.surcharge_mode)
      ? "card_only"
      : cleanText(paymentSettings.surcharge_mode)
  };
}

function dueDateFromTerms(issueDate: string, dueDays: number) {
  const base = Date.parse(`${issueDate}T00:00:00.000Z`);
  if (!Number.isFinite(base)) return issueDate;
  return new Date(base + Math.max(0, Math.round(dueDays)) * 86_400_000).toISOString().slice(0, 10);
}

export async function invoicePaymentSettingsForProject(orgId: string, projectId: string) {
  const projectDocument = await readDocument(orgId, "projects", projectId).catch(() => null);
  const project = asObject(asObject(projectDocument).data);
  return getInvoicePaymentSettings(orgId, cleanText(project.branch_id || "default") || "default");
}

function customerFromProject(project: JsonObject) {
  const contacts = asArray(project.contacts).map(asObject);
  const customer = asObject(project.customer);
  const primary = contacts.find((contact) => contact.primary === true || cleanText(contact.role).toLowerCase() === "primary") || contacts[0] || {};
  const id = cleanText(primary.id || primary.contact_id || customer.id || customer.contact_id || project.contact_id || project.primary_contact_id);
  return {
    ...(id ? { id, contact_id: id } : {}),
    name: cleanText(primary.name || customer.name || project.customer_name || project.primary_contact_name) || "Customer",
    email: cleanText(primary.email || customer.email || project.customer_email || project.primary_contact_email).toLowerCase(),
    phone: cleanText(primary.phone || customer.phone || project.customer_phone || project.primary_contact_phone),
    address: cleanText(primary.address || customer.address || project.customer_address || project.primary_contact_address || project.address)
  };
}

function invoiceNumber(id: string, issueDate: string) {
  const date = issueDate.replace(/-/g, "").slice(2) || new Date().toISOString().slice(2, 10).replace(/-/g, "");
  const suffix = id.replace(/^invoice_/, "").slice(-5).toUpperCase();
  return `INV-${date}-${suffix}`;
}

function obligationOpenCents(obligation: JsonObject) {
  return Math.max(0, Math.round(Number(obligation.amount_cents || 0)) - Math.round(Number(obligation.allocated_cents || 0)));
}

/** The amount owed for an invoice's custom items and tax (ensureInvoiceReceivable). */
function invoiceChargesObligationId(invoiceId: string) {
  return `payment_obligation_${invoiceId.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").slice(0, 150)}`;
}

async function invoiceObligations(orgId: string, invoice: JsonObject) {
  const ids = new Set(asArray(invoice.obligation_ids).map(cleanText).filter(Boolean));
  if (!ids.size) return [];
  return (await listProjectObligations(orgId, cleanText(invoice.project_id), { skipFlag: true }))
    .filter((obligation) => ids.has(cleanText(obligation.id)));
}

function liveInvoiceViewFrom(invoice: JsonObject, obligations: JsonObject[]): JsonObject {
  const applied = obligations.reduce((sum, item) => sum + Math.max(0, Math.round(Number(item.allocated_cents || 0))), 0);
  // Paid before this invoice was made: its lines bill only what was still open.
  const paidBefore = asArray(invoice.line_items).reduce((sum, line) => sum + Math.max(0, Math.round(Number(asObject(line).paid_before_cents || 0))), 0);
  const settledCents = Math.max(0, applied - paidBefore);
  const creditedCents = Math.min(settledCents, obligations.reduce((sum, item) => sum + obligationCreditedCents(item), 0));
  const voided = cleanText(invoice.status) === "void";
  const actualStatus = deriveInvoiceStatus(invoice, obligations);
  return {
    ...invoice,
    status: actualStatus,
    render_paid_in_full: typeof invoice.render_paid_in_full === "boolean"
      ? invoice.render_paid_in_full
      : actualStatus === "paid",
    amount_paid_cents: settledCents - creditedCents,
    credited_cents: creditedCents,
    due_cents: invoiceDueCents(invoice),
    balance_due_cents: voided ? 0 : Math.max(0, invoiceDueCents(invoice) - settledCents),
    obligations: obligations.map((item) => ({
      id: cleanText(item.id),
      label: cleanText(item.label),
      source: asObject(item.source),
      amount_cents: Math.round(Number(item.amount_cents || 0)),
      allocated_cents: Math.round(Number(item.allocated_cents || 0)),
      credited_cents: obligationCreditedCents(item),
      due_at: cleanText(item.due_at),
      status: deriveObligationStatus(item)
    }))
  };
}

async function liveInvoiceView(orgId: string, invoice: JsonObject): Promise<JsonObject> {
  return liveInvoiceViewFrom(invoice, await invoiceObligations(orgId, invoice));
}

export async function listProjectInvoices(orgId: string, projectId: string) {
  const documents = await listDocuments(orgId, PAYMENT_INVOICE_COLLECTION);
  const invoices = documents.map(documentView).filter((invoice) => cleanText(invoice.project_id) === projectId);
  return Promise.all(invoices.map((invoice) => liveInvoiceView(orgId, invoice)));
}

export async function readInvoice(orgId: string, invoiceId: string): Promise<JsonObject> {
  const document = await readDocument(orgId, PAYMENT_INVOICE_COLLECTION, invoiceId).catch(() => null);
  if (!document) throw notFound("invoice_not_found", "Invoice was not found.");
  return liveInvoiceView(orgId, documentView(document));
}

function obligationViewsById(obligationDocuments: unknown[]) {
  const byId = new Map<string, JsonObject>();
  for (const doc of obligationDocuments) {
    const view = documentView(doc);
    const id = cleanText(view.id);
    if (id) byId.set(id, view);
  }
  return byId;
}

function daysPastDue(invoice: JsonObject, today: string) {
  const due = Date.parse(`${cleanText(invoice.due_date) || today}T00:00:00.000Z`);
  const now = Date.parse(`${today}T00:00:00.000Z`);
  if (!Number.isFinite(due) || !Number.isFinite(now)) return 0;
  return Math.floor((now - due) / 86_400_000);
}

function agingBucketKey(days: number) {
  if (days <= 0) return "current";
  if (days <= 30) return "days_1_30";
  if (days <= 60) return "days_31_60";
  if (days <= 90) return "days_61_90";
  return "days_over_90";
}

function organizationInvoiceSummary(invoices: JsonObject[], today: string) {
  const summary = {
    invoice_count: invoices.length,
    outstanding_cents: 0,
    outstanding_count: 0,
    overdue_cents: 0,
    overdue_count: 0,
    draft_cents: 0,
    draft_count: 0,
    paid_cents: 0,
    paid_count: 0,
    production_hold_count: 0,
    production_hold_cents: 0,
    aging: {
      current: { count: 0, cents: 0 },
      days_1_30: { count: 0, cents: 0 },
      days_31_60: { count: 0, cents: 0 },
      days_61_90: { count: 0, cents: 0 },
      days_over_90: { count: 0, cents: 0 }
    }
  };
  for (const invoice of invoices) {
    const status = cleanText(invoice.status);
    const balance = Math.max(0, Math.round(Number(invoice.balance_due_cents || 0)));
    if (status === "void") continue;
    if (asObject(invoice.production_hold).enabled === true && balance > 0) {
      summary.production_hold_count += 1;
      summary.production_hold_cents += balance;
    }
    if (status === "paid") {
      summary.paid_count += 1;
      summary.paid_cents += Math.max(0, invoiceDueCents(invoice) - Math.round(Number(invoice.credited_cents || 0)));
      continue;
    }
    if (status === "draft") {
      summary.draft_count += 1;
      summary.draft_cents += balance;
      continue;
    }
    summary.outstanding_count += 1;
    summary.outstanding_cents += balance;
    const days = daysPastDue(invoice, today);
    if (status === "overdue") {
      summary.overdue_count += 1;
      summary.overdue_cents += balance;
    }
    const bucket = summary.aging[agingBucketKey(days)];
    bucket.count += 1;
    bucket.cents += balance;
  }
  return summary;
}

export async function listOrganizationInvoices(orgId: string, filters: JsonObject = {}) {
  const [invoiceDocuments, obligationDocuments] = await Promise.all([
    listDocuments(orgId, PAYMENT_INVOICE_COLLECTION),
    listDocuments(orgId, PAYMENT_OBLIGATION_COLLECTION)
  ]);
  const obligationById = obligationViewsById(obligationDocuments);
  const projectFilter = cleanText(filters.project_id);
  // Batch invoicing (docs/architecture/batch-invoicing.md): find invoices again by their batch, who made them and when.
  // created_from / created_to are dates or times, inclusive; a date-only created_to covers the whole day (UTC).
  const batchFilter = cleanText(filters.batch_id);
  const createdByFilter = cleanText(filters.created_by);
  const createdFrom = cleanText(filters.created_from);
  const createdToValue = cleanText(filters.created_to);
  const createdTo = /^\d{4}-\d{2}-\d{2}$/.test(createdToValue) ? `${createdToValue}T23:59:59.999Z` : createdToValue;
  const statusFilter = new Set(cleanText(filters.status).split(",").map((value) => value.trim()).filter(Boolean));
  const invoices = invoiceDocuments.map(documentView)
    .filter((invoice) => !projectFilter || cleanText(invoice.project_id) === projectFilter)
    .filter((invoice) => !batchFilter || cleanText(asObject(invoice.batch).id) === batchFilter)
    .filter((invoice) => !createdByFilter || cleanText(invoice.created_by_user_id) === createdByFilter)
    .filter((invoice) => !createdFrom || cleanText(invoice.created_at) >= createdFrom)
    .filter((invoice) => !createdTo || cleanText(invoice.created_at) <= createdTo)
    .map((invoice) => {
      const linked = asArray(invoice.obligation_ids).map(cleanText)
        .map((id) => obligationById.get(id))
        .filter((item): item is JsonObject => !!item);
      return liveInvoiceViewFrom(invoice, linked);
    })
    .sort((a, b) => (cleanText(b.issue_date) || cleanText(b.created_at)).localeCompare(cleanText(a.issue_date) || cleanText(a.created_at))
      || cleanText(b.created_at).localeCompare(cleanText(a.created_at)));
  const summary = organizationInvoiceSummary(invoices, await organizationToday(orgId));
  const filtered = statusFilter.size
    ? invoices.filter((invoice) => statusFilter.has(cleanText(invoice.status)))
    : invoices;
  return { invoices: filtered, summary };
}

const OPEN_OBLIGATION_STATUSES = new Set(["scheduled", "due", "overdue", "partially_paid"]);

export async function listUninvoicedObligations(orgId: string) {
  const [invoiceDocuments, obligationDocuments, projectDocuments] = await Promise.all([
    listDocuments(orgId, PAYMENT_INVOICE_COLLECTION),
    listDocuments(orgId, PAYMENT_OBLIGATION_COLLECTION),
    listDocuments(orgId, "projects")
  ]);
  const invoicedObligationIds = new Set<string>();
  for (const doc of invoiceDocuments) {
    const invoice = documentView(doc);
    if (cleanText(invoice.status) === "void") continue;
    for (const id of asArray(invoice.obligation_ids).map(cleanText)) {
      if (id) invoicedObligationIds.add(id);
    }
  }
  const projectById = new Map(projectDocuments.map((doc) => {
    const view = documentView(doc);
    return [cleanText(view.id), view] as const;
  }));
  const groups = new Map<string, JsonObject>();
  for (const doc of obligationDocuments) {
    const obligation = documentView(doc);
    const id = cleanText(obligation.id);
    const projectId = cleanText(obligation.project_id);
    if (!id || !projectId || invoicedObligationIds.has(id)) continue;
    if (!["proposal", "document"].includes(cleanText(asObject(obligation.source).type)) || isRetainage(obligation)) continue;
    const status = deriveObligationStatus(obligation);
    if (!OPEN_OBLIGATION_STATUSES.has(status)) continue;
    const openCents = obligationOpenCents(obligation);
    if (openCents <= 0) continue;
    const project = projectById.get(projectId) || {};
    const group = groups.get(projectId) || {
      project_id: projectId,
      project_title: cleanText(project.title) || "Project",
      project_address: cleanText(project.address),
      branch_id: cleanText(project.branch_id) || "default",
      stage: cleanText(project.stage_label || project.stage),
      customer: customerFromProject(asObject(project)),
      obligations: [] as JsonObject[],
      uninvoiced_cents: 0,
      ready_cents: 0
    };
    (group.obligations as JsonObject[]).push({
      id,
      label: cleanText(obligation.label),
      schedule_id: cleanText(obligation.schedule_id),
      source: asObject(obligation.source),
      payment_kind: cleanText(obligation.payment_kind),
      due_rule: cleanText(obligation.due_rule),
      due_at: cleanText(obligation.due_at),
      amount_cents: Math.max(0, Math.round(Number(obligation.amount_cents || 0))),
      allocated_cents: Math.max(0, Math.round(Number(obligation.allocated_cents || 0))),
      open_cents: openCents,
      status
    });
    group.uninvoiced_cents = Number(group.uninvoiced_cents || 0) + openCents;
    if (["due", "overdue", "partially_paid"].includes(status)) {
      group.ready_cents = Number(group.ready_cents || 0) + openCents;
    }
    groups.set(projectId, group);
  }
  const sortKey = (obligation: JsonObject) => cleanText(obligation.due_at) || "9999-12-31";
  const projects: JsonObject[] = Array.from(groups.values()).map((group) => ({
    ...group,
    obligations: asArray(group.obligations).map(asObject).sort((a, b) => sortKey(a).localeCompare(sortKey(b)))
  }));
  projects.sort((a, b) => {
    const readyDelta = Number(b.ready_cents || 0) - Number(a.ready_cents || 0);
    if (readyDelta) return readyDelta;
    return sortKey(asObject(asArray(a.obligations)[0])).localeCompare(sortKey(asObject(asArray(b.obligations)[0])));
  });
  return projects;
}

export async function quickInvoiceCandidates(orgId: string, projectId: string) {
  const projects = await listUninvoicedObligations(orgId);
  const group = projects.find((item) => cleanText(item.project_id) === projectId);
  return asArray(group?.obligations).map(asObject);
}

/**
 * `options.id` fixes the invoice's id (batch invoicing, docs/architecture/batch-invoicing.md): the write is then
 * create-only, so a second create under the same id fails with `document_exists` instead of billing twice.
 * `options.batch` is kept on the invoice so its batch can be found again.
 * `options.draft` is the draft this replaces (corrections.ts): it keeps its id, number, batch and who made it.
 * `options.preview` answers the invoice this would make and writes nothing (previewInvoice).
 */
export async function createInvoice(orgId: string, projectId: string, input: JsonObject, ctx: PlatformAuthContext, options: { id?: string; batch?: JsonObject; draft?: JsonObject; preview?: boolean } = {}): Promise<JsonObject> {
  const projectDocument = await readDocument(orgId, "projects", projectId).catch(() => null);
  if (!projectDocument) throw notFound("project_not_found", "Project was not found.");
  const project = asObject(asObject(projectDocument).data);
  const inputLines = asArray(input.line_items).map(asObject);
  const requested = new Set([
    ...asArray(input.obligation_ids).map(cleanText),
    ...inputLines.map((line) => cleanText(line.obligation_id))
  ].filter(Boolean));
  const obligations = (await listProjectObligations(orgId, projectId, { skipFlag: true }))
    .filter((obligation) => requested.has(cleanText(obligation.id)));
  if (requested.size && obligations.length !== requested.size) throw badRequest("invoice_obligations_invalid", "One or more selected payments are not available for this project.");
  if (!requested.size && !inputLines.length) throw badRequest("invoice_line_items_required", "Add at least one payment or custom invoice item.");
  if (obligations.some((obligation) => deriveObligationStatus(obligation) === "void")) {
    throw badRequest("invoice_obligation_void", "Void payments cannot be invoiced.");
  }
  // Held-back money was billed on an issued invoice already, whatever that invoice was for.
  if (obligations.some((obligation) => !isRetainage(obligation) && !["proposal", "document"].includes(cleanText(asObject(obligation.source).type)))) {
    throw badRequest("invoice_portal_source_required", "Customer invoices must use a payment from a signed agreement schedule.");
  }
  const fallbackSnapshot = obligations.length ? {} : (await listDocuments(orgId, "proposal_snapshots"))
    .map(documentView)
    .filter((snapshot) => cleanText(snapshot.project_id) === projectId)
    .filter((snapshot) => cleanText(snapshot.status) === "signed" || cleanText(asObject(snapshot.delivery).state) === "signed")
    .sort((a, b) => cleanText(b.updated_at || b.created_at).localeCompare(cleanText(a.updated_at || a.created_at)))[0] || {};
  const now = nowIso(), timeZone = await resolveOrganizationTimezone(orgId, "default");
  const issueDate = dayIn(input.issue_date, timeZone) || dayIn(now, timeZone);
  const requestedDueDate = dayIn(input.due_date, timeZone);
  const draft = options.draft;
  const id = cleanText(draft?.id || options.id) || generatedId();
  const customer = customerFromProject(project);
  const obligationById = new Map(obligations.map((obligation) => [cleanText(obligation.id), obligation]));
  const paymentLine = (obligation: JsonObject) => {
    const openCents = obligationOpenCents(obligation);
    return {
      type: "payment",
      obligation_id: cleanText(obligation.id),
      description: cleanText(obligation.label || "Project payment"),
      amount_cents: openCents > 0 ? openCents : Math.max(0, Math.round(Number(obligation.amount_cents || 0))),
      ...(openCents > 0 && Number(obligation.allocated_cents || 0) > 0 ? { paid_before_cents: Math.round(Number(obligation.allocated_cents)) } : {}),
      currency: cleanText(obligation.currency || "USD") || "USD"
    };
  };
  const lineItems = inputLines.length ? inputLines.map((line) => {
    const obligationId = cleanText(line.obligation_id);
    if (obligationId) {
      const obligation = obligationById.get(obligationId);
      if (!obligation) throw badRequest("invoice_obligations_invalid", "One or more selected payments are not available for this project.");
      return paymentLine(obligation);
    }
    const amountCents = Math.max(0, Math.round(Number(line.amount_cents || 0)));
    if (amountCents <= 0) throw badRequest("invoice_line_item_amount_invalid", "Custom invoice item amounts must be greater than zero.");
    return {
      type: "manual",
      description: cleanText(line.description || "Custom invoice item") || "Custom invoice item",
      amount_cents: amountCents,
      currency: "USD"
    };
  }) : obligations.map(paymentLine);
  const subtotalCents = lineItems.reduce((sum, item) => sum + item.amount_cents, 0);
  if (subtotalCents <= 0) throw badRequest("invoice_zero_balance", "Invoice total must be greater than zero.");
  const branchId = cleanText(obligations[0]?.branch_id || project.branch_id || ctx.branchId || "default") || "default";
  const paymentSettings = await getInvoicePaymentSettings(orgId, branchId);
  const dueDate = requestedDueDate || dueDateFromTerms(issueDate, Number(paymentSettings.default_due_days || 0));
  const requestedTaxPercent = Number(input.tax_percent);
  const taxPercent = paymentSettings.sales_tax_enabled
    ? Math.min(100, Math.max(0, Number.isFinite(requestedTaxPercent) ? requestedTaxPercent : Number(paymentSettings.default_sales_tax_percent || 0)))
    : 0;
  const taxEnabled = paymentSettings.sales_tax_enabled && input.tax_enabled === true;
  const manualSubtotalCents = lineItems.filter((line) => line.type === "manual").reduce((sum, line) => sum + line.amount_cents, 0);
  const taxBase = cleanText(input.tax_base) === "charges" ? "charges" : "all";
  const taxCents = taxEnabled ? Math.round((taxBase === "charges" ? manualSubtotalCents : subtotalCents) * taxPercent / 100) : 0;
  const totalCents = subtotalCents + taxCents;
  // Held back until the job is accepted (retainage.ts); never on the tax, nor on a payment already paid or itself held back.
  const requestedRetainage = Number(input.retainage_percent);
  const retainagePercent = Number.isFinite(requestedRetainage) && input.retainage_percent !== null ? Math.min(99, Math.max(0, requestedRetainage)) : projectRetainagePercent(project, await companyRetainagePercent(orgId, branchId, cleanText(project.created_at || asObject(projectDocument).created_at)));
  const holdable = lineItems.filter((line) => line.type === "manual" || (() => {
    const obligation = asObject(obligationById.get(cleanText(asObject(line).obligation_id)));
    return !isRetainage(obligation) && obligationOpenCents(obligation) > 0;
  })());
  const held = new Map(retainedByLine(holdable, retainagePercent).map((amount, index) => [holdable[index], amount] as const));
  const retainedCents = [...held.values()].reduce((sum, amount) => sum + amount, 0);
  const supplementalReceivableCents = manualSubtotalCents + taxCents;
  const proposalSource = obligations.length
    ? asObject(obligations[0]?.source)
    : { id: cleanText(fallbackSnapshot.proposal_id), snapshot_id: cleanText(fallbackSnapshot.id) };
  const data = {
    schema_version: PAYMENT_INVOICE_SCHEMA_VERSION,
    id,
    invoice_number: cleanText(draft?.invoice_number) || await (options.preview ? peekInvoiceNumber : takeInvoiceNumber)(orgId, branchId) || invoiceNumber(id, issueDate),
    organization_id: orgId,
    branch_id: branchId,
    project_id: projectId,
    project_ref: { id: projectId, title: cleanText(project.title), address: cleanText(project.address) },
    proposal_ref: {
      id: cleanText(proposalSource.id),
      snapshot_id: cleanText(proposalSource.snapshot_id),
      title: cleanText(asObject(obligations[0]?.schedule_ref).title || obligations[0]?.schedule_title || fallbackSnapshot.title || project.title || "Project proposal")
    },
    customer,
    obligation_ids: Array.from(requested),
    line_items: lineItems.map((line) => held.get(line) ? { ...line, retained_cents: held.get(line) } : line),
    subtotal_cents: subtotalCents,
    tax_enabled: taxEnabled,
    tax_percent: taxEnabled ? taxPercent : 0,
    tax_cents: taxCents,
    ...(taxBase === "charges" ? { tax_base: taxBase } : {}),
    total_cents: totalCents,
    ...(retainedCents > 0 ? { retainage_percent: retainagePercent, retained_cents: retainedCents } : {}),
    supplemental_receivable_cents: supplementalReceivableCents,
    currency: "USD",
    issue_date: issueDate,
    due_date: dueDate,
    due_date_from_terms: !requestedDueDate,
    status: "draft",
    render_paid_in_full: typeof input.render_paid_in_full === "boolean"
      ? input.render_paid_in_full
      : obligations.length > 0 && supplementalReceivableCents === 0 && obligations.every((obligation) => deriveObligationStatus(obligation) === "paid"),
    notes: input.notes === undefined ? paymentSettings.note : cleanText(input.notes),
    email_deliveries: [],
    ...(options.batch ? { batch: options.batch } : {}),
    ...(draft?.batch ? { batch: draft.batch } : {}),
    ...(draft?.production_hold ? { production_hold: draft.production_hold } : {}),
    created_by_user_id: cleanText(draft?.created_by_user_id) || ctx.userId,
    updated_by_user_id: ctx.userId,
    created_at: cleanText(draft?.created_at) || now,
    updated_at: now
  };
  if (options.preview) return liveInvoiceView(orgId, data);
  const document = await upsertDocument(orgId, PAYMENT_INVOICE_COLLECTION, {
    id,
    ...(draft ? { expected_revision: Number(draft.revision) } : {}),
    data,
    metadata: { kind: "payment_invoice", project_id: projectId, status: "draft", invoice_number: data.invoice_number }
  }, { replace: true, ...(options.id ? { createOnly: true } : {}) });
  await recordPaymentEvent(orgId, draft ? "invoice.updated" : "invoice.created", { project_id: projectId, invoice_id: id, amount_cents: totalCents }, ctx);
  if (draft) return liveInvoiceView(orgId, documentView(document));
  await emitWorkEvent({
    organization_id: orgId,
    branch_id: branchId,
    project_id: projectId,
    type: "invoice.created",
    idempotency_key: `invoice.created:${id}`,
    payload: {
      invoice_id: id,
      invoice_number: data.invoice_number,
      total_cents: totalCents,
      status: "draft"
    },
    context: { actor_user_id: ctx.userId }
  });
  return liveInvoiceView(orgId, documentView(document));
}

/** One request makes one invoice: the id comes from it, so the number a preview showed is the one the invoice gets. */
const requestedInvoiceId = (orgId: string, requestId: unknown) => cleanText(requestId) ? `invoice_${createHash("sha256").update(`${orgId}:${cleanText(requestId)}`).digest("hex").slice(0, 20)}` : "";

/** Makes an invoice from a form that may be sent twice: the same `request_id` answers the invoice it made. */
export async function createInvoiceOnce(orgId: string, projectId: string, input: JsonObject, ctx: PlatformAuthContext) {
  const { request_id: requestId, ...fields } = input, id = requestedInvoiceId(orgId, requestId);
  const made = async () => { const found = id ? await readInvoice(orgId, id).catch(() => null) : null; return found && cleanText(found.project_id) === projectId ? found : null; };
  const before = await made();
  if (before) return before;
  try { return await createInvoice(orgId, projectId, fields, ctx, id ? { id } : {}); }
  catch (error) { const now = await made(); if (now) return now; throw error; }
}

/** The invoice `input` would make, and its document as the customer gets it. Nothing is saved and no number is taken. */
export async function previewInvoice(orgId: string, projectId: string, input: JsonObject, ctx: PlatformAuthContext) {
  const { request_id: requestId, invoice_id: invoiceId, ...fields } = input;
  const draft = cleanText(invoiceId) ? documentView(await readDocument(orgId, PAYMENT_INVOICE_COLLECTION, cleanText(invoiceId))) : undefined;
  if (draft && cleanText(draft.project_id) !== projectId) throw notFound("invoice_not_found", "Invoice was not found.");
  const invoice = await createInvoice(orgId, projectId, fields, ctx, { preview: true, ...(draft ? { draft } : { id: requestedInvoiceId(orgId, requestId) }) });
  const { resolveInvoiceDraft } = await import("../documents/invoice-draft.js");
  const company = cleanText(asObject(await readOrganization(orgId).catch(() => ({}))).name) || "Company";
  return { invoice, wording: invoiceEmailWords(invoice, company), resolved: (await resolveInvoiceDraft(orgId, projectId, { params: invoiceArtifactInput(orgId, invoice).params })).resolved };
}

/** When an invoice being issued is due: the date it was given, else its terms counted from today, not from the day it was drafted. */
async function dueDateWhenIssued(orgId: string, invoice: JsonObject, today: string) {
  const own = cleanText(invoice.due_date);
  if (own && cleanText(invoice.portal_published_at)) return own;
  const dueDays = Number((await getInvoicePaymentSettings(orgId, cleanText(invoice.branch_id) || "default")).default_due_days || 0);
  // Drafts from before this was kept: the date their terms gave them is not one somebody chose.
  const fromTerms = typeof invoice.due_date_from_terms === "boolean" ? invoice.due_date_from_terms : own === dueDateFromTerms(cleanText(invoice.issue_date), dueDays);
  return own && !fromTerms ? own : dueDateFromTerms(today, dueDays);
}

/** What an invoice adds to the schedule, as the customer's list of payments names it. */
const supplementalLabel = (total: number, tax: number) => !tax ? "Added items" : tax >= total ? "Sales tax" : "Added items and tax";

export async function markInvoiceDue(orgId: string, invoiceId: string, input: JsonObject, ctx: PlatformAuthContext): Promise<JsonObject> {
  const invoice = await readInvoice(orgId, invoiceId);
  if (cleanText(invoice.status) === "paid") throw badRequest("invoice_already_paid", "Paid invoices cannot be marked due.");
  if (cleanText(invoice.status) === "void") throw badRequest("invoice_void", "This invoice is void.");
  // The day people see on the invoice is the day its amounts are due: both are this one, in the organization's time zone.
  const timeZone = await resolveOrganizationTimezone(orgId, "default"), today = dayIn(nowIso(), timeZone);
  const dueDate = dayIn(input.due_at, timeZone) || await dueDateWhenIssued(orgId, invoice, today);
  const dueAt = dueDate === today ? nowIso() : dueDate;
  const obligationIds = new Set(asArray(invoice.obligation_ids).map(cleanText).filter(Boolean));
  const supplementalReceivableCents = Math.max(0, Math.round(Number(invoice.supplemental_receivable_cents || 0)));
  if (supplementalReceivableCents > 0) {
    const receivable = await ensureInvoiceReceivable(orgId, {
      invoice_id: invoiceId,
      invoice_number: cleanText(invoice.invoice_number),
      project_id: cleanText(invoice.project_id),
      branch_id: cleanText(invoice.branch_id),
      contact_ref: asObject(invoice.customer),
      source: { type: "proposal", id: cleanText(asObject(invoice.proposal_ref).id), snapshot_id: cleanText(asObject(invoice.proposal_ref).snapshot_id) },
      label: supplementalLabel(supplementalReceivableCents, Math.max(0, Math.round(Number(invoice.tax_cents || 0)))),
      amount_cents: supplementalReceivableCents,
      due_at: dueAt
    }, ctx);
    obligationIds.add(cleanText(asObject(receivable.obligation).id));
  }
  const retainedCents = await holdRetainage(orgId, invoice, invoiceChargesObligationId(invoiceId), ctx);
  const currentObligationStatus = new Map((await invoiceObligations(orgId, { ...invoice, obligation_ids: Array.from(obligationIds) })).map((obligation) => [cleanText(obligation.id), deriveObligationStatus(obligation)]));
  for (const obligationId of obligationIds) {
    if (["paid", "void"].includes(currentObligationStatus.get(obligationId) || "")) continue;
    await markPaymentObligationDue(orgId, obligationId, dueAt, invoiceId, ctx);
  }
  const now = nowIso();
  const document = await upsertDocument(orgId, PAYMENT_INVOICE_COLLECTION, {
    id: invoiceId,
    data: {
      ...invoice,
      obligation_ids: Array.from(obligationIds),
      ...(invoice.retained_cents ? { retained_cents: retainedCents } : {}),
      status: "due",
      due_date: dueDate,
      portal_published_at: now,
      updated_by_user_id: ctx.userId,
      updated_at: now
    },
    metadata: { kind: "payment_invoice", project_id: cleanText(invoice.project_id), status: "due", invoice_number: cleanText(invoice.invoice_number) }
  }, { replace: true });
  await recordPaymentEvent(orgId, "invoice.marked_due", { project_id: cleanText(invoice.project_id), invoice_id: invoiceId, due_at: dueAt }, ctx);
  const liveView = await liveInvoiceView(orgId, documentView(document));
  await publishInvoiceToPortal(orgId, liveView).catch(() => null);
  return liveView;
}

export async function voidInvoice(orgId: string, invoiceId: string, input: JsonObject, ctx: PlatformAuthContext): Promise<JsonObject> {
  const invoice = await readInvoice(orgId, invoiceId);
  const status = cleanText(invoice.status);
  if (status === "paid") throw badRequest("invoice_already_paid", "Paid invoices cannot be voided.");
  if (status === "void") return invoice;
  await assertRetainageNotReleased(orgId, invoiceId);
  await releaseInvoiceCredits(orgId, invoiceId, ctx);
  await undoRetainage(orgId, invoice, ctx);
  // The supplemental receivable (custom line items + tax) exists only for this
  // invoice, so it is voided with it — unless money has already been allocated.
  const stableId = invoiceId.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").slice(0, 150);
  const supplementalObligationId = invoiceChargesObligationId(invoiceId);
  const supplementalDoc = await readDocument(orgId, PAYMENT_OBLIGATION_COLLECTION, supplementalObligationId).catch(() => null);
  if (supplementalDoc) {
    const supplemental = documentView(supplementalDoc);
    if (Math.round(Number(supplemental.allocated_cents || 0)) <= 0 && deriveObligationStatus(supplemental) !== "void") {
      await saveObligation(orgId, { ...supplemental, status: "void", updated_by_user_id: ctx.userId });
      const scheduleDoc = await readDocument(orgId, PAYMENT_SCHEDULE_COLLECTION, `payment_schedule_${stableId}`).catch(() => null);
      if (scheduleDoc) {
        const schedule = documentView(scheduleDoc);
        await upsertDocument(orgId, PAYMENT_SCHEDULE_COLLECTION, {
          id: cleanText(schedule.id),
          data: { ...schedule, status: "void", updated_at: nowIso() },
          metadata: { kind: "payment_schedule", project_id: cleanText(schedule.project_id), invoice_id: invoiceId, source_key: `invoice:${invoiceId}` }
        }, { replace: true });
      }
    }
  }
  // What it billed is due when it was before the invoice asked for it.
  for (const obligationId of asArray(invoice.obligation_ids).map(cleanText).filter((id) => id && id !== supplementalObligationId)) {
    const obligation = await readDocument(orgId, PAYMENT_OBLIGATION_COLLECTION, obligationId).then(documentView, () => null), { before_invoice, invoice_id: _invoice, ...metadata } = asObject(obligation?.metadata);
    if (!obligation || !before_invoice || ["paid", "void"].includes(deriveObligationStatus(obligation))) continue;
    await saveObligation(orgId, { ...obligation, due_at: cleanText(asObject(before_invoice).due_at), due_rule: cleanText(asObject(before_invoice).due_rule), metadata, updated_by_user_id: ctx.userId });
  }
  const now = nowIso();
  const document = await upsertDocument(orgId, PAYMENT_INVOICE_COLLECTION, {
    id: invoiceId,
    data: {
      ...invoice,
      status: "void",
      voided_at: now,
      void_reason: cleanText(input.reason),
      updated_by_user_id: ctx.userId,
      updated_at: now
    },
    metadata: { kind: "payment_invoice", project_id: cleanText(invoice.project_id), status: "void", invoice_number: cleanText(invoice.invoice_number) }
  }, { replace: true });
  await voidDocumentInstance(orgId, `doc_invoice_${cleanText(invoice.id || invoice.invoice_number)}`, ctx, {
    reason: cleanText(input.reason)
  }).catch(() => null);
  await recordPaymentEvent(orgId, "invoice.voided", { project_id: cleanText(invoice.project_id), invoice_id: invoiceId, reason: cleanText(input.reason) }, ctx);
  await emitWorkEvent({
    organization_id: orgId,
    branch_id: cleanText(invoice.branch_id || "default") || "default",
    project_id: cleanText(invoice.project_id),
    type: "invoice.voided",
    idempotency_key: `invoice.voided:${invoiceId}`,
    payload: { invoice_id: invoiceId, invoice_number: cleanText(invoice.invoice_number), reason: cleanText(input.reason) },
    context: { actor_user_id: ctx.userId }
  });
  return liveInvoiceView(orgId, documentView(document));
}

export async function setInvoiceProductionHold(orgId: string, invoiceId: string, input: JsonObject, ctx: PlatformAuthContext): Promise<JsonObject> {
  const invoice = await readInvoice(orgId, invoiceId);
  if (cleanText(invoice.status) === "void") throw badRequest("invoice_voided", "Void invoices cannot hold production.");
  const enabled = input.enabled === true;
  const now = nowIso();
  const document = await upsertDocument(orgId, PAYMENT_INVOICE_COLLECTION, {
    id: invoiceId,
    data: {
      ...invoice,
      production_hold: enabled
        ? { enabled: true, note: cleanText(input.note), set_by_user_id: ctx.userId, set_at: now }
        : { enabled: false },
      updated_by_user_id: ctx.userId,
      updated_at: now
    },
    metadata: { kind: "payment_invoice", project_id: cleanText(invoice.project_id), status: cleanText(invoice.status), invoice_number: cleanText(invoice.invoice_number) }
  }, { replace: true });
  await recordPaymentEvent(orgId, enabled ? "invoice.production_hold_set" : "invoice.production_hold_cleared", {
    project_id: cleanText(invoice.project_id), invoice_id: invoiceId, note: cleanText(input.note)
  }, ctx);
  await emitWorkEvent({
    organization_id: orgId,
    branch_id: cleanText(invoice.branch_id || "default") || "default",
    project_id: cleanText(invoice.project_id),
    type: "invoice.production_hold_changed",
    idempotency_key: `invoice.production_hold:${invoiceId}:${now}`,
    payload: { invoice_id: invoiceId, invoice_number: cleanText(invoice.invoice_number), enabled, note: cleanText(input.note) },
    context: { actor_user_id: ctx.userId }
  });
  return liveInvoiceView(orgId, documentView(document));
}

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function money(value: unknown) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Math.round(Number(value || 0)) / 100);
}

function safeHex(value: unknown, fallback: string) {
  const text = cleanText(value);
  return /^#[0-9a-f]{6}$/i.test(text) ? text : fallback;
}

function hexRgbCss(hex: string) {
  const value = /^#[0-9a-f]{6}$/i.test(hex) ? hex : "#d93025";
  return [parseInt(value.slice(1, 3), 16), parseInt(value.slice(3, 5), 16), parseInt(value.slice(5, 7), 16)].join(",");
}

function mediaIdFromValue(value: unknown) {
  const source = asObject(value);
  return cleanText(source.media_id || source.mediaId || source.logo_media_id || source.logoMediaId);
}

function imageUrlFromValue(value: unknown): string {
  if (typeof value === "string") return cleanText(value);
  const source = asObject(value);
  return cleanText(source.src || source.url || source.original || source.file_url || source.fileUrl || source.logo_url || source.logoUrl || source.logo);
}

async function embeddedImageDataUri(contentTypeValue: unknown, bytesValue: Buffer) {
  const contentType = cleanText(contentTypeValue).split(";")[0]?.toLowerCase() || "application/octet-stream";
  if (!contentType.startsWith("image/") && !bytesValue.subarray(0, 256).toString("utf8").includes("<svg")) return "";
  const { default: sharp } = await import("sharp");
  const bytes = await sharp(bytesValue, { density: 192, animated: false })
    .flatten({ background: "#ffffff" })
    .png()
    .toBuffer();
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

async function imageDataUri(orgId: string, candidates: unknown[]) {
  for (const candidate of candidates) {
    const mediaId = mediaIdFromValue(candidate);
    if (mediaId) {
      try {
        const file = await readMediaFile(orgId, mediaId, "original");
        const embedded = await embeddedImageDataUri(file.contentType, file.bytes);
        if (embedded) return embedded;
      } catch {
        // Continue through the frozen proposal and organization fallbacks.
      }
    }
    const url = imageUrlFromValue(candidate);
    if (!url) continue;
    if (/^data:image\//i.test(url)) {
      try {
        const match = url.match(/^data:([^;,]+)(;base64)?,(.*)$/is);
        if (match) {
          const contentType = match[1] || "";
          const payload = match[3] || "";
          const bytes = match[2] ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload), "utf8");
          const embedded = await embeddedImageDataUri(contentType, bytes);
          if (embedded) return embedded;
        }
      } catch {
        // Continue through other logo candidates.
      }
    }
    const mediaMatch = url.match(/\/media\/([^/?]+)\//i);
    if (mediaMatch?.[1]) {
      try {
        const file = await readMediaFile(orgId, decodeURIComponent(mediaMatch[1]), "original");
        const embedded = await embeddedImageDataUri(file.contentType, file.bytes);
        if (embedded) return embedded;
      } catch {
        // Continue to the remote URL fallback.
      }
    }
    if (/^https?:\/\//i.test(url)) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
        const contentType = cleanText(response.headers.get("content-type")).split(";")[0] || "";
        if (response.ok && contentType.startsWith("image/")) {
          const bytes = Buffer.from(await response.arrayBuffer());
          if (bytes.length <= 8 * 1024 * 1024) {
            const embedded = await embeddedImageDataUri(contentType, bytes);
            if (embedded) return embedded;
          }
        }
      } catch {
        // Render the company name when a remote logo cannot be embedded.
      }
    }
  }
  return "";
}

async function invoicePresentation(orgId: string, invoice: JsonObject, organization: JsonObject, global: JsonObject) {
  const proposalRef = asObject(invoice.proposal_ref);
  const obligationSource = asObject(asObject(asArray(invoice.obligations)[0]).source);
  const snapshotId = cleanText(proposalRef.snapshot_id || invoice.proposal_snapshot_id || obligationSource.snapshot_id);
  const snapshotDocument = snapshotId ? await readDocument(orgId, "proposal_snapshots", snapshotId).catch(() => null) : null;
  const snapshot = asObject(asObject(snapshotDocument).data);
  const content = asObject(snapshot.content);
  const branchId = cleanText(invoice.branch_id || "default") || "default";
  const styleDocument = await readBranchModule(orgId, branchId, "presentation_style").catch(() => branchId === "default"
    ? null
    : readBranchModule(orgId, "default", "presentation_style").catch(() => null));
  const branchStyle = asObject(asObject(styleDocument).data);
  const defaults = asObject(branchStyle.proposal_defaults);
  const themeValue = content.theme;
  const themeObject = asObject(themeValue);
  const rawTheme = cleanText(themeObject.key || themeObject.id || content.theme_key || (typeof themeValue === "string" ? themeValue : "") || branchStyle.default_theme || defaults.default_theme || "margin");
  const theme = ["margin", "clean", "triangles"].includes(rawTheme) ? rawTheme : "margin";
  const colors = asObject(content.brandColors);
  const styleBranding = asObject(branchStyle.branding);
  const styleColors = asObject(styleBranding.colors);
  const orgBranding = asObject(organization.branding);
  const orgColors = asObject(orgBranding.colors);
  const globalBranding = asObject(global.branding);
  const globalColors = asObject(globalBranding.colors);
  const primary = safeHex(content.primaryColor || content.primary_color || colors.primary || styleColors.primary || styleBranding.primary || orgColors.primary || orgBranding.primary || globalColors.primary || globalBranding.primary, "#d93025");
  const secondary = safeHex(content.secondaryColor || content.secondary_color || content.accentColor || colors.secondary || styleColors.secondary || styleBranding.secondary || orgColors.secondary || orgBranding.secondary || globalColors.secondary || globalBranding.secondary, "#f3b5b0");
  const fontFamily = cleanText(content.fontFamily || content.font_family || asObject(content.typography).font_family || defaults.font_family || branchStyle.proposal_font_family || branchStyle.font_family || "Montserrat").replace(/["'\\]/g, "") || "Montserrat";
  const companyName = cleanText(branchStyle.companyName || branchStyle.orgName || branchStyle.brandName || styleBranding.companyName || styleBranding.name || organization.name || global.company_name || "Company");
  const companyLogo = await imageDataUri(orgId, [
    styleBranding,
    { media_id: branchStyle.logo_media_id, src: branchStyle.logo_url || branchStyle.logoUrl || branchStyle.logo },
    orgBranding,
    { media_id: organization.logo_media_id, src: organization.logo_url || organization.logoUrl || organization.logo },
    globalBranding
  ]);
  const coBrand = content.coBrandLogo || content.co_brand_logo || content.cobrand_logo || content.cobrandLogo;
  const coBrandLogo = await imageDataUri(orgId, [coBrand]);
  const hasLogoLockup = !!(companyLogo || coBrandLogo);
  const headerClearance = theme === "clean"
    ? 1.05
    : theme === "triangles"
      ? (hasLogoLockup ? 2.55 : 2.15)
      : (hasLogoLockup ? 1.16 : 0.72);
  return { theme, primary, secondary, fontFamily, companyName, companyLogo, coBrandLogo, headerClearance, proposalTitle: cleanText(snapshot.title || content.title) };
}

async function invoiceHtml(orgId: string, invoice: JsonObject) {
  const [organization, globalDocument] = await Promise.all([
    readOrganization(orgId).catch(() => ({})),
    readGlobal(orgId).catch(() => ({}))
  ]);
  const global = asObject(asObject(globalDocument).data);
  const presentation = await invoicePresentation(orgId, invoice, asObject(organization), global);
  const primary = presentation.primary;
  const secondary = presentation.secondary;
  const orgName = presentation.companyName;
  const customer = asObject(invoice.customer);
  const project = asObject(invoice.project_ref);
  const proposal = asObject(invoice.proposal_ref);
  const lines = asArray(invoice.line_items).map(asObject);
  const renderPaidInFull = invoice.render_paid_in_full === true;
  const renderedPaidCents = renderPaidInFull ? Math.round(Number(invoice.total_cents || 0)) : Math.round(Number(invoice.amount_paid_cents || 0));
  const renderedBalanceCents = renderPaidInFull ? 0 : Math.round(Number(invoice.balance_due_cents ?? invoice.total_cents));
  const renderedStatus = renderPaidInFull ? "Paid in full" : cleanText(invoice.status || "draft").replace(/_/g, " ");
  const proposalTitle = cleanText(presentation.proposalTitle || proposal.title || project.title || "Project proposal");
  const primaryRgb = hexRgbCss(primary);
  const secondaryRgb = hexRgbCss(secondary);
  const taxCents = Math.max(0, Math.round(Number(invoice.tax_cents || 0)));
  const taxPercent = Math.min(100, Math.max(0, Number(invoice.tax_percent || 0)));
  const companyMark = presentation.companyLogo
    ? `<img class="company-logo" src="${presentation.companyLogo}" alt="${escapeHtml(orgName)}">`
    : `<div class="company-name">${escapeHtml(orgName)}</div>`;
  const coBrandMark = presentation.coBrandLogo ? `<img class="cobrand-logo" src="${presentation.coBrandLogo}" alt="Co-branded logo">` : "";
  const brandLockup = `<div class="brand-lockup">${companyMark}${coBrandMark}</div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(invoice.invoice_number)}</title><style>
  @page{size:8.5in 11in;margin:0}*{box-sizing:border-box}html,body{margin:0;background:#fff;color:#111827;font-family:"${escapeHtml(presentation.fontFamily)}",Arial,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}.page{position:relative;width:8.5in;height:11in;overflow:hidden;background:#fff;padding:var(--invoice-content-top,.72in) .65in .62in}.page-content{position:relative;z-index:2;height:100%}.page.theme-margin{padding-left:1.12in}.page.theme-margin:before{content:"";position:absolute;z-index:0;inset:0 auto 0 0;width:48px;background:${primary}}.page.theme-margin:after{content:"";position:absolute;z-index:0;inset:0 auto 0 48px;width:10px;background:${secondary}}.page.theme-triangles:before{content:"";position:absolute;z-index:0;top:0;left:0;width:40%;height:29%;background:linear-gradient(135deg,rgba(${secondaryRgb},.42) 0 65%,transparent 65.5%)}.page.theme-triangles:after{content:"";position:absolute;z-index:0;right:0;bottom:0;width:22%;height:22%;background:linear-gradient(315deg,${primary} 0 65%,transparent 66%)}.triangle-primary{display:none}.theme-triangles .triangle-primary{display:block;position:absolute;z-index:1;top:0;left:0;width:29%;height:23%;background:linear-gradient(135deg,${primary} 0 65%,transparent 65.5%)}.clean-header{display:none}.theme-clean .clean-header{display:flex;position:absolute;z-index:3;top:0;left:0;right:0;height:.78in;border-bottom:3px solid ${primary};background:linear-gradient(180deg,#f8fafc 0%,#fff 100%);align-items:center;padding:0 .36in}.cover-logo{position:absolute;z-index:4}.theme-margin .cover-logo{top:28px;left:76px}.theme-triangles .cover-logo{top:28px;right:36px}.theme-clean .cover-logo{display:none}.brand-lockup{display:inline-flex;align-items:center;gap:24px;min-width:0}.theme-triangles .brand-lockup{flex-direction:row-reverse;gap:38px}.company-logo{display:block;max-height:38px;max-width:180px;object-fit:contain}.theme-triangles .company-logo{max-height:76px;max-width:220px}.cobrand-logo{display:block;max-height:38px;max-width:170px;object-fit:contain}.theme-triangles .cobrand-logo{max-height:76px;max-width:245px}.company-name{font-size:12px;font-weight:950;letter-spacing:.16em;text-transform:uppercase;color:#111827}.theme-triangles .company-name{font-size:18px}.document-head{display:flex;justify-content:space-between;gap:28px;align-items:flex-start;margin-bottom:30px}.eyebrow{color:${primary};font-size:11px;font-weight:950;letter-spacing:.14em;text-transform:uppercase;margin-bottom:8px}h1{margin:0;color:#111827;font-size:40px;line-height:1;font-weight:950}.project-line{margin-top:10px;color:#667085;font-size:12px;font-weight:800;max-width:360px}.paid-stamp{display:inline-block;margin-top:13px;padding:7px 12px;border:2px solid #16803c;border-radius:6px;color:#16803c;font-size:12px;font-weight:950;letter-spacing:.12em;transform:rotate(-2deg)}.meta{text-align:right;line-height:1.7;font-size:11px;color:#667085}.meta strong{color:#111827;font-size:13px}.cards{display:grid;grid-template-columns:1.12fr .88fr;gap:18px;margin:28px 0 25px}.card{border:1px solid #e4e7ec;border-radius:10px;padding:16px;background:#fff}.card span{display:block;font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:#667085;font-weight:900;margin-bottom:8px}.card strong{display:block;font-size:15px;margin-bottom:4px}.muted{color:#667085;font-size:12px;line-height:1.45}.amount-card{background:rgba(${primaryRgb},.06);border-color:rgba(${primaryRgb},.20)}.amount-card strong{font-size:27px;color:${primary}}table{width:100%;border-collapse:collapse;margin-top:10px}th{padding:11px 9px;text-align:left;background:#f2f4f7;color:#475467;font-size:10px;text-transform:uppercase;letter-spacing:.06em}td{padding:14px 9px;border-bottom:1px solid #eaecf0;font-size:13px}th:last-child,td:last-child{text-align:right}.totals{width:285px;margin:22px 0 0 auto}.total{display:flex;justify-content:space-between;padding:8px 0;font-size:13px}.total.grand{border-top:2px solid #111827;margin-top:5px;padding-top:13px;font-size:18px;font-weight:900}.notes{margin-top:28px;border-top:1px solid #eaecf0;padding-top:15px;font-size:11px;line-height:1.55}.foot{position:absolute;z-index:2;left:0;right:0;bottom:0;border-top:1px solid #eaecf0;padding-top:10px;font-size:9px;color:#667085;display:flex;justify-content:space-between}.theme-triangles .foot{padding-right:1.6in}
  </style></head><body><main class="page theme-${presentation.theme}" style="--invoice-content-top:${presentation.headerClearance}in"><div class="triangle-primary"></div><div class="cover-logo">${brandLockup}</div><div class="clean-header">${brandLockup}</div><section class="page-content"><div class="document-head"><div><div class="eyebrow">${escapeHtml(proposalTitle)}</div><h1>Invoice</h1><div class="project-line">${escapeHtml(project.address || project.title || "Project invoice")}</div>${renderPaidInFull ? '<div class="paid-stamp">PAID IN FULL</div>' : ''}</div><div class="meta"><strong>${escapeHtml(invoice.invoice_number)}</strong><br>Issued ${escapeHtml(invoice.issue_date)}<br>Due ${escapeHtml(invoice.due_date)}</div></div>
  <section class="cards"><div class="card"><span>Bill to</span><strong>${escapeHtml(customer.name || "Customer")}</strong><div class="muted">${escapeHtml(customer.email || "")}</div><div class="muted">${escapeHtml(customer.address || "")}</div></div><div class="card amount-card"><span>${renderPaidInFull ? 'Payment status' : 'Amount due'}</span><strong>${renderPaidInFull ? 'PAID IN FULL' : escapeHtml(money(renderedBalanceCents))}</strong><div class="muted">${escapeHtml(renderedStatus)}</div></div></section>
  <table><thead><tr><th>Description</th><th>Amount</th></tr></thead><tbody>${lines.map((line) => `<tr><td><strong>${escapeHtml(line.description || "Project payment")}</strong></td><td>${escapeHtml(money(line.amount_cents))}</td></tr>`).join("")}</tbody></table>
  <div class="totals"><div class="total"><span>Subtotal</span><span>${escapeHtml(money(invoice.subtotal_cents))}</span></div>${taxCents > 0 ? `<div class="total"><span>Sales tax (${escapeHtml(String(taxPercent))}%)</span><span>${escapeHtml(money(taxCents))}</span></div>` : ""}<div class="total"><span>Total</span><span>${escapeHtml(money(invoice.total_cents))}</span></div><div class="total"><span>Paid</span><span>${escapeHtml(money(renderedPaidCents))}</span></div><div class="total grand"><span>Balance due</span><span>${escapeHtml(money(renderedBalanceCents))}</span></div></div>
  ${cleanText(invoice.notes) ? `<div class="notes"><strong>Notes</strong><br>${escapeHtml(invoice.notes)}</div>` : ""}<div class="foot"><span>${escapeHtml(orgName)}</span><span>${escapeHtml(invoice.invoice_number)}</span></div></section></main></body></html>`;
}

function invoiceArtifactInput(orgId: string, invoice: JsonObject) {
  const balanceDueCents = invoice.render_paid_in_full === true
    ? 0
    : Math.max(0, Math.round(Number(invoice.balance_due_cents ?? invoice.total_cents ?? 0)));
  const lineItems = asArray(invoice.line_items).map(asObject).map((line, index) => {
    const quantity = Number(line.quantity || 1);
    const amountCents = Math.round(Number(line.amount_cents || 0));
    const unitPriceCents = Math.round(Number(line.unit_price_cents ?? (quantity ? amountCents / quantity : amountCents)));
    return {
      ...line,
      id: cleanText(line.id || line.obligation_id) || `invoice_line_${index + 1}`,
      name: cleanText(line.name || line.description || "Project payment"),
      description: cleanText(line.description),
      quantity,
      unit: cleanText(line.unit || "ea"),
      unit_price: unitPriceCents / 100,
      unit_price_cents: unitPriceCents,
      amount_cents: amountCents,
      selected: true
    };
  });
  return {
    orgId,
    documentId: `doc_invoice_${cleanText(invoice.id || invoice.invoice_number)}`,
    documentType: "invoice",
    templateId: cleanText(invoice.template_id || asObject(invoice.template_ref).template_id) || "tpl_invoice_default",
    projectId: cleanText(invoice.project_id),
    branchId: cleanText(invoice.branch_id || "default"),
    actorUserId: cleanText(invoice.updated_by_user_id || invoice.created_by_user_id || "system_invoice"),
    title: cleanText(invoice.invoice_number || "Invoice"),
    fileName: `${cleanText(invoice.invoice_number || "invoice").toLowerCase()}.pdf`,
    params: {
      project: asObject(invoice.project_ref),
      customer: asObject(invoice.customer),
      invoice_number: cleanText(invoice.invoice_number),
      issue_date: cleanText(invoice.issue_date),
      due_date: cleanText(invoice.due_date),
      line_items: lineItems,
      scope_items: lineItems,
      // The invoice's own tax, never the organization's default: without tax_enabled a new document turns the org's
      // sales tax on (documents/account.ts) and shows a total the invoice does not have.
      tax_enabled: invoice.tax_enabled === true,
      tax_percent: Number(invoice.tax_percent || 0),
      // The document shows the tax the invoice was made with, also when only its custom items were taxed (GP-104).
      tax_cents: Math.max(0, Math.round(Number(invoice.tax_cents || 0))),
      amount_cents: Math.max(0, Math.round(Number(invoice.total_cents || 0))),
      amount_due_cents: balanceDueCents,
      settled_by: "payments",
      amount_paid_cents: Math.max(0, Math.round(Number(invoice.amount_paid_cents || 0))),
      retained_cents: Math.max(0, Math.round(Number(invoice.retained_cents || 0))),
      retainage_percent: Number(invoice.retainage_percent || 0),
      credited_cents: Math.max(0, Math.round(Number(invoice.credited_cents || 0))),
      billing: {
        obligation_ids: asArray(invoice.obligation_ids).map(cleanText).filter(Boolean)
      },
      payment_schedule: balanceDueCents > 0 ? [{
        id: `invoice_due_${cleanText(invoice.id)}`,
        label: "Invoice balance",
        kind: "fixed",
        amount_cents: balanceDueCents,
        due_at: cleanText(invoice.due_date)
      }] : [],
      status: invoice.render_paid_in_full === true ? "Paid in full" : cleanText(invoice.status || "draft"),
      notes: cleanText(invoice.notes)
    },
    metadata: {
      source_system: "payments",
      source_invoice_id: cleanText(invoice.id),
      payment_invoice: true
    }
  };
}

/** An invoice's document takes the style its organization chose for invoices, else for new documents (FM-612). */
async function styledInvoiceArtifactInput(orgId: string, invoice: JsonObject) {
  return { ...invoiceArtifactInput(orgId, invoice), themeId: await readDefaultDocumentThemeId(orgId, "invoice") };
}

export async function publishInvoiceToPortal(orgId: string, invoice: JsonObject) {
  return publishTemplatedArtifact(await styledInvoiceArtifactInput(orgId, invoice));
}

export async function renderInvoiceDocumentPdf(orgId: string, invoice: JsonObject) {
  const rendered = await renderTemplatedArtifact(await styledInvoiceArtifactInput(orgId, invoice));
  return {
    invoice,
    bytes: rendered.bytes,
    contentType: "application/pdf",
    fileName: rendered.fileName,
    document_id: rendered.documentId,
    snapshot_id: cleanText(asObject(rendered.snapshot).id)
  };
}

/**
 * The invoice as a document (`doc_invoice_<id>`), for the document viewer (GP-69): written from the invoice as its
 * PDF would be, without making a PDF. It is written again only when the invoice changed since, so viewing an invoice
 * adds no document revisions, and it keeps the delivery status it had (as rendering the PDF does).
 */
export async function prepareInvoiceDocument(orgId: string, invoiceId: string) {
  const invoice = await readInvoice(orgId, invoiceId);
  const styled = await styledInvoiceArtifactInput(orgId, invoice);
  // What the document is written from; its balance is derived from payments, so a date would not tell it changed.
  const fingerprint = createHash("sha256").update(JSON.stringify([styled.title, styled.templateId, styled.themeId || "", styled.params])).digest("hex").slice(0, 24);
  const input = { ...styled, metadata: { ...styled.metadata, artifact_fingerprint: fingerprint } };
  const documentId = cleanText(input.documentId);
  const existing = await readDocumentInstance(orgId, documentId).catch(() => null);
  // A voided invoice's document stays as it was voided (writing it again would issue it again).
  if (cleanText(invoice.status) === "void" || cleanText(existing?.status) === "void") return { invoice, document: existing };
  if (existing && cleanText(asObject(existing.metadata).artifact_fingerprint) === fingerprint) return { invoice, document: existing };
  const priorStatus = cleanText(existing?.status);
  let { document } = await prepareTemplatedArtifact(input);
  if (["sent", "viewed", "in_progress", "signed", "completed"].includes(priorStatus) && cleanText(document.status) !== priorStatus) {
    document = await saveDocumentInstance(orgId, documentId, { ...document, status: priorStatus, updated_at: new Date().toISOString() });
  }
  return { invoice, document };
}

export async function renderInvoicePdf(orgId: string, invoiceId: string) {
  return renderInvoiceDocumentPdf(orgId, await readInvoice(orgId, invoiceId));
}

/** Emails an invoice. One not issued yet is issued first: what the customer has is owed and can be paid. */
export async function sendInvoice(orgId: string, invoiceId: string, input: JsonObject, ctx: PlatformAuthContext, publicBaseUrl: string) {
  const invoice = await readInvoice(orgId, invoiceId);
  if (invoice.render_paid_in_full !== true && !cleanText(invoice.portal_published_at) && cleanText(invoice.status) !== "paid") await markInvoiceDue(orgId, invoiceId, {}, ctx);
  if (input.include_portal_link !== true) return emailInvoice(orgId, invoiceId, input, "", ctx);
  const { ensureCustomerPortalRecord } = await import("../platform/api.js");
  const { portal } = await ensureCustomerPortalRecord(orgId, cleanText(invoice.project_id), { actor_user_id: ctx.userId }, publicBaseUrl);
  return emailInvoice(orgId, invoiceId, input, cleanText(portal.live_url), ctx);
}

/** What an invoice's email says when nobody wrote anything else. */
export function invoiceEmailWords(invoice: JsonObject, company: string) {
  const number = cleanText(invoice.invoice_number);
  return {
    subject: `${company} invoice ${number}`,
    message: invoice.render_paid_in_full === true ? `Your paid-in-full invoice ${number} is attached for your records.` : `Your invoice ${number} for ${money(invoice.balance_due_cents)} is attached.`
  };
}

/** `delivery` is set by a reminder (reminders.ts): the key that sends it once, and which reminder it was. */
export async function emailInvoice(orgId: string, invoiceId: string, input: JsonObject, portalUrl: string, ctx: PlatformAuthContext, delivery: { idempotencyKey?: string; reminder?: JsonObject; automation?: string } = {}) {
  const rendered = await renderInvoicePdf(orgId, invoiceId);
  const invoice = rendered.invoice;
  const recipient = cleanText(input.recipient || asObject(invoice.customer).email).toLowerCase();
  if (!recipient) throw badRequest("invoice_email_required", "A customer email address is required.");
  const includePortal = input.include_portal_link === true && !!cleanText(portalUrl);
  // The email asks for an online payment only when the organization can take one.
  const { canTakeOnlinePayments } = await import("./readiness.js");
  const payOnline = invoice.render_paid_in_full !== true && await canTakeOnlinePayments(orgId);
  const org = asObject(await readOrganization(orgId).catch(() => ({})));
  const orgName = cleanText(org.name || "Company");
  const words = invoiceEmailWords(invoice, orgName), subject = cleanText(input.subject) || words.subject, message = cleanText(input.message) || words.message;
  const portalCopy = payOnline
    ? `Pay or review project details in your customer portal: ${portalUrl}`
    : `Review project details in your customer portal: ${portalUrl}`;
  const textBody = [
    message,
    includePortal ? portalCopy : ""
  ].filter(Boolean).join("\n\n");
  const htmlBody = `<p>${escapeHtml(message).replace(/\r?\n/g, "<br>")}</p>${includePortal ? `<p><a href="${escapeHtml(portalUrl)}">${payOnline ? "Open customer portal to pay" : "Open customer portal"}</a></p>` : ""}`;
  const sent = await sendOrganizationTransactionalEmail({
    organizationId: orgId,
    branchId: cleanText(invoice.branch_id || "default") || "default",
    to: recipient,
    subject,
    textBody,
    htmlBody,
    purpose: "billing",
    projectId: cleanText(invoice.project_id),
    tags: ["customer-invoice"],
    source: delivery.automation ? { type: "automation", id: delivery.automation } : { type: "user", id: "invoice_delivery", user_id: ctx.userId },
    metadata: { invoice_id: invoiceId, ...(delivery.reminder ? { reminder: delivery.reminder } : {}) },
    idempotencyKey: delivery.idempotencyKey || `invoice_email:${invoiceId}:${asArray(invoice.email_deliveries).length + 1}`,
    attachments: [{ name: rendered.fileName, content: rendered.bytes, contentType: "application/pdf" }]
  }, ctx);
  const now = nowIso();
  const attempt = {
    recipient,
    include_portal_link: includePortal,
    ...(delivery.reminder ? { reminder: delivery.reminder } : {}),
    attempted_at: now,
    sent: sent.ok === true,
    provider_message_id: cleanText(asObject(asArray(sent.message.deliveries)[0]).provider_message_id),
    error: sent.ok ? "" : "Organization email delivery failed."
  };
  // The invoice may have been paid or voided while the email went out: only the delivery is added to it as it is now.
  let deliveries: JsonObject[] = [];
  for (let tries = 0; ; tries += 1) {
    const { revision, ...current } = documentView(await readDocument(orgId, PAYMENT_INVOICE_COLLECTION, invoiceId));
    deliveries = [...asArray(current.email_deliveries).map(asObject), attempt];
    try {
      await upsertDocument(orgId, PAYMENT_INVOICE_COLLECTION, {
        id: invoiceId,
        data: {
          ...current,
          email_deliveries: deliveries,
          ...(sent.ok ? { emailed_at: now, emailed_to: recipient } : {}),
          updated_by_user_id: ctx.userId,
          updated_at: now
        },
        expected_revision: Number(revision),
        metadata: { kind: "payment_invoice", project_id: cleanText(current.project_id), status: cleanText(current.status), invoice_number: cleanText(current.invoice_number) }
      }, { replace: true });
      break;
    } catch (error) { if (!isRevisionConflict(error) || tries >= 8) throw error; }
  }
  await recordPaymentEvent(orgId, !sent.ok ? "invoice.email_failed" : delivery.reminder ? "invoice.reminded" : "invoice.emailed", {
    project_id: cleanText(invoice.project_id), invoice_id: invoiceId, recipient, include_portal_link: includePortal
  }, ctx);
  if (sent.ok) {
    await emitWorkEvent({
      organization_id: orgId,
      branch_id: cleanText(invoice.branch_id || "default") || "default",
      project_id: cleanText(invoice.project_id),
      type: "invoice.sent",
      // Keyed to the delivery attempt so a deliberate re-send emits again.
      idempotency_key: `invoice.sent:${invoiceId}:${deliveries.length}`,
      payload: {
        invoice_id: invoiceId,
        invoice_number: cleanText(invoice.invoice_number),
        recipient,
        total_cents: Math.max(0, Math.round(Number(invoice.total_cents || 0)))
      },
      context: { actor_user_id: ctx.userId }
    });
  }
  if (!sent.ok) throw badRequest("invoice_email_failed", "The invoice email could not be sent.");
  return { invoice: await readInvoice(orgId, invoiceId), recipient, include_portal_link: includePortal, sent: true };
}
