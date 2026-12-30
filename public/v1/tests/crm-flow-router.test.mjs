import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

// The flow router (public/libraries/apps/crm/flow-router.js, docs/architecture/crm-overview.md "Pipeline boards"):
// lanes and gutters from the topology, direct lines to the next column, one bus per destination with a single head,
// and no line to one destination crossing a line to another.
// node --test tests/crm-flow-router.test.mjs

const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../libraries/apps/crm/flow-router.js');
vm.runInThisContext(readFileSync(file, 'utf8'), { filename: file });
const router = globalThis.FirstMateFlowRouter;

/** Polylines from path data (M, H, V, L, Q: a curve's corner counts as its end point). */
function segments(d){
  const out = []; let x = 0, y = 0;
  const tokens = d.match(/[MHVLQZ]|-?\d+(?:\.\d+)?/g);
  for (let i = 0; i < tokens.length;) {
    const c = tokens[i++], n = () => Number(tokens[i++]);
    if (c === 'M') { x = n(); y = n(); }
    else if (c === 'H') { const nx = n(); out.push([x, y, nx, y]); x = nx; }
    else if (c === 'V') { const ny = n(); out.push([x, y, x, ny]); y = ny; }
    else if (c === 'L') { const nx = n(), ny = n(); out.push([x, y, nx, ny]); x = nx; y = ny; }
    else if (c === 'Q') { n(); n(); const nx = n(), ny = n(); out.push([x, y, nx, ny]); x = nx; y = ny; }
  }
  return out;
}
/** Two segments cross at a point inside both (touching ends do not count). */
function cross(a, b){
  const [x1, y1, x2, y2] = a, [x3, y3, x4, y4] = b;
  const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(den) < 1e-9) return false;
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den, u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / den;
  return t > 0.02 && t < 0.98 && u > 0.02 && u < 0.98;
}

// Four full-height stages, then an outcome column: three hand-offs from the last stage (direct), then Won and Lost
// from every stage (buses), stacked top to bottom in that order.
const STAGES = ['call', 'appt', 'proposal', 'signed'], OUTCOMES = ['roofing', 'gutters', 'siding', 'won', 'lost'];
function layout(){
  const boxes = {}, W = 150, G = 40, floor = 480;
  STAGES.forEach((id, i) => { boxes[id] = { l: 20 + i * (W + G), t: 10, r: 20 + i * (W + G) + W, b: floor }; });
  const ol = 20 + 4 * (W + G);
  OUTCOMES.forEach((id, i) => { boxes[id] = { l: ol, t: 10 + i * 100, r: ol + W, b: 10 + i * 100 + 90 }; });
  return { boxes, floor };
}
const COLOR = { call: '#1', appt: '#2', proposal: '#3', signed: '#4', roofing: '#r', gutters: '#g', siding: '#s', won: '#w', lost: '#l' };
const edges = [
  ...STAGES.slice(1).map((to, i) => ({ from: STAGES[i], to, weight: 'order', color: COLOR[to] })),
  ...['roofing', 'gutters', 'siding'].map((to) => ({ from: 'signed', to, weight: 'auto', color: COLOR[to] })),
  ...STAGES.map((from) => ({ from, to: 'won', weight: from === 'signed' ? 'auto' : 'manual', color: COLOR.won })),
  ...STAGES.map((from) => ({ from, to: 'lost', weight: 'manual', color: COLOR.lost }))
];
const columns = [...STAGES.map((id) => [id]), OUTCOMES];

test('plan: lanes and gutters from the topology alone', () => {
  const plan = router.plan({ columns, edges });
  assert.equal(plan.lanes, 2, 'Won and Lost each take a lane; the hand-offs and the order arrows are direct');
  assert.equal(plan.channel, 12 + 2 * router.LANE);
  assert.equal(plan.gutter(4), 22 + 2 * router.RISER, 'two risers into the outcome column');
  assert.equal(plan.gutter(1), 22, 'no riser between the first stages');
  assert.deepEqual(plan.edges.filter((e) => e.to === 'won').map((e) => e.route), ['bus', 'bus', 'bus', 'join'], 'the adjacent edge into a bus destination joins its riser (straight across, never down through a board)');
  assert.deepEqual([...plan.lane.entries()], [['won', 0], ['lost', 1]], 'the lower destination takes the deeper lane');
  // Edges to unknown boards, or a board to itself, are dropped.
  assert.equal(router.plan({ columns, edges: [...edges, { from: 'call', to: 'nowhere' }, { from: 'won', to: 'won' }] }).edges.length, edges.length);
});

test('route: one head per destination, each at the destination, and no line to one destination crosses another', () => {
  const { boxes, floor } = layout();
  const plan = router.plan({ columns, edges });
  const { paths, heads, edges: own } = router.route(plan, { boxes, floor });
  // Heads: the three stage order arrows, three hand-offs, and one each for Won and Lost (their trunks).
  const byDest = new Map(); for (const h of heads) byDest.set(h.to, (byDest.get(h.to) || 0) + 1);
  assert.deepEqual(Object.fromEntries(byDest), { appt: 1, proposal: 1, signed: 1, roofing: 1, gutters: 1, siding: 1, won: 1, lost: 1 });
  for (const h of heads) { const b = boxes[h.to]; assert.equal(h.x, b.l, `${h.to}: the head touches the board's left edge`); assert.ok(h.y > b.t && h.y < b.b, `${h.to}: within the board`); }
  // A shoot from every stage into each bus; each trunk carries its destination's colour.
  assert.equal(paths.filter((p) => p.role === 'shoot' && p.to === 'won').length, 4);
  assert.equal(paths.filter((p) => p.role === 'shoot' && p.to === 'lost').length, 4);
  assert.deepEqual(paths.filter((p) => p.role === 'trunk').map((p) => [p.to, p.color, p.weight]), [['won', '#w', 'auto'], ['lost', '#l', 'manual']]);
  // Trunks and direct lines never cross a line to another destination. (A shoot may cross another lane on its way
  // down: that is where buses share the channel.)
  const lines = paths.filter((p) => p.role !== 'shoot').map((p) => ({ to: p.to, segs: segments(p.d) }));
  const crossings = [];
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    if (lines[i].to === lines[j].to) continue;
    for (const a of lines[i].segs) for (const b of lines[j].segs) if (cross(a, b)) crossings.push([lines[i].to, lines[j].to]);
  }
  assert.deepEqual(crossings, []);
  // Nothing runs through a board: no trunk or direct segment passes inside any board it does not end at.
  const inside = (x, y, b) => x > b.l + 1 && x < b.r - 1 && y > b.t + 1 && y < b.b - 1;
  for (const p of paths.filter((q) => q.role !== 'shoot')) for (const [x1, y1, x2, y2] of segments(p.d)) {
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    for (const [id, b] of Object.entries(boxes)) if (id !== p.to && !p.from.split(' ').includes(id)) assert.equal(inside(mx, my, b), false, `${p.to} line passes through ${id}`);
  }
  // Each edge's own line (what a highlight draws): one per edge, from its source's box to its destination's head, never
  // running back on itself.
  assert.deepEqual(own.map((e) => `${e.from}>${e.to}`).sort(), plan.edges.map((e) => `${e.from}>${e.to}`).sort());
  const on = ([x, y], b) => x >= b.l - 1 && x <= b.r + 1 && y >= b.t - 1 && y <= b.b + 1;
  for (const e of own) {
    const first = e.points[0], last = e.points[e.points.length - 1];
    assert.ok(on(first, boxes[e.from]), `${e.from}>${e.to}: starts on its source`);
    assert.ok(Math.hypot(e.head.x - last[0], e.head.y - last[1]) <= 1.5 && e.head.to === e.to, `${e.from}>${e.to}: ends at its head`);
    for (let i = 2; i < e.points.length; i++) {
      const [a, b, c] = [e.points[i - 2], e.points[i - 1], e.points[i]];
      const back = (a[0] === b[0] && b[0] === c[0] && Math.sign(b[1] - a[1]) * Math.sign(c[1] - b[1]) < 0) || (a[1] === b[1] && b[1] === c[1] && Math.sign(b[0] - a[0]) * Math.sign(c[0] - b[0]) < 0);
      assert.equal(back, false, `${e.from}>${e.to}: runs back at ${b}`);
    }
  }
  // Pure: the same input gives the same output.
  assert.deepEqual(router.route(router.plan({ columns, edges }), { boxes, floor }), { paths, heads, edges: own });
});

test('route: an elbow where two boards do not overlap, and a short arrow between boards in one column', () => {
  const boxes = { a: { l: 0, t: 0, r: 100, b: 40 }, b: { l: 140, t: 200, r: 240, b: 240 }, c: { l: 0, t: 60, r: 100, b: 100 } };
  const plan = router.plan({ columns: [['a', 'c'], ['b']], edges: [{ from: 'a', to: 'b', color: '#b' }, { from: 'a', to: 'c', color: '#c' }] });
  const { paths, heads } = router.route(plan, { boxes });
  assert.equal(plan.lanes, 0);
  assert.match(paths.find((p) => p.to === 'b').d, /^M100,20 H105 Q110,20 110,25 V215 Q110,220 115,220 H139$/);
  assert.deepEqual(heads.find((h) => h.to === 'c'), { x: 50, y: 60, dir: 'down', color: '#c', to: 'c' });
  assert.match(router.headPath(heads[0]), /^M[\d.-]+,[\d.-]+ L[\d.-]+,[\d.-]+ L[\d.-]+,[\d.-]+ Z$/);
});

test('route: boards in one column into one destination join one spine and one head (a fan-in)', () => {
  const boxes = { s1: { l: 0, t: 0, r: 90, b: 40 }, s2: { l: 0, t: 60, r: 90, b: 100 }, s3: { l: 0, t: 120, r: 90, b: 160 }, first: { l: 130, t: 0, r: 280, b: 300 } };
  const plan = router.plan({ columns: [['s1', 's2', 's3'], ['first']], edges: ['s1', 's2', 's3'].map((from) => ({ from, to: 'first', color: '#f', weight: 'order' })) });
  assert.equal(plan.gutter(1), 28, 'the spine widens the gutter');
  const { paths, heads } = router.route(plan, { boxes });
  assert.equal(heads.length, 1);
  assert.deepEqual(heads[0], { x: 130, y: 80, dir: 'right', color: '#f', to: 'first' });
  assert.deepEqual(paths.map((p) => p.role), ['shoot', 'shoot', 'shoot', 'trunk']);
  assert.equal(paths[3].from, 's1 s2 s3');
});

test('edge lanes: no line along the edge reserves nothing; one reserves its lane and runs inside it', () => {
  assert.equal(router.edgeInset(0), 0, 'no edge line, no inset: the last column sits flush');
  assert.equal(router.edgeInset(1), router.EDGE);
  assert.equal(router.edgeInset(2), router.EDGE + router.LANE);
  // A hand-off board flush right in the level above, the first stage of the level below.
  const boxes = { stage: { l: 0, t: 0, r: 150, b: 300 }, roofing: { l: 300, t: 0, r: 450, b: 40 }, gutters: { l: 300, t: 48, r: 450, b: 88 }, pre: { l: 0, t: 360, r: 150, b: 500 } };
  const inset = router.edgeInset(1), edge = boxes.roofing.r + inset;
  const c = router.carry({ from: boxes.roofing, to: boxes.pre });
  const xs = Object.values(boxes).flatMap((b) => [b.l, b.r]);
  assert.ok(c.x > boxes.roofing.r && c.x < edge, `inside its lane: ${c.x}`);
  assert.equal(xs.includes(c.x), false, 'never on a board edge');
  // Down past the hand-offs below it outside them, then along its own lane under the seam, into the board below.
  for (const [x1, y1, x2, y2] of segments(c.d)) if (x1 === x2 && y2 - y1 > 20) assert.equal(x1, c.x);
  assert.ok(c.y < boxes.pre.t && c.y > boxes.stage.b, `its run sits between the levels: ${c.y}`);
  assert.deepEqual([c.head.x, c.head.y, c.head.dir], [boxes.pre.l + 24, boxes.pre.t, 'down']);
});

test('route: stages, then Signed over Lost, then the hand-offs from Signed', () => {
  // Three full-height stages; Signed (a stage board) over Lost; three hand-offs stacked after them.
  const boxes = {
    s1: { l: 0, t: 0, r: 150, b: 300 }, s2: { l: 180, t: 0, r: 330, b: 300 }, s3: { l: 360, t: 0, r: 510, b: 300 },
    signed: { l: 540, t: 0, r: 690, b: 230 }, lost: { l: 540, t: 238, r: 690, b: 300 },
    roof: { l: 720, t: 0, r: 870, b: 44 }, gut: { l: 720, t: 52, r: 870, b: 96 }, sid: { l: 720, t: 104, r: 870, b: 148 }
  };
  const columns = [['s1'], ['s2'], ['s3'], ['signed', 'lost'], ['roof', 'gut', 'sid']];
  const edges = [
    { from: 's1', to: 's2', color: '#2' }, { from: 's2', to: 's3', color: '#3' }, { from: 's3', to: 'signed', color: '#g' },
    ...['s1', 's2', 's3'].map((from) => ({ from, to: 'lost', color: '#l', weight: 'manual' })),
    ...['roof', 'gut', 'sid'].map((to) => ({ from: 'signed', to, color: '#h', weight: 'auto' }))
  ];
  const plan = router.plan({ columns, edges });
  assert.equal(plan.lanes, 1, 'only Lost takes the bus');
  const floor = 300, { paths, heads } = router.route(plan, { boxes, floor: floor + 4 });
  // One head per destination, each at its destination; none from Signed into Lost.
  assert.deepEqual(heads.map((h) => h.to).sort(), ['gut', 'lost', 'roof', 's2', 's3', 'sid', 'signed']);
  assert.equal(paths.filter((p) => p.to === 'lost' && p.from.split(' ').includes('signed')).length, 0);
  for (const to of ['roof', 'gut', 'sid']) assert.deepEqual(paths.filter((p) => p.to === to).map((p) => [p.from, p.role]), [['signed', 'direct']]);
  // No line to one destination crosses a line to another, and nothing runs through a board.
  const lines = paths.filter((p) => p.role !== 'shoot').map((p) => ({ to: p.to, segs: segments(p.d) }));
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    if (lines[i].to === lines[j].to) continue;
    for (const a of lines[i].segs) for (const b of lines[j].segs) assert.equal(cross(a, b), false, `${lines[i].to} crosses ${lines[j].to}`);
  }
  const inside = (x, y, b) => x > b.l + 1 && x < b.r - 1 && y > b.t + 1 && y < b.b - 1;
  for (const p of paths.filter((q) => q.role !== 'shoot')) for (const [x1, y1, x2, y2] of segments(p.d)) {
    for (const [id, b] of Object.entries(boxes)) if (id !== p.to && !p.from.split(' ').includes(id)) assert.equal(inside((x1 + x2) / 2, (y1 + y2) / 2, b), false, `${p.to} line passes through ${id}`);
  }
});

// Blue Bird's Sales pipeline (Jack, 2026-12-15): a source into a middle stage (Appointment) sits over two others;
// hand-offs from middle stages (Insurance claim from Appointment and Proposal, Repair from Appointment, Proposal and
// Signed); Lost under Signed, reached from every stage before it. No line may pass through a board other than its
// own ends.
test('route: no line passes through a board (Blue Bird: a source into a middle stage, hand-offs from middle stages)', () => {
  const cols = [['src:web', 'src:angi', 'src:google'], ['call'], ['appt'], ['proposal'], ['signed', 'lost'], ['insurance', 'repair', 'roofing', 'gutters']];
  const C = { call: '#7c3aed', appt: '#6d28d9', proposal: '#0891b2', signed: '#059669', lost: '#dc2626', insurance: '#9333ea', repair: '#d97706', roofing: '#dc2626', gutters: '#0891b2' };
  const es = [
    { from: 'src:web', to: 'appt', weight: 'auto', color: C.appt },
    { from: 'src:angi', to: 'call', weight: 'order', color: C.call }, { from: 'src:google', to: 'call', weight: 'order', color: C.call },
    { from: 'call', to: 'appt', weight: 'order', color: C.appt }, { from: 'appt', to: 'proposal', weight: 'order', color: C.proposal }, { from: 'proposal', to: 'signed', weight: 'order', color: C.signed },
    ...['call', 'appt', 'proposal'].map((from) => ({ from, to: 'lost', weight: 'manual', color: C.lost })),
    ...['appt', 'proposal'].map((from) => ({ from, to: 'insurance', weight: 'auto', color: C.insurance })),
    ...['appt', 'proposal', 'signed'].map((from) => ({ from, to: 'repair', weight: 'auto', color: C.repair })),
    { from: 'signed', to: 'roofing', weight: 'auto', color: C.roofing }, { from: 'signed', to: 'gutters', weight: 'auto', color: C.gutters }
  ];
  const plan = router.plan({ columns: cols, edges: es });
  const boxes = {}, W = 150, floor = 420;
  let x = 10;
  cols.forEach((c, i) => {
    if (i) x += plan.gutter(i);
    const tall = c.length === 1, h = tall ? floor - 10 : c[0].startsWith('src:') ? 54 : i === 4 ? 0 : 80;
    if (i === 4) { boxes.signed = { l: x, t: 10, r: x + W, b: 300 }; boxes.lost = { l: x, t: 310, r: x + W, b: 400 }; }
    else c.forEach((id, k) => { boxes[id] = tall ? { l: x, t: 10, r: x + W, b: floor } : { l: x, t: 10 + k * (h + 10), r: x + W, b: 10 + k * (h + 10) + h }; });
    x += W;
  });
  const out = router.route(plan, { boxes, floor });
  const inside = (px, py, b) => px > b.l + 1 && px < b.r - 1 && py > b.t + 1 && py < b.b - 1;
  const through = [];
  for (const path of out.paths) {
    const ends = new Set([...String(path.from).split(' '), path.to]);
    for (const [x1, y1, x2, y2] of segments(path.d)) {
      for (const [id, b] of Object.entries(boxes)) {
        if (ends.has(id)) continue;
        for (let i = 0; i <= 40; i++) { const t = i / 40; if (inside(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, b)) { through.push(`${path.from}→${path.to} (${path.role}) through ${id}`); break; } }
      }
    }
  }
  assert.deepEqual([...new Set(through)], [], 'no line through a board');
  // Signed's hand-off to Repair leaves from Signed's right side, straight across.
  const signed = out.paths.find((p) => p.from === 'signed' && p.to === 'repair');
  assert.ok(signed && signed.d.startsWith(`M${boxes.signed.r},`) && /^M[\d.]+,[\d.]+ H[\d.]+$/.test(signed.d), `Signed → Repair straight from its side: ${signed?.d}`);
  // The web form's line leaves from its side, in the destination's colour, never merged into First call's.
  const web = out.paths.find((p) => p.from === 'src:web' && p.to === 'appt');
  assert.ok(web && web.d.startsWith(`M${boxes['src:web'].r},`) && web.color === C.appt, `the web form leaves sideways in Appointment's colour: ${JSON.stringify(web)}`);
  // Insurance claim is drawn from Appointment and Proposal; one head per destination.
  assert.deepEqual(['appt', 'proposal'].map((f) => out.paths.some((p) => p.from === f && p.to === 'insurance')), [true, true], 'both lines into Insurance claim');
  const heads = out.heads.reduce((m, h) => m.set(h.to, (m.get(h.to) || 0) + 1), new Map());
  assert.deepEqual([...heads.values()].filter((n) => n > 1), [], `one head each: ${JSON.stringify([...heads])}`);
});

test('across: an opened hand-off to the next column of levels goes under the boards between, never through them (GP-773)', () => {
  const stage = { l: 0, t: 0, r: 150, b: 200 }, claim = { l: 0, t: 208, r: 150, b: 260 }, lost = { l: 200, t: 180, r: 350, b: 260 }, to = { l: 394, t: 0, r: 544, b: 120 };
  const c = router.across({ from: claim, to, boards: [stage, claim, lost], floor: 272 });
  for (let i = 1; i < c.points.length; i++) {
    const [[x1, y1], [x2, y2]] = [c.points[i - 1], c.points[i]];
    assert.ok(x1 === x2 || y1 === y2, 'straight pieces');
    for (const b of [stage, claim, lost, to]) assert.ok(!(Math.max(x1, x2) > b.l + 1 && Math.min(x1, x2) < b.r - 1 && Math.max(y1, y2) > b.t + 1 && Math.min(y1, y2) < b.b - 1), `clear of every board: ${c.d}`);
  }
  assert.deepEqual([c.head.x, c.head.dir, c.head.y > to.t && c.head.y < to.b], [to.l, 'right', true]);
  // Nothing in the way: straight across.
  const flat = router.across({ from: lost, to: { ...to, b: 300 }, boards: [stage, claim, lost], floor: 272 });
  assert.equal(new Set(flat.points.map((p) => p[1])).size, 1, `one straight line: ${flat.d}`);
});
