import type { FastifyInstance, FastifyRequest } from "fastify";
import { requirePlatformAuth } from "../platform/auth.js";
import { PlatformError } from "../platform/errors.js";
import { registerRouteAccessTable } from "../platform/security/route-access.js";

/**
 * The automations inventory's routes, mounted at /v1/automations (docs/architecture/automations-app.md). Identity is
 * only the session; the organization is the route's :orgId, which must be the session's. Every route needs
 * `manage_company_settings`; the PATCH needs CSRF and writes only the text fields and the switch through each store's
 * own writer. `POST conversation` makes or finds the person's conversation beside the app.
 */

const ORG = "/v1/automations/organizations/:orgId";
registerRouteAccessTable({
  [`GET ${ORG}/inventory`]: "customer_or_staff",
  [`GET ${ORG}/inventory/:ref`]: "customer_or_staff",
  [`PATCH ${ORG}/inventory/:ref`]: "customer_or_staff",
  [`POST ${ORG}/conversation`]: "customer_or_staff"
});

const PERMISSION = "manage_company_settings";
const text = (value: unknown) => String(value ?? "").trim();
type Params = { orgId?: string; ref?: string };
const params = (request: FastifyRequest) => (request.params || {}) as Params;
const query = (request: FastifyRequest) => (request.query || {}) as Record<string, unknown>;
const inventory = () => import("./inventory.js");

export async function registerAutomationsApi(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof PlatformError) { reply.code(error.statusCode); return reply.send({ ok: false, error: error.code, message: error.message, details: error.details ?? null }); }
    const status = typeof (error as { statusCode?: unknown }).statusCode === "number" ? Number((error as { statusCode: number }).statusCode) : 500;
    reply.code(status);
    return reply.send({ ok: false, error: status === 500 ? "internal_error" : "request_error", message: status === 500 ? "Something went wrong." : String((error as Error).message || "") });
  });

  app.get("/organizations/:orgId/inventory", async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: text(params(request).orgId), permission: PERMISSION });
    const q = query(request);
    const filter: Record<string, unknown> = Object.fromEntries(["group", "stage", "topic", "missing", "text", "source", "template_id"].map((key) => [key, text(q[key])]).filter(([, value]) => value));
    if (text(q.messages) === "1") filter.messages = true;
    if (["1", "true", "yes"].includes(text(q.include_inactive).toLowerCase())) filter.include_inactive = true;
    return { ok: true, ...(await (await inventory()).readAutomationInventory(ctx.orgId, text(q.branch_id) || "default", filter)) };
  });

  app.get("/organizations/:orgId/inventory/:ref", async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: text(params(request).orgId), permission: PERMISSION });
    return { ok: true, entry: await (await inventory()).readAutomationDetail(ctx.orgId, text(query(request).branch_id) || "default", text(params(request).ref)) };
  });

  // The app's own assistant conversation, one per person (and per pipeline when opened on one).
  app.post("/organizations/:orgId/conversation", async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: text(params(request).orgId), permission: PERMISSION, csrf: true });
    const body = (request.body || {}) as Record<string, unknown>;
    return { ok: true, thread: await (await import("./assistant.js")).ensureAutomationsConversation(ctx, { branch_id: body.branch_id, template_id: body.template_id }) };
  });

  app.patch("/organizations/:orgId/inventory/:ref", async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: text(params(request).orgId), permission: PERMISSION, csrf: true });
    return { ok: true, entry: await (await inventory()).describeAutomation(ctx, text(query(request).branch_id) || "default", text(params(request).ref), request.body ?? {}) };
  });
}
