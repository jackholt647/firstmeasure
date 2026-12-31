import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { hasAppAccess, requirePlatformAuth, type PlatformAuthContext } from "../../platform/auth.js";
import { badRequest, forbidden } from "../../platform/errors.js";
import type { JsonObject } from "../../platform/storage.js";
import { readView, runKindPage, viewDefinitionSchema, viewWith } from "../views.js";
import { kindInReach, kindOffered, viewKind } from "./index.js";

// The feed's kinds where the Views app is not (docs/architecture/feed-views.md): a project's Photos tab, a contact, a
// dashboard. The same read as POST /query, for people who have that place but not Views; each kind checks who sees what.

const APPS = ["portal.crm", "portal.photos_feed", "project.photos"];
const scopeSchema = z.object({ project_id: z.string().trim().max(200).optional(), contact_id: z.string().trim().max(200).optional() }).strict().default({});
const bodySchema = z.object({
  view_id: z.string().trim().max(120).optional(), definition: viewDefinitionSchema.partial().optional(), search: z.string().max(200).optional(),
  cursor: z.string().max(2000).optional(), limit: z.number().int().min(1).max(200).optional(), fields_key: z.string().max(40).optional(), scope: scopeSchema
}).strict();

/**
 * A page of a kind as this person, where the Views app is not: the one read behind this route and the published reads
 * (publication.ts). Someone with only a project's Photos tab reads one project at a time.
 */
export async function readKindPage(ctx: PlatformAuthContext, id: string, body: { view_id?: string; definition?: JsonObject; search?: string; limit?: number; cursor?: string; fields_key?: string; scope?: { project_id?: string; contact_id?: string } }) {
  const kind = viewKind(id), scope = body.scope || {};
  if (!kind?.page || kind.home?.app !== "portal.photos_feed") throw badRequest("view_kind_unknown", "That kind of view is not read here.");
  if (!await kindOffered(ctx, id)) throw forbidden("view_kind_denied", "You cannot see that.");
  if (!kindInReach(ctx, id) && !(scope.project_id && hasAppAccess(ctx, ["project.photos"]))) throw forbidden("view_kind_denied", "You cannot see that.");
  const view = body.view_id ? await readView(ctx, body.view_id) : null;
  if (view && view.collection !== id) throw badRequest("view_kind_mismatch", "That view shows something else.");
  const page = await runKindPage({ ctx, orgId: ctx.orgId, scope }, id, { definition: viewWith(view?.definition, body.definition as JsonObject | undefined), search: body.search, limit: body.limit, cursor: body.cursor, fields_key: body.fields_key });
  return { ...page, view_id: view?.id || "" };
}

export function registerViewKindRoutes(app: FastifyInstance) {
  app.post("/organizations/:orgId/kinds/:kind/query", async (request, reply) => {
    const { orgId = "", kind: id = "" } = request.params as Record<string, string>, started = performance.now();
    const ctx = await requirePlatformAuth(request, { app: APPS, orgId });
    const page = await readKindPage(ctx, id, bodySchema.parse(request.body ?? {}));
    reply.header("Server-Timing", `total;dur=${(performance.now() - started).toFixed(1)}`);
    return { ok: true, collection: id, ...page };
  });
}
