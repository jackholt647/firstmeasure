// How big a text is drawn now, and giving a whole text another look, as choosing it in the editor and picking a size
// does. A size sits on the words themselves, on the text, in its named style or in the theme, in that order: a change
// that only wrote the text's own font would do nothing to words with a size, and "bigger" needs the size it has now.
import { asArray, asObject, cleanText, type JsonObject } from "../agents/util.js";
import { FMDocModel } from "./schemas.js";

const LOOK = ["size_pt", "weight", "color", "family", "italic"] as const;
const positive = (value: unknown) => Number(value) > 0 ? Number(value) : 0;

/** Each run's size as it is drawn, in points, largest first in `largest`. */
export function drawnSizes(node: JsonObject, doc: JsonObject, theme: JsonObject = {}) {
  const own = positive(asObject(asObject(node.style).font).size_pt), styles = asObject(theme.type_styles);
  let largest = 0;
  const blocks = asArray(asObject(node.props).blocks).map(asObject).map((block) => {
    const named = cleanText(block.style_ref) ? asObject(FMDocModel.resolveStyleRef(cleanText(block.style_ref), doc, theme)) : {};
    const typed = Object.keys(named).length ? named : asObject(styles[cleanText(block.style) || (cleanText(block.type) === "heading" ? `h${Number(block.level) || 1}` : "body")] ?? styles.body);
    const base = positive(asObject(block.font).size_pt) || own || positive(asObject(typed.font).size_pt) || positive(typed.size_pt) || positive(asObject(doc.settings).base_font_pt) || 11;
    return asArray(block.runs).map(asObject).map((run) => {
      const size = positive(run.size_pt) || positive(asObject(run.font).size_pt) || base;
      largest = Math.max(largest, size);
      return size;
    });
  });
  return { largest: largest || own || 11, blocks };
}

/**
 * The font and the blocks of a text with another look all over. `scale` is against what it is now (1.3 is 30% bigger);
 * `size_pt` is what its largest words become, the smaller ones keeping their proportion. `blocks` is null when the words
 * carry nothing of their own, so the text's font says it all.
 */
export function withLook(node: JsonObject, doc: JsonObject, theme: JsonObject, change: JsonObject) {
  const look: JsonObject = {};
  for (const key of LOOK) if (change[key] !== undefined && change[key] !== null) look[key] = change[key];
  const was = drawnSizes(node, doc, theme), by = positive(change.scale) || (positive(look.size_pt) ? positive(look.size_pt) / was.largest : 0);
  const round = (size: number) => Math.max(4, Math.round(size * by * 2) / 2);
  if (by) look.size_pt = round(was.largest);
  let rewritten = false;
  const blocks = asArray(asObject(node.props).blocks).map(asObject).map((block, b) => {
    const next: JsonObject = { ...block };
    if (Object.keys(asObject(block.font)).length) { const font = { ...asObject(block.font) }; for (const key of Object.keys(look)) if (key in font) { delete font[key]; rewritten = true; } next.font = font; }
    next.runs = asArray(block.runs).map(asObject).map((run, r) => {
      const out: JsonObject = { ...run }, font = { ...asObject(run.font) }, size = was.blocks[b]![r]!;
      for (const key of Object.keys(look)) {
        if (key === "size_pt") continue;
        if (key in out) { delete out[key]; rewritten = true; }
        if (key in font) { delete font[key]; rewritten = true; }
      }
      // Family is written on a run as its font.
      if (look.family !== undefined && typeof run.font === "string") { delete out.font; rewritten = true; }
      else if (Object.keys(asObject(run.font)).length) { delete font.size_pt; if (Object.keys(font).length) out.font = font; else delete out.font; }
      if (by) {
        const had = "size_pt" in run || positive(asObject(run.font).size_pt) > 0;
        delete out.size_pt;
        if (round(size) !== look.size_pt) out.size_pt = round(size);
        if (had || "size_pt" in out) rewritten = true;
      } else if (positive(asObject(run.font).size_pt) && !positive(run.size_pt)) out.size_pt = size;
      return out;
    });
    return next;
  });
  return { font: { ...asObject(asObject(node.style).font), ...look }, blocks: rewritten ? blocks : null, was_pt: was.largest, now_pt: by ? Number(look.size_pt) : was.largest };
}

/** The texts made bigger that do not look it, because they are drawn smaller to fit their box: what to put right, in words. */
export function notBigger(sizes: JsonObject[], shrunk: Record<string, number> = {}) {
  return sizes.flatMap((size) => {
    const now = Number(size.now_pt), was = Number(size.was_pt), drawn = Math.round(now * (shrunk[cleanText(size.node_id)] ?? 1) * 10) / 10;
    if (now <= was || drawn > was * 1.1) return [];
    return [`${cleanText(size.node_id)} looks no bigger than before: it is drawn at ${drawn} points, not ${now}, because that is what fits its box. Make its box wider and higher where there is room, or break or shorten a long word; when it already fills the width there is, tell them that instead of saying it is bigger.`];
  });
}
