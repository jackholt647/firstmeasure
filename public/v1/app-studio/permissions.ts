import { backgroundAuthContext, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { capabilityDefinitions } from "../platform/capabilities.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { describeAction, listActions } from "../platform/publication/actions.js";
import { authorizePublicationDiscovery, userPublicationContext } from "../platform/publication/context.js";
import type { AccessPolicy, Effect, TargetScope } from "../platform/publication/contracts.js";
import { describeDataProvider, listDataProviders } from "../platform/publication/providers.js";
import type { AppManifest, Diagnostic } from "./contracts.js";
import { MANIFEST_PATH } from "./contracts.js";
import { appStudioStore, num, text } from "./storage.js";

/**
 * What a custom app may do (docs/architecture/app-studio.md, "Permissions").
 *
 * 1. An app only ever acts as the person viewing it. Their permissions decide every read and action.
 * 2. Its manifest lists the published operations it uses; anything else is refused (the app grant on the
 *    publication context). Publishing is refused unless the publisher could use every one of them.
 * 3. A person can be given one of the app's permissions **in this app only**: by someone who holds that permission
 *    themself and may manage custom apps, off until given, and only for as long as that giver still holds it.
 *
 * Nothing here is taken from the browser: the app id comes from the page that owns the frame, the person from the
 * session, and the operation list from the stored version.
 */

export const BUILD_PERMISSION = "build_custom_apps";
export const MANAGE_PERMISSION = "manage_custom_apps";
export const STUDIO_CAPABILITY = "apps.studio";
export const CUSTOM_PREFIX = "custom:";

/** The words an administrator knows a permission by (People, Roles & access), for showing beside its key. */
let labels: Map<string, { label: string; description: string }> | undefined;
export function permissionLabel(key: string): { label: string; description: string } {
  labels ??= new Map(capabilityDefinitions().filter((node) => node.kind === "permission" && node.permission_key).map((node) => [String(node.permission_key), { label: node.label, description: node.description }]));
  return labels.get(key) || { label: key, description: "" };
}

export type OperationKind = "data" | "action";
export type OperationInfo = {
  id: string; kind: OperationKind; effect: Effect; description: string;
  /** Every entry is required; an entry `a|b` is met by either. */
  permissions: string[];
  scopes: TargetScope[]; capabilities: string[]; apps: string[];
  listable?: boolean; selectable?: boolean; idempotency?: string; version?: string;
};

/**
 * Operations no custom app may run in this version, whoever publishes it: setup and sandbox seeding, adding people,
 * connecting outside accounts, refunds, and other agents' tools. Reads are never listed here: a read is decided by
 * the viewer's permission alone.
 */
const BLOCKED_ACTIONS: [RegExp, string][] = [
  [/^sandbox\./, "Sandbox seeding is not available to apps."],
  [/^agent\./, "Agent tools are not available to apps."],
  [/^app-studio\./, "An app cannot change apps."],
  [/^connections\.|^external\..*\.(connect|disconnect)$/, "Connecting outside accounts is done in Settings › Connections."],
  [/^workforce\.users\./, "Adding and restoring people is done in People."],
  [/(^|[.-])setup([.-]|$)/i, "Setup steps are not available to apps."],
  [/^payments\.payment\.refund$|^payments\.setup\./, "Refunds and merchant setup are done in Payments."]
];

export function blockedActionReason(id: string): string | null {
  return BLOCKED_ACTIONS.find(([pattern]) => pattern.test(id))?.[1] || null;
}

function dataOperation(provider: ReturnType<typeof listDataProviders>[number], exportId: string): OperationInfo {
  const entry = provider.exports[exportId] as { description?: string; listable?: boolean; access: Omit<AccessPolicy, "authorize" | "departmentResource"> };
  return { id: `${provider.id}.${exportId}`, kind: "data", effect: "read", description: String(entry.description || ""), permissions: [...entry.access.permissions],
    scopes: [...entry.access.scopes], capabilities: [...(entry.access.capabilities || [])], apps: [...(entry.access.app || [])], listable: !!entry.listable, version: provider.version };
}

/** A data operation id is `provider.export`; provider ids contain dots only for external connections. */
function splitDataId(id: string): { provider: string; export: string } | null {
  const at = id.lastIndexOf(".");
  return at > 0 && at < id.length - 1 ? { provider: id.slice(0, at), export: id.slice(at + 1) } : null;
}

export function describeOperation(kind: OperationKind, id: string): OperationInfo | null {
  if (kind === "action") {
    const action = describeAction(id);
    if (!action) return null;
    return { id: action.id, kind: "action", effect: action.effect, description: action.description, permissions: [...action.policy.permissions], scopes: [...action.policy.scopes],
      capabilities: [...(action.policy.capabilities || [])], apps: [...(action.policy.app || [])], idempotency: action.idempotency, version: action.version };
  }
  const parts = splitDataId(id);
  const provider = parts ? describeDataProvider(parts.provider) : null;
  return provider && parts && Object.hasOwn(provider.exports, parts.export) ? dataOperation(provider, parts.export) : null;
}

/** Every operation an app could declare: all published data, and the actions a person can run through the API. */
export function appOperationCatalog(): OperationInfo[] {
  const latest = new Map<string, OperationInfo>();
  for (const provider of listDataProviders()) for (const exportId of Object.keys(provider.exports)) { const info = dataOperation(provider, exportId); latest.set(`data:${info.id}`, info); }
  for (const action of listActions()) {
    if (!action.executionKinds.includes("api") || blockedActionReason(action.id)) continue;
    const info = describeOperation("action", action.id);
    if (info) latest.set(`action:${info.id}`, info);
  }
  return [...latest.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
}

export type AppRequirements = {
  operations: { id: string; kind: OperationKind; effect: Effect; permissions: string[] }[];
  /** Each platform permission one of the app's operations asks for, as single keys. */
  permissions: string[];
  custom: { key: string; label: string; description: string; default: boolean }[];
};

/** What a manifest's declarations come to, and what is wrong with them (unknown, blocked or agent-only operations). */
export function manifestRequirements(manifest: AppManifest): { requirements: AppRequirements; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const operations: AppRequirements["operations"] = [];
  const problem = (message: string, code = "operation_invalid") => diagnostics.push({ severity: "error", file: MANIFEST_PATH, code, message });
  for (const id of manifest.data) {
    const info = describeOperation("data", id);
    if (!info) { problem(`data lists ${id}, which is not a published data export. Look it up in the catalog.`, "operation_unknown"); continue; }
    operations.push({ id: info.id, kind: "data", effect: "read", permissions: info.permissions });
  }
  for (const id of manifest.actions) {
    const blocked = blockedActionReason(id);
    if (blocked) { problem(`actions lists ${id}. ${blocked}`, "operation_blocked"); continue; }
    const action = describeAction(id);
    if (!action) { problem(`actions lists ${id}, which is not a published action. Look it up in the catalog.`, "operation_unknown"); continue; }
    if (!action.executionKinds.includes("api")) { problem(`actions lists ${id}, which only runs inside FirstMate's own automations or assistants.`, "operation_unavailable"); continue; }
    operations.push({ id: action.id, kind: "action", effect: action.effect, permissions: [...action.policy.permissions] });
  }
  const permissions = [...new Set(operations.flatMap((operation) => operation.permissions.flatMap((entry) => entry.split("|").map((key) => key.trim()).filter(Boolean))))].sort();
  return { requirements: { operations, permissions, custom: manifest.permissions.map((item) => ({ key: item.key, label: item.label, description: item.description, default: item.default })) }, diagnostics };
}

/** Whether this authority could use the operation at all (app, permission and feature), before any one record is looked at. */
export async function operationAllowedFor(auth: PlatformAuthContext, kind: OperationKind, id: string): Promise<boolean> {
  const info = describeOperation(kind, id);
  if (!info) return false;
  const policy: AccessPolicy = { scopes: info.scopes, permissions: info.permissions, capabilities: info.capabilities, ...(info.apps.length ? { app: info.apps } : {}) };
  for (const scope of info.scopes) {
    try {
      await authorizePublicationDiscovery(userPublicationContext(auth), { scope, organizationId: auth.orgId, ...(scope === "project" ? { projectId: "$project" } : {}) }, policy, info.id);
      return true;
    } catch { /* another scope may be open to this person */ }
  }
  return false;
}

/** Publishing is refused for every declared operation the publisher could not use themself. */
export async function publisherIssues(auth: PlatformAuthContext, requirements: AppRequirements): Promise<Diagnostic[]> {
  const issues: Diagnostic[] = [];
  for (const operation of requirements.operations) {
    if (await operationAllowedFor(auth, operation.kind, operation.id)) continue;
    issues.push({ severity: "error", file: MANIFEST_PATH, code: "publisher_lacks_operation",
      message: `You cannot publish an app that uses ${operation.id}: your own account cannot use it${operation.permissions.length ? ` (it needs ${operation.permissions.join(" and ")})` : ""}.` });
  }
  return issues;
}

// --- The publisher and givers are checked as they are now, not as they were. Working out someone else's access takes
// seconds on a cold process (measured on dev: 2 to 5 s), so it is kept for a short while and worked out once however
// many calls are waiting on it.
type AuthEntry = { at: number; auth: PlatformAuthContext | null; loading: Promise<PlatformAuthContext | null> | null };
const authCache = new Map<string, AuthEntry>();
const AUTH_TTL_MS = 30_000;
/** How old an answer may be when the caller accepts an older one while a new one is fetched (the publisher check only). */
const AUTH_STALE_MS = 10 * 60_000;
function refreshAuth(key: string, organizationId: string, userId: string): Promise<PlatformAuthContext | null> {
  const entry = authCache.get(key) || { at: 0, auth: null, loading: null };
  if (entry.loading) return entry.loading;
  const loading = (async () => {
    let auth: PlatformAuthContext | null = null;
    try { auth = await backgroundAuthContext(organizationId, userId); } catch { auth = null; }
    authCache.set(key, { at: Date.now(), auth, loading: null });
    if (authCache.size > 2000) for (const [other, value] of authCache) if (!value.loading && Date.now() - value.at > AUTH_STALE_MS) authCache.delete(other);
    return auth;
  })();
  authCache.set(key, { ...entry, loading });
  return loading;
}
/**
 * Someone's access as it is now. `allowStale` answers from what was known up to ten minutes ago while the new answer
 * is fetched behind it: only for checks that can never add to what a caller may do (the publisher check, which only
 * ever removes). Checks that add (a permission given inside an app) always wait for an answer under 30 seconds old.
 */
export async function currentAuthOf(organizationId: string, userId: string, options: { allowStale?: boolean } = {}): Promise<PlatformAuthContext | null> {
  const key = `${organizationId}:${userId}`;
  const hit = authCache.get(key);
  const age = hit && hit.at ? Date.now() - hit.at : Infinity;
  if (hit && age < AUTH_TTL_MS) return hit.auth;
  const loading = refreshAuth(key, organizationId, userId);
  if (options.allowStale && hit && age < AUTH_STALE_MS) { void loading.catch(() => null); return hit.auth; }
  return loading;
}
export function clearAuthCacheForTests() { authCache.clear(); }

/**
 * Whether the person who published a version could still use this operation today. A departed publisher fails
 * everything. When the person using the app is the publisher, their own live access is the answer and nothing is
 * looked up.
 */
export async function publisherStillAllows(organizationId: string, publisherId: string, kind: OperationKind, id: string, viewer?: PlatformAuthContext): Promise<boolean> {
  const auth = viewer && viewer.userId === publisherId && viewer.orgId === organizationId ? viewer : await currentAuthOf(organizationId, publisherId, { allowStale: true });
  return auth ? operationAllowedFor(auth, kind, id) : false;
}

export type AppGrantRow = { permission: string; subject_kind: "user" | "role"; subject_id: string; allow: boolean; granted_by: string; granted_at: number };

export async function listGrants(organizationId: string, appId: string): Promise<AppGrantRow[]> {
  const rows = await appStudioStore().prepare("SELECT * FROM app_studio_grants WHERE organization_id=? AND app_id=? ORDER BY permission, subject_kind, subject_id").all(organizationId, appId);
  return rows.map((row) => ({ permission: text(row.permission), subject_kind: text(row.subject_kind) === "role" ? "role" : "user", subject_id: text(row.subject_id), allow: num(row.allow) === 1, granted_by: text(row.granted_by), granted_at: num(row.granted_at) }));
}

/**
 * Give or take back one of an app's permissions for a person or a role, in this app only. A platform permission can
 * only be given by someone who holds it, and only if one of the app's operations asks for it. `allow: null` removes
 * the entry, which returns the subject to the default (off for platform permissions).
 */
export async function setGrant(auth: PlatformAuthContext, appId: string, requirements: AppRequirements, input: { permission: string; subject_kind: "user" | "role"; subject_id: string; allow: boolean | null }) {
  if (!hasPermission(auth, MANAGE_PERMISSION)) throw forbidden("app_manage_denied", "Giving an app's permissions needs the Manage custom apps permission.");
  const custom = input.permission.startsWith(CUSTOM_PREFIX);
  if (custom) {
    if (!requirements.custom.some((item) => CUSTOM_PREFIX + item.key === input.permission)) throw badRequest("app_permission_unknown", "This app does not declare that permission.");
  } else {
    if (!requirements.permissions.includes(input.permission)) throw badRequest("app_permission_unused", "None of this app's operations use that permission.");
    if (input.allow === true && !hasPermission(auth, input.permission)) throw forbidden("app_grant_exceeds_own", "You can only give a permission you hold yourself.");
    if (input.allow === false) throw badRequest("app_grant_no_deny", "A platform permission cannot be taken away inside an app. Remove the entry to return to the person's own access.");
  }
  if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(input.subject_id)) throw badRequest("app_grant_subject", "That person or role is not valid.");
  const db = appStudioStore();
  if (input.allow === null) {
    await db.prepare("DELETE FROM app_studio_grants WHERE organization_id=? AND app_id=? AND permission=? AND subject_kind=? AND subject_id=?").run(auth.orgId, appId, input.permission, input.subject_kind, input.subject_id);
    return;
  }
  await db.prepare(`INSERT INTO app_studio_grants (organization_id, app_id, permission, subject_kind, subject_id, allow, granted_by, granted_at) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(organization_id, app_id, permission, subject_kind, subject_id) DO UPDATE SET allow=excluded.allow, granted_by=excluded.granted_by, granted_at=excluded.granted_at`)
    .run(auth.orgId, appId, input.permission, input.subject_kind, input.subject_id, input.allow ? 1 : 0, auth.userId, Date.now());
}

export type ViewerGrants = { elevated: Set<string>; custom: Record<string, boolean> };

/**
 * What this person has been given in this app. A platform permission counts only while whoever gave it still holds it
 * and may still manage apps: taking the giver's access away takes away what they handed out.
 */
export async function viewerGrants(auth: PlatformAuthContext, appId: string, requirements: AppRequirements, grants?: AppGrantRow[]): Promise<ViewerGrants> {
  const rows = grants ?? await listGrants(auth.orgId, appId);
  const roleIds = new Set((auth.accessProfile?.access_role_ids || []).map(String));
  const mine = rows.filter((row) => row.subject_kind === "user" ? row.subject_id === auth.userId : roleIds.has(row.subject_id));
  const elevated = new Set<string>();
  for (const row of mine) {
    if (row.permission.startsWith(CUSTOM_PREFIX) || !row.allow || !requirements.permissions.includes(row.permission)) continue;
    const giver = await currentAuthOf(auth.orgId, row.granted_by);
    if (giver && hasPermission(giver, row.permission) && hasPermission(giver, MANAGE_PERMISSION)) elevated.add(row.permission);
  }
  const custom: Record<string, boolean> = {};
  for (const item of requirements.custom) {
    const key = CUSTOM_PREFIX + item.key;
    const person = mine.find((row) => row.permission === key && row.subject_kind === "user");
    const roles = mine.filter((row) => row.permission === key && row.subject_kind === "role");
    custom[item.key] = person ? person.allow : roles.length ? roles.some((row) => row.allow) : item.default;
  }
  return { elevated, custom };
}

/**
 * The person's authority for one operation of an app: their own, plus any of that operation's permissions they were
 * given in this app and do not already hold. Used for that single call and nothing else. Without an access profile
 * (an organization outside expanded access) nothing is ever added.
 */
export function authForOperation(auth: PlatformAuthContext, operation: { permissions: string[] }, elevated: Set<string>): PlatformAuthContext {
  if (!elevated.size || !auth.accessProfile) return auth;
  const add: string[] = [];
  for (const entry of operation.permissions) {
    if (hasPermission(auth, entry)) continue;
    const given = entry.split("|").map((key) => key.trim()).find((key) => elevated.has(key));
    if (given) add.push(given);
  }
  if (!add.length) return auth;
  const extra = Object.fromEntries(add.map((key) => [key, true]));
  return { ...auth, permissions: { ...auth.permissions, ...extra },
    accessProfile: { ...auth.accessProfile, permissions: { ...auth.accessProfile.permissions, ...extra }, effective_permissions: { ...auth.accessProfile.effective_permissions, ...extra } } };
}
