import type { JsonObject } from "../platform/storage.js";
import type { AutomationEntry, AutomationMove } from "../automations/inventory.js";
import type { CollectionResult, CrmCollection, CrmRow } from "./records.js";
import type { LostRecord } from "./lost.js";

// The pipeline map behind the CRM overview's pipeline widget (docs/architecture/crm-overview.md, "Pipeline widget").
// What a view's rows move through: for leads, the scope templates of their plans, stage by stage, laid out in columns
// the way the engine readies stages; for contacts, the select field the view groups by, option by option. Counts are
// over the view's rows; automations come from the inventory (its derived `moves` are the automatic edges). Nothing
// here is stored and nothing writes.

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const isStage = (node: JsonObject) => text(node.terminology_key).endsWith("stage");

export type MapStage = {
  id: string; title: string; color: string; column: number;
  count: number; value_cents: number; avg_days_in_stage: number | null;
  automations: { total: number; by_topic: Record<string, number> };
  depends_on: string[];
};
export type MapEdge = { from: string; to: string; kind: "order" | "automatic"; refs: string[]; label: string };
export type MapExit = { from: string; to: { kind: "won" | "lost" | "pipeline" | "new_leads" | "field"; id?: string; label: string }; refs: string[]; label: string };
export type MapPipeline = {
  id: string; kind: "scope" | "field"; label: string; template_id?: string; field_key?: string;
  stages: MapStage[]; edges: MapEdge[]; exits: MapExit[];
  entry?: { count: number; automations: number; label: string };
  /** Sales pipelines only (built-in `sales` category): leads lost in the last `window_days`, by the stage they left. */
  lost?: MapLost;
};
export type MapLost = {
  window_days: number; total: number; value_cents: number;
  by_stage: { stage_id: string | null; count: number; value_cents: number }[];
  reasons: { reason: string; label: string; count: number }[];
  refs: string[];
};
/**
 * `linked`: the scope pipelines the view's pipelines hand off to (an exit `{ kind: "pipeline", id }`) that are not
 * among them, and those they hand off to in turn (breadth first, at most `MAX_LINKED`, none twice), so the overview can
 * open a chain of them after the pipeline it follows. Their counts are over the view's rows, so usually zero; they have
 * no entry.
 */
export const MAX_LINKED = 6;
export type CrmMap = { ok: true; pipelines: MapPipeline[]; linked: MapPipeline[]; automations_visible: boolean };

export type MapInput = {
  collection: CrmCollection;
  result: CollectionResult;
  /** The view's rows (filter and search applied). */
  rows: CrmRow[];
  definition: { group_by: string; filter: unknown };
  /** The organization's scope templates ({ id, name, definition }). */
  templates: JsonObject[];
  /** Ids of the sales pipelines, used when the rows are in none. */
  salesTemplateIds: string[];
  /** Active inventory entries. */
  entries: AutomationEntry[];
  /** Contact automations' generated rules (id contact_rule_*), for which stage of a field pipeline a rule acts in. */
  contactRules?: JsonObject[];
  pinnedFieldValue?: (conditions: unknown, key: string) => string;
  automationsVisible: boolean;
  /** Ids of every template with the built-in `sales` category (enabled or not): only these get a Lost lane. */
  salesCategoryIds?: string[];
  /** Lost sales plans in the window (crm/lost.ts); without it no pipeline has a Lost lane. */
  losses?: LostRecord[];
  lostWindowDays?: number;
};

function tally(entries: AutomationEntry[]) {
  const by_topic: Record<string, number> = {};
  for (const entry of entries) by_topic[entry.topic] = (by_topic[entry.topic] || 0) + 1;
  return { total: entries.length, by_topic };
}

function stats(rows: CrmRow[], valueKey: string) {
  const days = rows.map(row => row.days_in_stage).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  return {
    count: rows.length,
    value_cents: valueKey ? rows.reduce((sum, row) => sum + (Number(row[valueKey]) || 0), 0) : 0,
    avg_days_in_stage: days.length ? Math.round((days.reduce((a, b) => a + b, 0) / days.length) * 10) / 10 : null
  };
}

/** Collects edges and exits by where they go, so several automations making one move are one arrow with their refs. */
function collector(visible: boolean) {
  const edges = new Map<string, MapEdge & { titles: string[] }>();
  const exits = new Map<string, MapExit & { titles: string[] }>();
  const titleOf = (entry: AutomationEntry, move: AutomationMove) => entry.title || entry.words.summary || move.to.label;
  const label = (titles: string[], fallback: string) => !visible ? (titles.length === 1 ? fallback : `${titles.length} automations`) : titles.length === 1 ? titles[0]! : `${titles.length} automations`;
  return {
    edge(from: string, to: string, entry: AutomationEntry, move: AutomationMove) {
      if (from === to) return;
      const key = `${from}>${to}`;
      const edge = edges.get(key) || { from, to, kind: "automatic" as const, refs: [], label: "", titles: [] };
      if (!edge.refs.includes(entry.ref)) { edge.refs.push(entry.ref); edge.titles.push(titleOf(entry, move)); }
      edges.set(key, edge);
    },
    exit(from: string, to: MapExit["to"], entry: AutomationEntry, move: AutomationMove) {
      const key = `${from}>${to.kind}:${to.id || ""}`;
      const exit = exits.get(key) || { from, to, refs: [], label: "", titles: [] };
      if (!exit.refs.includes(entry.ref)) { exit.refs.push(entry.ref); exit.titles.push(titleOf(entry, move)); }
      exits.set(key, exit);
    },
    done(): { edges: MapEdge[]; exits: MapExit[] } {
      return {
        edges: [...edges.values()].map(({ titles, ...edge }) => ({ ...edge, refs: visible ? edge.refs : [], label: label(titles, "Moves automatically") })),
        exits: [...exits.values()].map(({ titles, ...exit }) => ({ ...exit, refs: visible ? exit.refs : [], label: label(titles, exit.to.label) }))
      };
    }
  };
}

/** Template ids a view's filter names (`scope_template_id` equals or in), so a view of one pipeline shows it with no rows. */
function filteredTemplateIds(filter: unknown): string[] {
  const out: string[] = [];
  const walk = (node: unknown) => {
    const n = object(node);
    if (Array.isArray(n.rules) || Array.isArray(n.conditions)) { if (text(n.match) !== "any") for (const child of [...list(n.rules), ...list(n.conditions)]) walk(child); return; }
    if (text(n.field || n.path) !== "scope_template_id") return;
    if (text(n.operator) === "equals") out.push(text(n.value));
    if (text(n.operator) === "in") out.push(...list(n.value).map(text));
  };
  walk(filter);
  return [...new Set(out.filter(Boolean))];
}

/** The stage nodes of a template, in template order. */
function templateStages(template: JsonObject): JsonObject[] {
  const out: JsonObject[] = [];
  const walk = (nodes: unknown) => { for (const node of list(nodes).map(object)) { if (isStage(node)) out.push(node); else walk(node.children); } };
  walk(object(object(template.definition).work_plan).root_nodes);
  return out;
}

/**
 * Columns as the engine readies stages (work/service.ts recalculateWorkPlan): a stage readies when every node it
 * `depends_on` is completed or skipped, and a stage with no depends_on readies with its phase, alongside the others
 * that have none. So a stage's column is one more than the furthest stage it waits for; stages in one column run at
 * the same time.
 */
export function stageColumns(stages: JsonObject[]) {
  const ids = new Set(stages.map(stage => text(stage.id)));
  const deps = new Map(stages.map(stage => [text(stage.id), list(stage.depends_on).map(text).filter(id => ids.has(id))]));
  const memo = new Map<string, number>();
  const column = (id: string, seen: Set<string>): number => {
    if (memo.has(id)) return memo.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const value = (deps.get(id) || []).reduce((max, dep) => Math.max(max, column(dep, seen) + 1), 0);
    seen.delete(id);
    memo.set(id, value);
    return value;
  };
  return { column: (id: string) => column(id, new Set()), deps };
}

function scopePipeline(template: JsonObject, rows: CrmRow[], entries: AutomationEntry[], input: MapInput): MapPipeline {
  const templateId = text(template.id);
  const stages = templateStages(template);
  const { column, deps } = stageColumns(stages);
  const rowId = (stageId: string) => `${templateId}:${stageId}`;
  const mine = entries.filter(entry => entry.group.id === `pipeline:${templateId}`);
  const out = collector(input.automationsVisible);
  const following = (stageId: string) => stages.filter(stage => (deps.get(text(stage.id)) || []).includes(stageId)).map(stage => text(stage.id));
  for (const entry of mine) for (const move of entry.moves || []) {
    const from = text(move.from_stage_id);
    if (!from || !deps.has(from)) continue;
    const to = move.to;
    if (to.kind === "next_stage") for (const next of following(from)) out.edge(rowId(from), rowId(next), entry, move);
    else if (to.kind === "stage" && (!to.template_id || to.template_id === templateId) && deps.has(text(to.stage_id))) out.edge(rowId(from), rowId(text(to.stage_id)), entry, move);
    else if (to.kind === "stage") out.exit(rowId(from), { kind: "pipeline", ...(to.template_id ? { id: to.template_id } : {}), label: to.label }, entry, move);
    else if (to.kind === "won" || to.kind === "lost" || to.kind === "new_leads") out.exit(rowId(from), { kind: to.kind, label: to.label }, entry, move);
    else if (to.kind === "pipeline") out.exit(rowId(from), { kind: "pipeline", ...(to.template_id ? { id: to.template_id } : {}), label: to.label }, entry, move);
  }
  const { edges, exits } = out.done();
  const order: MapEdge[] = stages.flatMap(stage => (deps.get(text(stage.id)) || []).map(dep => ({ from: rowId(dep), to: rowId(text(stage.id)), kind: "order" as const, refs: [], label: "" })));
  const byStage = new Map<string, CrmRow[]>();
  for (const row of rows) if (text(row.scope_template_id) === templateId) byStage.set(text(row.stage_id), [...(byStage.get(text(row.stage_id)) || []), row]);
  const newLeads = rows.filter(row => !text(row.stage_id) && text(row.state) === "new_lead");
  return {
    id: `pipeline:${templateId}`, kind: "scope", label: text(template.name || object(template.definition).name) || templateId, template_id: templateId,
    stages: stages.map(stage => {
      const id = text(stage.id);
      return {
        id: rowId(id), title: text(stage.title) || id, color: text(stage.color || object(stage.metadata).color), column: column(id),
        ...stats(byStage.get(rowId(id)) || [], "value_cents"),
        automations: tally(mine.filter(entry => entry.group.stage_id === id)),
        depends_on: (deps.get(id) || []).map(rowId)
      };
    }),
    edges: [...order, ...edges], exits,
    entry: { count: newLeads.length, automations: entries.filter(entry => entry.group.kind === "new_leads").length, label: "New leads" },
    ...(input.losses && (input.salesCategoryIds || []).includes(templateId)
      ? { lost: lostLane(templateId, stages.map(stage => text(stage.id)), input.losses, mine, input) } : {})
  };
}

const reasonLabel = (reason: string) => { const words = reason.replace(/[_-]+/g, " ").trim(); return words.charAt(0).toUpperCase() + words.slice(1); };

/** The Lost lane of one sales pipeline: losses by the stage they left (unknown stages last), top reasons, and the
 * pipeline's automations that mark lost. A stage the template no longer has counts as unknown. */
function lostLane(templateId: string, stageIds: string[], losses: LostRecord[], mine: AutomationEntry[], input: MapInput): MapLost {
  const own = losses.filter(loss => loss.template_id === templateId);
  const byStage = new Map<string | null, { count: number; value_cents: number }>();
  for (const loss of own) {
    const key = loss.stage_id && stageIds.includes(loss.stage_id) ? loss.stage_id : null;
    const slot = byStage.get(key) || { count: 0, value_cents: 0 };
    slot.count += 1; slot.value_cents += loss.value_cents || 0;
    byStage.set(key, slot);
  }
  const reasons = new Map<string, number>();
  for (const loss of own) if (loss.reason) reasons.set(loss.reason, (reasons.get(loss.reason) || 0) + 1);
  return {
    window_days: input.lostWindowDays ?? 30,
    total: own.length,
    value_cents: own.reduce((sum, loss) => sum + (loss.value_cents || 0), 0),
    by_stage: [...stageIds, null].filter(id => byStage.has(id)).map(id => ({ stage_id: id === null ? null : `${templateId}:${id}`, ...byStage.get(id)! })),
    reasons: [...reasons].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([reason, count]) => ({ reason, label: reasonLabel(reason), count })),
    refs: input.automationsVisible ? mine.filter(entry => (entry.moves || []).some(move => move.to.kind === "lost")).map(entry => entry.ref) : []
  };
}

function fieldPipeline(input: MapInput, key: string): MapPipeline | null {
  const field = input.result.fields.find(f => f.key === key);
  if (!field || field.type !== "select" || !field.options?.length) return null;
  const fieldKey = key.replace(/^cf\./, "");
  const options = field.options;
  const values = new Set(options.map(o => o.value));
  const out = collector(input.automationsVisible);
  const contactEntries = input.entries.filter(entry => entry.group.kind === "contacts");
  const rules = new Map((input.contactRules || []).map(rule => [text(rule.id), rule]));
  // The stage a contact automation acts in: the value its conditions pin this field to.
  const stageOf = (entry: AutomationEntry) => {
    const rule = rules.get(text(entry.edit.rule_id));
    return rule && input.pinnedFieldValue ? input.pinnedFieldValue(rule.conditions, fieldKey) : "";
  };
  let entering = 0;
  for (const entry of contactEntries) for (const move of entry.moves || []) {
    const from = text(move.from_stage_id) || stageOf(entry);
    if (move.to.kind === "field" && move.to.field_key === fieldKey) {
      const to = text(move.to.value);
      if (!values.has(to)) continue;
      if (!from || !values.has(from)) { entering++; out.edge("", to, entry, move); }
      else out.edge(from, to, entry, move);
    } else if (from && values.has(from) && (move.to.kind === "new_leads" || move.to.kind === "won" || move.to.kind === "lost" || move.to.kind === "pipeline")) {
      out.exit(from, { kind: move.to.kind, ...(move.to.template_id ? { id: move.to.template_id } : {}), label: move.to.label }, entry, move);
    } else if (from && values.has(from) && move.to.kind === "field") {
      out.exit(from, { kind: "field", id: text(move.to.field_key), label: move.to.label }, entry, move);
    }
  }
  const { edges, exits } = out.done();
  const byValue = new Map<string, CrmRow[]>();
  for (const row of input.rows) { const v = text(Array.isArray(row[key]) ? (row[key] as unknown[])[0] : row[key]); byValue.set(v, [...(byValue.get(v) || []), row]); }
  return {
    id: `field:${input.collection}:${key}`, kind: "field", label: field.label, field_key: key,
    stages: options.map((option, index) => ({
      id: option.value, title: option.label, color: text(option.color), column: index,
      ...stats(byValue.get(option.value) || [], input.collection === "contacts" ? "value_won_cents" : "value_cents"),
      avg_days_in_stage: null,
      automations: tally(contactEntries.filter(entry => stageOf(entry) === option.value)),
      depends_on: index ? [options[index - 1]!.value] : []
    })),
    edges: [...options.slice(1).map((option, index) => ({ from: options[index]!.value, to: option.value, kind: "order" as const, refs: [], label: "" })), ...edges],
    exits,
    entry: { count: (byValue.get("") || []).length, automations: entering, label: "Not set" }
  };
}

/** The map for one view's rows. Pure: everything it reads is in `input`. */
export function buildCrmMap(input: MapInput): CrmMap {
  const pipelines: MapPipeline[] = [];
  if (input.collection === "opportunities") {
    const byId = new Map(input.templates.map(template => [text(template.id), template]));
    let ids = filteredTemplateIds(input.definition.filter).filter(id => byId.has(id));
    if (!ids.length) ids = [...new Set(input.rows.map(row => text(row.scope_template_id)).filter(id => byId.has(id)))];
    if (!ids.length) ids = input.salesTemplateIds.filter(id => byId.has(id));
    const order = input.templates.map(template => text(template.id));
    ids.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    for (const id of ids) {
      const template = byId.get(id)!;
      if (templateStages(template).length) pipelines.push(scopePipeline(template, input.rows, input.entries, input));
    }
  } else if (input.collection === "contacts" && input.definition.group_by) {
    const pipeline = fieldPipeline(input, input.definition.group_by);
    if (pipeline) pipelines.push(pipeline);
  }
  const shown = new Set(pipelines.map(p => p.template_id).filter(Boolean));
  const byId = new Map(input.templates.map(template => [text(template.id), template]));
  const linked: MapPipeline[] = [];
  // Breadth first: the shown pipelines' hand-offs, then theirs, until the cap.
  const queue = pipelines.flatMap(p => p.exits);
  for (let i = 0; i < queue.length && linked.length < MAX_LINKED; i++) {
    const exit = queue[i]!;
    const id = exit.to.kind === "pipeline" ? text(exit.to.id) : "";
    const template = byId.get(id);
    if (!id || shown.has(id) || !template || !templateStages(template).length) continue;
    shown.add(id);
    const { entry: _entry, ...pipeline } = scopePipeline(template, input.rows, input.entries, input);
    linked.push(pipeline);
    queue.push(...pipeline.exits);
  }
  return { ok: true, pipelines, linked, automations_visible: input.automationsVisible };
}
