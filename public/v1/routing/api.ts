/* Day routes. Mounted on the /v1/platform prefix so the browser's PlatformAPI client calls it directly.
 *
 * GET  /organizations/:orgId/routing/travel?date=YYYY-MM-DD   minutes of driving between the day's visits
 * POST /organizations/:orgId/routing/preview { date, assignees? }   who should go where, and what it saves
 *
 * Both only read. A plan is applied through the ordinary event writers (routing/service.ts).
 */

import type { FastifyPluginAsync } from "fastify";
import { ZodError, z } from "zod";

import { requirePlatformAuth } from "../platform/auth.js";
import { PlatformError } from "../platform/errors.js";
import { previewDayRoutes, readDayTravel } from "./service.js";

const date = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
const branch_id = z.string().trim().max(120).optional();
const travelQuerySchema = z.object({ date, branch_id });
const previewBodySchema = z.object({ date, branch_id, assignees: z.array(z.string().trim().min(3).max(240)).max(500).optional() }).strict();
const paramsSchema = z.object({ orgId: z.string().trim().min(1) });

export const registerRoutingApi: FastifyPluginAsync = async (app) => {
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      reply.code(400);
      return reply.send({ ok: false, error: "validation_error", issues: error.issues });
    }
    if (error instanceof PlatformError) {
      reply.code(error.statusCode);
      return reply.send({ ok: false, error: error.code, message: error.message, details: error.details ?? null });
    }
    app.log.error(error);
    reply.code(500);
    return reply.send({ ok: false, error: "internal_error", message: "An unexpected error occurred." });
  });

  app.get("/organizations/:orgId/routing/travel", async (request) => {
    const { orgId } = paramsSchema.parse(request.params);
    const auth = await requirePlatformAuth(request, { orgId, permission: "view_schedule|manage_schedule|view_projects|manage_projects", allowScopedPermission: true });
    const query = travelQuerySchema.parse(request.query ?? {});
    return readDayTravel(orgId, { date: query.date, branch_id: query.branch_id || auth.branchId || "default" }, auth);
  });

  app.post("/organizations/:orgId/routing/preview", async (request) => {
    const { orgId } = paramsSchema.parse(request.params);
    const auth = await requirePlatformAuth(request, { orgId, permission: "manage_schedule|manage_projects", allowScopedPermission: true, csrf: true });
    const body = previewBodySchema.parse(request.body ?? {});
    return previewDayRoutes(orgId, { date: body.date, assignees: body.assignees, branch_id: body.branch_id || auth.branchId || "default" }, auth);
  });
};
