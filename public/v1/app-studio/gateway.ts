import { randomUUID } from "node:crypto";
import { z } from "zod";
import { hasPermission, requireCapability, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden, notFound, PlatformError } from "../platform/errors.js";
import { authorizeAction, describeAction, invokeAction } from "../platform/publication/actions.js";
import { appPublicationContext } from "../platform/publication/context.js";
import type { SourceRef, TargetRef } from "../platform/publication/contracts.js";
import { listPublishedData, readPublishedData } from "../platform/publication/providers.js";
import { selectPublishedData, selectionSchema } from "../platform/publication/select.js";
import { validateJson } from "../platform/publication/validation.js";
import { buildCommit, publishedApps, readApp, readVersion, requireBuilder, surfaceAppId, type AppRecord, type AppVersion } from "./apps.js";
import type { Bundle } from "./bundle.js";
import { LIMITS, SURFACE_KINDS, type Diagnostic, type SurfaceKind } from "./contracts.js";
import { BUILD_PERMISSION, STUDIO_CAPABILITY, authForOperation, operationAllowedFor, publisherStillAllows, viewerGrants, type AppRequirements } from "./permissions.js";
import { appStudioStore, json, num, text } from "./storage.js";

/**
 * The gate above every custom app (docs/architecture/app-studio.md, "The gateway"). A frame has no session and no
 * network; the portal page asks here on its behalf, as the signed-in person. For every request this decides, on the
 * server, from stored data only:
 *
 *   - the person has the app (App experience), or is building it (the development channel);
 *   - the operation is one the running version declared;
 *   - for a published version, whoever published it could still use that operation today;
 *   - the person may use it: their own permissions, plus what they were given in this app.
 *
 * and then asks the publication layer with an app grant, which refuses anything else again.
 */
export type Channel = "published" | "development";
const ident = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/);
const targetSchema = z.object({ scope: z.enum(["global", "organization", "project"]).default("organization"), projectId: z.string().max(160).optional(), branchId: z.string().max(160).optional(), id: z.string().max(240).optional() }).strict();
const sourceSchema = z.object({ provider: ident, export: ident, version: ident.optional(), target: targetSchema.optional(), args: z.record(z.unknown()).optional(), path: z.string().max(2000).optional() }).strict();
const storageScope = z.enum(["organization", "user"]);
const storageKey = z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/, "A storage key is 1 to 120 letters, digits, '.', '_', ':' or '-'.");

export const readRequestSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("data.read"), source: sourceSchema }).strict(),
  z.object({ op: z.literal("data.list"), source: sourceSchema, limit: z.number().int().min(1).max(200).optional(), cursor: z.string().max(8000).optional() }).strict(),
  z.object({ op: z.literal("data.select"), source: sourceSchema, selection: selectionSchema.optional(), fields: z.array(z.string().max(200)).max(60).optional() }).strict(),
  z.object({ op: z.literal("storage.get"), scope: storageScope, key: storageKey }).strict(),
  z.object({ op: z.literal("storage.list"), scope: storageScope, prefix: z.string().max(120).optional() }).strict()
]);
export const writeRequestSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("actions.invoke"), action: ident, version: ident.optional(), target: targetSchema.optional(), input: z.record(z.unknown()).default({}), idempotencyKey: z.string().min(1).max(200).optional() }).strict(),
  z.object({ op: z.literal("storage.set"), scope: storageScope, key: storageKey, value: z.unknown() }).strict(),
  z.object({ op: z.literal("storage.delete"), scope: storageScope, key: storageKey }).strict()
]);
export type ReadRequest = z.infer<typeof readRequestSchema>;
export type WriteRequest = z.infer<typeof writeRequestSchema>;

type Runtime = {
  app: AppRecord; channel: Channel; version: number; commitId: string; bundle: Bundle | null; requirements: AppRequirements;
  publishedBy: string; diagnostics: Diagnostic[];
};

const versions = new Map<string, AppVersion>();
async function cachedVersion(organizationId: string, appId: string, version: number) {
  const key = `${organizationId}:${appId}:${version}`;
  const hit = versions.get(key);
  if (hit) return hit;
  const found = await readVersion(organizationId, appId, version);
  if (found) { versions.set(key, found); if (versions.size > 300) versions.delete(versions.keys().next().value as string); }
  return found;
}

/** Whether App experience gives this person any place this app appears. */
export function viewerHasApp(auth: PlatformAuthContext, appId: string) {
  const prefix = `custom.${appId}.`;
  return (auth.appEntitlements || []).some((entry) => entry.id.startsWith(prefix) && entry.allowed === true && !entry.restricted);
}

async function loadRuntime(auth: PlatformAuthContext, appId: string, channel: Channel): Promise<Runtime> {
  await requireCapability(auth, STUDIO_CAPABILITY);
  const app = await readApp(auth.orgId, appId);
  if (channel === "development") {
    await requireBuilder(auth);
    if (!app.head_commit_id) throw notFound("app_empty", "This app has no files yet.");
    const build = await buildCommit(auth.orgId, appId, app.head_commit_id);
    return { app, channel, version: 0, commitId: app.head_commit_id, bundle: build.ok ? build.bundle : null, requirements: build.requirements || { operations: [], permissions: [], custom: [] }, publishedBy: "", diagnostics: build.diagnostics };
  }
  if (app.status !== "active" || !app.published_version) throw notFound("app_not_published", "This app is not available.");
  if (!viewerHasApp(auth, appId)) throw forbidden("app_access_denied", "This app is not part of your app experience.");
  const version = await cachedVersion(auth.orgId, appId, app.published_version);
  if (!version) throw notFound("app_not_published", "This app is not available.");
  return { app, channel, version: version.version, commitId: version.commit_id, bundle: version.bundle, requirements: version.requirements, publishedBy: version.published_by, diagnostics: [] };
}

// --- Limits: one misbehaving app cannot starve the organization. Counted per person per app on this process.
const windows = new Map<string, { start: number; count: number }>();
const WINDOW_MS = 10_000, WINDOW_CALLS = 240;
function rateLimit(auth: PlatformAuthContext, appId: string) {
  const key = `${auth.orgId}:${appId}:${auth.userId}`;
  const now = Date.now();
  const hit = windows.get(key);
  if (!hit || now - hit.start > WINDOW_MS) { windows.set(key, { start: now, count: 1 }); if (windows.size > 5000) for (const [entry, value] of windows) if (now - value.start > WINDOW_MS) windows.delete(entry); return; }
  hit.count += 1;
  if (hit.count > WINDOW_CALLS) throw new PlatformError("app_rate_limited", 429, "This app is asking for too much at once. Wait a moment.");
}

const usage = new Map<string, { calls: number; denied: number; errors: number }>();
let usageTimer: NodeJS.Timeout | null = null;
function count(organizationId: string, appId: string, field: "calls" | "denied" | "errors") {
  const key = `${organizationId}\n${appId}\n${new Date().toISOString().slice(0, 10)}`;
  const entry = usage.get(key) || { calls: 0, denied: 0, errors: 0 };
  entry[field] += 1;
  usage.set(key, entry);
  usageTimer ??= setTimeout(() => { usageTimer = null; void flushUsage(); }, 5000);
  usageTimer.unref?.();
}
export async function flushUsage() {
  const pending = [...usage.entries()];
  usage.clear();
  for (const [key, entry] of pending) {
    const [organizationId = "", appId = "", day = ""] = key.split("\n");
    await appStudioStore().prepare(`INSERT INTO app_studio_usage (organization_id, app_id, day, calls, denied, errors) VALUES (?,?,?,?,?,?)
      ON CONFLICT(organization_id, app_id, day) DO UPDATE SET calls=app_studio_usage.calls+excluded.calls, denied=app_studio_usage.denied+excluded.denied, errors=app_studio_usage.errors+excluded.errors`)
      .run(organizationId, appId, day, entry.calls, entry.denied, entry.errors).catch(() => undefined);
  }
}

function targetOf(auth: PlatformAuthContext, input: z.infer<typeof targetSchema> | undefined): TargetRef {
  const target = input || { scope: "organization" as const };
  if (target.scope === "global") return { scope: "global", ...(target.id ? { id: target.id } : {}) };
  // The organization is always the signed-in person's. An app never names one.
  return { scope: target.scope, organizationId: auth.orgId, ...(target.projectId ? { projectId: target.projectId } : {}), ...(target.branchId ? { branchId: target.branchId } : {}), ...(target.id ? { id: target.id } : {}) };
}

type Declared = AppRequirements["operations"][number];
async function operationContext(auth: PlatformAuthContext, runtime: Runtime, kind: "data" | "action", id: string, mode: "evaluate" | "command", invocationId?: string) {
  const declared: Declared | undefined = runtime.requirements.operations.find((operation) => operation.kind === kind && operation.id === id);
  if (!declared) {
    throw forbidden("app_operation_undeclared", `This app has not declared ${id}. Add it to "${kind === "data" ? "data" : "actions"}" in app.json.`, { operation: id, kind });
  }
  if (runtime.channel === "published" && !(await publisherStillAllows(auth.orgId, runtime.publishedBy, kind, id, auth))) {
    throw forbidden("app_publisher_lapsed", `Whoever published this app can no longer use ${id}. Someone who can needs to publish it again.`, { operation: id });
  }
  const grants = await viewerGrants(auth, runtime.app.id, runtime.requirements);
  const acting = authForOperation(auth, declared, grants.elevated);
  // A read may only reach data; an action may reach itself and the data the app declared.
  const operations = runtime.requirements.operations.filter((operation) => operation.kind === "data" || (kind === "action" && operation.id === id)).map((operation) => operation.id);
  return appPublicationContext(acting, { appId: runtime.app.id, operations, mode, ...(invocationId ? { invocationId } : {}) });
}

const storageScopeKey = (auth: PlatformAuthContext, runtime: Runtime, scope: "organization" | "user") => `${runtime.channel === "development" ? "dev:" : ""}${scope === "user" ? `user:${auth.userId}` : "org"}`;

async function guarded<T>(auth: PlatformAuthContext, appId: string, run: () => Promise<T>): Promise<T> {
  rateLimit(auth, appId);
  count(auth.orgId, appId, "calls");
  try { return await run(); } catch (error) {
    count(auth.orgId, appId, error instanceof PlatformError && (error.statusCode === 403 || error.statusCode === 401) ? "denied" : "errors");
    throw error;
  }
}

export async function runtimeRead(auth: PlatformAuthContext, appId: string, channel: Channel, input: unknown) {
  const request = readRequestSchema.parse(input);
  return guarded(auth, appId, async () => {
    const runtime = await loadRuntime(auth, appId, channel);
    if (request.op === "storage.get") {
      const row = await appStudioStore().prepare("SELECT value_json, updated_at FROM app_studio_data WHERE organization_id=? AND app_id=? AND scope=? AND item_key=?").get(auth.orgId, appId, storageScopeKey(auth, runtime, request.scope), request.key);
      return { found: !!row, value: row ? json<unknown>(row.value_json, null) : null, updated_at: num(row?.updated_at) };
    }
    if (request.op === "storage.list") {
      const rows = await appStudioStore().prepare("SELECT item_key, size, updated_at FROM app_studio_data WHERE organization_id=? AND app_id=? AND scope=? ORDER BY item_key").all(auth.orgId, appId, storageScopeKey(auth, runtime, request.scope));
      return { keys: rows.map((row) => ({ key: text(row.item_key), size: num(row.size), updated_at: num(row.updated_at) })).filter((entry) => !request.prefix || entry.key.startsWith(request.prefix)) };
    }
    const id = `${request.source.provider}.${request.source.export}`;
    const ctx = await operationContext(auth, runtime, "data", id, "evaluate");
    const source: SourceRef = { provider: request.source.provider, export: request.source.export, ...(request.source.version ? { version: request.source.version } : {}), target: targetOf(auth, request.source.target),
      ...(request.source.args ? { args: request.source.args } : {}), ...(request.op === "data.read" && request.source.path ? { path: request.source.path } : {}) };
    if (request.op === "data.read") {
      const result = await readPublishedData(ctx, source);
      return result.status === "ready" ? { status: "ready", value: result.value, revision: result.source.revision, captured_at: result.capturedAt } : result;
    }
    if (request.op === "data.list") return listPublishedData(ctx, source, { limit: request.limit ?? 50, ...(request.cursor ? { cursor: request.cursor } : {}) });
    const selected = await selectPublishedData(ctx, source, request.selection || {});
    if (selected.status !== "ready") return selected;
    const pick = request.fields?.length ? (value: Record<string, unknown>) => Object.fromEntries(request.fields!.map((field) => [field, field.split(".").reduce<unknown>((at, part) => (at && typeof at === "object" ? (at as Record<string, unknown>)[part] : undefined), value)])) : (value: Record<string, unknown>) => value;
    return { status: "ready", rows: selected.rows.map((row) => ({ key: row.key, revision: row.revision, value: pick(row.value) })) };
  });
}

export async function runtimeWrite(auth: PlatformAuthContext, appId: string, channel: Channel, input: unknown, options: { dryRun?: boolean } = {}) {
  const request = writeRequestSchema.parse(input);
  return guarded(auth, appId, async () => {
    const runtime = await loadRuntime(auth, appId, channel);
    const db = appStudioStore();
    if (request.op === "storage.delete") {
      if (!options.dryRun) await db.prepare("DELETE FROM app_studio_data WHERE organization_id=? AND app_id=? AND scope=? AND item_key=?").run(auth.orgId, appId, storageScopeKey(auth, runtime, request.scope), request.key);
      return { ok: true, ...(options.dryRun ? { simulated: true } : {}) };
    }
    if (request.op === "storage.set") {
      const value = JSON.stringify(request.value ?? null);
      const size = Buffer.byteLength(value);
      if (size > LIMITS.storageValueBytes) throw badRequest("app_storage_value_too_large", `A stored value is at most ${LIMITS.storageValueBytes} bytes.`);
      const scope = storageScopeKey(auth, runtime, request.scope);
      if (options.dryRun) return { ok: true, simulated: true };
      await db.transaction(async (tx) => {
        const totals = await tx.prepare("SELECT COUNT(*) AS items, COALESCE(SUM(size),0) AS bytes FROM app_studio_data WHERE organization_id=? AND app_id=? AND scope=? AND item_key<>?").get(auth.orgId, appId, scope, request.key);
        if (num(totals?.items) >= LIMITS.storageKeysPerScope) throw badRequest("app_storage_full", `An app stores at most ${LIMITS.storageKeysPerScope} keys per person or organization.`);
        if (num(totals?.bytes) + size > LIMITS.storageBytesPerScope) throw badRequest("app_storage_full", "This app's storage is full.");
        await tx.prepare(`INSERT INTO app_studio_data (organization_id, app_id, scope, item_key, value_json, size, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?)
          ON CONFLICT(organization_id, app_id, scope, item_key) DO UPDATE SET value_json=excluded.value_json, size=excluded.size, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
          .run(auth.orgId, appId, scope, request.key, value, size, auth.userId, Date.now());
      }, `app-data:${auth.orgId}:${appId}:${scope}`);
      return { ok: true };
    }
    const invocationId = randomUUID();
    const ctx = await operationContext(auth, runtime, "action", request.action, "command", invocationId);
    const ref = { action: request.action, ...(request.version ? { version: request.version } : {}), target: targetOf(auth, request.target) };
    const definition = describeAction(request.action, request.version);
    if (!definition) throw notFound("action_not_found", "The requested action version is unavailable.");
    if (options.dryRun && (definition.effect === "write" || definition.effect === "external")) {
      // An assistant's or an outside agent's test run: authorized and validated exactly as it would be, then not done.
      await authorizeAction(ctx, ref);
      validateJson(definition.inputSchema, request.input, "action input");
      return { simulated: true, action: definition.id, effect: definition.effect };
    }
    // Keys are the app's own: the same key from another app, or from the person outside it, is a different request.
    const key = definition.idempotency === "none" ? undefined : `app:${appId}:${request.idempotencyKey || invocationId}`;
    const result = await invokeAction(ctx, ref, request.input, key ? { idempotencyKey: key } : {});
    return { value: result.value, receipt: { id: result.receipt.id, replayed: result.receipt.replayed } };
  });
}

/** The apps this person has, for the portal to add to its menus, windows and top bar. */
export async function runtimeApps(auth: PlatformAuthContext, options: { development?: string[] } = {}) {
  if (auth.capabilities?.effectiveByKey[STUDIO_CAPABILITY] !== true) return [];
  const entitlements = new Map((auth.appEntitlements || []).map((entry) => [entry.id, entry]));
  // A builder can open an app's development version in place: it is listed with the places its newest files declare.
  const development = new Map<string, { title: string; description: string; icon: string; color: string; kit: string; surfaces: { kind: SurfaceKind; id: string; title: string; icon: string; width?: number }[] }>();
  if (options.development?.length && hasPermission(auth, BUILD_PERMISSION)) {
    for (const id of options.development.slice(0, 8)) {
      const app = await readApp(auth.orgId, id).catch(() => null);
      if (!app || app.status !== "active" || !app.head_commit_id) continue;
      const build = await buildCommit(auth.orgId, id, app.head_commit_id);
      const manifest = build.bundle?.manifest;
      if (!manifest) continue;
      development.set(id, { title: app.title, description: app.description, icon: app.icon, color: app.color, kit: manifest.kit, surfaces: SURFACE_KINDS.flatMap((kind) => {
        const surface = manifest.surfaces[kind];
        return surface ? [{ kind, id: surfaceAppId(id, kind), title: surface.title || app.title, icon: surface.icon || app.icon, ...(kind === "tray" && "width" in surface && typeof surface.width === "number" ? { width: surface.width } : {}) }] : [];
      }) });
    }
  }
  const listed = (await publishedApps(auth.orgId)).flatMap((app) => {
    if (development.has(app.id)) return [];
    const surfaces = app.surfaces.flatMap((surface) => {
      const entry = entitlements.get(surface.id);
      return entry && entry.allowed && !entry.restricted ? [{ ...surface, visible: entry.visible, layout: entry.layout || {} }] : [];
    });
    return surfaces.length ? [{ id: app.id, title: app.title, description: app.description, icon: app.icon, color: app.color, version: app.version, kit: app.kit, channel: "published" as const, surfaces }] : [];
  });
  return [...listed, ...[...development].map(([id, app]) => ({ id, title: app.title, description: app.description, icon: app.icon, color: app.color, version: 0, kit: app.kit, channel: "development" as const, surfaces: app.surfaces }))];
}

/** Everything a frame needs to start except the code itself: who is looking, what the app may do for them, and which bundle to load. */
export async function runtimeSession(auth: PlatformAuthContext, appId: string, channel: Channel) {
  const runtime = await loadRuntime(auth, appId, channel);
  const grants = await viewerGrants(auth, appId, runtime.requirements);
  const operations = await Promise.all(runtime.requirements.operations.map(async (operation) => {
    const acting = authForOperation(auth, operation, grants.elevated);
    const allowed = await operationAllowedFor(acting, operation.kind, operation.id) && (runtime.channel !== "published" || await publisherStillAllows(auth.orgId, runtime.publishedBy, operation.kind, operation.id, auth));
    return { id: operation.id, kind: operation.kind, effect: operation.effect, allowed };
  }));
  const manifest = runtime.bundle?.manifest;
  return {
    app: { id: runtime.app.id, title: runtime.app.title, description: runtime.app.description, icon: runtime.app.icon, color: runtime.app.color },
    channel, version: runtime.version, commit_id: runtime.commitId,
    built: !!runtime.bundle, kit: manifest?.kit || "", bundle_hash: runtime.bundle?.hash || "", bundle_bytes: runtime.bundle?.bytes || 0,
    surfaces: manifest ? SURFACE_KINDS.flatMap((kind) => manifest.surfaces[kind] ? [{ kind, title: manifest.surfaces[kind]!.title || runtime.app.title, icon: manifest.surfaces[kind]!.icon || runtime.app.icon }] : []) : [],
    media: !!manifest?.media,
    viewer: { id: auth.userId, name: String(auth.user.name || auth.identity.name || ""), email: String(auth.identity.email || auth.user.email || ""), branch_id: auth.branchId },
    organization: { id: auth.orgId, name: String(auth.organization.name || "") },
    permissions: grants.custom,
    operations,
    diagnostics: channel === "development" ? runtime.diagnostics : []
  };
}

/** The code of one build. Named by hash, so the answer for a hash never changes and can be kept by the browser and offline. */
export async function runtimeBundle(auth: PlatformAuthContext, appId: string, channel: Channel, hash: string) {
  const runtime = await loadRuntime(auth, appId, channel);
  if (!runtime.bundle) throw notFound("app_not_built", "This app does not build yet.", { diagnostics: runtime.diagnostics });
  if (hash && hash !== runtime.bundle.hash) throw notFound("app_bundle_changed", "This build has been replaced. Load the app again.");
  return { hash: runtime.bundle.hash, kit: runtime.bundle.kit, js: runtime.bundle.js, css: runtime.bundle.css, assets: runtime.bundle.assets, entries: runtime.bundle.entries,
    ...(channel === "development" ? { modules: runtime.bundle.modules } : {}) };
}
