import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { requirePlatformAuth } from "../platform/auth.js";
import { notFound } from "../platform/errors.js";
import { DOCUMENT_CAPABILITIES } from "../documents/capability_policy.js";
import { companyTrades, deleteOwnVisual, findVisuals, readVisuals, saveOwnVisual, tradeNames, tradeWords, visualBundle, visualEntry, visualRows } from "./library.js";
import { startOwnSet } from "./own.js";
import { findPhotoAreas } from "./photo-areas.js";
import { embedAnswer } from "./embed.js";
import { organizationMediaUrl } from "./pictures.js";
import { VISUAL_KINDS, visualId } from "./schemas.js";

const kindSchema = z.enum(VISUAL_KINDS);
const params = (request: FastifyRequest) => request.params as Record<string, string>;

/** `/v1/visuals`: the visualization library as a signed-in person of the organization uses it. */
export async function registerVisualRoutes(app: FastifyInstance) {
  const reader = (request: FastifyRequest) => requirePlatformAuth(request, { orgId: params(request).orgId!, permission: "view_projects", allowScopedPermission: true, csrf: false, capability: DOCUMENT_CAPABILITIES.app });
  const editor = (request: FastifyRequest) => requirePlatformAuth(request, { orgId: params(request).orgId!, permission: "manage_company_settings", csrf: request.method !== "GET", capability: DOCUMENT_CAPABILITIES.studio });

  const pictures = (orgId: string) => ({ media: (id: string) => organizationMediaUrl(orgId, id) });
  /** What can be shown, the company's trades first. `others` is for "Other trades". `about` and `estimate`: the slide it is for. */
  app.get("/organizations/:orgId/library", async (request) => {
    const { orgId } = await reader(request);
    const query = z.object({ q: z.string().max(200).default(""), kinds: z.string().max(200).optional(), about: z.string().max(2000).optional(), estimate: z.string().max(1000).optional() }).parse(request.query);
    const kinds = z.array(kindSchema).parse(query.kinds ? query.kinds.split(",") : ["visual_set"]);
    const [visuals, trades] = await Promise.all([readVisuals(orgId), companyTrades(orgId)]), names = tradeNames(visuals);
    return { ok: true, trades, trade_names: names, trade_words: tradeWords(visuals), ...findVisuals(visualRows(visuals, kinds, pictures(orgId)), { query: query.q, trades, names, slide: query.about || query.estimate ? { text: query.about, estimate: query.estimate?.split(",") } : null }) };
  });
  app.get("/organizations/:orgId/sets/:id", async (request) => {
    const { orgId } = await reader(request);
    const visual = visualBundle(await readVisuals(orgId), visualId.parse(params(request).id), pictures(orgId));
    if (!visual) throw notFound("visual_not_found", "This visualization is no longer there.");
    return { ok: true, visual };
  });
  app.get("/organizations/:orgId/entries/:kind/:id", async (request) => {
    const { orgId } = await reader(request), kind = kindSchema.parse(params(request).kind), id = visualId.parse(params(request).id);
    const entry = visualEntry(await readVisuals(orgId), kind, id, pictures(orgId));
    if (!entry) throw notFound("visual_not_found", "It is no longer there.");
    return { ok: true, ...entry };
  });
  /** One of the company's own, whole from the first moment: a copy, or a start on a house, a room, a photo or a 3D file. */
  app.post("/organizations/:orgId/start", async (request, reply) => {
    const auth = await editor(request);
    const body = z.object({
      start: z.discriminatedUnion("from", [
        z.object({ from: z.literal("set"), id: visualId }).strict(),
        z.object({ from: z.literal("scene"), id: visualId.optional(), property: z.boolean().optional() }).strict(),
        z.object({ from: z.literal("photo"), scene: z.unknown() }).strict(), z.object({ from: z.literal("file"), scene: z.unknown() }).strict()
      ]), name: z.string().trim().max(80).optional(), trades: z.array(z.string().max(60)).max(20).optional()
    }).strict().parse(request.body);
    return reply.code(201).send({ ok: true, entry: await startOwnSet(auth, body.start as Parameters<typeof startOwnSet>[1], { name: body.name, trades: body.trades }) });
  });
  /** What can change on a photo, found by looking at it. Saves nothing: the builder shows it to be corrected. */
  app.post("/organizations/:orgId/photo-areas", async (request) => {
    const auth = await editor(request), body = z.object({ media_id: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/) }).strict().parse(request.body);
    return { ok: true, ...await findPhotoAreas(auth.orgId, body.media_id) };
  });
  /** Whether a web page lets itself be shown inside a slide. */
  app.get("/organizations/:orgId/embed", async (request) => {
    await editor(request);
    return { ok: true, ...await embedAnswer(z.object({ url: z.string().trim().min(1).max(2000) }).parse(request.query).url) };
  });
  app.post("/organizations/:orgId/entries/:kind", async (request, reply) => {
    const auth = await editor(request), body = z.object({ data: z.unknown() }).strict().parse(request.body);
    return reply.code(201).send({ ok: true, entry: await saveOwnVisual(auth, kindSchema.parse(params(request).kind), body.data) });
  });
  app.put("/organizations/:orgId/entries/:kind/:id", async (request) => {
    const auth = await editor(request), body = z.object({ data: z.unknown(), expected_revision: z.number().int().positive().optional() }).strict().parse(request.body);
    return { ok: true, entry: await saveOwnVisual(auth, kindSchema.parse(params(request).kind), body.data, visualId.parse(params(request).id), body.expected_revision) };
  });
  app.delete("/organizations/:orgId/entries/:id", async (request) => ({ ok: true, ...await deleteOwnVisual(await editor(request), visualId.parse(params(request).id)) }));
}
