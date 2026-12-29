// The browser's own reading of a workflow, run here as it runs in the page, so what the server compiles, checks and tells
// the assistant is what the editor and the players show: a page's lines (libraries/doc-workflow/workflow-lines.js) and
// where every page goes (libraries/doc-workflow/workflow-graph.js). Both only work on the definition they are given.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { JsonObject } from "../../platform/storage.js";

/** One line of a page, as it is stored: an item with an id. */
export type Line = JsonObject & { id: string; kind: string };
export type LineSection = JsonObject & { id: string; title: string; when?: string; items: Line[] };
export type WorkflowLines = {
  SHOWN: string[]; LAYOUTS: string[]; INPUTS: Record<string, string>;
  isShown(kind: unknown): boolean; isDrawn(step: unknown): boolean;
  sections(step: unknown): LineSection[]; lines(step: unknown): Line[];
  /** A copy of the page, or (`settle`) the page itself, as a list of lines and nothing else. */
  page(step: unknown): JsonObject; settle<T>(step: T): T; pages(definition: unknown): JsonObject; playable<T>(definition: T): T;
  words(item: unknown): string; layoutOf(definition: unknown, call?: boolean): string; ruleOf(expression: unknown): { path: string; operator: string; value?: unknown } | null; expressionOf(conditions: unknown): string;
  toFlow(workflow: unknown, definition: unknown, options?: { editing?: boolean; lines?: Map<string, Line> }): JsonObject; fromFlow(flow: unknown, before?: unknown): JsonObject;
};
export type RouteTarget = { step?: string; outcome?: string; end?: true; following?: boolean };
export type RouteExit = { id: string; kind: "option" | "rule" | "next"; label?: string; choice?: string; when?: string; conditions?: unknown; otherwise?: boolean; target: RouteTarget | null };
export type WorkflowGraph = {
  exits(stepId: string): RouteExit[]; choices(stepId: string): { id: string; label: string; routed: boolean; item?: JsonObject }[]; connect(stepId: string, exitId: string, target: RouteTarget): boolean; loops(from: string, to: string): boolean; removeStep(id: string): boolean; tidyNext(): void;
  addRule(stepId: string): string; setRule(stepId: string, exitId: string, when: string): boolean; removeExit(stepId: string, exitId: string): boolean; addOutcome(label: string): string; removeOutcome(id: string): void;
};

/** A browser library that only works on what it is given, run here as it runs in the page. */
function pageLibrary<T extends object>(name: string, scope: T): T {
  const candidates = [fileURLToPath(new URL(`../../../${name}`, import.meta.url)), path.resolve(process.cwd(), "..", name), path.resolve(process.cwd(), "public", name), path.resolve(process.cwd(), name)];
  let source = "";
  for (const file of candidates) { try { source = readFileSync(file, "utf8"); break; } catch { /* the next place */ } }
  if (!source) throw new Error(`Unable to read ${name}.`);
  new Function("window", source)(scope);
  return scope;
}
type Scope = { FMWorkflowLines?: WorkflowLines; FMWorkflowGraph?: { of(definition: JsonObject, hooks?: JsonObject): WorkflowGraph } };
const scope: Scope = {};
/** What is on a page: its lines in reading order, and a call script as the flow it plays. */
export const workflowLines = () => scope.FMWorkflowLines || pageLibrary(`libraries/doc-workflow/workflow-lines.js`, scope).FMWorkflowLines!;
/** Where every page goes, read and changed the one way the editor's map does it. */
export function workflowGraph(definition: JsonObject) {
  workflowLines();
  return (scope.FMWorkflowGraph || pageLibrary(`libraries/doc-workflow/workflow-graph.js`, scope).FMWorkflowGraph!).of(definition);
}
/** A document has no call to do things in: a call script's own lines are refused in its workflow. */
export function callOnlyProblem(definition: JsonObject) {
  const page = (Array.isArray(definition.steps) ? definition.steps as JsonObject[] : []).find((step) => workflowLines().lines(step).some((line) => line.kind === "block"));
  return page ? `the page "${String(page.title || page.id)}" does something only a call script can (such as sending a text). Take it off the page.` : "";
}
