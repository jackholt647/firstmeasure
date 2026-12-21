import type { JsonObject } from "../platform/storage.js";

// Movement rules (docs/architecture/crm-overview.md, "Movement rules"). A rule sits on the board a lead moves to and
// says where it may come from: Lost "from every stage before Signed", Cancelled "from Signed and after", or a stage
// "from New lead". The rules are data on the scope template (`work_plan.metadata.movement_rules`); the map draws an
// arrow from each stage a rule allows, and a rule that enforces refuses a move from anywhere else. Nothing here is
// per trade: which stage is "Signed" is the rule's own data, never worked out by the code.

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const array = (value: unknown): JsonObject[] => Array.isArray(value) ? value.map(object) : [];
const isStage = (node: JsonObject) => text(node.terminology_key).endsWith("stage");

export type MovementTarget = { kind: "lost" | "cancelled" | "won" | "stage"; stage_id?: string };
/**
 * `from`: the stages a lead may come from, as stage ids (`stages`), every stage that runs before one (`before`), or
 * one and every stage after it (`from_stage`). Together they add up. A rule with no `from` allows every stage.
 */
export type MovementRule = {
  id: string; title: string; description: string; explainer: string;
  to: MovementTarget;
  from: { stages: string[]; before: string; from_stage: string };
  enforce: boolean; enabled: boolean;
};

const TARGETS = new Set(["lost", "cancelled", "won", "stage"]);

/** The template's rules as data, with unknown targets left out. */
export function movementRules(definition: unknown): MovementRule[] {
  const plan = object(object(definition).work_plan);
  return array(object(plan.metadata).movement_rules).map((rule, index): MovementRule | null => {
    const to = object(rule.to), kind = text(to.kind);
    if (!TARGETS.has(kind) || (kind === "stage" && !text(to.stage_id))) return null;
    const from = object(rule.from);
    return {
      id: text(rule.id) || `rule_${index}`, title: text(rule.title), description: text(rule.description), explainer: text(rule.explainer),
      to: { kind: kind as MovementTarget["kind"], ...(kind === "stage" ? { stage_id: text(to.stage_id) } : {}) },
      from: { stages: (Array.isArray(from.stages) ? from.stages : []).map(text).filter(Boolean), before: text(from.before), from_stage: text(from.from_stage) },
      enforce: rule.enforce === true, enabled: rule.enabled !== false
    };
  }).filter((rule): rule is MovementRule => !!rule);
}

/** The template's stages in template order, with their column as the engine readies them (one more than the furthest
 * stage each `depends_on`). */
export function templateStageOrder(definition: unknown): Array<{ id: string; title: string; column: number }> {
  const stages: JsonObject[] = [];
  const walk = (nodes: unknown) => { for (const node of array(nodes)) { if (isStage(node)) stages.push(node); else walk(node.children); } };
  walk(object(object(definition).work_plan).root_nodes);
  const ids = new Set(stages.map((stage) => text(stage.id)));
  const deps = new Map(stages.map((stage) => [text(stage.id), (Array.isArray(stage.depends_on) ? stage.depends_on : []).map(text).filter((id) => ids.has(id))]));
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
  return stages.map((stage) => ({ id: text(stage.id), title: text(stage.title) || text(stage.id), column: column(text(stage.id), new Set()) }));
}

/** The stage ids a rule allows a lead to come from, in template order. */
export function ruleFromStages(rule: MovementRule, stages: Array<{ id: string; column: number }>): string[] {
  const { stages: named, before, from_stage } = rule.from;
  const columnOf = (id: string) => stages.find((stage) => stage.id === id)?.column;
  const beforeColumn = before ? columnOf(before) : undefined, fromColumn = from_stage ? columnOf(from_stage) : undefined;
  const any = !named.length && !before && !from_stage;
  return stages.filter((stage) => {
    if (rule.to.kind === "stage" && stage.id === rule.to.stage_id) return false;
    return any || named.includes(stage.id)
      || (beforeColumn !== undefined && stage.column < beforeColumn)
      || (fromColumn !== undefined && stage.column >= fromColumn);
  }).map((stage) => stage.id);
}

/** The rule in words: "Can come from every stage before “Signed”". */
export function ruleFromWords(rule: MovementRule, stages: Array<{ id: string; title: string; column: number }>) {
  const title = (id: string) => `“${stages.find((stage) => stage.id === id)?.title || id}”`;
  const parts: string[] = [];
  if (rule.from.before) parts.push(`every stage before ${title(rule.from.before)}`);
  if (rule.from.from_stage) parts.push(`${title(rule.from.from_stage)} and every stage after it`);
  if (rule.from.stages.length) parts.push(rule.from.stages.map(title).join(", "));
  return `Can come from ${parts.length ? parts.join(" and ") : "any stage"}`;
}

export const targetLabel = (to: MovementTarget, stages: Array<{ id: string; title: string }>) =>
  to.kind === "stage" ? `“${stages.find((stage) => stage.id === to.stage_id)?.title || to.stage_id}”` : to.kind === "lost" ? "Lost" : to.kind === "cancelled" ? "Cancelled" : "Won";

/**
 * Whether a lead in `stageId` may move to `target` under the template's enforcing rules: null when it may, else the
 * rule that refuses it. Only enabled rules that enforce count; a target with none is open from anywhere.
 */
export function refusingRule(definition: unknown, target: MovementTarget, stageId: string): MovementRule | null {
  const stages = templateStageOrder(definition);
  const rules = movementRules(definition).filter((rule) => rule.enabled && rule.enforce && rule.to.kind === target.kind
    && (target.kind !== "stage" || rule.to.stage_id === target.stage_id));
  if (!rules.length || !stageId) return null;
  return rules.some((rule) => ruleFromStages(rule, stages).includes(stageId)) ? null : rules[0]!;
}
