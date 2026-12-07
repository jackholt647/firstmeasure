import { createHash } from "node:crypto";
import { z } from "zod";
import type { PlatformAuthContext } from "../platform/auth.js";
import { PlatformError, badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { readDocument, storeMediaUpload, upsertDocument, type JsonObject } from "../platform/storage.js";
import { createDocumentInstance, patchDocumentInstance, resolveDocumentInstance } from "../documents/service.js";
import { readDocumentInstance, readDocumentTemplate, readDocumentWorkflow, readDocumentWorkflowVersion } from "../documents/storage.js";
import { ensureDefaultDocumentAssets } from "../documents/library-copies.js";
import { renderTemplatedArtifact, renderUnsavedTemplatePdf } from "../documents/artifacts.js";
import { libraryData } from "../config-library/library.js";
import { sendProjectEmail, sendProjectSms } from "../comms/service.js";
import { addProjectChecklistItemAttachment, createProjectChecklist, patchProjectChecklistItem, readProjectChecklistDetail } from "../workforce/crew_storage.js";
import { createPublicLink, publicLinkUrl, resolvePublicLink } from "../public-links/service.js";
import { feedbackBranding } from "../feedback/service.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { listProjectMaterialLists } from "./storage.js";
import { laborLinesOf } from "../labor/commitments.js";
import { ensureProjectWorkOrderDocument, renderProjectWorkOrderPdf } from "../labor/work-order-documents.js";

/** A parameter default of a library document template: the purchase order's terms, the shopping list's notes. */
function templateDefault(templateId: string, param: string) {
  const definition = libraryData<{ definition: { params?: Record<string, { default?: unknown }> } }>("document_template", templateId)?.definition;
  return String(definition?.params?.[param]?.default ?? "");
}
const PURCHASE_ORDER_DEFAULT_TERMS = () => templateDefault("tpl_purchase_order_default", "terms");
const SHOPPING_LIST_DEFAULT_NOTES = () => templateDefault("tpl_shopping_list_default", "notes");

/**
 * How a project's materials are ordered from the Materials order window, beyond the order record itself
 * (createMaterialOrder, or the calculus ledger's `order` command):
 *
 * - A purchase order is a `purchase_order` document, one per supplier on an order, written from
 *   `tpl_purchase_order_default`. The order window previews it unsaved; it is saved, and takes its number from the
 *   organization's sequence, when it is downloaded, emailed or the order is marked ordered (GP-303).
 * - The supplier email goes through the project's email, with that purchase order attached when asked.
 * - A shopping list is a project checklist (crew_storage) whose items are the materials to pick up, grouped by
 *   supplier. People it is assigned to check it off in the app; anyone else gets a public link that can view it or
 *   also check it off. Its PDF is a `shopping_list` document. With `kind: "labor"` (GP-399) the same checklist holds
 *   the work order's tasks for the crew doing the job, by list.
 * - A material list PDF prints chosen material lists on the shopping list template, unsaved (GP-399).
 * - The work order email sends the project's work order document as a PDF to the people doing the job (GP-399).
 */

const PO_TEMPLATE = "tpl_purchase_order_default";
const SHOPPING_TEMPLATE = "tpl_shopping_list_default";
const PO_SEQUENCE_COLLECTION = "material_purchase_order_sequences";
export const SHOPPING_LIST_SOURCE = "materials_shopping_list";
export const SHOPPING_LINK_KIND = "materials_shopping_list";
const SHOPPING_LINK_PATH = "/v1/materials/public/shopping-lists/{token}/app";
/** The page itself, under /v1 like every route the hosts send to the API (a bare /l/ link is not routed there on every host). */
export function shoppingListUrl(token: string) {
  return publicLinkUrl(token).replace(/\/l\/[^/]*$/, "") + SHOPPING_LINK_PATH.replace("{token}", encodeURIComponent(token));
}

const text = (value: unknown) => String(value ?? "").trim();
const asObject = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);
const short = (max: number) => z.string().trim().max(max).default("");
const cents = z.number().int().min(0).max(1e13).nullable().optional();

const partySchema = z.object({ name: short(300), details: short(2000), email: short(320) }).strict().default({});
const purchaseOrderLineSchema = z.object({
  name: z.string().trim().min(1).max(500), details: short(2000), sku: short(120), quantity: z.number().finite().min(0).max(1e9), unit: short(60),
  unit_price_cents: cents, total_cents: cents, material_list_id: short(200), material_item_id: short(200)
}).strict();

/** One purchase order: `key` names the order it belongs to (its supplier and lists), so the same order keeps one document. */
export const purchaseOrderInputSchema = z.object({
  key: z.string().trim().min(1).max(500),
  po_number: short(60),
  order_date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  delivery_label: short(300),
  supplier: partySchema,
  ship_to: partySchema,
  buyer: partySchema,
  intro: short(4000),
  notes: short(4000),
  terms: z.string().trim().max(6000).optional(),
  lines: z.array(purchaseOrderLineSchema).min(1).max(1000),
  delivery_cents: cents,
  list_ids: z.array(z.string().trim().min(1).max(200)).max(50).default([])
}).strict();
export type PurchaseOrderInput = z.infer<typeof purchaseOrderInputSchema>;

export function purchaseOrderDocumentId(orgId: string, projectId: string, key: string) {
  return `doc_po_${hash([orgId, projectId, key])}`;
}

/** The sequence's prefix and next number, as it stands. */
async function purchaseOrderSequence(orgId: string) {
  const current = await readDocument(orgId, PO_SEQUENCE_COLLECTION, "default").catch((error) => { if ((error as { statusCode?: number }).statusCode === 404) return null; throw error; });
  const data = asObject(current?.data);
  const next = Math.max(1, Math.floor(Number(data.next) || 1001));
  const prefix = Object.prototype.hasOwnProperty.call(data, "prefix") ? text(data.prefix) : "PO-";
  return { current, data, next, prefix, number: `${prefix}${next}` };
}

/** The organization's next purchase order number. Numbers are never reused, even when a purchase order is never sent. */
export async function allocatePurchaseOrderNumber(orgId: string) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const { current, data, next, prefix } = await purchaseOrderSequence(orgId);
    try {
      await upsertDocument(orgId, PO_SEQUENCE_COLLECTION, { id: "default", data: { ...data, prefix, next: next + 1 }, ...(current ? { expected_revision: current.revision } : {}) }, { replace: true, createOnly: !current });
      return `${prefix}${next}`;
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode !== 409 || attempt === 7) throw error;
    }
  }
  throw conflict("purchase_order_number_contention", "A purchase order number could not be allocated. Try again.");
}

/**
 * What the purchase order document says. Where the organization has prices off (`materials.prices`, GP-302) it carries
 * no price, amount, delivery fee or total, whatever the order window sent, and `prices_shown: false` drops the
 * template's price columns and totals.
 */
export function purchaseOrderParams(input: PurchaseOrderInput, poNumber: string, prices = true): JsonObject {
  const lines = input.lines.map((line) => prices
    ? { ...line, unit_price_cents: line.unit_price_cents ?? null, total_cents: line.total_cents ?? (line.unit_price_cents == null ? null : Math.round(line.unit_price_cents * line.quantity)) }
    : { ...line, unit_price_cents: null, total_cents: null });
  const pricesComplete = lines.every((line) => line.total_cents != null);
  const subtotal = lines.reduce((sum, line) => sum + (line.total_cents ?? 0), 0);
  const delivery = Math.max(0, input.delivery_cents ?? 0);
  const totals = prices
    ? { subtotal_cents: subtotal, delivery_cents: delivery, total_cents: subtotal + delivery, prices_complete: pricesComplete, prices_shown: true }
    : { subtotal_cents: null, delivery_cents: null, total_cents: null, prices_complete: true, prices_shown: false };
  return {
    po_number: poNumber,
    order_date: input.order_date || new Date().toISOString().slice(0, 10),
    delivery_label: input.delivery_label,
    supplier: input.supplier, ship_to: input.ship_to, buyer: input.buyer,
    intro: input.intro, notes: input.notes,
    terms: input.terms ?? PURCHASE_ORDER_DEFAULT_TERMS(),
    lines,
    ...totals,
    list_ids: input.list_ids
  };
}

const purchaseOrderPrices = (orgId: string) => isCapabilityEnabled(orgId, "materials.prices").catch(() => false);
const purchaseOrderTitle = (poNumber: string, input: PurchaseOrderInput) => `Purchase Order ${poNumber}${input.supplier.name ? ` - ${input.supplier.name}` : ""}`;

async function savedPurchaseOrder(orgId: string, projectId: string, key: string) {
  const id = purchaseOrderDocumentId(orgId, projectId, key);
  const existing = await readDocumentInstance(orgId, id).catch(() => null);
  if (existing && text(existing.project_id) !== projectId) throw forbidden("purchase_order_project", "This purchase order belongs to another project.");
  return { id, existing };
}

/**
 * Saves the purchase order's document: made the first time it is downloaded, emailed or marked ordered (GP-303), and
 * rewritten from the order window after that. Its number is taken from the sequence then; a number typed by hand that
 * happens to be the next one takes it too, so the sequence never hands it out again.
 */
async function writePurchaseOrder(orgId: string, projectId: string, input: PurchaseOrderInput, ctx: PlatformAuthContext) {
  const { id, existing } = await savedPurchaseOrder(orgId, projectId, input.key);
  let poNumber = input.po_number || text(asObject(existing?.params).po_number);
  if (!poNumber) poNumber = await allocatePurchaseOrderNumber(orgId);
  else if (!existing && poNumber === (await purchaseOrderSequence(orgId)).number) await allocatePurchaseOrderNumber(orgId).catch(() => null);
  const params = purchaseOrderParams(input, poNumber, await purchaseOrderPrices(orgId));
  const title = purchaseOrderTitle(poNumber, input);
  const metadata = { source_system: "materials", purchase_order_key: input.key, material_list_ids: input.list_ids };
  const document = existing
    ? await patchDocumentInstance(orgId, id, { title, params, metadata }, ctx)
    // It runs the template's workflow (wfl_purchase_order), so it opens in Documents as it does in the order window.
    : (await createDocumentInstance(orgId, projectId, { id, document_type: "purchase_order", template_id: PO_TEMPLATE, title, params, metadata }, ctx)).document;
  return { id, document, params, title, poNumber };
}

/** Saves the purchase order (materials.purchase_order.write, and the order window when it is used). */
export async function savePurchaseOrder(orgId: string, projectId: string, raw: unknown, ctx: PlatformAuthContext) {
  const written = await writePurchaseOrder(orgId, projectId, purchaseOrderInputSchema.parse(raw), ctx);
  return { document_id: written.id, po_number: written.poNumber, title: written.title, params: written.params, saved: true };
}

/**
 * What the order window shows of a purchase order as it will print, without saving anything (GP-303): opening the
 * Purchase order tab puts nothing in Docs and takes no number. Until it is saved, the number shown is the one the
 * sequence would give next (`po_number_saved` false), and `document_id` is empty.
 */
export async function previewPurchaseOrder(orgId: string, projectId: string, raw: unknown, ctx: PlatformAuthContext) {
  const input = purchaseOrderInputSchema.parse(raw);
  const { id, existing } = await savedPurchaseOrder(orgId, projectId, input.key);
  const savedNumber = text(asObject(existing?.params).po_number);
  const poNumber = input.po_number || savedNumber || (await purchaseOrderSequence(orgId)).number;
  const params = purchaseOrderParams(input, poNumber, await purchaseOrderPrices(orgId));
  await ensureDefaultDocumentAssets(orgId).catch(() => null);
  const project = asObject((await readDocument(orgId, "projects", projectId).catch(() => null))?.data);
  const unsaved: JsonObject = existing || {
    id: `preview_${id}`, organization_id: orgId, project_id: projectId, branch_id: text(project.branch_id || ctx.branchId || "default") || "default",
    document_type: "purchase_order", template_ref: { template_id: PO_TEMPLATE }, status: "draft", params, outputs: {}, overrides: []
  };
  const resolved = await resolveDocumentInstance(orgId, unsaved, { params });
  return {
    document_id: existing ? id : "", saved: Boolean(existing), po_number: poNumber, po_number_saved: Boolean(input.po_number || savedNumber),
    title: purchaseOrderTitle(poNumber, input), params,
    default_terms: PURCHASE_ORDER_DEFAULT_TERMS(),
    preview: { resolved_definition: resolved.resolved_definition, widget_data: resolved.widget_data, theme: resolved.theme, theme_vars: resolved.theme_vars, params: asObject(resolved.scope).params || params }
  };
}

/**
 * The purchase order's workflow (GP-231): the order window embeds it, as Finances embeds the invoice's. It is the one
 * the organization's purchase order template names (config library: tpl_purchase_order_default → wfl_purchase_order);
 * null when there is none, and the window shows its own fields.
 */
export async function purchaseOrderWorkflow(orgId: string) {
  await ensureDefaultDocumentAssets(orgId).catch(() => null);
  const template = await readDocumentTemplate(orgId, PO_TEMPLATE).catch(() => null);
  const workflowId = text(asObject(template?.metadata).default_workflow_id);
  const workflow = workflowId ? await readDocumentWorkflow(orgId, workflowId).catch(() => null) : null;
  const version = Number(workflow?.current_version || 0);
  if (!version) return null;
  const definition = asObject(asObject(await readDocumentWorkflowVersion(orgId, workflowId, version).catch(() => null)).definition);
  return Array.isArray(definition.steps) && definition.steps.length ? { id: workflowId, version, definition } : null;
}

export async function renderPurchaseOrderPdf(orgId: string, projectId: string, raw: unknown, ctx: PlatformAuthContext) {
  const input = purchaseOrderInputSchema.parse(raw);
  const written = await writePurchaseOrder(orgId, projectId, input, ctx);
  const rendered = await renderTemplatedArtifact({
    orgId, documentId: written.id, documentType: "purchase_order", templateId: PO_TEMPLATE, projectId, branchId: ctx.branchId || "default",
    actorUserId: ctx.userId, title: written.title, params: written.params, metadata: asObject(written.document.metadata),
    fileName: `purchase-order-${written.poNumber.replace(/[^A-Za-z0-9_-]+/g, "-").toLowerCase() || "draft"}.pdf`
  });
  return { bytes: rendered.bytes, fileName: rendered.fileName, contentType: "application/pdf", documentId: written.id, poNumber: written.poNumber };
}

export const supplierEmailSchema = z.object({
  to: z.string().trim().min(3).max(500),
  subject: z.string().trim().min(1).max(998),
  text: z.string().min(1).max(100_000),
  html: z.string().max(500_000).optional(),
  idempotency_key: z.string().trim().max(500).optional(),
  purchase_order: purchaseOrderInputSchema.optional()
}).strict();

/** Emails one supplier its order through the project's email, with its purchase order attached when one is given. */
export async function sendSupplierOrderEmail(orgId: string, projectId: string, raw: unknown, ctx: PlatformAuthContext) {
  const input = supplierEmailSchema.parse(raw);
  const pdf = input.purchase_order ? await renderPurchaseOrderPdf(orgId, projectId, input.purchase_order, ctx) : null;
  const sent = await sendProjectEmail(orgId, ctx.branchId || "default", projectId, {
    to: input.to, subject: input.subject, text: input.text, ...(input.html ? { html: input.html } : {}),
    ...(input.idempotency_key ? { idempotency_key: input.idempotency_key } : {}),
    source: { type: "user", user_id: ctx.userId, id: "materials_order" },
    // GP-231: the project's Comms shows this thread as a supplier's (comms/service.ts emailThreadAudience).
    metadata: { audience: "supplier" },
    ...(pdf ? { attachments: [{ name: pdf.fileName, content_type: pdf.contentType, content: pdf.bytes }] } : {})
  }, ctx);
  return { ...asObject(sent), purchase_order: pdf ? { document_id: pdf.documentId, po_number: pdf.poNumber, file_name: pdf.fileName } : null };
}

// ---------------------------------------------------------------------------
// Shopping lists
// ---------------------------------------------------------------------------

const shoppingItemSchema = z.object({
  name: z.string().trim().min(1).max(500), details: short(2000), quantity: z.number().finite().min(0).max(1e9), unit: short(60), sku: short(120),
  image_url: z.string().trim().max(2000).refine((value) => !value || /^(https?:\/\/|\/)/.test(value), "Use a web address for the image.").default(""),
  material_list_id: short(200), material_item_id: short(200),
  // GP-578: ticking it off asks for a photo of it, here and behind the link (off unless the person turned it on).
  photo_required: z.boolean().default(false)
}).strict();
export const shoppingListInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  notes: z.string().trim().max(4000).optional(),
  list_date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  list_ids: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  groups: z.array(z.object({ supplier: short(300), address: short(1000), items: z.array(shoppingItemSchema).min(1).max(1000) }).strict()).min(1).max(40),
  assignees: z.array(z.object({ kind: z.enum(["organization_user", "resource_group"]), id: z.string().trim().min(1).max(200), name: short(300) }).strict()).max(40).default([])
}).strict();

/**
 * A crew's checklist of the work order's tasks (GP-399): `groups` are optional (the project's open labor lists, or the
 * `list_ids` given, one group per list) and so are title and notes. Nobody named: the lists' own assignees.
 */
export const laborChecklistInputSchema = shoppingListInputSchema.extend({
  kind: z.literal("labor"),
  title: z.string().trim().max(200).default(""),
  groups: shoppingListInputSchema.shape.groups.optional(),
  assignees: shoppingListInputSchema.shape.assignees.optional()
}).strict();
const LABOR_CHECKLIST_NOTES = "Check off each task as you finish it. Tell the office before you start anything that is not as described.";

/** Makes the shopping list, or with `kind: "labor"` the crew's work order checklist (createLaborChecklist). */
export async function createShoppingList(orgId: string, projectId: string, raw: unknown, ctx: PlatformAuthContext) {
  if (asObject(raw).kind === "labor") return await createLaborChecklist(orgId, projectId, laborChecklistInputSchema.parse(raw), ctx);
  const { kind, ...rest } = asObject(raw);
  return await createMaterialShoppingList(orgId, projectId, kind === "material" ? rest : raw, ctx);
}

/** One checklist item per material, in supplier order, assigned to the people who will pick it up. */
async function createMaterialShoppingList(orgId: string, projectId: string, raw: unknown, ctx: PlatformAuthContext) {
  const input = shoppingListInputSchema.parse(raw);
  const items = input.groups.flatMap((group, groupIndex) => group.items.map((item, index) => ({
    title: item.name,
    description: [`${Number(item.quantity.toFixed(4))} ${item.unit}`.trim(), group.supplier ? `from ${group.supplier}` : "", item.details].filter(Boolean).join(" · "),
    item_type: "todo",
    sort_order: (groupIndex * 1000 + index + 1) * 10,
    metadata: { source: SHOPPING_LIST_SOURCE, supplier: group.supplier, supplier_address: group.address, group_index: groupIndex, quantity: item.quantity, unit: item.unit, sku: item.sku, details: item.details, image_url: item.image_url, material_list_id: item.material_list_id, material_item_id: item.material_item_id, ...(item.photo_required ? { required_attachments: [SHOPPING_PHOTO_REQUIREMENT] } : {}) }
  })));
  const users = input.assignees.filter((entry) => entry.kind === "organization_user").map((entry) => entry.id);
  const groups = input.assignees.filter((entry) => entry.kind === "resource_group").map((entry) => entry.id);
  const checklist = await createProjectChecklist(orgId, projectId, {
    title: input.title,
    description: input.notes ?? SHOPPING_LIST_DEFAULT_NOTES(),
    kind: "todo", audience: "crew", icon: "fa-basket-shopping",
    items,
    metadata: { source: SHOPPING_LIST_SOURCE, list_date: input.list_date || new Date().toISOString().slice(0, 10), material_list_ids: input.list_ids, assignee_names: input.assignees.map((entry) => entry.name).filter(Boolean), suppliers: input.groups.map((group) => group.supplier), photos_required: items.some((item) => "required_attachments" in item.metadata) },
    assigned_user_ids: users, assigned_resource_group_ids: groups
  }, ctx.userId);
  return await readShoppingList(orgId, projectId, String(checklist.id));
}

const listKind = (list: JsonObject) => text(list.resource_type || asObject(list.metadata).resource_type) || "material";
const openList = (list: JsonObject) => !text(list.archived_at) && text(list.status) !== "archived";
const placeName = async (orgId: string, projectId: string) => {
  const project = asObject((await readDocument(orgId, "projects", projectId).catch(() => null))?.data);
  return { project, place: text(project.title) || text(project.address) };
};

/** The project's lists of these kinds, open ones only: the ones named (each must be one of them), else all of them. */
async function chosenLists(orgId: string, projectId: string, kinds: string[], listIds: string[]) {
  const lists = (await listProjectMaterialLists(orgId, projectId)).filter((list) => openList(list) && kinds.includes(listKind(list)));
  if (!listIds.length) return lists;
  const byId = new Map(lists.map((list) => [text(list.id), list]));
  if (listIds.some((id) => !byId.has(id))) throw notFound("material_list_not_found", "A list asked for is not one of this project's lists.");
  return [...new Set(listIds)].map((id) => byId.get(id)!);
}

/**
 * The crew's checklist of the work order's tasks: one item per line of the project's labor lists (or the groups given),
 * kept as a shopping-list checklist (`metadata.kind` labor) so reading, sharing, its page and its PDF all work as they do
 * for materials, and shown in the Checklists of the people it is assigned to.
 */
async function createLaborChecklist(orgId: string, projectId: string, input: z.infer<typeof laborChecklistInputSchema>, ctx: PlatformAuthContext) {
  const lists = input.groups ? [] : await chosenLists(orgId, projectId, ["labor"], input.list_ids);
  const assigneeOf = (list: JsonObject) => asObject(asObject(list.assignment).work_resource_ref);
  const groups = input.groups || lists.map((list) => ({
    supplier: text(list.title) || "Work order", address: text(assigneeOf(list).name),
    items: laborLinesOf((Array.isArray(list.current_items) ? list.current_items : []).map(asObject)).filter((line) => line.name).map((line) => ({
      name: line.name, details: "", quantity: line.quantity, unit: line.unit, sku: "", image_url: "", material_list_id: text(list.id), material_item_id: line.id
    }))
  })).filter((group) => group.items.length);
  if (!groups.length) throw badRequest("work_order_empty", "This project's work order has no tasks yet.");
  const assignees = input.assignees || [...new Map(lists.map(assigneeOf)
    .filter((ref) => ["organization_user", "user", "resource_group"].includes(text(ref.kind)) && text(ref.id))
    .map((ref) => { const kind = text(ref.kind) === "resource_group" ? "resource_group" as const : "organization_user" as const; return [`${kind}:${text(ref.id)}`, { kind, id: text(ref.id), name: text(ref.name) }]; })).values()];
  const items = groups.flatMap((group, groupIndex) => group.items.map((item, index) => ({
    title: item.name,
    description: [`${Number(item.quantity.toFixed(4))} ${item.unit}`.trim(), item.details].filter(Boolean).join(" · "),
    item_type: "todo",
    sort_order: (groupIndex * 1000 + index + 1) * 10,
    metadata: { source: SHOPPING_LIST_SOURCE, kind: "labor", supplier: group.supplier, supplier_address: group.address, group_index: groupIndex, quantity: item.quantity, unit: item.unit, sku: item.sku, details: item.details, image_url: item.image_url, material_list_id: item.material_list_id, material_item_id: item.material_item_id }
  })));
  const { place } = await placeName(orgId, projectId);
  const checklist = await createProjectChecklist(orgId, projectId, {
    title: input.title || (place ? `Work order for ${place}` : "Work order"),
    description: input.notes ?? LABOR_CHECKLIST_NOTES,
    kind: "todo", audience: "crew", icon: "fa-helmet-safety",
    items,
    metadata: { source: SHOPPING_LIST_SOURCE, kind: "labor", list_date: input.list_date || new Date().toISOString().slice(0, 10), material_list_ids: input.list_ids.length ? input.list_ids : lists.map((list) => text(list.id)), assignee_names: assignees.map((entry) => entry.name).filter(Boolean), suppliers: groups.map((group) => group.supplier) },
    assigned_user_ids: assignees.filter((entry) => entry.kind === "organization_user").map((entry) => entry.id),
    assigned_resource_group_ids: assignees.filter((entry) => entry.kind === "resource_group").map((entry) => entry.id)
  }, ctx.userId);
  return await readShoppingList(orgId, projectId, String(checklist.id));
}

export async function readShoppingList(orgId: string, projectId: string, checklistId: string) {
  const checklist = await readProjectChecklistDetail(orgId, projectId, checklistId).catch(() => null);
  if (!checklist || text(asObject(checklist.metadata).source) !== SHOPPING_LIST_SOURCE) throw notFound("shopping_list_not_found", "This shopping list was not found.");
  return checklist;
}

/**
 * GP-578: an item that asks for a photo before it is ticked off, the checklist evidence requirement Checklists and the
 * crew app already honour (`patchProjectChecklistItem` refuses the tick until a photo is attached).
 */
export const SHOPPING_PHOTO_REQUIREMENT = { id: "required_photo", kind: "photo", min_count: 1, label: "Photo of the item" };
const asArray = (value: unknown) => Array.isArray(value) ? value.map(asObject) : [];
const photoRequired = (item: { metadata: unknown }) => asArray(asObject(item.metadata).required_attachments)
  .some((entry) => text(entry.kind) === "photo" || (text(entry.kind) === "media" && asArray(entry.allowed_kinds).length === 0) || (Array.isArray(entry.allowed_kinds) && entry.allowed_kinds.includes("photo")));
const itemPhotos = (item: { metadata: unknown }) => asArray(asObject(item.metadata).attachments)
  .filter((entry) => text(entry.kind) === "photo" || text(entry.content_type).startsWith("image/")).length;

/** A shopping list as its recipient sees it: suppliers in order, each with its items. */
function shoppingListGroups(checklist: Awaited<ReturnType<typeof readShoppingList>>) {
  const groups: { supplier: string; address: string; items: JsonObject[] }[] = [];
  for (const item of checklist.items) {
    const meta = asObject(item.metadata);
    const supplier = text(meta.supplier);
    let group = groups.find((entry) => entry.supplier === supplier);
    if (!group) groups.push(group = { supplier, address: text(meta.supplier_address), items: [] });
    group.items.push({ id: item.id, name: item.title, details: text(meta.details), quantity: Number(meta.quantity) || 0, unit: text(meta.unit), sku: text(meta.sku), image_url: text(meta.image_url), checked: item.completed === true, revision: item.revision, photo_required: photoRequired(item), photos: itemPhotos(item) });
  }
  return groups;
}

export const shoppingShareSchema = z.object({
  permission: z.enum(["view", "check"]).default("check"),
  expires_in_days: z.number().int().min(1).max(365).default(30),
  recipient: z.object({ name: short(200), email: short(320), phone: short(40) }).strict().optional(),
  message: z.string().trim().max(1000).optional()
}).strict();

/** A link someone without an account opens to see the list, and check it off when the link allows; sent to them when an address is given. */
export async function shareShoppingList(orgId: string, projectId: string, checklistId: string, raw: unknown, ctx: PlatformAuthContext) {
  const input = shoppingShareSchema.parse(raw);
  const checklist = await readShoppingList(orgId, projectId, checklistId);
  const link = await createPublicLink(orgId, {
    kind: SHOPPING_LINK_KIND, resource_type: "project_checklist", resource_id: checklist.id, destination_path: SHOPPING_LINK_PATH,
    allowed_actions: input.permission === "check" ? ["view", "check"] : ["view"],
    expires_at: new Date(Date.now() + input.expires_in_days * 86_400_000).toISOString(),
    metadata: { project_id: projectId, recipient: asObject(input.recipient), permission: input.permission },
    created_by: ctx.userId
  });
  const url = shoppingListUrl(link.token);
  const recipient = input.recipient;
  const greeting = recipient?.name ? `Hi ${recipient.name},` : "Hi,";
  // A crew's work order checklist (GP-399) is worded as one.
  const labor = text(asObject(checklist.metadata).kind) === "labor";
  const noun = labor ? "Checklist" : "Shopping list";
  const body = `${greeting}\n\n${input.message || `Here is the ${noun.toLowerCase()} "${checklist.title}".`} ${input.permission === "check" ? (labor ? "Check off each task as you finish it." : "Check off each item as you pick it up.") : ""}\n\n${url}`.replace(/ +\n/g, "\n");
  const sent: JsonObject = {};
  if (recipient?.email) {
    sent.email = await sendProjectEmail(orgId, ctx.branchId || "default", projectId, { to: recipient.email, subject: `${noun}: ${checklist.title}`, text: body, source: { type: "user", user_id: ctx.userId, id: "materials_shopping_list" }, idempotency_key: `shopping_list_email:${link.document.id}` }, ctx)
      .then(() => ({ ok: true })).catch((error: unknown) => ({ ok: false, error: error instanceof Error ? error.message : "email_failed" }));
  }
  if (recipient?.phone) {
    sent.sms = await sendProjectSms(orgId, ctx.branchId || "default", projectId, { to: recipient.phone, text: `${input.message || `${noun}: ${checklist.title}`} ${url}`, source: { type: "user", user_id: ctx.userId, id: "materials_shopping_list" }, idempotency_key: `shopping_list_sms:${link.document.id}` }, ctx)
      .then(() => ({ ok: true })).catch((error: unknown) => ({ ok: false, error: error instanceof Error ? error.message : "sms_failed" }));
  }
  return { url, link_id: link.document.id, permission: input.permission, expires_at: text(asObject(link.document.data).expires_at), sent };
}

async function publicChecklist(token: string, action: string) {
  const resolved = await resolvePublicLink(token, { kind: SHOPPING_LINK_KIND, action });
  const projectId = text(asObject(resolved.document.metadata).project_id) || text(asObject(asObject(resolved.data).metadata).project_id);
  if (!projectId) throw notFound("shopping_list_not_found", "This shopping list is no longer available.");
  const checklist = await readShoppingList(resolved.orgId, projectId, text(resolved.data.resource_id));
  return { resolved, projectId, checklist };
}

export async function publicShoppingList(token: string) {
  const { resolved, projectId, checklist } = await publicChecklist(token, "view");
  const project = asObject((await readDocument(resolved.orgId, "projects", projectId).catch(() => null))?.data);
  const branding = await feedbackBranding(resolved.orgId, text(project.branch_id) || "default").catch(() => null);
  const allowed = Array.isArray(resolved.data.allowed_actions) ? resolved.data.allowed_actions.map(text) : [];
  return {
    title: checklist.title, notes: checklist.description, can_check: !allowed.length || allowed.includes("check"),
    kind: text(asObject(checklist.metadata).kind) || "material",
    project: { title: text(project.title || project.address), address: text(project.address) },
    organization: { name: text(branding?.company_name), logo_url: text(branding?.logo), color: text(branding?.colors?.primary) },
    total_items: checklist.total_items, completed_items: checklist.completed_items,
    groups: shoppingListGroups(checklist)
  };
}

export async function checkPublicShoppingListItem(token: string, itemId: string, raw: unknown) {
  const input = z.object({ completed: z.boolean() }).strict().parse(raw);
  const { resolved, projectId, checklist } = await publicChecklist(token, "check");
  if (!checklist.items.some((item) => item.id === itemId)) throw notFound("shopping_list_item_not_found", "This item is not on the shopping list.");
  const item = await patchProjectChecklistItem(resolved.orgId, projectId, itemId, { completed: input.completed }, `public_link:${resolved.document.id}`, false);
  return { id: item.id, checked: item.completed === true };
}

export const PUBLIC_SHOPPING_PHOTO_MAX_BYTES = 25 * 1024 * 1024;
const PUBLIC_SHOPPING_PHOTOS_PER_HOUR = 300;
const publicPhotoCounts = new Map<string, { count: number; resetAt: number }>();

/**
 * GP-578: the photo a person behind a "Check items off" link takes of an item, which ticks it off. It is a project
 * photo like the crew's checklist evidence (Photos shows it), kept on the item and tagged as a material confirmation.
 * Images only; a link takes at most PUBLIC_SHOPPING_PHOTOS_PER_HOUR an hour.
 */
export async function addPublicShoppingListPhoto(token: string, itemId: string, file: { bytes: Buffer; fileName: string; contentType: string }) {
  const { resolved, projectId, checklist } = await publicChecklist(token, "check");
  const item = checklist.items.find((entry) => entry.id === itemId);
  if (!item) throw notFound("shopping_list_item_not_found", "This item is not on the shopping list.");
  const contentType = text(file.contentType).toLowerCase();
  if (!/^image\/(jpeg|png|webp|heic|heif|gif)$/.test(contentType)) throw badRequest("shopping_list_photo_type", "Take or choose a photo.");
  if (!file.bytes.length) throw badRequest("shopping_list_photo_missing", "Take or choose a photo.");
  if (file.bytes.length > PUBLIC_SHOPPING_PHOTO_MAX_BYTES) throw badRequest("shopping_list_photo_too_large", "This photo is too large. Try again with a smaller one.");
  const linkId = resolved.document.id, now = Date.now();
  const bucket = publicPhotoCounts.get(linkId);
  if (!bucket || bucket.resetAt <= now) publicPhotoCounts.set(linkId, { count: 1, resetAt: now + 3_600_000 });
  else if (++bucket.count > PUBLIC_SHOPPING_PHOTOS_PER_HOUR) throw new PlatformError("rate_limited", 429, "Too many photos from this link. Please try again later.");
  if (publicPhotoCounts.size > 5_000) for (const [key, entry] of publicPhotoCounts) if (entry.resetAt <= now) publicPhotoCounts.delete(key);
  const actor = `public_link:${linkId}`;
  const media = await storeMediaUpload(resolved.orgId, {
    bytes: file.bytes, fileName: file.fileName || "item-photo.jpg", contentType,
    ownerType: "project", ownerId: projectId, slot: "photos", scope: "projects",
    metadata: {
      source: "checklist_evidence", field: "photos", document_collection: "projects", document_id: projectId, project_id: projectId,
      checklist_id: checklist.id, checklist_item_id: item.id, requirement_id: SHOPPING_PHOTO_REQUIREMENT.id, media_type: "photo",
      shopping_list_id: checklist.id, material_item_id: text(asObject(item.metadata).material_item_id), public_link_id: linkId,
      title: `Picked up: ${item.title}`, tags: ["material_confirmation", "shopping_list"]
    }
  });
  await addProjectChecklistItemAttachment(resolved.orgId, projectId, item.id, {
    media_id: media.id, file_name: media.file_name, content_type: media.content_type, size_bytes: media.size_bytes, kind: "photo", requirement_id: photoRequired(item) ? SHOPPING_PHOTO_REQUIREMENT.id : ""
  }, actor);
  const done = await patchProjectChecklistItem(resolved.orgId, projectId, item.id, { completed: true }, actor, false);
  return { id: done.id, checked: done.completed === true, photos: itemPhotos(done) };
}

/** The shopping list as a PDF, with each item's box ticked as it stands now. */
export async function renderShoppingListPdf(orgId: string, projectId: string, checklistId: string, ctx: PlatformAuthContext) {
  const checklist = await readShoppingList(orgId, projectId, checklistId);
  const meta = asObject(checklist.metadata);
  const rows = shoppingListGroups(checklist).flatMap((group) => [
    { kind: "group", supplier: group.supplier || (text(meta.kind) === "labor" ? "Work order" : "Materials"), address: group.address },
    ...group.items.map((item) => ({ kind: "item", name: item.name, details: [item.sku ? `SKU ${item.sku}` : "", text(item.details)].filter(Boolean).join(" · "), quantity: item.quantity, unit: item.unit, checked: item.checked, ...(text(item.image_url) ? { image: { url: text(item.image_url) } } : {}) }))
  ]);
  if (!rows.length) throw badRequest("shopping_list_empty", "This shopping list has no items.");
  const names = Array.isArray(meta.assignee_names) ? meta.assignee_names.map(text).filter(Boolean) : [];
  const rendered = await renderTemplatedArtifact({
    orgId, documentId: `doc_shopping_${hash([orgId, projectId, checklist.id])}`, documentType: "shopping_list", templateId: SHOPPING_TEMPLATE, projectId,
    branchId: ctx.branchId || "default", actorUserId: ctx.userId, title: checklist.title,
    params: { title: checklist.title, list_date: text(meta.list_date) || text(checklist.created_at).slice(0, 10), assignee: names.join(", "), notes: checklist.description, rows },
    metadata: { source_system: "materials", shopping_list_id: checklist.id },
    fileName: `${checklist.title.replace(/[^A-Za-z0-9_-]+/g, "-").toLowerCase().replace(/^-+|-+$/g, "") || "shopping-list"}.pdf`
  });
  return { bytes: rendered.bytes, fileName: rendered.fileName, contentType: "application/pdf" };
}

// ---------------------------------------------------------------------------
// Material list PDF and the work order email (GP-399)
// ---------------------------------------------------------------------------

const slug = (value: string) => value.replace(/[^A-Za-z0-9_-]+/g, "-").toLowerCase().replace(/^-+|-+$/g, "");
const dollars = (value: number) => `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const amount = (value: unknown) => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)) ? Number(value) : null;
/** What Ops calls a line (materials/project.js materialPrimaryName), and its variant when that says more. */
function materialLineName(item: JsonObject) {
  const selection = asObject(item.product_selection), snapshot = asObject(item.pricebook_snapshot);
  const name = asObject(item.metadata).name_overridden === true && text(item.name) ? text(item.name)
    : text(selection.item_type_name || asObject(snapshot.item_type).name || item.item_type_name) || text(item.name) || "Material";
  const variant = text(selection.variant_name || asObject(snapshot.variant).name);
  return { name, variant: variant && variant !== name && variant !== text(item.name) ? variant : "" };
}

/**
 * What a material list PDF prints: a heading per list, then each line's name, quantity and unit, its SKU only where the
 * organization orders by SKU (`materials.skus`) and its price only where it has list prices (`materials.prices`).
 * `line` rows are a list, not a checklist: the shopping list template draws no box for them.
 */
export function materialListRows(lists: JsonObject[], show: { skus: boolean; prices: boolean }) {
  let lines = 0, total = 0;
  const rows = lists.flatMap((list) => {
    const items = (Array.isArray(list.current_items) ? list.current_items : []).map(asObject).filter((item) => asObject(item.metadata).delivery_fee !== true);
    if (!items.length) return [];
    lines += items.length;
    return [
      { kind: "group", supplier: text(list.title) || "Materials", address: "" },
      ...items.map((item) => {
        const { name, variant } = materialLineName(item), quantity = Math.max(0, Number(item.quantity) || 0), unit = text(item.unit);
        const rate = amount(item.projected_unit_price), listed = amount(item.projected_total);
        const lineTotal = listed ?? (rate == null ? null : quantity * rate);
        if (show.prices && lineTotal != null) total += lineTotal;
        const details = [variant, show.skus && text(item.code) ? `SKU ${text(item.code)}` : "", show.prices && rate != null ? `${dollars(rate)}${unit ? ` / ${unit}` : ""}` : "", show.prices && lineTotal != null ? dollars(lineTotal) : ""];
        return { kind: "line", name, details: details.filter(Boolean).join(" · "), quantity: Math.round(quantity * 100) / 100, unit };
      })
    ];
  });
  return { rows, notes: rows.length ? [`${lines} item${lines === 1 ? "" : "s"}`, show.prices && total ? `Total ${dollars(total)}` : ""].filter(Boolean).join(" · ") : "" };
}

/** The chosen material lists (all the project's open ones when none are named) as one PDF, with nothing saved. */
export async function renderMaterialListPdf(orgId: string, projectId: string, listIds: string[], ctx: PlatformAuthContext) {
  return await materialListPdfOf(orgId, projectId, await chosenLists(orgId, projectId, ["material"], listIds), ctx);
}

export const shownMaterialListsSchema = z.object({
  lists: z.array(z.object({
    title: z.string().trim().max(200).default(""),
    items: z.array(z.object({
      name: z.string().trim().min(1).max(500), quantity: z.number().finite().min(0).max(1e9), unit: z.string().trim().max(60).default(""),
      sku: z.string().trim().max(120).default(""), unit_price: z.number().finite().min(0).max(1e9).nullable().default(null),
      total: z.number().finite().min(0).max(1e12).nullable().default(null)
    }).strict()).max(1000)
  }).strict()).min(1).max(50)
}).strict();

/**
 * The material lists as Ops shows them, sent by the browser (GP-399): a list built from the project's measurements is a
 * ledger set, not a stored list, so the browser sends its lines in the units on screen. Nothing is read or saved; SKUs
 * and prices still print only where the organization has them on.
 */
export async function renderShownMaterialListPdf(orgId: string, projectId: string, raw: unknown, ctx: PlatformAuthContext) {
  const input = shownMaterialListsSchema.parse(raw);
  const lists = input.lists.map((list) => ({ title: list.title, current_items: list.items.map((item) => ({ name: item.name, quantity: item.quantity, unit: item.unit, code: item.sku, projected_unit_price: item.unit_price, projected_total: item.total, metadata: { name_overridden: true } })) }));
  return await materialListPdfOf(orgId, projectId, lists as unknown as JsonObject[], ctx);
}

async function materialListPdfOf(orgId: string, projectId: string, lists: JsonObject[], ctx: PlatformAuthContext) {
  const [skus, prices] = await Promise.all([isCapabilityEnabled(orgId, "materials.skus").catch(() => false), isCapabilityEnabled(orgId, "materials.prices").catch(() => false)]);
  const { rows, notes } = materialListRows(lists, { skus, prices });
  if (!rows.length) throw badRequest("material_lists_empty", "There are no materials on these lists yet.");
  const { place } = await placeName(orgId, projectId);
  const title = lists.length === 1 ? text(lists[0]!.title) || "Materials" : "Materials";
  const rendered = await renderUnsavedTemplatePdf({
    orgId, templateId: SHOPPING_TEMPLATE, documentType: "shopping_list", projectId, branchId: ctx.branchId || "default", title,
    params: { title, list_date: new Date().toISOString().slice(0, 10), assignee: "", notes, rows },
    fileName: `${slug(`${title}${place ? `-${place}` : ""}`) || "materials"}.pdf`
  });
  return { bytes: rendered.bytes, fileName: rendered.fileName, contentType: "application/pdf" };
}

export const workOrderEmailSchema = z.object({
  to: z.array(z.string().trim().email().max(320)).min(1).max(20),
  subject: z.string().trim().min(1).max(998),
  text: z.string().min(1).max(100_000),
  html: z.string().max(500_000).optional(),
  idempotency_key: z.string().trim().max(500).optional(),
  attach_pdf: z.boolean().default(true)
}).strict();

/** The project's work order PDF (written or brought up to date first, as Generate work order does). */
export async function renderWorkOrderPdf(orgId: string, projectId: string, ctx: PlatformAuthContext) {
  return await renderProjectWorkOrderPdf(orgId, projectId, ctx);
}

/**
 * Emails the people doing the job the project's work order through the project's email, as the supplier order is sent,
 * with its PDF attached unless `attach_pdf` is false. The thread is marked as the crew's (`metadata.audience` crew).
 */
export async function sendWorkOrderEmail(orgId: string, projectId: string, raw: unknown, ctx: PlatformAuthContext) {
  const input = workOrderEmailSchema.parse(raw);
  const pdf = input.attach_pdf ? await renderProjectWorkOrderPdf(orgId, projectId, ctx) : null;
  const documentId = pdf?.documentId || (await ensureProjectWorkOrderDocument(orgId, projectId, ctx)).document_id;
  const sent = await sendProjectEmail(orgId, ctx.branchId || "default", projectId, {
    to: input.to, subject: input.subject, text: input.text, ...(input.html ? { html: input.html } : {}),
    ...(input.idempotency_key ? { idempotency_key: input.idempotency_key } : {}),
    source: { type: "user", user_id: ctx.userId, id: "materials_work_order" },
    metadata: { audience: "crew", work_order_document_id: documentId },
    ...(pdf ? { attachments: [{ name: pdf.fileName, content_type: pdf.contentType, content: pdf.bytes }] } : {})
  }, ctx);
  return { ...asObject(sent), document_id: documentId, file_name: pdf?.fileName || "" };
}
