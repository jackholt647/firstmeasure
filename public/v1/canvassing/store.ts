/**
 * Canvassing storage (docs/architecture/canvassing.md): doors, knocks and territories.
 *
 * One door per address, ever; a knock is appended and never edited; the door carries its latest knock's outcome,
 * written in the same transaction. The map asks for one area at a time (`lat`/`lng` range on an index).
 */
import path from "node:path";
import { env } from "../src/config/env.js";
import { ensureSqlColumn, openSqlStore, type SqlStore } from "../platform/sql_store.js";

let store: SqlStore | undefined;
let storePath = "";
function filename() { return path.resolve(process.cwd(), env.platformStorageRoot, "canvassing.sqlite"); }

export function canvassingStore() {
  const next = filename();
  if (store && storePath === next) return store;
  void store?.close();
  storePath = next;
  // Bump schemaVersion when a column or table is added: PostgreSQL re-runs initialize only when it rises.
  store = openSqlStore({ id: "canvassing", schemaVersion: 2, filename: next, initialize: async (db) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS canvassing_doors (
        organization_id TEXT NOT NULL,
        id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        lat DOUBLE PRECISION NOT NULL,
        lng DOUBLE PRECISION NOT NULL,
        address TEXT NOT NULL DEFAULT '',
        address_key TEXT NOT NULL,
        place_id TEXT NOT NULL DEFAULT '',
        territory_id TEXT NOT NULL DEFAULT '',
        outcome_id TEXT NOT NULL DEFAULT '',
        outcome_at TEXT NOT NULL DEFAULT '',
        knock_count INTEGER NOT NULL DEFAULT 0,
        last_knock_user_id TEXT NOT NULL DEFAULT '',
        revisit_after TEXT NOT NULL DEFAULT '',
        do_not_knock INTEGER NOT NULL DEFAULT 0,
        contact_ids_json TEXT NOT NULL DEFAULT '[]',
        project_id TEXT NOT NULL DEFAULT '',
        department_ids_json TEXT NOT NULL DEFAULT '[]',
        notes TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived_at TEXT NOT NULL DEFAULT '',
        revision INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (organization_id, id)
      );
      CREATE INDEX IF NOT EXISTS canvassing_doors_area ON canvassing_doors (organization_id, branch_id, lat, lng);
      CREATE INDEX IF NOT EXISTS canvassing_doors_address ON canvassing_doors (organization_id, address_key);
      CREATE INDEX IF NOT EXISTS canvassing_doors_place ON canvassing_doors (organization_id, place_id);
      CREATE INDEX IF NOT EXISTS canvassing_doors_territory ON canvassing_doors (organization_id, territory_id);

      CREATE TABLE IF NOT EXISTS canvassing_knocks (
        organization_id TEXT NOT NULL,
        id TEXT NOT NULL,
        door_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        user_id TEXT NOT NULL DEFAULT '',
        at TEXT NOT NULL,
        outcome_id TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        contact_id TEXT NOT NULL DEFAULT '',
        event_id TEXT NOT NULL DEFAULT '',
        device_lat DOUBLE PRECISION,
        device_lng DOUBLE PRECISION,
        device_accuracy_m REAL,
        distance_m REAL,
        idempotency_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS canvassing_knocks_idempotency ON canvassing_knocks (organization_id, idempotency_key);
      CREATE INDEX IF NOT EXISTS canvassing_knocks_door ON canvassing_knocks (organization_id, door_id, at);
      CREATE INDEX IF NOT EXISTS canvassing_knocks_user ON canvassing_knocks (organization_id, user_id, at);
      CREATE INDEX IF NOT EXISTS canvassing_knocks_time ON canvassing_knocks (organization_id, at);

      CREATE TABLE IF NOT EXISTS canvassing_territories (
        organization_id TEXT NOT NULL,
        id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'turf',
        name TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT '',
        polygon_json TEXT NOT NULL DEFAULT '[]',
        min_lat DOUBLE PRECISION NOT NULL,
        min_lng DOUBLE PRECISION NOT NULL,
        max_lat DOUBLE PRECISION NOT NULL,
        max_lng DOUBLE PRECISION NOT NULL,
        assignee_refs_json TEXT NOT NULL DEFAULT '[]',
        starts_on TEXT NOT NULL DEFAULT '',
        ends_on TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        created_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (organization_id, id)
      );
      CREATE INDEX IF NOT EXISTS canvassing_territories_branch ON canvassing_territories (organization_id, branch_id, status);

      CREATE TABLE IF NOT EXISTS canvassing_imports (
        organization_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        imported_at TEXT NOT NULL,
        pins INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (organization_id, branch_id)
      );

      CREATE TABLE IF NOT EXISTS canvassing_lists (
        organization_id TEXT NOT NULL,
        id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        assignee_refs_json TEXT NOT NULL DEFAULT '[]',
        scheduled_on TEXT NOT NULL DEFAULT '',
        territory_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',
        source_json TEXT NOT NULL DEFAULT '{}',
        created_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (organization_id, id)
      );
      CREATE INDEX IF NOT EXISTS canvassing_lists_branch ON canvassing_lists (organization_id, branch_id, status);

      CREATE TABLE IF NOT EXISTS canvassing_list_entries (
        organization_id TEXT NOT NULL,
        list_id TEXT NOT NULL,
        door_id TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        project_id TEXT NOT NULL DEFAULT '',
        contact_id TEXT NOT NULL DEFAULT '',
        label TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL DEFAULT 'pending',
        knock_id TEXT NOT NULL DEFAULT '',
        outcome_id TEXT NOT NULL DEFAULT '',
        knocked_at TEXT NOT NULL DEFAULT '',
        knocked_by TEXT NOT NULL DEFAULT '',
        added_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, list_id, door_id)
      );
      CREATE INDEX IF NOT EXISTS canvassing_list_entries_door ON canvassing_list_entries (organization_id, door_id, state);
      CREATE INDEX IF NOT EXISTS canvassing_list_entries_project ON canvassing_list_entries (organization_id, project_id);
      CREATE INDEX IF NOT EXISTS canvassing_list_entries_contact ON canvassing_list_entries (organization_id, contact_id);
    `);
    // A knock names the door-knocking list it was made from, and the lead the door already was (empty: a cold knock).
    await ensureSqlColumn(db, "canvassing_knocks", "list_id", "TEXT NOT NULL DEFAULT ''");
    await ensureSqlColumn(db, "canvassing_knocks", "lead_project_id", "TEXT NOT NULL DEFAULT ''");
  } });
  return store;
}

export async function closeCanvassingStore() { const current = store; store = undefined; storePath = ""; await current?.close(); }

export type Row = Record<string, unknown>;
const text = (value: unknown) => String(value ?? "");
const list = (value: unknown): string[] => { try { const parsed = JSON.parse(text(value) || "[]"); return Array.isArray(parsed) ? parsed.map(String) : []; } catch { return []; } };
const num = (value: unknown) => value === null || value === undefined || value === "" ? null : Number(value);

export type Door = {
  id: string; organization_id: string; branch_id: string; lat: number; lng: number; address: string; address_key: string;
  place_id: string; territory_id: string; outcome_id: string; outcome_at: string; knock_count: number;
  last_knock_user_id: string; revisit_after: string; do_not_knock: boolean; contact_ids: string[]; project_id: string;
  department_ids: string[]; notes: string; created_by: string; created_at: string; updated_at: string; archived_at: string;
  revision: number;
};

export type Knock = {
  id: string; organization_id: string; door_id: string; branch_id: string; user_id: string; at: string; outcome_id: string;
  note: string; contact_id: string; event_id: string; device: { lat: number; lng: number; accuracy_m: number | null } | null;
  distance_m: number | null; idempotency_key: string; created_at: string;
  /** The door-knocking list the knock ticked off (empty when it was on none). */
  list_id: string;
  /** The lead the door already was when it was knocked; empty for a cold knock on a house that was no lead. */
  lead_project_id: string;
};

export type Territory = {
  id: string; organization_id: string; branch_id: string; kind: "turf" | "no_knock"; name: string; color: string;
  polygon: Array<[number, number]>; bbox: { min_lat: number; min_lng: number; max_lat: number; max_lng: number };
  assignee_refs: string[]; starts_on: string; ends_on: string; status: string; created_by: string; created_at: string;
  updated_at: string; revision: number;
};

export function doorFromRow(row: Row): Door {
  return {
    id: text(row.id), organization_id: text(row.organization_id), branch_id: text(row.branch_id), lat: Number(row.lat), lng: Number(row.lng),
    address: text(row.address), address_key: text(row.address_key), place_id: text(row.place_id), territory_id: text(row.territory_id),
    outcome_id: text(row.outcome_id), outcome_at: text(row.outcome_at), knock_count: Number(row.knock_count || 0),
    last_knock_user_id: text(row.last_knock_user_id), revisit_after: text(row.revisit_after), do_not_knock: Number(row.do_not_knock) === 1,
    contact_ids: list(row.contact_ids_json), project_id: text(row.project_id), department_ids: list(row.department_ids_json), notes: text(row.notes),
    created_by: text(row.created_by), created_at: text(row.created_at), updated_at: text(row.updated_at), archived_at: text(row.archived_at),
    revision: Number(row.revision || 1)
  };
}

export function knockFromRow(row: Row): Knock {
  const lat = num(row.device_lat), lng = num(row.device_lng);
  return {
    id: text(row.id), organization_id: text(row.organization_id), door_id: text(row.door_id), branch_id: text(row.branch_id), user_id: text(row.user_id),
    at: text(row.at), outcome_id: text(row.outcome_id), note: text(row.note), contact_id: text(row.contact_id), event_id: text(row.event_id),
    device: lat === null || lng === null ? null : { lat, lng, accuracy_m: num(row.device_accuracy_m) },
    distance_m: num(row.distance_m), idempotency_key: text(row.idempotency_key), created_at: text(row.created_at),
    list_id: text(row.list_id), lead_project_id: text(row.lead_project_id)
  };
}

export function territoryFromRow(row: Row): Territory {
  let polygon: Array<[number, number]> = [];
  try { polygon = JSON.parse(text(row.polygon_json) || "[]"); } catch { polygon = []; }
  return {
    id: text(row.id), organization_id: text(row.organization_id), branch_id: text(row.branch_id), kind: text(row.kind) === "no_knock" ? "no_knock" : "turf",
    name: text(row.name), color: text(row.color), polygon,
    bbox: { min_lat: Number(row.min_lat), min_lng: Number(row.min_lng), max_lat: Number(row.max_lat), max_lng: Number(row.max_lng) },
    assignee_refs: list(row.assignee_refs_json), starts_on: text(row.starts_on), ends_on: text(row.ends_on), status: text(row.status) || "active",
    created_by: text(row.created_by), created_at: text(row.created_at), updated_at: text(row.updated_at), revision: Number(row.revision || 1)
  };
}

const DOOR_COLUMNS = ["organization_id", "id", "branch_id", "lat", "lng", "address", "address_key", "place_id", "territory_id", "outcome_id", "outcome_at",
  "knock_count", "last_knock_user_id", "revisit_after", "do_not_knock", "contact_ids_json", "project_id", "department_ids_json", "notes", "created_by",
  "created_at", "updated_at", "archived_at", "revision"] as const;

function doorValues(door: Door) {
  return [door.organization_id, door.id, door.branch_id, door.lat, door.lng, door.address, door.address_key, door.place_id, door.territory_id,
    door.outcome_id, door.outcome_at, door.knock_count, door.last_knock_user_id, door.revisit_after, door.do_not_knock ? 1 : 0,
    JSON.stringify(door.contact_ids), door.project_id, JSON.stringify(door.department_ids), door.notes, door.created_by, door.created_at,
    door.updated_at, door.archived_at, door.revision];
}

export async function insertDoor(db: SqlStore, door: Door) {
  await db.prepare(`INSERT INTO canvassing_doors (${DOOR_COLUMNS.join(",")}) VALUES (${DOOR_COLUMNS.map(() => "?").join(",")})`).run(...doorValues(door));
}

/** Writes the whole door when its stored revision is still `expected`; answers whether it did. */
export async function updateDoor(db: SqlStore, door: Door, expected: number) {
  const columns = DOOR_COLUMNS.filter((column) => column !== "organization_id" && column !== "id");
  const values = doorValues(door).slice(2);
  const result = await db.prepare(`UPDATE canvassing_doors SET ${columns.map((column) => `${column}=?`).join(",")}
    WHERE organization_id=? AND id=? AND revision=?`).run(...values, door.organization_id, door.id, expected);
  return Number(result.changes || 0) > 0;
}

export async function readDoorRow(db: SqlStore, orgId: string, id: string) {
  const row = await db.prepare("SELECT * FROM canvassing_doors WHERE organization_id=? AND id=?").get(orgId, id);
  return row ? doorFromRow(row) : null;
}

/** The door at this place or address, in this branch (place id first). */
export async function findDoorRow(db: SqlStore, orgId: string, branchId: string, placeId: string, addressKey: string) {
  if (placeId) {
    const row = await db.prepare("SELECT * FROM canvassing_doors WHERE organization_id=? AND place_id=? AND branch_id=? ORDER BY created_at LIMIT 1").get(orgId, placeId, branchId);
    if (row) return doorFromRow(row);
  }
  const row = await db.prepare("SELECT * FROM canvassing_doors WHERE organization_id=? AND address_key=? AND branch_id=? ORDER BY created_at LIMIT 1").get(orgId, addressKey, branchId);
  return row ? doorFromRow(row) : null;
}

/** Every door of the branch with this place id or address key (oldest first): the doors a tap could be, before distance. */
export async function doorsAtPlace(db: SqlStore, orgId: string, branchId: string, placeId: string, addressKey: string) {
  const rows = placeId
    ? await db.prepare("SELECT * FROM canvassing_doors WHERE organization_id=? AND branch_id=? AND (place_id=? OR address_key=?) ORDER BY created_at LIMIT 50").all(orgId, branchId, placeId, addressKey)
    : await db.prepare("SELECT * FROM canvassing_doors WHERE organization_id=? AND branch_id=? AND address_key=? ORDER BY created_at LIMIT 50").all(orgId, branchId, addressKey);
  return (rows as Row[]).map(doorFromRow);
}

export type DoorQuery = {
  branchId: string; bbox?: { south: number; west: number; north: number; east: number }; territoryId?: string; outcomeIds?: string[];
  userId?: string; since?: string; dueBy?: string; includeArchived?: boolean; ids?: string[]; limit: number;
};

export async function queryDoorRows(orgId: string, query: DoorQuery) {
  const where = ["organization_id=?", "branch_id=?"];
  const values: Array<string | number> = [orgId, query.branchId];
  if (query.bbox) {
    where.push("lat>=?", "lat<=?");
    values.push(query.bbox.south, query.bbox.north);
    if (query.bbox.west <= query.bbox.east) { where.push("lng>=?", "lng<=?"); values.push(query.bbox.west, query.bbox.east); }
    else { where.push("(lng>=? OR lng<=?)"); values.push(query.bbox.west, query.bbox.east); }
  }
  if (query.ids?.length) { where.push(`id IN (${query.ids.map(() => "?").join(",")})`); values.push(...query.ids); }
  if (query.territoryId) { where.push("territory_id=?"); values.push(query.territoryId); }
  if (query.outcomeIds?.length) { where.push(`outcome_id IN (${query.outcomeIds.map(() => "?").join(",")})`); values.push(...query.outcomeIds); }
  if (query.userId) { where.push("last_knock_user_id=?"); values.push(query.userId); }
  if (query.since) { where.push("outcome_at>=?"); values.push(query.since); }
  if (query.dueBy) { where.push("revisit_after<>''", "revisit_after<=?", "do_not_knock=0"); values.push(query.dueBy); }
  if (!query.includeArchived) where.push("archived_at=''");
  const rows = await canvassingStore().prepare(`SELECT * FROM canvassing_doors WHERE ${where.join(" AND ")} ORDER BY updated_at DESC LIMIT ?`)
    .all(...values, query.limit + 1);
  return { doors: rows.slice(0, query.limit).map(doorFromRow), truncated: rows.length > query.limit };
}

export async function insertKnock(db: SqlStore, knock: Knock) {
  const result = await db.prepare(`INSERT INTO canvassing_knocks
    (organization_id,id,door_id,branch_id,user_id,at,outcome_id,note,contact_id,event_id,device_lat,device_lng,device_accuracy_m,distance_m,idempotency_key,created_at,list_id,lead_project_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(knock.organization_id, knock.id, knock.door_id, knock.branch_id, knock.user_id,
    knock.at, knock.outcome_id, knock.note, knock.contact_id, knock.event_id, knock.device?.lat ?? null, knock.device?.lng ?? null,
    knock.device?.accuracy_m ?? null, knock.distance_m, knock.idempotency_key, knock.created_at, knock.list_id || "", knock.lead_project_id || "");
  return Number(result.changes || 0) > 0;
}

export async function knockByIdempotencyKey(db: SqlStore, orgId: string, key: string) {
  const row = await db.prepare("SELECT * FROM canvassing_knocks WHERE organization_id=? AND idempotency_key=?").get(orgId, key);
  return row ? knockFromRow(row) : null;
}

export async function knocksForDoor(orgId: string, doorId: string, limit = 100) {
  const rows = await canvassingStore().prepare("SELECT * FROM canvassing_knocks WHERE organization_id=? AND door_id=? ORDER BY at DESC, created_at DESC LIMIT ?")
    .all(orgId, doorId, limit);
  return rows.map(knockFromRow);
}

export async function setKnockEvent(orgId: string, knockId: string, eventId: string) {
  await canvassingStore().prepare("UPDATE canvassing_knocks SET event_id=? WHERE organization_id=? AND id=?").run(eventId, orgId, knockId);
}

export type KnockQuery = { branchId?: string; userId?: string; from?: string; to?: string; limit: number };
export async function queryKnockRows(orgId: string, query: KnockQuery) {
  const where = ["organization_id=?"];
  const values: Array<string | number> = [orgId];
  if (query.branchId) { where.push("branch_id=?"); values.push(query.branchId); }
  if (query.userId) { where.push("user_id=?"); values.push(query.userId); }
  if (query.from) { where.push("at>=?"); values.push(query.from); }
  if (query.to) { where.push("at<?"); values.push(query.to); }
  const rows = await canvassingStore().prepare(`SELECT * FROM canvassing_knocks WHERE ${where.join(" AND ")} ORDER BY at DESC LIMIT ?`).all(...values, query.limit);
  return rows.map(knockFromRow);
}

/** Per person since `from`: knocks, distinct doors, knocks per outcome, and their last knock. */
export async function knockCountsByUser(orgId: string, branchId: string, from: string) {
  const rows = await canvassingStore().prepare(`SELECT user_id, outcome_id, COUNT(*) AS knocks, COUNT(DISTINCT door_id) AS doors, MAX(at) AS last_at FROM canvassing_knocks
    WHERE organization_id=? AND branch_id=? AND at>=? GROUP BY user_id, outcome_id`).all(orgId, branchId, from);
  const doors = await canvassingStore().prepare(`SELECT user_id, COUNT(DISTINCT door_id) AS doors FROM canvassing_knocks
    WHERE organization_id=? AND branch_id=? AND at>=? GROUP BY user_id`).all(orgId, branchId, from);
  const people = new Map<string, { user_id: string; knocks: number; doors: number; outcomes: Record<string, number>; last_at: string }>();
  for (const row of rows) {
    const id = text(row.user_id);
    const person = people.get(id) || { user_id: id, knocks: 0, doors: 0, outcomes: {}, last_at: "" };
    person.knocks += Number(row.knocks || 0);
    person.outcomes[text(row.outcome_id)] = Number(row.knocks || 0);
    if (text(row.last_at) > person.last_at) person.last_at = text(row.last_at);
    people.set(id, person);
  }
  for (const row of doors) { const person = people.get(text(row.user_id)); if (person) person.doors = Number(row.doors || 0); }
  return [...people.values()];
}

const TERRITORY_COLUMNS = ["organization_id", "id", "branch_id", "kind", "name", "color", "polygon_json", "min_lat", "min_lng", "max_lat", "max_lng",
  "assignee_refs_json", "starts_on", "ends_on", "status", "created_by", "created_at", "updated_at", "revision"] as const;

function territoryValues(t: Territory) {
  return [t.organization_id, t.id, t.branch_id, t.kind, t.name, t.color, JSON.stringify(t.polygon), t.bbox.min_lat, t.bbox.min_lng, t.bbox.max_lat,
    t.bbox.max_lng, JSON.stringify(t.assignee_refs), t.starts_on, t.ends_on, t.status, t.created_by, t.created_at, t.updated_at, t.revision];
}

export async function insertTerritory(db: SqlStore, territory: Territory) {
  await db.prepare(`INSERT INTO canvassing_territories (${TERRITORY_COLUMNS.join(",")}) VALUES (${TERRITORY_COLUMNS.map(() => "?").join(",")})`)
    .run(...territoryValues(territory));
}

export async function updateTerritory(db: SqlStore, territory: Territory, expected: number) {
  const columns = TERRITORY_COLUMNS.filter((column) => column !== "organization_id" && column !== "id");
  const result = await db.prepare(`UPDATE canvassing_territories SET ${columns.map((column) => `${column}=?`).join(",")}
    WHERE organization_id=? AND id=? AND revision=?`).run(...territoryValues(territory).slice(2), territory.organization_id, territory.id, expected);
  return Number(result.changes || 0) > 0;
}

export async function readTerritoryRow(db: SqlStore, orgId: string, id: string) {
  const row = await db.prepare("SELECT * FROM canvassing_territories WHERE organization_id=? AND id=?").get(orgId, id);
  return row ? territoryFromRow(row) : null;
}

export async function listTerritoryRows(orgId: string, branchId: string, includeArchived = false) {
  const rows = await canvassingStore().prepare(`SELECT * FROM canvassing_territories WHERE organization_id=? AND branch_id=?${includeArchived ? "" : " AND status='active'"}
    ORDER BY name, id`).all(orgId, branchId);
  return rows.map(territoryFromRow);
}

export async function importRecorded(db: SqlStore, orgId: string, branchId: string) {
  return !!(await db.prepare("SELECT 1 AS found FROM canvassing_imports WHERE organization_id=? AND branch_id=?").get(orgId, branchId));
}

export async function recordImport(db: SqlStore, orgId: string, branchId: string, pins: number, at: string) {
  await db.prepare("INSERT INTO canvassing_imports (organization_id,branch_id,imported_at,pins) VALUES (?,?,?,?) ON CONFLICT DO NOTHING").run(orgId, branchId, at, pins);
}

/** A knock with what the publication adds from its door (territory, project, departments). */
export type KnockWithDoor = Knock & { door_territory_id: string; door_project_id: string; door_department_ids: string[] };

/** Knocks for the `canvassing.knocks` publication: newest first, by time range and rep, with their door's territory and project. */
export async function queryKnocksWithDoors(orgId: string, query: KnockQuery & { through?: string }) {
  const where = ["k.organization_id=?"];
  const values: Array<string | number> = [orgId];
  if (query.branchId) { where.push("k.branch_id=?"); values.push(query.branchId); }
  if (query.userId) { where.push("k.user_id=?"); values.push(query.userId); }
  if (query.from) { where.push("k.at>=?"); values.push(query.from); }
  if (query.to) { where.push("k.at<?"); values.push(query.to); }
  if (query.through) { where.push("k.at<=?"); values.push(query.through); }
  const rows = await canvassingStore().prepare(`SELECT k.*, d.territory_id AS door_territory_id, d.project_id AS door_project_id,
    d.department_ids_json AS door_department_ids_json FROM canvassing_knocks k LEFT JOIN canvassing_doors d ON d.organization_id=k.organization_id AND d.id=k.door_id
    WHERE ${where.join(" AND ")} ORDER BY k.at DESC, k.id LIMIT ?`).all(...values, query.limit);
  return rows.map((row): KnockWithDoor => ({
    ...knockFromRow(row), door_territory_id: text(row.door_territory_id), door_project_id: text(row.door_project_id), door_department_ids: list(row.door_department_ids_json)
  }));
}

// --- Door-knocking lists ----------------------------------------------------------------------------------------------

export type DoorList = {
  id: string; organization_id: string; branch_id: string; name: string; assignee_refs: string[]; scheduled_on: string; territory_id: string;
  status: "open" | "archived"; source: Record<string, unknown>; created_by: string; created_at: string; updated_at: string; revision: number;
};

export type DoorListEntry = {
  organization_id: string; list_id: string; door_id: string; position: number; project_id: string; contact_id: string; label: string;
  state: "pending" | "knocked" | "skipped"; knock_id: string; outcome_id: string; knocked_at: string; knocked_by: string; added_at: string;
};

function object(value: unknown): Record<string, unknown> {
  try { const parsed = JSON.parse(text(value) || "{}"); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}; } catch { return {}; }
}

export function doorListFromRow(row: Row): DoorList {
  return {
    id: text(row.id), organization_id: text(row.organization_id), branch_id: text(row.branch_id), name: text(row.name),
    assignee_refs: list(row.assignee_refs_json), scheduled_on: text(row.scheduled_on), territory_id: text(row.territory_id),
    status: text(row.status) === "archived" ? "archived" : "open", source: object(row.source_json), created_by: text(row.created_by),
    created_at: text(row.created_at), updated_at: text(row.updated_at), revision: Number(row.revision || 1)
  };
}

export function doorListEntryFromRow(row: Row): DoorListEntry {
  const state = text(row.state);
  return {
    organization_id: text(row.organization_id), list_id: text(row.list_id), door_id: text(row.door_id), position: Number(row.position || 0),
    project_id: text(row.project_id), contact_id: text(row.contact_id), label: text(row.label),
    state: state === "knocked" || state === "skipped" ? state : "pending", knock_id: text(row.knock_id), outcome_id: text(row.outcome_id),
    knocked_at: text(row.knocked_at), knocked_by: text(row.knocked_by), added_at: text(row.added_at)
  };
}

const LIST_COLUMNS = ["organization_id", "id", "branch_id", "name", "assignee_refs_json", "scheduled_on", "territory_id", "status", "source_json",
  "created_by", "created_at", "updated_at", "revision"] as const;

function doorListValues(l: DoorList) {
  return [l.organization_id, l.id, l.branch_id, l.name, JSON.stringify(l.assignee_refs), l.scheduled_on, l.territory_id, l.status,
    JSON.stringify(l.source || {}), l.created_by, l.created_at, l.updated_at, l.revision];
}

/** Inserts the list unless one with its id is there (a retried create); answers whether it did. */
export async function insertDoorList(db: SqlStore, doorList: DoorList) {
  const result = await db.prepare(`INSERT INTO canvassing_lists (${LIST_COLUMNS.join(",")}) VALUES (${LIST_COLUMNS.map(() => "?").join(",")}) ON CONFLICT DO NOTHING`)
    .run(...doorListValues(doorList));
  return Number(result.changes || 0) > 0;
}

export async function updateDoorList(db: SqlStore, doorList: DoorList, expected: number) {
  const columns = LIST_COLUMNS.filter((column) => column !== "organization_id" && column !== "id");
  const result = await db.prepare(`UPDATE canvassing_lists SET ${columns.map((column) => `${column}=?`).join(",")}
    WHERE organization_id=? AND id=? AND revision=?`).run(...doorListValues(doorList).slice(2), doorList.organization_id, doorList.id, expected);
  return Number(result.changes || 0) > 0;
}

export async function readDoorListRow(db: SqlStore, orgId: string, id: string) {
  const row = await db.prepare("SELECT * FROM canvassing_lists WHERE organization_id=? AND id=?").get(orgId, id);
  return row ? doorListFromRow(row) : null;
}

export async function listDoorListRows(orgId: string, branchId: string, includeArchived = false) {
  const rows = await canvassingStore().prepare(`SELECT * FROM canvassing_lists WHERE organization_id=? AND branch_id=?${includeArchived ? "" : " AND status='open'"}
    ORDER BY created_at DESC, id LIMIT 500`).all(orgId, branchId);
  return rows.map(doorListFromRow);
}

/** Adds the door to the list unless it is on it already; answers whether it did. */
export async function insertDoorListEntry(db: SqlStore, entry: DoorListEntry) {
  const result = await db.prepare(`INSERT INTO canvassing_list_entries
    (organization_id,list_id,door_id,position,project_id,contact_id,label,state,knock_id,outcome_id,knocked_at,knocked_by,added_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(entry.organization_id, entry.list_id, entry.door_id, entry.position,
    entry.project_id, entry.contact_id, entry.label, entry.state, entry.knock_id, entry.outcome_id, entry.knocked_at, entry.knocked_by, entry.added_at);
  return Number(result.changes || 0) > 0;
}

export async function doorListEntries(db: SqlStore, orgId: string, listId: string) {
  const rows = await db.prepare("SELECT * FROM canvassing_list_entries WHERE organization_id=? AND list_id=? ORDER BY position, door_id").all(orgId, listId);
  return rows.map(doorListEntryFromRow);
}

export async function doorListEntryCounts(orgId: string, listIds: string[]) {
  const counts = new Map<string, { total: number; knocked: number; skipped: number; pending: number }>();
  if (!listIds.length) return counts;
  const rows = await canvassingStore().prepare(`SELECT list_id, state, COUNT(*) AS n FROM canvassing_list_entries
    WHERE organization_id=? AND list_id IN (${listIds.map(() => "?").join(",")}) GROUP BY list_id, state`).all(orgId, ...listIds);
  for (const row of rows) {
    const id = text(row.list_id), n = Number(row.n || 0);
    const count = counts.get(id) || { total: 0, knocked: 0, skipped: 0, pending: 0 };
    count.total += n;
    const state = text(row.state);
    if (state === "knocked") count.knocked += n; else if (state === "skipped") count.skipped += n; else count.pending += n;
    counts.set(id, count);
  }
  return counts;
}

/** The open lists on which this door waits for a knock made at `at` or later (an offline knock made before the list was made does not count). */
export async function pendingListEntriesForDoor(db: SqlStore, orgId: string, doorId: string, at: string) {
  const rows = await db.prepare(`SELECT e.* FROM canvassing_list_entries e JOIN canvassing_lists l ON l.organization_id=e.organization_id AND l.id=e.list_id
    WHERE e.organization_id=? AND e.door_id=? AND e.state='pending' AND l.status='open' AND e.added_at<=? ORDER BY e.added_at, e.list_id`).all(orgId, doorId, at);
  return rows.map(doorListEntryFromRow);
}

export async function setDoorListEntryState(db: SqlStore, orgId: string, listId: string, doorId: string, change: Partial<Pick<DoorListEntry, "state" | "knock_id" | "outcome_id" | "knocked_at" | "knocked_by">>) {
  const columns = Object.keys(change) as Array<keyof typeof change>;
  if (!columns.length) return false;
  const result = await db.prepare(`UPDATE canvassing_list_entries SET ${columns.map((column) => `${column}=?`).join(",")} WHERE organization_id=? AND list_id=? AND door_id=?`)
    .run(...columns.map((column) => change[column] ?? ""), orgId, listId, doorId);
  return Number(result.changes || 0) > 0;
}

export async function deleteDoorListEntry(db: SqlStore, orgId: string, listId: string, doorId: string) {
  const result = await db.prepare("DELETE FROM canvassing_list_entries WHERE organization_id=? AND list_id=? AND door_id=?").run(orgId, listId, doorId);
  return Number(result.changes || 0) > 0;
}

export async function maxDoorListPosition(db: SqlStore, orgId: string, listId: string) {
  const row = await db.prepare("SELECT MAX(position) AS top FROM canvassing_list_entries WHERE organization_id=? AND list_id=?").get(orgId, listId);
  return Number(row?.top ?? -1);
}
