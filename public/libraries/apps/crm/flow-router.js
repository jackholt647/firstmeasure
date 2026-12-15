/**
 * The flow router: arrows between boards laid out in columns, drawn as a flowchart (docs/architecture/crm-overview.md,
 * "Pipeline boards"). Pure: it reads boxes and returns SVG path data, and never touches the page.
 *
 *   const plan = FirstMateFlowRouter.plan({ columns, edges })
 *     columns: [[boardId, ...], ...] left to right, each column's boards top to bottom.
 *     edges:   [{ from, to, color, weight: 'auto'|'manual'|'order', key }]
 *     -> { lanes, channel, gutter(i), ... }: how many lanes the bottom channel needs (its height, `channel`) and how
 *        wide the gutter left of column i must be, from the topology alone, so the layout can reserve them first.
 *   FirstMateFlowRouter.route(plan, { boxes, floor })
 *     boxes: { [boardId]: { l, t, r, b } } in one coordinate space; floor: the top of the bottom channel (stage boards
 *     end above it).
 *     -> { paths: [{ d, color, weight, from, to, role: 'direct'|'shoot'|'trunk' }], heads: [{ x, y, dir, color, to }] }
 *
 * Rules. An edge to the next column is direct: a straight line where the two boards overlap vertically, else an elbow
 * in the left part of the gutter; several boards in one column into one destination join a spine in the gutter and
 * share one line and head into it (a fan-in). Any other edge goes by bus: every edge to one destination shares a lane in the
 * bottom channel; each source drops into it (a short "shoot", no head) and one trunk runs along the lane, up a riser
 * in the gutter left of the destination and into it, with the only arrowhead. Lanes are ordered by destination column,
 * then by the destination's height in its column (lower ones deeper), and in a gutter a lower destination's riser is
 * nearer its column: then no trunk crosses another trunk. A board's shoots leave its bottom with the deepest lane
 * leftmost. Boards in one column joined by an edge get a short vertical arrow.
 *
 * Edge lanes. Nothing is reserved along the outer edges by default: the last column sits flush with the widget. A line
 * that must run along an outer edge (an opened hand-off going round to a level below) gets an edge lane:
 * edgeInset(n) is the room n such lines need (EDGE, plus LANE per extra line), by which the columns move inward only
 * while such a line exists, and carry({ from, to, index, under }) runs line `index` in its lane, never on a board's
 * border or the widget's edge, straight down across the seam and then along its own lane `under` px above the level
 * below.
 */
(function(root){
  'use strict';
  const LANE = 7, RISER = 6, R = 5, EDGE = 14;
  const num = (v) => Math.round(v * 10) / 10;

  function plan(input){
    const columns = (input?.columns || []).map((c) => (c || []).map(String));
    const col = new Map(), row = new Map();
    columns.forEach((c, i) => c.forEach((id, k) => { col.set(id, i); row.set(id, k); }));
    const edges = (input?.edges || []).filter((e) => e && col.has(String(e.from)) && col.has(String(e.to)) && String(e.from) !== String(e.to))
      .map((e) => ({ ...e, from: String(e.from), to: String(e.to) }));
    const kindOf = (e) => col.get(e.to) === col.get(e.from) + 1 ? 'direct' : col.get(e.to) === col.get(e.from) ? 'stack' : 'bus';
    for (const e of edges) e.route = kindOf(e);
    // A destination any edge reaches by bus takes all its edges by bus (one trunk, one head).
    const busDest = new Set(edges.filter((e) => e.route === 'bus').map((e) => e.to));
    for (const e of edges) if (busDest.has(e.to) && e.route === 'direct') e.route = 'bus';
    const order = [...busDest].sort((a, b) => col.get(a) - col.get(b) || row.get(a) - row.get(b));
    const lane = new Map(order.map((id, i) => [id, i]));
    const risers = new Map(), perColumn = columns.map(() => 0);
    for (const id of order) { const c = col.get(id); risers.set(id, { column: c, index: perColumn[c]++ }); }
    for (const r of risers.values()) r.of = perColumn[r.column];
    const lanes = order.length;
    // Risers into a column, and whether a fan-in needs a spine before it (its gutter widens by one lane).
    const intoColumn = (i) => perColumn[i] || 0;
    const spines = new Set();
    { const seen = new Map(); for (const e of edges) if (e.route === 'direct') { const k = `${col.get(e.from)}>${e.to}`; seen.set(k, (seen.get(k) || 0) + 1); if (seen.get(k) > 1) spines.add(col.get(e.to)); } }
    return {
      columns, edges, col, row, lane, risers, lanes,
      /** The bottom channel's height: room for every lane, nothing when there is none. */
      channel: lanes ? 12 + lanes * LANE : 0,
      /** The gutter left of column i: room for an elbow and every riser into that column. */
      gutter: (i) => 22 + intoColumn(i) * RISER + (spines.has(i) ? 6 : 0)
    };
  }

  const head = (x, y, dir, color, to) => ({ x: num(x), y: num(y), dir, color, to });
  /** A triangle for a head (SVG path data), its tip at (x, y). */
  function headPath(h){
    const s = 4.5, l = 7;
    if (h.dir === 'down') return `M${h.x - s},${h.y - l} L${h.x},${h.y} L${h.x + s},${h.y - l} Z`;
    if (h.dir === 'up') return `M${h.x - s},${h.y + l} L${h.x},${h.y} L${h.x + s},${h.y + l} Z`;
    return `M${h.x - l},${h.y - s} L${h.x},${h.y} L${h.x - l},${h.y + s} Z`;
  }
  const weightOf = (list) => list.some((e) => e.weight === 'auto') ? 'auto' : list.some((e) => e.weight === 'order') ? 'order' : 'manual';

  function route(p, { boxes, floor } = {}){
    const box = (id) => { const b = boxes?.[id]; return b ? { ...b, cx: (b.l + b.r) / 2, cy: (b.t + b.b) / 2, h: b.b - b.t } : null; };
    const paths = [], heads = [];
    const tall = (b) => b.h > 120;
    // Where a trunk enters its destination: low on a tall board (the order arrows use its middle), else its middle.
    const entryY = (b) => tall(b) ? b.b - 18 : b.cy;
    // A fan-in: two or more direct edges from one column into one destination.
    const fans = new Map();
    for (const e of p.edges) if (e.route === 'direct') { const k = `${p.col.get(e.from)}>${e.to}`; fans.set(k, [...(fans.get(k) || []), e]); }
    for (const list of fans.values()) {
      if (list.length < 2) continue;
      const d = box(list[0].to), from = list.map((e) => ({ e, a: box(e.from) })).filter((x) => x.a);
      if (!d || from.length < 2) continue;
      const riser = p.risers.get(list[0].to), sx = d.l - 12 - (riser ? riser.of * RISER : 0) ;
      const ys = from.map((x) => x.a.cy), top = Math.min(...ys), bottom = Math.max(...ys);
      const ty = Math.min(Math.max((top + bottom) / 2, d.t + 12), d.b - 12);
      for (const { e, a } of from) { e.fanned = true; paths.push({ d: `M${num(a.r)},${num(a.cy)} H${num(sx)}`, color: e.color, weight: e.weight, from: e.from, to: e.to, role: 'shoot', key: e.key }); }
      paths.push({ d: `M${num(sx)},${num(Math.min(top, ty))} V${num(Math.max(bottom, ty))} M${num(sx)},${num(ty)} H${num(d.l - 1)}`, color: list[0].color, weight: weightOf(list), from: from.map((x) => x.e.from).join(' '), to: list[0].to, role: 'trunk' });
      heads.push(head(d.l, ty, 'right', list[0].color, list[0].to));
    }
    // Direct edges, and boards stacked in one column.
    for (const e of p.edges) {
      if (e.fanned) continue;
      const a = box(e.from), b = box(e.to); if (!a || !b) continue;
      if (e.route === 'stack') {
        const downward = b.t >= a.b - 1, x = Math.max(Math.min(a.cx, b.cx), Math.max(a.l, b.l) + 12);
        const y1 = downward ? a.b : a.t, y2 = downward ? b.t - 1 : b.b + 1;
        paths.push({ d: `M${num(x)},${num(y1)} V${num(y2)}`, color: e.color, weight: e.weight, from: e.from, to: e.to, role: 'direct', key: e.key });
        heads.push(head(x, downward ? b.t : b.b, downward ? 'down' : 'up', e.color, e.to));
        continue;
      }
      if (e.route !== 'direct') continue;
      const top = Math.max(a.t, b.t), bottom = Math.min(a.b, b.b);
      if (bottom - top >= 16) {
        const want = !tall(b) ? b.cy : !tall(a) ? a.cy : (top + bottom) / 2;
        const y = Math.min(Math.max(want, top + 8), bottom - 8);
        paths.push({ d: `M${num(a.r)},${num(y)} H${num(b.l - 1)}`, color: e.color, weight: e.weight, from: e.from, to: e.to, role: 'direct', key: e.key });
        heads.push(head(b.l, y, 'right', e.color, e.to));
      } else {
        const x = a.r + 10, y1 = a.cy, y2 = b.cy, s = y2 > y1 ? 1 : -1;
        paths.push({ d: `M${num(a.r)},${num(y1)} H${num(x - R)} Q${num(x)},${num(y1)} ${num(x)},${num(y1 + s * R)} V${num(y2 - s * R)} Q${num(x)},${num(y2)} ${num(x + R)},${num(y2)} H${num(b.l - 1)}`, color: e.color, weight: e.weight, from: e.from, to: e.to, role: 'direct', key: e.key });
        heads.push(head(b.l, y2, 'right', e.color, e.to));
      }
    }
    // Buses: the shoots' ports on each source's bottom, deepest lane leftmost.
    const bus = p.edges.filter((e) => e.route === 'bus');
    const leaving = new Map();
    for (const e of bus) { if (!leaving.has(e.from)) leaving.set(e.from, new Set()); leaving.get(e.from).add(e.to); }
    const port = new Map();
    for (const [from, dests] of leaving) {
      const a = box(from); if (!a) continue;
      const list = [...dests].sort((x, y) => p.lane.get(y) - p.lane.get(x));
      const room = Math.max(0, a.r - a.l - 28), step = list.length > 1 ? Math.min(8, room / (list.length - 1)) : 0;
      list.forEach((to, i) => port.set(`${from}>${to}`, a.l + 14 + i * step));
    }
    const base = Number.isFinite(floor) ? floor : Math.max(0, ...Object.values(boxes || {}).map((b) => b.b));
    for (const [to, laneIndex] of p.lane) {
      const d = box(to); if (!d) continue;
      const mine = bus.filter((e) => e.to === to), y = base + 10 + laneIndex * LANE;
      const riser = p.risers.get(to), columnLeft = Math.min(...p.columns[riser.column].map((id) => box(id)?.l).filter(Number.isFinite));
      const rx = columnLeft - 8 - (riser.of - 1 - riser.index) * RISER, ey = entryY(d);
      const color = mine[0]?.color, weight = weightOf(mine);
      const xs = [];
      for (const e of mine) {
        const a = box(e.from); if (!a) continue;
        const x = port.get(`${e.from}>${to}`), s = rx >= x ? 1 : -1;
        xs.push(x + s * R);
        paths.push({ d: `M${num(x)},${num(a.b)} V${num(y - R)} Q${num(x)},${num(y)} ${num(x + s * R)},${num(y)}`, color: e.color || color, weight: e.weight, from: e.from, to, role: 'shoot', key: e.key });
      }
      if (!xs.length) continue;
      const left = Math.min(...xs), right = Math.max(...xs);
      // One side of the riser: one path with a rounded corner. Both sides: the lane through it, then the riser.
      const up = ey < y ? -1 : 1, corner = `${num(rx)},${num(y + up * R)} V${num(ey - up * R)} Q${num(rx)},${num(ey)} ${num(rx + R)},${num(ey)} H${num(d.l - 1)}`;
      let path;
      if (right <= rx) path = `M${num(left)},${num(y)} H${num(rx - R)} Q${num(rx)},${num(y)} ${corner}`;
      else if (left >= rx) path = `M${num(right)},${num(y)} H${num(rx + R)} Q${num(rx)},${num(y)} ${corner}`;
      else path = `M${num(left)},${num(y)} H${num(right)} M${num(rx)},${num(y)} V${num(ey - up * R)} Q${num(rx)},${num(ey)} ${num(rx + R)},${num(ey)} H${num(d.l - 1)}`;
      paths.push({ d: path, color, weight, from: mine.map((e) => e.from).join(' '), to, role: 'trunk' });
      heads.push(head(d.l, ey, 'right', color, to));
    }
    return { paths, heads };
  }

  /** The room n lines along an outer edge need: none without one. */
  const edgeInset = (n) => n > 0 ? EDGE + (n - 1) * LANE : 0;
  /** A line from `from`'s right side round the outer edge (lane `index`) and down into `to`, a board in a level below. */
  function carry({ from, to, index = 0, under = 10 }){
    const fy = (from.t + from.b) / 2, x = from.r + EDGE / 2 + index * LANE, y = to.t - under - index * LANE, cx = to.l + 24;
    return {
      x: num(x), y: num(y),
      d: `M${num(from.r)},${num(fy)} H${num(x - R)} Q${num(x)},${num(fy)} ${num(x)},${num(fy + R)} V${num(y - R)} Q${num(x)},${num(y)} ${num(x - R)},${num(y)} H${num(cx + R)} Q${num(cx)},${num(y)} ${num(cx)},${num(y + R)} V${num(to.t - 1)}`,
      head: head(cx, to.t, 'down')
    };
  }

  const api = Object.freeze({ plan, route, headPath, edgeInset, carry, LANE, RISER, EDGE });
  root.FirstMateFlowRouter = api;
})(typeof window !== 'undefined' ? window : globalThis);
