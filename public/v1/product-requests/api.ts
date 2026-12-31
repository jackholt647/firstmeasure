import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { libraryDevEnvironment } from "../config-library/access.js";
import { requirePlatformAuth } from "../platform/auth.js";
import { badRequest, forbidden, notFound, unauthorized } from "../platform/errors.js";
import { invokeAction } from "../platform/publication/actions.js";
import { userPublicationContext } from "../platform/publication/context.js";
import { requestPrincipal } from "../platform/security/principal.js";
import { readMediaFile, storeMediaUpload } from "../platform/storage.js";
import { createRequestKey, enrollRequestKey, listRequestKeys, revokeRequestKey, verifyRequestKey } from "./keys.js";
import { ATTACHMENT_OWNER, REQUEST_SOURCES, requestTypes, titleFrom } from "./service.js";
import { listRequests, listTopics, mergeTopics, readRequest, readTopic, requestOrganizations, requestStatuses, splitRequest, TOPIC_SORTS, undoMerge, updateTopic, type RequestFilters } from "./topics.js";

/**
 * Sending a request is a published action (publication.ts). An organization has two routes here: the upload of a file to
 * go with one, and the same action for a company without the expanded platform. Everything else is the staff API under /v1/internal/product-requests
 * (docs/architecture/product-requests.md): platform administrators, or a staff key one of them made.
 */
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const FILE_TYPES = /^(image\/(png|jpe?g|webp|gif|heic|heif)|video\/(mp4|quicktime|webm)|application\/pdf|text\/plain)$/;
const param = (request: FastifyRequest, name: string) => String((request.params as Record<string, unknown>)[name] ?? "").trim();

/** Bad input is the caller's to fix: it says which field, and never reads as a failure of ours. */
function answerBadInput(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    if (!(error instanceof z.ZodError)) throw error;
    const issue = error.issues[0], field = issue?.path.join(".");
    return reply.code(400).send({ error: "request_input_invalid", message: issue?.message.endsWith(".") ? issue.message : `${field ? `${field}: ` : ""}${issue?.message || "That is not valid."}`, issues: error.issues });
  });
}
const submission = z.object({ input: z.record(z.unknown()), idempotencyKey: z.string().trim().min(1).max(512) }).strict();

export const registerProductRequestApi: FastifyPluginAsync = async (app) => {
  answerBadInput(app);
  // The published action, through a door every company has: /v1/publication is closed to a company that only orders
  // reports (platform/rollout_routes.ts), and those have requests too. The action does all the checking and writing.
  app.post("/organizations/:orgId/requests", async (request) => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true });
    const body = submission.parse(request.body);
    return await invokeAction(userPublicationContext(ctx, { mode: "command" }), { action: "product-requests.submit", target: { scope: "organization", organizationId: orgId } }, body.input, { idempotencyKey: body.idempotencyKey });
  });
  app.post("/organizations/:orgId/attachments", async (request) => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true });
    const parts = (request as unknown as { parts?: () => AsyncIterable<{ type: string; filename?: string; mimetype?: string; toBuffer?: () => Promise<Buffer> }> }).parts?.();
    if (!parts) throw badRequest("multipart_required", "Upload a file using multipart/form-data.");
    for await (const part of parts) {
      if (part.type !== "file") continue;
      const contentType = String(part.mimetype || "").toLowerCase(), bytes = await part.toBuffer?.();
      if (!bytes?.length || bytes.length > MAX_FILE_BYTES) throw badRequest("invalid_attachment", "Choose a file no larger than 20 MB.");
      if (!FILE_TYPES.test(contentType)) throw badRequest("attachment_type", "Add a photo, a video, a PDF or a text file.");
      // Owned by the person and in no app: the Photos app, its search and the media library never list it.
      const media = await storeMediaUpload(orgId, {
        bytes, contentType, fileName: String(part.filename || "attachment").slice(0, 160),
        ownerType: ATTACHMENT_OWNER, ownerId: ctx.userId, slot: "attachment", scope: ATTACHMENT_OWNER, thumbnails: false, compression: false
      });
      return { ok: true, attachment: { media_id: media.id, file_name: media.file_name, content_type: media.content_type, size_bytes: media.size_bytes } };
    }
    throw badRequest("missing_attachment", "Choose a file to upload.");
  });
};

type Actor = { label: string; write: boolean; key: boolean };
const actors = new WeakMap<FastifyRequest, Actor>();

async function resolveActor(request: FastifyRequest): Promise<Actor> {
  if (request.headers.authorization) {
    const key = await verifyRequestKey(request.headers.authorization);
    if (!key) throw unauthorized("invalid_request_key", "That access key is not valid, has expired or was revoked.");
    return { label: `key ${key.name}`, write: key.scope === "write", key: true };
  }
  const principal = await requestPrincipal(request);
  if (principal.kind === "anonymous") throw unauthorized("authentication_required", "Sign in, or send an access key as Authorization: Bearer <key>.");
  if (principal.kind !== "staff" || !principal.staff.admin) throw forbidden("platform_admin_required", "Only FirstMate platform administrators can read requests.");
  return { label: principal.staff.name || principal.staff.email, write: true, key: false };
}
const actorOf = (request: FastifyRequest) => actors.get(request)!;
function writer(request: FastifyRequest) {
  const actor = actorOf(request);
  if (!actor.write) throw forbidden("request_key_read_only", "This access key can read requests, not change them.");
  return actor.label;
}
function keyManager(request: FastifyRequest) {
  const actor = actorOf(request);
  if (actor.key) throw forbidden("session_required", "Access keys cannot manage access keys.");
  return actor.label;
}

const list = z.string().trim().max(2000).optional().transform((value) => value ? value.split(",").map((item) => item.trim()).filter(Boolean).slice(0, 50) : undefined);
const instant = z.string().trim().max(40).optional().transform((value, ctx) => {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) { ctx.addIssue({ code: "custom", message: `"${value}" is not a date.` }); return z.NEVER; }
  return date.toISOString();
});
const filterShape = { q: z.string().trim().max(200).optional(), type: list, status: list, source: list, organization_id: list, from: instant, to: instant, days: z.coerce.number().int().min(1).max(3660).optional() };
function filtersOf(query: { days?: number; from?: string } & RequestFilters): RequestFilters {
  const { q, type, status, source, organization_id, to, days } = query;
  const from = query.from ?? (days ? new Date(Date.now() - days * 86_400_000).toISOString() : undefined);
  return { q, type, status, source, organization_id, from, to };
}
const id = z.string().trim().min(1).max(80);

export const registerProductRequestStaffApi: FastifyPluginAsync = async (app) => {
  answerBadInput(app);
  // The key's own proof is a signature by a listed machine, so it comes before the check below. Development only.
  app.post("/keys/enroll", { bodyLimit: 16 * 1024 }, async (request, reply) => {
    if (!libraryDevEnvironment()) throw notFound("not_found", "Not found.");
    const body = z.object({ machine: z.string().max(80), timestamp: z.number().int(), nonce: z.string().max(64), signature: z.string().max(8000) }).strict().parse(request.body ?? {});
    const signature = /BEGIN SSH SIGNATURE/.test(body.signature) ? body.signature : Buffer.from(body.signature, "base64").toString("utf8");
    const created = await enrollRequestKey({ ...body, signature });
    request.log.info({ request_key: created.id, machine: created.name }, "Product request key enrolled for an agent machine");
    return reply.header("Cache-Control", "no-store").header("X-Request-Key-Id", created.id).type("text/plain; charset=utf-8").send(created.key);
  });

  await app.register(async (staff) => {
    staff.addHook("preHandler", async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      actors.set(request, await resolveActor(request));
    });

    staff.get("/options", async (request) => ({
      ok: true, types: requestTypes(), statuses: requestStatuses(), sources: REQUEST_SOURCES, sorts: TOPIC_SORTS, organizations: await requestOrganizations(),
      me: { name: actorOf(request).label, can_write: actorOf(request).write, can_manage_keys: !actorOf(request).key }
    }));

    staff.get("/topics", async (request) => {
      const query = z.object({ ...filterShape, sort: z.enum(TOPIC_SORTS).default("organizations"), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).max(100_000).default(0) }).strict().parse(request.query ?? {});
      return { ok: true, ...(await listTopics(filtersOf(query), query)) };
    });
    staff.get("/topics/:topicId", async (request) => ({ ok: true, ...(await readTopic(param(request, "topicId"))) }));
    staff.patch("/topics/:topicId", async (request) => {
      const actor = writer(request);
      const body = z.object({ title: z.string().trim().min(1).max(160).optional(), status: id.optional(), type: id.optional(), note: z.string().trim().max(2000).optional(), expected_revision: z.number().int().optional() }).strict().parse(request.body ?? {});
      return { ok: true, ...(await updateTopic(param(request, "topicId"), body, actor)) };
    });
    staff.post("/topics/:topicId/merge", async (request) => {
      const actor = writer(request);
      const body = z.object({ from: z.array(id).min(1).max(200) }).strict().parse(request.body ?? {});
      return { ok: true, ...(await mergeTopics(param(request, "topicId"), body.from, actor)) };
    });
    staff.post("/topics/:topicId/unmerge", async (request) => {
      const actor = writer(request);
      const body = z.object({ topic_id: id }).strict().parse(request.body ?? {});
      return { ok: true, ...(await undoMerge(param(request, "topicId"), body.topic_id, actor)) };
    });

    staff.get("/requests", async (request) => {
      const query = z.object({ ...filterShape, limit: z.coerce.number().int().min(1).max(500).default(100), cursor: z.string().max(200).optional() }).strict().parse(request.query ?? {});
      return { ok: true, ...(await listRequests(filtersOf(query), query)) };
    });
    staff.post("/requests/:requestId/split", async (request) => {
      const actor = writer(request);
      const body = z.object({ title: z.string().trim().min(1).max(160).optional() }).strict().parse(request.body ?? {});
      const found = await readRequest(param(request, "requestId"));
      return { ok: true, ...(await splitRequest(found.id, body.title || titleFrom(found.text), actor)) };
    });
    staff.get("/requests/:requestId/attachments/:mediaId", async (request, reply) => {
      const found = await readRequest(param(request, "requestId"));
      const attachment = found.attachments.find((entry) => entry.media_id === param(request, "mediaId"));
      if (!attachment) throw notFound("request_attachment_not_found", "That file is not here.");
      const file = await readMediaFile(found.organization.id, attachment.media_id, "original");
      const type = String(file.contentType || "").toLowerCase();
      // Someone else's file on our origin: only pictures and video are shown in place, never a document or markup.
      const inline = /^(image\/(png|jpe?g|webp|gif)|video\/(mp4|quicktime|webm))$/.test(type);
      return reply.header("Content-Type", FILE_TYPES.test(type) ? type : "application/octet-stream").header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "default-src 'none'; sandbox")
        .header("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${attachment.file_name.replace(/[^\w .()-]+/g, "_")}"`).send(file.bytes);
    });

    staff.get("/keys", async (request) => { keyManager(request); return { ok: true, keys: await listRequestKeys() }; });
    staff.post("/keys", async (request) => {
      const createdBy = keyManager(request);
      const body = z.object({ name: z.string().trim().min(1).max(120), scope: z.enum(["read", "write"]).default("read"), days: z.number().int().min(1).max(365).optional() }).strict().parse(request.body ?? {});
      return { ok: true, ...(await createRequestKey({ ...body, createdBy })) };
    });
    staff.delete("/keys/:keyId", async (request) => {
      const by = keyManager(request);
      if (!(await revokeRequestKey(param(request, "keyId"), by))) throw notFound("request_key_not_found", "That key is not here or is already revoked.");
      return { ok: true };
    });
  });
};
