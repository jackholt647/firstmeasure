// Where a workflow's pages go, on the server (docs/architecture/flows.md, "One editor"): the same reading of `next`,
// `to` and `outcome` as the stepper (libraries/flows/document-plan.js, pathOf) and the editor's map
// (libraries/doc-workflow/workflow-graph.js). A definition that says none of it plays its pages in their order.
import type { JsonObject } from "../../platform/storage.js";

const text = (value: unknown) => ["string", "number", "boolean"].includes(typeof value) ? String(value).trim() : "";
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const itemsOf = (step: JsonObject) => [...array(step.sections).flatMap((section) => array(object(section).items)), ...array(step.items)].map(object);

/** The answers of an item that say where the page goes. */
export const routedOptions = (item: JsonObject) => array(item.options).map(object).filter((option) => text(option.to) || text(option.outcome));
/** Whether any page of this definition goes anywhere but on to the page after it. */
export const hasRoutes = (definition: JsonObject) => Boolean(text(definition.start)) || array(definition.steps).map(object).some((step) => step.next !== undefined || itemsOf(step).some((item) => routedOptions(item).length > 0));

export type WorkflowRule = { path: string; operator: string; value?: string | number | boolean };
const OPERATORS: Record<string, string> = { "==": "equals", "===": "equals", "!=": "not_equals", "!==": "not_equals", ">": "greater_than", "<": "less_than" };
/** An expression that is one plain rule about one answer (what the map writes), or null. */
export function workflowRule(expression: unknown): WorkflowRule | null {
  const body = text(expression).replace(/^\{\{\s*|\s*\}\}$/g, "").trim();
  const bare = body.match(/^(!?)\s*((?:params|outputs)\.[\w.]+)$/);
  if (bare) return { path: bare[2]!, operator: bare[1] ? "is_missing" : "is_present" };
  const match = body.match(/^((?:params|outputs)\.[\w.]+)\s*(===?|!==?|>|<)\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|-?[\d.]+|true|false)$/);
  if (!match) return null;
  const raw = match[3]!;
  return { path: match[1]!, operator: OPERATORS[match[2]!]!, value: /^['"]/.test(raw) ? raw.slice(1, -1).replace(/\\(.)/g, "$1") : raw === "true" || raw === "false" ? raw === "true" : Number(raw) };
}

/**
 * The pages an audience is not sent, as bare stops on the way (their id and where they go, nothing in them), so a path
 * that runs through one still arrives. Answers given there decide as rules on the answer. None when nothing branches.
 */
export function passingStops(definition: JsonObject, kept: JsonObject[]): JsonObject[] {
  if (!kept.length || !hasRoutes(definition)) return kept;
  const shown = new Map(kept.map((step) => [text(step.id), step]));
  return array(definition.steps).map(object).map((step) => {
    const own = shown.get(text(step.id));
    if (own) return own;
    const answered = itemsOf(step).filter((item) => text(item.writes)).flatMap((item) => routedOptions(item).map((option) => ({
      when: `{{ ${text(item.writes)} == '${(text(option.value) || text(option.id)).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}' }}`, to: text(option.to) || "$finish" })));
    const next = object(step.next), branched = Array.isArray(next.branches);
    const on = branched ? next.otherwise : step.next;
    const branches = [...answered, ...(branched ? next.branches as unknown[] : [])];
    return { id: step.id, audience: ["internal"], items: [], ...(text(step.when) ? { when: step.when } : {}),
      ...(branches.length ? { next: { branches, ...(on === undefined ? {} : { otherwise: on }) } } : on === undefined ? {} : { next: on }) };
  });
}
