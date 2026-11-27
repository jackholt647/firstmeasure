import path from "node:path";
import { env } from "../src/config/env.js";
import { conflict } from "../platform/errors.js";
import { openSqlStore, type SqlStore } from "../platform/sql_store.js";
import type { EditOp, JsonObject } from "./ops.js";

/**
 * Edit mode's tables (docs/architecture/edit-mode.md, "What is stored"):
 *
 * - `edit_mode_drafts`: one draft per person per organization, the operations and the published revision (and value)
 *   of each target it was made against. Only that person reads or writes it.
 * - `edit_mode_changesets` and `edit_mode_changeset_targets`: every publish, append-only, with what each target was
 *   before and after. Revert publishes a new changeset; nothing here is edited or removed.
 * - `ui_overlays`: published values of targets whose library has no store of its own (flow presentation overrides),
 *   one row per organization and target with its revision.
 *
 * Raise schemaVersion with every table or column change, or Postgres hosts never run it.
 */

let database: SqlStore | undefined;
export function editModeStore() {
  return database ??= openSqlStore({ id: "edit-mode", filename: path.resolve(env.platformStorageRoot, "edit-mode.sqlite"), schemaVersion: 1, initialize: async (db) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS edit_mode_drafts (
        organization_id TEXT NOT NULL, user_id TEXT NOT NULL, revision INTEGER NOT NULL, destination TEXT NOT NULL,
        ops_json TEXT NOT NULL, bases_json TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, user_id)
      );
      CREATE TABLE IF NOT EXISTS edit_mode_changesets (
        id TEXT NOT NULL PRIMARY KEY, organization_id TEXT NOT NULL, destination TEXT NOT NULL, author_id TEXT NOT NULL,
        author_name TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', reverts TEXT NOT NULL DEFAULT '',
        targets_json TEXT NOT NULL, created_at TEXT NOT NULL, seq BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS edit_mode_changesets_org ON edit_mode_changesets(organization_id, seq);
      CREATE INDEX IF NOT EXISTS edit_mode_changesets_destination ON edit_mode_changesets(destination, seq);
      CREATE TABLE IF NOT EXISTS edit_mode_changeset_targets (
        changeset_id TEXT NOT NULL, organization_id TEXT NOT NULL, destination TEXT NOT NULL, target TEXT NOT NULL, seq BIGINT NOT NULL,
        PRIMARY KEY (changeset_id, target)
      );
      CREATE INDEX IF NOT EXISTS edit_mode_changeset_targets_target ON edit_mode_changeset_targets(organization_id, target, seq);
      CREATE TABLE IF NOT EXISTS ui_overlays (
        organization_id TEXT NOT NULL, target TEXT NOT NULL, revision INTEGER NOT NULL, value_json TEXT NOT NULL,
        updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, target)
      );
    `);
  } });
}
export async function closeEditModeStore() { const old = database; database = undefined; await old?.close(); }

const now = () => new Date().toISOString();
const parse = <T>(text: unknown, fallback: T): T => { try { return JSON.parse(String(text)) as T; } catch { return fallback; } };

// ── Drafts ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type DraftBase = { revision: number; value: JsonObject | null };
export type Draft = { revision: number; destination: "organization" | "library"; ops: EditOp[]; bases: Record<string, DraftBase>; updated_at: string };
export const emptyDraft = (): Draft => ({ revision: 0, destination: "organization", ops: [], bases: {}, updated_at: "" });

export async function readDraft(orgId: string, userId: string): Promise<Draft> {
  const row = await editModeStore().prepare("SELECT * FROM edit_mode_drafts WHERE organization_id=? AND user_id=?").get(orgId, userId);
  if (!row) return emptyDraft();
  return {
    revision: Number(row.revision), destination: String(row.destination) === "library" ? "library" : "organization",
    ops: parse(row.ops_json, []), bases: parse(row.bases_json, {}), updated_at: String(row.updated_at)
  };
}

/** Saves a draft when its stored revision is `expected` (a second tab or a phone saving at once gets a 409). */
export async function writeDraft(orgId: string, userId: string, draft: Omit<Draft, "revision" | "updated_at">, expected: number): Promise<Draft> {
  const db = editModeStore();
  return db.transaction(async (tx) => {
    const row = await tx.prepare("SELECT revision FROM edit_mode_drafts WHERE organization_id=? AND user_id=?").get(orgId, userId);
    const current = row ? Number(row.revision) : 0;
    if (current !== expected) throw conflict("edit_mode_draft_conflict", "Your draft was changed in another tab. It has been loaded again.", { revision: current });
    const next: Draft = { ...draft, revision: current + 1, updated_at: now() };
    await tx.prepare(`INSERT INTO edit_mode_drafts (organization_id, user_id, revision, destination, ops_json, bases_json, updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(organization_id, user_id) DO UPDATE SET revision=excluded.revision, destination=excluded.destination, ops_json=excluded.ops_json,
        bases_json=excluded.bases_json, updated_at=excluded.updated_at`)
      .run(orgId, userId, next.revision, next.destination, JSON.stringify(next.ops), JSON.stringify(next.bases), next.updated_at);
    return next;
  }, `edit-mode-draft:${orgId}:${userId}`);
}

// ── Organization overlays kept here ──────────────────────────────────────────────────────────────────────────────

export async function readUiOverlay(orgId: string, target: string) {
  const row = await editModeStore().prepare("SELECT * FROM ui_overlays WHERE organization_id=? AND target=?").get(orgId, target);
  return row ? { target, revision: Number(row.revision), value: parse<JsonObject | null>(row.value_json, null), updated_by: String(row.updated_by), updated_at: String(row.updated_at) } : null;
}
export async function listUiOverlays(orgId: string) {
  const rows = await editModeStore().prepare("SELECT * FROM ui_overlays WHERE organization_id=? ORDER BY target").all(orgId);
  return rows.map((row) => ({ target: String(row.target), revision: Number(row.revision), value: parse<JsonObject | null>(row.value_json, null), updated_by: String(row.updated_by), updated_at: String(row.updated_at) }));
}
/** A null value is kept as a revision too (the target is back to its defaults), so revisions only ever rise. */
export async function writeUiOverlay(orgId: string, target: string, value: JsonObject | null, expected: number, by: string) {
  const db = editModeStore();
  return db.transaction(async (tx) => {
    const row = await tx.prepare("SELECT revision FROM ui_overlays WHERE organization_id=? AND target=?").get(orgId, target);
    const current = row ? Number(row.revision) : 0;
    if (current !== expected) throw conflict("edit_mode_target_conflict", `${target} was published by someone else.`, { target, revision: current });
    const revision = current + 1;
    await tx.prepare(`INSERT INTO ui_overlays (organization_id, target, revision, value_json, updated_by, updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(organization_id, target) DO UPDATE SET revision=excluded.revision, value_json=excluded.value_json, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
      .run(orgId, target, revision, JSON.stringify(value), by, now());
    return { revision };
  }, `ui-overlay:${orgId}:${target}`);
}

// ── Changesets ───────────────────────────────────────────────────────────────────────────────────────────────────

export type ChangesetTarget = { target: string; label: string; before: JsonObject | null; after: JsonObject | null; revision_before: number; revision_after: number };
export type Changeset = {
  id: string; organization_id: string; destination: "organization" | "library"; author_id: string; author_name: string;
  note: string; reverts: string; targets: ChangesetTarget[]; created_at: string; seq: number;
};

function changesetFromRow(row: Record<string, unknown>): Changeset {
  return {
    id: String(row.id), organization_id: String(row.organization_id), destination: String(row.destination) === "library" ? "library" : "organization",
    author_id: String(row.author_id), author_name: String(row.author_name || ""), note: String(row.note || ""), reverts: String(row.reverts || ""),
    targets: parse(row.targets_json, []), created_at: String(row.created_at), seq: Number(row.seq)
  };
}

export async function recordChangeset(input: Omit<Changeset, "created_at" | "seq">): Promise<Changeset> {
  const db = editModeStore();
  return db.transaction(async (tx) => {
    const last = await tx.prepare("SELECT MAX(seq) AS seq FROM edit_mode_changesets").get();
    const seq = Number(last?.seq || 0) + 1;
    const changeset: Changeset = { ...input, created_at: now(), seq };
    await tx.prepare(`INSERT INTO edit_mode_changesets (id, organization_id, destination, author_id, author_name, note, reverts, targets_json, created_at, seq)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(changeset.id, changeset.organization_id, changeset.destination, changeset.author_id, changeset.author_name,
      changeset.note.slice(0, 200), changeset.reverts, JSON.stringify(changeset.targets), changeset.created_at, seq);
    for (const target of changeset.targets) {
      await tx.prepare("INSERT INTO edit_mode_changeset_targets (changeset_id, organization_id, destination, target, seq) VALUES (?,?,?,?,?)")
        .run(changeset.id, changeset.organization_id, changeset.destination, target.target, seq);
    }
    return changeset;
  }, "edit-mode-changesets");
}

export async function readChangeset(id: string) {
  const row = await editModeStore().prepare("SELECT * FROM edit_mode_changesets WHERE id=?").get(id);
  return row ? changesetFromRow(row) : null;
}

/**
 * An organization's changesets, newest first, with library changesets when asked (platform administrators). With a
 * target: only the changesets that changed it.
 */
export async function listChangesets(orgId: string, options: { target?: string; library?: boolean; limit?: number } = {}) {
  const limit = Math.min(200, Math.max(1, options.limit ?? 50));
  const db = editModeStore();
  const where = options.library ? "(organization_id=? AND destination='organization') OR destination='library'" : "organization_id=? AND destination='organization'";
  if (options.target) {
    const rows = await db.prepare(`SELECT c.* FROM edit_mode_changeset_targets t JOIN edit_mode_changesets c ON c.id=t.changeset_id
      WHERE t.target=? AND (${where.replace(/organization_id/g, "t.organization_id").replace(/destination/g, "t.destination")}) ORDER BY t.seq DESC LIMIT ${limit}`).all(options.target, orgId);
    return rows.map(changesetFromRow);
  }
  return (await db.prepare(`SELECT * FROM edit_mode_changesets WHERE ${where} ORDER BY seq DESC LIMIT ${limit}`).all(orgId)).map(changesetFromRow);
}
