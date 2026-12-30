import { withoutUserFieldValues } from "../custom_fields/user-view.js";
import { routeNeedsExpandedPlatform } from "./rollout_routes.js";
import { effectiveNavigationPreferences } from './navigation-defaults.js';

import { findIdentityByIdentifier, readAuthSession } from "./storage.js";

type VerifiedLoginInput = {
  identity: JsonObject;
  organizationId?: string;
  ttlSeconds?: number;
  metadata?: JsonObject;
};

export async function loginPlatformVerifiedIdentity(input: VerifiedLoginInput) {
  const identity = input.identity;
  if (identityStatusBlocksLogin(identity)) {
    throw unauthorized("identity_inactive", "This account is not active.");
  }
  const memberships = await listIdentityMemberships(String(identity.id || ""));
  // The requested organization if the person belongs to it, otherwise one where they are still a member. Someone archived in one
  // organization (their own sign-up, say) and since added to their employer's keeps both memberships; the archived
  // one listed first used to refuse the sign-in as disabled (FM-341).
  const selected = (input.organizationId && memberships.find((entry) => membershipMatchesOrg(entry, input.organizationId)))
    || memberships.find(membershipCanSignIn) || memberships[0];
  if (!selected) throw forbidden("membership_required", "This user is not assigned to an organization.");
  const organization = asObject((selected as JsonObject).organization);
  const userDocument = asObject((selected as JsonObject).user);
  const user = asObject(userDocument.data);
  if (String(user.status || "active") === "disabled") {
    throw forbidden("user_disabled", "This organization user is disabled.");
  }

  const permissionState = orgUserPermissionState(user);
  const role = permissionState.level;
  const permissions = permissionState.permissions;
  const branchId = String(user.branch_id || "default");
  const { sessionId, session } = await createAuthSession({
    identity_id: identity.id,
    organization_id: organization.id,
    user_id: userDocument.id,
    role,
    permissions_snapshot: permissions,
    branch_id: branchId,
    ttl_seconds: input.ttlSeconds,
    metadata: input.metadata || {}
  });
  // Login audit/repair fields are best-effort. Authentication must never be
  // rejected because unrelated legacy profile data (such as phone) cannot be
  // normalized or because this secondary write fails.
  await patchIdentity(String(identity.id || ""), {
    last_login_at: new Date().toISOString(),
    ...(identityStatusShouldRepairOnLogin(identity) ? { status: "active" } : {})
  }).catch(() => null);
  await upsertDocument(String(organization.id || ""), "users", {
    id: String(userDocument.id || ""),
    data: {
      last_login_at: new Date().toISOString(),
      status: String(user.status || "") === "disabled" ? "disabled" : "active"
    },
    metadata: { login_touched_at: new Date().toISOString() }
  }, { replace: false }).catch(() => null);
  // Someone invited has signed in for the first time.
  if (["invited", "pending"].includes(cleanText(user.status))) {
    const orgId = String(organization.id || ""), userId = String(userDocument.id || "");
    await (await import("../work/engine.js")).emitWorkEvent({ organization_id: orgId, type: "organization.user.joined", actor_user_id: userId, idempotency_key: `organization.user.joined:${userId}`, payload: { user_id: userId } }).catch(() => null);
  }
  return await buildAuthContext(sessionId, session);
}
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { noteAiUsageActor } from "../ai-usage/context.js";
import { noteRequestOrganization } from "../src/request_context.js";

import bcrypt from "bcryptjs";
import type { FastifyReply, FastifyRequest } from "fastify";

import { env } from "../src/config/env.js";
import "./capability_defs.js";
import { capabilityAccessState, capabilityDefinition, effectiveCapabilities, type CapabilityResolution } from "./capabilities.js";
import { forbidden, unauthorized } from "./errors.js";
import { organizationUserProfileView } from "./user_profile.js";
import { DEFAULT_ACCESS_ROLE_IDS, notificationAccessPermissions, resolveAccessProfile, resolveAppEntitlements, type EffectiveAppEntitlement, type ResolvedAccessProfile } from "../workforce/access.js";
import { deviceTypesForClient } from "./app-experience/devices.js";
import { appIds, launcherAppIds, organizationAppDefinitions, CUSTOM_APP_PREFIX } from "./app-experience/registry.js";
import { experienceOptionDefinitions } from "./app-experience/experience-options.js";
import { relevantDepartmentContext, resolveScopedAccessGrants, canUseScopedPermission, type ScopedAccessGrant, type OrganizationStructureAccess } from '../workforce/department-access.js';
import { resolveOrganizationStructure } from '../workforce/organization-structure.js';
export { hasResourcePermission, assertResourcePermission, canUseScopedPermission, relevantDepartmentContext, matchesDepartmentFilter, canAccessDepartmentResource } from '../workforce/department-access.js';
import {
  createAuthSession,
  createAccountDevice,
  deleteAccountDevice,
  deleteAuthSession,
  findIdentityByEmail,
  listDocuments,
  listIdentityMemberships,
  patchIdentity,
  readAccountDevice,
  readDocument,
  readIdentity,
  readOrganization,
  touchAuthSession,
  rotateAuthSessionCsrf,
  saveAccountDevice,
  upsertDocument,
  type JsonObject
} from "./storage.js";

export type PlatformAuthContext = {
  sessionId: string;
  session: JsonObject;
  identity: JsonObject;
  organization: JsonObject;
  user: JsonObject;
  userDocument: JsonObject;
  orgId: string;
  userId: string;
  identityId: string;
  role: string;
  branchId: string;
  permissions: JsonObject;
  accessProfile?: ResolvedAccessProfile;
  /** Every app the organization has on, as this person gets it (docs/architecture/app-experience.md). */
  appEntitlements: EffectiveAppEntitlement[];
  csrfToken: string;
  capabilities?: CapabilityResolution;
  organizationStructure?: OrganizationStructureAccess;
  scopedAccessGrants?: ScopedAccessGrant[];
};

type LoginInput = {
  identifier?: string;
  email?: string;
  password: string;
  organizationId?: string;
  ttlSeconds?: number;
  metadata?: JsonObject;
};

const CSRF_COOKIE_NAME = `${env.platformSessionCookieName}_csrf`;
const ACCOUNT_DEVICE_COOKIE_NAME = `${env.platformSessionCookieName}_accounts`;
const MAX_REMEMBERED_ACCOUNTS = 10;

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function normalizedIdentityStatus(identity: JsonObject) {
  return cleanText(identity.status || "active").toLowerCase();
}

function identityStatusBlocksLogin(identity: JsonObject) {
  return ["disabled", "inactive", "deleted", "suspended"].includes(normalizedIdentityStatus(identity));
}

function identityStatusShouldRepairOnLogin(identity: JsonObject) {
  return ["invited", "pending"].includes(normalizedIdentityStatus(identity));
}

function sign(value: string) {
  return createHmac("sha256", env.platformSessionSecret).update(value).digest("base64url");
}

function signedCookieValue(sessionId: string) {
  return `${sessionId}.${sign(sessionId)}`;
}

function accountIdFor(session: JsonObject) {
  const value = [session.identity_id, session.organization_id, session.user_id].map((item) => cleanText(item)).join(":");
  return `account_${createHash("sha256").update(value).digest("base64url").slice(0, 24)}`;
}

function verifySignedCookie(value: string) {
  const [sessionId, signature] = String(value || "").split(".");
  if (!sessionId || !signature) return null;
  const expected = sign(sessionId);
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  return sessionId;
}

function parseCookies(header: unknown) {
  const cookies: Record<string, string> = {};
  for (const part of String(header || "").split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const key = decodeURIComponent(part.slice(0, index).trim());
    const value = decodeURIComponent(part.slice(index + 1).trim());
    cookies[key] = value;
  }
  return cookies;
}

function cookieValues(header: unknown, cookieName: string) {
  const values: string[] = [];
  for (const part of String(header || "").split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const key = decodeURIComponent(part.slice(0, index).trim());
    if (key !== cookieName) continue;
    values.push(decodeURIComponent(part.slice(index + 1).trim()));
  }
  return values;
}

export function platformSessionIdsFromRequest(request: FastifyRequest) {
  const sessionIds: string[] = [];
  // A browser may send both a host-only development cookie and an older
  // parent-domain production cookie with the same name. Cookie headers allow
  // duplicate names and do not define which one an application should keep.
  for (const value of cookieValues(request.headers.cookie, env.platformSessionCookieName)) {
    const sessionId = verifySignedCookie(value);
    if (sessionId && !sessionIds.includes(sessionId)) sessionIds.push(sessionId);
  }
  return sessionIds;
}

export function platformSessionIdFromRequest(request: FastifyRequest) {
  return platformSessionIdsFromRequest(request)[0] ?? null;
}

export function selectNewestPlatformSessionCandidate<T extends { sessionId: string; session: JsonObject }>(candidates: T[]) {
  let selected: T | null = null;
  let selectedCreatedAt = Number.NEGATIVE_INFINITY;
  for (const candidate of candidates) {
    const createdAt = Date.parse(String(candidate.session.created_at ?? ""));
    const comparableCreatedAt = Number.isFinite(createdAt) ? createdAt : Number.NEGATIVE_INFINITY;
    if (!selected || comparableCreatedAt > selectedCreatedAt) {
      selected = candidate;
      selectedCreatedAt = comparableCreatedAt;
    }
  }
  return selected;
}

export function platformAccountDeviceIdFromRequest(request: FastifyRequest) {
  const cookies = parseCookies(request.headers.cookie);
  return verifySignedCookie(cookies[ACCOUNT_DEVICE_COOKIE_NAME] || "");
}

function isHttpsRequest(request: FastifyRequest) {
  const forwardedProto = String(request.headers["x-forwarded-proto"] || "").toLowerCase();
  return forwardedProto === "https" || (request.socket as { encrypted?: boolean }).encrypted === true;
}

function cookieOptions(request: FastifyRequest, maxAgeSeconds: number) {
  const secure = isHttpsRequest(request);
  return [
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    secure ? "Secure" : ""
  ].filter(Boolean).join("; ");
}

function readableCookieOptions(request: FastifyRequest, maxAgeSeconds: number) {
  const secure = isHttpsRequest(request);
  return [
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    secure ? "Secure" : ""
  ].filter(Boolean).join("; ");
}

function appendSetCookie(reply: FastifyReply, value: string) {
  const current = reply.getHeader("Set-Cookie");
  const values = Array.isArray(current) ? current.map(String) : current ? [String(current)] : [];
  reply.header("Set-Cookie", [...values, value]);
}

function setAccountDeviceCookie(request: FastifyRequest, reply: FastifyReply, deviceId: string, ttlSeconds = env.platformSessionTtlSeconds) {
  appendSetCookie(reply, `${ACCOUNT_DEVICE_COOKIE_NAME}=${encodeURIComponent(signedCookieValue(deviceId))}; ${cookieOptions(request, ttlSeconds)}`);
}

export function clearPlatformAccountDeviceCookie(request: FastifyRequest, reply: FastifyReply) {
  appendSetCookie(reply, `${ACCOUNT_DEVICE_COOKIE_NAME}=; ${cookieOptions(request, 0)}`);
}

export function clearPlatformAuthCookies(request: FastifyRequest, reply: FastifyReply) {
  forgetRequestAuthContext(request);
  reply.header("Set-Cookie", [
    `${env.platformSessionCookieName}=; ${cookieOptions(request, 0)}`,
    `${CSRF_COOKIE_NAME}=; ${readableCookieOptions(request, 0)}`
  ]);
}

export function setPlatformAuthCookies(request: FastifyRequest, reply: FastifyReply, sessionId: string, csrfToken: string, ttlSeconds = env.platformSessionTtlSeconds) {
  forgetRequestAuthContext(request);
  reply.header("Set-Cookie", [
    `${env.platformSessionCookieName}=${encodeURIComponent(signedCookieValue(sessionId))}; ${cookieOptions(request, ttlSeconds)}`,
    `${CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}; ${readableCookieOptions(request, ttlSeconds)}`
  ]);
}

export async function verifyPassword(password: string, passwordHash: string) {
  const hash = cleanText(passwordHash);
  if (!hash || !password) return false;
  if (hash.startsWith("$2y$")) {
    return bcrypt.compare(password, `$2b$${hash.slice(4)}`);
  }
  return bcrypt.compare(password, hash);
}

export async function hashPassword(password: string) {
  return await bcrypt.hash(password, 12);
}

function publicIdentity(identity: JsonObject) {
  const value = { ...identity };
  delete value.password_hash;
  delete value.password_reset;
  delete value.otp;
  const metadata = asObject(value.metadata);
  const signupVerification = asObject(metadata.signup_email_verification);
  if (Object.keys(signupVerification).length) {
    const safeVerification = { ...signupVerification };
    delete safeVerification.code_hash;
    delete safeVerification.expires_at;
    value.metadata = { ...metadata, signup_email_verification: safeVerification };
  }
  return value;
}

function orgUserPermissionState(user: JsonObject) {
  const orgPermissions = asObject(user.org_permissions);
  const level = cleanText(orgPermissions.level || user.org_permission_level || user.permission_level || user.role || "viewer").toLowerCase() || "viewer";
  const items = asObject(orgPermissions.items ?? user.permissions);
  const presets: Record<string, JsonObject> = {
    viewer: { view_reports: true },
    manager: { order_reports: true, view_reports: true },
    admin: {
      order_reports: true,
      view_reports: true,
      manage_billing: true,
      manage_company_settings: true,
      manage_report_settings: true,
      manage_company_users: true
    },
    owner: { "*": true },
    super_admin: {
      "*": true,
      order_reports: true,
      view_reports: true,
      manage_billing: true,
      manage_company_settings: true,
      manage_report_settings: true,
      manage_company_users: true,
      manage_company_user_permissions: true
    }
  };
  if (level === "custom") return { level, items, permissions: items };
  if (presets[level]) return { level, items, permissions: { ...presets[level], ...items } };
  return {
    level,
    items,
    permissions: Object.keys(items).length ? items : presets.viewer
  };
}

function sanitizeUser(userDoc: JsonObject, accessProfile?: ResolvedAccessProfile) {
  const data = asObject(userDoc.data);
  const publicData = withoutUserFieldValues(data);
  delete publicData.user_type_ids;
  delete publicData.user_types;
  delete publicData.classification_ids;
  const permissionState = orgUserPermissionState(data);
  const effectivePermissions = accessProfile?.effective_permissions || permissionState.permissions;
  return {
    id: userDoc.id,
    ...publicData,
    ...organizationUserProfileView(data),
    permissions: effectivePermissions,
    org_permissions: {
      level: permissionState.level,
      items: permissionState.items
    },
    effective_permissions: effectivePermissions,
    disabled: String(data.status || "active") === "disabled"
  };
}

export function publicAuthContext(ctx: PlatformAuthContext) {
  const metadata = asObject(ctx.session.metadata);
  const impersonatedByEmail = cleanText(metadata.impersonated_by_email);
  const accessProfile = ctx.accessProfile ? (({ organization_structure: _privateStructure, ...profile }) => profile)(ctx.accessProfile) : undefined;
  const appEntitlements = ctx.appEntitlements;
  return {
    authenticated: true,
    platform_expanded_access: ctx.capabilities?.effectiveByKey["platform.expanded_access"] === true,
    platform_assistant_access: ctx.capabilities?.effectiveByKey["apps.assistant"] === true,
    identity: publicIdentity({ ...ctx.identity, preferences: effectiveNavigationPreferences(ctx.organization, ctx.identity.preferences) }),
    organization: ctx.organization,
    user: { ...sanitizeUser(ctx.userDocument, ctx.accessProfile), department_context: relevantDepartmentContext(ctx) },
    department_context: relevantDepartmentContext(ctx),
    membership: {
      organization_id: ctx.orgId,
      user_id: ctx.userId,
      role: ctx.role,
      branch_id: ctx.branchId,
      permissions: ctx.permissions,
      access_role_ids: accessProfile?.access_role_ids || [],
      app_entitlements: appEntitlements
    },
    access_profile: accessProfile,
    app_entitlements: appEntitlements,
    // Every app the platform declares, so the browser can tell an app the organization has off from one it does not manage,
    // and the portal tabs the apps overlay may list.
    app_experience: {
      device_types: deviceTypesForClient(),
      // The organization's own apps are declared here too, so an app it turned off is hidden like any other.
      app_ids: [...appIds(), ...appEntitlements.filter((entry) => entry.id.startsWith(CUSTOM_APP_PREFIX)).map((entry) => entry.id)],
      launcher_app_ids: [...launcherAppIds(), ...appEntitlements.filter((entry) => entry.id.startsWith(CUSTOM_APP_PREFIX) && entry.surface === "portal_tab").map((entry) => entry.id)],
      // Settings of the whole experience (GP-563, experience-options.ts): whether they arrange their own apps, which
      // project window buttons show by default. Without a resolved profile every option is its default.
      options: accessProfile?.experience_options?.values || Object.fromEntries(experienceOptionDefinitions().map((option) => [option.key, option.default])),
      // GP-641: the app each device type opens on when no route asks for one (device -> app id); a device it leaves out
      // opens on the left column's first app.
      home: accessProfile?.home_apps?.values || {}
    },
    impersonation: impersonatedByEmail ? {
      active: true,
      admin_email: impersonatedByEmail,
      admin_name: cleanText(metadata.impersonated_by_name || impersonatedByEmail),
      started_at: cleanText(metadata.impersonated_at),
      source: cleanText(metadata.source)
    } : { active: false },
    csrf_token: ctx.csrfToken
  };
}

function accountEntries(value: unknown) {
  return Array.isArray(value) ? value.map(asObject).filter((entry) => (
    cleanText(entry.account_id) && cleanText(entry.session_id)
  )) : [];
}

function rememberedAccount(ctx: PlatformAuthContext) {
  return {
    account_id: accountIdFor(ctx.session),
    session_id: ctx.sessionId,
    identity_id: ctx.identityId,
    organization_id: ctx.orgId,
    user_id: ctx.userId,
    email: cleanText(ctx.identity.email || ctx.user.email).toLowerCase(),
    name: cleanText(ctx.identity.name || ctx.user.name || ctx.identity.email),
    organization_name: cleanText(ctx.organization.name),
    added_at: new Date().toISOString(),
    last_used_at: new Date().toISOString()
  };
}

function refreshRememberedAccount(entry: JsonObject, ctx: PlatformAuthContext) {
  const live = rememberedAccount(ctx);
  return {
    ...entry,
    account_id: live.account_id,
    session_id: live.session_id,
    identity_id: live.identity_id,
    organization_id: live.organization_id,
    user_id: live.user_id,
    email: live.email,
    name: live.name,
    organization_name: live.organization_name,
    added_at: cleanText(entry.added_at) || live.added_at,
    last_used_at: cleanText(entry.last_used_at) || live.last_used_at
  };
}

function rememberedAccountProfileChanged(before: JsonObject, after: JsonObject) {
  return ["identity_id", "organization_id", "user_id", "email", "name", "organization_name"]
    .some((key) => cleanText(before[key]) !== cleanText(after[key]));
}

/** Remember the current authenticated account for this browser without exposing its session id to client code. */
export async function rememberPlatformAccount(
  request: FastifyRequest,
  reply: FastifyReply,
  ctx: PlatformAuthContext,
  preferredDeviceId?: string
) {
  let deviceId = cleanText(preferredDeviceId) || platformAccountDeviceIdFromRequest(request);
  let device = deviceId ? await readAccountDevice(deviceId).catch(() => null) : null;
  if (!device || !deviceId) {
    const created = await createAccountDevice({
      metadata: { user_agent: String(request.headers["user-agent"] || "") }
    });
    deviceId = created.deviceId;
    device = created.record;
    setAccountDeviceCookie(request, reply, deviceId);
  }

  const current = rememberedAccount(ctx);
  const currentAccountId = cleanText(current.account_id);
  // Keep expired entries. They are a useful account picker and deliberately
  // lead to the normal sign-in flow instead of disappearing from this browser.
  const existing = accountEntries(device.accounts);
  const replaced = existing.filter((entry) => cleanText(entry.account_id) === currentAccountId && cleanText(entry.session_id) !== ctx.sessionId);
  await Promise.all(replaced.map((entry) => deleteAuthSession(cleanText(entry.session_id)).catch(() => null)));
  const accounts = [
    current,
    ...existing.filter((entry) => cleanText(entry.account_id) !== currentAccountId)
  ].slice(0, MAX_REMEMBERED_ACCOUNTS);
  await saveAccountDevice(deviceId, { accounts });
  return { deviceId, accounts };
}

export async function listRememberedPlatformAccounts(request: FastifyRequest, ctx: PlatformAuthContext) {
  const deviceId = platformAccountDeviceIdFromRequest(request);
  if (!deviceId) return [];
  const device = await readAccountDevice(deviceId).catch(() => null);
  if (!device) return [];
  const activeId = accountIdFor(ctx.session);
  const accounts = accountEntries(device.accounts);
  let profileChanged = false;
  const refreshedAccounts = accounts.map((entry) => {
    if (cleanText(entry.account_id) !== activeId) return entry;
    const refreshed = refreshRememberedAccount(entry, ctx);
    profileChanged = profileChanged || rememberedAccountProfileChanged(entry, refreshed);
    return refreshed;
  });
  if (profileChanged) await saveAccountDevice(deviceId, { accounts: refreshedAccounts });
  return refreshedAccounts.map((entry) => ({
    account_id: cleanText(entry.account_id),
    email: cleanText(entry.email),
    name: cleanText(entry.name),
    organization_id: cleanText(entry.organization_id),
    organization_name: cleanText(entry.organization_name),
    active: cleanText(entry.account_id) === activeId,
    // Session liveness is verified only when the user actually switches. This
    // keeps the picker a single lightweight record read and preserves expired
    // accounts as sign-in-again choices.
    session_state: "unknown",
    last_used_at: cleanText(entry.last_used_at)
  }));
}

export async function switchRememberedPlatformAccount(request: FastifyRequest, reply: FastifyReply, accountId: string) {
  const deviceId = platformAccountDeviceIdFromRequest(request);
  if (!deviceId) throw unauthorized("account_device_required", "No remembered accounts are available in this browser.");
  const device = await readAccountDevice(deviceId).catch(() => null);
  if (!device) throw unauthorized("account_device_required", "No remembered accounts are available in this browser.");
  const accounts = accountEntries(device.accounts);
  const selected = accounts.find((entry) => cleanText(entry.account_id) === cleanText(accountId));
  if (!selected) {
    throw unauthorized("remembered_account_unavailable", "That remembered account is no longer available.");
  }
  const sessionId = cleanText(selected.session_id);
  let session: JsonObject;
  try {
    session = await rotateAuthSessionCsrf(sessionId);
  } catch {
    throw unauthorized("remembered_account_expired", "Please sign in again to continue with this account.");
  }
  const ctx = await buildAuthContext(sessionId, session);
  const now = new Date().toISOString();
  const nextAccounts = accounts.map((entry) => cleanText(entry.account_id) === cleanText(accountId)
    ? { ...refreshRememberedAccount(entry, ctx), last_used_at: now }
    : entry);
  await saveAccountDevice(deviceId, { accounts: nextAccounts });
  setPlatformAuthCookies(request, reply, ctx.sessionId, ctx.csrfToken);
  return ctx;
}

export async function removeRememberedPlatformAccount(request: FastifyRequest, reply: FastifyReply, accountId: string) {
  const deviceId = platformAccountDeviceIdFromRequest(request);
  if (!deviceId) throw unauthorized("account_device_required", "No remembered accounts are available in this browser.");
  const device = await readAccountDevice(deviceId).catch(() => null);
  if (!device) throw unauthorized("account_device_required", "No remembered accounts are available in this browser.");
  const accounts = accountEntries(device.accounts);
  const selected = accounts.find((entry) => cleanText(entry.account_id) === cleanText(accountId));
  if (!selected) throw unauthorized("remembered_account_unavailable", "That remembered account is no longer available.");
  await deleteAuthSession(cleanText(selected.session_id));
  await saveAccountDevice(deviceId, { accounts: accounts.filter((entry) => entry !== selected) });
  if (cleanText(selected.session_id) === platformSessionIdFromRequest(request)) clearPlatformAuthCookies(request, reply);
}

export async function logoutAllRememberedPlatformAccounts(request: FastifyRequest, reply: FastifyReply) {
  const currentSessionId = platformSessionIdFromRequest(request);
  const deviceId = platformAccountDeviceIdFromRequest(request);
  const device = deviceId ? await readAccountDevice(deviceId).catch(() => null) : null;
  const sessionIds = new Set(accountEntries(device?.accounts).map((entry) => cleanText(entry.session_id)).filter(Boolean));
  if (currentSessionId) sessionIds.add(currentSessionId);
  await Promise.all([...sessionIds].map((sessionId) => deleteAuthSession(sessionId).catch(() => null)));
  if (deviceId) await deleteAccountDevice(deviceId);
  clearPlatformAuthCookies(request, reply);
  clearPlatformAccountDeviceCookie(request, reply);
}

/** A membership whose organization user is not archived or suspended. */
export function membershipCanSignIn(entry: unknown) {
  const user = asObject(asObject(asObject(entry).user).data);
  return user.deleted !== true && String(user.status || "active") !== "disabled";
}

function membershipMatchesOrg(entry: unknown, orgId?: string) {
  const membership = asObject(entry);
  if (!orgId) return true;
  return String(asObject(membership.organization).id || membership.organization_id || "") === orgId;
}

export async function loginPlatformIdentity(input: LoginInput) {
  const identifier = cleanText(input.identifier || input.email);
  const password = String(input.password || "");
  const identity = await findIdentityByIdentifier(identifier);
  if (identityStatusBlocksLogin(identity)) {
    throw unauthorized("identity_inactive", "This account is not active.");
  }
  if (!(await verifyPassword(password, String(identity.password_hash || "")))) {
    throw unauthorized("invalid_credentials", "Invalid email/phone or password.");
  }

  return await loginPlatformVerifiedIdentity({
    identity,
    organizationId: input.organizationId,
    ttlSeconds: input.ttlSeconds,
    metadata: input.metadata
  });
}

/* An organization always has an active super admin (1M8-235). Before the guards, inviting the owner's own email
   re-created the owner as a viewer (1M8-245), and an owner could lower themselves; those accounts were left with nobody
   able to undo it (FM-353). While nobody active is a super admin, the person the organization's sign-up made its owner
   (their identity membership still says owner) is restored to owner, as sign-up made them, when they next use it. */
async function restoreOwnerWithoutSuperAdmin(identity: JsonObject, orgId: string, userDocument: JsonObject) {
  const user = asObject(userDocument.data);
  const isSuperAdmin = (data: JsonObject) => asObject(orgUserPermissionState(data).permissions)["*"] === true;
  const isActive = (data: JsonObject) => String(data.status || "active") !== "disabled" && data.deleted !== true;
  if (!isActive(user) || isSuperAdmin(user)) return userDocument;
  const membership = asObject((Array.isArray(identity.memberships) ? identity.memberships : []).find((entry) => {
    const item = asObject(entry);
    return item.organization_id === orgId && item.user_id === userDocument.id;
  }));
  if (cleanText(membership.role).toLowerCase() !== "owner" || ["disabled", "removed", "inactive"].includes(cleanText(membership.status))) return userDocument;
  const users = await listDocuments(orgId, "users");
  if (users.some((doc) => isActive(asObject(doc.data)) && isSuperAdmin(asObject(doc.data)))) return userDocument;
  return await upsertDocument(orgId, "users", {
    id: String(userDocument.id),
    data: {
      role: "owner", org_permission_level: "owner", org_permissions: { level: "owner", items: {} }, permissions: { "*": true },
      // An explicit list of access roles (expanded access) replaces the level, so it gains super admin too.
      ...(Array.isArray(user.access_role_ids) ? { access_role_ids: [...new Set([...user.access_role_ids, DEFAULT_ACCESS_ROLE_IDS.super_admin])] } : {})
    },
    metadata: {
      owner_restored_at: new Date().toISOString(),
      owner_restored_reason: "FM-353: the organization had no active super admin",
      owner_restored_from: { role: user.role ?? null, org_permissions: user.org_permissions ?? null, permissions: user.permissions ?? null }
    }
  }, { mustExist: true });
}

export async function buildAuthContext(sessionId: string, session: JsonObject): Promise<PlatformAuthContext> {
  if (asObject(session.metadata).mobile_pkce) throw unauthorized("handoff_only", "Complete app sign-in to use this ticket.");
  const identityId = String(session.identity_id || "");
  const orgId = String(session.organization_id || "");
  const userId = String(session.user_id || "");
  const [identity, organization, storedUserDocument] = await Promise.all([
    readIdentity(identityId),
    readOrganization(orgId),
    readDocument(orgId, "users", userId)
  ]);
  if (identityStatusBlocksLogin(identity)) throw unauthorized("identity_inactive", "This account is not active.");
  if (String(asObject(storedUserDocument.data).status || "active") === "disabled") throw forbidden("user_disabled", "This organization user is disabled.");
  const userDocument = await restoreOwnerWithoutSuperAdmin(identity, orgId, storedUserDocument);
  const user = asObject(userDocument.data);
  const permissionState = orgUserPermissionState(user);
  const { capabilities, offeredAppIds } = await capabilityAccessState(orgId, userId);
  // The organization's own apps (App Studio); empty unless it has made and published some.
  const extraApps = await organizationAppDefinitions(orgId, capabilities.effectiveByKey);
  const accessProfile = capabilities.effectiveByKey["platform.expanded_access"] === true
    ? (await resolveAccessProfile(orgId, { ...userDocument, data: user }, { effectiveByKey: capabilities.effectiveByKey, offeredAppIds, extraApps }))
    : undefined;
  const permissions = accessProfile?.effective_permissions || permissionState.permissions || asObject(session.permissions_snapshot);
  const organizationStructure = accessProfile?.organization_structure || await resolveOrganizationStructure(orgId);
  return {
    sessionId,
    session,
    identity,
    organization,
    user,
    userDocument,
    orgId,
    userId,
    identityId,
    role: permissionState.level || String(session.role || "member"),
    branchId: String(user.branch_id || session.branch_id || "default"),
    permissions,
    accessProfile,
    organizationStructure,
    scopedAccessGrants: accessProfile?.scoped_access_grants || resolveScopedAccessGrants(user.scoped_access_assignments, [], organizationStructure),
    capabilities,
    // Without expanded access nobody has roles: every person gets each app's default.
    appEntitlements: accessProfile?.app_entitlements
      || resolveAppEntitlements({ effectiveByKey: capabilities.effectiveByKey, offeredAppIds, permissions: permissions as Record<string, boolean>, extraApps }),
    csrfToken: String(session.csrf_token || "")
  };
}

/** Durable jobs retain their author, but recheck today's membership and permissions. */
export async function backgroundAuthContext(orgId: string, userId: string) {
  const user = await readDocument(orgId, "users", userId);
  const identityId = cleanText(asObject(user.data).identity_id);
  if (!identityId) throw forbidden("background_author_unavailable", "The task author has no active account.");
  const identity = await readIdentity(identityId);
  const memberships = Array.isArray(identity.memberships) ? identity.memberships : [];
  if (!memberships.some(value => {
    const member = asObject(value);
    return member.organization_id === orgId && member.user_id === userId && !["disabled", "removed", "inactive"].includes(cleanText(member.status));
  })) throw forbidden("background_author_unavailable", "The task author no longer belongs to this organization.");
  return buildAuthContext("", { identity_id: identityId, organization_id: orgId, user_id: userId });
}

const SESSION_TOUCH_INTERVAL_MS = 60_000;

// One request resolves its session once. The route gate (security/principal.ts),
// the commerce preHandler and the route itself all ask; building the context
// is ~25 database reads, so each request keeps the first answer (or error),
// the same per-request snapshot the route gate already takes.
const requestAuthContexts = new WeakMap<FastifyRequest, Promise<PlatformAuthContext | null>>();

export function authContextFromRequest(request: FastifyRequest): Promise<PlatformAuthContext | null> {
  let pending = requestAuthContexts.get(request);
  if (!pending) {
    pending = resolveAuthContextFromRequest(request);
    requestAuthContexts.set(request, pending);
  }
  return pending;
}

/** After a handler signs a session in or out, later checks in the same request must see it. */
export function forgetRequestAuthContext(request: FastifyRequest) {
  requestAuthContexts.delete(request);
}

async function resolveAuthContextFromRequest(request: FastifyRequest) {
  const candidates: Array<{ sessionId: string; session: JsonObject }> = [];
  for (const sessionId of platformSessionIdsFromRequest(request)) {
    try {
      candidates.push({ sessionId, session: await readAuthSession(sessionId) });
    } catch {
      // Another cookie with the same name may still contain an active session.
    }
  }
  const selected = selectNewestPlatformSessionCandidate(candidates);
  if (!selected) return null;
  // last_seen_at is a minute-grained activity mark; writing it (under a row
  // lock) on every request serialized a page's parallel requests on one row.
  const lastSeen = Date.parse(String(selected.session.last_seen_at ?? ""));
  const session = Number.isFinite(lastSeen) && Date.now() - lastSeen < SESSION_TOUCH_INTERVAL_MS
    ? selected.session
    : await touchAuthSession(selected.sessionId);
  const ctx = await buildAuthContext(selected.sessionId, session);
  // The request's AI provider calls are this organization's and person's (docs/architecture/ai-usage.md).
  noteAiUsageActor(ctx.orgId, ctx.userId);
  // The request is this organization's for its log line, and for the optional cap on requests in flight (off unless
  // ORG_INFLIGHT_LIMIT is set), which refuses it here with 429 (src/request_context.ts).
  noteRequestOrganization(ctx.orgId);
  return ctx;
}

export function hasPermission(ctx: PlatformAuthContext, permission?: string) {
  if (!permission) return true;
  if (permission === "manage_own_notifications" || permission === "manage_notification_defaults") {
    const flags = notificationAccessPermissions(ctx.permissions as Record<string, boolean>, ctx.user, ctx.accessProfile?.roles || [], !ctx.accessProfile && ["owner", "admin", "super_admin"].includes(ctx.role));
    return flags[permission];
  }
  // FirstMeasure's original seven-permission role behavior remains intact for
  // accounts outside expanded access. Expanded access uses resolved role grants
  // and explicit user overrides, including an administrator's denials.
  if (!ctx.accessProfile && ["owner", "admin", "super_admin"].includes(ctx.role)) return true;
  const permissions = ctx.permissions || {};
  return String(permission).split("|").some((key) => {
    const name = key.trim();
    return permissions[name] === true || (permissions[name] !== false && permissions["*"] === true);
  });
}

/**
 * The unified gate. Evaluates a capability-registry key against the org's
 * effective capability values and, for permission nodes, the user's effective
 * permissions. One call answers "is this feature on for this org AND may this
 * user act on it" — new code should prefer this over pairing
 * isAppFlagEnabled() with hasPermission() by hand.
 */
export async function can(ctx: PlatformAuthContext, capabilityKey: string): Promise<boolean> {
  // "a|b": any one of them is enough, as a permission's alternatives (Timesheets is Payroll's or its own app).
  if (capabilityKey.includes("|")) {
    for (const key of capabilityKey.split("|").map((part) => part.trim()).filter(Boolean)) if (await can(ctx, key)) return true;
    return false;
  }
  const node = capabilityDefinition(capabilityKey);
  if (!node) return false;
  if (!hasAppEntitlement(ctx, capabilityKey)) return false;
  const resolution = ctx.capabilities || await effectiveCapabilities(ctx.orgId, ctx.userId);
  if (resolution.effectiveByKey[node.key] !== true) return false;
  const visited = new Set<string>();
  let appNode: ReturnType<typeof capabilityDefinition> = node;
  while (appNode && !visited.has(appNode.key)) {
    visited.add(appNode.key);
    if (appNode.kind === 'app' && !hasAppEntitlement(ctx, appNode.runtime_app_id || appNode.key.replace(/^apps\./, ''))) return false;
    appNode = appNode.parent ? capabilityDefinition(appNode.parent) : null;
  }
  if (node.kind === "permission") return hasPermission(ctx, node.permission_key);
  return true;
}

/** Defaults change navigation; only an explicit restricted app default denies backend use. */
export function hasAppEntitlement(ctx: PlatformAuthContext, appId: string) {
  const normalize=(id:string)=>id.replace(/^(portal|project|apps|settings|platform)\./,'');
  if ((ctx.accessProfile?.app_restrictions || []).some(id=>normalize(id)===normalize(appId))) return false;
  return !(ctx.appEntitlements || []).some(entry =>
    (entry.id === appId || entry.portal_tab_id === appId || normalize(entry.id) === normalize(appId)) && (entry.restricted || entry.offered));
}

/**
 * Whether the person may use any of these apps: App experience shows one of
 * them to them on at least one device. When the organization has all of them
 * off there is nothing to give, and the route's own feature checks refuse it.
 * Without expanded access nobody has roles, so the route's own checks decide.
 */
export function hasAppAccess(ctx: PlatformAuthContext, appIds: string | string[]) {
  const ids = Array.isArray(appIds) ? appIds : [appIds];
  const entries = (ctx.appEntitlements || []).filter((entry) => ids.includes(entry.id));
  if (entries.length && entries.every(entry => entry.offered)) return false;
  if (!ctx.accessProfile) return true;
  return !entries.length || entries.some((entry) => entry.allowed && !entry.offered);
}

/** An option of an app (docs/architecture/app-experience.md), such as Today's time clock, as this person gets it. */
export function appOptionEnabled(ctx: PlatformAuthContext, appId: string, optionKey: string) {
  const entry = (ctx.appEntitlements || []).find((app) => app.id === appId);
  return entry?.allowed === true && !entry.offered && entry.option_values[optionKey] === true;
}

/**
 * Whether the person works with every project rather than only the ones they
 * are assigned to. Without expanded access everyone does.
 */
export function seesEveryProject(ctx: PlatformAuthContext) {
  return !ctx.accessProfile || hasPermission(ctx, "view_projects|manage_projects");
}

export async function requireCapability(ctx: PlatformAuthContext, capabilityKey: string) {
  if (!(await can(ctx, capabilityKey))) {
    throw forbidden("capability_denied", `The "${capabilityKey}" capability is not available to this user.`);
  }
  return ctx;
}

export async function requirePlatformAuth(
  request: FastifyRequest,
  options: {
    orgId?: string;
    permission?: string;
    /** Entrance only: caller MUST authorize every target using hasResourcePermission. */
    allowScopedPermission?: boolean;
    csrf?: boolean;
    /**
     * The app (docs/architecture/app-experience.md) this route belongs to. The
     * person must be shown at least one of these apps on some device.
     */
    app?: string | string[];
    /** A runtime surface without a capability node (for example organization connections). */
    appId?: string;
    /** Capability-registry key; enforced via can() after permission checks. */
    capability?: string;
  } = {}
) {
  const ctx = await authContextFromRequest(request);
  if (!ctx) throw unauthorized("authentication_required", "Authentication required.");
  if (options.orgId && options.orgId !== ctx.orgId) {
    throw forbidden("organization_forbidden", "This session cannot access the requested organization.");
  }
  if (options.app && !hasAppAccess(ctx, options.app)) {
    throw forbidden("app_access_denied", "This app is not part of this person's app experience.");
  }
  if (!(options.allowScopedPermission ? canUseScopedPermission(ctx, options.permission) : hasPermission(ctx, options.permission))) {
    throw forbidden("permission_denied", "This session does not have permission to perform this action.");
  }
  if(options.appId&&!hasAppEntitlement(ctx,options.appId))throw forbidden('application_access_denied','This application is restricted for your department.');
  if (routeNeedsExpandedPlatform(request.routeOptions.url || request.url.split("?")[0] || "", request.params)) {
    await requireCapability(ctx, "platform.expanded_access");
  }
  if (options.capability) await requireCapability(ctx, options.capability);
  if (options.csrf) {
    const header = cleanText(request.headers["x-platform-csrf"] || request.headers["x-csrf-token"]);
    if (!ctx.csrfToken || header !== ctx.csrfToken) {
      throw forbidden("csrf_required", "A valid CSRF token is required.");
    }
  }
  return ctx;
}

export async function logoutPlatformSession(request: FastifyRequest, reply: FastifyReply) {
  const sessionId = platformSessionIdFromRequest(request);
  if (sessionId) await deleteAuthSession(sessionId);
  clearPlatformAuthCookies(request, reply);
}

export function platformAuthCookieNames() {
  return {
    session: env.platformSessionCookieName,
    csrf: CSRF_COOKIE_NAME,
    account_device: ACCOUNT_DEVICE_COOKIE_NAME
  };
}
