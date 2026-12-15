import { randomBytes } from "node:crypto";
import { badRequest, conflict, notFound } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";

// Editing a pipeline's stages from the CRM overview (docs/architecture/crm-overview.md, "Editing stages"). A pipeline
// is a scope template; its stages are the template's stage nodes, ordered by `depends_on` (a stage readies when every
// node it depends on is finished; stages with the same predecessors run side by side). Each edit changes that graph
// and nothing else, and is saved through the scope template writer with the version it was read at, so the inventory
// and /map read it at once. Running leads keep their version unless the person also pushes it
// (scopes/instances.ts updateScopeInstances).

export type StageEdit =
  | { op: "insert_after" | "insert_before" | "add_parallel"; stage_id: string; title: string; color?: string }
  | { op: "rename"; stage_id: string; title: string }
  | { op: "remove"; stage_id: string };

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const isStage = (node: JsonObject) => text(node.terminology_key).endsWith("stage");

type Located = { node: JsonObject; siblings: unknown[]; index: number };

/** Every node with the array it sits in, depth first. */
function walk(definition: JsonObject, visit: (located: Located) => void) {
  const descend = (nodes: unknown[]) => nodes.forEach((value, index) => {
    const node = object(value);
    visit({ node, siblings: nodes, index });
    if (Array.isArray(node.children)) descend(node.children);
  });
  const plan = object(definition.work_plan);
  if (Array.isArray(plan.root_nodes)) descend(plan.root_nodes);
}

function ids(node: JsonObject, into = new Set<string>()) {
  into.add(text(node.id));
  for (const child of list(node.children)) ids(object(child), into);
  return into;
}

/** Strings equal to one of `targets` anywhere in a value (keys excluded), with the path to each. */
function mentions(value: unknown, targets: Set<string>, path: string, out: string[]) {
  if (typeof value === "string") { if (targets.has(value.trim())) out.push(path); return; }
  if (Array.isArray(value)) { value.forEach((item, index) => mentions(item, targets, `${path}[${index}]`, out)); return; }
  if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) mentions(item, targets, path ? `${path}.${key}` : key, out);
}

/**
 * Applies one edit to a template definition (in place) and returns the id of the stage it made or changed. A new
 * stage has no work in it yet (it is finished by hand, or by automations added later) and the stage's
 * `terminology_key`; it gets a fresh id.
 * - insert_after X: N waits for X, and what waited for X waits for N.
 * - insert_before X: N waits for what X waited for, and X waits for N.
 * - add_parallel X: N waits for what X waits for, beside X, and what waited for X waits for N too.
 * - rename X: its title.
 * - remove X: what waited for X waits for what X waited for. Refused for the only stage, or while anything else in the
 *   template names X or work in it (a dependency of other work, an automation's input).
 */
export function applyStageEdit(definition: JsonObject, edit: StageEdit): string {
  let target: Located | null = null;
  const stages: JsonObject[] = [];
  const all = new Set<string>();
  walk(definition, (located) => {
    all.add(text(located.node.id));
    if (isStage(located.node)) stages.push(located.node);
    if (isStage(located.node) && text(located.node.id) === edit.stage_id) target = located;
  });
  if (!target) throw notFound("pipeline_stage_not_found", "That stage is no longer in this pipeline. Reload it.");
  const { node: stage, siblings, index } = target as Located;
  const stageId = text(stage.id);
  const depsOf = (node: JsonObject) => list(node.depends_on).map(text).filter(Boolean);
  const waitingOn = (id: string) => stages.filter(other => depsOf(other).includes(id));
  const title = "title" in edit ? text(edit.title) : "";
  if ("title" in edit && !title) throw badRequest("pipeline_stage_title", "Give the stage a name.");

  if (edit.op === "rename") { stage.title = title; return stageId; }

  if (edit.op === "remove") {
    if (stages.length <= 1) throw badRequest("pipeline_stage_last", "A pipeline needs at least one stage.");
    const inside = ids(stage);
    const dependents = waitingOn(stageId);
    // Anything else that names the stage or its work, other than stages waiting on it (rewired below), blocks it.
    const named: string[] = [];
    siblings.splice(index, 1);
    for (const other of dependents) other.depends_on = depsOf(other).filter(id => id !== stageId);
    mentions(definition, inside, "", named);
    if (named.length) {
      siblings.splice(index, 0, stage);
      for (const other of dependents) other.depends_on = [...depsOf(other), stageId];
      throw conflict("pipeline_stage_in_use", "Something else in this pipeline refers to this stage or its work. Change that first in the scope editor.", { paths: named.slice(0, 20) });
    }
    for (const other of dependents) other.depends_on = [...new Set([...depsOf(other), ...depsOf(stage)])];
    for (const other of dependents) if (!depsOf(other).length) delete other.depends_on;
    return stageId;
  }

  let id = "";
  do id = `stage_${randomBytes(4).toString("hex")}`; while (all.has(id));
  const created: JsonObject = {
    id, title, terminology_key: text(stage.terminology_key) || "work.stage",
    ...(text(edit.color) ? { metadata: { color: text(edit.color) } } : {})
  };
  const own = depsOf(stage);
  if (edit.op === "insert_after") {
    for (const other of waitingOn(stageId)) other.depends_on = depsOf(other).map(dep => dep === stageId ? id : dep);
    created.depends_on = [stageId];
    siblings.splice(index + 1, 0, created);
  } else if (edit.op === "insert_before") {
    if (own.length) created.depends_on = own;
    stage.depends_on = [id];
    siblings.splice(index, 0, created);
  } else {
    if (own.length) created.depends_on = own;
    for (const other of waitingOn(stageId)) other.depends_on = [...depsOf(other), id];
    siblings.splice(index + 1, 0, created);
  }
  return id;
}
