// Changing a workflow's or a call script's pages a piece at a time (GP-758): the assistant's workflow_change and
// call_script_change. A page is a list of lines (libraries/doc-workflow/workflow-lines.js), the same list the editor
// shows, a run plays and a call reads out: what is asked (a field) and what is only shown (words, a heading, a note, a
// picture, a dividing line, a widget; on a call script also something that is done). A page nothing here names stays as it
// is stored; one that changes is stored as its lines.

import { asArray, asObject, cleanText, type JsonObject } from "../../agents/util.js";
import { widgetDefinition } from "../../platform/widgets/catalog.js";
import { ACTION_CATALOG } from "../../work/automations/catalog.js";
import { FMDocModel } from "../schemas.js";
import { workflowItemKind } from "./kinds.js";
import { workflowGraph, workflowLines, type Line, type LineSection, type RouteTarget } from "./lines.js";
import { WORKFLOW_LAYOUTS } from "./schemas.js";

export type PageRead = { id: string; title: string; step: JsonObject; sections: LineSection[] };
export type PageRoute = { from?: string; answer?: string; when?: string; to: string };

const plainRule = (when: unknown) => cleanText(when).replace(/^\{\{\s*|\s*\}\}$/g, "");

/** Where each page goes, in words, for the pages that do not simply go on to the next one. */
export function pageRoutes(definition: JsonObject): Map<string, PageRoute[]> {
  const out = new Map<string, PageRoute[]>();
  const graph = workflowGraph(definition), outcomes = new Map(asArray(definition.outcomes).map(asObject).map((outcome) => [cleanText(outcome.id), cleanText(outcome.label)]));
  const said = (target: RouteTarget | null) => !target || target.following ? "the next page" : target.outcome ? `ends as "${outcomes.get(target.outcome) || target.outcome}"` : target.end ? "the end" : `page ${target.step}`;
  for (const step of asArray(definition.steps).map(asObject)) {
    const exits = graph.exits(cleanText(step.id)).filter((exit) => exit.kind !== "next" || exit.otherwise || (exit.target && !exit.target.following));
    if (exits.length) out.set(cleanText(step.id), exits.map((exit) => exit.kind === "option" ? { from: cleanText(exit.choice), answer: cleanText(exit.label), to: said(exit.target) }
      : exit.kind === "rule" ? { when: whenOf({ when: exit.when, conditions: exit.conditions }), to: said(exit.target) } : { to: said(exit.target) }));
  }
  return out;
}

/** Every page's sections, each line with an id no other line of the workflow has. `own`: pages already made lists, whose lines are live. */
function sectionsOf(steps: JsonObject[], own = new Set<JsonObject>()): Map<JsonObject, LineSection[]> {
  const taken = new Set<string>(), out = new Map<JsonObject, LineSection[]>();
  const named = (id: string, step: JsonObject) => { let free = id, n = 1; while (taken.has(free)) free = n++ === 1 ? `${cleanText(step.id)}__${id}` : `${cleanText(step.id)}__${id}_${n}`; taken.add(free); return free; };
  for (const step of steps) if (own.has(step)) {
    out.set(step, step.sections as LineSection[]);
    for (const section of step.sections as LineSection[]) { taken.add(section.id); section.items.forEach((item) => taken.add(item.id)); }
  }
  for (const step of steps) if (!own.has(step)) {
    const sections = workflowLines().sections(step);
    for (const section of sections) { section.id = named(section.id, step); for (const item of section.items) item.id = named(item.id, step); }
    out.set(step, sections);
  }
  return out;
}

/** The workflow's pages, every section and line with the id a change names it by. */
export function readPages(definition: JsonObject): PageRead[] {
  const steps = asArray(definition.steps).map(asObject), sections = sectionsOf(steps);
  return steps.map((step) => ({ id: cleanText(step.id), title: cleanText(step.title), step, sections: sections.get(step)! }));
}
export const linesOf = (page: PageRead) => page.sections.flatMap((section) => section.items);
/** The questions of these pages: what writes an answer, not what is only shown. */
export const isField = (line: JsonObject) => !workflowLines().isShown(line.kind);

// ---- A line as the assistant reads and writes it -----------------------------------------------------------------------

/** When a line or a rule applies, as an expression where one can say it. */
const whenOf = (holder: JsonObject) => plainRule(holder.when) || plainRule(workflowLines().expressionOf(holder.conditions)) || (Object.keys(asObject(holder.conditions)).length ? "a rule made in the editor fits" : "");
/** The row a line shares and when it is shown, as they are written. */
export const placed = (line: JsonObject): JsonObject => ({ ...(line.width ? { width: line.width } : {}), ...(whenOf(line) ? { when: whenOf(line) } : {}) });

/** What is only shown, or done, as it is written: `{ say }`, `{ note }`, `{ do, input }`...; null for a question. */
export function shownWords(line: JsonObject): JsonObject | null {
  const about = pick(line, ["label", "required"]), block = asObject(line.block);
  switch (line.kind) {
    case "say": return { say: String(line.text ?? ""), ...pick(line, ["heading"]), ...(line.image ? { picture: line.image } : {}), ...placed(line) };
    case "note": return { note: String(line.text ?? ""), ...placed(line) };
    case "heading": return { heading: String(line.text ?? ""), ...placed(line) };
    case "image": return { picture: cleanText(line.url) || cleanText(line.media_id), ...pick(line, ["alt"]), ...placed(line) };
    case "divider": return { divider: true, ...placed(line) };
    case "widget": return { widget: line.widget, ...(cleanText(line.version) && line.version !== "1" ? { version: line.version } : {}), config: asObject(line.config), ...about, ...pick(line, ["writes"]), ...placed(line) };
    case "block": return { ...(cleanText(block.automation) ? { do: block.automation, input: asObject(block.input) } : { block: block.kind }), ...pick(block, ["label"]), ...placed(line) };
    default: return null;
  }
}
/** A line in a few words, for the outline the assistant is given. `field` says a question its own way. */
export function lineWords(line: JsonObject, field: (line: JsonObject) => string) {
  const words = (value: unknown) => `"${cleanText(value).replace(/\s+/g, " ").slice(0, 80)}"`, block = asObject(line.block), kind = cleanText(line.kind);
  const said = kind === "say" ? `${line.heading ? `heading ${words(line.heading)} over ` : ""}${words(line.text)}${line.image ? " with a picture" : ""}` : kind === "note" ? `note ${words(line.text)}` : kind === "heading" ? `heading ${words(line.text)}` : kind === "image" ? `picture${line.alt ? ` of ${words(line.alt)}` : ""}` : kind === "divider" ? "dividing line"
    : kind === "widget" ? `widget ${cleanText(line.widget)}` : kind === "block" ? `does ${cleanText(block.automation) || cleanText(block.action) || cleanText(block.kind)}${block.label ? ` (${words(block.label)})` : ""}` : field(line);
  return `${said}${line.width ? `, ${cleanText(line.width)} width` : ""}${whenOf(line) ? `, only when ${whenOf(line)}` : ""}`;
}

/** What a call script can do by itself when a page is left: the automations an organization may use (as flows/service.ts flowActions). */
export const scriptActions = () => Object.entries(ACTION_CATALOG).filter(([, action]) => !action.internal).map(([id, action]) => ({ do: id, title: action.title, input_schema: action.input_schema }));

/** Turns what the model wrote for one new line into the line; `before` is the line it changes. Throws what to fix. */
export type LineSource = (value: JsonObject, before?: JsonObject) => JsonObject;

const words = (value: unknown, what: string, max = 4000) => { const text = cleanText(value).slice(0, max); if (!text) throw new Error(`${what} needs its words.`); return text; };
const picture = (value: unknown) => {
  const url = cleanText(value);
  if (!/^(https?:\/\/|\/)[^\s]+$/i.test(url) || url.length > 2000) throw new Error("A picture is the web address of an image (https://...).");
  return url;
};
/** A line that is only shown (or, on a call script, done), from `{ say }`, `{ note }`, `{ widget, config }`...; null for a question. */
export function shownLine(value: JsonObject, options: { script?: boolean } = {}): JsonObject | null {
  const kind = cleanText(value.kind), about = { ...(cleanText(value.label) ? { label: cleanText(value.label).slice(0, 300) } : {}) };
  // The stored form is what a whole definition is written in; the same rules then hold for it.
  if (workflowLines().isShown(kind)) { const written = shownWords(value); return written && !written.block ? shownLine({ ...written }, options) : null; }
  if (kind || value.ask !== undefined) return null;
  if (value.do !== undefined) {
    if (!options.script) throw new Error("Only a call script does things by itself (do).");
    const action = scriptActions().find((entry) => entry.do === cleanText(value.do)), input = asObject(value.input);
    if (!action) throw new Error(`"${cleanText(value.do)}" is not something a script can do. It can: ${scriptActions().map((entry) => `${entry.do} (${entry.title})`).join(", ")}.`);
    const schema = asObject(action.input_schema), missing = asArray(schema.required).map(cleanText).filter((key) => input[key] === undefined || input[key] === null || input[key] === "");
    if (missing.length) throw new Error(`"${action.title}" needs input.${missing.join(", input.")}: ${missing.map((key) => cleanText(asObject(asObject(schema.properties)[key]).description)).filter(Boolean).join(" ")}`);
    return { kind: "block", block: { kind: "action", via: "automation", label: cleanText(value.label).slice(0, 300) || action.title, automation: action.do, input } };
  }
  if (value.widget !== undefined) {
    const id = cleanText(value.widget), version = cleanText(value.version) || "1", writes = cleanText(value.writes);
    let found;
    try { found = widgetDefinition(id, version); } catch { throw new Error(`There is no widget "${id}": use the id of one of the platform's widgets.`); }
    if (writes && !found.selection) throw new Error(`Nothing can be picked in "${found.title}", so it has no answer to keep (writes).`);
    return { kind: "widget", ...about, widget: id, version, config: asObject(value.config), ...(writes ? { writes, ...(value.required === true ? { required: true } : {}) } : {}) };
  }
  if (value.note !== undefined) return { kind: "note", text: words(value.note, "A note") };
  if (value.divider === true) { if (options.script) throw new Error("A call script has no dividing lines: use a heading or another page."); return { kind: "divider" }; }
  if (value.say !== undefined) return { kind: "say", text: value.say === "" && (value.heading || value.picture) ? "" : words(value.say, "say"), ...(cleanText(value.heading) ? { heading: cleanText(value.heading).slice(0, 300) } : {}), ...(cleanText(value.picture) ? { image: picture(value.picture) } : {}) };
  if (value.picture !== undefined) return { kind: "image", url: picture(value.picture), ...(cleanText(value.alt) ? { alt: cleanText(value.alt).slice(0, 300) } : {}) };
  return value.heading === undefined ? null : { kind: "heading", text: words(value.heading, "A heading", 300) };
}

// ---- Changes -----------------------------------------------------------------------------------------------------------

export const PAGE_CHANGE_PROPS: JsonObject = {
  op: { type: "string", enum: ["add_page", "set_page", "remove_page", "move_page", "add", "set", "remove", "move", "route", "outcome", "add_choice", "set_choice", "remove_choice", "set_layout"] },
  choice: { type: "string", description: "One of the question's answers." }, icon: { type: "string" }, description: { type: "string" },
  option: { type: "string", description: "route: the answer it is about." }, to: { type: "string", description: "route: a page id, next or end." }, when: { type: "string", description: "Only when this fits." }, outcome: { type: "string", description: "How the call ends." }, label: { type: "string" },
  page: { type: "string", description: "A page's id." }, id: { type: "string", description: "A line's id." },
  before: { type: "string" }, after: { type: "string" }, layout: { type: "string", enum: [...WORKFLOW_LAYOUTS] },
  title: { type: "string" }, say: { type: "string" }, find: { type: "string" }, replace: { type: "string" },
  lines: { type: "array", items: { type: "object", additionalProperties: true } }, field: { type: "object", additionalProperties: true }, values: { type: "object", additionalProperties: true }
};

const WIDTHS: Record<string, string> = { half: "half", third: "third", full: "", "": "" };
/** The row a line shares and when it is shown: the same for every kind of line. `null` clears one. */
function place(line: JsonObject, values: JsonObject, isScript: boolean) {
  if (values.width !== undefined) {
    const width = WIDTHS[cleanText(values.width).toLowerCase()];
    if (width === undefined) throw new Error("width is half, third or full.");
    if (width) line.width = width; else delete line.width;
  }
  if (values.when !== undefined) {
    const when = plainRule(values.when);
    // A call decides by one plain rule about one answer; anything else would be left out without a word.
    if (when && isScript && !workflowLines().ruleOf(when)) throw new Error(`"${when}" is not a rule a call can follow: compare one answer, such as params.need == 'repair'.`);
    delete line.conditions;
    if (when) line.when = when; else delete line.when;
  }
  return line;
}

/**
 * Applies changes, in order, to a copy of the definition. `lineFrom` turns what the model wrote for a line into the line
 * (a call script's question is written its own way). Throws, naming what is wrong, before anything is saved.
 */
export function applyPageEdits(source: JsonObject, changes: JsonObject[], lineFrom: LineSource, options: { outcomes?: boolean } = {}): { definition: JsonObject; created: { change: number; id: string }[] } {
  const definition = FMDocModel.deepClone(source) as JsonObject, created: { change: number; id: string }[] = [], opened = new Set<JsonObject>();
  definition.steps = asArray(definition.steps).map(asObject);
  const steps = () => definition.steps as JsonObject[], graph = () => workflowGraph(definition);
  const isScript = cleanText(source.purpose) === "call_script" || options.outcomes === true;
  const fail = (message: string): never => { throw new Error(message); };
  const pageBy = (id: unknown): JsonObject => steps().find((step) => cleanText(step.id) === cleanText(id)) || fail(`there is no page "${cleanText(id)}": the pages are ${steps().map((step) => `${cleanText(step.id)} (${cleanText(step.title) || "no title"})`).join(", ")}.`);
  /** The page's sections, to be changed in place: from here on the page is stored as its lines. */
  const open = (step: JsonObject): LineSection[] => {
    if (!opened.has(step)) { const sections = sectionsOf(steps(), opened).get(step)!; workflowLines().settle(step); step.sections = sections; opened.add(step); }
    return step.sections as LineSection[];
  };
  /** The line named (or a section, which has no `item`), its page opened for a change. */
  const lineBy = (id: unknown): { step: JsonObject; section: LineSection; at: number; item: Line | null } => {
    const wanted = cleanText(id), all = sectionsOf(steps(), opened);
    for (const asLine of [true, false]) for (const [step, sections] of all) {
      const s = sections.findIndex((section) => asLine ? section.items.some((item) => item.id === wanted) : section.id === wanted);
      if (s < 0) continue;
      const section = open(step)[s]!, at = asLine ? section.items.findIndex((item) => item.id === wanted) : -1;
      return { step, section, at, item: section.items[at] || null };
    }
    return fail(`there is no line "${wanted}" in it: read it again for the ids.`);
  };
  /** How a call ends, by its id or its words; new words are a new way for it to end. */
  const outcomeBy = (said: string) => cleanText(asArray(definition.outcomes).map(asObject).find((outcome) => cleanText(outcome.id) === said || cleanText(outcome.label).toLowerCase() === said.toLowerCase())?.id);
  /** "a page id", "next" (as the pages stand) or "end", else how the call ends. */
  const target = (change: JsonObject): RouteTarget => {
    if (cleanText(change.outcome)) {
      if (!isScript) fail("only a call script ends with an outcome.");
      return { outcome: outcomeBy(cleanText(change.outcome)) || graph().addOutcome(cleanText(change.outcome).slice(0, 80)) };
    }
    const to = cleanText(change.to);
    if (!to) fail("say where it goes: a page id, next or end.");
    return /^(next|following)$/i.test(to) ? {} : /^(end|finish|\$finish)$/i.test(to) ? { end: true } : { step: cleanText(pageBy(to).id) };
  };
  /** Where a question keeps its answers, and each of them as an object. */
  const answersIn = (item: Line) => { const home = item.kind === "block" ? asObject(item.block) : item; return { home, answers: asArray(home.options).map((option) => typeof option === "string" ? { label: option } as JsonObject : { ...asObject(option) }) }; };
  /** The question a change is about: its id, or its page's when that asks one question with answers to pick (a page made in the same call has no line ids yet). */
  const questionBy = (change: JsonObject) => {
    const named = cleanText(change.id) || cleanText(change.page), step = steps().find((entry) => cleanText(entry.id) === named);
    if (!step) return lineBy(named);
    const asked = open(step).flatMap((section) => section.items).filter((item) => answersIn(item).answers.length);
    return asked.length === 1 ? lineBy(asked[0]!.id) : fail(`name the question by its id: "${named}" is a page${asked.length ? ` with ${asked.length} of them` : " that asks none with answers to pick"}.`);
  };
  /** Which of its answers is meant, by its words or its key. */
  const answerAt = (answers: JsonObject[], said: unknown) => {
    const wanted = cleanText(said).toLowerCase(), index = answers.findIndex((answer) => [answer.label, answer.value, answer.id].some((value) => cleanText(value).toLowerCase() === wanted));
    return wanted && index >= 0 ? index : fail(`name one of its answers: ${answers.map((answer) => cleanText(answer.label || answer.value)).join(", ")}.`);
  };
  /** Where one answer of a question goes. */
  const lead = (step: JsonObject, item: Line, index: number, to: RouteTarget) => {
    const id = cleanText(step.id);
    if (!isScript && to.step && graph().loops(id, to.step)) fail("that page comes earlier: a document is filled in once, forward.");
    const choice = graph().choices(id).find((entry) => entry.item === item) || fail("only a question with one answer picked from a list decides where to go.");
    graph().connect(id, `option:${choice.id}:${index}`, to);
  };
  const newLine = (value: JsonObject): Line => {
    const { when, width, ...said } = value, item = place({ ...lineFrom(said) }, { ...(when === undefined ? {} : { when }), ...(width === undefined ? {} : { width }) }, isScript);
    declare(definition, item);
    return { ...item, id: FMDocModel.generateId("ln"), kind: cleanText(item.kind) };
  };
  const isBeside = (change: JsonObject) => Boolean(cleanText(change.after) || cleanText(change.before));
  /** Puts lines after or before another, or last on the page. */
  const put = (lines: Line[], change: JsonObject, page: JsonObject | null) => {
    if (isBeside(change)) {
      const beside = lineBy(cleanText(change.after) || cleanText(change.before));
      if (!beside.item) fail("put it before or after a line, or name the page.");
      beside.section.items.splice(beside.at + (cleanText(change.after) ? 1 : 0), 0, ...lines);
      return;
    }
    const step = page || steps()[steps().length - 1]!, sections = open(step);
    if (!sections.length) sections.push({ id: `${cleanText(step.id)}_1`, title: "", items: [] });
    sections[sections.length - 1]!.items.push(...lines);
  };
  const setLine = (at: ReturnType<typeof lineBy>, change: JsonObject) => {
    const item = at.item!, given = asObject(change.values), { when, width, ...values } = given, moved = { ...(when === undefined ? {} : { when }), ...(width === undefined ? {} : { width }) };
    let next: JsonObject;
    if (cleanText(change.find)) {
      const key = isField(item) ? "label" : "text", text = String(item[key] ?? ""), wanted = String(change.find);
      if (!text.includes(wanted)) fail(`"${wanted}" is not in it as written.`);
      next = { ...item, [key]: text.split(wanted).join(String(change.replace ?? "")) };
    } else if (!isField(item)) {
      const now = shownWords(item)!, said = change.say ?? values.say ?? values.text, own = item.kind === "note" ? "note" : item.kind === "heading" ? "heading" : "say";
      const { text: _text, say: _say, ...rest } = values, wanted: JsonObject = { ...now, ...rest, ...(said === undefined ? {} : { [own]: said }) };
      for (const key of Object.keys(wanted)) if (wanted[key] === null) delete wanted[key];
      delete wanted.when; delete wanted.width;
      if (!Object.keys(rest).length && said === undefined) next = { ...item };
      // A picture that stays is kept as it is stored: it may be one of the organization's own files.
      else if (item.kind === "image" && wanted.picture === now.picture && said === undefined) next = { ...without(item, ["alt"]), ...pick(wanted, ["alt"]) };
      else if (wanted.block) next = fail("this is changed in the editor: here it can be moved, shown on a rule or removed.");
      // Another kind of line than it was says so by what it is written as.
      else next = { ...pick(item, ["id", "when", "conditions", "width", "audience"]), ...(shownLine(wanted, { script: isScript }) || fail("say what it shows: say, note, heading, picture or widget.")) };
    } else {
      const wanted: JsonObject = { ...values, ...(change.say === undefined ? {} : isScript ? { ask: change.say } : { label: change.say }) };
      const cleared = Object.keys(wanted).filter((key) => wanted[key] === null);
      for (const key of cleared) delete wanted[key];
      const base: JsonObject = { ...item };
      // Another kind of answer on a call: how the last one was typed goes with it.
      if (wanted.answer !== undefined) { delete base.input; const { multiline: _multiline, ...look } = asObject(base.presentation); if (Object.keys(look).length) base.presentation = look; else delete base.presentation; }
      const made = lineFrom({ ...base, ...wanted }, item);
      next = { ...base, ...made, ...(wanted.writes === undefined && cleanText(item.writes) ? { writes: item.writes } : {}) };
      // Only what was named changes: what a new line would have been given by default stays as it is.
      for (const key of Object.keys(next)) if (!(key in item) && !(key in wanted) && !["kind", "label", "writes", "options", "required", "presentation", "input", "placeholder", "description"].includes(key)) delete next[key];
      for (const key of cleared) delete next[key];
      if (next.kind !== item.kind && !["select", "multi_select", "choice_group"].includes(cleanText(next.kind))) delete next.options;
      // An answer that stays keeps its value, its look and where it goes.
      const was = asArray(item.options).map(asObject);
      if (Array.isArray(next.options)) next.options = next.options.map(asObject).map((option) => ({ ...option, ...without(was.find((old) => cleanText(old.label) === cleanText(option.label)) || was.find((old) => cleanText(old.value) === cleanText(option.value)) || {}, ["label", ...Object.keys(option).filter((key) => key !== "value")]) }));
      declare(definition, next);
    }
    at.section.items[at.at] = place({ ...next, id: item.id }, moved, isScript) as Line;
  };

  const apply = (change: JsonObject, index: number) => {
    const op = cleanText(change.op), createdId = (id: unknown) => created.push({ change: index + 1, id: cleanText(id) });
    if (op === "add_page") {
      const named = cleanText(change.page), values = asObject(change.values);
      if (named && (!/^[a-z][a-z0-9_]{0,59}$/i.test(named) || steps().some((step) => cleanText(step.id) === named))) fail(`"${named}" cannot be the new page's id: it is taken, or not letters, numbers and _.`);
      const id = named || FMDocModel.generateId("page");
      const step: JsonObject = { id, title: cleanText(change.title) || cleanText(values.title), audience: ["internal"], sections: [{ id: `${id}_1`, title: "", items: asArray(change.lines).map((line) => newLine(asObject(line))) }], ...pageValues(values) };
      const beside = cleanText(change.after) || cleanText(change.before);
      steps().splice(beside ? steps().indexOf(pageBy(beside)) + (change.after ? 1 : 0) : steps().length, 0, step);
      opened.add(step);
      createdId(id);
    } else if (op === "set_page") {
      const step = pageBy(change.page), values = pageValues({ ...asObject(change.values), ...(change.title !== undefined ? { title: change.title } : {}) });
      if (!Object.keys(values).length) fail("say what to set on the page (title, audience, when).");
      if ("when" in values) place(step, { when: values.when }, isScript);
      for (const [key, value] of Object.entries(values)) if (value === null) delete step[key]; else if (key !== "when") step[key] = value;
    } else if (op === "remove_page") {
      const step = pageBy(change.page);
      if (steps().length < 2) fail("a workflow keeps at least one page.");
      // What led to it goes on to where it went, as when it is removed on the map.
      graph().removeStep(cleanText(step.id));
    } else if (op === "move_page") {
      const step = pageBy(change.page), beside = pageBy(change.after || change.before);
      if (step === beside) fail("name another page to put it beside.");
      steps().splice(steps().indexOf(step), 1);
      steps().splice(steps().indexOf(beside) + (change.after ? 1 : 0), 0, step);
    } else if (op === "route") {
      const at = cleanText(change.id) || cleanText(change.option) ? questionBy(change) : null, step = at?.step || pageBy(change.page), id = cleanText(step.id), to = target(change);
      if (!at && !isScript && to.step && graph().loops(id, to.step)) fail("that page comes earlier: a document is filled in once, forward.");
      if (at) {
        const { answers } = at.item ? answersIn(at.item) : { answers: [] };
        if (!answers.length) fail("only a question with one answer picked from a list decides where to go.");
        lead(step, at.item!, answerAt(answers, change.option), to);
      } else if (cleanText(change.when)) {
        const when = `{{ ${plainRule(change.when)} }}`, same = graph().exits(id).find((exit) => exit.kind === "rule" && whenOf({ when: exit.when, conditions: exit.conditions }).replace(/\s/g, "") === plainRule(when).replace(/\s/g, ""));
        if (to.outcome) fail("a rule goes to a page or the end: give an answer the outcome instead.");
        if (isScript && !workflowLines().ruleOf(when)) fail(`"${plainRule(when)}" is not a rule a call can follow: compare one answer, such as params.need == 'repair'.`);
        if (!to.step && !to.end) { if (same) graph().removeExit(id, same.id); }
        else { const exit = same?.id || graph().addRule(id); graph().setRule(id, exit, when); graph().connect(id, exit, to); }
      } else {
        if (to.outcome) fail("an answer ends the call with an outcome: name the question's id and its option.");
        graph().connect(id, "next", to);
      }
    } else if (op === "add_choice" || op === "set_choice" || op === "remove_choice") {
      const { step, item } = questionBy(change);
      if (!item || !(asArray(answersIn(item).home.options).length || ["select", "multi_select", "choice_group"].includes(cleanText(item.kind)))) fail("only a question with answers to pick from has them.");
      const { home, answers } = answersIn(item!), key = home === item ? "value" : "id", said = pick(change, ["label", "description", "icon"]);
      let index = cleanText(change.choice) || op !== "add_choice" ? answerAt(answers, change.choice) : answers.length - 1;
      if (op === "add_choice") {
        const label = cleanText(change.label) || fail("say the answer's words as label."), taken = new Set(answers.map((answer) => cleanText(answer.value || answer.id))), base = slug(label) || "option";
        if (answers.some((answer) => cleanText(answer.label).toLowerCase() === label.toLowerCase())) fail(`"${label}" is already one of its answers.`);
        let value = base;
        for (let n = 2; taken.has(value); n++) value = `${base}_${n}`;
        answers.splice(++index, 0, { [key]: value, ...said, label });
      } else if (op === "remove_choice") {
        if (answers.length < 2) fail("a question keeps at least one answer: remove the question instead.");
        answers.splice(index, 1);
      } else answers[index] = { ...answers[index], ...said };
      home.options = answers;
      if (op !== "remove_choice" && (cleanText(change.to) || cleanText(change.outcome))) lead(step, item!, index, target(change));
    } else if (op === "outcome") {
      if (!isScript) fail("only a call script ends with an outcome.");
      const known = outcomeBy(cleanText(change.outcome)), label = cleanText(change.label).slice(0, 80);
      if (!known) graph().addOutcome(cleanText(change.outcome).slice(0, 80) || label);
      else if (change.remove === true) graph().removeOutcome(known);
      else if (label) definition.outcomes = asArray(definition.outcomes).map(asObject).map((outcome) => cleanText(outcome.id) === known ? { ...outcome, label } : outcome);
    } else if (op === "set_layout") {
      const layout = WORKFLOW_LAYOUTS.find((entry) => entry === cleanText(change.layout)) || fail(`layout is one of ${WORKFLOW_LAYOUTS.join(", ")}.`);
      definition.layout = layout;
      delete definition.style;
    } else if (op === "add") {
      const page = cleanText(change.page) ? pageBy(change.page) : null;
      if (!page && !isBeside(change) && steps().length > 1) fail("say where: before or after a line, or page.");
      const { op: _op, page: _page, before: _before, after: _after, id: _id, lines: _lines, field, values: _values, ...own } = change;
      const wanted = asArray(change.lines).length ? asArray(change.lines).map(asObject) : [Object.keys(asObject(field)).length ? asObject(field) : own];
      const lines = wanted.map(newLine);
      put(lines, change, page);
      lines.forEach((line) => createdId(line.id));
    } else if (op === "set") {
      const at = lineBy(change.id), values = asObject(change.values);
      if (at.item) return setLine(at, change);
      const next: JsonObject = { ...at.section, ...pick(values, ["title", "description"]) };
      for (const key of Object.keys(values)) if (values[key] === null) { if (key === "title") next.title = ""; else if (key !== "id" && key !== "items") delete next[key]; }
      Object.assign(at.section, next);
      if (values.description === null) delete at.section.description;
      place(at.section, { ...(values.when === undefined ? {} : { when: values.when }) }, isScript);
    } else if (op === "remove") {
      const at = lineBy(change.id);
      if (at.item) at.section.items.splice(at.at, 1);
      else at.step.sections = (at.step.sections as LineSection[]).filter((section) => section !== at.section);
    } else if (op === "move") {
      const at = lineBy(change.id), page = cleanText(change.page) ? pageBy(change.page) : null;
      if (!at.item) fail("move its lines, or its page with move_page.");
      if (!page && !isBeside(change)) fail("say where: before or after a line, or page.");
      if ([change.before, change.after].some((id) => cleanText(id) === cleanText(change.id))) fail("name another line to put it beside.");
      const beside = isBeside(change) ? lineBy(cleanText(change.after) || cleanText(change.before)) : null;
      if (beside && !beside.item) fail("put it before or after a line, or name the page.");
      at.section.items.splice(at.section.items.indexOf(at.item!), 1);
      put([at.item!], change, page);
    } else fail(`"${op}" is not a change that can be made here.`);
  };
  changes.forEach((change, index) => {
    try { apply(change, index); } catch (error) { throw new Error(`Change ${index + 1}: ${(error instanceof Error ? error.message : String(error)).replace(/\s*Nothing was saved\.$/, "")} Nothing was saved.`); }
  });
  graph().tidyNext();
  return { definition, created };
}
const pick = (value: JsonObject, keys: string[]) => Object.fromEntries(keys.filter((key) => value[key] !== undefined && value[key] !== null && value[key] !== "").map((key) => [key, value[key]]));
const without = (value: JsonObject, keys: string[]) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
function pageValues(values: JsonObject): JsonObject {
  const { title, audience, when, next } = values;
  return { ...(title !== undefined ? { title: cleanText(title).slice(0, 300) } : {}), ...(audience !== undefined ? { audience: asArray(audience).map(cleanText).filter(Boolean) } : {}), ...(when !== undefined ? { when: when === null || when === "" ? null : cleanText(when) } : {}), ...(next !== undefined ? { next } : {}), ...pick(values, ["description", "preview"]) };
}

/** A workflow that lists its answers (its contract) lists a new field's too, or it could not be published. */
function declare(definition: JsonObject, item: JsonObject) {
  const [root, key] = cleanText(item.writes).split("."), contract = asObject(definition.contract);
  if (!key || (root !== "params" && root !== "outputs")) return;
  const side = asObject(contract[root]), name = key.split("[")[0]!;
  if (Object.keys(side).length && !side[name]) definition.contract = { ...contract, [root]: { ...side, [name]: { type: ["number", "currency", "percent"].includes(cleanText(item.kind)) ? "number" : cleanText(item.kind) === "boolean" ? "boolean" : cleanText(item.kind) === "widget" ? "object" : root === "outputs" ? { signature: "signature", payment: "payment", choice_group: "select" }[cleanText(item.kind)] || "object" : "string", label: cleanText(item.label) || name } } };
}
/** The answers the workflow keeps already, so a new one gets a name of its own. */
export const answersOf = (definition: JsonObject) => new Set(readPages(definition).flatMap(linesOf).map((line) => cleanText(line.writes)).filter(Boolean));

const NOT_A_SETTING = ["op", "id", "page", "before", "after", "say", "find", "replace", "lines", "field", "values", "note", "picture", "divider", "do", "layout", "ask", "answer"];
/** A document workflow's line: what is only shown, or a field `{ kind, label, writes?, options?, ... }` given an answer key when it has none. */
export function workflowLine(definition: JsonObject): LineSource {
  const used = answersOf(definition);
  return (value) => {
    const shown = shownLine(value);
    if (shown) return shown;
    const kind = workflowItemKind(cleanText(value.kind));
    if (!kind || kind.surface !== "documents") throw new Error(`"${cleanText(value.kind) || "(none)"}" is not a kind of field.`);
    const item: JsonObject = { ...value, kind: kind.id };
    for (const key of NOT_A_SETTING) delete item[key];
    for (const key of Object.keys(item)) if (item[key] === undefined || item[key] === null) delete item[key];
    if (Array.isArray(item.options)) item.options = asArray(item.options).map((option) => typeof option === "string" ? { value: slug(option), label: option } : { ...asObject(option), value: cleanText(asObject(option).value) || slug(cleanText(asObject(option).label)) });
    if (!cleanText(item.writes) && kind.writes !== "none") {
      const base = `${kind.writes === "outputs" ? "outputs" : "params"}.${slug(cleanText(item.label)) || kind.id}`;
      let writes = base, n = 2;
      while (used.has(writes)) writes = `${base}_${n++}`;
      item.writes = writes;
    }
    used.add(cleanText(item.writes));
    return item;
  };
}
const slug = (label: string) => { const key = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40); return key && !/^[a-z]/.test(key) ? `q_${key}` : key; };

/**
 * A whole definition written by the model, over the one that was there: every page is the lines it wrote, and a line it
 * kept (the same id, answer or words on the same page) keeps its id and the look the model is not told about.
 */
export function adoptPages(next: JsonObject, before: JsonObject): JsonObject {
  const was = new Map(readPages(before).map((page) => [page.id, linesOf(page)]));
  return { ...next, steps: asArray(next.steps).map(asObject).map((written) => {
    const old = [...(was.get(cleanText(written.id)) || [])], { design: _design, ...rest } = written;
    const items = [...asArray(written.items), ...asArray(written.sections).flatMap((section) => asArray(asObject(section).items))];
    const step = items.length || cleanText(written.kind) || !written.design ? rest : workflowLines().page(written);
    const keep = (value: unknown) => {
      const item = asObject(value), words = workflowLines().words(item);
      const at = [(line: Line) => cleanText(item.id) === line.id, (line: Line) => Boolean(cleanText(item.writes)) && cleanText(item.writes) === cleanText(line.writes), (line: Line) => Boolean(words) && item.kind === line.kind && words === workflowLines().words(line)]
        .map((same) => old.findIndex(same)).find((index) => index >= 0);
      const line = at === undefined ? null : old.splice(at, 1)[0]!;
      return line ? { ...(line.kind === item.kind ? pick(line, ["presentation"]) : {}), ...item, id: cleanText(item.id) || line.id } : item;
    };
    return { ...step, ...(Array.isArray(step.items) ? { items: step.items.map(keep) } : {}), ...(Array.isArray(step.sections) ? { sections: step.sections.map(asObject).map((section) => Array.isArray(section.items) ? { ...section, items: section.items.map(keep) } : section) } : {}) };
  }) };
}
