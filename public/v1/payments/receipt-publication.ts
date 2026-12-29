// Published receipt actions (GP-595), so the assistant can file receipts a person hands it ("here are some receipts,
// file them"): file one from an attached picture or file, list one's receipts, ask to be paid back, and for the
// office fix, attach to a project and put on a project's expense lists. Each runs as the person through the same
// functions and checks as the receipt routes (payments/api.ts, receipts.ts, reimbursements.ts).
// Approving or paying a reimbursement is deliberately not published: a person does that in Receipts.

import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

import { registerAction, type ActionDefinition } from "../platform/publication/actions.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import type { AccessPolicy, JsonSchema, PublicationContext, TargetRef } from "../platform/publication/contracts.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { readMediaFile, readMediaMetadata, type JsonObject } from "../platform/storage.js";
import { assignedProjectIdsForUser } from "../workforce/assignment_scope.js";
import { listProjectReceipts, listReceiptsForAssociation, projectExpenseSummary, readReceipt } from "./expenses.js";
import {
  applyReceiptAttribution,
  associateReceiptWithProject,
  canManageOrganizationReceipts,
  canManageProjectReceipts,
  companyCategoryTargets,
  createReceiptFromUpload,
  patchReceipt,
  receiptView,
  requireReceiptUploadAccess,
  type ReceiptUploadInput
} from "./receipts.js";
import { submitReimbursementRequest } from "./reimbursements.js";
import { recordPaymentEvent } from "./storage.js";

const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none" }) as JsonSchema;
const text = (value: unknown) => String(value ?? "").trim();
const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

function person(ctx: PublicationContext) {
  if (!ctx.auth || ctx.auth.orgId !== ctx.organizationId || !ctx.auth.userId) throw forbidden("action_user_required", "Receipts are filed as a signed-in person.");
  return ctx.auth;
}

/** What the assistant needs to tell the person what was filed; the full record stays in Receipts. */
export function receiptBrief(value: JsonObject) {
  const view = receiptView(value);
  const extraction = obj(view.extraction);
  const request = obj(view.reimbursement_request);
  return {
    id: text(view.id),
    status: text(view.status),
    title: text(view.title),
    vendor: text(extraction.vendor_name),
    total_cents: Number(view.total_cents || 0),
    currency: text(view.currency),
    purchase_date: text(view.purchase_date),
    project_id: text(view.project_id),
    file_name: text(obj(view.file).file_name),
    uploaded_by: obj(view.uploaded_by),
    uploaded_at: text(view.uploaded_at),
    reading: text(extraction.status),
    line_items: list(extraction.line_items).slice(0, 20).map(obj).map((line) => ({ description: text(line.description), quantity: line.quantity ?? null, total_cents: Number(line.total_cents || 0) })),
    suggested_expense_lists: list(view.suggested_target_keys),
    expense_lists: list(view.attributed_target_keys),
    duplicate_of_receipt_id: text(view.duplicate_of_receipt_id),
    reimbursement: request.id ? { status: text(request.status), funding_source: text(request.funding_source), amount_cents: Number(request.amount_cents || 0), project_id: text(request.project_id) } : null
  };
}

/** A receipt the person may see: their own, or any for someone who keeps the receipt library. */
async function visibleReceipt(ctx: PublicationContext, receiptId: string) {
  const auth = person(ctx);
  const receipt = await readReceipt(ctx.organizationId, receiptId);
  if (!canManageOrganizationReceipts(auth) && text(obj(receipt.uploaded_by).user_id) !== auth.userId) throw forbidden("receipt_forbidden", "This receipt is not available to this user.");
  if (ctx.projectId && text(receipt.project_id) && text(receipt.project_id) !== ctx.projectId) throw forbidden("publication_project_denied", "This receipt is outside the project context.");
  return receipt;
}

const policy = (permission = "", authorize?: AccessPolicy["authorize"]): AccessPolicy => ({
  scopes: ["organization"], permissions: permission ? [permission] : [], capabilities: [], systemKinds: [],
  authorize: authorize || ((ctx) => { requireReceiptUploadAccess(person(ctx)); })
});
const receiptTarget = (permission: string) => policy(permission, async (ctx, target) => {
  if (!permission) requireReceiptUploadAccess(person(ctx));
  if (!target.id) throw badRequest("action_target_id_required", "The receipt id goes in target.id.");
  await visibleReceipt(ctx, target.id);
});

const fileInput = z.object({
  media_id: z.string().trim().min(1).max(200).describe("The file to file as a receipt: an image or PDF the person attached in this conversation (its media id is listed with their message), or one of their own uploads."),
  project_id: z.string().trim().max(200).optional().describe("The project the purchase was for. Someone who does not manage projects can only name a project they are assigned to."),
  title: z.string().trim().max(300).optional().describe("Only when the person said what it is; otherwise the receipt is read and titled from the document."),
  total_cents: z.number().int().min(0).optional().describe("Only when the person stated the total; otherwise it is read from the receipt."),
  purchase_date: z.string().trim().max(40).optional(),
  purchase_time: z.string().trim().max(40).optional(),
  reimbursement: z.object({
    funding_source: z.enum(["personal", "company_card"]).describe("personal: the person paid with their own money and is asking to be paid back. company_card: paid with a company card, nothing is owed."),
    note: z.string().trim().max(1000).optional()
  }).strict().optional().describe("Only when the person said how they paid. Asks the office to pay them back; it is never approved here.")
}).strict();

/** The attachment's bytes when it is the person's own chat attachment; any other media is checked by the receipt writer. */
async function receiptSource(ctx: PublicationContext, mediaId: string): Promise<Pick<ReceiptUploadInput, "bytes" | "fileName" | "contentType" | "mediaId">> {
  const auth = person(ctx);
  const media = await readMediaMetadata(ctx.organizationId, mediaId).catch(() => null);
  if (!media) throw badRequest("receipt_media_not_found", "That file was not found. Attach the receipt to the conversation again.");
  const owner = obj(media.owner);
  if (text(owner.type) !== "assistant_user") return { mediaId };
  if (text(owner.id) !== auth.userId) throw forbidden("receipt_media_reuse_forbidden", "This attachment belongs to someone else's conversation.");
  // A copy in the person's receipts, so the receipt carries receipt privacy and not the conversation's.
  const file = await readMediaFile(ctx.organizationId, mediaId, "original");
  return { bytes: file.bytes, fileName: file.fileName, contentType: file.contentType };
}

export async function fileReceiptForAgent(ctx: PublicationContext, input: z.infer<typeof fileInput>, idempotencyKey: string) {
  const auth = person(ctx);
  requireReceiptUploadAccess(auth);
  const projectId = text(input.project_id || ctx.projectId);
  const office = canManageProjectReceipts(auth);
  // Someone in the field attaches a receipt only to a project they are assigned to, as the crew app does.
  if (projectId && !office && !(await assignedProjectIdsForUser(ctx.organizationId, auth.userId)).has(projectId)) {
    throw forbidden("crew_project_forbidden", "This receipt can only be attached to a project you are assigned to.");
  }
  const upload: ReceiptUploadInput = {
    ...(await receiptSource(ctx, input.media_id)),
    ...(office ? { projectId } : {}),
    ...(input.title ? { title: input.title } : {}),
    ...(input.total_cents !== undefined ? { totalCents: input.total_cents } : {}),
    ...(input.purchase_date ? { purchaseDate: input.purchase_date } : {}),
    ...(input.purchase_time ? { purchaseTime: input.purchase_time } : {}),
    metadata: { source_surface: "assistant", source_media_id: input.media_id },
    idempotencyKey
  };
  const result = await createReceiptFromUpload(ctx.organizationId, office ? projectId : "", upload, auth);
  let receipt = obj(result.receipt);
  await recordPaymentEvent(ctx.organizationId, result.created ? "receipt.uploaded" : "receipt.upload_deduplicated", {
    project_id: text(receipt.project_id), receipt_id: text(receipt.id), total_cents: Number(receipt.total_cents || 0),
    owner: obj(receipt.owner), media_id: text(obj(receipt.file).media_id), source: "assistant"
  }, auth);
  if (projectId && !office && text(receipt.project_id) !== projectId) {
    receipt = await associateReceiptWithProject(ctx.organizationId, text(receipt.id), projectId, auth, { source: "assistant" });
  }
  let reimbursementError: JsonObject | null = null;
  if (input.reimbursement && !text(obj(receipt.reimbursement_request).id)) {
    try {
      receipt = obj((await submitReimbursementRequest(ctx.organizationId, text(receipt.id), { funding_source: input.reimbursement.funding_source, project_id: projectId, note: text(input.reimbursement.note) }, auth)).receipt);
    } catch (error) {
      // The receipt is filed either way; say why the request was not made (no permission, total unread).
      reimbursementError = { code: text((error as { code?: unknown }).code) || "reimbursement_failed", message: error instanceof Error ? error.message : "The reimbursement request failed." };
    }
  }
  return { receipt: receiptBrief(receipt), created: result.created === true, ...(reimbursementError ? { reimbursement_error: reimbursementError } : {}) };
}

const listInput = z.object({
  project_id: z.string().trim().max(200).optional().describe("Receipts of one project (people who keep the receipt library)."),
  everyone: z.boolean().optional().describe("Every receipt in the organization, not only the person's own (people who keep the receipt library)."),
  status: z.string().trim().max(40).optional().describe("processing, needs_review, ready, applied or void."),
  limit: z.number().int().min(1).max(100).optional()
}).strict();

export async function listReceiptsForAgent(ctx: PublicationContext, input: z.infer<typeof listInput>) {
  const auth = person(ctx);
  requireReceiptUploadAccess(auth);
  const manager = canManageOrganizationReceipts(auth);
  const projectId = text(input.project_id || ctx.projectId);
  const rows = manager && projectId ? await listProjectReceipts(ctx.organizationId, projectId)
    : manager && input.everyone ? await listReceiptsForAssociation(ctx.organizationId, "organization", ctx.organizationId)
    : await listReceiptsForAssociation(ctx.organizationId, "organization_user", auth.userId);
  const filtered = rows.filter((row) => (!input.status || text(row.status) === input.status) && (!projectId || text(row.project_id) === projectId));
  return { receipts: filtered.slice(0, input.limit || 25).map(receiptBrief), count: filtered.length };
}

const requestInput = z.object({
  funding_source: z.enum(["personal", "company_card"]).describe("personal: paid with their own money, asking to be paid back. company_card: nothing is owed."),
  project_id: z.string().trim().max(200).optional().describe("A project the person is assigned to."),
  amount_cents: z.number().int().min(1).optional().describe("Only when it differs from the receipt total."),
  note: z.string().trim().max(1000).optional()
}).strict();

const patchInput = z.object({
  title: z.string().trim().max(300).optional(),
  total_cents: z.number().int().min(0).optional(),
  currency: z.string().trim().min(3).max(8).optional(),
  purchase_date: z.string().trim().max(40).optional(),
  purchase_time: z.string().trim().max(40).optional()
}).strict();

const assignInput = z.object({ project_id: z.string().trim().max(200).describe("Empty for a cost of the company itself, on no project.") }).strict();

const categorizeInput = z.object({
  target_keys: z.array(z.string().trim().min(1).max(400)).min(1).max(20).describe("Expense lists from receipts.expenseLists for the receipt's project (or its suggested_expense_lists)."),
  accepted_suggestion: z.boolean().optional().describe("true when these are the receipt's own suggested lists.")
}).strict();

const expenseListsInput = z.object({ project_id: z.string().trim().max(200).describe("Empty for the categories of a cost on no project.") }).strict();

export async function expenseListsForAgent(ctx: PublicationContext, input: z.infer<typeof expenseListsInput>) {
  if (ctx.projectId && input.project_id !== ctx.projectId) throw forbidden("publication_project_denied", "The requested project is outside this execution context.");
  const summary: JsonObject = input.project_id ? await projectExpenseSummary(ctx.organizationId, input.project_id) : { targets: await companyCategoryTargets(ctx.organizationId, "") };
  const lists = [...list(summary.targets), ...list(summary.category_targets)].map(obj).map((target) => ({
    target_key: text(target.target_key), title: text(target.title), resource_type: text(target.resource_type), projected_cents: Number(target.projected_cents || 0), actual_cents: Number(target.actual_cents || 0)
  })).filter((target) => target.target_key);
  return { project_id: input.project_id, expense_lists: lists };
}

function action(def: Pick<ActionDefinition, "id" | "description" | "effect" | "policy"> & { input: z.ZodTypeAny; run: (ctx: PublicationContext, target: TargetRef, input: never, key: string) => Promise<unknown> }) {
  registerAction({
    id: def.id, version: "1", implementation: backendImplementationDigest(), domain: "receipts", description: def.description,
    inputSchema: json(def.input), outputSchema: { type: "object" }, effect: def.effect, executionKinds: ["api", "agent"],
    idempotency: def.effect === "read" ? "none" : "required", policy: def.policy,
    validateInput: (value) => { def.input.parse(value); },
    execute: (ctx, target, value, execution) => def.run(ctx, target, def.input.parse(value) as never, execution.idempotencyKey || execution.receiptId)
  });
}

let registered = false;
export function registerReceiptPublication() {
  if (registered) return; registered = true;
  action({
    id: "receipts.file", effect: "write", policy: policy(), input: fileInput,
    description: "Files one receipt or invoice for the person, from a picture or PDF they attached in this conversation (one call per receipt). The document is read for its vendor, total, date and lines; give title or total only when the person said them. With project_id it is attached to that project and its expense lists are suggested. With reimbursement it also asks the office to pay the person back (never approved here). Needs receipt upload access (crew.receipts.upload) or access to every project. Report each receipt's title and total, and say when duplicate_of_receipt_id shows it was filed before.",
    run: (ctx, _target, input: z.infer<typeof fileInput>, key) => fileReceiptForAgent(ctx, input, key)
  });
  action({
    id: "receipts.list", effect: "read", policy: policy(), input: listInput,
    description: "Lists the person's own receipts, newest first, with status, total, project and reimbursement status. People who keep the receipt library can list a project's receipts or everyone's.",
    run: (ctx, _target, input: z.infer<typeof listInput>) => listReceiptsForAgent(ctx, input)
  });
  action({
    id: "receipts.reimbursement.request", effect: "write", policy: receiptTarget(""), input: requestInput,
    description: "Asks the office to pay the person back for a receipt they uploaded (target.id is the receipt id). Needs the request reimbursements permission (crew.reimbursements.request) and only works on the person's own receipt. The office approves or declines it in Receipts; this never approves.",
    run: async (ctx, target, input: z.infer<typeof requestInput>) => {
      const result = await submitReimbursementRequest(ctx.organizationId, text(target.id), { ...input }, person(ctx));
      return { receipt: receiptBrief(obj(result.receipt)) };
    }
  });
  action({
    id: "receipts.receipt.update", effect: "write", policy: receiptTarget("manage_project_billing"), input: patchInput,
    description: "Corrects what was read from a receipt (title, total, currency, purchase date or time) for the office (target.id is the receipt id). Needs manage_project_billing.",
    run: async (ctx, target, input: z.infer<typeof patchInput>) => ({ receipt: receiptBrief(await patchReceipt(ctx.organizationId, text(target.id), { ...input }, person(ctx))) })
  });
  action({
    id: "receipts.receipt.assignProject", effect: "write", policy: receiptTarget("manage_project_billing"), input: assignInput,
    description: "Puts a receipt on a project, moves it to another one, or takes it off its project (target.id is the receipt id). An accepted receipt stays accepted and its cost moves with it. Needs manage_project_billing.",
    run: async (ctx, target, input: z.infer<typeof assignInput>) => {
      const receipt = await associateReceiptWithProject(ctx.organizationId, text(target.id), input.project_id, person(ctx), { source: "assistant" }, { from: "office" });
      await recordPaymentEvent(ctx.organizationId, "receipt.project_assigned", { project_id: text(receipt.project_id), receipt_id: text(receipt.id), total_cents: Number(receipt.total_cents || 0) }, person(ctx));
      return { receipt: receiptBrief(receipt) };
    }
  });
  action({
    id: "receipts.expenseLists", effect: "read", policy: { ...policy("view_financials"), authorize: (ctx) => { person(ctx); } }, input: expenseListsInput,
    description: "The expense lists of a project a receipt can be put on (target_key, title, projected and actual cost). Needs view_financials.",
    run: (ctx, _target, input: z.infer<typeof expenseListsInput>) => expenseListsForAgent(ctx, input)
  });
  action({
    id: "receipts.receipt.categorize", effect: "write", policy: receiptTarget("manage_project_billing"), input: categorizeInput,
    description: "Accepts a receipt: files it under expense lists or categories so it counts as a cost of its project, or of the company when it is on none (target.id is the receipt id; it needs a total). Needs manage_project_billing. Does not pay anyone back.",
    run: async (ctx, target, input: z.infer<typeof categorizeInput>) => {
      const receipt = await applyReceiptAttribution(ctx.organizationId, text(target.id), { ...input }, person(ctx));
      await recordPaymentEvent(ctx.organizationId, "receipt.applied", { project_id: text(receipt.project_id), receipt_id: text(receipt.id), total_cents: Number(receipt.total_cents || 0), target_keys: receipt.attributed_target_keys }, person(ctx));
      return { receipt: receiptBrief(receipt) };
    }
  });
}
