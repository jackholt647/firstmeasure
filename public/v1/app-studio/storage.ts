import path from "node:path";
import { env } from "../src/config/env.js";
import { openSqlStore, type SqlStore } from "../platform/sql_store.js";

/**
 * App Studio's store (docs/architecture/app-studio.md). Everything is keyed by organization first: an app, its
 * repository (content-addressed blobs, commits that each hold their whole tree), its published versions, who was
 * given one of its permissions, what it saved, and the access keys outside coding agents use. Blobs are per
 * organization on purpose: a hash from one organization never reads another's file.
 */
let database: SqlStore | undefined;
let openedFor = "";

export function appStudioStore() {
  const filename = path.resolve(env.platformStorageRoot, "app-studio.sqlite");
  if (database && openedFor !== filename) database = undefined;
  openedFor = filename;
  return database ??= openSqlStore({ id: "app_studio", filename, schemaVersion: 1, initialize: async (db) => {
    await db.exec(`
    CREATE TABLE IF NOT EXISTS app_studio_apps (
      organization_id TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', icon TEXT NOT NULL DEFAULT 'fa-cube',
      color TEXT NOT NULL DEFAULT '#4f46e5', status TEXT NOT NULL DEFAULT 'active', head_commit_id TEXT NOT NULL DEFAULT '', published_version INTEGER NOT NULL DEFAULT 0,
      latest_version INTEGER NOT NULL DEFAULT 0, visibility TEXT NOT NULL DEFAULT 'everyone', origin_json TEXT NOT NULL DEFAULT '{}', disclosure_json TEXT NOT NULL DEFAULT '{}',
      created_by TEXT NOT NULL, created_at BIGINT NOT NULL, updated_by TEXT NOT NULL, updated_at BIGINT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (organization_id, id));
    CREATE TABLE IF NOT EXISTS app_studio_blobs (
      organization_id TEXT NOT NULL, sha TEXT NOT NULL, encoding TEXT NOT NULL, size INTEGER NOT NULL, content TEXT NOT NULL, created_at BIGINT NOT NULL,
      PRIMARY KEY (organization_id, sha));
    CREATE TABLE IF NOT EXISTS app_studio_commits (
      organization_id TEXT NOT NULL, app_id TEXT NOT NULL, id TEXT NOT NULL, parent_id TEXT NOT NULL DEFAULT '', seq INTEGER NOT NULL, tree_json TEXT NOT NULL,
      message TEXT NOT NULL, author_kind TEXT NOT NULL, author_id TEXT NOT NULL, author_name TEXT NOT NULL DEFAULT '', thread_id TEXT NOT NULL DEFAULT '',
      turn_id TEXT NOT NULL DEFAULT '', changes_json TEXT NOT NULL DEFAULT '[]', created_at BIGINT NOT NULL,
      PRIMARY KEY (organization_id, app_id, id));
    CREATE UNIQUE INDEX IF NOT EXISTS app_studio_commits_seq ON app_studio_commits(organization_id, app_id, seq);
    CREATE TABLE IF NOT EXISTS app_studio_builds (
      organization_id TEXT NOT NULL, app_id TEXT NOT NULL, commit_id TEXT NOT NULL, ok INTEGER NOT NULL, bundle_json TEXT NOT NULL, diagnostics_json TEXT NOT NULL,
      built_at BIGINT NOT NULL, PRIMARY KEY (organization_id, app_id, commit_id));
    CREATE TABLE IF NOT EXISTS app_studio_versions (
      organization_id TEXT NOT NULL, app_id TEXT NOT NULL, version INTEGER NOT NULL, commit_id TEXT NOT NULL, manifest_json TEXT NOT NULL, bundle_json TEXT NOT NULL,
      requirements_json TEXT NOT NULL, kit_version TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', published_by TEXT NOT NULL, published_at BIGINT NOT NULL,
      PRIMARY KEY (organization_id, app_id, version));
    CREATE TABLE IF NOT EXISTS app_studio_grants (
      organization_id TEXT NOT NULL, app_id TEXT NOT NULL, permission TEXT NOT NULL, subject_kind TEXT NOT NULL, subject_id TEXT NOT NULL, allow INTEGER NOT NULL DEFAULT 1,
      granted_by TEXT NOT NULL, granted_at BIGINT NOT NULL, PRIMARY KEY (organization_id, app_id, permission, subject_kind, subject_id));
    CREATE TABLE IF NOT EXISTS app_studio_data (
      organization_id TEXT NOT NULL, app_id TEXT NOT NULL, scope TEXT NOT NULL, item_key TEXT NOT NULL, value_json TEXT NOT NULL, size INTEGER NOT NULL,
      updated_by TEXT NOT NULL, updated_at BIGINT NOT NULL, PRIMARY KEY (organization_id, app_id, scope, item_key));
    CREATE TABLE IF NOT EXISTS app_studio_keys (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, app_id TEXT NOT NULL, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, last_used_at BIGINT NOT NULL DEFAULT 0, uses INTEGER NOT NULL DEFAULT 0,
      revoked_at BIGINT NOT NULL DEFAULT 0, revoked_by TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS app_studio_keys_app ON app_studio_keys(organization_id, app_id, created_at);
    CREATE TABLE IF NOT EXISTS app_studio_threads (
      organization_id TEXT NOT NULL, app_id TEXT NOT NULL, thread_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, PRIMARY KEY (organization_id, app_id, thread_id));
    CREATE TABLE IF NOT EXISTS app_studio_turns (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, app_id TEXT NOT NULL, thread_id TEXT NOT NULL, status TEXT NOT NULL, model TEXT NOT NULL DEFAULT '',
      started_by TEXT NOT NULL, started_at BIGINT NOT NULL, finished_at BIGINT NOT NULL DEFAULT 0, steps_json TEXT NOT NULL DEFAULT '[]', error TEXT NOT NULL DEFAULT '',
      head_before TEXT NOT NULL DEFAULT '', head_after TEXT NOT NULL DEFAULT '', message TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS app_studio_turns_thread ON app_studio_turns(organization_id, app_id, thread_id, started_at);
    CREATE TABLE IF NOT EXISTS app_studio_events (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, app_id TEXT NOT NULL, kind TEXT NOT NULL, actor_kind TEXT NOT NULL, actor_id TEXT NOT NULL,
      detail_json TEXT NOT NULL DEFAULT '{}', created_at BIGINT NOT NULL);
    CREATE INDEX IF NOT EXISTS app_studio_events_app ON app_studio_events(organization_id, app_id, created_at);
    CREATE TABLE IF NOT EXISTS app_studio_usage (
      organization_id TEXT NOT NULL, app_id TEXT NOT NULL, day TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0, denied INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (organization_id, app_id, day));
    CREATE TABLE IF NOT EXISTS app_studio_previews (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, app_id TEXT NOT NULL, commit_id TEXT NOT NULL, surface TEXT NOT NULL, result_json TEXT NOT NULL, image TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at BIGINT NOT NULL);
    CREATE INDEX IF NOT EXISTS app_studio_previews_app ON app_studio_previews(organization_id, app_id, created_at);
    CREATE TABLE IF NOT EXISTS app_studio_disclosures (
      organization_id TEXT NOT NULL, user_id TEXT NOT NULL, version TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', accepted_at BIGINT NOT NULL,
      PRIMARY KEY (organization_id, user_id, version));`);
  } });
}

export type Row = Record<string, unknown>;
export const json = <T>(value: unknown, fallback: T): T => { try { const parsed = JSON.parse(String(value ?? "")); return (parsed ?? fallback) as T; } catch { return fallback; } };
export const num = (value: unknown) => Number(value ?? 0) || 0;
export const text = (value: unknown) => String(value ?? "");

/** One audit line per thing that changes an app or who can use it. Never edited. */
export async function recordAppEvent(db: SqlStore, input: { id: string; organizationId: string; appId: string; kind: string; actorKind: string; actorId: string; detail?: Record<string, unknown> }) {
  await db.prepare("INSERT INTO app_studio_events (id, organization_id, app_id, kind, actor_kind, actor_id, detail_json, created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(input.id, input.organizationId, input.appId, input.kind, input.actorKind, input.actorId, JSON.stringify(input.detail || {}), Date.now());
}
