// A template's formula in plain English, with the steps that lead to its value and what each could be instead.
// Deterministic: no language model. Anything it cannot break into steps still gets an honest sentence; a key, a path
// or a formula is never shown.

import { asObject } from "../../agents/util.js";
import type { JsonObject } from "../../platform/storage.js";
import { FMDocModel } from "../schemas.js";
import { bare, childrenOf, parse, print, type Ast, type VariableContext } from "./expression.js";
import { AGREEMENT_FIELDS, capital, DOC_FIELDS, inSentence, listWords, lowered, PROJECT_DOCUMENT_FIELDS, type VariableField } from "./fields.js";
import {
  AGREEMENT_PICKS, calculationFields, contactLabel, documentChoiceLabel, documentFields, documentTypeLabel, refField, refInternal, refTitle, type Ref, type VariableCatalog
} from "./references.js";
import { defaultFormats, formatChoices, presenceOf, readValue, sameFormats, valuesIn, writeValue, type ValueFormat, type ValueShape } from "./value.js";

export type StepChoice = { id: string; label: string; hint?: string; sample?: string | null; selected: boolean; internal?: boolean };
export type Step = { id: string; label: string; value: string; hint?: string; choices: StepChoice[] };
export type Part = { at: string; title: string; sample: string | null; internal: boolean };
export type Described = {
  expr: string;
  /** value: one thing with steps. choice: one thing or another. text: words around values. math: worked out. fixed: only words. other: described, not editable by hand. */
  kind: "value" | "choice" | "text" | "math" | "fixed" | "other";
  title: string;
  summary: string;
  sample: string | null;
  /** For the company only, in a document the customer sees. */
  internal: boolean;
  /** This person may not see the field it prints. */
  hidden: boolean;
  steps: Step[];
  format: { value: string; choices: StepChoice[] } | null;
  /** What prints when there is nothing. `text` is null when nothing was said (it prints blank). */
  empty: { text: string | null; instead: string[] } | null;
  /** The values it is made of; each opens on its own with `at`. */
  parts: Part[];
  /** Words written in it that can be changed. */
  texts: Array<{ at: string; label: string; text: string }>;
};

const WORD: Record<string, [string, string]> = {
  sum: ["", ", added up"], count: ["the number of ", ""], length: ["the number of ", ""], round: ["", ", rounded"], floor: ["", ", rounded down"], ceil: ["", ", rounded up"], abs: ["", ", without its sign"],
  first: ["the first of ", ""], last: ["the last of ", ""], join: ["", ", as a list"], days_since: ["the days since ", ""], hours_since: ["the hours since ", ""]
};
const MATH: Record<string, string> = { "+": "plus", "-": "minus", "*": "times", "/": "divided by", "%": "divided by (what is left over)" };
const COMPARE: Record<string, string> = { "==": "is", "!=": "is not", "<": "is less than", ">": "is more than", "<=": "is at most", ">=": "is at least" };
const quoted = (text: string) => /^[\s_]+$/.test(text) && text.trim() ? "a line to write on" : `“${text.trim() || text}”`;
const isBlank = (value: unknown) => value === null || value === undefined || value === "" || (typeof value === "string" && !value.trim());
const short = (text: string, most = 64) => text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text;

export type DescribeScope = { catalog: VariableCatalog; context: VariableContext; /** A sample job, for what each value looks like. */ sample: JsonObject };

export function sampleOf(expr: string, { sample }: DescribeScope): string | null {
  const value = FMDocModel.evaluateSafe(expr, sample, undefined);
  if (isBlank(value) || (typeof value === "number" && !Number.isFinite(value))) return null;
  if (Array.isArray(value)) return value.length ? `${value.length} ${value.length === 1 ? "row" : "rows"}` : null;
  if (typeof value === "object") return null;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return short(String(value), 120);
}

/** "this change order", "your company": who a value belongs to, inside a sentence. */
const thisDocument = (catalog: VariableCatalog) => catalog.documentType && catalog.documentType !== "generic" ? `this ${lowered(documentTypeLabel(catalog.documentType, catalog))}` : "this document";

function formatted(title: string, formats: ValueFormat[]) {
  const name = formats.find((entry) => entry.name === "first_name" || entry.name === "last_name")?.name;
  return name ? title.replace(/(full )?name$/i, name === "first_name" ? "first name" : "last name").replace(/^./, (letter) => letter.toUpperCase()) : title;
}
export const valueTitle = (value: ValueShape, { catalog, context }: DescribeScope) => formatted(refTitle(value.ref, catalog, context), value.formats);

/** Where a value comes from, as a sentence: "Phone of the primary contact on the project". */
function whereFrom(value: ValueShape, scope: DescribeScope): string {
  const { catalog, context } = scope, ref = value.ref, field = refField(ref, catalog, context), label = formatted(field.label, value.formats), project = lowered(catalog.words.project);
  if (field.hidden) return "Ask someone who can see it to change it";
  switch (ref.on) {
    case "contact": return `${label} of the ${ref.which === "primary" ? lowered(catalog.words.primaryContact) : ref.which === "first" ? `first ${lowered(catalog.words.contact)}` : ref.which.role.toLowerCase()} on the ${project}`;
    case "project": return ref.field === "customer_name" ? `Name of the customer on the ${project}` : `${label} ${field.custom ? "on" : "of"} the ${project}`;
    case "company": return `${label} of your ${lowered(catalog.words.company)}`;
    case "agreement": {
      const pick = agreementPick(context), which = pick.id ? `the ${inSentence(pick.label)} on the ${project}` : `the main agreement on the ${project}`;
      if (ref.field === "contract_title") return `${label} of ${which}`;
      return pick.id ? `${label} for ${which}, with its change orders` : `${label}, for everything agreed on the ${project}`;
    }
    case "project_document": return `${label} of the ${inSentence(documentChoiceLabel(ref.which, catalog))} on the ${project}`;
    case "document": return field.hint || `Filled in on ${thisDocument(catalog)}`;
    case "calculation": { const formula = parse(context.computed[ref.field]); return formula ? `Worked out: ${phrase(formula, scope, 1)}` : "Worked out by this template"; }
    case "doc": return `${label} of ${thisDocument(catalog)}`;
    case "answer": return `Given when ${thisDocument(catalog)} is completed`;
    case "row": return ref.field ? `${label} of each ${inSentence(listWords(ref.list).one)}${listTitle(ref.list, scope) ? ` in ${quoted(listTitle(ref.list, scope))}` : ""}` : `Each ${inSentence(listWords(ref.list).one)}`;
    case "row_number": return "Counts up from the first one in the list";
    case "today": return "The day it is opened or sent";
  }
}
const listTitle = (list: string, { catalog, context }: DescribeScope) => list ? refField({ on: "document", field: list }, catalog, context).label : "";
export const agreementPick = (context: VariableContext) => AGREEMENT_PICKS.find((pick) => pick.id === String(asObject(context.params.account).pick || "")) || AGREEMENT_PICKS[0];

/** A formula as part of a sentence. Never a key: what it does not know it calls a calculation. */
function phrase(ast: Ast, scope: DescribeScope, depth = 0): string {
  if (depth > 6) return "more";
  const say = (node: Ast) => phrase(node, scope, depth + 1);
  const value = readValue(ast, scope.context);
  if (value) return `${inSentence(valueTitle(value, scope))}${!isBlank(value.empty) && depth < 2 && typeof value.empty === "string" ? ` (or ${quoted(value.empty)})` : ""}`;
  switch (ast.type) {
    case "literal": return isBlank(ast.value) ? "nothing" : typeof ast.value === "string" ? quoted(ast.value) : ast.value === true ? "yes" : ast.value === false ? "no" : String(ast.value);
    case "format": return say(ast.input);
    case "unary": return ast.op === "!" ? `not ${say(ast.operand)}` : `minus ${say(ast.operand)}`;
    case "binary": return MATH[ast.op] ? `${say(ast.left)} ${MATH[ast.op]} ${say(ast.right)}` : condition(ast, scope, depth + 1);
    case "ternary": return `${say(ast.consequent)} when ${condition(ast.test, scope, depth + 1)}, otherwise ${say(ast.alternate)}`;
    case "mapchain": {
      const last = ast.chain.filter((part) => part.kind === "member").map((part) => (part as { property: string }).property).join("."), list = readValue(ast.object, scope.context);
      if (!list) return "every line";
      const name = list.ref.on === "document" ? list.ref.field : "", words = listWords(name), title = valueTitle(list, scope);
      return last ? `every ${inSentence(words.one)}’s ${inSentence(refField({ on: "row", as: "", list: name, field: last }, scope.catalog, scope.context).label)} in ${quoted(title)}` : `every ${inSentence(words.one)} in ${quoted(title)}`;
    }
    case "call": {
      const words = WORD[ast.name];
      if (words && ast.args[0]) return `${words[0]}${say(ast.args[0])}${words[1]}`;
      if (ast.name === "coalesce") return ast.args.filter((arg) => !(arg.type === "literal" && isBlank(arg.value))).map(say).join(", or ");
      // The words it prints, with each value named where it goes.
      if (ast.name === "concat") return ast.args.some((arg) => arg.type === "literal" && !isBlank(arg.value)) ? `“${ast.args.map((arg) => arg.type === "literal" ? String(arg.value ?? "") : `[${say(arg)}]`).join("").trim()}”` : ast.args.filter((arg) => arg.type !== "literal").map(say).join(" then ");
      if (ast.name === "min" || ast.name === "max") return `the ${ast.name === "min" ? "smaller" : "larger"} of ${ast.args.map(say).join(" and ")}`;
      if (ast.name === "filter_by" && ast.args[0]) return `some of ${say(ast.args[0])}`;
      if (ast.name === "if" && ast.args.length === 3) return say({ type: "ternary", test: ast.args[0]!, consequent: ast.args[1]!, alternate: ast.args[2]! });
      if (ast.name === "not_empty" || ast.name === "contains") return condition(ast, scope, depth + 1);
    }
  }
  return fromParts(ast, scope);
}
/** What cannot be put in a sentence is still named by what it uses. */
function fromParts(ast: Ast, scope: DescribeScope): string {
  const names = [...new Set(valuesIn(ast, scope.context).map((part) => inSentence(valueTitle(part.value, scope))))];
  return names.length ? `a calculation from ${names.slice(0, 4).join(", ")}${names.length > 4 ? " and more" : ""}` : "a calculation";
}

function condition(ast: Ast, scope: DescribeScope, depth = 0): string {
  if (depth > 6) return "something else is true";
  const name = (node: Ast) => { const value = readValue(node, scope.context); return value ? quoted(valueTitle(value, scope)) : phrase(node, scope, depth + 1); };
  if (ast.type === "binary") {
    if (ast.op === "&&" || ast.op === "||") return `${condition(ast.left, scope, depth + 1)} ${ast.op === "&&" ? "and" : "or"} ${condition(ast.right, scope, depth + 1)}`;
    const present = presenceOf(ast);
    if (present) return `${name(present)} is filled in`;
    if (ast.right.type === "literal" && ast.right.value === true) return ast.op === "==" ? condition(ast.left, scope, depth + 1) : `not ${condition(ast.left, scope, depth + 1)}`;
    if (ast.op === "==" && ast.right.type === "literal" && isBlank(ast.right.value)) return `${name(ast.left)} is empty`;
    if (COMPARE[ast.op]) return `${name(ast.left)} ${COMPARE[ast.op]} ${phrase(ast.right, scope, depth + 1)}`;
  }
  if (ast.type === "unary" && ast.op === "!") {
    if (ast.operand.type === "call" && ast.operand.name === "not_empty" && ast.operand.args[0]) return `${name(ast.operand.args[0])} is empty`;
    const inner = readValue(ast.operand, scope.context);
    return inner ? refField(inner.ref, scope.catalog, scope.context).type === "yes_no" ? `${quoted(valueTitle(inner, scope))} is off` : `${name(ast.operand)} is empty` : `it is not true that ${condition(ast.operand, scope, depth + 1)}`;
  }
  if (ast.type === "call" && ast.name === "not_empty" && ast.args[0]) return `${name(ast.args[0])} is filled in`;
  if (ast.type === "call" && ast.name === "contains" && ast.args.length === 2) return `${name(ast.args[0]!)} includes ${phrase(ast.args[1]!, scope, depth + 1)}`;
  const value = readValue(ast, scope.context);
  if (!value) return ast.type === "literal" ? ast.value ? "always" : "never" : phrase(ast, scope, depth + 1);
  const field = refField(value.ref, scope.catalog, scope.context);
  return field.type === "yes_no" ? `${quoted(field.label)} is on` : `${quoted(valueTitle(value, scope))} is filled in`;
}

/** A condition on its own: when something shows. */
export function describeCondition(expr: unknown, scope: DescribeScope): string {
  const ast = parse(expr);
  return ast ? capital(condition(ast, scope)) : "A rule that cannot be read";
}

const fits = (field: VariableField) => !field.hidden;
/** The fields a step offers: what can be printed, and always the one it is on. */
function fieldChoices(fields: VariableField[], ref: Ref, scope: DescribeScope, make: (key: string) => Ref): StepChoice[] {
  const current = refField(ref, scope.catalog, scope.context), listed = fields.filter((field) => fits(field) && !field.unlisted && field.type !== "record" && field.type !== "list");
  const all = listed.some((field) => field.key === current.key) ? listed : [current, ...listed];
  return all.map((field) => {
    const next = make(field.key);
    return { id: field.key, label: field.label, ...(field.hint ? { hint: field.hint } : {}), sample: sampleOf(print(writeValue({ ref: next, own: false, fallbacks: [], formats: defaultFormats(field.type, next), empty: null })), scope), selected: field.key === current.key, ...(scope.catalog.customerFacing && refInternal(next, scope.catalog, scope.context) ? { internal: true } : {}) };
  });
}

export function stepsOf(value: ValueShape, scope: DescribeScope): Step[] {
  const { catalog, context } = scope, ref = value.ref, field = refField(ref, catalog, context);
  if (field.hidden) return [];
  const project = `The ${lowered(catalog.words.project)}`;
  const from = (label: string, hint?: string): Step => ({ id: "from", label: "From", value: label, ...(hint ? { hint } : {}), choices: [] });
  const shows = (fields: VariableField[], make: (key: string) => Ref): Step => ({ id: "field", label: "Shows", value: field.label, ...(field.hint ? { hint: field.hint } : {}), choices: fieldChoices(fields, ref, scope, make) });
  const which = (id: string, label: string, choices: StepChoice[]): Step => { const selected = choices.find((choice) => choice.selected); return { id, label, value: selected?.label || "", ...(selected?.hint ? { hint: selected.hint } : {}), choices }; };
  switch (ref.on) {
    case "contact": {
      const current = typeof ref.which === "object" ? ref.which.role : "", roles = [...new Set([...catalog.roles, ...(current ? [current] : [])])];
      return [from(project), which("who", "Who", [
        { id: "primary", label: capital(lowered(catalog.words.primaryContact)), hint: `The ${lowered(catalog.words.customer)}`, selected: ref.which === "primary" },
        { id: "first", label: `First ${lowered(catalog.words.contact)}`, hint: `The first one on the ${lowered(catalog.words.project)}`, selected: ref.which === "first" },
        ...roles.map((role) => ({ id: `role:${role}`, label: capital(role), hint: `The ${lowered(catalog.words.contact)} with that role on the ${lowered(catalog.words.project)}`, selected: role === current }))
      ]), shows(catalog.contact, (key) => ({ ...ref, field: key }))];
    }
    case "project": return [from(project), shows(ref.field.startsWith("measurements.") ? catalog.measurements.map((entry) => ({ ...entry, key: `measurements.${entry.key}` })) : catalog.project, (key) => ({ on: "project", field: key }))];
    case "company": return [from(`Your ${lowered(catalog.words.company)}`), shows(catalog.company, (key) => ({ on: "company", field: key }))];
    case "agreement": {
      const pick = agreementPick(context);
      return [from(project), { id: "kind", label: "Document", value: "The signed agreement", choices: [] }, which("agreement", "Which one", AGREEMENT_PICKS.map((entry) => ({ ...entry, selected: entry.id === pick.id }))), shows(AGREEMENT_FIELDS, (key) => ({ on: "agreement", field: key }))];
    }
    case "project_document": {
      const choose = (signed: boolean, order: "latest" | "first") => ({ id: `${order}${signed ? ":signed" : ""}`, label: `${order === "latest" ? "Latest" : "First"}${signed ? " signed" : ""}`, selected: ref.which.signed === signed && ref.which.order === order });
      const types = catalog.documentTypes.some((type) => type.id === ref.which.type) || !ref.which.type ? catalog.documentTypes : [...catalog.documentTypes, { id: ref.which.type, label: documentTypeLabel(ref.which.type, catalog), internal: false }];
      return [from(project), which("kind", "Document", types.map((type) => ({ id: type.id, label: type.label, selected: type.id === ref.which.type, ...(type.internal && catalog.customerFacing ? { internal: true } : {}) }))),
        which("which", "Which one", [choose(true, "latest"), choose(false, "latest"), choose(true, "first"), choose(false, "first")]), shows(PROJECT_DOCUMENT_FIELDS, (key) => ({ ...ref, field: key }))];
    }
    case "document": return [from(capital(thisDocument(catalog))), shows(documentFields(context), (key) => ({ on: "document", field: key }))];
    case "calculation": return [from(capital(thisDocument(catalog)), "Worked out by this template"), shows(calculationFields(context), (key) => ({ on: "calculation", field: key }))];
    case "doc": return [from(capital(thisDocument(catalog))), shows(DOC_FIELDS, (key) => ({ on: "doc", field: key }))];
    case "row": return [from(`Each ${inSentence(listWords(ref.list).one)}`, listTitle(ref.list, scope) ? `In ${quoted(listTitle(ref.list, scope))}` : undefined), shows(listWords(ref.list).fields, (key) => ({ ...ref, field: key }))];
    case "answer": return [from(capital(thisDocument(catalog)), "Given when it is completed"), { id: "field", label: "Shows", value: field.label, choices: [] }];
    default: return [from(field.label)];
  }
}

function formatOf(value: ValueShape, scope: DescribeScope): Described["format"] {
  const field = refField(value.ref, scope.catalog, scope.context), choices = formatChoices(field.type, value.ref);
  if (field.hidden || choices.length < 2) return null;
  const selected = choices.find((choice) => sameFormats(choice.formats, value.formats));
  const listed = (selected ? choices : [{ id: "as_is", label: "As it is now", formats: value.formats }, ...choices]).map((choice) => ({
    id: choice.id, label: choice.label, sample: sampleOf(print(writeValue({ ...value, formats: choice.formats, empty: null })), scope), selected: selected ? choice === selected : choice.id === "as_is"
  }));
  return { value: listed.find((choice) => choice.selected)!.label, choices: listed };
}

const usesInternal = (ast: Ast, scope: DescribeScope) => scope.catalog.customerFacing && valuesIn(ast, scope.context).some((part) => refInternal(part.value.ref, scope.catalog, scope.context));
const usesHidden = (ast: Ast, scope: DescribeScope) => valuesIn(ast, scope.context).some((part) => refField(part.value.ref, scope.catalog, scope.context).hidden);

/** The words a formula prints itself, each with when it does. */
function textsIn(ast: Ast, scope: DescribeScope): Described["texts"] {
  const found: Described["texts"] = [];
  const visit = (node: Ast, at: string, label: string) => {
    if (readValue(node, scope.context)) return;
    if (node.type === "literal") { if (typeof node.value === "string" && (node.value.trim() || label !== "Words")) found.push({ at, label, text: node.value }); return; }
    const deeper = (child: Ast, index: number, words: string) => visit(child, at ? `${at}.${index}` : String(index), words);
    if (node.type === "ternary") { const when = condition(node.test, scope); deeper(node.consequent, 1, `When ${when}`); deeper(node.alternate, 2, "Otherwise"); }
    else if (node.type === "call" && node.name === "concat") node.args.forEach((arg, index) => deeper(arg, index, "Words"));
    else if (node.type === "format") deeper(node.input, 0, label);
  };
  if (ast.type !== "literal") visit(ast, "", "Words");
  return found;
}

function titleOf(ast: Ast, scope: DescribeScope): string {
  const parts = [...new Set(valuesIn(ast, scope.context).map((part) => valueTitle(part.value, scope)))];
  if (ast.type === "ternary") {
    const shown = [ast.consequent, ast.alternate].map((arm) => ({ arm, names: valuesIn(arm, scope.context) }));
    const named = shown.find((entry) => entry.names.length);
    if (named) return titleOf(named.arm, scope);
    const words = shown.map((entry) => entry.arm).filter((arm): arm is Extract<Ast, { type: "literal" }> => arm.type === "literal" && !isBlank(arm.value)).map((arm) => quoted(short(String(arm.value), 24)));
    if (words.length) return words.join(" or ");
  }
  const value = readValue(ast, scope.context);
  if (value) return valueTitle(value, scope);
  if (ast.type === "format") return titleOf(ast.input, scope);
  if (ast.type === "call" && ast.name === "concat") return parts.length ? parts.slice(0, 2).map((part, index) => index ? inSentence(part) : part).join(" and ") + (parts.length > 2 ? " and more" : "") : "Text";
  if (parts.length === 1) return `Calculated from ${inSentence(parts[0]!)}`;
  if (ast.type === "literal") return "Text";
  return parts.length ? "Calculated amount" : "Calculation";
}

/** Describes one formula; `at` opens a value inside it. Null when there is nothing there. */
export function describe(expr: string, scope: DescribeScope, at = ""): Described {
  const source = bare(expr), whole = parse(source);
  const node = whole && (at ? at.split(".").reduce<Ast | undefined>((from, step) => from && childrenOf(from)[Number(step)], whole) : whole);
  const blank: Described = { expr: source, kind: "other", title: "Calculation", summary: "It can't be read, so it prints nothing", sample: null, internal: false, hidden: false, steps: [], format: null, empty: null, parts: [], texts: [] };
  if (!node) return blank;
  const text = print(node), hidden = usesHidden(node, scope), sample = hidden ? null : sampleOf(text, scope), internal = usesInternal(node, scope);
  const value = readValue(node, scope.context);
  if (value) {
    const instead = value.fallbacks.map((arm) => { const read = readValue(arm, scope.context); return read ? valueTitle(read, scope) : titleOf(arm, scope); }).filter((title, index, all) => title !== valueTitle(value, scope) && all.indexOf(title) === index);
    const field = refField(value.ref, scope.catalog, scope.context);
    const formula = value.ref.on === "calculation" ? parse(scope.context.computed[value.ref.field]) : null;
    return {
      ...blank, kind: "value", title: valueTitle(value, scope), summary: whereFrom(value, scope), sample: field.type === "image" ? null : at && !hidden ? partSample(node, value, scope) : sample, internal, hidden, steps: hidden ? [] : stepsOf(value, scope), format: formatOf(value, scope),
      empty: field.type === "image" || field.type === "list" || field.type === "record" ? null : { text: value.empty === null ? null : String(value.empty), instead },
      // What a calculation is made of is shown, and changed where the template keeps its calculations.
      parts: formula ? partsOf(formula, scope).map((part) => ({ ...part, at: "" })) : []
    };
  }
  if (node.type === "literal") return { ...blank, kind: "fixed", title: "Text", summary: isBlank(node.value) ? "Nothing is printed" : "The same words every time", sample };
  const kind = node.type === "ternary" || (node.type === "call" && node.name === "if") ? "choice" : node.type === "call" && node.name === "concat" ? "text" : "math";
  return { ...blank, kind, title: titleOf(node, scope), summary: capital(phrase(node, scope)), sample, internal, hidden, parts: partsOf(node, scope), texts: textsIn(node, scope) };
}
/** A value inside a calculation, as a person would read it: the sum holds cents, the tray says dollars. */
function partSample(ast: Ast, value: ValueShape, scope: DescribeScope) {
  const formats = value.formats.length ? value.formats : defaultFormats(refField(value.ref, scope.catalog, scope.context).type, value.ref);
  return sampleOf(sampleOf(print(ast), scope) === null ? print(ast) : print(writeValue({ ...value, formats, empty: null })), scope);
}

function partsOf(ast: Ast, scope: DescribeScope): Part[] {
  const seen = new Set<string>();
  return valuesIn(ast, scope.context).flatMap((part) => {
    const title = valueTitle(part.value, scope);
    if (seen.has(title)) return [];
    seen.add(title);
    const hidden = refField(part.value.ref, scope.catalog, scope.context).hidden === true;
    return [{ at: part.at, title, sample: hidden ? null : partSample(part.ast, part.value, scope), internal: scope.catalog.customerFacing && refInternal(part.value.ref, scope.catalog, scope.context) }];
  });
}

