// The layout changes beyond text and photos (documents/editing-assistant.ts "Layout"): what a person puts on a page or
// does to it by hand in the document editor and the visual editor, for every surface the assistant edits (templates,
// single and folder documents, marketing, presentations, website and portal pages). Each one builds the same nodes the
// editor builds and becomes the same override ops, so what the assistant adds is edited by hand like anything else.

import { asArray, asObject, cleanText, type JsonObject } from "../agents/util.js";
import { FMDocModel } from "./schemas.js";

type Placement = { parent_id?: string; page_id?: string; index: number };
export type LayoutHost = {
  apply(ops: JsonObject[]): JsonObject[];
  insert(node: JsonObject, placement: Placement): JsonObject[];
  placement(change: JsonObject): Placement;
  /** The placement is inside a container that lays its children out one after another. */
  flows(placement: Placement): boolean;
  width(placement: Placement): number;
  find(id: string): { node: JsonObject; parent: JsonObject | null; page: JsonObject | null; index: number } | null;
  created: string[];
  /** The widgets this surface may hold, by id, with their defaults; none: they are placed another way. */
  widgets?: Map<string, JsonObject>;
};

const flowFrame = (h: number | "auto" = "auto", w = 0) => ({ x: 0, y: 0, w, h, rotation: 0, z: 0, layout: "flow", constraints: { h: "left", v: "top" } });
const number = (value: unknown, fallback: number, min: number, max: number) => Number.isFinite(Number(value)) && value !== undefined && value !== null && value !== "" ? Math.max(min, Math.min(max, Number(value))) : fallback;
const solid = (color: unknown) => cleanText(color) && !/^(none|transparent)$/i.test(cleanText(color)) ? { type: "solid", color: cleanText(color) } : null;
const has = (change: JsonObject, key: string) => change[key] !== undefined && change[key] !== null;

/** Where a new node goes on the page: laid out by its container, or at x, y on a page that is not. */
function framed(host: LayoutHost, change: JsonObject, placement: Placement, size: { w: number; h: number | "auto" }) {
  if (host.flows(placement)) return { frame: flowFrame(size.h, has(change, "width") ? size.w : 0), anchor: "flow" };
  return { frame: { x: number(change.x, 48, -4000, 8000), y: number(change.y, 80, -4000, 20000), w: size.w, h: size.h, rotation: 0, z: number(change.z, 1, -99, 999) }, anchor: undefined };
}
function put(host: LayoutHost, change: JsonObject, node: JsonObject, size: { w: number; h: number | "auto" }, placement = host.placement(change)) {
  const { frame, anchor } = framed(host, change, placement, size);
  node.frame = frame;
  if (anchor) node.anchor = anchor;
  return host.insert(node, placement);
}

// ---- tables ---------------------------------------------------------------------------------------------------------

/** A table's rows from plain values. A cell keeps the look the one before it at that place had. */
function tableRows(rows: unknown[], was: JsonObject[] = []) {
  const wide = Math.max(0, ...rows.map((row) => asArray(row).length));
  if (!rows.length || !wide) throw new Error("rows: a list of rows, each a list of cell texts.");
  if (rows.length > 60 || wide > 12) throw new Error("A table holds up to 60 rows and 12 columns.");
  return rows.map((row, rowIndex) => {
    const before = asObject(was[Math.min(rowIndex, Math.max(0, was.length - 1))]);
    return { ...(cleanText(before.id) && was[rowIndex] ? { id: cleanText(before.id) } : { id: FMDocModel.generateId("row") }), cells: Array.from({ length: wide }, (_, column) => {
      const old = asObject(asArray(before.cells)[column]), text = cleanText(asArray(row)[column]);
      return { ...(cleanText(old.fill) ? { fill: cleanText(old.fill) } : {}), text };
    }) };
  });
}
/** The totals of a table: the last row's cells in these columns (1-based) add up the column above them, always. */
function withTotals(rows: JsonObject[], columns: number[], header: boolean) {
  const last = rows.length - 1;
  for (const [index, row] of rows.entries()) row.cells = asArray(row.cells).map(asObject).map((cell, column) => {
    const { total: _total, ...rest } = cell;
    return index === last && columns.includes(column + 1) ? { ...rest, total: "sum" } : rest;
  });
  if (columns.length && last < (header ? 2 : 1)) throw new Error("A table with totals needs at least one row above its last row, which is the totals.");
  return rows;
}
function tableProps(change: JsonObject, props: JsonObject = {}) {
  const old = asArray(props.rows).map(asObject), rows = has(change, "rows") ? tableRows(asArray(change.rows), old) : FMDocModel.deepClone(old) as JsonObject[];
  const header = has(change, "header") ? change.header === true : props.header !== false;
  const wide = Math.max(1, ...rows.map((row) => asArray(row.cells).length));
  const totals = has(change, "totals") ? asArray(change.totals).map(Number).filter((column) => Number.isInteger(column) && column >= 1 && column <= wide)
    : asArray(asObject(old[old.length - 1]).cells).map(asObject).flatMap((cell, column) => cell.total === "sum" ? [column + 1] : []);
  withTotals(rows, totals, header);
  const kept = asArray(props.columns).map(asObject), parts = asArray(change.widths).map(Number).filter((part) => part > 0), aligns = asArray(change.aligns).map(cleanText);
  const sum = parts.slice(0, wide).reduce((total, part) => total + part, 0);
  const columns = Array.from({ length: wide }, (_, column) => {
    const { width_frac: share, width_pt: fixed, ...rest } = asObject(kept[column]);
    // A column that adds up is a column of numbers: they line up on the right unless it says otherwise.
    const align = aligns[column] || cleanText(rest.align) || (totals.includes(column + 1) ? "right" : "");
    return { ...rest, ...(parts.length >= wide ? { width_frac: parts[column]! / sum } : kept.length === wide && (share || fixed) ? { ...(share ? { width_frac: share } : {}), ...(fixed ? { width_pt: fixed } : {}) } : { width_frac: 1 / wide }), ...(align ? { align } : {}) };
  });
  return { ...props, columns, rows, header, ...(has(change, "stripe") ? { row_stripe: change.stripe === true } : {}), ...(has(change, "border") ? { border_width_pt: number(change.border, 0.75, 0, 8) } : {}), ...(cleanText(change.border_color) ? { border_color: cleanText(change.border_color) } : {}) };
}

// ---- words inside a text ---------------------------------------------------------------------------------------------

const MARKS = ["bold", "italic", "underline", "strike", "color", "size_pt", "link"] as const;
/** Gives some words of a text their own look or a link: the run they are in is split, the rest keeps its own. */
function markWords(blocks: JsonObject[], wanted: string, mark: JsonObject) {
  let found = 0;
  const next = blocks.map((block) => ({ ...block, runs: asArray(block.runs).map(asObject).flatMap((run) => {
    const text = typeof run.text === "string" ? run.text : "";
    if (!text || cleanText(run.bind)) return [run];
    const parts = wanted ? text.split(wanted) : ["", ""];
    if (wanted && parts.length < 2) return [run];
    found += 1;
    if (!wanted) return [{ ...run, ...mark }];
    return parts.flatMap((part, index) => [...(part ? [{ ...run, text: part }] : []), ...(index < parts.length - 1 ? [{ ...run, ...mark, text: wanted }] : [])]);
  }) }));
  return { blocks: next, found };
}

// ---- the changes ------------------------------------------------------------------------------------------------------

export const PART_OPS = ["insert_table", "set_table", "insert_shape", "insert_box", "insert_button", "insert_widget", "duplicate", "duplicate_page", "move_page", "page_setup", "mark", "look", "order", "lock"] as const;
/** The ones that need pages: refused on a web page, which has sections. */
export const PAGED_PART_OPS = new Set<string>(["duplicate_page", "move_page", "page_setup"]);

/** One of the changes above → override ops; null when it is none of them. */
export function partOps(doc: JsonObject, change: JsonObject, host: LayoutHost): JsonObject[] | null {
  const op = cleanText(change.op), nodeId = cleanText(change.node_id);
  const node = () => { const found = host.find(nodeId); if (!found) throw new Error(`There is no node ${nodeId || "(node_id is missing)"}.`); return found; };
  const set = (id: string, prop: string, value: unknown) => ({ op: "node.set", node_id: id, prop, value } as JsonObject);
  if (op === "insert_table") {
    const placement = host.placement(change);
    const table = FMDocModel.createNode("table", { name: cleanText(change.name) || "Table", style: { font: { family: "var(--fm-body-font)", size_pt: number(change.size_pt, 10, 5, 48), ...(cleanText(change.color) ? { color: cleanText(change.color) } : {}) } } });
    table.props = { ...tableProps(change), border_width_pt: number(change.border, 0.75, 0, 8), border_color: cleanText(change.border_color) || "#d7dce3", cell_padding_pt: 5 };
    return put(host, change, table, { w: number(change.width, host.width(placement), 40, 4000), h: "auto" }, placement);
  }
  if (op === "set_table") {
    const { node: table } = node();
    if (cleanText(table.type) !== "table") throw new Error(`${nodeId} is not a table.`);
    return host.apply([set(nodeId, "props", tableProps(change, asObject(table.props)))]);
  }
  if (op === "insert_shape") {
    const placement = host.placement(change), kind = cleanText(change.shape) || "rect";
    if (!["rect", "rounded", "ellipse", "line", "triangle"].includes(kind)) throw new Error("shape is rect, rounded, ellipse, line or triangle.");
    const line = kind === "line", color = cleanText(change.fill) || cleanText(change.color) || (line ? "var(--fm-border, #d0d5dd)" : "var(--fm-primary, #2563EB)");
    const shape = FMDocModel.createNode("shape", { name: cleanText(change.name) || (line ? "Line" : "Shape") });
    // A line in the text is a rule as wide as the column, as the editor's own horizontal line is.
    shape.props = { shape: line || kind === "rounded" ? "rect" : kind === "triangle" ? "polygon" : kind, points: kind === "triangle" ? [{ x: 0.5, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] : null, d: null, corner_radius: kind === "rounded" ? number(change.radius, 14, 0, 400) : 0 };
    shape.style = { fill: { type: "solid", color } };
    return put(host, change, shape, { w: number(change.width, line ? host.width(placement) : 120, 1, 4000), h: number(change.height, line ? 1 : 120, 0.5, 4000) }, placement);
  }
  if (op === "insert_box") {
    // A container to put other nodes in (its id comes back): a highlighted note, a card, a row of columns.
    const placement = host.placement(change), padding = number(change.padding, 14, 0, 200);
    const box = FMDocModel.createNode("frame", { name: cleanText(change.name) || "Box" });
    box.props = { background: null, clip: false, flow: { direction: cleanText(change.direction) === "row" ? "row" : "column", gap: number(change.gap, 8, 0, 200), padding: [padding, padding, padding, padding], align: "stretch", wrap: false }, overflow: "visible" };
    const fill = solid(change.fill), radius = number(change.radius, 0, 0, 400);
    box.style = { ...(fill ? { fill } : {}), ...(radius ? { radius: [radius, radius, radius, radius] } : {}), ...(cleanText(change.border_color) || Number(change.border) > 0 ? { stroke: { color: cleanText(change.border_color) || "var(--fm-border, #d0d5dd)", width_pt: number(change.border, 1, 0, 20) } } : {}) };
    box.children = [];
    return put(host, change, box, { w: number(change.width, host.width(placement), 20, 4000), h: has(change, "height") ? number(change.height, 80, 1, 8000) : "auto" }, placement);
  }
  if (op === "insert_button") {
    const text = cleanText(change.text), href = cleanText(change.link), page = cleanText(change.link_page), placement = host.placement(change);
    if (!text) throw new Error("insert_button needs text: what the button says.");
    if (href && !/^(https?:\/\/|mailto:|tel:|\/|#)/i.test(href)) throw new Error("link is a web address (https://…), tel:, mailto: or a path on this site (/contact).");
    const label = FMDocModel.createNode("text", { name: "Label", frame: { ...flowFrame(), w: "auto" }, style: { font: { family: "var(--fm-body-font)", size_pt: number(change.size_pt, 12, 6, 60), weight: 700, color: cleanText(change.color) || "#ffffff" } },
      props: { valign: "center", line_height: 1.2, blocks: [{ id: FMDocModel.generateId("blk"), type: "paragraph", align: "center", runs: [{ text }] }] } });
    const button = FMDocModel.createNode("frame", { name: cleanText(change.name) || "Button", style: { fill: { type: "solid", color: cleanText(change.fill) || "var(--fm-primary, #2563EB)" }, radius: Array(4).fill(number(change.radius, 8, 0, 400)) } });
    button.props = { background: null, clip: false, flow: { direction: "column", gap: 0, padding: [8, 18, 8, 18], align: "center", justify: "center", wrap: false }, overflow: "visible", ...(href || page ? { link: { ...(href ? { href } : { page }) } } : {}) };
    button.children = [label];
    const width = number(change.width, Math.max(120, Math.min(320, text.length * 8 + 48)), 30, 2000), height = number(change.height, 40, 16, 400);
    const { frame, anchor } = framed(host, { ...change, width }, placement, { w: width, h: height });
    button.frame = frame;
    if (anchor) button.anchor = anchor;
    return host.insert(button, placement);
  }
  if (op === "insert_widget") {
    const id = cleanText(change.widget).split("@")[0]!;
    if (!host.widgets) throw new Error("Items go on a document template with document_widget_place.");
    const known = host.widgets.get(id);
    if (!known) throw new Error(`There is no item "${id}" here. The items: ${[...host.widgets.keys()].join(", ")}.`);
    const defaults = asObject(known.defaults), size = asObject(defaults.frame);
    const widget = FMDocModel.createNode("widget", { name: cleanText(change.name) || cleanText(known.title) || id });
    widget.props = { widget: `${id}@${Number(known.version) || 1}`, config: { ...asObject(defaults.config), ...asObject(change.config) } };
    return put(host, change, widget, { w: number(change.width, Number(size.w) || 300, 20, 4000), h: number(change.height, Number(size.h) || 120, 10, 8000) });
  }
  if (op === "duplicate") {
    const { node: original, parent, page, index } = node();
    const copy = FMDocModel.reassignIds(FMDocModel.deepClone(original)) as JsonObject, frame = asObject(copy.frame);
    delete copy.generated; delete copy.as_sent;
    const where: Placement = ["before", "after", "inside"].some((key) => cleanText(change[key])) ? host.placement(change) : { ...(parent ? { parent_id: cleanText(parent.id) } : { page_id: cleanText(page?.id) }), index: index + 1 };
    // Beside the original where nothing lays them out, so the copy is not hidden under it.
    if (cleanText(frame.layout) !== "flow" && !host.flows(where) && Number.isFinite(Number(frame.x))) copy.frame = { ...frame, x: Number(frame.x) + number(change.dx, 14, -4000, 4000), y: Number(frame.y) + number(change.dy, 14, -4000, 4000) };
    return host.insert(copy, where);
  }
  if (op === "duplicate_page" || op === "move_page") {
    const pages = asArray(doc.pages).map(asObject), pageId = cleanText(change.page_id), at = pages.findIndex((page) => cleanText(page.id) === pageId);
    if (at < 0) throw new Error(`There is no page ${pageId || "(page_id is missing)"}.`);
    if (op === "move_page") return host.apply([{ op: "page.move", page_id: pageId, index: number(change.to, 1, 1, pages.length) - 1 }]);
    const copy = FMDocModel.deepClone(pages[at]) as JsonObject;
    copy.id = FMDocModel.generateId("pg");
    copy.name = cleanText(change.name) || `${cleanText(copy.name) || "Page"} copy`;
    copy.children = FMDocModel.reassignIds(asArray(copy.children));
    host.created.push(cleanText(copy.id));
    return host.apply([{ op: "page.insert", page: copy, index: has(change, "to") ? number(change.to, at + 2, 1, pages.length + 1) - 1 : at + 1 }]);
  }
  if (op === "page_setup") return pageSetup(doc, change, host);
  if (op === "mark") {
    const { node: text } = node();
    if (cleanText(text.type) !== "text") throw new Error(`${nodeId} is not text.`);
    const mark: JsonObject = {};
    for (const key of MARKS) if (has(change, key)) { if (key === "bold") mark.weight = change.bold === true ? 700 : 400; else mark[key] = change[key]; }
    if (!Object.keys(mark).length) throw new Error(`mark needs at least one of ${MARKS.join(", ")}.`);
    if (cleanText(mark.link) && !/^(https?:\/\/|mailto:|tel:|\/|#)/i.test(cleanText(mark.link))) throw new Error("link is a web address (https://…), tel: or mailto:.");
    const { blocks, found } = markWords(asArray(asObject(text.props).blocks).map(asObject), typeof change.text === "string" ? change.text : "", mark);
    if (!found) throw new Error(`"${String(change.text)}" is not in ${nodeId} as written.`);
    return host.apply([set(nodeId, "props.blocks", blocks)]);
  }
  if (op === "look") {
    const { node: target } = node(), ops: JsonObject[] = [];
    if (has(change, "radius")) {
      const radius = number(change.radius, 0, 0, 400);
      ops.push(cleanText(target.type) === "shape" ? set(nodeId, "props.corner_radius", radius) : set(nodeId, "style.radius", [radius, radius, radius, radius]));
    }
    if (has(change, "border") || cleanText(change.border_color)) {
      const was = asObject(asObject(target.style).stroke), width = number(change.border, Number(was.width_pt) || 1, 0, 40);
      ops.push(set(nodeId, "style.stroke", width ? { ...was, color: cleanText(change.border_color) || cleanText(was.color) || "var(--fm-border, #d0d5dd)", width_pt: width } : null));
    }
    if (has(change, "opacity")) ops.push(set(nodeId, "style.opacity", number(change.opacity, 1, 0, 1)));
    if (has(change, "rotation")) ops.push(set(nodeId, "frame.rotation", number(change.rotation, 0, -360, 360)));
    if (has(change, "padding") || has(change, "gap") || cleanText(change.direction)) {
      if (cleanText(target.type) !== "frame") throw new Error("Padding, gap and direction are a box's.");
      const flow = asObject(asObject(target.props).flow), padding = number(change.padding, 0, 0, 400);
      ops.push(set(nodeId, "props.flow", { direction: "column", gap: 8, padding: [0, 0, 0, 0], align: "stretch", wrap: false, ...flow, ...(has(change, "padding") ? { padding: [padding, padding, padding, padding] } : {}), ...(has(change, "gap") ? { gap: number(change.gap, 8, 0, 400) } : {}), ...(cleanText(change.direction) ? { direction: cleanText(change.direction) === "row" ? "row" : "column" } : {}) }));
    }
    for (const [key, prop, min] of [["width", "frame.w", 1], ["height", "frame.h", 1], ["x", "frame.x", -4000], ["y", "frame.y", -4000]] as const) if (has(change, key)) ops.push(set(nodeId, prop, number(change[key], 0, min, 20000)));
    if (!ops.length) throw new Error("look needs at least one of radius, border, border_color, opacity, rotation, padding, gap, direction, width, height, x, y.");
    return host.apply(ops);
  }
  if (op === "order") {
    // What lies over what, where nodes are placed freely: among its siblings, as Bring to front and Send to back do.
    const { node: target, parent, page } = node(), siblings = asArray(parent ? parent.children : page?.children).map(asObject);
    const levels = siblings.filter((entry) => cleanText(entry.id) !== nodeId).map((entry) => Number(asObject(entry.frame).z) || 0), z = Number(asObject(target.frame).z) || 0;
    const to = cleanText(change.to);
    const above = levels.filter((level) => level >= z), below = levels.filter((level) => level <= z);
    const next = to === "front" ? Math.max(z, ...levels.map((level) => level + 1)) : to === "back" ? Math.min(z, ...levels.map((level) => level - 1))
      : to === "forward" ? (above.length ? Math.min(...above) + 1 : z) : to === "backward" ? (below.length ? Math.max(...below) - 1 : z) : null;
    if (next === null) throw new Error("order needs to: front, back, forward or backward.");
    return host.apply([set(nodeId, "frame.z", next)]);
  }
  if (op === "lock") {
    node();
    const locked = change.locked !== false;
    return host.apply([set(nodeId, "locks", locked ? { move: true, resize: true, rotate: true, delete: true, content: true } : {})]);
  }
  return null;
}

/** Paper, orientation and margins, as the editor's Page setup writes them (margins only where no style lays pages out). */
function pageSetup(doc: JsonObject, change: JsonObject, host: LayoutHost) {
  if (cleanText(doc.kind) === "view") throw new Error("A web page has no paper.");
  const before = FMDocModel.paperDimensions(doc), ops: JsonObject[] = [];
  const paper = cleanText(change.paper).toLowerCase();
  if (has(change, "width_in") || has(change, "height_in")) {
    ops.push({ op: "doc.set", prop: "settings.paper.size", value: { w_pt: number(change.width_in, before.w_pt / 72, 1, 60) * 72, h_pt: number(change.height_in, before.h_pt / 72, 1, 60) * 72 } }, { op: "doc.set", prop: "settings.paper.orientation", value: "portrait" });
  } else if (paper) {
    if (!["letter", "legal", "a4", "slide", "slide_4_3"].includes(paper)) throw new Error("paper is letter, legal or a4; any other size is width_in and height_in.");
    ops.push({ op: "doc.set", prop: "settings.paper.size", value: paper });
  }
  if (cleanText(change.orientation)) {
    if (!["portrait", "landscape"].includes(cleanText(change.orientation))) throw new Error("orientation is portrait or landscape.");
    ops.push({ op: "doc.set", prop: "settings.paper.orientation", value: cleanText(change.orientation) });
  }
  if (Number(change.size_pt) > 0) ops.push({ op: "doc.set", prop: "settings.base_font_pt", value: number(change.size_pt, 11, 5, 40) });
  if (!ops.length && !asArray(change.margins_in).length) throw new Error("page_setup needs paper, orientation, width_in and height_in, margins_in or size_pt.");
  const done = ops.length ? host.apply(ops) : [];
  const after = FMDocModel.paperDimensions(doc), given = asArray(change.margins_in).map(Number).filter((side) => Number.isFinite(side) && side >= 0);
  if (given.length && given.length !== 4 && given.length !== 1) throw new Error("margins_in is one number for every side, or four: top, right, bottom, left.");
  // The body, header and footer follow the paper; new margins apply where given, else each keeps its distance from the edges.
  const follow: JsonObject[] = [];
  const [top, right, bottom, left] = given.length === 1 ? Array(4).fill(given[0]! * 72) as number[] : given.map((side) => side * 72);
  FMDocModel.walkNodes(doc, (node: JsonObject) => {
    const region = cleanText(asObject(node.props).page_region), frame = asObject(node.frame);
    if (!region || typeof frame.x !== "number") return;
    const from = { left: Number(frame.x) || 0, right: Math.max(0, before.w_pt - (Number(frame.x) || 0) - (Number(frame.w) || 0)), top: Number(frame.y) || 0, bottom: Math.max(0, before.h_pt - (Number(frame.y) || 0) - (Number(frame.h) || 0)) };
    const x = left ?? from.left, w = Math.max(72, after.w_pt - x - (right ?? from.right));
    const next = region === "body" ? { ...frame, x, w, y: top ?? from.top, h: typeof frame.h === "number" ? Math.max(72, after.h_pt - (top ?? from.top) - (bottom ?? from.bottom)) : frame.h }
      : region === "footer" ? { ...frame, x, w, y: after.h_pt - (before.h_pt - (Number(frame.y) || 0)) } : { ...frame, x, w };
    follow.push({ op: "node.set", node_id: cleanText(node.id), prop: "frame", value: next });
  });
  return [...done, ...(follow.length ? host.apply(follow) : [])];
}

/** What each one does, for a layout tool's description. */
export const PART_OPS_GUIDE = `- insert_table {before|after|inside, rows: [["Item","Price"],["Tear-off","$500"],["Total",""]], header? (default true), totals?: [2] (column numbers: the last row's cell there adds up the column above it by itself, and again whenever a number changes; leave that cell empty), widths? (parts), aligns? (per column), stripe?, border?, size_pt?}: a table people type in. Never add up its numbers yourself: use totals.
- set_table {node_id, rows?, header?, totals?, widths?, aligns?, stripe?, border?, border_color?}: change a table (rows: all of them, as they should be)
- insert_shape {before|after|inside, shape: rect|rounded|ellipse|line|triangle, width?, height?, fill?, x?, y?}; a line in the text is a rule across the column
- insert_box {before|after|inside, fill?, border?, border_color?, radius?, padding?, gap?, direction? (column|row)}: a container; put text and photos inside its returned id (a highlighted note, a card, columns)
- insert_button {before|after|inside, text, link?: https://, tel:, mailto: or /path, link_page? (a page id, on a website), fill?, color?, radius?, width?, height?}
- duplicate {node_id, before|after|inside?}: a copy with everything in it, right after it unless you say where
- mark {node_id, text?: the words (all of it without), bold?, italic?, underline?, strike?, color?, size_pt?, link?}: gives some words their own look, or a link
- look {node_id, radius?, border? (points), border_color?, opacity? (0-1), rotation?, padding?, gap?, direction?, width?, height?, x?, y?}
- order {node_id, to: front|back|forward|backward}: what lies over what; lock {node_id, locked}`;
export const PAGED_PART_OPS_GUIDE = `- duplicate_page {page_id, to?, name?}; move_page {page_id, to: its new page number}
- page_setup {paper?: letter|legal|a4, orientation?, width_in? and height_in? (any other size), margins_in?: one number or [top,right,bottom,left], size_pt? (the base text size)}`;
export const partChangeProps: JsonObject = {
  rows: { type: "array", items: { type: "array", items: { type: "string" } } }, header: { type: "boolean" }, totals: { type: "array", items: { type: "integer" } }, aligns: { type: "array", items: { type: "string", enum: ["left", "center", "right"] } }, stripe: { type: "boolean" },
  border: { type: "number" }, border_color: { type: "string" }, shape: { type: "string" }, width: { type: "number" }, x: { type: "number" }, y: { type: "number" }, radius: { type: "number" }, padding: { type: "number" }, direction: { type: "string", enum: ["row", "column"] },
  link: { type: "string" }, link_page: { type: "string" }, widget: { type: "string" }, config: { type: "object", additionalProperties: true }, to: { type: ["string", "integer"] }, locked: { type: "boolean" },
  bold: { type: "boolean" }, underline: { type: "boolean" }, strike: { type: "boolean" }, opacity: { type: "number" }, rotation: { type: "number" },
  paper: { type: "string" }, orientation: { type: "string", enum: ["portrait", "landscape"] }, width_in: { type: "number" }, height_in: { type: "number" }, margins_in: { type: "array", items: { type: "number" } }
};
