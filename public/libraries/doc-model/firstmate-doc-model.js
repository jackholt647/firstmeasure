/**
 * FirstMate DocModel — the document engine's shared format library.
 *
 * Isomorphic: loads as a browser global (window.FMDocModel) and as a
 * CommonJS module (imported by the v1 backend for validation, binding
 * resolution, and server-side rendering support).
 *
 * This file is the single source of truth for:
 *   - the DocModel JSON format (documents, pages, nodes, styles)
 *   - the expression/binding engine ({{params.x | money}})
 *   - override patches (instance edits stored against a template version)
 *   - theme token resolution
 *   - structural validation
 *
 * See docs/document-engine-spec.md and docs/document-engine-contracts.md.
 * Expressions are deliberately non-Turing-complete: paths, arithmetic,
 * comparisons, boolean logic, ternaries, whitelisted functions, and
 * formatter pipes. Real logic belongs in registered widgets.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FMDocModel = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {
  "use strict";

  const SCHEMA_VERSION = 1;

  const NODE_TYPES = ["frame", "text", "image", "shape", "widget", "markup_overlay", "table", "component_ref", "repeater", "page_break"];
  const PAGE_ROLES = ["cover", "body", "pricing", "signature", "fine_print", "custom"];
  const DOCUMENT_KINDS = ["document", "view"];

  /**
   * Anchor semantics (word-processor model):
   *   "page"   — absolutely positioned in the page/parent space (default;
   *              all pre-v2 nodes behave this way).
   *   "flow"   — a block participating in a flow chain's layout.
   *   "inline" — lives inside a text run stream (checkbox, tag, small image).
   *   { to_block, offset, wrap } — floats with a paragraph; text wraps.
   */
  const ANCHOR_KINDS = ["page", "flow", "inline"];
  const HORIZONTAL_POSITION_UNITS = ["percent", "px"];
  const HORIZONTAL_POSITION_ANCHORS = ["left", "center", "right"];
  const RESPONSIVE_RESIZE_MODES = ["auto", "manual"];
  const RESPONSIVE_SIZE_UNITS = ["percent", "fixed"];
  const RESPONSIVE_HEIGHT_MODES = ["proportional", "fixed"];
  const PT_TO_PX = 96 / 72;

  // Physical page sizes in points (1pt = 1/72in).
  const PAPER_SIZES = {
    letter: { w_pt: 612, h_pt: 792 },
    legal: { w_pt: 612, h_pt: 1008 },
    a4: { w_pt: 595.28, h_pt: 841.89 },
    // Presentation slides.
    slide: { w_pt: 960, h_pt: 540 },
    slide_4_3: { w_pt: 960, h_pt: 720 }
  };

  const EDITOR_PROFILES = ["designer", "document", "fill", "inline"];

  const LOCKABLE = ["move", "resize", "rotate", "style", "content", "delete", "children"];

  // ---------------------------------------------------------------------------
  // Small utilities
  // ---------------------------------------------------------------------------

  let idCounter = 0;
  function generateId(prefix) {
    idCounter = (idCounter + 1) % 1679616;
    const rand = Math.random().toString(36).slice(2, 8);
    const tick = Date.now().toString(36).slice(-5);
    return (prefix || "n") + "_" + tick + rand + idCounter.toString(36);
  }

  function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function deepClone(value) {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(deepClone);
    const out = {};
    for (const key of Object.keys(value)) out[key] = deepClone(value[key]);
    return out;
  }

  function deepMerge(base, patch) {
    if (!isObject(base) || !isObject(patch)) return deepClone(patch === undefined ? base : patch);
    const out = deepClone(base);
    for (const key of Object.keys(patch)) {
      const next = patch[key];
      out[key] = isObject(out[key]) && isObject(next) ? deepMerge(out[key], next) : deepClone(next);
    }
    return out;
  }

  const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

  function splitPath(path) {
    if (Array.isArray(path)) return path.slice();
    return String(path)
      .split(".")
      .map((part) => (/^\d+$/.test(part) ? Number(part) : part))
      .filter((part) => part !== "");
  }

  function getPath(target, path) {
    let current = target;
    for (const key of splitPath(path)) {
      if (current === null || current === undefined) return undefined;
      if (typeof key === "string" && UNSAFE_KEYS.has(key)) return undefined;
      current = current[key];
    }
    return current;
  }

  function setPath(target, path, value) {
    const parts = splitPath(path);
    if (!parts.length) return target;
    let current = target;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const key = parts[i];
      if (typeof key === "string" && UNSAFE_KEYS.has(key)) return target;
      if (current[key] === null || current[key] === undefined || typeof current[key] !== "object") {
        current[key] = typeof parts[i + 1] === "number" ? [] : {};
      }
      current = current[key];
    }
    const last = parts[parts.length - 1];
    if (typeof last === "string" && UNSAFE_KEYS.has(last)) return target;
    current[last] = value;
    return target;
  }

  function round2(value) {
    const rounded = Math.round(value * 100) / 100;
    return Object.is(rounded, -0) ? 0 : rounded;
  }

  /** Canonical responsive horizontal placement. `value` is a signed offset
   * from the matching parent anchor; the same edge/centre of the item is
   * mounted there. Percent offsets use parent width, while px offsets are
   * stable CSS pixels. */
  function normalizeHorizontalPosition(value) {
    const source = isObject(value) ? value : {};
    const numeric = Number(source.value);
    return {
      unit: HORIZONTAL_POSITION_UNITS.includes(source.unit) ? source.unit : "percent",
      anchor: HORIZONTAL_POSITION_ANCHORS.includes(source.anchor) ? source.anchor : "center",
      value: round2(Number.isFinite(numeric) ? numeric : 0)
    };
  }

  function horizontalPositionToLeft(position, parentWidthPx, itemWidthPx) {
    const pos = normalizeHorizontalPosition(position);
    const parentWidth = Math.max(0, Number(parentWidthPx) || 0);
    const itemWidth = Math.max(0, Number(itemWidthPx) || 0);
    const offset = pos.unit === "percent" ? parentWidth * pos.value / 100 : pos.value;
    if (pos.anchor === "left") return offset;
    if (pos.anchor === "right") return parentWidth + offset - itemWidth;
    return parentWidth / 2 + offset - itemWidth / 2;
  }

  function horizontalPositionFromLeft(leftPx, itemWidthPx, parentWidthPx, options) {
    const basis = normalizeHorizontalPosition(options);
    const parentWidth = Math.max(0, Number(parentWidthPx) || 0);
    const itemWidth = Math.max(0, Number(itemWidthPx) || 0);
    const left = Number(leftPx) || 0;
    let offset = left;
    if (basis.anchor === "center") offset = left + itemWidth / 2 - parentWidth / 2;
    else if (basis.anchor === "right") offset = left + itemWidth - parentWidth;
    const value = basis.unit === "percent" && parentWidth > 0 ? offset / parentWidth * 100 : offset;
    return { unit: basis.unit, anchor: basis.anchor, value: round2(value) };
  }

  /** Web-only element resize behavior. Auto is intentionally the canonical
   * default: both horizontal edges and the vertical size derive from the
   * parent width. Manual exposes independent placement, width and height
   * choices without changing document-page geometry. */
  function normalizeResponsiveResize(value) {
    const source = isObject(value) ? value : {};
    return {
      mode: RESPONSIVE_RESIZE_MODES.includes(source.mode) ? source.mode : "auto",
      width: RESPONSIVE_SIZE_UNITS.includes(source.width) ? source.width : "fixed",
      height: RESPONSIVE_HEIGHT_MODES.includes(source.height) ? source.height : "fixed"
    };
  }

  /** Group authored absolute children into vertical rows. Items whose
   * vertical intervals overlap belong to the same row; a following row owns
   * only the gap after the previous row's maximum bottom. This prevents two
   * side-by-side items from pushing downstream content twice. */
  function responsiveAutoRows(children) {
    const entries = (Array.isArray(children) ? children : [])
      .filter((node) => {
        const frame = node && node.frame;
        return frame && typeof frame.y === "number" && typeof frame.h === "number" && frame.h >= 0
          && normalizeResponsiveResize(frame.responsive).mode === "auto";
      })
      .map((node) => ({ node, top: Number(node.frame.y) || 0, bottom: (Number(node.frame.y) || 0) + (Number(node.frame.h) || 0) }))
      .sort((a, b) => a.top - b.top || a.bottom - b.bottom);
    const rows = [];
    for (const entry of entries) {
      let row = rows[rows.length - 1];
      if (!row || entry.top >= row.bottom) {
        const previousBottom = row ? row.bottom : 0;
        row = { index: rows.length, top: entry.top, bottom: entry.bottom, gap_above: Math.max(0, entry.top - previousBottom), items: [] };
        rows.push(row);
      } else {
        row.top = Math.min(row.top, entry.top);
        row.bottom = Math.max(row.bottom, entry.bottom);
      }
      row.items.push({ id: entry.node.id, offset_top: round2(entry.top - row.top), height: round2(entry.bottom - entry.top) });
    }
    return rows;
  }

  /** The size website text is drawn at on a phone: headings come down, body text stays readable, and the longest word
   * fits the line, so no word is ever broken in two (GP-731). */
  function phoneTextSizePt(sizePt, longestWord) {
    const size = Number(sizePt) > 0 ? Number(sizePt) : 12;
    const eased = size <= 14 ? Math.max(10, size) : Math.min(32, 14 + (size - 14) * 0.6);
    const fits = longestWord > 0 ? 235 / (longestWord * 0.66) : Infinity;
    return round2(Math.max(Math.min(size, 14), Math.min(eased, fits)));
  }

  const STACK_KEEP_PT = 120;   // pictures, shapes and small groups up to this wide keep their size
  const STACK_BUTTON_PT = 260; // a flow frame up to this wide is a button or chip, not a panel

  /**
   * How an absolutely laid out website frame reads on a phone when nobody made it a mobile version: one column, in
   * reading order. Pure geometry over the authored (desktop) frames; the renderer turns it into a CSS grid, so a
   * backdrop (a picture or a panel other items were placed on) keeps them by spanning their rows.
   *
   * Returns { mode: "stack" | "bar", rows, items: [{ id, row, end, role, align, depth, bleed, gap, pad, w, h }] } in
   * reading order. role: text, button, media, keep, line, hidden, panel (stacks in turn), widget, backdrop. "bar" is
   * one short row such as a header (name and links), which stays a row and wraps. Gaps and pads are authored points.
   */
  function phoneStackPlan(frameNode, parentWidthPt) {
    const own = Number(frameNode && frameNode.frame && frameNode.frame.w);
    const width = own > 0 ? own : Number(parentWidthPt) > 0 ? Number(parentWidthPt) : 720;
    const near = (a, b, within) => Math.abs(a - b) <= within;
    const entries = [];
    (Array.isArray(frameNode && frameNode.children) ? frameNode.children : []).forEach((node, index) => {
      if (!node || node.visible === false || node.anchor === "inline" || isObject(node.anchor)) return;
      const f = isObject(node.frame) ? node.frame : {};
      const w = typeof f.w === "number" ? f.w : width, h = typeof f.h === "number" ? f.h : 0;
      const manual = normalizeResponsiveResize(f.responsive).mode === "manual" && f.position && f.position.x;
      const x = manual ? horizontalPositionToLeft(f.position.x, width * PT_TO_PX, w * PT_TO_PX) / PT_TO_PX : Number(f.x) || 0;
      entries.push({ node, index, z: Number(f.z) || 0, x, y: Number(f.y) || 0, w, h, inner: [] });
    });
    if (!entries.length) return { mode: "stack", rows: 0, items: [] };

    // What each item was placed on: the smallest picture, shape or empty frame below it that holds most of it.
    const canHold = (e) => e.node.type === "image" || e.node.type === "shape" || (e.node.type === "frame" && !(e.node.children || []).length);
    const top = [];
    for (const e of entries) {
      let on = null;
      for (const b of entries) {
        if (b === e || !canHold(b) || !(b.z < e.z || (b.z === e.z && b.index < e.index))) continue;
        const across = Math.min(b.x + b.w, e.x + e.w) - Math.max(b.x, e.x), down = Math.min(b.y + b.h, e.y + e.h) - Math.max(b.y, e.y);
        if (across <= 0 || down <= 0 || across * down < e.w * e.h * 0.7 || b.w * b.h < e.w * e.h * 0.98) continue;
        if (!on || b.w * b.h < on.w * on.h || (b.w * b.h === on.w * on.h && b.z >= on.z)) on = b;
      }
      (on ? on.inner : top).push(e);
    }

    const runs = (list, from, size) => { // groups of items that overlap along one axis
      const out = [];
      for (const e of list.slice().sort((a, b) => a[from] - b[from])) {
        const last = out[out.length - 1];
        if (last && e[from] < last.to - Math.min(6, e[size] * 0.2)) { last.items.push(e); last.to = Math.max(last.to, e[from] + e[size]); }
        else out.push({ from: e[from], to: e[from] + e[size], items: [e] });
      }
      return out;
    };
    const kind = (e) => {
      const n = e.node;
      if (n.type !== "text") return n.type;
      return "text" + Math.round(Number(n.style && n.style.font && n.style.font.size_pt) || 12);
    };
    const isCentered = (e) => e.node.type === "text" && ((e.node.props && e.node.props.blocks) || []).some((block) => block && block.align === "center");
    /** Reading order: down the page row by row, and a row of columns one column at a time. Rows that repeat the same
     * columns (pictures, then their titles, then their words) are read as columns, unless they repeat the same kind of
     * item, which is a grid of its own. */
    function order(list, centered) {
      if (list.length < 2) { list.forEach((e) => { e.centered = centered === null ? near(e.x + e.w / 2, width / 2, width * 0.04) : centered; }); return list; }
      const rows = runs(list, "y", "h").map((row) => ({ items: row.items, columns: runs(row.items, "x", "w") }));
      const blocks = [];
      for (const row of rows) {
        const last = blocks[blocks.length - 1];
        const same = last && row.columns.length > 1 && last.columns.length === row.columns.length
          && row.columns.every((column, i) => column.from < last.columns[i].to && column.to > last.columns[i].from
            && (i === 0 || column.from >= last.columns[i - 1].to - 6) && kind(column.items[0]) !== last.first[i]);
        if (same) row.columns.forEach((column, i) => { const into = last.columns[i]; into.items = into.items.concat(column.items); into.from = Math.min(into.from, column.from); into.to = Math.max(into.to, column.to); });
        else blocks.push({ columns: row.columns, first: row.columns.map((column) => kind(column.items[0])) });
      }
      let out = [];
      for (const block of blocks) {
        if (block.columns.length > 1) {
          block.columns.forEach((column, i) => {
            const items = order(column.items, column.items.some(isCentered));
            if (i && items[0]) items[0].newColumn = true;
            out = out.concat(items);
          });
        } else {
          const items = block.columns[0].items;
          items.sort((a, b) => a.y - b.y || a.x - b.x);
          items.forEach((e) => { e.centered = centered === null ? near(e.x + e.w / 2, width / 2, width * 0.04) : centered; });
          out = out.concat(items);
        }
      }
      return out;
    }

    const roleOf = (e) => {
      const n = e.node, f = n.frame || {};
      if (e.inner.length) return e.w <= STACK_KEEP_PT ? "keep" : "backdrop";
      if (n.type === "text") return "text";
      if (n.type === "shape" && (e.h < 6 || e.w < 6)) return e.w < 6 && e.h > 20 ? "hidden" : "line";
      if (n.type === "frame") {
        if (f.layout === "flow") return e.w <= STACK_BUTTON_PT ? "button" : "panel";
        return (n.children || []).length ? (e.w <= STACK_KEEP_PT ? "keep" : "panel") : (e.w <= STACK_KEEP_PT ? "keep" : "media");
      }
      if (n.type === "image" || n.type === "shape") return e.w <= STACK_KEEP_PT ? "keep" : "media";
      return "widget";
    };

    const rows = runs(top, "y", "h"), columns = runs(top, "x", "w");
    const bottom = Math.max.apply(null, entries.map((e) => e.y + e.h));
    if (rows.length === 1 && columns.length > 1 && columns.every((column) => column.items.length === 1) && top.length === entries.length
      && bottom <= 100 && top.every((e) => e.h <= 60 && !(e.node.type === "text" && e.w > width * 0.6))) {
      return { mode: "bar", rows: 1, items: columns.map((column) => ({ id: column.items[0].node.id, row: 1, end: 2, role: roleOf(column.items[0]), align: "start", depth: 0, bleed: false, gap: 0, pad: 0, w: column.items[0].w, h: column.items[0].h })) };
    }

    const items = [];
    let row = 1;
    (function place(list, depth, box) {
      const ordered = order(list, null);
      let previous = null;
      ordered.forEach((e, i) => {
        const role = roleOf(e), held = role === "backdrop" || (role === "keep" && e.inner.length);
        const gap = !previous ? Math.max(0, e.y - box.y) : e.newColumn ? 24 : Math.max(0, e.y - previous.y - previous.h);
        const item = { id: e.node.id, row, end: row + 1, role, align: e.centered ? "center" : "start", depth, bleed: false, gap: round2(gap), first: !previous, last: i === ordered.length - 1, pad: round2(Math.max(0, box.y + box.h - e.y - e.h)), w: e.w, h: e.h };
        items.push(item);
        if (role === "backdrop") {
          item.bleed = depth === 0 || box.bleed ? e.w >= width * 0.9 : false;
          item.bleed_top = item.bleed && !previous && e.y <= 4;
          item.bleed_bottom = item.bleed && item.last;
          place(e.inner, depth + (item.bleed ? 0 : 1), { y: e.y, h: e.h, bleed: item.bleed });
          item.end = row;
        } else if (held) { // a number in a circle, an icon on a tile: one small thing, drawn in one cell
          for (const inner of e.inner) items.push({ id: inner.node.id, row, end: row + 1, role: "on", align: item.align, depth, bleed: false, gap: item.gap, first: item.first, last: item.last, pad: item.pad, w: inner.w, h: inner.h, dx: round2(inner.x - e.x), dy: round2(inner.y - e.y), host_w: e.w });
          row += 1; item.end = row;
        } else row += 1;
        previous = e;
      });
    })(top, 0, { y: 0, h: Number(frameNode.frame && frameNode.frame.h) || bottom, bleed: true });
    return { mode: "stack", rows: row - 1, items };
  }

  // ---------------------------------------------------------------------------------------------------------
  // A slide on a phone (docs/architecture/presentation-visuals.md, "On a phone")
  // ---------------------------------------------------------------------------------------------------------

  /** The size a slide's words are drawn at on a phone: small print becomes readable, headings come down. */
  function slideTextSizePt(sizePt, longestWord) {
    const size = Number(sizePt) > 0 ? Number(sizePt) : 11;
    return size < 9 ? 9.5 : size <= 14 ? Math.max(11.5, size) : phoneTextSizePt(size, longestWord);
  }

  const hasPart = (node) => !!(node && ((node.props && node.props.part) || (node.children || []).some(hasPart)));
  const hasWords = (node) => !!node && (node.type === "text" || (node.children || []).some(hasWords));
  const actionOf = (node) => String((node && node.props && node.props.action && node.props.action.type) || "");

  /**
   * A slide, or a panel on one, as one column: `phoneStackPlan` with what only slides have worked out first. Same shape,
   * and these roles more:
   *   away    not needed there: the slide's own Next and Back (the player's are under the thumb), leaders and their dots
   *   decor   artwork that runs off the slide: stays behind, at its corner
   *   drawing pieces that overlap (the layers of a roof): one picture. `box` is the whole of it, `dx`, `dy` this piece
   *   card    made as a card already (a choice, a price): as it was drawn, as wide as the screen
   *   same    takes turns with another item in the same place
   * `grow` is how much of the room left over on a tall screen goes above the item: the share it has on the slide.
   */
  function slidePhonePlan(frameNode, widthPt, options) {
    const opts = options || {};
    const W = Number(frameNode && frameNode.frame && frameNode.frame.w) || Number(widthPt) || 960, H = Number(frameNode && frameNode.frame && frameNode.frame.h) || 540;
    const all = (Array.isArray(frameNode && frameNode.children) ? frameNode.children : []).filter((node) => node && node.visible !== false && isObject(node.frame) && node.anchor !== "inline" && !isObject(node.anchor));
    const box = (node) => ({ x: Number(node.frame.x) || 0, y: Number(node.frame.y) || 0, w: typeof node.frame.w === "number" ? node.frame.w : W, h: typeof node.frame.h === "number" ? node.frame.h : 0 });
    const boxes = new Map(all.map((node) => [node, box(node)]));
    const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    const near = (a, b, by) => a.x - by <= b.x + b.w && b.x - by <= a.x + a.w && a.y - by <= b.y + b.h && b.y - by <= a.y + a.h;
    const plain = (node) => node.type === "shape" || (node.type === "frame" && !(node.children || []).length);
    const extra = [];
    const take = (node, role, more) => { extra.push(Object.assign({ id: node.id, role, w: boxes.get(node).w, h: boxes.get(node).h, x: boxes.get(node).x, y: boxes.get(node).y }, more)); left.delete(node); };
    const left = new Set(all);

    // The slide's own way on and back, and the lines that point from one thing to another beside it.
    for (const node of all) if (opts.page && (actionOf(node) === "next" || actionOf(node) === "back")) take(node, "away");
    const lines = all.filter((node) => left.has(node) && plain(node) && Math.min(boxes.get(node).w, boxes.get(node).h) <= 2.5 && Math.max(boxes.get(node).w, boxes.get(node).h) >= 24);
    const dots = all.filter((node) => left.has(node) && plain(node) && boxes.get(node).w <= 14 && boxes.get(node).h <= 14);
    for (const line of lines) {
      const ends = dots.filter((dot) => near(boxes.get(line), boxes.get(dot), 3));
      if (ends.length) { take(line, "away"); ends.forEach((dot) => { if (left.has(dot)) take(dot, "away"); }); }
    }
    // Artwork that runs off the slide.
    for (const node of all) {
      const b = boxes.get(node);
      if (!left.has(node) || hasWords(node) || hasPart(node) || node.type === "widget" || actionOf(node)) continue;
      const out = b.w * b.h - overlap(b, { x: 0, y: 0, w: W, h: H });
      if (opts.page && out > b.w * b.h * 0.12 && overlap(b, { x: 0, y: 0, w: W, h: H }) < W * H * 0.9) take(node, "decor");
    }
    // Two things in the same place take turns (a total and the details that open over it).
    const same = [];
    const rest = all.filter((node) => left.has(node));
    rest.forEach((node, index) => {
      const b = boxes.get(node);
      if (node.type === "text" || plain(node)) return;
      const first = rest.slice(0, index).find((other) => left.has(other) && other.type !== "text" && !plain(other) && overlap(boxes.get(other), b) >= Math.max(boxes.get(other).w * boxes.get(other).h, b.w * b.h) * 0.85);
      if (first) { left.delete(node); same.push([node, first]); }
    });
    // Pieces that lie partly over each other are one drawing.
    const pieces = all.filter((node) => left.has(node) && node.type !== "text" && node.type !== "widget" && !hasPart(node) && !(node.frame.layout === "flow"));
    const groups = new Map(pieces.map((node) => [node, node]));
    const rootOf = (node) => { while (groups.get(node) !== node) node = groups.get(node); return node; };
    pieces.forEach((a, i) => pieces.slice(i + 1).forEach((b) => {
      const p = boxes.get(a), q = boxes.get(b), over = overlap(p, q), small = Math.min(p.w * p.h, q.w * q.h);
      if (over > small * 0.12 && over < small * 0.9 && p.w * p.h < W * H * 0.6 && q.w * q.h < W * H * 0.6) groups.set(rootOf(a), rootOf(b));
    }));
    const drawings = new Map();
    pieces.forEach((node) => { const root = rootOf(node); if (!drawings.has(root)) drawings.set(root, []); drawings.get(root).push(node); });
    const stand = new Map(); // a stand-in for each drawing, laid out like one picture
    const children = all.filter((node) => left.has(node)).flatMap((node) => {
      const set = groups.has(node) ? drawings.get(rootOf(node)) : null;
      if (!set || set.length < 2) return [node];
      if (set[0] !== node) return [];
      const x = Math.min(...set.map((item) => boxes.get(item).x)), y = Math.min(...set.map((item) => boxes.get(item).y));
      const whole = { x, y, w: Math.max(...set.map((item) => boxes.get(item).x + boxes.get(item).w)) - x, h: Math.max(...set.map((item) => boxes.get(item).y + boxes.get(item).h)) - y };
      const id = "drawing:" + node.id;
      stand.set(id, { set, whole });
      return [{ id, type: "widget", frame: Object.assign({ z: Number(node.frame.z) || 0 }, whole) }];
    });

    const plan = phoneStackPlan(Object.assign({}, frameNode, { frame: Object.assign({}, frameNode.frame, { w: W, h: H }), children }), W);
    const byId = new Map(all.map((node) => [String(node.id), node]));
    const items = [];
    for (const item of plan.items) {
      const drawing = stand.get(String(item.id));
      if (drawing) { drawing.set.forEach((node) => items.push(Object.assign({}, item, { id: node.id, role: "drawing", box: { w: drawing.whole.w, h: drawing.whole.h }, dx: round2(boxes.get(node).x - drawing.whole.x), dy: round2(boxes.get(node).y - drawing.whole.y), w: boxes.get(node).w, h: boxes.get(node).h }))); continue; }
      const node = byId.get(String(item.id));
      // Choices, prices and anything else live keeps the card it was drawn as.
      if (node && item.role === "panel" && hasPart(node) && item.w <= 350) item.role = "card";
      items.push(item);
    }
    const last = plan.rows;
    for (const [node, first] of same) {
      const at = items.find((item) => item.id === first.id);
      if (at) items.push(Object.assign({}, at, { id: node.id, role: at.role === "panel" || at.role === "card" ? (hasPart(node) && at.w <= 350 ? "card" : at.role) : at.role, same: true, w: boxes.get(node).w, h: boxes.get(node).h }));
    }
    for (const item of items) item.grow = opts.page && item.role !== "backdrop" && item.gap >= 48 && !item.first ? item.gap : 0;
    return { mode: opts.page ? "stack" : plan.mode, rows: last, items: items.concat(extra) };
  }

  function isMobileViewSection(section) {
    return !!(section && section.type === "frame" && section.props && section.props.view_variant === "mobile" && section.props.variant_of);
  }

  function desktopViewSection(doc, sectionOrId) {
    if (!doc || doc.kind !== "view" || !doc.root) return null;
    const id = typeof sectionOrId === "string" ? sectionOrId : sectionOrId && sectionOrId.id;
    const section = (doc.root.children || []).find((item) => item && item.id === id) || (typeof sectionOrId === "object" ? sectionOrId : null);
    if (!section) return null;
    if (!isMobileViewSection(section)) return section;
    return (doc.root.children || []).find((item) => item && item.id === section.props.variant_of) || null;
  }

  function mobileViewSection(doc, desktopOrId) {
    const desktop = desktopViewSection(doc, desktopOrId);
    if (!desktop || !doc || !doc.root) return null;
    return (doc.root.children || []).find((item) => isMobileViewSection(item) && item.props.variant_of === desktop.id) || null;
  }

  /** Logical website sections for an editing/rendering viewport. Mobile uses
   * the paired clone only when the desktop section explicitly enables it;
   * otherwise it falls back to the exact desktop section. */
  function activeViewSections(doc, variant) {
    if (!doc || doc.kind !== "view" || !doc.root) return [];
    const children = Array.isArray(doc.root.children) ? doc.root.children : [];
    const desktops = children.filter((section) => section && section.type === "frame" && !isMobileViewSection(section));
    if (variant !== "mobile") return desktops;
    return desktops.map((desktop) => {
      if (!(desktop.props && desktop.props.mobile_variant_enabled === true)) return desktop;
      const mobile = mobileViewSection(doc, desktop);
      return mobile && mobile.props && mobile.props.mobile_enabled === true ? mobile : desktop;
    });
  }

  function normalizeMobileText(node) {
    if (!node) return;
    if (node.type === "text") {
      node.style = isObject(node.style) ? node.style : {};
      node.style.font = isObject(node.style.font) ? node.style.font : {};
      const current = Number(node.style.font.size_pt) || 12;
      const blocks = node.props && Array.isArray(node.props.blocks) ? node.props.blocks : [];
      const heading = blocks.some((block) => block && block.type === "heading") || current >= 18;
      node.style.font.size_pt = round2(heading ? Math.max(20, Math.min(32, current)) : Math.max(13, Math.min(18, current)));
      // A heading's glyph box is commonly taller than its authored desktop
      // frame once the font is normalized for phone readability. Reserve a
      // full line box plus breathing room so the following row can never
      // visually collide with it.
      if (typeof node.frame?.h === "number") node.frame.h = Math.max(node.frame.h, node.style.font.size_pt * (heading ? 2.05 : 1.9));
    }
    for (const child of Array.isArray(node.children) ? node.children : []) normalizeMobileText(child);
  }

  /** Deterministic first-pass mobile layout. Horizontally aligned siblings
   * are detected by overlapping vertical intervals, ordered left-to-right,
   * and stacked into one centered column with stable gutters. */
  function mobilizeViewSection(section, options) {
    if (!section || section.type !== "frame") return section;
    const parentWidth = Math.max(1, Number(section.frame && section.frame.w) || Number(options && options.parent_width_pt) || 720);
    const children = (Array.isArray(section.children) ? section.children : []).filter((node) => node && node.frame && typeof node.frame.y === "number");
    const entries = children.map((node) => ({ node, top: Number(node.frame.y) || 0, bottom: (Number(node.frame.y) || 0) + Math.max(0, Number(node.frame.h) || 0) }))
      .sort((a, b) => a.top - b.top || (Number(a.node.frame.x) || 0) - (Number(b.node.frame.x) || 0));
    const rows = [];
    for (const entry of entries) {
      let row = rows[rows.length - 1];
      if (!row || entry.top >= row.bottom) {
        row = { top: entry.top, bottom: entry.bottom, items: [] };
        rows.push(row);
      } else row.bottom = Math.max(row.bottom, entry.bottom);
      row.items.push(entry.node);
    }
    const paintedDesktopLeft = (node) => {
      const frame = node && node.frame || {};
      const responsive = normalizeResponsiveResize(frame.responsive);
      // Manual placement renders from the canonical mount, not frame.x. Magic
      // previously sampled frame.x anyway, which explains a desktop-symmetric
      // row becoming asymmetric as soon as its mobile clone was generated.
      if (responsive.mode === "manual" && frame.position && frame.position.x) {
        return horizontalPositionToLeft(frame.position.x, parentWidth, Math.max(1, Number(frame.w) || 1));
      }
      return Number(frame.x) || 0;
    };
    const rowEnvelope = (row) => {
      const left = Math.min.apply(null, row.items.map((node) => paintedDesktopLeft(node)));
      const right = Math.max.apply(null, row.items.map((node) => paintedDesktopLeft(node) + Math.max(1, Number(node.frame.w) || 1)));
      return { left: Math.max(0, left), right: Math.min(parentWidth, right), width: Math.max(1, Math.min(parentWidth, right) - Math.max(0, left)) };
    };
    // The strongest layout signal is the outer envelope of a desktop row that
    // actually needs stacking. Its first left edge and last right edge become
    // percentage rails for every generated mobile block. This naturally keeps
    // headings, paragraphs, and stacked media aligned without inventing a new
    // mobile margin.
    const railRows = rows.filter((row) => row.items.length > 1);
    const railSource = (railRows.length ? railRows : rows).map((row) => ({ row, envelope: rowEnvelope(row) }))
      .sort((a, b) => b.envelope.width - a.envelope.width)[0];
    const authoredRail = railSource ? railSource.envelope : { left: parentWidth * 0.07, right: parentWidth * 0.93, width: parentWidth * 0.86 };
    // Mobile's generated column is centered by contract. Preserve the desktop
    // row's *width*, but do not carry a stale/asymmetric desktop x coordinate
    // into the phone projection. The latter can differ from painted desktop
    // geometry after responsive mounting and was producing unequal gutters.
    const railInset = Math.max(0, (parentWidth - authoredRail.width) / 2);
    const rail = { left: railInset, right: parentWidth - railInset, width: authoredRail.width };
    const contentWidth = rail.width;
    // These coordinates are authored against the desktop design width and
    // then projected into a ~phone-width container. A small fixed-point gap
    // becomes visually tiny, so use a width-relative rhythm that resolves to
    // roughly 24–32px on common phones.
    const gutter = Math.max(36, Math.min(58, parentWidth * 0.065));
    let cursor = Math.max(24, Math.min(52, entries.length ? entries[0].top : 32));
    let previousRow = null;
    for (const row of rows) {
      if (previousRow) {
        const authoredGap = Math.max(0, row.top - previousRow.bottom);
        const followsText = previousRow.items.some((node) => node && node.type === "text");
        const beginsVisuals = row.items.some((node) => node && (node.type === "image" || node.type === "shape" || node.type === "widget" || node.type === "frame"));
        const semanticFloor = gutter * (followsText && beginsVisuals ? 1.2 : 1);
        // Preserve an intentionally generous desktop gap, but cap it so a
        // sparse desktop canvas cannot turn into an enormous empty phone area.
        cursor += Math.max(semanticFloor, Math.min(gutter * 1.75, authoredGap));
      }
      row.items.sort((a, b) => (Number(a.frame.x) || 0) - (Number(b.frame.x) || 0));
      for (let itemIndex = 0; itemIndex < row.items.length; itemIndex += 1) {
        const node = row.items[itemIndex];
        const frame = node.frame;
        const oldWidth = Math.max(1, Number(frame.w) || contentWidth);
        const ownLeft = Math.max(0, paintedDesktopLeft(node));
        const ownRight = Math.min(parentWidth, ownLeft + oldWidth);
        const alignsWithRow = Math.abs(ownLeft - rail.left) <= parentWidth * 0.025
          && Math.abs(ownRight - rail.right) <= parentWidth * 0.025;
        // Standalone titles/paragraphs keep their authored desktop rails. Text
        // that was deliberately aligned to the gallery row continues to share
        // the gallery rails, but Magic never arbitrarily narrows a title.
        const ownWidth = Math.max(1, ownRight - ownLeft);
        const ownInset = Math.max(0, (parentWidth - ownWidth) / 2);
        const nodeRail = node.type === "text" && !alignsWithRow
          // A standalone title keeps its authored width, while its mobile
          // projection is centered rather than inheriting an x-offset.
          ? { left: ownInset, right: parentWidth - ownInset, width: ownWidth }
          : rail;
        const targetWidth = nodeRail.width;
        const scale = targetWidth / oldWidth;
        frame.w = round2(targetWidth);
        if (typeof frame.h === "number" && node.type !== "text") frame.h = round2(Math.max(12, frame.h * scale));
        normalizeMobileText(node);
        frame.x = round2(nodeRail.left);
        frame.y = round2(cursor);
        frame.responsive = normalizeResponsiveResize({ mode: "auto" });
        node.props = isObject(node.props) ? node.props : {};
        delete node.props.magic_mobile_centered;
        node.props.magic_mobile_rails = {
          left_percent: round2(nodeRail.left / parentWidth * 100),
          right_percent: round2(Math.max(0, parentWidth - nodeRail.right) / parentWidth * 100)
        };
        cursor += Math.max(1, Number(frame.h) || 24);
        if (itemIndex < row.items.length - 1) {
          const largeVisual = node.type === "image" || node.type === "shape" || node.type === "frame";
          cursor += gutter * (largeVisual ? 1.1 : 1);
        }
      }
      previousRow = row;
    }
    section.frame = isObject(section.frame) ? section.frame : {};
    section.frame.h = round2(Math.max(72, cursor + gutter));
    return section;
  }

  function createMobileViewSection(section, options) {
    if (!section || section.type !== "frame") return null;
    const sourceId = section.props && section.props.view_variant === "mobile" ? section.props.variant_of : section.id;
    const clone = reassignIds(section);
    clone.name = String(section.name || "Section") + " · Mobile";
    clone.props = isObject(clone.props) ? clone.props : {};
    delete clone.props.mobile_variant_enabled;
    clone.props.view_variant = "mobile";
    clone.props.variant_of = sourceId;
    clone.props.mobile_enabled = true;
    linkMobileVariantSources(section, clone);
    if (options && options.magic === true) mobilizeViewSection(clone, options);
    return clone;
  }

  /** Reconnect an independently cloned phone tree to its paired desktop tree.
   * Tree shape/order is stable for a duplicate, while ids are intentionally
   * independent so edits cannot leak across variants. */
  function linkMobileVariantSources(source, mobile) {
    (function linkSources(sourceNode, mobileNode) {
      if (!sourceNode || !mobileNode) return;
      mobileNode.props = isObject(mobileNode.props) ? mobileNode.props : {};
      mobileNode.props.variant_source_id = sourceNode.id;
      const sourceChildren = Array.isArray(sourceNode.children) ? sourceNode.children : [];
      const mobileChildren = Array.isArray(mobileNode.children) ? mobileNode.children : [];
      for (let i = 0; i < Math.min(sourceChildren.length, mobileChildren.length); i += 1) linkSources(sourceChildren[i], mobileChildren[i]);
    })(source, mobile);
    return mobile;
  }

  /** Give every absolutely positioned descendant of a view section an
   * explicit responsive contract. Existing visual coordinates are preserved
   * at the design width while the canonical default remains centre-mounted
   * percentage placement. Mutates and returns `doc`, matching resolveBindings
   * and the other model normalization passes. */
  function normalizeViewHorizontalPositions(doc, options) {
    if (!doc || doc.kind !== "view" || !doc.root) return doc;
    const configuredWidth = Number(options && options.parent_width_pt);
    const defaultResponsiveMode = options && options.default_responsive_mode === "manual" ? "manual" : "auto";
    const rootWidthPt = Number.isFinite(configuredWidth) && configuredWidth > 0
      ? configuredWidth
      : (typeof doc.root.frame?.w === "number" && doc.root.frame.w > 0 ? doc.root.frame.w : paperDimensions(doc).w_pt || 720);
    function visit(parent, parentWidthPt, structural) {
      for (const child of Array.isArray(parent.children) ? parent.children : []) {
        const frame = isObject(child.frame) ? child.frame : null;
        const isStructural = parent === doc.root;
        // frame.layout controls the CHILDREN of this node. Whether this node
        // participates in flow is owned by its parent plus its anchor.
        const parentFlows = parent && parent.frame && parent.frame.layout === "flow";
        const inFlow = !frame || child.anchor === "inline" || (parentFlows && child.anchor !== "page");
        if (structural && frame && !inFlow) {
          frame.responsive = normalizeResponsiveResize(isObject(frame.responsive) ? frame.responsive : { mode: defaultResponsiveMode });
          frame.position = isObject(frame.position) ? frame.position : {};
          if (!isObject(frame.position.x)) {
            const widthPt = typeof frame.w === "number" ? frame.w : 0;
            frame.position.x = horizontalPositionFromLeft(
              (Number(frame.x) || 0) * PT_TO_PX,
              widthPt * PT_TO_PX,
              parentWidthPt * PT_TO_PX,
              { unit: "percent", anchor: "center", value: 0 }
            );
          } else {
            frame.position.x = normalizeHorizontalPosition(frame.position.x);
          }
        }
        const childWidthPt = frame && typeof frame.w === "number" && frame.w > 0 ? frame.w : parentWidthPt;
        visit(child, childWidthPt, structural || isStructural);
      }
    }
    visit(doc.root, rootWidthPt, false);
    return doc;
  }

  // ---------------------------------------------------------------------------
  // Factories
  // ---------------------------------------------------------------------------

  const DEFAULT_FRAME = {
    x: 0,
    y: 0,
    w: 120,
    h: 40,
    rotation: 0,
    z: 0,
    layout: "absolute",
    constraints: { h: "left", v: "top" }
  };

  const NODE_DEFAULTS = {
    frame: () => ({
      props: {
        background: null,
        clip: false,
        flow: { direction: "column", gap: 8, padding: [0, 0, 0, 0], align: "stretch", wrap: false },
        overflow: "visible"
      }
    }),
    text: () => ({
      props: {
        blocks: [
          {
            id: generateId("blk"),
            type: "paragraph",
            align: "left",
            runs: [{ text: "" }]
          }
        ],
        valign: "top",
        auto_fit: false,
        line_height: 1.4,
        letter_spacing: 0
      }
    }),
    image: () => ({
      props: {
        media: null, // { media_id, variant, markup_layer_id? } or { url } for external/dev
        fit: "cover",
        focal: { x: 0.5, y: 0.5 },
        crop: null,
        alt: ""
      }
    }),
    shape: () => ({
      props: {
        shape: "rect", // rect | ellipse | line | polygon | path
        points: null, // polygon/line: [{x,y}...] normalized 0..1 within frame
        d: null, // path: SVG path data in a 0..1 unit space
        corner_radius: 0
      }
    }),
    widget: () => ({
      props: {
        widget: null, // "doc.line_items@1"
        config: {}
      }
    }),
    markup_overlay: () => ({
      props: {
        media_id: null,
        layer_id: null,
        revision: null
      }
    }),
    table: () => ({
      props: {
        columns: [], // [{id, width_pt|width_frac, align}]
        rows: [], // [{id, cells:[{blocks:[...] }]}]
        header: true,
        row_stripe: false
      }
    }),
    component_ref: () => ({
      props: {
        component: null, // component def name (doc.components / template / org library)
        variant: null,
        input: {}, // { paramName: value | "{{expr}}" }
        detached: false // true = instance was forked; children carry the fork
      }
    }),
    repeater: () => ({
      props: {
        source: null, // list expression: "{{params.scope_items}}" or named source sugar
        component: null,
        variant: null,
        as: "row",
        index_as: "index",
        layout: { direction: "column", columns: 1, gap_pt: 6 },
        break_rules: { repeat_header: false, min_rows_per_segment: 1, keep_with_next: [] },
        empty_text: ""
      }
    }),
    page_break: () => ({
      props: {} // flow-anchored explicit page/column break
    })
  };

  function createNode(type, overrides) {
    if (!NODE_TYPES.includes(type)) throw new Error("Unknown DocModel node type: " + type);
    const defaults = NODE_DEFAULTS[type]();
    const node = {
      id: generateId("nd"),
      type,
      name: "",
      frame: deepClone(DEFAULT_FRAME),
      style: {},
      locks: {},
      bind: null,
      visible: true,
      props: defaults.props,
      children: type === "frame" ? [] : undefined
    };
    if (type !== "frame") delete node.children;
    return overrides ? deepMerge(node, overrides) : node;
  }

  /**
   * What a table's total cell shows (`cell.total: "sum"`): the numbers above it in its column, added up, written as they
   * are (their currency sign, unit and decimals). Worked out whenever the table is drawn, so it is right after any
   * change to a number; nothing typed in the cell is kept. A cell that holds no number counts as nothing.
   */
  function tableColumnTotal(props, rowIndex, cellIndex) {
    const rows = (props && Array.isArray(props.rows) && props.rows) || [];
    const textOf = (cell) => (cell && Array.isArray(cell.blocks) ? cell.blocks.map((block) => ((block && block.runs) || []).map((run) => (run && run.text) || "").join("")).join(" ") : String(cell && typeof cell === "object" ? (cell.text === undefined || cell.text === null ? "" : cell.text) : cell === undefined || cell === null ? "" : cell)).trim();
    let sum = 0, decimals = 0, prefix = "", suffix = "", grouped = false;
    for (let index = props.header !== false ? 1 : 0; index < rowIndex; index += 1) {
      const cell = ((rows[index] && rows[index].cells) || [])[cellIndex];
      if (cell && cell.total) continue;
      const match = /^(\()?\s*([^\d.,()-]*)(-)?\s*([^\d.,()-]*)((?:\d[\d,]*)?(?:\.\d+)?)\s*([^\d)]*)\)?$/.exec(textOf(cell));
      if (!match || !/\d/.test(match[5])) continue;
      const sign = (match[2] + match[4]).trim(), unit = match[6].trim();
      // "$450", "CAD 450" and "12 sq" are amounts; "Oct 2" and "Phase 3" are words with a number in them.
      if (sign && !/^(?:[A-Z]{1,3}|kr\.?|Rs\.?|Fr\.?|z\u0142)?\s?\p{Sc}?$/u.test(sign)) continue;
      const value = Number(match[5].replace(/,/g, "")) || 0;
      sum += match[1] || match[3] ? -value : value;
      decimals = Math.max(decimals, (match[5].split(".")[1] || "").length);
      grouped = grouped || match[5].includes(",");
      if (sign && !prefix) prefix = sign;
      if (unit && !suffix) suffix = unit;
    }
    const written = Math.abs(sum).toFixed(Math.min(decimals, 4));
    const whole = written.split(".");
    if (prefix || grouped || Math.abs(sum) >= 10000) whole[0] = whole[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (sum < 0 ? "-" : "") + (prefix && /[A-Za-z]$/.test(prefix) ? prefix + " " : prefix) + whole.join(".") + (suffix ? (/^[%°]/.test(suffix) ? "" : " ") + suffix : "");
  }

  function createPage(role, overrides) {
    const page = {
      id: generateId("pg"),
      role: PAGE_ROLES.includes(role) ? role : "body",
      name: "",
      master_ref: null,
      repeat: null,
      children: []
    };
    return overrides ? deepMerge(page, overrides) : page;
  }

  function createDocument(options) {
    const opts = options || {};
    const kind = DOCUMENT_KINDS.includes(opts.kind) ? opts.kind : "document";
    const doc = {
      schema_version: SCHEMA_VERSION,
      kind,
      settings: {
        paper: { size: opts.paper || "letter", orientation: opts.orientation || "portrait" },
        locale: opts.locale || "en-US",
        base_font_pt: opts.base_font_pt || 11
      },
      theme_ref: opts.theme_ref || null,
      params: opts.params || {},
      computed: opts.computed || {},
      outputs: opts.outputs || {},
      // v2 additions (all optional; absent on older documents):
      styles: opts.styles || {}, // named block styles: { body: {font...,spacing...}, h1: {...} } — resolved doc → template → theme.type_styles
      components: opts.components || {}, // { name: { params:{}, root:Node, variants:{...} } }
      chains: opts.chains || {}, // { body: { auto_pages, page_defaults:{role,margins_pt,columns,column_gap_pt}, keep_rules } }
      assets: [],
      edit_policy: opts.edit_policy || { base_profile: "document", max_profile: "designer", features: {}, unlock: { allowed: true } },
      metadata: opts.metadata || {}
    };
    if (kind === "view") {
      doc.root = createNode("frame", { name: "Root", frame: { layout: "flow", x: 0, y: 0, w: 800, h: 0 } });
    } else {
      doc.pages = [createPage(opts.first_page_role || "body")];
    }
    return doc;
  }

  /**
   * A ready-to-type Letter document. This is intentionally separate from
   * createDocument(): template builders use the low-level factory when they
   * need a genuinely empty canvas, while "Blank" in the product should feel
   * like opening a new word-processing document.
   */
  function createBlankDocument(options) {
    const opts = options || {};
    const margins = { top: 72, right: 72, bottom: 72, left: 72, ...(opts.margins_pt || {}) };
    const doc = createDocument({
      ...opts,
      kind: "document",
      paper: opts.paper || "letter",
      first_page_role: opts.first_page_role || "body",
      styles: opts.styles || {
        "Normal text": { font: { size_pt: 11, weight: 400 }, line_height: 1.4 },
        Title: { font: { size_pt: 26, weight: 400 }, line_height: 1.2, space_after_pt: 10 },
        Subtitle: { font: { size_pt: 15, weight: 400, color: "#5f6368" }, line_height: 1.3, space_after_pt: 8 },
        "Heading 1": { font: { size_pt: 20, weight: 600 }, line_height: 1.25, space_before_pt: 12, space_after_pt: 6 },
        "Heading 2": { font: { size_pt: 16, weight: 600 }, line_height: 1.3, space_before_pt: 10, space_after_pt: 5 },
        "Heading 3": { font: { size_pt: 14, weight: 600 }, line_height: 1.35, space_before_pt: 8, space_after_pt: 4 }
      }
    });
    doc.chains = {
      header: { auto_pages: false, page_defaults: { role: "body", margins_pt: margins, columns: 1, column_gap_pt: 24 }, keep_rules: {} },
      body: { auto_pages: true, page_defaults: { role: "body", margins_pt: margins, columns: 1, column_gap_pt: 24 }, keep_rules: { widow_lines: 2, orphan_lines: 2 } },
      footer: { auto_pages: false, page_defaults: { role: "body", margins_pt: margins, columns: 1, column_gap_pt: 24 }, keep_rules: {} }
    };
    const text = function (name) {
      return createNode("text", {
        name,
        anchor: "flow",
        frame: { x: 0, y: 0, w: 0, h: "auto", z: 0, layout: "flow" },
        props: { blocks: [{ id: generateId("blk"), type: "paragraph", style_ref: "Normal text", runs: [{ text: "" }] }], valign: "top", auto_fit: false, line_height: 1.4, letter_spacing: 0 }
      });
    };
    const frame = function (name, chainId, pageRegion, box) {
      return createNode("frame", {
        name,
        frame: { ...box, rotation: 0, z: 0, layout: "flow", constraints: { h: "stretch", v: "top" } },
        props: { chain: { id: chainId, index: 0 }, page_region: pageRegion, flow: { direction: "column", gap: 0, padding: [0, 0, 0, 0], align: "stretch", wrap: false }, overflow: "hidden" },
        children: [text(name + " text")]
      });
    };
    doc.pages[0].name = "Page 1";
    doc.pages[0].children = [
      frame("Header", "header", "header", { x: margins.left, y: 24, w: 612 - margins.left - margins.right, h: 30 }),
      frame("Body", "body", "body", { x: margins.left, y: margins.top, w: 612 - margins.left - margins.right, h: 792 - margins.top - margins.bottom }),
      frame("Footer", "footer", "footer", { x: margins.left, y: 738, w: 612 - margins.left - margins.right, h: 30 })
    ];
    doc.metadata = { ...doc.metadata, blank_word_document: true };
    return doc;
  }

  function paperDimensions(doc) {
    const paper = (doc && doc.settings && doc.settings.paper) || {};
    let dims = PAPER_SIZES.letter;
    // "fill": fluid view surface (websites) — width follows the container.
    // The nominal w_pt only anchors zoom/thumbnail math; renderers treat the
    // fill flag as "width: 100%".
    if (paper.size === "fill") return { w_pt: 720, h_pt: PAPER_SIZES.letter.h_pt, fill: true };
    if (typeof paper.size === "string" && PAPER_SIZES[paper.size]) dims = PAPER_SIZES[paper.size];
    // Width-only object sizes are valid for view docs (h grows with content).
    else if (isObject(paper.size) && paper.size.w_pt) dims = { w_pt: paper.size.w_pt, h_pt: paper.size.h_pt || 0 };
    if (paper.orientation === "landscape") return { w_pt: dims.h_pt, h_pt: dims.w_pt };
    return { w_pt: dims.w_pt, h_pt: dims.h_pt };
  }

  // ---------------------------------------------------------------------------
  // Tree operations
  // ---------------------------------------------------------------------------

  function documentRoots(doc) {
    if (!doc) return [];
    if (doc.kind === "view") return doc.root ? [doc.root] : [];
    return Array.isArray(doc.pages) ? doc.pages : [];
  }

  /**
   * Visit every node. fn(node, context) where context =
   * { parent, page, index, depth, path }. Return false from fn to skip children.
   */
  function walkNodes(doc, fn) {
    const visit = (node, parent, page, index, depth, path) => {
      const result = fn(node, { parent, page, index, depth, path });
      if (result === false) return;
      const children = node.children;
      if (Array.isArray(children)) {
        for (let i = 0; i < children.length; i += 1) {
          visit(children[i], node, page, i, depth + 1, path.concat(["children", i]));
        }
      }
    };
    if (doc.kind === "view") {
      if (doc.root) visit(doc.root, null, null, 0, 0, ["root"]);
      return;
    }
    const pages = doc.pages || [];
    for (let p = 0; p < pages.length; p += 1) {
      const page = pages[p];
      const children = page.children || [];
      for (let i = 0; i < children.length; i += 1) {
        visit(children[i], null, page, i, 1, ["pages", p, "children", i]);
      }
    }
  }

  function findNode(doc, nodeId) {
    let found = null;
    walkNodes(doc, (node, ctx) => {
      if (node.id === nodeId) {
        found = { node, parent: ctx.parent, page: ctx.page, index: ctx.index, path: ctx.path };
        return false;
      }
      return undefined;
    });
    return found;
  }

  // ---------------------------------------------------------------------------
  // Assemblies: a functional widget made of ordinary nodes ("parts")
  // ---------------------------------------------------------------------------
  // doc.assemblies[id] = { type, name?, config?, required: [rule] } declares the
  // widget; any node anywhere in the document joins it with
  //   node.props.part = { assembly: id, role, key? }
  // Parts can be moved, resized, restyled, regrouped or pulled out of their
  // group. What they cannot be is deleted one by one: a required part goes only
  // when the whole assembly goes. A rule is a role name (at least one such
  // part), or { role, min } or { role, per } — "per" means every key that has a
  // `per` part needs this role too (every option needs its price).

  function nodePart(node) {
    const part = node && node.props && node.props.part;
    if (!isObject(part) || !part.assembly || !part.role) return null;
    return { assembly: String(part.assembly), role: String(part.role), key: part.key === undefined || part.key === null ? "" : String(part.key) };
  }

  /** Every part of one assembly (or of all, when id is omitted), skipping the subtrees of `withoutIds`. */
  function assemblyParts(doc, assemblyId, withoutIds) {
    const skip = new Set(withoutIds || []);
    const parts = [];
    walkNodes(doc || {}, (node, ctx) => {
      if (skip.has(node.id)) return false;
      const part = nodePart(node);
      if (part && (!assemblyId || part.assembly === assemblyId)) parts.push({ node, page: ctx.page, assembly: part.assembly, role: part.role, key: part.key });
      return undefined;
    });
    return parts;
  }

  /** What an assembly is missing given the parts it has: [{ role, key }]. */
  function assemblyMissingParts(entry, parts) {
    const missing = [];
    const has = (role, key) => parts.some((part) => part.role === role && (key === undefined || part.key === key));
    for (const raw of Array.isArray(entry && entry.required) ? entry.required : []) {
      const rule = typeof raw === "string" ? { role: raw } : (isObject(raw) ? raw : {});
      if (!rule.role) continue;
      if (rule.per) {
        const keys = Array.from(new Set(parts.filter((part) => part.role === rule.per).map((part) => part.key)));
        for (const key of keys) if (!has(rule.role, key)) missing.push({ role: rule.role, key });
      } else if (parts.filter((part) => part.role === rule.role).length < Math.max(1, Number(rule.min) || 1)) {
        missing.push({ role: rule.role, key: "" });
      }
    }
    return missing;
  }

  /**
   * Would removing these nodes (and what is under them) break an assembly?
   * Returns null when it is fine — including when the removal takes every part
   * of the assembly, which is how an assembly is deleted — else
   * { assembly, name, missing }.
   */
  function partRemovalBlock(doc, nodeIds) {
    const assemblies = isObject(doc && doc.assemblies) ? doc.assemblies : {};
    if (!Object.keys(assemblies).length) return null;
    const remaining = assemblyParts(doc, null, nodeIds);
    const before = assemblyParts(doc, null, []);
    const touched = new Set(before.filter((part) => !remaining.some((left) => left.node === part.node)).map((part) => part.assembly));
    for (const id of touched) {
      const entry = assemblies[id];
      if (!isObject(entry)) continue;
      const left = remaining.filter((part) => part.assembly === id);
      if (!left.length) continue;
      const missing = assemblyMissingParts(entry, left);
      if (missing.length) return { assembly: id, name: String(entry.name || entry.type || "widget"), missing };
    }
    return null;
  }

  /** Drop the declarations of assemblies that no longer have any part. */
  function pruneAssemblies(doc) {
    if (!isObject(doc && doc.assemblies)) return doc;
    const used = new Set(assemblyParts(doc, null, []).map((part) => part.assembly));
    for (const id of Object.keys(doc.assemblies)) if (!used.has(id)) delete doc.assemblies[id];
    return doc;
  }

  function findPage(doc, pageId) {
    const pages = doc.pages || [];
    for (let i = 0; i < pages.length; i += 1) {
      if (pages[i].id === pageId) return { page: pages[i], index: i };
    }
    return null;
  }

  /** Kept whole on its page; pictures, shapes and words may run off it on purpose. */
  function keptWhole(node) {
    return !!node && /^(widget|table|repeater|component_ref)$/.test(node.type);
  }

  /**
   * A frame measured from a page, where it can be seen and reached on it: whole when `whole` and it fits, else at least
   * a hand's width of it. Sizes that are not sizes are replaced. An "auto" height counts as a line of text.
   */
  function keepFrameOnPage(frame, paper, whole, endless) {
    const out = Object.assign({}, frame);
    const size = (value, fallback, most) => (typeof value !== "number" ? value : !Number.isFinite(value) || value < 0 ? fallback : Math.min(value, most * 4));
    out.w = size(out.w, 120, paper.w_pt);
    out.h = size(out.h, 80, paper.h_pt);
    if (out.w === undefined) delete out.w;
    if (out.h === undefined) delete out.h;
    out.x = Number.isFinite(out.x) ? out.x : 0;
    out.y = Number.isFinite(out.y) ? out.y : 0;
    const box = frameBounds({ x: out.x, y: out.y, w: typeof out.w === "number" ? out.w : 120, h: typeof out.h === "number" ? out.h : 24, rotation: Number.isFinite(out.rotation) ? out.rotation : 0 });
    const shift = (at, length, room, open) => {
      const part = Math.min(length, 36);
      const least = whole ? Math.min(0, room - length) : part - length;
      const most = open ? Infinity : whole ? Math.max(0, room - length) : room - part;
      return Math.min(Math.max(at, least), most) - at;
    };
    const dx = shift(box.x, box.w, paper.w_pt, false);
    const dy = shift(box.y, box.h, paper.h_pt, endless);
    if (Math.abs(dx) > 0.05) out.x = Math.round((out.x + dx) * 100) / 100;
    if (Math.abs(dy) > 0.05) out.y = Math.round((out.y + dy) * 100) / 100;
    return out;
  }

  /**
   * Where a node that stands on a page by its own numbers belongs, or null when they are fine or the text places it.
   * With `lost`, only for one nobody could see or reach: outside its page altogether.
   */
  function settledFrame(doc, nodeId, lost) {
    if (!doc || doc.kind === "view") return null;
    const found = findNode(doc, nodeId);
    if (!found || !found.page || !isObject(found.node.frame)) return null;
    const node = found.node;
    const inFlow = (parent) => !!parent && ((parent.frame && parent.frame.layout === "flow") || !!(parent.props && parent.props.chain));
    if (node.anchor === "inline" || isObject(node.anchor) || (node.anchor !== "page" && inFlow(found.parent))) return null;
    // Only what stands on the page itself or in one of its regions: what is inside a group goes with the group.
    if (found.parent && node.anchor !== "page" && !(found.parent.props && found.parent.props.page_region)) return null;
    let x = 0;
    let y = 0;
    for (let parent = found.parent; parent; parent = (findNode(doc, parent.id) || {}).parent) {
      const at = parent.frame || {};
      if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) return null;
      x += at.x;
      y += at.y;
    }
    const paper = pagePaper(doc, found.page);
    const frame = Object.assign({}, node.frame, { x: (Number.isFinite(node.frame.x) ? node.frame.x : NaN) + x, y: (Number.isFinite(node.frame.y) ? node.frame.y : NaN) + y });
    // On a page the text makes, the height it stands at is worked out when it is drawn.
    const endless = !!(doc.settings && doc.settings.pageless) || !!(node.props && node.props.near);
    if (lost && Number.isFinite(frame.x) && Number.isFinite(frame.y)) {
      const box = frameBounds({ x: frame.x, y: frame.y, w: typeof frame.w === "number" ? frame.w : 1, h: typeof frame.h === "number" ? frame.h : 1, rotation: frame.rotation });
      if (box.x < paper.w_pt && box.x + box.w > 0 && (endless || box.y < paper.h_pt) && box.y + box.h > 0) return null;
    }
    const kept = keepFrameOnPage(frame, paper, lost || keptWhole(node), endless);
    kept.x = Math.round((kept.x - x) * 100) / 100;
    kept.y = Math.round((kept.y - y) * 100) / 100;
    for (const key of ["x", "y", "w", "h"]) if (kept[key] !== node.frame[key] && !(typeof kept[key] === "number" && Math.abs(kept[key] - node.frame[key]) < 0.02)) return kept;
    return null;
  }

  /** Brings back what stands outside every page, in place; the ids of what moved. */
  function settleLostNodes(doc) {
    const moved = [];
    if (!doc || !Array.isArray(doc.pages)) return moved;
    const ids = [];
    walkNodes(doc, (node) => { ids.push(node.id); });
    for (const id of ids) {
      const frame = settledFrame(doc, id, true);
      if (frame) { findNode(doc, id).node.frame = frame; moved.push(id); }
    }
    return moved;
  }

  function nodeContainer(doc, parentId, pageId) {
    if (parentId) {
      const parent = findNode(doc, parentId);
      if (!parent || parent.node.type !== "frame") return null;
      if (!Array.isArray(parent.node.children)) parent.node.children = [];
      return parent.node.children;
    }
    if (doc.kind === "view") {
      if (!doc.root) return null;
      if (!Array.isArray(doc.root.children)) doc.root.children = [];
      return doc.root.children;
    }
    const page = pageId ? findPage(doc, pageId) : null;
    if (!page) return null;
    if (!Array.isArray(page.page.children)) page.page.children = [];
    return page.page.children;
  }

  function insertNode(doc, node, target) {
    const t = target || {};
    const container = nodeContainer(doc, t.parent_id || null, t.page_id || null);
    if (!container) return false;
    const index = typeof t.index === "number" ? Math.max(0, Math.min(t.index, container.length)) : container.length;
    container.splice(index, 0, node);
    return true;
  }

  function removeNode(doc, nodeId) {
    let removed = null;
    const removeFrom = (list) => {
      for (let i = 0; i < list.length; i += 1) {
        if (list[i].id === nodeId) {
          removed = list.splice(i, 1)[0];
          return true;
        }
        if (Array.isArray(list[i].children) && removeFrom(list[i].children)) return true;
      }
      return false;
    };
    if (doc.kind === "view") {
      if (doc.root && Array.isArray(doc.root.children)) removeFrom(doc.root.children);
    } else {
      for (const page of doc.pages || []) {
        if (Array.isArray(page.children) && removeFrom(page.children)) break;
      }
    }
    return removed;
  }

  function collectIds(doc) {
    const ids = [];
    if (Array.isArray(doc.pages)) for (const page of doc.pages) ids.push(page.id);
    walkNodes(doc, (node) => {
      ids.push(node.id);
    });
    return ids;
  }

  /**
   * Reassign every node id in a fragment (used by paste/duplicate). What the copied elements say about each other (what
   * a tap shows, which part a tab opens) says it about the copies, and a set of which one shows is a set of its own.
   */
  function reassignIds(fragment) {
    const clone = deepClone(fragment), list = Array.isArray(clone) ? clone : [clone], ids = new Map(), groups = new Map();
    const each = (nodes, fn) => { for (const node of nodes) { fn(node); if (Array.isArray(node.children)) each(node.children, fn); } };
    each(list, (node) => {
      const id = generateId("nd"), group = node.props && typeof node.props.group === "string" ? node.props.group : "";
      if (node.id) ids.set(node.id, id);
      if (group) groups.set(group, (groups.get(group) || 0) + 1);
      node.id = id;
    });
    const named = (value) => {
      if (typeof value === "string") return ids.get(value) || value;
      if (Array.isArray(value)) return value.map(named);
      if (isObject(value)) for (const key of Object.keys(value)) value[key] = named(value[key]);
      return value;
    };
    const fresh = new Map();
    each(list, (node) => {
      if (!isObject(node.props)) return;
      if (node.props.action) node.props.action = named(node.props.action);
      if (isObject(node.props.config)) node.props.config = named(node.props.config);
      const group = node.props.group;
      if (groups.get(group) > 1) { if (!fresh.has(group)) fresh.set(group, generateId("grp")); node.props.group = fresh.get(group); }
    });
    return clone;
  }

  // ---------------------------------------------------------------------------
  // Override patches
  //
  // Instance edits are stored as an ordered op list against the template
  // version, so templates stay authoritative and instances survive template
  // updates. Ops address nodes by id, never by array index.
  // ---------------------------------------------------------------------------

  const OVERRIDE_OPS = ["doc.set", "node.set", "node.insert", "node.remove", "node.move", "page.insert", "page.remove", "page.move", "page.set"];

  function applyOverride(doc, op) {
    switch (op.op) {
      case "doc.set":
        setPath(doc, op.prop, deepClone(op.value));
        return true;
      case "node.set": {
        const found = findNode(doc, op.node_id);
        if (!found) return false;
        setPath(found.node, op.prop, deepClone(op.value));
        return true;
      }
      case "node.insert":
        return insertNode(doc, deepClone(op.node), { parent_id: op.parent_id, page_id: op.page_id, index: op.index });
      case "node.remove":
        return removeNode(doc, op.node_id) !== null;
      case "node.move": {
        const removed = removeNode(doc, op.node_id);
        if (!removed) return false;
        if (op.frame) removed.frame = deepMerge(removed.frame, op.frame);
        return insertNode(doc, removed, { parent_id: op.parent_id, page_id: op.page_id, index: op.index });
      }
      case "page.insert": {
        if (doc.kind !== "document") return false;
        const index = typeof op.index === "number" ? Math.max(0, Math.min(op.index, doc.pages.length)) : doc.pages.length;
        doc.pages.splice(index, 0, deepClone(op.page));
        return true;
      }
      case "page.remove": {
        const found = findPage(doc, op.page_id);
        if (!found) return false;
        doc.pages.splice(found.index, 1);
        return true;
      }
      case "page.move": {
        const found = findPage(doc, op.page_id);
        if (!found) return false;
        const [page] = doc.pages.splice(found.index, 1);
        const index = Math.max(0, Math.min(op.index, doc.pages.length));
        doc.pages.splice(index, 0, page);
        return true;
      }
      case "page.set": {
        const found = findPage(doc, op.page_id);
        if (!found) return false;
        setPath(found.page, op.prop, deepClone(op.value));
        return true;
      }
      default:
        return false;
    }
  }

  /**
   * Apply instance overrides to a template definition. Returns
   * { document, applied, skipped } — skipped ops (e.g. the template removed a
   * node an override touched) are reported, never fatal.
   */
  function applyOverrides(definition, ops) {
    const doc = deepClone(definition);
    const skipped = [];
    let applied = 0;
    for (const op of ops || []) {
      if (applyOverride(doc, op)) applied += 1;
      else skipped.push(op);
    }
    return { document: doc, applied, skipped };
  }

  /**
   * Override items have ids, so two people's edits to different items of one
   * document merge item by item (docs/architecture/offline.md, "Documents").
   * A set names what it sets, so two sets of one thing are one item:
   * "doc:<prop>", "node:<node id>:<prop>", "page:<page id>:<prop>". Any other
   * op (insert, remove, move) is its own item, named by its content. The id is
   * derived, so an override saved before ids existed gets the same id on every
   * device; an id an op already has is kept.
   */
  function overrideItemId(op) {
    if (!isObject(op)) return "";
    if (op.op === "doc.set") return "doc:" + String(op.prop || "");
    if (op.op === "node.set") return "node:" + String(op.node_id || "") + ":" + String(op.prop || "");
    if (op.op === "page.set") return "page:" + String(op.page_id || "") + ":" + String(op.prop || "");
    const rest = Object.assign({}, op);
    delete rest.id;
    return "op:" + fingerprint(rest);
  }

  /** The override list with an id on every item (new objects; the list is not changed). */
  function withOverrideIds(ops) {
    const seen = new Map();
    return (Array.isArray(ops) ? ops : []).filter(isObject).map((op) => {
      let id = typeof op.id === "string" && op.id ? op.id : overrideItemId(op);
      const count = (seen.get(id) || 0) + 1;
      seen.set(id, count);
      // The same thing named twice in one list (an uncollapsed log): later ones are told apart.
      if (count > 1) { id = id + "~" + count; seen.set(id, 1); }
      return op.id === id ? op : Object.assign({}, op, { id });
    });
  }

  /** null, undefined and a missing key say the same thing in a document. */
  function sameValue(a, b) {
    if (a === b) return true;
    if (a === null || a === undefined || b === null || b === undefined) return (a === null || a === undefined) && (b === null || b === undefined);
    if (typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) return a.length === b.length && a.every((entry, at) => sameValue(entry, b[at]));
    return Array.from(new Set(Object.keys(a).concat(Object.keys(b)))).every((key) => sameValue(a[key], b[key]));
  }

  /**
   * The override ops that turn one version of a document into another: what a person changed on this document, whatever
   * way they did it (typing, dragging, undo), so nothing that was put back is saved. Sets are per setting ("style.fill",
   * "props.blocks"), so two people's edits to different things merge (overrideItemId). options.skip: document settings
   * that are saved elsewhere. applyOverrides(before, diffDocument(before, after)).document equals after.
   */
  function diffDocument(before, after, options) {
    const skip = new Set(["id", "pages", "root", "computed_values"].concat((options && options.skip) || []));
    const work = deepClone(before);
    const ops = [];
    const put = (op) => { ops.push(deepClone(op)); applyOverride(work, op); };
    /** One set per setting, two deep, except where a key is itself a path ("props.media" in a binding). */
    const sets = (from, to, leave, set) => {
      for (const key of new Set(Object.keys(from || {}).concat(Object.keys(to || {})))) {
        if (leave.has(key) || sameValue(from[key], to[key])) continue;
        const a = from[key], b = to[key], inside = isObject(a) && isObject(b) ? Array.from(new Set(Object.keys(a).concat(Object.keys(b)))) : null;
        if (inside && inside.every((part) => /^[A-Za-z_][\w-]*$/.test(part))) {
          for (const part of inside) if (!sameValue(a[part], b[part])) set(key + "." + part, b[part] === undefined ? null : b[part]);
        } else set(key, b === undefined ? null : b);
      }
    };
    const locate = () => {
      const found = new Map();
      const visit = (nodes, parentId, pageId) => (nodes || []).forEach((node, index) => { found.set(node.id, { node, parentId, pageId, index }); visit(node.children, node.id, pageId); });
      if (work.root) visit([work.root], "", "");
      for (const page of work.pages || []) visit(page.children, "", page.id);
      return found;
    };
    sets(work, after, skip, (prop, value) => put({ op: "doc.set", prop, value }));

    const kept = new Set();
    walkNodes(after, (node) => { kept.add(node.id); });
    let at = locate();
    /** A new part without the parts of it that were there already: those are moved into it. */
    const fresh = (node) => { const copy = deepClone(node); if (copy.children) copy.children = node.children.filter((child) => !at.has(child.id)).map(fresh); return copy; };
    const place = (nodes, parentId, pageId) => (nodes || []).forEach((node, index) => {
      const where = Object.assign(parentId ? { parent_id: parentId } : { page_id: pageId }, { index });
      const known = at.get(node.id);
      if (!known) { put(Object.assign({ op: "node.insert", node: fresh(node) }, where)); at = locate(); }
      else {
        if (known.parentId !== parentId || known.pageId !== pageId || known.index !== index) { put(Object.assign({ op: "node.move", node_id: node.id }, where)); at = locate(); }
        const now = at.get(node.id);
        if (now) sets(now.node, node, new Set(["id", "children"]), (prop, value) => put({ op: "node.set", node_id: node.id, prop, value }));
      }
      place(node.children, node.id, pageId);
    });
    /** What is gone, once nothing that stays is inside it. */
    const clear = () => {
      const holds = (node) => (node.children || []).some((child) => kept.has(child.id) || holds(child));
      const gone = [];
      const visit = (nodes) => (nodes || []).forEach((node) => { if (!kept.has(node.id) && !holds(node)) gone.push(node.id); else visit(node.children); });
      if (work.root) visit(work.root.children);
      for (const page of work.pages || []) visit(page.children);
      for (const id of gone) put({ op: "node.remove", node_id: id });
      if (gone.length) at = locate();
    };
    clear();
    if (Array.isArray(after.pages)) {
      const stays = new Set(after.pages.map((page) => page.id));
      const leaving = (work.pages || []).filter((page) => !stays.has(page.id));
      // A page leaves last when something on it moved to a page that stays.
      const early = leaving.filter((page) => { let used = false; walkNodes({ kind: "document", pages: [page] }, (node) => { if (kept.has(node.id)) used = true; }); return !used; });
      for (const page of early) put({ op: "page.remove", page_id: page.id });
      after.pages.forEach((page, index) => {
        const now = work.pages.findIndex((entry) => entry.id === page.id);
        if (now === -1) put({ op: "page.insert", page: Object.assign({}, page, { children: [] }), index });
        else {
          if (now !== index) put({ op: "page.move", page_id: page.id, index });
          sets(work.pages.find((entry) => entry.id === page.id), page, new Set(["id", "children"]), (prop, value) => put({ op: "page.set", page_id: page.id, prop, value }));
        }
      });
      at = locate();
      for (const page of after.pages) place(page.children, "", page.id);
      for (const page of leaving) if (early.indexOf(page) === -1) put({ op: "page.remove", page_id: page.id });
    } else if (after.root) {
      sets(work.root || {}, after.root, new Set(["id", "children"]), (prop, value) => put({ op: "node.set", node_id: after.root.id, prop, value }));
      place(after.root.children, after.root.id, "");
    }
    clear();
    // Something no op says (two parts under one id): the pages as they are.
    const whole = after.pages ? "pages" : "root";
    if (!sameValue(work[whole], after[whole])) return ops.filter((op) => op.op === "doc.set").concat([{ op: "doc.set", prop: whole, value: deepClone(after[whole]) }]);
    return ops;
  }

  // ---------------------------------------------------------------------------
  // Expression engine
  //
  // Grammar (non-Turing-complete):
  //   pipe       := ternary ("|" formatter)*
  //   ternary    := or ("?" pipe ":" pipe)?
  //   or         := and ("||" and)*
  //   and        := equality ("&&" equality)*
  //   equality   := relational (("=="|"!=") relational)*
  //   relational := additive (("<"|">"|"<="|">=") additive)*
  //   additive   := multiplicative (("+"|"-") multiplicative)*
  //   multiplicative := unary (("*"|"/"|"%") unary)*
  //   unary      := ("!"|"-") unary | postfix
  //   postfix    := primary ("." ident | "[" expr "]" | "[]" | "(" args ")")*
  //   primary    := number | string | true | false | null | ident | "(" pipe ")"
  //
  // Paths resolve against the scope; "[]" maps the remaining path over an
  // array (params.items[].amount_cents -> number[]). Function calls are only
  // allowed on whitelisted bare identifiers.
  // ---------------------------------------------------------------------------

  const MAX_EXPR_LENGTH = 4000;

  function tokenize(input) {
    const tokens = [];
    let i = 0;
    const s = String(input);
    if (s.length > MAX_EXPR_LENGTH) throw new Error("Expression too long");
    while (i < s.length) {
      const ch = s[i];
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
        i += 1;
        continue;
      }
      if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(s[i + 1] || ""))) {
        let j = i;
        while (j < s.length && /[0-9._]/.test(s[j])) j += 1;
        tokens.push({ type: "number", value: parseFloat(s.slice(i, j).replace(/_/g, "")) });
        i = j;
        continue;
      }
      if (ch === '"' || ch === "'") {
        let j = i + 1;
        let out = "";
        while (j < s.length && s[j] !== ch) {
          if (s[j] === "\\" && j + 1 < s.length) {
            out += s[j + 1];
            j += 2;
          } else {
            out += s[j];
            j += 1;
          }
        }
        if (j >= s.length) throw new Error("Unterminated string in expression");
        tokens.push({ type: "string", value: out });
        i = j + 1;
        continue;
      }
      if (/[A-Za-z_$]/.test(ch)) {
        let j = i;
        while (j < s.length && /[A-Za-z0-9_$]/.test(s[j])) j += 1;
        const word = s.slice(i, j);
        if (word === "true") tokens.push({ type: "boolean", value: true });
        else if (word === "false") tokens.push({ type: "boolean", value: false });
        else if (word === "null") tokens.push({ type: "null", value: null });
        else tokens.push({ type: "ident", value: word });
        i = j;
        continue;
      }
      const two = s.slice(i, i + 2);
      if (two === "==" || two === "!=" || two === "<=" || two === ">=" || two === "&&" || two === "||" || two === "[]") {
        tokens.push({ type: "op", value: two });
        i += 2;
        continue;
      }
      if ("+-*/%<>!?:.,()[]|".includes(ch)) {
        tokens.push({ type: "op", value: ch });
        i += 1;
        continue;
      }
      throw new Error("Unexpected character in expression: " + ch);
    }
    tokens.push({ type: "eof", value: null });
    return tokens;
  }

  function parseExpression(input) {
    const tokens = tokenize(input);
    let pos = 0;
    const peek = () => tokens[pos];
    const next = () => tokens[pos++];
    const expectOp = (value) => {
      const token = next();
      if (token.type !== "op" || token.value !== value) throw new Error("Expected '" + value + "' in expression");
    };
    const atOp = (value) => peek().type === "op" && peek().value === value;

    function parsePipe() {
      let node = parseTernary();
      while (atOp("|")) {
        next();
        const name = next();
        if (name.type !== "ident") throw new Error("Formatter name expected after '|'");
        const args = [];
        if (atOp("(")) {
          next();
          if (!atOp(")")) {
            args.push(parsePipe());
            while (atOp(",")) {
              next();
              args.push(parsePipe());
            }
          }
          expectOp(")");
        }
        node = { type: "format", name: name.value, input: node, args };
      }
      return node;
    }

    function parseTernary() {
      const test = parseOr();
      if (atOp("?")) {
        next();
        const consequent = parsePipe();
        expectOp(":");
        const alternate = parsePipe();
        return { type: "ternary", test, consequent, alternate };
      }
      return test;
    }

    function parseBinaryLevel(ops, nextLevel) {
      let left = nextLevel();
      while (peek().type === "op" && ops.includes(peek().value)) {
        const op = next().value;
        const right = nextLevel();
        left = { type: "binary", op, left, right };
      }
      return left;
    }

    const parseOr = () => parseBinaryLevel(["||"], parseAnd);
    const parseAnd = () => parseBinaryLevel(["&&"], parseEquality);
    const parseEquality = () => parseBinaryLevel(["==", "!="], parseRelational);
    const parseRelational = () => parseBinaryLevel(["<", ">", "<=", ">="], parseAdditive);
    const parseAdditive = () => parseBinaryLevel(["+", "-"], parseMultiplicative);
    const parseMultiplicative = () => parseBinaryLevel(["*", "/", "%"], parseUnary);

    function parseUnary() {
      if (atOp("!") || atOp("-")) {
        const op = next().value;
        return { type: "unary", op, operand: parseUnary() };
      }
      return parsePostfix();
    }

    function parsePostfix() {
      let node = parsePrimary();
      for (;;) {
        if (atOp(".")) {
          next();
          const name = next();
          if (name.type !== "ident") throw new Error("Property name expected after '.'");
          if (node.type === "mapchain") node.chain.push({ kind: "member", property: name.value });
          else node = { type: "member", object: node, property: name.value };
        } else if (atOp("[]")) {
          next();
          if (node.type === "mapchain") node.chain.push({ kind: "flatmap" });
          else node = { type: "mapchain", object: node, chain: [] };
        } else if (atOp("[")) {
          next();
          const index = parsePipe();
          expectOp("]");
          if (node.type === "mapchain") node.chain.push({ kind: "index", index });
          else node = { type: "index", object: node, index };
        } else if (atOp("(")) {
          if (node.type !== "path_root") throw new Error("Only whitelisted functions can be called");
          next();
          const args = [];
          if (!atOp(")")) {
            args.push(parsePipe());
            while (atOp(",")) {
              next();
              args.push(parsePipe());
            }
          }
          expectOp(")");
          node = { type: "call", name: node.name, args };
        } else {
          break;
        }
      }
      return node;
    }

    function parsePrimary() {
      const token = next();
      if (token.type === "number" || token.type === "string" || token.type === "boolean" || token.type === "null") {
        return { type: "literal", value: token.value };
      }
      if (token.type === "ident") return { type: "path_root", name: token.value };
      if (token.type === "op" && token.value === "(") {
        const inner = parsePipe();
        expectOp(")");
        return inner;
      }
      throw new Error("Unexpected token in expression");
    }

    const ast = parsePipe();
    if (peek().type !== "eof") throw new Error("Unexpected trailing content in expression");
    return ast;
  }

  const EXPR_FUNCTIONS = {
    sum: (values) => (Array.isArray(values) ? values.reduce((acc, v) => acc + (Number(v) || 0), 0) : Number(values) || 0),
    count: (values) => (Array.isArray(values) ? values.length : values === null || values === undefined ? 0 : 1),
    min: (...args) => Math.min(...flattenNumbers(args)),
    max: (...args) => Math.max(...flattenNumbers(args)),
    round: (value, dp) => {
      const f = Math.pow(10, dp || 0);
      return Math.round((Number(value) || 0) * f) / f;
    },
    floor: (value) => Math.floor(Number(value) || 0),
    ceil: (value) => Math.ceil(Number(value) || 0),
    abs: (value) => Math.abs(Number(value) || 0),
    coalesce: (...args) => args.find((v) => v !== null && v !== undefined && v !== ""),
    concat: (...args) => args.map((v) => (v === null || v === undefined ? "" : String(v))).join(""),
    join: (values, sep) => (Array.isArray(values) ? values.filter((v) => v !== null && v !== undefined && v !== "").join(sep === undefined ? ", " : sep) : ""),
    length: (value) => (value === null || value === undefined ? 0 : Array.isArray(value) || typeof value === "string" ? value.length : Object.keys(value).length),
    contains: (haystack, needle) => {
      if (Array.isArray(haystack)) return haystack.includes(needle);
      if (typeof haystack === "string") return haystack.includes(String(needle));
      return false;
    },
    filter_by: (values, prop, expected) => (Array.isArray(values) ? values.filter((v) => getPath(v, prop) === expected) : []),
    // Timing helpers for conditional pricing (early-signing discounts,
    // expiring line items). Missing/invalid dates yield Infinity so
    // "days_since(doc.sent_at) < 7" is FALSE until the document is sent.
    days_since: (value) => {
      const date = parseDateValue(value);
      return date ? (Date.now() - date.getTime()) / 86400000 : Infinity;
    },
    hours_since: (value) => {
      const date = parseDateValue(value);
      return date ? (Date.now() - date.getTime()) / 3600000 : Infinity;
    },
    first: (values) => (Array.isArray(values) ? values[0] : values),
    last: (values) => (Array.isArray(values) ? values[values.length - 1] : values),
    if: (cond, a, b) => (cond ? a : b),
    not_empty: (value) => value !== null && value !== undefined && value !== "" && !(Array.isArray(value) && value.length === 0)
  };

  function flattenNumbers(args) {
    const out = [];
    for (const arg of args) {
      if (Array.isArray(arg)) for (const v of arg) out.push(Number(v) || 0);
      else out.push(Number(arg) || 0);
    }
    return out.length ? out : [0];
  }

  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

  function parseDateValue(value) {
    if (value === null || value === undefined || value === "") return null;
    if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
    if (typeof value === "number") return new Date(value);
    const str = String(value);
    // Date-only strings are treated as local dates, not UTC midnight.
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const date = new Date(str);
    return isNaN(date.getTime()) ? null : date;
  }

  function formatDate(value, pattern) {
    const date = parseDateValue(value);
    if (!date) return "";
    const fmt = pattern || "MMM d, yyyy";
    const pad = (n) => String(n).padStart(2, "0");
    const hours12 = date.getHours() % 12 === 0 ? 12 : date.getHours() % 12;
    return fmt.replace(/yyyy|yy|MMMM|MMM|MM|M|dd|d|HH|hh|h|mm|a/g, (token) => {
      switch (token) {
        case "yyyy": return String(date.getFullYear());
        case "yy": return String(date.getFullYear()).slice(-2);
        case "MMMM": return MONTHS[date.getMonth()];
        case "MMM": return MONTHS[date.getMonth()].slice(0, 3);
        case "MM": return pad(date.getMonth() + 1);
        case "M": return String(date.getMonth() + 1);
        case "dd": return pad(date.getDate());
        case "d": return String(date.getDate());
        case "HH": return pad(date.getHours());
        case "hh": return pad(hours12);
        case "h": return String(hours12);
        case "mm": return pad(date.getMinutes());
        case "a": return date.getHours() < 12 ? "AM" : "PM";
        default: return token;
      }
    });
  }

  function formatMoney(cents, currency, locale) {
    const amount = (Number(cents) || 0) / 100;
    try {
      return new Intl.NumberFormat(locale || "en-US", { style: "currency", currency: currency || "USD" }).format(amount);
    } catch (error) {
      return "$" + amount.toFixed(2);
    }
  }

  const COMPANY_NAME = /(^|[\s,.&])(llc|inc|incorporated|co|corp|corporation|company|ltd|llp|lp|pllc|plc|trust|estate|church|school|association|hoa|properties|partners|group|holdings|management|sons)\.?(?=$|[\s,.])|^the\s|\d/i;
  function personName(value) {
    const whole = String(value === null || value === undefined ? "" : value).trim().replace(/\s+/g, " ");
    if (!whole || COMPANY_NAME.test(whole)) return { first: whole, last: whole };
    const comma = whole.indexOf(",");
    const ordered = comma > 0 ? whole.slice(comma + 1).trim() + " " + whole.slice(0, comma).trim() : whole;
    const words = ordered.trim().split(" ").filter((word, index, all) => !(index === 0 && all.length > 2 && /^(mr|mrs|ms|miss|dr|prof|rev)\.?$/i.test(word)));
    while (words.length > 2 && /^(jr|sr|ii|iii|iv)\.?$/i.test(words[words.length - 1])) words.pop();
    // "Van Dyke" and "de la Cruz" are one last name; "John & Mary Smith" are John & Mary.
    let from = words.length - 1;
    while (from > 1 && /^(van|von|der|den|de|del|della|di|da|la|le|st|bin|al)\.?$/i.test(words[from - 1])) from -= 1;
    const pair = words.findIndex((word) => word === "&" || word.toLowerCase() === "and");
    if (words.length < 2 || pair === words.length - 2) return { first: pair > 0 ? words.join(" ") : words[0] || "", last: pair > 0 ? words.join(" ") : words[0] || "" };
    return { first: pair > 0 && pair < from ? words.slice(0, from).join(" ") : words[0], last: words.slice(from).join(" ") };
  }

  const FORMATTERS = {
    money: (value, currency, locale) => formatMoney(value, currency, locale),
    number: (value, dp, locale) => {
      const num = Number(value) || 0;
      try {
        return new Intl.NumberFormat(locale || "en-US", { minimumFractionDigits: dp || 0, maximumFractionDigits: dp === undefined ? 2 : dp }).format(num);
      } catch (error) {
        return String(num);
      }
    },
    percent: (value, dp) => ((Number(value) || 0)).toFixed(dp === undefined ? 0 : dp) + "%",
    date: (value, pattern) => formatDate(value, pattern),
    datetime: (value) => formatDate(value, "MMM d, yyyy h:mm a"),
    upper: (value) => String(value === null || value === undefined ? "" : value).toUpperCase(),
    lower: (value) => String(value === null || value === undefined ? "" : value).toLowerCase(),
    title: (value) => String(value === null || value === undefined ? "" : value).replace(/\w\S*/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()),
    trim: (value) => String(value === null || value === undefined ? "" : value).trim(),
    qty: (value, unit) => {
      const num = Number(value) || 0;
      const rendered = Number.isInteger(num) ? String(num) : num.toFixed(2);
      return unit ? rendered + " " + unit : rendered;
    },
    phone: (value) => {
      const digits = String(value || "").replace(/\D/g, "");
      if (digits.length === 10) return "(" + digits.slice(0, 3) + ") " + digits.slice(3, 6) + "-" + digits.slice(6);
      if (digits.length === 11 && digits[0] === "1") return "(" + digits.slice(1, 4) + ") " + digits.slice(4, 7) + "-" + digits.slice(7);
      return String(value || "");
    },
    initials: (value) => String(value || "").split(/\s+/).filter(Boolean).map((w) => w[0].toUpperCase()).slice(0, 3).join(""),
    default: (value, fallback) => (value === null || value === undefined || value === "" ? fallback : value),
    // A person's first or last name. A company's name is kept whole ("Ellis Roofing LLC" has no first name).
    first_name: (value) => personName(value).first,
    last_name: (value) => personName(value).last,
    // An amount kept in dollars (a currency custom field); "money" is for amounts kept in cents. Empty stays empty.
    dollars: (value, currency, locale) => (value === null || value === undefined || value === "" ? "" : formatMoney(Number(value) * 100, currency, locale)),
    yes_no: (value) => (value === null || value === undefined || value === "" ? "" : truthy(value) ? "Yes" : "No"),
    json: (value) => JSON.stringify(value)
  };

  function evaluateAst(ast, scope) {
    switch (ast.type) {
      case "literal":
        return ast.value;
      case "path_root": {
        if (UNSAFE_KEYS.has(ast.name)) return undefined;
        return scope ? scope[ast.name] : undefined;
      }
      case "member": {
        if (UNSAFE_KEYS.has(ast.property)) return undefined;
        const object = evaluateAst(ast.object, scope);
        if (object === null || object === undefined) return undefined;
        return object[ast.property];
      }
      case "index": {
        const object = evaluateAst(ast.object, scope);
        const index = evaluateAst(ast.index, scope);
        if (object === null || object === undefined) return undefined;
        if (typeof index === "string" && UNSAFE_KEYS.has(index)) return undefined;
        return object[index];
      }
      case "mapchain": {
        // params.items[].amount_cents — map remaining accessors over the array.
        const object = evaluateAst(ast.object, scope);
        let items = Array.isArray(object) ? object : object === null || object === undefined ? [] : [object];
        for (const segment of ast.chain) {
          if (segment.kind === "member") {
            if (UNSAFE_KEYS.has(segment.property)) return [];
            items = items.map((el) => (el === null || el === undefined ? undefined : el[segment.property]));
          } else if (segment.kind === "index") {
            const index = evaluateAst(segment.index, scope);
            if (typeof index === "string" && UNSAFE_KEYS.has(index)) return [];
            items = items.map((el) => (el === null || el === undefined ? undefined : el[index]));
          } else if (segment.kind === "flatmap") {
            const flat = [];
            for (const el of items) {
              if (Array.isArray(el)) flat.push(...el);
              else if (el !== null && el !== undefined) flat.push(el);
            }
            items = flat;
          }
        }
        return items;
      }
      case "call": {
        const fn = EXPR_FUNCTIONS[ast.name];
        if (!fn) throw new Error("Unknown expression function: " + ast.name);
        const args = ast.args.map((arg) => evaluateAst(arg, scope));
        return fn(...args);
      }
      case "format": {
        const fn = FORMATTERS[ast.name];
        if (!fn) throw new Error("Unknown formatter: " + ast.name);
        const input = evaluateAst(ast.input, scope);
        const args = ast.args.map((arg) => evaluateAst(arg, scope));
        return fn(input, ...args);
      }
      case "unary": {
        const value = evaluateAst(ast.operand, scope);
        return ast.op === "!" ? !truthy(value) : -(Number(value) || 0);
      }
      case "binary": {
        // "map" propagation: number ops over arrays are intentionally NOT
        // supported; use sum()/count() etc. Keeps semantics predictable.
        const left = evaluateAst(ast.left, scope);
        if (ast.op === "&&") return truthy(left) ? evaluateAst(ast.right, scope) : left;
        if (ast.op === "||") return truthy(left) ? left : evaluateAst(ast.right, scope);
        const right = evaluateAst(ast.right, scope);
        switch (ast.op) {
          case "+":
            if (typeof left === "string" || typeof right === "string") return String(left === null || left === undefined ? "" : left) + String(right === null || right === undefined ? "" : right);
            return (Number(left) || 0) + (Number(right) || 0);
          case "-": return (Number(left) || 0) - (Number(right) || 0);
          case "*": return (Number(left) || 0) * (Number(right) || 0);
          case "/": return (Number(right) || 0) === 0 ? 0 : (Number(left) || 0) / Number(right);
          case "%": return (Number(right) || 0) === 0 ? 0 : (Number(left) || 0) % Number(right);
          case "==": return looseEquals(left, right);
          case "!=": return !looseEquals(left, right);
          case "<": return compare(left, right) < 0;
          case ">": return compare(left, right) > 0;
          case "<=": return compare(left, right) <= 0;
          case ">=": return compare(left, right) >= 0;
          default: throw new Error("Unknown operator: " + ast.op);
        }
      }
      case "ternary":
        return truthy(evaluateAst(ast.test, scope)) ? evaluateAst(ast.consequent, scope) : evaluateAst(ast.alternate, scope);
      default:
        throw new Error("Unknown expression node: " + ast.type);
    }
  }

  function truthy(value) {
    if (Array.isArray(value)) return value.length > 0;
    return Boolean(value);
  }

  function looseEquals(a, b) {
    if (a === null || a === undefined) return b === null || b === undefined || b === "";
    if (b === null || b === undefined) return a === "";
    if (typeof a === "number" || typeof b === "number") return Number(a) === Number(b);
    return a === b;
  }

  function compare(a, b) {
    if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
    const na = Number(a) || 0;
    const nb = Number(b) || 0;
    return na < nb ? -1 : na > nb ? 1 : 0;
  }

  const astCache = new Map();
  const AST_CACHE_LIMIT = 500;

  function compiledAst(expr) {
    if (astCache.has(expr)) return astCache.get(expr);
    const ast = parseExpression(expr);
    if (astCache.size >= AST_CACHE_LIMIT) astCache.clear();
    astCache.set(expr, ast);
    return ast;
  }

  /** Evaluate a bare expression string against a scope. Returns undefined on missing paths; throws on syntax errors. */
  function evaluate(expr, scope) {
    return evaluateAst(compiledAst(String(expr)), scope || {});
  }

  /** Evaluate, swallowing errors (render paths use this; validation uses evaluate/parseExpression). */
  function evaluateSafe(expr, scope, fallback) {
    try {
      const value = evaluate(expr, scope);
      return value === undefined ? fallback : value;
    } catch (error) {
      return fallback;
    }
  }

  const INTERPOLATION_PATTERN = /\{\{([\s\S]+?)\}\}/g;

  /** True if the string contains any {{...}} tokens. */
  function hasInterpolation(value) {
    return typeof value === "string" && value.includes("{{");
  }

  /**
   * Interpolate {{expr}} tokens in a string. A string that is exactly one
   * token returns the raw evaluated value (preserving numbers/arrays/objects);
   * mixed content always returns a string.
   */
  function interpolate(template, scope) {
    if (typeof template !== "string") return template;
    // Exact single token ("{{expr}}" and nothing else) returns the raw value.
    // Guard against regex backtracking treating "{{a}} x {{b}}" as one token:
    // the inner content must not itself contain token delimiters.
    const trimmed = template.trim();
    if (trimmed.startsWith("{{") && trimmed.endsWith("}}")) {
      const inner = trimmed.slice(2, -2);
      if (!inner.includes("{{") && !inner.includes("}}")) {
        return evaluateSafe(inner.trim(), scope, undefined);
      }
    }
    return template.replace(INTERPOLATION_PATTERN, (_match, inner) => {
      const value = evaluateSafe(inner.trim(), scope, "");
      return value === null || value === undefined ? "" : String(value);
    });
  }

  // ---------------------------------------------------------------------------
  // Binding resolution
  //
  // resolveBindings() produces a render-ready document: computed values are
  // evaluated, bind.if prunes nodes, bind.repeat clones them, bind.props and
  // text-run bindings/interpolations are applied. Widget nodes keep their
  // config (widget data is resolved by the widget registry, not here) but
  // their config values ARE interpolated.
  // ---------------------------------------------------------------------------

  function buildScope(data, extra) {
    const scope = {
      params: (data && data.params) || {},
      outputs: (data && data.outputs) || {},
      computed: (data && data.computed) || {},
      theme: (data && data.theme) || {},
      org: (data && data.org) || {},
      project: (data && data.project) || {},
      customer: (data && data.customer) || {},
      doc: (data && data.doc) || {},
      now: (data && data.now) || new Date().toISOString()
    };
    if (extra) for (const key of Object.keys(extra)) scope[key] = extra[key];
    return scope;
  }

  function resolveComputed(computedDefs, scope) {
    const resolved = {};
    const defs = computedDefs || {};
    scope.computed = resolved;
    // Two passes let computed values reference each other one level deep
    // without a dependency graph; deeper chains resolve on the second pass.
    for (let pass = 0; pass < 2; pass += 1) {
      for (const key of Object.keys(defs)) {
        const value = evaluateSafe(String(defs[key]), scope, undefined);
        if (value !== undefined) resolved[key] = value;
      }
    }
    return resolved;
  }

  function resolveValueDeep(value, scope) {
    if (typeof value === "string") return hasInterpolation(value) ? interpolate(value, scope) : value;
    if (Array.isArray(value)) return value.map((v) => resolveValueDeep(v, scope));
    if (isObject(value)) {
      const out = {};
      for (const key of Object.keys(value)) out[key] = resolveValueDeep(value[key], scope);
      return out;
    }
    return value;
  }

  function evaluateListExpr(expr, scope) {
    const value = typeof expr === "string" && hasInterpolation(expr) ? interpolate(expr, scope) : evaluateSafe(String(expr), scope, []);
    return Array.isArray(value) ? value : value === null || value === undefined ? [] : [value];
  }

  /**
   * Instantiate a component definition for one input row. Returns the
   * resolved root subtree (frame merged from the ref node when supplied).
   */
  function instantiateComponent(def, input, scope, ctx, idBase) {
    const variantName = input && input.__variant;
    let root = deepClone(def.root || null);
    if (!root) return [];
    if (variantName && def.variants && def.variants[variantName]) root = deepMerge(root, def.variants[variantName]);
    const extra = {};
    const paramDefs = def.params || {};
    for (const key of Object.keys(paramDefs)) {
      const raw = input ? input[key] : undefined;
      extra[key] = typeof raw === "string" && hasInterpolation(raw) ? interpolate(raw, scope) : raw !== undefined ? resolveValueDeep(raw, scope) : paramDefaultValue(paramDefs[key]);
    }
    const instScope = Object.assign({}, scope, extra);
    const renamed = reassignIdsWithBase(root, idBase);
    return resolveNode(renamed, instScope, ctx);
  }

  /**
   * Fit a resolved component subtree to the width assigned by its instance.
   * Component definitions use local point coordinates, so changing only the
   * root width leaves headers/totals and their inner columns at the old size.
   * Scaling horizontal local geometry keeps every related piece aligned while
   * preserving font sizes and vertical rhythm.
   */
  function fitComponentWidth(roots, sourceWidth, targetWidth) {
    const from = Number(sourceWidth);
    const to = Number(targetWidth);
    if (!Number.isFinite(from) || from <= 0 || !Number.isFinite(to) || to <= 0 || Math.abs(from - to) < 0.01) return roots;
    const ratio = to / from;
    const scale = (node, isRoot) => {
      if (!node || !node.frame) return;
      if (isRoot) {
        node.frame.w = to;
      } else {
        if (typeof node.frame.x === "number") node.frame.x *= ratio;
        if (typeof node.frame.w === "number") node.frame.w *= ratio;
      }
      for (const child of node.children || []) scale(child, false);
    };
    for (const root of roots || []) scale(root, true);
    return roots;
  }

  /** Deterministic id remap for component instances (idBase + local path). */
  function reassignIdsWithBase(fragment, idBase) {
    const clone = deepClone(fragment);
    let counter = 0;
    const visit = (node) => {
      node.id = idBase + "_" + (counter++).toString(36);
      if (Array.isArray(node.children)) node.children.forEach(visit);
    };
    visit(clone);
    return clone;
  }

  // -------------------------------------------------------------------------
  // Markdown runs. A run with format "markdown" (a rich text field written by
  // the shared editor, e.g. a content block's body) resolves through the
  // shared FMMarkdown library into paragraphs, headings, list items and
  // tables that take the source block's style. Plain text is valid Markdown,
  // so older values keep rendering. Without the library the text stays plain.
  // -------------------------------------------------------------------------
  let markdownLibrary = null;
  function markdownLib() {
    if (markdownLibrary) return markdownLibrary;
    const g = typeof globalThis !== "undefined" ? globalThis : {};
    if (g.FMMarkdown && typeof g.FMMarkdown.toDocNodes === "function") markdownLibrary = g.FMMarkdown;
    else if (typeof require === "function") {
      try { markdownLibrary = require("../doc-markdown/firstmate-markdown.js"); } catch (error) { markdownLibrary = null; }
    }
    return markdownLibrary;
  }

  function isMarkdownBlock(block) {
    return isObject(block) && Array.isArray(block.runs) && block.runs.some((run) => isObject(run) && run.format === "markdown");
  }

  /** A generated block (and a table cell's blocks) takes the source block's look. */
  function styleMarkdownBlock(block, source) {
    const styled = Object.assign({}, block);
    if (source.style_ref && !styled.style_ref) styled.style_ref = source.style_ref;
    if (source.align && !styled.align) styled.align = source.align;
    if (styled.type === "heading") styled.runs = (styled.runs || []).map((run) => Object.assign({ weight: 700 }, run));
    return styled;
  }

  function styleMarkdownNode(node, source) {
    if (node.type === "text" && node.props && Array.isArray(node.props.blocks)) node.props.blocks = node.props.blocks.map((block) => styleMarkdownBlock(block, source));
    if (node.type === "table" && node.props && Array.isArray(node.props.rows)) {
      for (const row of node.props.rows) for (const cell of (row && row.cells) || []) {
        if (cell && Array.isArray(cell.blocks)) cell.blocks = cell.blocks.map((block) => styleMarkdownBlock(block, source));
      }
    }
    if (Array.isArray(node.children)) node.children.forEach((child) => styleMarkdownNode(child, source));
    return node;
  }

  function expandMarkdownText(node) {
    const md = markdownLib();
    const parts = [];
    const pushBlocks = (list) => {
      const last = parts[parts.length - 1];
      if (last && last.blocks) last.blocks.push(...list);
      else parts.push({ blocks: list.slice() });
    };
    let seq = 0;
    for (const block of node.props.blocks) {
      if (!isMarkdownBlock(block)) { pushBlocks([block]); continue; }
      // Table column widths from the Channels editor are a comment line.
      const text = block.runs.map((run) => String((run && run.text) ?? "")).join("")
        .replace(/^[ \t]*<!--fm-table-widths:[\d.,]+-->[ \t]*$/gm, "");
      if (!text.trim()) continue;
      if (!md) {
        pushBlocks([Object.assign({}, block, { runs: block.runs.map((run) => { const plain = Object.assign({}, run); delete plain.format; return plain; }) })]);
        continue;
      }
      const prefix = String(block.id || node.id || "md") + "_md";
      for (const generated of md.toDocNodes(text, { generateId: (kind) => prefix + "_" + kind + "_" + (++seq) })) {
        if (generated.type === "text") pushBlocks(generated.props.blocks.map((item) => styleMarkdownBlock(item, block)));
        else parts.push({ node: styleMarkdownNode(generated, block) });
      }
    }
    if (parts.every((part) => part.blocks)) {
      node.props.blocks = parts.length ? parts[0].blocks : [];
      return [node];
    }
    // Tables and quotes are their own nodes: stack the pieces in a column
    // frame that takes the text node's place and size.
    const children = parts.map((part, index) => part.node || Object.assign({}, node, {
      id: String(node.id) + "_part" + index,
      anchor: "flow",
      frame: { x: 0, y: 0, w: 0, h: "auto", z: 0, layout: "flow" },
      props: Object.assign({}, node.props, { blocks: part.blocks })
    }));
    return [{
      id: node.id,
      type: "frame",
      ...(node.anchor ? { anchor: node.anchor } : {}),
      frame: node.frame,
      style: {},
      props: { flow: { direction: "column", gap: 4, padding: [0, 0, 0, 0], align: "stretch", wrap: false } },
      children
    }];
  }

  function resolveNode(node, scope, ctx) {
    ctx = ctx || { components: {} };
    const bind = node.bind || {};
    if (bind.if !== undefined && bind.if !== null && bind.if !== "") {
      const cond = typeof bind.if === "string" && hasInterpolation(bind.if) ? interpolate(bind.if, scope) : evaluateSafe(String(bind.if), scope, false);
      if (!truthy(cond)) return [];
    }
    if (bind.repeat && bind.repeat.for) {
      const forExpr = bind.repeat.for;
      const list = ctx.trace ? stampSourcePaths(evaluateListExpr(forExpr, scope), forExpr, scope) : evaluateListExpr(forExpr, scope);
      const as = bind.repeat.as || "item";
      const indexAs = bind.repeat.index_as || "index";
      const out = [];
      for (let i = 0; i < list.length; i += 1) {
        const child = deepClone(node);
        child.id = node.id + "__r" + i;
        child.bind = Object.assign({}, bind, { repeat: null });
        const extra = {};
        extra[as] = list[i];
        extra[indexAs] = i;
        const childScope = Object.assign({}, scope, extra);
        const resolvedCopies = resolveNode(child, childScope, ctx);
        if (ctx.trace) resolvedCopies.forEach(markGenerated);
        out.push(...resolvedCopies);
      }
      return out;
    }

    // Component instance: inline the def's subtree at the ref's frame.
    // Detached instances carry their fork in node.children and resolve like
    // a plain frame below.
    if (node.type === "component_ref" && !(node.props && node.props.detached)) {
      const name = node.props && node.props.component;
      const def = name ? ctx.components[name] : null;
      if (!def) {
        const missing = deepClone(node);
        missing.bind = null;
        missing.resolved_component_missing = true;
        return [missing];
      }
      const input = Object.assign({}, resolveValueDeep((node.props && node.props.input) || {}, scope));
      if (node.props && node.props.variant) input.__variant = node.props.variant;
      const roots = instantiateComponent(def, input, scope, ctx, node.id);
      fitComponentWidth(roots, roots[0] && roots[0].frame && roots[0].frame.w, node.frame && node.frame.w);
      return roots.map((root) => {
        const inst = root;
        inst.frame = deepMerge(inst.frame || {}, deepClone(node.frame || {}));
        inst.anchor = node.anchor || inst.anchor;
        inst.component = String(name); // editor badge + edit-component entry point
        inst.component_ref_id = node.id;
        if (ctx.trace) markGenerated(inst);
        return inst;
      });
    }

    // Repeater: source list × component def -> resolved instances as children.
    // The repeater node itself survives (layout + break_rules drive the
    // renderer's page-breaking).
    if (node.type === "repeater") {
      const resolvedRep = deepClone(node);
      resolvedRep.bind = null;
      const name = node.props && node.props.component;
      const def = name ? ctx.components[name] : null;
      const sourceList = node.props && node.props.source ? evaluateListExpr(node.props.source, scope) : [];
      const list = ctx.trace && sourceList.length ? stampSourcePaths(sourceList, node.props.source, scope) : sourceList;
      const as = (node.props && node.props.as) || "row";
      const indexAs = (node.props && node.props.index_as) || "index";
      const children = [];
      // Alternating layouts (media-left / media-right rows): cycle variants
      // by row index. Per-row layout fields override the cycle.
      const variantCycle = Array.isArray(node.props && node.props.variant_by_index) ? node.props.variant_by_index.filter(Boolean) : null;
      if (def) {
        for (let i = 0; i < list.length; i += 1) {
          const extra = {};
          extra[as] = list[i];
          extra[indexAs] = i;
          const rowScope = Object.assign({}, scope, extra);
          const input = { __row: list[i] };
          for (const key of Object.keys(def.params || {})) input[key] = list[i] && list[i][key] !== undefined ? list[i][key] : list[i];
          const rowVariant = list[i] && typeof list[i] === "object" ? list[i].variant || list[i].layout : null;
          if (rowVariant && def.variants && def.variants[rowVariant]) input.__variant = rowVariant;
          else if (variantCycle && variantCycle.length) input.__variant = variantCycle[i % variantCycle.length];
          else if (node.props && node.props.variant) input.__variant = node.props.variant;
          const roots = instantiateComponent(def, input, rowScope, ctx, node.id + "__i" + i);
          const columns = Math.max(1, Number(node.props && node.props.layout && node.props.layout.columns) || 1);
          const gap = Number(node.props && node.props.layout && node.props.layout.gap_pt);
          const repeaterWidth = Number(node.frame && node.frame.w);
          const instanceWidth = Number.isFinite(repeaterWidth)
            ? Math.max(1, (repeaterWidth - (Number.isFinite(gap) ? gap : 6) * (columns - 1)) / columns)
            : null;
          fitComponentWidth(roots, roots[0] && roots[0].frame && roots[0].frame.w, instanceWidth);
          for (const inst of roots) {
            inst.component = String(name);
            inst.repeater_index = i;
            if (ctx.trace) markGenerated(inst);
            children.push(inst);
          }
        }
      }
      resolvedRep.children = children;
      resolvedRep.props = resolvedRep.props || {};
      resolvedRep.props.resolved_count = children.length;
      return [resolvedRep];
    }

    const resolved = deepClone(node);
    resolved.bind = null;

    if (bind.props && isObject(bind.props)) {
      for (const prop of Object.keys(bind.props)) {
        const raw = bind.props[prop];
        const value = typeof raw === "string" ? interpolate(raw, scope) : resolveValueDeep(raw, scope);
        setPath(resolved, prop, value);
        // Where a bound photo comes from, so a click on it can replace it there (GP-330).
        if (ctx.trace && prop === "props.media" && typeof raw === "string") {
          const target = bindingTarget(raw, scope);
          resolved.media_binding = { expr: raw, path: target.path, kind: target.kind };
        }
      }
    }

    if (resolved.type === "text" && resolved.props && Array.isArray(resolved.props.blocks) && ctx.trace) {
      for (const block of resolved.props.blocks) {
        if (Array.isArray(block.runs)) block.runs = traceRuns(block.runs, scope);
      }
    } else if (resolved.type === "text" && resolved.props && Array.isArray(resolved.props.blocks)) {
      for (const block of resolved.props.blocks) {
        if (!Array.isArray(block.runs)) continue;
        for (const run of block.runs) {
          if (run.literal === true) continue; // Imported prose is content, never a template expression.
          if (run.bind) {
            const value = typeof run.bind === "string" ? interpolate(hasInterpolation(run.bind) ? run.bind : "{{" + run.bind + "}}", scope) : undefined;
            run.text = value === null || value === undefined ? "" : String(value);
            run.bound = true;
            delete run.bind;
          } else if (hasInterpolation(run.text)) {
            const value = interpolate(run.text, scope);
            run.text = value === null || value === undefined ? "" : String(value);
          }
        }
      }
      if (resolved.props.blocks.some(isMarkdownBlock)) return expandMarkdownText(resolved);
    }

    if (resolved.type === "widget" && resolved.props) {
      resolved.props.config = resolveValueDeep(resolved.props.config || {}, scope);
    }

    if (Array.isArray(resolved.children)) {
      const children = [];
      for (const child of resolved.children) children.push(...resolveNode(child, scope, ctx));
      resolved.children = children;
    }

    return [resolved];
  }

  /**
   * Resolve a document against data: { params, outputs, theme, org, project,
   * customer, doc }. Returns a new document with computed values materialized
   * (doc.computed_values), conditions applied, repeats expanded, and all text
   * bindings interpolated. Widget nodes still require registry data
   * resolution before/at render.
   */
  function resolveBindings(document, data, options) {
    const doc = deepClone(document);
    const scope = buildScope(data);
    scope.computed = resolveComputed(doc.computed, scope);
    doc.computed_values = deepClone(scope.computed);
    // Component defs available during resolution: the document's own plus any
    // the caller merged in (server merges template + org library defs into
    // data.components before resolving). options.trace keeps where every
    // bound value came from (see "Bound inputs" below); the rendered result
    // is identical either way.
    const ctx = { components: Object.assign({}, (data && data.components) || {}, doc.components || {}), trace: !!(options && options.trace) };

    if (doc.kind === "view") {
      if (doc.root) {
        const roots = resolveNode(doc.root, scope, ctx);
        doc.root = roots[0] || null;
      }
      return doc;
    }

    const pages = [];
    for (const page of doc.pages || []) {
      const instances = [];
      if (page.repeat && page.repeat.for) {
        const items = interpolate(String(page.repeat.for), scope);
        const list = Array.isArray(items) ? items : [];
        const as = page.repeat.as || "item";
        for (let i = 0; i < list.length; i += 1) {
          const clone = deepClone(page);
          clone.id = page.id + "__r" + i;
          clone.repeat = null;
          const extra = {};
          extra[as] = list[i];
          extra.page_index = i;
          instances.push({ page: clone, scope: Object.assign({}, scope, extra), generated: true });
        }
      } else {
        instances.push({ page: deepClone(page), scope });
      }
      for (const instance of instances) {
        const children = [];
        for (const child of instance.page.children || []) children.push(...resolveNode(child, instance.scope, ctx));
        if (ctx.trace && instance.generated) children.forEach(markGenerated);
        instance.page.children = children;
        pages.push(instance.page);
      }
    }
    doc.pages = pages;
    return doc;
  }

  // ---------------------------------------------------------------------------
  // Bound inputs (editing a document as sent; docs/architecture/document-as-sent-editing.md)
  //
  // resolveBindings(doc, data, { trace: true }) renders exactly what an
  // untraced resolution renders, and also keeps provenance:
  //   - every bound run carries run.binding = { expr, path, format,
  //     format_args, value, kind }: the data path the run shows (null when
  //     the expression is not a plain reference), the formatter applied and
  //     the raw value. kind: "input" (document data, params.*), "derived"
  //     (computed.*), "upstream" (project/customer/org/doc), "output"
  //     (outputs.*) or "calculated" (no single source).
  //   - a run mixing text and {{tokens}} is split into literal and bound runs.
  //   - a run typed over a value (run.pinned = { expr, value }) carries
  //     binding.kind "pinned" with the value the data has now and conflict:
  //     true when it differs from what was typed over.
  //   - nodes made from data (repeater rows, component instances, repeated
  //     nodes and pages) carry generated: true; they have no template node
  //     an override could address.
  //   - rows of a list read through a plain path get source_path, and a row
  //     that already names its source_path (a server projection such as
  //     params.scope_rows) is followed back to it, so item.quantity in a
  //     repeated row resolves to params.scope_items.0.quantity.
  //   - an image whose photo is bound (bind.props["props.media"]) carries
  //     media_binding = { expr, path, kind }, the same provenance as a run.
  // ---------------------------------------------------------------------------

  const BINDING_ROOT_KINDS = { params: "input", computed: "derived", outputs: "output", project: "upstream", customer: "upstream", org: "upstream", doc: "upstream" };

  function markGenerated(node) {
    if (!isObject(node)) return;
    node.generated = true;
    if (Array.isArray(node.children)) node.children.forEach(markGenerated);
  }

  function isEmptyValue(value) {
    return value === null || value === undefined || value === "";
  }

  function astPathSegments(ast, scope) {
    if (!ast) return null;
    if (ast.type === "path_root") return UNSAFE_KEYS.has(ast.name) ? null : [ast.name];
    if (ast.type === "member") {
      const base = astPathSegments(ast.object, scope);
      return base && !UNSAFE_KEYS.has(ast.property) ? base.concat([ast.property]) : null;
    }
    if (ast.type === "index") {
      const base = astPathSegments(ast.object, scope);
      if (!base) return null;
      let key;
      try { key = evaluateAst(ast.index, scope); } catch (error) { return null; }
      if (typeof key === "number" && Number.isInteger(key) && key >= 0) return base.concat([key]);
      if (typeof key === "string" && key && !UNSAFE_KEYS.has(key) && key.indexOf(".") === -1) return base.concat([key]);
      return null;
    }
    return null;
  }

  function astValue(ast, scope) {
    try { return evaluateAst(ast, scope); } catch (error) { return undefined; }
  }

  /** The reference an expression displays: { segments, format } or null. */
  function displayedReference(ast, scope, format) {
    if (!ast) return null;
    switch (ast.type) {
      case "format":
        return displayedReference(ast.input, scope, { name: ast.name, args: ast.args.map((arg) => astValue(arg, scope)) });
      case "ternary":
        return displayedReference(truthy(astValue(ast.test, scope)) ? ast.consequent : ast.alternate, scope, format);
      case "call": {
        if (ast.name !== "coalesce") return null;
        // The argument coalesce shows; when every one is empty, the first
        // reference (where a typed value belongs).
        for (const arg of ast.args) if (!isEmptyValue(astValue(arg, scope))) return displayedReference(arg, scope, format);
        for (const arg of ast.args) if (arg.type !== "literal") return displayedReference(arg, scope, format);
        return null;
      }
      case "binary":
        if (ast.op === "||") return displayedReference(truthy(astValue(ast.left, scope)) ? ast.left : ast.right, scope, format);
        return null;
      case "path_root":
      case "member":
      case "index": {
        const segments = astPathSegments(ast, scope);
        return segments ? { segments, format: format || null } : null;
      }
      default:
        return null;
    }
  }

  /** Follow rows that name their source (row.source_path) back to it. */
  function rebaseSegments(segments, scope) {
    let base = null;
    let restAt = 0;
    let value = scope;
    for (let i = 0; i < segments.length; i += 1) {
      value = value === null || value === undefined ? undefined : value[segments[i]];
      if (i < segments.length - 1 && isObject(value) && typeof value.source_path === "string" && value.source_path) {
        base = splitPath(value.source_path);
        restAt = i + 1;
      }
    }
    if (base) return base.concat(segments.slice(restAt));
    return BINDING_ROOT_KINDS[segments[0]] ? segments.slice() : null;
  }

  /**
   * Where a bound expression's value comes from in this scope:
   * { path, format, format_args, value, kind }. path is a dotted data path
   * ("params.scope_items.0.quantity") or null when the expression computes
   * its value from more than one place.
   */
  function bindingTarget(expr, scope) {
    let source = String(expr || "").trim();
    if (source.startsWith("{{") && source.endsWith("}}") && source.indexOf("{{", 2) === -1) source = source.slice(2, -2).trim();
    let ast;
    try { ast = compiledAst(source); } catch (error) { return { path: null, format: null, format_args: [], value: undefined, kind: "calculated" }; }
    const ref = displayedReference(ast, scope || {}, null);
    const segments = ref ? rebaseSegments(ref.segments, scope || {}) : null;
    const value = ref ? ref.segments.reduce((current, key) => (current === null || current === undefined ? undefined : current[key]), scope || {}) : undefined;
    return {
      path: segments ? segments.join(".") : null,
      format: ref && ref.format ? ref.format.name : null,
      format_args: ref && ref.format ? ref.format.args.map((arg) => (isObject(arg) || Array.isArray(arg) ? null : arg)) : [],
      value: isObject(value) || Array.isArray(value) ? undefined : value,
      kind: segments ? BINDING_ROOT_KINDS[segments[0]] || "calculated" : "calculated"
    };
  }

  /** Rows read through a plain path learn where they live (trace only). */
  function stampSourcePaths(list, sourceExpr, scope) {
    const target = bindingTarget(sourceExpr, scope);
    if (!target.path) return list;
    return list.map((row, index) => (isObject(row) && !(typeof row.source_path === "string" && row.source_path)
      ? Object.assign({}, row, { source_path: target.path + "." + index })
      : row));
  }

  function boundRun(run, expr, scope) {
    const out = Object.assign({}, run);
    delete out.bind;
    const value = interpolate(hasInterpolation(expr) ? expr : "{{" + expr + "}}", scope);
    out.text = value === null || value === undefined ? "" : String(value);
    out.bound = true;
    out.binding = Object.assign({ expr: String(expr).replace(/^\s*\{\{\s*|\s*\}\}\s*$/g, "") }, bindingTarget(expr, scope));
    return out;
  }

  /** Resolve one block's runs, keeping where each value came from. */
  function traceRuns(runs, scope) {
    const out = [];
    for (const run of runs) {
      if (!isObject(run)) { out.push(run); continue; }
      if (run.literal === true) {
        const literal = Object.assign({}, run);
        if (isObject(run.pinned) && run.pinned.expr) {
          const now = interpolate("{{" + run.pinned.expr + "}}", scope);
          const current = now === null || now === undefined ? "" : String(now);
          literal.binding = { expr: String(run.pinned.expr), path: bindingTarget(run.pinned.expr, scope).path, kind: "pinned", value: run.pinned.value, current, conflict: current !== String(run.pinned.value === undefined || run.pinned.value === null ? "" : run.pinned.value) };
        }
        out.push(literal);
        continue;
      }
      if (run.bind) {
        if (typeof run.bind === "string") out.push(boundRun(run, run.bind, scope));
        else { const empty = Object.assign({}, run, { text: "", bound: true }); delete empty.bind; out.push(empty); }
        continue;
      }
      if (!hasInterpolation(run.text)) { out.push(run); continue; }
      // "Prepared for {{customer.name}} on {{doc.date}}": literal and bound
      // pieces become separate runs with the same style.
      const text = String(run.text);
      let last = 0;
      INTERPOLATION_PATTERN.lastIndex = 0;
      let match;
      while ((match = INTERPOLATION_PATTERN.exec(text))) {
        if (match.index > last) out.push(Object.assign({}, run, { text: text.slice(last, match.index) }));
        out.push(boundRun(Object.assign({}, run, { text: "" }), match[1].trim(), scope));
        last = match.index + match[0].length;
      }
      if (last < text.length) out.push(Object.assign({}, run, { text: text.slice(last) }));
    }
    return out;
  }

  /**
   * Blocks edited on a traced (as-sent) render, turned back into template
   * blocks: bound runs become bindings again (so the value stays live), runs
   * typed over a value keep the value they replaced (pinned), and typed text
   * is literal (a "{{" a person types is never an expression).
   */
  function boundBlocksToTemplate(blocks) {
    return (Array.isArray(blocks) ? blocks : []).map((block) => {
      const next = deepClone(block);
      if (!Array.isArray(next.runs)) return next;
      next.runs = next.runs.map((run) => {
        const out = Object.assign({}, run);
        const binding = out.binding;
        delete out.binding;
        delete out.bound;
        if (isObject(binding) && binding.kind !== "pinned" && binding.expr) {
          delete out.text;
          delete out.literal;
          out.bind = binding.expr;
          return out;
        }
        if (isObject(binding) && binding.kind === "pinned") {
          out.literal = true;
          out.pinned = { expr: binding.expr, value: binding.value === undefined ? "" : binding.value };
          return out;
        }
        if (typeof out.text === "string" && out.text.indexOf("{{") !== -1) out.literal = true;
        return out;
      });
      return next;
    });
  }

  /** Stable short fingerprint of a JSON value (template-change detection). */
  function stableJson(value) {
    if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
    if (isObject(value)) return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
    return JSON.stringify(value === undefined ? null : value);
  }
  function fingerprint(value) {
    const text = stableJson(value);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(36) + "." + text.length.toString(36);
  }

  /** The text a person edits for a bound value (no currency or unit). */
  function boundInputText(binding) {
    const b = binding || {};
    const value = b.value;
    if (value === null || value === undefined) return "";
    if (b.format === "money") return ((Number(value) || 0) / 100).toFixed(2);
    if (typeof value === "number") return String(Math.round(value * 10000) / 10000);
    return String(value);
  }

  /**
   * What a person typed into a bound value, as the value to store. Money is
   * typed in currency units and stored in cents. Returns { ok, value } or
   * { ok: false, reason }.
   */
  function parseBoundInput(text, binding) {
    const b = binding || {};
    const raw = String(text === null || text === undefined ? "" : text).trim();
    const numeric = b.format === "money" || b.format === "qty" || b.format === "number" || b.format === "percent" || typeof b.value === "number";
    if (!numeric) return { ok: true, value: raw };
    // "$1,200.50", "12.5 sq", "7%": keep the number, drop symbols and units.
    const cleaned = raw.replace(/[^0-9.\-]/g, "");
    const number = Number(cleaned);
    if (!/[0-9]/.test(cleaned) || !Number.isFinite(number)) return { ok: false, reason: "number_expected" };
    return { ok: true, value: b.format === "money" ? Math.round(number * 100) : number };
  }

  // ---------------------------------------------------------------------------
  // Named styles (block.style_ref resolution: doc.styles → theme.type_styles)
  // ---------------------------------------------------------------------------

  /**
   * Resolve a style ref to a flat style object. Precedence: doc.styles[ref]
   * over theme.type_styles[ref]; both merged so a doc style can override just
   * one property of the theme style. Returns {} for unknown refs.
   */
  function resolveStyleRef(styleRef, doc, theme) {
    const ref = String(styleRef || "").trim();
    if (!ref) return {};
    const themeStyle = theme && theme.type_styles && isObject(theme.type_styles[ref]) ? theme.type_styles[ref] : {};
    const docStyle = doc && doc.styles && isObject(doc.styles[ref]) ? doc.styles[ref] : {};
    return deepMerge(themeStyle, docStyle);
  }

  /** All style names visible to a document (doc overrides listed once). */
  function availableStyleRefs(doc, theme) {
    const names = new Set();
    for (const key of Object.keys((theme && theme.type_styles) || {})) names.add(key);
    for (const key of Object.keys((doc && doc.styles) || {})) names.add(key);
    return Array.from(names);
  }

  /** Merged component defs for a document (doc → template → libraries). */
  function mergedComponents(doc, ...extraSets) {
    const out = {};
    for (let i = extraSets.length - 1; i >= 0; i -= 1) {
      const set = extraSets[i];
      if (isObject(set)) for (const key of Object.keys(set)) out[key] = set[key];
    }
    const own = (doc && doc.components) || {};
    for (const key of Object.keys(own)) out[key] = own[key];
    return out;
  }

  // ---------------------------------------------------------------------------
  // Themes
  // ---------------------------------------------------------------------------

  const THEME_TOKEN_PREFIX = "--fm-";

  /** Black or white, whichever reads better on a color ("#rgb", "#rrggbb" or "rgb(…)"; white on anything else). */
  function readableOn(color) {
    const text = String(color || "").trim();
    let hex = (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text) || [])[1] || "";
    if (hex.length === 3) hex = hex.replace(/./g, "$&$&");
    const parts = hex ? [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16)) : (/^rgba?\(/i.test(text) && text.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
    if (parts.length < 3) return "#ffffff";
    const [r, g, b] = parts.map((part) => { const c = part / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? "#111827" : "#ffffff";
  }

  /**
   * Resolve theme tokens to a flat CSS-variable map.
   * context = { branding: { colors: {...} }, overrides: {...} }.
   * Token values may be literals or { from: "org.branding.colors.primary",
   * fallback: "#2563EB" } references resolved against { org: { branding } }.
   */
  function resolveThemeTokens(theme, context) {
    const ctx = context || {};
    const refScope = { org: { branding: ctx.branding || {} } };
    const vars = {};
    const tokens = (theme && theme.tokens) || {};

    const resolveTokenValue = (value) => {
      if (isObject(value) && value.from) {
        const resolved = getPath(refScope, value.from.replace(/^org\.branding\./, "org.branding."));
        return resolved !== undefined && resolved !== null && resolved !== "" ? resolved : value.fallback;
      }
      return value;
    };

    const colors = tokens.colors || {};
    for (const key of Object.keys(colors)) vars[THEME_TOKEN_PREFIX + "color-" + key.replace(/_/g, "-")] = String(resolveTokenValue(colors[key]) || "");
    const fonts = tokens.fonts || {};
    for (const key of Object.keys(fonts)) vars[THEME_TOKEN_PREFIX + "font-" + key.replace(/_/g, "-")] = String(resolveTokenValue(fonts[key]) || "");
    const spacing = tokens.spacing || {};
    for (const key of Object.keys(spacing)) vars[THEME_TOKEN_PREFIX + "space-" + key.replace(/_/g, "-")] = String(resolveTokenValue(spacing[key]) || "");

    // The total's look, for widgets that draw their own rows.
    const total = theme && theme.type_styles && theme.type_styles.total;
    const totalFont = (total && (total.font || total)) || {};
    if (totalFont.family) vars["--fm-total-font"] = String(totalFont.family);
    if (totalFont.weight) vars["--fm-total-weight"] = String(totalFont.weight);
    if (Number(totalFont.size_pt) > 0) vars["--fm-total-size"] = Number(totalFont.size_pt) + "pt";
    if (totalFont.color) vars["--fm-total-color"] = String(totalFont.color);

    // Convenience aliases used throughout templates.
    if (vars["--fm-color-primary"]) vars["--fm-primary"] = vars["--fm-color-primary"];
    if (vars["--fm-color-accent"]) vars["--fm-accent"] = vars["--fm-color-accent"];
    if (vars["--fm-color-text"]) vars["--fm-text"] = vars["--fm-color-text"];
    if (vars["--fm-font-body"]) vars["--fm-body-font"] = vars["--fm-font-body"];
    if (vars["--fm-font-display"]) vars["--fm-display-font"] = vars["--fm-font-display"];

    // A theme that sets a table header color (its own, or another of its colors) gets words that read on it, unless it
    // sets those too.
    if (vars["--fm-color-table-header"] && !vars["--fm-color-table-header-text"]) {
      const named = /^var\((--[a-z0-9-]+)\)$/i.exec(vars["--fm-color-table-header"].trim());
      vars["--fm-color-table-header-text"] = readableOn(named ? vars[named[1]] : vars["--fm-color-table-header"]);
    }

    const overrides = ctx.overrides || {};
    for (const key of Object.keys(overrides)) {
      const name = key.startsWith("--") ? key : THEME_TOKEN_PREFIX + key.replace(/_/g, "-");
      vars[name] = String(overrides[key]);
    }
    return vars;
  }

  function themeCssText(vars, selector) {
    const lines = Object.keys(vars || {}).map((name) => "  " + name + ": " + vars[name] + ";");
    return (selector || ":root") + " {\n" + lines.join("\n") + "\n}";
  }

  // ---------------------------------------------------------------------------
  // Theme page layout
  //
  // A theme owns how pages are laid out: each page design (page master) sets
  // its margins (content_inset), its orientation, and its artwork (chrome),
  // and artwork can claim space so content stays clear of it. Rendering lays a
  // document out with its theme (applyThemeLayout): the header/body/footer
  // regions of every page are placed inside the theme's margins on the theme's
  // paper. Templates' own region frames are used only when there is no theme,
  // so the same template reflows when its theme changes. The editor, previews,
  // the PDF and agents all read layout from here; nothing else decides margins.
  // ---------------------------------------------------------------------------

  /** The portrait letter page theme artwork is drawn for unless a design names another. */
  const ARTWORK_DESIGN_PAPER = { w_pt: 612, h_pt: 792 };
  const PAGE_SIDES = ["top", "right", "bottom", "left"];

  /**
   * The page design for a page role. A variant design switched off
   * (enabled === false) is skipped, so those pages get the default design.
   */
  function pageMasterForRole(theme, role) {
    const masters = (theme && theme.page_masters) || [];
    let fallback = null;
    for (const master of masters) {
      if (!isObject(master) || master.enabled === false) continue;
      const match = master.match || {};
      if (match.role === role) return master;
      if (match.role === "*" || match.role === undefined) fallback = fallback || master;
    }
    return fallback;
  }

  /** The page design a page gets: its explicit master_ref ("none" = no artwork), else by its role. */
  function pageMasterForPage(theme, page) {
    const ref = String((page && page.master_ref) || "").trim();
    if (ref === "none") return null;
    if (ref) {
      const explicit = ((theme && theme.page_masters) || []).find((master) => isObject(master) && master.enabled !== false && String(master.id || "") === ref);
      if (explicit) return explicit;
    }
    return pageMasterForRole(theme, (page && page.role) || "body");
  }

  /** Whether a theme lays pages out (has at least one page design). */
  function themeHasLayout(theme) {
    return Boolean(theme && Array.isArray(theme.page_masters) && theme.page_masters.some(isObject));
  }

  function finiteNumber(value) {
    if (value === undefined || value === null || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  /** A design's own margins: content_inset, then the theme's page-margin tokens, then 1 in. */
  function designMargins(theme, master) {
    const inset = (master && master.content_inset) || {};
    const spacing = (theme && theme.tokens && theme.tokens.spacing) || {};
    const all = finiteNumber(spacing.page_margin_pt);
    const out = {};
    for (const side of PAGE_SIDES) {
      const value = [finiteNumber(inset[side]), finiteNumber(spacing["page_margin_" + side + "_pt"]), all].find((item) => item !== null);
      out[side] = value === undefined ? 72 : Math.max(0, value);
    }
    return out;
  }

  /** The paper a page gets: the design's orientation (portrait | landscape), else the document's own. */
  function pagePaperFor(doc, master) {
    const base = paperDimensions(doc || {});
    const orientation = master && (master.orientation === "landscape" || master.orientation === "portrait") ? master.orientation : "";
    if (base.fill || !orientation) return { w_pt: base.w_pt, h_pt: base.h_pt, orientation: base.w_pt > base.h_pt ? "landscape" : "portrait" };
    const short = Math.min(base.w_pt, base.h_pt);
    const long = Math.max(base.w_pt, base.h_pt);
    return orientation === "landscape" ? { w_pt: long, h_pt: short, orientation } : { w_pt: short, h_pt: long, orientation };
  }

  /**
   * Artwork drawn for one paper placed on another (a portrait design on a
   * landscape page): a piece flush with an edge stays on that edge, a piece
   * touching both opposite edges stretches between them, a piece much nearer
   * one edge keeps its distance from it, and anything else keeps its
   * proportional position at its own size.
   */
  function fitArtworkToPaper(nodes, from, to) {
    const list = Array.isArray(nodes) ? nodes : [];
    if (!from || !to || (Math.abs(from.w_pt - to.w_pt) < 0.5 && Math.abs(from.h_pt - to.h_pt) < 0.5)) return list;
    const axis = (start, size, fromSize, toSize) => {
      const atStart = start <= 1;
      const atEnd = start + size >= fromSize - 1;
      if (atStart && atEnd) return { start, size: Math.max(1, toSize - start - (fromSize - start - size)) };
      if (atEnd) return { start: toSize - (fromSize - start), size };
      if (atStart) return { start, size };
      const fromEnd = fromSize - start - size;
      if (start < fromEnd / 2) return { start, size };
      if (fromEnd < start / 2) return { start: toSize - fromEnd - size, size };
      return { start: (start + size / 2) * toSize / fromSize - size / 2, size };
    };
    return list.map((node) => {
      if (!isObject(node) || !isObject(node.frame)) return node;
      const frame = node.frame;
      const x = axis(Number(frame.x) || 0, Number(frame.w) || 0, from.w_pt, to.w_pt);
      const y = axis(Number(frame.y) || 0, Number(frame.h) || 0, from.h_pt, to.h_pt);
      return Object.assign({}, node, { frame: Object.assign({}, frame, { x: x.start, w: x.size, y: y.start, h: y.size }) });
    });
  }

  /**
   * The page edges a piece of artwork is flush with, and how far in from each
   * it reaches (the space content would give up to keep clear of it there).
   */
  function artworkEdges(frame, paper, gap) {
    const x = Number(frame.x) || 0; const y = Number(frame.y) || 0;
    const w = Number(frame.w) || 0; const h = Number(frame.h) || 0;
    const edges = [];
    if (y <= 1) edges.push({ side: "top", need: y + h + gap, depth: (y + h) / paper.h_pt });
    if (y + h >= paper.h_pt - 1) edges.push({ side: "bottom", need: paper.h_pt - y + gap, depth: (paper.h_pt - y) / paper.h_pt });
    if (x <= 1) edges.push({ side: "left", need: x + w + gap, depth: 1.3 * (x + w) / paper.w_pt });
    if (x + w >= paper.w_pt - 1) edges.push({ side: "right", need: paper.w_pt - x + gap, depth: 1.3 * (paper.w_pt - x) / paper.w_pt });
    return edges;
  }

  /**
   * The side a piece of artwork claims when its design keeps content clear of
   * artwork: of the page edges it is flush with, the one it reaches least far
   * in from, with the top and bottom preferred over the sides (content reads
   * down the page): a left rail claims the left, a corner triangle the top or
   * bottom, a header bar the top. Artwork flush with no edge claims nothing.
   * `claimed` is what the design's larger pieces already claim: a piece that
   * fits inside one of those claims takes that side and costs nothing more, so
   * pieces stacked in one corner never squeeze content from two sides (a
   * landscape cover's triangles).
   */
  function autoArtworkClaim(frame, paper, claimed, gap) {
    const options = artworkEdges(frame, paper, gap || 0);
    if (claimed) {
      const free = options.find((edge) => claimed[edge.side] >= edge.need - 0.5);
      if (free) return [free.side];
    }
    options.sort((a, b) => a.depth - b.depth);
    return options.length && options[0].depth < 0.5 ? [options[0].side] : [];
  }

  /**
   * Space a design's artwork claims, so content stays clear of it by the
   * design's artwork gap (layout.artwork_gap_pt, default 18 pt). A chrome node's
   * props.claim names its side(s) ("none" claims nothing); otherwise, unless the
   * design turns it off (layout.clear_artwork === false), artwork flush with a
   * page edge claims that edge (autoArtworkClaim), the largest pieces first.
   */
  function artworkClaims(chrome, paper, gap, clearArtwork) {
    const claims = { top: 0, right: 0, bottom: 0, left: 0 };
    const claim = (frame, side) => {
      const x = Number(frame.x) || 0; const y = Number(frame.y) || 0;
      const w = Number(frame.w) || 0; const h = Number(frame.h) || 0;
      if (side === "top") claims.top = Math.max(claims.top, y + h + gap);
      if (side === "bottom") claims.bottom = Math.max(claims.bottom, paper.h_pt - y + gap);
      if (side === "left") claims.left = Math.max(claims.left, x + w + gap);
      if (side === "right") claims.right = Math.max(claims.right, paper.w_pt - x + gap);
    };
    const automatic = [];
    for (const node of chrome || []) {
      if (!isObject(node) || node.visible === false) continue;
      const named = node.props && node.props.claim;
      const frame = node.frame || {};
      if (named === "none") continue;
      if (named) { for (const side of (Array.isArray(named) ? named : [named])) claim(frame, side); continue; }
      if (clearArtwork) automatic.push(frame);
    }
    const area = (frame) => (Number(frame.w) || 0) * (Number(frame.h) || 0);
    automatic.sort((a, b) => area(b) - area(a));
    for (const frame of automatic) for (const side of autoArtworkClaim(frame, paper, claims, gap)) claim(frame, side);
    return claims;
  }

  /**
   * The layout a theme gives one page: { master, paper: { w_pt, h_pt },
   * orientation, margins: { top, right, bottom, left }, claims, chrome }.
   * Margins are the design's own, widened wherever its artwork claims space;
   * chrome is the design's artwork placed for this page's paper. A page with
   * master_ref "none" has no artwork but keeps its role's margins and paper.
   */
  function themePageLayout(theme, page, doc) {
    const pageRef = page || { role: "body" };
    const master = pageMasterForPage(theme, pageRef);
    const layoutMaster = master || pageMasterForRole(theme, pageRef.role || "body");
    const paper = pagePaperFor(doc, layoutMaster);
    const designPaper = layoutMaster && isObject(layoutMaster.design_paper) && Number(layoutMaster.design_paper.w_pt) > 0
      ? { w_pt: Number(layoutMaster.design_paper.w_pt), h_pt: Number(layoutMaster.design_paper.h_pt) || ARTWORK_DESIGN_PAPER.h_pt }
      : ARTWORK_DESIGN_PAPER;
    const chrome = master ? fitArtworkToPaper(master.chrome, designPaper, paper) : [];
    const gapValue = finiteNumber(layoutMaster && layoutMaster.layout && layoutMaster.layout.artwork_gap_pt);
    const clearArtwork = !(layoutMaster && layoutMaster.layout && layoutMaster.layout.clear_artwork === false);
    const claims = artworkClaims(chrome, paper, gapValue === null ? 18 : Math.max(0, gapValue), clearArtwork);
    const base = designMargins(theme, layoutMaster);
    const margins = {};
    for (const side of PAGE_SIDES) margins[side] = Math.round(Math.max(base[side], claims[side]) * 100) / 100;
    // Never let margins swallow the page: keep at least 72 pt of content each way.
    const squeeze = (a, b, size) => {
      const over = margins[a] + margins[b] - (size - 72);
      if (over > 0) { margins[a] = Math.max(0, margins[a] - over / 2); margins[b] = Math.max(0, margins[b] - over / 2); }
    };
    squeeze("left", "right", paper.w_pt);
    squeeze("top", "bottom", paper.h_pt);
    return { master, paper: { w_pt: paper.w_pt, h_pt: paper.h_pt }, orientation: paper.orientation, margins, claims, chrome };
  }

  /** The margins a theme gives pages of `role` (themePageLayout's, for callers without a page). */
  function themePageMargins(theme, role, doc) {
    return themePageLayout(theme, { role: role || "body" }, doc || null).margins;
  }

  /** Frame box of a header/body/footer page region for the given margins. */
  function pageRegionBox(region, margins, paper) {
    const width = Math.max(72, paper.w_pt - margins.left - margins.right);
    const name = String(region || "");
    if (name.indexOf("header") === 0) return { x: margins.left, y: Math.max(12, margins.top / 3), w: width, h: Math.max(24, margins.top / 2 - 6) };
    if (name.indexOf("footer") === 0) return { x: margins.left, y: paper.h_pt - Math.max(42, margins.bottom * 0.75), w: width, h: Math.max(24, margins.bottom / 2 - 6) };
    return { x: margins.left, y: margins.top, w: width, h: Math.max(72, paper.h_pt - margins.top - margins.bottom) };
  }

  /**
   * A document laid out by its theme. Every page gets `layout` (themePageLayout:
   * paper, orientation, margins) and its page regions are placed inside the
   * margins; chains' continuation pages get the body margins. Returns the
   * document itself when the theme has no page designs, the document is a view
   * or fluid, or its style is switched off (metadata.theme_disabled). Pure: the
   * input is never changed; untouched nodes are shared, not copied.
   */
  /**
   * Pages cut to a size of their own (a postcard, a slide, a pop-up over one): from a theme they take colors, fonts and
   * text styles only. Its page designs, margins and artwork are drawn for letter paper.
   */
  function ownPages(doc) {
    const settings = (doc && doc.settings) || {};
    if (settings.print) return true;
    const size = settings.paper && settings.paper.size;
    return size === "slide" || size === "slide_4_3" || (Array.isArray(doc && doc.pages) && doc.pages.some((page) => isObject(page) && isObject(page.popup)));
  }

  function applyThemeLayout(doc, theme) {
    if (!doc || doc.kind === "view" || !Array.isArray(doc.pages) || !themeHasLayout(theme)) return doc;
    if (doc.metadata && doc.metadata.theme_disabled === true) return doc;
    if (paperDimensions(doc).fill) return doc;
    if (ownPages(doc)) return doc;
    const placeRegions = (nodes, layout) => {
      let changed = false;
      const out = (nodes || []).map((node) => {
        if (!isObject(node)) return node;
        const region = node.type === "frame" && node.props && node.props.page_region;
        if (region) {
          changed = true;
          return Object.assign({}, node, { frame: Object.assign({}, node.frame || {}, pageRegionBox(region, layout.margins, layout.paper)) });
        }
        if (Array.isArray(node.children) && node.children.length) {
          const children = placeRegions(node.children, layout);
          if (children !== node.children) { changed = true; return Object.assign({}, node, { children }); }
        }
        return node;
      });
      return changed ? out : nodes;
    };
    const next = Object.assign({}, doc);
    next.pages = doc.pages.map((page) => {
      if (!isObject(page)) return page;
      const layout = themePageLayout(theme, page, doc);
      return Object.assign({}, page, {
        layout: { w_pt: layout.paper.w_pt, h_pt: layout.paper.h_pt, orientation: layout.orientation, margins_pt: layout.margins },
        children: placeRegions(page.children, layout)
      });
    });
    const defaultLayout = themePageLayout(theme, { role: "body" }, doc);
    next.settings = Object.assign({}, doc.settings || {}, {
      paper: Object.assign({}, (doc.settings && doc.settings.paper) || {}, { orientation: defaultLayout.orientation })
    });
    if (isObject(doc.chains)) {
      next.chains = {};
      for (const id of Object.keys(doc.chains)) {
        const chain = doc.chains[id];
        if (!isObject(chain)) { next.chains[id] = chain; continue; }
        const pageDefaults = chain.page_defaults || {};
        const margins = themePageLayout(theme, { role: pageDefaults.role || "body" }, doc).margins;
        next.chains[id] = Object.assign({}, chain, { page_defaults: Object.assign({}, pageDefaults, { margins_pt: margins }) });
      }
    }
    next.metadata = Object.assign({}, doc.metadata || {}, { theme_layout: true });
    return next;
  }

  /** A document's paper once its theme lays it out (the default design's orientation). */
  function documentPaper(doc, theme) {
    return paperDimensions(applyThemeLayout(doc, theme) || doc || {});
  }

  /** The paper of one page: a presentation pop-up's own size, a laid-out page's (applyThemeLayout), else the document's. */
  function pagePaper(doc, page) {
    const popup = page && page.popup;
    if (popup && Number(popup.w_pt) > 0 && Number(popup.h_pt) > 0) {
      const paper = paperDimensions(doc || {}), fit = (value, whole) => Math.round(Math.max(120, Math.min(whole, Number(value))));
      return { w_pt: fit(popup.w_pt, paper.w_pt), h_pt: fit(popup.h_pt, paper.h_pt) };
    }
    const layout = page && page.layout;
    if (layout && Number(layout.w_pt) > 0 && Number(layout.h_pt) > 0) return { w_pt: Number(layout.w_pt), h_pt: Number(layout.h_pt) };
    return paperDimensions(doc || {});
  }

  // ---------------------------------------------------------------------------
  // Params & outputs
  // ---------------------------------------------------------------------------

  const PARAM_TYPES = ["string", "text", "number", "currency", "percent", "date", "datetime", "boolean", "email", "phone", "address", "select", "multi_select", "media", "signature_request", "list", "object", "entity", "pricebook_line", "measurements", "payment_schedule"];
  const OUTPUT_TYPES = ["signature", "payment", "select", "form_values", "value"];

  function paramDefaultValue(def) {
    if (!def) return null;
    if (def.default !== undefined) return deepClone(def.default);
    switch (def.type) {
      case "number": case "currency": case "percent": return 0;
      case "boolean": return false;
      case "list": case "multi_select": return [];
      case "object": case "address": return {};
      default: return null;
    }
  }

  function missingRequiredParams(paramDefs, values) {
    const missing = [];
    const defs = paramDefs || {};
    for (const key of Object.keys(defs)) {
      const def = defs[key];
      if (!def || !def.required) continue;
      const value = values ? values[key] : undefined;
      const empty = value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
      if (empty) missing.push(key);
    }
    return missing;
  }

  /** Type-aware check that a recorded output value actually satisfies its
   *  definition — a bare {} or empty string never counts as a signature or
   *  payment, regardless of which surface recorded it. */
  function outputValueSatisfies(def, value) {
    if (value === null || value === undefined) return false;
    if (isObject(value) && value.status === "pending") return false;
    const type = (def && def.type) || "";
    if (type === "signature") {
      if (!isObject(value)) return false;
      const name = String(value.text || value.signer_name || "").trim();
      const image = String(value.image_data || value.imageData || "").trim();
      return Boolean(name || image);
    }
    if (type === "payment") {
      if (!isObject(value)) return false;
      const amount = Number(value.amount_cents);
      return Boolean(String(value.payment_id || "").trim()
        || String(value.payment_method || value.method || "").trim()
        || (Number.isFinite(amount) && amount > 0));
    }
    if (type === "select") {
      if (typeof value === "string") return value.trim().length > 0;
      if (Array.isArray(value)) return value.length > 0;
      if (isObject(value)) {
        if (String(value.value ?? value.id ?? value.option_id ?? "").trim()) return true;
        // Selection-group picks: { selections: {...} } / { selected_ids: [] }
        // envelopes or a bare { group_id: item_id } map all count once any
        // pick beyond bookkeeping keys exists.
        if (isObject(value.selections) && Object.keys(value.selections).length) return true;
        if (Array.isArray(value.selected_ids) && value.selected_ids.length) return true;
        return Object.keys(value).some((key) => !["recorded_at", "evidence", "status", "selections", "selected_ids"].includes(key));
      }
      return Boolean(value);
    }
    if (type === "form_values") {
      if (!isObject(value)) return Boolean(value);
      // recorded_at / evidence are stamped onto every object output — they do
      // not count as submitted form content.
      return Object.keys(value).some((key) => key !== "recorded_at" && key !== "evidence");
    }
    return true;
  }

  function requiredOutputsSatisfied(outputDefs, outputValues, gate) {
    const defs = outputDefs || {};
    const values = outputValues || {};
    for (const key of Object.keys(defs)) {
      const def = defs[key];
      if (!def) continue;
      const requiredForGate = gate ? def.required_for === gate : Boolean(def.required || def.required_for === 'signed');
      if (!requiredForGate) continue;
      if (!outputValueSatisfies(def, values[key])) return false;
    }
    return true;
  }

  /**
   * A document's progress at a glance, for lists and headers: Completed once
   * it is signed and paid (or the engine says so), else Signed or Paid, else
   * its delivery status (Viewed, Sent, Draft...). Returns a status key.
   */
  function documentProgress(doc) {
    const d = isObject(doc) ? doc : {};
    const status = String(d.status || "").trim().toLowerCase() || "draft";
    if (status === "completed") return "completed";
    const defs = isObject(d.output_defs) ? d.output_defs : {};
    const values = isObject(d.outputs) ? d.outputs : {};
    let signed = status === "signed";
    let paid = false;
    for (const key of Object.keys(defs)) {
      const def = defs[key];
      if (!def || !outputValueSatisfies(def, values[key])) continue;
      if (def.type === "signature") signed = true;
      if (def.type === "payment") paid = true;
    }
    if (signed && paid) return "completed";
    if (signed) return "signed";
    if (paid) return "paid";
    return status;
  }

  // ---------------------------------------------------------------------------
  // Validation
  // ---------------------------------------------------------------------------

  function validateDocument(doc) {
    const errors = [];
    const push = (path, message) => errors.push({ path, message });

    if (!isObject(doc)) return { ok: false, errors: [{ path: "", message: (globalThis.PlatformLanguage?.text("doc-model","m_86b25bb1b4250e","Document must be an object") ?? "Document must be an object") }] };
    if (doc.schema_version !== SCHEMA_VERSION) push("schema_version", "Unsupported schema_version: " + doc.schema_version);
    if (!DOCUMENT_KINDS.includes(doc.kind)) push("kind", "Unknown document kind: " + doc.kind);
    if (doc.kind === "document" && !Array.isArray(doc.pages)) push("pages", "Paged documents require a pages array");
    if (doc.kind === "view" && !isObject(doc.root)) push("root", "View documents require a root node");

    const seen = new Set();
    if (Array.isArray(doc.pages)) {
      for (let i = 0; i < doc.pages.length; i += 1) {
        const page = doc.pages[i];
        if (!page.id) push("pages." + i + ".id", "Page is missing an id");
        else if (seen.has(page.id)) push("pages." + i + ".id", "Duplicate id: " + page.id);
        else seen.add(page.id);
      }
    }

    walkNodes(doc, (node, ctx) => {
      const at = ctx.path.join(".");
      if (!node.id) push(at + ".id", "Node is missing an id");
      else if (seen.has(node.id)) push(at + ".id", "Duplicate id: " + node.id);
      else seen.add(node.id);
      if (!NODE_TYPES.includes(node.type)) push(at + ".type", "Unknown node type: " + node.type);
      if (!isObject(node.frame)) push(at + ".frame", "Node is missing a frame");
      else {
        for (const dim of ["x", "y", "w", "h"]) {
          const value = node.frame[dim];
          if (typeof value !== "number" && value !== "auto") push(at + ".frame." + dim, "frame." + dim + " must be a number (or 'auto')");
        }
        if (node.frame.position !== undefined) {
          if (!isObject(node.frame.position)) push(at + ".frame.position", "frame.position must be an object");
          else if (node.frame.position.x !== undefined) {
            const xPosition = node.frame.position.x;
            if (!isObject(xPosition)) push(at + ".frame.position.x", "frame.position.x must be an object");
            else {
              if (!HORIZONTAL_POSITION_UNITS.includes(xPosition.unit)) push(at + ".frame.position.x.unit", "unit must be 'percent' or 'px'");
              if (!HORIZONTAL_POSITION_ANCHORS.includes(xPosition.anchor)) push(at + ".frame.position.x.anchor", "anchor must be 'left', 'center', or 'right'");
              if (typeof xPosition.value !== "number" || !Number.isFinite(xPosition.value)) push(at + ".frame.position.x.value", "value must be a finite number");
            }
          }
        }
        if (node.frame.responsive !== undefined) {
          if (!isObject(node.frame.responsive)) push(at + ".frame.responsive", "frame.responsive must be an object");
          else {
            if (!RESPONSIVE_RESIZE_MODES.includes(node.frame.responsive.mode)) push(at + ".frame.responsive.mode", "mode must be 'auto' or 'manual'");
            if (!RESPONSIVE_SIZE_UNITS.includes(node.frame.responsive.width)) push(at + ".frame.responsive.width", "width must be 'percent' or 'fixed'");
            if (!RESPONSIVE_HEIGHT_MODES.includes(node.frame.responsive.height)) push(at + ".frame.responsive.height", "height must be 'proportional' or 'fixed'");
          }
        }
      }
      if (node.type === "widget") {
        const ref = node.props && node.props.widget;
        if (!ref || typeof ref !== "string" || !/^[a-z0-9_.-]+@\d+$/.test(ref)) push(at + ".props.widget", "Widget nodes require a widget reference like 'doc.line_items@1'");
      }
      if (node.type === "component_ref") {
        const detached = Boolean(node.props && node.props.detached);
        if (!detached && !(node.props && typeof node.props.component === "string" && node.props.component)) {
          push(at + ".props.component", "component_ref nodes require a component name (or detached:true with children)");
        }
      }
      if (node.type === "repeater") {
        if (!(node.props && node.props.component)) push(at + ".props.component", "repeater nodes require a component name");
        if (!(node.props && node.props.source)) push(at + ".props.source", "repeater nodes require a source expression");
      }
      if (node.anchor !== undefined && node.anchor !== null) {
        const anchor = node.anchor;
        const valid = typeof anchor === "string" ? ANCHOR_KINDS.includes(anchor) : isObject(anchor) && Boolean(anchor.to_block);
        if (!valid) push(at + ".anchor", "anchor must be 'page' | 'flow' | 'inline' | { to_block, offset?, wrap? }");
      }
      // props.link (additive, contracts §10): any node may carry a link the
      // renderer turns into an anchor. Soft shape check only — unknown extra
      // keys are tolerated so hosts can annotate.
      if (node.props && node.props.link !== undefined && node.props.link !== null) {
        const link = node.props.link;
        const linkOk = isObject(link) &&
          (link.href === undefined || typeof link.href === "string") &&
          (link.page === undefined || typeof link.page === "string") &&
          (link.target === undefined || link.target === "_self" || link.target === "_blank");
        if (!linkOk) push(at + ".props.link", "link must be { href?, page?, target? } (target '_self' | '_blank')");
      }
      const mayHaveChildren = node.type === "frame" || node.type === "repeater" || (node.type === "component_ref" && node.props && node.props.detached);
      if (!mayHaveChildren && Array.isArray(node.children) && node.children.length) {
        push(at + ".children", "Only frame, repeater, and detached component_ref nodes may have children");
      }
      if (node.bind) {
        for (const key of ["if"]) {
          const expr = node.bind[key];
          if (typeof expr === "string" && expr && !hasInterpolation(expr)) {
            try {
              parseExpression(expr);
            } catch (error) {
              push(at + ".bind." + key, "Invalid expression: " + error.message);
            }
          }
        }
        if (node.bind.props && isObject(node.bind.props)) {
          for (const prop of Object.keys(node.bind.props)) {
            const raw = node.bind.props[prop];
            if (typeof raw === "string" && hasInterpolation(raw)) {
              try {
                let match;
                INTERPOLATION_PATTERN.lastIndex = 0;
                while ((match = INTERPOLATION_PATTERN.exec(raw))) parseExpression(match[1].trim());
              } catch (error) {
                push(at + ".bind.props." + prop, "Invalid expression: " + error.message);
              }
            }
          }
        }
      }
    });

    const params = doc.params || {};
    for (const key of Object.keys(params)) {
      const def = params[key];
      if (!def || !PARAM_TYPES.includes(def.type)) push("params." + key, "Unknown param type: " + (def && def.type));
    }
    const outputs = doc.outputs || {};
    for (const key of Object.keys(outputs)) {
      const def = outputs[key];
      if (!def || !OUTPUT_TYPES.includes(def.type)) push("outputs." + key, "Unknown output type: " + (def && def.type));
    }

    const computed = doc.computed || {};
    for (const key of Object.keys(computed)) {
      try {
        parseExpression(String(computed[key]));
      } catch (error) {
        push("computed." + key, "Invalid expression: " + error.message);
      }
    }

    const components = doc.components || {};
    for (const name of Object.keys(components)) {
      const def = components[name];
      if (!isObject(def) || !isObject(def.root)) push("components." + name, "Component definitions require a root node");
    }
    const chains = doc.chains || {};
    for (const name of Object.keys(chains)) {
      if (!isObject(chains[name])) push("chains." + name, "Chain definitions must be objects");
    }
    // An assembly with no parts left is simply gone; one with some parts must
    // still have every part it requires.
    if (isObject(doc.assemblies)) {
      const parts = assemblyParts(doc, null, []);
      for (const id of Object.keys(doc.assemblies)) {
        const entry = doc.assemblies[id];
        if (!isObject(entry) || !entry.type) { push("assemblies." + id, "Assemblies require a type"); continue; }
        const own = parts.filter((part) => part.assembly === id);
        if (!own.length) continue;
        for (const gap of assemblyMissingParts(entry, own)) {
          push("assemblies." + id, "Missing required part: " + gap.role + (gap.key ? " (" + gap.key + ")" : ""));
        }
      }
    }

    return { ok: errors.length === 0, errors };
  }

  /** Collect widget references used by a document: [{ id, version, node_id }]. */
  function widgetRefs(doc) {
    const refs = [];
    walkNodes(doc, (node) => {
      if (node.type !== "widget") return;
      const ref = node.props && node.props.widget;
      if (typeof ref !== "string") return;
      const at = ref.lastIndexOf("@");
      refs.push({ id: at === -1 ? ref : ref.slice(0, at), version: at === -1 ? 1 : Number(ref.slice(at + 1)) || 1, node_id: node.id });
    });
    return refs;
  }

  // ---------------------------------------------------------------------------
  // Geometry (shared by editor + renderer hit-testing)
  // ---------------------------------------------------------------------------

  function degToRad(deg) {
    return (deg * Math.PI) / 180;
  }

  function rotatePoint(px, py, cx, cy, deg) {
    const rad = degToRad(deg);
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const dx = px - cx;
    const dy = py - cy;
    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
  }

  /** Axis-aligned bounding box of a (possibly rotated) frame. */
  function frameBounds(frame) {
    const w = typeof frame.w === "number" ? frame.w : 0;
    const h = typeof frame.h === "number" ? frame.h : 0;
    const rotation = frame.rotation || 0;
    if (!rotation) return { x: frame.x, y: frame.y, w, h };
    const cx = frame.x + w / 2;
    const cy = frame.y + h / 2;
    const corners = [
      rotatePoint(frame.x, frame.y, cx, cy, rotation),
      rotatePoint(frame.x + w, frame.y, cx, cy, rotation),
      rotatePoint(frame.x + w, frame.y + h, cx, cy, rotation),
      rotatePoint(frame.x, frame.y + h, cx, cy, rotation)
    ];
    const xs = corners.map((c) => c.x);
    const ys = corners.map((c) => c.y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    return { x: round2(minX), y: round2(minY), w: round2(Math.max(...xs) - minX), h: round2(Math.max(...ys) - minY) };
  }

  function rectsIntersect(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  function pointInFrame(px, py, frame) {
    const rotation = frame.rotation || 0;
    let x = px;
    let y = py;
    if (rotation) {
      const cx = frame.x + (frame.w || 0) / 2;
      const cy = frame.y + (frame.h || 0) / 2;
      const p = rotatePoint(px, py, cx, cy, -rotation);
      x = p.x;
      y = p.y;
    }
    return x >= frame.x && x <= frame.x + (frame.w || 0) && y >= frame.y && y <= frame.y + (frame.h || 0);
  }

  // ---------------------------------------------------------------------------
  // Style helpers (shared CSS mapping — renderer is the primary consumer, the
  // editor uses the same mapping for parity between canvas and output)
  // ---------------------------------------------------------------------------

  function fillToCss(fill) {
    if (!fill) return "";
    if (typeof fill === "string") return fill;
    if (fill.type === "solid" || !fill.type) return fill.color || "";
    // Image fills (contracts §10) cannot be expressed as a single CSS string —
    // the renderer paints them (background-image / SVG pattern). CSS-string
    // callers get the declared fallback color so nothing breaks.
    if (fill.type === "image") return fill.fallback_color || "";
    if (fill.type === "linear") {
      const stops = (fill.stops || []).map((s) => s.color + " " + (s.at !== undefined ? s.at * 100 + "%" : "")).join(", ");
      return "linear-gradient(" + (fill.angle_deg !== undefined ? fill.angle_deg + "deg" : "180deg") + ", " + stops + ")";
    }
    if (fill.type === "radial") {
      const stops = (fill.stops || []).map((s) => s.color + " " + (s.at !== undefined ? s.at * 100 + "%" : "")).join(", ");
      return "radial-gradient(circle, " + stops + ")";
    }
    return "";
  }

  function filtersToCss(filters) {
    if (!filters) return "";
    const parts = [];
    if (filters.brightness !== undefined && filters.brightness !== 1) parts.push("brightness(" + filters.brightness + ")");
    if (filters.contrast !== undefined && filters.contrast !== 1) parts.push("contrast(" + filters.contrast + ")");
    if (filters.saturate !== undefined && filters.saturate !== 1) parts.push("saturate(" + filters.saturate + ")");
    if (filters.hue_rotate_deg) parts.push("hue-rotate(" + filters.hue_rotate_deg + "deg)");
    if (filters.grayscale) parts.push("grayscale(" + filters.grayscale + ")");
    if (filters.sepia) parts.push("sepia(" + filters.sepia + ")");
    if (filters.blur_px) parts.push("blur(" + filters.blur_px + "px)");
    if (filters.invert) parts.push("invert(" + filters.invert + ")");
    return parts.join(" ");
  }

  function fontToCss(font, baseFontPt) {
    if (!font) return {};
    const css = {};
    if (font.family) css["font-family"] = /[ ,]/.test(font.family) && !font.family.includes(",") ? '"' + font.family + '", sans-serif' : font.family;
    if (font.size_pt) css["font-size"] = font.size_pt + "pt";
    else if (baseFontPt) css["font-size"] = baseFontPt + "pt";
    if (font.weight) css["font-weight"] = String(font.weight);
    if (font.style) css["font-style"] = font.style;
    if (font.color) css.color = font.color;
    if (font.transform) css["text-transform"] = font.transform;
    return css;
  }

  /** Canonical responsive width contract for top-level website sections.
   * width_percent controls the share of the available website surface (after
   * editor rails/trays); max_width_px optionally caps that width. A missing
   * setting defaults to 100% capped at 1000px. Keeping this normalization in DocModel makes
   * editor chrome, drag handles, previews, and published rendering agree. */
  function normalizeSectionWidth(value) {
    const source = isObject(value) ? value : {};
    const percentValue = Number(source.width_percent);
    const maxValue = Number(source.max_width_px);
    return {
      width_percent: Math.round(Math.max(10, Math.min(100, Number.isFinite(percentValue) ? percentValue : 100)) * 10) / 10,
      max_enabled: source.max_enabled !== false,
      max_width_px: Math.round(Math.max(160, Math.min(3840, Number.isFinite(maxValue) ? maxValue : 1000)))
    };
  }

  // ---------------------------------------------------------------------------
  // Exports
  // ---------------------------------------------------------------------------

  return {
    SCHEMA_VERSION,
    NODE_TYPES,
    PAGE_ROLES,
    DOCUMENT_KINDS,
    PAPER_SIZES,
    EDITOR_PROFILES,
    LOCKABLE,
    OVERRIDE_OPS,
    PARAM_TYPES,
    OUTPUT_TYPES,
    ANCHOR_KINDS,
    HORIZONTAL_POSITION_UNITS,
    HORIZONTAL_POSITION_ANCHORS,
    RESPONSIVE_RESIZE_MODES,
    RESPONSIVE_SIZE_UNITS,
    RESPONSIVE_HEIGHT_MODES,

    generateId,
    deepClone,
    deepMerge,
    getPath,
    setPath,

    createDocument,
    createBlankDocument,
    createPage,
    tableColumnTotal,
    createNode,
    paperDimensions,

    documentRoots,
    walkNodes,
    findNode,
    findPage,
    keptWhole,
    keepFrameOnPage,
    settledFrame,
    settleLostNodes,
    insertNode,
    removeNode,
    collectIds,
    reassignIds,

    applyOverride,
    applyOverrides,
    overrideItemId,
    withOverrideIds,
    diffDocument,
    sameValue,

    parseExpression,
    evaluate,
    evaluateSafe,
    interpolate,
    hasInterpolation,
    formatters: FORMATTERS,
    expressionFunctions: EXPR_FUNCTIONS,

    buildScope,
    resolveBindings,
    bindingTarget,
    boundBlocksToTemplate,
    boundInputText,
    parseBoundInput,
    fingerprint,
    resolveStyleRef,
    availableStyleRefs,
    mergedComponents,
    instantiateComponent,

    resolveThemeTokens,
    themeCssText,
    readableOn,
    pageMasterForRole,
    pageMasterForPage,
    themeHasLayout,
    themePageLayout,
    themePageMargins,
    pageRegionBox,
    fitArtworkToPaper,
    applyThemeLayout,
    ownPages,
    pagePaper,
    documentPaper,

    paramDefaultValue,
    missingRequiredParams,
    requiredOutputsSatisfied,
    documentProgress,
    outputValueSatisfies,

    validateDocument,
    widgetRefs,

    nodePart,
    assemblyParts,
    assemblyMissingParts,
    partRemovalBlock,
    pruneAssemblies,
    PAPER_SIZES,

    degToRad,
    rotatePoint,
    frameBounds,
    rectsIntersect,
    pointInFrame,
    normalizeHorizontalPosition,
    horizontalPositionToLeft,
    horizontalPositionFromLeft,
    normalizeResponsiveResize,
    responsiveAutoRows,
    phoneStackPlan,
    slidePhonePlan,
    slideTextSizePt,
    phoneTextSizePt,
    isMobileViewSection,
    desktopViewSection,
    mobileViewSection,
    activeViewSections,
    mobilizeViewSection,
    createMobileViewSection,
    linkMobileVariantSources,
    normalizeViewHorizontalPositions,

    fillToCss,
    filtersToCss,
    fontToCss,
    normalizeSectionWidth
  };
});
