/**
 * Assignee location tracking routes (docs/architecture/assignee-tracking.md).
 *
 * The phone side is registered under /v1/workforce next to the time clock (`/crew/me/...`, the existing prefix of
 * the person's own field routes); the manager side under /v1/payroll next to Timesheets. Identity always comes from
 * the session; batches are posted, never streamed.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { requirePlatformAuth } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { buildTrackingDay, ingestLocationBatch, readTrackingSettings, saveTrackingSettings, setGroupColor, trackingStateFor, TRACKING_CAPABILITY, viewerAppOn } from "./service.js";

const param = (request: FastifyRequest, key: string) => String((request.params as Record<string, unknown>)?.[key] ?? "").trim();
const MAX_BATCH_BYTES = 256 * 1024;

/** The signed-in person's own tracking: what their phone should do, and the batches it sends. */
export const registerAssigneeTrackingPersonRoutes: FastifyPluginAsync = async (app) => {
  app.get("/organizations/:orgId/crew/me/location-tracking", { config: { access: "customer" } }, async (request) => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, capability: "crew.time_clock" });
    return { ok: true, tracking: await trackingStateFor(orgId, ctx.userId) };
  });

  app.post("/organizations/:orgId/crew/me/location-points", { config: { access: "customer" }, bodyLimit: MAX_BATCH_BYTES }, async (request) => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, capability: "crew.time_clock" });
    return { ok: true, ...(await ingestLocationBatch(orgId, ctx.userId, request.body)) };
  });

  // The person's own day, so they can see exactly what was recorded about them.
  app.get("/organizations/:orgId/crew/me/location-tracking/day", { config: { access: "customer" } }, async (request) => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, capability: "crew.time_clock" });
    const own = request.query as Record<string, unknown>;
    // Only a date and time zone come from the caller: the person is always the signed-in one.
    const query = { date: own.date, tz: own.tz, user_ids: ctx.userId };
    return { ok: true, ...(await buildTrackingDay(ctx, query)) };
  });
};

/** Managers: everyone's day, the tracking settings and group colours. Same reach as the Timesheets list. */
export const registerAssigneeTrackingPayrollRoutes: FastifyPluginAsync = async (app) => {
  // Payroll or the Timesheets app: the map is part of Timesheets wherever Timesheets lives.
  const gate = async <T>(orgId: string, ctx: T) => {
    if (!(await viewerAppOn(orgId))) throw forbidden("tracking_app_unavailable", "Timesheets is not on for this organization.");
    return ctx;
  };
  const read = async (request: FastifyRequest, orgId: string) => gate(orgId, await requirePlatformAuth(request, { orgId, permission: "manage_payroll|manage_company_settings" }));
  const write = async (request: FastifyRequest, orgId: string) => gate(orgId, await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_payroll|manage_company_settings" }));

  app.get("/organizations/:orgId/tracking/day", { config: { access: "customer" } }, async (request) => {
    const orgId = param(request, "orgId");
    const ctx = await read(request, orgId);
    return { ok: true, ...(await buildTrackingDay(ctx, request.query)) };
  });

  app.get("/organizations/:orgId/tracking/settings", { config: { access: "customer" } }, async (request) => {
    const orgId = param(request, "orgId");
    await read(request, orgId);
    return { ok: true, capability: TRACKING_CAPABILITY, settings: await readTrackingSettings(orgId) };
  });

  app.put("/organizations/:orgId/tracking/settings", { config: { access: "customer" } }, async (request) => {
    const orgId = param(request, "orgId");
    await write(request, orgId);
    return { ok: true, capability: TRACKING_CAPABILITY, settings: await saveTrackingSettings(orgId, request.body) };
  });

  app.put("/organizations/:orgId/tracking/groups/:groupId/color", { config: { access: "customer" } }, async (request) => {
    const orgId = param(request, "orgId");
    await write(request, orgId);
    return { ok: true, group: await setGroupColor(orgId, param(request, "groupId"), (request.body as Record<string, unknown>)?.color) };
  });
};
