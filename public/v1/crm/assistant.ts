// The CRM in the shared FirstMate assistant (FM-551, docs/architecture/crm.md, "The assistant").
//
// There is no CRM agent. The global assistant gets these tools everywhere. Beside the Views tab, every message carries
// the view on screen (ui_context.crm, untrusted), and crm_show changes it there: the page is told at once, before the
// reply is written. New view is the same conversation about a view that is not saved yet (`flow_template/view_new`):
// what the agent needs to draw one is in its prompt, so the first draft takes one step. Every read goes through the
// reader the tab uses (branch scope and department access included); a save is the person's own.

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, parseJsonArg, toolError, type JsonObject } from "../agents/util.js";
import { parseAgenticSubject, registerAgenticContext, registerAgenticOpening } from "../flows/agentic.js";
import { registerTurnEditorFlow } from "../flows/editor-assistant.js";
import { can, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { publishRealtimeEvent } from "../platform/realtime.js";
import { resolveOrganizationTimezone, zonedParts } from "../platform/timezone.js";
import { validateConditions } from "../work/conditions.js";
import type { CollectionResult, CrmCollection, CrmField, CrmRow } from "./records.js";
import { kindInReach, offeredKinds, viewKind, viewKindIds, viewKinds } from "./kinds/index.js";
import { collectionOffered, layoutsOf, listViews, OVERVIEW_WIDGET_STYLES, readView, runKindPage, runQuery, saveView, settleLayout, viewDefinitionSchema, type ViewDefinition, viewWith } from "./views.js";

export const VIEW_NEW_FLOW_ID = "view_new";
const READ_PERMISSION = "view_projects|view_contacts";
const MAX_ROWS = 200;
const MAX_GROUPS = 100;
const MAX_OPTIONS = 60;

const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
/** What the Views tab beside this conversation shows, as the page says it. */
const onScreen = (run: AgentRun) => asObject(asObject(run.input?.ui_context).crm);
const inCrm = (run: AgentRun) => Object.keys(onScreen(run)).length > 0;
const isNewView = (run: AgentRun) => parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId))?.flowId === VIEW_NEW_FLOW_ID;

const OPERATORS: Record<string, string[]> = {
  text: ["contains", "not_contains", "equals", "not_equals", "starts_with", "ends_with", "is_present", "is_missing"],
  contact: ["contains", "not_contains", "equals", "is_present", "is_missing"],
  number: ["greater_or_equal", "less_or_equal", "greater_than", "less_than", "equals", "not_equals", "is_present", "is_missing"],
  money: ["greater_or_equal", "less_or_equal", "greater_than", "less_than", "equals", "is_present", "is_missing"],
  date: ["after", "before", "is_present", "is_missing"],
  select: ["in", "not_in", "equals", "not_equals", "is_present", "is_missing"],
  multi: ["contains", "not_contains", "is_present", "is_missing"],
  user: ["contains", "not_contains", "in", "is_present", "is_missing"],
  bool: ["equals"]
};

const GUIDE = `A view is { filter, segments, quick, sort, group_by, layout, layouts, columns, tiles, overview, assistant_open } over the rows of one collection (what it lists).

- filter: { match: "all"|"any", rules: [...] }. A rule is { field, operator, value }; a rule may itself be a group { match, rules }. Use only the collection's field keys and the operators of the field's type.
- Operators: select and person fields "in"/"not_in" with an array of option values (never labels); lists of choices (multi) "contains"/"not_contains" with one value; true/false "equals" with "true" or "false"; dates "after" and "before"; numbers and money "greater_or_equal", "less_or_equal", "greater_than", "less_than", "equals"; text "contains", "not_contains", "equals", "starts_with"; any field "is_present", "is_missing".
- Dates take an ISO date or a relative time: "now", "now-7d", "now+30d", "now-12h" ("in the last 30 days" is after now-30d; "in the next week" is before now+7d and after now). Money is in cents: $5,000 is 500000. "$me" is the signed-in user in person fields.
- segments: named filters in the filter menu of the view's header, one tap each: [{ id, name, color?, filter }], at most 8; color is #rrggbb. Use them for the narrower lists someone will switch between ("Overdue", "This week", "Mine") instead of making several views. quick: up to 8 choice, person, date or true/false field keys offered as a menu beside them.
- sort: up to 4 of { key, dir: "asc"|"desc" }. group_by: one groupable field key, or "".
- layout: how it is drawn, one of the collection's layouts. "list"; "board" (columns, needs group_by); "tiles" (a card with a picture each); "calendar"; "map"; "pipeline" (every stage of a work pipeline); "overview" (a dashboard of widgets about the view's rows, for numbers and charts). layouts: the ones the person can switch between, best first.
- columns: field keys of a list, in order; [] is the usual ones. 4 to 6 that answer the question.
- tiles: { image: "cover"|"photo"|"icon"|"initials", pills: up to 4 choice field keys, text: one field key }; leave it out for the usual look.
- overview: { widgets: [{ id, kind, style, span, options }] }, up to 12, only for layout "overview"; [] is the usual arrangement. id: short and unique ("w1"). kind and its styles: ${Object.entries(OVERVIEW_WIDGET_STYLES).map(([kind, styles]) => `${kind} (${styles.join(", ")})`).join("; ")}. span: 1 to 12 columns wide. options: a summary's { stats: [...] } from "rows", "value", "new", "won", "lost", "days", "automations"; a list's { parts: [...] } from "sub", "stage", "value". dashboard_kinds lists the other widgets (charts, numbers) it can hold. The order of widgets is the arrangement.
- assistant_open: true opens this assistant with the view. Only when asked; keep it when it is there.`;

export const crmInstructions = `## Views
The Views tab shows saved views of what the company has: ${viewKinds().filter(kind => !kind.rowless).map(kind => kind.many.label.toLowerCase()).join(", ")}. A view is a filter, named one-tap filters, a grouping and layouts (list, board, tiles, map, calendar, a dashboard of widgets) over one of them. crm_fields gives a collection's fields and the view format (call it before your first filter on one, unless its fields are already in front of you), crm_rows the matching rows, crm_stats counts, sums, averages, medians, percentiles and breakdowns, so you can answer questions from the data and let the data decide a filter. crm_views lists saved views. With the Views tab beside you (ui_context.crm) crm_show changes what it shows at once; anywhere else crm_save_view saves a view they asked for, private unless they ask to share it. Describe filters in plain words, never as JSON or field keys.
A list is a set of leads, projects or contacts someone works one entry at a time: a call list (every entry is a call, also shown in the Calls tab), a worklist (mixed: they choose per entry to call, text, email or skip) or a list that plays a flow per entry. crm_lists shows the user's lists and how far each is; crm_list_create makes one from a view's rows or from ids, and crm_list_add puts more on one. Check how many rows match before you make a list, tell the user how many went on and how many were left out, and that they open it from the CRM's views menu under Lists (a call list also from the Calls tab). Never make a list the user did not ask for.`;

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("crm_user", "A signed-in user is required to work with the CRM.");
  return run.ctx;
}

/** The same rule as the routes: a kind with an app of its own (photos) is read there too, with Views turned off. */
const viewsOn = async (ctx: PlatformAuthContext, id: unknown) => viewKind(id)?.home ? kindInReach(ctx, id) : await can(ctx, "crm.views").catch(() => false);

async function readable(run: AgentRun, collection: unknown) {
  const ctx = auth(run), id = cleanText(collection) as CrmCollection;
  if (!viewKind(id)) throw forbidden("crm_collection_unknown", `Choose one of: ${viewKindIds().join(", ")}.`);
  if (!await viewsOn(ctx, id)) throw forbidden("crm_views_off", "Views are turned off for this company.");
  if (!await collectionOffered(ctx, id)) throw forbidden("crm_collection_denied", "You cannot see that collection.");
  return { ctx, collection: id };
}

/** One build of a collection per turn: several reads in a turn share it. */
async function collectionOf(run: AgentRun, collection: unknown): Promise<{ ctx: PlatformAuthContext; collection: CrmCollection; result: CollectionResult }> {
  const access = await readable(run, collection);
  const cache = (run.scratch.crmCollections ||= {}) as Record<string, CollectionResult>;
  if (!cache[access.collection]) {
    const { collectionFor } = await import("./api.js");
    cache[access.collection] = await collectionFor(access.ctx, run.orgId, access.collection, { withMilestones: await can(access.ctx, "crm.funnel").catch(() => false) });
  }
  return { ...access, result: cache[access.collection]! };
}

/** A collection's fields, without its rows when the kind can say them by itself (one that pages has no list of rows). */
async function fieldsOf(run: AgentRun, collection: unknown): Promise<{ ctx: PlatformAuthContext; collection: CrmCollection; fields: CrmField[]; paged: boolean }> {
  const access = await readable(run, collection), kind = viewKind(access.collection)!;
  if (kind.fields && kind.page) return { ...access, fields: (await kind.fields({ ctx: access.ctx, orgId: run.orgId })).fields, paged: true };
  return { ...access, fields: (await collectionOf(run, access.collection)).result.fields, paged: false };
}

function fieldKeys(filter: unknown, out: string[] = []) {
  const node = asObject(filter);
  for (const rule of [...list(node.rules), ...list(node.conditions)].map(asObject)) {
    if (Array.isArray(rule.rules) || Array.isArray(rule.conditions)) fieldKeys(rule, out);
    else if (cleanText(rule.field || rule.path)) out.push(cleanText(rule.field || rule.path));
  }
  return out;
}

const defaultGroup = (collection: CrmCollection) => viewKind(collection)?.group_by || "";

/**
 * A definition from the model: checked against the view schema, the condition contract and the
 * collection's fields. Unknown columns are dropped; anything else wrong comes back as errors to fix.
 */
function definitionFrom(value: unknown, collection: CrmCollection, fields: CrmField[]) {
  const raw = asObject(typeof value === "string" ? parseJsonArg(value, "definition") : value);
  const { search: _search, origin: _origin, ...rest } = raw;
  const parsed = viewDefinitionSchema.safeParse(rest);
  if (!parsed.success) return { errors: parsed.error.issues.slice(0, 10).map(issue => `${issue.path.join(".") || "definition"}: ${issue.message}`), warnings: [] as string[] };
  // The layout asked for is the one the view opens on: first of the layouts it offers, added when they leave it out (GP-735).
  const { layout, layouts } = parsed.data;
  if (raw.layout !== undefined && layouts.length) parsed.data.layouts = [layout, ...layouts.filter(id => id !== layout)];
  const definition = settleLayout(parsed.data);
  const known = new Map(fields.map(f => [f.key, f]));
  const errors = validateConditions(definition.filter, "filter");
  const warnings: string[] = [];
  for (const key of new Set(fieldKeys(definition.filter))) if (!known.has(key)) errors.push(`filter: "${key}" is not a field of ${collection}. Use crm_fields for the keys.`);
  for (const sort of definition.sort) if (!known.has(sort.key)) errors.push(`sort: "${sort.key}" is not a field of ${collection}.`);
  if (definition.group_by) {
    const field = known.get(definition.group_by);
    if (!field) errors.push(`group_by: "${definition.group_by}" is not a field of ${collection}.`);
    else if (field.groupable === false) errors.push(`group_by: "${field.label}" cannot group a view. Use crm_stats to break it down instead.`);
  }
  // A column's own second line (a person's title under their name) is not a column again.
  const under = new Set(fields.filter(field => field.sub && definition.columns.includes(field.key)).map(field => field.sub));
  definition.columns = definition.columns.filter(key => !under.has(key));
  const dropped = definition.columns.filter(key => !known.has(key));
  if (dropped.length) { definition.columns = definition.columns.filter(key => known.has(key)); warnings.push(`Left out unknown columns: ${dropped.join(", ")}.`); }
  if (definition.layout === "board" && !definition.group_by) definition.group_by = defaultGroup(collection);
  const drawable = layoutsOf(collection);
  const undrawable = [...new Set([definition.layout, ...definition.layouts])].filter(layout => !drawable.includes(layout));
  if (undrawable.length) errors.push(`layouts: ${collection} cannot be drawn as ${undrawable.map(layout => `"${layout}"`).join(", ")}; it can be ${drawable.map(layout => `"${layout}"`).join(", ")}.`);
  if (definition.layout === "pipeline" && collection === "contacts" && known.get(definition.group_by)?.type !== "select") warnings.push("The pipeline shows nothing until the view is grouped by a contact choice field (group_by).");
  for (const widget of definition.overview.widgets) {
    // Another family's kind (a stats chart) has its own fields; its style is checked where that family draws it.
    const styles: readonly string[] | undefined = (OVERVIEW_WIDGET_STYLES as Record<string, readonly string[]>)[widget.kind];
    if (!styles) continue;
    if (widget.style && !styles.includes(widget.style)) errors.push(`overview: a ${widget.kind} widget's style is one of ${styles.map(style => `"${style}"`).join(", ")}, not "${widget.style}".`);
  }
  if (definition.layout === "overview" && collection === "contacts" && definition.overview.widgets.some(widget => widget.kind === "pipeline")) {
    const field = known.get(definition.group_by);
    if (!field || field.type !== "select") warnings.push("The pipeline widget shows nothing until the view is grouped by a contact choice field (group_by).");
  }
  return { definition, errors, warnings };
}

function optionLabel(field: CrmField | undefined, value: unknown, labels: Record<string, string>) {
  const raw = cleanText(value);
  if (!field || !raw) return "";
  if (field.type === "user") return field.options?.find(o => o.value === raw)?.label || labels[`user:${raw}`] || "";
  if (field.type === "select" || field.type === "multi") return field.options?.find(o => o.value === raw)?.label || "";
  return "";
}

/** A row for the model: the requested fields, with select and person values named. */
function present(row: CrmRow, keys: string[], fields: Map<string, CrmField>, labels: Record<string, string>) {
  const out: JsonObject = { id: row.id };
  for (const key of keys) {
    const value = row[key], field = fields.get(key);
    if (value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length)) continue;
    if (Array.isArray(value)) {
      const named = value.map(v => optionLabel(field, v, labels) || v);
      out[key] = named as JsonObject[keyof JsonObject];
    } else {
      const label = optionLabel(field, value, labels);
      out[key] = label && label !== cleanText(value) ? `${label} (${cleanText(value)})` : value as JsonObject[keyof JsonObject];
    }
  }
  return out;
}

// ---- Statistics ---------------------------------------------------------------

const MEASURES = ["count", "sum", "avg", "min", "max", "median", "p25", "p75", "p90", "stddev", "distinct", "filled", "empty", "true_count", "true_share"] as const;
type Measure = { op: typeof MEASURES[number]; field: string };
const BUCKETS = ["day", "week", "month", "quarter", "year", "weekday", "hour"] as const;

function numeric(field: CrmField | undefined, value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  if (field?.type === "date") { const t = Date.parse(cleanText(value)); return Number.isFinite(t) ? t : null; }
  if (field?.type === "bool") return value === true || value === "true" ? 1 : 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
const empty = (value: unknown) => value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length);

function quantile(sorted: number[], q: number) {
  if (!sorted.length) return null;
  const at = (sorted.length - 1) * q, low = Math.floor(at), high = Math.ceil(at);
  return sorted[low]! + (sorted[high]! - sorted[low]!) * (at - low);
}

function measure(rows: CrmRow[], m: Measure, field: CrmField | undefined) {
  if (m.op === "count") return rows.length;
  const values = rows.map(row => row[m.field]);
  if (m.op === "filled") return values.filter(v => !empty(v)).length;
  if (m.op === "empty") return values.filter(empty).length;
  if (m.op === "distinct") return new Set(values.flatMap(v => Array.isArray(v) ? v : [v]).filter(v => !empty(v)).map(v => cleanText(v))).size;
  if (m.op === "true_count" || m.op === "true_share") {
    const yes = values.filter(v => v === true || v === "true").length;
    return m.op === "true_count" ? yes : rows.length ? Math.round((yes / rows.length) * 10000) / 100 : null;
  }
  const numbers = values.map(v => numeric(field, v)).filter((n): n is number => n !== null).sort((a, b) => a - b);
  if (!numbers.length) return null;
  const sum = numbers.reduce((total, n) => total + n, 0);
  const round = (n: number | null) => n === null ? null : field?.type === "date" ? new Date(n).toISOString() : Math.round(n * 100) / 100;
  switch (m.op) {
    case "sum": return field?.type === "date" ? null : round(sum);
    case "avg": return round(sum / numbers.length);
    case "min": return round(numbers[0]!);
    case "max": return round(numbers.at(-1)!);
    case "median": return round(quantile(numbers, 0.5));
    case "p25": return round(quantile(numbers, 0.25));
    case "p75": return round(quantile(numbers, 0.75));
    case "p90": return round(quantile(numbers, 0.9));
    case "stddev": {
      if (field?.type === "date") return null;
      const mean = sum / numbers.length;
      return round(Math.sqrt(numbers.reduce((total, n) => total + (n - mean) ** 2, 0) / numbers.length));
    }
  }
  return null;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const pad = (n: number) => String(n).padStart(2, "0");

/** The group keys a row falls in for one dimension: list values count in each of their groups. */
function groupKeys(row: CrmRow, field: CrmField | undefined, key: string, options: { bucket?: string; binSize?: number; timezone: string }) {
  const value = row[key];
  const values = Array.isArray(value) ? (value.length ? value : [""]) : [value];
  return values.map(v => {
    if (empty(v)) return "";
    if (field?.type === "date") {
      const t = Date.parse(cleanText(v));
      if (!Number.isFinite(t)) return "";
      const p = zonedParts(new Date(t), options.timezone);
      const day = new Date(Date.UTC(p.year, p.month - 1, p.day));
      switch (options.bucket || "day") {
        case "year": return String(p.year);
        case "quarter": return `${p.year}-Q${Math.ceil(p.month / 3)}`;
        case "month": return `${p.year}-${pad(p.month)}`;
        case "week": { const monday = new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * 86_400_000); return `week of ${monday.toISOString().slice(0, 10)}`; }
        case "weekday": return `${day.getUTCDay()} ${WEEKDAYS[day.getUTCDay()]}`;
        case "hour": return `${pad(p.hour)}:00`;
        default: return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
      }
    }
    if ((field?.type === "number" || field?.type === "money") && options.binSize) {
      const n = Number(v);
      if (!Number.isFinite(n)) return "";
      const low = Math.floor(n / options.binSize) * options.binSize;
      return `${low}–${low + options.binSize}`;
    }
    if (typeof v === "boolean") return String(v);
    return cleanText(v);
  });
}

async function statistics(run: AgentRun, args: JsonObject) {
  if (viewKind(args.collection)?.page) return toolError("There are no statistics for this one: it is read a page at a time. Answer from crm_rows, or from photos.find and activity.find.");
  const { ctx, collection, result } = await collectionOf(run, args.collection);
  const fields = new Map(result.fields.map(f => [f.key, f]));
  const filter = typeof args.filter === "string" ? parseJsonArg(args.filter, "filter") : asObject(args.filter);
  const checked = definitionFrom({ filter: Object.keys(filter).length ? filter : { match: "all", rules: [] } }, collection, result.fields);
  if (checked.errors.length || !checked.definition) return toolError(...checked.errors);
  // runQuery pages; statistics need every matching row, so walk it at the largest page.
  const matching: CrmRow[] = [];
  for (let offset = 0; ; offset += 1000) {
    const page = runQuery(result, { definition: checked.definition, search: cleanText(args.search), offset, limit: 1000 }, ctx);
    matching.push(...page.rows);
    if (offset + 1000 >= page.total) break;
  }
  const measures: Measure[] = [];
  const errors: string[] = [];
  for (const entry of list(args.measures).map(asObject)) {
    const op = cleanText(entry.op) as Measure["op"], key = cleanText(entry.field);
    if (!MEASURES.includes(op)) { errors.push(`measures: "${op}" is not one of ${MEASURES.join(", ")}.`); continue; }
    if (op !== "count" && !fields.has(key)) { errors.push(`measures: "${key}" is not a field of ${collection}.`); continue; }
    measures.push({ op, field: op === "count" ? "" : key });
  }
  if (!measures.some(m => m.op === "count")) measures.unshift({ op: "count", field: "" });
  const dimensions = list(args.group_by).map(cleanText).filter(Boolean).slice(0, 2);
  for (const key of dimensions) if (!fields.has(key)) errors.push(`group_by: "${key}" is not a field of ${collection}.`);
  const bucket = cleanText(args.bucket);
  if (bucket && !BUCKETS.includes(bucket as typeof BUCKETS[number])) errors.push(`bucket: use one of ${BUCKETS.join(", ")}.`);
  if (errors.length) return toolError(...errors);
  const timezone = await resolveOrganizationTimezone(run.orgId, run.branchId).catch(() => "UTC");
  const binSize = Number(args.bin_size) > 0 ? Number(args.bin_size) : 0;
  const named = (m: Measure) => m.op === "count" ? "count" : `${m.op}_${m.field}`;
  const summarize = (subset: CrmRow[]) => Object.fromEntries(measures.map(m => [named(m), measure(subset, m, fields.get(m.field))]));
  const out: JsonObject = {
    collection, matching: matching.length, timezone,
    overall: summarize(matching),
    notes: [
      ...checked.warnings,
      ...(measures.some(m => fields.get(m.field)?.type === "money") ? ["Money is in cents: divide by 100 for dollars."] : []),
      ...(dimensions.some(key => fields.get(key)?.type === "date") ? [`Dates are grouped by ${bucket || "day"} in ${timezone}.`] : [])
    ]
  };
  if (dimensions.length) {
    const groups = new Map<string, { keys: string[]; rows: CrmRow[] }>();
    for (const row of matching) {
      const perDimension = dimensions.map(key => groupKeys(row, fields.get(key), key, { bucket, binSize, timezone }));
      const combos = perDimension.reduce<string[][]>((acc, keys) => acc.flatMap(prefix => keys.map(k => [...prefix, k])), [[]]);
      for (const combo of combos) {
        const id = JSON.stringify(combo);
        const group = groups.get(id) || { keys: combo, rows: [] };
        group.rows.push(row);
        groups.set(id, group);
      }
    }
    const ordered = [...groups.values()].sort((a, b) => {
      const timeLike = dimensions.every(key => ["date", "number", "money"].includes(fields.get(key)?.type || ""));
      return timeLike ? a.keys.join("|").localeCompare(b.keys.join("|"), undefined, { numeric: true }) : b.rows.length - a.rows.length;
    });
    out.groups = ordered.slice(0, MAX_GROUPS).map(group => ({
      ...Object.fromEntries(dimensions.map((key, i) => [key, group.keys[i] ? (optionLabel(fields.get(key), group.keys[i], result.labels) || group.keys[i]!.replace(/^\d /, "")) : "(none)"])),
      share_percent: matching.length ? Math.round((group.rows.length / matching.length) * 10000) / 100 : 0,
      ...summarize(group.rows)
    }));
    if (ordered.length > MAX_GROUPS) out.groups_left_out = ordered.length - MAX_GROUPS;
  }
  return out;
}

// ---- Tools ---------------------------------------------------------------------

function tool(name: string, description: string, properties: JsonObject, required: string[], effect: "read" | "write", execute: AgentTool["execute"]): AgentTool {
  return {
    name,
    description,
    parameters: { type: "object", properties, required, additionalProperties: false },
    permission: READ_PERMISSION,
    ...(effect === "read" ? { publication: { effect: "read" as const } } : {}),
    async execute(run, args, key) {
      try {
        return await execute(run, args, key);
      } catch (error) {
        return toolError(errorMessage(error));
      }
    }
  };
}

const string = { type: "string" };
const collectionArg = { type: "string", enum: viewKindIds(), description: `What the view lists. ${viewKinds().map(kind => `${kind.id}: ${kind.about}`).join(" ")}` };
const definitionArg = { type: "string", description: "The view as a JSON object string: { filter, segments, quick, sort, group_by, layout, layouts, columns, tiles, overview }. See crm_fields for the format." };

/** Shows it with the reply, and right away on the page the message came from: a view appears while the reply is written. */
async function showNow(run: AgentRun, render: JsonObject) {
  run.renders.splice(0, run.renders.length, ...run.renders.filter(entry => asObject(entry).type !== "crm_view"));
  run.renders.push(render);
  const page = cleanText(onScreen(run).page);
  if (!page || !run.ctx?.userId) return;
  await publishRealtimeEvent({ organization_id: run.orgId, topic: "crm.view.shown", user_ids: [run.ctx.userId], payload: { page, render } }).catch(() => null);
}

async function viewSummary(run: AgentRun, collection: CrmCollection, definition: ViewDefinition) {
  if (!viewKind(collection)?.rows) return {};
  const { ctx, result } = await collectionOf(run, collection);
  const page = runQuery(result, { definition, limit: 1 }, ctx);
  return { matching: page.total, ...(page.value_cents ? { value_cents: page.value_cents } : {}) };
}

export const crmTools: AgentTool[] = [
  tool("crm_fields", "The view format and one collection's layouts and fields: keys, types, the operators each type takes and the values of choice and person fields. Call before your first filter, sort, grouping or statistic on a collection.", { collection: collectionArg }, ["collection"], "read", async (run, args) => {
    const { collection, fields } = await fieldsOf(run, args.collection), kind = viewKind(collection)!;
    return {
      guide: GUIDE,
      collection, layouts: kind.layouts,
      fields: fields.map(field => ({
        key: field.key, label: field.label, type: field.type, operators: OPERATORS[field.type] || OPERATORS.text,
        ...(field.group ? { group: field.group } : {}),
        ...(field.column ? { default_column: true } : {}),
        ...(field.groupable === false ? { groupable: false } : {}),
        ...(field.options?.length ? { values: field.options.slice(0, MAX_OPTIONS).map(o => ({ value: o.value, label: o.label })), ...(field.options.length > MAX_OPTIONS ? { values_left_out: field.options.length - MAX_OPTIONS } : {}) } : {})
      }))
    };
  }),
  tool("crm_views", "The user's saved CRM views: id, name, collection, whether they are pinned, editable or were made by the assistant, and each one's definition.", {}, [], "read", async (run) => {
    const ctx = auth(run), views: Awaited<ReturnType<typeof listViews>> = [];
    for (const view of await listViews(ctx)) if (await viewsOn(ctx, view.collection)) views.push(view);
    return { views: views.map(view => ({ view_id: view.id, name: view.name, collection: view.collection, pinned: view.pinned, hidden: view.hidden, editable: view.editable, shared: view.visibility !== "private", ai_generated: view.definition.origin === "ai", definition: { filter: view.definition.filter, sort: view.definition.sort, group_by: view.definition.group_by, layout: view.definition.layout, layouts: view.definition.layouts, columns: view.definition.columns, overview: view.definition.overview, assistant_open: view.definition.assistant_open === true } })) };
  }),
  tool("crm_rows", "Fetch the rows of a collection that match a view definition (or a saved view), with the fields you ask for, to look at the data and decide. Returns the total, the summed value and up to 200 rows.", {
    collection: collectionArg,
    definition: definitionArg,
    view_id: { type: "string", description: "Read through a saved view instead of (or under) a definition." },
    search: { type: "string", description: "Optional text search over the rows' text fields." },
    fields: { type: "array", items: string, description: "Field keys to return for each row. Default: the default columns." },
    limit: { type: "integer", description: "Rows to return, at most 200. Default 25." },
    offset: { type: "integer" },
    cursor: { type: "string", description: "Photos, activity and team answer a page at a time: the `next` of the answer before, for the rows after it." }
  }, ["collection"], "read", async (run, args) => {
    const view = cleanText(args.view_id) ? await readView(auth(run), cleanText(args.view_id)) : null;
    const given = cleanText(args.definition) ? asObject(parseJsonArg(args.definition, "definition")) : {};
    const limit = Math.min(MAX_ROWS, Math.max(1, Number(args.limit) || 25));
    const known = await fieldsOf(run, view?.collection || args.collection);
    if (known.paged) {
      const checked = definitionFrom(viewWith(view?.definition, given), known.collection, known.fields);
      if (checked.errors.length || !checked.definition) return toolError(...checked.errors);
      const page = await runKindPage({ ctx: known.ctx, orgId: run.orgId }, known.collection, { definition: checked.definition, search: cleanText(args.search), limit, cursor: cleanText(args.cursor) });
      const fields = new Map(known.fields.map(f => [f.key, f])), asked = list(args.fields).map(cleanText).filter(key => fields.has(key));
      const keys = asked.length ? asked : known.fields.filter(f => f.column).map(f => f.key);
      return {
        collection: known.collection, returned: page.rows.length, ...(page.total == null ? {} : { total: page.total }), ...(page.next ? { next: page.next, note: "There are more: these are not all of them." } : {}),
        rows: page.rows.map(row => present(row, keys.length ? keys : [...fields.keys()], fields, (page as { labels?: Record<string, string> }).labels || {})), ...(checked.warnings.length ? { notes: checked.warnings } : {})
      };
    }
    const { ctx, collection, result } = await collectionOf(run, known.collection);
    const checked = definitionFrom(viewWith(view?.definition, given), collection, result.fields);
    if (checked.errors.length || !checked.definition) return toolError(...checked.errors);
    const page = runQuery(result, { definition: checked.definition, search: cleanText(args.search), offset: Math.max(0, Number(args.offset) || 0), limit }, ctx);
    const fields = new Map(result.fields.map(f => [f.key, f]));
    const asked = list(args.fields).map(cleanText).filter(key => fields.has(key));
    const keys = asked.length ? asked : (checked.definition.columns.length ? checked.definition.columns : result.fields.filter(f => f.column).map(f => f.key));
    return {
      collection, total: page.total, offset: page.offset, returned: page.rows.length,
      ...(page.value_cents ? { value_cents: page.value_cents } : {}),
      ...(page.groups.length ? { groups: page.groups.map(g => ({ value: g.value, label: g.label, count: g.count, ...(g.value_cents ? { value_cents: g.value_cents } : {}) })) } : {}),
      rows: page.rows.map(row => present(row, keys, fields, result.labels)),
      ...(checked.warnings.length ? { notes: checked.warnings } : {})
    };
  }),
  tool("crm_stats", "Statistics over a collection's rows that match a filter: count, sum, avg, min, max, median, p25, p75, p90, stddev, distinct, filled, empty, true_count and true_share (percent) of any field, overall and broken down by up to two fields (dates by day, week, month, quarter, year, weekday or hour; numbers in bins). Use it to answer questions and to choose thresholds for filters.", {
    collection: collectionArg,
    filter: { type: "string", description: "Optional filter as a JSON object string in the condition format; empty for every row." },
    search: string,
    measures: { type: "array", items: { type: "object", properties: { op: { type: "string", enum: [...MEASURES] }, field: string }, required: ["op"], additionalProperties: false }, description: "What to compute. count is always included." },
    group_by: { type: "array", items: string, description: "Up to two field keys to break the numbers down by." },
    bucket: { type: "string", enum: [...BUCKETS], description: "How date fields in group_by are grouped. Default day." },
    bin_size: { type: "number", description: "Bin width for number or money fields in group_by (money in cents)." }
  }, ["collection"], "read", async (run, args) => await statistics(run, args)),
  tool("crm_show", "Change what the Views tab beside this conversation shows, at once: the whole definition of a view as an unsaved change the user keeps, saves or undoes, or a saved view by view_id. The answer says how many rows it shows.", {
    collection: collectionArg,
    definition: definitionArg,
    view_id: { type: "string", description: "Open this saved view instead." },
    name: { type: "string", description: "A new view: a short name in the user's words (\"Overdue invoices\", never just \"Invoices\"). One on screen: when the change makes the name say less or more than what is shown (narrowed to a department, a source, a week; another kind or grouping), a new name that says it (\"Production employees by role\"); otherwise the name it has. A saved view keeps its name unless they ask." },
    icon: { type: "string", description: "A Font Awesome solid icon for a new view, such as fa-file-invoice-dollar." }
  }, ["name"], "read", async (run, args) => {
    if (!inCrm(run)) return toolError("The Views tab is not beside this conversation. Save the view with crm_save_view instead when they asked for one; it is then in the Views menu.");
    if (cleanText(args.view_id)) {
      const view = await readView(auth(run), cleanText(args.view_id));
      await readable(run, view.collection);
      await showNow(run, { type: "crm_view", view_id: view.id, title: view.name });
      return { ok: true, status: "shown", view: view.name, ...(await viewSummary(run, view.collection, view.definition)) };
    }
    const { collection, fields } = await fieldsOf(run, args.collection || onScreen(run).collection);
    const checked = definitionFrom(args.definition, collection, fields);
    if (checked.errors.length || !checked.definition) return toolError(...checked.errors);
    const { filter, segments, quick, sort, group_by, layout, layouts, columns, tiles, overview, options, assistant_open } = checked.definition;
    const icon = /^fa-[a-z0-9-]{1,40}$/.test(cleanText(args.icon)) ? cleanText(args.icon) : "";
    const definition = { filter, segments, ...(quick ? { quick } : {}), sort, group_by, layout, layouts, columns, ...(tiles ? { tiles } : {}), overview, ...(options ? { options } : {}), ...(icon ? { icon } : {}), ...(assistant_open === undefined ? {} : { assistant_open }) } as unknown as JsonObject;
    await showNow(run, { type: "crm_view", collection, definition, title: cleanText(args.name).slice(0, 120) });
    return { ok: true, status: "shown", note: "It is on their screen, unsaved. They save it there.", ...(await viewSummary(run, collection, checked.definition)), ...(checked.warnings.length ? { notes: checked.warnings } : {}) };
  }),
  tool("crm_save_view", "Save a view for the user, marked as made by the assistant: a new view (in their menu), or changes to one of their saved views by view_id. Only when they asked for it to be saved. New views are private; share with everyone only when the user asks and may share views. Opens it when the Views tab is beside the conversation.", {
    name: { type: "string", description: "The view's name, short and in the user's words." },
    collection: collectionArg,
    definition: definitionArg,
    view_id: { type: "string", description: "Update this saved view instead of creating one." },
    visibility: { type: "string", enum: ["private", "everyone"], description: "Default private." },
    description: { type: "string", description: "One sentence on what the view shows." }
  }, ["name", "definition"], "write", async (run, args) => {
    const ctx = auth(run);
    const existing = cleanText(args.view_id) ? await readView(ctx, cleanText(args.view_id)) : null;
    const { collection, fields } = await fieldsOf(run, existing?.collection || args.collection);
    const checked = definitionFrom(args.definition, collection, fields);
    if (checked.errors.length || !checked.definition) return toolError(...checked.errors);
    const definition: ViewDefinition = {
      ...checked.definition,
      icon: checked.definition.icon || existing?.definition.icon || "",
      description: cleanText(args.description).slice(0, 1000) || existing?.definition.description || "",
      origin: existing ? existing.definition.origin : "ai"
    };
    // Whether the assistant opens with the view (GP-732) stays as it was unless this change says otherwise.
    if (definition.assistant_open === undefined && existing?.definition.assistant_open !== undefined) definition.assistant_open = existing.definition.assistant_open;
    const visibility = cleanText(args.visibility) === "everyone" ? "everyone" : existing?.visibility || "private";
    const saved = await saveView(ctx, existing?.id || "", {
      name: cleanText(args.name).slice(0, 120) || existing?.name || "New view", collection, definition, visibility,
      role_ids: existing?.role_ids || [], default_role_ids: existing?.default_role_ids || [],
      ...(existing ? { expected_revision: existing.revision } : {})
    });
    run.changeLog.push(`${existing ? "Updated" : "Saved"} the view "${saved.name}".`);
    await showNow(run, { type: "crm_view", view_id: saved.id, saved: true, title: saved.name });
    return { ok: true, view_id: saved.id, name: saved.name, shared: saved.visibility !== "private", ...(await viewSummary(run, collection, saved.definition)), ...(inCrm(run) ? { status: "opened in the Views tab" } : {}) };
  })
];

// ---- Lists (docs/architecture/list-actions.md, "Lists") ----------------------------------------

const MAX_LIST_SUBJECTS = 2000;

/** The subjects a tool call names: the rows of a view or definition (read as the person), and project or contact ids. */
async function subjectsFrom(run: AgentRun, args: JsonObject) {
  const subjects: JsonObject[] = [];
  let matched = 0;
  const fromView = cleanText(args.view_id) || cleanText(args.definition) || (cleanText(args.collection) && !list(args.project_ids).length && !list(args.contact_ids).length);
  if (fromView) {
    const view = cleanText(args.view_id) ? await readView(auth(run), cleanText(args.view_id)) : null;
    const { ctx, collection, result } = await collectionOf(run, view?.collection || args.collection);
    const given = cleanText(args.definition) ? asObject(parseJsonArg(args.definition, "definition")) : {};
    const checked = definitionFrom(viewWith(view?.definition, given), collection, result.fields);
    if (checked.errors.length || !checked.definition) return { errors: checked.errors };
    for (let offset = 0; offset < MAX_LIST_SUBJECTS; offset += 1000) {
      const page = runQuery(result, { definition: checked.definition, search: cleanText(args.search), offset, limit: 1000 }, ctx);
      matched = page.total;
      for (const row of page.rows) {
        const projectId = cleanText(row.project_id || (collection === "opportunities" ? row.id : "")), contactId = cleanText(row.contact_id || (collection === "contacts" ? row.id : ""));
        if (collection === "contacts" ? contactId : projectId) subjects.push(collection === "contacts" ? { type: "contact", contact_id: contactId } : { type: "project", project_id: projectId, ...(contactId ? { contact_id: contactId } : {}) });
      }
      if (offset + 1000 >= page.total) break;
    }
  }
  for (const id of list(args.project_ids).map(cleanText).filter(Boolean)) subjects.push({ type: "project", project_id: id });
  for (const id of list(args.contact_ids).map(cleanText).filter(Boolean)) subjects.push({ type: "contact", contact_id: id });
  if (!subjects.length) return { errors: ["Nothing to put on the list: give a view, a definition that matches rows, or project or contact ids."] };
  return { subjects: subjects.slice(0, MAX_LIST_SUBJECTS), matched: Math.max(matched, subjects.length), errors: [] as string[] };
}

const listSourceArgs = {
  collection: collectionArg,
  definition: definitionArg,
  view_id: { type: "string", description: "Use the rows of this saved view." },
  search: string,
  project_ids: { type: "array", items: string, description: "Projects (leads) to put on the list, by id, instead of or besides a view." },
  contact_ids: { type: "array", items: string, description: "Contacts to put on the list, by id." }
};

const listSummary = (value: { key: string; title: string; list_kind: string; flow_id: string; counts: JsonObject }) => ({ list_key: value.key, title: value.title, list_kind: value.list_kind, ...(value.flow_id ? { flow_id: value.flow_id } : {}), counts: value.counts });

export const crmListTools: AgentTool[] = [
  tool("crm_lists", "The lists the user may work (call lists, worklists and lists that play a flow per entry): key, title, kind and how many entries are pending, done and skipped.", {}, [], "read", async (run) => {
    const { myLists } = await import("../comms/lists.js");
    return { lists: (await myLists(auth(run))).map(listSummary) };
  }),
  tool("crm_list_create", "Make a list for the user to work one entry at a time, from the rows of a view or definition, or from project or contact ids. list_kind: call (every entry is a call; also shown in the Calls tab), mixed (a worklist: they choose per entry to call, text, email or skip) or flow (plays flow_id once per entry). It is the user's own list unless assigned_user_ids or assigned_role_ids say who works it. Only rows the user can see go on; the result says how many were left out.", {
    name: { type: "string", description: "The list's name, short and in the user's words." },
    list_kind: { type: "string", enum: ["call", "mixed", "flow"] },
    flow_id: { type: "string", description: "The flow a flow list plays per entry (required for flow); on a call list, the call script." },
    assigned_user_ids: { type: "array", items: string, description: "Who works it. Default: the user." },
    assigned_role_ids: { type: "array", items: string },
    ...listSourceArgs
  }, ["name", "list_kind"], "write", async (run, args) => {
    const source = await subjectsFrom(run, args);
    if (source.errors.length || !source.subjects) return toolError(...source.errors);
    const { createList } = await import("../comms/lists.js");
    const made = await createList(auth(run), {
      title: cleanText(args.name).slice(0, 160) || "List", list_kind: cleanText(args.list_kind) || "call", ...(cleanText(args.flow_id) ? { flow_id: cleanText(args.flow_id) } : {}),
      assigned_user_ids: list(args.assigned_user_ids).map(cleanText).filter(Boolean), assigned_role_ids: list(args.assigned_role_ids).map(cleanText).filter(Boolean),
      subjects: source.subjects, origin: { kind: "assistant" }
    });
    run.changeLog.push(`Made the list "${made.list.title}" with ${made.added} ${made.added === 1 ? "entry" : "entries"}.`);
    return { ok: true, ...listSummary(made.list), added: made.added, left_out: made.left_out + Math.max(0, (source.matched || 0) - source.subjects.length), where: "The CRM's views menu, under Lists; a call list is also in the Calls tab." };
  }),
  tool("crm_list_add", "Put more leads, projects or contacts on one of the user's lists (list_key from crm_lists), from the rows of a view or definition or from ids. Someone already on the list keeps their one entry.", {
    list_key: { type: "string" },
    reopen: { type: "boolean", description: "false leaves entries that were already worked as they are. Default: they go back to pending." },
    ...listSourceArgs
  }, ["list_key"], "write", async (run, args) => {
    const source = await subjectsFrom(run, args);
    if (source.errors.length || !source.subjects) return toolError(...source.errors);
    const { addToList } = await import("../comms/lists.js");
    const result = await addToList(auth(run), cleanText(args.list_key), { subjects: source.subjects, ...(args.reopen === false ? { reopen: false } : {}) });
    run.changeLog.push(`Added ${result.added} to the list "${result.list.title}".`);
    return { ok: true, ...listSummary(result.list), added: result.added, already_on_it: result.existing, left_out: result.left_out };
  })
];

// One tool list for the assistant's definition.
crmTools.push(...crmListTools);

// ---- Beside the Views tab ------------------------------------------------------------------------

/** What the agent is told when the Views tab is beside it: the view on screen comes with every message. */
export async function crmConversationContext(run: AgentRun) {
  if (!inCrm(run) || isNewView(run)) return "";
  const now = onScreen(run), kind = viewKind(now.collection);
  return `## The Views tab is beside you
On screen now (ui_context.crm): ${cleanText(now.view_name) ? `"${cleanText(now.view_name)}", ` : ""}a view of ${kind ? kind.many.label.toLowerCase() : "records"}; its whole definition comes with each message. "This view", "these", "only the ones from Google", "as a map", "group it by crew" are about it: build the whole new definition from the one on screen (keep everything they did not mention), and call crm_show. Never say you cannot change the screen. When the data decides the filter ("my best sources", "leads that have gone cold"), read it with crm_stats or crm_rows first and say in one sentence what you chose. It is an unsaved change they save, keep or undo there; save it yourself only when they say to save (crm_save_view, with view_id for the open view when it is theirs). A question about what is on screen is answered from its rows. Keep replies to a sentence or two: the screen shows the result.`;
}

// ---- New view (`flow_template/view_new`) ------------------------------------------------------------

const FIELDS_KEPT_MS = 5 * 60_000, FIELD_VALUES = 24;
const fieldLists = new Map<string, { at: number; text: Promise<string> }>();
/** Every kind of view this person may have, with its layouts and fields, short: in the prompt, so nothing is looked up first. */
function kindsForPrompt(ctx: PlatformAuthContext) {
  const key = `${ctx.orgId}:${ctx.userId}`, kept = fieldLists.get(key);
  if (kept && Date.now() - kept.at < FIELDS_KEPT_MS) return kept.text;
  const text = (async () => {
    const { collectionFor } = await import("./collections.js");
    const kinds = (await offeredKinds(ctx)).filter(kind => !kind.rowless && kindInReach(ctx, kind.id));
    const parts = await Promise.all(kinds.map(async kind => {
      const from = { ctx, orgId: ctx.orgId };
      const fields = await (kind.fields ? kind.fields(from) : collectionFor(ctx, ctx.orgId, kind.id)).then(answer => answer.fields, () => null);
      if (!fields) return "";
      const lines = fields.map(field => `${field.key} (${field.type}${field.groupable === false ? "" : ", groups"}) ${field.label}${field.options?.length ? `: ${field.options.slice(0, FIELD_VALUES).map(option => option.value === option.label ? option.value : `${option.value}=${option.label}`).join(" | ")}${field.options.length > FIELD_VALUES ? " | …" : ""}` : ""}`);
      return `### ${kind.id}: ${kind.about}\nLayouts: ${kind.layouts.join(", ")}.\n${lines.join("\n")}`;
    }));
    return parts.filter(Boolean).join("\n\n");
  })();
  fieldLists.set(key, { at: Date.now(), text });
  if (fieldLists.size > 500) fieldLists.delete(fieldLists.keys().next().value!);
  text.catch(() => fieldLists.delete(key));
  return text;
}

// The conversation is opened a while before the first message: the fields are read then.
registerAgenticOpening(VIEW_NEW_FLOW_ID, async (ctx, _subject, lines) => { void kindsForPrompt(ctx).catch(() => null); return lines; });
registerAgenticContext(VIEW_NEW_FLOW_ID, async ctx => `You are making a new view with them. It is drawn beside you as you make it, from their real data; ui_context.crm is what is on screen now, new with every message (they change it by hand too), and it is not saved yet.
- As soon as they say what they want to see, call crm_show with the whole view: the collection, filter, layouts, grouping, columns, a name and an icon. Everything you need is below, so do not look anything up first; ask only when two readings would show really different things.
- Pick the layout that answers it at a glance: stages or people as a board, places as a map, numbers and trends as an overview, faces and photos as tiles, dates as a calendar, otherwise a list with the 4 to 6 columns that matter. Offer the other layouts that suit it too. Add 2 to 5 segments when there are natural narrower lists ("Overdue", "This week").
- After that every message changes the view on screen: keep what they did not mention, give the whole definition again.
- Then one short sentence: what it shows and how many, as they would say it. No rows, ids, field names, JSON, and never "AI". If nothing matches, say so and offer the closest thing that does.
- Saving is their button beside you. Save it yourself only when they say so.
- Money, documents or people they may not see are not listed below: say that they do not have access to them.
- Offer up to 3 next things with agentic_flow_reply_options when you have good ones for this view, in their words.

## The view format
${GUIDE}

## What a view can list
${await kindsForPrompt(ctx)}`);
registerTurnEditorFlow(VIEW_NEW_FLOW_ID, run => {
  const shown = asObject(run.renders.map(asObject).find(render => render.type === "crm_view")), now = shown.collection ? shown : onScreen(run), definition = asObject(now.definition);
  const kind = viewKind(now.collection), layouts = list(definition.layouts).map(cleanText);
  return { name: cleanText(shown.title || onScreen(run).view_name) || "this view", context: "", facts: {
    started: !!kind, lists: kind?.id || "", layout: cleanText(definition.layout), layouts, can: (kind?.layouts || []).filter(layout => !layouts.includes(layout)),
    filtered: list(asObject(definition.filter).rules).length > 0, segments: list(definition.segments).length, grouped: !!cleanText(definition.group_by)
  } };
});
