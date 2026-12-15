import path from "node:path";
import { env } from "../src/config/env.js";
import { ensureSqlColumn, openSqlStore, type SqlStore } from "../platform/sql_store.js";

/**
 * The FirstMate API's store (docs/architecture/api-access.md): connections (a person's key or an approved OAuth
 * client), each organization's policy (the restricted operations FirstMate staff opened for it), and the OAuth
 * authorization server's clients, pending requests, codes and tokens (api-access/oauth.ts). Keys, codes, tokens and
 * client secrets are kept only as a sha256 hash.
 */
let database: SqlStore | undefined;
let openedFor = "";

export function apiAccessStore() {
  const filename = path.resolve(env.platformStorageRoot, "api-access.sqlite");
  if (database && openedFor !== filename) database = undefined;
  openedFor = filename;
  return database ??= openSqlStore({ id: "api_access", filename, schemaVersion: 2, initialize: async (db) => {
    await db.exec(`
    CREATE TABLE IF NOT EXISTS api_access_connections (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, client_kind TEXT NOT NULL DEFAULT 'other',
      scope TEXT NOT NULL, credential_kind TEXT NOT NULL DEFAULT 'key', key_hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL,
      created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, last_used_at BIGINT NOT NULL DEFAULT 0, uses INTEGER NOT NULL DEFAULT 0,
      revoked_at BIGINT NOT NULL DEFAULT 0, revoked_by TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS api_access_connections_org ON api_access_connections(organization_id, created_at);
    CREATE INDEX IF NOT EXISTS api_access_connections_user ON api_access_connections(organization_id, user_id, created_at);
    CREATE TABLE IF NOT EXISTS api_access_org_policy (
      organization_id TEXT PRIMARY KEY, restricted_open_json TEXT NOT NULL DEFAULT '[]', note TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT '', updated_at BIGINT NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS api_oauth_clients (
      client_id TEXT PRIMARY KEY, name TEXT NOT NULL, redirect_uris_json TEXT NOT NULL, client_uri TEXT NOT NULL DEFAULT '',
      auth_method TEXT NOT NULL DEFAULT 'none', secret_hash TEXT NOT NULL DEFAULT '', created_at BIGINT NOT NULL, last_used_at BIGINT NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS api_oauth_requests (
      id_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, state TEXT NOT NULL DEFAULT '', code_challenge TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT '', resource TEXT NOT NULL, issuer TEXT NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL);
    CREATE INDEX IF NOT EXISTS api_oauth_requests_expiry ON api_oauth_requests(expires_at);
    CREATE TABLE IF NOT EXISTS api_oauth_codes (
      code_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, code_challenge TEXT NOT NULL, resource TEXT NOT NULL,
      organization_id TEXT NOT NULL, user_id TEXT NOT NULL, scope TEXT NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, used_at BIGINT NOT NULL DEFAULT 0,
      connection_id TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS api_oauth_codes_expiry ON api_oauth_codes(expires_at);
    CREATE TABLE IF NOT EXISTS api_oauth_tokens (
      token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, connection_id TEXT NOT NULL, client_id TEXT NOT NULL, resource TEXT NOT NULL,
      created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, used_at BIGINT NOT NULL DEFAULT 0, revoked_at BIGINT NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS api_oauth_tokens_connection ON api_oauth_tokens(connection_id, kind);`);
    // The OAuth client an approved connection belongs to ('' for a personal key).
    await ensureSqlColumn(db, "api_access_connections", "oauth_client_id", "TEXT NOT NULL DEFAULT ''");
  } });
}

/** Tests point the store at a new folder. */
export async function closeApiAccessStore() { const old = database; database = undefined; openedFor = ""; await old?.close(); }

export type Row = Record<string, unknown>;
export const num = (value: unknown) => Number(value ?? 0) || 0;
export const text = (value: unknown) => String(value ?? "");
export const json = <T>(value: unknown, fallback: T): T => { try { const parsed = JSON.parse(String(value ?? "")); return (parsed ?? fallback) as T; } catch { return fallback; } };
