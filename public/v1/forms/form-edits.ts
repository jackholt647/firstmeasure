// Changing a form a piece at a time (GP-758): the assistant's forms_change. Each change names one step, question, choice,
// price or rule by its id and leaves everything else as it is, so nothing the person built by hand can be lost by a
// rewrite. Pure: nothing is read or saved here, and what comes out is checked as the builder's own saves are.

import { asArray, asObject, cleanText, type JsonObject } from "../agents/util.js";
import { FORM_BLOCKS, formDefinitionSchema, formDraftSchema, type FormBlockKind, type FormDefinition } from "./contracts.js";

export const FORM_OPS = ["add_step", "add_question", "add_choice", "set_choice", "remove_choice", "add_price", "add_adjustment", "set", "move", "remove"] as const;

const snake = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
const unique = (wanted: string, taken: Set<string>) => {
  let name = wanted;
  for (let index = 2; taken.has(name); index += 1) name = `${wanted}_${index}`;
  return name;
};

type Working = JsonObject & { steps: JsonObject[] };
const itemsOf = (step: JsonObject) => asArray(step.items).map(asObject);
const pricingOf = (form: Working) => cleanText(asObject(form.calculation).mode) === "pricing" ? asObject(asObject(form.calculation).pricing) : null;

/** Every id of a form: its steps, questions, price options and adjustments, with where each one is. */
type Place = { kind: "step" | "question" | "price" | "adjustment"; node: JsonObject; list: JsonObject[]; step?: JsonObject };
function places(form: Working): Map<string, Place> {
  const found = new Map<string, Place>(), pricing = pricingOf(form);
  for (const step of form.steps) {
    found.set(cleanText(step.id), { kind: "step", node: step, list: form.steps });
    for (const item of step.items as JsonObject[]) found.set(cleanText(item.id), { kind: "question", node: item, list: step.items as JsonObject[], step });
  }
  if (pricing) {
    for (const option of pricing.options as JsonObject[]) if (!found.has(cleanText(option.id))) found.set(cleanText(option.id), { kind: "price", node: option, list: pricing.options as JsonObject[] });
    for (const adjustment of pricing.adjustments as JsonObject[]) if (!found.has(cleanText(adjustment.id))) found.set(cleanText(adjustment.id), { kind: "adjustment", node: adjustment, list: pricing.adjustments as JsonObject[] });
  }
  return found;
}
function at(form: Working, id: unknown, kinds?: Place["kind"][]): Place {
  const wanted = cleanText(id), all = places(form), said = [...all.values()].filter((place) => (!kinds || kinds.includes(place.kind)) && cleanText(place.node.title || place.node.label).toLowerCase() === wanted.toLowerCase());
  // By its id or answer key, or by its words when only one has them: something added earlier in the same call has no other name yet.
  const found = all.get(wanted) || [...all.values()].find((place) => place.kind === "question" && cleanText(place.node.param) === wanted) || (wanted && said.length === 1 ? said[0] : undefined);
  if (!found || kinds && !kinds.includes(found.kind)) throw new Error(`There is no ${kinds ? kinds.join(" or ") : "part"} "${wanted || "(id is missing)"}" in this form.`);
  return found;
}

/**
 * When something is shown, or a price changes: [{ question, op, value }], all of them true. The question is its id or
 * answer key (with a measured value after a dot), and a choice may be named by its words.
 */
function rules(form: Working, value: unknown): JsonObject[] {
  return asArray(value).map(asObject).map((rule) => {
    const [key, ...rest] = cleanText(rule.question || rule.param).split("."), question = at(form, key, ["question"]).node, op = cleanText(rule.op) || "eq";
    const choice = (entry: unknown) => {
      const said = cleanText(entry), option = asArray(question.options).map(asObject).find((candidate) => cleanText(candidate.value) === said) || asArray(question.options).map(asObject).find((candidate) => cleanText(candidate.label).toLowerCase() === said.toLowerCase());
      if (asArray(question.options).length && !option) throw new Error(`"${said}" is not a choice of "${cleanText(question.label)}". Its choices: ${asArray(question.options).map((candidate) => cleanText(asObject(candidate).label)).join(", ")}.`);
      return option ? cleanText(option.value) : entry;
    };
    return { param: [cleanText(question.param), ...rest].join("."), op, ...(["answered", "empty"].includes(op) ? {} : { value: Array.isArray(rule.value) ? rule.value.map(choice) : choice(rule.value) }) };
  });
}
/** Choices from their words alone, or with a description; a choice already there keeps its value. */
function choices(value: unknown, before: JsonObject[] = []) {
  const taken = new Set<string>();
  return asArray(value).map((entry) => (typeof entry === "string" ? { label: entry } : asObject(entry)) as JsonObject).map((entry) => {
    const label = cleanText(entry.label || entry.value), known = before.find((option) => cleanText(option.value) === cleanText(entry.value) || cleanText(option.label) === label);
    const key = unique(cleanText(entry.value) || cleanText(known?.value) || snake(label) || "choice", taken);
    taken.add(key);
    return { ...known, ...entry, value: key, label };
  });
}

const QUESTION_WORDS: Record<string, string> = { show_when: "visible_when", choices: "options" };
/** Sets the named fields of a part, with rules and choices in the short form they are written in. */
function setFields(form: Working, place: Place, fields: JsonObject) {
  for (const [name, value] of Object.entries(fields)) {
    const key = place.kind === "adjustment" && name === "show_when" ? "when" : QUESTION_WORDS[name] || name;
    if (["id", "param", "kind", "items"].includes(key)) throw new Error(key === "kind" ? "A question keeps its kind: add one of the other kind and remove this one." : `${key} cannot be changed.`);
    if (key === "visible_when" || key === "when") place.node[key] = rules(form, value);
    else if (key === "options") place.node.options = choices(value, asArray(place.node.options).map(asObject));
    else if (key.includes(".")) setPath(place.node, key, value);
    else if (value === null) delete place.node[key];
    else place.node[key] = value;
  }
}
function setPath(target: JsonObject, path: string, value: unknown) {
  const parts = path.split("."), last = parts.pop()!;
  let node = target;
  for (const part of parts) node = (node[part] = { ...asObject(node[part]) }) as JsonObject;
  if (value === null) delete node[last]; else node[last] = value;
}
/** Where a new or moved part goes in `list`: before or after another of them, else at the end. */
function insertion(list: JsonObject[], change: JsonObject, fallback = list.length) {
  const id = cleanText(change.before) || cleanText(change.after);
  if (!id) return fallback;
  const index = list.findIndex((entry) => [entry.id, entry.param, entry.title, entry.label].some((name) => cleanText(name).toLowerCase() === id.toLowerCase()));
  if (index < 0) throw new Error(`"${id}" is not in the same place, so nothing can go beside it.`);
  return index + (cleanText(change.before) ? 0 : 1);
}

const FORM_PATHS = /^(presentation|settings|calculation)\./;
function applyOne(form: Working, change: JsonObject, created: string[]) {
  const op = cleanText(change.op), ids = new Set(places(form).keys()), fields = asObject(change.set);
  if (op === "add_step") {
    const step: JsonObject = { id: unique(snake(cleanText(change.title)) || "step", ids), title: cleanText(change.title), description: cleanText(change.description), visible_when: rules(form, change.show_when), items: [] };
    form.steps.splice(insertion(form.steps, change), 0, step);
    created.push(cleanText(step.id));
    return;
  }
  if (op === "add_question") {
    const kind = cleanText(change.kind) as FormBlockKind;
    if (!FORM_BLOCKS[kind]) throw new Error(`kind is one of ${Object.keys(FORM_BLOCKS).join(", ")}.`);
    const beside = cleanText(change.before) || cleanText(change.after), step = beside ? at(form, beside, ["question"]).step! : cleanText(change.step) ? at(form, change.step, ["step"]).node : form.steps.at(-1)!;
    const list = step.items as JsonObject[], label = cleanText(change.label) || cleanText(fields.label), name = snake(cleanText(change.param) || label || kind).replace(/^(\d)/, "q_$1") || kind;
    const id = unique(name, ids), params = new Set(form.steps.flatMap(itemsOf).map((item) => cleanText(item.param)));
    const node: JsonObject = { id, kind, ...(FORM_BLOCKS[kind].writes ? { param: unique(name, params) } : {}), ...(label ? { label } : {}) };
    list.splice(insertion(list, change), 0, node);
    const { label: _label, ...rest } = fields;
    setFields(form, { kind: "question", node, list, step }, { ...(change.choices !== undefined ? { choices: change.choices } : {}), ...(change.show_when !== undefined ? { show_when: change.show_when } : {}), ...(change.required !== undefined ? { required: change.required === true } : {}), ...(cleanText(change.description) ? { description: cleanText(change.description) } : {}), ...rest });
    created.push(id);
    return;
  }
  if (["add_choice", "set_choice", "remove_choice"].includes(op)) {
    const question = at(form, change.id, ["question"]).node, options = asArray(question.options).map(asObject), key = cleanText(change.choice);
    const index = options.findIndex((option) => cleanText(option.value) === key || cleanText(option.label).toLowerCase() === key.toLowerCase());
    if (op === "add_choice") {
      if (!cleanText(change.label)) throw new Error("add_choice needs label: the choice's words.");
      options.splice(index < 0 ? options.length : index + 1, 0, { value: unique(snake(cleanText(change.label)) || "choice", new Set(options.map((option) => cleanText(option.value)))), label: cleanText(change.label), ...(cleanText(change.description) ? { description: cleanText(change.description) } : {}) });
    } else {
      if (index < 0) throw new Error(`"${key || "(choice is missing)"}" is not a choice of "${cleanText(question.label)}".`);
      if (op === "remove_choice") options.splice(index, 1);
      else options[index] = { ...options[index], ...(cleanText(change.label) ? { label: cleanText(change.label) } : {}), ...(change.description !== undefined ? { description: cleanText(change.description) } : {}) };
    }
    question.options = options;
    return;
  }
  if (op === "add_price" || op === "add_adjustment") {
    if (cleanText(asObject(form.calculation).mode) === "code") throw new Error("This form's estimate is custom code; it is changed in Pricing.");
    if (!pricingOf(form)) form.calculation = { mode: "pricing", pricing: { quantity: {}, options: [], adjustments: [] } };
    const pricing = pricingOf(form)!, price = op === "add_price", key = price ? "options" : "adjustments", list = pricing[key] as JsonObject[];
    const node: JsonObject = { id: unique(snake(cleanText(change.label)) || (price ? "price" : "adjustment"), ids), label: cleanText(change.label) };
    list.splice(insertion(list, change), 0, node);
    setFields(form, { kind: price ? "price" : "adjustment", node, list }, { ...(change.show_when !== undefined ? { show_when: change.show_when } : {}), ...fields });
    created.push(cleanText(node.id));
    return;
  }
  if (op === "set") {
    if (!Object.keys(fields).length) throw new Error("set needs set: the fields and their new values.");
    if (cleanText(change.id) && cleanText(change.id) !== "form") return setFields(form, at(form, change.id), fields);
    for (const [path, value] of Object.entries(fields)) {
      if (path === "calculation" && value === null) { form.calculation = null; continue; }
      if (!FORM_PATHS.test(path)) throw new Error(`On the form itself set takes presentation.*, settings.* and calculation.pricing.* (or calculation: null for no estimate); "${path}" is none of them.`);
      if (/^calculation\.pricing\.(options|adjustments)$/.test(path)) throw new Error("Prices and adjustments are changed one by one, by their ids.");
      if (path.startsWith("calculation.") && !pricingOf(form)) throw new Error("This form has no price table yet: add_price first.");
      setPath(form, path === "calculation.pricing.quantity.question" ? "calculation.pricing.quantity.param" : path, path === "calculation.pricing.quantity.question" ? at(form, value, ["question"]).node.param : value);
    }
    return;
  }
  if (op === "move") {
    const place = at(form, change.id), into = place.kind === "question" ? cleanText(change.before) || cleanText(change.after) ? at(form, change.before || change.after, ["question"]).list : change.step ? at(form, change.step, ["step"]).node.items as JsonObject[] : place.list : place.list;
    place.list.splice(place.list.indexOf(place.node), 1);
    into.splice(insertion(into, change), 0, place.node);
    return;
  }
  if (op === "remove") {
    const place = at(form, change.id);
    if (place.kind === "step" && form.steps.length === 1) throw new Error("A form keeps at least one step.");
    place.list.splice(place.list.indexOf(place.node), 1);
    if (place.kind === "price" && !place.list.length) form.calculation = null;
    return;
  }
  throw new Error(`op is one of ${FORM_OPS.join(", ")}.`);
}

/** What keeps a form from being published, in words that name the step or question. */
export function formProblems(definition: unknown) {
  const parsed = formDefinitionSchema.safeParse(definition);
  if (parsed.success) return [];
  const steps = asArray(asObject(definition).steps).map(asObject);
  return parsed.error.issues.slice(0, 14).map((issue) => {
    const step = issue.path[0] === "steps" && typeof issue.path[1] === "number" ? steps[issue.path[1]] : null, item = step && typeof issue.path[3] === "number" ? itemsOf(step)[issue.path[3]] : null;
    const where = cleanText(item?.label || item?.heading || item?.id || step?.title || step?.id) || issue.path.join(".");
    return `${where ? `${where}: ` : ""}${issue.message}`;
  });
}

/** A form with these changes made, the ids of what was added, and what is still to finish. Throws when one cannot be made. */
export function applyFormChanges(definition: FormDefinition, changes: JsonObject[]) {
  if (!changes.length) throw new Error("Say what to change.");
  const form = structuredClone(definition) as unknown as Working, created: string[] = [], before = new Set(formProblems(definition));
  for (const [index, change] of changes.entries()) {
    try { applyOne(form, change, created); }
    catch (error) { throw new Error(`Change ${index + 1} (${cleanText(change.op)}): ${error instanceof Error ? error.message : String(error)} Nothing was saved.`); }
  }
  const parsed = formDraftSchema.safeParse(form);
  if (!parsed.success) throw new Error(`${parsed.error.issues.slice(0, 6).map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")} Nothing was saved.`);
  const problems = formProblems(parsed.data), made = problems.filter((problem) => !before.has(problem));
  if (made.length) throw new Error(`That would leave the form unfinished: ${made.join("; ")} Nothing was saved.`);
  return { definition: parsed.data as FormDefinition, created, unfinished: problems };
}

const oneOf = (values: readonly string[]) => ({ type: "string", enum: [...values] });
const ruleProp: JsonObject = { type: "array", items: { type: "object", properties: { question: { type: "string" }, op: oneOf(["eq", "neq", "in", "gt", "gte", "lt", "lte", "answered", "empty"]), value: {} }, required: ["question"], additionalProperties: false } };
export const formChangesProp: JsonObject = { type: "array", items: { type: "object", properties: {
  op: oneOf(FORM_OPS), id: { type: "string" }, step: { type: "string" }, before: { type: "string" }, after: { type: "string" }, kind: oneOf(Object.keys(FORM_BLOCKS)), param: { type: "string" }, title: { type: "string" }, label: { type: "string" }, description: { type: "string" }, required: { type: "boolean" },
  choices: { type: "array", items: {} }, choice: { type: "string" }, show_when: ruleProp, set: { type: "object", additionalProperties: true }
}, required: ["op"], additionalProperties: false } };

export const FORM_CHANGES_GUIDE = `- add_step {title, description?, show_when?, before|after?}: a new screen (last unless you say where); its id comes back
- add_question {step or before|after, kind, label, description?, required?, choices? (words, or {label, description}), show_when?, set?: the kind's other fields}: a question, contact details, an appointment, a measurement, text
- add_choice {id: the question, label, description?, choice?: the one it goes after}; set_choice {id, choice, label?, description?}; remove_choice {id, choice}
- set {id, set: {field: value}}: a step's, question's, price's or adjustment's own fields (title, label, description, placeholder, required, show_when, style, min, max, unit, fields.phone.required, low_rate, high_rate, flat_low, flat_high, minimum, percent, ...)
- set {id: "form", set: {path: value}}: presentation.headline, presentation.layout, presentation.progress, presentation.submit_label, presentation.style.primary_color (with presentation.style.use_company_colors false), presentation.style.header, presentation.success.title, settings.customer_email.enabled, settings.staff.enabled, calculation.pricing.quantity.question, calculation.pricing.quantity.unit, calculation.pricing.disclaimer, calculation: null (no estimate), ...
- add_price {label, set: {low_rate, high_rate} or {flat_low, flat_high}, show_when?}; add_adjustment {label, set: {percent}, show_when}: the instant estimate, made with the first price
- move {id, before|after, or step}; remove {id}
A step or question added earlier in the same call is named by its title or label.
show_when is [{question, op, value}], all of them true: question is an earlier question's id, value the choice's words (op "in" with several). Branching: ask the deciding question first, then give each branch its own step with show_when on that question's choice. Steps with no show_when are for everyone, so a form that branches four ways is one question, four steps shown for one choice each, and shared steps such as contact details after them.`;
