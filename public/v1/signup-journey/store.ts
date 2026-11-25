import path from "node:path";
import { randomUUID } from "node:crypto";
import { env } from "../src/config/env.js";
import { openSqlStore, type SqlStore } from "../platform/sql_store.js";

/**
 * The signup journey record (docs/architecture/signup-journey.md): one row per organization holding the incoming
 * dataset, the signup's own variables and the snapshot taken when signup closed, and an append-only event list (the
 * organization made, signup started, each variable set, each app flag change, signup closed). It belongs to the
 * organization, not to any preset or configuration, so what happened stays readable after those are gone. Raise
 * schemaVersion with every table or column change, or Postgres hosts never run it.
 */

let database: SqlStore | undefined;
export function journeyStore() {
  return database ??= openSqlStore({ id: "signup-journeys", filename: path.resolve(env.platformStorageRoot, "signup-journeys.sqlite"), schemaVersion: 1, initialize: async (db) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS signup_journeys (
        organization_id TEXT NOT NULL PRIMARY KEY,
        origin TEXT NOT NULL DEFAULT '',
        incoming_json TEXT NOT NULL DEFAULT '{}',
        signup_json TEXT NOT NULL DEFAULT '{}',
        start_state_json TEXT NOT NULL DEFAULT '{}',
        close_state_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        signup_started_at TEXT NOT NULL DEFAULT '',
        signup_closed_at TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS signup_journey_events (
        organization_id TEXT NOT NULL, id TEXT NOT NULL, at TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0,
        layer TEXT NOT NULL, type TEXT NOT NULL, key TEXT NOT NULL DEFAULT '',
        value_json TEXT NOT NULL DEFAULT 'null', previous_json TEXT NOT NULL DEFAULT 'null', source_json TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (organization_id, id)
      );
      CREATE INDEX IF NOT EXISTS signup_journey_events_org ON signup_journey_events(organization_id, at, seq);
    `);
  } });
}
export async function closeJourneyStore() { const old = database; database = undefined; await old?.close(); }

export type JourneyLayer = "organization" | "incoming" | "signup" | "configuration";
export type JourneyEventType = "organization.created" | "signup.started" | "variable.set" | "flag.changed" | "signup.closed";
export type JourneyRow = {
  organization_id: string; origin: string; incoming: Record<string, unknown>; signup: Record<string, unknown>;
  start_state: Record<string, unknown>; close_state: Record<string, unknown>;
  created_at: string; signup_started_at: string; signup_closed_at: string; updated_at: string;
};
export type JourneyEvent = { id: string; at: string; layer: JourneyLayer; type: JourneyEventType; key: string; value: unknown; previous: unknown; source: Record<string, unknown> };

const now = () => new Date().toISOString();
const parse = (value: unknown, fallback: unknown = {}) => { try { return JSON.parse(String(value ?? "")); } catch { return fallback; } };
const object = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const json = (value: unknown) => JSON.stringify(value === undefined ? null : value);

function fromRow(row: Record<string, unknown>): JourneyRow {
  return {
    organization_id: String(row.organization_id), origin: String(row.origin || ""),
    incoming: object(parse(row.incoming_json)), signup: object(parse(row.signup_json)),
    start_state: object(parse(row.start_state_json)), close_state: object(parse(row.close_state_json)),
    created_at: String(row.created_at || ""), signup_started_at: String(row.signup_started_at || ""),
    signup_closed_at: String(row.signup_closed_at || ""), updated_at: String(row.updated_at || "")
  };
}

export async function readJourneyRow(orgId: string) {
  const row = await journeyStore().prepare("SELECT * FROM signup_journeys WHERE organization_id=?").get(orgId);
  return row ? fromRow(row) : null;
}

/** Changes the organization's row (made if missing) and appends events, in one transaction. */
export async function writeJourney(orgId: string, change: (current: JourneyRow) => Partial<Omit<JourneyRow, "organization_id" | "created_at">> | null, events: Array<Omit<JourneyEvent, "id" | "at">> | ((current: JourneyRow) => Array<Omit<JourneyEvent, "id" | "at">>) = []) {
  const db = journeyStore();
  return db.transaction(async (tx) => {
    const at = now();
    const existing = await tx.prepare("SELECT * FROM signup_journeys WHERE organization_id=?").get(orgId);
    const current = existing ? fromRow(existing) : { organization_id: orgId, origin: "", incoming: {}, signup: {}, start_state: {}, close_state: {}, created_at: at, signup_started_at: "", signup_closed_at: "", updated_at: at };
    const patch = change(current);
    const next: JourneyRow = { ...current, ...(patch || {}), updated_at: at };
    if (!existing) {
      await tx.prepare(`INSERT INTO signup_journeys(organization_id,origin,incoming_json,signup_json,start_state_json,close_state_json,created_at,signup_started_at,signup_closed_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)`)
        .run(orgId, next.origin, json(next.incoming), json(next.signup), json(next.start_state), json(next.close_state), next.created_at, next.signup_started_at, next.signup_closed_at, at);
    } else if (patch) {
      await tx.prepare(`UPDATE signup_journeys SET origin=?,incoming_json=?,signup_json=?,start_state_json=?,close_state_json=?,signup_started_at=?,signup_closed_at=?,updated_at=? WHERE organization_id=?`)
        .run(next.origin, json(next.incoming), json(next.signup), json(next.start_state), json(next.close_state), next.signup_started_at, next.signup_closed_at, at, orgId);
    }
    const list = typeof events === "function" ? events(current) : events;
    let seq = 0;
    for (const event of list) {
      await tx.prepare(`INSERT INTO signup_journey_events(organization_id,id,at,seq,layer,type,key,value_json,previous_json,source_json) VALUES(?,?,?,?,?,?,?,?,?,?)`)
        .run(orgId, `sje_${randomUUID().replace(/-/g, "")}`, at, seq++, event.layer, event.type, event.key || "", json(event.value), json(event.previous), json(event.source || {}));
    }
    return next;
  }, `signup-journey:${orgId}`);
}

export async function listJourneyEvents(orgId: string, limit = 5000): Promise<JourneyEvent[]> {
  const rows = await journeyStore().prepare(`SELECT * FROM signup_journey_events WHERE organization_id=? ORDER BY at, seq LIMIT ${Math.max(1, Math.min(20000, Math.floor(limit)))}`).all(orgId);
  return rows.map((row) => ({
    id: String(row.id), at: String(row.at), layer: String(row.layer) as JourneyLayer, type: String(row.type) as JourneyEventType, key: String(row.key || ""),
    value: parse(row.value_json, null), previous: parse(row.previous_json, null), source: object(parse(row.source_json))
  }));
}
