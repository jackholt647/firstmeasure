import type { PoolClient } from "pg";

import { queryPostgres, withPostgresTransaction } from "../src/database/postgres.js";
import { SCHEDULE_INDEX_COLLECTIONS, SCHEDULE_INDEX_LONG_MS, SCHEDULE_INDEX_PROJECT_FIELDS, scheduleIndexProject, scheduleIndexRows, scheduleIndexSignature, type ScheduleIndexRow } from "./event-index.js";

/**
 * The schedule event index on PostgreSQL (docs/architecture/schedule-events.md, "The event index").
 *
 * `platform_schedule_events` has one row per stored event and `platform_schedule_event_resources` one row per event
 * and assignee, both written by `syncScheduleIndex` inside the transaction that writes the project or calendar event
 * document (platform/storage_postgres.ts). Nothing else writes them. The documents stay the store: a row is a copy,
 * and `verifyScheduleIndex` rebuilds every row from the documents and reports any that differ.
 */

type Json = Record<string, unknown>;
type Executor = Pick<PoolClient, "query">;

/**
 * Run once by `ensurePostgresPlatformStorage`, under its schema lock.
 *
 * A range read must not walk a company's whole history, and "ends after the range starts" alone does. So an event
 * that is not long is found by when it starts, between the range's end and `SCHEDULE_INDEX_LONG_MS` before its start
 * (`*_start_idx`), and the few long ones by when they end (`*_long_idx`).
 */
export const SCHEDULE_INDEX_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS platform_schedule_events (
    organization_id TEXT NOT NULL,
    collection TEXT NOT NULL,
    document_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    event_id TEXT NOT NULL DEFAULT '',
    parent_event_id TEXT NOT NULL DEFAULT '',
    start_ms BIGINT,
    end_ms BIGINT,
    is_long BOOLEAN NOT NULL DEFAULT false,
    project JSONB,
    event JSONB NOT NULL,
    PRIMARY KEY (organization_id, collection, document_id, ordinal)
  );
  CREATE INDEX IF NOT EXISTS platform_schedule_events_start_idx
    ON platform_schedule_events(organization_id, start_ms) WHERE start_ms IS NOT NULL AND NOT is_long;
  CREATE INDEX IF NOT EXISTS platform_schedule_events_long_idx
    ON platform_schedule_events(organization_id, end_ms) WHERE is_long;
  CREATE INDEX IF NOT EXISTS platform_schedule_events_parent_idx
    ON platform_schedule_events(organization_id, parent_event_id) WHERE parent_event_id <> '';
  CREATE INDEX IF NOT EXISTS platform_schedule_events_event_idx
    ON platform_schedule_events(organization_id, event_id);
  CREATE TABLE IF NOT EXISTS platform_schedule_event_resources (
    organization_id TEXT NOT NULL,
    resource_key TEXT NOT NULL,
    end_ms BIGINT NOT NULL,
    start_ms BIGINT NOT NULL,
    is_long BOOLEAN NOT NULL DEFAULT false,
    collection TEXT NOT NULL,
    document_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    PRIMARY KEY (organization_id, collection, document_id, ordinal, resource_key)
  );
  CREATE INDEX IF NOT EXISTS platform_schedule_event_resources_start_idx
    ON platform_schedule_event_resources(organization_id, resource_key, start_ms) WHERE NOT is_long;
  CREATE INDEX IF NOT EXISTS platform_schedule_event_resources_long_idx
    ON platform_schedule_event_resources(organization_id, resource_key, end_ms) WHERE is_long;
`;

type DocumentKey = { organizationId: string; collection: string; documentId: string };
type DocumentRows = DocumentKey & { project: Json | null; rows: ScheduleIndexRow[] };

async function deleteRows(executor: Executor, documents: DocumentKey[]) {
  if (!documents.length) return;
  const values = [documents.map((entry) => entry.organizationId), documents.map((entry) => entry.collection), documents.map((entry) => entry.documentId)];
  for (const table of ["platform_schedule_event_resources", "platform_schedule_events"]) {
    await executor.query(`DELETE FROM ${table} t USING unnest($1::text[], $2::text[], $3::text[]) AS gone(organization_id, collection, document_id)
      WHERE t.organization_id = gone.organization_id AND t.collection = gone.collection AND t.document_id = gone.document_id`, values);
  }
}

async function insertRows(executor: Executor, documents: DocumentRows[]) {
  const events = documents.flatMap((entry) => entry.rows.map((row) => ({
    organization_id: entry.organizationId, collection: entry.collection, document_id: entry.documentId, ordinal: row.position,
    event_id: row.event_id, parent_event_id: row.parent_event_id, start_ms: row.start_ms, end_ms: row.end_ms, is_long: row.is_long, project: entry.project, event: row.event
  })));
  for (let start = 0; start < events.length; start += 500) {
    await executor.query(`INSERT INTO platform_schedule_events(organization_id, collection, document_id, ordinal, event_id, parent_event_id, start_ms, end_ms, is_long, project, event)
      SELECT r.organization_id, r.collection, r.document_id, r.ordinal, r.event_id, r.parent_event_id, r.start_ms, r.end_ms, r.is_long, r.project, r.event
      FROM jsonb_to_recordset($1::jsonb) AS r(organization_id text, collection text, document_id text, ordinal int, event_id text, parent_event_id text, start_ms bigint, end_ms bigint, is_long boolean, project jsonb, event jsonb)
      ON CONFLICT (organization_id, collection, document_id, ordinal) DO UPDATE SET event_id = EXCLUDED.event_id, parent_event_id = EXCLUDED.parent_event_id,
        start_ms = EXCLUDED.start_ms, end_ms = EXCLUDED.end_ms, is_long = EXCLUDED.is_long, project = EXCLUDED.project, event = EXCLUDED.event`, [JSON.stringify(events.slice(start, start + 500))]);
  }
  const resources = documents.flatMap((entry) => entry.rows.flatMap((row) => (row.start_ms === null || row.end_ms === null ? [] : row.keys.map((key) => ({ entry, row, key })))));
  for (let start = 0; start < resources.length; start += 2000) {
    const part = resources.slice(start, start + 2000);
    await executor.query(`INSERT INTO platform_schedule_event_resources(organization_id, resource_key, end_ms, start_ms, is_long, collection, document_id, ordinal)
      SELECT * FROM unnest($1::text[], $2::text[], $3::bigint[], $4::bigint[], $5::boolean[], $6::text[], $7::text[], $8::int[]) ON CONFLICT DO NOTHING`,
      [part.map((item) => item.entry.organizationId), part.map((item) => item.key), part.map((item) => item.row.end_ms), part.map((item) => item.row.start_ms), part.map((item) => item.row.is_long),
        part.map((item) => item.entry.collection), part.map((item) => item.entry.documentId), part.map((item) => item.row.position)]);
  }
}

/**
 * Keeps a document's rows in step with it. Called with the document as it was and as it is now (null for absent),
 * inside the transaction that writes it, so the rows and the document change together or not at all. A write that
 * leaves the schedule as it was (most project saves) runs no statement.
 */
export async function syncScheduleIndex(executor: Executor, organizationId: string, collection: string, documentId: string, before: unknown, after: unknown) {
  if (!SCHEDULE_INDEX_COLLECTIONS.includes(collection)) return;
  if (!before && !after) return;
  if (before && after && scheduleIndexSignature(collection, before) === scheduleIndexSignature(collection, after)) return;
  const had = before ? scheduleIndexRows(collection, before).length : 0;
  const rows = after ? scheduleIndexRows(collection, after) : [];
  if (had) await deleteRows(executor, [{ organizationId, collection, documentId }]);
  if (rows.length) await insertRows(executor, [{ organizationId, collection, documentId, project: scheduleIndexProject(collection, after), rows }]);
}

/** Inside the transaction that deletes an organization. */
export async function deleteOrganizationScheduleIndex(executor: Executor, organizationId: string) {
  await executor.query("DELETE FROM platform_schedule_event_resources WHERE organization_id = $1", [organizationId]);
  await executor.query("DELETE FROM platform_schedule_events WHERE organization_id = $1", [organizationId]);
}

// ---- Reads ----
export type ScheduleRangeQuery = {
  /** Events whose range touches `[from, until)`, in milliseconds. */
  from: number; until: number;
  /** Only events that name one of these assignees (`eventAssigneeKeys` form). Left out: every event in the range. */
  keys?: string[];
  /** Events to return whatever their range: a project's event by id, or a calendar event (empty `projectId`). */
  also?: Array<{ projectId: string; eventId: string }>;
  /** A project to return even when none of its events is in the range, in its place in the order. */
  placeProjectId?: string;
};
/** What a reader of the stored documents sees, cut down to the events asked for: same shape, same order. */
export type ScheduleSources = { projects: Array<{ id: string; data: Json }>; calendar: Array<{ id: string; data: Json }> };

const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});
const projectFieldsSql = SCHEDULE_INDEX_PROJECT_FIELDS.map((field) => `'${field}', d.document->'data'->'${field}'`).join(", ");

/** The statement `readScheduleIndex` runs, and its values. Separate so a test can ask PostgreSQL how it plans it. */
export function scheduleIndexReadSql(organizationId: string, query: ScheduleRangeQuery): { text: string; values: unknown[] } | null {
  // $4 is how far before the range an event that is not long can start and still reach it.
  const values: unknown[] = [organizationId, Math.floor(query.from), Math.ceil(query.until), Math.floor(query.from) - SCHEDULE_INDEX_LONG_MS];
  const keys = query.keys ? [...new Set(query.keys.map((key) => key.toLowerCase()))] : null;
  const wanted: string[] = [];
  if (!keys) {
    wanted.push(`SELECT e.collection, e.document_id, e.ordinal FROM platform_schedule_events e
      WHERE e.organization_id = $1 AND e.start_ms IS NOT NULL AND NOT e.is_long AND e.start_ms < $3 AND e.start_ms > $4 AND e.end_ms > $2`);
    wanted.push(`SELECT e.collection, e.document_id, e.ordinal FROM platform_schedule_events e
      WHERE e.organization_id = $1 AND e.is_long AND e.end_ms > $2 AND e.start_ms < $3`);
  } else if (keys.length) {
    values.push(keys);
    const at = values.length;
    wanted.push(`SELECT r.collection, r.document_id, r.ordinal FROM platform_schedule_event_resources r
      WHERE r.organization_id = $1 AND r.resource_key = ANY($${at}::text[]) AND NOT r.is_long AND r.start_ms < $3 AND r.start_ms > $4 AND r.end_ms > $2`);
    wanted.push(`SELECT r.collection, r.document_id, r.ordinal FROM platform_schedule_event_resources r
      WHERE r.organization_id = $1 AND r.resource_key = ANY($${at}::text[]) AND r.is_long AND r.end_ms > $2 AND r.start_ms < $3`);
  }
  const also = (query.also || []).filter((entry) => entry.eventId);
  if (also.length) {
    // Ids are compared as given, as readers compare them with the ids of stored documents.
    values.push(also.map((entry) => (entry.projectId ? "projects" : "calendar_events")), also.map((entry) => entry.projectId || entry.eventId), also.map((entry) => entry.eventId));
    const at = values.length;
    wanted.push(`SELECT e.collection, e.document_id, e.ordinal FROM platform_schedule_events e
      JOIN unnest($${at - 2}::text[], $${at - 1}::text[], $${at}::text[]) AS a(collection, document_id, event_id)
        ON e.collection = a.collection AND e.document_id = a.document_id AND (a.collection = 'calendar_events' OR e.event_id = a.event_id)
      WHERE e.organization_id = $1`);
  }
  const parts: string[] = [];
  if (wanted.length) {
    parts.push(`SELECT e.collection, e.document_id, e.ordinal, e.project, e.event, d.updated_at
      FROM (${wanted.join(" UNION ")}) w
      JOIN platform_schedule_events e ON e.organization_id = $1 AND e.collection = w.collection AND e.document_id = w.document_id AND e.ordinal = w.ordinal
      JOIN platform_documents d ON d.organization_id = $1 AND d.collection = e.collection AND d.id = e.document_id`);
  }
  if (query.placeProjectId) {
    values.push(query.placeProjectId);
    parts.push(`SELECT 'projects'::text, d.id, -1, jsonb_build_object(${projectFieldsSql}), NULL::jsonb, d.updated_at
      FROM platform_documents d WHERE d.organization_id = $1 AND d.collection = 'projects' AND d.id = $${values.length}`);
  }
  if (!parts.length) return null;
  return {
    text: `SELECT q.collection, q.document_id, q.ordinal, q.project, q.event FROM (${parts.join(" UNION ALL ")}) q(collection, document_id, ordinal, project, event, updated_at)
      ORDER BY (q.collection = 'calendar_events'), q.updated_at DESC, q.document_id, q.ordinal`,
    values
  };
}

/**
 * The events asked for, grouped as the documents they are stored in and in the order `listDocuments` returns those
 * documents (last updated first), each project's events in stored order. One statement.
 */
export async function readScheduleIndex(organizationId: string, query: ScheduleRangeQuery): Promise<ScheduleSources> {
  const sources: ScheduleSources = { projects: [], calendar: [] };
  const statement = scheduleIndexReadSql(organizationId, query);
  if (!statement) return sources;
  const result = await queryPostgres<{ collection: string; document_id: string; ordinal: number; project: Json | null; event: Json | null }>(statement.text, statement.values);
  let open: { id: string; data: Json & { events: unknown[] } } | null = null;
  for (const row of result.rows) {
    if (row.collection === "calendar_events") { sources.calendar.push({ id: row.document_id, data: obj(row.event) }); continue; }
    if (!open || open.id !== row.document_id) {
      open = { id: row.document_id, data: { ...obj(row.project), events: [] } };
      sources.projects.push(open);
    }
    if (row.ordinal >= 0) open.data.events.push(row.event);
  }
  return sources;
}

/** A project's events, in stored order, from the index. */
export async function readProjectScheduleIndex(organizationId: string, projectId: string): Promise<Json[]> {
  const result = await queryPostgres<{ event: Json }>(`SELECT event FROM platform_schedule_events
    WHERE organization_id = $1 AND collection = 'projects' AND document_id = $2 ORDER BY ordinal`, [organizationId, projectId]);
  return result.rows.map((row) => obj(row.event));
}
/** The events directly under a parent event, from the index. */
export async function readChildScheduleIndex(organizationId: string, parentEventId: string): Promise<Array<{ projectId: string; event: Json }>> {
  if (!parentEventId) return [];
  const result = await queryPostgres<{ document_id: string; event: Json }>(`SELECT document_id, event FROM platform_schedule_events
    WHERE organization_id = $1 AND parent_event_id = $2 AND parent_event_id <> '' ORDER BY document_id, ordinal`, [organizationId, parentEventId]);
  return result.rows.map((row) => ({ projectId: row.document_id, event: obj(row.event) }));
}

// ---- Backfill and verification ----
export type ScheduleIndexProgress = { organizations: number; documents: number; events: number; mismatched: number; orphaned: number; examples: Array<{ organization_id: string; collection: string; id: string }> };
type StoredRow = { organization_id: string; collection: string; document_id: string; ordinal: number; event_id: string; parent_event_id: string; start_ms: string | null; end_ms: string | null; is_long: boolean; project: Json | null; event: Json; keys: string[] | null };

/** jsonb keeps object keys in its own order; compare values, not the order a writer happened to build them in. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value as Json).sort().map((key) => [key, canonical((value as Json)[key])]));
  return value;
}
/** What the tables hold for a document and what its document says they should, in one comparable form. */
const storedForm = (rows: StoredRow[]) => JSON.stringify(canonical(rows.map((row) => [row.ordinal, row.event_id, row.parent_event_id, row.start_ms === null ? null : Number(row.start_ms), row.end_ms === null ? null : Number(row.end_ms), row.is_long, row.project ?? null, row.event, [...(row.keys || [])].sort()])));
const expectedForm = (project: Json | null, rows: ScheduleIndexRow[]) => JSON.stringify(canonical(JSON.parse(JSON.stringify(rows.map((row) => [row.position, row.event_id, row.parent_event_id, row.start_ms, row.end_ms, row.is_long, project, row.event, row.start_ms === null ? [] : [...row.keys].sort()])))));
const documentKey = (organizationId: string, collection: string, documentId: string) => JSON.stringify([organizationId, collection, documentId]);

/**
 * Goes through every project and calendar event document, an organization batch at a time, and either writes the rows
 * that differ from their document (`write`) or only counts them (`verify`). Each batch of documents is read
 * `FOR SHARE` in the transaction that compares and writes its rows, so a save of the same document waits and the two
 * never interleave. Rows whose document no longer exists are removed (`write`) or counted (`verify`). Safe to run
 * while the platform is in use, and to run again.
 */
export async function walkScheduleIndex(mode: "write" | "verify", options: { organizationId?: string; batchSize?: number; onBatch?: (progress: ScheduleIndexProgress) => void } = {}): Promise<ScheduleIndexProgress> {
  const organizationBatch = Math.max(1, Math.min(500, Math.floor(options.batchSize ?? 100)));
  const DOCUMENTS = 200;
  const progress: ScheduleIndexProgress = { organizations: 0, documents: 0, events: 0, mismatched: 0, orphaned: 0, examples: [] };
  const note = (organization_id: string, collection: string, id: string) => { if (progress.examples.length < 20) progress.examples.push({ organization_id, collection, id }); };
  let after = "";
  for (;;) {
    const organizations = options.organizationId
      ? (after ? [] : [options.organizationId])
      : (await queryPostgres<{ id: string }>("SELECT id FROM platform_organizations WHERE id > $1 ORDER BY id LIMIT $2", [after, organizationBatch])).rows.map((row) => row.id);
    if (!organizations.length) break;
    after = organizations[organizations.length - 1]!;
    let cursor: [string, string, string] = ["", "", ""];
    for (;;) {
      const size = await withPostgresTransaction(async (client) => {
        const documents = (await client.query<{ organization_id: string; collection: string; id: string; document: Json }>(`
          SELECT d.organization_id, d.collection, d.id,
            CASE WHEN d.collection = 'projects'
              THEN jsonb_build_object('id', d.id, 'data', jsonb_build_object(${projectFieldsSql}, 'events', d.document->'data'->'events'))
              ELSE jsonb_build_object('id', d.id, 'data', d.document->'data') END AS document
          FROM platform_documents d
          WHERE d.organization_id = ANY($1::text[]) AND d.collection = ANY($2::text[]) AND (d.organization_id, d.collection, d.id) > ($3, $4, $5)
          ORDER BY d.organization_id, d.collection, d.id LIMIT ${DOCUMENTS} FOR SHARE OF d`, [organizations, [...SCHEDULE_INDEX_COLLECTIONS], ...cursor])).rows;
        if (!documents.length) return 0;
        const last = documents[documents.length - 1]!;
        cursor = [last.organization_id, last.collection, last.id];
        const batch: DocumentRows[] = documents.map((row) => ({ organizationId: row.organization_id, collection: row.collection, documentId: row.id, project: scheduleIndexProject(row.collection, row.document), rows: scheduleIndexRows(row.collection, row.document) }));
        const have = (await client.query<StoredRow>(`
          SELECT e.organization_id, e.collection, e.document_id, e.ordinal, e.event_id, e.parent_event_id, e.start_ms, e.end_ms, e.is_long, e.project, e.event,
            (SELECT array_agg(r.resource_key) FROM platform_schedule_event_resources r WHERE r.organization_id = e.organization_id AND r.collection = e.collection AND r.document_id = e.document_id AND r.ordinal = e.ordinal) AS keys
          FROM platform_schedule_events e JOIN unnest($1::text[], $2::text[], $3::text[]) AS w(organization_id, collection, document_id)
            ON e.organization_id = w.organization_id AND e.collection = w.collection AND e.document_id = w.document_id
          ORDER BY e.organization_id, e.collection, e.document_id, e.ordinal`,
          [batch.map((entry) => entry.organizationId), batch.map((entry) => entry.collection), batch.map((entry) => entry.documentId)])).rows;
        const byDocument = new Map<string, StoredRow[]>();
        for (const row of have) {
          const key = documentKey(row.organization_id, row.collection, row.document_id);
          byDocument.set(key, [...(byDocument.get(key) || []), row]);
        }
        const wrong = batch.filter((entry) => storedForm(byDocument.get(documentKey(entry.organizationId, entry.collection, entry.documentId)) || []) !== expectedForm(entry.project, entry.rows));
        for (const entry of wrong) note(entry.organizationId, entry.collection, entry.documentId);
        progress.mismatched += wrong.length;
        progress.documents += batch.length;
        progress.events += batch.reduce((total, entry) => total + entry.rows.length, 0);
        if (mode === "write" && wrong.length) {
          await deleteRows(client, wrong);
          await insertRows(client, wrong);
        }
        return documents.length;
      });
      if (size < DOCUMENTS) break;
    }
    // Rows left behind by a document that was deleted by code that did not know the index. One statement each, so a
    // document created meanwhile (its rows are written with it) is never taken for one.
    type Orphan = { organization_id: string; collection: string; document_id: string };
    const orphanWhere = `t.organization_id = ANY($1::text[])
      AND NOT EXISTS (SELECT 1 FROM platform_documents d WHERE d.organization_id = t.organization_id AND d.collection = t.collection AND d.id = t.document_id)`;
    const orphans = mode === "write"
      ? [...(await queryPostgres<Orphan>(`DELETE FROM platform_schedule_event_resources t WHERE ${orphanWhere} RETURNING t.organization_id, t.collection, t.document_id`, [organizations])).rows,
        ...(await queryPostgres<Orphan>(`DELETE FROM platform_schedule_events t WHERE ${orphanWhere} RETURNING t.organization_id, t.collection, t.document_id`, [organizations])).rows]
      : (await queryPostgres<Orphan>(`SELECT t.organization_id, t.collection, t.document_id FROM platform_schedule_events t WHERE ${orphanWhere}`, [organizations])).rows;
    const orphanDocuments = new Map(orphans.map((row) => [documentKey(row.organization_id, row.collection, row.document_id), row]));
    for (const row of orphanDocuments.values()) note(row.organization_id, row.collection, row.document_id);
    progress.orphaned += orphanDocuments.size;
    progress.organizations += organizations.length;
    options.onBatch?.({ ...progress, examples: [...progress.examples] });
  }
  return progress;
}
