// Document widgets in the shared assistant (docs/architecture/document-widgets.md, "For the assistant").
//
// There is no separate widget agent: the assistant that edits a template (documents/template-assistant.ts) also sets up,
// changes and builds the items in it. A widget is one definition with its own samples, settings and sandboxed code; a
// save is refused with what to fix until every sample draws, so nothing half made reaches a template. What a widget
// shows of money comes from our pricing code, and signing and charging stay the platform's own widgets.

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, parseJsonArg, toolError, type JsonObject } from "../agents/util.js";
import { pushWidgetRender } from "../flows/agentic.js";
import { documentPageImages, find, placementOf } from "./editing-assistant.js";
import { FMDocModel } from "./schemas.js";
import { sourceProblems, widgetInputGaps, widgetSettings, type DocumentWidgetDefinition, type WidgetSource } from "./widgets/definition.js";
import { WIDGET_KIT_GUIDE } from "./widgets/kit.js";
import { DRAFT_VERSION, listWidgets, publishWidgetDraft, saveWidgetDraft, widgetDefinition, widgetRef } from "./widgets/library.js";
import { placedView } from "./widgets/run.js";
import { builtinPreviews, previewWidget } from "./widgets/samples.js";

/** What the template tools lend: one way to find, read and save a template, one set of access checks. */
export type WidgetToolHost = {
  tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: AgentTool["execute"]): AgentTool;
  templateProp: JsonObject;
  templateArg(run: AgentRun, args: JsonObject): Promise<string>;
  read(run: AgentRun, templateId: string): Promise<{ definition: JsonObject; revision: number }>;
  save(run: AgentRun, templateId: string, definition: JsonObject, revision: number, note: string): Promise<JsonObject>;
  /** The template the person has open beside the conversation; "" when none is. */
  onScreen(run: AgentRun): string;
};

type Builtin = { samples?: JsonObject[]; looks?: JsonObject[]; settings?: JsonObject[]; explain?: string[] };
const builtin = (id: string) => (builtinPreviews() as unknown as { get(id: string): Builtin | null }).get(id);

const EXAMPLE = {
  title: "Roof areas", icon: "fa-table-cells-large", category: "data", description: "Each part of the roof with its size and pitch.",
  inputs: { areas: { type: "rows", label: "Roof areas", required: true, source: { kind: "document", path: "params.roof_areas" }, fields: { name: "text", squares: "number", pitch: "text" } } },
  settings: [
    { key: "heading", label: "Heading", kind: "text", default: "Your roof" },
    { key: "style", label: "Style", kind: "select", default: "table", options: [{ value: "table", label: "Table" }, { value: "cards", label: "Cards" }], advanced: true }
  ],
  looks: [{ id: "table", title: "Table", settings: { style: "table" } }, { id: "cards", title: "Cards", settings: { style: "cards" } }],
  samples: [
    { id: "house", title: "An ordinary house", inputs: { areas: [{ name: "Main roof", squares: 24, pitch: "6/12" }, { name: "Garage", squares: 6.5, pitch: "4/12" }] } },
    { id: "one", title: "One roof", inputs: { areas: [{ name: "Whole roof", squares: 18, pitch: "8/12" }] } }
  ],
  preview: [{ key: "count", kind: "range", label: "Number of areas", input: "areas", min: 1, max: 12 }],
  outputs: { total_squares: { type: "number", label: "Total squares" } },
  explain: ["The areas come from the job's measurements.", "Their sizes are added up for the total."],
  frame: { w: 540, h: 140 },
  code: [
    "const squares = inputs.areas.reduce((sum, area) => sum + area.squares, 0);",
    "const table = (area) => ui.stack([ui.row([ui.text(area.name, { grow: true, weight: 600 }), ui.text(area.pitch, { width: 70, align: 'right', color: 'muted' }), ui.text(ui.number(area.squares, 1) + ' sq', { width: 80, align: 'right' })], { pad: [7, 0] }), ui.line()]);",
    "const card = (area) => ui.stack([ui.text(area.name, { size: 9, color: 'muted' }), ui.text(ui.number(area.squares, 1) + ' sq', { size: 16, weight: 800 })], { gap: 2, pad: [10, 12], border: true, radius: 8 });",
    "const cards = settings.style === 'cards';",
    "return {",
    "  view: ui.stack([settings.heading ? ui.text(settings.heading, { size: 14, weight: 750, font: 'display' }) : null, ui.rows(inputs.areas.map(cards ? card : table), cards ? { columns: 2, gap: 10 } : {})], { gap: 6 }),",
    "  outputs: { total_squares: squares }",
    "};"
  ].join("\n")
};

const GUIDE = `A widget is one JSON definition: title, icon (fa-...), category (data|commerce|media|layout|input), description, inputs, settings, looks, samples, preview, outputs, code, explain, full_view?, frame.
inputs: { name: { type: rows|text|number|money|date|boolean|image|object, label, required, source?, fields? (for rows: column -> text|number|money|date|boolean|image|object) } }. source is where a document has it: {kind:"document", path} reads params.*, computed.*, outputs.*, project.*, customer.*, org.* or doc.* (an expression such as coalesce(params.scope_rows, params.scope_items) is fine); {kind:"published", provider, export, args?, path?} reads FirstMate's live data as the person viewing; {kind:"widget", node, output} reads another item on the same template. Data the document already has is read where it is, never copied: the job's lines are coalesce(params.scope_rows, params.scope_items) (rows of name, description, quantity, unit, amount_cents, depth), payments are params.payment_schedule, totals are computed.subtotal_cents, computed.tax_cents and computed.total_cents. Money is whole cents.
settings: [{ key, label, kind: text|textarea|number|toggle|select|color|media|list|range, default, options?, min?, max?, when?: {key, equals}, advanced?, help? }]. A few that matter to the person, in plain words; the rest advanced. looks: [{ id, title, settings }] are the pictures they choose from.
samples: two or more genuinely different situations (a small job and a big one, long words, a discount), complete and believable, never "Item 1" or placeholder text; the person switches between them. preview: [{ key, kind:"range", label, input, min, max }] lets them change how many rows are shown.
code: JavaScript with inputs, settings, ui and pricing in scope; return { view, outputs }. No network, no DOM, no clock. Handle one row and many, missing values and long words. What it draws is read by the customer: where something is not known yet (an optional input that is empty), leave that line or column out, so the rest still reads complete; never print an instruction or a state such as "Set a date", "Not set" or "TBD".
${WIDGET_KIT_GUIDE}
full_view: { title, button, sections: [data|price_book_lines|settings|outputs] } only when there is data or a calculation worth checking; most widgets need none. explain: the calculation in at most 4 short steps, shown behind a small info button.
The settings tray never holds explanatory text: labels of a few words, and help (one short sentence, an info button) only where a label cannot say it. Never use a setting, label or title to explain how the widget works.
A widget never signs, charges or sends anything: use doc.signature and doc.pay_now for that and change their look and settings.`;

const PARAM_TYPES: Record<string, string> = { rows: "list", money: "currency", number: "number", date: "date", boolean: "boolean", image: "media", object: "object" };
const settingsOf = (value: unknown): JsonObject => Object.fromEntries(Object.entries(asObject(value)).filter(([key]) => /^[a-zA-Z][a-zA-Z0-9_]*$/.test(key)));

/** A refusal says everything that is wrong at once. */
function refusal(error: unknown) {
  const errors = asArray(asObject(asObject(error).details).errors).map(cleanText).filter(Boolean);
  return errors.length ? toolError(...errors) : toolError(errorMessage(error));
}

type Found = { id: string; version: number; definition: DocumentWidgetDefinition | null; has_draft: boolean };
/** A widget by id, `id@version` or title; without a version, its newest. A built-in one (doc.*) has no definition. */
async function widgetArg(run: AgentRun, value: unknown): Promise<Found> {
  const wanted = cleanText(value);
  if (!wanted) throw new Error("Say which widget: call document_widgets_list and pass its id.");
  const named = widgetRef(wanted);
  if (named.id.startsWith("doc.")) {
    if (!builtin(named.id)) throw new Error(`There is no widget ${named.id}. Call document_widgets_list.`);
    return { ...named, definition: null, has_draft: false };
  }
  const all = await listWidgets(run.orgId, { retired: true });
  const row = all.find((entry) => entry.id === named.id) || all.find((entry) => entry.definition.title.toLowerCase() === wanted.toLowerCase());
  if (!row) throw new Error(`There is no widget "${wanted}". Call document_widgets_list.`);
  const version = row.id === named.id && wanted.includes("@") ? named.version : row.version;
  const definition = await widgetDefinition(run.orgId, row.id, version);
  if (!definition) throw new Error(`${row.id} has no version ${version}.`);
  return { id: row.id, version, definition, has_draft: row.has_draft === true };
}

const summary = (id: string, version: number, definition: DocumentWidgetDefinition) => ({
  widget: version ? `${id}@${version}` : id, title: definition.title, description: definition.description,
  needs: Object.entries(definition.inputs).map(([key, input]) => `${key} (${input.type}${input.required ? "" : ", optional"}): ${input.label}`),
  settings: definition.settings.map((field) => field.key), looks: definition.looks.map((look) => look.id), samples: definition.samples.map((sample) => `${sample.id}: ${sample.title}`)
});

/** A source as the assistant gives it: a path, or the whole source; null or "" goes back to the widget's own. */
function sourceArg(name: string, value: unknown): WidgetSource | null {
  if (value === null || value === "") return null;
  const source = (typeof value === "string" ? { kind: "document", path: value } : asObject(value)) as WidgetSource;
  const problems = sourceProblems(name, source);
  if (problems.length) throw new Error(problems.join(" "));
  return source;
}

const flowFrame = { x: 0, y: 0, w: 0, h: "auto", rotation: 0, z: 0, layout: "flow", constraints: { h: "left", v: "top" } };

type Shot = { sample?: string; look?: string; settings: JsonObject; count?: number };
/** Pictures of one widget alone on a page, drawn as a PDF is. */
async function widgetPictures(run: AgentRun, ref: string, definition: DocumentWidgetDefinition, shots: Shot[]) {
  const images: unknown[] = [], shown: JsonObject[] = [];
  for (const shot of shots) {
    const look = definition.looks.find((entry) => entry.id === shot.look);
    if (shot.look && !look) throw new Error(`It has no look "${shot.look}": ${definition.looks.map((entry) => cleanText(entry.id)).join(", ") || "none"}.`);
    const control = definition.preview[0];
    const drawn = await previewWidget(definition, { sample: shot.sample, controls: shot.count && control ? { [control.key]: shot.count } : {} }, { ...asObject(look?.settings), ...shot.settings });
    const model = FMDocModel as unknown as { createDocument(value: JsonObject): JsonObject; createPage(value: JsonObject): JsonObject; createNode(type: string, value: JsonObject): JsonObject };
    const node = model.createNode("widget", { anchor: "flow", frame: flowFrame, props: { widget: ref, config: {} } });
    const body = model.createNode("frame", {
      frame: { x: 104, y: 60, w: 460, h: 672, rotation: 0, z: 0, layout: "flow", constraints: { h: "stretch", v: "top" } },
      props: { flow: { direction: "column", gap: 0, padding: [0, 0, 0, 0], align: "stretch" }, overflow: "paginate", page_region: "body" }
    });
    body.children = [node];
    const document = model.createDocument({}), page = model.createPage({});
    page.children = [body];
    document.pages = [page];
    const id = cleanText(node.id), data = { view: placedView(drawn.view, id), outputs: drawn.outputs };
    const rendered = await documentPageImages(run.orgId, { document_type: "generic", status: "draft", title: definition.title, params: {} }, [1, 2], document, async () => ({ [id]: data }));
    if (!rendered.images.length) throw new Error(rendered.error || "It could not be drawn.");
    images.push(...rendered.images.map((entry) => entry.image));
    shown.push({ sample: shot.sample || definition.samples[0]!.id, ...(look ? { look: look.id } : {}), pages: rendered.pageCount, outputs: drawn.outputs, ...(rendered.layoutProblems.length ? { to_fix: rendered.layoutProblems } : {}) });
  }
  return { shown, model_images: images };
}

/** The children a placement is in, to put a node among. */
function siblings(definition: JsonObject, place: { parent_id?: string; page_id?: string }) {
  const owner = place.parent_id ? find(definition, place.parent_id)?.node : (definition.pages as JsonObject[]).find((page) => cleanText(page.id) === place.page_id);
  if (!owner) throw new Error("There is no such place on this template.");
  return owner as JsonObject & { children?: JsonObject[] };
}

/**
 * Where a new item goes when nobody named a neighbour: between the blocks of the page's text, never over them, in a
 * header or footer, or after the signatures. What is about money goes under the payments.
 */
export function placeInText(definition: JsonObject, widgetId: string, place: { parent_id?: string; page_id?: string; index: number }, named: boolean) {
  const children = (node: unknown) => asArray(asObject(node).children).map(asObject), propsOf = (node: JsonObject) => asObject(node.props);
  const edge = (node: JsonObject) => /^(header|footer)/.test(cleanText(propsOf(node).page_region));
  const pages = asArray(definition.pages).map(asObject), inside = (node: JsonObject, id: string): boolean => cleanText(node.id) === id || children(node).some((child) => inside(child, id));
  const page = pages.find((entry) => place.parent_id ? children(entry).some((child) => inside(child, place.parent_id!)) : cleanText(entry.id) === place.page_id);
  const body = children(page).filter((node) => node.type === "frame" && !edge(node) && cleanText(asObject(propsOf(node).flow).direction) !== "row" && Object.keys(asObject(propsOf(node).flow)).length > 0).sort((a, b) => children(b).length - children(a).length)[0];
  if (!body) return place;
  const within = children(page).find((node) => place.parent_id && inside(node, place.parent_id));
  const misplaced = !place.parent_id || (!!within && edge(within));
  if (!misplaced && (named || place.parent_id !== cleanText(body.id))) return place;
  const blocks = children(body), holds = (node: JsonObject, what: RegExp): boolean => what.test(cleanText(propsOf(node).widget)) || children(node).some((child) => holds(child, what));
  const signing = blocks.findIndex((node) => holds(node, /^doc\.signature@/)), end = signing === -1 ? blocks.length : signing;
  let index = end;
  if (/financing|pay/.test(widgetId)) {
    const paid = blocks.slice(0, end).map((node) => holds(node, /payment|pay_now/)).lastIndexOf(true);
    // Under the payments and what is said about them, before the space that ends the section.
    if (paid !== -1) { index = paid + 1; while (index < end && blocks[index]!.type === "text" && index < paid + 2) index += 1; }
  }
  if (index === end) while (index > 0 && blocks[index - 1]!.type === "frame" && !children(blocks[index - 1]).length) index -= 1;
  return { parent_id: cleanText(body.id), index };
}

export function documentWidgetTools(host: WidgetToolHost): AgentTool[] {
  const { tool, templateProp } = host;
  return [
    tool("document_widgets_list", "List the items (widgets) a document template can hold: FirstMate's own (fm.* can be copied and changed; doc.* are built in) and this company's own (org.*), with the data each needs, its settings, looks and samples.", {}, [], false, async (run) => {
      const { DOCUMENT_WIDGET_CATALOG } = await import("./api.js");
      const { isCapabilityEnabled } = await import("../platform/capabilities.js");
      const switchOn = (key: string) => isCapabilityEnabled(run.orgId, key).catch(() => false);
      const financingOn = (await switchOn("financing.offers")) && (await switchOn("financing.documents"));
      return {
        widgets: (await listWidgets(run.orgId)).map((row) => ({ ...summary(row.id, row.version, row.definition), from: row.source === "library" ? "FirstMate" : "this company", ...(row.has_draft ? { has_draft: true } : {}) })),
        built_in: DOCUMENT_WIDGET_CATALOG.map((entry) => {
          const known = builtin(cleanText(entry.id));
          return { widget: `${entry.id}@${entry.version}`, title: entry.title, ...(entry.id === "doc.financing" && !financingOn ? { off: FINANCING_OFF } : {}), settings: asArray(known?.settings).map((field) => cleanText(asObject(field).key)), looks: asArray(known?.looks).map((look) => cleanText(asObject(look).id)), samples: asArray(known?.samples).map((sample) => cleanText(asObject(sample).id)) };
        })
      };
    }),
    tool("document_widget_read", "Read one widget in full (its code included), to set it up, copy it or change it. Without a widget: how to write one, with a complete example. Read that before you write your first.", { widget: { type: "string", description: "Its id (fm.line_items, org.…) or id@version." } }, [], false, async (run, args) => {
      if (!cleanText(args.widget)) return { guide: GUIDE, example: EXAMPLE };
      const found = await widgetArg(run, args.widget);
      if (!found.definition) {
        const known = builtin(found.id)!;
        return { widget: found.id, built_in: true, settings: known.settings ?? {}, looks: known.looks ?? [], samples: asArray(known.samples).map(asObject).map((sample) => ({ id: sample.id, title: sample.title })), explain: known.explain ?? "", note: "Built in: its settings and look can be changed on a template, its code cannot." };
      }
      return { widget: `${found.id}@${found.version}`, ...(found.has_draft ? { has_draft: true, note: `Its unpublished draft is ${found.id}@0.` } : {}), definition: found.definition, kit: WIDGET_KIT_GUIDE };
    }),
    tool("document_widget_write", "Make a new widget for this company, or change one it has. Give definition (the whole definition as a JSON string) or changes (only the top-level parts that change: code, settings, samples...). widget: the org.* widget to change; copy_of: start from any fm.* or org.* widget (to change how FirstMate's line items look or work, copy it). Every sample is drawn before it is saved; a refusal lists everything to fix. Saved as a draft: look at it with document_widget_view, then put it on the template with document_widget_place.", {
      widget: { type: "string" }, copy_of: { type: "string" },
      definition: { type: "string", description: "The whole definition as a JSON string." }, changes: { type: "string", description: "A JSON object of the parts to replace." }
    }, [], true, async (run, args) => {
      try {
        const copying = cleanText(args.copy_of), changing = copying ? "" : cleanText(args.widget);
        const base = copying || changing ? await widgetArg(run, copying || changing) : null;
        if (base && !base.definition) return toolError(`${base.id} is built in and cannot be copied. Change its settings with document_widget_place, or build one that shows the same data.`);
        // A change goes on top of the draft when there is one.
        const current = changing && base ? await widgetDefinition(run.orgId, base.id, DRAFT_VERSION) || base.definition : base?.definition;
        const changes = cleanText(args.changes) ? parseJsonArg(args.changes, "changes") : {};
        const whole = cleanText(args.definition) ? parseJsonArg(args.definition, "definition") : current;
        if (!whole) return toolError("Give the definition, or copy_of or widget with changes.");
        const next: JsonObject = { ...asObject(whole), ...changes };
        if (copying) {
          delete next.retired;
          if (!changes.title && !cleanText(args.definition)) next.title = `${cleanText(next.title)} (ours)`;
        }
        const saved = await saveWidgetDraft(run.ctx!, next, changing && base ? base.id : "");
        run.changeLog.push(`${changing ? "Changed" : "Made"} a document widget.`);
        return {
          ok: true, widget: saved.id, title: saved.definition.title, samples: saved.definition.samples.map((sample) => sample.id), looks: saved.definition.looks.map((look) => look.id),
          next: "Look at every sample and look with document_widget_view, fix what looks off and everything in to_fix, then put it on the template with document_widget_place (update: true where it is already placed)."
        };
      } catch (error) {
        return refusal(error);
      }
    }),
    tool("document_widget_view", "Look at a widget as pictures, drawn exactly as a PDF is, with its samples. shots: up to 4 of {sample?, look?, settings?, count? (how many rows)}. Without shots: its first sample in every look. A company widget with a draft shows the draft.", {
      widget: { type: "string" }, shots: { type: "array", items: { type: "object", properties: { sample: { type: "string" }, look: { type: "string" }, settings: { type: "object", additionalProperties: true }, count: { type: "integer" } }, additionalProperties: false } }
    }, ["widget"], false, async (run, args) => {
      const found = await widgetArg(run, args.widget);
      if (!found.definition) return toolError("A built-in item is seen on a template: place it and use document_template_view.");
      const draft = !cleanText(args.widget).includes("@") && found.has_draft ? await widgetDefinition(run.orgId, found.id, DRAFT_VERSION) : null;
      const definition = draft || found.definition;
      const asked = asArray(args.shots).map(asObject).slice(0, 4).map((shot): Shot => ({ sample: cleanText(shot.sample) || undefined, look: cleanText(shot.look) || undefined, settings: settingsOf(shot.settings), count: Number(shot.count) || undefined }));
      const shots = asked.length ? asked : definition.looks.length ? definition.looks.slice(0, 4).map((look): Shot => ({ look: look.id, settings: {} })) : [{ settings: {} }];
      return { widget: found.id, ...(await widgetPictures(run, `${found.id}@${draft ? DRAFT_VERSION : found.version}`, definition, shots)) };
    }),
    tool("document_widget_publish", "Add this company's widget draft to its library as the next version, so any template can use it. Templates that already use it keep the version they have until it is updated there. document_widget_place does this by itself for a widget that has a draft.", { widget: { type: "string" } }, ["widget"], true, async (run, args) => {
      try {
        const result = await publishWidgetDraft(run.ctx!, (await widgetArg(run, args.widget)).id);
        return { ok: true, widget: `${result.id}@${result.version}`, ...(result.published ? {} : { note: "There was nothing new to add." }) };
      } catch (error) {
        return refusal(error);
      }
    }),
    tool("document_widget_place", "Put a widget on a document template, or change one that is on it (node_id, from document_template_read): its settings, look, where its data comes from, or its version. New: before or after a node to put it there; without one it goes in the text at a sensible place (payments and financing under the payment section, the rest before the signatures); or replaces: the node ids it takes the place of (the parts of an old list: its titles, rows and totals). inputs: { name: \"params.x\" } maps its data when the template keeps it somewhere else; ask: true adds what the template does not have yet to what a document asks for. A setting given as null goes back to its default. A company widget with a draft is published first.", {
      template: templateProp, widget: { type: "string" }, node_id: { type: "string" }, before: { type: "string" }, after: { type: "string" }, inside: { type: "string" }, replaces: { type: "array", items: { type: "string" } },
      look: { type: "string" }, settings: { type: "object", additionalProperties: true }, inputs: { type: "object", additionalProperties: true }, ask: { type: "boolean" },
      update: { type: "boolean", description: "Move a placed widget to its newest version." }
    }, [], true, async (run, args) => {
      try {
        const templateId = await host.templateArg(run, args);
        const { definition: stored, revision } = await host.read(run, templateId);
        const definition = FMDocModel.deepClone(stored) as JsonObject;
        const nodeId = cleanText(args.node_id), placed = nodeId ? find(definition, nodeId)?.node : null;
        if (nodeId && cleanText(asObject(placed).type) !== "widget") return toolError(`${nodeId} is not a widget on this template. Nothing was saved.`);
        const standing = cleanText(asObject(placed?.props).widget), asked = cleanText(args.widget);
        if (!asked && !standing) return toolError("Say which widget to place.");
        // A placed one keeps its version unless another is named or it is updated.
        let found = await widgetArg(run, asked || (args.update === true ? widgetRef(standing).id : standing));
        if (found.id.startsWith("org.") && found.has_draft && (asked ? !asked.includes("@") : args.update === true)) {
          await publishWidgetDraft(run.ctx!, found.id);
          found = await widgetArg(run, found.id);
        }
        const widget = found.definition;
        if (widget && !found.version) return toolError(`${found.id} has not been published: place it by its id, without @0.`);

        let node = placed as JsonObject | null;
        if (!node) {
          const replaced = asArray(args.replaces).map(cleanText).filter(Boolean);
          const missing = replaced.find((gone) => !find(definition, gone));
          if (missing) return toolError(`There is no node ${missing} on this template. Nothing was saved.`);
          const beside = cleanText(args.before) || cleanText(args.after), somewhere = beside || cleanText(args.inside);
          const asked = somewhere || replaced.length ? placementOf(definition, somewhere ? args : { before: replaced[0]! }) : { page_id: cleanText(asObject((definition.pages as JsonObject[])[0]).id), index: 0 };
          const place = replaced.length && !somewhere ? asked : placeInText(definition, found.id, asked, !!beside);
          const owner = siblings(definition, place), flow = asObject(asObject(owner.props).flow), across = cleanText(flow.direction) === "row";
          // On a bare page nothing flows: it goes under what is there.
          const under = Math.max(48, ...(owner.children || []).map((child) => asObject(child.frame)).map((frame) => (Number(frame.y) || 0) + (Number(frame.h) || 0) + 12));
          const placing = Object.keys(flow).length
            ? { anchor: "flow", frame: { ...flowFrame, ...(across ? { grow: 1 } : {}) } }
            : { frame: { x: 48, y: under, w: Math.min(516, widget?.frame.w || 240), h: widget?.frame.h || 100, rotation: 0, z: 0 } };
          node = FMDocModel.createNode("widget", { name: widget?.title || "", ...placing, props: { widget: "", config: {} } } as never) as JsonObject;
          owner.children = [...(owner.children || []).slice(0, place.index), node, ...(owner.children || []).slice(place.index)];
          for (const gone of replaced) {
            const at = find(definition, gone);
            if (!at) continue;
            const from = siblings(definition, at.parent ? { parent_id: cleanText(at.parent.id) } : { page_id: cleanText(at.page?.id) });
            from.children = (from.children || []).filter((child) => cleanText(child.id) !== gone);
          }
        }

        const props: JsonObject = { ...asObject(node.props), widget: `${found.id}@${found.version}` };
        const looks = (widget ? widget.looks : asArray(builtin(found.id)?.looks)).map(asObject);
        const look = looks.find((entry) => entry.id === cleanText(args.look));
        if (cleanText(args.look) && !look) return toolError(`It has no look "${cleanText(args.look)}": ${looks.map((entry) => cleanText(entry.id)).join(", ") || "none"}. Nothing was saved.`);
        const given = settingsOf(args.settings);
        const keys = widget ? widget.settings.map((field) => field.key) : [];
        const unknown = widget ? Object.keys(given).filter((key) => !keys.includes(key)) : [];
        if (unknown.length) return toolError(`It has no setting ${unknown.join(", ")}: ${keys.join(", ")}. Nothing was saved.`);
        props.config = Object.fromEntries(Object.entries({ ...asObject(props.config), ...asObject(look?.settings), ...given }).filter(([, value]) => value !== null));

        const mapped: JsonObject = { ...asObject(props.inputs) };
        for (const [name, value] of Object.entries(asObject(args.inputs))) {
          if (!widget?.inputs[name]) return toolError(widget ? `It has no input ${name}: ${Object.keys(widget.inputs).join(", ")}. Nothing was saved.` : "A built-in item's data is in its settings. Nothing was saved.");
          const source = sourceArg(name, value);
          if (source) mapped[name] = source;
          else delete mapped[name];
        }
        let gaps = widget ? widgetInputGaps(widget, definition, mapped) : [];
        if (widget && gaps.length && args.ask === true) {
          const params: JsonObject = { ...asObject(definition.params) };
          for (const gap of gaps) {
            const wanted = cleanText(asObject(mapped[gap.input] || widget.inputs[gap.input]!.source).path);
            const key = /^params\.([A-Za-z][A-Za-z0-9_]*)$/.exec(wanted)?.[1] || gap.input;
            if (!params[key]) params[key] = { type: PARAM_TYPES[gap.type] || "text", label: gap.label };
            mapped[gap.input] = { kind: "document", path: `params.${key}` };
          }
          definition.params = params;
          gaps = widgetInputGaps(widget, definition, mapped);
        }
        if (Object.keys(mapped).length) props.inputs = mapped;
        else delete props.inputs;
        node.props = props;

        const saved = await host.save(run, templateId, definition, revision, placed ? "Changed an item on a document template." : "Added an item to a document template.");
        const id = cleanText(node.id);
        if (host.onScreen(run) === templateId) pushWidgetRender(run, { widget: "template", open: true, set: { view: "settings", node: id } });
        return {
          ...saved, node_id: id, widget: props.widget, settings: widget ? widgetSettings(widget, asObject(props.config)) : props.config,
          ...(gaps.length ? { needs: gaps.map((gap) => `${gap.input}: this template has no "${gap.label}". Map it with inputs, or call again with node_id and ask: true so a document asks for it.`) } : {})
        };
      } catch (error) {
        return refusal(error);
      }
    }),
    tool("document_widget_open", "Show the person an item of the open template: select it and open its settings (view \"settings\"), its full view where its data and calculation can be checked (view \"full\", for items that have one), the template's own settings (\"template_settings\"), or go back to the document (\"document\"). sample and count change only what the preview shows: another sample situation, how many rows. Use it to point at what you changed and to look at something together.", {
      node_id: { type: "string" }, view: { type: "string", enum: ["settings", "full", "document", "template_settings"] }, sample: { type: "string" }, count: { type: "integer" }
    }, [], false, async (run, args) => {
      const templateId = host.onScreen(run);
      if (!templateId) return toolError("No template is open beside this conversation. Open it with document_template_show.");
      const view = cleanText(args.view) || "settings", nodeId = cleanText(args.node_id);
      if (!nodeId && (view === "settings" || view === "full")) return toolError("Say which item (node_id).");
      if (nodeId) {
        const node = find((await host.read(run, templateId)).definition, nodeId)?.node;
        if (!node) return toolError(`There is no node ${nodeId} on this template.`);
        const { id, version } = widgetRef(cleanText(asObject(node.props).widget));
        if (view === "full" && !(await widgetDefinition(run.orgId, id, version))?.full_view) return toolError("This item has no full view: everything about it is in its settings.");
      }
      const count = Math.min(200, Math.round(Number(args.count) || 0));
      pushWidgetRender(run, { widget: "template", open: true, set: { view, ...(nodeId ? { node: nodeId } : {}), ...(cleanText(args.sample) ? { sample: cleanText(args.sample) } : {}), ...(count > 0 ? { count: String(count) } : {}) } });
      return { ok: true, shown: view };
    })
  ];
}

const FINANCING_OFF = "Draws nothing until Customer Financing and Financing on Documents are on (Settings).";

export const documentWidgetInstructions = `## Items on a template (widgets)
Line items, payments, signature, amount due, photos and anything the company has built are items. Clicking one opens its settings beside the document; the preview there has sample situations and a slider, which never change a real document. You can do the same and more: document_widget_place changes an item's settings, look and data; document_widget_write copies one and changes how it looks or works, or builds a new one from what they describe.
Work in this order: read what exists (document_widgets_list) and prefer a setting or a look, then a copy, then a new widget. Read document_widget_read without a widget before your first. Write the data it needs and two or more real situations first, then its look and settings. Look at every sample and look with document_widget_view and fix what is off. Then place it, and say in one sentence what it does and what they can change there. Do not ask for permission at each step, and do not describe the code.
Items read the document's own data (the job's lines, payments, totals), so one list feeds everything: never make a second copy and never write sample values into a template. Money is worked out by our pricing code (pricing.* in a widget): never compute it. doc.signature and doc.pay_now sign and charge: change their look and settings, and never build a replacement. A placed item keeps its version until it is updated there (update: true).
Financing is doc.financing. When they ask for financing, monthly payments or a lender, place it (leave out before and after: it goes under the payment section; its offer setting sends the customer to all the company's financing options, or straight to a home equity line of credit or a personal loan) and say it shows the company's financing options with each lender's required wording, a QR code when printed and a button online. Never write financing text, rates, amounts or a lender's name into a template, and never build a financing widget: only doc.financing carries the lenders' approved copy and disclosures. If document_widgets_list marks it off, still place it and tell them it stays empty until Customer Financing and Financing on Documents are turned on in Settings.
ui_context says what is open in the template workspace: template_item is the item whose settings are showing, and template_view is "full" when its full view is. "This" means what is selected (ui_context.selected_id), else that item.`;
