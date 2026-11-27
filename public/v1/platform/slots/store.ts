import path from "node:path";
import { openSqlStore, type SqlStore } from "../sql_store.js";
import type { SlotOverlayPatch, StoredSlotOverlay } from "./contracts.js";

/**
 * Organizations' slot overlays (docs/architecture/slots.md, "Storage"): one row per organization and slot, and every
 * saved overlay in an append-only revisions table so a change can be seen and reverted. A reset is a revision too
 * (an empty overlay). Bump `schemaVersion` when adding columns.
 */
let store: SqlStore | undefined;
function database() {
  return store ||= openSqlStore({
    id: "platform-slot-overlays",
    schemaVersion: 1,
    filename: path.resolve(process.env.PLATFORM_STORAGE_ROOT || "./storage/platform", "slot-overlays.sqlite"),
    initialize: async (db) => {
      await db.exec(`CREATE TABLE IF NOT EXISTS platform_slot_overlays (
        organization_id TEXT NOT NULL, slot_id TEXT NOT NULL, revision INTEGER NOT NULL,
        overlay_json TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, slot_id));
        CREATE TABLE IF NOT EXISTS platform_slot_overlay_revisions (
        organization_id TEXT NOT NULL, slot_id TEXT NOT NULL, revision INTEGER NOT NULL,
        overlay_json TEXT NOT NULL, action TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, slot_id, revision));`);
    }
  });
}
export async function closeSlotOverlayStore() { const open = store; store = undefined; await open?.close(); }

const EMPTY: SlotOverlayPatch = { added: [], changes: {} };
function parse(json: unknown): SlotOverlayPatch {
  try { const value = JSON.parse(String(json || "{}")); return { added: Array.isArray(value.added) ? value.added : [], changes: value.changes && typeof value.changes === "object" ? value.changes : {} }; }
  catch { return { ...EMPTY }; }
}
function fromRow(row: Record<string, unknown>): StoredSlotOverlay {
  return { slot: String(row.slot_id), revision: Number(row.revision), ...parse(row.overlay_json), updated_by: String(row.updated_by), updated_at: String(row.updated_at) };
}

export async function readSlotOverlay(orgId: string, slotId: string): Promise<StoredSlotOverlay | null> {
  const row = await database().prepare("SELECT * FROM platform_slot_overlays WHERE organization_id=? AND slot_id=?").get(orgId, slotId);
  return row ? fromRow(row) : null;
}

/** Every overlay of an organization, by slot id (small: a page reads them all at once). */
export async function readSlotOverlays(orgId: string): Promise<Record<string, StoredSlotOverlay>> {
  const rows = await database().prepare("SELECT * FROM platform_slot_overlays WHERE organization_id=? ORDER BY slot_id").all(orgId);
  return Object.fromEntries(rows.map((row) => [String(row.slot_id), fromRow(row)]));
}

export async function slotOverlayRevisions(orgId: string, slotId: string, limit = 50) {
  const rows = await database().prepare("SELECT * FROM platform_slot_overlay_revisions WHERE organization_id=? AND slot_id=? ORDER BY revision DESC LIMIT ?")
    .all(orgId, slotId, Math.max(1, Math.min(200, limit)));
  return rows.map((row) => ({ ...fromRow(row), action: String(row.action) }));
}

export class SlotOverlayConflict extends Error {
  constructor(readonly current: StoredSlotOverlay | null) { super("The slot was changed by someone else; load it again."); }
}

/**
 * Writes an already validated overlay (`validateSlotOverlay`) when `expectedRevision` is the current one (0 for none),
 * and records the revision. Throws `SlotOverlayConflict` on a lost update. `overlay: null` resets the slot.
 */
export async function writeSlotOverlay(input: { orgId: string; slotId: string; overlay: SlotOverlayPatch | null; expectedRevision: number; userId: string }) {
  const db = database();
  return db.transaction(async (tx) => {
    const row = await tx.prepare("SELECT * FROM platform_slot_overlays WHERE organization_id=? AND slot_id=?").get(input.orgId, input.slotId);
    const current = row ? fromRow(row) : null;
    if ((current?.revision || 0) !== input.expectedRevision) throw new SlotOverlayConflict(current);
    const revision = (current?.revision || 0) + 1;
    const overlay = input.overlay || EMPTY;
    const json = JSON.stringify({ added: overlay.added, changes: overlay.changes });
    const now = new Date().toISOString();
    await tx.prepare(`INSERT INTO platform_slot_overlays (organization_id, slot_id, revision, overlay_json, updated_by, updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT (organization_id, slot_id) DO UPDATE SET revision=excluded.revision, overlay_json=excluded.overlay_json, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
      .run(input.orgId, input.slotId, revision, json, input.userId, now);
    await tx.prepare("INSERT INTO platform_slot_overlay_revisions (organization_id, slot_id, revision, overlay_json, action, updated_by, updated_at) VALUES (?,?,?,?,?,?,?)")
      .run(input.orgId, input.slotId, revision, json, input.overlay ? "save" : "reset", input.userId, now);
    return { slot: input.slotId, revision, ...overlay, updated_by: input.userId, updated_at: now } satisfies StoredSlotOverlay;
  }, `slot-overlay:${input.orgId}:${input.slotId}`);
}
