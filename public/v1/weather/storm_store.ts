/**
 * Where storms are kept (docs/architecture/weather.md, "Stored data"). Public NOAA data, the same for every
 * organization. What storms mean to a company (doors, customers) is worked out when it is read; the one table that names
 * a company, `weather_storm_alerts`, says which storms it was told about.
 */
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { ensureSqlColumn, openSqlStore, type SqlStore } from "../platform/sql_store.js";
import { env } from "../src/config/env.js";
import { type Bbox, type HailTile, tileOf } from "./grid.js";

let store: SqlStore | undefined, storePath = "";
const filename = () => path.resolve(process.cwd(), env.platformStorageRoot, "weather.sqlite");

export function weatherStore() {
  const next = filename();
  if (store && storePath === next) return store;
  void store?.close();
  storePath = next;
  // Bump schemaVersion when a column or table is added: PostgreSQL re-runs initialize only when it rises.
  store = openSqlStore({ id: "weather", schemaVersion: 2, filename: next, initialize: async (db) => {
    const bytes = db.isPostgres ? "BYTEA" : "BLOB";
    await db.exec(`
      CREATE TABLE IF NOT EXISTS weather_days (
        day TEXT PRIMARY KEY,
        hail_state TEXT NOT NULL DEFAULT '',
        hail_at TEXT NOT NULL DEFAULT '',
        hail_source TEXT NOT NULL DEFAULT '',
        max_in DOUBLE PRECISION NOT NULL DEFAULT 0,
        tile_count INTEGER NOT NULL DEFAULT 0,
        version INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        reports_at TEXT NOT NULL DEFAULT '',
        reports_final INTEGER NOT NULL DEFAULT 0,
        warnings_at TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS weather_hail_tiles (
        day TEXT NOT NULL,
        lat INTEGER NOT NULL,
        lng INTEGER NOT NULL,
        max_in DOUBLE PRECISION NOT NULL,
        coarse ${bytes} NOT NULL,
        cells ${bytes} NOT NULL,
        PRIMARY KEY (day, lat, lng)
      );
      CREATE INDEX IF NOT EXISTS weather_hail_tiles_place ON weather_hail_tiles (lat, lng, day);
      CREATE TABLE IF NOT EXISTS weather_storm_reports (
        id TEXT PRIMARY KEY,
        day TEXT NOT NULL,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        magnitude DOUBLE PRECISION,
        lat DOUBLE PRECISION NOT NULL,
        lng DOUBLE PRECISION NOT NULL,
        place TEXT NOT NULL DEFAULT '',
        reporter TEXT NOT NULL DEFAULT '',
        remark TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS weather_storm_reports_day ON weather_storm_reports (day);
      CREATE INDEX IF NOT EXISTS weather_storm_reports_place ON weather_storm_reports (lat, lng);
      CREATE TABLE IF NOT EXISTS weather_warnings (
        id TEXT PRIMARY KEY,
        day TEXT NOT NULL,
        kind TEXT NOT NULL,
        issued_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        hail_in DOUBLE PRECISION,
        wind_mph DOUBLE PRECISION,
        south DOUBLE PRECISION NOT NULL,
        west DOUBLE PRECISION NOT NULL,
        north DOUBLE PRECISION NOT NULL,
        east DOUBLE PRECISION NOT NULL,
        polygons_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS weather_warnings_day ON weather_warnings (day);
      CREATE TABLE IF NOT EXISTS weather_forecasts (
        place TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        data_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS weather_storm_alerts (
        organization_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        day TEXT NOT NULL,
        peak_in DOUBLE PRECISION NOT NULL,
        times INTEGER NOT NULL DEFAULT 1,
        at TEXT NOT NULL,
        PRIMARY KEY (day, organization_id, branch_id)
      );
    `);
    // The version of a day's hail that companies were last told about (alerts.ts).
    await ensureSqlColumn(db, "weather_days", "told_version", "INTEGER NOT NULL DEFAULT 0");
  } });
  return store;
}

export const REPORT_KINDS = ["hail", "wind", "tornado"] as const;
export type ReportKind = typeof REPORT_KINDS[number];
/** Somebody on the ground said so: a trained spotter, the police, the public. Hail in inches, wind in mph. */
export type StormReport = { id: string; day: string; at: string; kind: ReportKind; magnitude: number | null; lat: number; lng: number; place: string; reporter: string; remark: string };
export type StormWarning = { id: string; day: string; kind: "severe" | "tornado"; issued_at: string; expires_at: string; hail_in: number | null; wind_mph: number | null; polygons: { lat: number; lng: number }[][] };
/** `final`: the finished day. `live`: a day still going, read again until it ends. `missing`: NOAA has no picture of it. */
export type HailState = "" | "final" | "live" | "missing";
export type StormDay = { day: string; hail_state: HailState; hail_at: string; max_in: number; version: number; reports_at: string; reports_final: boolean; warnings_at: string; attempts: number; told_version: number };

const text = (value: unknown) => String(value ?? "");
const number = (value: unknown) => value === null || value === undefined ? null : Number(value);
const unpack = (value: unknown) => new Uint8Array(gunzipSync(Buffer.from(value as Uint8Array)));

function dayFrom(row: Record<string, unknown>): StormDay {
  return { day: text(row.day), hail_state: text(row.hail_state) as HailState, hail_at: text(row.hail_at), max_in: Number(row.max_in), version: Number(row.version), reports_at: text(row.reports_at), reports_final: Number(row.reports_final) === 1, warnings_at: text(row.warnings_at), attempts: Number(row.attempts), told_version: Number(row.told_version) };
}

export async function listStormDays(from: string, until: string) {
  return (await weatherStore().prepare("SELECT * FROM weather_days WHERE day>=? AND day<=? ORDER BY day DESC").all(from, until)).map(dayFrom);
}

/** Replaces one day's hail. The version rises only when it changed, so a page can keep what it already drew. */
export async function saveHailDay(input: { day: string; state: HailState; source: string; tiles: HailTile[]; at: string }) {
  await weatherStore().transaction(async (db) => {
    const packed = new Map(input.tiles.map((tile) => [`${tile.lat},${tile.lng}`, { tile, cells: gzipSync(tile.cells) }]));
    const before = await db.prepare("SELECT lat, lng, cells FROM weather_hail_tiles WHERE day=?").all(input.day);
    const same = before.length === packed.size && before.every((row) => {
      const now = packed.get(`${Number(row.lat)},${Number(row.lng)}`);
      return now && Buffer.from(unpack(row.cells)).equals(Buffer.from(now.tile.cells));
    });
    if (!same) {
      await db.prepare("DELETE FROM weather_hail_tiles WHERE day=?").run(input.day);
      for (const { tile, cells } of packed.values()) {
        await db.prepare("INSERT INTO weather_hail_tiles (day, lat, lng, max_in, coarse, cells) VALUES (?,?,?,?,?,?)").run(input.day, tile.lat, tile.lng, tile.max_in, Buffer.from(tile.coarse), cells);
      }
    }
    const max = input.tiles.reduce((most, tile) => Math.max(most, tile.max_in), 0);
    await db.prepare(`INSERT INTO weather_days (day, hail_state, hail_at, hail_source, max_in, tile_count, version, attempts) VALUES (?,?,?,?,?,?,1,0)
      ON CONFLICT(day) DO UPDATE SET hail_state=excluded.hail_state, hail_at=excluded.hail_at, hail_source=excluded.hail_source, max_in=excluded.max_in, tile_count=excluded.tile_count, version=weather_days.version+${same ? 0 : 1}, attempts=0`)
      .run(input.day, input.state, input.at, input.source.slice(0, 400), max, input.tiles.length);
  }, `@day:${input.day}`);
}

/** A day that could not be read: tried again later, less and less often. */
export async function noteHailFailure(day: string, at: string) {
  await weatherStore().prepare("INSERT INTO weather_days (day, hail_at, attempts) VALUES (?,?,1) ON CONFLICT(day) DO UPDATE SET hail_at=excluded.hail_at, attempts=weather_days.attempts+1").run(day, at);
}

export async function saveStormReports(input: { days: string[]; reports: StormReport[]; at: string; final: boolean }) {
  await weatherStore().transaction(async (db) => {
    for (const day of input.days) {
      await db.prepare("DELETE FROM weather_storm_reports WHERE day=?").run(day);
      await db.prepare("INSERT INTO weather_days (day, reports_at, reports_final) VALUES (?,?,?) ON CONFLICT(day) DO UPDATE SET reports_at=excluded.reports_at, reports_final=excluded.reports_final").run(day, input.at, input.final ? 1 : 0);
    }
    for (let start = 0; start < input.reports.length; start += 80) {
      const rows = input.reports.slice(start, start + 80);
      await db.prepare(`INSERT INTO weather_storm_reports (id, day, at, kind, magnitude, lat, lng, place, reporter, remark) VALUES ${rows.map(() => "(?,?,?,?,?,?,?,?,?,?)").join(",")} ON CONFLICT(id) DO NOTHING`)
        .run(...rows.flatMap((row) => [row.id, row.day, row.at, row.kind, row.magnitude, row.lat, row.lng, row.place, row.reporter, row.remark]));
    }
  }, "@reports");
}

export async function saveStormWarnings(day: string, warnings: StormWarning[], at: string) {
  await weatherStore().transaction(async (db) => {
    await db.prepare("DELETE FROM weather_warnings WHERE day=?").run(day);
    for (const row of warnings) {
      const points = row.polygons.flat();
      if (!points.length) continue;
      await db.prepare("INSERT INTO weather_warnings (id, day, kind, issued_at, expires_at, hail_in, wind_mph, south, west, north, east, polygons_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING")
        .run(row.id, day, row.kind, row.issued_at, row.expires_at, row.hail_in, row.wind_mph, Math.min(...points.map((p) => p.lat)), Math.min(...points.map((p) => p.lng)), Math.max(...points.map((p) => p.lat)), Math.max(...points.map((p) => p.lng)), JSON.stringify(row.polygons));
    }
    await db.prepare("INSERT INTO weather_days (day, warnings_at) VALUES (?,?) ON CONFLICT(day) DO UPDATE SET warnings_at=excluded.warnings_at").run(day, at);
  }, "@warnings");
}

export type StoredTile = { day: string; lat: number; lng: number; max_in: number };
const tileRange = (box: Bbox) => [Math.floor(box.south), Math.ceil(box.north) - 1, Math.floor(box.west), Math.ceil(box.east) - 1] as const;

/** Which tiles have hail in an area, without their cells. */
export async function listHailTiles(box: Bbox, from: string, until: string, minIn: number): Promise<StoredTile[]> {
  const rows = await weatherStore().prepare("SELECT day, lat, lng, max_in FROM weather_hail_tiles WHERE lat>=? AND lat<=? AND lng>=? AND lng<=? AND day>=? AND day<=? AND max_in>=? ORDER BY day DESC").all(...tileRange(box), from, until, minIn);
  return rows.map((row) => ({ day: text(row.day), lat: Number(row.lat), lng: Number(row.lng), max_in: Number(row.max_in) }));
}

/** Tiles with their cells. `coarse` reads the 10 x 10 summary instead: enough for a view of a whole state. */
export async function readHailTiles(box: Bbox, from: string, until: string, minIn: number, coarse = false): Promise<(StoredTile & { cells: Uint8Array })[]> {
  const rows = await weatherStore().prepare(`SELECT day, lat, lng, max_in, ${coarse ? "coarse" : "cells"} AS picture FROM weather_hail_tiles WHERE lat>=? AND lat<=? AND lng>=? AND lng<=? AND day>=? AND day<=? AND max_in>=? ORDER BY day DESC`).all(...tileRange(box), from, until, minIn);
  return rows.map((row) => ({ day: text(row.day), lat: Number(row.lat), lng: Number(row.lng), max_in: Number(row.max_in), cells: coarse ? new Uint8Array(row.picture as Uint8Array) : unpack(row.picture) }));
}

/** Every storm's tile over one place, newest first. */
export async function readTileHistory(place: { lat: number; lng: number }, from: string, until: string, minIn: number) {
  const { lat, lng } = tileOf(place);
  return await readHailTiles({ south: lat, north: lat + 1, west: lng, east: lng + 1 }, from, until, minIn);
}

export async function listStormReports(box: Bbox, from: string, until: string, kinds: readonly ReportKind[] = REPORT_KINDS, limit = 5000): Promise<StormReport[]> {
  if (!kinds.length) return [];
  const rows = await weatherStore().prepare(`SELECT * FROM weather_storm_reports WHERE lat>=? AND lat<=? AND lng>=? AND lng<=? AND day>=? AND day<=? AND kind IN (${kinds.map(() => "?").join(",")}) ORDER BY at DESC LIMIT ?`).all(box.south, box.north, box.west, box.east, from, until, ...kinds, limit);
  return rows.map((row) => ({ id: text(row.id), day: text(row.day), at: text(row.at), kind: text(row.kind) as ReportKind, magnitude: number(row.magnitude), lat: Number(row.lat), lng: Number(row.lng), place: text(row.place), reporter: text(row.reporter), remark: text(row.remark) }));
}

export async function listStormWarnings(box: Bbox, day: string): Promise<StormWarning[]> {
  const rows = await weatherStore().prepare("SELECT * FROM weather_warnings WHERE day=? AND south<=? AND north>=? AND west<=? AND east>=? ORDER BY issued_at").all(day, box.north, box.south, box.east, box.west);
  return rows.map((row) => ({ id: text(row.id), day: text(row.day), kind: text(row.kind) as StormWarning["kind"], issued_at: text(row.issued_at), expires_at: text(row.expires_at), hail_in: number(row.hail_in), wind_mph: number(row.wind_mph), polygons: JSON.parse(text(row.polygons_json)) }));
}

export type StormAlert = { organization_id: string; branch_id: string; peak_in: number; times: number };
/** Who was told about a day's storm, and at what size. */
export async function listStormAlerts(day: string): Promise<StormAlert[]> {
  return (await weatherStore().prepare("SELECT organization_id, branch_id, peak_in, times FROM weather_storm_alerts WHERE day=?").all(day))
    .map((row) => ({ organization_id: text(row.organization_id), branch_id: text(row.branch_id), peak_in: Number(row.peak_in), times: Number(row.times) }));
}
export async function saveStormAlert(day: string, alert: StormAlert, at: string) {
  await weatherStore().prepare("INSERT INTO weather_storm_alerts (organization_id, branch_id, day, peak_in, times, at) VALUES (?,?,?,?,?,?) ON CONFLICT(day, organization_id, branch_id) DO UPDATE SET peak_in=excluded.peak_in, times=excluded.times, at=excluded.at")
    .run(alert.organization_id, alert.branch_id, day, alert.peak_in, alert.times, at);
}
export async function markDayTold(day: string, version: number) {
  await weatherStore().prepare("UPDATE weather_days SET told_version=? WHERE day=?").run(version, day);
}
