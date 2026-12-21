/**
 * What a marketing design declares (docs/architecture/marketing-suite.md, "What a design declares"): what making one
 * asks for and the looks it comes in. The setup window, the editor, printing and the assistant all read this, and
 * nothing in code knows about a particular design: a new kind of piece is a new template with its own declaration.
 *
 * - Whom it is about is `metadata.marketing.made_from` (company, project, user).
 * - Its options are its params: every `media` param is a photo to choose; a param with `ask: true` is asked as well,
 *   words (`type` string or text, with `max`) or one of `choices` ([{ value, label }]).
 * - Its looks are `metadata.marketing.variants`: [{ id, name, about?, changes }]. The first is the design as drawn and
 *   changes nothing; every other is only what differs from it (CHANGE_KINDS). Fewer than two: no look is offered.
 *
 * A piece keeps its own copy, made with the look chosen (applyVariant), and the version of the design it came from.
 */
import { badRequest } from "../../platform/errors.js";
import type { JsonObject } from "../../platform/storage.js";
import { FMDocModel } from "../schemas.js";
import { list, marketingOf, obj, photoSlots, text, type MadeFrom } from "./public-data.js";

export const MAX_VARIANTS = 6, MAX_CHANGES = 400, MAX_OPTIONS = 12, MAX_WORDS = 400;
export type Change =
  | { node: string; set: JsonObject }
  | { node: string; remove: true }
  | { add: JsonObject; page?: string; before?: string; after?: string; inside?: string }
  | { page: string; set: JsonObject }
  | { param: string; set: JsonObject };
export const CHANGE_KINDS = `Each change is one of:
- { "node": id, "set": {...} }: merged into that part (frame, style, props, bind); objects merge, anything else replaces, null clears.
- { "node": id, "remove": true }: that part is left out.
- { "add": part, "inside"|"before"|"after": id }: a new part (a page id for inside puts it on that page, on top). Use { "type": "component_ref", "props": { "component": name } } to reuse a part of the design's components.
- { "page": id, "set": {...} }: merged into a page (style.fill for its background).
- { "param": key, "set": {...} }: merged into an option (a different default photo or words).`;

export type Variant = { id: string; name: string; about: string; changes: Change[] };
export type Option =
  | { key: string; kind: "photo"; label: string; role: string }
  | { key: string; kind: "words"; label: string; help: string; default: string; max: number; lines: number }
  | { key: string; kind: "choice"; label: string; help: string; default: string; choices: Array<{ value: string; label: string }> };
export type Declaration = { made_from: MadeFrom; product: string; size: string; options: Option[]; variants: Array<Pick<Variant, "id" | "name" | "about">> };

const clean = (value: unknown, max = 80) => text(value).slice(0, max);
const words = (value: unknown) => typeof value === "string" ? value : "";

/** The variants as declared, the first standing for the design itself. Never empty. */
export function variantsOf(definition: unknown): Variant[] {
  const declared = list(obj(obj(obj(definition).metadata).marketing).variants).map(obj).filter((entry) => clean(entry.id));
  if (!declared.length) return [{ id: "standard", name: "Standard", about: "", changes: [] }];
  return declared.map((entry, index) => ({ id: clean(entry.id), name: clean(entry.name) || clean(entry.id), about: clean(entry.about, 200), changes: index ? list(entry.changes).map(obj) as unknown as Change[] : [] }));
}

/** What making one asks for, in the order it is asked. */
export function optionsOf(definition: unknown): Option[] {
  const out: Option[] = [];
  for (const slot of photoSlots(definition)) out.push({ key: slot.key, kind: "photo", label: slot.label, role: slot.role });
  for (const [key, raw] of Object.entries(obj(obj(definition).params))) {
    const def = obj(raw);
    if (def.ask !== true || def.type === "media") continue;
    const label = clean(def.label) || key, help = clean(def.help, 200), choices = list(def.choices).map(obj).map((choice) => ({ value: clean(choice.value, 120), label: clean(choice.label) || clean(choice.value) })).filter((choice) => choice.value);
    if (choices.length) out.push({ key, kind: "choice", label, help, default: choices.some((choice) => choice.value === words(def.default)) ? words(def.default) : choices[0]!.value, choices });
    else out.push({ key, kind: "words", label, help, default: words(def.default).slice(0, MAX_WORDS), max: Math.min(MAX_WORDS, Math.max(1, Number(def.max) || 80)), lines: Math.min(6, Math.max(1, Number(def.lines) || (def.type === "text" ? 3 : 1))) });
  }
  return out;
}

export function declarationOf(definition: unknown): Declaration {
  const { made_from, product, size } = marketingOf(definition);
  return { made_from, product, size, options: optionsOf(definition), variants: variantsOf(definition).map(({ id, name, about }) => ({ id, name, about })) };
}

/** The values chosen for its asked options, checked; what is not given is left to the design's default. */
export function cleanValues(definition: unknown, values: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const option of optionsOf(definition)) {
    if (option.kind === "photo" || values?.[option.key] === undefined) continue;
    const value = words(values[option.key]);
    if (option.kind === "choice" && !option.choices.some((choice) => choice.value === value)) throw badRequest("marketing_choice_unknown", `"${value}" is not one of the choices for ${option.label}: ${option.choices.map((choice) => choice.label).join(", ")}.`);
    if (option.kind === "words" && value.length > option.max) throw badRequest("marketing_words_too_long", `${option.label} can be up to ${option.max} characters.`);
    if (option.kind === "words" && value.split("\n").length > option.lines) throw badRequest("marketing_words_too_long", `${option.label} can be up to ${option.lines} line${option.lines > 1 ? "s" : ""}.`);
    out[option.key] = value;
  }
  return out;
}
/** Asked options with nothing chosen yet print their defaults. */
export function valuesWithDefaults(definition: unknown, values: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const option of optionsOf(definition)) if (option.kind !== "photo") out[option.key] = values[option.key] ?? option.default;
  return out;
}

export function variantId(definition: unknown, wanted: unknown): string {
  const all = variantsOf(definition), want = clean(wanted);
  if (!want) return all[0]!.id;
  const found = all.find((entry) => entry.id === want) || all.find((entry) => entry.name.toLowerCase() === want.toLowerCase());
  if (!found) throw badRequest("marketing_variant_unknown", `This design has no look "${want}". It has: ${all.map((entry) => entry.name).join(", ")}.`);
  return found.id;
}

const isObject = (value: unknown): value is JsonObject => !!value && typeof value === "object" && !Array.isArray(value);
function merge(into: JsonObject, change: JsonObject) {
  for (const [key, value] of Object.entries(change)) {
    if (key === "id" || key === "children") continue;
    if (value === null) delete into[key];
    else into[key] = isObject(value) && isObject(into[key]) ? merge({ ...(into[key] as JsonObject) }, value) : structuredClone(value);
  }
  return into;
}

/**
 * The design as one variant looks, with what it declares left out: what a piece keeps. Every change must land, so a
 * variant that names a part no longer there is refused rather than half applied.
 */
export function applyVariant(definition: JsonObject, wanted?: unknown, { keepDeclaration = false } = {}): JsonObject {
  const out = structuredClone(definition), id = variantId(definition, wanted), variant = variantsOf(definition).find((entry) => entry.id === id)!;
  const problems: string[] = [];
  variant.changes.forEach((raw, index) => {
    const change = obj(raw), at = `${variant.name}, change ${index + 1}`;
    if (text(change.node)) {
      const found = FMDocModel.findNode(out, text(change.node)) as { node: JsonObject; parent: JsonObject | null; page: JsonObject | null; index: number } | null;
      if (!found) { problems.push(`${at}: there is no part ${text(change.node)}.`); return; }
      if (change.remove === true) { const holder = list(found.parent ? found.parent.children : found.page?.children); holder.splice(holder.indexOf(found.node), 1); return; }
      if (isObject(change.set)) merge(found.node, change.set); else problems.push(`${at}: say set or remove.`);
    } else if (isObject(change.add)) {
      const anchor = text(change.before || change.after), inside = text(change.inside), node = structuredClone(change.add);
      node.id = text(node.id) || `${id}_${index + 1}`;
      if (anchor) {
        const found = FMDocModel.findNode(out, anchor) as { parent: JsonObject | null; page: JsonObject | null; index: number } | null;
        if (!found) { problems.push(`${at}: there is no part ${anchor} to put it next to.`); return; }
        list(found.parent ? found.parent.children : found.page?.children).splice(found.index + (change.after ? 1 : 0), 0, node);
      } else {
        const page = list(out.pages).map(obj).find((entry) => text(entry.id) === inside), holder = page || (inside ? obj((FMDocModel.findNode(out, inside) as { node: JsonObject } | null)?.node) : obj(list(out.pages)[0]));
        if (!Array.isArray(holder.children)) { problems.push(`${at}: ${inside || "the first page"} cannot hold it.`); return; }
        holder.children.push(node);
      }
    } else if (text(change.page)) {
      const page = list(out.pages).map(obj).find((entry) => text(entry.id) === text(change.page));
      if (!page || !isObject(change.set)) { problems.push(`${at}: there is no page ${text(change.page)}.`); return; }
      merge(page, change.set);
    } else if (text(change.param)) {
      const params = obj(out.params), param = obj(params[text(change.param)]);
      if (!Object.keys(param).length || !isObject(change.set)) { problems.push(`${at}: there is no option ${text(change.param)}.`); return; }
      params[text(change.param)] = merge({ ...param }, change.set);
    } else problems.push(`${at}: it changes nothing (node, add, page or param).`);
  });
  if (problems.length) throw badRequest("marketing_variant_broken", problems.slice(0, 6).join(" "));
  const marketing = { ...obj(obj(out.metadata).marketing) };
  if (!keepDeclaration) delete marketing.variants;
  out.metadata = { ...obj(out.metadata), marketing: { ...marketing, variant: id } };
  return out;
}

/** What `look` changes from `base`, as the changes a variant holds: both are whole definitions of one design. */
export function lookChanges(base: JsonObject, look: JsonObject): JsonObject[] {
  const removes: JsonObject[] = [], sets: JsonObject[] = [], adds: JsonObject[] = [];
  const delta = (a: unknown, b: unknown): unknown => {
    if (JSON.stringify(a) === JSON.stringify(b)) return undefined;
    if (!isObject(a) || !isObject(b)) return structuredClone(b);
    const set: JsonObject = {};
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (key === "children" || key === "id") continue;
      if (!(key in b)) { set[key] = null; continue; }
      const d = key in a ? delta(a[key], b[key]) : structuredClone(b[key]);
      if (d !== undefined) set[key] = d as JsonObject;
    }
    return Object.keys(set).length ? set : undefined;
  };
  const where = new Map<string, { node: JsonObject; parent: string }>();
  const index = (holder: unknown, parent: string) => list(holder).map(obj).forEach((node) => { where.set(text(node.id), { node, parent }); index(node.children, text(node.id)); });
  list(base.pages).map(obj).forEach((page) => index(page.children, text(page.id)));
  const seen = new Set<string>();
  // In the look's own order, so a part added after another lands after it. Parts that keep their order stay; one
  // drawn in another order among them (above or below where it was) is taken out and put in again at its place.
  const staying = (nodes: JsonObject[], parent: string): Set<string> => {
    const order = (holder: unknown) => list(holder).map((entry) => text(obj(entry).id));
    const at = new Map(order(where.get(parent)?.node.children ?? list(base.pages).map(obj).find((page) => text(page.id) === parent)?.children).map((id, index) => [id, index]));
    const kept = nodes.map((node) => text(node.id)).filter((id) => where.get(id)?.parent === parent && at.has(id));
    // The longest run that is still in order (patience sorting), so as few parts as possible move.
    const tails: number[] = [], back: number[] = [];
    kept.forEach((id, index) => {
      const value = at.get(id)!; let low = 0, high = tails.length;
      while (low < high) { const mid = (low + high) >> 1; if (at.get(kept[tails[mid]!]!)! < value) low = mid + 1; else high = mid; }
      back[index] = low ? tails[low - 1]! : -1; tails[low] = index;
    });
    const out = new Set<string>();
    for (let index = tails.length ? tails[tails.length - 1]! : -1; index >= 0; index = back[index]!) out.add(kept[index]!);
    return out;
  };
  const walk = (holder: unknown, parent: string) => {
    let before = "";
    const nodes = list(holder).map(obj), stay = staying(nodes, parent);
    for (const node of nodes) {
      const id = text(node.id), was = where.get(id);
      if (was && was.parent === parent && stay.has(id)) {
        seen.add(id);
        const d = delta(was.node, node);
        if (d) sets.push({ node: id, set: d as JsonObject });
        walk(node.children, id);
      } else {
        // The first of its holder goes before the first part that stays there, so it is drawn under it.
        const next = nodes.find((entry) => stay.has(text(entry.id)));
        adds.push({ add: structuredClone(node), ...(before ? { after: before } : next ? { before: text(next.id) } : { inside: parent }) });
      }
      before = id;
    }
  };
  list(look.pages).map(obj).forEach((page) => {
    const was = list(base.pages).map(obj).find((entry) => text(entry.id) === text(page.id));
    const d = was ? delta({ style: was.style }, { style: page.style }) : undefined;
    if (d) sets.push({ page: text(page.id), set: d as JsonObject });
    walk(page.children, text(page.id));
  });
  // A part not drawn where it was is taken out (with what it holds), and put in again where it is now.
  for (const [id, entry] of where) if (!seen.has(id) && (!where.has(entry.parent) || seen.has(entry.parent))) removes.push({ node: id, remove: true });
  const baseParams = obj(base.params), lookParams = obj(look.params);
  for (const key of Object.keys(baseParams)) { const d = delta(baseParams[key], lookParams[key]); if (d && key in lookParams) sets.push({ param: key, set: d as JsonObject }); }
  return [...removes, ...sets, ...adds];
}

/**
 * The design with `wanted` as its own look: the design becomes that look, and every other look is what it changes
 * from it. What each look draws is the same before and after.
 */
export function rebaseOnVariant(definition: JsonObject, wanted: string): JsonObject {
  const all = variantsOf(definition), first = all.find((entry) => entry.id === wanted);
  if (!first || all[0]!.id === wanted) return definition;
  const drawn = new Map(all.map((entry) => [entry.id, applyVariant(definition, entry.id)]));
  const base = structuredClone(drawn.get(wanted)!), marketing = { ...obj(obj(base.metadata).marketing) };
  delete marketing.variant;
  marketing.variants = [first, ...all.filter((entry) => entry !== first)].map((entry) => ({ ...entry, changes: entry === first ? [] : lookChanges(base, drawn.get(entry.id)!) }));
  base.metadata = { ...obj(base.metadata), marketing };
  return base;
}

/** What is wrong with a declaration, in words; empty when nothing is. Drawing is checked by quality.ts. */
export function declarationProblems(definition: JsonObject): string[] {
  const out: string[] = [], variants = list(obj(obj(definition.metadata).marketing).variants).map(obj), seen = new Set<string>();
  if (variants.length > MAX_VARIANTS) out.push(`A design can have up to ${MAX_VARIANTS} looks.`);
  variants.forEach((entry, index) => {
    const id = clean(entry.id), changes = list(entry.changes);
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(id)) out.push(`Look ${index + 1} needs an id of lowercase letters, numbers and _.`);
    if (seen.has(id)) out.push(`Two looks are called ${id}.`);
    seen.add(id);
    if (!clean(entry.name)) out.push(`Look ${id} needs a name.`);
    if (index === 0 && changes.length) out.push(`The first look is the design as it is drawn: it changes nothing. Put ${id}'s changes in a look after it.`);
    if (index > 0 && !changes.length) out.push(`Look ${id} changes nothing.`);
    if (changes.length > MAX_CHANGES) out.push(`Look ${id} has more than ${MAX_CHANGES} changes.`);
  });
  if (!out.length) for (const entry of variants.slice(1)) { try { applyVariant(definition, clean(entry.id)); } catch (error) { out.push((error as Error).message); } }
  const options = optionsOf(definition).filter((option) => option.kind !== "photo");
  if (options.length > MAX_OPTIONS) out.push(`A design can ask up to ${MAX_OPTIONS} things.`);
  for (const [key, raw] of Object.entries(obj(definition.params))) {
    const def = obj(raw);
    if (def.ask === true && !clean(def.label)) out.push(`The option ${key} needs a label: what it is called when it is asked.`);
    if (list(def.choices).length === 1) out.push(`The option ${key} has one choice: give it two or more, or no choices.`);
  }
  return out;
}
