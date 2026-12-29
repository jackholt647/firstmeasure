import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, notFound } from "../platform/errors.js";
import { withProjectDocumentLock } from "../platform/project_document_mutation.js";
import { listDocuments, readDocument, readMediaFile, upsertDocument, type JsonObject } from "../platform/storage.js";
import { emitWorkEvent } from "../work/engine.js";
import { assertAttached, billAttachmentSchema, billProject, categoryOf, costDay, costTargets, storeCostFile, targetKeys, vendorFields, vendorSchema } from "./bills.js";
import { builtInExpenseCategories, PAYMENT_EXPENSE_ITEM_COLLECTION, PAYMENT_EXPENSE_OVERRIDE_COLLECTION, PAYMENT_RECEIPT_COLLECTION } from "./expenses.js";
import { assertDayCame, cents, changeRecord, day, list, object, text, view } from "./project_money.js";
import { organizationCalendar } from "./receivable_lines.js";
import { patchProjectFinancialRefs, recordPaymentEvent } from "./storage.js";

/**
 * Expenses (docs/architecture/payments.md, "Expenses"): a cost that is already paid, with or without a project. They are
 * the project's additional expenses (`payment_expense_items`) with who, when and how; one with no amount spent yet is a
 * planned cost, as before.
 */
const id = z.string().trim().min(1).max(200);
const amount = z.number().int().min(1).max(1_000_000_000);
const fields = {
  vendor: vendorSchema.optional(), category: z.string().trim().max(120).optional(), project_id: z.string().trim().max(200).optional(), expense_date: z.string().trim().max(40).optional(),
  method: z.string().trim().max(80).optional(), reference: z.string().trim().max(120).optional(), memo: z.string().trim().max(4000).optional(), expense_target_keys: targetKeys.optional()
};
export const createExpenseSchema = z.object({ amount_cents: amount, ...fields, request_id: id.optional() }).strict();
export const updateExpenseSchema = z.object({ amount_cents: amount.optional(), ...fields }).strict();
export type ExpenseInput = z.infer<typeof createExpenseSchema>;

const noon = (value: string) => value ? `${value}T12:00:00.000Z` : "";
const isVoid = (expense: JsonObject) => ["archived", "void"].includes(text(expense.status));

function expenseView(expense: JsonObject, receipts: JsonObject[]): JsonObject {
  const filed = receipts.reduce((sum, receipt) => sum + cents(receipt.total_cents), 0), spent = receipts.length ? filed : expense.actual_override_cents == null ? null : cents(expense.actual_override_cents);
  const vendor = object(expense.vendor), method = object(expense.method);
  return {
    id: text(expense.id), revision: expense.revision, project_id: text(expense.project_id), branch_id: text(expense.branch_id) || "default", title: text(expense.title),
    vendor: { id: text(vendor.id), name: text(vendor.name) }, category: text(expense.category || expense.resource_type) || "other", expense_date: day(expense.spent_at || expense.created_at),
    method: text(method.type), reference: text(method.reference), memo: text(expense.notes), amount_cents: spent ?? cents(expense.projected_cents),
    state: isVoid(expense) ? "void" : spent === null ? "planned" : "paid", receipt_ids: receipts.map((receipt) => text(receipt.id)),
    expense_target_keys: list(expense.expense_target_keys).map(text), attachments: list(expense.attachments).map(object), created_at: expense.created_at, updated_at: expense.updated_at, created_by_user_id: text(expense.created_by_user_id)
  };
}

const targetOf = (expenseId: string) => `supplemental_expense:${expenseId}`;
/** The counted receipts filed under an expense: they are what it came to. */
async function filedReceipts(orgId: string, expenseId: string) {
  return (await listDocuments(orgId, PAYMENT_RECEIPT_COLLECTION)).map(view)
    .filter((receipt) => text(receipt.status) === "applied" && list(receipt.attributed_target_keys || receipt.target_keys || object(receipt.attribution).target_keys).map(text).includes(targetOf(expenseId)));
}

async function readStored(orgId: string, expenseId: string) {
  const document = await readDocument(orgId, PAYMENT_EXPENSE_ITEM_COLLECTION, expenseId).catch(() => null);
  if (!document) throw notFound("expense_not_found", "This expense was not found.");
  return view(document);
}
export async function readExpense(orgId: string, expenseId: string) {
  const expense = await readStored(orgId, expenseId);
  return expenseView(expense, await filedReceipts(orgId, expenseId));
}

const expenseLock = <T>(orgId: string, expenseId: string, work: () => Promise<T>) => withProjectDocumentLock(orgId, `\u0000expense:${expenseId}`, work);
const changeExpense = (orgId: string, expenseId: string, ctx: PlatformAuthContext, change: (expense: JsonObject) => JsonObject) => changeRecord(orgId, PAYMENT_EXPENSE_ITEM_COLLECTION, expenseId,
  (next) => ({ kind: "payment_expense_item", project_id: text(next.project_id), resource_type: text(next.resource_type) }), (expense) => ({ ...change(expense), updated_by_user_id: ctx.userId }));

const resourceOf = (category: string) => builtInExpenseCategories()[category]?.resource_type || "other";
const named = (vendor: ExpenseInput["vendor"]) => !!text(vendor?.id || vendor?.name);

/** Records an expense that was paid. A repeat with the same `request_id` answers with the first one. */
export async function createExpense(orgId: string, input: ExpenseInput, ctx: PlatformAuthContext) {
  const requestId = text(input.request_id);
  const expenseId = `expense_item_${requestId ? createHash("sha256").update(`expense\u0000${requestId}`).digest("hex").slice(0, 24) : randomBytes(12).toString("hex")}`;
  return expenseLock(orgId, expenseId, async () => {
    if (requestId && await readDocument(orgId, PAYMENT_EXPENSE_ITEM_COLLECTION, expenseId).catch(() => null)) return { expense: await readExpense(orgId, expenseId), created: false };
    const projectId = text(input.project_id), project = await billProject(orgId, projectId), branchId = text(project.branch_id || ctx.branchId) || "default";
    const vendor = named(input.vendor) ? (await vendorFields(orgId, input.vendor!)).vendor : { id: "", name: "" }, category = await categoryOf(orgId, branchId, input.category);
    await assertDayCame(orgId, input.expense_date, "expense");
    const spentOn = costDay(input.expense_date, "date") || (await organizationCalendar(orgId)).today, targets = await costTargets(orgId, projectId, input.expense_target_keys || []);
    const now = new Date().toISOString();
    await upsertDocument(orgId, PAYMENT_EXPENSE_ITEM_COLLECTION, {
      id: expenseId,
      data: {
        schema_version: 1, id: expenseId, organization_id: orgId, branch_id: branchId, project_id: projectId, title: vendor.name ? "" : text(input.memo).slice(0, 120), vendor, category, resource_type: resourceOf(category),
        projected_cents: 0, actual_override_cents: input.amount_cents, currency: "USD", spent_at: noon(spentOn), method: { type: text(input.method), reference: text(input.reference) }, notes: text(input.memo),
        expense_target_keys: targets, attachments: [], status: "active", metadata: {}, created_by_user_id: ctx.userId, updated_by_user_id: ctx.userId, created_at: now, updated_at: now
      },
      metadata: { kind: "payment_expense_item", project_id: projectId, resource_type: resourceOf(category) }
    }, { replace: true, createOnly: true });
    await recordPaymentEvent(orgId, "project_expense.created", { project_id: projectId, expense_id: expenseId, amount_cents: input.amount_cents }, ctx);
    if (projectId) {
      await emitWorkEvent({
        organization_id: orgId, branch_id: branchId, project_id: projectId, type: "expense.recorded", idempotency_key: `expense.recorded:${expenseId}`,
        payload: { expense_id: expenseId, kind: "supplemental_expense", title: vendor.name || text(input.memo).slice(0, 120), resource_type: resourceOf(category), projected_cents: 0, actual_cents: input.amount_cents }, context: { actor_user_id: ctx.userId }
      });
      await patchProjectFinancialRefs(orgId, projectId);
    }
    return { expense: await readExpense(orgId, expenseId), created: true };
  });
}

/** An amount entered for this expense on the job's cost list would stand over the one saved here. */
async function dropTypedAmount(orgId: string, expenseId: string) {
  for (const row of (await listDocuments(orgId, PAYMENT_EXPENSE_OVERRIDE_COLLECTION)).map(view)) {
    if (text(row.target_key) !== targetOf(expenseId) || row.active === false) continue;
    await changeRecord(orgId, PAYMENT_EXPENSE_OVERRIDE_COLLECTION, text(row.id), (next) => ({ kind: "payment_expense_override", project_id: text(next.project_id), target_key: text(next.target_key) }), (current) => ({ ...current, active: false, actual_cents: null }));
  }
}

export async function updateExpense(orgId: string, expenseId: string, input: z.infer<typeof updateExpenseSchema>, ctx: PlatformAuthContext) {
  return expenseLock(orgId, expenseId, async () => {
    const first = await readStored(orgId, expenseId), receipts = await filedReceipts(orgId, expenseId);
    if (isVoid(first)) throw badRequest("expense_void", "This expense is void.");
    const projectId = input.project_id === undefined ? text(first.project_id) : text(input.project_id), moved = projectId !== text(first.project_id);
    if (receipts.length && (moved || (input.amount_cents !== undefined && input.amount_cents !== expenseView(first, receipts).amount_cents))) throw badRequest("expense_has_receipts", "Its receipts say what it came to. Change them instead.");
    const project = input.project_id === undefined ? {} as JsonObject : await billProject(orgId, projectId);
    const vendor = input.vendor === undefined ? null : named(input.vendor) ? (await vendorFields(orgId, input.vendor)).vendor : { id: "", name: "" };
    const category = input.category === undefined ? null : await categoryOf(orgId, text(project.branch_id || first.branch_id) || "default", input.category);
    await assertDayCame(orgId, input.expense_date, "expense");
    const spentOn = input.expense_date === undefined ? "" : costDay(input.expense_date, "date");
    // The lists it was filed under belong to the project it leaves.
    const targets = input.expense_target_keys !== undefined ? await costTargets(orgId, projectId, input.expense_target_keys) : moved ? [] : null;
    if (targets?.includes(targetOf(expenseId))) throw badRequest("invalid_expense_targets", "An expense cannot pay for itself.");
    const { before, after } = await changeExpense(orgId, expenseId, ctx, (expense) => ({
      ...expense, ...(input.amount_cents !== undefined ? { actual_override_cents: input.amount_cents } : {}), ...(vendor ? { vendor } : {}), ...(category !== null ? { category, resource_type: resourceOf(category) } : {}),
      ...(spentOn ? { spent_at: noon(spentOn) } : {}), ...(input.memo !== undefined ? { notes: text(input.memo) } : {}), ...(targets ? { expense_target_keys: targets } : {}),
      ...(input.method !== undefined || input.reference !== undefined ? { method: { ...object(expense.method), ...(input.method !== undefined ? { type: text(input.method) } : {}), ...(input.reference !== undefined ? { reference: text(input.reference) } : {}) } } : {}),
      ...(moved ? { project_id: projectId, ...(projectId ? { branch_id: text(project.branch_id) || "default" } : {}) } : {})
    }));
    if (input.amount_cents !== undefined) await dropTypedAmount(orgId, expenseId);
    await recordPaymentEvent(orgId, "project_expense.updated", { project_id: text(after.project_id), expense_id: expenseId, fields: Object.keys(input), amount_cents: cents(after.actual_override_cents) }, ctx);
    for (const affected of new Set([text(before.project_id), text(after.project_id)])) if (affected) await patchProjectFinancialRefs(orgId, affected);
    return readExpense(orgId, expenseId);
  });
}

export async function voidExpense(orgId: string, expenseId: string, ctx: PlatformAuthContext) {
  return expenseLock(orgId, expenseId, async () => {
    const expense = await readStored(orgId, expenseId);
    if (!isVoid(expense)) {
      if ((await filedReceipts(orgId, expenseId)).length) throw badRequest("expense_has_receipts", "Receipts are filed under this expense. Void or move them first.");
      const now = new Date().toISOString();
      await changeExpense(orgId, expenseId, ctx, (current) => ({ ...current, status: "archived", voided_at: now, voided_by_user_id: ctx.userId }));
      await recordPaymentEvent(orgId, "project_expense.voided", { project_id: text(expense.project_id), expense_id: expenseId }, ctx);
      if (text(expense.project_id)) await patchProjectFinancialRefs(orgId, text(expense.project_id));
    }
    return readExpense(orgId, expenseId);
  });
}

export async function attachExpenseFile(orgId: string, expenseId: string, input: z.infer<typeof billAttachmentSchema>, ctx: PlatformAuthContext) {
  const file = await storeCostFile(orgId, await readStored(orgId, expenseId), "expense", input, ctx);
  await changeExpense(orgId, expenseId, ctx, (current) => ({ ...current, attachments: [...list(current.attachments), file] }));
  return { file, expense: await readExpense(orgId, expenseId) };
}
export async function readExpenseAttachment(orgId: string, expenseId: string, mediaId: string) {
  assertAttached(await readStored(orgId, expenseId), mediaId);
  return readMediaFile(orgId, mediaId);
}
export async function removeExpenseAttachment(orgId: string, expenseId: string, mediaId: string, ctx: PlatformAuthContext) {
  assertAttached(await readStored(orgId, expenseId), mediaId);
  await changeExpense(orgId, expenseId, ctx, (current) => ({ ...current, attachments: list(current.attachments).filter((file) => text(object(file).media_id) !== mediaId) }));
  return readExpense(orgId, expenseId);
}
