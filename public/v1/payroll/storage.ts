import { randomBytes } from "node:crypto";
import path from "node:path";
import type { SQLInputValue } from "node:sqlite";
import { ensureSqlColumn, openSqlStore, type SqlStore } from "../platform/sql_store.js";

import { badRequest, conflict, notFound } from "../platform/errors.js";
import { env } from "../src/config/env.js";
import { payrollPayeeType, type PayrollLedgerEntryInput, type PayrollPayeeRef, type PayrollScheduleInput } from "./schemas.js";

export type JsonObject = Record<string, unknown>;

/**
 * Raised whenever `initializeSchema` changes. On PostgreSQL the schema is only initialized again when this number is
 * higher than the one recorded for the store, so a table dropped there stays until it is raised.
 */
// 5: payroll_settings (whether pay runs need approval). 6: payroll_export_templates (export-templates.ts).
const DATABASE_SCHEMA_VERSION = 6;
let database: SqlStore | null = null;
let databasePath = "";

export function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

export function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

export function asArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

export function nowIso() {
  return new Date().toISOString();
}

export function generatedId(prefix: string) {
  return `${prefix}_${randomBytes(9).toString("hex")}`;
}

function json(value: unknown) {
  return JSON.stringify(value ?? {});
}

function parseJson(value: unknown, fallback: unknown = {}) {
  try {
    return value ? JSON.parse(String(value)) : fallback;
  } catch {
    return fallback;
  }
}

function resolvedDatabasePath() {
  return path.resolve(process.cwd(), env.platformStorageRoot, "payroll.sqlite");
}

export async function closePayrollDatabase() {
  await database?.close(); database = null; databasePath = "";
}
export function getPayrollDatabase(): SqlStore {
  const nextPath = resolvedDatabasePath();
  if (database && databasePath === nextPath) return database;
  if (database) throw new Error("Close payroll storage before changing its directory.");
  database = openSqlStore({ id: "payroll", filename: nextPath, schemaVersion: DATABASE_SCHEMA_VERSION, initialize: initializeSchema });
  databasePath = nextPath;
  return database;
}

async function initializeSchema(db: SqlStore) {
  (await db.exec(`
    CREATE TABLE IF NOT EXISTS payroll_work_outbox (id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS payroll_settings (
      organization_id TEXT PRIMARY KEY,
      settings_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      updated_by TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS payroll_schedules (
      id TEXT NOT NULL,
      organization_id TEXT NOT NULL,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      currency TEXT NOT NULL DEFAULT 'USD',
      timezone TEXT NOT NULL DEFAULT 'UTC',
      recurrence_json TEXT NOT NULL,
      delay_json TEXT NOT NULL DEFAULT '{}',
      timing_basis TEXT NOT NULL DEFAULT 'worked',
      clawback_cap_percent DOUBLE PRECISION NOT NULL DEFAULT 100,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT,
      PRIMARY KEY (organization_id, id)
    );
    CREATE INDEX IF NOT EXISTS payroll_schedules_org_idx
      ON payroll_schedules (organization_id, status, name);

    CREATE TABLE IF NOT EXISTS payroll_ledger_entries (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      payee_type TEXT NOT NULL,
      payee_id TEXT NOT NULL,
      payee_name TEXT NOT NULL DEFAULT '',
      worker_type TEXT NOT NULL DEFAULT 'employee',
      schedule_id TEXT,
      kind TEXT NOT NULL,
      subgroup TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'accrued',
      amount_cents INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      project_id TEXT NOT NULL DEFAULT '',
      project_title TEXT NOT NULL DEFAULT '',
      worked_at TEXT,
      completed_at TEXT,
      eligible_at TEXT NOT NULL,
      source_event_id TEXT NOT NULL,
      source_trigger_id TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      voided_at TEXT
    );
    DROP INDEX IF EXISTS payroll_ledger_source_idx;
    CREATE UNIQUE INDEX IF NOT EXISTS payroll_ledger_source_trigger_idx
      ON payroll_ledger_entries (organization_id, source_event_id, source_trigger_id, payee_type, payee_id);
    CREATE INDEX IF NOT EXISTS payroll_ledger_upcoming_idx
      ON payroll_ledger_entries (organization_id, schedule_id, state, eligible_at);
    CREATE INDEX IF NOT EXISTS payroll_ledger_project_idx
      ON payroll_ledger_entries (organization_id, project_id, source_trigger_id);
    CREATE INDEX IF NOT EXISTS payroll_ledger_payee_idx
      ON payroll_ledger_entries (organization_id, payee_type, payee_id, eligible_at, id);

    CREATE TABLE IF NOT EXISTS payroll_batches (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      schedule_id TEXT NOT NULL,
      pay_date TEXT NOT NULL,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      currency TEXT NOT NULL DEFAULT 'USD',
      total_cents INTEGER NOT NULL DEFAULT 0,
      employee_total_cents INTEGER NOT NULL DEFAULT 0,
      subcontractor_total_cents INTEGER NOT NULL DEFAULT 0,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      run_at TEXT,
      paid_at TEXT,
      voided_at TEXT,
      UNIQUE (organization_id, schedule_id, pay_date),
      FOREIGN KEY (organization_id, schedule_id) REFERENCES payroll_schedules (organization_id, id)
    );
    CREATE INDEX IF NOT EXISTS payroll_batches_history_idx
      ON payroll_batches (organization_id, pay_date DESC, status);

    CREATE TABLE IF NOT EXISTS payroll_batch_items (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      organization_id TEXT NOT NULL,
      payee_type TEXT NOT NULL,
      payee_id TEXT NOT NULL,
      payee_name TEXT NOT NULL DEFAULT '',
      worker_type TEXT NOT NULL DEFAULT 'employee',
      status TEXT NOT NULL DEFAULT 'draft',
      gross_cents INTEGER NOT NULL DEFAULT 0,
      commission_cents INTEGER NOT NULL DEFAULT 0,
      deduction_cents INTEGER NOT NULL DEFAULT 0,
      net_cents INTEGER NOT NULL DEFAULT 0,
      subgroup_totals_json TEXT NOT NULL DEFAULT '{}',
      payment_reference TEXT NOT NULL DEFAULT '',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      run_at TEXT,
      paid_at TEXT,
      UNIQUE (batch_id, payee_type, payee_id),
      FOREIGN KEY (batch_id) REFERENCES payroll_batches (id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS payroll_batch_items_payee_idx
      ON payroll_batch_items (organization_id, payee_type, payee_id, paid_at DESC);

    CREATE TABLE IF NOT EXISTS payroll_allocations (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      batch_item_id TEXT NOT NULL,
      ledger_entry_id TEXT NOT NULL,
      applied_cents INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (batch_item_id, ledger_entry_id),
      FOREIGN KEY (batch_id) REFERENCES payroll_batches (id) ON DELETE CASCADE,
      FOREIGN KEY (batch_item_id) REFERENCES payroll_batch_items (id) ON DELETE CASCADE,
      FOREIGN KEY (ledger_entry_id) REFERENCES payroll_ledger_entries (id)
    );
    CREATE INDEX IF NOT EXISTS payroll_allocations_ledger_idx
      ON payroll_allocations (organization_id, ledger_entry_id);

    CREATE TABLE IF NOT EXISTS payroll_artifacts (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      batch_id TEXT NOT NULL DEFAULT '',
      artifact_type TEXT NOT NULL,
      report_type TEXT NOT NULL,
      file_name TEXT NOT NULL,
      content_type TEXT NOT NULL,
      content_blob ${db.isPostgres ? "BYTEA" : "BLOB"} NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS payroll_artifacts_org_idx
      ON payroll_artifacts (organization_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS payroll_artifacts_batch_idx
      ON payroll_artifacts (organization_id, batch_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS payroll_export_templates (
      id TEXT NOT NULL,
      organization_id TEXT NOT NULL,
      name TEXT NOT NULL,
      based_on TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      definition_json TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (organization_id, id)
    );
  `));
  await ensureSqlColumn(db, "payroll_work_outbox", "state", "TEXT NOT NULL DEFAULT 'pending'");
  await ensureSqlColumn(db, "payroll_work_outbox", "retry_at", "TEXT NOT NULL DEFAULT ''");
  await ensureSqlColumn(db, "payroll_work_outbox", "attempts", "INTEGER NOT NULL DEFAULT 0");
  await ensureSqlColumn(db, "payroll_work_outbox", "last_error", "TEXT NOT NULL DEFAULT ''");
  // Project payee roles were replaced by assignee fields on the project; see docs/architecture/pay-rules.md.
  await db.exec("DROP TABLE IF EXISTS payroll_project_payees");
  // Pay schedule policies were replaced by schedule choices on pay defaults and pay setups; see docs/architecture/pay-rules.md.
  await db.exec("DROP TABLE IF EXISTS payroll_policies");
  await db.exec("CREATE INDEX IF NOT EXISTS payroll_work_outbox_due_idx ON payroll_work_outbox(state, retry_at, created_at)");
}

/**
 * The organization's payroll settings. `approval_required`: a pay run is approved by named approvers and made final
 * before it is marked run or paid. On unless the organization turned it off, so organizations that existed before the
 * setting keep the approval step.
 */
export async function readPayrollSettings(orgId: string) {
  const row = asObject(await getPayrollDatabase().prepare("SELECT settings_json, revision, updated_by, updated_at FROM payroll_settings WHERE organization_id=?").get(orgId));
  const stored = asObject(parseJson(row.settings_json));
  return { approval_required: stored.approval_required !== false, revision: Number(row.revision || 0), updated_by: cleanText(row.updated_by), updated_at: cleanText(row.updated_at) };
}

export async function savePayrollSettings(orgId: string, input: { approval_required: boolean; expected_revision?: number }, actorUserId = "") {
  return (await withPayrollTransaction(async (db) => {
    const current = await readPayrollSettings(orgId);
    if (input.expected_revision !== undefined && input.expected_revision !== current.revision) {
      throw conflict("payroll_settings_revision_conflict", "Payroll settings changed elsewhere. Reload and try again.", { current_revision: current.revision });
    }
    const now = nowIso();
    const settings = JSON.stringify({ approval_required: input.approval_required });
    await db.prepare(`INSERT INTO payroll_settings (organization_id, settings_json, revision, updated_by, updated_at) VALUES (?, ?, 1, ?, ?)
      ON CONFLICT(organization_id) DO UPDATE SET settings_json=excluded.settings_json, revision=payroll_settings.revision+1, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
      .run(orgId, settings, actorUserId, now);
    return readPayrollSettings(orgId);
  }, orgId));
}

/** lockKey: the organization the work belongs to (see lockStore in platform/sql_store.ts). */
export async function withPayrollTransaction<T>(operation: (db: SqlStore) => T | Promise<T>, lockKey: string): Promise<T> {
  return (await getPayrollDatabase().transaction(operation, lockKey));
}

function scheduleView(rowValue: unknown) {
  const row = asObject(rowValue);
  return {
    id: cleanText(row.id),
    organization_id: cleanText(row.organization_id),
    name: cleanText(row.name),
    status: cleanText(row.status || "active"),
    currency: cleanText(row.currency || "USD"),
    timezone: cleanText(row.timezone || "UTC"),
    recurrence: asObject(parseJson(row.recurrence_json)),
    delay: asObject(parseJson(row.delay_json)),
    timing_basis: cleanText(row.timing_basis || "worked"),
    clawback_cap_percent: Number(row.clawback_cap_percent ?? 100),
    metadata: asObject(parseJson(row.metadata_json)),
    revision: Number(row.revision || 1),
    created_at: cleanText(row.created_at),
    updated_at: cleanText(row.updated_at),
    archived_at: cleanText(row.archived_at)
  };
}

export async function readPayrollSchedule(orgId: string, scheduleId: string) {
  const row = (await getPayrollDatabase().prepare("SELECT * FROM payroll_schedules WHERE organization_id=? AND id=?").get(orgId, scheduleId));
  if (!row) throw notFound("payroll_schedule_not_found", "That pay schedule is no longer there. Reload the page.");
  return scheduleView(row);
}

export async function listPayrollSchedules(orgId: string, includeArchived = false) {
  const rows = includeArchived
    ? (await getPayrollDatabase().prepare("SELECT * FROM payroll_schedules WHERE organization_id=? ORDER BY status ASC, name ASC").all(orgId))
    : (await getPayrollDatabase().prepare("SELECT * FROM payroll_schedules WHERE organization_id=? AND status<>'archived' ORDER BY name ASC").all(orgId));
  return rows.map(scheduleView);
}

export async function createPayrollSchedule(orgId: string, input: PayrollScheduleInput) {
  return (await getPayrollDatabase().transaction(async () => {
  const id = cleanText(asObject(input).id) || generatedId("pay_schedule");
  const now = nowIso();
  try {
    (await getPayrollDatabase().prepare(`INSERT INTO payroll_schedules
      (id, organization_id, name, status, currency, timezone, recurrence_json, delay_json, timing_basis, clawback_cap_percent,
       metadata_json, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
      .run(id, orgId, input.name, input.status || "active", cleanText(input.currency || "USD").toUpperCase(), input.timezone || "UTC",
        json(input.recurrence), json(input.delay || {}), input.timing_basis || "worked", Number(input.clawback_cap_percent ?? 100),
        json(input.metadata || {}), now, now));
  } catch (error) {
    if (String(error).includes("UNIQUE constraint failed")) throw conflict("payroll_schedule_exists", `Payroll schedule '${id}' already exists.`);
    throw error;
  }
  return (await readPayrollSchedule(orgId, id));

  }, orgId));
}

export async function patchPayrollSchedule(orgId: string, scheduleId: string, input: JsonObject) {
  return (await getPayrollDatabase().transaction(async () => {
  const current = (await readPayrollSchedule(orgId, scheduleId));
  if (Number(input.expected_revision || 0) !== current.revision) {
    throw conflict("payroll_schedule_revision_conflict", "Someone changed this pay schedule. Reload and try again.", { current_revision: current.revision });
  }
  const next = { ...current, ...input };
  const status = cleanText(next.status || "active");
  (await getPayrollDatabase().prepare(`UPDATE payroll_schedules SET name=?, status=?, currency=?, timezone=?, recurrence_json=?, delay_json=?,
    timing_basis=?, clawback_cap_percent=?, metadata_json=?, revision=revision+1, updated_at=?, archived_at=?
    WHERE organization_id=? AND id=?`)
    .run(cleanText(next.name), status, cleanText(next.currency || "USD").toUpperCase(), cleanText(next.timezone || "UTC"),
      json(next.recurrence), json(next.delay), cleanText(next.timing_basis || "worked"), Number(next.clawback_cap_percent ?? 100),
      json(next.metadata), nowIso(), status === "archived" ? nowIso() : null, orgId, scheduleId));
  return (await readPayrollSchedule(orgId, scheduleId));

  }, orgId));
}

export async function archivePayrollSchedule(orgId: string, scheduleId: string, expectedRevision: number) {
  return (await patchPayrollSchedule(orgId, scheduleId, { expected_revision: expectedRevision, status: "archived" }));
}

function ledgerEntryView(rowValue: unknown) {
  const row = asObject(rowValue);
  const amountCents = Number(row.amount_cents || 0);
  const appliedCents = Number(row.applied_cents || 0);
  return {
    id: cleanText(row.id),
    organization_id: cleanText(row.organization_id),
    payee: {
      type: cleanText(row.payee_type),
      id: cleanText(row.payee_id),
      name: cleanText(row.payee_name),
      worker_type: cleanText(row.worker_type)
    },
    schedule_id: cleanText(row.schedule_id),
    kind: cleanText(row.kind),
    subgroup: cleanText(row.subgroup),
    state: cleanText(row.state),
    amount_cents: amountCents,
    applied_cents: appliedCents,
    remaining_cents: amountCents - appliedCents,
    currency: cleanText(row.currency || "USD"),
    project_id: cleanText(row.project_id),
    project_title: cleanText(row.project_title),
    worked_at: cleanText(row.worked_at),
    completed_at: cleanText(row.completed_at),
    eligible_at: cleanText(row.eligible_at),
    source_event_id: cleanText(row.source_event_id),
    source_trigger_id: cleanText(row.source_trigger_id),
    description: cleanText(row.description),
    metadata: asObject(parseJson(row.metadata_json)),
    revision: Number(row.revision || 1),
    created_at: cleanText(row.created_at),
    updated_at: cleanText(row.updated_at),
    voided_at: cleanText(row.voided_at)
  };
}

// The allocation index starts with the organization: without it in the match, Postgres reads every allocation there is for each entry.
function ledgerSelect() {
  return `SELECT l.*, COALESCE((SELECT SUM(a.applied_cents) FROM payroll_allocations a
    JOIN payroll_batches b ON b.id=a.batch_id WHERE a.organization_id=l.organization_id AND a.ledger_entry_id=l.id AND b.status<>'void'), 0) AS applied_cents
    FROM payroll_ledger_entries l`;
}

export async function readPayrollLedgerEntry(orgId: string, entryId: string) {
  const row = (await getPayrollDatabase().prepare(`${ledgerSelect()} WHERE l.organization_id=? AND l.id=?`).get(orgId, entryId));
  if (!row) throw notFound("payroll_ledger_entry_not_found", "That earning is no longer there. Reload the page.");
  return ledgerEntryView(row);
}

export async function findPayrollLedgerSourceEntries(orgId: string, sourceEventId: string) {
  return (await getPayrollDatabase().prepare(`${ledgerSelect()} WHERE l.organization_id=? AND l.source_event_id=? ORDER BY l.created_at, l.id`)
    .all(orgId, sourceEventId)).map(ledgerEntryView);
}

function ledgerConditions(orgId: string, options: JsonObject) {
  const conditions = ["l.organization_id=?"];
  const params: SQLInputValue[] = [orgId];
  const mapping: Array<[string, string]> = [
    ["schedule_id", "l.schedule_id"], ["state", "l.state"], ["kind", "l.kind"], ["subgroup", "l.subgroup"], ["project_id", "l.project_id"],
    ["payee_id", "l.payee_id"], ["payee_type", "l.payee_type"], ["source_event_id", "l.source_event_id"]
  ];
  for (const [key, column] of mapping) {
    const value = cleanText(options[key]);
    if (value) { conditions.push(`${column}=?`); params.push(value); }
  }
  if (cleanText(options.eligible_through)) { conditions.push("l.eligible_at<=?"); params.push(cleanText(options.eligible_through)); }
  if (cleanText(options.eligible_from)) { conditions.push("l.eligible_at>=?"); params.push(cleanText(options.eligible_from)); }
  // Whole eligible days (YYYY-MM-DD), the way the earnings reports and exports compare them.
  if (cleanText(options.eligible_day_from)) { conditions.push("substr(l.eligible_at, 1, 10)>=?"); params.push(cleanText(options.eligible_day_from)); }
  if (cleanText(options.eligible_day_through)) { conditions.push("substr(l.eligible_at, 1, 10)<=?"); params.push(cleanText(options.eligible_day_through)); }
  // Only entries whose metadata names this key: narrows a long ledger in the database; the caller still checks the value.
  if (cleanText(options.metadata_key)) { conditions.push("l.metadata_json LIKE ?"); params.push(`%"${cleanText(options.metadata_key)}"%`); }
  if (options.exclude_projected === true) conditions.push("l.state<>'projected'");
  if (options.exclude_void === true) conditions.push("l.state<>'void'");
  if (options.unassigned_only === true) conditions.push("(l.schedule_id IS NULL OR l.schedule_id='')");
  const excludedSchedules = [...new Set(asArray(options.exclude_schedule_ids).map(cleanText).filter(Boolean))];
  if (excludedSchedules.length) {
    conditions.push(`(l.schedule_id IS NULL OR l.schedule_id NOT IN (${excludedSchedules.map(() => "?").join(",")}))`);
    params.push(...excludedSchedules);
  }
  if (options.open_only === true || cleanText(options.open_only) === "1") {
    conditions.push(`l.state<>'void' AND (l.amount_cents - COALESCE((SELECT SUM(a2.applied_cents) FROM payroll_allocations a2
      JOIN payroll_batches b2 ON b2.id=a2.batch_id WHERE a2.organization_id=l.organization_id AND a2.ledger_entry_id=l.id AND b2.status<>'void'), 0)) <> 0`);
  }
  return { conditions, params };
}

/** One page of the ledger, oldest eligible first (`limit` at most 5,000, with `offset`). For a complete read use listAllPayrollLedgerEntries. */
export async function listPayrollLedgerEntries(orgId: string, options: JsonObject = {}) {
  const { conditions, params } = ledgerConditions(orgId, options);
  const limit = Math.max(1, Math.min(5000, Math.floor(Number(options.limit || 500))));
  params.push(limit, Math.max(0, Math.floor(Number(options.offset || 0))));
  return (await getPayrollDatabase().prepare(`${ledgerSelect()} WHERE ${conditions.join(" AND ")} ORDER BY l.eligible_at ASC, l.created_at ASC, l.id ASC LIMIT ? OFFSET ?`)
    .all(...params)).map(ledgerEntryView);
}

const LEDGER_READ_PAGE = 2000;

/**
 * Every ledger entry the filters match, oldest eligible first. Money totals and pay runs must not stop at a row
 * cap, so this reads on (by the sort key, not an offset) until the ledger has no more; narrow it with the filters.
 */
export async function listAllPayrollLedgerEntries(orgId: string, options: JsonObject = {}) {
  const pageSize = Math.max(1, Math.min(5000, Math.floor(Number(options.page_size || LEDGER_READ_PAGE))));
  const entries: ReturnType<typeof ledgerEntryView>[] = [];
  let after: { eligible_at: string; created_at: string; id: string } | null = null;
  for (;;) {
    const { conditions, params } = ledgerConditions(orgId, options);
    if (after) {
      conditions.push("(l.eligible_at>? OR (l.eligible_at=? AND (l.created_at>? OR (l.created_at=? AND l.id>?))))");
      params.push(after.eligible_at, after.eligible_at, after.created_at, after.created_at, after.id);
    }
    params.push(pageSize);
    const page = (await getPayrollDatabase().prepare(`${ledgerSelect()} WHERE ${conditions.join(" AND ")} ORDER BY l.eligible_at ASC, l.created_at ASC, l.id ASC LIMIT ?`)
      .all(...params)).map(ledgerEntryView);
    entries.push(...page);
    const last = page.at(-1);
    if (page.length < pageSize || !last) return entries;
    after = { eligible_at: last.eligible_at, created_at: last.created_at, id: last.id };
  }
}

/**
 * Accrued ledger amounts summed in the database, one row per project, kind, subgroup and payee. Project cost
 * figures (commissions and labor accrued) read these, so they are complete however long the ledger is. Each row
 * has the shape of a ledger entry plus `entry_count`, the number of entries it stands for.
 */
export async function listPayrollProjectAccruals(orgId: string, options: JsonObject = {}) {
  const conditions = ["organization_id=?", "state='accrued'", "project_id<>''"];
  const params: SQLInputValue[] = [orgId];
  if (cleanText(options.project_id)) { conditions.push("project_id=?"); params.push(cleanText(options.project_id)); }
  return (await getPayrollDatabase().prepare(`SELECT project_id, kind, subgroup, payee_type, payee_id,
      SUM(amount_cents) AS amount_cents, COUNT(*) AS entry_count
    FROM payroll_ledger_entries WHERE ${conditions.join(" AND ")}
    GROUP BY project_id, kind, subgroup, payee_type, payee_id
    ORDER BY project_id, kind, subgroup, payee_type, payee_id`).all(...params)).map((rowValue) => {
    const row = asObject(rowValue);
    return {
      project_id: cleanText(row.project_id), kind: cleanText(row.kind), subgroup: cleanText(row.subgroup), state: "accrued",
      payee: { type: cleanText(row.payee_type), id: cleanText(row.payee_id) },
      amount_cents: Number(row.amount_cents || 0), entry_count: Number(row.entry_count || 0)
    } as JsonObject;
  });
}

/**
 * What payroll adds to jobs, by project, kind and day, summed in the database: earned (`accrued`) and still expected
 * (`projected`). The money figures are built on this (financials/facts.ts).
 */
export async function listPayrollProjectCosts(orgId: string, projectId = "") {
  const rows = await getPayrollDatabase().prepare(`SELECT project_id, kind, subgroup, state,
      substr(COALESCE(NULLIF(completed_at,''), NULLIF(worked_at,''), eligible_at), 1, 10) AS day, SUM(amount_cents) AS amount_cents
    FROM payroll_ledger_entries WHERE organization_id=? AND state IN ('accrued','projected') AND ${projectId ? "project_id=?" : "project_id<>''"}
    GROUP BY 1,2,3,4,5 ORDER BY 1,2,3,4,5`).all(orgId, ...(projectId ? [projectId] : []));
  return rows.map((value) => {
    const row = asObject(value);
    return { project_id: cleanText(row.project_id), kind: cleanText(row.kind), subgroup: cleanText(row.subgroup), state: cleanText(row.state), day: cleanText(row.day), amount_cents: Number(row.amount_cents || 0) };
  });
}

function normalizedEarningsPayees(payees: PayrollPayeeRef[]) {
  const seen = new Set<string>();
  return payees.map((payee) => ({
    type: payrollPayeeType(payee.type),
    id: cleanText(payee.id),
    name: cleanText(payee.name),
    worker_type: ["subcontractor", "independent_contractor"].includes(cleanText(payee.worker_type))
      ? cleanText(payee.worker_type) as PayrollPayeeRef["worker_type"] : "employee"
  } as PayrollPayeeRef)).filter((payee) => {
    const key = `${payee.type}:${payee.id}`;
    if (!payee.id || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function earningsPayeeCondition(alias: string, payees: PayrollPayeeRef[], params: SQLInputValue[]) {
  const conditions = payees.map((payee) => {
    params.push(payee.type, payee.id);
    return `(${alias}.payee_type=? AND ${alias}.payee_id=?)`;
  });
  return `(${conditions.join(" OR ")})`;
}

/**
 * Fetches the ledger and payment records used by self-service earnings views.
 * All requested payees are resolved in one ledger query and one payment query;
 * callers are responsible for authorizing the requested subjects.
 */
export async function listPayrollEarningsRecords(orgId: string, payeeValues: PayrollPayeeRef[], options: JsonObject = {}) {
  const payees = normalizedEarningsPayees(payeeValues);
  if (!payees.length) throw badRequest("payroll_payee_required", "At least one payroll payee is required.");
  if (payees.length > 100) throw badRequest("payroll_payee_limit", "At most 100 payroll payees can be requested at once.");

  const projectId = cleanText(options.project_id);
  const from = cleanText(options.from || options.eligible_from);
  const through = cleanText(options.through || options.to || options.eligible_through);
  const includeProjected = options.include_projected !== false && cleanText(options.include_projected) !== "0";
  const entryLimit = Math.max(1, Math.min(10_000, Math.floor(Number(options.entry_limit || options.limit || 2_000))));
  const paymentLimit = Math.max(1, Math.min(2_000, Math.floor(Number(options.payment_limit || options.limit || 500))));

  const entryConditions = ["l.organization_id=?", "l.state<>'void'"];
  const entryParams: SQLInputValue[] = [orgId];
  entryConditions.push(earningsPayeeCondition("l", payees, entryParams));
  if (!includeProjected) entryConditions.push("l.state<>'projected'");
  if (projectId) { entryConditions.push("l.project_id=?"); entryParams.push(projectId); }
  if (from) { entryConditions.push("l.eligible_at>=?"); entryParams.push(from); }
  if (through) { entryConditions.push("l.eligible_at<=?"); entryParams.push(/^\d{4}-\d{2}-\d{2}$/.test(through) ? `${through}T23:59:59.999Z` : through); }
  entryParams.push(entryLimit + 1);
  const entryRows = (await getPayrollDatabase().prepare(`${ledgerSelect()} WHERE ${entryConditions.join(" AND ")}
    ORDER BY l.eligible_at DESC, l.created_at DESC, l.id DESC LIMIT ?`).all(...entryParams));
  const entriesTruncated = entryRows.length > entryLimit;
  const entries = entryRows.slice(0, entryLimit).map(ledgerEntryView);

  const paymentConditions = ["i.organization_id=?", "b.status<>'void'"];
  const paymentParams: SQLInputValue[] = [orgId];
  paymentConditions.push(earningsPayeeCondition("i", payees, paymentParams));
  if (projectId) {
    paymentConditions.push(`EXISTS (SELECT 1 FROM payroll_allocations project_allocation
      JOIN payroll_ledger_entries project_entry ON project_entry.id=project_allocation.ledger_entry_id
      WHERE project_allocation.batch_item_id=i.id AND project_entry.project_id=?)`);
    paymentParams.push(projectId);
  }
  if (from) { paymentConditions.push("b.pay_date>=?"); paymentParams.push(from.slice(0, 10)); }
  if (through) { paymentConditions.push("b.pay_date<=?"); paymentParams.push(through.slice(0, 10)); }
  paymentParams.push(paymentLimit + 1);
  const paymentRows = (await getPayrollDatabase().prepare(`SELECT i.*, b.schedule_id, b.pay_date, b.period_start, b.period_end,
      b.status AS batch_status, b.currency AS batch_currency, b.metadata_json AS batch_metadata_json, s.name AS schedule_name
    FROM payroll_batch_items i
    JOIN payroll_batches b ON b.id=i.batch_id AND b.organization_id=i.organization_id
    LEFT JOIN payroll_schedules s ON s.organization_id=b.organization_id AND s.id=b.schedule_id
    WHERE ${paymentConditions.join(" AND ")}
    ORDER BY b.pay_date DESC, i.created_at DESC, i.id DESC LIMIT ?`).all(...paymentParams));
  const paymentsTruncated = paymentRows.length > paymentLimit;
  const selectedPaymentRows = paymentRows.slice(0, paymentLimit);
  const itemIds = selectedPaymentRows.map((row) => cleanText(asObject(row).id));
  const allocationsByItem = new Map<string, JsonObject[]>();
  if (itemIds.length) {
    const allocationParams: SQLInputValue[] = [orgId, ...itemIds];
    const allocationConditions = ["a.organization_id=?", `a.batch_item_id IN (${itemIds.map(() => "?").join(",")})`];
    if (projectId) { allocationConditions.push("l.project_id=?"); allocationParams.push(projectId); }
    const allocationRows = (await getPayrollDatabase().prepare(`SELECT a.batch_item_id, a.ledger_entry_id, a.applied_cents,
        l.project_id, l.project_title, l.kind, l.subgroup, l.description, l.eligible_at
      FROM payroll_allocations a
      JOIN payroll_ledger_entries l ON l.id=a.ledger_entry_id
      WHERE ${allocationConditions.join(" AND ")}
      ORDER BY a.batch_item_id, l.eligible_at, l.created_at, l.id`).all(...allocationParams));
    for (const rowValue of allocationRows) {
      const row = asObject(rowValue);
      const itemId = cleanText(row.batch_item_id);
      const allocation = {
        ledger_entry_id: cleanText(row.ledger_entry_id),
        amount_cents: Number(row.applied_cents || 0),
        project_id: cleanText(row.project_id),
        project_title: cleanText(row.project_title),
        kind: cleanText(row.kind),
        subgroup: cleanText(row.subgroup),
        description: cleanText(row.description),
        eligible_at: cleanText(row.eligible_at)
      };
      allocationsByItem.set(itemId, [...(allocationsByItem.get(itemId) || []), allocation]);
    }
  }
  const payments = selectedPaymentRows.map((rowValue) => {
    const row = asObject(rowValue);
    return {
      ...batchItemView(row),
      batch_status: cleanText(row.batch_status),
      run_type: runTypeOf(parseJson(row.batch_metadata_json)),
      pay_date: cleanText(row.pay_date),
      period_start: cleanText(row.period_start),
      period_end: cleanText(row.period_end),
      currency: cleanText(row.batch_currency || "USD"),
      schedule: { id: cleanText(row.schedule_id), name: cleanText(row.schedule_name) },
      allocations: allocationsByItem.get(cleanText(row.id)) || []
    };
  });

  return {
    payees,
    entries,
    payments,
    filters: { project_id: projectId, from, through, include_projected: includeProjected },
    truncated: entriesTruncated || paymentsTruncated,
    entries_truncated: entriesTruncated,
    payments_truncated: paymentsTruncated
  };
}

export async function upsertPayrollLedgerEntry(orgId: string, input: PayrollLedgerEntryInput & JsonObject) {
  return (await getPayrollDatabase().transaction(async () => {
  const payee = input.payee;
  const existing = (await getPayrollDatabase().prepare(`SELECT id, state FROM payroll_ledger_entries
    WHERE organization_id=? AND source_event_id=? AND source_trigger_id=? AND payee_type=? AND payee_id=?`)
    .get(orgId, input.source_event_id, cleanText(input.source_trigger_id), payee.type, payee.id));
  const existingValue = asObject(existing);
  const now = nowIso();
  if (cleanText(existingValue.id)) {
    const existingState = cleanText(existingValue.state);
    if (existingState === "accrued" && input.state === "projected") return (await readPayrollLedgerEntry(orgId, cleanText(existingValue.id)));
    if (existingState === "accrued") {
      const current = (await readPayrollLedgerEntry(orgId, cleanText(existingValue.id)));
      const retryIsIdentical = current.amount_cents === input.amount_cents
        && current.kind === input.kind
        && current.schedule_id === cleanText(input.schedule_id)
        && current.eligible_at === cleanText(input.eligible_at)
        && cleanText(input.state || "accrued") === "accrued";
      if (retryIsIdentical) return current;
      throw conflict("payroll_ledger_entry_immutable", "Accrued payroll ledger entries are immutable; append an adjustment or clawback instead.");
    }
    if (existingState === "void") throw conflict("payroll_ledger_entry_immutable", "Voided payroll ledger entries are immutable.");
    (await getPayrollDatabase().prepare(`UPDATE payroll_ledger_entries SET payee_name=?, worker_type=?, schedule_id=?, kind=?, subgroup=?, state=?,
      amount_cents=?, currency=?, project_id=?, project_title=?, worked_at=?, completed_at=?, eligible_at=?, source_trigger_id=?, description=?,
      metadata_json=?, revision=revision+1, updated_at=?, voided_at=? WHERE organization_id=? AND id=?`)
      .run(cleanText(payee.name), cleanText(payee.worker_type || (payee.type === "organization_connection" ? "subcontractor" : "employee")),
        cleanText(input.schedule_id) || null, input.kind, cleanText(input.subgroup || input.kind), input.state || "accrued", input.amount_cents,
        cleanText(input.currency || "USD").toUpperCase(), cleanText(input.project_id), cleanText(input.project_title), cleanText(input.worked_at) || null,
        cleanText(input.completed_at) || null, cleanText(input.eligible_at), cleanText(input.source_trigger_id), cleanText(input.description),
        json(input.metadata || {}), now, input.state === "void" ? now : null, orgId, cleanText(existingValue.id)));
    return (await readPayrollLedgerEntry(orgId, cleanText(existingValue.id)));
  }
  const id = cleanText(input.id) || generatedId("pay_entry");
  (await getPayrollDatabase().prepare(`INSERT INTO payroll_ledger_entries
    (id, organization_id, payee_type, payee_id, payee_name, worker_type, schedule_id, kind, subgroup, state, amount_cents, currency,
     project_id, project_title, worked_at, completed_at, eligible_at, source_event_id, source_trigger_id, description, metadata_json,
     revision, created_at, updated_at, voided_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`)
    .run(id, orgId, payee.type, payee.id, cleanText(payee.name), cleanText(payee.worker_type || (payee.type === "organization_connection" ? "subcontractor" : "employee")),
      cleanText(input.schedule_id) || null, input.kind, cleanText(input.subgroup || input.kind), input.state || "accrued", input.amount_cents,
      cleanText(input.currency || "USD").toUpperCase(), cleanText(input.project_id), cleanText(input.project_title), cleanText(input.worked_at) || null,
      cleanText(input.completed_at) || null, cleanText(input.eligible_at), input.source_event_id, cleanText(input.source_trigger_id),
      cleanText(input.description), json(input.metadata || {}), now, now, input.state === "void" ? now : null));
  return (await readPayrollLedgerEntry(orgId, id));

  }, orgId));
}

/**
 * The one change an accrued entry takes: from no pay schedule to one. An entry already on a schedule, or that any pay
 * run has ever taken, is left as it is, whatever was read before. Returns how many moved.
 */
export async function putPayrollEntriesOnSchedule(orgId: string, moves: { id: string; schedule_id: string; metadata: JsonObject }[]): Promise<number> {
  return withPayrollTransaction(async (db) => {
    const now = nowIso();
    let moved = 0;
    for (const move of moves) moved += Number((await db.prepare(`UPDATE payroll_ledger_entries SET schedule_id=?, metadata_json=?, revision=revision+1, updated_at=?
      WHERE organization_id=? AND id=? AND state='accrued' AND (schedule_id IS NULL OR schedule_id='')
        AND NOT EXISTS (SELECT 1 FROM payroll_allocations a WHERE a.organization_id=payroll_ledger_entries.organization_id AND a.ledger_entry_id=payroll_ledger_entries.id)`)
      .run(move.schedule_id, json(move.metadata), now, orgId, move.id)).changes);
    return moved;
  }, orgId);
}

export async function voidPayrollLedgerEntry(orgId: string, entryId: string, metadataPatch: JsonObject = {}) {
  return (await getPayrollDatabase().transaction(async () => {
  const current = (await readPayrollLedgerEntry(orgId, entryId));
  if (current.applied_cents !== 0) throw badRequest("payroll_entry_already_allocated", "A pay run already has this, so it cannot be removed. Add a correction instead.");
  const now = nowIso();
  (await getPayrollDatabase().prepare("UPDATE payroll_ledger_entries SET state='void', metadata_json=?, voided_at=?, updated_at=?, revision=revision+1 WHERE organization_id=? AND id=?")
    .run(json({ ...asObject(current.metadata), ...metadataPatch }), now, now, orgId, entryId));
  return (await readPayrollLedgerEntry(orgId, entryId));

  }, orgId));
}

const runTypeOf = (metadata: unknown) => cleanText(asObject(metadata).run_type || "regular");
function batchView(rowValue: unknown) {
  const row = asObject(rowValue);
  const metadata = asObject(parseJson(row.metadata_json));
  return {
    id: cleanText(row.id), organization_id: cleanText(row.organization_id), schedule_id: cleanText(row.schedule_id),
    pay_date: cleanText(row.pay_date), period_start: cleanText(row.period_start), period_end: cleanText(row.period_end),
    status: cleanText(row.status), currency: cleanText(row.currency || "USD"), total_cents: Number(row.total_cents || 0),
    employee_total_cents: Number(row.employee_total_cents || 0), subcontractor_total_cents: Number(row.subcontractor_total_cents || 0),
    metadata, run_type: runTypeOf(metadata), approval: asObject(metadata.approval),
    revision: Number(row.revision || 1), created_by: cleanText(row.created_by),
    created_at: cleanText(row.created_at), updated_at: cleanText(row.updated_at), run_at: cleanText(row.run_at),
    paid_at: cleanText(row.paid_at), voided_at: cleanText(row.voided_at)
  };
}

function batchItemView(rowValue: unknown) {
  const row = asObject(rowValue);
  return {
    id: cleanText(row.id), batch_id: cleanText(row.batch_id), organization_id: cleanText(row.organization_id),
    payee: { type: cleanText(row.payee_type), id: cleanText(row.payee_id), name: cleanText(row.payee_name), worker_type: cleanText(row.worker_type) },
    status: cleanText(row.status), gross_cents: Number(row.gross_cents || 0), commission_cents: Number(row.commission_cents || 0),
    deduction_cents: Number(row.deduction_cents || 0), net_cents: Number(row.net_cents || 0),
    subgroup_totals: asObject(parseJson(row.subgroup_totals_json)), payment_reference: cleanText(row.payment_reference),
    metadata: asObject(parseJson(row.metadata_json)), revision: Number(row.revision || 1), created_at: cleanText(row.created_at),
    updated_at: cleanText(row.updated_at), run_at: cleanText(row.run_at), paid_at: cleanText(row.paid_at)
  };
}

const BATCH_READ_CHUNK = 500;
type BatchItemEntry = ReturnType<typeof ledgerEntryView> & { allocation_cents: number };
type BatchItem = ReturnType<typeof batchItemView> & { entries: BatchItemEntry[]; entry_count?: number };

/** Items and their ledger entries for many pay runs in two queries per 500 ids, instead of one per run and per item. */
async function withPayrollBatchItems(orgId: string, batches: ReturnType<typeof batchView>[], withoutEntries = false) {
  type Item = BatchItem;
  const itemsByBatch = new Map<string, Item[]>();
  const itemsById = new Map<string, Item>();
  const batchIds = batches.map((batch) => batch.id);
  for (let start = 0; start < batchIds.length; start += BATCH_READ_CHUNK) {
    const chunk = batchIds.slice(start, start + BATCH_READ_CHUNK);
    const rows = await getPayrollDatabase().prepare(`SELECT * FROM payroll_batch_items WHERE organization_id=? AND batch_id IN (${chunk.map(() => "?").join(",")})
      ORDER BY batch_id, worker_type, payee_name, payee_id`).all(orgId, ...chunk);
    for (const row of rows) {
      const item: Item = { ...batchItemView(row), entries: [] };
      itemsByBatch.set(item.batch_id, [...(itemsByBatch.get(item.batch_id) || []), item]);
      itemsById.set(item.id, item);
    }
  }
  const itemIds = [...itemsById.keys()];
  if (withoutEntries) {
    // A list of runs (GP-634): each item says how many earnings it pays; the earnings themselves are read with the one run.
    for (let start = 0; start < itemIds.length; start += BATCH_READ_CHUNK) {
      const chunk = itemIds.slice(start, start + BATCH_READ_CHUNK);
      const rows = await getPayrollDatabase().prepare(`SELECT batch_item_id, COUNT(*) AS entry_count FROM payroll_allocations
        WHERE organization_id=? AND batch_item_id IN (${chunk.map(() => "?").join(",")}) GROUP BY batch_item_id`).all(orgId, ...chunk);
      for (const row of rows) { const value = asObject(row); const item = itemsById.get(cleanText(value.batch_item_id)); if (item) item.entry_count = Number(value.entry_count || 0); }
    }
    for (const item of itemsById.values()) item.entry_count ??= 0;
    // So are the ids of the earnings chosen for an off-cycle run.
    return batches.map((batch) => { const { chosen_entry_ids: _chosen, ...metadata } = batch.metadata; return { ...batch, metadata: metadata as JsonObject, items: itemsByBatch.get(batch.id) || [] }; });
  }
  for (let start = 0; start < itemIds.length; start += BATCH_READ_CHUNK) {
    const chunk = itemIds.slice(start, start + BATCH_READ_CHUNK);
    const rows = await getPayrollDatabase().prepare(`SELECT l.*, a.applied_cents AS allocation_cents, a.batch_item_id AS allocation_batch_item_id
      FROM payroll_allocations a JOIN payroll_ledger_entries l ON l.id=a.ledger_entry_id
      WHERE a.organization_id=? AND a.batch_item_id IN (${chunk.map(() => "?").join(",")})
      ORDER BY a.batch_item_id, l.eligible_at, l.created_at`).all(orgId, ...chunk);
    for (const row of rows) {
      const value = asObject(row);
      itemsById.get(cleanText(value.allocation_batch_item_id))?.entries.push({ ...ledgerEntryView(value), allocation_cents: Number(value.allocation_cents || 0) });
    }
  }
  return batches.map((batch) => ({ ...batch, items: itemsByBatch.get(batch.id) || [] }));
}

/** One pay run. `without_entries` keeps who is paid what and leaves out the earnings each is paid from. */
export async function readPayrollBatch(orgId: string, batchId: string, options: { without_entries?: boolean } = {}) {
  const row = (await getPayrollDatabase().prepare("SELECT * FROM payroll_batches WHERE organization_id=? AND id=?").get(orgId, batchId));
  if (!row) throw notFound("payroll_batch_not_found", "That pay run is no longer there. Reload the page.");
  return (await withPayrollBatchItems(orgId, [batchView(row)], options.without_entries === true))[0]!;
}

/**
 * Pay runs, newest pay date first. `headers_only` skips the items and their entries (`items` is then empty) for
 * callers that read totals and dates only. `without_entries` keeps the items
 * (who is paid what) but not the earnings each one pays (`entries` is empty, `entry_count` says how many): a list of
 * runs carrying every allocation outgrows what a read may return (GP-634); read one run for its earnings.
 */
export async function listPayrollBatches(orgId: string, options: JsonObject = {}) {
  const conditions = ["organization_id=?"];
  const params: SQLInputValue[] = [orgId];
  if (cleanText(options.schedule_id)) { conditions.push("schedule_id=?"); params.push(cleanText(options.schedule_id)); }
  if (cleanText(options.status)) { conditions.push("status=?"); params.push(cleanText(options.status)); }
  if (cleanText(options.from)) { conditions.push("pay_date>=?"); params.push(cleanText(options.from)); }
  if (cleanText(options.through)) { conditions.push("pay_date<=?"); params.push(cleanText(options.through)); }
  const limit = Math.max(1, Math.min(500, Math.floor(Number(options.limit || 100))));
  params.push(limit, Math.max(0, Math.floor(Number(options.offset || 0))));
  const batches = (await getPayrollDatabase().prepare(`SELECT * FROM payroll_batches WHERE ${conditions.join(" AND ")} ORDER BY pay_date DESC, created_at DESC, id DESC LIMIT ? OFFSET ?`).all(...params)).map(batchView);
  if (options.headers_only === true) return batches.map((batch) => ({ ...batch, items: [] as BatchItem[] }));
  return withPayrollBatchItems(orgId, batches, options.without_entries === true);
}

/** What every pay run not paid or voided holds for each person not paid in it, as their earnings count it (earnings.ts). */
export async function listUnpaidRunAmounts(orgId: string) {
  return (await getPayrollDatabase().prepare(`SELECT i.id, i.payee_type, i.payee_id, i.payee_name, i.worker_type, i.net_cents, b.currency, COUNT(a.id) AS allocation_count, SUM(a.applied_cents) AS allocated_cents
    FROM payroll_batches b JOIN payroll_batch_items i ON i.batch_id=b.id AND i.organization_id=b.organization_id LEFT JOIN payroll_allocations a ON a.batch_item_id=i.id
    WHERE b.organization_id=? AND b.status NOT IN ('paid','void') AND i.status<>'paid'
    GROUP BY i.id, i.payee_type, i.payee_id, i.payee_name, i.worker_type, i.net_cents, b.currency ORDER BY i.id`).all(orgId)).map(asObject).map((row) => ({
    payee: { type: cleanText(row.payee_type), id: cleanText(row.payee_id), name: cleanText(row.payee_name), worker_type: cleanText(row.worker_type) },
    currency: cleanText(row.currency || "USD"), amount_cents: Number((Number(row.allocation_count) ? row.allocated_cents : row.net_cents) || 0)
  }));
}

export async function readPayrollBatchItem(orgId: string, batchId: string, itemId: string) {
  const row = (await getPayrollDatabase().prepare("SELECT * FROM payroll_batch_items WHERE organization_id=? AND batch_id=? AND id=?")
    .get(orgId, batchId, itemId));
  if (!row) throw notFound("payroll_batch_item_not_found", "That person is no longer in this pay run. Reload the page.");
  return batchItemView(row);
}

function payrollArtifactView(rowValue: unknown, includeContent = false) {
  const row = asObject(rowValue);
  const content = row.content_blob instanceof Uint8Array ? Buffer.from(row.content_blob) : row.content_blob;
  return {
    id: cleanText(row.id), organization_id: cleanText(row.organization_id), batch_id: cleanText(row.batch_id),
    artifact_type: cleanText(row.artifact_type), report_type: cleanText(row.report_type), file_name: cleanText(row.file_name),
    content_type: cleanText(row.content_type), metadata: asObject(parseJson(row.metadata_json)), created_by: cleanText(row.created_by),
    created_at: cleanText(row.created_at), size_bytes: Buffer.isBuffer(content) ? content.length : Buffer.byteLength(cleanText(content)),
    ...(includeContent ? { content: Buffer.isBuffer(content) ? content : Buffer.from(cleanText(content)) } : {})
  };
}

export async function createPayrollArtifact(orgId: string, input: JsonObject, actorUserId = "") {
  return (await getPayrollDatabase().transaction(async () => {
  const id = cleanText(input.id) || generatedId("payroll_artifact");
  const content = Buffer.isBuffer(input.content) ? input.content : Buffer.from(String(input.content ?? ""));
  const createdAt = nowIso();
  (await getPayrollDatabase().prepare(`INSERT INTO payroll_artifacts
    (id, organization_id, batch_id, artifact_type, report_type, file_name, content_type, content_blob, metadata_json, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, orgId, cleanText(input.batch_id), cleanText(input.artifact_type || "export"), cleanText(input.report_type),
      cleanText(input.file_name), cleanText(input.content_type || "application/octet-stream"), content,
      json(asObject(input.metadata)), actorUserId, createdAt));
  return (await readPayrollArtifact(orgId, id));

  }, orgId));
}

export async function readPayrollArtifact(orgId: string, artifactId: string, includeContent = false) {
  const row = (await getPayrollDatabase().prepare("SELECT * FROM payroll_artifacts WHERE organization_id=? AND id=?").get(orgId, artifactId));
  if (!row) throw notFound("payroll_artifact_not_found", "That file is no longer there. Make it again.");
  return payrollArtifactView(row, includeContent);
}

/** A company's own export template (export-templates.ts): its definition as data, with a revision for safe saves. */
function exportTemplateView(rowValue: unknown) {
  const row = asObject(rowValue);
  return {
    id: cleanText(row.id), name: cleanText(row.name), based_on: cleanText(row.based_on), status: cleanText(row.status || "active"),
    definition: asObject(parseJson(row.definition_json)), revision: Number(row.revision || 1),
    created_by: cleanText(row.created_by), updated_by: cleanText(row.updated_by), created_at: cleanText(row.created_at), updated_at: cleanText(row.updated_at)
  };
}
export type StoredExportTemplate = ReturnType<typeof exportTemplateView>;

export async function listPayrollExportTemplates(orgId: string, includeArchived = false) {
  return (await getPayrollDatabase().prepare(`SELECT * FROM payroll_export_templates WHERE organization_id=? ${includeArchived ? "" : "AND status<>'archived'"} ORDER BY name, id`)
    .all(orgId)).map(exportTemplateView);
}

export async function readPayrollExportTemplate(orgId: string, id: string) {
  const row = await getPayrollDatabase().prepare("SELECT * FROM payroll_export_templates WHERE organization_id=? AND id=?").get(orgId, id);
  if (!row) throw notFound("payroll_export_template_not_found", "That export template was not found.");
  return exportTemplateView(row);
}

/** Creates (no expected revision) or replaces (the current revision) a template. Files made before keep what they were. */
export async function savePayrollExportTemplate(orgId: string, input: { id: string; name: string; based_on?: string; status?: string; definition: JsonObject; expected_revision?: number }, actorUserId = "") {
  return (await withPayrollTransaction(async (db) => {
    const current = await db.prepare("SELECT revision FROM payroll_export_templates WHERE organization_id=? AND id=?").get(orgId, input.id);
    const now = nowIso();
    if (!current) {
      if (input.expected_revision) throw conflict("payroll_export_template_revision_conflict", "That export template no longer exists. Reload and try again.");
      await db.prepare(`INSERT INTO payroll_export_templates (id, organization_id, name, based_on, status, definition_json, revision, created_by, updated_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`).run(input.id, orgId, input.name, cleanText(input.based_on), cleanText(input.status || "active"), json(input.definition), actorUserId, actorUserId, now, now);
    } else {
      const revision = Number(asObject(current).revision || 0);
      if (input.expected_revision !== revision) throw conflict("payroll_export_template_revision_conflict", "Someone changed this export template. Reload and try again.", { current_revision: revision });
      await db.prepare(`UPDATE payroll_export_templates SET name=?, status=?, definition_json=?, revision=revision+1, updated_by=?, updated_at=? WHERE organization_id=? AND id=?`)
        .run(input.name, cleanText(input.status || "active"), json(input.definition), actorUserId, now, orgId, input.id);
    }
    return readPayrollExportTemplate(orgId, input.id);
  }, orgId));
}

export async function listPayrollArtifacts(orgId: string, options: JsonObject = {}) {
  const conditions = ["organization_id=?"];
  const params: SQLInputValue[] = [orgId];
  if (cleanText(options.batch_id)) { conditions.push("batch_id=?"); params.push(cleanText(options.batch_id)); }
  if (cleanText(options.artifact_type)) { conditions.push("artifact_type=?"); params.push(cleanText(options.artifact_type)); }
  if (cleanText(options.report_type)) { conditions.push("report_type=?"); params.push(cleanText(options.report_type)); }
  const limit = Math.max(1, Math.min(500, Math.floor(Number(options.limit || 100))));
  params.push(limit, Math.max(0, Math.floor(Number(options.offset || 0))));
  return (await getPayrollDatabase().prepare(`SELECT * FROM payroll_artifacts WHERE ${conditions.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...params)).map((row) => payrollArtifactView(row));
}

