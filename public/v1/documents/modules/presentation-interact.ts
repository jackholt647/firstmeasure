// What the assistant can put on a slide besides words and photos, and make happen when somebody taps it (GP-801,
// docs/architecture/presentation-visuals.md): visualizations, widgets, choices and prices, buttons, pop-ups and taps.
// The things themselves are the picker's (FMFind, FMDocWidgets, FMDocParts) and so are the taps (FMPresentActions):
// this file only applies them to the slides of a draft, and says what is wrong in words the assistant can act on.

import { asArray, asObject, cleanText, type JsonObject } from "../../agents/util.js";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { companyTrades, deleteOwnVisual, findVisuals, readVisuals, saveOwnVisual, tradeNames, visualBundle, visualRows, type Found, type VisualBundle } from "../../visuals/library.js";
import { sharedLibrary } from "../../visuals/shared.js";
import { libraryEntries } from "../../config-library/library.js";
import { visualFromPhoto } from "../../visuals/own.js";
import { splitRef } from "../../visuals/schemas.js";
import { VISUAL_WIDGET } from "../../visuals/widget.js";
import { FMDocModel } from "../schemas.js";

type Action = { type: string; name: string; fields: Record<string, { kind: string; required?: boolean; options?: string[] }> };
type Taps = {
  ACTIONS: Action[]; POPUPS: Array<{ style: string; name: string }>;
  problem(action: JsonObject, layout: JsonObject): string; slides(layout: JsonObject): JsonObject[]; popups(layout: JsonObject): JsonObject[];
  popupOf(page: JsonObject): JsonObject | null; popupSize(page: JsonObject, paper: { w_pt: number; h_pt: number }): { style: string; w: number; h: number };
  ruleOf(words: unknown): JsonObject | undefined; ruleWords(when: unknown): string | null;
};
type Widget = { id: string; title: string; version: number; category: string; defaults?: JsonObject; trades?: string[]; tags?: string[]; terms?: string[]; about?: string; guide?: string };
type Parts = {
  list(): Array<{ id: string; title: string; description?: string; presets: Array<{ id: string; title?: string; label?: string; size: { w: number; h: number } }>; defaults?: JsonObject; trades?: string[]; tags?: string[]; terms?: string[] }>;
  build(type: string, preset: string, options: JsonObject): { id: string; node: JsonObject; entry: JsonObject };
};
export const taps = sharedLibrary<Taps>("doc-present/firstmate-present-actions.js");
const widgets = () => sharedLibrary<{ list(): Widget[] }>("doc-widgets/firstmate-doc-widgets.js").list();
const parts = () => sharedLibrary<Parts>("doc-parts/firstmate-doc-parts.js");

const pagesOf = (layout: JsonObject) => asArray(layout.pages).map(asObject);
const idOf = (entry: unknown) => cleanText(asObject(entry).id);
const nodesOf = (layout: JsonObject, page: JsonObject) => { const found = new Map<string, JsonObject>(); FMDocModel.walkNodes({ ...layout, pages: [page] }, (node: JsonObject) => { found.set(cleanText(node.id), node); }); return found; };
const isVisual = (node: JsonObject | undefined) => cleanText(asObject(node?.props).widget).split("@")[0] === VISUAL_WIDGET;

// ── Finding things ───────────────────────────────────────────────────────────

type Starter = { id: string; name: string; widget?: string; about?: string; size: { w: number; h: number }; build(model: unknown, at: JsonObject): JsonObject };
const starters = () => sharedLibrary<{ starters: Starter[] }>("doc-widgets/slide-widgets.js").starters;
type Thing = Found & { widget?: string; starter?: string; part?: string; preset?: string; deck?: string; page?: string; detail?: string };
const things = (rows: Found[]) => sharedLibrary<{ things(sources: JsonObject): Thing[] }>("visuals/find.js").things({ visuals: rows, parts: parts().list(), decks: libraryEntries("presentation_deck"), widgets: widgets(), starters: starters(), buttons: false } as unknown as JsonObject);
/** The picker's kinds, as the assistant is told them. */
const KINDS: Record<string, string> = { visual_set: "visual", visual_material: "material", choice: "choices", widget: "widget", slide: "slide" };
/** The picker's own list (FMFind.things): what somebody can add by hand is what the assistant can add, and the other way round. */
export async function findForSlide(orgId: string, options: { query?: string; kinds?: string[] }) {
  const [visuals, trades] = await Promise.all([readVisuals(orgId), companyTrades(orgId)]), names = tradeNames(visuals);
  const rows: Found[] = things(visualRows(visuals, ["visual_set", "visual_material"])).map((row) => ({ ...row, kind: KINDS[row.kind] || row.kind }));
  const kinds = options.kinds?.length ? options.kinds : ["visual", "widget", "choices", "slide"];
  const look = (query: string) => findVisuals(rows, { query, kinds, trades, names }), exact = look(options.query || "");
  if (exact.items.length || !options.query) return { ...exact, trade_names: names };
  // An assistant asks in sentences: when no thing has every word, the ones with the most of them, the rarer words counting more.
  const points = new Map<Found, number>(), words = [...new Set(options.query.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2 && !["and", "the", "with", "for", "that", "our", "their", "from"].includes(word)))], others = new Set<Found>();
  for (const word of words) {
    const hit = look(word), all = [...hit.items, ...hit.others];
    hit.others.forEach((row) => others.add(row));
    for (const row of all) points.set(row, (points.get(row) || 0) + 1 / all.length);
  }
  const near = [...points].sort((a, b) => b[1] - a[1]).map(([row]) => row);
  return { items: near.filter((row) => !others.has(row)).slice(0, 12), others: [...exact.others, ...near.filter((row) => others.has(row) && !exact.others.includes(row))].slice(0, 12), trade_names: names, near: true };
}

const materialChoices = (bundle: VisualBundle, refs: string[], limit = 40) => refs.slice(0, limit).map((ref) => {
  const { id } = splitRef(ref), material = bundle.materials[id];
  return { id, name: material?.name || id, ...(material?.brand ? { brand: bundle.brands[material.brand]?.name } : {}), ...(material?.colors.length ? { colors: material.colors.map((color) => ({ id: color.id, name: color.name })) } : {}) };
});
/** Everything needed to use one of them: what a visualization can show, or what a widget's settings are. */
export async function describeForSlide(orgId: string, kind: string, id: string): Promise<JsonObject | null> {
  if (kind === "visual") {
    const bundle = visualBundle(await readVisuals(orgId), id);
    if (!bundle) return null;
    const { set, scene } = bundle;
    return {
      kind, id, name: set.name, ...(set.about ? { about: set.about } : {}), shown_on: set.source === "property" ? `this home's own 3D model when it has a FirstMeasure report, else ${scene.name}` : scene.name,
      on_the_slide: "People turn it, open its layers and pick any of its choices and colors as it is; config.show takes a control away. A tap on one layer can do something: config.taps.",
      layers: set.layers.map((layer) => ({ id: layer.id, name: layer.name, ...(layer.about ? { about: layer.about } : {}), ...(layer.old ? { before_the_work: true } : {}), ...(layer.choice ? { follows: layer.choice } : { material: layer.material }) })),
      choices: set.choices.map((choice) => ({ id: choice.id, name: choice.name, ...(choice.start ? { start: choice.start } : {}), options: materialChoices(bundle, choice.options) })),
      views: viewsOf(bundle).map((view) => ({ id: view.id, name: view.name })), parts: scene.parts.map((part) => ({ id: part.id, name: part.name })),
      config: { start: { show: "finished | layers | before", view: "a view's id", choices: { "<choice>": "<material>#<color>" } }, show: { choices: true, layers: true, views: true }, links: { "<choice>": { group: "the estimate's selection it follows", options: { "<option id>": "<material>#<color>" } } }, taps: [{ "layer | part | view": "its id", action: { type: "open", page: "a pop-up's id" } }] }
    } as JsonObject;
  }
  if (kind === "material") { const data = (await readVisuals(orgId)).get("visual_material", id); return data ? { kind, id, data: data as unknown as JsonObject } : null; }
  if (kind === "widget") { const starter = starters().find((entry) => `starter:${entry.id}` === id), widget = widgets().find((entry) => entry.id === (starter ? starter.widget : id)); if (starter && !widget) return { kind, id, name: starter.name, about: starter.about || "", holds: "Elements of their own, one side at a time: add it, then change what is in it with presentation_edit." }; return widget ? { kind, id, name: widget.title, ...(widget.guide ? { guide: widget.guide } : {}), ...asObject(widget.defaults) } : null; }
  if (kind === "choices") { const part = parts().list().find((entry) => entry.id === id.split(":")[0]); return part ? { kind, id, name: part.title, about: part.description || "", presets: part.presets.map((preset) => ({ id: preset.id, name: preset.title || preset.label || preset.id, size: preset.size })), config: asObject(part.defaults) } : null; }
  if (kind === "slide") { const ready = readySlide(id); return ready ? { kind, id, name: cleanText(ready.page.name), add: "presentation_slides: add with from: this id. It comes with its pop-ups; then change its words." } : null; }
  return null;
}
/** A ready slide of the library's decks, with the deck it is in. */
export function readySlide(id: string) {
  const [, deck, page] = id.split(":"), layout = asObject(asObject(libraryEntries("presentation_deck").find((entry) => entry.id === deck)?.data).layout), found = pagesOf(layout).find((entry) => idOf(entry) === page);
  return found ? { layout, page: found } : null;
}
const LIBRARY = { visual: "visual_set", material: "visual_material", scene: "visual_scene" } as const;
/** An entry as it is stored: what a copy or a change starts from. */
export async function wholeEntry(orgId: string, kind: string, id: string): Promise<JsonObject | null> {
  const stored = LIBRARY[kind as keyof typeof LIBRARY], data = stored && (await readVisuals(orgId)).get(stored, id);
  return data ? { kind, id, data: data as unknown as JsonObject } : null;
}
/** Makes or changes one of the company's own visualizations, materials or scenes: `change` over a copy, over what it was, or whole. */
export async function saveOwn(ctx: PlatformAuthContext, options: { kind: string; id?: string; copy_of?: string; photo?: string; change?: JsonObject; remove?: boolean }) {
  const stored = LIBRARY[options.kind as keyof typeof LIBRARY];
  if (!stored) throw new Error("kind is visual, material or scene.");
  if (options.remove) return deleteOwnVisual(ctx, cleanText(options.id));
  if (options.photo) {
    const change = asObject(options.change), made = await visualFromPhoto(ctx, options.photo, { name: cleanText(change.name), trades: asArray(change.trades).map(cleanText).filter(Boolean) }), set = made.data as { name: string; layers: { id: string; name: string }[] };
    return { kind: "visual", id: made.id, name: set.name, found: set.layers.map((layer) => layer.name) };
  }
  const from = cleanText(options.id || options.copy_of), base = from ? await wholeEntry(ctx.orgId, options.kind, from) : null;
  if (from && !base) throw new Error(`There is no ${options.kind} ${from}.`);
  const saved = await saveOwnVisual(ctx, stored, { ...asObject(base?.data), ...asObject(options.change) }, cleanText(options.id));
  return { kind: options.kind, id: saved.id, name: cleanText((saved.data as { name?: string }).name) };
}
const viewsOf = (bundle: VisualBundle) => [...bundle.set.views, ...bundle.scene.views].filter((view, index, all) => all.findIndex((other) => other.id === view.id) === index);

// ── Reading them back ────────────────────────────────────────────────────────

type Offered = (set: string) => JsonObject | null;
/** What people can already do with each visualization, by its id, so nobody adds what is there. */
export async function visualOffers(orgId: string): Promise<Offered> {
  const visuals = await readVisuals(orgId);
  return (id) => {
    const bundle = visualBundle(visuals, id);
    return bundle ? { name: bundle.set.name, people_can_pick: bundle.set.choices.map((choice) => ({ choice: choice.id, name: choice.name, options: choice.options.map((ref) => { const material = bundle.materials[splitRef(ref).id]; return `${material?.name || ref}${material?.colors.length ? ` (${material.colors.length} colors)` : ""}`; }) })), layers: bundle.set.layers.map((layer) => layer.id) } : { missing: "It is no longer in the library." };
  };
}
/** What is on a slide that a tap opens, shows or moves, for presentation_read. */
export function interactionsOf(layout: JsonObject, page: JsonObject, offered?: Offered): JsonObject {
  const tapped: JsonObject[] = [], waiting: JsonObject[] = [], shown: JsonObject[] = [];
  for (const [id, node] of nodesOf(layout, page)) {
    const props = asObject(node.props);
    if (cleanText(asObject(props.action).type)) tapped.push({ node: id, action: props.action });
    if (props.hidden === true || cleanText(props.group)) waiting.push({ node: id, ...(props.hidden === true ? { hidden: true } : {}), ...(cleanText(props.group) ? { group: props.group } : {}) });
    if (isVisual(node)) shown.push({ node: id, config: props.config, ...(offered?.(cleanText(asObject(props.config).set)) ?? {}) });
  }
  return { ...(tapped.length ? { taps: tapped } : {}), ...(waiting.length ? { shown_by_a_tap: waiting } : {}), ...(shown.length ? { visuals: shown } : {}) };
}
/** Every action on a page: the elements' own, and what a tap inside a visualization or widget does. */
export function eachAction(layout: JsonObject, page: JsonObject, visit: (action: JsonObject, drop: () => void) => void) {
  for (const node of nodesOf(layout, page).values()) {
    const props = asObject(node.props), config = asObject(props.config);
    if (cleanText(asObject(props.action).type)) visit(asObject(props.action), () => { delete (node.props as JsonObject).action; });
    const inside = (value: unknown) => {
      if (Array.isArray(value)) return value.forEach(inside);
      for (const [name, entry] of Object.entries(asObject(value))) {
        if (name === "action" && cleanText(asObject(entry).type)) visit(asObject(entry), () => { delete (value as JsonObject)[name]; });
        else if (entry && typeof entry === "object") inside(entry);
      }
    };
    inside(config);
  }
}
/** Pop-ups a slide opens, those opened from inside them too. */
export function popupsOpenedBy(layout: JsonObject, page: JsonObject) {
  const found = new Set<string>(), queue = [page];
  while (queue.length) eachAction(layout, queue.shift()!, (action) => {
    const id = action.type === "open" ? cleanText(action.page) : "", popup = id && !found.has(id) ? taps.popups(layout).find((entry) => idOf(entry) === id) : null;
    if (popup) { found.add(id); queue.push(popup); }
  });
  return found;
}
/** Taps that pointed at a slide or pop-up that is gone do nothing: they go with it. */
export function dropTapsTo(layout: JsonObject, gone: Set<string>) {
  for (const page of pagesOf(layout)) eachAction(layout, page, (action, drop) => { if (["open", "goto"].includes(cleanText(action.type)) && gone.has(cleanText(action.page))) drop(); });
}

// ── Changing them ────────────────────────────────────────────────────────────

export const INTERACT_GUIDE = `- add { in, kind, id, frame?: { x, y, w, h }, config?, preset?, name? }: kind and id from presentation_find. Leave frame out for a visualization: it is what the slide is about and takes all of it under the title. With words beside it, give it at least half the slide. A video, theirs or a YouTube, Vimeo, Loom or Wistia link, plays where it is put: widget starter:video with config { url }, filling a pop-up made for it; never a button that links to the video
- button { in, text, action, frame?, plain?: true for a white one }
- config { node, config }: changes a visualization's or widget's settings; only what you give changes, null takes a setting out. A tap on one layer of a visualization: config { taps: [{ layer, action }] }
- tap { node, action }: what a tap on any element does; action null takes it off
- hide { node, hidden, group? }: an element a tap shows. Never to take something away: presentation_edit's layout remove does that. Elements with the same group take each other's place with show and mode only (tabs)
- popup { name, style? (${taps.POPUPS.map((entry) => entry.style).join(", ")}), title?, text?, w_pt?, h_pt?, background? }: a new pop-up with that title and text laid out in it. Anything else goes in as on a slide, with its id. popup { popup: its id, ... } changes one. It opens only from a tap
Each may carry as: "a name"; later changes in the same call use its new id as "$a name".
action: ${taps.ACTIONS.filter((entry) => entry.type !== "custom").map((entry) => `${entry.type}${Object.keys(entry.fields).length ? ` { ${Object.entries(entry.fields).map(([name, field]) => `${name}${field.required ? "" : "?"}${field.options ? `: ${field.options.join("|")}` : ""}`).join(", ")} }` : ""}`).join(", ")}, each as { type, ... }.
command of a visual action (node is the visualization): { do: "look", view|layer|part } (turns it to face that: what "turn to", "show" or "zoom in on" a place means, not a pop-up about it), { do: "choose", choice, option }, { do: "layers", show: "finished"|"before"|"none"|a layer's id (everything up to it) }, { do: "step", by }, { do: "play" } (builds it layer by layer), { do: "spread", on } (pulls the layers apart), { do: "reset" }.`;

/** What is wrong with telling this element (a visualization) to do something, or ''. */
export async function visualCommandProblem(orgId: string, node: JsonObject | undefined, command: JsonObject) {
  const set = isVisual(node) ? visualBundle(await readVisuals(orgId), cleanText(asObject(asObject(node!.props).config).set)) : null;
  return set ? commandProblem(command, set) : `${idOf(node) || "That"} is not a visualization.`;
}
/** The names in a set, for whatever points into it. '' when all of them are there. */
function commandProblem(command: JsonObject, bundle: VisualBundle): string {
  const what = cleanText(command.do), layers = bundle.set.layers.map((layer) => layer.id), views = viewsOf(bundle).map((view) => view.id), list = (ids: string[]) => ids.join(", ") || "none";
  const has = (name: string, ids: string[]) => { const value = cleanText(command[name]); return !value || ids.includes(value) ? "" : `${bundle.set.name} has no ${name} ${value}. It has: ${list(ids)}.`; };
  if (what === "look") return !["view", "layer", "part", "face"].some((name) => cleanText(command[name])) ? "look needs a view, layer or part." : has("view", views) || has("layer", layers) || (bundle.scene.parts.length ? has("part", bundle.scene.parts.map((part) => part.id)) : "");
  if (what === "choose") return choiceProblem(cleanText(command.choice), cleanText(command.option), bundle);
  if (what === "layers") { const wrong = (Array.isArray(command.show) ? command.show.map(cleanText) : [cleanText(command.show)]).find((id) => !["finished", "before", "none", ...layers].includes(id)); return wrong === undefined ? "" : `show is finished, before, none or a layer: ${list(layers)}.`; }
  return ["step", "play", "spread", "reset"].includes(what) ? "" : "command.do is look, choose, layers, step, play, spread or reset.";
}
function choiceProblem(choiceId: string, option: string, bundle: VisualBundle): string {
  const choice = bundle.set.choices.find((entry) => entry.id === choiceId);
  if (!choice) return `${bundle.set.name} has no choice ${choiceId || "given"}. It has: ${bundle.set.choices.map((entry) => entry.id).join(", ") || "none"}.`;
  const { id, color } = splitRef(option), material = bundle.materials[id];
  if (!material || !choice.options.some((ref) => splitRef(ref).id === id)) return `${choice.name} has no option ${option || "given"}. Look at it with presentation_find.`;
  return color && !material.colors.some((entry) => entry.id === color) ? `${material.name} has no color ${color}. Its colors: ${material.colors.map((entry) => entry.id).join(", ")}.` : "";
}
const merged = (base: JsonObject, change: JsonObject): JsonObject => {
  const out = { ...base };
  for (const [name, value] of Object.entries(change)) {
    if (value === null) delete out[name];
    else out[name] = value && typeof value === "object" && !Array.isArray(value) ? merged(asObject(out[name]), value as JsonObject) : value;
  }
  return out;
};
const filledIn = (value: unknown, names: Map<string, string>): unknown => typeof value === "string" ? value.startsWith("$") && names.has(value.slice(1)) ? names.get(value.slice(1)) : value
  : Array.isArray(value) ? value.map((entry) => filledIn(entry, names)) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, filledIn(entry, names)])) : value;

const label = (text: string, w: number, h: number, primary: boolean) => FMDocModel.createNode("text", { name: "Label", frame: { x: 0, y: Math.max(0, (h - 16) / 2), w, h: 18, layout: "absolute" }, props: { valign: "top", line_height: 1.3, blocks: [{ id: FMDocModel.generateId("blk"), type: "paragraph", align: "center", runs: [{ text, size_pt: 11.5, weight: 700, color: primary ? "#ffffff" : "#101828" }] }] } });

export type Interacted = { created: string[]; names: JsonObject; pages: string[]; covers: string[] };
/** What was just put on a page and lies over something that was there: said, so it is moved. */
function covering(layout: JsonObject, created: string[]) {
  const called = (node: JsonObject) => `${cleanText(node.name) || cleanText(node.type)} (${idOf(node)})`, out: string[] = [];
  for (const page of pagesOf(layout)) {
    const nodes = asArray(page.children).map(asObject).filter((node) => node.type !== "shape" && (asObject(node.props).hidden !== true || !created.includes(idOf(node)))), box = (node: JsonObject) => { const frame = asObject(node.frame); return { x: Number(frame.x) || 0, y: Number(frame.y) || 0, w: Number(frame.w) || 0, h: Number(frame.h) || 0 }; };
    for (const node of nodes.filter((entry) => created.includes(idOf(entry)))) for (const other of nodes) {
      if (other === node || created.includes(idOf(other)) && nodes.indexOf(other) > nodes.indexOf(node)) continue;
      const a = box(node), b = box(other);
      if (Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 6 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 6) out.push(`${called(node)} overlaps the box of ${called(other)}${asObject(other.props).hidden === true ? " (hidden until it is filled in)" : ""}, which is at x ${b.x}, y ${b.y}, ${b.w} wide, ${b.h} high. Move or resize one of them.`);
    }
  }
  return out.slice(0, 6);
}
/** Applies the changes in order to `layout`, in place. Throws what is wrong, saying which change; the caller saves nothing then. */
export async function applyInteractions(orgId: string, layout: JsonObject, changes: JsonObject[], makePopup: (options: JsonObject) => JsonObject): Promise<Interacted> {
  const visuals = await readVisuals(orgId), bundles = new Map<string, VisualBundle | null>(), created: string[] = [], hid: string[] = [], touched = new Set<string>(), names = new Map<string, string>();
  const bundle = (id: string) => { if (!bundles.has(id)) bundles.set(id, visualBundle(visuals, id)); return bundles.get(id) ?? null; };
  const paper = FMDocModel.paperDimensions(layout) as { w_pt: number; h_pt: number };
  const page = (id: string) => { const found = pagesOf(layout).find((entry) => idOf(entry) === id); if (!found) throw new Error(`There is no slide or pop-up ${id || "given (in)"}.`); return found; };
  const at = (id: string) => { for (const entry of pagesOf(layout)) { const node = nodesOf(layout, entry).get(id); if (node) return { node, page: entry }; } throw new Error(`There is no element ${id || "given (node)"}. Read the slides again.`); };
  const sizeOf = (entry: JsonObject) => { const popup = taps.popupOf(entry); return popup ? taps.popupSize(entry, paper) : { w: paper.w_pt, h: paper.h_pt }; };
  const framed = (entry: JsonObject, wanted: JsonObject, size: { w: number; h: number }) => {
    const whole = sizeOf(entry), w = Math.min(whole.w, Number(wanted.w) || size.w), h = Math.min(whole.h, Number(wanted.h) || size.h), within = (value: unknown, room: number) => Math.round(Math.max(0, Math.min(room, Number.isFinite(Number(value)) && value !== undefined && value !== null ? Number(value) : room / 2)));
    return { x: within(wanted.x, whole.w - w), y: within(wanted.y, whole.h - h), w, h };
  };
  /** Where a visualization goes when nobody said: all of the slide under its title, or beside what is there already. */
  const roomFor = (entry: JsonObject) => {
    const whole = sizeOf(entry), things = asArray(entry.children).map(asObject).filter((node) => node.type !== "shape").map((node) => asObject(node.frame)).map((frame) => ({ top: Number(frame.y) || 0, end: (Number(frame.y) || 0) + (Number(frame.h) || 0) }));
    const title = things.filter((thing) => thing.end <= whole.h * .32), under = Math.max(whole.h * .05, ...title.map((thing) => thing.end + whole.h * .02));
    if (title.length < things.length) return { w: Math.round(whole.w * .62), h: Math.round(whole.h * .72) };
    return { x: Math.round(whole.w * .04), y: Math.round(under), w: Math.round(whole.w * .92), h: Math.round(whole.h * .96 - under) };
  };
  const put = (entry: JsonObject, node: JsonObject) => {
    const over = Math.max(0, ...asArray(entry.children).map((child) => Number(asObject(asObject(child).frame).z) || 0)) + 1;
    node.frame = { rotation: 0, ...asObject(node.frame), layout: "absolute", z: over };
    entry.children = [...asArray(entry.children), node];
    created.push(idOf(node)); touched.add(idOf(entry));
    return idOf(node);
  };
  /** Checked where it is: elements it shows are on the same page, and a 3D view has what it is told to show. */
  const checkAction = (action: JsonObject, where: JsonObject) => {
    const wrong = taps.problem(action, layout);
    if (wrong) throw new Error(wrong);
    const here = nodesOf(layout, where), targets = [...asArray(action.nodes), ...(action.node ? [action.node] : [])].map(cleanText), lost = targets.find((id) => !here.has(id));
    if (lost) throw new Error(`${lost} is not on the same slide.`);
    if (action.type !== "visual") return;
    const target = here.get(cleanText(action.node)), set = isVisual(target) ? bundle(cleanText(asObject(asObject(target!.props).config).set)) : null, bad = set ? commandProblem(asObject(action.command), set) : `${cleanText(action.node)} is not a visualization.`;
    if (bad) throw new Error(bad);
  };
  const checkConfig = (config: JsonObject, where: JsonObject) => {
    const set = bundle(cleanText(config.set));
    if (!set) throw new Error(`There is no visualization ${cleanText(config.set) || "given"}. Find one with presentation_find.`);
    const start = asObject(config.start), bad = (cleanText(start.view) && commandProblem({ do: "look", view: start.view }, set)) || Object.entries(asObject(start.choices)).map(([choice, option]) => choiceProblem(choice, cleanText(option), set)).find(Boolean)
      || Object.keys(asObject(config.links)).map((choice) => set.set.choices.some((entry) => entry.id === choice) ? "" : `${set.set.name} has no choice ${choice} to link.`).find(Boolean);
    if (bad) throw new Error(bad);
    const shows = ["finished", "layers", "before", "cutaway", ...set.set.layers.map((layer) => layer.id)];
    if (cleanText(start.show) && !shows.includes(cleanText(start.show))) throw new Error(`start.show is one of ${shows.join(", ")}: a layer's id opens on everything up to it.`);
    for (const tap of asArray(config.taps).map(asObject)) checkAction(asObject(tap.action), where);
  };

  const apply = (change: JsonObject): string => {
    const what = cleanText(change.do);
    if (what === "add") {
      const entry = page(cleanText(change.in)), kind = cleanText(change.kind), id = cleanText(change.id), config = asObject(change.config);
      if (kind === "visual") {
        const full = { ...config, set: id };
        checkConfig(full, entry);
        const node = FMDocModel.createNode("widget", { name: cleanText(change.name) || bundle(id)!.set.name, frame: framed(entry, Object.keys(asObject(change.frame)).length ? asObject(change.frame) : roomFor(entry), { w: Math.round(paper.w_pt * .62), h: Math.round(paper.h_pt * .72) }) }) as JsonObject;
        node.props = { ...asObject(node.props), widget: `${VISUAL_WIDGET}@1`, config: full };
        return put(entry, node);
      }
      if (kind === "widget") {
        const starter = starters().find((item) => `starter:${item.id}` === id);
        if (starter) {
          const node = starter.build(FMDocModel, framed(entry, asObject(change.frame), starter.size)), props = asObject(node.props);
          if (cleanText(change.name)) node.name = cleanText(change.name);
          if (Object.keys(config).length) { if (node.type !== "widget") throw new Error(`${starter.name} has no config: change what is in it with presentation_edit.`); node.props = { ...props, config: merged(asObject(props.config), config) }; }
          return put(entry, node);
        }
        const widget = widgets().find((item) => item.id === id && sharedLibrary<{ offered(widget: Widget): boolean }>("visuals/find.js").offered(item));
        if (!widget) throw new Error(`There is no widget ${id || "given"} for a slide. Find one with presentation_find.`);
        const defaults = asObject(widget.defaults), size = asObject(defaults.frame);
        const node = FMDocModel.createNode("widget", { name: cleanText(change.name) || widget.title, frame: framed(entry, asObject(change.frame), { w: Number(size.w) || 320, h: Number(size.h) || 200 }) }) as JsonObject;
        node.props = { ...asObject(node.props), widget: `${id}@${Number(widget.version) || 1}`, config: merged(asObject(defaults.config), config) };
        return put(entry, node);
      }
      if (kind === "choices") {
        const [type, preselected] = id.split(":"), part = parts().list().find((item) => item.id === type);
        if (!part) throw new Error(`There is no ${id || "part given"}. They are: ${parts().list().map((item) => item.id).join(", ")}.`);
        const preset = part.presets.find((item) => item.id === (cleanText(change.preset) || preselected)) || part.presets[0]!, frame = framed(entry, asObject(change.frame), preset.size);
        const built = parts().build(type!, preset.id, { ...frame, name: cleanText(change.name) || undefined, config });
        layout.assemblies = { ...asObject(layout.assemblies), [built.id]: built.entry };
        return put(entry, built.node);
      }
      throw new Error("kind is visual, widget or choices, as presentation_find gives it.");
    }
    if (what === "button") {
      const entry = page(cleanText(change.in)), text = cleanText(change.text).slice(0, 60), primary = change.plain !== true;
      if (!text) throw new Error("A button needs text.");
      checkAction(asObject(change.action), entry);
      const frame = framed(entry, asObject(change.frame), { w: Math.max(110, Math.min(300, text.length * 7 + 44)), h: 40 });
      const node = FMDocModel.createNode("frame", { name: `${text} button`, frame, style: { fill: { type: "solid", color: primary ? "var(--fm-primary)" : "#ffffff" }, corner_radius: Math.min(20, frame.h / 2), ...(primary ? { shadow: { x: 0, y: 6, blur: 16, color: "rgba(16,24,40,.18)" } } : { stroke: { color: "#e4e7ec", width_pt: 1 } }) } }) as JsonObject;
      Object.assign(node, { props: { background: null, clip: false, overflow: "visible", fmde_group: true, action: change.action }, children: [label(text, frame.w, frame.h, primary)] });
      return put(entry, node);
    }
    if (what === "config") {
      const { node, page: where } = at(cleanText(change.node)), props = asObject(node.props);
      if (cleanText(node.type) !== "widget") throw new Error(`${idOf(node)} is not a visualization or widget.`);
      const config = merged(asObject(props.config), asObject(change.config));
      if (isVisual(node)) checkConfig(config, where);
      node.props = { ...props, config }; touched.add(idOf(where));
      return idOf(node);
    }
    if (what === "tap") {
      const { node, page: where } = at(cleanText(change.node)), props = { ...asObject(node.props) };
      if (change.action === null) delete props.action;
      else { checkAction(asObject(change.action), where); props.action = change.action; }
      node.props = props; touched.add(idOf(where));
      return idOf(node);
    }
    if (what === "hide") {
      const { node, page: where } = at(cleanText(change.node)), props: JsonObject = { ...asObject(node.props) };
      if (change.hidden === true) { props.hidden = true; if (!cleanText(change.group) && !cleanText(props.group)) hid.push(idOf(node)); } else delete props.hidden;
      if (change.group !== undefined) { if (cleanText(change.group)) props.group = cleanText(change.group).slice(0, 60); else delete props.group; }
      node.props = props; touched.add(idOf(where));
      return idOf(node);
    }
    if (what === "popup") {
      const style = cleanText(change.style);
      if (style && !taps.POPUPS.some((entry) => entry.style === style)) throw new Error(`style is one of ${taps.POPUPS.map((entry) => entry.style).join(", ")}.`);
      const known = cleanText(change.popup), found = known ? taps.popups(layout).find((entry) => idOf(entry) === known) : null;
      if (known && !found) throw new Error(`There is no pop-up ${known}.`);
      const settings = { ...(style ? { style } : {}), ...(Number(change.w_pt) > 0 ? { w_pt: Number(change.w_pt) } : {}), ...(Number(change.h_pt) > 0 ? { h_pt: Number(change.h_pt) } : {}) };
      if (found) {
        found.popup = { ...asObject(found.popup), ...settings };
        if (cleanText(change.name)) found.name = cleanText(change.name).slice(0, 80);
        touched.add(known);
        return known;
      }
      const title = cleanText(change.title).slice(0, 120), text = String(change.text ?? "").trim().slice(0, 1200), written = title || text;
      // As tall as its words need, when nobody said how tall.
      const width = Number(settings.w_pt) || (["bottom", "full"].includes(style) ? paper.w_pt : style === "side" ? Math.round(paper.w_pt * .38) : style === "beside" ? 300 : 480), pad = style === "beside" ? 20 : 34, inner = width - pad * 2;
      const lines = (value: string, size: number) => value.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length * size * .54 / inner)), 0);
      const head = title ? lines(title, 22) * 28 : 0, body = text ? lines(text, 14) * 21 : 0;
      if (written && ["", "window", "beside"].includes(style)) Object.assign(settings, { w_pt: width, h_pt: Number(settings.h_pt) || Math.min(paper.h_pt, Math.round(pad * 2 + head + (head && body ? 12 : 0) + body)) });
      const made = makePopup({ name: cleanText(change.name).slice(0, 80) || title || "Pop-up", popup: { style: "window", ...settings }, background: cleanText(change.background) || "#ffffff" });
      const write = (name: string, value: string, y: number, h: number, size: number, weight: number) => (made.children = [...asArray(made.children), Object.assign(FMDocModel.createNode("text", { name }) as JsonObject, { frame: { x: pad, y, w: inner, h, rotation: 0, z: asArray(made.children).length, layout: "absolute" }, props: { valign: "top", line_height: size > 18 ? 1.25 : 1.5, blocks: value.split("\n").map((line) => ({ id: FMDocModel.generateId("blk"), type: "paragraph", runs: [{ text: line, size_pt: size, weight, color: "var(--fm-text)" }] })) } })]);
      if (title) write("Title", title, pad, head, 22, 700);
      if (text) write("Text", text, pad + (head ? head + 12 : 0), body, 14, 400);
      layout.pages = [...pagesOf(layout), made];
      created.push(idOf(made)); touched.add(idOf(made));
      return idOf(made);
    }
    throw new Error(`Say what each change does: add, button, config, tap, hide or popup (not "${what}").`);
  };
  // New pop-ups first: whatever opens one may be written before it.
  const makes = (change: JsonObject) => change.do === "popup" && !cleanText(change.popup);
  for (const [index, raw] of [...changes.entries()].sort(([a, one], [b, two]) => Number(makes(two)) - Number(makes(one)) || a - b)) {
    const { as, ...change } = raw;
    try { const id = apply(filledIn(change, names) as JsonObject), called = [cleanText(as), ...(makes(raw) ? [cleanText(raw.name)] : [])].filter(Boolean); for (const name of called) names.set(name.replace(/^\$/, ""), id); }
    catch (error) { throw new Error(`Change ${index + 1} (${cleanText(raw.do)}): ${error instanceof Error ? error.message : String(error)}`); }
  }
  const checked = FMDocModel.validateDocument(layout);
  if (!checked.ok) throw new Error(`That would break the presentation: ${checked.errors.slice(0, 3).map((entry) => `${entry.path}: ${entry.message}`).join("; ")}.`);
  // Kept hidden with nothing that brings it back (nothing else in the presentation names it): it was meant to go.
  const written = JSON.stringify(layout), lost = hid.filter((id) => written.split(`"${id}"`).length < 3).map((id) => `${id} is hidden and nothing shows it. Give something a tap that shows it, or take it away with presentation_edit: layout remove.`);
  return { created, names: Object.fromEntries(names), pages: [...touched], covers: [...lost, ...covering(layout, created)] };
}
