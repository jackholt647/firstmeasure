// Changing a workflow's or a call script's pages a piece at a time (GP-758): the assistant's workflow_change and
// call_script_change. A page is a design (a DocModel view) that the workflow editor draws, and its sections and fields
// are read out of that design, so a change to the fields alone was drawn over by the editor. Every change here is made
// to the design, with the editor's own functions (libraries/doc-workflow/firstmate-workflow-editor.js: a page laid out
// from its lines, a field's node, the sections read back), and everything it does not name keeps its place and look.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { asArray, asObject, cleanText, type JsonObject } from "../../agents/util.js";
import { applyTextEdits } from "../text-edits.js";
import { FMDocModel } from "../schemas.js";
import { workflowItemKind } from "./kinds.js";

type EditorPages = {
  stepFromLines: (source: JsonObject) => JsonObject;
  createFieldNode: (item: JsonObject) => JsonObject;
  fieldHeight: (config: JsonObject, width: number) => number;
  refit: (section: JsonObject, node: JsonObject, before: JsonObject, after: JsonObject) => { node_id: string; prop: string; value: number }[];
  blankPageDesign: (step: JsonObject) => JsonObject;
  syncStepFromDesign: (step: JsonObject, design: JsonObject) => JsonObject;
};
let loaded: EditorPages | null = null;
/** A browser library that only works on the definition, run here as it runs in the page. */
function pageLibrary<T>(name: string, scope: T): T {
  const candidates = [fileURLToPath(new URL(`../../../${name}`, import.meta.url)), path.resolve(process.cwd(), "..", name), path.resolve(process.cwd(), "public", name), path.resolve(process.cwd(), name)];
  let source = "";
  for (const file of candidates) { try { source = readFileSync(file, "utf8"); break; } catch { /* the next place */ } }
  if (!source) throw new Error(`Unable to read ${name}.`);
  // It finds its own files by the page's script tag, which there is none of here.
  new Function("window", "document", source)(scope, { currentScript: null });
  return scope;
}
/** The workflow editor's page functions. */
const editorPages = () => loaded ||= pageLibrary<{ FMDocModel: unknown; FMWorkflowEditor?: EditorPages }>("libraries/doc-workflow/firstmate-workflow-editor.js", { FMDocModel }).FMWorkflowEditor!;

type Target = { step?: string; outcome?: string; end?: true; following?: boolean };
type Exit = { id: string; kind: "option" | "rule" | "next"; label?: string; choice?: string; when?: string; otherwise?: boolean; target: Target | null };
type Graph = {
  exits(stepId: string): Exit[]; connect(stepId: string, exitId: string, target: Target): boolean; loops(from: string, to: string): boolean; removeStep(id: string): boolean; tidyNext(): void;
  addRule(stepId: string): string; setRule(stepId: string, exitId: string, when: string): boolean; removeExit(stepId: string, exitId: string): boolean; addOutcome(label: string): string; removeOutcome(id: string): void;
};
type Graphs = { of(definition: JsonObject, hooks?: JsonObject): Graph; pageParts(step: JsonObject): { node?: JsonObject; homes?: JsonObject[]; kind?: string }[] };
let graphs: Graphs | null = null;
/** Where every page goes, read and changed the one way the editor's map does it (libraries/doc-workflow/workflow-graph.js). */
const workflowGraphs = () => graphs ||= pageLibrary<{ FMWorkflowGraph?: Graphs }>("libraries/doc-workflow/workflow-graph.js", {}).FMWorkflowGraph!;

/** Where each page goes, in words, for the pages that do not simply go on to the next one. */
export function pageRoutes(definition: JsonObject): Map<string, { from?: string; answer?: string; when?: string; to: string }[]> {
  const out = new Map<string, { from?: string; answer?: string; when?: string; to: string }[]>();
  const graph = workflowGraphs().of(definition), outcomes = new Map(asArray(definition.outcomes).map(asObject).map((outcome) => [cleanText(outcome.id), cleanText(outcome.label)]));
  const said = (target: Target | null) => !target || target.following ? "the next page" : target.outcome ? `ends as "${outcomes.get(target.outcome) || target.outcome}"` : target.end ? "the end" : `page ${target.step}`;
  for (const step of asArray(definition.steps).map(asObject)) {
    const exits = graph.exits(cleanText(step.id)).filter((exit) => exit.kind !== "next" || exit.otherwise || (exit.target && !exit.target.following));
    if (exits.length) out.set(cleanText(step.id), exits.map((exit) => exit.kind === "option" ? { from: cleanText(exit.choice), answer: cleanText(exit.label), to: said(exit.target) } : exit.kind === "rule" ? { when: cleanText(exit.when).replace(/^\{\{\s*|\s*\}\}$/g, ""), to: said(exit.target) } : { to: said(exit.target) }));
  }
  return out;
}

const FIELD = "doc.workflow_field", GUTTER = 12, MARGIN = 28;
const isField = (node: JsonObject) => cleanText(node.type) === "widget" && cleanText(asObject(node.props).widget).split("@")[0] === FIELD;
const wordsOf = (node: JsonObject) => asArray(asObject(node.props).blocks).map((block) => asArray(asObject(block).runs).map((run) => String(asObject(run).text ?? "")).join("")).filter(Boolean).join("\n");
const frameOf = (node: JsonObject) => asObject(node.frame);
const num = (value: unknown) => Number(value) || 0;
const childrenOf = (node: JsonObject) => asArray(node.children).map(asObject);

export type PageLine = { id: string; say: string } | { id: string; item: JsonObject };
export type PageRead = { id: string; title: string; step: JsonObject; sections: { id: string; title: string; when: string; lines: PageLine[] }[] };

/** A page's design, made from its fields the way the editor makes it when it has none, with ids that are the same each time. */
function designOf(step: JsonObject): JsonObject {
  const design = asObject(step.design);
  if (cleanText(design.kind) === "view" && childrenOf(asObject(design.root)).length) return design;
  const made = editorPages().blankPageDesign(step), stepId = cleanText(step.id) || "page";
  childrenOf(asObject(made.root)).forEach((section, at) => {
    section.id = `${stepId}_s${at + 1}`;
    childrenOf(section).forEach((node, line) => { node.id = `${stepId}_s${at + 1}_${line + 1}`; });
  });
  return made;
}
const sectionsOf = (design: JsonObject) => childrenOf(asObject(design.root)).filter((node) => cleanText(node.type) === "frame");
/** What is on a section, top to bottom and left to right: its words and its fields. */
function linesOf(section: JsonObject): JsonObject[] {
  const out: JsonObject[] = [];
  const visit = (node: JsonObject) => {
    if (isField(node) || (cleanText(node.type) === "text" && wordsOf(node))) { out.push(node); return; }
    childrenOf(node).sort((a, b) => num(frameOf(a).y) - num(frameOf(b).y) || num(frameOf(a).x) - num(frameOf(b).x)).forEach(visit);
  };
  childrenOf(section).sort((a, b) => num(frameOf(a).y) - num(frameOf(b).y) || num(frameOf(a).x) - num(frameOf(b).x)).forEach(visit);
  return out;
}

/** The workflow's pages as they are drawn: every line with the id a change names it by. */
export function readPages(definition: JsonObject): PageRead[] {
  return asArray(definition.steps).map(asObject).map((step) => {
    const copy = FMDocModel.deepClone(step) as JsonObject, design = designOf(copy), synced = editorPages().syncStepFromDesign({ ...copy }, design), fields = asArray(synced.sections).map(asObject);
    return {
      id: cleanText(step.id), title: cleanText(step.title), step,
      sections: sectionsOf(design).map((section, at) => {
        const items = asArray(fields[at]?.items).map(asObject);
        let next = 0;
        const order: string[] = [];
        (function visit(node: JsonObject) { if (isField(node)) order.push(cleanText(node.id)); childrenOf(node).forEach(visit); })(section);
        const itemOf = new Map(order.map((id) => [id, items[next++] || {}]));
        return {
          id: cleanText(section.id), title: cleanText(fields[at]?.title), when: cleanText(fields[at]?.when),
          lines: linesOf(section).map((node): PageLine => isField(node) ? { id: cleanText(node.id), item: itemOf.get(cleanText(node.id)) || {} } : { id: cleanText(node.id), say: wordsOf(node) })
        };
      })
    };
  });
}

// ---- Changes -----------------------------------------------------------------------------------------------------------

export const PAGE_CHANGE_PROPS: JsonObject = {
  op: { type: "string", enum: ["add_page", "set_page", "remove_page", "move_page", "add", "set", "remove", "move", "route", "outcome"] },
  option: { type: "string", description: "route: the answer it is about." }, to: { type: "string", description: "route: a page id, next or end." }, when: { type: "string", description: "route: only when this fits." }, outcome: { type: "string", description: "How the call ends." }, label: { type: "string" },
  page: { type: "string", description: "A page's id." }, id: { type: "string", description: "A line's id." },
  before: { type: "string" }, after: { type: "string" },
  title: { type: "string" }, say: { type: "string" }, find: { type: "string" }, replace: { type: "string" },
  lines: { type: "array", items: { type: "object", additionalProperties: true } }, field: { type: "object", additionalProperties: true }, values: { type: "object", additionalProperties: true }
};

/** Makes room under a line, or closes the room one leaves: what is below it in its section moves, nothing else. */
function shift(section: JsonObject, from: number, by: number, except: JsonObject) {
  for (const node of childrenOf(section)) if (node !== except && num(frameOf(node).y) >= from - 0.01) node.frame = { ...frameOf(node), y: Math.max(0, num(frameOf(node).y) + by) };
  section.frame = { ...frameOf(section), h: Math.max(MARGIN * 2, num(frameOf(section).h) + by) };
}
function parentIn(section: JsonObject, id: string): JsonObject | null {
  if (childrenOf(section).some((node) => cleanText(node.id) === id)) return section;
  for (const node of childrenOf(section)) { const inside = parentIn(node, id); if (inside) return inside; }
  return null;
}

export type LineSource = (value: JsonObject) => { say: string } | { item: JsonObject };

/**
 * Applies changes, in order, to a copy of the definition. `lineFrom` turns what the model wrote for a new line into words
 * or a field (a call script's question is written its own way). Throws, naming what is wrong, before anything is saved.
 */
export function applyPageEdits(source: JsonObject, changes: JsonObject[], lineFrom: LineSource, options: { outcomes?: boolean } = {}): { definition: JsonObject; created: { change: number; id: string }[] } {
  const definition = FMDocModel.deepClone(source) as JsonObject, api = editorPages(), created: { change: number; id: string }[] = [], touched = new Set<JsonObject>();
  definition.steps = asArray(definition.steps).map(asObject);
  const steps = () => definition.steps as JsonObject[];
  const fail = (index: number, message: string): never => { throw new Error(`Change ${index + 1}: ${message} Nothing was saved.`); };
  const pageBy = (index: number, id: unknown) => steps().find((step) => cleanText(step.id) === cleanText(id)) || fail(index, `there is no page "${cleanText(id)}": the pages are ${steps().map((step) => `${cleanText(step.id)} (${cleanText(step.title) || "no title"})`).join(", ")}.`);
  const open = (step: JsonObject) => { if (!touched.has(step)) { step.design = FMDocModel.deepClone(designOf(step)); touched.add(step); } return asObject(step.design); };
  /** The line named, with its page and the section it is in. */
  const lineBy = (index: number, id: unknown) => {
    const wanted = cleanText(id);
    for (const step of steps()) for (const section of sectionsOf(open(step))) {
      if (cleanText(section.id) === wanted) return { step, section, node: section, holder: asObject(asObject(step.design).root) };
      const holder = parentIn(section, wanted);
      if (holder) return { step, section, node: childrenOf(holder).find((node) => cleanText(node.id) === wanted)!, holder };
    }
    return fail(index, `there is no line "${wanted}" in it: read it again for the ids.`);
  };
  const graph = () => workflowGraphs().of(definition);
  /** How a call ends, by its id or its words; new words are a new way for it to end. */
  const outcomeBy = (words: string) => cleanText(asArray(definition.outcomes).map(asObject).find((outcome) => cleanText(outcome.id) === words || cleanText(outcome.label).toLowerCase() === words.toLowerCase())?.id);
  const isScript = cleanText(source.purpose) === "call_script" || options.outcomes === true;
  /** "a page id", "next" (as the pages stand) or "end", else how the call ends. */
  const target = (index: number, change: JsonObject): Target => {
    if (cleanText(change.outcome)) {
      if (!isScript) fail(index, "only a call script ends with an outcome.");
      return { outcome: outcomeBy(cleanText(change.outcome)) || graph().addOutcome(cleanText(change.outcome).slice(0, 80)) };
    }
    const to = cleanText(change.to);
    if (!to) fail(index, "say where it goes: a page id, next or end.");
    return /^(next|following)$/i.test(to) ? {} : /^(end|finish|\$finish)$/i.test(to) ? { end: true } : { step: cleanText(pageBy(index, to).id) };
  };
  const nodeFor = (value: JsonObject) => {
    const line = lineFrom(value);
    if ("say" in line) return childrenOf(sectionsOf(asObject(api.stepFromLines({ id: "p", lines: [line] }).design))[0]!)[0]!;
    declare(definition, line.item);
    const node = api.createFieldNode(line.item);
    node.frame = { ...frameOf(node), x: MARGIN, w: 450 - MARGIN * 2, h: api.fieldHeight(asObject(asObject(node.props).config), 450 - MARGIN * 2) };
    return node;
  };
  /** Puts a node after or before a line (or last on the page's last section), taking that line's column. */
  const place = (index: number, node: JsonObject, change: JsonObject, page: JsonObject | null) => {
    const beside = cleanText(change.after) || cleanText(change.before);
    let section: JsonObject, y: number;
    if (beside) {
      const at = lineBy(index, beside);
      if (at.node === at.section) fail(index, "put it before or after a line, or name the page.");
      if (at.holder !== at.section) fail(index, "that line is inside a group: put it before or after a line of the section.");
      section = at.section;
      y = change.after ? num(frameOf(at.node).y) + num(frameOf(at.node).h) + GUTTER : num(frameOf(at.node).y);
      node.frame = { ...frameOf(node), x: num(frameOf(at.node).x), w: num(frameOf(at.node).w) || num(frameOf(node).w) };
      if (isField(node) && cleanText(change.op) === "add") node.frame = { ...frameOf(node), h: api.fieldHeight(asObject(asObject(node.props).config), num(frameOf(node).w)) };
    } else {
      const design = open(page || steps()[steps().length - 1]!), all = sectionsOf(design);
      section = all[all.length - 1]!;
      if (!section) fail(index, "that page has no section to put it in.");
      y = Math.max(MARGIN, ...childrenOf(section).map((entry) => num(frameOf(entry).y) + num(frameOf(entry).h) + GUTTER));
    }
    const height = num(frameOf(node).h) || 82;
    if (childrenOf(section).some((entry) => num(frameOf(entry).y) >= y - 0.01)) shift(section, y, height + GUTTER, node);
    node.frame = { ...frameOf(node), y, z: childrenOf(section).length + 1 };
    section.children = [...asArray(section.children), node];
    section.frame = { ...frameOf(section), h: Math.max(num(frameOf(section).h), y + height + MARGIN) };
  };
  const take = (at: { section: JsonObject; node: JsonObject; holder: JsonObject }) => {
    const y = num(frameOf(at.node).y), h = num(frameOf(at.node).h);
    at.holder.children = asArray(at.holder.children).filter((entry) => entry !== at.node);
    // Something still beside it keeps the row; otherwise what is below moves up.
    if (at.holder === at.section && !childrenOf(at.section).some((entry) => num(frameOf(entry).y) < y + h && num(frameOf(entry).y) + num(frameOf(entry).h) > y)) shift(at.section, y, -(h + GUTTER), at.node);
  };
  changes.forEach((change, index) => {
    const op = cleanText(change.op);
    if (op === "add_page") {
      const lines = asArray(change.lines).map((line) => lineFrom(asObject(line)));
      lines.forEach((line) => { if ("item" in line) declare(definition, line.item); });
      const named = cleanText(change.page), free = /^[a-z][a-z0-9_]{0,59}$/i.test(named) && !steps().some((step) => cleanText(step.id) === named);
      if (named && !free) fail(index, `"${named}" cannot be the new page's id: it is taken, or not letters, numbers and _.`);
      const step = api.stepFromLines({ id: named || FMDocModel.generateId("page"), title: cleanText(change.title) || cleanText(asObject(change.values).title), lines });
      Object.assign(step, pageValues(asObject(change.values)));
      const beside = cleanText(change.after) || cleanText(change.before), at = beside ? steps().indexOf(pageBy(index, beside)) + (change.after ? 1 : 0) : steps().length;
      steps().splice(at, 0, step);
      created.push({ change: index + 1, id: cleanText(step.id) });
    } else if (op === "set_page") {
      const step = pageBy(index, change.page), values = pageValues({ ...asObject(change.values), ...(change.title !== undefined ? { title: change.title } : {}) });
      if (!Object.keys(values).length) fail(index, "say what to set on the page (title, audience, when).");
      for (const [key, value] of Object.entries(values)) if (value === null) delete step[key]; else step[key] = value;
    } else if (op === "remove_page") {
      const step = pageBy(index, change.page);
      if (steps().length < 2) fail(index, "a workflow keeps at least one page.");
      // What led to it goes on to where it went, as when it is removed on the map.
      graph().removeStep(cleanText(step.id));
    } else if (op === "route") {
      const at = cleanText(change.id) ? lineBy(index, change.id) : null, step = at?.step || pageBy(index, change.page), id = cleanText(step.id), to = target(index, change);
      if (!isScript && to.step && graph().loops(id, to.step)) fail(index, "that page comes earlier: a document is filled in once, forward.");
      if (at) {
        // The fields are read back out of the page first: the graph changes both places an answer is stored.
        api.syncStepFromDesign(step, asObject(step.design));
        const choices = workflowGraphs().pageParts(step).filter((part) => part.homes && ["select", "choice_group"].includes(cleanText(part.kind)) && asArray(part.homes[0]!.options).length);
        const choice = choices.findIndex((part) => cleanText(part.node?.id) === cleanText(change.id)), answers = choice < 0 ? [] : asArray(choices[choice]!.homes![0]!.options).map((option) => typeof option === "string" ? { label: option } : asObject(option));
        if (choice < 0) fail(index, "only a question with one answer picked from a list decides where to go.");
        const wanted = cleanText(change.option).toLowerCase(), option = answers.findIndex((answer) => [answer.label, answer.value, answer.id].some((value) => cleanText(value).toLowerCase() === wanted));
        if (!wanted || option < 0) fail(index, `name one of its answers as option: ${answers.map((answer) => cleanText(answer.label || answer.value)).join(", ")}.`);
        graph().connect(id, `option:${choice}:${option}`, to);
      } else if (cleanText(change.when)) {
        const when = `{{ ${cleanText(change.when).replace(/^\{\{\s*|\s*\}\}$/g, "")} }}`, same = graph().exits(id).find((exit) => exit.kind === "rule" && cleanText(exit.when).replace(/\s/g, "") === when.replace(/\s/g, ""));
        if (to.outcome) fail(index, "a rule goes to a page or the end: give an answer the outcome instead.");
        if (!to.step && !to.end) { if (same) graph().removeExit(id, same.id); }
        else { const exit = same?.id || graph().addRule(id); graph().setRule(id, exit, when); graph().connect(id, exit, to); }
      } else {
        if (to.outcome) fail(index, "an answer ends the call with an outcome: name the question's id and its option.");
        graph().connect(id, "next", to);
      }
    } else if (op === "outcome") {
      if (!isScript) fail(index, "only a call script ends with an outcome.");
      const known = outcomeBy(cleanText(change.outcome)), label = cleanText(change.label).slice(0, 80);
      if (!known) { graph().addOutcome(cleanText(change.outcome).slice(0, 80) || label); return; }
      if (change.remove === true) graph().removeOutcome(known);
      else if (label) definition.outcomes = asArray(definition.outcomes).map(asObject).map((outcome) => cleanText(outcome.id) === known ? { ...outcome, label } : outcome);
    } else if (op === "move_page") {
      const step = pageBy(index, change.page), beside = pageBy(index, change.after || change.before);
      if (step === beside) fail(index, "name another page to put it beside.");
      steps().splice(steps().indexOf(step), 1);
      steps().splice(steps().indexOf(beside) + (change.after ? 1 : 0), 0, step);
    } else if (op === "add") {
      const page = cleanText(change.page) ? pageBy(index, change.page) : null;
      if (!page && !change.before && !change.after && steps().length > 1) fail(index, "say where: before or after a line, or page.");
      const lines = asArray(change.lines).length ? asArray(change.lines).map(asObject) : [Object.keys(asObject(change.field)).length ? asObject(change.field) : { ...change, op: undefined }];
      let where = change;
      for (const value of lines) {
        const node = nodeFor(value);
        place(index, node, where, page);
        created.push({ change: index + 1, id: cleanText(node.id) });
        // Several go one under the other.
        where = { ...change, before: undefined, after: change.before || change.after ? cleanText(node.id) : undefined };
      }
    } else if (op === "set") {
      const at = lineBy(index, change.id), values = asObject(change.values);
      if (at.node === at.section) {
        const props = asObject(at.section.props), meta = { ...asObject(props.workflow_section), ...values };
        for (const key of Object.keys(meta)) if (meta[key] === null) delete meta[key];
        at.section.props = { ...props, workflow_section: meta };
        if (values.title) at.section.name = cleanText(values.title);
      } else if (isField(at.node)) {
        const props = asObject(at.node.props), config = asObject(props.config), item: JsonObject = { ...asObject(config.workflow_item), ...pick(config, ["kind", "label", "description", "writes", "placeholder", "required", "options", "when"]), ...(change.say ? { label: cleanText(change.say) } : {}) };
        const next: JsonObject = { ...item, ...asItem(lineFrom({ ...describe(item), ...values })), ...(values.writes === undefined && cleanText(item.writes) ? { writes: item.writes } : {}) };
        // Only what was named changes: what a new line would have been given by default stays as it is.
        for (const key of Object.keys(next)) if (!(key in item) && !(key in values) && !["kind", "label", "writes", "options", "required", "presentation"].includes(key)) delete next[key];
        for (const key of Object.keys(values)) if (values[key] === null) delete next[key];
        // An answer that stays goes on to where it went.
        const was = asArray(item.options).map(asObject);
        if (Array.isArray(next.options)) next.options = next.options.map(asObject).map((option) => ({ ...pick(was.find((old) => cleanText(old.value) === cleanText(option.value) || cleanText(old.label) === cleanText(option.label)) || {}, ["to", "outcome"]), ...option }));
        declare(definition, next);
        const drawn = api.createFieldNode(next);
        at.node.name = cleanText(next.label) || at.node.name;
        const now = { ...config, ...asObject(asObject(drawn.props).config) };
        // More or fewer answers make it taller or shorter, and what is under it moves.
        if (at.holder === at.section) for (const fit of api.refit(at.section, at.node, config, now)) {
          const moved = fit.node_id === at.section.id ? at.section : childrenOf(at.section).find((entry) => entry.id === fit.node_id);
          if (moved) moved.frame = { ...frameOf(moved), [fit.prop.slice(6)]: fit.value };
        }
        at.node.props = { ...props, config: now };
      } else {
        const text = change.say !== undefined ? change.say : values.say ?? values.text;
        applyTextEdits(asObject(at.step.design), [{ node_id: cleanText(change.id), ...(change.find ? { find: change.find, replace: change.replace } : { text }) }]);
        if (!change.find) { const before = num(frameOf(at.node).h), needs = Math.max(24, Math.ceil(String(text || "").length / 70) * 18 + 8); if (needs > before) { shift(at.section, num(frameOf(at.node).y) + before, needs - before, at.node); at.node.frame = { ...frameOf(at.node), h: needs }; } }
      }
    } else if (op === "remove") {
      take(lineBy(index, change.id));
    } else if (op === "move") {
      const at = lineBy(index, change.id), page = cleanText(change.page) ? pageBy(index, change.page) : null;
      if (at.node === at.section) fail(index, "move its lines, or its page with move_page.");
      if (!page && !change.before && !change.after) fail(index, "say where: before or after a line, or page.");
      if ([change.before, change.after].some((id) => cleanText(id) === cleanText(change.id))) fail(index, "name another line to put it beside.");
      take(at);
      place(index, at.node, change, page);
    } else fail(index, `"${op}" is not a change that can be made here.`);
  });
  // The fields are read back out of each page that changed, as the editor does after every edit.
  graph().tidyNext();
  definition.steps = steps().map((step) => touched.has(step) ? api.syncStepFromDesign(step, asObject(step.design)) : step);
  return { definition, created };
}
const asItem = (line: ReturnType<LineSource>): JsonObject => "item" in line ? line.item : {};
const pick = (value: JsonObject, keys: string[]) => Object.fromEntries(keys.filter((key) => value[key] !== undefined && value[key] !== "").map((key) => [key, value[key]]));
/** A field as a new line is written, so that changing one property of it goes through the same rules. */
const describe = (item: JsonObject): JsonObject => ({ ...item });
function pageValues(values: JsonObject) {
  const { title, audience, when, next, id: _id, design: _design, sections: _sections, items: _items, ...rest } = values;
  return { ...(title !== undefined ? { title: cleanText(title).slice(0, 300) } : {}), ...(audience !== undefined ? { audience: asArray(audience).map(cleanText).filter(Boolean) } : {}), ...(when !== undefined ? { when: when === null || when === "" ? null : cleanText(when) } : {}), ...(next !== undefined ? { next } : {}), ...pick(rest, ["description", "preview"]) };
}

/** A workflow that lists its answers (its contract) lists a new field's too, or it could not be published. */
function declare(definition: JsonObject, item: JsonObject) {
  const [root, key] = cleanText(item.writes).split("."), contract = asObject(definition.contract);
  if (!key || (root !== "params" && root !== "outputs")) return;
  const side = asObject(contract[root]), name = key.split("[")[0]!;
  if (Object.keys(side).length && !side[name]) definition.contract = { ...contract, [root]: { ...side, [name]: { type: ["number", "currency", "percent"].includes(cleanText(item.kind)) ? "number" : cleanText(item.kind) === "boolean" ? "boolean" : "string", label: cleanText(item.label) || name } } };
}

/** A document workflow's new line: `{ say }`, or a field `{ kind, label, writes?, options?, ... }` given an answer key when it has none. */
export function workflowLine(definition: JsonObject): LineSource {
  const used = new Set(readPages(definition).flatMap((page) => page.sections.flatMap((section) => section.lines.flatMap((line) => "item" in line ? [cleanText(line.item.writes)] : []))));
  return (value) => {
    if (cleanText(value.say) && !cleanText(value.kind)) return { say: cleanText(value.say).slice(0, 4000) };
    const kind = workflowItemKind(cleanText(value.kind));
    if (!kind) throw new Error(`"${cleanText(value.kind) || "(none)"}" is not a kind of field. Nothing was saved.`);
    const item: JsonObject = { ...value, kind: kind.id };
    for (const key of ["op", "id", "page", "before", "after", "say", "find", "replace", "lines", "field", "values"]) delete item[key];
    for (const key of Object.keys(item)) if (item[key] === undefined || item[key] === null) delete item[key];
    if (Array.isArray(item.options)) item.options = asArray(item.options).map((option) => typeof option === "string" ? { value: slug(option), label: option } : { ...asObject(option), value: cleanText(asObject(option).value) || slug(cleanText(asObject(option).label)) });
    if (!cleanText(item.writes) && kind.writes !== "none") {
      const base = `${kind.writes === "outputs" ? "outputs" : "params"}.${slug(cleanText(item.label)) || kind.id}`;
      let writes = base, n = 2;
      while (used.has(writes)) writes = `${base}_${n++}`;
      item.writes = writes;
    }
    used.add(cleanText(item.writes));
    return { item };
  };
}
const slug = (label: string) => { const key = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40); return key && !/^[a-z]/.test(key) ? `q_${key}` : key; };

/**
 * A whole definition written by the model, over the one that was there: a page it kept keeps its design where its fields
 * are the same, gets them changed in place where they are not, and a new page is laid out by the editor.
 */
export function adoptDesigns(next: JsonObject, before: JsonObject): JsonObject {
  const was = new Map(asArray(before.steps).map(asObject).map((step) => [cleanText(step.id), step]));
  return { ...next, steps: asArray(next.steps).map(asObject).map((written) => {
    const step = { ...written }, old = was.get(cleanText(step.id));
    delete step.design;
    if (!old || !Object.keys(asObject(old.design)).length) return written.design && !old ? written : step;
    const wanted = [...asArray(step.items), ...asArray(step.sections).flatMap((section) => asArray(asObject(section).items))].map(asObject), keyOf = (item: JsonObject) => cleanText(item.writes) || cleanText(item.label);
    const lines = readPages({ steps: [old] })[0]!.sections.flatMap((section) => section.lines), fields = lines.flatMap((line) => "item" in line ? [line] : []);
    const changes: JsonObject[] = [];
    const left = new Map(wanted.map((item) => [keyOf(item), item]));
    for (const field of fields) {
      const item = left.get(keyOf(field.item));
      if (!item) { changes.push({ op: "remove", id: field.id }); continue; }
      left.delete(keyOf(field.item));
      const { layout: _layout, ...values } = item, { layout: _was, ...current } = field.item;
      if (JSON.stringify(sorted(values)) !== JSON.stringify(sorted({ ...current, ...values }))|| Object.keys(values).some((key) => JSON.stringify(values[key]) !== JSON.stringify(current[key]))) changes.push({ op: "set", id: field.id, values });
    }
    let after = fields.filter((field) => !changes.some((change) => change.op === "remove" && change.id === field.id)).at(-1)?.id || "";
    for (const item of left.values()) changes.push({ op: "add", ...(after ? { after } : { page: cleanText(step.id) }), field: item });
    const { definition } = applyPageEdits({ ...before, steps: [old] }, changes, (value) => ({ item: value }));
    const kept = asObject(asArray(definition.steps)[0]);
    after = "";
    return { ...step, design: kept.design, sections: kept.sections, items: undefined };
  }).map((step) => { if (step.items === undefined) delete step.items; return step; }) };
}
const sorted = (value: JsonObject) => Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
