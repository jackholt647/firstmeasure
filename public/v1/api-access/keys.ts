import { createHash, randomBytes, randomUUID } from "node:crypto";
import { backgroundAuthContext, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { badRequest, forbidden, notFound, PlatformError, unauthorized } from "../platform/errors.js";
import { clientPublicationContext } from "../platform/publication/context.js";
import type { PublicationContext } from "../platform/publication/contracts.js";
import { restrictedOpenFor } from "./policy.js";
import { apiAccessStore, num, text, type Row } from "./storage.js";

/**
 * Connections and personal access keys (docs/architecture/api-access.md, "Credentials").
 *
 * A connection is a person: every call is checked against their permissions as they are now, so taking away their
 * access (or revoking the key, or the organization turning the API off) stops the agent at its next call. A key is
 * shown once; only its hash is stored.
 */
export const KEY_PREFIX = "fmpk_";
/** OAuth access tokens (api-access/oauth.ts). */
export const ACCESS_TOKEN_PREFIX = "fmat_";
export const API_CAPABILITY = "platform.api_access";
export const CONNECT_PERMISSION = "connect_api";
export const WRITE_PERMISSION = "connect_api_write";
/** Who sees and revokes every connection of the organization, not just their own. */
export const ADMIN_PERMISSION = "manage_company_users";
export const CLIENT_KINDS = ["claude", "codex", "cursor", "antigravity", "chatgpt", "other"] as const;
export type ClientKind = (typeof CLIENT_KINDS)[number];
export type ConnectionScope = "read" | "read_write";
const DAY_MS = 86_400_000;
const RATE_PER_MINUTE = 180;
export const hash = (key: string) => createHash("sha256").update(key).digest("hex");

export type Connection = {
  id: string; organization_id: string; user_id: string; name: string; client_kind: ClientKind; scope: ConnectionScope; credential_kind: "key" | "oauth";
  /** The OAuth client this connection was approved for ('' for a personal key). */
  oauth_client_id: string;
  prefix: string; created_at: number; expires_at: number; last_used_at: number; uses: number; revoked_at: number; revoked_by: string; active: boolean;
};

export const connectionOf = (row: Row): Connection => ({
  id: text(row.id), organization_id: text(row.organization_id), user_id: text(row.user_id), name: text(row.name),
  client_kind: (CLIENT_KINDS as readonly string[]).includes(text(row.client_kind)) ? text(row.client_kind) as ClientKind : "other",
  scope: text(row.scope) === "read_write" ? "read_write" : "read", credential_kind: text(row.credential_kind) === "oauth" ? "oauth" : "key",
  oauth_client_id: text(row.oauth_client_id), prefix: text(row.prefix), created_at: num(row.created_at), expires_at: num(row.expires_at), last_used_at: num(row.last_used_at), uses: num(row.uses),
  revoked_at: num(row.revoked_at), revoked_by: text(row.revoked_by), active: !num(row.revoked_at) && num(row.expires_at) > Date.now()
});

/** The organization has the API on and the person may connect. */
export async function requireMayConnect(auth: PlatformAuthContext) {
  if (!(await isCapabilityEnabled(auth.orgId, API_CAPABILITY))) throw forbidden("api_access_off", "Your organization has the FirstMate API turned off.");
  if (!hasPermission(auth, CONNECT_PERMISSION)) throw forbidden("api_access_denied", "Your role does not allow connecting agents. Ask an administrator.");
}

export async function createConnectionKey(auth: PlatformAuthContext, input: { name: string; client_kind?: string; scope?: string; days?: number }) {
  await requireMayConnect(auth);
  const scope: ConnectionScope = input.scope === "read_write" ? "read_write" : "read";
  if (scope === "read_write" && !hasPermission(auth, WRITE_PERMISSION)) throw forbidden("api_access_write_denied", "Your role does not allow connected agents to make changes. Make a read-only key, or ask an administrator.");
  const name = input.name.trim().slice(0, 80);
  if (!name) throw badRequest("api_key_name_required", "Name the key after the agent or program that will use it.");
  const clientKind = (CLIENT_KINDS as readonly string[]).includes(String(input.client_kind)) ? String(input.client_kind) : "other";
  const days = Math.min(365, Math.max(1, Math.round(input.days ?? 90)));
  const key = KEY_PREFIX + randomBytes(32).toString("base64url");
  const now = Date.now();
  const row = { id: "conn_" + randomUUID().replace(/-/g, "").slice(0, 16), organization_id: auth.orgId, user_id: auth.userId, name, client_kind: clientKind, scope,
    credential_kind: "key", prefix: key.slice(0, KEY_PREFIX.length + 6), created_at: now, expires_at: now + days * DAY_MS };
  await apiAccessStore().prepare(`INSERT INTO api_access_connections (id, organization_id, user_id, name, client_kind, scope, credential_kind, key_hash, prefix, created_at, expires_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(row.id, row.organization_id, row.user_id, row.name, row.client_kind, row.scope, row.credential_kind, hash(key), row.prefix, row.created_at, row.expires_at);
  return { key, connection: connectionOf({ ...row, oauth_client_id: "", last_used_at: 0, uses: 0, revoked_at: 0, revoked_by: "" }) };
}

/** The person's own connections, or with `all` every connection of the organization (administrators). */
export async function listConnections(auth: PlatformAuthContext, options: { all?: boolean } = {}) {
  const db = apiAccessStore();
  if (options.all) {
    if (!hasPermission(auth, ADMIN_PERMISSION)) throw forbidden("api_access_admin_required", "Only administrators see everyone's connections.");
    return (await db.prepare("SELECT * FROM api_access_connections WHERE organization_id=? ORDER BY created_at DESC LIMIT 500").all(auth.orgId)).map(connectionOf);
  }
  return (await db.prepare("SELECT * FROM api_access_connections WHERE organization_id=? AND user_id=? ORDER BY created_at DESC LIMIT 200").all(auth.orgId, auth.userId)).map(connectionOf);
}

/** A person revokes their own connection; an administrator revokes anyone's. */
export async function revokeConnection(auth: PlatformAuthContext, id: string) {
  const db = apiAccessStore();
  const row = await db.prepare("SELECT * FROM api_access_connections WHERE id=? AND organization_id=?").get(id, auth.orgId);
  if (!row) throw notFound("api_connection_not_found", "That connection was not found.");
  if (text(row.user_id) !== auth.userId && !hasPermission(auth, ADMIN_PERMISSION)) throw forbidden("api_access_admin_required", "Only administrators revoke other people's connections.");
  const now = Date.now();
  await db.prepare("UPDATE api_access_connections SET revoked_at=?, revoked_by=? WHERE id=? AND revoked_at=0").run(now, auth.userId, id);
  // An OAuth connection's tokens die with it (connectionCaller refuses them anyway; this keeps the store honest).
  await db.prepare("UPDATE api_oauth_tokens SET revoked_at=? WHERE connection_id=? AND revoked_at=0").run(now, id);
  return connectionOf((await db.prepare("SELECT * FROM api_access_connections WHERE id=?").get(id))!);
}

/** The bearer credential of an Authorization header: a personal key (`fmpk_`) or an OAuth access token (`fmat_`). */
export function bearerKey(header: unknown) {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(text(header));
  return match && (match[1]!.startsWith(KEY_PREFIX) || match[1]!.startsWith(ACCESS_TOKEN_PREFIX)) ? match[1]! : "";
}

/** A connection as it is right now: its person today, the scope they can still use, what their organization opened. */
export type Caller = {
  connection: Connection;
  auth: PlatformAuthContext;
  /** `read_write` only while the key allows it and the person still holds the write permission. */
  scope: ConnectionScope;
  restrictedOpen: readonly string[];
  context(mode?: "evaluate" | "command", invocationId?: string): PublicationContext;
};

const windows = new Map<string, { start: number; count: number }>();

/** Who a key is right now, or null for anything that is not a live connection of a person who may still connect. */
export async function connectionCaller(key: string): Promise<Caller | null> {
  if (!key.startsWith(KEY_PREFIX) || key.length < KEY_PREFIX.length + 40 || key.length > 200) return null;
  const db = apiAccessStore();
  const row = await db.prepare("SELECT * FROM api_access_connections WHERE key_hash=?").get(hash(key));
  if (!row || text(row.credential_kind) !== "key") return null;
  return callerForConnection(connectionOf(row));
}

/** An OAuth access token's caller: the same connection checks as a key, plus the token's own expiry and revocation. */
export async function accessTokenCaller(token: string): Promise<Caller | null> {
  if (!token.startsWith(ACCESS_TOKEN_PREFIX) || token.length < ACCESS_TOKEN_PREFIX.length + 40 || token.length > 200) return null;
  const db = apiAccessStore();
  const row = await db.prepare("SELECT * FROM api_oauth_tokens WHERE token_hash=? AND kind='access'").get(hash(token));
  if (!row || num(row.revoked_at) || num(row.expires_at) <= Date.now()) return null;
  const connectionRow = await db.prepare("SELECT * FROM api_access_connections WHERE id=?").get(text(row.connection_id));
  if (!connectionRow || text(connectionRow.credential_kind) !== "oauth" || text(connectionRow.oauth_client_id) !== text(row.client_id)) return null;
  return callerForConnection(connectionOf(connectionRow));
}

/** A connection as its person is right now, or null when it was revoked, expired, or its person may no longer connect. */
export async function callerForConnection(connection: Connection): Promise<Caller | null> {
  const db = apiAccessStore();
  if (!connection.active) return null;
  let auth: PlatformAuthContext;
  try { auth = await backgroundAuthContext(connection.organization_id, connection.user_id); } catch { return null; }
  try { await requireMayConnect(auth); } catch { return null; }
  const now = Date.now();
  const window = windows.get(connection.id);
  if (!window || now - window.start > 60_000) windows.set(connection.id, { start: now, count: 1 });
  else if (++window.count > RATE_PER_MINUTE) throw new PlatformError("api_rate_limited", 429, "This connection is making too many requests. Wait a minute.");
  if (now - connection.last_used_at > 60_000) await db.prepare("UPDATE api_access_connections SET last_used_at=?, uses=uses+1 WHERE id=?").run(now, connection.id);
  const scope: ConnectionScope = connection.scope === "read_write" && hasPermission(auth, WRITE_PERMISSION) ? "read_write" : "read";
  const restrictedOpen = await restrictedOpenFor(connection.organization_id);
  return {
    connection, auth, scope, restrictedOpen,
    context: (mode = "evaluate", invocationId) => clientPublicationContext(auth, { connectionId: connection.id, scope, restrictedOpen, mode, ...(invocationId ? { invocationId } : {}) })
  };
}

export async function requireCaller(header: unknown): Promise<Caller> {
  const key = bearerKey(header);
  const caller = !key ? null : key.startsWith(ACCESS_TOKEN_PREFIX) ? await accessTokenCaller(key) : await connectionCaller(key);
  if (!caller) throw unauthorized("invalid_api_key", "This FirstMate API key or token is not valid, has expired or was revoked, its organization turned the API off, or its owner can no longer connect agents.");
  return caller;
}
