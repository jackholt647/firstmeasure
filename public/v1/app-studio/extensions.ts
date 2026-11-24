import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, notFound } from "../platform/errors.js";
import { createThread, listThreads, readThread, registerAppStudioAgent, removeThread, startTurn, stopTurn, studioModels, updateThread } from "./assistant.js";
import { clearConsole, recentConsole, recordConsole } from "./console.js";
import { currentKitVersion, kitVersion, readKitFile } from "./kit.js";
import { previewApp, previewInputSchema, readPreview } from "./preview.js";
import { createAccessKey, handleRemoteMcp, listAccessKeys, remoteOverview, remotePreviewImage, remoteToolCall, requireKeyCaller, revokeAccessKey } from "./remote.js";
import { appOperationCatalog } from "./permissions.js";
import { STUDIO_TOOLS } from "./tools.js";

/** Helpers the main route file shares with the route groups added here. */
export type StudioRouteHelpers = {
  auth: (request: FastifyRequest) => Promise<PlatformAuthContext>;
  builder: (request: FastifyRequest) => Promise<PlatformAuthContext>;
  appId: (request: FastifyRequest) => string;
  param: (request: FastifyRequest, key: string) => string;
  query: (request: FastifyRequest, key: string) => string;
};

const DOC_TOPICS = ["guide", "sdk", "ui", "style", "data", "examples"];
/** The policy a frame's document is served with when it comes from the content host: the same locks as the kit's own, plus the ones only a header can set. */
const FRAME_POLICY = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";

/**
 * The assistant, the development console and previews, access keys, the routes outside agents call with a key, and
 * the frame document (docs/architecture/app-studio.md). Everything under `/organizations/:orgId` is a signed-in
 * builder; everything under `/remote` is a key and never a session.
 */
export async function registerAppStudioExtensions(app: FastifyInstance, helpers: StudioRouteHelpers) {
  const { builder, appId, param, query } = helpers;
  registerAppStudioAgent();

  // --- The assistant
  app.get("/organizations/:orgId/studio/models", async (request) => { await builder(request); return { ok: true, models: studioModels(), default: studioModels()[0]!.id }; });
  app.get("/organizations/:orgId/apps/:appId/threads", async (request) => ({ ok: true, threads: await listThreads(await builder(request), appId(request)) }));
  app.post("/organizations/:orgId/apps/:appId/threads", async (request, reply) => {
    const body = z.object({ model: z.string().max(80).optional() }).strict().parse(request.body ?? {});
    reply.code(201);
    return { ok: true, thread: await createThread(await builder(request), appId(request), body) };
  });
  app.get("/organizations/:orgId/apps/:appId/threads/:threadId", async (request) => ({ ok: true, ...(await readThread(await builder(request), appId(request), param(request, "threadId"))) }));
  app.patch("/organizations/:orgId/apps/:appId/threads/:threadId", async (request) => {
    const body = z.object({ title: z.string().max(120).optional(), model: z.string().max(80).optional(), archived: z.boolean().optional() }).strict().parse(request.body ?? {});
    return { ok: true, ...(await updateThread(await builder(request), appId(request), param(request, "threadId"), body)) };
  });
  app.delete("/organizations/:orgId/apps/:appId/threads/:threadId", async (request) => { await removeThread(await builder(request), appId(request), param(request, "threadId")); return { ok: true }; });
  app.post("/organizations/:orgId/apps/:appId/threads/:threadId/messages", async (request, reply) => {
    const body = z.object({ message: z.string().max(20_000), model: z.string().max(80).optional() }).strict().parse(request.body ?? {});
    reply.code(202);
    return { ok: true, ...(await startTurn(await builder(request), appId(request), param(request, "threadId"), body)) };
  });
  app.post("/organizations/:orgId/apps/:appId/turns/:turnId/stop", async (request) => ({ ok: true, ...(await stopTurn(await builder(request), appId(request), param(request, "turnId"))) }));

  // --- Seeing the app: what a development frame reported, and server previews
  app.post("/organizations/:orgId/apps/:appId/console", async (request) => {
    const ctx = await builder(request);
    const body = z.object({ entries: z.array(z.unknown()).max(20) }).strict().parse(request.body ?? {});
    return { ok: true, added: recordConsole(ctx.orgId, appId(request), ctx.userId, body.entries) };
  });
  app.get("/organizations/:orgId/apps/:appId/console", async (request) => { const ctx = await builder(request); return { ok: true, entries: recentConsole(ctx.orgId, appId(request), 100) }; });
  app.delete("/organizations/:orgId/apps/:appId/console", async (request) => { const ctx = await builder(request); clearConsole(ctx.orgId, appId(request)); return { ok: true }; });
  app.post("/organizations/:orgId/apps/:appId/previews", async (request) => {
    const ctx = await builder(request);
    const { image, ...result } = await previewApp(ctx, appId(request), previewInputSchema.parse(request.body ?? {}));
    return { ok: true, preview: result, has_image: !!image };
  });
  app.get("/organizations/:orgId/apps/:appId/previews/:previewId", async (request) => { const ctx = await builder(request); return { ok: true, preview: await readPreview(ctx.orgId, appId(request), param(request, "previewId")) }; });

  // --- Access keys for a person's own coding agent
  app.get("/organizations/:orgId/apps/:appId/keys", async (request) => ({ ok: true, keys: await listAccessKeys(await builder(request), appId(request)) }));
  app.post("/organizations/:orgId/apps/:appId/keys", async (request, reply) => {
    const body = z.object({ name: z.string().max(80).default("Coding agent"), days: z.number().int().min(1).max(90).optional() }).strict().parse(request.body ?? {});
    reply.code(201);
    return { ok: true, ...(await createAccessKey(await builder(request), appId(request), body)) };
  });
  app.delete("/organizations/:orgId/apps/:appId/keys/:keyId", async (request) => { await revokeAccessKey(await builder(request), appId(request), param(request, "keyId")); return { ok: true }; });

  // --- The kit's documents, for the Studio's own reference panel
  app.get("/organizations/:orgId/studio/docs/:topic", async (request) => {
    await builder(request);
    const topic = param(request, "topic"), version = query(request, "kit") || currentKitVersion();
    if (!DOC_TOPICS.includes(topic) || !kitVersion(version)) throw notFound("app_doc_not_found", "That document does not exist.");
    const content = readKitFile(version, `docs/${topic}.md`);
    if (content === null) throw notFound("app_doc_not_found", "That document does not exist.");
    return { ok: true, topic, kit: version, content };
  });

  // --- Outside agents: a key in the Authorization header, never a session. No cookies are read on these routes.
  app.get("/remote", async (request) => ({ ok: true, ...(await remoteOverview(await requireKeyCaller(request.headers.authorization))) }));
  app.get("/remote/tools", async (request) => { await requireKeyCaller(request.headers.authorization); return { ok: true, tools: STUDIO_TOOLS.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters, read_only: tool.readOnly })) }; });
  app.post("/remote/call", { bodyLimit: 1_200_000 }, async (request) => {
    const caller = await requireKeyCaller(request.headers.authorization);
    const body = z.object({ tool: z.string().max(80), input: z.record(z.unknown()).default({}) }).strict().parse(request.body ?? {});
    const started = Date.now();
    const result = await remoteToolCall(caller, body.tool, body.input);
    const pictures = Array.isArray(result.model_images) ? result.model_images : [];
    delete result.model_images;
    request.log.info({ app_studio_key: caller.key.id, tool: body.tool, ms: Date.now() - started, ok: typeof result.error !== "string" }, "app studio remote tool");
    return { ok: true, result, ...(pictures.length && typeof result.preview_id === "string" ? { image_url: `/v1/app-studio/remote/previews/${result.preview_id}` } : {}) };
  });
  app.get("/remote/previews/:previewId", async (request, reply) => {
    const caller = await requireKeyCaller(request.headers.authorization);
    const picture = await remotePreviewImage(caller, param(request, "previewId"));
    reply.header("Cache-Control", "private, no-store");
    return reply.type(picture.type).send(picture.bytes);
  });
  app.get("/remote/catalog", async (request) => { await requireKeyCaller(request.headers.authorization); return { ok: true, operations: appOperationCatalog() }; });
  app.get("/remote/docs/:topic", async (request, reply) => {
    await requireKeyCaller(request.headers.authorization);
    const topic = param(request, "topic").replace(/\.md$/, "");
    const content = DOC_TOPICS.includes(topic) ? readKitFile(currentKitVersion(), `docs/${topic}.md`) : null;
    if (content === null) throw notFound("app_doc_not_found", `Topics: ${DOC_TOPICS.join(", ")}.`);
    return reply.type("text/markdown; charset=utf-8").send(content);
  });
  app.post("/remote/mcp", { bodyLimit: 1_200_000 }, async (request, reply) => {
    let caller;
    try { caller = await requireKeyCaller(request.headers.authorization); } catch (error) { reply.header("WWW-Authenticate", 'Bearer realm="firstmate-app-studio"'); throw error; }
    const response = await handleRemoteMcp(request.body, caller, (tool, ms, ok) => request.log.info({ app_studio_key: caller.key.id, tool, ms, ok }, "app studio remote tool"));
    if (response === null) return reply.code(202).send();
    return reply.type("application/json").send(response);
  });
  for (const method of ["GET", "DELETE"] as const) app.route({ method, url: "/remote/mcp", handler: async (_request, reply) => reply.code(405).header("Allow", "POST").send({ ok: false, error: "method_not_allowed", message: "This server answers POST only: it has no event stream and no sessions." }) });

  // --- The frame's document, for the content host (a separate site that serves nothing else). It is the kit's
  // shell.html, unchanged, with the policy as headers. It needs no sign-in and says nothing about anyone.
  app.get("/frame/v:version/shell.html", async (request, reply) => {
    const version = param(request, "version");
    const shell = kitVersion(version) ? readKitFile(version, "shell.html") : null;
    if (shell === null) throw badRequest("kit_unknown", "That kit version does not exist.");
    reply.header("Content-Security-Policy", FRAME_POLICY).header("X-Content-Type-Options", "nosniff").header("Referrer-Policy", "no-referrer").header("Cross-Origin-Resource-Policy", "cross-origin").header("Cache-Control", "public, max-age=3600");
    return reply.type("text/html; charset=utf-8").send(shell);
  });
}
