// A presentation's pages are its slides and its pop-ups (docs/architecture/presentation-visuals.md). A pop-up is a page
// that says how it opens (`popup`) and is never one of the slides: whatever counts, lists, numbers or orders slides reads
// them here. The rule itself is one, in libraries/doc-present/firstmate-present-actions.js, for the player, the editor and
// this process alike.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { JsonObject } from "../../platform/storage.js";

type Action = JsonObject & { type: string };
type PresentActions = {
  ACTIONS: Array<{ type: string; name: string; fields: Record<string, { kind: string; required?: boolean; options?: string[] }> }>;
  POPUPS: Array<{ style: string; name: string; w: number; h: number }>;
  slides(layout: unknown): JsonObject[];
  popups(layout: unknown): JsonObject[];
  popupOf(page: unknown): JsonObject | null;
  popupsOf(layout: unknown, slideId: string): JsonObject[];
  popupSize(page: unknown, paper: { w_pt: number; h_pt: number }): { style: string; w: number; h: number };
  /** The pop-ups a page opens. */
  opens(page: unknown): string[];
  owners(layout: unknown): Map<string, string>;
  actionsOf(node: unknown): Action[];
  rewrite(node: unknown, change: (action: Action) => Action | null): JsonObject | null;
  problem(action: unknown, layout: unknown): string;
};
export const PresentActions = createRequire(import.meta.url)(fileURLToPath(new URL("../../../libraries/doc-present/firstmate-present-actions.js", import.meta.url))) as PresentActions;

export const slidesOf = (layout: unknown) => PresentActions.slides(layout);
export const popupsOf = (layout: unknown) => PresentActions.popups(layout);
/** The slide a pop-up hangs under, or the page itself when it is a slide. */
export const slideOf = (layout: unknown, pageId: string) => PresentActions.owners(layout).get(pageId) || pageId;

const text = (value: unknown) => String(value ?? "").trim();
const list = (value: unknown): JsonObject[] => Array.isArray(value) ? value.filter((entry): entry is JsonObject => !!entry && typeof entry === "object") : [];
const walk = (nodes: unknown, visit: (node: JsonObject) => void): void => list(nodes).forEach((node) => { visit(node); walk(node.children, visit); });

/** Each slide's own pop-ups, by the slide's id. Read before slides are added, moved or removed. */
export const hungUnder = (layout: unknown) => new Map(slidesOf(layout).map((slide) => [text(slide.id), PresentActions.popupsOf(layout, text(slide.id))]));
/** The pages in the order of these slides, each slide followed by its pop-ups. */
export const pagesInOrder = (slides: JsonObject[], hung: Map<string, JsonObject[]>) => slides.flatMap((slide) => [slide, ...hung.get(text(slide.id)) || []]);

/** A slide goes: a pop-up of its own goes with it, one another slide opens too hangs under that one from then on. */
export function letGo(slideId: string, slides: JsonObject[], hung: Map<string, JsonObject[]>) {
  const loose = new Map((hung.get(slideId) || []).map((page) => [text(page.id), page]));
  hung.delete(slideId);
  for (const slide of slides) for (const queue = [slide, ...hung.get(text(slide.id)) || []]; queue.length;) for (const id of PresentActions.opens(queue.shift())) {
    const page = loose.get(id);
    if (page) { loose.delete(id); queue.push(page); hung.set(text(slide.id), [...hung.get(text(slide.id)) || [], page]); }
  }
}

/** Changes every tap on these pages (an element's own, a point's, an answer's, a chapter's); null takes one away. */
export function rewriteTaps(pages: JsonObject[], change: (action: JsonObject & { type: string }) => (JsonObject & { type: string }) | null) {
  for (const page of pages) walk(page.children, (node) => {
    const props = PresentActions.rewrite(node, change);
    if (!props) return;
    if (!props.action) delete props.action;
    node.props = props;
  });
}
/** Taps to a slide or a pop-up that is no longer there go with it. */
export function dropLostTaps(layout: JsonObject) {
  const slides = new Set(slidesOf(layout).map((page) => text(page.id))), popups = new Set(popupsOf(layout).map((page) => text(page.id)));
  rewriteTaps(list(layout.pages), (action) => action.type === "open" && !popups.has(text(action.page)) || action.type === "goto" && !slides.has(text(action.page)) ? null : action);
}
