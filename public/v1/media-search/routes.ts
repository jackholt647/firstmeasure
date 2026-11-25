/**
 * `GET /v1/platform/organizations/:orgId/media/search?q=&project_id=&limit=`: photos whose content matches the
 * words, across the organization or in one project (docs/architecture/media-search.md). Answers
 * `{ available: false, reason }` when search cannot run here instead of failing, so the Photos app and the top bar
 * fall back to their text match.
 */
import type { FastifyInstance } from "fastify";
import { requirePlatformAuth } from "../platform/auth.js";
import { searchPhotos } from "./search.js";

const str = (value: unknown) => String(value ?? "").trim();

export async function registerMediaSearchApi(app: FastifyInstance) {
  app.get("/organizations/:orgId/media/search", async (request) => {
    const orgId = str((request.params as Record<string, unknown>).orgId);
    const ctx = await requirePlatformAuth(request, { orgId, app: ["portal.photos_feed", "project.photos"] });
    const query = request.query && typeof request.query === "object" ? request.query as Record<string, unknown> : {};
    const answer = await searchPhotos(ctx, { query: query.q ?? query.query, projectId: query.project_id ?? query.projectId, limit: query.limit });
    return { ok: true, ...answer };
  });
}
