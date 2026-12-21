// Stats service: the schema catalog (what the UI builder and the agent can
// see), dashboard-view validation and CRUD, and preset instantiation.

import { isPoolKind } from "../platform/dashboards/pool.js";
import { badRequest, notFound } from "../platform/errors.js";
import { listDocuments } from "../platform/storage.js";
import { resolveOrganizationStructure } from '../workforce/organization-structure.js';
import { getWorkDatabase } from "../work/storage.js";
import { describeStatsFields, isTimePreset, statsSources, validateMetricSpec, TIME_PRESETS } from "./metrics.js";
import { GRID_COLUMNS, isBound, parseSpan, SIZE_SPANS } from "./layout.js";
import { METRIC_PRESETS, VIEW_PRESETS, viewPreset } from "./presets.js";
import {
  deleteViewRecord,
  ensureSyncState,
  getStatsDatabase,
  listViewRecords,
  readViewRecord,
  saveViewRecord,
  updateSyncState,
  warehouseCoverage,
  type JsonObject
} from "./storage.js";

// GP-538: area, stacked_bar, heatmap (group_by x split_by) and progress (a KPI against `goal`) too.
export const WIDGET_TYPES = ["kpi", "line", "area", "bar", "stacked_bar", "donut", "table", "leaderboard", "funnel", "heatmap", "progress"] as const;
export const WIDGET_SIZES = ["sm", "md", "lg", "xl"] as const;
export const WIDGET_FORMATS = ["number", "money", "percent", "days", "hours", "decimal"] as const;
export const MAX_WIDGETS = 24;

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
}

function asArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

// ── Schema catalog ─────────────────────────────────────────────────────────

async function distinctColumn(orgId: string, column: string, where = "") {
  return (await getStatsDatabase()
    .prepare(`SELECT DISTINCT ${column} AS value FROM stats_projects WHERE organization_id = ?${where ? ` AND ${where}` : ""} ORDER BY 1 LIMIT 200`)
    .all(orgId))
    .map((row) => cleanText(asObject(row).value))
    .filter(Boolean);
}

/** What the record kinds hold (GP-538): the assignees on work, and the type and status values of each kind, so filters use real values. */
async function recordCatalog(orgId: string) {
  const db = getStatsDatabase();
  const assignees = (await db.prepare(`SELECT subject_kind AS kind, subject_id AS id, MAX(subject_label) AS name, MAX(subject_type) AS type, COUNT(DISTINCT project_id) AS projects
    FROM stats_records WHERE organization_id = ? AND kind = 'assignment' AND subject_id <> '' GROUP BY subject_kind, subject_id ORDER BY 5 DESC LIMIT 300`).all(orgId))
    .map((row) => asObject(row)).map((row) => ({ kind: cleanText(row.kind), id: cleanText(row.id), name: cleanText(row.name), type: cleanText(row.type), projects: Number(row.projects || 0) }));
  const values: Record<string, { types: string[]; statuses: string[] }> = {};
  for (const raw of await db.prepare(`SELECT kind, type, status, COUNT(*) AS count FROM stats_records WHERE organization_id = ? GROUP BY kind, type, status ORDER BY 4 DESC LIMIT 600`).all(orgId)) {
    const row = asObject(raw);
    const entry = values[cleanText(row.kind)] ??= { types: [], statuses: [] };
    if (cleanText(row.type) && !entry.types.includes(cleanText(row.type)) && entry.types.length < 40) entry.types.push(cleanText(row.type));
    if (cleanText(row.status) && !entry.statuses.includes(cleanText(row.status)) && entry.statuses.length < 20) entry.statuses.push(cleanText(row.status));
  }
  const eventTypes = (await db.prepare("SELECT type, COUNT(*) AS count FROM stats_events WHERE organization_id = ? GROUP BY type ORDER BY 2 DESC LIMIT 120").all(orgId))
    .map((row) => cleanText(asObject(row).type)).filter(Boolean);
  return { assignees, record_values: values, event_types: eventTypes, coverage: await warehouseCoverage(orgId) };
}

export async function statsSchema(orgId: string) {
  const structure = await resolveOrganizationStructure(orgId);
  const templates = (await getWorkDatabase()
    .prepare("SELECT id, name, color, icon, status FROM scope_templates WHERE organization_id = ? ORDER BY sort_order, name LIMIT 200")
    .all(orgId))
    .map((row) => {
      const value = asObject(row);
      return { id: cleanText(value.id), name: cleanText(value.name), color: cleanText(value.color), icon: cleanText(value.icon), status: cleanText(value.status) };
    });
  let users: JsonObject[] = [];
  try {
    users = (await listDocuments(orgId, "users")).map((doc) => {
      const record = asObject(doc);
      const data = asObject(record.data);
      return {
        id: cleanText(record.id),
        name: cleanText(data.name || `${cleanText(data.first_name)} ${cleanText(data.last_name)}` || data.email),
        email: cleanText(data.email)
      };
    }).filter((user) => cleanText(user.id));
  } catch {}
  return {
    fields: describeStatsFields(),
    widget_types: [...WIDGET_TYPES],
    widget_sizes: [...WIDGET_SIZES],
    // The dashboard grid (docs/architecture/dashboards.md): a widget's span is 1..12 columns; legacy sizes read as these.
    grid_columns: GRID_COLUMNS,
    size_spans: SIZE_SPANS,
    widget_formats: [...WIDGET_FORMATS],
    time_presets: [...TIME_PRESETS],
    data_sources: statsSources(),
    templates,
    users,
    departments: structure.catalog.departments.filter(entry => entry.status !== 'archived').map(({id,label})=>({id,label})),
    regions: structure.regions.map(({id,label,branch_ids})=>({id,label,branch_ids})),
    sources: (await distinctColumn(orgId, "source", "source <> ''")),
    stages: (await distinctColumn(orgId, "stage_title", "stage_title <> ''")),
    branches: (await distinctColumn(orgId, "branch_id")),
    ...(await recordCatalog(orgId)),
    metric_presets: METRIC_PRESETS.map((preset) => ({ id: preset.id, label: preset.label, description: preset.description, format: preset.format, spec: preset.spec })),
    view_presets: VIEW_PRESETS.map((preset) => ({ id: preset.id, title: preset.title, icon: preset.icon, color: preset.color, description: preset.description }))
  };
}

// ── View validation ────────────────────────────────────────────────────────

export function validateViewDefinition(definitionValue: unknown) {
  const errors: string[] = [];
  const definition = asObject(definitionValue);
  if (!cleanText(definition.title)) errors.push("The view needs a title.");
  const timeDefault = cleanText(definition.time_default);
  if (timeDefault && !isTimePreset(timeDefault)) {
    errors.push(`Unknown time_default '${timeDefault}'. Use one of: ${TIME_PRESETS.join(", ")}.`);
  }
  // Zero widgets is allowed: views can start blank and be filled by the agent.
  const widgets = asArray(definition.widgets);
  if (widgets.length > MAX_WIDGETS) errors.push(`Views are limited to ${MAX_WIDGETS} widgets.`);
  const seenIds = new Set<string>();
  widgets.slice(0, MAX_WIDGETS).forEach((raw, index) => {
    const widget = asObject(raw);
    const label = cleanText(widget.title) || `widget ${index + 1}`;
    const id = cleanText(widget.id);
    if (!id) errors.push(`${label}: every widget needs a stable string id.`);
    else if (seenIds.has(id)) errors.push(`${label}: duplicate widget id '${id}'.`);
    seenIds.add(id);
    if (!WIDGET_TYPES.includes(cleanText(widget.type) as never)) {
      // Any kind of the shared dashboard pool may sit on a Stats view (docs/architecture/dashboards.md): a CRM
      // pipeline naming its view in options. Its own fields are its family's; only the layout is checked here.
      if (isPoolKind(widget.type)) {
        if (widget.span !== undefined && widget.span !== null && parseSpan(widget.span) === null) errors.push(`${label}: span is a whole number of columns from 1 to ${GRID_COLUMNS}.`);
        if (JSON.stringify(widget).length > 20_000) errors.push(`${label}: a widget is at most 20 KB.`);
        return;
      }
      errors.push(`${label}: unknown widget type '${cleanText(widget.type)}'. Use: ${WIDGET_TYPES.join(", ")}, or another dashboard kind (dashboard_kinds).`);
    }
    if (widget.size !== undefined && !WIDGET_SIZES.includes(cleanText(widget.size) as never)) {
      errors.push(`${label}: unknown size '${cleanText(widget.size)}'. Use span (1-${GRID_COLUMNS} columns) instead.`);
    }
    if (widget.span !== undefined && widget.span !== null && parseSpan(widget.span) === null) {
      errors.push(`${label}: span is a whole number of columns from 1 to ${GRID_COLUMNS} (12 is the whole row, 6 half, 4 a third, 3 a quarter).`);
    }
    if (widget.minimized !== undefined && widget.minimized !== null && typeof widget.minimized !== "boolean") errors.push(`${label}: minimized is true or false.`);
    if (widget.format !== undefined && !WIDGET_FORMATS.includes(cleanText(widget.format) as never)) {
      errors.push(`${label}: unknown format '${cleanText(widget.format)}'.`);
    }
    // The widget's own period (GP-487): over the view's, for every time-bound metric in it.
    const timePreset = cleanText(widget.time_preset);
    if (widget.time_preset !== undefined && widget.time_preset !== null && timePreset && !isTimePreset(timePreset)) {
      errors.push(`${label}: unknown time_preset '${timePreset}'. Use one of: ${TIME_PRESETS.join(", ")} (or any last_N_days, last_N_weeks, last_N_months, next_N_days), or leave it out to follow the view's period.`);
    }
    if (widget.goal !== undefined && widget.goal !== null && !Number.isFinite(Number(widget.goal))) errors.push(`${label}: goal must be a number.`);
    if (widget.unit !== undefined && (typeof widget.unit !== "string" || widget.unit.length > 24)) errors.push(`${label}: unit is a short word shown after the number (jobs, leads, hours).`);
    for (const entry of asArray(widget.metrics)) {
      const role = cleanText(asObject(entry).role);
      if (role && role !== "detail") errors.push(`${label}: a metric's role is 'detail' (shown on hover only) or left out.`);
    }
    const series = asArray(widget.metrics);
    // An unbound widget (a type with no metric yet, added by hand from the library) saves and shows "not set up".
    const specs = !isBound(widget) ? [] : series.length ? series.map((entry) => asObject(entry).spec) : [widget.metric];
    for (const spec of specs) {
      try {
        validateMetricSpec(spec);
      } catch (error) {
        errors.push(`${label}: ${String(asObject(error).message || error)}`);
      }
    }
  });
  return { ok: errors.length === 0, errors };
}

// ── View CRUD ──────────────────────────────────────────────────────────────

async function seedDefaultViews(orgId: string) {
  return (await getStatsDatabase().transaction(async () => {
  const state = (await ensureSyncState(orgId));
  if (Number(state.views_seeded)) return;
  if (!(await listViewRecords(orgId)).length) {
    for (const preset of VIEW_PRESETS.slice(0, 2)) {
      (await saveViewRecord(orgId, {
        title: preset.title,
        icon: preset.icon,
        color: preset.color,
        description: preset.description,
        preset_id: preset.id,
        definition: { ...preset.definition, title: preset.title, icon: preset.icon, color: preset.color }
      }));
    }
  }
  (await updateSyncState(orgId, { views_seeded: 1 }));

  }, orgId));
}

export async function listStatsViews(orgId: string) {
  (await seedDefaultViews(orgId));
  return (await listViewRecords(orgId));
}

export async function readStatsView(orgId: string, viewId: string) {
  const view = (await readViewRecord(orgId, viewId));
  if (!view) throw notFound("stats_view_not_found", "This stats view was not found.");
  return view;
}

export async function saveStatsView(orgId: string, input: JsonObject) {
  const definition = asObject(input.definition);
  const merged = {
    ...definition,
    title: cleanText(input.title || definition.title),
    icon: cleanText(input.icon ?? definition.icon),
    color: cleanText(input.color ?? definition.color),
    description: cleanText(input.description ?? definition.description)
  };
  const validation = validateViewDefinition(merged);
  if (!validation.ok) throw badRequest("stats_view_invalid", "The view definition is invalid.", { errors: validation.errors });
  return (await saveViewRecord(orgId, {
    id: cleanText(input.id),
    title: merged.title,
    icon: merged.icon,
    color: merged.color,
    description: merged.description,
    sort_order: input.sort_order,
    preset_id: cleanText(input.preset_id),
    definition: merged,
    created_by_user_id: cleanText(input.created_by_user_id)
  }));
}

export async function deleteStatsView(orgId: string, viewId: string) {
  if (!(await deleteViewRecord(orgId, viewId))) throw notFound("stats_view_not_found", "This stats view was not found.");
  return true;
}

export async function createViewFromPreset(orgId: string, presetId: string, actorUserId: string) {
  const preset = viewPreset(cleanText(presetId));
  if (!preset) throw notFound("stats_preset_not_found", `Unknown view preset '${cleanText(presetId)}'.`);
  return (await saveViewRecord(orgId, {
    title: preset.title,
    icon: preset.icon,
    color: preset.color,
    description: preset.description,
    preset_id: preset.id,
    definition: { ...preset.definition, title: preset.title, icon: preset.icon, color: preset.color },
    created_by_user_id: actorUserId
  }));
}
