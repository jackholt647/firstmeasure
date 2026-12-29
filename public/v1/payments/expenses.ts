import { libraryEntries } from "../config-library/library.js";
import { EXPENSE_CATEGORY, type ExpenseCategoryDefault } from "../config-library/kinds/expense_category.js";
import { createHash, randomBytes } from "node:crypto";

import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, notFound } from "../platform/errors.js";
import { listDocuments, listProjectDocuments, readBranchModule, readDocument, upsertDocument, type JsonObject } from "../platform/storage.js";
import { listPayrollProjectAccruals } from "../payroll/storage.js";
import { emitWorkEvent } from "../work/engine.js";

export const PAYMENT_EXPENSE_ITEM_COLLECTION = "payment_expense_items";
export const PAYMENT_EXPENSE_OVERRIDE_COLLECTION = "payment_expense_overrides";
export const PAYMENT_RECEIPT_COLLECTION = "payment_receipts";

export type ExpenseCategory = { id: string; label: string; hidden: boolean; built_in: boolean };

const EXPENSE_SCHEMA_VERSION = 2;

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

function generatedId(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}${randomBytes(5).toString("hex")}`;
}

function documentData(doc: unknown) {
  return asObject(asObject(doc).data);
}

function documentView(doc: unknown): JsonObject {
  const source = asObject(doc);
  const data = documentData(doc);
  return {
    ...data,
    id: cleanText(data.id || source.id),
    revision: Number(source.revision || data.revision || 0),
    created_at: cleanText(source.created_at || data.created_at),
    updated_at: cleanText(source.updated_at || data.updated_at)
  };
}

function receiptDocumentView(doc: unknown): JsonObject {
  const receipt = documentView(doc);
  const extraction = asObject(receipt.extraction);
  const overrides = asObject(receipt.user_overrides);
  return {
    ...receipt,
    title: cleanText(overrides.title || extraction.title || asObject(receipt.file).file_name || "Receipt"),
    total_cents: Object.prototype.hasOwnProperty.call(overrides, "total_cents") ? integerCents(overrides.total_cents) : integerCents(extraction.total_cents),
    currency: cleanText(overrides.currency || extraction.currency || "USD").toUpperCase(),
    purchase_date: cleanText(overrides.purchase_date || extraction.purchase_date),
    purchase_time: cleanText(overrides.purchase_time || extraction.purchase_time),
    purchase_timezone: cleanText(overrides.purchase_timezone || extraction.purchase_timezone)
  };
}

function integerCents(value: unknown, fallback = 0) {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.max(0, Math.round(amount)) : fallback;
}

function dollarsToCents(value: unknown) {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.max(0, Math.round(amount * 100)) : 0;
}

function moneyInputCents(input: JsonObject, fallback = 0) {
  if (Number.isFinite(Number(input.amount_cents))) return Math.max(0, Math.round(Number(input.amount_cents)));
  if (Number.isFinite(Number(input.actual_cents))) return Math.max(0, Math.round(Number(input.actual_cents)));
  if (Number.isFinite(Number(input.projected_cents))) return Math.max(0, Math.round(Number(input.projected_cents)));
  if (Number.isFinite(Number(input.amount))) return Math.max(0, Math.round(Number(input.amount) * 100));
  return fallback;
}

function uniqueText(value: unknown) {
  return [...new Set(asArray(value).map(cleanText).filter(Boolean))];
}

function resourceType(value: unknown) {
  const type = cleanText(value).toLowerCase();
  return ["labor", "equipment"].includes(type) ? type : "material";
}

function listProjectedCents(list: JsonObject) {
  const stored = Number(asObject(list.totals).projected_total);
  if (Number.isFinite(stored)) return dollarsToCents(stored);
  return asArray(list.current_items).map(asObject).reduce((sum, item) => sum + dollarsToCents(item.projected_total), 0);
}

/** What a labor line is: hours paid at a rate, salaried time that costs the job but is not paid out, or anything else priced by the piece. */
function laborLineKind(item: JsonObject) {
  const kind = cleanText(asObject(item.metadata).compensation_kind).toLowerCase();
  return kind === "hourly" || kind === "cost_rate" ? kind : "piece_rate";
}

function lineProjectedCents(item: JsonObject) {
  const explicitTotal = Number(item.projected_total);
  if (Number.isFinite(explicitTotal) && explicitTotal > 0) return dollarsToCents(explicitTotal);
  const quantity = Number(item.quantity);
  const unitPrice = Number(item.projected_unit_price);
  if (Number.isFinite(quantity) && Number.isFinite(unitPrice) && unitPrice > 0) return dollarsToCents(quantity * unitPrice);
  return 0;
}

function assignmentReference(list: JsonObject) {
  const ref = asObject(asObject(list.assignment).work_resource_ref);
  const id = cleanText(ref.id);
  return id ? { kind: cleanText(ref.kind) || "resource_group", id, name: cleanText(ref.name) } : null;
}

/**
 * What a labor list is expected to cost: its own priced lines and nothing
 * else. The lines are written from the assignee's pay sheet
 * (labor/generation.ts) or typed by hand, and each says what it is. Nothing
 * here reads how anyone is paid; what people are paid comes from pay rules.
 */
export function laborListProjection(list: JsonObject) {
  const ref = assignmentReference(list);
  const details: JsonObject[] = [];
  const byKind = { hourly_cents: 0, cost_rate_cents: 0, piece_rate_cents: 0 };
  for (const item of asArray(list.current_items).map(asObject)) {
    const amount = lineProjectedCents(item);
    if (amount <= 0) continue;
    const kind = laborLineKind(item);
    const quantity = Number(item.quantity || 0);
    byKind[`${kind}_cents`] += amount;
    details.push({
      id: `${kind}:${cleanText(item.id)}`,
      kind,
      label: cleanText(item.name || "Labor"),
      quantity,
      ...(cleanText(item.unit).toLowerCase().startsWith("hour") ? { hours: quantity } : {}),
      unit: cleanText(item.unit),
      rate_cents: Number.isFinite(Number(item.projected_unit_price)) ? dollarsToCents(item.projected_unit_price) : 0,
      projected_cents: amount,
      work_resource_ref: ref
    });
  }
  return { work_resource_ref: ref, details, ...byKind, projected_cents: byKind.hourly_cents + byKind.cost_rate_cents + byKind.piece_rate_cents };
}

/** What a material, labor or equipment list is expected to cost. */
export function listPlannedCents(list: JsonObject) {
  return resourceType(list.resource_type) === "labor" ? laborListProjection(list).projected_cents : listProjectedCents(list);
}

function overrideId(projectId: string, targetKey: string) {
  return `expense_override_${createHash("sha256").update(`${projectId}:${targetKey}`).digest("hex").slice(0, 20)}`;
}

export async function listProjectReceipts(orgId: string, projectId: string, options: JsonObject = {}): Promise<JsonObject[]> {
  const docs = await listDocuments(orgId, PAYMENT_RECEIPT_COLLECTION);
  return docs.map(receiptDocumentView)
    .filter((item) => {
      const matchesScope = projectId
        ? cleanText(item.project_id) === projectId
        : options.include_unscoped === true && !cleanText(item.project_id);
      return matchesScope && (options.include_void === true || cleanText(item.status) !== "void");
    })
    .sort((a, b) => cleanText(b.uploaded_at || b.created_at).localeCompare(cleanText(a.uploaded_at || a.created_at)));
}

export async function listReceiptsForAssociation(orgId: string, kindValue: unknown, idValue: unknown, options: JsonObject = {}) {
  const kind = cleanText(kindValue).toLowerCase();
  const id = cleanText(idValue);
  const docs = await listDocuments(orgId, PAYMENT_RECEIPT_COLLECTION);
  return docs.map(documentView).filter((receipt) => {
    if (kind === "organization" && id === orgId) return options.include_void === true || cleanText(receipt.status) !== "void";
    const associations = asArray(receipt.associations).map(asObject);
    const matches = associations.some((association) => cleanText(association.kind).toLowerCase() === kind && cleanText(association.id) === id);
    return matches && (options.include_void === true || cleanText(receipt.status) !== "void");
  }).sort((a, b) => cleanText(b.uploaded_at || b.created_at).localeCompare(cleanText(a.uploaded_at || a.created_at)));
}

export async function readReceipt(orgId: string, receiptId: string) {
  const receipt = documentView(await readDocument(orgId, PAYMENT_RECEIPT_COLLECTION, receiptId));
  if (cleanText(receipt.organization_id) !== orgId) throw notFound("receipt_not_found", "Receipt was not found.");
  return receipt;
}

export async function createSupplementalExpense(orgId: string, projectId: string, input: JsonObject, ctx: PlatformAuthContext) {
  await readDocument(orgId, "projects", projectId);
  const title = cleanText(input.title || input.name);
  if (!title) throw badRequest("expense_title_required", "An expense title is required.");
  const projected = moneyInputCents({ projected_cents: input.projected_cents, amount: input.projected_amount ?? input.amount }, 0);
  const actual = moneyInputCents({ actual_cents: input.actual_cents, amount: input.actual_amount }, 0);
  const actualProvided = Object.prototype.hasOwnProperty.call(input, "actual_cents") || Object.prototype.hasOwnProperty.call(input, "actual_amount");
  if (projected <= 0 && actual <= 0) throw badRequest("expense_amount_required", "Enter a projected or actual expense amount.");
  const currency = cleanText(input.currency || "USD").toUpperCase() || "USD";
  if (currency !== "USD") throw badRequest("unsupported_expense_currency", "Project expense tracking currently requires USD amounts.");
  const now = nowIso();
  const id = generatedId("expense_item");
  const data = {
    schema_version: EXPENSE_SCHEMA_VERSION,
    id,
    organization_id: orgId,
    branch_id: cleanText(input.branch_id || ctx.branchId || "default") || "default",
    project_id: projectId,
    title,
    resource_type: ["material", "labor", "equipment", "other"].includes(cleanText(input.resource_type)) ? cleanText(input.resource_type) : "other",
    projected_cents: projected,
    actual_override_cents: actualProvided ? actual : null,
    currency,
    notes: cleanText(input.notes),
    status: "active",
    metadata: asObject(input.metadata),
    created_by_user_id: ctx.userId,
    updated_by_user_id: ctx.userId,
    created_at: now,
    updated_at: now
  };
  const created = documentView(await upsertDocument(orgId, PAYMENT_EXPENSE_ITEM_COLLECTION, {
    id,
    data,
    metadata: { kind: "payment_expense_item", project_id: projectId, resource_type: data.resource_type }
  }, { replace: true }));
  await emitWorkEvent({
    organization_id: orgId,
    branch_id: data.branch_id,
    project_id: projectId,
    type: "expense.recorded",
    idempotency_key: `expense.recorded:${id}`,
    payload: {
      expense_id: id,
      kind: "supplemental_expense",
      title,
      resource_type: data.resource_type,
      projected_cents: projected,
      ...(actualProvided ? { actual_cents: actual } : {})
    },
    context: { actor_user_id: ctx.userId }
  });
  return created;
}

export async function patchSupplementalExpense(orgId: string, projectId: string, expenseId: string, patch: JsonObject, ctx: PlatformAuthContext) {
  const doc = await readDocument(orgId, PAYMENT_EXPENSE_ITEM_COLLECTION, expenseId);
  const current = documentView(doc);
  if (cleanText(current.project_id) !== projectId) throw notFound("expense_not_found", "Expense was not found.");
  const expectedRevision = Number(patch.expected_revision || 0);
  if (expectedRevision && expectedRevision !== Number(asObject(doc).revision || 0)) throw conflict("expense_revision_conflict", "Expense revision does not match.");
  const next = {
    ...current,
    title: Object.prototype.hasOwnProperty.call(patch, "title") ? cleanText(patch.title) : cleanText(current.title),
    projected_cents: Object.prototype.hasOwnProperty.call(patch, "projected_cents") ? integerCents(patch.projected_cents) : integerCents(current.projected_cents),
    actual_override_cents: Object.prototype.hasOwnProperty.call(patch, "actual_cents") || Object.prototype.hasOwnProperty.call(patch, "actual_override_cents")
      ? (patch.actual_cents == null && patch.actual_override_cents == null ? null : integerCents(patch.actual_cents ?? patch.actual_override_cents))
      : current.actual_override_cents,
    notes: Object.prototype.hasOwnProperty.call(patch, "notes") ? cleanText(patch.notes) : cleanText(current.notes),
    status: cleanText(patch.status || current.status || "active"),
    metadata: Object.prototype.hasOwnProperty.call(patch, "metadata") ? { ...asObject(current.metadata), ...asObject(patch.metadata) } : asObject(current.metadata),
    updated_by_user_id: ctx.userId,
    updated_at: nowIso()
  };
  return documentView(await upsertDocument(orgId, PAYMENT_EXPENSE_ITEM_COLLECTION, {
    id: expenseId,
    expected_revision: expectedRevision || Number(asObject(doc).revision || 0) || undefined,
    data: next,
    metadata: { kind: "payment_expense_item", project_id: projectId, resource_type: cleanText(current.resource_type) }
  }, { replace: true }));
}

export async function setExpenseActualOverride(orgId: string, projectId: string, input: JsonObject, ctx: PlatformAuthContext) {
  const targetKey = cleanText(input.target_key);
  if (!targetKey) throw badRequest("expense_target_required", "An expense target is required.");
  await readDocument(orgId, "projects", projectId);
  await assertExpenseTargetKeys(orgId, projectId, [targetKey]);
  const actualValue = input.actual_cents ?? input.amount_cents;
  const actual = actualValue == null || cleanText(actualValue) === "" ? null : integerCents(actualValue);
  const id = overrideId(projectId, targetKey);
  const currentDoc = await readDocument(orgId, PAYMENT_EXPENSE_OVERRIDE_COLLECTION, id).catch(() => null);
  const current = currentDoc ? documentView(currentDoc) : {};
  const expectedRevision = Number(input.expected_revision || 0);
  if (currentDoc && expectedRevision && expectedRevision !== Number(asObject(currentDoc).revision || 0)) {
    throw conflict("expense_override_revision_conflict", "Expense override revision does not match.");
  }
  const now = nowIso();
  const data = {
    ...current,
    schema_version: EXPENSE_SCHEMA_VERSION,
    id,
    organization_id: orgId,
    project_id: projectId,
    target_key: targetKey,
    actual_cents: actual,
    active: actual != null,
    reason: cleanText(input.reason),
    notes: cleanText(input.notes),
    metadata: { ...asObject(current.metadata), ...asObject(input.metadata) },
    created_by_user_id: cleanText(current.created_by_user_id || ctx.userId),
    updated_by_user_id: ctx.userId,
    created_at: cleanText(current.created_at || now),
    updated_at: now
  };
  return documentView(await upsertDocument(orgId, PAYMENT_EXPENSE_OVERRIDE_COLLECTION, {
    id,
    expected_revision: expectedRevision || Number(asObject(currentDoc).revision || 0) || undefined,
    data,
    metadata: { kind: "payment_expense_override", project_id: projectId, target_key: targetKey }
  }, { replace: true }));
}

function receiptTargets(receipt: JsonObject) {
  return uniqueText(receipt.attributed_target_keys || receipt.target_keys || asObject(receipt.attribution).target_keys);
}

function summaryReceiptView(receiptValue: JsonObject): JsonObject {
  const receipt = asObject(receiptValue);
  const file = asObject(receipt.file);
  const uploader = asObject(receipt.uploaded_by);
  const extraction = asObject(receipt.extraction);
  delete extraction.response_id;
  delete extraction.usage;
  delete extraction.latency_ms;
  const attribution = asObject(receipt.attribution);
  const confirmedBy = asObject(attribution.confirmed_by);
  const publicAssociation = (value: unknown) => {
    const association = asObject(value);
    return {
      kind: cleanText(association.kind),
      id: cleanText(association.id),
      name: cleanText(association.name),
      role: cleanText(association.role),
      verification: asObject(association.verification)
    };
  };
  return {
    id: cleanText(receipt.id),
    revision: Number(receipt.revision || 0),
    project_id: cleanText(receipt.project_id),
    owner: publicAssociation(receipt.owner),
    associations: asArray(receipt.associations).map(publicAssociation),
    status: cleanText(receipt.status),
    title: cleanText(receipt.title),
    total_cents: integerCents(receipt.total_cents),
    currency: cleanText(receipt.currency || "USD"),
    purchase_date: cleanText(receipt.purchase_date),
    purchase_time: cleanText(receipt.purchase_time),
    purchase_timezone: cleanText(receipt.purchase_timezone),
    file: {
      media_id: cleanText(file.media_id),
      document_id: cleanText(file.document_id),
      file_name: cleanText(file.file_name),
      content_type: cleanText(file.content_type),
      size_bytes: Number(file.size_bytes || 0),
      support: asObject(file.support)
    },
    uploaded_by: { user_id: cleanText(uploader.user_id), name: cleanText(uploader.name) },
    uploaded_at: cleanText(receipt.uploaded_at),
    extraction,
    user_overrides: asObject(receipt.user_overrides),
    suggested_target_keys: uniqueText(receipt.suggested_target_keys),
    attributed_target_keys: uniqueText(receipt.attributed_target_keys),
    attribution: {
      target_keys: uniqueText(attribution.target_keys),
      method: cleanText(attribution.method),
      confirmed_at: cleanText(attribution.confirmed_at),
      confirmed_by: { user_id: cleanText(confirmedBy.user_id), name: cleanText(confirmedBy.name) }
    },
    duplicate_of_receipt_id: cleanText(receipt.duplicate_of_receipt_id),
    applied_at: cleanText(receipt.applied_at),
    created_at: cleanText(receipt.created_at),
    updated_at: cleanText(receipt.updated_at)
  };
}

type ExpenseTarget = JsonObject & { target_key: string; projected_cents: number };

function scopeResourceListDisplayOrder(lists: JsonObject[]) {
  const typeRank = (list: JsonObject) => ({ material: 0, labor: 1, equipment: 2 }[resourceType(list.resource_type)] ?? 3);
  return [...lists].sort((a, b) => {
    const rankDifference = typeRank(a) - typeRank(b);
    if (rankDifference) return rankDifference;
    const aGenerated = asObject(a.metadata).generated_from_scope === true ? 0 : 1;
    const bGenerated = asObject(b.metadata).generated_from_scope === true ? 0 : 1;
    if (aGenerated !== bGenerated) return aGenerated - bGenerated;
    if (aGenerated === 0) {
      return Number(a.sort_order || 0) - Number(b.sort_order || 0)
        || cleanText(a.title).localeCompare(cleanText(b.title));
    }
    return cleanText(b.updated_at).localeCompare(cleanText(a.updated_at));
  });
}

/**
 * Expense categories (GP-108) are what a cost is filed under: the built-in ones, renamed or hidden in the
 * branch module `money_settings`, and the organization's own. A receipt can be filed under one as
 * `expense_category:<id>`, beside or instead of the project's projected expense lists, so a project with no
 * lists still has somewhere to put its receipts. A category projects nothing; what is filed under it is actual.
 */
export const EXPENSE_CATEGORY_TARGET_PREFIX = "expense_category:";
/** What every company starts with: the config library's `expense_category` entries, by id in their order. */
export function builtInExpenseCategories(): Record<string, { label: string; resource_type: string }> {
  return Object.fromEntries(libraryEntries<ExpenseCategoryDefault>(EXPENSE_CATEGORY).sort((a, b) => (a.data.order ?? 100) - (b.data.order ?? 100) || a.id.localeCompare(b.id))
    .map(({ id, data }) => [id, { label: data.label, resource_type: data.resource_type }]));
}

/** The organization's expense categories in its own order, then the built-in ones it has not saved. */
export function moneyExpenseCategories(settings: unknown): ExpenseCategory[] {
  const saved = asArray(asObject(settings).expense_categories).map(asObject), builtIns = builtInExpenseCategories();
  const list: ExpenseCategory[] = [];
  for (const entry of saved) {
    const id = cleanText(entry.id);
    if (!id || list.some((item) => item.id === id)) continue;
    list.push({ id, label: cleanText(entry.label) || builtIns[id]?.label || id, hidden: entry.hidden === true, built_in: id in builtIns });
  }
  for (const [id, builtIn] of Object.entries(builtIns)) {
    if (!list.some((item) => item.id === id)) list.push({ id, label: builtIn.label, hidden: false, built_in: true });
  }
  return list;
}

export async function readExpenseCategories(orgId: string, branchIdValue: unknown) {
  const branchId = cleanText(branchIdValue) || "default";
  const direct = await readBranchModule(orgId, branchId, "money_settings").catch(() => null);
  const module = direct || (branchId !== "default" ? await readBranchModule(orgId, "default", "money_settings").catch(() => null) : null);
  return moneyExpenseCategories(asObject(module).data);
}

function expenseCategoryTarget(category: ExpenseCategory, displayOrder: number): ExpenseTarget {
  return {
    target_key: `${EXPENSE_CATEGORY_TARGET_PREFIX}${category.id}`,
    source_type: "expense_category",
    source_id: category.id,
    category_id: category.id,
    title: category.label,
    resource_type: builtInExpenseCategories()[category.id]?.resource_type || "other",
    color: "#667085",
    projected_cents: 0,
    actual_override_cents: null,
    actual_override_enabled: false,
    hidden: category.hidden,
    display_order: displayOrder,
    metadata: {}
  };
}

/** Every category a receipt may be filed under, plus any a counted receipt was filed under that settings no longer lists. */
function expenseCategoryTargets(categories: ExpenseCategory[], receipts: JsonObject[], firstDisplayOrder: number) {
  const targets = categories.map((category, index) => expenseCategoryTarget(category, firstDisplayOrder + index));
  const known = new Set(targets.map((target) => target.target_key));
  for (const receipt of receipts.filter(countableAppliedReceipt)) {
    const snapshots = new Map(asArray(asObject(receipt.attribution).target_snapshots).map(asObject).map((snapshot) => [cleanText(snapshot.target_key || snapshot.key), snapshot]));
    for (const key of receiptTargets(receipt)) {
      if (!key.startsWith(EXPENSE_CATEGORY_TARGET_PREFIX) || known.has(key)) continue;
      const id = key.slice(EXPENSE_CATEGORY_TARGET_PREFIX.length);
      known.add(key);
      targets.push(expenseCategoryTarget({
        id,
        label: cleanText(asObject(snapshots.get(key)).title) || builtInExpenseCategories()[id]?.label || id,
        hidden: true,
        built_in: id in builtInExpenseCategories()
      }, firstDisplayOrder + targets.length));
    }
  }
  return targets;
}

/** The project's lists and additional expenses: what a cost may be filed on, and what each is planned to cost. */
function projectExpenseTargets(listDocs: JsonObject[], supplemental: JsonObject[], overrides: JsonObject[]): ExpenseTarget[] {
  const overrideMap = new Map(overrides.map((item) => [cleanText(item.target_key), item]));
  const lists = scopeResourceListDisplayOrder(listDocs.filter((list) => cleanText(list.status) !== "archived"));
  const targets: ExpenseTarget[] = [];
  for (const list of lists) {
    const type = resourceType(list.resource_type);
    const labor = type === "labor" ? laborListProjection(list) : null;
    const projected = labor ? integerCents(labor.projected_cents) : listProjectedCents(list);
    const targetKey = `scope_resource_list:${cleanText(list.id)}`;
    const override = overrideMap.get(targetKey);
    targets.push({
      target_key: targetKey,
      source_type: "scope_resource_list",
      source_id: cleanText(list.id),
      title: cleanText(list.title || (type === "labor" ? "Labor" : type === "equipment" ? "Equipment" : "Materials")),
      resource_type: type,
      color: cleanText(list.color),
      sort_order: Number(list.sort_order || 0),
      scope_template_id: cleanText(list.scope_template_id),
      scope_piece_id: cleanText(list.scope_piece_id),
      projected_cents: projected,
      actual_override_cents: override && override.active !== false ? integerCents(override.actual_cents) : null,
      override: override || null,
      details: labor || {
        item_count: asArray(list.current_items).length,
        totals: asObject(list.totals)
      },
      metadata: asObject(list.metadata)
    });
  }
  // One that paid for lists is what those came to, never something else to file a cost on.
  const active = supplemental.filter((item) => cleanText(item.status || "active") !== "archived" && !uniqueText(item.expense_target_keys).length).sort((a, b) => cleanText(a.created_at).localeCompare(cleanText(b.created_at)));
  for (const item of active) {
    const targetKey = `supplemental_expense:${cleanText(item.id)}`;
    const override = overrideMap.get(targetKey);
    targets.push({
      target_key: targetKey,
      source_type: "supplemental_expense",
      source_id: cleanText(item.id),
      title: cleanText(item.title || asObject(item.vendor).name || "Additional expense"),
      resource_type: cleanText(item.resource_type || "other"),
      color: cleanText(asObject(item.metadata).color || "#7c3aed"),
      sort_order: Number(item.sort_order || 10_000),
      projected_cents: integerCents(item.projected_cents),
      actual_override_cents: override
        ? (override.active !== false ? integerCents(override.actual_cents) : null)
        : (item.actual_override_cents == null ? null : integerCents(item.actual_override_cents)),
      override: override || null,
      details: { notes: cleanText(item.notes) },
      revision: Number(item.revision || 0),
      metadata: asObject(item.metadata)
    });
  }
  return targets.map((target, displayOrder) => ({ ...target, display_order: displayOrder }));
}

function countableAppliedReceipt(receipt: JsonObject) {
  const direction = cleanText(asObject(receipt.extraction).amount_direction).toLowerCase();
  return cleanText(receipt.status) === "applied"
    && integerCents(receipt.total_cents) > 0
    && cleanText(receipt.currency || "USD").toUpperCase() === "USD"
    && direction !== "credit"
    && receiptTargets(receipt).length > 0;
}
const NOT_BOUGHT = new Set(["labor", "commission"]);
/**
 * The lists a receipt was probably bought for: those whose plan, together, comes closest to its total. A receipt is
 * something bought, so a labor list is never one of them (figures.ts, "A cost never stands for a plan of another kind").
 */
export function suggestReceiptAttributions(totalCentsValue: unknown, targets: ExpenseTarget[]) {
  const total = integerCents(totalCentsValue);
  const candidates = targets.filter((target) => target.projected_cents > 0 && target.receipt_attribution_enabled !== false && !NOT_BOUGHT.has(cleanText(target.resource_type))).slice(0, 30);
  if (total <= 0 || !candidates.length) return [];
  let best: { keys: string[]; sum: number; score: number } | null = null;
  let visited = 0;
  const maxCombination = Math.min(4, candidates.length);
  const consider = (indexes: number[]) => {
    const selected = indexes.map((index) => candidates[index]).filter((target): target is ExpenseTarget => !!target);
    const sum = selected.reduce((value, target) => value + target.projected_cents, 0);
    if (sum <= 0) return;
    const relativeDifference = Math.abs(total - sum) / Math.max(total, sum, 1);
    const score = relativeDifference + Math.max(0, selected.length - 1) * 0.006;
    if (!best || score < best.score) best = { keys: selected.map((target) => target.target_key), sum, score };
  };
  const walk = (start: number, count: number, indexes: number[]) => {
    if (visited > 40_000) return;
    if (indexes.length === count) {
      visited += 1;
      consider(indexes);
      return;
    }
    for (let index = start; index < candidates.length; index += 1) walk(index + 1, count, [...indexes, index]);
  };
  for (let count = 1; count <= maxCombination; count += 1) walk(0, count, []);
  if (!best) return [];
  const selected = best as { keys: string[]; sum: number; score: number };
  return selected.score <= 0.36 ? selected.keys : [];
}

function accruedCommissionExpense(projectId: string, accruals: JsonObject[]): ExpenseTarget | null {
  const entries = accruals.filter((entry) => cleanText(entry.state) === "accrued")
    .filter((entry) => cleanText(entry.subgroup) === "commission" || cleanText(entry.kind) === "commission")
    .filter((entry) => ["commission", "adjustment", "clawback"].includes(cleanText(entry.kind)));
  const actualCents = Math.max(0, entries.reduce((sum, entry) => sum + Math.round(Number(entry.amount_cents || 0)), 0));
  if (!entries.length || actualCents <= 0) return null;
  return {
    target_key: "payroll_commissions:accrued",
    source_type: "payroll_commission",
    source_id: projectId,
    title: "Commissions Accrued",
    resource_type: "commission",
    color: "#7c3aed",
    sort_order: 20_000,
    projected_cents: 0,
    actual_cents: actualCents,
    current_cents: actualCents,
    actual_override_cents: null,
    system_managed: true,
    receipt_attribution_enabled: false,
    actual_override_enabled: false,
    details: {
      entry_count: entries.reduce((count, entry) => count + Math.max(1, Math.floor(Number(entry.entry_count || 1))), 0),
      payee_count: new Set(entries.map((entry) => `${cleanText(asObject(entry.payee).type)}:${cleanText(asObject(entry.payee).id)}`)).size
    },
    metadata: { source: "payroll_ledger", recognition_state: "accrued" }
  };
}

const LABOR_LEDGER_KINDS = ["hourly", "salary", "piece_rate"];

/** Labor earned in payroll on this project, paid out yet or not, with its corrections. */
function accruedPayrollLaborExpense(projectId: string, accruals: JsonObject[]): ExpenseTarget | null {
  const entries = accruals.filter((entry) => cleanText(entry.state) === "accrued")
    .filter((entry) => LABOR_LEDGER_KINDS.includes(cleanText(entry.kind))
      || (["adjustment", "clawback"].includes(cleanText(entry.kind)) && LABOR_LEDGER_KINDS.includes(cleanText(entry.subgroup))));
  const actualCents = Math.max(0, entries.reduce((sum, entry) => sum + Math.round(Number(entry.amount_cents || 0)), 0));
  if (!entries.length || actualCents <= 0) return null;
  return {
    target_key: "payroll_labor:accrued",
    source_type: "payroll_labor",
    source_id: projectId,
    title: "Payroll Labor",
    resource_type: "labor",
    color: "#0284c7",
    sort_order: 19_000,
    projected_cents: 0,
    actual_cents: actualCents,
    current_cents: actualCents,
    actual_override_cents: null,
    system_managed: true,
    receipt_attribution_enabled: false,
    actual_override_enabled: false,
    details: {
      entry_count: entries.reduce((count, entry) => count + Math.max(1, Math.floor(Number(entry.entry_count || 1))), 0),
      payee_count: new Set(entries.map((entry) => `${cleanText(asObject(entry.payee).type)}:${cleanText(asObject(entry.payee).id)}`)).size,
      by_kind: Object.fromEntries(LABOR_LEDGER_KINDS.map((kind) => [
        kind,
        entries.filter((entry) => cleanText(entry.kind) === kind || cleanText(entry.subgroup) === kind)
          .reduce((sum, entry) => sum + Math.round(Number(entry.amount_cents || 0)), 0)
      ]))
    },
    metadata: { source: "payroll_ledger", recognition_state: "accrued" }
  };
}

/** What a project's costs may be filed on, and its receipts. What the job costs is financials/figures.ts. */
export async function projectExpenseSummary(orgId: string, projectId: string) {
  const [documents, project, accruals] = await Promise.all([
    listProjectDocuments(orgId, projectId, ["material_lists", PAYMENT_EXPENSE_ITEM_COLLECTION, PAYMENT_EXPENSE_OVERRIDE_COLLECTION, PAYMENT_RECEIPT_COLLECTION]),
    readDocument(orgId, "projects", projectId).catch(() => null),
    listPayrollProjectAccruals(orgId, { project_id: projectId })
  ]);
  const of = (collection: string) => documents.filter((item) => item.collection === collection).map((item) => item.document);
  const receipts = of(PAYMENT_RECEIPT_COLLECTION).map(receiptDocumentView).filter((item) => cleanText(item.status) !== "void")
    .sort((a, b) => cleanText(b.uploaded_at || b.created_at).localeCompare(cleanText(a.uploaded_at || a.created_at)));
  const tracked = projectExpenseTargets(of("material_lists").map(documentView), of(PAYMENT_EXPENSE_ITEM_COLLECTION).map(documentView), of(PAYMENT_EXPENSE_OVERRIDE_COLLECTION).map(documentView));
  return {
    schema_version: EXPENSE_SCHEMA_VERSION,
    project_id: projectId,
    currency: "USD",
    targets: [...tracked, accruedCommissionExpense(projectId, accruals), accruedPayrollLaborExpense(projectId, accruals)].filter((target): target is ExpenseTarget => !!target),
    category_targets: expenseCategoryTargets(await readExpenseCategories(orgId, documentData(project).branch_id), receipts, tracked.length),
    receipts: receipts.map(summaryReceiptView)
  };
}

/** Categories are offered only where `categories` is set (receipts); a payable or a manual actual names a projected list. */
export async function assertExpenseTargetKeys(orgId: string, projectId: string, targetKeysValue: unknown, options: { categories?: boolean } = {}) {
  const requested = uniqueText(targetKeysValue);
  const summary = await projectExpenseSummary(orgId, projectId);
  const available = new Set(asArray(summary.targets).map(asObject)
    .filter((target) => target.receipt_attribution_enabled !== false && target.actual_override_enabled !== false)
    .map((target) => cleanText(target.target_key)));
  if (options.categories) asArray(summary.category_targets).map(asObject).forEach((target) => available.add(cleanText(target.target_key)));
  const invalid = requested.filter((key) => !available.has(key));
  if (invalid.length) throw badRequest("invalid_expense_targets", "One or more selected expense lists are not available for this project.", { invalid_target_keys: invalid });
  return requested;
}

export async function receiptSuggestionForProject(orgId: string, projectId: string, totalCents: number) {
  const summary = await projectExpenseSummary(orgId, projectId);
  return suggestReceiptAttributions(totalCents, asArray(summary.targets).map(asObject) as ExpenseTarget[]);
}

export async function saveReceiptRecord(orgId: string, receipt: JsonObject, expectedRevision = 0) {
  const id = cleanText(receipt.id);
  if (!id) throw badRequest("receipt_id_required", "A receipt id is required.");
  return documentView(await upsertDocument(orgId, PAYMENT_RECEIPT_COLLECTION, {
    id,
    expected_revision: expectedRevision || undefined,
    data: receipt,
    metadata: {
      kind: "payment_receipt",
      project_id: cleanText(receipt.project_id),
      status: cleanText(receipt.status),
      media_id: cleanText(asObject(receipt.file).media_id)
    }
  }, { replace: true }));
}
