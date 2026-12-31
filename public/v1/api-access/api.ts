import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { hasPermission, requirePlatformAuth } from "../platform/auth.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { PlatformError, badRequest } from "../platform/errors.js";
import { requestPrincipal } from "../platform/security/principal.js";
import { readDocuments } from "../platform/storage.js";
import { ADMIN_PERMISSION, API_CAPABILITY, CLIENT_KINDS, CONNECT_PERMISSION, WRITE_PERMISSION, createConnectionKey, listConnections, requireCaller, revokeConnection, type Caller } from "./keys.js";
import { handleMcp } from "./mcp.js";
import { catalog, describeOperation, howTo, howTos, invoke, listData, readData, type Notices } from "./operations.js";
import { deprecationHeaders } from "./versions.js";
import { registerOAuthRoutes, wwwAuthenticate } from "./oauth.js";
import { readOrganizationPolicy, setOrganizationPolicy } from "./policy.js";
import { llmsText } from "./llms.js";
import { installMarkdown } from "./install.js";
import { changelog, reference, referenceOperation } from "./reference.js";

/**
 * The FirstMate API's routes (docs/architecture/api-access.md, "Transports"), mounted at `/v1/api`. Routes a
 * connection calls carry its key and never a session; `/organizations/:orgId/...` are the signed-in person managing
 * their connections; `/staff/...` is FirstMate staff. Access is declared in `api-access/route-access.ts`.
 */
const personName = (data: unknown) => {
  const value = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const text = (item: unknown) => String(item ?? "").trim();
  return text(value.name) || [text(value.first_name), text(value.last_name)].filter(Boolean).join(" ") || text(value.email);
};
const param = (request: FastifyRequest, key: string) => String((request.params as Record<string, unknown>)[key] ?? "");

async function caller(request: FastifyRequest, reply: FastifyReply): Promise<Caller> {
  try { return await requireCaller(request.headers.authorization); } catch (error) { reply.header("WWW-Authenticate", wwwAuthenticate(request)); throw error; }
}

/** A deprecated version answers with RFC 9745/8594 headers and the same warnings in the body. */
function warn(reply: FastifyReply, notices: Notices) {
  if (!notices.length) return {};
  reply.headers(deprecationHeaders(notices));
  return { warnings: notices };
}

function logCall(request: FastifyRequest, who: Caller, operation: string, ms: number, ok: boolean) {
  request.log.info({ api_connection: who.connection.id, organization_id: who.auth.orgId, operation, ms, ok }, "firstmate api call");
}

const sourceBody = z.object({ id: z.string().max(300).optional(), provider: z.string().max(200).optional(), export: z.string().max(200).optional(), version: z.string().max(200).optional(),
  target: z.record(z.unknown()).optional(), args: z.record(z.unknown()).optional(), limit: z.number().int().min(1).max(200).optional(), cursor: z.string().max(2000).optional() }).strict();

/** The origin links in llms.txt point at: the host the caller used, when it looks like one of ours. */
function publicOrigin(request: FastifyRequest) {
  const host = String(request.headers["x-forwarded-host"] || request.headers.host || "").split(",")[0]!.trim().toLowerCase();
  return /^(?:[a-z0-9-]+\.)*1m8\.ai$/.test(host) ? `https://${host}` : "https://app.1m8.ai";
}

export async function registerApiAccess(app: FastifyInstance) {
  // A caller reads a stable code and a sentence, never a stack: `{ ok: false, error, message }`.
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof z.ZodError) return reply.code(400).send({ ok: false, error: "api_input_invalid", message: "The request does not match the expected shape.", issues: error.issues });
    if (error instanceof PlatformError) return reply.code(error.statusCode).send({ ok: false, error: error.code, message: error.message });
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) return reply.code(status).send({ ok: false, error: "api_request_invalid", message: (error as Error).message });
    request.log.error(error);
    return reply.code(500).send({ ok: false, error: "api_failed", message: "The request failed." });
  });
  // --- Public: the reference and llms.txt. They describe the API itself and read no organization, person or key.
  const publicCache = (reply: FastifyReply) => reply.header("Cache-Control", "public, max-age=300").header("Access-Control-Allow-Origin", "*");
  app.get("/reference", async (request, reply) => {
    const summary = (request.query as Record<string, string | undefined>).summary === "1";
    const { body, etag } = reference({ summary });
    publicCache(reply).header("ETag", etag);
    if (request.headers["if-none-match"] === etag) return reply.code(304).send();
    return reply.type("application/json; charset=utf-8").send(body);
  });
  app.get("/reference/changelog", async (_request, reply) => { publicCache(reply); return changelog(); });
  app.get("/reference/:kind/:id", async (request, reply) => {
    const operation = referenceOperation(param(request, "kind"), param(request, "id"));
    publicCache(reply);
    if (!operation) return reply.code(404).send({ ok: false, error: "api_operation_unknown", message: "There is no public operation with that kind and id." });
    return { ok: true, operation };
  });
  app.get("/llms.txt", async (request, reply) => {
    publicCache(reply);
    return reply.type("text/plain; charset=utf-8").send(llmsText(publicOrigin(request)));
  });
  app.get("/llms-full.txt", async (request, reply) => {
    publicCache(reply);
    return reply.type("text/plain; charset=utf-8").send(llmsText(publicOrigin(request), { full: true }));
  });
  app.get("/install.md", async (request, reply) => {
    publicCache(reply);
    return reply.type("text/markdown; charset=utf-8").send(installMarkdown(publicOrigin(request)));
  });

  // --- OAuth for hosted clients (api-access/oauth.ts)
  await registerOAuthRoutes(app);

  // --- What a connection calls, with its key or OAuth access token
  app.post("/mcp", { bodyLimit: 1_000_000 }, async (request, reply) => {
    const who = await caller(request, reply);
    const response = await handleMcp(request.body, who, (tool, ms, ok) => logCall(request, who, tool, ms, ok));
    if (response === null) return reply.code(202).send();
    return reply.type("application/json").send(response);
  });
  const noStream = async (_request: FastifyRequest, reply: FastifyReply) => reply.code(405).header("Allow", "POST").send({ ok: false, error: "method_not_allowed", message: "This MCP server answers POST only: it has no event stream and no sessions." });
  app.get("/mcp", noStream);
  app.delete("/mcp", noStream);

  app.get("/catalog", async (request, reply) => {
    const who = await caller(request, reply);
    const query = request.query as Record<string, string | undefined>;
    const kind = query.kind === "data" || query.kind === "action" ? query.kind : "all";
    return { ok: true, ...(await catalog(who, { query: query.q || "", kind, available_only: query.available === "1" })) };
  });
  app.get("/operations/:kind/:id", async (request, reply) => {
    const who = await caller(request, reply);
    const kind = param(request, "kind");
    if (kind !== "data" && kind !== "action") throw badRequest("api_kind_invalid", "kind is data or action.");
    const version = (request.query as Record<string, string | undefined>).version;
    const notices: Notices = [];
    const result = await describeOperation(who, kind, param(request, "id"), version, notices);
    if (!result.found) reply.code(404);
    return { ok: result.found, operation: result, ...warn(reply, notices) };
  });
  app.post("/data/read", async (request, reply) => {
    const who = await caller(request, reply);
    const started = Date.now();
    const notices: Notices = [];
    const result = await readData(who, sourceBody.parse(request.body ?? {}), notices);
    logCall(request, who, "data.read", Date.now() - started, true);
    return { ok: true, result, ...warn(reply, notices) };
  });
  app.post("/data/list", async (request, reply) => {
    const who = await caller(request, reply);
    const started = Date.now();
    const notices: Notices = [];
    const result = await listData(who, sourceBody.parse(request.body ?? {}), notices);
    logCall(request, who, "data.list", Date.now() - started, true);
    return { ok: true, result, ...warn(reply, notices) };
  });
  app.post("/actions/invoke", async (request, reply) => {
    const who = await caller(request, reply);
    const body = z.object({ action: z.string().min(1).max(300), version: z.string().max(200).optional(), target: z.record(z.unknown()).optional(), input: z.record(z.unknown()).default({}) }).strict().parse(request.body ?? {});
    const idempotencyKey = String(request.headers["idempotency-key"] || "").trim();
    if (!idempotencyKey) throw badRequest("api_idempotency_required", "Send an Idempotency-Key header (any unique string). Reuse it to retry the same request safely.");
    const started = Date.now();
    try {
      const notices: Notices = [];
      const result = await invoke(who, body, idempotencyKey, notices);
      logCall(request, who, body.action, Date.now() - started, true);
      return { ok: true, result, ...warn(reply, notices) };
    } catch (error) { logCall(request, who, body.action, Date.now() - started, false); throw error; }
  });
  app.get("/how-tos", async (request, reply) => { const { auth } = await caller(request, reply); return { ok: true, ...(await howTos(auth.orgId, (request.query as Record<string, string | undefined>).q)) }; });
  app.get("/how-tos/:id", async (request, reply) => { const { auth } = await caller(request, reply); const result = await howTo(auth.orgId, param(request, "id")); if (!result.found) reply.code(404); return { ok: result.found, how_to: result }; });

  // --- The signed-in person managing connections
  const person = (request: FastifyRequest) => requirePlatformAuth(request, { orgId: param(request, "orgId"), csrf: !["GET", "HEAD"].includes(request.method) });
  app.get("/organizations/:orgId/connections/options", async (request) => {
    const auth = await person(request);
    const on = await isCapabilityEnabled(auth.orgId, API_CAPABILITY);
    return { ok: true, user_id: auth.userId, enabled: on, may_connect: on && hasPermission(auth, CONNECT_PERMISSION), may_write: on && hasPermission(auth, WRITE_PERMISSION),
      is_admin: hasPermission(auth, ADMIN_PERMISSION), client_kinds: CLIENT_KINDS, mcp_path: "/v1/api/mcp" };
  });
  app.get("/organizations/:orgId/connections", async (request) => {
    const auth = await person(request);
    const all = (request.query as Record<string, string | undefined>).all === "1";
    const connections = await listConnections(auth, { all });
    if (!all) return { ok: true, connections };
    // Administrators see whose connection each one is (Settings > API & agents, "Everyone's connections").
    const ids = [...new Set(connections.map((connection) => connection.user_id))];
    const users = await readDocuments(auth.orgId, "users", ids).catch(() => ids.map(() => null));
    const names = new Map(ids.map((id, index) => [id, personName(users[index]?.data)]));
    return { ok: true, connections: connections.map((connection) => ({ ...connection, person_name: names.get(connection.user_id) || "" })) };
  });
  app.post("/organizations/:orgId/connections", async (request, reply) => {
    const auth = await person(request);
    const body = z.object({ name: z.string().min(1).max(80), client_kind: z.string().max(40).optional(), scope: z.enum(["read", "read_write"]).default("read"), days: z.number().int().min(1).max(365).optional() }).strict().parse(request.body ?? {});
    reply.code(201);
    return { ok: true, ...(await createConnectionKey(auth, body)) };
  });
  app.delete("/organizations/:orgId/connections/:connectionId", async (request) => {
    const auth = await person(request);
    return { ok: true, connection: await revokeConnection(auth, param(request, "connectionId")) };
  });

  // --- FirstMate staff: the restricted operations opened for one organization (no screen yet)
  app.get("/staff/organizations/:orgId/policy", async (request) => ({ ok: true, policy: await readOrganizationPolicy(param(request, "orgId")) }));
  app.put("/staff/organizations/:orgId/policy", async (request) => {
    const principal = await requestPrincipal(request);
    const body = z.object({ restricted_open: z.array(z.string().max(300)).max(400), note: z.string().max(500).optional() }).strict().parse(request.body ?? {});
    const email = principal.kind === "staff" ? principal.staff.email : "system";
    return { ok: true, policy: await setOrganizationPolicy(param(request, "orgId"), body, email) };
  });
}
