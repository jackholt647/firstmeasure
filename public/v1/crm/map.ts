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
  /** `color` and `icon`: the stage's own, else its pipeline's (`MapPipeline.color`/`icon`). */
  id: string; title: string; color: string; icon: string; column: number;
  /** Stages with the same `parallel_group` wait for the same stages and run side by side (drawn one above the other in
   * their column); the group is the column and those stages. A stage alone in its group is not parallel. */
  parallel_group: string;
  count: number; value_cents: number; avg_days_in_stage: number | null;
  automations: { total: number; by_topic: Record<string, number> };
  /** Every automation acting in this stage, in phase order (enter, during, exit) then title; empty when
   * automations are not visible to the viewer (the counts above still are). */
  automation_list: MapAutomation[];
  depends_on: string[];
  /** Only on the pipeline's won stage (`won_stage_id`): its leads won in the last 30 days, counted as the overview's
   * Summary counts "Won in 30 days" (the view's rows with `won_at` in the window), in this pipeline. */
  won?: { count_30d: number; value_cents: number };
};
export type MapPhase = "enter" | "during" | "exit";
export type MapAutomation = {
  ref: string; title: string; when: string; then: string[]; phase: MapPhase;
  trigger: { kind: string; event: string; label: string }; topic: string; enabled: boolean; edit: Record<string, string>;
  /** `movement_rule` for a movement rule (work/movement-rules.ts), else where the automation is declared. */
  source: string;
  /** An automation that sends the lead into a flow (a call list's call script): that flow's outcomes, each with what it
   * does. They act from this automation's stage, so their moves are arrows from it. */
  outcomes?: MapAutomation[];
};
/**
 * A lead source as an entry board before the first stage: its open leads in the view and where its leads go. `kind`
 * says where the board comes from: a catalog source (`id` is its id), a source the catalog does not know, named from
 * the leads' own data (`raw`, `id` is `raw:<lead_source.kind>`), leads with no source data (`none`), or the boards past
 * the cap folded together (`other`). The boards' counts always add up to the pipeline's open leads.
 */
export type MapSource = {
  id: string; kind: "catalog" | "raw" | "none" | "other"; label: string; channel: string; count: number;
  to: { kind: "stage" | "pipeline" | "new_leads"; id?: string };
  /** Whether a routing rule sends this source's leads (`to`), rather than routing's default. */
  routed: boolean;
  /** A catalog or raw source's routing, read and written as one automation (crm/source-routing.ts): `GET|PUT
   * /v1/crm/organizations/:orgId/sources/:source_id/routing` (`source_id` is the board's id, `raw:<kind>` for a raw
   * source; encode it in the path); `rule_id` is the rule that decides its leads now ("" = the default). */
  routing_ref?: { source_id: string; rule_id: string };
  /** The `other` board only: the boards folded into it, each with its own routing ref. */
  members?: { id: string; kind: "catalog" | "raw" | "none"; label: string; count: number; routing_ref?: { source_id: string; rule_id: string } }[];
  refs: string[]; automation_list: MapAutomation[];
};
/** An end of the pipeline. Counts for won, lost and cancelled are the last `window_days`, like the Lost lane. */
export type MapOutcome = {
  id: string; kind: "won" | "lost" | "cancelled" | "pipeline" | "field"; label: string; count: number; value_cents: number;
  /** Every stage something moves a lead here from: an automation, a call script's outcome or a movement rule. */
  from: string[];
  /** The stages in `from` an automation or a call script's outcome moves here from; the rest are a movement rule's. */
  auto_from: string[];
  /** What makes each arrow into this board, by the stage it comes from: the refs a click on that arrow shows. */
  from_refs: Record<string, string[]>;
  refs: string[]; automation_list: MapAutomation[];
  pipeline_id?: string; field_key?: string; window_days?: number;
  /** A hand-off's are its pipeline's; won, lost and cancelled carry a fixed meaning ("won", "lost", "cancelled"),
   * which the overview draws in its own colours. */
  color: string; icon: string;
  /** A hand-off (`kind: "pipeline"`) only: where that pipeline's own ends land on this map (one level), e.g. an
   * insurance claim's Approved to this map's Roofing hand-off and its Denied to this map's Lost. Ends that land on
   * nothing shown here are left out. */
  exits?: OutcomeExit[];
  /** A hand-off only: the pipeline just finishes (no hand-offs, no won or lost of its own), e.g. Repair. */
  closes?: boolean;
};
export type OutcomeExit = { to: { kind: "outcome" | "stage"; id: string }; via: "handoff" | "lost" | "won"; label: string; count_30d?: number };
/**
 * An arrow between two stages, drawn only because something moves a lead along it (there are no arrows from the stage
 * order alone): `automatic` when an automation, a trigger or a call script's outcome does, `rule` when only a movement
 * rule allows it, `step` when the stage is finished by people doing its work (`steps`, its to-dos with nothing that
 * finishes them by itself). `refs` are the inventory entries behind it, for a click on the arrow.
 */
export type MapEdge = { from: string; to: string; kind: "automatic" | "rule" | "step"; refs: string[]; label: string; steps?: MapStep[] };
export type MapStep = { node_id: string; title: string };
export type MapExit = { from: string; to: { kind: "won" | "lost" | "cancelled" | "pipeline" | "new_leads" | "field"; id?: string; label: string }; refs: string[]; label: string; kind: "automatic" | "rule" };
export type MapPipeline = {
  /** `color` and `icon`: the scope template's own (set in the scope editor; library scopes bring theirs), else a
   * colour from MAP_PALETTE keyed by template id and a generic icon. Field pipelines take the field's. */
  id: string; kind: "scope" | "field"; label: string; template_id?: string; field_key?: string; color: string; icon: string;
  /** Whether the viewer may edit its stages from the map (the scope editor's permission); field pipelines never. */
  editable: boolean;
  /** The scope template's version: send it as `expected_revision` with a stage edit. */
  revision?: number;
  /** The same, by the name the version history uses. */
  version?: number;
  /** Open leads (or projects) running this pipeline, every one, not only the view's: "apply to the N leads?". Editors only. */
  open_count?: number;
  stages: MapStage[]; edges: MapEdge[]; exits: MapExit[];
  entry?: { count: number; automations: number; label: string };
  /** Lead sources before the first stage (scope pipelines; at most MAX_SOURCES, the most leads first). */
  sources: MapSource[];
  /** The stage that marks the sale won (an automation in it moves to won), e.g. Signed; absent when none does. It is
   * the pipeline's won end, so `outcomes` then has no separate `won`. */
  won_stage_id?: string;
  /** How the won stage was found: an automation in it marks won, or (a sales pipeline won only by hand) it is the
   * first stage that hands the lead to another pipeline. */
  won_stage_by?: "marks_won" | "hands_off";
  /** The pipeline's ends: won (only without a won stage), lost, cancelled (with a cancellation window), and pipelines or fields it hands off to. */
  outcomes: MapOutcome[];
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
/** Source boards per pipeline: the sources with the most open leads (routed ones with none after them). */
export const MAX_SOURCES = 8;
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
  /** Now, for "won in the last 30 days" (tests pass a fixed time). */
  now?: number;
  /** The source catalog (crm/sources.ts, with path labels). */
  sources?: { id: string; label: string; path_label?: string; channel: string; active: boolean }[];
  /** Intake routing for a lead from a source: the matching rule, else the default (scopes/router.ts). */
  intake?: {
    rule(context: JsonObject): { id: string; entry: string; template_id: string; stage_id?: string } | null;
    fallback: { entry: string; template_id?: string };
  };
  /** Whether the viewer may edit scope pipelines' stages. */
  editable?: boolean;
  /** Open plans per template (work/storage.ts countOpenPlansByTemplate), when the viewer may edit. */
  openCounts?: Map<string, number>;
  /** The reason a sale cancelled in its window is lost with (crm/rescission.ts). */
  cancelledReason?: string;
};

/**
 * Fallback colours for a scope template that has none of its own (a template's colour and icon are data: set in the
 * scope editor, and library scopes bring theirs). None is near Lost's red or the won green, and they are far apart so
 * two hand-offs side by side never share one (`distinctLooks`).
 */
export const MAP_PALETTE = ["#2563eb", "#7c3aed", "#0891b2", "#c026d3", "#ea580c", "#4f46e5", "#ca8a04", "#db2777", "#0284c7", "#9333ea"];
export const MAP_DEFAULT_ICON = "fa-diagram-project";
const hashOf = (value: string) => { let hash = 0; for (const char of value) hash = (hash * 31 + char.charCodeAt(0)) >>> 0; return hash; };
type Look = { color: string; icon: string; own_color: boolean };
/** A template's colour and icon: its own (on the template, or its definition), else the fallbacks. */
export function templateLook(template: JsonObject | undefined, id: string): Look {
  const definition = object(template?.definition);
  const color = text(template?.color || definition.color || object(definition.metadata).color);
  const icon = text(template?.icon || definition.icon || object(definition.metadata).icon);
  return { color: color || MAP_PALETTE[hashOf(id) % MAP_PALETTE.length]!, icon: icon || MAP_DEFAULT_ICON, own_color: !!color };
}
/** Hand-offs side by side: a fallback colour a sibling already has moves on to the next free one in the palette. */
function distinctLooks(outcomes: MapOutcome[], looks: Map<string, Look>) {
  const used = new Set(outcomes.filter(outcome => outcome.kind === "pipeline" && looks.get(text(outcome.pipeline_id))?.own_color).map(outcome => outcome.color));
  for (const outcome of outcomes) {
    if (outcome.kind !== "pipeline" || looks.get(text(outcome.pipeline_id))?.own_color) continue;
    let index = Math.max(0, MAP_PALETTE.indexOf(outcome.color));
    for (let tries = 0; used.has(outcome.color) && tries < MAP_PALETTE.length; tries++) outcome.color = MAP_PALETTE[++index % MAP_PALETTE.length]!;
    used.add(outcome.color);
  }
}

const PHASES: MapPhase[] = ["enter", "during", "exit"];
/** Automations whose effect, when the inventory derives a move from them, is that move: the map draws it. */
const MOVE_AUTOMATIONS = new Set(["sales.markWon.v1", "sales.markLost.v1", "scopes.activateTemplate.v1", "scopes.activateFromProposal.v1",
  "work.finishItem.v1", "contacts.startLead.v1", "contacts.setField.v1"]);
/**
 * An entry as a row of a list, or null when it is only an arrow the map draws (Jack, 2026-12-14: starting a scope,
 * moving to a stage, marking won or lost is the arrow, not an automation). An entry with moves whose every action is
 * a move (or that has no actions, a trigger finishing work) is left out; its ref stays on the edge, exit or outcome.
 * One that also does something else stays, its `then` without the move lines when they line up one to one with its
 * actions (a binding, a timer); a sequence keeps its steps as they are.
 */
export function listedEntry(entry: AutomationEntry): AutomationEntry | null {
  // A movement rule is what explains its arrows: it is listed on the board it leads to.
  if (entry.source === "movement_rule") return entry;
  if (!(entry.moves || []).length) return entry;
  const others = entry.actions.filter(action => !MOVE_AUTOMATIONS.has(action.automation));
  if (!others.length) return null;
  if (entry.actions.length !== entry.words.then.length) return entry;
  const then = entry.words.then.filter((_line, index) => !MOVE_AUTOMATIONS.has(entry.actions[index]!.automation));
  return { ...entry, words: { ...entry.words, then } };
}
const listed = (entries: AutomationEntry[]) => entries.map(listedEntry).filter((entry): entry is AutomationEntry => !!entry);
const STAGE_ENTER = new Set(["work.node.ready", "work.node.started"]);
const STAGE_EXIT = new Set(["work.node.completed", "work.node.skipped"]);
/**
 * When an automation acts in its stage. A hook on the stage itself is "enter" when the stage readies or starts (so
 * what happens on entering Signed, even marking won, is "enter") and "exit" when it completes or is skipped; a
 * sequence starts with its work item, so "enter". Anything else that moves the lead (another stage, won, lost, a
 * pipeline) is "exit"; the rest (events, timers, replies, hooks on work inside the stage) is "during".
 */
export function automationPhase(entry: AutomationEntry, stageId: string): MapPhase {
  const own = text(entry.edit.node_id) === stageId;
  if (entry.trigger.kind === "sequence" || entry.source === "movement_rule") return "enter";
  if (entry.trigger.kind === "hook" && own && STAGE_ENTER.has(entry.trigger.event)) return "enter";
  if (entry.trigger.kind === "hook" && own && STAGE_EXIT.has(entry.trigger.event)) return "exit";
  if ((entry.moves || []).length) return "exit";
  return "during";
}
function automationItem(entry: AutomationEntry, phase: MapPhase, outcomesOf?: (entry: AutomationEntry) => AutomationEntry[]): MapAutomation {
  const outcomes = outcomesOf ? outcomesOf(entry) : [];
  return {
    ref: entry.ref, title: entry.title, when: entry.words.when, then: entry.words.then, phase,
    trigger: { kind: entry.trigger.kind, event: entry.trigger.event, label: entry.trigger.label },
    topic: entry.topic, enabled: entry.enabled, edit: { ...entry.edit }, source: entry.source,
    // An outcome keeps every line, its move too: inside its call it says where the lead goes.
    ...(outcomes.length ? { outcomes: outcomes.map(outcome => automationItem(outcome, "exit")).sort((a, b) => (a.title || a.when).localeCompare(b.title || b.when)) } : {})
  };
}
/** The list in phase order, then by title (its "when" when it has none). */
function automationList(entries: AutomationEntry[], phaseOf: (entry: AutomationEntry) => MapPhase, visible: boolean, outcomesOf?: (entry: AutomationEntry) => AutomationEntry[]): MapAutomation[] {
  if (!visible) return [];
  const named = (item: MapAutomation) => item.title || item.when;
  return entries.map(entry => automationItem(entry, phaseOf(entry), outcomesOf))
    .sort((a, b) => PHASES.indexOf(a.phase) - PHASES.indexOf(b.phase) || named(a).localeCompare(named(b)) || a.ref.localeCompare(b.ref));
}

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

/**
 * Collects edges and exits by where they go, so several automations making one move are one arrow with their refs.
 * An arrow only a movement rule makes is a `rule` arrow; anything that moves the lead makes it `automatic`.
 */
function collector(visible: boolean) {
  const edges = new Map<string, MapEdge & { titles: string[] }>();
  const exits = new Map<string, MapExit & { titles: string[] }>();
  const titleOf = (entry: AutomationEntry, move: AutomationMove) => entry.title || entry.words.summary || move.to.label;
  const label = (titles: string[], fallback: string) => !visible ? (titles.length === 1 ? fallback : `${titles.length} automations`) : titles.length === 1 ? titles[0]! : `${titles.length} automations`;
  const kindOf = (entry: AutomationEntry) => entry.source === "movement_rule" ? "rule" as const : "automatic" as const;
  return {
    edge(from: string, to: string, entry: AutomationEntry, move: AutomationMove) {
      if (from === to) return;
      const key = `${from}>${to}`;
      const edge = edges.get(key) || { from, to, kind: kindOf(entry), refs: [], label: "", titles: [] };
      if (kindOf(entry) === "automatic") edge.kind = "automatic";
      if (!edge.refs.includes(entry.ref)) { edge.refs.push(entry.ref); edge.titles.push(titleOf(entry, move)); }
      edges.set(key, edge);
    },
    /** Finishing the stage's own work, with nothing that finishes it by itself: the people doing its to-dos. */
    steps(from: string, to: string, steps: MapStep[]) {
      if (from === to || !steps.length) return;
      const key = `${from}>${to}`;
      const edge = edges.get(key) || { from, to, kind: "step" as const, refs: [], label: "", titles: [] };
      edge.steps = [...(edge.steps || []), ...steps.filter(step => !(edge.steps || []).some(item => item.node_id === step.node_id))];
      edges.set(key, edge);
    },
    exit(from: string, to: MapExit["to"], entry: AutomationEntry, move: AutomationMove) {
      const key = `${from}>${to.kind}:${to.id || ""}`;
      const exit = exits.get(key) || { from, to, refs: [], label: "", titles: [], kind: kindOf(entry) };
      if (kindOf(entry) === "automatic") exit.kind = "automatic";
      if (!exit.refs.includes(entry.ref)) { exit.refs.push(entry.ref); exit.titles.push(titleOf(entry, move)); }
      exits.set(key, exit);
    },
    done(): { edges: MapEdge[]; exits: MapExit[] } {
      const stepLabel = (steps: MapStep[]) => steps.length === 1 ? `When “${steps[0]!.title}” is done` : `When its ${steps.length} to-dos are done`;
      return {
        edges: [...edges.values()].map(({ titles, ...edge }) => ({ ...edge, refs: visible ? edge.refs : [],
          label: titles.length ? label(titles, "Moves automatically") : stepLabel(edge.steps || []) })),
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

/** A flow's outcomes by the automations that send a lead into it (`plays`, from the list it adds to). */
function flowOutcomes(entries: AutomationEntry[]) {
  const byFlow = new Map<string, AutomationEntry[]>();
  for (const entry of entries) if (entry.source === "flow_effect" && text(entry.edit.flow_id)) byFlow.set(text(entry.edit.flow_id), [...(byFlow.get(text(entry.edit.flow_id)) || []), entry]);
  return (entry: AutomationEntry) => [...new Set((entry.plays || []).flatMap(play => byFlow.get(play.flow_id) || []))];
}

const FINISHING = new Set(["completed", "skipped"]);
/**
 * Whether a stage can finish, and how (work/service.ts: a node finishes when its counted children do, by its
 * completion mode; background children never count). By itself when triggers on its work finish it (`nodes`, the
 * items they finish); else, with people doing its to-dos (`steps`, actionable items nothing finishes by itself).
 * Null when neither can: nothing moves a lead out of it but a person moving the lead.
 */
export function stageFinish(stage: JsonObject): { nodes: Set<string>; steps: MapStep[] } | null {
  const counted = (node: JsonObject) => list(node.children).map(object).filter(child => object(child.metadata).background !== true);
  const finishes = (node: JsonObject) => list(node.external_triggers).map(object).some(trigger => trigger.enabled !== false && FINISHING.has(text(trigger.transition || "completed")));
  const attempt = (people: boolean) => {
    const nodes = new Set<string>(), steps: MapStep[] = [];
    const can = (node: JsonObject): boolean => {
      if (finishes(node)) { nodes.add(text(node.id)); return true; }
      const kids = counted(node);
      if (kids.length) {
        const mode = text(node.completion_mode) || "all_children";
        if (mode === "any_child") return kids.some(can);
        if (mode !== "all_children") return false;
        return kids.map(can).every(Boolean);
      }
      if (people && node.actionable === true) { steps.push({ node_id: text(node.id), title: text(node.title) || text(node.id) }); return true; }
      return false;
    };
    return can(stage) ? { nodes, steps } : null;
  };
  return attempt(false) || attempt(true);
}

function scopePipeline(template: JsonObject, rows: CrmRow[], entries: AutomationEntry[], input: MapInput): MapPipeline {
  const templateId = text(template.id);
  const stages = templateStages(template);
  const { column, deps } = stageColumns(stages);
  const rowId = (stageId: string) => `${templateId}:${stageId}`;
  const mine = entries.filter(entry => entry.group.id === `pipeline:${templateId}`);
  const outcomesOf = flowOutcomes(entries);
  const out = collector(input.automationsVisible);
  const following = (stageId: string) => stages.filter(stage => (deps.get(text(stage.id)) || []).includes(stageId)).map(stage => text(stage.id));
  const route = (entry: AutomationEntry, move: AutomationMove, from: string) => {
    if (!from || !deps.has(from)) return;
    const to = move.to;
    if (to.kind === "next_stage") for (const next of following(from)) out.edge(rowId(from), rowId(next), entry, move);
    else if (to.kind === "stage" && (!to.template_id || to.template_id === templateId) && deps.has(text(to.stage_id))) out.edge(rowId(from), rowId(text(to.stage_id)), entry, move);
    else if (to.kind === "stage") out.exit(rowId(from), { kind: "pipeline", ...(to.template_id ? { id: to.template_id } : {}), label: to.label }, entry, move);
    else if (to.kind === "won" || to.kind === "lost" || to.kind === "cancelled" || to.kind === "new_leads") out.exit(rowId(from), { kind: to.kind, label: to.label }, entry, move);
    else if (to.kind === "pipeline") out.exit(rowId(from), { kind: "pipeline", ...(to.template_id ? { id: to.template_id } : {}), label: to.label }, entry, move);
  };
  for (const entry of mine) {
    for (const move of entry.moves || []) route(entry, move, text(move.from_stage_id));
    // A call script's outcomes act from the stage of the automation that puts the lead on its list.
    const stage = text(entry.group.stage_id);
    if (stage) for (const outcome of outcomesOf(entry)) for (const move of outcome.moves || []) route(outcome, move, stage);
  }
  // What finishes a stage moves the lead on to the stages after it: the triggers on its work, else the people doing
  // its to-dos. A stage nothing finishes draws no arrow on (a movement rule can draw one).
  for (const stage of stages) {
    const id = text(stage.id), next = following(id);
    if (!next.length) continue;
    const finish = stageFinish(stage);
    if (!finish) continue;
    // When one trigger finishes the stage by itself the inventory already made it a move; only otherwise do the triggers
    // that finish it together (each one part of it) stand for its arrow.
    const alone = mine.some(entry => (entry.moves || []).some(move => move.from_stage_id === id && move.to.kind === "next_stage"));
    const triggers = alone ? [] : mine.filter(entry => entry.marks && finish.nodes.has(entry.marks.node_id) && FINISHING.has(entry.marks.transition));
    for (const to of next) {
      for (const entry of triggers) out.edge(rowId(id), rowId(to), entry, { from_stage_id: id, to: { kind: "next_stage", label: "" } });
      out.steps(rowId(id), rowId(to), finish.steps);
    }
  }
  const { edges, exits } = out.done();
  const byStage = new Map<string, CrmRow[]>();
  for (const row of rows) if (text(row.scope_template_id) === templateId) byStage.set(text(row.stage_id), [...(byStage.get(text(row.stage_id)) || []), row]);
  // Opportunities say `state`, projects `phase`.
  const newLeads = rows.filter(row => !text(row.stage_id) && (text(row.state) === "new_lead" || text(row.phase) === "new_lead"));
  const look = templateLook(template, templateId);
  const wonPick = wonStageOf(stages, mine, (input.salesCategoryIds || []).includes(templateId), column);
  const wonStage = wonPick?.id || "";
  const won = wonIn30Days(rows, templateId, input);
  return {
    id: `pipeline:${templateId}`, kind: "scope", label: text(template.name || object(template.definition).name) || templateId, template_id: templateId,
    color: look.color, icon: look.icon, editable: !!input.editable, revision: Number(template.version || 0), version: Number(template.version || 0),
    ...(input.openCounts ? { open_count: input.openCounts.get(templateId) || 0 } : {}),
    stages: stages.map(stage => {
      const id = text(stage.id);
      return {
        id: rowId(id), title: text(stage.title) || id, color: text(stage.color || object(stage.metadata).color) || look.color,
        icon: text(stage.icon || object(stage.metadata).icon) || look.icon, column: column(id),
        parallel_group: `${templateId}:${column(id)}:${[...(deps.get(id) || [])].sort().join(",")}`,
        ...stats(byStage.get(rowId(id)) || [], "value_cents"),
        // Counted as listed: an entry that is only an arrow is neither a row nor in the ⚡ count.
        automations: tally(listed(mine.filter(entry => entry.group.stage_id === id))),
        automation_list: automationList(listed(mine.filter(entry => entry.group.stage_id === id)), entry => automationPhase(entry, id), input.automationsVisible, outcomesOf),
        depends_on: (deps.get(id) || []).map(rowId),
        ...(id === wonStage ? { won } : {})
      };
    }),
    ...(wonPick ? { won_stage_id: rowId(wonPick.id), won_stage_by: wonPick.by } : {}),
    edges, exits,
    entry: { count: newLeads.length, automations: entries.filter(entry => entry.group.kind === "new_leads").length, label: "New leads" },
    sources: sourceBoards(templateId, stages, column, rows, entries, input),
    outcomes: scopeOutcomes(template, wonStage, won, mine, exits, rows, input),
    ...(input.losses && input.collection === "opportunities" && (input.salesCategoryIds || []).includes(templateId)
      ? { lost: lostLane(templateId, stages.map(stage => text(stage.id)), input.losses, mine, input) } : {})
  };
}

const OPEN_STATES = new Set(["new_lead", "open"]);

const humanize = (value: string) => { const words = value.replace(/[_-]+/g, " ").trim(); return words.charAt(0).toUpperCase() + words.slice(1); };

/**
 * The source boards before a scope pipeline's first stage, counting the view's open leads (`new_lead` or `open`) that
 * are in this pipeline or still new leads, so the boards add up to them. A lead counts on its catalog source (the one
 * `receiveLead` stamped, matched by the catalog's rules: the one condition contract). A lead with no catalog source
 * counts on a board named from its own data (`lead_source.kind`, labelled by its `lead_source.label`), and one with no
 * source data on "No source". Where a board's leads go is intake routing run on a lead carrying that source
 * (scopes/router.ts): the first rule that matches, else routing's default. A catalog source with no open leads shows
 * only when a rule sends it into this pipeline. Past MAX_SOURCES the smallest boards fold into "Other".
 */
function sourceBoards(templateId: string, stages: JsonObject[], column: (id: string) => number, rows: CrmRow[], entries: AutomationEntry[], input: MapInput): MapSource[] {
  if (!input.intake || !stages.length) return [];
  const intake = input.intake;
  const first = stages.find(stage => column(text(stage.id)) === 0) || stages[0]!;
  // A rule may name the stage a lead enters at (scopes/router.ts enterAtStage): its arrow lands there, a middle stage.
  const target = (entry: string, to: string | undefined, stage = ""): MapSource["to"] => entry === "unscoped" || !text(to) ? { kind: "new_leads" }
    : text(to) === templateId ? { kind: "stage", id: `${templateId}:${stages.some(item => text(item.id) === stage) ? stage : text(first.id)}` } : { kind: "pipeline", id: text(to) };
  const fallback = target(intake.fallback.entry, intake.fallback.template_id);
  const routing = entries.filter(entry => entry.source === "intake_routing" && (text(entry.edit.branch_id) || "default") === "default");
  const catalog = new Map((input.sources || []).map(source => [source.id, source]));
  // Every open lead in one bucket: its catalog source, its own kind, or none.
  type Bucket = { kind: MapSource["kind"]; key: string; count: number; labels: Map<string, number>; context: JsonObject };
  const buckets = new Map<string, Bucket>();
  const bucket = (id: string, make: () => Omit<Bucket, "count" | "labels">) => { const found = buckets.get(id) || { ...make(), count: 0, labels: new Map() }; buckets.set(id, found); return found; };
  for (const source of catalog.values()) if (source.active) bucket(source.id, () => ({ kind: "catalog", key: source.id,
    context: { source: source.id, lead_source: { source_id: source.id, source_path: source.path_label || source.label, source_channel: source.channel } } }));
  for (const row of rows) {
    if (!OPEN_STATES.has(text(row.state)) || (text(row.state) !== "new_lead" && text(row.scope_template_id) !== templateId)) continue;
    const sourceId = text(row.source_id), kind = text(row.source_kind) || text(row.source_provider);
    const found = catalog.has(sourceId)
      ? bucket(sourceId, () => { const source = catalog.get(sourceId)!; return { kind: "catalog", key: sourceId, context: { source: sourceId, lead_source: { source_id: sourceId, source_path: source.path_label || source.label, source_channel: source.channel } } }; })
      : kind ? bucket(`raw:${kind}`, () => ({ kind: "raw", key: kind, context: { source: kind, lead_source: { kind, provider: text(row.source_provider), label: text(row.source_label) } } }))
      : bucket("none", () => ({ kind: "none", key: "", context: {} }));
    found.count++;
    const label = text(row.source_label);
    if (label && found.kind === "raw") found.labels.set(label, (found.labels.get(label) || 0) + 1);
  }
  const boards: MapSource[] = [];
  for (const [id, found] of buckets) {
    const rule = found.kind === "none" ? null : intake.rule(found.context);
    const to = rule ? target(rule.entry, rule.template_id, text(rule.stage_id)) : fallback;
    if (!found.count && !(rule && to.kind === "stage")) continue;
    const deciding = routing.filter(entry => rule ? text(entry.edit.rule_id) === rule.id : !text(entry.edit.rule_id));
    const source = catalog.get(id);
    const label = found.kind === "catalog" ? (source!.path_label || source!.label)
      : found.kind === "none" ? "No source"
      : [...found.labels].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || humanize(found.key);
    boards.push({
      id, kind: found.kind, label, channel: source?.channel || "", count: found.count, to, routed: !!rule,
      ...(found.kind === "catalog" || found.kind === "raw" ? { routing_ref: { source_id: id, rule_id: rule?.id || "" } } : {}),
      refs: input.automationsVisible ? deciding.map(entry => entry.ref) : [],
      // The routing entry is the arrow from the board (it only starts a pipeline or leaves a new lead): refs only.
      automation_list: []
    });
  }
  // Most leads first; "No source" after the named boards with leads.
  boards.sort((a, b) => b.count - a.count || Number(a.kind === "none") - Number(b.kind === "none") || a.label.localeCompare(b.label));
  if (boards.length <= MAX_SOURCES) return boards;
  const kept = boards.slice(0, MAX_SOURCES - 1), folded = boards.slice(MAX_SOURCES - 1);
  return [...kept, { id: "other", kind: "other", label: "Other", channel: "", count: folded.reduce((sum, board) => sum + board.count, 0),
    to: fallback, routed: false, refs: [], automation_list: [],
    members: folded.map((board) => ({ id: board.id, kind: board.kind as "catalog" | "raw" | "none", label: board.label, count: board.count, ...(board.routing_ref ? { routing_ref: board.routing_ref } : {}) })) }];
}

/** A hand-off takes its pipeline's colour and icon; won, lost and cancelled name their meaning, drawn by the overview. */
function outcomeLook(kind: MapOutcome["kind"], id: string, input: MapInput): { color: string; icon: string } {
  if (kind === "pipeline") { const look = templateLook(input.templates.find(item => text(item.id) === id), id || "pipeline"); return { color: look.color, icon: look.icon }; }
  if (kind === "won" || kind === "lost" || kind === "cancelled") return { color: kind, icon: kind };
  return { color: "", icon: "" };
}
const pipelineName = (input: MapInput, id: string) => { const template = input.templates.find(item => text(item.id) === id); return template ? text(template.name || object(template.definition).name) : ""; };

/** Outcomes from a pipeline's exits (won, lost, cancelled, pipelines, fields; a move back to new leads is not an end). */
function exitOutcomes(exits: MapExit[], entries: AutomationEntry[], input: MapInput, measure: (kind: MapOutcome["kind"], id: string) => { count: number; value_cents: number }, pipelineId = ""): MapOutcome[] {
  const byKey = new Map<string, MapOutcome>();
  const labels: Record<string, string> = { won: "Won", lost: "Lost", cancelled: "Cancelled" };
  for (const exit of exits) {
    const kind = exit.to.kind;
    if (kind === "new_leads") continue;
    const id = text(exit.to.id);
    const key = `${kind}:${id}`;
    const outcome = byKey.get(key) || {
      id: `${pipelineId ? `${pipelineId}>` : ""}${kind}${id ? `:${id}` : ""}`, kind, label: labels[kind] || (kind === "pipeline" && id ? pipelineName(input, id) || exit.to.label : exit.to.label),
      ...measure(kind, id), from: [], auto_from: [], from_refs: {}, refs: [], automation_list: [],
      ...(kind === "pipeline" && id ? { pipeline_id: id } : {}), ...(kind === "field" && id ? { field_key: id } : {}),
      ...outcomeLook(kind, id, input)
    };
    if (!outcome.from.includes(exit.from)) outcome.from.push(exit.from);
    if (exit.kind === "automatic" && !outcome.auto_from.includes(exit.from)) outcome.auto_from.push(exit.from);
    outcome.from_refs[exit.from] = [...new Set([...(outcome.from_refs[exit.from] || []), ...exit.refs])];
    for (const ref of exit.refs) if (!outcome.refs.includes(ref)) outcome.refs.push(ref);
    byKey.set(key, outcome);
  }
  for (const outcome of byKey.values()) {
    const refs = new Set(outcome.refs);
    // A hand-off's list is empty: what happens when a lead enters that pipeline is on its first stage's "enter" rows.
    // A call script's outcome is listed under the automation that plays it, not here.
    outcome.automation_list = outcome.kind === "pipeline" ? [] : automationList(listed(entries.filter(entry => refs.has(entry.ref) && entry.source !== "flow_effect")),
      entry => entry.source === "movement_rule" ? "enter" : "exit", input.automationsVisible);
  }
  return [...byKey.values()];
}

/**
 * The stage that is the sale won: the first, in template order, with an automation in it that moves to won
 * (`marks_won`). A sales pipeline whose sale is marked won only by hand has none; there it is the first stage that
 * hands the lead to another pipeline (`hands_off`: the sold job starts production), since that is where a sale ends.
 */
function wonStageOf(stages: JsonObject[], mine: AutomationEntry[], sales: boolean, column: (id: string) => number = () => 0): { id: string; by: "marks_won" | "hands_off" } | null {
  const from = (kinds: string[]) => new Set(mine.flatMap(entry => (entry.moves || []).filter(move => kinds.includes(move.to.kind)).map(move => text(move.from_stage_id) || text(entry.group.stage_id))));
  // The latest such stage in the order stages run: an earlier one that hands off is an exit part-way (an insurance
  // claim or a repair chosen at the appointment), not where the pipeline is won. Ties keep template order.
  const latest = (ids: Set<string>) => text(stages.map((stage, index) => ({ id: text(stage.id), index })).filter(stage => ids.has(stage.id))
    .sort((a, b) => column(b.id) - column(a.id) || a.index - b.index)[0]?.id);
  const marked = latest(from(["won"]));
  if (marked) return { id: marked, by: "marks_won" };
  if (!sales) return null;
  const handing = latest(from(["pipeline"]));
  return handing ? { id: handing, by: "hands_off" } : null;
}

/** The pipeline's leads won in the last 30 days: the view's rows with `won_at` in the window, as Summary counts them. */
function wonIn30Days(rows: CrmRow[], templateId: string, input: MapInput) {
  const since = (input.now ?? Date.now()) - 30 * 86_400_000;
  const won = rows.filter(row => text(row.scope_template_id) === templateId && Date.parse(text(row.won_at)) >= since);
  return { count_30d: won.length, value_cents: won.reduce((total, row) => total + (Number(row.value_cents) || 0), 0) };
}

/**
 * A scope pipeline's ends: only what something moves a lead to (an automation, a call script's outcome or a movement
 * rule; nothing is assumed of a sales pipeline). The won stage is the won end, so a Won outcome stands in only when
 * no stage marks won. Won counts as Summary does; lost and cancelled count the window's losses (crm/lost.ts) of the
 * leads the viewer may see: a loss is cancelled when it left a stage something moves to Cancelled from, or carries
 * the cancellation reason, and Lost counts the rest. A pipeline hand-off counts the view's rows in that pipeline.
 */
function scopeOutcomes(template: JsonObject, wonStage: string, won: { count_30d: number; value_cents: number },
  mine: AutomationEntry[], exits: MapExit[], rows: CrmRow[], input: MapInput): MapOutcome[] {
  const templateId = text(template.id), pipelineId = `pipeline:${templateId}`;
  const cancelFrom = new Set(exits.filter(exit => exit.to.kind === "cancelled").map(exit => exit.from));
  const losses = (input.losses || []).filter(loss => loss.template_id === templateId);
  const isCancelled = (loss: LostRecord) => cancelFrom.size > 0 && ((!!loss.stage_id && cancelFrom.has(`${templateId}:${loss.stage_id}`)) || (!!input.cancelledReason && loss.reason === input.cancelledReason));
  const sum = (items: { value_cents: number }[]) => ({ count: items.length, value_cents: items.reduce((total, item) => total + (item.value_cents || 0), 0) });
  const measure = (kind: MapOutcome["kind"], id: string) => kind === "won" ? { count: won.count_30d, value_cents: won.value_cents }
    : kind === "lost" ? sum(losses.filter(loss => !isCancelled(loss)))
    : kind === "cancelled" ? sum(losses.filter(isCancelled))
    : kind === "pipeline" ? sum(rows.filter(row => text(row.scope_template_id) === id).map(row => ({ value_cents: Number(row.value_cents) || 0 })))
    : { count: 0, value_cents: 0 };
  // With a won stage the stage is the won end: no separate Won outcome.
  // A projects view shows where work is, not how sales end: a pipeline's last stage is just its end, so there are no
  // won, lost or cancelled outcomes (no losses are read for it); hand-offs stay. A sales pipeline keeps its won stage.
  const leads = input.collection === "opportunities";
  const outcomes = exitOutcomes(exits, mine, input, measure, pipelineId).filter(item => !(wonStage && item.kind === "won") && (leads || item.kind === "pipeline" || item.kind === "field"));
  for (const outcome of outcomes) if (outcome.kind === "won" || outcome.kind === "lost" || outcome.kind === "cancelled") outcome.window_days = input.lostWindowDays ?? 30;
  const rank: Record<MapOutcome["kind"], number> = { won: 0, cancelled: 1, lost: 2, pipeline: 3, field: 4 };
  const sorted = outcomes.sort((a, b) => rank[a.kind] - rank[b.kind]);
  distinctLooks(sorted, new Map(sorted.filter(item => item.kind === "pipeline").map(item => [text(item.pipeline_id), templateLook(input.templates.find(t => text(t.id) === text(item.pipeline_id)), text(item.pipeline_id))])));
  return sorted;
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
    id: `field:${input.collection}:${key}`, kind: "field", label: field.label, field_key: key, color: "", icon: "", editable: false,
    stages: options.map((option, index) => ({
      id: option.value, title: option.label, color: text(option.color), icon: "", column: index, parallel_group: `${key}:${index}`,
      ...stats(byValue.get(option.value) || [], input.collection === "contacts" ? "value_won_cents" : "value_cents"),
      avg_days_in_stage: null,
      automations: tally(listed(contactEntries.filter(entry => stageOf(entry) === option.value))),
      automation_list: automationList(listed(contactEntries.filter(entry => stageOf(entry) === option.value)),
        entry => (entry.moves || []).length ? "exit" : "during", input.automationsVisible),
      depends_on: index ? [options[index - 1]!.value] : []
    })),
    edges,
    exits,
    entry: { count: (byValue.get("") || []).length, automations: entering, label: "Not set" },
    sources: [],
    outcomes: exitOutcomes(exits, contactEntries, input, () => ({ count: 0, value_cents: 0 }))
  };
}

/** The map for one view's rows. Pure: everything it reads is in `input`. */
export function buildCrmMap(input: MapInput): CrmMap {
  const pipelines: MapPipeline[] = [];
  // Projects are drawn like leads: the scopes their rows are in, stage by stage (production pipelines too).
  if (input.collection === "opportunities" || input.collection === "projects") {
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
    // A linked pipeline has no entry and no source boards: leads reach it through the pipeline it follows.
    const { entry: _entry, ...pipeline } = scopePipeline(template, input.rows, input.entries, input);
    pipeline.sources = [];
    linked.push(pipeline);
    queue.push(...pipeline.exits);
  }
  // Where each hand-off pipeline's own ends land on the map of the pipeline that hands off to it.
  const built = new Map(linked.map(pipeline => [text(pipeline.template_id), pipeline]));
  const handOff = (id: string) => {
    if (!built.has(id)) { const template = byId.get(id); built.set(id, template && templateStages(template).length ? scopePipeline(template, input.rows, input.entries, input) : null as never); }
    return built.get(id) || null;
  };
  for (const pipeline of [...pipelines, ...linked]) for (const outcome of pipeline.outcomes) {
    if (outcome.kind !== "pipeline" || !text(outcome.pipeline_id)) continue;
    const target = handOff(text(outcome.pipeline_id));
    if (!target) continue;
    Object.assign(outcome, handOffEnds(pipeline, target, byId.get(text(outcome.pipeline_id))!));
  }
  return { ok: true, pipelines, linked, automations_visible: input.automationsVisible };
}

/** One level: the ends of `target` (a pipeline `from` hands off to) that land on `from`'s own map. */
function handOffEnds(from: MapPipeline, target: MapPipeline, template: JsonObject): { exits: OutcomeExit[]; closes: boolean } {
  const exits: OutcomeExit[] = [];
  const add = (exit: OutcomeExit) => { if (!exits.some(item => item.to.kind === exit.to.kind && item.to.id === exit.to.id && item.via === exit.via)) exits.push(exit); };
  let ends = 0;
  const canceled = object(object(object(object(template.definition).work_plan).metadata).canceled_column);
  for (const end of target.outcomes) {
    if (end.kind === "pipeline") {
      ends++;
      const id = text(end.pipeline_id);
      const shown = from.outcomes.find(item => item.kind === "pipeline" && text(item.pipeline_id) === id);
      if (shown) add({ to: { kind: "outcome", id: shown.id }, via: "handoff", label: end.label });
      // Back into the pipeline that handed off: its first stage.
      else if (id === text(from.template_id) && from.stages[0]) add({ to: { kind: "stage", id: from.stages[0].id }, via: "handoff", label: end.label });
    } else if (end.kind === "lost" || end.kind === "cancelled") {
      ends++;
      const lost = from.outcomes.find(item => item.kind === "lost");
      // A board's own name for its lost column (an insurance claim's "Denied") is the label.
      if (lost) add({ to: { kind: "outcome", id: lost.id }, via: "lost", label: text(canceled.title) || end.label, ...(end.count ? { count_30d: end.count } : {}) });
    } else if (end.kind === "won") {
      ends++;
      const won = from.outcomes.find(item => item.kind === "won");
      if (won) add({ to: { kind: "outcome", id: won.id }, via: "won", label: end.label, ...(end.count ? { count_30d: end.count } : {}) });
      else if (from.won_stage_id) add({ to: { kind: "stage", id: from.won_stage_id }, via: "won", label: end.label });
    }
  }
  // A won stage found by marking won is an end too; one found by handing off is that hand-off.
  if (target.won_stage_id && target.won_stage_by === "marks_won") {
    ends++;
    const won = from.outcomes.find(item => item.kind === "won");
    if (won) add({ to: { kind: "outcome", id: won.id }, via: "won", label: "Won" });
    else if (from.won_stage_id) add({ to: { kind: "stage", id: from.won_stage_id }, via: "won", label: "Won" });
  }
  // A lost column of its own (no Lost outcome, e.g. outside a leads view): still a lost end.
  if (text(canceled.title) && !target.outcomes.some(end => end.kind === "lost" || end.kind === "cancelled")) {
    ends++;
    const lost = from.outcomes.find(item => item.kind === "lost");
    if (lost) add({ to: { kind: "outcome", id: lost.id }, via: "lost", label: text(canceled.title) });
  }
  return { exits, closes: ends === 0 };
}
