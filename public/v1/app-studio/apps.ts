import { randomBytes, randomUUID } from "node:crypto";
import { hasPermission, requireCapability, type PlatformAuthContext } from "../platform/auth.js";
import { registerOrganizationAppSource, type AppDefinition, type AppSurface } from "../platform/app-experience/registry.js";
import { deviceTypeIds } from "../platform/app-experience/devices.js";
import { badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { buildApp, type Bundle } from "./bundle.js";
import { DISCLOSURE, DISCLOSURE_VERSION, LIMITS, SURFACE_KINDS, appDetailsSchema, type AppDetails, type AppManifest, type CommitAuthor, type Diagnostic, type SurfaceKind } from "./contracts.js";
import { currentKitVersion } from "./kit.js";
import { BUILD_PERMISSION, MANAGE_PERMISSION, STUDIO_CAPABILITY, manifestRequirements, publisherIssues, type AppRequirements } from "./permissions.js";
import { commitChanges, readFiles } from "./repository.js";
import { appStudioStore, json, num, recordAppEvent, text, type Row } from "./storage.js";
import { starterFiles } from "./templates.js";

/**
 * Apps and their published versions (docs/architecture/app-studio.md). An app has a development head (the newest
 * commit) and at most one published version, which is what everyone else runs. Publishing builds a commit, checks
 * that the publisher could use everything it declares, and freezes the result: a version's files never change, and
 * going back is publishing an earlier commit again as a new version.
 */
export type AppRecord = AppDetails & {
  id: string; status: "active" | "archived"; head_commit_id: string; published_version: number; latest_version: number;
  visibility: "everyone" | "selected"; origin: Record<string, unknown>; created_by: string; created_at: number; updated_by: string; updated_at: number; revision: number;
};
export type AppVersion = {
  version: number; commit_id: string; manifest: AppManifest; bundle: Bundle; requirements: AppRequirements; kit_version: string; notes: string; published_by: string; published_at: number;
};

const appOf = (row: Row): AppRecord => ({
  id: text(row.id), title: text(row.title), description: text(row.description), icon: text(row.icon), color: text(row.color),
  status: text(row.status) === "archived" ? "archived" : "active", head_commit_id: text(row.head_commit_id), published_version: num(row.published_version), latest_version: num(row.latest_version),
  visibility: text(row.visibility) === "selected" ? "selected" : "everyone", origin: json(row.origin_json, {}), created_by: text(row.created_by), created_at: num(row.created_at),
  updated_by: text(row.updated_by), updated_at: num(row.updated_at), revision: num(row.revision)
});
const versionOf = (row: Row): AppVersion => ({
  version: num(row.version), commit_id: text(row.commit_id), manifest: json(row.manifest_json, {} as AppManifest), bundle: json(row.bundle_json, {} as Bundle),
  requirements: json(row.requirements_json, { operations: [], permissions: [], custom: [] }), kit_version: text(row.kit_version), notes: text(row.notes), published_by: text(row.published_by), published_at: num(row.published_at)
});

export const authorOf = (auth: PlatformAuthContext): CommitAuthor => ({ kind: "user", id: auth.userId, name: String(auth.user.name || auth.identity.name || auth.identity.email || "") });

/** Building apps needs the organization switch and the permission. Every Studio route starts here. */
export async function requireBuilder(auth: PlatformAuthContext) {
  await requireCapability(auth, STUDIO_CAPABILITY);
  if (!hasPermission(auth, BUILD_PERMISSION)) throw forbidden("app_build_denied", "Building apps needs the Build custom apps permission.");
}
export async function requireManager(auth: PlatformAuthContext) {
  await requireCapability(auth, STUDIO_CAPABILITY);
  if (!hasPermission(auth, MANAGE_PERMISSION)) throw forbidden("app_manage_denied", "This needs the Manage custom apps permission.");
}

// --- The disclosure: accepted once per person and wording, before their first app.
export async function disclosureState(auth: PlatformAuthContext) {
  const row = await appStudioStore().prepare("SELECT accepted_at FROM app_studio_disclosures WHERE organization_id=? AND user_id=? AND version=?").get(auth.orgId, auth.userId, DISCLOSURE_VERSION);
  return { version: DISCLOSURE_VERSION, accepted: !!row, accepted_at: num(row?.accepted_at), title: DISCLOSURE.title, paragraphs: [...DISCLOSURE.paragraphs], accept: DISCLOSURE.accept };
}
export async function acceptDisclosure(auth: PlatformAuthContext, name: string) {
  await requireBuilder(auth);
  const signed = name.trim();
  if (signed.length < 2 || signed.length > 120) throw badRequest("disclosure_name_required", "Type your name to accept.");
  await appStudioStore().prepare("INSERT INTO app_studio_disclosures (organization_id, user_id, version, name, accepted_at) VALUES (?,?,?,?,?) ON CONFLICT(organization_id, user_id, version) DO NOTHING")
    .run(auth.orgId, auth.userId, DISCLOSURE_VERSION, signed, Date.now());
  return disclosureState(auth);
}

export async function readApp(organizationId: string, appId: string): Promise<AppRecord> {
  const row = await appStudioStore().prepare("SELECT * FROM app_studio_apps WHERE organization_id=? AND id=?").get(organizationId, appId);
  if (!row) throw notFound("app_not_found", "This app does not exist.");
  return appOf(row);
}

export async function listApps(organizationId: string, options: { includeArchived?: boolean } = {}): Promise<AppRecord[]> {
  const rows = await appStudioStore().prepare("SELECT * FROM app_studio_apps WHERE organization_id=? ORDER BY updated_at DESC").all(organizationId);
  return rows.map(appOf).filter((app) => options.includeArchived || app.status === "active");
}

export async function createApp(auth: PlatformAuthContext, input: { details: unknown; surfaces: SurfaceKind[]; origin?: Record<string, unknown>; files?: Parameters<typeof commitChanges>[0]["changes"] }) {
  await requireBuilder(auth);
  if (!(await disclosureState(auth)).accepted) throw forbidden("disclosure_required", "Accept the App Studio terms before making an app.");
  const details = appDetailsSchema.parse(input.details);
  const surfaces = [...new Set(input.surfaces)].filter((kind) => (SURFACE_KINDS as readonly string[]).includes(kind));
  if (!surfaces.length && !input.files) throw badRequest("app_surface_required", "Choose where the app appears.");
  const db = appStudioStore();
  const count = await db.prepare("SELECT COUNT(*) AS total FROM app_studio_apps WHERE organization_id=?").get(auth.orgId);
  if (num(count?.total) >= LIMITS.appsPerOrganization) throw conflict("app_limit", `An organization has at most ${LIMITS.appsPerOrganization} apps.`);
  const id = "capp_" + randomBytes(9).toString("hex").slice(0, 12);
  const now = Date.now();
  await db.prepare(`INSERT INTO app_studio_apps (organization_id, id, title, description, icon, color, origin_json, disclosure_json, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(auth.orgId, id, details.title, details.description, details.icon, details.color, JSON.stringify(input.origin || {}), JSON.stringify({ version: DISCLOSURE_VERSION, user_id: auth.userId }), auth.userId, now, auth.userId, now);
  await commitChanges({ organizationId: auth.orgId, appId: id, expectedHead: "", author: authorOf(auth), message: input.files ? "Import the app" : "Start the app",
    changes: input.files || starterFiles({ title: details.title, icon: details.icon, surfaces, kit: currentKitVersion() }) });
  await recordAppEvent(db, { id: randomUUID(), organizationId: auth.orgId, appId: id, kind: "app.created", actorKind: "user", actorId: auth.userId, detail: { title: details.title, surfaces } });
  return readApp(auth.orgId, id);
}

export async function updateApp(auth: PlatformAuthContext, appId: string, input: { details?: unknown; visibility?: "everyone" | "selected"; status?: "active" | "archived"; expected_revision?: number }) {
  if (input.visibility !== undefined || input.status !== undefined) await requireManager(auth); else await requireBuilder(auth);
  const current = await readApp(auth.orgId, appId);
  if (input.expected_revision !== undefined && input.expected_revision !== current.revision) throw conflict("app_revision_conflict", "Someone else changed this app. Reload it.");
  const details = input.details === undefined ? current : appDetailsSchema.parse({ title: current.title, description: current.description, icon: current.icon, color: current.color, ...(input.details as object) });
  const db = appStudioStore();
  await db.prepare("UPDATE app_studio_apps SET title=?, description=?, icon=?, color=?, visibility=?, status=?, updated_by=?, updated_at=?, revision=revision+1 WHERE organization_id=? AND id=?")
    .run(details.title, details.description, details.icon, details.color, input.visibility || current.visibility, input.status || current.status, auth.userId, Date.now(), auth.orgId, appId);
  if (input.status && input.status !== current.status) await recordAppEvent(db, { id: randomUUID(), organizationId: auth.orgId, appId, kind: input.status === "archived" ? "app.archived" : "app.restored", actorKind: "user", actorId: auth.userId });
  if (input.visibility && input.visibility !== current.visibility) await recordAppEvent(db, { id: randomUUID(), organizationId: auth.orgId, appId, kind: "app.visibility", actorKind: "user", actorId: auth.userId, detail: { visibility: input.visibility } });
  invalidateOrganizationApps(auth.orgId);
  return readApp(auth.orgId, appId);
}

// --- Builds. A commit's build is the same forever, so it is kept; only the last few per app are worth the space.
export type BuildOutcome = { ok: boolean; commit_id: string; bundle: Bundle | null; diagnostics: Diagnostic[]; requirements: AppRequirements | null };

export async function buildCommit(organizationId: string, appId: string, commitId: string): Promise<BuildOutcome> {
  const db = appStudioStore();
  const cached = await db.prepare("SELECT ok, bundle_json, diagnostics_json FROM app_studio_builds WHERE organization_id=? AND app_id=? AND commit_id=?").get(organizationId, appId, commitId);
  let ok: boolean, bundle: Bundle | null, diagnostics: Diagnostic[];
  if (cached) {
    ok = num(cached.ok) === 1; bundle = json<Bundle | null>(cached.bundle_json, null); diagnostics = json<Diagnostic[]>(cached.diagnostics_json, []);
  } else {
    const files = await readFiles(organizationId, appId, commitId);
    const result = await buildApp(files.map((file) => ({ path: file.path, encoding: file.encoding, content: file.content })));
    ok = result.ok; bundle = result.bundle; diagnostics = result.diagnostics;
    await db.prepare("INSERT INTO app_studio_builds (organization_id, app_id, commit_id, ok, bundle_json, diagnostics_json, built_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(organization_id, app_id, commit_id) DO NOTHING")
      .run(organizationId, appId, commitId, ok ? 1 : 0, JSON.stringify(bundle), JSON.stringify(diagnostics), Date.now());
    await db.prepare(`DELETE FROM app_studio_builds WHERE organization_id=? AND app_id=? AND commit_id NOT IN
      (SELECT commit_id FROM app_studio_builds WHERE organization_id=? AND app_id=? ORDER BY built_at DESC LIMIT 12)`).run(organizationId, appId, organizationId, appId);
  }
  // What the manifest asks for is looked up against today's catalog every time: an operation can appear or go away between releases.
  if (!bundle) return { ok: false, commit_id: commitId, bundle: null, diagnostics, requirements: null };
  const checked = manifestRequirements(bundle.manifest);
  const all = [...diagnostics, ...checked.diagnostics];
  return { ok: ok && !checked.diagnostics.length, commit_id: commitId, bundle, diagnostics: all, requirements: checked.requirements };
}

export async function readVersion(organizationId: string, appId: string, version: number): Promise<AppVersion | null> {
  const row = await appStudioStore().prepare("SELECT * FROM app_studio_versions WHERE organization_id=? AND app_id=? AND version=?").get(organizationId, appId, version);
  return row ? versionOf(row) : null;
}

export async function listVersions(organizationId: string, appId: string) {
  const rows = await appStudioStore().prepare("SELECT version, commit_id, kit_version, notes, published_by, published_at, requirements_json FROM app_studio_versions WHERE organization_id=? AND app_id=? ORDER BY version DESC LIMIT 200").all(organizationId, appId);
  return rows.map((row) => ({ version: num(row.version), commit_id: text(row.commit_id), kit_version: text(row.kit_version), notes: text(row.notes), published_by: text(row.published_by), published_at: num(row.published_at),
    requirements: json<AppRequirements>(row.requirements_json, { operations: [], permissions: [], custom: [] }) }));
}

/**
 * Publish a commit (the development head unless one is named) as the version everyone runs. Refused with the list of
 * problems when it does not build, declares something that does not exist, or declares something the publisher
 * could not use themself. Publishing an earlier commit again is how an app goes back.
 */
export async function publishApp(auth: PlatformAuthContext, appId: string, input: { commit_id?: string; notes?: string } = {}) {
  await requireManager(auth);
  const app = await readApp(auth.orgId, appId);
  if (app.status !== "active") throw conflict("app_archived", "Restore this app before publishing it.");
  const commitId = input.commit_id || app.head_commit_id;
  if (!commitId) throw badRequest("app_empty", "This app has no files yet.");
  const build = await buildCommit(auth.orgId, appId, commitId);
  const issues = build.requirements ? await publisherIssues(auth, build.requirements) : [];
  const errors = [...build.diagnostics, ...issues].filter((item) => item.severity === "error");
  if (!build.ok || !build.bundle || !build.requirements || errors.length) throw badRequest("app_publish_blocked", "This app cannot be published yet.", { diagnostics: [...build.diagnostics, ...issues] });
  const db = appStudioStore();
  const version = await db.transaction(async (tx) => {
    const row = await tx.prepare("SELECT latest_version FROM app_studio_apps WHERE organization_id=? AND id=?").get(auth.orgId, appId);
    const next = num(row?.latest_version) + 1;
    const now = Date.now();
    await tx.prepare(`INSERT INTO app_studio_versions (organization_id, app_id, version, commit_id, manifest_json, bundle_json, requirements_json, kit_version, notes, published_by, published_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(auth.orgId, appId, next, commitId, JSON.stringify(build.bundle!.manifest), JSON.stringify(build.bundle), JSON.stringify(build.requirements), build.bundle!.kit, String(input.notes || "").slice(0, 600), auth.userId, now);
    await tx.prepare("UPDATE app_studio_apps SET published_version=?, latest_version=?, updated_by=?, updated_at=?, revision=revision+1 WHERE organization_id=? AND id=?").run(next, next, auth.userId, now, auth.orgId, appId);
    await recordAppEvent(tx, { id: randomUUID(), organizationId: auth.orgId, appId, kind: "app.published", actorKind: "user", actorId: auth.userId,
      detail: { version: next, commit_id: commitId, operations: build.requirements!.operations.map((operation) => operation.id) } });
    return next;
  }, `app:${auth.orgId}:${appId}`);
  invalidateOrganizationApps(auth.orgId);
  return { app: await readApp(auth.orgId, appId), version, diagnostics: build.diagnostics };
}

/** Take the app away from everyone but its builders. Its versions and history stay. */
export async function unpublishApp(auth: PlatformAuthContext, appId: string) {
  await requireManager(auth);
  await readApp(auth.orgId, appId);
  const db = appStudioStore();
  await db.prepare("UPDATE app_studio_apps SET published_version=0, updated_by=?, updated_at=?, revision=revision+1 WHERE organization_id=? AND id=?").run(auth.userId, Date.now(), auth.orgId, appId);
  await recordAppEvent(db, { id: randomUUID(), organizationId: auth.orgId, appId, kind: "app.unpublished", actorKind: "user", actorId: auth.userId });
  invalidateOrganizationApps(auth.orgId);
  return readApp(auth.orgId, appId);
}

export async function listEvents(organizationId: string, appId: string, limit = 100) {
  const rows = await appStudioStore().prepare("SELECT * FROM app_studio_events WHERE organization_id=? AND app_id=? ORDER BY created_at DESC LIMIT ?").all(organizationId, appId, Math.min(500, Math.max(1, limit)));
  return rows.map((row) => ({ id: text(row.id), kind: text(row.kind), actor_kind: text(row.actor_kind), actor_id: text(row.actor_id), detail: json<Record<string, unknown>>(row.detail_json, {}), created_at: num(row.created_at) }));
}

// --- The organization's published apps, as App experience sees them.
export type PublishedSurface = { kind: SurfaceKind; id: string; title: string; icon: string; width?: number };
export type PublishedApp = { id: string; title: string; description: string; icon: string; color: string; version: number; kit: string; visibility: "everyone" | "selected"; surfaces: PublishedSurface[]; updated_at: number };

const SURFACE_SUFFIX: Record<SurfaceKind, string> = { portal_tab: "tab", project_view: "project", contact_view: "contact", tray: "tray" };
const SURFACE_OF: Record<SurfaceKind, AppSurface> = { portal_tab: "portal_tab", project_view: "project_modal", contact_view: "contact_modal", tray: "tray" };
/** The App experience id of one place an app appears: `custom.<app id>.<tab|project|contact|tray>`. */
export const surfaceAppId = (appId: string, kind: SurfaceKind) => `custom.${appId}.${SURFACE_SUFFIX[kind]}`;

const published = new Map<string, { at: number; apps: PublishedApp[] }>();
const PUBLISHED_TTL_MS = 15_000;
export function invalidateOrganizationApps(organizationId: string) { published.delete(organizationId); }

export async function publishedApps(organizationId: string): Promise<PublishedApp[]> {
  const hit = published.get(organizationId);
  if (hit && Date.now() - hit.at < PUBLISHED_TTL_MS) return hit.apps;
  const rows = await appStudioStore().prepare(`SELECT a.*, v.manifest_json AS v_manifest, v.kit_version AS v_kit FROM app_studio_apps a
    JOIN app_studio_versions v ON v.organization_id=a.organization_id AND v.app_id=a.id AND v.version=a.published_version
    WHERE a.organization_id=? AND a.status='active' AND a.published_version>0 ORDER BY a.title`).all(organizationId);
  const apps = rows.map((row): PublishedApp => {
    const app = appOf(row);
    const manifest = json<AppManifest>(row.v_manifest, {} as AppManifest);
    const surfaces = SURFACE_KINDS.flatMap((kind): PublishedSurface[] => {
      const surface = manifest.surfaces?.[kind];
      return surface ? [{ kind, id: surfaceAppId(app.id, kind), title: surface.title || app.title, icon: surface.icon || app.icon, ...(kind === "tray" && "width" in surface && surface.width ? { width: surface.width } : {}) }] : [];
    });
    return { id: app.id, title: app.title, description: app.description, icon: app.icon, color: app.color, version: app.published_version, kit: text(row.v_kit), visibility: app.visibility, surfaces, updated_at: app.updated_at };
  });
  published.set(organizationId, { at: Date.now(), apps });
  return apps;
}

/** Called once at startup: the organization's published apps join App experience. Nothing is read unless the switch is on. */
export function registerAppStudioApps() {
  registerOrganizationAppSource(async (organizationId, effectiveByKey) => {
    if (effectiveByKey[STUDIO_CAPABILITY] !== true) return [];
    const devices = deviceTypeIds();
    return (await publishedApps(organizationId)).flatMap((app, index) => app.surfaces.map((surface): AppDefinition => ({
      id: surface.id, title: surface.title, description: app.description, icon: surface.icon, surface: SURFACE_OF[surface.kind], order: 900 + index,
      devices: [...devices], default_visible: app.visibility === "everyone", capabilities: [STUDIO_CAPABILITY], options: [], default_params: {}, parameter_permissions: {}, layout: {},
      ...(surface.kind === "portal_tab" ? { portal_tab_id: `custom_${app.id}` } : {})
    })));
  });
}
