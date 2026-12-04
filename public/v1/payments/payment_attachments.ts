import { z } from "zod";

import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, notFound } from "../platform/errors.js";
import { readMediaFile, storeMediaUpload, upsertDocument, type JsonObject } from "../platform/storage.js";
import { PAYMENT_TRANSACTION_COLLECTION, readPayment } from "./storage.js";

/**
 * A receipt, invoice or other paper that goes with a payment (GP-481): staff
 * recording a payment taken outside FirstMate (a check, cash, a card run on
 * another terminal) attach it from Take a Payment's "Record existing payment".
 * The file is organization media in its own slot, marked as a receipt so the
 * Photos app leaves it out; the payment lists it in `attachments` and serves it
 * on its own route. Attaching never changes the amount, status or allocations.
 */

export const PAYMENT_ATTACHMENT_SLOT = "payment_attachments";
export const PAYMENT_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENTS = 10;
const ATTACHMENT_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/heic",
  "image/heif"
]);

export const paymentAttachmentUploadSchema = z.object({
  file_name: z.string().trim().min(1).max(240),
  content_type: z.string().trim().max(120),
  data_base64: z.string().min(1)
});

function cleanText(value: unknown) { return String(value ?? "").trim(); }
function asObject(value: unknown): JsonObject { return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {}; }

export async function attachPaymentFile(orgId: string, paymentId: string, input: z.infer<typeof paymentAttachmentUploadSchema>, ctx: PlatformAuthContext) {
  const payment = await readPayment(orgId, paymentId);
  if (!cleanText(payment.id)) throw notFound("payment_not_found", "This payment was not found.");
  if (cleanText(payment.direction) !== "inbound") throw badRequest("payment_attachment_direction", "Only received payments take a receipt here.");
  const attachments = Array.isArray(payment.attachments) ? payment.attachments.map(asObject) : [];
  if (attachments.length >= MAX_ATTACHMENTS) throw badRequest("payment_attachment_limit", `A payment can have up to ${MAX_ATTACHMENTS} files.`);
  const contentType = cleanText(input.content_type).toLowerCase().split(";")[0] || "";
  if (!ATTACHMENT_TYPES.has(contentType)) throw badRequest("payment_attachment_type", "Attach a PDF or a photo.");
  const bytes = Buffer.from(input.data_base64.replace(/^data:[^,]*,/, ""), "base64");
  if (!bytes.length) throw badRequest("payment_attachment_empty", "This file is empty.");
  if (bytes.length > PAYMENT_ATTACHMENT_MAX_BYTES) throw badRequest("payment_attachment_too_large", "A file can be up to 10 MB.");
  const projectId = cleanText(payment.project_id);
  const media = asObject(await storeMediaUpload(orgId, {
    ownerType: "organization",
    ownerId: orgId,
    slot: PAYMENT_ATTACHMENT_SLOT,
    scope: "payments",
    fileName: cleanText(input.file_name).replace(/[\r\n"\\/]+/g, "_"),
    contentType,
    bytes,
    metadata: {
      document_type: "receipt",
      source: "payment_attachment",
      payment_id: cleanText(payment.id),
      ...(projectId ? { project_id: projectId } : {}),
      uploaded_by_user_id: cleanText(ctx.userId)
    }
  }));
  const file = {
    media_id: cleanText(media.id),
    file_name: cleanText(media.file_name) || cleanText(input.file_name),
    content_type: cleanText(media.content_type) || contentType,
    size_bytes: Math.round(Number(media.size_bytes) || bytes.length),
    uploaded_at: new Date().toISOString(),
    uploaded_by_user_id: cleanText(ctx.userId)
  };
  const { revision: _revision, ...data } = payment;
  const doc = await upsertDocument(orgId, PAYMENT_TRANSACTION_COLLECTION, {
    id: cleanText(payment.id),
    data: { ...data, attachments: [...attachments, file], updated_at: file.uploaded_at, updated_by_user_id: cleanText(ctx.userId) },
    metadata: { kind: "payment_transaction", project_id: projectId, direction: cleanText(payment.direction), payment_kind: cleanText(payment.kind), status: cleanText(payment.status) }
  }, { replace: true });
  return { file, payment: { ...asObject(asObject(doc).data), id: cleanText(payment.id) } };
}

/** A file attached to this payment, for download. */
export async function readPaymentAttachmentFile(orgId: string, paymentId: string, mediaId: string) {
  const payment = await readPayment(orgId, paymentId);
  const attached = (Array.isArray(payment.attachments) ? payment.attachments : []).some((file) => cleanText(asObject(file).media_id) === cleanText(mediaId));
  if (!attached) throw notFound("payment_attachment_not_found", "This file is not attached to the payment.");
  return readMediaFile(orgId, cleanText(mediaId));
}
