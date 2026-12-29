import { createHash } from "node:crypto";
import { z } from "zod";

import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, notFound } from "../platform/errors.js";
import { isRevisionConflict, withProjectDocumentLock } from "../platform/project_document_mutation.js";
import { readDocument, readMediaFile, upsertDocument, type JsonObject } from "../platform/storage.js";
import { emitWorkEvent } from "../work/engine.js";
import { billAttachmentSchema, billProject, categoryOf, storeCostFile, vendorFields, vendorSchema } from "./bills.js";
import { assertExpenseTargetKeys, PAYMENT_EXPENSE_ITEM_COLLECTION } from "./expenses.js";
import { cents, day, list, object, text, view } from "./project_money.js";
import { organizationCalendar } from "./receivable_lines.js";
import { patchProjectFinancialRefs, recordPaymentEvent } from "./storage.js";

/**
 * Expenses (docs/architecture/payments.md, "Expenses"): money already spent, with or without a project, kept in the
 * same store as a project's planned costs. `actual_override_cents` is what was spent; one that is only planned has none.
 */
const id = z.string().trim().min(1).max(200);
const amount = z.number().int().min(1).max(1_000_000_000);
const fields = {
  category: z.string().trim().max(120).optional(), expense_date: z.string().trim().max(40).optional(), method: z.string().trim().max(80).optional(),
  memo: z.string().trim().max(4000).optional(), project_id: z.string().trim().max(200).optional(), expense_target_keys: z.array(z.string().trim().min(1).max(400)).max(20).optional()
};
export const createExpenseSchema = z.object({ vendor: vendorSchema, amount_cents: amount, ...fields, request_id: id.optional() }).strict();
export const updateExpenseSchema = z.object({ vendor: vendorSchema.optional(), amount_cents: amount.optional(), ...fields }).strict();

/** The four kinds of cost a project's costs are grouped by. */
const RESOURCE: Record<string, string> = { material_order: "material", labor: "labor" };
const CATEGORY: Record<string, string> = { material: "material_order", labor: "labor" };

function expenseView(expense: JsonObject): JsonObject {
  const vendor = object(expense.vendor), spent = expense.actual_override_cents;
  return {
    id: text(expense.id), revision: expense.revision, project_id: text(expense.project_id), branch_id: text(expense.branch_id) || "default", title: text(expense.title),
    vendor: { id: text(vendor.id), name: text(vendor.name) }, amount_cents: cents(spent ?? expense.projected_cents), expense_date: day(expense.spent_at) || day(expense.created_at),
    category: text(expense.category) || CATEGORY[text(expense.resource_type)] || "other", method: text(expense.method), memo: text(expense.notes), expense_target_keys: list(expense.expense_target_keys).map(text),
    attachments: list(expense.attachments).map(object), state: ["void", "archived"].includes(text(expense.status)) ? "void" : spent == null ? "planned" : "paid",
    created_at: expense.created_at, updated_at: expense.updated_at, created_by_user_id: text(expense.created_by_user_id)
  };
}

async function readItem(orgId: string, expenseId: string) {
  const document = await readDocument(orgId, PAYMENT_EXPENSE_ITEM_COLLECTION, expenseId).catch(() => null);
  if (!document) throw notFound("expense_not_found", "This expense was not found.");
  return view(document);
}
export const readExpense = async (orgId: string, expenseId: string) => expenseView(await readItem(orgId, expenseId));

function spentOn(value: unknown) {
  const result = day(value);
  if (text(value) && !result) throw badRequest("expense_date_invalid", "Choose a valid date.");
  return result;
}

const about = (expense: JsonObject) => ({ kind: "payment_expense_item", project_id: text(expense.project_id), resource_type: text(expense.resource_type) });
const locked = <T>(orgId: string, expenseId: string, work: () => Promise<T>) => withProjectDocumentLock(orgId, `\u0000expense:${expenseId}`, work);

export async function createExpense(orgId: string, input: z.infer<typeof createExpenseSchema>, ctx: PlatformAuthContext) {
  const requestId = text(input.request_id), expenseId = `expense_item_${createHash("sha256").update(`expense\u0000${orgId}\u0000${requestId || crypto.randomUUID()}`).digest("hex").slice(0, 24)}`;
  return locked(orgId, expenseId, async () => {
    if (requestId && await readDocument(orgId, PAYMENT_EXPENSE_ITEM_COLLECTION, expenseId).catch(() => null)) return { expense: await readExpense(orgId, expenseId), created: false };
    const projectId = text(input.project_id), project = await billProject(orgId, projectId), branchId = text(project.branch_id || ctx.branchId) || "default";
    const { vendor } = await vendorFields(orgId, input.vendor), category = await categoryOf(orgId, branchId, input.category), spent = spentOn(input.expense_date) || (await organizationCalendar(orgId)).today;
    const keys = input.expense_target_keys?.length ? await assertExpenseTargetKeys(orgId, projectId, input.expense_target_keys) : [], now = new Date().toISOString();
    const data: JsonObject = {
      schema_version: 1, id: expenseId, organization_id: orgId, branch_id: branchId, project_id: projectId, title: "", vendor, category, resource_type: RESOURCE[category] || "other",
      projected_cents: 0, actual_override_cents: input.amount_cents, currency: "USD", spent_at: spent, method: text(input.method), notes: text(input.memo), expense_target_keys: keys,
      attachments: [], status: "active", metadata: {}, created_by_user_id: ctx.userId, updated_by_user_id: ctx.userId, created_at: now, updated_at: now
    };
    await upsertDocument(orgId, PAYMENT_EXPENSE_ITEM_COLLECTION, { id: expenseId, data, metadata: about(data) }, { replace: true });
    await recordPaymentEvent(orgId, "project_expense.created", { project_id: projectId, expense_id: expenseId, amount_cents: input.amount_cents }, ctx);
    await emitWorkEvent({
      organization_id: orgId, branch_id: branchId, project_id: projectId, type: "expense.recorded", idempotency_key: `expense.recorded:${expenseId}`,
      payload: { expense_id: expenseId, kind: "supplemental_expense", title: vendor.name, resource_type: data.resource_type, projected_cents: 0, actual_cents: input.amount_cents }, context: { actor_user_id: ctx.userId }
    });
    await patchProjectFinancialRefs(orgId, projectId);
    return { expense: await readExpense(orgId, expenseId), created: true };
  });
}

/** Saves a change only over the copy it was made from; `change` checks it again when someone saved first. */
async function changeItem(orgId: string, expenseId: string, ctx: PlatformAuthContext, change: (expense: JsonObject) => JsonObject) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const before = await readItem(orgId, expenseId);
    if (["void", "archived"].includes(text(before.status))) throw badRequest("expense_void", "This expense is void.");
    const { revision, ...after } = { ...change(before) };
    try {
      await upsertDocument(orgId, PAYMENT_EXPENSE_ITEM_COLLECTION, {
        id: expenseId, data: { ...after, updated_by_user_id: ctx.userId, updated_at: new Date().toISOString() }, expected_revision: Number(before.revision), metadata: about(after)
      }, { replace: true });
      return { before, after: after as JsonObject };
    } catch (error) { if (!isRevisionConflict(error)) throw error; }
  }
  throw conflict("expense_changed", "This expense changed while it was being saved. Try again.");
}

export async function updateExpense(orgId: string, expenseId: string, input: z.infer<typeof updateExpenseSchema>, ctx: PlatformAuthContext) {
  return locked(orgId, expenseId, async () => {
    const first = await readItem(orgId, expenseId), projectId = input.project_id === undefined ? text(first.project_id) : text(input.project_id);
    const project = input.project_id === undefined ? {} as JsonObject : await billProject(orgId, projectId), vendor = input.vendor ? (await vendorFields(orgId, input.vendor)).vendor : null;
    const category = input.category === undefined ? null : await categoryOf(orgId, text(project.branch_id || first.branch_id) || "default", input.category);
    const keys = input.expense_target_keys?.length ? await assertExpenseTargetKeys(orgId, projectId, input.expense_target_keys) : input.expense_target_keys;
    const spent = input.expense_date === undefined ? "" : spentOn(input.expense_date);
    const { before, after } = await changeItem(orgId, expenseId, ctx, (expense) => ({
      ...expense, ...(vendor ? { vendor } : {}), ...(input.amount_cents !== undefined ? { actual_override_cents: input.amount_cents } : {}), ...(spent ? { spent_at: spent } : {}),
      ...(category !== null ? { category, resource_type: RESOURCE[category] || "other" } : {}), ...(input.method !== undefined ? { method: text(input.method) } : {}), ...(input.memo !== undefined ? { notes: text(input.memo) } : {}),
      // The cost lines it was filed under belong to the project it leaves.
      ...(projectId !== text(expense.project_id) ? { project_id: projectId, expense_target_keys: [], ...(projectId ? { branch_id: text(project.branch_id) || "default" } : {}) } : {}), ...(keys ? { expense_target_keys: keys } : {})
    }));
    await recordPaymentEvent(orgId, "project_expense.updated", { project_id: text(after.project_id), expense_id: expenseId, fields: Object.keys(input) }, ctx);
    for (const affected of new Set([text(before.project_id), text(after.project_id)])) await patchProjectFinancialRefs(orgId, affected);
    return readExpense(orgId, expenseId);
  });
}

export async function voidExpense(orgId: string, expenseId: string, ctx: PlatformAuthContext) {
  return locked(orgId, expenseId, async () => {
    if (["void", "archived"].includes(text((await readItem(orgId, expenseId)).status))) return readExpense(orgId, expenseId);
    const { after } = await changeItem(orgId, expenseId, ctx, (expense) => ({ ...expense, status: "void" }));
    await recordPaymentEvent(orgId, "project_expense.voided", { project_id: text(after.project_id), expense_id: expenseId }, ctx);
    await patchProjectFinancialRefs(orgId, text(after.project_id));
    return readExpense(orgId, expenseId);
  });
}

export async function attachExpenseFile(orgId: string, expenseId: string, input: z.infer<typeof billAttachmentSchema>, ctx: PlatformAuthContext) {
  const expense = await readItem(orgId, expenseId), projectId = text(expense.project_id);
  const file = await storeCostFile(orgId, list(expense.attachments), input, { source: "expense_attachment", expense_id: expenseId, ...(projectId ? { project_id: projectId } : {}) }, ctx);
  const kept = { ...file, url: `/v1/payments/organizations/${encodeURIComponent(orgId)}/expenses/${encodeURIComponent(expenseId)}/attachments/${encodeURIComponent(file.media_id)}` };
  await changeItem(orgId, expenseId, ctx, (current) => ({ ...current, attachments: [...list(current.attachments), kept] }));
  return { file: kept, expense: await readExpense(orgId, expenseId) };
}

async function attachedFile(orgId: string, expenseId: string, mediaId: string) {
  if (!list((await readItem(orgId, expenseId)).attachments).some((file) => text(object(file).media_id) === mediaId)) throw notFound("expense_attachment_not_found", "This file is not attached to the expense.");
}
export async function readExpenseAttachment(orgId: string, expenseId: string, mediaId: string) {
  await attachedFile(orgId, expenseId, mediaId);
  return readMediaFile(orgId, mediaId);
}
/** Takes a file off an expense. The file itself is kept with the organization's media. */
export async function removeExpenseAttachment(orgId: string, expenseId: string, mediaId: string, ctx: PlatformAuthContext) {
  await attachedFile(orgId, expenseId, mediaId);
  await changeItem(orgId, expenseId, ctx, (current) => ({ ...current, attachments: list(current.attachments).filter((file) => text(object(file).media_id) !== mediaId) }));
  return readExpense(orgId, expenseId);
}
