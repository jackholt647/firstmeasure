import { resolveOrganizationStructure, type OrganizationStructure } from '../workforce/organization-structure.js';
// The stats metric DSL: a small, safe JSON query language that widgets and
// the stats agent both speak. Specs validate against a field whitelist and
// compile to parameterized SQL over the stats warehouse — no caller-supplied
// SQL ever runs. Formula metrics (e.g. close rate = sold / leads) evaluate a
// tiny arithmetic expression over named sub-queries, combined per group and
// time bucket. Results are memoized in the query cache keyed by the org's
// data version, so cache entries self-invalidate whenever the warehouse
// changes and repeated dashboard loads cost nothing.
//
// GP-538: every source the warehouse mirrors is a `source` (projects, events and the record kinds of
// record-kinds.ts: schedule, assignments, payments, documents, labor, ...); any period (rolling `last_N_days`,
// `next_N_weeks`, custom ranges, an `offset` for "same period last year"); breakdowns by any dimension, a date part
// (`created_at:day_of_week`) and a second dimension (`split_by`); medians and percentiles; and running totals,
// rolling windows and shares computed from the rows.

import { isFirstMeasurePostgresEnabled } from "../src/database/postgres.js";
import { createHash } from "node:crypto";

import { badRequest } from "../platform/errors.js";
import { listDocuments } from "../platform/storage.js";
import { configuredOrganizationTimezone, zonedParts } from "../platform/timezone.js";
import { ATTR_TOKEN, RECORD_KINDS, recordKindForSource, type RecordKind } from "./record-kinds.js";
import {
  ensureSyncState,
  getStatsDatabase,
  readCachedQuery,
  writeCachedQuery,
  type JsonObject
} from "./storage.js";

const DAY_MS = 86_400_000;
const MAX_GROUPS = 500;
const MAX_RESULT_ROWS = 2_000;
const MAX_PERCENTILE_VALUES = 200_000;
const DEFAULT_CACHE_TTL_MS = 5 * 60_000;

type FieldDef = {
  key: string;
  sql: string;
  kind: "dimension" | "measure" | "date";
  label: string;
  description: string;
  labelSql?: string;
  join?: "project";
  /** Ids of these are named in group_label from the organization's records (users), not by the caller. */
  ref?: "user";
  /** The text form of a value that is numeric as a measure (custom fields): used to group and filter by it. */
  textSql?: string;
};

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
}

function asArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

const pg = () => isFirstMeasurePostgresEnabled();

/** Days between two text timestamps, in the warehouse's dialect. */
function daysBetween(later: string, earlier: string) {
  return pg()
    ? `(EXTRACT(EPOCH FROM (NULLIF(${later},'')::timestamptz - NULLIF(${earlier},'')::timestamptz)) / 86400.0)`
    : `(julianday(${later}) - julianday(${earlier}))`;
}

function nowSql() {
  return pg() ? "to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS')" : "strftime('%Y-%m-%dT%H:%M:%S', 'now')";
}

// ── Field catalogs ─────────────────────────────────────────────────────────

function projectFields(prefix = ""): FieldDef[] {
  const c = (column: string) => `${prefix}${column}`;
  return [
    { key:'owner_department_id', sql:'NULL', kind:'dimension', label:'Owner department', description:'Current departments of the credited owner/rep; a person in multiple departments contributes to each group. This does not assign the project to a department.' },
    { key:'region_id', sql:'NULL', kind:'dimension', label:'Region', description:'The region of the record\'s branch. A branch is in at most one region.' },
    { key: "project_id", sql: c("project_id"), kind: "dimension", label: "Project", description: "The project itself (count_distinct project_id counts projects)", labelSql: `MAX(${c("title")})` },
    { key: "status", sql: c("status"), kind: "dimension", label: "Lifecycle status", description: "open, completed, canceled, or lost" },
    { key: "branch_id", sql: c("branch_id"), kind: "dimension", label: "Branch", description: "Branch the project belongs to" },
    { key: "source", sql: c("source"), kind: "dimension", label: "Lead source", description: "Where the project came from (website, referral, canvassing, ...)" },
    { key: "lead_source_id", sql: c("lead_source_id"), kind: "dimension", label: "CRM source (campaign)", description: "The CRM source catalog's source, sub-source or campaign the lead was attributed to; marketing_spend is entered against the same ids (cost per lead by source)", labelSql: `MAX(${c("lead_source_label")})` },
    { key: "template_id", sql: c("template_id"), kind: "dimension", label: "Project type", description: "The scope/pipeline template (project type)", labelSql: `MAX(CASE WHEN ${c("template_id")} <> '' THEN ${c("template_title")} END)` },
    { key: "stage_title", sql: c("stage_title"), kind: "dimension", label: "Current stage", description: "The active pipeline stage title (open projects)" },
    { key: "primary_user_id", sql: c("primary_user_id"), kind: "dimension", label: "Owner / rep", description: "The user credited with the project (sales rep or owner)", ref: "user" },
    { key: "city", sql: c("city"), kind: "dimension", label: "City", description: "City of the project's address" },
    { key: "state", sql: c("state"), kind: "dimension", label: "State / region", description: "State or province of the project's address" },
    { key: "postal_code", sql: c("postal_code"), kind: "dimension", label: "ZIP / postal code", description: "Postal code of the project's address" },
    { key: "contact_id", sql: c("contact_id"), kind: "dimension", label: "Customer (contact)", description: "The project's primary contact; count_distinct contact_id counts customers, group_by finds repeat customers", labelSql: `MAX(${c("contact_name")})` },
    { key: "created_at", sql: c("created_at"), kind: "date", label: "Created", description: "When the project/lead was created" },
    { key: "sold_at", sql: c("sold_at"), kind: "date", label: "Sold", description: "When the project was sold (production work started)" },
    { key: "completed_at", sql: c("completed_at"), kind: "date", label: "Completed", description: "When the project completed" },
    { key: "canceled_at", sql: c("canceled_at"), kind: "date", label: "Canceled/Lost", description: "When the project was canceled or marked lost" },
    { key: "updated_at", sql: c("updated_at"), kind: "date", label: "Last updated", description: "When the project record last changed (find stale leads)" },
    { key: "contract_cents", sql: c("contract_cents"), kind: "measure", label: "Contract value", description: "Total contract value in cents (payment obligations)" },
    { key: "collected_cents", sql: c("collected_cents"), kind: "measure", label: "Collected", description: "Cash collected in cents" },
    { key: "outstanding_cents", sql: c("outstanding_cents"), kind: "measure", label: "Outstanding", description: "What the customer has still to pay, asked for or not, in cents" },
    { key: "expenses_cents", sql: `CASE WHEN ${c("costs_known")} >= 2 THEN ${c("expenses_cents")} END`, kind: "measure", label: "Expenses to date", description: "Costs recorded to date in cents: bills, receipts, pay and commission, each purchase once (null where none is recorded)" },
    { key: "projected_expenses_cents", sql: `CASE WHEN ${c("costs_known")} >= 1 THEN ${c("projected_expenses_cents")} END`, kind: "measure", label: "Projected expenses", description: "What the job is expected to cost in all, in cents (null where no cost was entered)" },
    { key: "profit_cents", sql: `CASE WHEN ${c("costs_known")} >= 2 THEN ${c("profit_cents")} END`, kind: "measure", label: "Profit to date", description: "Collected minus costs to date, without sales tax, in cents (null where no cost is recorded)" },
    { key: "projected_profit_cents", sql: `CASE WHEN ${c("costs_known")} >= 1 THEN ${c("projected_profit_cents")} END`, kind: "measure", label: "Projected profit", description: "Contract value minus expected costs, without sales tax, in cents (null where no cost was entered)" },
    {
      key: "margin_percent", kind: "measure", label: "Projected margin %",
      sql: `CASE WHEN ${c("contract_cents")} > 0 AND ${c("costs_known")} >= 1 THEN ${c("projected_profit_cents")} * 100.0 / ${c("contract_cents")} END`,
      description: "Projected profit as a percent of contract value (null without a contract or a cost); avg it for an average margin"
    },
    {
      key: "days_to_sale", kind: "measure", label: "Days to sale",
      sql: `CASE WHEN ${c("sold_at")} IS NOT NULL AND ${c("created_at")} IS NOT NULL THEN ${daysBetween(c("sold_at"), c("created_at"))} END`,
      description: "Days from creation to sale (null until sold)"
    },
    {
      key: "days_to_complete", kind: "measure", label: "Days to complete",
      sql: `CASE WHEN ${c("completed_at")} IS NOT NULL AND ${c("sold_at")} IS NOT NULL THEN ${daysBetween(c("completed_at"), c("sold_at"))} END`,
      description: "Days from sale to completion (null until completed)"
    },
    {
      key: "days_lead_to_complete", kind: "measure", label: "Days lead to completion",
      sql: `CASE WHEN ${c("completed_at")} IS NOT NULL AND ${c("created_at")} IS NOT NULL THEN ${daysBetween(c("completed_at"), c("created_at"))} END`,
      description: "Days from creation to completion, the whole cycle (null until completed)"
    },
    {
      key: "days_open", kind: "measure", label: "Days open",
      sql: `CASE WHEN ${c("created_at")} IS NOT NULL THEN ${daysBetween(`COALESCE(${c("completed_at")}, ${c("canceled_at")}, ${nowSql()})`, c("created_at"))} END`,
      description: "Age in days from creation until close (or today while open)"
    },
    {
      key: "days_since_update", kind: "measure", label: "Days since last update",
      sql: `CASE WHEN ${c("updated_at")} IS NOT NULL THEN ${daysBetween(nowSql(), c("updated_at"))} END`,
      description: "Days since the project last changed (filter gt 14 for stale leads)"
    },
    { key: "event_count", sql: c("event_count"), kind: "measure", label: "Activity count", description: "Activity events logged on the project (touches)" },
    { key: "schedule_count", sql: c("schedule_count"), kind: "measure", label: "Scheduled events", description: "Schedule events (appointments, installs) on the project" },
    ...projectMilestoneFields(prefix)
  ];
}

/**
 * A project's milestones and counts read from its records (GP-538): when it was first contacted, first had an
 * appointment, had a proposal sent and signed, started installing and was paid in full, so cycle times across
 * sources ("lead to first call", "completed to paid") are one measure. Correlated over the indexed project column.
 */
function projectMilestoneFields(prefix: string): FieldDef[] {
  const outer = (column: string) => `${prefix || "stats_projects."}${column}`;
  const records = (select: string, where: string) => `(SELECT ${select} FROM stats_records r2 WHERE r2.organization_id = ${outer("organization_id")} AND r2.project_id = ${outer("project_id")} AND ${where})`;
  const direction = attrSql("r2.attrs_json", "direction").text;
  const firstContact = records("MIN(r2.occurred_at)", `((r2.kind = 'call') OR (r2.kind = 'message' AND ${direction} = 'outbound'))`);
  const firstAppointment = records("MIN(r2.occurred_at)", "r2.kind = 'schedule' AND r2.status <> 'canceled'");
  const proposalSent = records("MIN(r2.second_at)", "r2.kind = 'document' AND r2.second_at IS NOT NULL AND r2.second_at <> ''");
  const signed = records("MIN(r2.ended_at)", "r2.kind = 'document' AND r2.ended_at IS NOT NULL AND r2.ended_at <> ''");
  const installStart = records("MIN(r2.occurred_at)", `r2.kind = 'schedule' AND r2.status <> 'canceled' AND ${outer("sold_at")} IS NOT NULL AND r2.occurred_at >= ${outer("sold_at")}`);
  const lastPayment = records("MAX(r2.occurred_at)", `r2.kind = 'payment' AND ${attrSql("r2.attrs_json", "direction").text} <> 'outbound'`);
  const paidInFull = `CASE WHEN ${outer("contract_cents")} > 0 AND ${outer("outstanding_cents")} <= 0 THEN ${lastPayment} END`;
  const count = (kind: string, where = "") => records("COUNT(*)", `r2.kind = '${kind}'${where ? ` AND ${where}` : ""}`);
  const between = (key: string, label: string, description: string, later: string, earlier: string, scale = 1): FieldDef => ({
    key, kind: "measure", label, description,
    sql: `CASE WHEN ${later} IS NOT NULL AND ${earlier} IS NOT NULL THEN ${daysBetween(later, earlier)}${scale === 1 ? "" : ` * ${scale}`} END`
  });
  return [
    { key: "first_contact_at", sql: firstContact, kind: "date", label: "First contacted", description: "First phone call or outbound text/email on the project" },
    { key: "first_appointment_at", sql: firstAppointment, kind: "date", label: "First appointment", description: "Start of the project's first schedule event (not canceled)" },
    { key: "proposal_sent_at", sql: proposalSent, kind: "date", label: "Proposal sent", description: "When a document (estimate, proposal) was first sent" },
    { key: "signed_at", sql: signed, kind: "date", label: "Signed", description: "When a document was first signed" },
    { key: "install_started_at", sql: installStart, kind: "date", label: "Work started", description: "First schedule event on or after the sale (the install / production start)" },
    { key: "last_payment_at", sql: lastPayment, kind: "date", label: "Last payment", description: "When the last customer payment was received" },
    { key: "paid_in_full_at", sql: paidInFull, kind: "date", label: "Paid in full", description: "When the last payment arrived, for a project with nothing outstanding" },
    between("minutes_to_first_contact", "Minutes to first contact", "Minutes from the lead's creation to its first call or outbound message (speed to lead)", firstContact, outer("created_at"), 1440),
    between("days_to_first_appointment", "Days to first appointment", "Days from creation to the first appointment", firstAppointment, outer("created_at")),
    between("days_appointment_to_proposal", "Days appointment to proposal", "Days from the first appointment to sending a proposal (0 = same day)", proposalSent, firstAppointment),
    between("days_proposal_to_signed", "Days proposal to signature", "Days from sending a proposal to its signature", signed, proposalSent),
    between("days_sold_to_install", "Days sold to work start", "Days from the sale to the first scheduled work", installStart, outer("sold_at")),
    between("days_complete_to_paid", "Days completion to paid in full", "Days from completion to the last payment of a paid-off project", paidInFull, outer("completed_at")),
    between("days_sold_to_paid", "Days sale to paid in full", "Days from the sale to being paid in full", paidInFull, outer("sold_at")),
    { key: "call_count", sql: count("call"), kind: "measure", label: "Calls", description: "Phone calls on the project" },
    { key: "message_count", sql: count("message"), kind: "measure", label: "Texts and emails", description: "Texts and emails on the project" },
    { key: "photo_count", sql: count("media"), kind: "measure", label: "Photos", description: "Photos and files on the project" },
    { key: "document_count", sql: count("document"), kind: "measure", label: "Documents", description: "Documents made on the project" },
    { key: "visit_count", sql: count("schedule", "r2.status <> 'canceled'"), kind: "measure", label: "Visits", description: "Schedule events (not canceled) on the project, sales appointments included" },
    { key: "work_visit_count", sql: count("schedule", `r2.status <> 'canceled' AND ${outer("sold_at")} IS NOT NULL AND r2.occurred_at >= ${outer("sold_at")}`), kind: "measure", label: "Work trips", description: "Schedule events (not canceled) on or after the sale: more than 1 = a return trip" },
    { key: "canceled_event_count", sql: count("schedule", "r2.status = 'canceled'"), kind: "measure", label: "Canceled appointments", description: "Schedule events canceled on the project (no-shows and cancellations)" },
    {
      key: "touches_before_sale", kind: "measure", label: "Customer touches before sale", description: "Calls, outbound texts and emails, and appointments with the customer before the sale (all of them while unsold)",
      sql: records("COUNT(*)", `((r2.kind = 'call') OR (r2.kind = 'message' AND ${direction} = 'outbound') OR (r2.kind = 'schedule' AND r2.status <> 'canceled')) AND (${outer("sold_at")} IS NULL OR r2.occurred_at < ${outer("sold_at")})`)
    },
    {
      key: "activity_before_sale", kind: "measure", label: "Activity before sale", description: "Every activity event logged on the project (notes, documents, stage work, ...) before the sale",
      sql: `(SELECT COUNT(*) FROM stats_events e2 WHERE e2.organization_id = ${outer("organization_id")} AND e2.project_id = ${outer("project_id")} AND e2.visibility = 'activity' AND (${outer("sold_at")} IS NULL OR e2.created_at < ${outer("sold_at")}))`
    },
    {
      key: "customer_project_count", kind: "measure", label: "Customer's projects", description: "How many projects the project's customer has (more than 1 = a repeat customer)",
      sql: `CASE WHEN ${outer("contact_id")} <> '' THEN (SELECT COUNT(*) FROM stats_projects p2 WHERE p2.organization_id = ${outer("organization_id")} AND p2.contact_id = ${outer("contact_id")}) END`
    }
  ];
}

const EVENT_FIELDS = (): FieldDef[] => [
  { key:'actor_department_id', sql:'NULL', kind:'dimension', label:'Actor department', description:'Current department membership of the person performing the event; groups can overlap.' },
  { key:'region_id', sql:'NULL', kind:'dimension', label:'Region', description:'The region of the record\'s branch. A branch is in at most one region.' },
  { key: "type", sql: "e.type", kind: "dimension", label: "Event type", description: "The activity/event type (e.g. project.created, node.completed, opportunity.won, document.signed, payment.received)" },
  { key: "actor_user_id", sql: "e.actor_user_id", kind: "dimension", label: "Actor", description: "User who performed the action", ref: "user" },
  { key: "visibility", sql: "e.visibility", kind: "dimension", label: "Visibility", description: "activity (customer-meaningful) or system" },
  { key: "branch_id", sql: "e.branch_id", kind: "dimension", label: "Branch", description: "Branch the event belongs to" },
  { key: "project_id", sql: "e.project_id", kind: "dimension", label: "Project", description: "The project the event belongs to", labelSql: "MAX(p.title)", join: "project" },
  { key: "created_at", sql: "e.created_at", kind: "date", label: "Occurred", description: "When the event happened" },
  ...projectJoinFields()
];

/** Every project dimension, date and measure as `project_<key>` on a source that names a project (events, records). */
function projectJoinFields(): FieldDef[] {
  const legacy: Record<string, string> = { template_id: "project_template_id", status: "project_status", source: "project_source", primary_user_id: "project_user_id" };
  return projectFields("p.")
    .filter((field) => field.sql !== "NULL" && field.key !== "project_id")
    .map((field) => ({
      ...field,
      key: legacy[field.key] || `project_${field.key.replace(/^project_/, "")}`,
      label: `Project ${field.label.toLowerCase()}`,
      description: `${field.description} — of the project this belongs to`,
      join: "project" as const
    }));
}

function recordFields(kind: RecordKind): FieldDef[] {
  const fields: FieldDef[] = kind.fields.map((field) => {
    const column = field.column ? `r.${field.column}` : "";
    const attr = field.attr ? attrSql("r.attrs_json", field.attr) : null;
    const computed = field.sql ? field.sql(column, { daysBetween, now: nowSql() }).replace(ATTR_TOKEN, (_match, name: string) => attrSql("r.attrs_json", name).text) : "";
    const sql = computed || column || (field.kind === "measure" ? attr!.numeric : attr!.text);
    return {
      key: field.key, sql, kind: field.kind, label: field.label, description: field.description,
      ...(field.column === "subject_id" ? { labelSql: "MAX(r.subject_label)" } : {}),
      ...(field.column === "contact_id" ? { labelSql: "MAX(r.contact_label)" } : {}),
      ...(field.ref ? { ref: field.ref } : {}),
      // A numeric custom value is grouped and filtered by its text.
      ...(attr && field.kind === "measure" ? { textSql: attr.text } : {})
    };
  });
  const project: FieldDef = { key: "project_id", sql: "r.project_id", kind: "dimension", label: "Project", description: "The project it belongs to (count_distinct project_id counts projects)", labelSql: "MAX(p.title)", join: "project" };
  const branch: FieldDef = { key: "branch_id", sql: "r.branch_id", kind: "dimension", label: "Branch", description: "Branch it belongs to" };
  const record: FieldDef = { key: "record_id", sql: "r.record_id", kind: "dimension", label: "Record", description: "The record itself (count_distinct record_id counts records)" };
  const own = new Set(fields.map((field) => field.key));
  return [...fields, ...[project, branch, record].filter((field) => !own.has(field.key)), ...projectJoinFields().filter((field) => !own.has(field.key))];
}

const catalogs = new Map<string, FieldDef[]>();

/** Every source the DSL can read: projects, events and each record kind. */
export function statsSources() {
  return ["projects", "events", ...RECORD_KINDS.map((kind) => kind.source)];
}

function fieldCatalog(source: string): FieldDef[] {
  const key = `${source}|${pg() ? "pg" : "sqlite"}`;
  const cached = catalogs.get(key);
  if (cached) return cached;
  const kind = recordKindForSource(source);
  const fields = source === "events" ? EVENT_FIELDS() : kind ? recordFields(kind) : projectFields();
  catalogs.set(key, fields);
  return fields;
}

function attrSql(column: string, name: string) {
  return pg()
    ? { numeric: `CASE WHEN jsonb_typeof(${column}::jsonb->'${name}')='number' THEN (${column}::jsonb->>'${name}')::numeric END`, text: `(${column}::jsonb->>'${name}')` }
    : { numeric: `CASE WHEN json_type(${column}, '$.${name}') IN ('integer','real') THEN json_extract(${column}, '$.${name}') END`, text: `CAST(json_extract(${column}, '$.${name}') AS TEXT)` };
}

function attrField(key: string, source: string): FieldDef | null {
  const match = key.match(/^(project_)?attr:([a-z0-9_]{1,64})$/i);
  if (!match || !match[2]) return null;
  const onProject = source !== "projects";
  if (source === "events" && !match[1]) return null;
  const name = match[2].toLowerCase();
  const column = onProject && match[1] ? "p.attrs_json" : onProject ? "r.attrs_json" : "attrs_json";
  const sql = attrSql(column, name);
  return {
    key,
    sql: sql.numeric,
    textSql: sql.text,
    kind: "measure",
    label: `Custom: ${name}`,
    description: `Custom field '${name}'`,
    ...(column === "p.attrs_json" ? { join: "project" as const } : {})
  };
}

const DATE_PARTS = ["hour_of_day", "day_of_week", "day_of_month", "week_of_year", "month_of_year", "quarter_of_year", "day", "week", "month", "quarter", "year"] as const;

function resolveField(key: string, source: string): FieldDef {
  const clean = cleanText(key);
  const found = fieldCatalog(source).find((field) => field.key === clean) || attrField(clean, source);
  if (!found) {
    const known = fieldCatalog(source).map((field) => field.key);
    throw badRequest("stats_unknown_field", `Unknown ${source} field '${clean}'. ${source} fields: ${known.join(", ")}.`);
  }
  return found;
}

export function describeStatsFields() {
  const shape = (field: FieldDef) => ({ key: field.key, kind: field.kind, label: field.label, description: field.description });
  const own = (source: string) => fieldCatalog(source).filter((field) => !field.join || field.key === "project_id");
  return {
    projects: fieldCatalog("projects").map(shape),
    events: own("events").map(shape),
    records: RECORD_KINDS.map((kind) => ({ source: kind.source, label: kind.label, description: kind.description, default_time_field: kind.timeField, fields: own(kind.source).map(shape) })),
    project_join_fields: "Every source other than projects also has every project dimension, date and measure as project_<key> (project_template_id, project_status, project_source, project_user_id, project_city, project_contract_cents, project_sold_at, ...).",
    custom_attributes: "Custom project fields are addressable as 'attr:<name>' on projects (and 'project_attr:<name>' elsewhere): a measure when numeric, a dimension to group or filter by otherwise.",
    date_parts: `Group by part of any date as '<date field>:<part>' (${DATE_PARTS.join(", ")}), e.g. created_at:day_of_week.`,
    time_presets: [...TIME_PRESETS],
    time_preset_patterns: TIME_PRESET_PATTERNS,
    buckets: [...BUCKETS],
    aggregations: [...AGGS],
    filter_ops: [...OPS]
  };
}

// ── Time resolution ────────────────────────────────────────────────────────

const AGGS = new Set(["count", "count_distinct", "sum", "avg", "min", "max", "median", "percentile"]);
const OPS = new Set(["eq", "neq", "in", "not_in", "gt", "gte", "lt", "lte", "between", "contains", "not_contains", "starts_with", "is_set", "not_set"]);
const BUCKETS = new Set(["day", "week", "month", "quarter", "year"]);

/** The periods the Stats page offers by name; any `last_N_<unit>` / `next_N_<unit>` and the others below work too. */
export const TIME_PRESETS = [
  "today", "yesterday", "this_week", "last_week", "this_month", "last_month",
  "this_quarter", "last_quarter", "this_year", "last_year",
  "last_7_days", "last_30_days", "last_90_days", "last_180_days", "last_365_days",
  "last_3_months", "last_6_months", "last_12_months", "all_time"
] as const;

const EXTRA_PRESETS = ["tomorrow", "next_week", "next_month", "next_quarter", "next_year", "week_to_date", "month_to_date", "quarter_to_date", "year_to_date"];
const TIME_PRESET_PATTERNS = "last_<N>_days|weeks|months|quarters|years (rolling: N days back to today; weeks/months/quarters/years are whole calendar units, this one included), next_<N>_days|weeks|months (today forward), tomorrow, next_week, next_month, next_quarter, next_year, week_to_date, month_to_date, quarter_to_date, year_to_date. Or time.from/time.through as YYYY-MM-DD (through is exclusive).";
const ROLLING = /^(last|next)_(\d{1,4})_(days|weeks|months|quarters|years)$/;

/** Any period the DSL understands by name (the Stats page's presets, rolling windows and the rest). */
export function isTimePreset(value: unknown) {
  const preset = cleanText(value);
  if (TIME_PRESETS.includes(preset as never) || EXTRA_PRESETS.includes(preset)) return true;
  const match = preset.match(ROLLING);
  if (!match) return false;
  const count = Number(match[2]);
  const cap = { days: 3_660, weeks: 520, months: 240, quarters: 80, years: 20 }[match[3] as "days"] ?? 0;
  return count >= 1 && count <= cap;
}

function dayKey(value: Date) {
  return value.toISOString().slice(0, 10);
}

function utcDay(now: Date) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function mondayOf(day: Date) {
  const weekday = (day.getUTCDay() + 6) % 7;
  return new Date(day.getTime() - weekday * DAY_MS);
}

const monthStartOf = (day: Date, delta = 0) => new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + delta, 1));
const quarterStartOf = (day: Date, delta = 0) => new Date(Date.UTC(day.getUTCFullYear(), Math.floor(day.getUTCMonth() / 3) * 3 + delta * 3, 1));
const yearStartOf = (day: Date, delta = 0) => new Date(Date.UTC(day.getUTCFullYear() + delta, 0, 1));

export function resolveTimeRange(time: JsonObject, now = new Date()): { from: string; through: string } | null {
  const preset = cleanText(time.preset);
  const today = utcDay(now);
  const tomorrow = new Date(today.getTime() + DAY_MS);
  const range = (from: Date, through: Date) => ({ from: dayKey(from), through: dayKey(through) });
  if (preset === "all_time") return null;
  if (preset) {
    switch (preset) {
      case "today": return range(today, tomorrow);
      case "yesterday": return range(new Date(today.getTime() - DAY_MS), today);
      case "tomorrow": return range(tomorrow, new Date(tomorrow.getTime() + DAY_MS));
      case "this_week": case "week_to_date": return range(mondayOf(today), tomorrow);
      case "last_week": return range(new Date(mondayOf(today).getTime() - 7 * DAY_MS), mondayOf(today));
      case "next_week": return range(new Date(mondayOf(today).getTime() + 7 * DAY_MS), new Date(mondayOf(today).getTime() + 14 * DAY_MS));
      case "this_month": case "month_to_date": return range(monthStartOf(today), tomorrow);
      case "last_month": return range(monthStartOf(today, -1), monthStartOf(today));
      case "next_month": return range(monthStartOf(today, 1), monthStartOf(today, 2));
      case "this_quarter": case "quarter_to_date": return range(quarterStartOf(today), tomorrow);
      case "last_quarter": return range(quarterStartOf(today, -1), quarterStartOf(today));
      case "next_quarter": return range(quarterStartOf(today, 1), quarterStartOf(today, 2));
      case "this_year": case "year_to_date": return range(yearStartOf(today), tomorrow);
      case "last_year": return range(yearStartOf(today, -1), yearStartOf(today));
      case "next_year": return range(yearStartOf(today, 1), yearStartOf(today, 2));
      default: {
        const match = preset.match(ROLLING);
        if (!match || !isTimePreset(preset)) {
          throw badRequest("stats_unknown_time_preset", `Unknown time preset '${preset}'. Use one of ${TIME_PRESETS.join(", ")}, or ${TIME_PRESET_PATTERNS}`);
        }
        const count = Number(match[2]);
        const unit = match[3];
        if (match[1] === "next") {
          if (unit === "days") return range(today, new Date(today.getTime() + (count + 1) * DAY_MS));
          if (unit === "weeks") return range(today, new Date(mondayOf(today).getTime() + (count + 1) * 7 * DAY_MS));
          if (unit === "months") return range(today, monthStartOf(today, count + 1));
          if (unit === "quarters") return range(today, quarterStartOf(today, count + 1));
          return range(today, yearStartOf(today, count + 1));
        }
        // Rolling days count back from today (today included); larger units are whole calendar units, this one
        // included, so a monthly chart over last_12_months shows exactly twelve (GP-487).
        if (unit === "days") return range(new Date(today.getTime() - count * DAY_MS), tomorrow);
        if (unit === "weeks") return range(new Date(mondayOf(today).getTime() - (count - 1) * 7 * DAY_MS), tomorrow);
        if (unit === "months") return range(monthStartOf(today, -(count - 1)), tomorrow);
        if (unit === "quarters") return range(quarterStartOf(today, -(count - 1)), tomorrow);
        return range(yearStartOf(today, -(count - 1)), tomorrow);
      }
    }
  }
  const from = cleanText(time.from).slice(0, 10);
  const through = cleanText(time.through || time.to).slice(0, 10);
  if (!from && !through) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(through) || through <= from) {
    throw badRequest("stats_time_invalid", "Custom time ranges need from and through as YYYY-MM-DD with through after from (through is exclusive).");
  }
  return { from, through };
}

// ── Offsets: the same period shifted ("same period last year", "previous period") ──

type Shift = { amount: number; unit: "day" | "month" };

/** `-1y`, `-3m`, `-2w`, `-17d`, `-1q` → a shift; `previous_period` / `previous_year` resolve against the range. */
function resolveOffset(time: JsonObject, range: { from: string; through: string } | null): Shift | null {
  const raw = cleanText(time.offset).toLowerCase();
  if (!raw || raw === "0" || raw === "none") return null;
  if (raw === "previous_year" || raw === "same_period_last_year") return { amount: -12, unit: "month" };
  if (raw === "previous_period") {
    if (!range) throw badRequest("stats_offset_invalid", "previous_period needs a period (not all_time).");
    const preset = cleanText(time.preset);
    const calendar = preset.match(/^(?:this|last|next)_(week|month|quarter|year)$|^(week|month|quarter|year)_to_date$/);
    const unit = calendar ? calendar[1] || calendar[2] : "";
    if (unit === "week") return { amount: -7, unit: "day" };
    if (unit === "month") return { amount: -1, unit: "month" };
    if (unit === "quarter") return { amount: -3, unit: "month" };
    if (unit === "year") return { amount: -12, unit: "month" };
    const rolling = preset.match(ROLLING);
    if (rolling && rolling[3] !== "days") {
      const count = Number(rolling[2]);
      if (rolling[3] === "weeks") return { amount: -7 * count, unit: "day" };
      return { amount: -count * (rolling[3] === "months" ? 1 : rolling[3] === "quarters" ? 3 : 12), unit: "month" };
    }
    const days = Math.round((Date.parse(`${range.through}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / DAY_MS);
    return { amount: -days, unit: "day" };
  }
  const match = raw.match(/^([+-]?\d{1,4})\s*(d|w|m|q|y)$/);
  if (!match) throw badRequest("stats_offset_invalid", `Unknown time offset '${raw}'. Use previous_period, previous_year, or a signed amount like -1y, -3m, -2w, -17d.`);
  const amount = Number(match[1]);
  const unit = match[2];
  if (unit === "d") return { amount, unit: "day" };
  if (unit === "w") return { amount: amount * 7, unit: "day" };
  return { amount: amount * (unit === "m" ? 1 : unit === "q" ? 3 : 12), unit: "month" };
}

const shiftText = (shift: Shift) => `${shift.amount >= 0 ? "" : "-"}${Math.abs(shift.amount)}${shift.unit === "day" ? "d" : "m"}`;

function shiftDay(day: string, shift: Shift) {
  const date = new Date(`${day}T00:00:00Z`);
  if (shift.unit === "day") return dayKey(new Date(date.getTime() + shift.amount * DAY_MS));
  return dayKey(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + shift.amount, date.getUTCDate())));
}

// ── Time expressions (dialect-specific, built only from validated numbers) ──

type Modifier = { amount: number; unit: "days" | "months" | "minutes" };

function timeExpr(column: string, modifiers: Modifier[] = []) {
  const active = modifiers.filter((modifier) => Number.isInteger(modifier.amount) && modifier.amount !== 0);
  if (pg()) {
    return `(NULLIF(${column}, '')::timestamptz AT TIME ZONE 'UTC'${active.map((modifier) => ` + interval '${modifier.amount} ${modifier.unit}'`).join("")})`;
  }
  if (!active.length) return column;
  return `datetime(${column}${active.map((modifier) => `, '${modifier.amount >= 0 ? "+" : ""}${modifier.amount} ${modifier.unit}'`).join("")})`;
}

function bucketExpression(bucket: string, expr: string) {
  if (pg()) {
    const format = { day: "YYYY-MM-DD", month: "YYYY-MM", quarter: 'YYYY"-Q"Q', year: "YYYY" }[bucket];
    if (bucket === "week") return `to_char(date_trunc('week', ${expr}), 'YYYY-MM-DD')`;
    if (format) return `to_char(${expr}, '${format}')`;
    throw badRequest("stats_unknown_bucket", `Unknown time bucket '${bucket}'.`);
  }
  switch (bucket) {
    case "day": return `strftime('%Y-%m-%d', ${expr})`;
    case "week": return `date(${expr}, '-6 days', 'weekday 1')`;
    case "month": return `strftime('%Y-%m', ${expr})`;
    case "quarter": return `strftime('%Y', ${expr}) || '-Q' || CAST((CAST(strftime('%m', ${expr}) AS INTEGER) + 2) / 3 AS TEXT)`;
    case "year": return `strftime('%Y', ${expr})`;
    default: throw badRequest("stats_unknown_bucket", `Unknown time bucket '${bucket}'.`);
  }
}

/** A part of a date as a sortable text key: day_of_week 1 (Monday) … 7, hour_of_day 00 … 23, month_of_year 01 … 12. */
function datePartExpression(part: string, expr: string) {
  if (BUCKETS.has(part)) return bucketExpression(part, expr);
  const pad = (sql: string) => pg() ? `lpad((${sql})::int::text, 2, '0')` : `printf('%02d', ${sql})`;
  if (pg()) {
    switch (part) {
      case "hour_of_day": return pad(`EXTRACT(HOUR FROM ${expr})`);
      case "day_of_week": return `(EXTRACT(ISODOW FROM ${expr})::int)::text`;
      case "day_of_month": return pad(`EXTRACT(DAY FROM ${expr})`);
      case "week_of_year": return pad(`EXTRACT(WEEK FROM ${expr})`);
      case "month_of_year": return pad(`EXTRACT(MONTH FROM ${expr})`);
      case "quarter_of_year": return `(EXTRACT(QUARTER FROM ${expr})::int)::text`;
    }
  } else {
    switch (part) {
      case "hour_of_day": return `strftime('%H', ${expr})`;
      case "day_of_week": return `CAST(((CAST(strftime('%w', ${expr}) AS INTEGER) + 6) % 7) + 1 AS TEXT)`;
      case "day_of_month": return `strftime('%d', ${expr})`;
      case "week_of_year": return pad(`CAST(((CAST(strftime('%j', date(${expr}, '-3 days', 'weekday 4')) AS INTEGER) - 1) / 7) + 1 AS INTEGER)`);
      case "month_of_year": return `strftime('%m', ${expr})`;
      case "quarter_of_year": return `CAST((CAST(strftime('%m', ${expr}) AS INTEGER) + 2) / 3 AS TEXT)`;
    }
  }
  throw badRequest("stats_unknown_date_part", `Unknown date part '${part}'. Use one of: ${DATE_PARTS.join(", ")}.`);
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function datePartLabel(part: string, key: string) {
  const number = Number(key);
  switch (part) {
    case "day_of_week": return WEEKDAYS[number - 1] || key;
    case "month_of_year": return MONTHS[number - 1] || key;
    case "hour_of_day": return Number.isFinite(number) ? `${number % 12 || 12} ${number < 12 ? "AM" : "PM"}` : key;
    case "quarter_of_year": return key ? `Q${key}` : key;
    case "week_of_year": return key ? `Week ${number}` : key;
    default: return key;
  }
}

// ── Compilation ────────────────────────────────────────────────────────────

type Dimension = { field: FieldDef; part: string; key: string };

type Compiled = {
  sql: string;
  params: unknown[];
  hasGroup: boolean;
  hasSplit: boolean;
  hasBucket: boolean;
  bucket: string;
  /** The period shown (before any offset): empty buckets are filled over it. */
  range: { from: string; through: string } | null;
  agg: string;
  group: Dimension | null;
  split: Dimension | null;
  percentile: number | null;
  limit: number;
  sort: string;
};

type QueryContext = { tzMinutes: number };

function likeEscape(value: string) {
  return value.replace(/[!%_]/g, char => `!${char}`);
}

function resolveDimension(key: string, source: string, tzMinutes: number, joins: Set<string>): { dim: Dimension; sql: string } {
  const split = key.lastIndexOf(":");
  const suffix = split > 0 ? key.slice(split + 1) : "";
  // attr:<name> is a field; only a trailing date part is a part.
  const [name, part] = suffix && DATE_PARTS.includes(suffix as never) ? [key.slice(0, split), suffix] : [key, ""];
  const field = resolveField(name, source);
  if (field.join) joins.add(field.join);
  if (part) {
    if (field.kind !== "date") throw badRequest("stats_date_part_invalid", `'${name}' is not a date field, so it has no '${part}'.`);
    if (!DATE_PARTS.includes(part as never)) throw badRequest("stats_unknown_date_part", `Unknown date part '${part}'. Use one of: ${DATE_PARTS.join(", ")}.`);
    // Hours and weekdays are the company's wall clock, not UTC.
    const local = ["hour_of_day", "day_of_week", "day_of_month"].includes(part) ? [{ amount: tzMinutes, unit: "minutes" as const }] : [];
    return { dim: { field, part, key }, sql: datePartExpression(part, timeExpr(field.sql, local)) };
  }
  return { dim: { field, part: "", key }, sql: `COALESCE(CAST(${field.textSql || field.sql} AS TEXT), '')` };
}

function compileFilters(filters: unknown, source: string, where: string[], params: unknown[], joins: Set<string>, tzMinutes = 0) {
  for (const raw of asArray(filters).slice(0, 24)) {
    const filter = asObject(raw);
    // A date part filters as its number: created_at:day_of_week in [6, 7] (weekends), created_at:hour_of_day gte 17.
    const dimension = resolveDimension(cleanText(filter.field), source, tzMinutes, joins);
    const part = dimension.dim.part;
    const field: FieldDef = part
      ? { ...dimension.dim.field, kind: "measure", textSql: undefined, sql: BUCKETS.has(part) ? dimension.sql : `CAST(${dimension.sql} AS INTEGER)` }
      : dimension.dim.field;
    const op = cleanText(filter.op || "eq");
    if (!OPS.has(op)) throw badRequest("stats_unknown_op", `Unknown filter op '${op}'. Use one of: ${[...OPS].join(", ")}.`);
    const values = (Array.isArray(filter.values) ? filter.values : filter.value !== undefined ? [filter.value] : [])
      .map((value) => (typeof value === "number" ? value : part && !BUCKETS.has(part) && /^-?\d+$/.test(cleanText(value)) ? Number(value) : cleanText(value)));
    const numeric = ["gt", "gte", "lt", "lte", "between"].includes(op) && values.every((value) => typeof value === "number" || /^-?\d+(\.\d+)?$/.test(String(value)));
    // Custom fields compare as numbers when given numbers and as text otherwise.
    const column = field.textSql && !numeric ? field.textSql : field.sql;
    const value = (index: number, fallback: unknown) => {
      const raw = values[index] ?? fallback;
      return numeric && field.kind !== "date" ? Number(raw) : raw;
    };
    switch (op) {
      case "eq": where.push(`${column} = ?`); params.push(value(0, "")); break;
      case "neq": where.push(`(${column} IS NULL OR ${column} <> ?)`); params.push(value(0, "")); break;
      case "in":
      case "not_in": {
        if (!values.length) throw badRequest("stats_filter_values_required", `Filter op '${op}' needs values.`);
        if (values.length > 10000) throw badRequest('stats_filter_budget', 'Filter supports at most 10,000 values.');
        const placeholders = values.map(() => "?").join(", ");
        where.push(op === "in" ? `${column} IN (${placeholders})` : `(${column} IS NULL OR ${column} NOT IN (${placeholders}))`);
        params.push(...values);
        break;
      }
      case "gt": where.push(`${column} > ?`); params.push(value(0, 0)); break;
      case "gte": where.push(`${column} >= ?`); params.push(value(0, 0)); break;
      case "lt": where.push(`${column} < ?`); params.push(value(0, 0)); break;
      case "lte": where.push(`${column} <= ?`); params.push(value(0, 0)); break;
      case "between":
        if (values.length < 2) throw badRequest("stats_filter_values_required", "Filter op 'between' needs two values.");
        where.push(`${column} BETWEEN ? AND ?`);
        params.push(value(0, 0), value(1, 0));
        break;
      case "contains":
      case "not_contains":
      case "starts_with": {
        const like = pg() ? "ILIKE" : "LIKE";
        const pattern = op === "starts_with" ? `${likeEscape(cleanText(values[0]))}%` : `%${likeEscape(cleanText(values[0]))}%`;
        where.push(op === "not_contains" ? `(${column} IS NULL OR ${column} NOT ${like} ? ESCAPE '!')` : `${column} ${like} ? ESCAPE '!'`);
        params.push(pattern);
        break;
      }
      case "is_set": where.push(`(${column} IS NOT NULL AND CAST(${column} AS TEXT) <> '')`); break;
      case "not_set": where.push(`(${column} IS NULL OR CAST(${column} AS TEXT) = '')`); break;
    }
  }
}

function sourceOf(spec: JsonObject) {
  const source = cleanText(spec.source || "projects");
  if (!statsSources().includes(source)) {
    throw badRequest("stats_unknown_source", `Unknown source '${source}'. Use one of: ${statsSources().join(", ")}.`);
  }
  return source;
}

function bucketStep(bucket: string, start: Date, steps: number): Date {
  const year = start.getUTCFullYear(), month = start.getUTCMonth();
  switch (bucket) {
    case "day": return new Date(start.getTime() + steps * DAY_MS);
    case "week": return new Date(start.getTime() + steps * 7 * DAY_MS);
    case "month": return new Date(Date.UTC(year, month + steps, 1));
    case "quarter": return new Date(Date.UTC(year, month + steps * 3, 1));
    default: return new Date(Date.UTC(year + steps, 0, 1));
  }
}

function compileMetric(orgId: string, spec: JsonObject, now: Date, context: QueryContext = { tzMinutes: 0 }): Compiled {
  const source = sourceOf(spec);
  const kind = recordKindForSource(source);
  const agg = cleanText(spec.agg || "count");
  if (!AGGS.has(agg)) throw badRequest("stats_unknown_agg", `Unknown aggregation '${agg}'. Use one of: ${[...AGGS].join(", ")}.`);
  let percentile: number | null = null;
  if (agg === "median") percentile = 50;
  if (agg === "percentile") {
    percentile = Number(spec.percentile ?? spec.p);
    if (!Number.isFinite(percentile) || percentile < 0 || percentile > 100) throw badRequest("stats_percentile_invalid", "agg 'percentile' needs percentile between 0 and 100.");
  }

  const joins = new Set<string>();
  let measureSql = "*";
  if (agg !== "count" || cleanText(spec.measure)) {
    const measureKey = cleanText(spec.measure);
    if (agg === "count" && !measureKey) {
      measureSql = "*";
    } else {
      if (!measureKey) throw badRequest("stats_measure_required", `Aggregation '${agg}' needs a measure field.`);
      const field = resolveField(measureKey, source);
      if (field.join) joins.add(field.join);
      if (agg !== "count_distinct" && agg !== "count" && field.kind !== "measure") {
        throw badRequest("stats_measure_invalid", `'${measureKey}' is a ${field.kind}; use it with group_by, filters, or count_distinct.`);
      }
      measureSql = field.sql;
    }
  }
  const aggSql = agg === "count"
    ? `COUNT(${measureSql === "*" ? "*" : measureSql})`
    : agg === "count_distinct"
      ? `COUNT(DISTINCT ${measureSql})`
      : `${agg.toUpperCase()}(${measureSql})`;

  const select: string[] = [];
  const groupBy: string[] = [];
  const alias = source === "events" ? "e" : kind ? "r" : "";
  const where: string[] = [alias ? `${alias}.organization_id = ?` : "organization_id = ?"];
  const params: unknown[] = [orgId];
  if (kind) {
    where.push("r.kind = ?");
    params.push(kind.kind);
  }

  const time = asObject(spec.time);
  const timeFieldKey = cleanText(time.field || kind?.timeField || "created_at");
  const timeField = resolveField(timeFieldKey, source);
  if (timeField.join) joins.add(timeField.join);
  if (timeField.kind !== "date") throw badRequest("stats_time_field_invalid", `'${timeFieldKey}' is not a date field.`);
  const range = resolveTimeRange(time, now);
  const shift = resolveOffset(time, range);
  const bucket = cleanText(time.bucket);
  if (bucket && !BUCKETS.has(bucket)) throw badRequest("stats_unknown_bucket", `Unknown time bucket '${bucket}'. Use one of: ${[...BUCKETS].join(", ")}.`);
  // A rolling window needs the buckets before the period too; they are dropped after the window is applied.
  const rolling = Math.floor(Number(spec.rolling ?? 0));
  if (spec.rolling !== undefined && (!Number.isFinite(rolling) || rolling < 1 || rolling > 366)) throw badRequest("stats_rolling_invalid", "rolling is a number of buckets, 1 to 366.");
  if (rolling > 1 && !bucket) throw badRequest("stats_rolling_invalid", "rolling needs time.bucket (a rolling 7-day average is bucket day, rolling 7).");
  let queryRange = range;
  if (range && rolling > 1) {
    const start = bucketStep(bucket, bucketStart(bucket, bucketOf(bucket, new Date(`${range.from}T00:00:00Z`))) as Date, -(rolling - 1));
    queryRange = { from: dayKey(start), through: range.through };
  }
  if (queryRange) {
    const from = shift ? shiftDay(queryRange.from, shift) : queryRange.from;
    const through = shift ? shiftDay(queryRange.through, shift) : queryRange.through;
    where.push(`${timeField.sql} >= ? AND ${timeField.sql} < ?`);
    params.push(`${from}T00:00:00`, `${through}T00:00:00`);
  }
  if (bucket) {
    // An offset series is drawn on the period it is compared with: its dates move forward by the offset.
    const modifiers: Modifier[] = shift ? [{ amount: -shift.amount, unit: shift.unit === "day" ? "days" : "months" }] : [];
    where.push(`${timeField.sql} IS NOT NULL`);
    select.push(`${bucketExpression(bucket, timeExpr(timeField.sql, modifiers))} AS bucket`);
    groupBy.push("bucket");
  }

  const groupKey = cleanText(spec.group_by);
  let group: Dimension | null = null;
  if (groupKey) {
    const resolved = resolveDimension(groupKey, source, context.tzMinutes, joins);
    group = resolved.dim;
    select.push(`${resolved.sql} AS grp`);
    if (!resolved.dim.part && resolved.dim.field.labelSql) select.push(`${resolved.dim.field.labelSql} AS grp_label`);
    groupBy.push("grp");
  }
  const splitKey = cleanText(spec.split_by);
  let split: Dimension | null = null;
  if (splitKey) {
    if (!groupKey) throw badRequest("stats_split_invalid", "split_by is a second breakdown: give group_by too.");
    const resolved = resolveDimension(splitKey, source, context.tzMinutes, joins);
    split = resolved.dim;
    select.push(`${resolved.sql} AS split`);
    if (!resolved.dim.part && resolved.dim.field.labelSql) select.push(`${resolved.dim.field.labelSql} AS split_label`);
    groupBy.push("split");
  }

  compileFilters(spec.filters, source, where, params, joins, context.tzMinutes);

  // order_by: groups ordered by a field ("the last 20 jobs closed": group_by project_id, order_by completed_at desc, limit 20).
  const orderBy = asObject(spec.order_by);
  let orderSql = "";
  if (cleanText(orderBy.field)) {
    if (!groupKey || bucket) throw badRequest("stats_order_by_invalid", "order_by orders groups: give group_by and no time bucket.");
    const field = resolveField(cleanText(orderBy.field), source);
    if (field.join) joins.add(field.join);
    orderSql = `MAX(${field.sql}) ${cleanText(orderBy.dir).toLowerCase() === "asc" ? "ASC" : "DESC"}`;
  }
  const projectJoin = (left: string) => ` LEFT JOIN stats_projects p ON p.organization_id = ${left}.organization_id AND p.project_id = ${left}.project_id`;
  const from = source === "events"
    ? `stats_events e${joins.has("project") ? projectJoin("e") : ""}`
    : kind
      ? `stats_records r${joins.has("project") ? projectJoin("r") : ""}`
      : "stats_projects";

  const limit = Math.min(MAX_GROUPS, Math.max(1, Math.floor(Number(spec.limit) || 50)));
  // Weekdays, hours and months read in their own order unless asked otherwise.
  const sortKey = cleanText(spec.sort || (bucket ? "bucket_asc" : group?.part ? "group_asc" : groupKey ? "value_desc" : ""));

  if (percentile !== null) {
    if (measureSql === "*") throw badRequest("stats_measure_required", `Aggregation '${agg}' needs a measure field.`);
    const sql = `SELECT ${[...select.filter((part) => !/ AS (grp_label|split_label)$/.test(part)), `${measureSql} AS value`].join(", ")} FROM ${from} WHERE ${[...where, `${measureSql} IS NOT NULL`].join(" AND ")} LIMIT ${MAX_PERCENTILE_VALUES + 1}`;
    return { sql, params, hasGroup: Boolean(group), hasSplit: Boolean(split), hasBucket: Boolean(bucket), bucket, range: queryRange, agg, group, split, percentile, limit, sort: sortKey };
  }

  select.push(`${aggSql} AS value`, "COUNT(*) AS row_count");

  const order = orderSql ? orderSql : sortKey === "value_asc" ? "value ASC"
    : sortKey === "group_asc" ? (groupBy.includes("grp") ? "grp ASC" : "value DESC")
      : sortKey === "bucket_asc" ? (groupBy.length ? groupBy.join(", ") : "value DESC")
        : groupBy.length ? "value DESC" : "";

  const having = asObject(spec.having);
  let havingSql = "";
  if (Object.keys(having).length) {
    const op = cleanText(having.op || "gt");
    const symbol = { gt: ">", gte: ">=", lt: "<", lte: "<=", eq: "=", neq: "<>" }[op];
    if (!symbol || !Number.isFinite(Number(having.value))) throw badRequest("stats_having_invalid", "having is { op: gt|gte|lt|lte|eq|neq, value: <number> } on the aggregated value.");
    if (!groupBy.length) throw badRequest("stats_having_invalid", "having filters groups: give group_by.");
    havingSql = ` HAVING ${aggSql} ${symbol} ?`;
  }

  const sql = `SELECT ${select.join(", ")} FROM ${from} WHERE ${where.join(" AND ")}`
    + (groupBy.length ? ` GROUP BY ${groupBy.join(", ")}` : "")
    + havingSql
    + (order ? ` ORDER BY ${order}` : "")
    + (groupBy.length ? ` LIMIT ${groupKey && !bucket && !splitKey ? limit : MAX_RESULT_ROWS + 1}` : "");
  if (havingSql) params.push(Number(having.value));

  return { sql, params, hasGroup: Boolean(group), hasSplit: Boolean(split), hasBucket: Boolean(bucket), bucket, range: queryRange, agg, group, split, percentile, limit, sort: sortKey };
}

// ── Formula evaluation ─────────────────────────────────────────────────────

// Numbers, input names, + - * /, parentheses and a few functions (GP-538): max(a, b, ...), min(...), abs(x),
// round(x[, digits]), floor(x), ceil(x). A null input makes the result null; division by zero is null.
type Token = { type: "num" | "name" | "op" | "paren" | "comma"; value: string };
type Formula =
  | { type: "num"; value: number }
  | { type: "name"; name: string }
  | { type: "neg"; arg: Formula }
  | { type: "bin"; op: string; left: Formula; right: Formula }
  | { type: "call"; fn: string; args: Formula[] };
const FORMULA_FUNCTIONS: Record<string, [number, number]> = { max: [1, 8], min: [1, 8], abs: [1, 1], round: [1, 2], floor: [1, 1], ceil: [1, 1] };

function tokenizeFormula(expr: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /\s*(\d+(?:\.\d+)?|[a-zA-Z_][a-zA-Z0-9_]*|[+\-*/(),])/y;
  let index = 0;
  while (index < expr.length) {
    pattern.lastIndex = index;
    const match = pattern.exec(expr);
    if (!match || !match[1]) {
      if (!expr.slice(index).trim()) break;
      throw badRequest("stats_formula_invalid", `Formula has an invalid token near '${expr.slice(index, index + 8)}'.`);
    }
    const value = match[1];
    tokens.push({
      type: /^\d/.test(value) ? "num" : /^[a-zA-Z_]/.test(value) ? "name" : value === "(" || value === ")" ? "paren" : value === "," ? "comma" : "op",
      value
    });
    index = pattern.lastIndex;
  }
  if (!tokens.length) throw badRequest("stats_formula_invalid", "Formula is empty.");
  return tokens;
}

function parseFormula(expr: string): Formula {
  const tokens = tokenizeFormula(expr);
  let index = 0;
  const peek = () => tokens[index];
  const fail = (message: string): never => { throw badRequest("stats_formula_invalid", message); };
  const expect = (value: string) => { if (peek()?.value !== value) fail(`Formula expects '${value}' near token ${index + 1}.`); index += 1; };
  const primary = (): Formula => {
    const token = peek();
    if (!token) return fail("Formula is malformed.");
    index += 1;
    if (token.type === "num") return { type: "num", value: Number(token.value) };
    if (token.value === "-") return { type: "neg", arg: primary() };
    if (token.value === "(") { const inner = sum(); expect(")"); return inner; }
    if (token.type === "name") {
      if (peek()?.value !== "(") return { type: "name", name: token.value };
      const fn = token.value.toLowerCase();
      const arity = FORMULA_FUNCTIONS[fn];
      if (!arity) fail(`Unknown formula function '${token.value}'. Use ${Object.keys(FORMULA_FUNCTIONS).join(", ")}.`);
      index += 1;
      const args: Formula[] = [sum()];
      while (peek()?.type === "comma") { index += 1; args.push(sum()); }
      expect(")");
      if (args.length < arity![0] || args.length > arity![1]) fail(`${fn}() takes ${arity![0]} to ${arity![1]} values.`);
      return { type: "call", fn, args };
    }
    return fail(`Formula has an unexpected '${token.value}'.`);
  };
  const product = (): Formula => {
    let left = primary();
    while (peek()?.value === "*" || peek()?.value === "/") { const op = peek()!.value; index += 1; left = { type: "bin", op, left, right: primary() }; }
    return left;
  };
  function sum(): Formula {
    let left = product();
    while (peek()?.value === "+" || peek()?.value === "-") { const op = peek()!.value; index += 1; left = { type: "bin", op, left, right: product() }; }
    return left;
  }
  const result = sum();
  if (index < tokens.length) fail("Formula is malformed (unbalanced parentheses or a missing operator).");
  return result;
}

function formulaNames(node: Formula): string[] {
  if (node.type === "name") return [node.name];
  if (node.type === "neg") return formulaNames(node.arg);
  if (node.type === "bin") return [...formulaNames(node.left), ...formulaNames(node.right)];
  if (node.type === "call") return node.args.flatMap(formulaNames);
  return [];
}

function evaluateFormula(node: Formula, values: Record<string, number | null>): number | null {
  const result = ((): number | null => {
    switch (node.type) {
      case "num": return node.value;
      case "name":
        if (!(node.name in values)) throw badRequest("stats_formula_invalid", `Formula references unknown input '${node.name}'.`);
        return values[node.name] ?? 0;
      case "neg": { const value = evaluateFormula(node.arg, values); return value === null ? null : -value; }
      case "bin": {
        const left = evaluateFormula(node.left, values), right = evaluateFormula(node.right, values);
        if (left === null || right === null) return null;
        if (node.op === "/") return right === 0 ? null : left / right;
        return node.op === "*" ? left * right : node.op === "+" ? left + right : left - right;
      }
      case "call": {
        const args = node.args.map((arg) => evaluateFormula(arg, values));
        if (args.some((arg) => arg === null)) return null;
        const numbers = args as number[];
        if (node.fn === "max") return Math.max(...numbers);
        if (node.fn === "min") return Math.min(...numbers);
        if (node.fn === "abs") return Math.abs(numbers[0] as number);
        if (node.fn === "floor") return Math.floor(numbers[0] as number);
        if (node.fn === "ceil") return Math.ceil(numbers[0] as number);
        const factor = 10 ** Math.max(0, Math.min(6, Math.floor(numbers[1] ?? 0)));
        return Math.round((numbers[0] as number) * factor) / factor;
      }
    }
  })();
  return result === null || !Number.isFinite(result) ? null : result;
}

// ── Execution ──────────────────────────────────────────────────────────────

export type MetricRow = {
  bucket?: string;
  group?: string;
  group_label?: string;
  split?: string;
  split_label?: string;
  value: number | null;
  row_count?: number;
};

function percentileOf(values: number[], p: number) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(position), upper = Math.ceil(position);
  return (sorted[lower] as number) + ((sorted[upper] as number) - (sorted[lower] as number)) * (position - lower);
}

async function runCompiled(compiled: Compiled): Promise<MetricRow[]> {
  const rows = (await getStatsDatabase().prepare(compiled.sql).all(...(compiled.params as never[])));
  if (compiled.percentile !== null) {
    if (rows.length > MAX_PERCENTILE_VALUES) throw badRequest("stats_result_too_large", "Too many values for a median or percentile; add filters or a shorter period.");
    const groups = new Map<string, { row: MetricRow; values: number[] }>();
    for (const raw of rows) {
      const row = asObject(raw);
      const value = Number(row.value);
      if (!Number.isFinite(value)) continue;
      const key = `${cleanText(row.bucket)}\u0000${cleanText(row.grp)}\u0000${cleanText(row.split)}`;
      if (!groups.has(key)) {
        const base: MetricRow = { value: null };
        if (compiled.hasBucket) base.bucket = cleanText(row.bucket);
        if (compiled.hasGroup) base.group = cleanText(row.grp);
        if (compiled.hasSplit) base.split = cleanText(row.split);
        groups.set(key, { row: base, values: [] });
      }
      groups.get(key)!.values.push(value);
    }
    let result = [...groups.values()].map(({ row, values }) => ({ ...row, value: percentileOf(values, compiled.percentile as number), row_count: values.length }));
    if (!compiled.hasBucket && !compiled.hasGroup && !result.length) result = [{ value: null, row_count: 0 }];
    if (compiled.hasBucket) result.sort((a, b) => cleanText(a.bucket).localeCompare(cleanText(b.bucket)));
    else if (compiled.hasGroup) {
      result.sort((a, b) => compiled.sort === "value_asc" ? Number(a.value) - Number(b.value) : compiled.sort === "group_asc" ? cleanText(a.group).localeCompare(cleanText(b.group)) : Number(b.value) - Number(a.value));
      if (!compiled.hasSplit) result = result.slice(0, compiled.limit);
    }
    return result;
  }
  if (rows.length > MAX_RESULT_ROWS) {
    throw badRequest("stats_result_too_large", "This query returns too many rows; use a coarser time bucket or add filters.");
  }
  return rows.map((raw) => {
    const row = asObject(raw);
    const value = row.value === null || row.value === undefined ? null : Number(row.value);
    const result: MetricRow = { value: value !== null && Number.isFinite(value) ? value : null, row_count: Number(row.row_count || 0) };
    if (compiled.hasBucket) result.bucket = cleanText(row.bucket);
    if (compiled.hasGroup) {
      result.group = cleanText(row.grp);
      if (row.grp_label !== undefined && row.grp_label !== null) result.group_label = cleanText(row.grp_label);
    }
    if (compiled.hasSplit) {
      result.split = cleanText(row.split);
      if (row.split_label !== undefined && row.split_label !== null) result.split_label = cleanText(row.split_label);
    }
    return result;
  });
}

// ── Empty buckets ──────────────────────────────────────────────────────────

// The bucket a day falls in, as bucketExpression writes it (UTC; weeks start on Monday).
function bucketOf(bucket: string, day: Date): string {
  const year = day.getUTCFullYear(), month = day.getUTCMonth();
  switch (bucket) {
    case "day": return dayKey(day);
    case "week": return dayKey(mondayOf(day));
    case "month": return `${year}-${String(month + 1).padStart(2, "0")}`;
    case "quarter": return `${year}-Q${Math.floor(month / 3) + 1}`;
    default: return String(year);
  }
}

// The first day of a bucket key, or null when the key is not one bucketOf writes.
function bucketStart(bucket: string, key: string): Date | null {
  const match = bucket === "quarter" ? key.match(/^(\d{4})-Q([1-4])$/)
    : bucket === "year" ? key.match(/^(\d{4})$/)
      : bucket === "month" ? key.match(/^(\d{4})-(\d{2})$/)
        : key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  if (bucket === "quarter") return new Date(Date.UTC(year, (Number(match[2]) - 1) * 3, 1));
  if (bucket === "year") return new Date(Date.UTC(year, 0, 1));
  if (bucket === "month") return new Date(Date.UTC(year, Number(match[2]) - 1, 1));
  return new Date(Date.UTC(year, Number(match[2]) - 1, Number(match[3])));
}

/** Every bucket key of a period, or null when there are more than a result may hold. */
function bucketKeys(bucket: string, first: Date, lastKey: string): string[] | null {
  const keys: string[] = [];
  for (let start: Date = first; ; start = bucketStep(bucket, start, 1)) {
    const key = bucketOf(bucket, start);
    if (key > lastKey) break;
    if (keys.length >= MAX_RESULT_ROWS) return null;
    keys.push(key);
  }
  return keys;
}

const emptyValue = (agg: string) => agg === "count" || agg === "count_distinct" || agg === "sum" ? 0 : null;

/**
 * A time series has a row for every bucket of its period, not only the buckets that had data (GP-487: "Last 12
 * months" drew Dec–Mar). The period is the query's range, or the first to the last bucket with data when it has none.
 * An empty bucket counts and sums to 0; an average, minimum or maximum of nothing is null. Grouped series are filled
 * per group only when a running total or rolling window needs every bucket (`perGroup`).
 */
function fillEmptyBuckets(rows: MetricRow[], compiled: Compiled, perGroup = false): MetricRow[] {
  if (!compiled.hasBucket || !BUCKETS.has(compiled.bucket)) return rows;
  if ((compiled.hasGroup || compiled.hasSplit) && !perGroup) return rows;
  const bucket = compiled.bucket;
  const sorted = rows.map((row) => cleanText(row.bucket)).filter(Boolean).sort();
  const first = compiled.range ? bucketStart(bucket, bucketOf(bucket, new Date(`${compiled.range.from}T00:00:00Z`))) : sorted.length ? bucketStart(bucket, sorted[0] as string) : null;
  const lastKey = compiled.range ? bucketOf(bucket, new Date(new Date(`${compiled.range.through}T00:00:00Z`).getTime() - DAY_MS)) : sorted[sorted.length - 1];
  if (!first || !lastKey) return rows;
  const keys = bucketKeys(bucket, first, lastKey);
  if (!keys) return rows;
  const series = new Map<string, MetricRow[]>();
  for (const row of rows) {
    const id = `${row.group ?? ""}\u0000${row.split ?? ""}`;
    series.set(id, [...(series.get(id) || []), row]);
  }
  if (!series.size && !(compiled.hasGroup || compiled.hasSplit)) series.set("\u0000", []);
  const filled: MetricRow[] = [];
  for (const seriesRows of series.values()) {
    const sample = seriesRows[0];
    const byKey = new Map(seriesRows.map((row) => [cleanText(row.bucket), row]));
    for (const key of keys) {
      const base: MetricRow = { value: emptyValue(compiled.agg), row_count: 0, bucket: key };
      if (sample?.group !== undefined) Object.assign(base, { group: sample.group, ...(sample.group_label !== undefined ? { group_label: sample.group_label } : {}) });
      if (sample?.split !== undefined) Object.assign(base, { split: sample.split, ...(sample.split_label !== undefined ? { split_label: sample.split_label } : {}) });
      filled.push(byKey.get(key) ?? base);
      byKey.delete(key);
    }
    // Rows outside the period (none expected) are kept.
    filled.push(...byKey.values());
  }
  if (filled.length > MAX_RESULT_ROWS) return rows;
  return filled.sort((a, b) => cleanText(a.bucket).localeCompare(cleanText(b.bucket)));
}

// ── Transforms over the rows: running totals, rolling windows, shares ──────

function seriesKey(row: MetricRow) {
  return `${row.group ?? ""}\u0000${row.split ?? ""}`;
}

function applyTransforms(rows: MetricRow[], spec: JsonObject, compiled: Compiled, displayFrom: string | null): MetricRow[] {
  let result = rows;
  const rolling = Math.floor(Number(spec.rolling ?? 0));
  const rollingAgg = cleanText(spec.rolling_agg) || (["count", "count_distinct", "sum"].includes(compiled.agg) ? "sum" : "avg");
  if (rolling > 1 && compiled.hasBucket) {
    const bySeries = new Map<string, MetricRow[]>();
    for (const row of result) bySeries.set(seriesKey(row), [...(bySeries.get(seriesKey(row)) || []), row]);
    const next: MetricRow[] = [];
    for (const series of bySeries.values()) {
      series.sort((a, b) => cleanText(a.bucket).localeCompare(cleanText(b.bucket)));
      series.forEach((row, index) => {
        const window = series.slice(Math.max(0, index - rolling + 1), index + 1).map((entry) => entry.value).filter((value): value is number => value !== null);
        const total = window.reduce((sum, value) => sum + value, 0);
        next.push({ ...row, value: !window.length ? null : rollingAgg === "avg" ? total / window.length : total });
      });
    }
    result = next;
  }
  // The buckets fetched only to fill the first windows are not part of the period.
  if (displayFrom && compiled.hasBucket) {
    const firstKey = bucketOf(compiled.bucket, new Date(`${displayFrom}T00:00:00Z`));
    result = result.filter((row) => cleanText(row.bucket) >= firstKey);
  }
  if (spec.cumulative === true && compiled.hasBucket) {
    const totals = new Map<string, number>();
    result = [...result].sort((a, b) => cleanText(a.bucket).localeCompare(cleanText(b.bucket))).map((row) => {
      const total = (totals.get(seriesKey(row)) || 0) + (row.value ?? 0);
      totals.set(seriesKey(row), total);
      return { ...row, value: total };
    });
  }
  const share = cleanText(spec.percent_of_total === true ? "total" : spec.share);
  if (share && share !== "false") {
    // Each value as a percent of its bucket's total (or of the whole when not bucketed).
    const totals = new Map<string, number>();
    const scope = (row: MetricRow) => share === "split" ? `${row.bucket ?? ""}\u0000${row.group ?? ""}` : cleanText(row.bucket);
    for (const row of result) totals.set(scope(row), (totals.get(scope(row)) || 0) + (row.value ?? 0));
    result = result.map((row) => {
      const total = totals.get(scope(row)) || 0;
      return { ...row, value: row.value === null || !total ? null : (row.value / total) * 100 };
    });
  }
  return result;
}

/**
 * A dashboard widget's own period (`time_preset`, GP-487) over its metric: every time-bound spec in it (one naming a
 * time field, preset or range) takes that preset instead of its own; specs with no time (`time: {}`, a point in
 * time) stay as they are. 'all_time' drops the range and keeps the field and bucket. An offset (a comparison series)
 * is kept, so "this period vs the same period last year" follows the widget's period.
 */
export function applyTimePreset(specValue: unknown, preset: string): JsonObject {
  const clone = JSON.parse(JSON.stringify(asObject(specValue))) as JsonObject;
  const apply = (node: JsonObject) => {
    const time = asObject(node.time);
    if (cleanText(time.field) || cleanText(time.preset) || cleanText(time.from)) {
      const { from: _from, through: _through, preset: _preset, ...rest } = time;
      node.time = preset === "all_time" ? rest : { ...rest, preset };
    }
    const inputs = asObject(node.inputs);
    for (const key of Object.keys(inputs)) apply(asObject(inputs[key]));
  };
  apply(clone);
  return clone;
}

function rowKey(row: MetricRow) {
  return `${row.bucket ?? ""}\u0000${row.group ?? ""}\u0000${row.split ?? ""}`;
}

type ExecuteContext = { structure?: OrganizationStructure; tzMinutes?: number; userNames?: Map<string, string> };

async function userNames(orgId: string, context: ExecuteContext) {
  if (context.userNames) return context.userNames;
  const names = new Map<string, string>();
  try {
    for (const doc of await listDocuments(orgId, "users")) {
      const record = asObject(doc);
      const data = asObject(record.data);
      const name = cleanText(data.name || `${cleanText(data.first_name)} ${cleanText(data.last_name)}`) || cleanText(data.email);
      if (cleanText(record.id) && name) names.set(cleanText(record.id), name);
    }
  } catch {}
  context.userNames = names;
  return names;
}

/** Names the groups a person reads: date parts, users. Other dimensions are named by the warehouse or are their value. */
async function labelRows(orgId: string, rows: MetricRow[], compiled: Compiled, context: ExecuteContext) {
  for (const [dim, key, labelKey] of [[compiled.group, "group", "group_label"], [compiled.split, "split", "split_label"]] as const) {
    if (!dim) continue;
    if (dim.part) {
      for (const row of rows) if (row[key] !== undefined) row[labelKey] = datePartLabel(dim.part, cleanText(row[key]));
    } else if (dim.field.ref === "user") {
      const names = await userNames(orgId, context);
      for (const row of rows) {
        const id = cleanText(row[key]);
        if (row[key] !== undefined && !row[labelKey]) row[labelKey] = names.get(id) || (id ? id : "Unassigned");
      }
    }
  }
  return rows;
}

export async function executeMetricSpec(orgId: string, specValue: unknown, now = new Date(), structureOrContext?: OrganizationStructure | ExecuteContext): Promise<MetricRow[]> {
  const context: ExecuteContext = structureOrContext && "catalog" in (structureOrContext as object)
    ? { structure: structureOrContext as OrganizationStructure }
    : (structureOrContext as ExecuteContext) || {};
  const spec = asObject(specValue);
  // rollup: the rows (groups) as one number per bucket: the average of each job's margin, the sum of a formula's rows.
  const rollup = cleanText(spec.rollup);
  if (rollup) {
    if (!["avg", "sum", "min", "max", "median", "count"].includes(rollup)) throw badRequest("stats_rollup_invalid", "rollup is avg, sum, min, max, median or count.");
    const { rollup: _rollup, ...inner } = spec;
    const rows = await executeMetricSpec(orgId, inner, now, context);
    const buckets = new Map<string, number[]>();
    for (const row of rows) if (row.value !== null) buckets.set(cleanText(row.bucket), [...(buckets.get(cleanText(row.bucket)) || []), row.value]);
    const bucketed = rows.some((row) => row.bucket !== undefined);
    const keys = bucketed ? [...new Set(rows.map((row) => cleanText(row.bucket)))].sort() : [""];
    return keys.map((key) => {
      const values = buckets.get(key) || [];
      const total = values.reduce((sum, value) => sum + value, 0);
      const value = rollup === "count" ? values.length : !values.length ? (rollup === "sum" ? 0 : null)
        : rollup === "sum" ? total : rollup === "avg" ? total / values.length : rollup === "min" ? Math.min(...values) : rollup === "max" ? Math.max(...values) : percentileOf(values, 50);
      return { ...(bucketed ? { bucket: key } : {}), value, row_count: values.length };
    });
  }
  if (cleanText(spec.formula)) {
    const inputs = asObject(spec.inputs);
    const names = Object.keys(inputs).slice(0, 8);
    if (!names.length) throw badRequest("stats_formula_invalid", "Formula metrics need an inputs map of named sub-queries.");
    const formula = parseFormula(cleanText(spec.formula));
    const inputRows = new Map<string, MetricRow[]>();
    const scalars = new Set<string>();
    let shapeSignature = "";
    for (const name of names) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) throw badRequest("stats_formula_invalid", `Input name '${name}' is invalid.`);
      const inputSpec = asObject(inputs[name]);
      const signature = `${cleanText(inputSpec.group_by)}|${cleanText(inputSpec.split_by)}|${cleanText(asObject(inputSpec.time).bucket)}`;
      // An input with no breakdown is one number, used for every group (a share of the total, a target).
      if (signature === "||") scalars.add(name);
      else if (!shapeSignature) shapeSignature = signature;
      else if (signature !== shapeSignature) {
        throw badRequest("stats_formula_invalid", "Formula inputs must share the same group_by, split_by and time bucket (an input with none is one number for every group).");
      }
      inputRows.set(name, (await executeMetricSpec(orgId, inputSpec, now, context)));
    }
    const keys = new Map<string, MetricRow>();
    for (const [name, rows] of inputRows) {
      if (scalars.has(name) && shapeSignature) continue;
      for (const row of rows) {
        if (!keys.has(rowKey(row))) {
          keys.set(rowKey(row), {
            ...(row.bucket !== undefined ? { bucket: row.bucket } : {}),
            ...(row.group !== undefined ? { group: row.group, group_label: row.group_label } : {}),
            ...(row.split !== undefined ? { split: row.split, split_label: row.split_label } : {}),
            value: null
          });
        }
      }
    }
    const results: MetricRow[] = [];
    for (const [key, base] of keys) {
      const values: Record<string, number> = {};
      for (const name of names) {
        const rows = inputRows.get(name) || [];
        const match = scalars.has(name) ? rows[0] : rows.find((row) => rowKey(row) === key);
        values[name] = match && match.value !== null ? match.value : 0;
      }
      results.push({ ...base, value: evaluateFormula(formula, values) });
    }
    const sort = cleanText(spec.sort);
    results.sort((a, b) => cleanText(a.bucket).localeCompare(cleanText(b.bucket))
      || (sort === "value_desc" ? Number(b.value ?? -Infinity) - Number(a.value ?? -Infinity) : sort === "value_asc" ? Number(a.value ?? Infinity) - Number(b.value ?? Infinity) : cleanText(a.group).localeCompare(cleanText(b.group))));
    const limit = Math.floor(Number(spec.limit) || 0);
    return limit > 0 && !results.some((row) => row.bucket !== undefined) ? results.slice(0, limit) : results;
  }
  const source = sourceOf(spec);
  const departmentField = source === 'events' ? 'actor_department_id' : 'owner_department_id';
  const virtualFields = [departmentField, 'region_id'];
  if (virtualFields.includes(cleanText(spec.split_by))) throw badRequest('stats_split_invalid', 'Departments and regions can be group_by, not split_by.');
  if ((source === "projects" || source === "events") && (virtualFields.includes(cleanText(spec.group_by)) || asArray(spec.filters).some(raw => virtualFields.includes(cleanText(asObject(raw).field))))) {
    const units = context.structure || await resolveOrganizationStructure(orgId);
    context.structure = units;
    const base = { ...spec, filters: asArray(spec.filters).map(raw => {
      const filter = asObject(raw), field = cleanText(filter.field);
      if (!virtualFields.includes(field)) return filter;
      const op = cleanText(filter.op || 'eq');
      if (!['eq','in','neq','not_in'].includes(op)) throw badRequest('stats_department_filter', 'Department and unit filters support equals or in.');
      const selected = (Array.isArray(filter.values) ? filter.values : [filter.value]).map(String);
      let members: string[];
      // A region filter is a filter on the branches the region holds (docs/architecture/branches.md).
      if (field === 'region_id') members = [...new Set(units.regions.filter(region => selected.includes(region.id)).flatMap(region => region.branch_ids))]; else members = units.users.filter(user=>user.department_ids.some(id=>selected.includes(id))).map(user=>user.id);
      return { field:field==='region_id'?'branch_id':source==='events'?'actor_user_id':'primary_user_id', op:['neq','not_in'].includes(op)?'not_in':'in', values:members.length?members:['__no_matching_members__'] };
    }) };
    const groupKey=cleanText(spec.group_by);
    if (virtualFields.includes(groupKey)) {
      const entries=(groupKey==='region_id'?units.regions:units.catalog.departments).filter(entry=>entry.status!=='archived');
      if(entries.length>500)throw badRequest('stats_group_budget','Use at most 500 organizational groups.');
      const result: MetricRow[]=[];
      for(const entry of entries) for(const row of await executeMetricSpec(orgId,{...base,group_by:undefined,filters:[...base.filters,{field:groupKey,op:'eq',value:entry.id}]},now,context)) result.push({...row,group:entry.id,group_label:entry.label});
      return result.sort((a,b)=>cleanText(a.bucket).localeCompare(cleanText(b.bucket)) || (cleanText(spec.sort)==='group_asc'?cleanText(a.group_label).localeCompare(cleanText(b.group_label)):Number(b.value||0)-Number(a.value||0))).slice(0,MAX_RESULT_ROWS);
    }
    return executeMetricSpec(orgId,base,now,context);
  }
  const compiled = compileMetric(orgId, spec, now, { tzMinutes: context.tzMinutes ?? 0 });
  const transformed = spec.cumulative === true || Number(spec.rolling) > 1;
  const displayFrom = Number(spec.rolling) > 1 ? resolveTimeRange(asObject(spec.time), now)?.from ?? null : null;
  const rows = fillEmptyBuckets(await runCompiled(compiled), compiled, transformed);
  return labelRows(orgId, applyTransforms(rows, spec, compiled, displayFrom), compiled, context);
}

// Validates a spec without running it (used before saving views).
export function validateMetricSpec(specValue: unknown) {
  const spec = asObject(specValue);
  if (cleanText(spec.rollup) && !["avg", "sum", "min", "max", "median", "count"].includes(cleanText(spec.rollup))) throw badRequest("stats_rollup_invalid", "rollup is avg, sum, min, max, median or count.");
  if (cleanText(spec.formula)) {
    const inputs = asObject(spec.inputs);
    const names = Object.keys(inputs);
    if (!names.length) throw badRequest("stats_formula_invalid", "Formula metrics need an inputs map of named sub-queries.");
    for (const name of formulaNames(parseFormula(cleanText(spec.formula)))) if (!names.includes(name)) throw badRequest("stats_formula_invalid", `Formula references unknown input '${name}'.`);
    for (const name of names) validateMetricSpec(inputs[name]);
    return;
  }
  compileMetric("validation", spec, new Date());
}

/** The company's current offset from UTC in minutes, for hour-of-day and weekday breakdowns. */
async function organizationOffsetMinutes(orgId: string, now: Date) {
  try {
    const timezone = await configuredOrganizationTimezone(orgId, "default");
    if (!timezone) return 0;
    const parts = zonedParts(now, timezone);
    const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    return Math.round((local - Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours(), now.getUTCMinutes())) / 60_000);
  } catch {
    return 0;
  }
}

// Batch execution with the version-keyed query cache. Cache keys embed the
// org's data version and the concretely-resolved time range, so entries are
// naturally invalidated by warehouse changes and by day rollover.
export async function executeStatsQueries(orgId: string, queries: JsonObject, options: { ttlMs?: number; now?: Date } = {}) {
  const now = options.now ?? new Date();
  const state = (await ensureSyncState(orgId));
  const version = Number(state.data_version || 1);
  const results: JsonObject = {};
  // An organization with no records yet has no structure: only department and region breakdowns need one.
  const structure = await resolveOrganizationStructure(orgId).catch(() => undefined);
  const context: ExecuteContext = { structure, tzMinutes: await organizationOffsetMinutes(orgId, now) };
  const organizationRevision = createHash('sha256').update(JSON.stringify(structure ?? null)).digest('base64url');
  const keys = Object.keys(queries).slice(0, 32);
  for (const key of keys) {
    const spec = asObject(queries[key]);
    const resolved = resolveResolvedSpec(spec, now);
    const cacheKey = createHash("sha256")
      .update(`${orgId}\u0000${version}\u0000${organizationRevision}\u0000${context.tzMinutes}\u0000${JSON.stringify(resolved)}`)
      .digest("base64url");
    const cached = (await readCachedQuery(cacheKey));
    if (cached && cached.payload) {
      results[key] = { rows: cached.payload, cached: true, computed_at: cached.computed_at };
      continue;
    }
    const rows = (await executeMetricSpec(orgId, resolved, now, context));
    (await writeCachedQuery(orgId, cacheKey, rows, options.ttlMs ?? DEFAULT_CACHE_TTL_MS));
    results[key] = { rows, cached: false, computed_at: now.toISOString() };
  }
  return { results, data_version: version };
}

// Rewrites relative time presets to concrete from/through dates so equivalent
// requests share cache entries (and keys change at day boundaries). An offset
// that depends on the preset (previous_period) is made concrete first.
function resolveResolvedSpec(spec: JsonObject, now: Date): JsonObject {
  const clone = JSON.parse(JSON.stringify(spec)) as JsonObject;
  const rewrite = (node: JsonObject) => {
    const time = asObject(node.time);
    if (Object.keys(time).length) {
      const range = resolveTimeRange(time, now);
      const shift = resolveOffset(time, range);
      node.time = {
        ...(cleanText(time.field) ? { field: cleanText(time.field) } : {}),
        ...(cleanText(time.bucket) ? { bucket: cleanText(time.bucket) } : {}),
        ...(range ? { from: range.from, through: range.through } : {}),
        ...(shift ? { offset: shiftText(shift) } : {})
      };
    }
    const inputs = asObject(node.inputs);
    for (const key of Object.keys(inputs)) rewrite(asObject(inputs[key]));
  };
  rewrite(clone);
  return clone;
}
