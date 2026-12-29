import { createHash } from "node:crypto";
import { z } from "zod";

import { createOrganizationConnection, listOrganizationConnections } from "../connections/storage.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, notFound } from "../platform/errors.js";
import { withProjectDocumentLock } from "../platform/project_document_mutation.js";
import { listDocuments, readDocument, readMediaFile, storeMediaUpload, upsertDocument, type JsonObject } from "../platform/storage.js";
import { assertExpenseTargetKeys, PAYMENT_EXPENSE_ITEM_COLLECTION, readExpenseCategories } from "./expenses.js";
import { assertDayCame, cents, changeRecord, day, list, object, text, view } from "./project_money.js";
import { organizationCalendar } from "./receivable_lines.js";
import {
  createDisbursement, createPayable, listPayables, patchProjectFinancialRefs, PAYMENT_DISBURSEMENT_COLLECTION, PAYMENT_PAYABLE_COLLECTION,
  recordPaymentEvent, voidDisbursement, voidPayable
} from "./storage.js";

/**
 * Vendor bills (docs/architecture/payments.md, "Vendor bills"): the payables store read and written as bills. Every
 * payable is listed; one that payroll or a reimbursement made is changed and paid back only where it was made.
 */
export const BILL_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
const ATTACHMENT_SLOT = "bill_attachments";
const MAX_ATTACHMENTS = 10;
const ATTACHMENT_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/gif", "image/webp", "image/heic", "image/heif"]);

const id = z.string().trim().min(1).max(200);
const date = z.string().trim().max(40);
const amount = z.number().int().min(1).max(1_000_000_000);
export const vendorSchema = z.object({ id: id.optional(), name: z.string().trim().max(200).optional() }).strict();
export const targetKeys = z.array(z.string().trim().min(1).max(400)).max(20);
const fields = {
  bill_number: z.string().trim().max(80).optional(), bill_date: date.optional(), due_date: date.optional(), category: z.string().trim().max(120).optional(),
  memo: z.string().trim().max(4000).optional(), project_id: z.string().trim().max(200).optional()
};
export const createBillSchema = z.object({ vendor: vendorSchema, amount_cents: amount, ...fields, expense_target_keys: targetKeys.optional(), request_id: id.optional() }).strict();
export const updateBillSchema = z.object({ vendor: vendorSchema.optional(), amount_cents: amount.optional(), ...fields, expense_target_keys: targetKeys.optional() }).strict();
export const payBillSchema = z.object({
  amount_cents: amount.optional(), paid_date: date.optional(), method: z.string().trim().max(80).optional(), reference: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(1000).optional(), request_id: id.optional()
}).strict();
export const billAttachmentSchema = z.object({ file_name: z.string().trim().min(1).max(240), content_type: z.string().trim().max(120), data_base64: z.string().min(1) }).strict();
export const createVendorSchema = z.object({ name: z.string().trim().min(1).max(200), email: z.string().trim().email().max(320).optional(), phone: z.string().trim().max(80).optional() }).strict();

const midnight = (value: string) => value ? `${value}T00:00:00.000Z` : "";
const openOf = (bill: JsonObject) => text(bill.status) === "void" ? 0 : Math.max(0, cents(bill.amount_cents) - cents(bill.paid_cents));

/** What made this payable, when it was not entered as a bill: it is changed there. */
function madeBy(payable: JsonObject) {
  if (text(payable.kind) === "contractor_payroll") return "payroll";
  if (text(payable.kind) === "reimbursement" || text(object(payable.metadata).reimbursement_request_id)) return "reimbursement";
  return "";
}

/** A payable as a bill. Ones made before bills had these fields read theirs from the payee, the due date and the notes. */
function billView(payable: JsonObject, today: string) {
  const payee = object(payable.payee_ref), saved = object(payable.vendor), open = openOf(payable), due = day(payable.due_at), status = text(payable.status);
  return {
    id: text(payable.id), revision: payable.revision, project_id: text(payable.project_id), branch_id: text(payable.branch_id) || "default",
    vendor: { id: text(saved.id) || (text(payee.kind) === "organization_connection" ? text(payee.id) : ""), name: text(saved.name || payee.name) },
    bill_number: text(payable.bill_number || object(payable.metadata).document_number), bill_date: day(payable.bill_date) || day(payable.created_at), due_date: due,
    category: text(payable.kind) || "other", memo: text(payable.memo ?? payable.notes), amount_cents: cents(payable.amount_cents), paid_cents: cents(payable.paid_cents), open_cents: open,
    state: status === "void" ? "void" : open <= 0 ? "paid" : due && due < today ? "overdue" : cents(payable.paid_cents) > 0 ? "partial" : "open",
    attachments: list(payable.attachments).map(object), made_by: madeBy(payable), expense_target_keys: list(payable.expense_target_keys).map(text),
    created_at: payable.created_at, updated_at: payable.updated_at, created_by_user_id: text(payable.created_by_user_id)
  };
}

async function readPayable(orgId: string, billId: string) {
  const document = await readDocument(orgId, PAYMENT_PAYABLE_COLLECTION, billId).catch(() => null);
  if (!document) throw notFound("bill_not_found", "This bill was not found.");
  return view(document);
}

async function paymentsOf(orgId: string, billId: string) {
  return (await listDocuments(orgId, PAYMENT_DISBURSEMENT_COLLECTION)).map(view).filter((row) => list(row.payable_ids).map(text).includes(billId))
    .map((row) => ({
      id: text(row.id), paid_date: day(row.paid_at), amount_cents: cents(row.amount_cents), method: text(object(row.method).label || object(row.method).type), reference: text(object(row.method).reference),
      notes: text(row.notes), voided: text(row.status) === "voided", covers_bills: list(row.payable_ids).length, created_by_user_id: text(row.created_by_user_id)
    })).sort((a, b) => a.paid_date.localeCompare(b.paid_date));
}

export async function readBill(orgId: string, billId: string) {
  const [payable, payments, calendar] = await Promise.all([readPayable(orgId, billId), paymentsOf(orgId, billId), organizationCalendar(orgId)]);
  return { ...billView(payable, calendar.today), payments };
}

export async function listBills(orgId: string, filters: { q?: string; state?: string; vendor_id?: string; project_id?: string; due_from?: string; due_through?: string } = {}) {
  const [payables, calendar] = await Promise.all([listPayables(orgId, { include_void: true, ...(filters.project_id ? { project_id: filters.project_id } : {}) }), organizationCalendar(orgId)]);
  const q = text(filters.q).toLowerCase(), states = new Set(text(filters.state).split(",").filter(Boolean));
  return payables.map((payable) => billView(payable, calendar.today))
    .filter((bill) => states.size ? states.has(text(bill.state)) : bill.state !== "void")
    .filter((bill) => !filters.vendor_id || object(bill.vendor).id === filters.vendor_id)
    .filter((bill) => (!filters.due_from || (text(bill.due_date) && text(bill.due_date) >= filters.due_from)) && (!filters.due_through || (text(bill.due_date) && text(bill.due_date) <= filters.due_through)))
    .filter((bill) => !q || [object(bill.vendor).name, bill.bill_number, bill.memo].some((value) => text(value).toLowerCase().includes(q)))
    .sort((a, b) => (text(a.due_date) || "9999").localeCompare(text(b.due_date) || "9999") || text(b.created_at).localeCompare(text(a.created_at)));
}

/** The supplier directory Materials uses (docs/architecture/quickbooks.md names the same companies as vendors). */
export async function listVendors(orgId: string, q = "") {
  const wanted = text(q).toLowerCase();
  return (await listOrganizationConnections(orgId, { relationship_scope: "suppliers" })).map((connection) => {
    const contact = object(list(connection.contacts)[0]);
    return { id: text(connection.id), name: text(connection.name), email: text(contact.email), phone: text(contact.phone), roles: list(connection.relationship_type_ids).map(text) };
  }).filter((row) => !wanted || [row.name, row.email].some((value) => value.toLowerCase().includes(wanted)));
}

/**
 * Who a cost can be from: the directory, and the names typed on bills and expenses that are not in it (`id` ''), so a
 * vendor is typed once. The ones used last come first. `sees` keeps out names from branches the person may not see.
 */
export async function findVendors(orgId: string, q = "", sees: (branchId: string) => boolean = () => true) {
  const wanted = text(q).toLowerCase(), key = (name: string) => name.replace(/\s+/g, " ").trim().toLowerCase();
  const [saved, bills, expenses] = await Promise.all([listVendors(orgId), listPayables(orgId, {}), listDocuments(orgId, PAYMENT_EXPENSE_ITEM_COLLECTION)]);
  const used = new Map<string, { name: string; at: string }>();
  const costs = [...bills.map((payable) => billView(payable, "")).filter((bill) => !bill.made_by), ...expenses.map(view).filter((row) => !["archived", "void"].includes(text(row.status)))] as JsonObject[];
  for (const row of costs) {
    const name = text(object(row.vendor).name), at = text(row.created_at), was = used.get(key(name));
    if (name && sees(text(row.branch_id)) && (!was || was.at < at)) used.set(key(name), { name, at });
  }
  const known = new Set(saved.map((row) => key(row.name)));
  return [...saved, ...[...used].filter(([name]) => !known.has(name)).map(([, { name }]) => ({ id: "", name, email: "", phone: "", roles: [] as string[] }))]
    .filter((row) => !wanted || [row.name, row.email].some((value) => value.toLowerCase().includes(wanted)))
    .sort((a, b) => (used.get(key(b.name))?.at || "").localeCompare(used.get(key(a.name))?.at || "") || a.name.localeCompare(b.name));
}

/** Adds a supplier to the directory; one with that name already there is answered instead. */
export async function createVendor(orgId: string, input: z.infer<typeof createVendorSchema>) {
  const name = input.name.replace(/\s+/g, " "), same = (await listVendors(orgId)).find((row) => row.name.toLowerCase() === name.toLowerCase());
  if (same) return { vendor: same, created: false };
  const connection = await createOrganizationConnection(orgId, {
    name, relationship_type_ids: ["material_supplier"], ...(input.email || input.phone ? { contacts: [{ name, email: input.email || "", phone: input.phone || "" }] } : {})
  });
  return { vendor: { id: text(connection.id), name: text(connection.name), email: input.email || "", phone: input.phone || "", roles: ["material_supplier"] }, created: true };
}

export async function vendorFields(orgId: string, input: z.infer<typeof vendorSchema>) {
  const vendors = await listVendors(orgId), wanted = text(input.id), name = text(input.name);
  const known = wanted ? vendors.find((row) => row.id === wanted) : vendors.find((row) => row.name.toLowerCase() === name.toLowerCase());
  if (wanted && !known) throw badRequest("vendor_unknown", "This vendor is not in your suppliers.");
  if (!known && !name) throw badRequest("vendor_required", "Choose who this is from.");
  const saved = known ? { id: known.id, name: known.name } : { id: "", name };
  return { vendor: saved, payee_ref: { kind: known ? "organization_connection" : "vendor", id: saved.id, name: saved.name }, vendor_ref: saved };
}

export function costDay(value: unknown, label: string) {
  const result = day(value);
  if (text(value) && !result) throw badRequest("bill_date_invalid", `Choose a valid ${label}.`);
  return result;
}

export async function categoryOf(orgId: string, branchId: string, value: unknown) {
  const wanted = text(value);
  if (!wanted) return "other";
  const known = (await readExpenseCategories(orgId, branchId)).find((row) => row.id === wanted || row.label.toLowerCase() === wanted.toLowerCase());
  if (!known || ["reimbursement"].includes(known.id)) throw badRequest("bill_category_unknown", "Choose one of your expense categories.");
  return known.id;
}

/** The lists on the project a cost pays for (a material order, a work order), so it is not counted beside them. */
export async function costTargets(orgId: string, projectId: string, keys: string[]) {
  if (!keys.length) return [];
  if (!projectId) throw badRequest("expense_targets_need_project", "Choose the project this cost belongs to first.");
  return assertExpenseTargetKeys(orgId, projectId, keys);
}

export async function billProject(orgId: string, projectId: string) {
  if (!projectId) return {} as JsonObject;
  const document = await readDocument(orgId, "projects", projectId).catch(() => null);
  if (!document) throw notFound("project_not_found", "Project was not found.");
  return object(object(document).data);
}

const billLock = <T>(orgId: string, billId: string, work: () => Promise<T>) => withProjectDocumentLock(orgId, `\u0000bill:${billId}`, work);

export async function createBill(orgId: string, input: z.infer<typeof createBillSchema>, ctx: PlatformAuthContext) {
  const requestId = text(input.request_id), stableId = requestId ? `payment_payable_${createHash("sha256").update(`bill\u0000${requestId}`).digest("hex").slice(0, 24)}` : "";
  return billLock(orgId, stableId || "new", async () => {
    if (stableId && await readDocument(orgId, PAYMENT_PAYABLE_COLLECTION, stableId).catch(() => null)) return { bill: await readBill(orgId, stableId), created: false };
    const projectId = text(input.project_id), project = await billProject(orgId, projectId), branchId = text(project.branch_id || ctx.branchId) || "default";
    const from = await vendorFields(orgId, input.vendor), dueDate = costDay(input.due_date, "due date"), category = await categoryOf(orgId, branchId, input.category);
    const payable = await createPayable(orgId, {
      ...(stableId ? { id: stableId } : {}), project_id: projectId, branch_id: branchId, kind: category, amount_cents: input.amount_cents, due_at: midnight(dueDate), notes: text(input.memo),
      payee_ref: from.payee_ref, vendor_ref: from.vendor_ref, source: { type: "bill" }, expense_target_keys: input.expense_target_keys || []
    }, ctx, {
      vendor: from.vendor, bill_number: text(input.bill_number), bill_date: costDay(input.bill_date, "bill date") || (await organizationCalendar(orgId)).today,
      category, memo: text(input.memo), attachments: []
    });
    await patchProjectFinancialRefs(orgId, projectId);
    return { bill: await readBill(orgId, text(payable.id)), created: true };
  });
}

const changePayable = (orgId: string, billId: string, ctx: PlatformAuthContext, change: (payable: JsonObject) => JsonObject) => changeRecord(orgId, PAYMENT_PAYABLE_COLLECTION, billId,
  (next) => ({ kind: "payment_payable", project_id: text(next.project_id), payable_kind: text(next.kind), status: text(next.status) }), (payable) => ({ ...change(payable), updated_by_user_id: ctx.userId }));

/** Edits a bill. Once a payment was made its amount and vendor stay; everything else can still be corrected. */
export async function updateBill(orgId: string, billId: string, input: z.infer<typeof updateBillSchema>, ctx: PlatformAuthContext) {
  return billLock(orgId, billId, async () => {
    const first = await readPayable(orgId, billId), projectId = input.project_id === undefined ? text(first.project_id) : text(input.project_id);
    const project = input.project_id === undefined ? {} as JsonObject : await billProject(orgId, projectId);
    const from = input.vendor ? await vendorFields(orgId, input.vendor) : null;
    const category = input.category === undefined ? null : await categoryOf(orgId, text(project.branch_id || first.branch_id) || "default", input.category);
    const billDate = input.bill_date === undefined ? null : costDay(input.bill_date, "bill date"), dueDate = input.due_date === undefined ? null : costDay(input.due_date, "due date");
    const targets = input.expense_target_keys === undefined ? null : await costTargets(orgId, projectId, input.expense_target_keys);
    const { before, after } = await changePayable(orgId, billId, ctx, (payable) => {
      if (text(payable.status) === "void") throw badRequest("bill_void", "This bill is void.");
      if (madeBy(payable)) throw badRequest("bill_made_elsewhere", madeBy(payable) === "payroll" ? "This bill comes from a pay run. Change it in Payroll." : "This bill comes from a reimbursement. Change it on the receipt.");
      const paid = cents(payable.paid_cents) > 0, current = billView(payable, "");
      if (paid && input.amount_cents !== undefined && input.amount_cents !== cents(payable.amount_cents)) throw badRequest("bill_amount_locked", "This bill has a payment. Take the payment back to change its amount.");
      if (paid && from && (from.vendor.id !== text(object(current.vendor).id) || from.vendor.name !== text(object(current.vendor).name))) throw badRequest("bill_vendor_locked", "This bill has a payment. Take the payment back to change its vendor.");
      const moved = projectId !== text(payable.project_id);
      return {
        ...payable, ...(from && !paid ? from : {}), ...(input.amount_cents !== undefined ? { amount_cents: input.amount_cents } : {}),
        ...(input.bill_number !== undefined ? { bill_number: text(input.bill_number) } : {}), ...(billDate !== null ? { bill_date: billDate } : {}), ...(dueDate !== null ? { due_at: midnight(dueDate) } : {}),
        ...(category !== null ? { category, kind: category } : {}), ...(input.memo !== undefined ? { memo: text(input.memo), notes: text(input.memo) } : {}),
        // The cost lines it was filed under belong to the project it leaves.
        ...(moved ? { project_id: projectId, expense_target_keys: [], ...(projectId ? { branch_id: text(project.branch_id) || "default" } : {}) } : {}),
        ...(targets ? { expense_target_keys: targets } : {})
      };
    });
    await recordPaymentEvent(orgId, "payment_payable.updated", { project_id: text(after.project_id), payable_id: billId, fields: Object.keys(input), amount_cents: cents(after.amount_cents) }, ctx);
    for (const affected of new Set([text(before.project_id), text(after.project_id)])) await patchProjectFinancialRefs(orgId, affected);
    return readBill(orgId, billId);
  });
}

/** Records a payment made on a bill, in part or for all that is open. The money leaves outside FirstMate. */
export async function payBill(orgId: string, billId: string, input: z.infer<typeof payBillSchema>, ctx: PlatformAuthContext) {
  return billLock(orgId, billId, async () => {
    const requestId = text(input.request_id), paymentId = requestId ? `payment_disbursement_${createHash("sha256").update(`${billId}\u0000${requestId}`).digest("hex").slice(0, 24)}` : "";
    if (paymentId && await readDocument(orgId, PAYMENT_DISBURSEMENT_COLLECTION, paymentId).catch(() => null)) return { bill: await readBill(orgId, billId), payment_id: paymentId, created: false };
    const payable = await readPayable(orgId, billId), open = openOf(payable);
    if (text(payable.status) === "void") throw badRequest("bill_void", "This bill is void.");
    if (open <= 0) throw badRequest("bill_paid", "This bill is already paid.");
    const amountCents = input.amount_cents ?? open;
    if (amountCents > open) throw badRequest("bill_payment_exceeds_open", "This is more than what is still owed on the bill.", { open_cents: open });
    await assertDayCame(orgId, input.paid_date);
    const paidDate = costDay(input.paid_date, "payment date") || (await organizationCalendar(orgId)).today, method = text(input.method);
    const { disbursement } = await createDisbursement(orgId, {
      ...(paymentId ? { id: paymentId } : {}), project_id: text(payable.project_id), branch_id: text(payable.branch_id), kind: "bill_payment", payable_ids: [billId], amount_cents: amountCents,
      paid_at: midnight(paidDate), method: { ...(method ? { type: method, label: method } : {}), ...(text(input.reference) ? { reference: text(input.reference) } : {}) }, notes: text(input.notes)
    }, ctx);
    return { bill: await readBill(orgId, billId), payment_id: text(disbursement.id), created: true };
  });
}

/** Takes one payment back: the bill owes that amount again. */
export async function takeBackBillPayment(orgId: string, billId: string, paymentId: string, reason: string, ctx: PlatformAuthContext) {
  return billLock(orgId, billId, async () => {
    const payable = await readPayable(orgId, billId), payment = (await paymentsOf(orgId, billId)).find((row) => row.id === paymentId);
    if (!payment) throw notFound("bill_payment_not_found", "This payment is not on this bill.");
    if (madeBy(payable)) throw badRequest("bill_made_elsewhere", "Its payment is on record in Payroll or with the receipt. Correct it there.");
    await voidDisbursement(orgId, paymentId, reason, ctx);
    return readBill(orgId, billId);
  });
}

export async function voidBill(orgId: string, billId: string, ctx: PlatformAuthContext) {
  return billLock(orgId, billId, async () => {
    const payable = await readPayable(orgId, billId);
    if (madeBy(payable)) throw badRequest("bill_made_elsewhere", "This bill was made by a pay run or a reimbursement. Void it there.");
    if (cents(payable.paid_cents) > 0) throw badRequest("bill_has_payment", "This bill has a payment. Take the payment back first.");
    await voidPayable(orgId, billId, ctx);
    return readBill(orgId, billId);
  });
}

/** Keeps a file for a bill or an expense; what it returns goes on that record's `attachments`. */
export async function storeCostFile(orgId: string, record: JsonObject, kind: "bill" | "expense", input: z.infer<typeof billAttachmentSchema>, ctx: PlatformAuthContext) {
  const contentType = text(input.content_type).toLowerCase().split(";")[0] || "";
  if (!ATTACHMENT_TYPES.has(contentType)) throw badRequest("bill_attachment_type", "Attach a PDF or a photo.");
  if (list(record.attachments).length >= MAX_ATTACHMENTS) throw badRequest("bill_attachment_limit", `Up to ${MAX_ATTACHMENTS} files can be attached.`);
  const bytes = Buffer.from(input.data_base64.replace(/^data:[^,]*,/, ""), "base64");
  if (!bytes.length) throw badRequest("bill_attachment_empty", "This file is empty.");
  if (bytes.length > BILL_ATTACHMENT_MAX_BYTES) throw badRequest("bill_attachment_too_large", "A file can be up to 10 MB.");
  const media = object(await storeMediaUpload(orgId, {
    ownerType: "organization", ownerId: orgId, slot: ATTACHMENT_SLOT, scope: "payments", fileName: text(input.file_name).replace(/[\r\n"\\/]+/g, "_"), contentType, bytes,
    metadata: { document_type: "receipt", source: `${kind}_attachment`, [kind === "bill" ? "payable_id" : "expense_id"]: text(record.id), ...(text(record.project_id) ? { project_id: text(record.project_id) } : {}), uploaded_by_user_id: ctx.userId }
  }));
  return { media_id: text(media.id), file_name: text(media.file_name) || text(input.file_name), content_type: text(media.content_type) || contentType, size_bytes: cents(media.size_bytes) || bytes.length, uploaded_at: new Date().toISOString(), uploaded_by_user_id: ctx.userId };
}

export function assertAttached(record: JsonObject, mediaId: string) {
  if (!list(record.attachments).some((file) => text(object(file).media_id) === mediaId)) throw notFound("bill_attachment_not_found", "This file is not attached here.");
}

export async function attachBillFile(orgId: string, billId: string, input: z.infer<typeof billAttachmentSchema>, ctx: PlatformAuthContext) {
  const file = await storeCostFile(orgId, await readPayable(orgId, billId), "bill", input, ctx);
  await changePayable(orgId, billId, ctx, (current) => ({ ...current, attachments: [...list(current.attachments), file] }));
  return { file, bill: await readBill(orgId, billId) };
}

export async function readBillAttachment(orgId: string, billId: string, mediaId: string) {
  assertAttached(await readPayable(orgId, billId), mediaId);
  return readMediaFile(orgId, mediaId);
}

/** Takes a file off a bill. The file itself is kept with the organization's media. */
export async function removeBillAttachment(orgId: string, billId: string, mediaId: string, ctx: PlatformAuthContext) {
  assertAttached(await readPayable(orgId, billId), mediaId);
  await changePayable(orgId, billId, ctx, (current) => ({ ...current, attachments: list(current.attachments).filter((file) => text(object(file).media_id) !== mediaId) }));
  return readBill(orgId, billId);
}
