import { createHash, randomUUID } from "node:crypto";
import { libraryEntries } from "../config-library/library.js";
import { REQUEST_TYPE, type RequestTypeDefault } from "../config-library/kinds/request_type.js";
import { deliverableEmailAddress } from "../email/engine.js";
import { sendPlatformTransactionalEmail } from "../email/outbound.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden, PlatformError } from "../platform/errors.js";
import { outsideSqlTransactions } from "../platform/sql_store.js";
import { readMediaMetadata } from "../platform/storage.js";
import { isExplicitDevelopmentEnvironment } from "../src/environment_safety.js";
import { productRequestStore } from "./storage.js";
import { firstStatus } from "./topics.js";

/** Sending a request, as the person who is signed in (docs/architecture/product-requests.md). */
export const SUPPORT_EMAIL = "support@1m8.ai";
export const MAX_BODY = 5000;
export const MAX_ATTACHMENTS = 5;
export const ATTACHMENT_OWNER = "product_request";
const HOURLY_LIMIT = 30;

/** How a request reached us. The server decides it from who is calling; only a form says which place it was opened from. */
export const REQUEST_SOURCES = ["settings", "help", "assistant", "api", "app"] as const;
export type RequestSource = (typeof REQUEST_SOURCES)[number];

type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const text = (value: unknown) => String(value ?? "").trim();

export type RequestType = RequestTypeDefault & { id: string };
export function requestTypes(): RequestType[] {
  return libraryEntries<RequestTypeDefault>(REQUEST_TYPE).map((entry) => ({ id: entry.id, ...entry.data }))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export type SubmitInput = { type: string; text: string; title?: string; media_ids?: string[]; context?: Obj };
export type SubmittedRequest = { id: string; type: string; text: string; source: string; sent_at: string; attachments: number };

/** A topic's first title: the first sentence or line of what was written, cut at a word. */
export function titleFrom(body: string) {
  const first = (body.split(/\n/).map((line) => line.trim()).find(Boolean) || "").split(/(?<=[.!?])\s/)[0]!.replace(/[.\s]+$/, "");
  if (first.length <= 100) return first || "Request";
  const cut = first.slice(0, 100);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 40 ? cut.lastIndexOf(" ") : 100)}…`;
}

const seedOf = (value: string) => value.replace(/[^a-z0-9]/gi, "").slice(0, 32).toLowerCase();
/**
 * The id of the request a draft becomes. The assistant shows a filled-in form under a draft id; whichever way that draft
 * is sent, and however often, it is this one request of this person's, which is also how the form knows it was sent.
 */
const draftSeed = (orgId: string, userId: string, draftId: string) => createHash("sha256").update(`${orgId}\n${userId}\n${draftId}`).digest("hex").slice(0, 32);
export const DRAFT_ID = /^[a-z0-9-]{16,64}$/;

/** Only the person's own files: one uploaded for a request, or one they attached to their assistant conversation. */
export async function ownAttachments(auth: PlatformAuthContext, ids: string[]) {
  const unique = [...new Set(ids.map(text).filter(Boolean))];
  if (unique.length > MAX_ATTACHMENTS) throw badRequest("too_many_attachments", `Add up to ${MAX_ATTACHMENTS} files.`);
  return await Promise.all(unique.map(async (mediaId) => {
    const media = await readMediaMetadata(auth.orgId, mediaId).catch(() => null);
    const owner = obj(media?.owner);
    if (!media || ![ATTACHMENT_OWNER, "assistant_user"].includes(text(owner.type)) || text(owner.id) !== auth.userId) throw forbidden("request_attachment_unavailable", "That file is not one you attached.");
    return { media_id: mediaId, file_name: text(media.file_name).slice(0, 160), content_type: text(media.content_type), size_bytes: Number(media.size_bytes) || 0 };
  }));
}

export async function submitRequest(auth: PlatformAuthContext, input: SubmitInput, options: { source: RequestSource; receiptId?: string }): Promise<SubmittedRequest> {
  const type = requestTypes().find((entry) => entry.id === input.type);
  if (!type) throw badRequest("request_type_unknown", `type is one of ${requestTypes().map((entry) => entry.id).join(", ")}.`);
  const body = text(input.text);
  if (!body) throw badRequest("request_text_required", "Say what the request is.");
  if (body.length > MAX_BODY) throw badRequest("request_text_long", `Keep it under ${MAX_BODY} characters.`);
  const db = productRequestStore();
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const recent = await db.prepare("SELECT COUNT(*) AS n FROM product_requests WHERE organization_id=? AND user_id=? AND created_at>?").get(auth.orgId, auth.userId, since);
  if (Number(recent?.n ?? 0) >= HOURLY_LIMIT) throw new PlatformError("too_many_requests", 429, "That is a lot of requests at once. Try again in an hour.");
  const attachments = await ownAttachments(auth, input.media_ids ?? []);
  const organization = obj(auth.organization);
  const email = text(auth.identity?.email).toLowerCase();
  const name = text(obj(auth.user).name) || text(auth.identity?.name) || email;
  const now = new Date().toISOString();
  const status = firstStatus();
  // The draft or the action's receipt names the request, so a repeated send can never make a second one.
  const { draft_id: draftId, ...context } = input.context ?? {};
  const seed = text(draftId) ? draftSeed(auth.orgId, auth.userId, text(draftId)) : seedOf(options.receiptId || randomUUID());
  const id = `req_${seed}`, topicId = `top_${seed}`;
  const emails = type.emails_support && deliverableEmailAddress(email);
  const created = await db.transaction(async (tx) => {
    const inserted = await tx.prepare(`INSERT INTO product_requests
      (id, topic_id, created_at, organization_id, organization_name, user_id, user_name, user_email, type, body, source, context_json, attachments_json, email_state)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (id) DO NOTHING`)
      .run(id, topicId, now, auth.orgId, text(organization.name).slice(0, 200), auth.userId, name.slice(0, 200), email, type.id, body, options.source,
        JSON.stringify(context), JSON.stringify(attachments), emails ? "sending" : type.emails_support ? "no_reply_address" : "");
    if (!inserted.changes) return false;
    await tx.prepare("INSERT INTO product_request_topics (id, title, type, status, created_at, updated_at) VALUES (?,?,?,?,?,?)")
      .run(topicId, (text(input.title) || titleFrom(body)).slice(0, 160), type.id, status, now, now);
    return true;
  }, id);
  // Saved first, emailed after: a mail outage never loses a request, and the staff page shows what was not sent.
  if (created && emails) void outsideSqlTransactions(() => emailSupport({ id, body, type, email, name, organization: text(organization.name), attachments: attachments.length }));
  if (!created) {
    const { sent_by: _by, ...earlier } = sentRow((await db.prepare("SELECT * FROM product_requests WHERE id=?").get(id))!);
    return earlier;
  }
  return { id, type: type.id, text: body, source: options.source, sent_at: now, attachments: attachments.length };
}
const sentRow = (row: Obj) => ({
  id: text(row.id), type: text(row.type), text: text(row.body), source: text(row.source), sent_at: text(row.created_at), sent_by: text(row.user_name),
  attachments: (JSON.parse(text(row.attachments_json) || "[]") as unknown[]).length
});

async function emailSupport(request: { id: string; body: string; type: RequestType; email: string; name: string; organization: string; attachments: number }) {
  const subject = titleFrom(request.body).replace(/[\r\n]+/g, " ");
  const result = await sendPlatformTransactionalEmail({
    to: SUPPORT_EMAIL, replyTo: request.email, tag: "product-request",
    subject: `${isExplicitDevelopmentEnvironment() ? "[Dev] " : ""}${request.type.label}: ${subject}`,
    textBody: `${request.body}\n\n${request.name}, ${request.organization}\n${request.email}${request.attachments ? `\n${request.attachments} attached, on the Requests page` : ""}`,
    metadata: { product_request_id: request.id }
  }).catch(() => ({ ok: false }));
  await productRequestStore().prepare("UPDATE product_requests SET email_state=? WHERE id=?").run(result.ok ? "sent" : "failed", request.id).catch(() => undefined);
}

/** The request one of this person's drafts became, or none yet. */
export async function sentDraft(orgId: string, userId: string, draftId: string) {
  const row = await productRequestStore().prepare("SELECT * FROM product_requests WHERE id=?").get(`req_${draftSeed(orgId, userId, draftId)}`);
  return row ? [sentRow(row)] : [];
}

/** What this person sent, or with `everyone` what their organization sent. Never another organization's, never its status. */
export async function sentRequests(orgId: string, userId: string, page: { everyone: boolean; limit: number; cursor?: string }) {
  const values: string[] = [orgId];
  let where = "organization_id=?";
  if (!page.everyone) { where += " AND user_id=?"; values.push(userId); }
  if (page.cursor) {
    const [at, id] = Buffer.from(page.cursor, "base64url").toString("utf8").split("|");
    if (!at || !id) throw badRequest("cursor_invalid", "That cursor is not valid.");
    where += " AND (created_at<? OR (created_at=? AND id<?))"; values.push(at, at, id);
  }
  const rows = await productRequestStore().prepare(`SELECT * FROM product_requests WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...values, page.limit + 1);
  const items = rows.slice(0, page.limit).map(sentRow);
  const last = rows.length > page.limit ? items.at(-1) : undefined;
  return { items, ...(last ? { nextCursor: Buffer.from(`${last.sent_at}|${last.id}`).toString("base64url") } : {}) };
}
