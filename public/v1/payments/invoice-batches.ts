/**
 * Batch invoicing (docs/architecture/batch-invoicing.md): invoice many projects at once from the Invoices tab, or
 * through the assistant with the published actions in invoice-batch-publication.ts. Both use the functions here.
 *
 * A batch has no record of its own. Its id is stamped on every invoice it makes (`invoice.batch`), so the batch is
 * found again by filtering the invoice list, and `listInvoiceBatches` groups invoices by it.
 *
 * Every row is idempotent on its own: the invoice's id is derived from (organization, batch, project), and the
 * invoice is written create-only. A retry, a double click or two tabs sending the same batch reuse the invoice that
 * exists, mark it due only if it was not, and email it only if it was not emailed. A retry never bills twice and
 * never emails twice.
 */
import { createHash } from "node:crypto";
import { z } from "zod";

import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { isAppFlagEnabled } from "../platform/app_flags.js";
import { badRequest, forbidden, notFound, PlatformError } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";
import { listDocuments, readDocument } from "../platform/storage.js";
import { resolveOrganizationTimezone } from "../platform/timezone.js";
import { dayIn } from "../financials/values.js";
import { branchScope, canManageBranches } from "../workforce/branch-scope.js";
import { env } from "../src/config/env.js";
import {
  createInvoice,
  emailInvoice,
  getInvoicePaymentSettings,
  listUninvoicedObligations,
  markInvoiceDue,
  readInvoice
} from "./invoices.js";
import { PAYMENT_INVOICE_COLLECTION } from "./storage.js";

/** Most rows one batch request (or one published-action call) may carry. */
export const BATCH_MAX_ITEMS = 200;
/** The obligations a row bills when none are chosen: the same rule as quick invoice. */
export const BATCH_READY_STATUSES = ["due", "overdue", "partially_paid"] as const;

const text = (value: unknown) => String(value ?? "").trim();
const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const cents = (value: unknown) => Math.max(0, Math.round(Number(value) || 0));

export const batchIdSchema = z.string().trim().regex(/^[A-Za-z0-9_-]{6,64}$/, "A batch id is 6 to 64 letters, digits, - or _.");
export const batchItemSchema = z.object({
  project_id: z.string().trim().min(1).max(200),
  obligation_ids: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
  send: z.boolean().optional(),
  recipient: z.string().trim().email().max(320).optional().or(z.literal("")),
  include_portal_link: z.boolean().optional(),
  message: z.string().max(4000).optional()
}).strict();
export type BatchItemInput = z.infer<typeof batchItemSchema>;

/** The invoice id a batch gives a project: the same every time, so a retry finds the invoice it already made. */
export function batchInvoiceId(orgId: string, batchId: string, projectId: string) {
  const digest = createHash("sha256").update(`${orgId}\u0000${batchId}\u0000${projectId}`).digest("hex").slice(0, 20);
  return `invoice_b${digest}`;
}

export function requireBatchInvoicer(ctx: PlatformAuthContext) {
  if (!hasPermission(ctx, "manage_project_billing")) throw forbidden("permission_denied", "Invoicing several projects needs permission to manage project billing.");
}

async function requireInvoicing(orgId: string) {
  if (!(await isAppFlagEnabled(orgId, "money", "invoices"))) throw forbidden("app_flag_disabled", "Invoicing is not enabled for this organization.");
}

function branchNames(ctx: PlatformAuthContext) {
  const structure = obj(ctx.organizationStructure) as { branches?: Array<{ id?: string; name?: string; status?: string }> };
  return new Map((structure.branches || []).map((branch) => [text(branch.id), text(branch.name) || text(branch.id)] as const));
}

/**
 * Every project with something not yet invoiced that this person may bill (branch scope: only projects in branches
 * they manage), as batch rows: the customer, what is owed, which payments a row bills by default, and what would get
 * in the way (no email, invoiced today). `online_payments` says whether invoices can carry a Pay button.
 */
export async function invoiceBatchCandidates(orgId: string, ctx: PlatformAuthContext) {
  const scope = branchScope(ctx);
  const names = branchNames(ctx);
  const [groups, invoiceDocuments, onlinePayments, settings] = await Promise.all([
    listUninvoicedObligations(orgId),
    listDocuments(orgId, PAYMENT_INVOICE_COLLECTION),
    import("./readiness.js").then(({ canTakeOnlinePayments }) => canTakeOnlinePayments(orgId)).catch(() => false),
    getInvoicePaymentSettings(orgId).catch(() => ({} as JsonObject))
  ]);
  // The newest invoice made today, by project and by customer, so a row can say "already invoiced today".
  const timeZone = await resolveOrganizationTimezone(orgId, "default"), date = dayIn(new Date().toISOString(), timeZone);
  const todayByProject = new Map<string, JsonObject>();
  const todayByCustomer = new Map<string, JsonObject>();
  for (const document of invoiceDocuments) {
    const invoice = obj(obj(document).data);
    if (text(invoice.status) === "void" || dayIn(invoice.created_at, timeZone) !== date) continue;
    const brief = { id: text(invoice.id), invoice_number: text(invoice.invoice_number), created_at: text(invoice.created_at), total_cents: cents(invoice.total_cents), batch_id: text(obj(invoice.batch).id) };
    const keep = (map: Map<string, JsonObject>, key: string) => {
      if (key && text(map.get(key)?.created_at) < brief.created_at) map.set(key, brief);
    };
    keep(todayByProject, text(invoice.project_id));
    const customer = obj(invoice.customer);
    keep(todayByCustomer, text(customer.contact_id || customer.id) ? `id:${text(customer.contact_id || customer.id)}` : "");
    keep(todayByCustomer, text(customer.email) ? `email:${text(customer.email).toLowerCase()}` : "");
  }
  const projects = groups
    .filter((group) => canManageBranches(scope, [text(group.branch_id) || "default"]))
    .map((group) => {
      const customer = obj(group.customer);
      const obligations = list(group.obligations).map(obj);
      const defaults = obligations.filter((item) => (BATCH_READY_STATUSES as readonly string[]).includes(text(item.status))).map((item) => text(item.id));
      const recent = todayByProject.get(text(group.project_id))
        || todayByCustomer.get(`id:${text(customer.contact_id || customer.id)}`)
        || todayByCustomer.get(`email:${text(customer.email).toLowerCase()}`)
        || null;
      return {
        ...group,
        branch_name: names.get(text(group.branch_id)) || "",
        default_obligation_ids: defaults,
        has_email: !!text(customer.email),
        invoiced_today: recent
      };
    });
  return {
    projects,
    online_payments: onlinePayments === true,
    branches: scope.multiple ? scope.manageable_branch_ids.map((id) => ({ id, name: names.get(id) || id })) : [],
    settings: { default_due_days: Number(obj(settings).default_due_days) || 0 }
  };
}

export type BatchItemResult = {
  project_id: string;
  invoice_id: string;
  invoice_number: string;
  total_cents: number;
  status: string;
  /** This call made the invoice; false when a retry found the one the batch already made. */
  created: boolean;
  sent: boolean;
  recipient: string;
  /** The invoice was emailed by an earlier attempt of this batch, so it was not emailed again. */
  already_sent: boolean;
  /** The invoice exists but its email did not go: retrying the row emails it. */
  email_error?: { code: string; message: string };
};

/**
 * One row of a batch: make the project's invoice (or find the one this batch made), and, when asked, mark it due and
 * email it. Errors before the invoice exists throw (nothing was made); an email that fails after the invoice exists
 * comes back as `email_error`, so the row can be retried and only the email is tried again.
 */
export async function sendBatchItem(orgId: string, ctx: PlatformAuthContext, batchId: string, item: BatchItemInput, options: { publicBaseUrl?: string } = {}): Promise<BatchItemResult> {
  requireBatchInvoicer(ctx);
  await requireInvoicing(orgId);
  const projectId = text(item.project_id);
  const projectDocument = await readDocument(orgId, "projects", projectId).catch(() => null);
  const project = obj(obj(projectDocument).data);
  // A project outside the person's branches answers as if it did not exist (request-security.md, rule 4).
  if (!projectDocument || !canManageBranches(branchScope(ctx), [text(project.branch_id) || "default"])) {
    throw notFound("project_not_found", "Project was not found.");
  }
  const send = item.send !== false;
  const invoiceId = batchInvoiceId(orgId, batchId, projectId);
  let invoice: JsonObject | null = await readInvoice(orgId, invoiceId).catch(() => null);
  let created = false;
  if (!invoice) {
    const groups = await listUninvoicedObligations(orgId);
    const group = obj(groups.find((entry) => text(entry.project_id) === projectId));
    const candidates = list(group.obligations).map(obj);
    const candidateIds = new Set(candidates.map((entry) => text(entry.id)));
    const requested = (item.obligation_ids || []).map(text).filter(Boolean);
    if (requested.some((id) => !candidateIds.has(id))) {
      throw badRequest("invoice_obligations_invalid", "One or more selected payments are already invoiced or unavailable.");
    }
    const selected = requested.length
      ? requested
      : candidates.filter((entry) => (BATCH_READY_STATUSES as readonly string[]).includes(text(entry.status))).map((entry) => text(entry.id));
    if (!selected.length) throw badRequest("invoice_nothing_ready", "There are no uninvoiced payments ready to bill on this project.");
    // Checked before anything is made, so a row that cannot be emailed never leaves an invoice behind.
    if (send && !text(item.recipient || obj(group.customer).email)) {
      throw badRequest("invoice_email_required", "A customer email address is required.");
    }
    try {
      invoice = await createInvoice(orgId, projectId, { obligation_ids: selected }, ctx, {
        id: invoiceId,
        batch: { id: batchId, created_by_user_id: ctx.userId }
      });
      created = true;
    } catch (error) {
      // Another attempt of the same row made it first: use that one.
      if (!(error instanceof PlatformError) || error.code !== "document_exists") throw error;
      invoice = await readInvoice(orgId, invoiceId);
    }
  }
  if (text(invoice.project_id) !== projectId) throw badRequest("batch_invoice_mismatch", "This batch invoice belongs to another project.");
  if (text(invoice.status) === "void") throw badRequest("batch_invoice_void", "This batch's invoice for the project was voided. Start a new batch to bill it again.");
  const result = (current: JsonObject, extra: Partial<BatchItemResult> = {}): BatchItemResult => ({
    project_id: projectId,
    invoice_id: text(current.id),
    invoice_number: text(current.invoice_number),
    total_cents: cents(current.total_cents),
    status: text(current.status),
    created,
    sent: false,
    recipient: "",
    already_sent: false,
    ...extra
  });
  if (!send) return result(invoice);
  if (text(invoice.emailed_at)) return result(invoice, { sent: true, recipient: text(invoice.emailed_to), already_sent: true });
  const recipient = text(item.recipient || obj(invoice.customer).email).toLowerCase();
  if (!recipient) return result(invoice, { email_error: { code: "invoice_email_required", message: "A customer email address is required." } });
  try {
    if (!text(invoice.portal_published_at) && text(invoice.status) !== "paid") invoice = await markInvoiceDue(orgId, invoiceId, {}, ctx);
    let portalUrl = "";
    if (item.include_portal_link !== false) {
      const { ensureCustomerPortalRecord } = await import("../platform/api.js");
      const portal = await ensureCustomerPortalRecord(orgId, projectId, { actor_user_id: ctx.userId }, options.publicBaseUrl || env.publicBaseUrl);
      portalUrl = text(obj(portal.portal).live_url);
    }
    const emailed = await emailInvoice(orgId, invoiceId, {
      recipient,
      include_portal_link: item.include_portal_link !== false && !!portalUrl,
      ...(text(item.message) ? { message: text(item.message) } : {})
    }, portalUrl, ctx);
    return result(obj(emailed.invoice), { sent: emailed.sent === true, recipient: text(emailed.recipient) });
  } catch (error) {
    const current = await readInvoice(orgId, invoiceId).catch(() => invoice as JsonObject);
    const code = error instanceof PlatformError ? error.code : "invoice_email_failed";
    const message = error instanceof Error && error.message ? error.message : "The invoice email could not be sent.";
    return result(current, { email_error: { code, message } });
  }
}

/**
 * The batches invoices were made in, newest first: when, by whom, how many, how much, how many were emailed. Read
 * from the invoices themselves; a batch none of whose rows made an invoice does not appear.
 */
export async function listInvoiceBatches(orgId: string, ctx: PlatformAuthContext, options: { limit?: number } = {}) {
  const scope = branchScope(ctx);
  const batches = new Map<string, JsonObject>();
  for (const document of await listDocuments(orgId, PAYMENT_INVOICE_COLLECTION)) {
    const invoice = obj(obj(document).data);
    const batchId = text(obj(invoice.batch).id);
    if (!batchId || !canManageBranches(scope, [text(invoice.branch_id) || "default"])) continue;
    const batch = batches.get(batchId) || { id: batchId, created_at: text(invoice.created_at), created_by_user_id: text(invoice.created_by_user_id), invoice_count: 0, total_cents: 0, emailed_count: 0, void_count: 0 };
    if (text(invoice.created_at) < text(batch.created_at)) batch.created_at = text(invoice.created_at);
    batch.invoice_count = Number(batch.invoice_count) + 1;
    if (text(invoice.status) === "void") batch.void_count = Number(batch.void_count) + 1;
    else batch.total_cents = Number(batch.total_cents) + cents(invoice.total_cents);
    if (text(invoice.emailed_at)) batch.emailed_count = Number(batch.emailed_count) + 1;
    batches.set(batchId, batch);
  }
  const rows = [...batches.values()].sort((a, b) => text(b.created_at).localeCompare(text(a.created_at))).slice(0, Math.max(1, Math.min(200, options.limit || 50)));
  const names = new Map<string, string>();
  for (const userId of new Set(rows.map((row) => text(row.created_by_user_id)).filter(Boolean))) {
    const user = obj(obj(await readDocument(orgId, "users", userId).catch(() => null)).data);
    names.set(userId, text(user.name || user.display_name || [user.first_name, user.last_name].map(text).filter(Boolean).join(" ") || user.email));
  }
  return rows.map((row) => ({ ...row, created_by_name: names.get(text(row.created_by_user_id)) || "" }));
}
