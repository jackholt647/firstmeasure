import type { FastifyInstance } from "fastify";
import { requirePlatformAuth } from "../platform/auth.js";
import { badRequest, PlatformError } from "../platform/errors.js";
import { registerRouteAccessTable } from "../platform/security/route-access.js";
import { readUiOverlays } from "./targets.js";

/**
 * Edit mode's routes, mounted at /v1/edit-mode (docs/architecture/edit-mode.md, "Routes"). Identity is only the
 * session; the organization is the route's :orgId, which must be the session's (requirePlatformAuth). Every write
 * needs CSRF and editModeAccess; `GET /overlays` (published values of edit mode's own targets) is read by any member.
 */

const ORG = "/v1/edit-mode/organizations/:orgId";
registerRouteAccessTable({
  [`GET ${ORG}/access`]: "customer_or_staff",
  [`GET ${ORG}/overlays`]: "customer_or_staff",
  [`GET ${ORG}/targets`]: "customer_or_staff",
  [`GET ${ORG}/draft`]: "customer_or_staff",
  [`PUT ${ORG}/draft`]: "customer_or_staff",
  [`POST ${ORG}/publish`]: "customer_or_staff",
  [`GET ${ORG}/changesets`]: "customer_or_staff",
  [`POST ${ORG}/changesets/:changesetId/revert`]: "customer_or_staff"
});

const text = (value: unknown) => String(value ?? "").trim();
type Params = { orgId?: string; changesetId?: string };
const orgOf = (request: { params: unknown }) => text((request.params as Params).orgId);
const service = () => import("./service.js");

export async function registerEditModeApi(app: FastifyInstance) {
  (await import("./adapters.js")).registerEditModeAdapters();
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof PlatformError) { reply.code(error.statusCode); return reply.send({ ok: false, error: error.code, message: error.message, details: error.details ?? null }); }
    const status = typeof (error as { statusCode?: unknown }).statusCode === "number" ? Number((error as { statusCode: number }).statusCode) : 500;
    reply.code(status);
    return reply.send({ ok: false, error: status === 500 ? "internal_error" : "request_error", message: status === 500 ? "Something went wrong." : String((error as Error).message || "") });
  });

  app.get("/organizations/:orgId/access", async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: orgOf(request) });
    return (await service()).getAccess(ctx);
  });
  app.get("/organizations/:orgId/overlays", async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: orgOf(request) });
    return { ok: true, overlays: await readUiOverlays(ctx.orgId) };
  });
  app.get("/organizations/:orgId/targets", async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: orgOf(request) });
    const query = (request.query || {}) as Record<string, unknown>;
    const targets = text(query.target).split(",").map(text).filter(Boolean);
    if (!targets.length) throw badRequest("edit_mode_target_missing", "Name at least one target.");
    return (await service()).readTargets(ctx, targets, query.destination === "library" ? "library" : "organization");
  });
  app.get("/organizations/:orgId/draft", async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: orgOf(request) });
    return (await service()).getDraft(ctx);
  });
  app.put("/organizations/:orgId/draft", { bodyLimit: 1024 * 1024 }, async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: orgOf(request), csrf: true });
    return (await service()).putDraft(ctx, request.body);
  });
  app.post("/organizations/:orgId/publish", async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: orgOf(request), csrf: true });
    return (await service()).publishDraft(ctx, request.body);
  });
  app.get("/organizations/:orgId/changesets", async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: orgOf(request) });
    return (await service()).history(ctx, (request.query || {}) as Record<string, unknown>);
  });
  app.post("/organizations/:orgId/changesets/:changesetId/revert", async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: orgOf(request), csrf: true });
    return (await service()).revertChangeset(ctx, text((request.params as Params).changesetId), request.body);
  });
}
