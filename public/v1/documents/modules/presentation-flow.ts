// The presentation workspace (GP-755, config `flow_template/presentation_edit`): a presentation opened in its editor is
// an agentic workspace about it (subject `presentation`, one conversation per presentation), as templates and workflows
// are: the conversation on the left and the slides beside it (apps/documents/presentation-editor.js, its host widget
// `presentation`). The agent reads the slides and changes them with the tools below; every change is saved as the
// presentation's draft (presentation-editing.ts), which the open editor follows. Proposals use it once it is published.

import type { AgentRun, AgentTool } from "../../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, toolError, type JsonObject } from "../../agents/util.js";
import { noteChange, noteDone, registerEditorFlow, registerEditorRestore, rememberEdit, summarized, takeSummary, undoing, type EditorRecord } from "../../flows/editor-assistant.js";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { forbidden } from "../../platform/errors.js";
import { pageFacts } from "../document-facts.js";
import { drawnProblems, resized } from "../text-look.js";
import { applyLayoutChanges, drawDocumentPages, LAYOUT_OPS, layoutChanges, outline, stylesInUse } from "../editing-assistant.js";
import { editText } from "../marketing/assistant.js";
import { FMDocModel } from "../schemas.js";
import { presentationPagesInput } from "./presentation-picture.js";
import { applyInteractions, describeForSlide, dropTapsTo, eachAction, findForSlide, INTERACT_GUIDE, interactionsOf, popupsOpenedBy, saveOwn, taps, visualOffers, wholeEntry } from "./presentation-interact.js";
import { discardPresentationDraft, publishPresentationDraft, requirePresentationEditing, savePresentationDraft, tidySlides, type PresentationForEditing } from "./presentation-editing.js";

export const PRESENTATION_EDIT_FLOW_ID = "presentation_edit";
/** The workspace's conversation: `agentic-flow:presentation_edit:<module id>`. */
export const PRESENTATION_EDIT_SUBJECT = `agentic-flow:${PRESENTATION_EDIT_FLOW_ID}:`;

/** Every page: the slides, then the pop-ups a tap opens over them. Whatever counts or orders slides uses `slidesOf`. */
const pagesOf = (layout: JsonObject) => asArray(layout.pages).map(asObject);
const slidesOf = (layout: JsonObject) => taps.slides(layout).map(asObject), popupsOf = (layout: JsonObject) => taps.popups(layout).map(asObject);
const popupRow = (layout: JsonObject, page: JsonObject) => {
  const size = taps.popupSize(page, FMDocModel.paperDimensions(layout) as { w_pt: number; h_pt: number });
  return { popup: cleanText(page.id), name: cleanText(page.name) || "Pop-up", style: size.style, size_pt: { w: size.w, h: size.h }, opened_from: slidesOf(layout).filter((slide) => popupsOpenedBy(layout, slide).has(cleanText(page.id))).map((slide) => cleanText(slide.id)) };
};
const slideName = (page: JsonObject, index: number) => cleanText(page.name) || `Slide ${index + 1}`;

export async function presentationRecord(ctx: PlatformAuthContext, id: string): Promise<EditorRecord | null> {
  const open = id ? await requirePresentationEditing(ctx, id).catch(() => null) : null;
  if (!open) return null;
  const pages = slidesOf(open.layout), popups = popupsOf(open.layout);
  const context = `The open presentation: "${open.name}", ${pages.length} slide(s)${open.has_draft ? ", with changes not published yet" : ""}.
Its slides: ${pages.map((page, index) => `${index + 1}. ${slideName(page, index)} (${cleanText(page.id)})`).join("; ")}${popups.length ? `\nIts pop-ups, which only a tap opens: ${popups.map((page) => `${cleanText(page.name) || "Pop-up"} (${cleanText(page.id)})`).join("; ")}` : ""}

You are beside this presentation in its editor. A rep shows it to a homeowner to go through an estimate. Read it with presentation_read before changing it (the person may have changed it by hand), change words and layout with presentation_edit and the slides themselves with presentation_slides. 3D and layer-by-layer views, widgets, choices with prices, buttons, pop-ups and what a tap does are presentation_find and then presentation_interact. Every change is saved as its draft and shows in the open editor at once, where the person can undo it. New proposals use it after Publish, which the person presses, or you do with presentation_publish when they ask for it.
Prices, options and add-ons on a slide come from each estimate: never type an amount or an option's name over one. Never write a claim the company has not made (years, ratings, licenses, warranties, discounts); ask for it.`;
  return { name: open.name || "this presentation", context, facts: { ...pageFacts(open.layout), kind: "presentation", slides: pages.length, has_draft: open.has_draft, moving: pages.filter((page) => cleanText(asObject(page.transition).type) || asArray(page.steps).length).length, notes: pages.filter((page) => cleanText(page.notes)).length, popups: popups.length, visuals: pages.concat(popups).filter((page) => asArray(interactionsOf(open.layout, page).visuals).length).length } };
}
registerEditorFlow(PRESENTATION_EDIT_FLOW_ID, "presentation_id", presentationRecord);

// ── Slides ───────────────────────────────────────────────────────────────────

// What the player knows (libraries/doc-present/firstmate-doc-present.js TRANSITIONS, EFFECTS and DIRECTIONS).
const TRANSITIONS = ["none", "fade", "slide", "push", "zoom", "morph"], DIRECTIONS = ["left", "right", "up", "down"];
const EFFECTS = ["fade_in", "rise", "slide_in", "zoom_in", "wipe", "draw", "fade_out", "slide_out", "zoom_out", "pulse", "highlight", "unhighlight", "dim", "undim"];

const model = FMDocModel as unknown as {
  createPage(role: string, overrides?: JsonObject): JsonObject; reassignIds<T>(fragment: T): T; nodePart(node: JsonObject): { assembly: string; role: string } | null;
};
/** A slide's (or pop-up's) background is a full-bleed rectangle named "Background", first on it (the editor's own rule). */
const backgroundOf = (layout: JsonObject, page: JsonObject) => asArray(page.children).map(asObject).find((node) => node.type === "shape" && node.name === "Background" && Number(asObject(node.frame).w) >= (taps.popupOf(page) ? taps.popupSize(page, FMDocModel.paperDimensions(layout) as { w_pt: number; h_pt: number }).w : FMDocModel.paperDimensions(layout).w_pt) - 1);
const background = (layout: JsonObject, color: string) => {
  const paper = FMDocModel.paperDimensions(layout), node = FMDocModel.createNode("shape") as JsonObject;
  return Object.assign(node, { name: "Background", frame: { ...asObject(node.frame), x: 0, y: 0, w: paper.w_pt, h: paper.h_pt, layout: "absolute", z: 0 }, style: { ...asObject(node.style), fill: { type: "solid", color } }, props: { ...asObject(node.props), shape: "rect", corner_radius: 0 }, locks: { move: true, rotate: true } });
};
/** A copy with ids of its own: its steps and taps follow its elements, and its widgets are widgets of their own (the editor's copyOf). */
function copyOfSlide(layout: JsonObject, source: JsonObject) {
  const page = FMDocModel.deepClone(source) as JsonObject, ids = new Map<string, string>(), renamed = new Map<string, string>(), assemblies = asObject(layout.assemblies);
  page.id = FMDocModel.generateId("pg");
  page.children = model.reassignIds(asArray(source.children));
  const visit = (before: unknown[], after: unknown[]) => before.map(asObject).forEach((node, index) => {
    const twin = asObject(after[index]), part = model.nodePart(twin);
    ids.set(cleanText(node.id), cleanText(twin.id));
    if (part && assemblies[part.assembly]) {
      if (!renamed.has(part.assembly)) { const id = FMDocModel.generateId("asm"); renamed.set(part.assembly, id); assemblies[id] = FMDocModel.deepClone(assemblies[part.assembly]); }
      twin.props = { ...asObject(twin.props), part: { ...asObject(asObject(twin.props).part), assembly: renamed.get(part.assembly) } };
    }
    visit(asArray(node.children), asArray(twin.children));
  });
  visit(asArray(source.children), asArray(page.children));
  page.steps = asArray(page.steps).map(asObject).map((step) => ({ ...step, id: FMDocModel.generateId("step"), actions: asArray(step.actions).map(asObject).map((action) => ({ ...action, node: ids.get(cleanText(action.node)) || action.node })) }));
  if (renamed.size) layout.assemblies = assemblies;
  // What a tap on it shows or moves is on the copy too.
  eachAction(layout, page, (action) => {
    if (action.node) action.node = ids.get(cleanText(action.node)) || action.node;
    if (Array.isArray(action.nodes)) action.nodes = action.nodes.map((id) => ids.get(cleanText(id)) || id);
  });
  return page;
}

/** Applies one change to the slides; answers what is wrong, in words, or null. */
function changeSlides(layout: JsonObject, change: JsonObject, created: string[]): string | null {
  const popups = popupsOf(layout), popup = popups.find((page) => cleanText(page.id) === cleanText(change.slide));
  const pages = slidesOf(layout), what = cleanText(change.do), at = pages.findIndex((page) => cleanText(page.id) === cleanText(change.slide)), page = popup || pages[at];
  if (popup && !["remove", "set"].includes(what)) return `${cleanText(popup.id)} is a pop-up: it can be set or removed here; presentation_interact makes one.`;
  if (what !== "add" && !page) return `There is no slide ${cleanText(change.slide) || "given"}. Slides: ${pages.map((entry, index) => `${cleanText(entry.id)} (${slideName(entry, index)})`).join(", ")}.`;
  const after = cleanText(change.after), place = after ? pages.findIndex((entry) => cleanText(entry.id) === after) : pages.length - 1;
  if (after && place < 0) return `There is no slide ${after} to put it after.`;
  if (what === "add") {
    const made = model.createPage("custom", { name: cleanText(change.name).slice(0, 80) || `Slide ${pages.length + 1}`, children: [background(layout, cleanText(change.background) || "#ffffff")] });
    pages.splice(place + 1, 0, made); created.push(cleanText(made.id));
  } else if (what === "copy") {
    const renamed = new Map<string, string>();
    const made = copyOfSlide(layout, page!);
    // Pop-ups only this slide opens are the copy's own too, or a change to one would show on both.
    for (const id of popupsOpenedBy(layout, page!)) {
      if (pages.some((other) => other !== page && popupsOpenedBy(layout, other).has(id))) continue;
      const twin = copyOfSlide(layout, popups.find((entry) => cleanText(entry.id) === id)!);
      popups.push(twin);
      renamed.set(id, cleanText(twin.id));
    }
    for (const entry of [made, ...popups.filter((entry) => [...renamed.values()].includes(cleanText(entry.id)))]) eachAction(layout, entry, (action) => { if (action.type === "open" && renamed.has(cleanText(action.page))) action.page = renamed.get(cleanText(action.page)); });
    made.name = cleanText(change.name).slice(0, 80) || `${slideName(page!, at)} copy`;
    pages.splice((after ? place : at) + 1, 0, made); created.push(cleanText(made.id));
  } else if (what === "remove") {
    if (!popup && pages.length < 2) return "A presentation needs at least one slide.";
    const only = popup ? [] : [...popupsOpenedBy(layout, page!)].filter((id) => !pages.some((other) => other !== page && popupsOpenedBy(layout, other).has(id)));
    const gone = new Set([cleanText(page!.id), ...only]);
    if (!popup) pages.splice(at, 1);
    layout.pages = [...pages, ...popups].filter((entry) => !gone.has(cleanText(entry.id)));
    dropTapsTo(layout, gone);
    return null;
  } else if (what === "move") {
    const [moved] = pages.splice(at, 1), to = change.first === true ? 0 : pages.findIndex((entry) => cleanText(entry.id) === after) + 1;
    if (change.first !== true && !to) return "Say where it goes: after another slide, or first true.";
    pages.splice(to, 0, moved!);
  } else if (what === "set") {
    if (cleanText(change.name)) page!.name = cleanText(change.name).slice(0, 80);
    if (change.notes !== undefined) page!.notes = String(change.notes).slice(0, 8000);
    if (cleanText(change.background)) {
      const node = backgroundOf(layout, page!);
      if (node) node.style = { ...asObject(node.style), fill: { type: "solid", color: cleanText(change.background) } };
      else {
        const fill = background(layout, cleanText(change.background)), size = popup && taps.popupSize(popup, FMDocModel.paperDimensions(layout) as { w_pt: number; h_pt: number });
        page!.children = [size ? { ...fill, frame: { ...asObject(fill.frame), w: size.w, h: size.h } } : fill, ...asArray(page!.children)];
      }
    }
    if (change.transition !== undefined) {
      const type = cleanText(change.transition);
      if (!TRANSITIONS.includes(type)) return `transition is one of ${TRANSITIONS.join(", ")}.`;
      page!.transition = type === "none" ? null : { type, ...(DIRECTIONS.includes(cleanText(change.direction)) ? { direction: cleanText(change.direction) } : {}), duration_ms: Math.max(0, Math.min(10000, Number(change.duration_ms) || (type === "morph" ? 700 : 500))) };
    }
    if (change.steps !== undefined) {
      const here = new Set<string>(); FMDocModel.walkNodes({ ...layout, pages: [page] }, (node: JsonObject) => { here.add(cleanText(node.id)); });
      const steps: JsonObject[] = [];
      for (const step of asArray(change.steps).map(asObject).slice(0, 30)) {
        const actions: JsonObject[] = [];
        for (const action of asArray(step.actions).map(asObject)) {
          if (!here.has(cleanText(action.node))) return `${cleanText(action.node) || "A step's node"} is not on this slide.`;
          if (!EFFECTS.includes(cleanText(action.effect))) return `effect is one of ${EFFECTS.join(", ")}.`;
          actions.push({ node: cleanText(action.node), effect: cleanText(action.effect), ...(DIRECTIONS.includes(cleanText(action.direction)) ? { direction: cleanText(action.direction) } : {}), ...(Number(action.duration_ms) > 0 ? { duration_ms: Math.min(10000, Number(action.duration_ms)) } : {}), ...(Number(action.delay_ms) > 0 ? { delay_ms: Math.min(10000, Number(action.delay_ms)) } : {}) });
        }
        if (actions.length) steps.push({ id: cleanText(step.id) || FMDocModel.generateId("step"), name: cleanText(step.name).slice(0, 80), auto: step.auto === true, actions });
      }
      page!.steps = steps;
    }
  } else return `Say what each change does: add, copy, remove, move or set (not "${what}").`;
  layout.pages = [...pages, ...popups];
  return null;
}

/** The elements on these pages, so that what was just made can be changed without reading it again. */
const outlined = (layout: JsonObject, ids: string[]) => { const some = { ...layout, pages: pagesOf(layout).filter((page) => ids.includes(cleanText(page.id))) }; return outline(some, some, 200).map((part) => ({ slide: part.page_id, nodes: part.nodes })); };
async function draw(run: AgentRun, open: Pick<PresentationForEditing, "layout" | "name">, wanted: string[] = []) {
  const chosen = (wanted.length ? pagesOf(open.layout).filter((page) => wanted.includes(cleanText(page.id))) : slidesOf(open.layout)).slice(0, 4), slides = chosen.filter((page) => !taps.popupOf(page)), paper = FMDocModel.paperDimensions(open.layout) as { w_pt: number; h_pt: number };
  // A pop-up is drawn at its own size, the slides together at theirs.
  const sheets = [...(slides.length ? [{ pages: slides, layout: open.layout }] : []), ...chosen.filter((page) => taps.popupOf(page)).map((page) => {
    const size = taps.popupSize(page, paper);
    return { pages: [page], layout: { ...open.layout, settings: { ...asObject(open.layout.settings), paper: { size: { w_pt: size.w, h_pt: size.h } } } } };
  })];
  const drawn = await Promise.all(sheets.map(async (sheet) => { const input = await presentationPagesInput(run.orgId, { ...sheet.layout, pages: sheet.pages }); return drawDocumentPages(input.input, input.paper, open.name); }));
  return { shown: sheets.flatMap((sheet) => sheet.pages.map((page) => cleanText(page.id))), ...drawnProblems(run, { layoutProblems: drawn.flatMap((entry) => entry.layoutProblems), shrunk: Object.assign({}, ...drawn.map((entry) => entry.shrunk)) }), model_images: drawn.flatMap((entry) => entry.images.map((image) => image.image)) };
}

// ── The agent's tools, in the workspace only ─────────────────────────────────

const subjectOf = (run: AgentRun) => cleanText(run.scratch.threadSubjectId || run.subjectId);
const workspacePresentation = (run: AgentRun) => subjectOf(run).startsWith(PRESENTATION_EDIT_SUBJECT) ? subjectOf(run).slice(PRESENTATION_EDIT_SUBJECT.length) : "";

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: (run: AgentRun, args: JsonObject, ctx: PlatformAuthContext, open: PresentationForEditing) => Promise<JsonObject>): AgentTool {
  return {
    name, description, parameters: { type: "object", properties: write ? summarized(properties) : properties, required, additionalProperties: false },
    ...(write ? {} : { publication: { effect: "read" as const } }),
    gate: (run: AgentRun) => !workspacePresentation(run) ? "Presentations are changed in their editor: open the proposal's menu and choose Edit presentation."
      : write && (run.settings.allow_actions === false || run.scratch.actionsAllowed === false) ? "Assistant actions are disabled." : true as const,
    async execute(run, args) {
      try {
        if (!run.ctx) throw forbidden("presentation_edit_user", "A signed-in user is required to change presentations.");
        return await execute(run, write ? takeSummary(run, args) : args, run.ctx, await requirePresentationEditing(run.ctx, workspacePresentation(run)));
      } catch (error) { return toolError(errorMessage(error)); }
    }
  };
}
const UNDO_KIND = "presentation";
registerEditorRestore(UNDO_KIND, async (run, id, layout) => {
  if (!run.ctx) throw forbidden("presentation_edit_user", "A signed-in user is required to change presentations.");
  const open = await requirePresentationEditing(run.ctx, id);
  await saved(run, run.ctx, open, layout, [], "");
  return { revision: open.revision };
});
const slideIds: JsonObject = { type: "array", items: { type: "string" }, description: "Slide ids. Pop-ups' ids too. Up to 4 are drawn; leave out for the first ones." };

async function saved(run: AgentRun, ctx: PlatformAuthContext, open: PresentationForEditing, layout: JsonObject, slides: string[], note: string, more: JsonObject = {}) {
  const offer = undoing(run, UNDO_KIND, open.id, open.revision), next = await savePresentationDraft(ctx, open.id, { layout: tidySlides(layout), expected_revision: open.revision || undefined });
  await rememberEdit(run, UNDO_KIND, open.id, open.layout, next.revision, offer);
  noteChange(run, note);
  const left = new Set(pagesOf(next.layout).map((page) => cleanText(page.id)));
  return { ok: true, published: false, ...more, ...await draw(run, next, slides.filter((id) => left.has(id))).catch(() => ({})) };
}
const pageOf = (layout: JsonObject, nodeId: string) => cleanText(pagesOf(layout).find((page) => { let found = false; FMDocModel.walkNodes({ ...layout, pages: [page] }, (node: JsonObject) => { if (cleanText(node.id) === nodeId) found = true; }); return found; })?.id);

export const presentationEditTools: AgentTool[] = [
  tool("presentation_read", "Read the open presentation: its slides in order with their elements by id (words, photos, widgets), how each arrives and its steps. slides: only these.", { slides: slideIds }, [], false, async (run, args, _ctx, open) => {
    const offers = await visualOffers(run.orgId), wanted = asArray(args.slides).map(cleanText).filter(Boolean), pages = slidesOf(open.layout), order = pages.map((page, index) => ({ slide: cleanText(page.id), number: index + 1, name: slideName(page, index) }));
    const shown = pages.concat(popupsOf(open.layout)).filter((page) => !wanted.length || wanted.includes(cleanText(page.id)));
    const parts = outline({ ...open.layout, pages: shown }, { ...open.layout, pages: shown }, 600);
    return { name: open.name, unpublished_changes: open.has_draft, size_pt: FMDocModel.paperDimensions(open.layout), order, ...(popupsOf(open.layout).length ? { popups: popupsOf(open.layout).map((page) => popupRow(open.layout, page)) } : {}),
      slides: parts.map((part, index) => ({ slide: part.page_id, name: slideName(shown[index]!, index), nodes: part.nodes, transition: cleanText(asObject(shown[index]!.transition).type) || "none", steps: asArray(shown[index]!.steps), ...interactionsOf(open.layout, shown[index]!, offers), ...(cleanText(shown[index]!.notes) ? { notes: shown[index]!.notes } : {}) })), ...stylesInUse(open.layout) };
  }),
  tool("presentation_view", "Look at slides of the open presentation as pictures. Options and prices are filled in for each estimate, so here they show the words the slide was made with.", { slides: slideIds }, [], false, async (run, args, _ctx, open) => draw(run, open, asArray(args.slides).map(cleanText).filter(Boolean))),
  tool("presentation_edit", `Change the words and layout on slides (ids from presentation_read), all in one call; it answers with the pictures. text: edits that find and replace, or give a node's whole new text. layout: changes applied in order:
${LAYOUT_OPS}
A slide has a fixed size and its elements are placed on it: put new text with inside: the slide's id, then set its frame.x, frame.y, frame.w and frame.h (points) and keep it on the slide and off other elements. Slides themselves are changed with presentation_slides, not add_page, remove_page or page_break.`, {
    text: { type: "array", items: { type: "object", properties: { node_id: { type: "string" }, find: { type: "string" }, replace: { type: "string" }, text: { type: "string" } }, required: ["node_id"], additionalProperties: false } }, layout: layoutChanges
  }, [], true, async (run, args, ctx, open) => {
    const layout = FMDocModel.deepClone(open.layout) as JsonObject, edits = asArray(args.text).map(asObject).slice(0, 40), changes = asArray(args.layout).map(asObject).slice(0, 40);
    if (!edits.length && !changes.length) return toolError("Say what to change: text or layout.");
    if (changes.some((change) => ["add_page", "remove_page", "page_break"].includes(cleanText(change.op)))) return toolError("Use presentation_slides to add, copy, move or remove a slide. Nothing was saved.");
    const wrong = editText(layout, edits);
    if (wrong) return toolError(wrong);
    const touched = [...edits.map((edit) => cleanText(edit.node_id)), ...changes.flatMap((change) => [change.node_id, change.before, change.after, change.inside, ...asArray(change.node_ids)].map(cleanText))].filter(Boolean);
    const slides = [...new Set(touched.map((id) => pagesOf(open.layout).some((page) => cleanText(page.id) === id) ? id : pageOf(open.layout, id)).filter(Boolean))];
    const { created, sizes } = changes.length ? await applyLayoutChanges(run.orgId, layout, changes) : { created: [], sizes: [] };
    return saved(run, ctx, open, layout, slides, "Edited a presentation.", { ...(created.length ? { new_ids: created } : {}), ...resized(run, sizes) });
  }),
  tool("presentation_slides", `Add, copy, move, remove or set up slides, all in one call, in order. changes, each with do:
- copy { slide, after?, name? }: how a new slide is made when the others have a look of their own (a band, a logo, a background): copy the one closest to it and change its words with presentation_edit. Its id is in new_slides.
- add { after?, name?, background? }: an empty slide with none of that; text you put on it takes the size and place it has on the other slides.
- move { slide, after | first: true }
- remove { slide }: a slide with the pop-ups only it opens, or a pop-up (its id)
- set { slide, name?, notes?, background?, transition? (${TRANSITIONS.join(", ")}), direction? (${DIRECTIONS.join(", ")}), duration_ms?, steps? }: steps replaces them all: [{ name?, auto?, actions: [{ node, effect, direction?, duration_ms?, delay_ms? }] }], one click each, in order. effect: ${EFFECTS.join(", ")}. morph moves elements with the same name from the slide before.`, {
    changes: { type: "array", items: { type: "object" } }
  }, ["changes"], true, async (run, args, ctx, open) => {
    const layout = FMDocModel.deepClone(open.layout) as JsonObject, changes = asArray(args.changes).map(asObject).slice(0, 40), created: string[] = [];
    if (!changes.length) return toolError("Say what to change.");
    for (const change of changes) { const wrong = changeSlides(layout, change, created); if (wrong) return toolError(`${wrong} Nothing was saved.`); }
    return saved(run, ctx, open, layout, [...created, ...changes.map((change) => cleanText(change.slide))].filter(Boolean), "Changed a presentation's slides.", { ...(created.length ? { new_slides: created, on_them: outlined(layout, created) } : {}), order: slidesOf(layout).map((page, index) => ({ slide: cleanText(page.id), name: slideName(page, index) })) });
  }),
  tool("presentation_find", "Find what can be put on a slide: visualizations (a home or room in 3D, opened layer by layer, with materials to choose), widgets, and choices with prices from the estimate. The company's own trades come first; others are what another trade would use. Search with one to three words (\"roof layers\", \"before and after\", \"kitchen counters\"); never draw layers or a product with shapes when there is a visualization of it. With kind and id: everything about that one (its layers, choices with their options and colors, views, settings): read it before you use one.", {
    query: { type: "string" }, kind: { type: "string", enum: ["visual", "widget", "choices", "material", "scene"] }, id: { type: "string" }, whole: { type: "boolean", description: "With kind and id: the entry as presentation_make takes it." }
  }, [], false, async (run, args) => {
    const kind = cleanText(args.kind), id = cleanText(args.id);
    if (id) {
      const [about, whole] = await Promise.all([describeForSlide(run.orgId, kind || "visual", id), args.whole === true || kind === "scene" ? wholeEntry(run.orgId, kind || "visual", id) : null]);
      return about || whole ? { ...about, ...(whole ? { entry: whole.data } : {}) } : toolError(`There is no ${kind || "visual"} ${id}.`);
    }
    const found = await findForSlide(run.orgId, { query: cleanText(args.query), ...(kind ? { kinds: [kind] } : {}) }), row = (entry: (typeof found.items)[number]) => ({ kind: entry.kind, id: entry.id, name: entry.name, ...(entry.about ? { about: entry.about } : {}), ...(entry.brand ? { brand: entry.brand } : {}), ...(entry.own ? { made_by_the_company: true } : {}) });
    if (!found.items.length && !found.others.length) { const all = await findForSlide(run.orgId, kind ? { kinds: [kind] } : {}); return { found: [], note: "Nothing is called that. This is everything there is; use the closest, or presentation_make.", all: all.items.slice(0, 60).map(({ kind: sort, id, name }) => ({ kind: sort, id, name })) }; }
    return { ...("near" in found ? { note: "Nothing has all of those words. These are the closest." } : {}), found: found.items.slice(0, 24).map(row), ...(found.items.length > 24 ? { more: found.items.length - 24 } : {}), ...(found.others.length ? { others: found.others.slice(0, 12).map((entry) => ({ ...row(entry), trade: (entry.trades || []).map((trade) => found.trade_names[trade] || trade).join(", ") })) } : {}) };
  }),
  tool("presentation_interact", `Put visualizations, widgets, choices, buttons and pop-ups on the slides, and decide what a tap does. changes, applied in order, each with do:
${INTERACT_GUIDE}
Frames are points on the slide (or the pop-up); left out, it goes in the middle. Keep it off other elements. When somebody should tap something, let it look like it can be tapped.`, {
    changes: { type: "array", items: { type: "object" } }
  }, ["changes"], true, async (run, args, ctx, open) => {
    const layout = FMDocModel.deepClone(open.layout) as JsonObject, changes = asArray(args.changes).map(asObject).slice(0, 40);
    if (!changes.length) return toolError("Say what to change.");
    const made = await applyInteractions(run.orgId, layout, changes, ({ name, popup, background: color }) => {
      const page = model.createPage("custom", { name, popup }), size = taps.popupSize(page, FMDocModel.paperDimensions(layout) as { w_pt: number; h_pt: number }), fill = background(layout, String(color));
      return { ...page, children: [{ ...fill, frame: { ...asObject(fill.frame), w: size.w, h: size.h } }] };
    }).catch((error) => { throw new Error(`${errorMessage(error)} Nothing was saved.`); });
    const done = await saved(run, ctx, open, layout, made.pages, "Changed what a presentation does.", { ...(made.created.length ? { new_ids: made.created } : {}), ...(Object.keys(made.names).length ? { names: made.names } : {}) });
    return made.covers.length ? { ...done, to_fix: [...made.covers, ...asArray((done as JsonObject).to_fix)] } : done;
  }),
  tool("presentation_make", `Make or change one of the company's own visualizations, for every presentation: their own layers, a product FirstMate does not have, another room. Start from the closest one: copy_of its id with change holding only the fields that differ (a list, like layers, is given whole; read it first with presentation_find, whole true). id instead changes one the company made.
visual: { name, about?, trades, source: "property" (the home's own FirstMeasure model) | "scene", scene, choices: [{ id, name, options: ["<material>#<color>"], sorts?: every material of that sort, start? }], layers, first put down to last: [{ id, name, about?, on, material or choice, old? (there before the work) }], views }.
on: { surface: "roof", cover: "all" | "edges" with edges [eave, rake, valley, ridge, hip…] and width_in | "joints" } | { surface: "walls", cover: all|corners|base|around_openings } | { surface: "openings", types: [window, door, garage, skylight] } | { surface: "trim", piece: gutters|downspouts|fascia|soffit|ridge_cap|ridge_vent|drip_edge } | { surface: "parts", parts: a room's parts }.
material: { name, about?, trades, sort, look: { type: "color" } | { type: "image", image: "media:<media id>", w, h: how many feet one repeat of the picture really is, credit: { owner, permission: "ours" } }, colors: [{ id, name, hex }], matches: names the estimate uses for it }. Never guess a product's real size, colors or claims: ask.`, {
    kind: { type: "string", enum: ["visual", "material", "scene"] }, id: { type: "string" }, copy_of: { type: "string" }, change: { type: "object" }, remove: { type: "boolean", description: "Takes the company's own one away for good. Only when they ask." }
  }, ["kind"], true, async (run, args, ctx) => {
    const made = await saveOwn(ctx, { kind: cleanText(args.kind), id: cleanText(args.id), copy_of: cleanText(args.copy_of), change: asObject(args.change), remove: args.remove === true }).catch((error) => { throw new Error([errorMessage(error), ...asArray(asObject(asObject(error).details).errors).map(String).slice(0, 8)].filter((line, index, all) => all.indexOf(line) === index).join(" ")); });
    noteDone(run, "deleted" in made ? "Removed one of the company's visualizations." : `Saved ${made.name} to the company's visualizations.`);
    return { ok: true, ...made };
  }),
  tool("presentation_rename", "Name the open presentation.", { name: { type: "string" } }, ["name"], true, async (run, args, ctx, open) => {
    const name = cleanText(args.name).slice(0, 200);
    if (!name) return toolError("Give the presentation a name.");
    await savePresentationDraft(ctx, open.id, { name, expected_revision: open.revision || undefined });
    noteDone(run, `Named the presentation "${name}".`);
    return { ok: true, name, published: false };
  }),
  tool("presentation_publish", "Publish the open presentation's changes: proposals presented from then on use it. Only when the person asks to publish. discard true instead throws the unpublished changes away, only when they ask for that.", { discard: { type: "boolean" } }, [], true, async (run, args, ctx, open) => {
    if (!open.has_draft) return { ok: true, note: "There is nothing to publish: it has no changes." };
    if (args.discard === true) { await discardPresentationDraft(ctx, open.id); noteDone(run, "Discarded a presentation's changes."); return { ok: true, discarded: true }; }
    await publishPresentationDraft(ctx, open.id, { expected_revision: open.revision || undefined });
    noteDone(run, "Published a presentation.");
    return { ok: true, published: true };
  })
];

export const presentationEditInstructions = `## Presentations
A presentation is the slides a rep shows a homeowner to go through an estimate. It is changed in its own workspace (the proposal's menu, Edit presentation; the agentic flow presentation_edit), where the presentation_* tools work on the open one. Anywhere else, tell the person to open it there.`;
