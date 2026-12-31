import { randomUUID } from "node:crypto";
import path from "node:path";
import type { SQLInputValue } from "node:sqlite";
import { openSqlStore, ensureSqlColumn, type SqlStore } from "../platform/sql_store.js";

import { env } from "../src/config/env.js";
import { workEventVisibility } from "./events.js";
import type { WorkNodeStatus } from "./schemas.js";

export type JsonObject = Record<string, unknown>;

let database: SqlStore | null = null;
let databasePath = "";

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function parseJson(value: unknown, fallback: unknown = {}) {
  try {
    return value ? JSON.parse(String(value)) : fallback;
  } catch {
    return fallback;
  }
}

function json(value: unknown) {
  return JSON.stringify(value ?? {});
}

function nowIso() {
  return new Date().toISOString();
}

function resolvedDatabasePath() {
  return path.resolve(process.cwd(), env.platformStorageRoot, "work.sqlite");
}

export async function closeWorkDatabase() {
  const current = database;
  database = null;
  databasePath = "";
  return (await current?.close());
}
export function getWorkDatabase() {
  const nextPath = resolvedDatabasePath();
  if (database && databasePath === nextPath) return database;
  void closeWorkDatabase();
  database = openSqlStore({ id: "work", schemaVersion: 11, filename: nextPath, initialize: initializeSchema });
  databasePath = nextPath;
  return database;
}

async function initializeSchema(db: SqlStore) {
  (await db.exec(`
    CREATE TABLE IF NOT EXISTS work_plans (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      project_id TEXT,
      source_type TEXT,
      source_id TEXT,
      source_version_id TEXT,
      source_key TEXT,
      template_id TEXT,
      template_version INTEGER,
      scope_piece_id TEXT,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      root_node_id TEXT,
      terminology_json TEXT NOT NULL DEFAULT '{}',
      automation_bindings_json TEXT NOT NULL DEFAULT '{}',
      context_json TEXT NOT NULL DEFAULT '{}',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      started_at TEXT,
      completed_at TEXT,
      canceled_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS work_plans_source_key_uq
      ON work_plans(organization_id, source_key) WHERE source_key IS NOT NULL AND source_key <> '';
    CREATE INDEX IF NOT EXISTS work_plans_project_idx ON work_plans(organization_id, project_id, status);

    CREATE TABLE IF NOT EXISTS work_nodes (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      plan_id TEXT NOT NULL REFERENCES work_plans(id) ON DELETE CASCADE,
      project_id TEXT,
      parent_id TEXT REFERENCES work_nodes(id) ON DELETE CASCADE,
      template_node_id TEXT NOT NULL,
      scope_piece_id TEXT,
      terminology_key TEXT,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      depth INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      completion_mode TEXT NOT NULL,
      actionable INTEGER NOT NULL DEFAULT 0,
      show_in_todo_list INTEGER NOT NULL DEFAULT 0,
      priority INTEGER NOT NULL DEFAULT 0,
      assigned_user_ids_json TEXT NOT NULL DEFAULT '[]',
      assigned_role_ids_json TEXT NOT NULL DEFAULT '[]',
      assigned_resource_group_ids_json TEXT NOT NULL DEFAULT '[]',
      automation_bindings_json TEXT NOT NULL DEFAULT '{}',
      external_triggers_json TEXT NOT NULL DEFAULT '[]',
      notes_json TEXT NOT NULL DEFAULT '[]',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      due_at TEXT,
      ready_at TEXT,
      started_at TEXT,
      completed_at TEXT,
      skipped_at TEXT,
      canceled_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS work_nodes_template_uq ON work_nodes(plan_id, template_node_id);
    CREATE INDEX IF NOT EXISTS work_nodes_project_idx ON work_nodes(organization_id, project_id, status);
    CREATE INDEX IF NOT EXISTS work_nodes_plan_parent_idx ON work_nodes(plan_id, parent_id, sort_order);
    CREATE INDEX IF NOT EXISTS work_nodes_due_idx ON work_nodes(organization_id, due_at, status);
    -- Deleting a node finds its children and the dependencies on it through these (ON DELETE CASCADE): without them every
    -- deleted node scans both tables, so removing an organization's work took minutes.
    CREATE INDEX IF NOT EXISTS work_nodes_parent_idx ON work_nodes(parent_id);

    CREATE TABLE IF NOT EXISTS work_dependencies (
      node_id TEXT NOT NULL REFERENCES work_nodes(id) ON DELETE CASCADE,
      depends_on_node_id TEXT NOT NULL REFERENCES work_nodes(id) ON DELETE CASCADE,
      condition TEXT NOT NULL DEFAULT 'completed',
      created_at TEXT NOT NULL,
      PRIMARY KEY(node_id, depends_on_node_id, condition)
    );
    CREATE INDEX IF NOT EXISTS work_dependencies_depends_on_idx ON work_dependencies(depends_on_node_id);

    CREATE TABLE IF NOT EXISTS work_events (
      ${db.isPostgres ? "event_sequence BIGSERIAL UNIQUE," : ""}
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      project_id TEXT,
      plan_id TEXT,
      node_id TEXT,
      type TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      context_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      visibility TEXT NOT NULL DEFAULT 'system',
      actor_user_id TEXT,
      available_at TEXT NOT NULL,
      lease_owner TEXT,
      lease_until TEXT,
      processed_at TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS work_events_idempotency_uq ON work_events(organization_id, idempotency_key);
    CREATE INDEX IF NOT EXISTS work_events_queue_idx ON work_events(status, available_at, lease_until);

    CREATE TABLE IF NOT EXISTS work_automation_executions (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      event_id TEXT NOT NULL REFERENCES work_events(id) ON DELETE CASCADE,
      binding_id TEXT NOT NULL,
      automation TEXT NOT NULL,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      input_json TEXT NOT NULL DEFAULT '{}',
      output_json TEXT NOT NULL DEFAULT '{}',
      error TEXT,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(event_id, binding_id)
    );

    CREATE TABLE IF NOT EXISTS scope_templates (
      id TEXT NOT NULL,
      organization_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '',
      icon TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      current_version INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id, branch_id, id)
    );

    CREATE TABLE IF NOT EXISTS scope_template_versions (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      template_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'published',
      definition_json TEXT NOT NULL,
      checksum TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      published_at TEXT,
      UNIQUE(organization_id, branch_id, template_id, version)
    );
    CREATE INDEX IF NOT EXISTS scope_versions_template_idx
      ON scope_template_versions(organization_id, branch_id, template_id, version DESC);

    CREATE TABLE IF NOT EXISTS organization_scope_settings (
      organization_id TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL DEFAULT 1,
      revision INTEGER NOT NULL DEFAULT 1,
      flags_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS automation_cron_state (
      organization_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      rule_id TEXT NOT NULL,
      last_fired_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (organization_id, branch_id, rule_id)
    );

    CREATE TABLE IF NOT EXISTS scope_agent_threads (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      template_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'idle',
      created_by_user_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS scope_agent_threads_org_idx ON scope_agent_threads(organization_id, template_id, updated_at);

    CREATE TABLE IF NOT EXISTS scope_agent_messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES scope_agent_threads(id) ON DELETE CASCADE,
      organization_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      data_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS scope_agent_messages_thread_idx ON scope_agent_messages(thread_id, created_at);
  `));
  await ensureSqlColumn(db, "work_nodes", "priority", "INTEGER NOT NULL DEFAULT 0");
  await ensureSqlColumn(db, "work_nodes", "assigned_resource_group_ids_json", "TEXT NOT NULL DEFAULT '[]'");
  await ensureSqlColumn(db, "work_events", "visibility", "TEXT NOT NULL DEFAULT 'system'");
  await ensureSqlColumn(db, "work_events", "actor_user_id", "TEXT");
  await ensureSqlColumn(db, "work_automation_executions", "lease_owner", "TEXT NOT NULL DEFAULT ''");
  (await db.exec("CREATE INDEX IF NOT EXISTS work_events_activity_idx ON work_events(organization_id, visibility, created_at)"));
  (await db.exec("CREATE INDEX IF NOT EXISTS work_events_project_activity_idx ON work_events(organization_id, project_id, visibility, created_at)"));
  // A plan whose template has the `sales` scope category is an opportunity (docs/architecture/opportunities.md).
  await ensureSqlColumn(db, "work_plans", "sales", "INTEGER NOT NULL DEFAULT 0");
  await ensureSqlColumn(db, "work_plans", "outcome", "TEXT NOT NULL DEFAULT ''");
  await ensureSqlColumn(db, "work_plans", "outcome_at", "TEXT");
  await ensureSqlColumn(db, "work_plans", "outcome_reason", "TEXT NOT NULL DEFAULT ''");
  (await db.exec("CREATE INDEX IF NOT EXISTS work_plans_opportunity_idx ON work_plans(organization_id, sales, outcome, project_id)"));
  // The queue claim (claimNextEvent) walks only claimable events in created_at
  // order instead of sorting every event ever recorded (1.2 s per claim on dev
  // at 240k events). Its OR of statuses implies this predicate, so the planner
  // can use it.
  (await db.exec(`CREATE INDEX IF NOT EXISTS work_events_claim_idx ON work_events(created_at)
    WHERE status = 'pending' OR status = 'failed' OR status = 'processing'`));
  // The scheduler's every-5-seconds scans (dueNodeRecords, timerCandidateNodes)
  // read only open nodes that are due or declare timers; these predicates are
  // the queries' own, so they no longer scan every node.
  (await db.exec(`CREATE INDEX IF NOT EXISTS work_nodes_open_due_idx ON work_nodes(due_at)
    WHERE due_at IS NOT NULL AND due_at <> '' AND status NOT IN ('completed','skipped','canceled')`));
  (await db.exec(`CREATE INDEX IF NOT EXISTS work_nodes_open_timers_idx ON work_nodes(id)
    WHERE metadata_json LIKE '%"timers"%' AND status NOT IN ('completed','skipped','canceled')`));
  // Company-scoped event reads (listEventRecords, the stats cursor): the newest
  // events of a company, of one plan or of one node come off an index in
  // created_at order instead of reading and sorting all the company's events.
  // The fair queue claim (claimEvents) on PostgreSQL. `work_events_turn_idx` holds only events that can still be
  // claimed, by organization and then in the order they are processed: finding the next organization with work
  // and that organization's next event are each one index probe, whatever any organization's backlog or history.
  // Its predicate is the claim's own text (EVENTS_OPEN there). `work_events_inflight_idx` answers "is an event of
  // this organization being processed" without reading its backlog.
  if (db.isPostgres) {
    (await db.exec(`CREATE INDEX IF NOT EXISTS work_events_turn_idx ON work_events(organization_id, created_at, event_sequence)
      WHERE (status = 'pending' OR status = 'failed' OR status = 'processing') AND attempts < 5`));
    (await db.exec("CREATE INDEX IF NOT EXISTS work_events_inflight_idx ON work_events(organization_id) WHERE status = 'processing'"));
  }
  (await db.exec("CREATE INDEX IF NOT EXISTS work_events_org_created_idx ON work_events(organization_id, created_at DESC)"));
  // Reads of one kind of event across a company (the CRM funnel's milestones, the overview's Lost lane) come off this
  // index instead of reading every event the company has had.
  (await db.exec("CREATE INDEX IF NOT EXISTS work_events_org_type_idx ON work_events(organization_id, type, created_at)"));
  // A pipeline's open leads are counted by template (crm/api.ts, "apply to the N leads already in this pipeline?").
  (await db.exec("CREATE INDEX IF NOT EXISTS work_plans_template_idx ON work_plans(organization_id, template_id, status)"));
  // The stage each open plan is in and the next to-do of each project (crm/work-source.ts): a small part of a company's
  // nodes, which grow with every scope ever started. The predicate is the query's own text.
  (await db.exec(`CREATE INDEX IF NOT EXISTS work_nodes_active_stage_idx ON work_nodes(organization_id, plan_id)
    WHERE status = 'active' AND terminology_key LIKE '%stage'`));
  (await db.exec("CREATE INDEX IF NOT EXISTS work_plans_source_idx ON work_plans(organization_id, source_type)"));
  // Append-only history of settings kept as one branch module (work/config-versions.ts).
  (await db.exec(`CREATE TABLE IF NOT EXISTS config_versions (organization_id TEXT NOT NULL, branch_id TEXT NOT NULL, module_id TEXT NOT NULL,
    version INTEGER NOT NULL, data_json TEXT NOT NULL, checksum TEXT NOT NULL DEFAULT '', author_user_id TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, PRIMARY KEY (organization_id, branch_id, module_id, version))`));
  (await db.exec("CREATE INDEX IF NOT EXISTS work_events_plan_idx ON work_events(organization_id, plan_id, created_at DESC) WHERE plan_id IS NOT NULL"));
  (await db.exec("CREATE INDEX IF NOT EXISTS work_events_node_idx ON work_events(organization_id, node_id, created_at DESC) WHERE node_id IS NOT NULL"));
  // stats/sync.ts reads MAX(event_sequence) and the next page after a cursor per
  // company. SQLite has no such column (it uses rowid, which every index carries).
  if (db.isPostgres) (await db.exec("CREATE INDEX IF NOT EXISTS work_events_org_sequence_idx ON work_events(organization_id, event_sequence)"));
  (await db.exec("CREATE INDEX IF NOT EXISTS work_automation_executions_org_idx ON work_automation_executions(organization_id, created_at DESC)"));
  // Plans made before categories said they were sales with `scope_template_kind` or the router's source type.
  // A finished one was sold (the old pipeline ended at the deposit); one canceled as lost was lost.
  (await db.exec(`UPDATE work_plans SET sales = 1,
    outcome = CASE WHEN status = 'canceled' AND metadata_json LIKE '%"canceled_reason":"lost"%' THEN 'lost' WHEN status = 'completed' THEN 'won' ELSE 'open' END,
    outcome_at = CASE WHEN status = 'completed' THEN completed_at WHEN status = 'canceled' THEN canceled_at ELSE NULL END
    WHERE sales = 0 AND outcome = '' AND (metadata_json LIKE '%"scope_template_kind":"pipeline"%' OR source_type = 'pipeline')`));
}

function rowObject(row: unknown) {
  return asObject(row);
}

export function planFromRow(row: unknown): JsonObject {
  const value = rowObject(row);
  return {
    ...value,
    department_ids: asObject(parseJson(value.metadata_json)).department_ids || [],
    template_version: Number(value.template_version || 0),
    terminology: parseJson(value.terminology_json),
    automation_bindings: parseJson(value.automation_bindings_json),
    context: parseJson(value.context_json),
    metadata: parseJson(value.metadata_json),
    sales: Number(value.sales || 0) === 1,
    outcome: cleanText(value.outcome) || (Number(value.sales || 0) === 1 ? "open" : ""),
    outcome_at: cleanText(value.outcome_at),
    outcome_reason: cleanText(value.outcome_reason)
  };
}

export function nodeFromRow(row: unknown): JsonObject {
  const value = rowObject(row);
  const metadata = parseJson(value.metadata_json);
  return {
    ...value,
    department_ids: asObject(metadata).department_ids || [],
    sort_order: Number(value.sort_order || 0),
    depth: Number(value.depth || 0),
    actionable: Number(value.actionable || 0) === 1,
    show_in_todo_list: Number(value.show_in_todo_list || 0) === 1,
    priority: Number(value.priority || 0),
    assigned_user_ids: parseJson(value.assigned_user_ids_json, []),
    assigned_role_ids: parseJson(value.assigned_role_ids_json, []),
    assigned_resource_group_ids: parseJson(value.assigned_resource_group_ids_json, []),
    automation_bindings: parseJson(value.automation_bindings_json),
    external_triggers: parseJson(value.external_triggers_json, []),
    notes: parseJson(value.notes_json, []),
    metadata,
    ...(Object.prototype.hasOwnProperty.call(asObject(metadata), "assignment_policy")
      ? { assignment_policy:asObject(metadata).assignment_policy }
      : {})
  };
}

export function eventFromRow(row: unknown): JsonObject {
  const value = rowObject(row);
  return {
    ...value,
    attempts: Number(value.attempts || 0),
    payload: parseJson(value.payload_json),
    context: parseJson(value.context_json)
  };
}

export async function createPlanRecord(input: JsonObject) {
  return (await getWorkDatabase().transaction(async () => {
  const db = getWorkDatabase();
  const now = nowIso();
  const id = cleanText(input.id) || `work_plan_${randomUUID().replace(/-/g, "")}`;
  const sourceKey = cleanText(input.source_key);
  if (sourceKey) {
    const existing = (await db.prepare("SELECT * FROM work_plans WHERE organization_id = ? AND source_key = ?").get(cleanText(input.organization_id), sourceKey));
    if (existing) return { plan: planFromRow(existing), created: false };
  }
  const inserted = (await db.prepare(`INSERT INTO work_plans (
    id, organization_id, branch_id, project_id, source_type, source_id, source_version_id, source_key,
    template_id, template_version, scope_piece_id, title, status, terminology_json,
    automation_bindings_json, context_json, metadata_json, sales, outcome, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .run(
      id, cleanText(input.organization_id), cleanText(input.branch_id || "default") || "default",
      cleanText(input.project_id) || null, cleanText(input.source_type) || null, cleanText(input.source_id) || null,
      cleanText(input.source_version_id) || null, sourceKey || null, cleanText(input.template_id) || null,
      Number(input.template_version || 0) || null, cleanText(input.scope_piece_id) || null, cleanText(input.title) || "Work Plan",
      cleanText(input.status || "pending") || "pending", json(input.terminology), json(input.automation_bindings),
      json(input.context), json({ ...asObject(input.metadata), ...(Array.isArray(input.department_ids) ? { department_ids: input.department_ids } : {}) }),
      input.sales === true ? 1 : 0, input.sales === true ? "open" : "", now, now
    ));
  if (!Number(inserted.changes || 0)) {
    const existing = sourceKey
      ? (await db.prepare("SELECT * FROM work_plans WHERE organization_id = ? AND source_key = ?").get(cleanText(input.organization_id), sourceKey))
      : (await db.prepare("SELECT * FROM work_plans WHERE organization_id = ? AND id = ?").get(cleanText(input.organization_id), id));
    if (existing) return { plan: planFromRow(existing), created: false };
    throw new Error(`Work plan id '${id}' is already in use by another organization.`);
  }
  const plan=await readPlanRecord(cleanText(input.organization_id),id);
  if(plan)await (await import('../integrations/usage.js')).indexConnectionUses(cleanText(input.organization_id),`work-plan:${id}`,plan,{unindexed:true});
  return {plan,created:true};

  }, cleanText(input.organization_id)));
}

export async function readPlanRecord(orgId: string, planId: string) {
  const row = (await getWorkDatabase().prepare("SELECT * FROM work_plans WHERE organization_id = ? AND id = ?").get(orgId, planId));
  return row ? planFromRow(row) : null;
}

/** Several scopes, and several steps, by id in one query each: for a page of lines that names many. */
export async function readPlanRecords(orgId: string, ids: string[]) {
  return ids.length ? (await getWorkDatabase().prepare(`SELECT * FROM work_plans WHERE organization_id = ? AND id IN (${ids.map(() => "?").join(", ")})`).all(orgId, ...ids)).map(planFromRow) : [];
}
export async function readNodeRecords(orgId: string, ids: string[]) {
  return ids.length ? (await getWorkDatabase().prepare(`SELECT * FROM work_nodes WHERE organization_id = ? AND id IN (${ids.map(() => "?").join(", ")})`).all(orgId, ...ids)).map(nodeFromRow) : [];
}

/** Open plans (pending, active, paused) per template in one branch: the instances a template push could reach. */
export async function countOpenPlansByTemplate(orgId: string, branchId = "default") {
  const rows = await getWorkDatabase().prepare(`SELECT template_id, COUNT(*) AS n FROM work_plans WHERE organization_id = ? AND status IN ('pending','active','paused')
    AND COALESCE(NULLIF(branch_id, ''), 'default') = ? AND template_id IS NOT NULL AND template_id <> '' GROUP BY template_id`).all(orgId, branchId || "default");
  return new Map(rows.map((row) => [String(row.template_id), Number(row.n) || 0]));
}

export async function listPlanRecords(orgId: string, options: JsonObject = {}) {
  const where = ["organization_id = ?"];
  const params: SQLInputValue[] = [orgId];
  for (const [column, value] of [["project_id", options.project_id], ["status", options.status], ["source_type", options.source_type], ["outcome", options.outcome]] as const) {
    if (!cleanText(value)) continue;
    where.push(`${column} = ?`);
    params.push(cleanText(value));
  }
  if (options.sales === true) where.push("sales = 1");
  return (await getWorkDatabase().prepare(`SELECT * FROM work_plans WHERE ${where.join(" AND ")} ORDER BY created_at ASC`).all(...params)).map(planFromRow);
}

export async function updatePlanRecord(orgId: string, planId: string, patch: JsonObject) {
  return (await getWorkDatabase().transaction(async () => {
  const current = (await readPlanRecord(orgId, planId));
  if (!current) return null;
  const next: JsonObject = { ...current, ...patch, updated_at: nowIso() };
  (await getWorkDatabase().prepare(`UPDATE work_plans SET status=?, root_node_id=?, terminology_json=?, automation_bindings_json=?,
    context_json=?, metadata_json=?, started_at=?, completed_at=?, canceled_at=?, outcome=?, outcome_at=?, outcome_reason=?, updated_at=? WHERE organization_id=? AND id=?`)
    .run(
      cleanText(next.status), cleanText(next.root_node_id) || null, json(next.terminology), json(next.automation_bindings),
      json(next.context), json({ ...asObject(next.metadata), ...(Array.isArray(next.department_ids) ? { department_ids: next.department_ids } : {}) }), cleanText(next.started_at) || null, cleanText(next.completed_at) || null,
      cleanText(next.canceled_at) || null, current.sales === true ? cleanText(next.outcome) || "open" : "", cleanText(next.outcome_at) || null, cleanText(next.outcome_reason),
      cleanText(next.updated_at), orgId, planId
    ));
  const plan=await readPlanRecord(orgId,planId);
  if(plan){const usage=await import('../integrations/usage.js');await usage.indexConnectionUses(orgId,`work-plan:${planId}`,plan,{unindexed:!usage.declaresConnectionUses(current)});}
  return plan;

  }, orgId));
}

export async function createNodeRecord(input: JsonObject) {
  return (await getWorkDatabase().transaction(async () => {
  const db = getWorkDatabase();
  const now = nowIso();
  const id = cleanText(input.id) || `work_node_${randomUUID().replace(/-/g, "")}`;
  (await db.prepare(`INSERT INTO work_nodes (
    id, organization_id, branch_id, plan_id, project_id, parent_id, template_node_id, scope_piece_id,
    terminology_key, title, description, sort_order, depth, status, completion_mode, actionable,
    show_in_todo_list, priority, assigned_user_ids_json, assigned_role_ids_json, assigned_resource_group_ids_json, automation_bindings_json,
    external_triggers_json, notes_json, metadata_json, due_at, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      id, cleanText(input.organization_id), cleanText(input.branch_id || "default") || "default", cleanText(input.plan_id),
      cleanText(input.project_id) || null, cleanText(input.parent_id) || null, cleanText(input.template_node_id),
      cleanText(input.scope_piece_id) || null, cleanText(input.terminology_key) || null, cleanText(input.title) || "Work Item",
      cleanText(input.description), Number(input.sort_order || 0), Number(input.depth || 0), cleanText(input.status || "pending"),
      cleanText(input.completion_mode || "manual"), input.actionable === true ? 1 : 0, input.show_in_todo_list === true ? 1 : 0,
      Math.max(0, Math.round(Number(input.priority) || 0)),
      json(input.assigned_user_ids || []), json(input.assigned_role_ids || []), json(input.assigned_resource_group_ids || []), json(input.automation_bindings),
      json(input.external_triggers || []), json(input.notes || []), json({ ...asObject(input.metadata), ...(Array.isArray(input.department_ids) ? { department_ids: input.department_ids } : {}) }), cleanText(input.due_at) || null, now, now
    ));
  const node=await readNodeRecord(cleanText(input.organization_id),id);
  if(node)await (await import('../integrations/usage.js')).indexConnectionUses(cleanText(input.organization_id),`work-node:${id}`,node,{unindexed:true});
  return node;

  }, cleanText(input.organization_id)));
}

export async function readNodeRecord(orgId: string, nodeId: string) {
  const row = (await getWorkDatabase().prepare("SELECT * FROM work_nodes WHERE organization_id = ? AND id = ?").get(orgId, nodeId));
  return row ? nodeFromRow(row) : null;
}

export async function listNodeRecords(orgId: string, options: JsonObject = {}) {
  const where = ["organization_id = ?"];
  const params: SQLInputValue[] = [orgId];
  const filters = [
    ["plan_id", options.plan_id], ["project_id", options.project_id], ["parent_id", options.parent_id],
    ["status", options.status], ["scope_piece_id", options.scope_piece_id]
  ] as const;
  for (const [column, value] of filters) {
    if (value === undefined || value === null || (column !== "parent_id" && !cleanText(value))) continue;
    if (column === "parent_id" && value === "__root__") where.push("parent_id IS NULL");
    else {
      where.push(`${column} = ?`);
      params.push(cleanText(value));
    }
  }
  if (options.actionable === true) where.push("actionable = 1");
  // Work of plans with one of these source types only ("manual_todo": to-dos made on their own, not a scope's steps).
  if (Array.isArray(options.plan_source_types) && options.plan_source_types.length) {
    where.push(`plan_id IN (SELECT id FROM work_plans WHERE organization_id = ? AND source_type IN (${options.plan_source_types.map(() => "?").join(", ")}))`);
    params.push(orgId, ...options.plan_source_types.map(cleanText));
  }
  if (options.show_in_todo_list === true) where.push("show_in_todo_list = 1");
  if (options.open_only === true) where.push("status NOT IN ('completed','skipped','canceled')");
  // Narrowing hints: only rows whose stored text contains the value (a superset the caller still filters exactly).
  for (const [column, value] of [["metadata_json", options.metadata_contains], ["terminology_key", options.terminology_contains]] as const) {
    if (!cleanText(value)) continue;
    where.push(`${column} LIKE ?`);
    params.push(`%${cleanText(value)}%`);
  }
  return (await getWorkDatabase().prepare(`SELECT * FROM work_nodes WHERE ${where.join(" AND ")} ORDER BY depth ASC, sort_order ASC, created_at ASC`).all(...params)).map(nodeFromRow);
}

export async function updateNodeRecord(orgId: string, nodeId: string, patch: JsonObject) {
  return (await getWorkDatabase().transaction(async () => {
  const current = (await readNodeRecord(orgId, nodeId));
  if (!current) return null;
  const next: JsonObject = { ...current, ...patch, updated_at: nowIso() };
  (await getWorkDatabase().prepare(`UPDATE work_nodes SET title=?, description=?, status=?, completion_mode=?, actionable=?,
    show_in_todo_list=?, priority=?, assigned_user_ids_json=?, assigned_role_ids_json=?, assigned_resource_group_ids_json=?, automation_bindings_json=?,
    external_triggers_json=?, notes_json=?, metadata_json=?, due_at=?, ready_at=?, started_at=?, completed_at=?,
    skipped_at=?, canceled_at=?, updated_at=? WHERE organization_id=? AND id=?`)
    .run(
      cleanText(next.title), cleanText(next.description), cleanText(next.status), cleanText(next.completion_mode),
      next.actionable === true ? 1 : 0, next.show_in_todo_list === true ? 1 : 0,
      Math.max(0, Math.round(Number(next.priority) || 0)), json(next.assigned_user_ids || []),
      json(next.assigned_role_ids || []), json(next.assigned_resource_group_ids || []), json(next.automation_bindings), json(next.external_triggers || []),
      json(next.notes || []), json({ ...asObject(next.metadata), ...(Array.isArray(next.department_ids) ? { department_ids: next.department_ids } : {}) }), cleanText(next.due_at) || null, cleanText(next.ready_at) || null,
      cleanText(next.started_at) || null, cleanText(next.completed_at) || null, cleanText(next.skipped_at) || null,
      cleanText(next.canceled_at) || null, cleanText(next.updated_at), orgId, nodeId
    ));
  const node=await readNodeRecord(orgId,nodeId);
  if(node){const usage=await import('../integrations/usage.js');await usage.indexConnectionUses(orgId,`work-node:${nodeId}`,node,{unindexed:!usage.declaresConnectionUses(current)});}
  return node;

  }, orgId));
}

export async function createDependencyRecord(nodeId: string, dependsOnNodeId: string, condition = "completed") {
  return (await getWorkDatabase().transaction(async () => {
  (await getWorkDatabase().prepare("INSERT INTO work_dependencies (node_id, depends_on_node_id, condition, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING")
    .run(nodeId, dependsOnNodeId, condition, nowIso()));

  }, `@node:${nodeId}`));
}

/** One transaction: a dependency that cannot be written (a missing node) leaves the node's old ones as they were. */
export async function replaceDependencyRecords(nodeId: string, dependencies: Array<{ node_id: string; condition?: string }>) {
  return (await getWorkDatabase().transaction(async (db) => {
    (await db.prepare("DELETE FROM work_dependencies WHERE node_id = ?").run(nodeId));
    for (const dependency of dependencies) {
      (await createDependencyRecord(nodeId, cleanText(dependency.node_id), cleanText(dependency.condition || "completed") || "completed"));
    }
  }, `@node:${nodeId}`));
}

/** The dependencies of many nodes in one read, by node id (each with its prerequisite's status, as listDependenciesForNode). */
export async function listDependenciesForNodes(nodeIds: string[]) {
  const byNode = new Map<string, JsonObject[]>();
  const ids = [...new Set(nodeIds.map(cleanText).filter(Boolean))];
  for (let at = 0; at < ids.length; at += 500) {
    const chunk = ids.slice(at, at + 500);
    const rows = (await getWorkDatabase().prepare(`SELECT d.*, n.status AS depends_on_status FROM work_dependencies d
      JOIN work_nodes n ON n.id = d.depends_on_node_id WHERE d.node_id IN (${chunk.map(() => "?").join(", ")})`).all(...chunk)).map(rowObject);
    for (const row of rows) { const key = cleanText(row.node_id); if (!byNode.has(key)) byNode.set(key, []); byNode.get(key)!.push(row); }
  }
  return byNode;
}

export async function listDependenciesForNode(nodeId: string) {
  return (await getWorkDatabase().prepare(`SELECT d.*, n.status AS depends_on_status FROM work_dependencies d
    JOIN work_nodes n ON n.id = d.depends_on_node_id WHERE d.node_id = ?`).all(nodeId)).map(rowObject);
}

export async function listDependents(nodeId: string) {
  return (await getWorkDatabase().prepare("SELECT * FROM work_dependencies WHERE depends_on_node_id = ?").all(nodeId)).map(rowObject);
}

/**
 * `occurredAt` dates the event's created_at when it is in the past (see emitWorkEvent); available_at stays now.
 * `delivered` records it as already processed (`completed`), so no worker ever runs it: history (see emitWorkEvent).
 */
export async function createEventRecord(input: JsonObject, options: { occurredAt?: string; delivered?: boolean } = {}) {
  return (await getWorkDatabase().transaction(async () => {
  const db = getWorkDatabase();
  const orgId = cleanText(input.organization_id);
  const key = cleanText(input.idempotency_key) || `${cleanText(input.type)}:${randomUUID()}`;
  const existing = (await db.prepare("SELECT * FROM work_events WHERE organization_id = ? AND idempotency_key = ?").get(orgId, key));
  if (existing) return { event: eventFromRow(existing), created: false };
  const now = nowIso();
  const occurred = Date.parse(cleanText(options.occurredAt));
  const createdAt = Number.isFinite(occurred) && occurred < Date.parse(now) ? new Date(occurred).toISOString() : now;
  const id = cleanText(input.id) || `work_event_${randomUUID().replace(/-/g, "")}`;
  const visibility = cleanText(input.visibility) === "activity" || cleanText(input.visibility) === "system"
    ? cleanText(input.visibility)
    : workEventVisibility(cleanText(input.type));
  const actorUserId = cleanText(input.actor_user_id || asObject(input.context).actor_user_id) || null;
  const inserted = (await db.prepare(`INSERT INTO work_events (id, organization_id, branch_id, project_id, plan_id, node_id, type,
    idempotency_key, payload_json, context_json, status, attempts, visibility, actor_user_id, available_at, processed_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .run(
      id, orgId, cleanText(input.branch_id || "default") || "default", cleanText(input.project_id) || null,
      cleanText(input.plan_id) || null, cleanText(input.node_id) || null, cleanText(input.type), key,
      json(input.payload), json(input.context), options.delivered ? "completed" : "pending", visibility, actorUserId,
      cleanText(input.available_at || now), options.delivered ? createdAt : null, createdAt, now
    ));
  if (!Number(inserted.changes || 0)) {
    const concurrent = (await db.prepare("SELECT * FROM work_events WHERE organization_id = ? AND idempotency_key = ?").get(orgId, key));
    if (concurrent) return { event: eventFromRow(concurrent), created: false };
    throw new Error(`Work event id '${id}' is already in use by another organization.`);
  }
  return { event: (await readEventRecord(orgId, id)), created: true };

  }, cleanText(input.organization_id)));
}

/** How many of the organization's events are still waiting for, or being run by, a worker. */
export async function countOpenEventRecords(orgId: string) {
  const row = await getWorkDatabase().prepare("SELECT COUNT(*) AS open FROM work_events WHERE organization_id = ? AND status IN ('pending', 'processing')").get(orgId);
  return Number(asObject(row).open || 0);
}

export async function readEventRecord(orgId: string, eventId: string) {
  const row = (await getWorkDatabase().prepare("SELECT * FROM work_events WHERE organization_id = ? AND id = ?").get(orgId, eventId));
  return row ? eventFromRow(row) : null;
}

export async function listEventRecords(orgId: string, options: JsonObject = {}) {
  const where = ["organization_id = ?"];
  const params: SQLInputValue[] = [orgId];
  for (const [column, value] of [
    ["project_id", options.project_id],
    ["plan_id", options.plan_id],
    ["node_id", options.node_id],
    ["status", options.status],
    ["visibility", options.visibility],
    ["actor_user_id", options.actor_user_id],
    ["type", options.type]
  ] as const) {
    if (!cleanText(value)) continue;
    where.push(`${column} = ?`);
    params.push(cleanText(value));
  }
  if (options.no_project === true) where.push("project_id IS NULL");
  if (cleanText(options.type_prefix)) {
    where.push("type LIKE ?");
    params.push(`${cleanText(options.type_prefix)}%`);
  }
  // Cursor pagination for activity feeds: pass the oldest created_at from the
  // previous page as `before`.
  if (cleanText(options.before)) {
    where.push("created_at < ?");
    params.push(cleanText(options.before));
  }
  const limit = Math.min(500, Math.max(1, Number(options.limit || 100)));
  params.push(limit);
  return (await getWorkDatabase().prepare(`SELECT * FROM work_events WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ?`).all(...params)).map(eventFromRow);
}

/**
 * A page of the organization's activity, newest first, by a cursor that never skips events of the same millisecond
 * (docs/architecture/feed-views.md). `types` and `project_ids` (events of no project are always kept) only spare the
 * caller events it would drop; it checks each event itself.
 */
export async function pageActivityRecords(orgId: string, options: { after?: { at: string; id: string } | null; types?: string[]; actors?: string[]; project_ids?: string[] | null; only_projects?: boolean; from?: string; until?: string; limit?: number }) {
  const where = ["organization_id = ?", "visibility = 'activity'"], params: SQLInputValue[] = [orgId];
  const oneOf = (column: string, values: string[]) => { where.push(values.length ? `${column} IN (${values.map(() => "?").join(", ")})` : "1 = 0"); params.push(...values); };
  // The bound on its own is what lets the index start at the page instead of at today.
  if (options.after) { where.push("created_at <= ? AND (created_at < ? OR id < ?)"); params.push(options.after.at, options.after.at, options.after.id); }
  if (options.types) oneOf("type", options.types);
  if (options.actors) oneOf("actor_user_id", options.actors);
  if (options.project_ids && options.only_projects) oneOf("project_id", options.project_ids);
  else if (options.project_ids) { where.push(`(project_id IS NULL${options.project_ids.length ? ` OR project_id IN (${options.project_ids.map(() => "?").join(", ")})` : ""})`); params.push(...options.project_ids); }
  if (options.from) { where.push("created_at >= ?"); params.push(options.from); }
  if (options.until) { where.push("created_at < ?"); params.push(options.until); }
  params.push(Math.min(500, Math.max(1, Number(options.limit || 100))));
  return (await getWorkDatabase().prepare(`SELECT * FROM work_events WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...params)).map(eventFromRow);
}

/** A contact's history (GP-533): the activity of the projects it is linked to and its own contact events
 * (contact.created, .updated, .tagged, .merged; not the scheduler's contact.date), newest first. Contact events
 * carry no project, so they are found by the contact id in their payload (docs/optimization-backlog.md). `before`
 * pages as `listEventRecords` does; `next_before` is empty on the last page. */
export async function listContactActivityRecords(orgId: string, options: { contact_id: string; project_ids?: string[]; before?: string; limit?: number }) {
  const contactId = cleanText(options.contact_id);
  const projectIds = [...new Set((options.project_ids || []).map(cleanText).filter(Boolean))];
  const like = `%"contact_id":${JSON.stringify(contactId).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const any = ["(type LIKE 'contact.%' AND type <> 'contact.date' AND payload_json LIKE ? ESCAPE '\\')"];
  const params: SQLInputValue[] = [orgId, like];
  if (projectIds.length) {
    any.push(`(project_id IN (${projectIds.map(() => "?").join(", ")}) AND visibility = 'activity')`);
    params.push(...projectIds);
  }
  const where = ["organization_id = ?", `(${any.join(" OR ")})`];
  if (cleanText(options.before)) {
    where.push("created_at < ?");
    params.push(cleanText(options.before));
  }
  const limit = Math.min(500, Math.max(1, Number(options.limit || 100)));
  params.push(limit);
  const rows = (await getWorkDatabase().prepare(`SELECT * FROM work_events WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ?`).all(...params)).map(eventFromRow);
  // The text match finds candidates; a contact event counts only when it names exactly this contact.
  const events = rows.filter((event) => !cleanText(event.type).startsWith("contact.") || cleanText((event.payload as JsonObject)?.contact_id) === contactId);
  return { events, next_before: rows.length === limit ? cleanText(rows[rows.length - 1].created_at) : "" };
}

// ── Scope agent threads ────────────────────────────────────────────────────

export async function createAgentThread(input: JsonObject) {
  return (await getWorkDatabase().transaction(async () => {
  const db = getWorkDatabase();
  const id = cleanText(input.id) || `agent_thread_${randomUUID().replace(/-/g, "")}`;
  const now = nowIso();
  (await db.prepare(`INSERT INTO scope_agent_threads (id, organization_id, branch_id, template_id, title, status, created_by_user_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'idle', ?, ?, ?)`)
    .run(id, cleanText(input.organization_id), cleanText(input.branch_id || "default") || "default",
      cleanText(input.template_id), cleanText(input.title), cleanText(input.created_by_user_id) || null, now, now));
  return (await readAgentThread(cleanText(input.organization_id), id));

  }, cleanText(input.organization_id)));
}

export async function readAgentThread(orgId: string, threadId: string) {
  const row = (await getWorkDatabase().prepare("SELECT * FROM scope_agent_threads WHERE organization_id=? AND id=?").get(orgId, threadId));
  return row ? rowObject(row) : null;
}

export async function listAgentThreads(orgId: string, options: JsonObject = {}) {
  const where = ["organization_id = ?"];
  const params: SQLInputValue[] = [orgId];
  if (cleanText(options.template_id)) {
    where.push("template_id = ?");
    params.push(cleanText(options.template_id));
  }
  params.push(Math.min(100, Math.max(1, Number(options.limit || 50))));
  return (await getWorkDatabase().prepare(`SELECT * FROM scope_agent_threads WHERE ${where.join(" AND ")} ORDER BY updated_at DESC LIMIT ?`)
    .all(...params)).map(rowObject);
}

export async function updateAgentThread(orgId: string, threadId: string, patch: JsonObject) {
  return (await getWorkDatabase().transaction(async () => {
  const db = getWorkDatabase();
  const current = (await readAgentThread(orgId, threadId));
  if (!current) return null;
  (await db.prepare("UPDATE scope_agent_threads SET title=?, status=?, updated_at=? WHERE organization_id=? AND id=?")
    .run(cleanText(patch.title ?? current.title), cleanText(patch.status ?? current.status) || "idle", nowIso(), orgId, threadId));
  return (await readAgentThread(orgId, threadId));

  }, orgId));
}

export async function appendAgentMessage(orgId: string, threadId: string, input: JsonObject) {
  const db = getWorkDatabase();
  const id = cleanText(input.id) || `agent_message_${randomUUID().replace(/-/g, "")}`;
  const now = nowIso();
  (await db.prepare(`INSERT INTO scope_agent_messages (id, thread_id, organization_id, role, content, data_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id, threadId, orgId, cleanText(input.role) || "user", String(input.content ?? ""), json(input.data), now));
  (await db.prepare("UPDATE scope_agent_threads SET updated_at=? WHERE organization_id=? AND id=?").run(now, orgId, threadId));
  const row = (await db.prepare("SELECT * FROM scope_agent_messages WHERE id=?").get(id));
  return row ? { ...rowObject(row), data: parseJson(rowObject(row).data_json) } : null;
}

export async function listAgentMessages(orgId: string, threadId: string, options: JsonObject = {}) {
  const limit = Math.min(500, Math.max(1, Number(options.limit || 200)));
  return (await getWorkDatabase().prepare(`SELECT * FROM scope_agent_messages WHERE organization_id=? AND thread_id=?
    ORDER BY created_at ASC LIMIT ?`).all(orgId, threadId, limit))
    .map((row) => ({ ...rowObject(row), data: parseJson(rowObject(row).data_json) }));
}

export async function readCronState(orgId: string, branchId: string, ruleId: string) {
  const row = (await getWorkDatabase().prepare("SELECT * FROM automation_cron_state WHERE organization_id=? AND branch_id=? AND rule_id=?")
    .get(orgId, branchId, ruleId));
  return row ? rowObject(row) : null;
}

export async function saveCronState(orgId: string, branchId: string, ruleId: string, lastFiredAt: string) {
  return (await getWorkDatabase().transaction(async () => {
  (await getWorkDatabase().prepare(`INSERT INTO automation_cron_state (organization_id, branch_id, rule_id, last_fired_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(organization_id, branch_id, rule_id) DO UPDATE SET last_fired_at=excluded.last_fired_at, updated_at=excluded.updated_at`)
    .run(orgId, branchId, ruleId, lastFiredAt, nowIso()));

  }, orgId));
}

/** Advisory lock class ("WKEV") for one organization's turn in the event queue; see claimEvents. */
const EVENT_TURN_LOCK = 1464550742;
/** Where this process is in the round of organizations; each call carries on from where the last one stopped. */
let eventTurnCursor = "";

/** The PostgreSQL statements of claimEvents (exported so a test can check their plans). */
export function eventClaimStatements(maxAttempts = 5, typeCount?: number) {
  // EVENTS_OPEN is the predicate of work_events_turn_idx word for word (the attempts limit is a literal so the
  // planner can prove it; a limit above 5 still returns the right events, without the index).
  const EVENTS_OPEN = `(status = 'pending' OR status = 'failed' OR status = 'processing') AND attempts < ${Math.max(0, Math.floor(Number(maxAttempts) || 0))}`;
  const typeClause = typeCount === undefined ? "" : `AND w.type IN (${Array.from({ length: typeCount }, () => "?").join(",")})`;
  return {
    /** Is anything open at all? */
    open: `SELECT 1 AS open FROM work_events WHERE ${EVENTS_OPEN} LIMIT 1`,
    /**
     * The next organizations with open events after the cursor, each one index probe further (a loose index
     * scan), and this transaction's try-lock on each one's turn. Values: cursor, [bound, bound,] how many.
     */
    turns: (bounded: boolean) => `WITH RECURSIVE turn(org) AS (
      (SELECT organization_id FROM work_events WHERE ${EVENTS_OPEN} AND organization_id > ? ${bounded ? "AND organization_id <= ?" : ""}
        ORDER BY organization_id LIMIT 1)
      UNION ALL
      SELECT (SELECT organization_id FROM work_events WHERE ${EVENTS_OPEN} AND organization_id > turn.org ${bounded ? "AND organization_id <= ?" : ""}
        ORDER BY organization_id LIMIT 1) FROM turn WHERE turn.org IS NOT NULL
    )
    SELECT org, pg_try_advisory_xact_lock(${EVENT_TURN_LOCK}, hashtext(org)) AS mine FROM turn WHERE org IS NOT NULL LIMIT ?`,
    /**
     * Each locked organization's oldest claimable event, unless one of its events is being processed. A separate
     * statement from the locks on purpose: it must see what the previous holder of each lock committed.
     * Values: lease owner, lease end, now, organizations (JSON array), now, now, [types,] now, how many.
     */
    claim: `UPDATE work_events SET status='processing', attempts=attempts+1, lease_owner=?, lease_until=?, updated_at=?
    WHERE id IN (
      SELECT head.id FROM json_array_elements_text(?::json) WITH ORDINALITY AS turn(org, ord)
      CROSS JOIN LATERAL (
        SELECT w.id FROM work_events w WHERE w.organization_id = turn.org AND ${EVENTS_OPEN} AND w.available_at <= ?
          AND (w.status <> 'processing' OR w.lease_until < ?) ${typeClause}
        ORDER BY w.created_at, w.event_sequence LIMIT 1) head
      WHERE NOT EXISTS (SELECT 1 FROM work_events p WHERE p.organization_id = turn.org AND p.status = 'processing' AND p.lease_until >= ?)
      ORDER BY turn.ord LIMIT ?)
    RETURNING *`
  };
}

export async function claimNextEvent(workerId: string, maxAttempts = 5, eventTypes?: readonly string[]) {
  return (await claimEvents(workerId, 1, maxAttempts, eventTypes))[0] ?? null;
}

/**
 * Claims up to `limit` events for processing, under a 90 second lease the worker renews.
 *
 * What the engine is promised, and all it is promised: the events of one organization are handed out one at a
 * time, oldest first (created_at, then insertion order). A second event of an organization is never handed out
 * while one of its events is being processed. A failed event waiting to be retried, an event not yet available
 * and an event out of attempts do not hold back the organization's later events, as before. A plan and a node
 * belong to one organization, so their order follows.
 *
 * PostgreSQL: any number of workers, in any number of processes, claim at once. Nothing is shared between them
 * but a try-lock per organization, held only while that organization's next event is chosen: a worker that
 * finds an organization's lock taken skips it, as FOR UPDATE SKIP LOCKED would skip a row (the lock is on the
 * organization and not the row because the row behind a locked one must not be taken). Organizations take
 * turns: a call walks the organizations that have claimable events from where this process's last call stopped,
 * one event each, so an organization with a hundred thousand events waiting gets one turn per round like any
 * other. The walk and each organization's next event are index probes (work_events_turn_idx), so a claim costs
 * the same with thirty organizations or thirty thousand, and with any backlog.
 *
 * A worker that dies leaves its event `processing` with a lease that lapses; the event is then the
 * organization's oldest claimable one and is handed out again, counting another attempt, as before.
 *
 * SQLite (one process): the next event in arrival order, one per call.
 */
export async function claimEvents(workerId: string, limit: number, maxAttempts = 5, eventTypes?: readonly string[]): Promise<JsonObject[]> {
  if (eventTypes && !eventTypes.length) return [];
  const db = getWorkDatabase();
  const now = nowIso();
  const leaseUntil = new Date(Date.now() + 90_000).toISOString();
  const token = `${workerId}:${randomUUID()}`;
  const typeClause = eventTypes ? `AND type IN (${eventTypes.map(() => "?").join(",")})` : "";
  if (!db.isPostgres) {
    const claimed = await db.transaction(async () => {
      const row = (await db.prepare(`SELECT * FROM work_events WHERE attempts < ? AND available_at <= ? AND
        (status = 'pending' OR status = 'failed' OR (status = 'processing' AND lease_until < ?))
        ${typeClause}
        ORDER BY created_at ASC LIMIT 1`).get(maxAttempts, now, now, ...(eventTypes || [])));
      if (!row) return null;
      const event = eventFromRow(row);
      (await db.prepare("UPDATE work_events SET status='processing', attempts=attempts+1, lease_owner=?, lease_until=?, updated_at=? WHERE id=?")
        .run(token, leaseUntil, now, cleanText(event.id)));
      return (await readEventRecord(cleanText(event.organization_id), cleanText(event.id)));
    }, "@claim");
    return claimed ? [claimed] : [];
  }
  const wanted = Math.max(1, Math.min(500, Math.floor(Number(limit) || 1)));
  const { open, turns, claim } = eventClaimStatements(maxAttempts, eventTypes?.length);
  // Nothing open at all (the usual case): one probe and no transaction.
  if (!(await db.prepare(open).get())) return [];
  const chunk = Math.max(16, Math.min(64, wanted * 2));
  // A call stops after this many organizations had nothing to give (all waiting on a retry, or busy); the next
  // call carries on from there.
  const examineAtMost = Math.max(256, wanted * 8);
  return await db.transaction(async () => {
    const claimed: JsonObject[] = [];
    const start = eventTurnCursor;
    let cursor = start;
    let wrapped = false;
    let examined = 0;
    while (claimed.length < wanted && examined < examineAtMost) {
      const rows = wrapped
        ? await db.prepare(turns(true)).all(cursor, start, start, chunk)
        : await db.prepare(turns(false)).all(cursor, chunk);
      const orgs = rows.map((row) => String(row.org));
      const mine = rows.filter((row) => row.mine === true).map((row) => String(row.org));
      examined += orgs.length;
      if (orgs.length) cursor = orgs[orgs.length - 1]!;
      if (mine.length) {
        const events = (await db.prepare(claim).all(token, leaseUntil, now, JSON.stringify(mine), now, now, ...(eventTypes || []), now, wanted - claimed.length))
          .map(eventFromRow)
          .sort((a, b) => mine.indexOf(cleanText(a.organization_id)) - mine.indexOf(cleanText(b.organization_id)));
        claimed.push(...events);
        if (claimed.length >= wanted) {
          // A full hand: the organizations after the last one served have not had their turn; resume there.
          if (events.length) cursor = cleanText(events[events.length - 1]!.organization_id);
          break;
        }
      }
      if (orgs.length < chunk) {
        // The end of the organizations: go round to the start once, up to where this call began.
        if (wrapped || start === "") break;
        wrapped = true;
        cursor = "";
      }
    }
    eventTurnCursor = cursor;
    return claimed;
  }, `@claim:${token}`);
}

export async function renewEventLease(eventId: string, leaseOwner: string) {
  const now = nowIso();
  const result = await getWorkDatabase().prepare(`UPDATE work_events SET lease_until=?,updated_at=?
    WHERE id=? AND lease_owner=? AND status='processing' AND lease_until>?`)
    .run(new Date(Date.now() + 90_000).toISOString(), now, eventId, leaseOwner, now);
  return result.changes === 1;
}
export async function finishEventRecord(eventId: string, leaseOwner: string, error?: unknown) {
  const now = nowIso();
  const message = error ? String(error instanceof Error ? error.message : error) : "";
  const result = await getWorkDatabase().prepare(`UPDATE work_events SET status=?,processed_at=?,error=?,lease_owner=NULL,
    lease_until=NULL,available_at=?,updated_at=? WHERE id=? AND lease_owner=? AND status='processing' AND lease_until>?`)
    .run(error ? "failed" : "completed", error ? null : now, message || null,
      error ? new Date(Date.now() + 2000).toISOString() : now, now, eventId, leaseOwner, now);
  return result.changes === 1;
}

export async function beginExecutionRecord(input: JsonObject) {
  return (await getWorkDatabase().transaction(async () => {
  const db = getWorkDatabase();
  const eventId = cleanText(input.event_id);
  const bindingId = cleanText(input.binding_id);
  const leaseOwner = cleanText(input.lease_owner);
  const event = await readEventRecord(cleanText(input.organization_id), eventId);
  if (!leaseOwner || event?.lease_owner !== leaseOwner || event.status !== "processing" || cleanText(event.lease_until) <= nowIso()) throw new Error("Work event lease lost.");
  const existing = (await db.prepare("SELECT * FROM work_automation_executions WHERE event_id = ? AND binding_id = ?").get(eventId, bindingId));
  const now = nowIso();
  if (existing && (asObject(existing).status === "succeeded" || (asObject(existing).status === "running" && asObject(existing).lease_owner === leaseOwner))) return { execution: asObject(existing), execute: false };
  if (existing) {
    (await db.prepare(`UPDATE work_automation_executions SET status='running', attempts=attempts+1, input_json=?, error=NULL,
      started_at=?, updated_at=?,lease_owner=? WHERE event_id=? AND binding_id=?`).run(json(input.input), now, now, leaseOwner, eventId, bindingId));
  } else {
    const id = `work_execution_${randomUUID().replace(/-/g, "")}`;
    (await db.prepare(`INSERT INTO work_automation_executions (id, organization_id, event_id, binding_id, automation,
      status, attempts, input_json, output_json, started_at, created_at, updated_at, lease_owner)
      VALUES (?, ?, ?, ?, ?, 'running', 1, ?, '{}', ?, ?, ?, ?)`)
      .run(id, cleanText(input.organization_id), eventId, bindingId, cleanText(input.automation), json(input.input), now, now, now, leaseOwner));
  }
  return {
    execution: asObject((await db.prepare("SELECT * FROM work_automation_executions WHERE event_id = ? AND binding_id = ?").get(eventId, bindingId))),
    execute: true
  };

  }, cleanText(input.organization_id)));
}

export async function finishExecutionRecord(eventId: string, bindingId: string, leaseOwner: string, output: unknown, error?: unknown) {
  return (await getWorkDatabase().transaction(async () => {
  const now = nowIso();
  (await getWorkDatabase().prepare(`UPDATE work_automation_executions SET status=?, output_json=?, error=?, completed_at=?, updated_at=?
    WHERE event_id=? AND binding_id=? AND lease_owner=? AND EXISTS (SELECT 1 FROM work_events WHERE id=? AND lease_owner=? AND status='processing' AND lease_until>?)`).run(
      error ? "failed" : "succeeded", json(output), error ? String(error instanceof Error ? error.message : error) : null,
      now, now, eventId, bindingId, leaseOwner, eventId, leaseOwner, now
    ));

  }, `@event:${eventId}`));
}

export async function listExecutionRecords(orgId: string, options: JsonObject = {}): Promise<JsonObject[]> {
  const where = ["organization_id = ?"];
  const params: SQLInputValue[] = [orgId];
  if (cleanText(options.event_id)) {
    where.push("event_id = ?");
    params.push(cleanText(options.event_id));
  }
  return (await getWorkDatabase().prepare(`SELECT * FROM work_automation_executions WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT 500`)
    .all(...params)).map((row) => {
      const value = asObject(row);
      return { ...value, input: parseJson(value.input_json), output: parseJson(value.output_json) };
    });
}

// What automation ran, with the event that ran it: the execution log has no
// plan, node or project of its own, so every read joins its event. Filter by
// project (a lead's history) or by a period (totals); newest first.
export async function listAutomationRuns(orgId: string, options: JsonObject = {}): Promise<JsonObject[]> {
  const where = ["x.organization_id = ?"];
  const params: SQLInputValue[] = [orgId];
  if (cleanText(options.project_id)) { where.push("e.project_id = ?"); params.push(cleanText(options.project_id)); }
  if (cleanText(options.from)) { where.push("x.created_at >= ?"); params.push(cleanText(options.from)); }
  if (cleanText(options.to)) { where.push("x.created_at < ?"); params.push(cleanText(options.to)); }
  if (cleanText(options.status)) { where.push("x.status = ?"); params.push(cleanText(options.status)); }
  const automations = (Array.isArray(options.automations) ? options.automations : []).map(cleanText).filter(Boolean);
  if (automations.length) { where.push(`x.automation IN (${automations.map(() => "?").join(",")})`); params.push(...automations); }
  const slim = options.slim === true;
  const limit = Math.min(20_000, Math.max(1, Number(options.limit || 500)));
  params.push(limit);
  return (await getWorkDatabase().prepare(`SELECT x.id, x.event_id, x.binding_id, x.automation, x.status, x.error, x.created_at, x.completed_at${slim ? "" : ", x.input_json, x.output_json"},
      e.type AS event_type, e.project_id, e.plan_id, e.node_id, e.idempotency_key AS event_key
    FROM work_automation_executions x JOIN work_events e ON e.id = x.event_id
    WHERE ${where.join(" AND ")} ORDER BY x.created_at DESC LIMIT ?`).all(...params)).map((row) => {
      const value = asObject(row);
      return slim ? value : { ...value, input: parseJson(value.input_json), output: parseJson(value.output_json) };
    });
}

// Active plans whose manual stage move has not started its stage yet (metadata.manual_stage_override.start_due_at).
export async function plansAwaitingManualStageStart() {
  return (await getWorkDatabase().prepare(`SELECT * FROM work_plans WHERE status = 'active' AND metadata_json LIKE '%"start_due_at"%'`).all()).map(planFromRow);
}

// Whether a binding already ran for a work item since a time: the no-repeat check for work that was re-entered.
export async function nodeBindingRanSince(orgId: string, nodeId: string, bindingId: string, since: string) {
  return !!(await getWorkDatabase().prepare(`SELECT 1 AS found FROM work_automation_executions x JOIN work_events e ON e.id = x.event_id
    WHERE x.organization_id = ? AND e.node_id = ? AND x.binding_id = ? AND x.status = 'succeeded' AND x.created_at >= ? LIMIT 1`).get(orgId, nodeId, bindingId, since));
}

export async function dueNodeRecords(now = nowIso()) {
  return (await getWorkDatabase().prepare(`SELECT * FROM work_nodes WHERE due_at IS NOT NULL AND due_at <> '' AND due_at <= ?
    AND status NOT IN ('completed','skipped','canceled') ORDER BY due_at ASC`).all(now)).map(nodeFromRow);
}

// Open nodes that declare timers (metadata.timers). The LIKE prefilter keeps
// the scan cheap; anchor math happens in the scheduler.
export async function timerCandidateNodes() {
  return (await getWorkDatabase().prepare(`SELECT * FROM work_nodes WHERE metadata_json LIKE '%"timers"%'
    AND status NOT IN ('completed','skipped','canceled')`).all()).map(nodeFromRow);
}

// For the scheduler's tick, which looks at every due node: one query per 200
// entries instead of one per node. Keys are the organization and id joined by a newline.
function pairKey(organizationId: unknown, id: unknown) { return `${cleanText(organizationId)}\n${cleanText(id)}`; }
async function chunkedPairs(table: string, idColumn: string, select: string, pairs: Array<[string, string]>) {
  const unique = [...new Map(pairs.map((pair) => [pairKey(pair[0], pair[1]), pair])).values()];
  const rows: JsonObject[] = [];
  for (let start = 0; start < unique.length; start += 200) {
    const chunk = unique.slice(start, start + 200);
    rows.push(...(await getWorkDatabase().prepare(`SELECT organization_id, ${idColumn}${select} FROM ${table} WHERE ${chunk.map(() => `(organization_id = ? AND ${idColumn} = ?)`).join(" OR ")}`)
      .all(...chunk.flat())).map(rowObject));
  }
  return rows;
}
/** Each plan's status, as readPlanRecord(orgId, planId)?.status would give it. */
export async function readPlanStatuses(pairs: Array<[orgId: string, planId: string]>) {
  return new Map((await chunkedPairs("work_plans", "id", ", status", pairs)).map((row) => [pairKey(row.organization_id, row.id), cleanText(row.status)]));
}
/** Which of these idempotency keys already have an event (createEventRecord would only return it). */
export async function existingEventKeys(pairs: Array<[orgId: string, idempotencyKey: string]>) {
  return new Set((await chunkedPairs("work_events", "idempotency_key", "", pairs)).map((row) => pairKey(row.organization_id, row.idempotency_key)));
}
export function workPairKey(organizationId: unknown, id: unknown) { return pairKey(organizationId, id); }

export async function nodeStatusCounts(planId: string) {
  return (await getWorkDatabase().prepare("SELECT status, COUNT(*) AS count FROM work_nodes WHERE plan_id = ? GROUP BY status")
    .all(planId)).reduce<JsonObject>((output, row) => {
      const item = asObject(row);
      output[cleanText(item.status)] = Number(item.count || 0);
      return output;
    }, {});
}

export function terminalNodeStatus(status: unknown) {
  return ["completed", "skipped", "canceled"].includes(cleanText(status));
}

export function transitionTimestampPatch(status: WorkNodeStatus, now = nowIso()): JsonObject {
  if (status === "ready") return { ready_at: now };
  if (status === "active") return { started_at: now };
  if (status === "completed") return { completed_at: now };
  if (status === "skipped") return { skipped_at: now };
  if (status === "canceled") return { canceled_at: now };
  return {};
}
