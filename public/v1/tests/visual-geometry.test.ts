import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { bent, houseFromReport, planeHeights, roofFromXml } from "../visuals/house.js";
import { readGlb } from "../visuals/files.js";
import { houseSchema } from "../visuals/schemas.js";

/** What a layer is on a roof, without a browser: clipped exactly, right at every edge, sheets and joints where a crew puts them. */
const require = createRequire(import.meta.url);
const G = require("../../libraries/visuals/visual-geometry.js"), H = require("../../libraries/visuals/visual-house.js");
type P3 = [number, number, number];
type Pile = { at: number[]; n: number[]; uv: number[]; thick: number[]; count: number; marks: Array<{ from: number; data: Record<string, string> }> };

/** A gable roof with a wing to the front (two valleys: a slope that turns inwards) and a chimney through the back. */
const house = houseSchema.parse({ ground: 0, faces: [
  { id: "front", ring: [[0, 0, 10], [22, 0, 10], [32, 10, 15], [42, 0, 10], [44, 0, 10], [44, 14, 17], [0, 14, 17]] },
  { id: "back", ring: [[44, 28, 10], [0, 28, 10], [0, 14, 17], [44, 14, 17]], holes: [[[10, 18, 15], [13, 18, 15], [13, 20, 14], [10, 20, 14]]] },
  { id: "left", ring: [[22, -10, 10], [32, -10, 15], [32, 10, 15], [22, 0, 10]] },
  { id: "right", ring: [[42, -10, 10], [42, 0, 10], [32, 10, 15], [32, -10, 15]] }
] });
const ready = H.prepare(house), slope = Math.sqrt(1.25);
/** Area of the tops of a pile: what a layer covers. */
const covered = (pile: Pile) => { let sum = 0; for (let i = 0; i < pile.count; i += 3) { if (![0, 1, 2].every((k) => pile.thick[i + k] === 1) || pile.n[i * 3 + 2]! < .5) continue; const p = [0, 1, 2].map((k) => pile.at.slice((i + k) * 3, (i + k) * 3 + 3) as P3), a = G.sub(p[1], p[0]), b = G.sub(p[2], p[0]); sum += G.len(G.cross(a, b)) / 2; } return sum; };
const near = (value: number, want: number, off: number, what: string) => assert.ok(Math.abs(value - want) <= off, `${what}: ${value.toFixed(2)}, not ${want.toFixed(2)}`);
const plan = { front: 44 * 14 - 100, back: 44 * 14 - 6, wing: 200 + 100 }, whole = (plan.front + plan.back + plan.wing) * slope;

test("a layer over the whole roof covers it exactly: slopes that turn inwards and holes included", () => {
  near(covered(H.layer(ready, { surface: "roof" }, {}, {})), whole, .5, "area");
  const hole = ready.roof.find((face: { id: string }) => face.id === "back");
  assert.equal(hole.rings.length, 2, "the chimney's hole is kept");
});

test("edges are what they are between two slopes, whichever way round they were drawn", () => {
  const types: Record<string, number> = {};
  for (const face of ready.roof) for (const edge of face.edges) { types[edge.type] = (types[edge.type] || 0) + 1; if (["ridge", "valley", "hip"].includes(edge.type)) assert.ok(edge.twin, `${face.id} ${edge.type} meets another slope`); }
  assert.deepEqual([types.valley, types.ridge], [4, 4]);
});

test("a strip along eaves and valleys is as wide as its roll, and what is on two edges is covered once", () => {
  const strip = H.layer(ready, { surface: "roof", cover: "edges", edges: ["eave"], width_in: 36 }, {}, {}) as Pile;
  // Eaves: 22 + 2 and 44 on the main roof, 10 + 10 on the wing; three feet up the slope, less where a valley cuts in.
  near(covered(strip), 3 * (22 + 2 + 44 + 10 + 10), 24, "eaves");
  const both = covered(H.layer(ready, { surface: "roof", cover: "edges", edges: ["eave", "valley"], width_in: 36 }, {}, {})), eaves = covered(strip), valleys = covered(H.layer(ready, { surface: "roof", cover: "edges", edges: ["valley"], width_in: 36 }, {}, {}));
  assert.ok(both < eaves + valleys - 1 && both > Math.max(eaves, valleys), "where they meet there is one layer, not two");
  for (const mark of (H.layer(ready, { surface: "roof", cover: "edges", edges: ["valley"], width_in: 36 }, {}, { layer: "ice" }) as Pile).marks) assert.equal(mark.data.edge, "valley");
});

test("an eave strip measured from the wall takes as many whole rolls as it needs", () => {
  const one = covered(H.layer(ready, { surface: "roof", cover: "edges", edges: ["eave"], width_in: 36 }, {}, {})), past = covered(H.layer(ready, { surface: "roof", cover: "edges", edges: ["eave"], width_in: 36, past_wall_in: 24 }, {}, {}));
  // A foot of overhang and two feet inside is 3.35 ft up a 6/12 slope: two rolls.
  near(past / one, 2, .16, "rolls");
});

test("sheets are 8 by 4 across every slope, and their joints are staggered", () => {
  const back = ready.roof.find((face: { id: string }) => face.id === "back"), { pieces } = G.lifted(back, 0), strips = G.joints(back, pieces, [8, 4], 1 / 3) as Array<{ pieces: number[][][] }>;
  const boxes = strips.map((strip) => { const p = strip.pieces.flat(); return [Math.min(...p.map((q) => q[0]!)), Math.min(...p.map((q) => q[1]!)), Math.max(...p.map((q) => q[0]!)), Math.max(...p.map((q) => q[1]!))]; });
  const level = boxes.filter((b) => b[2]! - b[0]! > 9), upright = boxes.filter((b) => b[2]! - b[0]! < .5);
  assert.equal(level.length >= 3, true, "a joint every four feet up a 15.6 ft slope");
  const rows = new Map<number, number[]>(); for (const b of upright) { const row = Math.floor((b[1]! + b[3]!) / 8); rows.set(row, [...(rows.get(row) || []), (b[0]! + b[2]!) / 2]); }
  const first = rows.get(0)!, second = rows.get(1)!;
  assert.ok(first.every((x) => second.every((y) => Math.abs(x - y) > 1.9)), "no joint stands over the one below");
});

test("lifted off the roof, neighbouring slopes still meet at their ridge and valley", () => {
  const seen = new Map<string, P3[]>();
  for (const face of ready.roof) { const { rings } = G.lifted(face, .5); face.edges.filter((edge: { type: string }) => ["ridge", "valley"].includes(edge.type)).forEach((edge: { index: number; ring: number; a: P3; b: P3 }) => { const ring = rings[edge.ring], p = ring[edge.index], key = [edge.a, edge.b].map((q) => q.join()).sort().join("|"); void p; seen.set(key, [...(seen.get(key) || []), ...[edge.index, (edge.index + 1) % ring.length].map((i) => G.add(G.place(face, ring[i]), G.rising(face, ring[i]), .5) as P3)]); }); }
  for (const [key, points] of seen) if (points.length === 4) for (const p of points.slice(0, 2)) assert.ok(points.slice(2).some((q) => G.len(G.sub(p, q)) < .02), key);
});

test("every layer has only real numbers and faces up, on a roof that is not perfect too", () => {
  const rough = H.prepare({ faces: [{ id: "a", ring: [[0, 0, 10], [20, 0, 10.3], [20.01, 0, 10.3], [20, 12, 16.1], [0, 12, 16]] }, { id: "b", ring: [[20, 24, 10], [0, 24, 10], [0, 12, 16], [20, 12, 16.1]] }] });
  const layers = [{ surface: "roof" }, { surface: "roof", cover: "joints" }, { surface: "roof", cover: "edges", edges: ["eave", "rake"], width_in: 36, past_wall_in: 24 }, { surface: "trim", piece: "ridge_cap" }, { surface: "trim", piece: "ridge_vent" }, { surface: "trim", piece: "gutters" }, { surface: "trim", piece: "drip_edge" }, { surface: "trim", piece: "downspouts" }, { surface: "walls" }, { surface: "walls", cover: "corners" }];
  for (const model of [ready, rough]) for (const on of layers) { const pile = H.layer(model, on, { ribs: { every_in: 16, width_in: 1, height_in: 1.5 } }, {}) as Pile; assert.ok(pile.count > 0, JSON.stringify(on)); assert.ok([...pile.at, ...pile.n, ...pile.uv].every(Number.isFinite), JSON.stringify(on)); }
});

test("a cutaway shows an equal share of the slope for every layer", () => {
  const front = ready.roof.find((face: { id: string }) => face.id === "front"), cuts = H.steps(front, 4) as Array<[number, number, number]>, { pieces } = G.lifted(front, 0), area = (list: number[][][]) => list.reduce((sum, piece) => sum + G.area2(piece), 0);
  const shares = cuts.map(([a, b, c]) => area(G.split(pieces, [[a, b, c]]).outside) / area(pieces));
  shares.forEach((share, i) => near(share, i / 4, .02, `step ${i}`));
});

test("a report's roof keeps its slopes, its holes and its own names for edges", () => {
  const xml = `<ROOF id="R1"><FACES><FACE id="F1" children="F2"><POLYGON id="P1" path="L1,L2,L3,L4" pitch="6" size="1"/></FACE><FACE id="F2" type="WALLPENETRATION"><POLYGON id="P2" path="L5,L6,L7,L8" size="1"/></FACE></FACES><LINES><LINE id="L1" path="C1,C2" type="EAVE"/><LINE id="L2" path="C3,C2" type="RAKE"/><LINE id="L3" path="C3,C4" type="RIDGE"/><LINE id="L4" path="C4,C1" type="RAKE"/><LINE id="L5" path="C5,C6"/><LINE id="L6" path="C6,C7"/><LINE id="L7" path="C7,C8"/><LINE id="L8" path="C8,C5"/></LINES><POINTS><POINT id="C1" data="0,0,10"/><POINT id="C2" data="30,0,10"/><POINT id="C3" data="30,12,16"/><POINT id="C4" data="0,12,16"/><POINT id="C5" data="10,4,12"/><POINT id="C6" data="13,4,12"/><POINT id="C7" data="13,6,13"/><POINT id="C8" data="10,6,13"/></POINTS></ROOF>`;
  const roof = roofFromXml(xml), count = (type: string) => roof.edges.filter((edge) => edge.type === type).length;
  assert.equal(roof.faces.length, 1); assert.equal(roof.faces[0]!.ring.length, 4); assert.equal(roof.faces[0]!.holes!.length, 1);
  assert.deepEqual([count("eave"), count("rake"), count("ridge"), count("chimney")], [1, 2, 1, 4]);
  assert.equal(roofFromXml(xml, [{ path: "C2,C1", type: "PARAPET" }]).edges.find((edge) => edge.type === "parapet")?.a[2], 10);
  const model = houseFromReport({ xml, pdfState: {} })!;
  assert.equal(houseSchema.safeParse(model).success, true);
  near(Math.max(...model.faces[0]!.ring.map((p) => p[0])), 15, .01, "the house is in the middle");
  assert.equal(houseFromReport({ xml: xml.replace('"30,12,16"', '"30,12,160"').replace('"0,0,10"', '"0,0,80"'), pdfState: {} }), null, "corners at heights no roof has are not shown");
});

test("a corner saved at the wrong height is put back on its slope", () => {
  const ring: P3[] = [[0, 0, 10], [30, 0, 10], [30, 12, 16], [15, 12, 16], [0, 12, 2]];
  assert.ok(bent(ring) > 2);
  near(planeHeights(ring, 6)![4]!, 16, .01, "height"); assert.equal(planeHeights([[0, 0, 10], [30, 0, 10], [30, 12, 16], [0, 12, 16]], 6), null);
});

test("a 3D file is taken only when it holds all it needs", () => {
  const glb = (json: object) => { const text = Buffer.from(JSON.stringify(json)), pad = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 32)]), head = Buffer.alloc(20); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + pad.length, 8); head.writeUInt32LE(pad.length, 12); head.writeUInt32LE(0x4e4f534a, 16); return Buffer.concat([head, pad]); };
  const good = { nodes: [{ name: "Door" }], meshes: [{ name: "Leaf", primitives: [{ attributes: { POSITION: 0 } }] }], accessors: [{ count: 36 }], buffers: [{ byteLength: 4 }] };
  assert.deepEqual(readGlb(glb(good)), { problem: "", names: ["Door", "Leaf"] });
  assert.match(readGlb(glb({ ...good, images: [{ uri: "https://example.com/a.png" }] })).problem, /other files/);
  assert.match(readGlb(glb({ ...good, buffers: [{ uri: "scene.bin" }] })).problem, /other files/);
  assert.match(readGlb(glb({ ...good, extensionsRequired: ["KHR_draco_mesh_compression"] })).problem, /without compression/);
  assert.match(readGlb(glb({ ...good, accessors: [{ count: 9e6 }] })).problem, /too detailed/);
  assert.match(readGlb(Buffer.from("<svg onload=alert(1)>".padEnd(40))).problem, /not a \.glb/);
  assert.match(readGlb(glb(good).subarray(0, 40)).problem, /not complete/);
});

test("the files that draw know surfaces and materials, never a product", () => {
  for (const file of ["visual-geometry.js", "visual-house.js", "visual-patterns.js", "visual-canvas.js", "visual-photo.js", "visual-file.js"]) {
    const code = readFileSync(new URL(`../../libraries/visuals/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(code, /\b(gaf|timberline|tiger|corning|malarkey|hardie|certainteed|kitchen|bathroom)\b/i, file);
  }
});

test("on every sample house the top layer covers what is under it, and nothing comes through", () => {
  for (const name of ["house_gable", "house_hip", "house_two_story", "house_flat"]) {
    const shape = JSON.parse(readFileSync(new URL(`./fixtures/visual-houses/${name}.json`, import.meta.url), "utf8")).shape, ready = H.prepare(houseSchema.parse(shape.house));
    // Lift and thickness of each layer, in feet: thick boards under thin sheets are the hard case.
    const stack = [{ on: { surface: "roof", cover: "all" }, lift: .02, thick: .25 }, { on: { surface: "roof", cover: "edges", edges: ["eave", "valley"], width_in: 36 }, lift: .27, thick: .045 }, { on: { surface: "roof", cover: "all" }, lift: .32, thick: .045 }];
    for (const share of [.4, 1]) {
      const cells = new Map<string, Array<{ v: P3[]; layer: number; face: number }>>();
      stack.forEach(({ on, lift, thick }, layer) => { const pile = H.layer(ready, on, {}, {}); for (let i = 0; i < pile.count; i += 3) { if (pile.thick[i] !== 1 || pile.n[i * 3 + 2] < .05) continue; const v = [0, 1, 2].map((k) => [0, 1, 2].map((axis) => pile.at[(i + k) * 3 + axis] + pile.rise[(i + k) * 3 + axis] * (lift + pile.thick[i + k] * thick) * share) as P3), xs = v.map((p) => p[0]), ys = v.map((p) => p[1]); for (let x = Math.floor(Math.min(...xs)); x <= Math.max(...xs); x += 1) for (let y = Math.floor(Math.min(...ys)); y <= Math.max(...ys); y += 1) { const key = `${x},${y}`; cells.set(key, [...(cells.get(key) || []), { v, layer, face: pile.face[i] }]); } } });
      for (const [key, list] of cells) {
        const [x, y] = key.split(",").map(Number).map((value, axis) => value + [.43, .57][axis]!) as [number, number], seen = new Map<number, number[]>();
        for (const { v: [a, b, c], layer, face } of list as Array<{ v: [P3, P3, P3]; layer: number; face: number }>) { const d = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); if (Math.abs(d) < 1e-9) continue; const s = ((x - a[0]) * (c[1] - a[1]) - (y - a[1]) * (c[0] - a[0])) / d, t = ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / d; if (s < 0 || t < 0 || s + t > 1) continue; const heights = seen.get(face) || []; heights[layer] = a[2] + (b[2] - a[2]) * s + (c[2] - a[2]) * t; seen.set(face, heights); }
        for (const [face, heights] of seen) { const top = heights[2], under = Math.max(...heights.slice(0, 2).filter(Number.isFinite)); if (top === undefined) { const edge = Math.min(...ready.roof[face].rings.flatMap((ring: P3[]) => ring.map((p, i) => { const q = ring[(i + 1) % ring.length]!, dx = q[0] - p[0], dy = q[1] - p[1], t = Math.min(1, Math.max(0, ((x - p[0]) * dx + (y - p[1]) * dy) / (dx * dx + dy * dy))); return Math.hypot(x - p[0] - dx * t, y - p[1] - dy * t); }))); assert.ok(edge < .25, `${name}: a hole ${edge.toFixed(2)} ft in from the edge of ${ready.roof[face].id}`); } else assert.ok(under < top + .001, `${name}: something comes through ${ready.roof[face].id} at ${x}, ${y}`); }
      }
    }
  }
});

test("walls face the open air, a small roof's sides are what they are, and no chimney stands where a turret does", () => {
  const two = H.prepare(houseSchema.parse(JSON.parse(readFileSync(new URL("./fixtures/visual-houses/house_two_story.json", import.meta.url), "utf8")).shape.house));
  const right = two.walls.find((wall: { id: string }) => wall.id === "right"); assert.ok(right.n[0] > .99, "the wall over the garage faces away from the house");
  // A gable up in the roof, drawn the wrong way round, with nothing before or behind it at its own height but the roof.
  const slopes = [[[0, 0, 10], [5, 0, 15], [5, 20, 15], [0, 20, 10]], [[5, 0, 15], [10, 0, 10], [10, 20, 10], [5, 20, 15]]].map((ring, i) => ({ id: `r${i}`, ring: ring as P3[] })), gable: P3[] = [[1, 1, 11], [5, 1, 15], [9, 1, 11]];
  for (const ring of [gable, gable.slice().reverse()]) assert.ok(H.prepare({ faces: slopes, edges: [], walls: [{ id: "g", ring }], openings: [] }).walls[0].n[1] < -.99, "a gable faces away from its roof");
  // A porch roof against a wall, every side called an eave, as some reports do.
  const ring: P3[] = [[0, 0, 9], [10, 0, 9], [10, 6, 12], [0, 6, 12]], edges = ring.map((a, i) => ({ face: "porch", type: "eave" as const, a, b: ring[(i + 1) % 4]! }));
  assert.deepEqual(G.roofOf({ faces: [{ id: "porch", ring }], edges })[0].edges.map((edge: { type: string }) => edge.type), ["eave", "rake", "wall_head", "rake"]);
  const hole: P3[] = [[4, 2, 10], [6, 2, 10], [6, 4, 11], [4, 4, 11]], turret: P3[] = [[3, 1, 16], [7, 1, 16], [7, 5, 16], [3, 5, 16]];
  assert.equal(H.prepare({ faces: [{ id: "porch", ring, holes: [hole] }], edges: [], walls: [], openings: [] }).chimneys.length, 1);
  const stack: P3[][] = hole.map((p, i) => { const q = hole[(i + 1) % 4]!; return [[p[0], p[1], 8], [q[0], q[1], 8], [q[0], q[1], 15], [p[0], p[1], 15]]; });
  assert.equal(H.prepare({ faces: [{ id: "porch", ring, holes: [hole] }], edges: [], walls: stack.map((side, i) => ({ id: `c${i}`, ring: side })), openings: [] }).chimneys.length, 0, "a chimney the report measured is not drawn twice");
  assert.equal(H.prepare({ faces: [{ id: "porch", ring, holes: [hole] }, { id: "top", ring: turret }], edges: [], walls: [], openings: [] }).chimneys.length, 0);
});

test("where many slopes meet, every one lifts its corner the same way, so no light shows between them", () => {
  // Five slopes round one peak, no two alike: no point can stay on all of them.
  const peak: P3 = [0, 0, 20], foot = [0, 1, 2, 3, 4].map((i) => { const turn = i * 1.2566, far = 14 + i * 2; return [Math.cos(turn) * far, Math.sin(turn) * far, 10 + (i % 2)] as P3; });
  const roof = G.roofOf({ faces: foot.map((p, i) => ({ id: `s${i}`, ring: [p, foot[(i + 1) % 5]!, peak] })), edges: [] });
  const leans = roof.map((face: { rings: P3[][]; lean: P3[][] }) => face.lean[0]![face.rings[0]!.findIndex((p) => p[2] === 20)]!);
  for (const lean of leans) assert.deepEqual(lean, leans[0]);
});

test("a corner a little off its slope bends it gently, never into a standing sliver", () => {
  // The third corner is almost on the line between two others, and half a foot higher.
  const rings = [[[0, 0, 0], [32.28, .83, -.42], [24.47, 9.32, 0], [21.63, 9.25, .03], [15.34, 15.66, -.46], [13.3, 15.6, -.44]]], pieces = G.triangulate(rings) as P3[][];
  const steep = pieces.map(([a, b, c]) => { const n = G.unit(G.cross(G.sub(b, a), G.sub(c, a))); return Math.acos(Math.min(1, Math.abs(n[2]))) * 180 / Math.PI; });
  assert.ok(Math.max(...steep) < 6, steep.map((v) => v.toFixed(1)).join());
  assert.ok(Math.abs(pieces.reduce((sum, piece) => sum + G.area2(piece), 0) - G.area2(rings[0])) < 1e-6);
});

test("a door that reaches the wall's own edge, and windows side by side, are cut out of the wall all the same", () => {
  const at = (x: number, z: number): P3 => [x, 0, z], box = (x0: number, z0: number, x1: number, z1: number) => [at(x0, z0), at(x1, z0), at(x1, z1), at(x0, z1)];
  const [wall] = G.wallsOf([{ id: "w", ring: box(0, 0, 20, 10) }], [
    { wall: "w", ring: box(1, 0, 10, 8) }, { wall: "w", ring: box(12, 3, 14, 7) }, { wall: "w", ring: box(14, 3, 16, 7) }, { wall: "w", ring: box(16, 3, 18, 7) }
  ]);
  const pieces = G.lifted(wall, 0).pieces as P3[][];
  assert.ok(Math.abs(pieces.reduce((sum, piece) => sum + Math.abs(G.area2(piece)), 0) - (200 - 72 - 24)) < .01);
  // A window drawn as a small wall of its own, lying in a bigger one.
  const [big] = G.wallsOf([{ id: "big", ring: box(0, 0, 20, 10) }, { id: "small", ring: box(4, 3, 9, 7) }], [{ wall: "small", ring: box(4, 3, 9, 7) }]);
  assert.ok(Math.abs((G.lifted(big, 0).pieces as P3[][]).reduce((sum, piece) => sum + Math.abs(G.area2(piece)), 0) - 180) < .01);
});
