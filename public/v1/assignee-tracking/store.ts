/**
 * Assignee location tracking storage (docs/architecture/assignee-tracking.md).
 *
 * A time series: one row per fix, keyed by organization, person, device and the fix's own time, so a batch sent
 * twice changes nothing. Status rows record each device's permission report when it changes. Points older than the
 * organization's retention are deleted by `purgeExpiredPoints` (platform worker task `assignee-tracking-retention`).
 */
import path from "node:path";
import { env } from "../src/config/env.js";
import { openSqlStore, type SqlStore } from "../platform/sql_store.js";
import type { PermissionReport, Point } from "./core.js";

let store: SqlStore | undefined;
let storePath = "";
function filename() { return path.resolve(process.cwd(), env.platformStorageRoot, "assignee-tracking.sqlite"); }

export function trackingStore() {
  const next = filename();
  if (store && storePath === next) return store;
  void store?.close();
  storePath = next;
  // Bump schemaVersion when a column or table is added: PostgreSQL re-runs initialize only when it rises.
  store = openSqlStore({ id: "assignee-tracking", schemaVersion: 1, filename: next, initialize: async (db) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS assignee_location_points (
        organization_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        recorded_ms BIGINT NOT NULL,
        shift_id TEXT NOT NULL,
        lat DOUBLE PRECISION NOT NULL,
        lng DOUBLE PRECISION NOT NULL,
        accuracy_m REAL NOT NULL,
        altitude_m REAL,
        speed_mps REAL,
        heading REAL,
        source TEXT NOT NULL DEFAULT '',
        moving INTEGER,
        battery REAL,
        charging INTEGER,
        mock INTEGER NOT NULL DEFAULT 0,
        received_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, user_id, device_id, recorded_ms)
      );
      CREATE INDEX IF NOT EXISTS assignee_location_points_time ON assignee_location_points (organization_id, recorded_ms);
      CREATE INDEX IF NOT EXISTS assignee_location_points_shift ON assignee_location_points (organization_id, shift_id);

      CREATE TABLE IF NOT EXISTS assignee_tracking_status (
        organization_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        reported_ms BIGINT NOT NULL,
        platform TEXT NOT NULL DEFAULT '',
        app_version TEXT NOT NULL DEFAULT '',
        os_version TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL,
        permission_json TEXT NOT NULL DEFAULT '{}',
        received_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, user_id, device_id, reported_ms)
      );
      CREATE INDEX IF NOT EXISTS assignee_tracking_status_user ON assignee_tracking_status (organization_id, user_id, reported_ms);

      CREATE TABLE IF NOT EXISTS assignee_tracking_settings (
        organization_id TEXT PRIMARY KEY,
        settings_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS assignee_tracking_snaps (
        organization_id TEXT NOT NULL,
        segment_key TEXT NOT NULL,
        provider TEXT NOT NULL,
        path_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, segment_key)
      );
    `);
  } });
  return store;
}

export async function closeTrackingStore() { const current = store; store = undefined; storePath = ""; await current?.close(); }

export type StoredPoint = Point & { device_id: string; shift_id: string; battery?: number | null; charging?: boolean | null; alt?: number | null; hdg?: number | null };

const CHUNK = 100;
/** Inserts the points; one already stored (same person, device and time) is left alone. Answers how many were new. */
export async function insertPoints(orgId: string, userId: string, points: StoredPoint[], receivedAt: string) {
  const db = trackingStore();
  let inserted = 0;
  await db.transaction(async (tx) => {
    for (let start = 0; start < points.length; start += CHUNK) {
      const chunk = points.slice(start, start + CHUNK);
      const values: Array<string | number | null> = [];
      for (const p of chunk) {
        values.push(orgId, userId, p.device_id, p.t, p.shift_id, p.lat, p.lng, p.acc, p.alt ?? null, p.spd ?? null, p.hdg ?? null,
          p.src || "", p.moving == null ? null : p.moving ? 1 : 0, p.battery ?? null, p.charging == null ? null : p.charging ? 1 : 0, p.mock ? 1 : 0, receivedAt);
      }
      const placeholders = chunk.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").join(",");
      const result = await tx.prepare(`INSERT INTO assignee_location_points
        (organization_id,user_id,device_id,recorded_ms,shift_id,lat,lng,accuracy_m,altitude_m,speed_mps,heading,source,moving,battery,charging,mock,received_at)
        VALUES ${placeholders} ON CONFLICT DO NOTHING`).run(...values);
      inserted += Number(result.changes || 0);
    }
  });
  return inserted;
}

const num = (value: unknown) => value === null || value === undefined ? null : Number(value);
export async function readPoints(orgId: string, userIds: string[], fromMs: number, toMs: number) {
  if (!userIds.length) return new Map<string, StoredPoint[]>();
  const rows = await trackingStore().prepare(`SELECT * FROM assignee_location_points
    WHERE organization_id=? AND recorded_ms>=? AND recorded_ms<=? AND user_id IN (${userIds.map(() => "?").join(",")})
    ORDER BY user_id, recorded_ms`).all(orgId, fromMs, toMs, ...userIds);
  const out = new Map<string, StoredPoint[]>();
  for (const row of rows) {
    const list = out.get(String(row.user_id)) || [];
    list.push({
      t: Number(row.recorded_ms), lat: Number(row.lat), lng: Number(row.lng), acc: Number(row.accuracy_m),
      spd: num(row.speed_mps), alt: num(row.altitude_m), hdg: num(row.heading), src: String(row.source || ""),
      moving: row.moving === null || row.moving === undefined ? null : Number(row.moving) === 1,
      battery: num(row.battery), charging: row.charging === null || row.charging === undefined ? null : Number(row.charging) === 1,
      mock: Number(row.mock) === 1, device_id: String(row.device_id), shift_id: String(row.shift_id)
    });
    out.set(String(row.user_id), list);
  }
  return out;
}

export type StatusRow = { user_id: string; device_id: string; reported_ms: number; platform: string; app_version: string; os_version: string; state: string; permission: PermissionReport };

/** Records a device's report when it differs from that device's last one; answers whether it was new. */
export async function recordStatus(orgId: string, row: StatusRow, receivedAt: string) {
  const db = trackingStore();
  const last = await db.prepare(`SELECT state, permission_json, platform, app_version FROM assignee_tracking_status
    WHERE organization_id=? AND user_id=? AND device_id=? ORDER BY reported_ms DESC LIMIT 1`).get(orgId, row.user_id, row.device_id);
  const permissionJson = JSON.stringify(row.permission);
  if (last && String(last.state) === row.state && String(last.permission_json) === permissionJson
    && String(last.platform) === row.platform && String(last.app_version) === row.app_version) return false;
  await db.prepare(`INSERT INTO assignee_tracking_status
    (organization_id,user_id,device_id,reported_ms,platform,app_version,os_version,state,permission_json,received_at)
    VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
    .run(orgId, row.user_id, row.device_id, row.reported_ms, row.platform, row.app_version, row.os_version, row.state, permissionJson, receivedAt);
  return true;
}

/** Each person's reports up to `toMs`, oldest first, including the last one before `fromMs` (the state the day began in). */
export async function readStatuses(orgId: string, userIds: string[], fromMs: number, toMs: number) {
  const out = new Map<string, StatusRow[]>();
  if (!userIds.length) return out;
  const rows = await trackingStore().prepare(`SELECT * FROM assignee_tracking_status
    WHERE organization_id=? AND reported_ms<=? AND user_id IN (${userIds.map(() => "?").join(",")})
    ORDER BY user_id, reported_ms`).all(orgId, toMs, ...userIds);
  for (const row of rows) {
    const list = out.get(String(row.user_id)) || [];
    let permission: PermissionReport = {};
    try { permission = JSON.parse(String(row.permission_json || "{}")); } catch { permission = {}; }
    list.push({ user_id: String(row.user_id), device_id: String(row.device_id), reported_ms: Number(row.reported_ms), platform: String(row.platform || ""),
      app_version: String(row.app_version || ""), os_version: String(row.os_version || ""), state: String(row.state), permission });
    out.set(String(row.user_id), list);
  }
  // Keep the day's reports and the last report before it, per device.
  for (const [userId, list] of out) {
    const before = new Map<string, StatusRow>();
    const during: StatusRow[] = [];
    for (const row of list) (row.reported_ms < fromMs ? before.set(row.device_id, row) : during.push(row));
    out.set(userId, [...before.values(), ...during].sort((a, b) => a.reported_ms - b.reported_ms));
  }
  return out;
}

export async function readSettingsRow(orgId: string) {
  const row = await trackingStore().prepare("SELECT settings_json FROM assignee_tracking_settings WHERE organization_id=?").get(orgId);
  try { return row ? JSON.parse(String(row.settings_json || "{}")) as Record<string, unknown> : {}; } catch { return {}; }
}
export async function writeSettingsRow(orgId: string, settings: Record<string, unknown>, at: string) {
  await trackingStore().prepare(`INSERT INTO assignee_tracking_settings (organization_id, settings_json, updated_at) VALUES (?,?,?)
    ON CONFLICT (organization_id) DO UPDATE SET settings_json=excluded.settings_json, updated_at=excluded.updated_at`).run(orgId, JSON.stringify(settings), at);
}

export async function readSnap(orgId: string, key: string) {
  const row = await trackingStore().prepare("SELECT provider, path_json FROM assignee_tracking_snaps WHERE organization_id=? AND segment_key=?").get(orgId, key);
  if (!row) return null;
  try { return { provider: String(row.provider), path: JSON.parse(String(row.path_json)) as Array<[number, number, number]> }; } catch { return null; }
}
export async function writeSnap(orgId: string, key: string, provider: string, pathValue: unknown, at: string) {
  await trackingStore().prepare(`INSERT INTO assignee_tracking_snaps (organization_id, segment_key, provider, path_json, created_at) VALUES (?,?,?,?,?)
    ON CONFLICT (organization_id, segment_key) DO NOTHING`).run(orgId, key, provider, JSON.stringify(pathValue), at);
}

/** Deletes points and status reports older than the cut-off. Answers how many points went. */
export async function purgeBefore(orgId: string, cutoffMs: number) {
  const db = trackingStore();
  const points = await db.prepare("DELETE FROM assignee_location_points WHERE organization_id=? AND recorded_ms<?").run(orgId, cutoffMs);
  // Keep each device's newest report even when old: it is still that phone's current state.
  await db.prepare(`DELETE FROM assignee_tracking_status WHERE organization_id=? AND reported_ms<? AND reported_ms < (
    SELECT MAX(s2.reported_ms) FROM assignee_tracking_status s2 WHERE s2.organization_id=assignee_tracking_status.organization_id
      AND s2.user_id=assignee_tracking_status.user_id AND s2.device_id=assignee_tracking_status.device_id)`).run(orgId, cutoffMs);
  await db.prepare("DELETE FROM assignee_tracking_snaps WHERE organization_id=? AND created_at<?").run(orgId, new Date(cutoffMs).toISOString());
  return Number(points.changes || 0);
}

export async function organizationsWithPoints() {
  return (await trackingStore().prepare("SELECT DISTINCT organization_id FROM assignee_location_points").all()).map((row) => String(row.organization_id));
}

export async function storageUsage(orgId: string) {
  const row = await trackingStore().prepare("SELECT COUNT(*) AS items FROM assignee_location_points WHERE organization_id=?").get(orgId);
  const items = Number(row?.items || 0);
  // A stored fix is about 120 bytes with its key and indexes.
  return { items, bytes: items * 120 };
}
