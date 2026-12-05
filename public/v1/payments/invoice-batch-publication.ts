// Published actions of batch invoicing (docs/architecture/batch-invoicing.md), so the assistant can do what the
// Invoices tab's batch does ("invoice everyone whose final payment is due"): read what can be billed, then bill a set.
// Both run as the person and use the same functions as the tab's routes (invoice-batches.ts).

import { createHash } from "node:crypto";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

import { registerAction } from "../platform/publication/actions.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import type { AccessPolicy, JsonSchema, PublicationContext } from "../platform/publication/contracts.js";
import { forbidden } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";
import {
  BATCH_MAX_ITEMS,
  BATCH_READY_STATUSES,
  batchIdSchema,
  invoiceBatchCandidates,
  requireBatchInvoicer,
  sendBatchItem,
  type BatchItemResult
} from "./invoice-batches.js";

const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none" }) as JsonSchema;
const text = (value: unknown) => String(value ?? "").trim();
const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

function person(ctx: PublicationContext) {
  if (!ctx.auth || ctx.auth.orgId !== ctx.organizationId || !ctx.auth.userId) throw forbidden("action_user_required", "Batch invoicing runs as a signed-in person.");
  requireBatchInvoicer(ctx.auth);
  return ctx.auth;
}
const policy = (permission: string): AccessPolicy => ({
  scopes: ["organization"], permissions: [permission], capabilities: ["money.invoices"], systemKinds: [],
  authorize: (ctx) => { person(ctx); }
});

const billableInput = z.object({
  due: z.enum(["ready", "overdue", "all"]).optional()
    .describe("ready (default): payments due, overdue or partly paid. overdue: only overdue ones. all: also payments scheduled for later."),
  payment_label: z.string().trim().max(120).optional()
    .describe("Only payments whose label contains this text, ignoring case, e.g. \"final\" or \"deposit\"."),
  project_ids: z.array(z.string().trim().min(1)).max(BATCH_MAX_ITEMS).optional()
}).strict();

/** The billable rows, cut down to what was asked for; `obligation_ids` is what a batch row would bill. */
export async function billableForAgent(ctx: PublicationContext, input: z.infer<typeof billableInput>) {
  const auth = person(ctx);
  const result = await invoiceBatchCandidates(ctx.organizationId, auth);
  const due = input.due || "ready";
  const label = text(input.payment_label).toLowerCase();
  const only = input.project_ids?.length ? new Set(input.project_ids) : null;
  const rows = result.projects.flatMap((entry) => {
    const row = entry as Record<string, unknown>;
    if (only && !only.has(text(row.project_id))) return [];
    const obligations = list(row.obligations).map(obj).filter((item) => {
      const status = text(item.status);
      if (due === "overdue" && status !== "overdue") return false;
      if (due === "ready" && !(BATCH_READY_STATUSES as readonly string[]).includes(status)) return false;
      return !label || text(item.label).toLowerCase().includes(label);
    });
    if (!obligations.length) return [];
    const customer = obj(row.customer);
    const problems = [
      ...(row.has_email ? [] : ["no_email"]),
      ...(row.invoiced_today ? ["invoiced_today"] : [])
    ];
    return [{
      project_id: text(row.project_id),
      project_title: text(row.project_title),
      project_address: text(row.project_address),
      branch_name: text(row.branch_name),
      stage: text(row.stage),
      customer: { name: text(customer.name), email: text(customer.email) },
      obligation_ids: obligations.map((item) => text(item.id)),
      payments: obligations.map((item) => ({ id: text(item.id), label: text(item.label), status: text(item.status), due_at: text(item.due_at), open_cents: Number(item.open_cents) || 0 })),
      amount_cents: obligations.reduce((sum, item) => sum + (Number(item.open_cents) || 0), 0),
      problems,
      invoiced_today: row.invoiced_today || null
    }];
  });
  return {
    rows,
    count: rows.length,
    total_cents: rows.reduce((sum, row) => sum + row.amount_cents, 0),
    online_payments: result.online_payments,
    note: result.online_payments ? "" : "Online payments are not set up, so invoices go out without a Pay button."
  };
}

const sendInput = z.object({
  batch_id: batchIdSchema.optional()
    .describe("Reuse to retry the rows of an earlier call: a row already invoiced in this batch is not billed or emailed again. Left out, it is derived from the call's idempotency key."),
  send: z.boolean().optional().describe("Email each invoice (default true). false makes the invoices without sending them."),
  include_portal_link: z.boolean().optional().describe("Include the customer portal link to pay (default true)."),
  message: z.string().max(4000).optional().describe("One message for every invoice email; a row's own message wins."),
  items: z.array(z.object({
    project_id: z.string().trim().min(1),
    obligation_ids: z.array(z.string().trim().min(1)).max(100).optional().describe("The payments to bill; left out, those due, overdue or partly paid."),
    send: z.boolean().optional(),
    recipient: z.string().trim().email().optional(),
    message: z.string().max(4000).optional()
  }).strict()).min(1).max(BATCH_MAX_ITEMS)
}).strict();

export async function sendBatchForAgent(ctx: PublicationContext, input: z.infer<typeof sendInput>, idempotencyKey = "") {
  const auth = person(ctx);
  const batchId = input.batch_id || `a_${createHash("sha256").update(`${ctx.organizationId}\u0000${auth.userId}\u0000${idempotencyKey || Date.now()}`).digest("hex").slice(0, 24)}`;
  const results: Array<{ project_id: string; ok: boolean; item?: BatchItemResult; error?: { code: string; message: string } }> = [];
  // One at a time: each row is its own invoice and email, and one failing row never stops the others.
  for (const row of input.items) {
    try {
      const item = await sendBatchItem(ctx.organizationId, auth, batchId, {
        project_id: row.project_id,
        ...(row.obligation_ids?.length ? { obligation_ids: row.obligation_ids } : {}),
        send: row.send ?? input.send ?? true,
        ...(row.recipient ? { recipient: row.recipient } : {}),
        include_portal_link: input.include_portal_link !== false,
        ...(text(row.message || input.message) ? { message: text(row.message || input.message) } : {})
      });
      results.push({ project_id: row.project_id, ok: !item.email_error, item });
    } catch (error) {
      const code = text((error as { code?: unknown })?.code) || "invoice_batch_row_failed";
      results.push({ project_id: row.project_id, ok: false, error: { code, message: error instanceof Error ? error.message : "This row failed." } });
    }
  }
  const made = results.filter((row) => row.item);
  return {
    batch_id: batchId,
    results,
    invoices: made.length,
    sent: made.filter((row) => row.item?.sent).length,
    failed: results.filter((row) => !row.ok).length,
    total_cents: made.reduce((sum, row) => sum + (row.item?.total_cents || 0), 0)
  };
}

let registered = false;
export function registerInvoiceBatchPublication() {
  if (registered) return; registered = true;
  registerAction({
    id: "payments.invoices.billable", version: "1", implementation: backendImplementationDigest(), domain: "payments",
    description: "Lists the projects that have payments ready to invoice (from signed payment schedules, not yet invoiced), with the customer, the payments, the amount and problems (no_email, invoiced_today). Filter by due state and payment label (\"final\", \"deposit\"). Read this first, show the person the list and total, and get their go-ahead before payments.invoices.batch.send.",
    inputSchema: json(billableInput), outputSchema: { type: "object" },
    effect: "read", executionKinds: ["api", "agent"], idempotency: "none", policy: policy("view_financials"),
    validateInput: (value) => { billableInput.parse(value); },
    execute: (ctx, _target, value) => billableForAgent(ctx, billableInput.parse(value))
  });
  registerAction({
    id: "payments.invoices.batch.send", version: "1", implementation: backendImplementationDigest(), domain: "payments",
    description: "Invoices several projects at once: one invoice per project for the chosen payments, marked due and emailed to the customer with the portal pay link. Each row succeeds or fails on its own; retrying with the same batch_id never bills or emails a row twice. Only after the person confirmed the list from payments.invoices.billable.",
    inputSchema: json(sendInput), outputSchema: { type: "object" },
    effect: "external", executionKinds: ["api", "agent"], idempotency: "required", policy: policy("manage_project_billing"),
    validateInput: (value) => { sendInput.parse(value); },
    execute: (ctx, _target, value, execution) => sendBatchForAgent(ctx, sendInput.parse(value), execution.idempotencyKey || execution.receiptId)
  });
}
