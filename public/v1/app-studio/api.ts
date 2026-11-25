import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { ZodError, z } from "zod";
import { hasPermission, requirePlatformAuth } from "../platform/auth.js";
import { badRequest, PlatformError } from "../platform/errors.js";
import { acceptDisclosure, authorOf, buildCommit, createApp, disclosureState, listApps, listEvents, listVersions, publishApp, readApp, requireBuilder, requireManager, unpublishApp, updateApp } from "./apps.js";
import { SURFACE_KINDS, fileChangeSchema } from "./contracts.js";
import { runtimeApps, runtimeBundle, runtimeRead, runtimeSession, runtimeWrite, type Channel } from "./gateway.js";
import { contentOrigin, currentKitVersion, kitVersions } from "./kit.js";
import { exportPackage, importPackage } from "./package.js";
import { BUILD_PERMISSION, MANAGE_PERMISSION, STUDIO_CAPABILITY, appOperationCatalog, listGrants, manifestRequirements, permissionLabel, publisherIssues, setGrant } from "./permissions.js";
import { commitChanges, diffCommits, listCommits, readFile, readTree, restoreCommit } from "./repository.js";
import { registerAppStudioExtensions } from "./extensions.js";
import { invokeAction } from "../platform/publication/actions.js";
import { userPublicationContext } from "../platform/publication/context.js";
import { listAccessRoles } from "../workforce/access.js";
import { announceHead, announcePublished } from "./live.js";

/**
 * /v1/app-studio (docs/architecture/app-studio.md). Three groups of routes:
 *   - `/organizations/:orgId/studio|apps/...`: building, for people with Build custom apps (publishing and access
 *     need Manage custom apps);
 *   - `/organizations/:orgId/runtime/...`: what the portal asks on a running app's behalf, as the signed-in person;
 *   - the assistant, outside agents and frame routes added by `registerAppStudioExtensions`.
 * Reads the runtime makes are GETs so the offline layer keeps them like any other read.
 */
const param = (request: FastifyRequest, key: string) => String((request.params as Record<string, unknown>)[key] ?? "").trim();
const query = (request: FastifyRequest, key: string) => String((request.query as Record<string, unknown> | undefined)?.[key] ?? "").trim();
const channelOf = (value: string): Channel => value === "development" ? "development" : "published";

export const registerAppStudioApi: FastifyPluginAsync = async (app) => {
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) { reply.code(400); return reply.send({ ok: false, error: "validation_error", message: error.issues[0]?.message || "Invalid request.", issues: error.issues.slice(0, 20) }); }
    if (error instanceof PlatformError) { reply.code(error.statusCode); return reply.send({ ok: false, error: error.code, message: error.message, details: error.details ?? null }); }
    const status = Number((error as { statusCode?: number }).statusCode);
    if (status >= 400 && status < 500) { reply.code(status); return reply.send({ ok: false, error: "bad_request", message: String((error as Error).message || "Invalid request.") }); }
    app.log.error(error);
    reply.code(500);
    return reply.send({ ok: false, error: "internal_error", message: "An unexpected error occurred." });
  });
  const auth = (request: FastifyRequest) => requirePlatformAuth(request, { orgId: param(request, "orgId"), capability: STUDIO_CAPABILITY, csrf: !["GET", "HEAD"].includes(request.method) });
  const builder = async (request: FastifyRequest) => { const ctx = await auth(request); await requireBuilder(ctx); return ctx; };
  const appId = (request: FastifyRequest) => param(request, "appId");

  app.get("/", async () => ({ ok: true, api: "app-studio" }));

  // --- Studio: the list, the disclosure, a new app
  app.get("/organizations/:orgId/studio", async (request) => {
    const ctx = await builder(request);
    return { ok: true, disclosure: await disclosureState(ctx), apps: await listApps(ctx.orgId, { includeArchived: query(request, "archived") === "1" }),
      can: { build: hasPermission(ctx, BUILD_PERMISSION), manage: hasPermission(ctx, MANAGE_PERMISSION) }, kit: { current: currentKitVersion(), versions: kitVersions().map(({ id, status, released, notes }) => ({ id, status, released, notes })) },
      surfaces: SURFACE_KINDS };
  });
  app.post("/organizations/:orgId/studio/disclosure", async (request) => {
    const body = z.object({ name: z.string().max(120) }).strict().parse(request.body ?? {});
    return { ok: true, disclosure: await acceptDisclosure(await auth(request), body.name) };
  });
  app.get("/organizations/:orgId/studio/catalog", async (request) => {
    await builder(request);
    return { ok: true, operations: appOperationCatalog() };
  });
  app.post("/organizations/:orgId/apps", async (request, reply) => {
    const body = z.object({ details: z.unknown(), surfaces: z.array(z.enum(SURFACE_KINDS)).min(1).max(4) }).strict().parse(request.body ?? {});
    reply.code(201);
    return { ok: true, app: await createApp(await auth(request), { details: body.details, surfaces: body.surfaces }) };
  });
  app.post("/organizations/:orgId/apps/import", async (request, reply) => {
    const body = z.object({ package: z.unknown() }).strict().parse(request.body ?? {});
    reply.code(201);
    return { ok: true, app: await importPackage(await auth(request), body.package) };
  });

  // --- One app
  app.get("/organizations/:orgId/apps/:appId", async (request) => {
    const ctx = await builder(request);
    const record = await readApp(ctx.orgId, appId(request));
    const [tree, versions] = await Promise.all([readTree(ctx.orgId, record.id, record.head_commit_id), listVersions(ctx.orgId, record.id)]);
    return { ok: true, app: record, tree, versions };
  });
  app.patch("/organizations/:orgId/apps/:appId", async (request) => {
    const body = z.object({ details: z.unknown().optional(), visibility: z.enum(["everyone", "selected"]).optional(), status: z.enum(["active", "archived"]).optional(), expected_revision: z.number().int().optional() }).strict().parse(request.body ?? {});
    return { ok: true, app: await updateApp(await auth(request), appId(request), body) };
  });

  // --- The repository
  app.get("/organizations/:orgId/apps/:appId/file", async (request) => {
    const ctx = await builder(request);
    const record = await readApp(ctx.orgId, appId(request));
    const file = await readFile(ctx.orgId, record.id, query(request, "commit") || record.head_commit_id, query(request, "path"));
    if (!file) throw new PlatformError("app_file_not_found", 404, "That file is not in the app.");
    return { ok: true, file, head: record.head_commit_id };
  });
  app.post("/organizations/:orgId/apps/:appId/commits", async (request, reply) => {
    const ctx = await builder(request);
    const body = z.object({ expected_head: z.string().max(40).optional(), message: z.string().max(400).default("Edit by hand"), changes: z.array(fileChangeSchema).min(1).max(100) }).strict().parse(request.body ?? {});
    const result = await commitChanges({ organizationId: ctx.orgId, appId: appId(request), ...(body.expected_head !== undefined ? { expectedHead: body.expected_head } : {}), changes: body.changes, message: body.message, author: authorOf(ctx) });
    await announceHead(ctx.orgId, appId(request), result.head, "user");
    reply.code(result.commit ? 201 : 200);
    return { ok: true, commit: result.commit, head: result.head, tree: result.tree };
  });
  app.get("/organizations/:orgId/apps/:appId/commits", async (request) => {
    const ctx = await builder(request);
    const before = Number(query(request, "before")) || undefined;
    return { ok: true, commits: await listCommits(ctx.orgId, appId(request), { limit: Number(query(request, "limit")) || 50, ...(before ? { beforeSeq: before } : {}) }) };
  });
  app.get("/organizations/:orgId/apps/:appId/diff", async (request) => {
    const ctx = await builder(request);
    const to = query(request, "to");
    if (!to) throw badRequest("app_diff_to", "Say which commit to show.");
    const path = query(request, "path");
    return { ok: true, files: await diffCommits(ctx.orgId, appId(request), query(request, "from"), to, path ? { paths: [path] } : {}) };
  });
  app.post("/organizations/:orgId/apps/:appId/restore", async (request) => {
    const ctx = await builder(request);
    const body = z.object({ commit_id: z.string().max(40), expected_head: z.string().max(40).optional() }).strict().parse(request.body ?? {});
    const result = await restoreCommit({ organizationId: ctx.orgId, appId: appId(request), commitId: body.commit_id, author: authorOf(ctx), ...(body.expected_head !== undefined ? { expectedHead: body.expected_head } : {}) });
    await announceHead(ctx.orgId, appId(request), result.head, "user");
    return { ok: true, commit: result.commit, head: result.head, tree: result.tree };
  });

  // --- Build, publish, versions
  app.get("/organizations/:orgId/apps/:appId/build", async (request) => {
    const ctx = await builder(request);
    const record = await readApp(ctx.orgId, appId(request));
    const commit = query(request, "commit") || record.head_commit_id;
    const build = await buildCommit(ctx.orgId, record.id, commit);
    const catalog = build.requirements ? new Map(appOperationCatalog().map((operation) => [`${operation.kind}:${operation.id}`, operation])) : new Map();
    return { ok: true, commit_id: commit, built: build.ok, diagnostics: build.diagnostics, bundle: build.bundle ? { hash: build.bundle.hash, bytes: build.bundle.bytes, kit: build.bundle.kit, entries: build.bundle.entries } : null,
      requirements: build.requirements, publish_issues: build.requirements ? await publisherIssues(ctx, build.requirements) : [],
      operations: (build.requirements?.operations || []).map((operation) => ({ ...operation, description: catalog.get(`${operation.kind}:${operation.id}`)?.description || "" })),
      permission_labels: Object.fromEntries((build.requirements?.permissions || []).map((key) => [key, permissionLabel(key)])) };
  });
  app.post("/organizations/:orgId/apps/:appId/publish", async (request) => {
    const body = z.object({ commit_id: z.string().max(40).optional(), notes: z.string().max(600).optional() }).strict().parse(request.body ?? {});
    const ctx = await auth(request);
    const result = await publishApp(ctx, appId(request), body);
    await announcePublished(ctx.orgId, appId(request), result.version);
    return { ok: true, ...result };
  });
  app.post("/organizations/:orgId/apps/:appId/unpublish", async (request) => {
    const ctx = await auth(request);
    const record = await unpublishApp(ctx, appId(request));
    await announcePublished(ctx.orgId, record.id, 0);
    return { ok: true, app: record };
  });
  app.get("/organizations/:orgId/apps/:appId/versions", async (request) => {
    const ctx = await builder(request);
    return { ok: true, versions: await listVersions(ctx.orgId, appId(request)) };
  });
  app.get("/organizations/:orgId/apps/:appId/events", async (request) => {
    const ctx = await builder(request);
    return { ok: true, events: await listEvents(ctx.orgId, appId(request)) };
  });
  app.get("/organizations/:orgId/apps/:appId/package", async (request) => {
    const ctx = await builder(request);
    return { ok: true, package: await exportPackage(ctx.orgId, appId(request), query(request, "commit") || undefined) };
  });

  // --- Who has what in this app
  const publishedRequirements = async (orgId: string, id: string) => {
    const record = await readApp(orgId, id);
    const versions = record.published_version ? await listVersions(orgId, id) : [];
    const live = versions.find((version) => version.version === record.published_version);
    if (live) return { record, requirements: live.requirements, source: "published" as const };
    const build = record.head_commit_id ? await buildCommit(orgId, id, record.head_commit_id) : null;
    return { record, requirements: build?.requirements || manifestRequirements({ manifest: 1, kit: currentKitVersion(), surfaces: {}, data: [], actions: [], permissions: [], media: false }).requirements, source: "development" as const };
  };
  app.get("/organizations/:orgId/apps/:appId/access", async (request) => {
    const ctx = await auth(request);
    await requireManager(ctx);
    const { record, requirements, source } = await publishedRequirements(ctx.orgId, appId(request));
    // Who can be chosen. Roles are names only. People come from the directory as this manager may see it: without that
    // access the list is empty and they give permissions to roles instead.
    const roles = (await listAccessRoles(ctx.orgId)).map((role) => ({ id: String(role.id), name: String(role.name || role.id) }));
    let users: { id: string; name: string; email: string }[] = [], usersUnavailable = false;
    try {
      const listed = await invokeAction(userPublicationContext(ctx), { action: "workforce.users.list", target: { scope: "organization", organizationId: ctx.orgId } }, {});
      users = (Array.isArray(listed.value) ? listed.value : []).map((user) => { const item = user as Record<string, unknown>; return { id: String(item.id || ""), name: String(item.name || item.email || item.id || ""), email: String(item.email || "") }; }).filter((user) => user.id);
    } catch { usersUnavailable = true; }
    return { ok: true, visibility: record.visibility, source, requirements, grants: await listGrants(ctx.orgId, record.id),
      // What this manager may hand out: only what they hold.
      grantable: requirements.permissions.filter((permission) => hasPermission(ctx, permission)),
      permission_labels: Object.fromEntries(requirements.permissions.map((key) => [key, permissionLabel(key)])),
      subjects: { roles, users, users_unavailable: usersUnavailable } };
  });
  app.put("/organizations/:orgId/apps/:appId/grants", async (request) => {
    const ctx = await auth(request);
    const body = z.object({ permission: z.string().max(140), subject_kind: z.enum(["user", "role"]), subject_id: z.string().max(120), allow: z.boolean().nullable() }).strict().parse(request.body ?? {});
    const { record, requirements } = await publishedRequirements(ctx.orgId, appId(request));
    await setGrant(ctx, record.id, requirements, body);
    return { ok: true, grants: await listGrants(ctx.orgId, record.id) };
  });

  // --- Runtime: what the portal asks for a running app, as the signed-in person
  app.get("/organizations/:orgId/runtime/apps", async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: param(request, "orgId") });
    return { ok: true, apps: await runtimeApps(ctx, { development: query(request, "development").split(",").filter((id) => /^capp_[a-z0-9]{12}$/.test(id)) }) };
  });
  // `frame_origin` is where the page may load the frame's document from (the content host), or "" for `srcdoc` only.
  // It is added here, not in the gateway: a server preview has no network and always runs the frame from `srcdoc`.
  app.get("/organizations/:orgId/runtime/:appId/session", async (request) => ({ ok: true, session: { ...(await runtimeSession(await auth(request), appId(request), channelOf(query(request, "channel")))), frame_origin: contentOrigin() } }));
  app.get("/organizations/:orgId/runtime/:appId/bundle", async (request, reply) => {
    const bundle = await runtimeBundle(await auth(request), appId(request), channelOf(query(request, "channel")), query(request, "hash"));
    reply.header("Cache-Control", "private, max-age=31536000, immutable");
    return { ok: true, bundle };
  });
  app.get("/organizations/:orgId/runtime/:appId/read", async (request) => {
    let input: unknown;
    try { input = JSON.parse(Buffer.from(query(request, "q"), "base64url").toString("utf8")); } catch { throw badRequest("app_read_query", "The read request could not be decoded."); }
    return { ok: true, result: await runtimeRead(await auth(request), appId(request), channelOf(query(request, "channel")), input) };
  });
  app.post("/organizations/:orgId/runtime/:appId/write", async (request) => {
    const body = z.object({ channel: z.enum(["published", "development"]).default("published"), request: z.unknown() }).strict().parse(request.body ?? {});
    return { ok: true, result: await runtimeWrite(await auth(request), appId(request), body.channel, body.request) };
  });

  await registerAppStudioExtensions(app, { auth, builder, appId, param, query });
};
