import path from "node:path";
import { env } from "../src/config/env.js";
import { openSqlStore, type SqlStore } from "../platform/sql_store.js";

/**
 * The FirstMate API's store (docs/architecture/api-access.md): connections (a person's key or, later, an approved
 * OAuth client) and each organization's policy (the restricted operations FirstMate staff opened for it). Keys are
 * kept only as a sha256 hash.
 */
let database: SqlStore | undefined;
let openedFor = "";

export function apiAccessStore() {
  const filename = path.resolve(env.platformStorageRoot, "api-access.sqlite");
  if (database && openedFor !== filename) database = undefined;
  openedFor = filename;
  return database ??= openSqlStore({ id: "api_access", filename, schemaVersion: 1, initialize: async (db) => {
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
      updated_by TEXT NOT NULL DEFAULT '', updated_at BIGINT NOT NULL DEFAULT 0);`);
  } });
}

/** Tests point the store at a new folder. */
export async function closeApiAccessStore() { const old = database; database = undefined; openedFor = ""; await old?.close(); }

export type Row = Record<string, unknown>;
export const num = (value: unknown) => Number(value ?? 0) || 0;
export const text = (value: unknown) => String(value ?? "");
export const json = <T>(value: unknown, fallback: T): T => { try { const parsed = JSON.parse(String(value ?? "")); return (parsed ?? fallback) as T; } catch { return fallback; } };
