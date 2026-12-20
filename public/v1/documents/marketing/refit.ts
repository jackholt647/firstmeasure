/**
 * A design on paper of another size (docs/architecture/marketing-suite.md): every part keeps its place on the page and
 * its size in proportion, and what ran off an edge for the printer still runs off it by as much.
 */
import { asArray, asObject, type JsonObject } from "../../agents/util.js";

type Paper = { w_pt: number; h_pt: number };
const round = (value: number) => Math.round(value * 100) / 100;

/** Type sizes wherever they are written: on the part, its paragraphs or a run of words. */
function scaleType(value: unknown, by: number): unknown {
  if (Array.isArray(value)) return value.map((entry) => scaleType(entry, by));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, key === "size_pt" && typeof entry === "number" ? Math.max(6, Math.round(entry * by * 2) / 2) : scaleType(entry, by)]));
}

export function refit(definition: JsonObject, from: Paper, to: Paper) {
  const across = to.w_pt / from.w_pt, down = to.h_pt / from.h_pt, by = Math.min(across, down);
  const along = (at: number, was: number, now: number) => at < 0 ? at : at > was ? now + at - was : at * now / was;
  const place = (nodes: unknown, top: boolean) => {
    for (const node of asArray(nodes).map(asObject)) {
      const frame = asObject(node.frame), [x, y, w, h] = [frame.x, frame.y, frame.w, frame.h].map(Number) as [number, number, number, number];
      if ([x, y, w, h].every(Number.isFinite)) {
        const left = top ? along(x, from.w_pt, to.w_pt) : x * across, right = top ? along(x + w, from.w_pt, to.w_pt) : (x + w) * across, above = top ? along(y, from.h_pt, to.h_pt) : y * down, below = top ? along(y + h, from.h_pt, to.h_pt) : (y + h) * down;
        // A QR code, a circle or a number in a disc stays as wide as it is high, about the same middle.
        const square = Math.abs(w - h) < 1 && w < Math.min(from.w_pt, from.h_pt) / 2, side = w * by;
        node.frame = { ...frame, ...(square ? { x: round((left + right - side) / 2), y: round((above + below - side) / 2), w: round(side), h: round(side) } : { x: round(left), y: round(above), w: round(right - left), h: round(below - above) }) };
      }
      if (node.props) node.props = scaleType(node.props, by);
      if (node.style) node.style = scaleType(node.style, by);
      place(node.children, false);
    }
  };
  for (const page of asArray(definition.pages).map(asObject)) place(page.children ?? page.nodes, true);
}
