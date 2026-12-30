import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePlatformAuth, type PlatformAuthContext } from "../../platform/auth.js";
import { badRequest, forbidden } from "../../platform/errors.js";
import type { JsonObject } from "../../platform/storage.js";
import { readView, viewDefinitionSchema } from "../views.js";
import { VIEW_KINDS, VIEW_KIND_IDS, isViewKind, viewKindInfo, viewKindOffered } from "./index.js";

// Reading the kinds that page themselves (docs/architecture/feed-views.md). The Views app, the Photos app, a project's
// Photos tab, a contact and a dashboard widget all read through these; each kind checks who may see what it sends.

const str = (value: unknown) => String(value ?? "").trim();
const param = (request: { params: unknown }, key: string) => str((request.params as JsonObject)?.[key]);
const APPS = ["portal.crm", "portal.photos_feed", "project.photos"];
const scopeSchema = z.object({ project_id: z.string().trim().max(200).optional(), contact_id: z.string().trim().max(200).optional() }).strict().default({});
const pageSchema = z.object({
  view_id: z.string().trim().max(120).optional(), definition: viewDefinitionSchema.partial().optional(), search: z.string().max(200).optional(),
  after: z.string().max(400).optional(), limit: z.number().int().min(1).max(200).optional(), scope: scopeSchema
}).strict();

async function kindOf(ctx: PlatformAuthContext, id: string) {
  if (!isViewKind(id)) throw badRequest("view_kind_unknown", `Choose one of: ${VIEW_KIND_IDS.join(", ")}.`);
  if (!await viewKindOffered(ctx, id)) throw forbidden("view_kind_unavailable", `${VIEW_KINDS[id].label} is not available to you.`);
  return VIEW_KINDS[id].load();
}

export function registerViewKindRoutes(app: FastifyInstance) {
  const auth = (request: any) => requirePlatformAuth(request, { app: APPS, orgId: param(request, "orgId") });

  /** The kinds this person has, for a page outside the Views app. */
  app.get("/organizations/:orgId/kinds", async request => {
    const ctx = await auth(request), offered = await Promise.all(VIEW_KIND_IDS.map(id => viewKindOffered(ctx, id)));
    return { ok: true, user_id: ctx.userId, kinds: VIEW_KIND_IDS.filter((_, i) => offered[i]).map(id => ({ id, ...viewKindInfo(id) })) };
  });
  app.get("/organizations/:orgId/kinds/:kind/fields", async request => {
    const ctx = await auth(request), kind = await kindOf(ctx, param(request, "kind"));
    return { ok: true, fields: await kind.fields(ctx) };
  });
  app.post("/organizations/:orgId/kinds/:kind/facets", async request => {
    const ctx = await auth(request), kind = await kindOf(ctx, param(request, "kind"));
    const { scope } = z.object({ scope: scopeSchema }).strict().parse(request.body ?? {});
    return { ok: true, ...(kind.facets ? await kind.facets(ctx, scope) : {}) };
  });
  app.post("/organizations/:orgId/kinds/:kind/page", async (request, reply) => {
    const body = pageSchema.parse(request.body ?? {}), id = param(request, "kind"), started = performance.now();
    const ctx = await auth(request), kind = await kindOf(ctx, id), view = body.view_id ? await readView(ctx, body.view_id) : null;
    if (view && view.collection !== id) throw badRequest("view_kind_mismatch", "That view shows something else.");
    const page = await kind.page(ctx, { definition: { ...(view?.definition || {}), ...(body.definition || {}) }, search: body.search, after: body.after, limit: body.limit, scope: body.scope });
    reply.header("Server-Timing", `total;dur=${(performance.now() - started).toFixed(1)}`);
    return { ok: true, kind: id, ...page };
  });
}
