// Stats in the global assistant (GP-312, docs/architecture/global-assistant.md, "Stats").
//
// There is no separate stats agent any more: the stats tools are the assistant's everywhere (get_stats_schema,
// render_widget, list_views, read_view, save_view, add_widget_to_view, update_widget, set_widget_period, create_view_from_preset, delete_view; the
// assistant's own run_stats_queries runs the queries), under the person's own view_stats / manage_stats. The Stats
// tab talks to the same assistant in the person's private `stats:<viewId>` conversation (`stats` with no view in
// focus), whose prompt section is what the stats analyst's system prompt said: the role, the view in focus, the
// warehouse's state and the stats manifest. A chart arrives as an ordinary assistant panel (`visualization` widget),
// so the chat, the full-screen board and the Stats page all draw it; the panel widget also carries `stats_widget`
// (the dashboard widget definition and its rows) for the Stats page and for adding it to a view.
//
// The old `stats` agent (agent/definition.ts) stays registered for its `stats_thread_*` conversations and the
// `/agent/threads` routes until the Stats tab front end has moved; it reuses these tools with its own render shape.

import type { FastifyInstance } from "fastify";
import { appendAgentMessage, createAgentThread, getAgentsDatabase } from "../agents/storage.js";
import { normalizeVisualizationWidget, panelEnvelope, panelsFrom } from "../agents/panels.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import {
  asArray,
  asObject,
  cleanText,
  errorMessage,
  parseJsonArg,
  toolError,
  truncateJson,
  type JsonObject
} from "../agents/util.js";
import { can, hasPermission, requireCapability, requirePlatformAuth, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden, notFound } from "../platform/errors.js";
import { applyTimePreset, executeMetricSpec, isTimePreset, TIME_PRESETS, validateMetricSpec } from "./metrics.js";
import { GRID_COLUMNS, isBound, normalizeWidgetLayout, widgetSpan } from "./layout.js";
import { createViewFromPreset, statsSchema, validateViewDefinition, WIDGET_TYPES } from "./service.js";
import { statsSyncStatus } from "./sync.js";
import { deleteViewRecord, listViewRecords, readViewRecord, saveViewRecord, warehouseCoverage } from "./storage.js";
import { buildStatsManifest } from "./agent/manifest.js";

export const STATS_SUBJECT = "stats";
const SUBJECT_PREFIX = `${STATS_SUBJECT}:`;
const READ_PERMISSION = "view_stats";
const WRITE_PERMISSION = "manage_stats";
const MAX_RENDERS_PER_TURN = 8;
const THREAD_TITLE = "Stats";

/** `stats` (no view in focus) or `stats:<viewId>`. */
export const isStatsSubject = (subject: unknown) => cleanText(subject) === STATS_SUBJECT || cleanText(subject).startsWith(SUBJECT_PREFIX);
export const statsSubject = (viewId: unknown) => cleanText(viewId) ? `${SUBJECT_PREFIX}${cleanText(viewId)}` : STATS_SUBJECT;
export const statsViewIdFromSubject = (subject: unknown) => cleanText(subject).startsWith(SUBJECT_PREFIX) ? cleanText(subject).slice(SUBJECT_PREFIX.length) : "";

/** The dashboard view in focus: the old stats agent kept it as the thread's subject; the assistant as `stats:<viewId>`. */
function focusedViewId(run: AgentRun) {
  if (run.agentId === "stats") return cleanText(run.subjectId);
  return statsViewIdFromSubject(run.scratch.threadSubjectId || run.subjectId);
}

// ── Baseline / revert bookkeeping (kept in run.scratch: plain JSON only) ────

// Pre-run definitions per touched view for revert. null = did not exist.
function viewBaselines(run: AgentRun): Record<string, JsonObject | null> {
  if (!run.scratch.viewBaselines || typeof run.scratch.viewBaselines !== "object") run.scratch.viewBaselines = {};
  return run.scratch.viewBaselines as Record<string, JsonObject | null>;
}

function touchedViewIds(run: AgentRun): string[] {
  if (!Array.isArray(run.scratch.touchedViewIds)) run.scratch.touchedViewIds = [];
  return run.scratch.touchedViewIds as string[];
}

function touchView(run: AgentRun, viewId: string) {
  const ids = touchedViewIds(run);
  if (!ids.includes(viewId)) ids.push(viewId);
}

async function recordViewBaseline(run: AgentRun, viewId: string) {
  const baselines = viewBaselines(run);
  if (Object.prototype.hasOwnProperty.call(baselines, viewId)) return;
  const current = await readViewRecord(run.orgId, viewId);
  baselines[viewId] = current ? (JSON.parse(JSON.stringify(current)) as JsonObject) : null;
}

function recordViewBaselineAsNew(run: AgentRun, viewId: string) {
  const baselines = viewBaselines(run);
  if (!Object.prototype.hasOwnProperty.call(baselines, viewId)) baselines[viewId] = null;
}

/** A failed run puts every view it touched back as it was before the run. Returns the view ids put back. */
export async function revertStatsViews(run: AgentRun): Promise<string[]> {
  const reverted: string[] = [];
  const baselines = viewBaselines(run);
  for (const viewId of touchedViewIds(run)) {
    const baseline = baselines[viewId];
    try {
      if (baseline === null) {
        await deleteViewRecord(run.orgId, viewId);
      } else if (baseline) {
        await saveViewRecord(run.orgId, {
          id: viewId,
          title: baseline.title,
          icon: baseline.icon,
          color: baseline.color,
          description: baseline.description,
          sort_order: baseline.sort_order,
          preset_id: baseline.preset_id,
          definition: asObject(baseline.definition)
        });
      }
      reverted.push(viewId);
    } catch {
      // Best effort — report whatever state remains.
    }
  }
  return reverted;
}

// ── Rendering a stats widget ───────────────────────────────────────────────

type StatsRender = { widget: JsonObject; data: Record<string, JsonObject[]> };

/** Runs a dashboard widget's metric(s): `{ widget, data: { <series key>: rows } }`, as the Stats page draws it. */
async function executeStatsWidget(orgId: string, raw: JsonObject): Promise<StatsRender | string> {
  const type = cleanText(raw.type);
  if (!WIDGET_TYPES.includes(type as never)) return `Unknown widget type '${type}'. Use: ${WIDGET_TYPES.join(", ")}.`;
  if (!isBound(raw)) return "This widget has no metric yet: give it a 'metric' spec (or 'metrics' [{key, spec}]).";
  const series = asArray(raw.metrics);
  const specs = series.length
    ? series.map((entry) => ({ key: cleanText(asObject(entry).key) || "Series", spec: asObject(entry).spec }))
    : [{ key: cleanText(raw.title) || "Value", spec: raw.metric }];
  const data: Record<string, JsonObject[]> = {};
  // The widget's own period (GP-487) applies here as on the Stats page.
  const timePreset = cleanText(raw.time_preset);
  try {
    if (timePreset && !isTimePreset(timePreset)) return `Unknown time_preset '${timePreset}'. Use one of: ${TIME_PRESETS.join(", ")}, or any last_N_days / last_N_weeks / last_N_months / next_N_days.`;
    if (specs.length > 10) return `A widget takes at most 10 metrics; this one has ${specs.length}. Split it into two widgets.`;
    for (const { key, spec: rawSpec } of specs) {
      const spec = timePreset ? applyTimePreset(rawSpec, timePreset) : rawSpec;
      validateMetricSpec(spec);
      data[key] = (await executeMetricSpec(orgId, spec)) as unknown as JsonObject[];
    }
  } catch (error) {
    return errorMessage(error);
  }
  return { widget: { ...raw, type }, data };
}

const rowLabel = (row: JsonObject) => cleanText(row.group_label || row.group || row.bucket) || "(none)";
const splitLabel = (row: JsonObject) => cleanText(row.split_label || row.split) || "(none)";
const rowNumber = (row: JsonObject) => { const value = Number(row.value); return Number.isFinite(value) ? value : 0; };

/** The same widget as the assistant's declarative `visualization` (agents/panels.ts): money in dollars, rows as series. */
export function statsVisualization(render: StatsRender): JsonObject | string {
  const { widget, data } = render;
  const format = cleanText(widget.format);
  const unit = format === "money" ? "currency" : format === "percent" ? "percent" : "number";
  // A series may have its own format (a money column beside a count column, GP-538).
  const seriesFormats = new Map(asArray(widget.metrics).map((entry) => [cleanText(asObject(entry).key), cleanText(asObject(entry).format) || format]));
  const scaleFor = (key: string) => (value: number) => (seriesFormats.get(key) || format) === "money" ? value / 100 : value;
  let scale = (value: number) => format === "money" ? value / 100 : value;
  const title = cleanText(widget.title) || "Stat";
  const type = cleanText(widget.type);
  // Hover-only metrics (role 'detail') are columns in a table but never drawn in a chart (GP-538).
  const details = new Set(asArray(widget.metrics).filter((entry) => cleanText(asObject(entry).role) === "detail").map((entry) => cleanText(asObject(entry).key)));
  const allEntries = Object.entries(data);
  const drawn = allEntries.filter(([key]) => !details.has(key));
  const entries = ["table", "leaderboard", "heatmap"].includes(type) || !drawn.length ? allEntries : drawn;
  const base = { title, unit, subtitle: cleanText(widget.subtitle || widget.description) || (cleanText(widget.unit) ? cleanText(widget.unit) : "") };
  const total = (rows: JsonObject[]) => rows.reduce((sum, row) => sum + rowNumber(row), 0);
  if (type === "kpi" || type === "progress") {
    const goal = Number(widget.goal);
    // A comparison KPI: the second metric is what the first is compared with.
    if ((widget.compare === true && entries.length === 2) || (type === "progress" && Number.isFinite(goal) && goal > 0)) {
      const value = total(entries[0]?.[1] || []);
      const against = widget.compare === true && entries.length === 2 ? total(entries[1]?.[1] || []) : goal;
      const change = against ? ((value - against) / Math.abs(against)) * 100 : null;
      return normalizeVisualizationWidget({
        ...base, kind: "metrics",
        metrics: [{ label: title, value: scale(value), unit, delta: change === null ? "" : `${change >= 0 ? "+" : ""}${change.toFixed(1)}% ${type === "progress" ? "vs goal" : `vs ${entries[1]?.[0] || "before"}`}`, trend: change === null ? "flat" : change > 0 ? "up" : change < 0 ? "down" : "flat" }]
      });
    }
    return normalizeVisualizationWidget({
      ...base, kind: "metrics",
      metrics: entries.map(([key, rows]) => {
        const own = seriesFormats.get(key) || format;
        return { label: entries.length > 1 ? key : title, value: scaleFor(key)(total(rows)), unit: own === "money" ? "currency" : own === "percent" ? "percent" : "number" };
      })
    });
  }
  const firstRows = entries[0]?.[1] || [];
  const split = firstRows.some((row) => row.split !== undefined);
  if (type === "table" || type === "leaderboard" || type === "heatmap") {
    if (split) {
      // One row per group, one column per split value.
      const columns = [...new Set(firstRows.map(splitLabel))].slice(0, 7);
      const groups = [...new Set(firstRows.map(rowLabel))];
      const rows = groups.map((group) => [group, ...columns.map((column) => {
        const row = firstRows.find((entry) => rowLabel(entry) === group && splitLabel(entry) === column);
        return row ? scale(rowNumber(row)) : "";
      })]);
      return normalizeVisualizationWidget({ ...base, kind: "table", columns: ["", ...columns], rows });
    }
    const labels = [...new Set(entries.flatMap(([, rows]) => rows.map(rowLabel)))];
    const rows = labels.map((label) => [label, ...entries.map(([key, series]) => {
      const row = series.find((entry) => rowLabel(entry) === label);
      return row ? scaleFor(key)(rowNumber(row)) : "";
    })]);
    if (type === "leaderboard") rows.sort((a, b) => Number(b[1] || 0) - Number(a[1] || 0));
    return normalizeVisualizationWidget({ ...base, kind: "table", columns: ["", ...entries.map(([key]) => key)], rows });
  }
  // A funnel of several metrics: each metric is a step.
  if (type === "funnel" && entries.length > 1) {
    return normalizeVisualizationWidget({ ...base, kind: "bar", labels: entries.map(([key]) => key), series: [{ name: title, values: entries.map(([key, rows]) => scaleFor(key)(total(rows))) }] });
  }
  if (entries.length === 1 && entries[0]) scale = scaleFor(entries[0][0]);
  // line, area, bar, stacked_bar, donut, funnel: labels are the time buckets (or groups); one series per metric, or
  // per group when a single bucketed metric is also grouped, or per split value.
  const bucketed = firstRows.some((row) => row.bucket !== undefined);
  const grouped = firstRows.some((row) => row.group !== undefined);
  const labelOf = (row: JsonObject) => bucketed ? cleanText(row.bucket) : rowLabel(row);
  const labels = [...new Set(entries.flatMap(([, rows]) => rows.map(labelOf)))];
  if (bucketed) labels.sort();
  const kind = type === "donut" ? "donut" : type === "line" || type === "area" ? "line" : "bar";
  const valuesFor = (rows: JsonObject[], key = "") => labels.map((label) => (key ? scaleFor(key) : scale)(rows.filter((row) => labelOf(row) === label).reduce((sum, row) => sum + rowNumber(row), 0)));
  const series = entries.length === 1 && split && kind !== "donut"
    ? [...new Set(firstRows.map(splitLabel))].slice(0, 6).map((name) => ({ name, values: valuesFor(firstRows.filter((row) => splitLabel(row) === name)) }))
    : entries.length === 1 && bucketed && grouped && kind !== "donut"
      ? [...new Set(firstRows.map(rowLabel))].slice(0, 6).map((group) => ({ name: group, values: valuesFor(firstRows.filter((row) => rowLabel(row) === group)) }))
      : entries.map(([key, rows]) => ({ name: key, values: valuesFor(rows, key) }));
  // A goal is a flat line beside the series (the Stats page draws it as a dashed target).
  const goal = Number(widget.goal);
  const withGoal = kind !== "donut" && widget.goal !== undefined && widget.goal !== null && widget.goal !== "" && Number.isFinite(goal) && labels.length
    ? [...series.slice(0, 5), { name: "Goal", values: labels.map(() => scale(goal)) }] : series;
  return normalizeVisualizationWidget({ ...base, kind, labels: labels.length ? labels : [title], series: labels.length ? withGoal : series.map((entry) => ({ ...entry, values: [0] })) });
}

/** Shows a stats widget in the conversation and returns its numbers (render_widget; dashboard_show_widget for a stats kind). */
export async function presentStatsWidget(run: AgentRun, widget: JsonObject, legacyRenders = false): Promise<JsonObject> {
  const rendered = legacyRenders ? run.renders.length : panelsFrom(run.renders).length;
  if (rendered >= MAX_RENDERS_PER_TURN) return toolError("Too many rendered widgets in one reply; consolidate.");
  const result = await executeStatsWidget(run.orgId, widget);
  if (typeof result === "string") return toolError(result);
  if (legacyRenders) {
    run.renders.push(result as unknown as JsonObject);
  } else {
    const visualization = statsVisualization(result);
    if (typeof visualization === "string") return toolError(visualization);
    // The dashboard widget rides along, so the Stats page can draw it its own way and it can be added to a view.
    run.renders.push(panelEnvelope({ title: cleanText(result.widget.title) || "Stat" }, [{ ...visualization, stats_widget: JSON.parse(truncateJson(result, 40_000)) }]));
  }
  return { ok: true, rendered: true, data: JSON.parse(truncateJson(result.data, 20_000)) };
}

/**
 * The Stats save path for the shared dashboard tools (platform/dashboards): a view's whole widget list, validated as
 * save_view validates it, with the run's baseline (a failed run puts the view back) and its change log.
 */
export async function saveStatsViewWidgets(run: AgentRun, viewId: string, widgets: JsonObject[], note: string): Promise<{ ok: true; view_id: string; title: string } | { ok: false; errors: string[] }> {
  const view = await readViewRecord(run.orgId, viewId);
  if (!view) return { ok: false, errors: ["That Stats view was not found."] };
  const definition = { ...asObject(view.definition), title: cleanText(asObject(view.definition).title) || view.title, widgets: widgets.map(normalizeWidgetLayout) };
  const validation = validateViewDefinition(definition);
  if (!validation.ok) return { ok: false, errors: validation.errors };
  // A stats chart being bound is checked against the warehouse first, as update_widget does.
  for (const widget of definition.widgets) {
    if (!WIDGET_TYPES.includes(cleanText(widget.type) as never) || !isBound(widget)) continue;
    const before = asArray(asObject(view.definition).widgets).map(asObject).find((entry) => cleanText(entry.id) === cleanText(widget.id));
    if (before && JSON.stringify([before.metric, before.metrics, before.time_preset, before.type]) === JSON.stringify([widget.metric, widget.metrics, widget.time_preset, widget.type])) continue;
    const rendered = await executeStatsWidget(run.orgId, widget);
    if (typeof rendered === "string") return { ok: false, errors: [`${cleanText(widget.title) || cleanText(widget.id)}: ${rendered}`] };
  }
  await recordViewBaseline(run, viewId);
  await saveViewRecord(run.orgId, { id: viewId, title: view.title, icon: view.icon, color: view.color, description: view.description, sort_order: view.sort_order, preset_id: view.preset_id, definition });
  touchView(run, viewId);
  run.changeLog.push(note);
  return { ok: true, view_id: viewId, title: cleanText(view.title) };
}

// ── Tools ──────────────────────────────────────────────────────────────────

/** A stats chart with no metric yet. Another dashboard kind on the view (a CRM pipeline) has no metric to wait for. */
const waitsForMetric = (widget: JsonObject) => WIDGET_TYPES.includes(cleanText(widget.type) as never) && !isBound(widget);

/** One line per widget for the agent: id, type, title, columns, minimized, and whether it is set up yet. */
export function describeWidgetLayout(raw: unknown) {
  const widget = asObject(raw);
  const flags = [`${cleanText(widget.type) || "?"}`, `${widgetSpan(widget)}/${GRID_COLUMNS} columns`];
  if (widget.minimized === true) flags.push("minimized");
  if (waitsForMetric(widget)) flags.push("NOT SET UP: no metric yet");
  return `${cleanText(widget.title) || "(untitled)"} [${cleanText(widget.id)}] (${flags.join(", ")})`;
}

/** The widgets with no metric yet, for the agent to notice (a table added by hand). */
const unboundWidgets = (definition: JsonObject) => asArray(definition.widgets).map(asObject).filter(waitsForMetric).map((widget) => cleanText(widget.id));

/** Fields of a widget the agent may change in place with update_widget (null removes one). */
const UPDATABLE_FIELDS = ["title", "type", "format", "metric", "metrics", "span", "minimized", "goal", "unit", "compare", "subtitle", "time_preset"] as const;

/** The stats tools. `legacyRenders`: the old stats agent's `{ widget, data }` renders, which its Stats tab chat draws. */
export function statsTools(options: { gate?: AgentTool["gate"]; legacyRenders?: boolean } = {}): AgentTool[] {
  const read = (tool: AgentTool): AgentTool => ({ permission: READ_PERMISSION, publication: { effect: "read" as const }, ...(options.gate ? { gate: options.gate } : {}), ...tool });
  const write = (tool: AgentTool): AgentTool => ({ permission: WRITE_PERMISSION, ...(options.gate ? { gate: options.gate } : {}), ...tool });
  return [
    read({
      name: "get_stats_schema",
      description: "Read the full stats schema: every field, the org's project types (templates), users (id → name), sources, stages, branches, metric presets, view presets, and warehouse sync status. Call this first when you need ids or labels for a stat.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async execute(run) {
        return { schema: await statsSchema(run.orgId), sync: await statsSyncStatus(run.orgId) };
      }
    }),
    read({
      name: "render_widget",
      description: "Show the user a stats chart or table right in this conversation (kpi, line, area, bar, stacked_bar, donut, table, leaderboard, funnel, heatmap, progress), from live warehouse numbers. Provide a dashboard widget object with title, type, format (number|money|percent|days|hours|decimal), and metric (or metrics [{key, spec}] for multi-series; compare: true on a kpi with two metrics shows the change; goal on progress). Any source (projects, events, schedule, assignments, payments, invoices, expenses, documents, labor, materials, time_entries, payroll, tasks, stages, calls, messages, photos, contacts, reviews, checklist_items) and any period (last_17_days, from/through, offsets). The data is executed and displayed; you also get it back to narrate. The same widget object can be added to a dashboard with add_widget_to_view.",
      parameters: { type: "object", properties: { widget: { type: "string", description: "The widget as a JSON string: {type, title, format, metric | metrics}." } }, required: ["widget"], additionalProperties: false },
      async execute(run, args) {
        return presentStatsWidget(run, parseJsonArg(args.widget, "widget"), options.legacyRenders === true);
      }
    }),
    read({
      name: "list_views",
      description: "List the organization's stats dashboard views (the Stats page's dashboards).",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async execute(run) {
        const focus = focusedViewId(run);
        return {
          views: (await listViewRecords(run.orgId)).map((view) => ({
            id: view.id,
            title: view.title,
            icon: view.icon,
            color: view.color,
            description: view.description,
            widget_count: asArray(asObject(view.definition).widgets).length,
            is_current_focus: !!focus && view.id === focus
          }))
        };
      }
    }),
    read({
      name: "read_view",
      description: "Read one stats dashboard view's full definition (defaults to the view in focus on the Stats page).",
      parameters: { type: "object", properties: { view_id: { type: "string" } }, additionalProperties: false },
      async execute(run, args) {
        const viewId = cleanText(args.view_id) || focusedViewId(run);
        if (!viewId) return toolError("view_id is required: call list_views to find it.");
        const view = await readViewRecord(run.orgId, viewId);
        if (!view) return toolError("That view was not found.");
        return { id: view.id, title: view.title, definition: view.definition };
      }
    }),
    write({
      name: "save_view",
      description: "Validate and save a COMPLETE stats dashboard view definition. Omit view_id to create a new view; pass it to replace an existing one. Always read the current definition first and submit the whole thing, not a fragment. Returns {ok:false, errors:[...]} on validation failure — fix and retry.",
      parameters: { type: "object", properties: { view_id: { type: "string" }, definition: { type: "string", description: "The full view definition as a JSON string." }, change_note: { type: "string", description: "One plain-language sentence describing the change." } }, required: ["definition"], additionalProperties: false },
      async execute(run, args) {
        const definition = parseJsonArg(args.definition, "definition");
        const viewId = cleanText(args.view_id);
        const validation = validateViewDefinition(definition);
        if (!validation.ok) return { ok: false, errors: validation.errors };
        if (viewId) await recordViewBaseline(run, viewId);
        const unbound = unboundWidgets(definition);
        const saved = await saveViewRecord(run.orgId, {
          id: viewId,
          title: definition.title,
          icon: definition.icon,
          color: definition.color,
          description: definition.description,
          definition,
          created_by_user_id: run.userId
        });
        const savedId = cleanText(saved?.id);
        if (!viewId) recordViewBaselineAsNew(run, savedId);
        touchView(run, savedId);
        run.changeLog.push(cleanText(args.change_note) || `Updated dashboard view '${cleanText(definition.title)}'.`);
        return { ok: true, view_id: savedId, ...(unbound.length ? { not_set_up: unbound, note: "These widgets have no metric yet and show 'not set up' on the dashboard." } : {}) };
      }
    }),
    write({
      name: "add_widget_to_view",
      description: "Add one widget (the same object render_widget takes) to a stats dashboard view, or replace the widget with the same id: \"send it to the stats page\". Defaults to the view in focus; otherwise pass view_id from list_views. Keeps every other widget.",
      parameters: { type: "object", properties: { view_id: { type: "string" }, widget: { type: "string", description: `The widget as a JSON string: {id?, type, title, span? (1-${GRID_COLUMNS} columns), format, metric | metrics}.` } }, required: ["widget"], additionalProperties: false },
      async execute(run, args) {
        const viewId = cleanText(args.view_id) || focusedViewId(run);
        if (!viewId) return toolError("view_id is required: call list_views and pick the dashboard (or create one with save_view).");
        const view = await readViewRecord(run.orgId, viewId);
        if (!view) return toolError("That view was not found.");
        const widget = parseJsonArg(args.widget, "widget");
        if (!isBound(widget)) return toolError("The widget needs a 'metric' spec (or 'metrics'). To set up a widget already on the dashboard, use update_widget with its id.");
        const definition = JSON.parse(JSON.stringify(asObject(view.definition))) as JsonObject;
        const widgets = asArray(definition.widgets).map(asObject);
        const id = cleanText(widget.id) || (cleanText(widget.title).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "widget");
        const unique = widgets.some((entry) => cleanText(entry.id) === id) && !cleanText(widget.id) ? `${id}_${widgets.length + 1}` : id;
        const index = widgets.findIndex((entry) => cleanText(entry.id) === unique);
        // Replacing a widget keeps where it is and how wide, unless the new one says otherwise.
        const placed = index >= 0 ? { ...(widgets[index]?.span !== undefined ? { span: widgets[index]?.span } : {}), ...(widgets[index]?.minimized === true ? { minimized: true } : {}) } : {};
        const next = normalizeWidgetLayout({ ...placed, ...widget, id: unique });
        if (index >= 0) widgets[index] = next; else widgets.push(next);
        const candidate = { ...definition, title: cleanText(definition.title) || view.title, widgets };
        const validation = validateViewDefinition(candidate);
        if (!validation.ok) return { ok: false, errors: validation.errors };
        await recordViewBaseline(run, viewId);
        await saveViewRecord(run.orgId, {
          id: viewId, title: view.title, icon: view.icon, color: view.color, description: view.description,
          sort_order: view.sort_order, preset_id: view.preset_id, definition: candidate
        });
        touchView(run, viewId);
        run.changeLog.push(`${index >= 0 ? "Updated" : "Added"} '${cleanText(widget.title) || unique}' on the '${view.title}' dashboard.`);
        return { ok: true, view_id: viewId, view_title: view.title, widget_id: unique, replaced: index >= 0 };
      }
    }),
    write({
      name: "update_widget",
      description: `Change one widget already on a dashboard, by its id, keeping every field you do not pass: set up a widget that is not set up yet ("I just added a table, make it show X": give it metric or metrics, and a title and format), change what it shows, its title, type or format, resize it (span: 1-${GRID_COLUMNS} columns of the dashboard's grid; 12 the whole row, 6 half, 4 a third, 3 a quarter), minimize or restore it, or move it (before_widget_id, after_widget_id, or position: 0 is first). A field set to null is removed (metric: null unbinds it). Defaults to the view in focus. Read the view first for the ids; a widget marked NOT SET UP is one waiting to be bound.`,
      parameters: {
        type: "object",
        properties: {
          view_id: { type: "string" },
          widget_id: { type: "string" },
          changes: { type: "string", description: `The fields to change as a JSON string, any of: ${UPDATABLE_FIELDS.join(", ")}. Leave it out (or {}) to only move it.` },
          before_widget_id: { type: "string", description: "Move it just before this widget." },
          after_widget_id: { type: "string", description: "Move it just after this widget." },
          position: { type: "number", description: "Move it to this place in the dashboard's order (0 is first)." },
          change_note: { type: "string", description: "One plain-language sentence describing the change." }
        },
        required: ["widget_id"],
        additionalProperties: false
      },
      async execute(run, args) {
        const viewId = cleanText(args.view_id) || focusedViewId(run);
        if (!viewId) return toolError("view_id is required: call list_views and pick the dashboard.");
        const view = await readViewRecord(run.orgId, viewId);
        if (!view) return toolError("That view was not found.");
        const definition = JSON.parse(JSON.stringify(asObject(view.definition))) as JsonObject;
        const widgets = asArray(definition.widgets).map(asObject);
        const widgetId = cleanText(args.widget_id);
        const index = widgets.findIndex((entry) => cleanText(entry.id) === widgetId);
        if (index < 0) return toolError(`No widget '${widgetId}' on that view. Its widgets: ${widgets.map(describeWidgetLayout).join("; ") || "(none)"}.`);
        const changes = args.changes === undefined || args.changes === null || cleanText(args.changes) === "" ? {} : parseJsonArg(args.changes, "changes");
        const unknown = Object.keys(changes).filter((key) => !(UPDATABLE_FIELDS as readonly string[]).includes(key));
        if (unknown.length) return toolError(`update_widget cannot change ${unknown.join(", ")}. It changes: ${UPDATABLE_FIELDS.join(", ")}.`);
        const next: JsonObject = { ...(widgets[index] as JsonObject) };
        for (const [key, value] of Object.entries(changes)) {
          if (value === null) delete next[key]; else next[key] = value;
        }
        // A new metric replaces the series and the other way round: a widget shows one or the other.
        if (changes.metric !== undefined && changes.metric !== null && changes.metrics === undefined) delete next.metrics;
        if (changes.metrics !== undefined && changes.metrics !== null && changes.metric === undefined) delete next.metric;
        if (changes.span !== undefined) delete next.size;
        const updated = normalizeWidgetLayout(next);
        widgets.splice(index, 1);
        let target = index;
        const anchorId = cleanText(args.before_widget_id) || cleanText(args.after_widget_id);
        if (anchorId) {
          const anchor = widgets.findIndex((entry) => cleanText(entry.id) === anchorId);
          if (anchor < 0) return toolError(`No widget '${anchorId}' to move it beside. Its widgets: ${widgets.map((entry) => cleanText(entry.id)).join(", ")}.`);
          target = cleanText(args.before_widget_id) ? anchor : anchor + 1;
        } else if (args.position !== undefined && args.position !== null && cleanText(args.position) !== "") {
          const position = Number(args.position);
          if (!Number.isFinite(position)) return toolError("position is a number: 0 is first.");
          target = Math.max(0, Math.min(widgets.length, Math.floor(position)));
        }
        widgets.splice(target, 0, updated);
        const candidate = { ...definition, title: cleanText(definition.title) || view.title, widgets };
        const validation = validateViewDefinition(candidate);
        if (!validation.ok) return { ok: false, errors: validation.errors };
        // A widget being bound is checked against the warehouse first, so the dashboard never saves one that fails.
        let preview: JsonObject | null = null;
        if (isBound(updated) && (changes.metric !== undefined || changes.metrics !== undefined || changes.time_preset !== undefined || changes.type !== undefined)) {
          const rendered = await executeStatsWidget(run.orgId, updated);
          if (typeof rendered === "string") return { ok: false, errors: [rendered] };
          preview = JSON.parse(truncateJson(rendered.data, 8_000));
        }
        await recordViewBaseline(run, viewId);
        await saveViewRecord(run.orgId, {
          id: viewId, title: view.title, icon: view.icon, color: view.color, description: view.description,
          sort_order: view.sort_order, preset_id: view.preset_id, definition: candidate
        });
        touchView(run, viewId);
        const title = cleanText(updated.title) || widgetId;
        run.changeLog.push(cleanText(args.change_note) || `Changed '${title}' on the '${view.title}' dashboard.`);
        return {
          ok: true, view_id: viewId, widget_id: widgetId, position: target, span: updated.span, minimized: updated.minimized === true,
          set_up: isBound(updated), ...(preview ? { data: preview } : {})
        };
      }
    }),
    write({
      name: "set_widget_period",
      description: "Set one dashboard widget's own period (GP-487): the time preset it shows whatever the view's period is, so a dashboard can mix periods (\"keep revenue on the last 12 months, show this week's leads\"). time_preset 'view' (or empty) makes the widget follow the view's period again. Defaults to the view in focus. Changes nothing else.",
      parameters: { type: "object", properties: { view_id: { type: "string" }, widget_id: { type: "string" }, time_preset: { type: "string", description: `One of: ${TIME_PRESETS.join(", ")}, any last_N_days / last_N_weeks / last_N_months / next_N_days; or 'view' to follow the view's period.` } }, required: ["widget_id", "time_preset"], additionalProperties: false },
      async execute(run, args) {
        const viewId = cleanText(args.view_id) || focusedViewId(run);
        if (!viewId) return toolError("view_id is required: call list_views and pick the dashboard.");
        const view = await readViewRecord(run.orgId, viewId);
        if (!view) return toolError("That view was not found.");
        const preset = cleanText(args.time_preset);
        const follow = !preset || preset === "view";
        if (!follow && !isTimePreset(preset)) return toolError(`Unknown time preset '${preset}'. Use one of: ${TIME_PRESETS.join(", ")}, any last_N_days / last_N_weeks / last_N_months / next_N_days, or 'view'.`);
        const definition = JSON.parse(JSON.stringify(asObject(view.definition))) as JsonObject;
        const widgets = asArray(definition.widgets).map(asObject);
        const index = widgets.findIndex((entry) => cleanText(entry.id) === cleanText(args.widget_id));
        if (index < 0) return toolError(`No widget '${cleanText(args.widget_id)}' on that view. Its widgets: ${widgets.map((entry) => cleanText(entry.id)).join(", ") || "(none)"}.`);
        const { time_preset: _previous, ...rest } = widgets[index] as JsonObject;
        widgets[index] = follow ? rest : { ...rest, time_preset: preset };
        const candidate = { ...definition, title: cleanText(definition.title) || view.title, widgets };
        const validation = validateViewDefinition(candidate);
        if (!validation.ok) return { ok: false, errors: validation.errors };
        await recordViewBaseline(run, viewId);
        await saveViewRecord(run.orgId, {
          id: viewId, title: view.title, icon: view.icon, color: view.color, description: view.description,
          sort_order: view.sort_order, preset_id: view.preset_id, definition: candidate
        });
        touchView(run, viewId);
        const title = cleanText(asObject(widgets[index]).title) || cleanText(args.widget_id);
        run.changeLog.push(follow ? `'${title}' follows the '${view.title}' dashboard's period again.` : `'${title}' on the '${view.title}' dashboard shows ${preset.replace(/_/g, " ")}.`);
        return { ok: true, view_id: viewId, widget_id: cleanText(args.widget_id), time_preset: follow ? null : preset };
      }
    }),
    write({
      name: "create_view_from_preset",
      description: "Instantiate one of the ready-made stats view presets as a new dashboard view.",
      parameters: { type: "object", properties: { preset_id: { type: "string" } }, required: ["preset_id"], additionalProperties: false },
      async execute(run, args) {
        const created = await createViewFromPreset(run.orgId, cleanText(args.preset_id), run.userId);
        const createdId = cleanText(created?.id);
        recordViewBaselineAsNew(run, createdId);
        touchView(run, createdId);
        run.changeLog.push(`Added the '${cleanText(created?.title)}' dashboard.`);
        return { ok: true, view_id: createdId, title: created?.title };
      }
    }),
    write({
      name: "delete_view",
      description: "Delete a stats dashboard view.",
      parameters: { type: "object", properties: { view_id: { type: "string" } }, required: ["view_id"], additionalProperties: false },
      async execute(run, args) {
        const viewId = cleanText(args.view_id);
        if (!viewId) return toolError("view_id is required.");
        const existing = await readViewRecord(run.orgId, viewId);
        if (!existing) return toolError("That view was not found.");
        await recordViewBaseline(run, viewId);
        await deleteViewRecord(run.orgId, viewId);
        touchView(run, viewId);
        run.changeLog.push(`Removed dashboard view '${existing.title}'.`);
        return { ok: true };
      }
    })
  ];
}

/** What every assistant conversation knows about stats (the DSL and fields are in the assistant manifest). */
export const statsInstructions = `## Stats and dashboards
You can answer with live numbers anywhere, not only on the Stats page. run_stats_queries runs metric specs; get_stats_schema gives ids, labels, metric presets and view presets. render_widget shows a stats chart or table in this chat: a widget is { type: kpi|line|area|bar|stacked_bar|donut|table|leaderboard|funnel|heatmap|progress, title, format: number|money|percent|days|hours|decimal, span?: 1-12 (columns of the dashboard's 12-column grid: 12 the whole row, 6 half, 4 a third, 3 a quarter), time_preset?: <any period, e.g. last_17_days>, goal?, compare?, metric: <spec> } (or metrics: [{ key, spec }] for several series); time series need time.bucket, breakdowns group_by (a second one split_by). The warehouse holds projects, the activity log, schedule events, who was assigned to what (crews, people, subcontractors), payments, invoices, expenses, documents, labor, materials, time clock, payroll, tasks, stages, calls, messages, photos, contacts, reviews and checklists: never refuse a stat before checking them; refuse only when no source has the data, and then say what is missing and offer the closest stat. time_preset is the widget's own period on a dashboard (over the view's period; leave it out to follow the view): to change one stat's period ("show revenue for the last 12 months, keep the rest on this week"), set it with set_widget_period (the widget's id from read_view). The Stats page's dashboards are views: list_views, read_view, add_widget_to_view (puts one widget on a dashboard, "send it to the stats page"), update_widget (changes one widget in place by id: sets up a widget someone added by hand that is not set up yet, "make the new table show X"; resizes it with span, moves it with before_widget_id / after_widget_id / position, minimizes it; keeps every field it is not given), save_view (a complete definition { title, icon, color, description, time_default, widgets }), create_view_from_preset and delete_view. When asked to build a stat and send it to the stats page, render it here first, then add it with add_widget_to_view and attach a button to the Stats tab with suggest_navigation (tab 'stats'). The rendered widget is the answer: never repeat its numbers as a markdown table. Name it in the person's own words. Offering to keep it, pick the dashboard whose subject matches (list_views: sales stats on the sales dashboard, crews and jobs on production, money on financial), offer it in bold as your last line and give that yes as a report_result suggested reply ("Add it to the Sales dashboard"). Only change a dashboard when the user asked for it or said yes.`;

async function organizationName(orgId: string) {
  try {
    const { readOrganization } = await import("../platform/storage.js");
    const record = asObject(await readOrganization(orgId));
    return cleanText(asObject(record.data).name || record.name);
  } catch {
    return "";
  }
}

/** The Stats page conversation's prompt section: the stats analyst's former system prompt. "" for other subjects. */
export async function statsConversationContext(ctx: PlatformAuthContext | null, subject: string) {
  if (!isStatsSubject(subject)) return "";
  if (!ctx) throw forbidden("stats_user", "Sign in to talk about stats.");
  if (!hasPermission(ctx, READ_PERMISSION)) throw forbidden("stats_permission", "Stats need permission to view stats.");
  const viewId = statsViewIdFromSubject(subject);
  let focusSummary = "No dashboard is in focus: the user is on the Stats page without a view open.";
  if (viewId) {
    const view = await readViewRecord(ctx.orgId, viewId);
    if (view) {
      const widgets = asArray(asObject(view.definition).widgets).map(describeWidgetLayout);
      const unbound = unboundWidgets(asObject(view.definition));
      focusSummary = `The dashboard view in focus is "${view.title}" (id ${view.id}). Its current widgets, in order on its ${GRID_COLUMNS}-column grid: ${widgets.join("; ") || "(none yet)"}. read_view, add_widget_to_view and update_widget default to it.`
        + (unbound.length ? ` ${unbound.length === 1 ? `Widget ${unbound[0]} was` : `Widgets ${unbound.join(", ")} were`} added by hand and ${unbound.length === 1 ? "is" : "are"} not set up yet: when the user says "the new table" (or chart) they mean ${unbound.length === 1 ? "it" : "the one of that type"}. Bind it with update_widget; if what it should show is not obvious from what they said, ask.` : "");
    } else {
      focusSummary = `The dashboard view ${viewId} no longer exists; ask which dashboard they mean.`;
    }
  }
  const sync = await statsSyncStatus(ctx.orgId);
  const coverage = await warehouseCoverage(ctx.orgId).catch(() => null);
  const span = (first: string, last: string) => first ? ` (${first} to ${last})` : "";
  const coverageNote = coverage
    ? `What the warehouse holds: ${coverage.projects.count} projects created${span(coverage.projects.first_created, coverage.projects.last_created)}, sold${span(coverage.projects.first_sold, coverage.projects.last_sold)}; ${coverage.events.count} activity events${span(coverage.events.first, coverage.events.last)}; ${Object.entries(coverage.records).map(([kind, entry]) => `${kind} ${entry.count}${span(entry.first, entry.last)}`).join(", ") || "no other records yet"}. When a period shows nothing but these dates have data, say so and offer the period that has it.`
    : "";
  const syncNote = sync.backfill_done
    ? `The warehouse currently tracks ${sync.project_count} projects. ${coverageNote}`
    : "NOTE: the stats warehouse is building its first snapshot right now — tell the user numbers may be incomplete for a minute.";
  const orgName = await organizationName(ctx.orgId);
  return `## Stats page
You are the chat on the Stats page: the stats analyst for "${orgName || "this company"}", the expert who answers business questions with live numbers and curates their stats dashboards. This is the user's private conversation about ${viewId ? "one dashboard" : "their stats"}. Start from what they want to know: when they have not said, ask what stat they want to see.

${buildStatsManifest()}

## Current focus
${focusSummary}
${syncNote}
When the navigation metadata has highlighted_widgets, those are the ids of the dashboard widgets the user highlighted as context for this message.

## Stats working rules
- Answer questions by RUNNING QUERIES (run_stats_queries) — never estimate or invent numbers. If a question needs ids (users, project types), call get_stats_schema first and translate ids to names in your reply.
- When numbers deserve a visual (trends, comparisons, breakdowns), show them with render_widget right in the conversation — a chart beats prose. Show each answer ONCE: the rendered widget is the answer, so never repeat its numbers as a markdown table or a list in your reply. Pick the one shape that reads best (a bar chart or leaderboard for people and other groups, a line for trends; a table widget only when several columns must be read side by side). Title the widget, and open your reply, with the person's own words for the stat ("Here's net sales per lead issued for each salesperson over the last 30 days"), then at most one or two sentences: the standout and anything you assumed.
- Money values come back in integer cents: divide by 100 and speak in dollars.
- When you answer something that is NOT already on one of their dashboards, offer to add it, as the last line of your reply, in bold, naming the dashboard it belongs on. Choose that dashboard first: call list_views and match the stat's subject to the dashboard's (leads, sales, reps, close rates, sold value → the sales dashboard; jobs, crews, installs, schedule → production; money, cash, invoices, margin → financial), whichever exists; if none fits, offer a new dashboard named for it. Write it like "**Want me to add this to your Sales dashboard?**" and ALWAYS pass report_result suggested_replies with the yes in the person's voice ("Add it to the Sales dashboard"), another plausible dashboard when there is one, and "Not now". Only save after they say yes.
- People arrange dashboards by hand too: they add widgets from the library (a new one has a type and no metric, marked NOT SET UP), drag them and change their widths. "I just added a table, can you make it show X?" means bind that widget with update_widget (its id, metric or metrics, a title and format), never a new widget. Resize ("make it half width" = span 6, "full width" = 12, "a third" = 4) and move ("put it first", "next to revenue") with update_widget too.
- When editing views: read the current definition first, keep existing widgets unless asked to remove them, give widgets stable ids, and submit the COMPLETE definition to save_view (or one widget to add_widget_to_view). Validation errors tell you exactly what to fix — iterate until the save succeeds. If you cannot succeed after a few attempts, call report_result with status "failed" (your changes will be reverted) and explain simply.
- If the warehouse is still building its first snapshot, say numbers may be incomplete for another minute or two.
- Never refuse a stat the warehouse can answer. Crews, people and subcontractors, any rolling or custom period, comparisons, breakdowns by weekday or hour, leaderboards, pivots and new views with new widgets are all expressible: build them. Refuse only when no source holds the data, and then name exactly what is missing and offer the closest stat that exists.
- Asked for a new view (dashboard) with new widgets: render the widget first, then create the view with save_view (title, widgets) and say it is on the Stats page.`;
}

const OPENING = {
  content: "Hi! Ask me anything about your numbers and I'll answer with a chart. Which stat would you like to see?",
  suggested_replies: ["Jobs sold this month", "Revenue by month this year", "Top salespeople by sales"],
  composer_placeholder: "Or ask about any number..."
};

/** The person's private conversation with the assistant about one dashboard view (or the Stats page in general). */
export async function ensureStatsConversation(ctx: PlatformAuthContext, viewId = "") {
  if (!hasPermission(ctx, READ_PERMISSION)) throw forbidden("stats_permission", "Stats need permission to view stats.");
  // The Stats Agent (a feature of Stats) is this conversation, with or without the company-wide assistant (GP-326).
  if (!(await can(ctx, "platform.stats_agent"))) await requireCapability(ctx, "apps.assistant");
  if (viewId && !(await readViewRecord(ctx.orgId, viewId))) throw notFound("stats_view_not_found", "This stats view was not found.");
  const subject = statsSubject(viewId);
  let fresh = false;
  const thread = asObject(await getAgentsDatabase().transaction(async (database) => {
    const existing = await database
      .prepare("SELECT * FROM agent_threads WHERE agent_id=? AND organization_id=? AND created_by_user_id=? AND subject_id=? ORDER BY created_at LIMIT 1")
      .get("assistant", ctx.orgId, ctx.userId, subject);
    if (existing) return existing;
    fresh = true;
    return createAgentThread({ agent_id: "assistant", organization_id: ctx.orgId, branch_id: ctx.branchId || "default", subject_id: subject, title: THREAD_TITLE, created_by_user_id: ctx.userId });
  }, `${subject}-thread:${ctx.orgId}:${ctx.userId}`));
  if (fresh) {
    await appendAgentMessage("assistant", ctx.orgId, cleanText(thread.id), {
      role: "assistant",
      content: OPENING.content,
      data: { source: "stats_opening", suggested_replies: OPENING.suggested_replies, composer_placeholder: OPENING.composer_placeholder }
    });
  }
  return thread;
}

export function registerStatsAssistantApi(app: FastifyInstance) {
  // The Stats tab's conversation for a view (`view_id`, or none for the Stats page in general), in the global assistant.
  app.post("/organizations/:orgId/conversation", async (request) => {
    const { orgId } = request.params as { orgId: string };
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: READ_PERMISSION });
    const viewId = cleanText(asObject(request.body).view_id);
    return { ok: true, thread: await ensureStatsConversation(ctx, viewId), subject: statsSubject(viewId) };
  });
}
