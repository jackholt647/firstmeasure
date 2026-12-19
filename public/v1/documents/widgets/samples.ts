// Widgets drawn with sample data, for the template editor and the assistant's pictures of a template only
// (docs/architecture/document-widgets.md, "Samples"). Nothing that resolves, sends, prints or signs a document calls
// this file: a real document's widgets come from documents/widgets/registry.ts, which knows nothing about samples.

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { JsonObject } from "../../platform/storage.js";
import { readOrganizationPricebook } from "../../pricebook/storage.js";
import { generatePieceScope, scopeGenerationSupports } from "../../pricebook/scope-generation.js";
import { badRequest } from "../../platform/errors.js";
import { scopeItemPriceResult } from "../../proposals/scope.js";
import { FMDocModel } from "../schemas.js";
import { sampleInputs, widgetInputGaps, type DocumentWidgetDefinition } from "./definition.js";
import { isCustomWidget, listWidgets, publicDefinition, widgetDefinition, widgetRef } from "./library.js";
import { placedView, runWidget, runWidgetMany } from "./run.js";

const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown) => String(value ?? "").trim();

export type SampleChoice = { sample?: string; controls?: JsonObject };
type BuiltinPreviews = { sample(ref: string, choice?: SampleChoice): { data: unknown } | null; scope(definition: JsonObject, org?: JsonObject): JsonObject; countRows(rows: unknown[], count: number): unknown[] };
let builtins: BuiltinPreviews | null = null;
/** A browser library's file, from a source file (public/v1/documents/widgets) or the built server's copy of it, one
 *  folder deeper (public/v1/dist/documents/widgets). */
export function browserLibraryFile(relative: string, from: string) {
  const places = ["../../../", "../../../../"].map((up) => fileURLToPath(new URL(`${up}libraries/${relative}`, from)));
  return places.find((place) => existsSync(place)) || places[0]!;
}
/** The platform widgets' samples: the same file the editor reads. */
export function builtinPreviews() {
  builtins ||= createRequire(import.meta.url)(browserLibraryFile("doc-widgets/widget-previews.js", import.meta.url)) as BuiltinPreviews;
  return builtins;
}

/** A widget drawn with one of its samples. */
export async function previewWidget(definition: DocumentWidgetDefinition, choice: SampleChoice, settings: JsonObject = {}, inputs: JsonObject = {}) {
  const picked = sampleInputs(definition, text(choice.sample), obj(choice.controls), builtinPreviews().countRows);
  return { sample: picked.sample, ...await runWidget(definition, { inputs: { ...picked.inputs, ...inputs }, settings: { ...picked.settings, ...settings } }) };
}

/** `inputs` stand in for a sample's: what the template already has for them (its own default payments). */
export type PreviewRequest = { key: string; ref: string; config?: JsonObject; inputs?: JsonObject } & SampleChoice;

/** One widget with many samples, settings or positions of a preview control. */
export async function previewMany(definition: DocumentWidgetDefinition, asked: PreviewRequest[]): Promise<JsonObject[]> {
  const picked = asked.map((entry) => sampleInputs(definition, text(entry.sample), obj(entry.controls), builtinPreviews().countRows));
  const drawn = await runWidgetMany(definition, picked.map((sample, at) => ({ inputs: { ...sample.inputs, ...obj(asked[at]!.inputs) }, settings: { ...sample.settings, ...obj(asked[at]!.config) } })));
  return drawn.map((run, at) => run.status === "fulfilled" ? { key: asked[at]!.key, sample: picked[at]!.sample, ...run.value }
    : { key: asked[at]!.key, error: run.reason instanceof Error ? run.reason.message : "It could not be drawn." });
}

/** Draws what an editor shows, a few at a time, with the definition of every widget asked about. */
export async function previewWidgets(orgId: string, requests: PreviewRequest[]) {
  const definitions = new Map<string, DocumentWidgetDefinition | null>();
  for (const ref of new Set(requests.map((entry) => entry.ref))) { const { id, version } = widgetRef(ref); definitions.set(ref, await widgetDefinition(orgId, id, version)); }
  const results: JsonObject[] = [];
  for (const [ref, definition] of definitions) {
    const asked = requests.filter((entry) => entry.ref === ref);
    if (!definition) { results.push(...asked.map((entry) => ({ key: entry.key, error: `There is no widget ${ref}.` }))); continue; }
    results.push(...await previewMany(definition, asked));
  }
  return { results, definitions: Object.fromEntries([...definitions].flatMap(([ref, definition]) => definition ? [[ref, publicDefinition(definition)]] : [])) };
}

/** The widgets an editor offers beside the platform's own. */
export async function widgetCatalogEntries(orgId: string) {
  return (await listWidgets(orgId)).filter((row) => row.version > 0).map((row) => ({
    id: row.id, version: row.version, versions: row.versions, title: row.definition.title, category: row.definition.category, icon: row.definition.icon,
    description: row.definition.description, source: row.source, custom: true, definition: publicDefinition(row.definition)
  }));
}

/** The sample job a template is drawn with when it has none: what it asks for, filled in. */
export function sampleParams(definition: JsonObject): JsonObject {
  const scope = builtinPreviews().scope(definition) as JsonObject, params = obj(scope.params);
  // Options are worked out from lines that hold lines of their own, so a template that shows them gets such lines.
  if (JSON.stringify(list(definition.pages)).includes("scope_packages")) {
    // An option's price is added up from its lines' own amounts, which are in dollars.
    const line = (value: JsonObject) => ({ ...value, amount: Number(value.amount_cents) / 100 }), own = list(params.scope_items).map(obj).map(line);
    params.scope_items = list(params.scope_packages).map(obj).map((option) => ({
      id: option.id, name: option.name, quantity: 1, unit: "job", highlights: option.highlights, selection: { mode: "choice", group_id: "sample_options", selected: option.selected === true },
      children: option.selected === true ? own : [line({ id: `${text(option.id)}_work`, name: text(option.name), quantity: 1, unit: "job", unit_price_cents: option.price_cents, amount_cents: option.price_cents })]
    }));
  }
  return { ...params, customer: obj(params.customer).name ? params.customer : scope.customer, project: obj(params.project).title ? params.project : scope.project };
}

/** Widget data for that picture: a library widget that finds its data in the sample job shows that job, the rest are their own samples. */
export async function sampledWidgetData(orgId: string, definition: JsonObject, resolved: JsonObject, data: JsonObject): Promise<JsonObject> {
  const out: JsonObject = { ...(await sampleWidgetData(orgId, resolved, {})) }, params = sampleParams(definition);
  const empty = (value: unknown) => value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length);
  for (const ref of FMDocModel.widgetRefs(resolved)) {
    const widget = isCustomWidget(ref.id) && data[ref.node_id] ? await widgetDefinition(orgId, ref.id, ref.version) : null;
    if (!widget) continue;
    const mapped = obj(obj(obj(FMDocModel.findNode(resolved, ref.node_id)?.node).props).inputs);
    // A detail only this company asks for has no value in the sample job.
    const missing = Object.entries(widget.inputs).some(([key, input]) => {
      const name = /^params\.([A-Za-z][A-Za-z0-9_]*)$/.exec(text(obj(mapped[key] || input.source).path))?.[1];
      return input.required && !!name && empty(params[name]);
    });
    if (!missing && !widgetInputGaps(widget, definition, mapped).length) out[ref.node_id] = data[ref.node_id];
  }
  return out;
}

/** widget_data for a template drawn with samples: what the assistant looks at. */
export async function sampleWidgetData(orgId: string, definition: JsonObject, choices: Record<string, SampleChoice> = {}): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const ref of FMDocModel.widgetRefs(definition)) {
    const choice = choices[ref.node_id] || {};
    if (isCustomWidget(ref.id)) {
      const widget = await widgetDefinition(orgId, ref.id, ref.version);
      const node = obj(FMDocModel.findNode(definition, ref.node_id)?.node);
      const drawn = widget ? await previewWidget(widget, choice, obj(obj(node.props).config)).catch(() => null) : null;
      out[ref.node_id] = drawn ? { view: placedView(drawn.view, ref.node_id), outputs: drawn.outputs } : null;
      continue;
    }
    out[ref.node_id] = builtinPreviews().sample(ref.id, choice)?.data ?? null;
  }
  return out;
}

const PIECES = [["roof_replacement", "Roof replacement"], ["gutters", "Gutters"], ["siding_replacement", "Siding"]] as const;
/** An ordinary house, to see the price book work before there is a job. */
const HOUSE: Record<string, Array<[string, string, number, string]>> = {
  roof_replacement: [["pitch4to6Squares", "Roof area, 4 to 6 pitch", 24, "sq"], ["pitch6to8Squares", "Roof area, 6 to 8 pitch", 4, "sq"], ["wastePercent", "Waste", 12, "%"], ["eavesLf", "Eaves", 140, "ft"], ["rakesLf", "Rakes", 90, "ft"], ["ridgesLf", "Ridges", 46, "ft"], ["hipsLf", "Hips", 20, "ft"], ["valleyLf", "Valleys", 32, "ft"]],
  gutters: [["gutterLf", "Gutters", 180, "ft"], ["downspoutLf", "Downspouts", 60, "ft"]],
  siding_replacement: [["wallNetArea", "Wall area", 2140, "sq ft"], ["wallTerminationsLf", "Trim", 380, "ft"]]
};
const MEASURE_WORDS: Record<string, string> = { eavesLf: "eaves", rakesLf: "rakes", ridgesLf: "ridges", hipsLf: "hips", valleyLf: "valleys", valleysLf: "valleys", shingleSquares: "shingled area", roofSquares: "roof area", flatRoofSquares: "flat roof area", stepFlashingLf: "step flashing", headwallFlashingLf: "headwall flashing", gutterLf: "gutters", downspoutLf: "downspouts", wallNetArea: "wall area", wallTerminationsLf: "wall trim" };
const measureWords = (name: string) => MEASURE_WORDS[name] || name.replace(/Lf$|Squares$/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();

/** How the organization's price book turns measurements into priced lines: the "price_book_lines" part of a full view. */
export async function priceBookLines(orgId: string, input: { piece?: string; measurements?: JsonObject }) {
  const piece = text(input.piece) || "roof_replacement";
  if (!scopeGenerationSupports(piece) || !HOUSE[piece]) throw badRequest("widget_lines_piece", "Choose roofing, gutters or siding.");
  const house = HOUSE[piece]!, given = obj(input.measurements);
  const measurements = house.map(([key, label, value, unit]) => ({ key, label, unit, value: Number.isFinite(Number(given[key])) && given[key] !== "" && given[key] !== null && given[key] !== undefined ? Math.max(0, Number(given[key])) : value }));
  const pieces = PIECES.map(([id, title]) => ({ id, title }));
  const catalog = (await readOrganizationPricebook(orgId)).catalog as unknown as JsonObject;
  let root: JsonObject;
  try { root = generatePieceScope(catalog, piece, Object.fromEntries(measurements.map((entry) => [entry.key, entry.value]))); }
  catch (error) { return { piece, pieces, measurements, lines: [], total_cents: 0, problem: error instanceof Error ? error.message : "The price book could not make these lines." }; }
  const items = list(catalog.items).map(obj), children = list(root.children).map(obj);
  const rows = children.length ? children : [root];
  const lines = rows.filter((row) => row.included !== false && obj(row.selection).selected !== false).map((row) => {
    const item = items.find((entry) => text(entry.id) === text(obj(row.pricebook_ref).item_id)) || {};
    const formula = obj(Object.keys(obj(row.formula_config)).length ? row.formula_config : item.formulaConfig);
    const words = list(formula.tokens).map(obj).map((token) => text(token.type) === "measurement" ? measureWords(text(token.value)) : text(token.value).replace("*", "×").replace("/", "÷")).join(" ");
    return { item_id: text(item.id), name: text(row.display_name || row.name), formula: words ? `${words}${formula.includeWaste ? " + waste" : ""}` : "", quantity: Number(String(row.quantity).replace(/,/g, "")) || 0, unit: text(row.unit), unit_price_cents: Math.round((Number(row.unit_price) || 0) * 100), amount_cents: scopeItemPriceResult(row).amount_cents };
  });
  return { piece, pieces, measurements, lines, total_cents: lines.reduce((sum, row) => sum + row.amount_cents, 0) };
}
