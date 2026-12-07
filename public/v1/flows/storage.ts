import path from "node:path";
import { env } from "../src/config/env.js";
import { ensureSqlColumn, openSqlStore, type SqlStore } from "../platform/sql_store.js";
import type { JsonObject } from "../platform/storage.js";
import type { EffectRecord } from "./effects.js";

/**
 * Flows and runs (docs/architecture/flows.md). Every save of a flow is a new version row; the flow that plays is its
 * newest published version, and a run pins the version it started on. Runs keep answers, the path taken, the records
 * found or made and the outcome. Runs v2 (2026-11-27) add the definition's hash and stored schema, the steps gone back
 * over (`forward`), the effects that ran (`effects`, keyed by input), what the run is about (`subject`) and an
 * append-only event log (`flow_run_events`): the run row is the projection, the events are the history.
 */
let database: SqlStore | undefined;
export function flowStore() {
  return database ??= openSqlStore({ id: "flows", filename: path.resolve(env.platformStorageRoot, "flows.sqlite"), schemaVersion: 4, initialize: async (db) => {
    await db.exec(`CREATE TABLE IF NOT EXISTS flow_versions (organization_id TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, status TEXT NOT NULL,
      name TEXT NOT NULL, kind TEXT NOT NULL, data_json TEXT NOT NULL, author_id TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, PRIMARY KEY (organization_id, id, version));
    CREATE TABLE IF NOT EXISTS flow_heads (organization_id TEXT NOT NULL, id TEXT NOT NULL, latest_version INTEGER NOT NULL, published_version INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY (organization_id, id));
    CREATE TABLE IF NOT EXISTS flow_runs (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, flow_id TEXT NOT NULL, flow_version INTEGER NOT NULL, status TEXT NOT NULL,
      step_id TEXT NOT NULL, path_json TEXT NOT NULL, answers_json TEXT NOT NULL, contact_id TEXT NOT NULL DEFAULT '', project_id TEXT NOT NULL DEFAULT '',
      call_id TEXT NOT NULL DEFAULT '', outcome_id TEXT NOT NULL DEFAULT '', source_json TEXT NOT NULL, started_by TEXT NOT NULL, started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, finished_at TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 1);
    CREATE INDEX IF NOT EXISTS flow_runs_org_flow ON flow_runs(organization_id, flow_id, started_at);
    CREATE INDEX IF NOT EXISTS flow_runs_org_project ON flow_runs(organization_id, project_id, started_at);
    CREATE TABLE IF NOT EXISTS flow_run_events (organization_id TEXT NOT NULL, run_id TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, at TEXT NOT NULL,
      actor_id TEXT NOT NULL DEFAULT '', step_id TEXT NOT NULL DEFAULT '', block_id TEXT NOT NULL DEFAULT '', data_json TEXT NOT NULL DEFAULT '{}', state_json TEXT NOT NULL DEFAULT '{}',
      PRIMARY KEY (organization_id, run_id, seq));`);
    // Runs v2 (schemaVersion 2).
    for (const [column, declaration] of [["schema_version", "INTEGER NOT NULL DEFAULT 1"], ["definition_hash", "TEXT NOT NULL DEFAULT ''"], ["forward_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["style_json", "TEXT NOT NULL DEFAULT '{}'"], ["audience", "TEXT NOT NULL DEFAULT 'staff'"], ["deliverable_json", "TEXT NOT NULL DEFAULT '{}'"], ["subject_json", "TEXT NOT NULL DEFAULT '{}'"],
      ["effects_json", "TEXT NOT NULL DEFAULT '[]'"]] as const) await ensureSqlColumn(db, "flow_runs", column, declaration);
    // Test runs (schemaVersion 3): a run of a draft played from test mode. Its effects are dry runs; it never counts.
    await ensureSqlColumn(db, "flow_runs", "test", "INTEGER NOT NULL DEFAULT 0");
    // Read-back (schemaVersion 4): the visit (a project event) a run is about, and indexes for finding finished runs by
    // flow, subject, person and date (the run viewer today; a manager's list of dispositions later).
    await ensureSqlColumn(db, "flow_runs", "event_id", "TEXT NOT NULL DEFAULT ''");
    await db.exec(`CREATE INDEX IF NOT EXISTS flow_runs_org_flow_finished ON flow_runs(organization_id, flow_id, status, finished_at);
      CREATE INDEX IF NOT EXISTS flow_runs_org_person ON flow_runs(organization_id, started_by, finished_at);
      CREATE INDEX IF NOT EXISTS flow_runs_org_contact ON flow_runs(organization_id, contact_id, finished_at);
      CREATE INDEX IF NOT EXISTS flow_runs_org_event ON flow_runs(organization_id, event_id, finished_at);`);
  } });
}

const json = (value: unknown, fallback: unknown) => { try { return JSON.parse(String(value ?? "")); } catch { return fallback; } };
export type FlowVersion = { id: string; version: number; status: "draft" | "published"; name: string; kind: string; definition: JsonObject; author_id: string; created_at: string };
export type FlowHead = { id: string; latest_version: number; published_version: number; archived: boolean; updated_at: string };
export type FlowRun = {
  id: string; flow_id: string; flow_version: number; status: "open" | "done" | "abandoned"; step_id: string; path: string[]; answers: JsonObject;
  contact_id: string; project_id: string; call_id: string; outcome_id: string; source: JsonObject; started_by: string; started_at: string;
  /** The visit (a project event) the run is about, when it is about one (schemaVersion 4). */
  event_id?: string;
  updated_at: string; finished_at: string; revision: number;
  /** Runs v2. A v1 run read back has the defaults (schema 1, no hash, nothing forward, no effects). */
  schema_version: number; definition_hash: string; forward: string[]; style: JsonObject; audience: string; deliverable: JsonObject; subject: JsonObject;
  effects: EffectRecord[];
  /** A test run (test mode, docs/architecture/flows.md "Test runs"): every effect is a dry run and the run never counts. */
  test?: boolean;
};

const versionOf = (row: JsonObject): FlowVersion => ({ id: String(row.id), version: Number(row.version), status: row.status === "published" ? "published" : "draft", name: String(row.name),
  kind: String(row.kind), definition: json(row.data_json, {}), author_id: String(row.author_id || ""), created_at: String(row.created_at) });
const headOf = (row: JsonObject): FlowHead => ({ id: String(row.id), latest_version: Number(row.latest_version), published_version: Number(row.published_version || 0), archived: Number(row.archived) === 1, updated_at: String(row.updated_at) });
const runOf = (row: JsonObject): FlowRun => ({
  id: String(row.id), flow_id: String(row.flow_id), flow_version: Number(row.flow_version), status: String(row.status) as FlowRun["status"], step_id: String(row.step_id),
  path: json(row.path_json, []), answers: json(row.answers_json, {}), contact_id: String(row.contact_id || ""), project_id: String(row.project_id || ""), call_id: String(row.call_id || ""),
  outcome_id: String(row.outcome_id || ""), source: json(row.source_json, {}), started_by: String(row.started_by), started_at: String(row.started_at), updated_at: String(row.updated_at),
  finished_at: String(row.finished_at || ""), revision: Number(row.revision || 1),
  schema_version: Number(row.schema_version || 1), definition_hash: String(row.definition_hash || ""), forward: json(row.forward_json, []), style: json(row.style_json, {}),
  audience: String(row.audience || "staff"), deliverable: json(row.deliverable_json, {}), subject: json(row.subject_json, {}), effects: json(row.effects_json, []),
  test: Number(row.test || 0) === 1, event_id: String(row.event_id || "")
});

export async function listHeads(org: string) {
  return (await flowStore().prepare("SELECT * FROM flow_heads WHERE organization_id=? ORDER BY id").all(org)).map((row) => headOf(row as JsonObject));
}
export async function readHead(org: string, id: string) {
  const row = await flowStore().prepare("SELECT * FROM flow_heads WHERE organization_id=? AND id=?").get(org, id);
  return row ? headOf(row as JsonObject) : null;
}
export async function readVersion(org: string, id: string, version: number) {
  const row = await flowStore().prepare("SELECT * FROM flow_versions WHERE organization_id=? AND id=? AND version=?").get(org, id, version);
  return row ? versionOf(row as JsonObject) : null;
}
/** Saves a new version; `publish` makes it the one new runs play. `expectedVersion` refuses a save over someone else's. */
export async function writeVersion(org: string, id: string, input: { name: string; kind: string; definition: JsonObject; publish: boolean; authorId: string; expectedVersion?: number }) {
  const db = flowStore();
  return db.transaction(async (tx) => {
    const head = await tx.prepare("SELECT * FROM flow_heads WHERE organization_id=? AND id=?").get(org, id) as JsonObject | undefined;
    const latest = Number(head?.latest_version || 0);
    if (input.expectedVersion !== undefined && input.expectedVersion !== latest) return { conflict: true as const, latest };
    const version = latest + 1, now = new Date().toISOString();
    await tx.prepare("INSERT INTO flow_versions(organization_id,id,version,status,name,kind,data_json,author_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)")
      .run(org, id, version, input.publish ? "published" : "draft", input.name, input.kind, JSON.stringify(input.definition), input.authorId, now);
    const published = input.publish ? version : Number(head?.published_version || 0);
    if (head) await tx.prepare("UPDATE flow_heads SET latest_version=?,published_version=?,archived=0,updated_at=? WHERE organization_id=? AND id=?").run(version, published, now, org, id);
    else await tx.prepare("INSERT INTO flow_heads(organization_id,id,latest_version,published_version,archived,updated_at) VALUES(?,?,?,?,0,?)").run(org, id, version, published, now);
    return { conflict: false as const, version };
  }, `flow:${org}:${id}`);
}
/**
 * Makes an existing version the one new runs play (test mode's publish, `flowdef:` targets in edit mode). The head's
 * published version is the revision: refused (conflict) unless it is still `expected`. Version 0 unpublishes.
 */
export async function publishFlowVersion(org: string, id: string, version: number, expected: number) {
  const db = flowStore();
  return db.transaction(async (tx) => {
    const head = await tx.prepare("SELECT * FROM flow_heads WHERE organization_id=? AND id=?").get(org, id) as JsonObject | undefined;
    if (!head) return { conflict: true as const, published: 0, missing: true };
    const published = Number(head.published_version || 0);
    if (published !== expected) return { conflict: true as const, published, missing: false };
    if (version) {
      const row = await tx.prepare("SELECT version FROM flow_versions WHERE organization_id=? AND id=? AND version=?").get(org, id, version);
      if (!row) return { conflict: true as const, published, missing: true };
      await tx.prepare("UPDATE flow_versions SET status='published' WHERE organization_id=? AND id=? AND version=?").run(org, id, version);
    }
    await tx.prepare("UPDATE flow_heads SET published_version=?,archived=0,updated_at=? WHERE organization_id=? AND id=?").run(version, new Date().toISOString(), org, id);
    return { conflict: false as const, published: version, missing: false };
  }, `flow:${org}:${id}`);
}
export async function archiveHead(org: string, id: string, archived: boolean) {
  await flowStore().prepare("UPDATE flow_heads SET archived=?,updated_at=? WHERE organization_id=? AND id=?").run(archived ? 1 : 0, new Date().toISOString(), org, id);
}

export async function insertRun(org: string, run: FlowRun) {
  await flowStore().prepare(`INSERT INTO flow_runs(id,organization_id,flow_id,flow_version,status,step_id,path_json,answers_json,contact_id,project_id,call_id,outcome_id,source_json,started_by,started_at,updated_at,finished_at,revision,
    schema_version,definition_hash,forward_json,style_json,audience,deliverable_json,subject_json,effects_json,test,event_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(run.id, org, run.flow_id, run.flow_version, run.status, run.step_id, JSON.stringify(run.path), JSON.stringify(run.answers), run.contact_id,
    run.project_id, run.call_id, run.outcome_id, JSON.stringify(run.source), run.started_by, run.started_at, run.updated_at, run.finished_at, run.revision,
    run.schema_version, run.definition_hash, JSON.stringify(run.forward), JSON.stringify(run.style), run.audience, JSON.stringify(run.deliverable), JSON.stringify(run.subject), JSON.stringify(run.effects), run.test ? 1 : 0, run.event_id || "");
}
export async function readRun(org: string, id: string) {
  const row = await flowStore().prepare("SELECT * FROM flow_runs WHERE organization_id=? AND id=?").get(org, id);
  return row ? runOf(row as JsonObject) : null;
}
/** Saves a run's new state if nobody else moved it since `revision`; false when someone did. */
export async function updateRun(org: string, run: FlowRun, revision: number) {
  const result = await flowStore().prepare(`UPDATE flow_runs SET status=?,step_id=?,path_json=?,answers_json=?,contact_id=?,project_id=?,call_id=?,outcome_id=?,updated_at=?,finished_at=?,revision=?,
    flow_version=?,definition_hash=?,schema_version=?,forward_json=?,effects_json=?,subject_json=?
    WHERE organization_id=? AND id=? AND revision=?`).run(run.status, run.step_id, JSON.stringify(run.path), JSON.stringify(run.answers), run.contact_id, run.project_id, run.call_id, run.outcome_id,
    run.updated_at, run.finished_at, revision + 1, run.flow_version, run.definition_hash, run.schema_version, JSON.stringify(run.forward), JSON.stringify(run.effects), JSON.stringify(run.subject), org, run.id, revision);
  return Number(result.changes || 0) > 0;
}
/** Runs that count: test runs are left out unless `includeTest` (a test run is never a run of the flow). */
export async function listRuns(org: string, filter: { flowId?: string; projectId?: string; status?: string; limit?: number; includeTest?: boolean }) {
  const rows = await flowStore().prepare(`SELECT * FROM flow_runs WHERE organization_id=? AND (?=1 OR test=0) AND (?='' OR flow_id=?) AND (?='' OR project_id=?) AND (?='' OR status=?) ORDER BY started_at DESC LIMIT ?`)
    .all(org, filter.includeTest ? 1 : 0, filter.flowId || "", filter.flowId || "", filter.projectId || "", filter.projectId || "", filter.status || "", filter.status || "", Math.min(500, Math.max(1, filter.limit || 50)));
  return rows.map((row) => runOf(row as JsonObject));
}
/**
 * Finished runs that count, newest first, by any of flow, subject (project, visit, contact), person and finish date.
 * Unauthorized: the caller checks each run (runReadbackAccess) or has authorized the subject. Room for a manager's
 * list of dispositions; today the viewer asks for the latest one about a subject.
 */
export async function listFinishedRuns(org: string, filter: { flowId?: string; projectId?: string; eventId?: string; contactId?: string; startedBy?: string; from?: string; to?: string; limit?: number }) {
  const where = ["organization_id=?", "test=0", "status='done'"], args: Array<string | number> = [org];
  for (const [column, value] of [["flow_id", filter.flowId], ["project_id", filter.projectId], ["event_id", filter.eventId], ["contact_id", filter.contactId], ["started_by", filter.startedBy]] as const) {
    if (value) { where.push(`${column}=?`); args.push(value); }
  }
  if (filter.from) { where.push("finished_at>=?"); args.push(filter.from); }
  if (filter.to) { where.push("finished_at<?"); args.push(filter.to); }
  args.push(Math.min(200, Math.max(1, filter.limit || 20)));
  const rows = await flowStore().prepare(`SELECT * FROM flow_runs WHERE ${where.join(" AND ")} ORDER BY finished_at DESC LIMIT ?`).all(...args);
  return rows.map((row) => runOf(row as JsonObject));
}
/** Moves an open run onto a call (a run waiting on a lead is played on the call that reaches them). */
export async function attachRunToCall(org: string, id: string, callId: string) {
  const result = await flowStore().prepare("UPDATE flow_runs SET call_id=?,updated_at=?,revision=revision+1 WHERE organization_id=? AND id=? AND status='open'").run(callId, new Date().toISOString(), org, id);
  return Number(result.changes || 0) > 0;
}

// ── Run events (append-only) ───────────────────────────────────────────────

export type FlowRunEventType = "started" | "entered" | "answered" | "left" | "effect" | "back" | "forward" | "jump" | "ran" | "rollback" | "undo" | "push" | "outcome" | "abandoned";
/** One thing that happened to a run, with the run's position after it (`state`), which is what a rollback returns to. */
export type FlowRunEvent = { seq: number; type: FlowRunEventType; at: string; actor_id: string; step_id: string; block_id: string; data: JsonObject; state: JsonObject };
const eventOf = (row: JsonObject): FlowRunEvent => ({ seq: Number(row.seq), type: String(row.type) as FlowRunEventType, at: String(row.at), actor_id: String(row.actor_id || ""),
  step_id: String(row.step_id || ""), block_id: String(row.block_id || ""), data: json(row.data_json, {}), state: json(row.state_json, {}) });

/** Appends events in order; never updates or deletes one. */
export async function appendRunEvents(org: string, runId: string, events: Array<Omit<FlowRunEvent, "seq">>) {
  if (!events.length) return [];
  const db = flowStore();
  return db.transaction(async (tx) => {
    const last = Number(((await tx.prepare("SELECT MAX(seq) AS seq FROM flow_run_events WHERE organization_id=? AND run_id=?").get(org, runId)) as JsonObject | undefined)?.seq || 0);
    const written: FlowRunEvent[] = [];
    for (const [index, event] of events.entries()) {
      const seq = last + index + 1;
      await tx.prepare("INSERT INTO flow_run_events(organization_id,run_id,seq,type,at,actor_id,step_id,block_id,data_json,state_json) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .run(org, runId, seq, event.type, event.at, event.actor_id, event.step_id, event.block_id, JSON.stringify(event.data), JSON.stringify(event.state));
      written.push({ ...event, seq });
    }
    return written;
  }, `flow_run_events:${org}:${runId}`);
}
export async function listRunEvents(org: string, runId: string) {
  return (await flowStore().prepare("SELECT * FROM flow_run_events WHERE organization_id=? AND run_id=? ORDER BY seq").all(org, runId)).map((row) => eventOf(row as JsonObject));
}
