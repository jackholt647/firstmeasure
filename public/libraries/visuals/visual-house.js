/**
 * FMVisualHouse: what each layer of a set is, on a house, as plain triangles (docs/architecture/presentation-visuals.md).
 *
 * `prepare(model)` reads the house shape once; `layer(house, on, spec)` answers one layer as a pile: corners with where they
 * are, how they move per foot of lift, what they show (in feet) and when they are laid. No 3D and no page, so the engine, the
 * still picture and the tests all draw from the very same thing. House coordinates: feet, z up.
 */
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make(require('./visual-geometry.js'));
  else root.FMVisualHouse = make(root.FMVisualGeometry);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (G) {
  'use strict';
  const { arr, add, sub, dot, len, unit, cross } = G;
  const FASCIA = .55, OVERHANG = 1;

  /** Corners of triangles, three by three. `at` where, `n` the way it faces, `uv` feet, `rise` per foot of lift, `thick` 1 on top and 0 below, `lay` when it is laid (across, up), `face` which surface. */
  class Pile {
    constructor() { this.at = []; this.n = []; this.uv = []; this.rise = []; this.thick = []; this.lay = []; this.face = []; this.marks = []; this.on = -1; }
    get count() { return this.at.length / 3; }
    /** What follows belongs to this: read back by a tap. */
    mark(data, face) { this.marks.push({ from: this.count / 3, data }); this.on = face === undefined ? -1 : face; return this; }
    corner(c, n) { this.at.push(...c.p); this.n.push(...n); this.uv.push(...(c.uv || [0, 0])); this.rise.push(...(c.rise || [0, 0, 0])); this.thick.push(c.thick || 0); this.lay.push(...(c.lay || [0, 0])); this.face.push(this.on); }
    fan(corners, n) { for (let i = 1; i + 1 < corners.length; i += 1) { this.corner(corners[0], n); this.corner(corners[i], n); this.corner(corners[i + 1], n); } }
    /** Four corners in order round, facing away from the side `out` is not on. */
    quad(a, b, c, d, out) { const n = G.newell([a, b, c, d].map((x) => add(x.p, x.rise || [0, 0, 0], x.thick || 0))); if (!n) return; if (out && dot(n, out) < 0) this.fan([d, c, b, a], n.map((v) => -v)); else this.fan([a, b, c, d], n); }
    dataAt(triangle) { let found = null; for (const mark of this.marks) { if (mark.from > triangle) break; found = mark.data; } return found; }
  }

  function prepare(model) {
    const roof = G.roofOf(model), zs = roof.flatMap((face) => face.rings[0].map((p) => p[2]));
    const measured = arr(model.walls).length > 0, ground = model.ground ?? Math.min(...(zs.length ? zs : [10])) - 9.5;
    const walls = G.wallsOf(measured ? model.walls : G.plainWalls(roof, ground, OVERHANG), arr(model.openings), roof);
    const wallOf = new Map(walls.map((wall) => [wall.id, wall])), openings = arr(model.openings).flatMap((opening) => {
      const wall = wallOf.get(opening.wall), up = opening.type === 'skylight' ? [0, 0, 1] : wall?.n, frame = G.prepare([{ id: opening.id, ring: opening.ring, normal: up }], null)[0];
      return frame ? [{ id: opening.id, type: opening.type, frame }] : [];
    });
    // A hole in a roof that nothing stands in: what the report says goes through it.
    const near = (p, wall) => { const [a, b] = wall.box2 ||= [0, 1].map((i) => [Math.min(...wall.rings[0].map((q) => q[i])) - .4, Math.max(...wall.rings[0].map((q) => q[i])) + .4]); return p[0] > a[0] && p[0] < a[1] && p[1] > b[0] && p[1] < b[1]; };
    const boxed = (wall) => { near([0, 0], wall); return wall.box2; }; // a wide chimney: its walls stand round the hole, none of them near its middle
    const ringed = (ring) => { const top = Math.max(...ring.map((p) => p[2])), box = [0, 1].map((i) => [Math.min(...ring.map((p) => p[i])) - 1.2, Math.max(...ring.map((p) => p[i])) + 1.2]); return walls.filter((wall) => boxed(wall).every(([a, b], i) => a > box[i][0] && b < box[i][1]) && Math.max(...wall.rings[0].map((p) => p[2])) > top + .3).length > 1; };
    const drawn = (ring) => measured && ringed(ring) || measured && walls.some((wall) => wall.area < 400 && near(ring.reduce((sum, p) => add(sum, p, 1 / ring.length), [0, 0, 0]), wall) && Math.max(...wall.rings[0].map((q) => q[2])) > ring[0][2]) || arr(model.openings).some((opening) => opening.type === 'skylight' && len(sub(opening.ring[0], ring[0])) < 3);
    // Nor where another roof stands over it: the hole a turret or a dormer comes up through.
    const roofed = (ring, own) => { const mid = ring.reduce((sum, p) => add(sum, p, 1 / ring.length), [0, 0, 0]), low = Math.min(...ring.map((p) => p[2])); return roof.some((face) => face !== own && face.n[2] > .05 && inside(face, mid) && G.heightAt(face, mid[0], mid[1]) > low + .5); };
    const stands = roof.flatMap((face) => face.rings.slice(1).map((ring, i) => ({ id: `${face.id}_${i}`, face, ring, kind: face.edges.some((edge) => edge.ring === i + 1 && edge.type === 'skylight') ? 'skylight' : 'chimney' })).filter((item) => !drawn(item.ring) && !roofed(item.ring, item.face)));
    for (const item of stands.filter((entry) => entry.kind === 'skylight')) { const frame = G.prepare([{ id: item.id, ring: item.ring, normal: [0, 0, 1] }], null)[0]; if (frame) openings.push({ id: item.id, type: 'skylight', frame }); }
    return { roof, walls, openings, ground, measured, chimneys: stands.filter((entry) => entry.kind === 'chimney'), rims: G.rims(roof) };
  }

  // ------------------------------------------------------------------ on a surface
  /** Pieces of a surface as a slab: its top, and a side wherever it ends. */
  function slab(pile, surface, pieces, frame) {
    const [u0, v0, u1, v1] = surface.box, wide = u1 - u0 || 1, tall = v1 - v0 || 1;
    const corner = (p, thick, uv) => {
      const f = frame, s = f && p[0] * f.along[0] + p[1] * f.along[1] - f.at[0], t = f && p[0] * f.inward[0] + p[1] * f.inward[1] - f.at[1];
      return { p: G.place(surface, p), rise: G.rising(surface, p), thick, uv: uv || (f ? [s, t] : [p[0] - surface.start, p[1]]), lay: f && f.length ? [s / f.length, s / f.length] : [(p[0] - u0) / wide, (p[1] - v0) / tall] };
    };
    for (const piece of pieces) pile.fan(piece.map((p) => corner(p, 1)), surface.n);
    for (const [p, q] of G.outline(pieces)) {
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]); if (l < .01) continue;
      const out = add([0, 0, 0], surface.across, (q[1] - p[1]) / l), side = add(out, surface.up, -(q[0] - p[0]) / l);
      pile.fan([corner(p, 0, [0, 0]), corner(q, 0, [l, 0]), corner(q, 1, [l, .05]), corner(p, 1, [0, .05])], unit(side));
    }
  }
  /** Bars standing on a surface, one every `every` feet, or (`height` below 0) under it. */
  function ribs(pile, surface, { every, width, height, sides = 1 }) {
    const { rings } = G.lifted(surface, 0), [u0, v0, u1, v1] = surface.box, n = surface.n, half = width / 2;
    for (let k = Math.floor((u0 - surface.start) / every); surface.start + k * every < u1; k += 1) {
      const u = Math.min(Math.max(surface.start + k * every, u0 + half + .01), u1 - half - .01);
      for (const [low, high] of G.crossing(rings, 1, 0, u)) {
        const at = (p, side, up, v) => { const q = p.slice(); q[0] += side * half; return { p: add(G.place(surface, q), n, up ? height : 0), rise: G.rising(surface, p), thick: 1, uv: [side * half, v], lay: [(u - u0) / (u1 - u0), (p[1] - v0) / (v1 - v0 || 1)] }; };
        const [a, b, c, d] = [at(low, -1, 1, low[1]), at(low, 1, 1, low[1]), at(high, 1, 1, high[1]), at(high, -1, 1, high[1])], [e, f, g, h] = [at(low, -1, 0, low[1]), at(low, 1, 0, low[1]), at(high, 1, 0, high[1]), at(high, -1, 0, high[1])];
        pile.quad(a, b, c, d, n.map((v) => v * Math.sign(height)));
        if (sides) { const s = surface.across; pile.quad(e, a, d, h, s.map((v) => -v)); pile.quad(f, g, c, b, s); pile.quad(e, f, b, a, surface.up.map((v) => -v)); pile.quad(h, d, c, g, surface.up); }
      }
    }
  }
  /** How far a strip along an eave goes: past the outside wall, in whole rolls, when it is measured from there. */
  function reach(surface, on) {
    const width = (on.width_in || 36) / 12;
    if (!on.past_wall_in) return width;
    return (edge) => (edge.type === 'eave' ? Math.ceil((OVERHANG + on.past_wall_in / 12) / Math.max(.35, surface.n[2]) / width - .05) * width : width);
  }
  function onSurface(pile, surface, on, index, data) {
    const { rings, pieces } = G.lifted(surface, 0), cover = on.cover || 'all';
    if (cover === 'all') { pile.mark(data, index); slab(pile, surface, pieces); return; }
    if (cover === 'joints') { for (const strip of G.joints(surface, pieces, on.sheet || [8, 4], (on.width_in || 4) / 12)) { pile.mark(data, index); slab(pile, surface, strip.pieces, strip.frame); } return; }
    for (const strip of G.strips(surface, rings, pieces, on.edges, cover === 'line' ? (on.width_in || 3) / 12 : reach(surface, on)).strips) { pile.mark({ ...data, edge: strip.edge.type }, index); slab(pile, surface, strip.pieces, strip.frame); }
  }

  // ------------------------------------------------------------------ along edges
  /** Cap pieces bent over ridges and hips, each lapped over the last, from the low end up. */
  function caps(pile, house, types, { width, piece, front, back, ends = 0, over = 0 }, data) {
    house.roof.forEach((surface, index) => surface.edges.forEach((edge) => {
      if (!edge.twin || !types.includes(edge.type) || house.roof.indexOf(edge.twin.surface) < index) return;
      const flip = edge.b[2] < edge.a[2] - .01, whole = len(sub(edge.b, edge.a)), from = Math.min(ends, whole / 4), length = whole - from * 2; if (length < .3) return;
      const dir = unit(sub(edge.b, edge.a)), step = piece ? length / Math.max(1, Math.round(length / piece)) : length, count = Math.round(length / step), way = flip ? dir.map((v) => -v) : dir;
      pile.mark({ ...data, edge: edge.type });
      for (const own of [edge, edge.twin]) {
        const s = own.surface, d = unit(sub(own.b, own.a)), inward = unit(cross(s.n, d)), lean = (i) => s.lean[own.ring][i % s.lean[own.ring].length], wide = Math.min(width, Math.sqrt(s.area) / 3), sides = s.edges.filter((other) => other.ring === own.ring), rising = dot(d, way) > 0;
        // At a corner a piece is cut along the slope's own other side, so nothing hangs over the eave.
        const slant = (other, end) => { const e = unit(sub(end ? other.a : other.b, end ? other.b : other.a)), into = dot(e, inward); return into > .05 ? Math.max(0, dot(e, d) * (end ? 1 : -1) / into) : 0; }, atA = slant(sides[(own.index + sides.length - 1) % sides.length], true), atB = slant(sides[(own.index + 1) % sides.length], false), [low, high] = rising ? [atA, atB] : [atB, atA];
        // `t` runs from the low end up whichever way the slope's own edge runs.
        const at = (t0, w, h) => { const t = Math.min(Math.max(t0, w * low), whole - w * high), x = dot(d, way) > 0 ? t : whole - t, k = x / whole, l = add(lean(own.index).map((v) => v * (1 - k)), lean(own.index + 1), k), rise = w ? s.n : l; return { p: add(add(add(own.a, d, x), inward, w), rise, h), rise, thick: 1, uv: [w, t], lay: [(t - from) / length, (t - from) / length] }; };
        for (let i = 0; i < count; i += 1) {
          const t0 = from + i * step, t1 = Math.min(whole - from, t0 + step * (piece ? 1.06 : 1)), up = edge.type === 'ridge' ? over : 0, h0 = front + up, h1 = (piece ? back : front) + up;
          pile.quad(at(t0, 0, h0), at(t0, wide, h0), at(t1, wide, h1), at(t1, 0, h1), s.n);
          pile.quad(at(t0, 0, 0), at(t0, wide, 0), at(t0, wide, h0), at(t0, 0, h0), way.map((v) => -v));
          pile.quad(at(t0, wide, 0), at(t1, wide, 0), at(t1, wide, h1), at(t0, wide, h0), inward);
          if (!piece || i === count - 1) pile.quad(at(t1, 0, 0), at(t1, wide, 0), at(t1, wide, h1), at(t1, 0, h1), way);
        }
      }
    }));
  }
  /** Runs of edges of these types, walking around the roof. */
  function runs(house, types) {
    const out = [];
    for (const rim of house.rims) {
      const list = rim.edges, yes = list.map((edge) => types.includes(edge.type)), first = yes.indexOf(false);
      if (first < 0) { if (list.length) out.push({ edges: list, closed: rim.closed }); continue; }
      let run = [];
      for (let i = 1; i <= list.length; i += 1) { const at = (first + i) % list.length; if (yes[at] && (rim.closed || at > first || !run.length || at !== 0)) run.push(list[at]); if ((!yes[at] || i === list.length) && run.length) { out.push({ edges: run, closed: false }); run = []; } }
    }
    return out;
  }
  /** A shape drawn along runs of edges, mitred at their corners. `profile`: [[out, up], ...] from the edge. */
  function sweep(pile, house, types, profile, { closed = false, lift = false } = {}, data) {
    for (const run of runs(house, types)) {
      const edges = run.edges.filter((edge) => Math.hypot(edge.b[0] - edge.a[0], edge.b[1] - edge.a[1]) > .05), outs = edges.map((edge) => G.outOf(edge));
      const corner = (i, j) => { const a = outs[i], b = outs[j]; if (!a || !b) return a || b; const k = 1 + a[0] * b[0] + a[1] * b[1]; return k < .3 ? a : [(a[0] + b[0]) / k, (a[1] + b[1]) / k]; };
      let gone = 0;
      edges.forEach((edge, i) => {
        const before = i ? i - 1 : run.closed ? edges.length - 1 : -1, after = i + 1 < edges.length ? i + 1 : run.closed ? 0 : -1, l = len(sub(edge.b, edge.a)), joined = (j, p, q) => j >= 0 && len(sub(p, q)) < .1;
        const start = joined(before, edges[before]?.b || [0, 0, 0], edge.a) ? corner(before, i) : outs[i], end = joined(after, edges[after]?.a || [0, 0, 0], edge.b) ? corner(i, after) : outs[i];
        const at = (p, m, [out, up], u, v) => ({ p: [p[0] + m[0] * out, p[1] + m[1] * out, p[2] + up], uv: [u, v], rise: lift ? edge.surface.n : undefined, thick: lift ? 1 : 0, lay: [u / (l || 1), u / (l || 1)] });
        const list = closed ? [...profile, profile[0]] : profile, middle = profile.reduce((sum, p) => [sum[0] + p[0] / profile.length, sum[1] + p[1] / profile.length], [0, 0]); let v = 0;
        pile.mark({ ...data, edge: edge.type });
        for (let k = 0; k + 1 < list.length; k += 1) {
          const p = list[k], q = list[k + 1], w = Math.hypot(q[0] - p[0], q[1] - p[1]), side = [(p[0] + q[0]) / 2 - middle[0], (p[1] + q[1]) / 2 - middle[1]], out = closed ? [outs[i][0] * side[0], outs[i][1] * side[0], side[1]] : [outs[i][0], outs[i][1], .01];
          pile.quad(at(edge.a, start, p, gone, v), at(edge.b, end, p, gone + l, v), at(edge.b, end, q, gone + l, v + w), at(edge.a, start, q, gone, v + w), out); v += w;
        }
        gone += l;
        const cap = (p, m, way) => { const tris = G.triangulate([profile]); for (const tri of tris) { const c = tri.map((x) => at(p, m, x, x[0], x[1])), n = [way[0], way[1], 0]; pile.fan(dot(cross(sub(c[1].p, c[0].p), sub(c[2].p, c[0].p)), n) < 0 ? c.reverse() : c, n); } };
        const d = G.flatUnit(edge.a, edge.b); if (start === outs[i] && before < 0) cap(edge.a, start, [-d[0], -d[1]]); if (end === outs[i] && after < 0) cap(edge.b, end, d);
      });
    }
  }
  /** A bar of `w` by `d` feet between two points. */
  function bar(pile, a, b, w, d, side) {
    const way = unit(sub(b, a)), s = unit(side), t = unit(cross(way, s)), l = len(sub(b, a));
    const at = (p, i, j, v) => ({ p: add(add(p, s, i * w / 2), t, j * d / 2), uv: [i * w / 2, v] });
    for (const [i, j, k, m, out] of [[-1, -1, 1, -1, t.map((x) => -x)], [1, -1, 1, 1, s], [1, 1, -1, 1, t], [-1, 1, -1, -1, s.map((x) => -x)]]) pile.quad(at(a, i, j, 0), at(a, k, m, 0), at(b, k, m, l), at(b, i, j, l), out);
    pile.quad(at(a, -1, -1, 0), at(a, 1, -1, 0), at(a, 1, 1, 0), at(a, -1, 1, 0), way.map((x) => -x)); pile.quad(at(b, -1, -1, 0), at(b, 1, -1, 0), at(b, 1, 1, 0), at(b, -1, 1, 0), way);
  }
  const GUTTER = [[.02, -.06], [.02, -.42], [.2, -.42], [.3, -.36], [.34, -.24], [.42, -.17], [.42, -.06], [.37, -.06], [.37, -.15], [.3, -.21], [.26, -.33], [.18, -.38], [.06, -.38], [.06, -.06]];
  function trim(pile, house, piece, data, spec = {}) {
    if (piece === 'gutters') sweep(pile, house, ['eave'], GUTTER, { closed: true }, data);
    else if (piece === 'fascia') sweep(pile, house, ['eave', 'rake', 'other'], [[0, -.01], [0, -FASCIA], [-.08, -FASCIA], [-.08, -.01]], { closed: true }, data);
    else if (piece === 'soffit') sweep(pile, house, ['eave', 'rake', 'other'], [[-.08, -FASCIA + .03], [-OVERHANG - .05, -FASCIA + .03]], {}, data);
    else if (piece === 'drip_edge') { house.roof.forEach((surface, index) => onSurface(pile, surface, { cover: 'line', edges: ['eave', 'rake'], width_in: 3 }, index, data)); sweep(pile, house, ['eave', 'rake'], [[.01, .03], [.03, -.16], [.06, -.2]], { lift: true }, data); }
    else if (piece === 'ridge_vent') caps(pile, house, ['ridge'], { width: .46, front: .06, ends: 1.2 }, data);
    else if (piece === 'ridge_cap') caps(pile, house, ['ridge', 'hip'], { width: .5, piece: .47, front: .028, back: .012, over: spec.vented ? .06 : 0 }, data);
    else if (piece === 'downspouts') for (const run of runs(house, ['eave'])) {
      const length = run.edges.reduce((sum, edge) => sum + len(sub(edge.b, edge.a)), 0); if (length < 6) continue;
      const first = run.edges[0], last = run.edges[run.edges.length - 1];
      for (const [edge, end] of length > 38 ? [[first, 0], [last, 1]] : [[last, 1]]) {
        const d = G.flatUnit(edge.a, edge.b), o = G.outOf(edge), l = Math.hypot(edge.b[0] - edge.a[0], edge.b[1] - edge.a[1]), t = end ? Math.max(l - 1.4, l / 2) : Math.min(1.4, l / 2), at = (out, z) => [edge.a[0] + d[0] * t + o[0] * out, edge.a[1] + d[1] * t + o[1] * out, z], z = edge.a[2];
        // Down to the ground, or to the roof below.
        const x = at(-OVERHANG + .16, 0), under = house.roof.filter((face) => face !== edge.surface && face.n[2] > .05 && inside(face, x)).map((face) => G.heightAt(face, x[0], x[1])).filter((h) => h < z - 2), stop = Math.max(house.ground + .3, ...under.map((h) => h + .25));
        pile.mark({ ...data, edge: 'eave' });
        bar(pile, at(.2, z - .38), at(-OVERHANG + .16, z - 1.35), .26, .2, [d[0], d[1], 0]); bar(pile, at(-OVERHANG + .16, z - 1.25), at(-OVERHANG + .16, stop), .26, .2, [d[0], d[1], 0]); bar(pile, at(-OVERHANG + .16, stop + .05), at(-OVERHANG + .75, stop - .12), .26, .2, [d[0], d[1], 0]);
      }
    }
  }
  /** Is a point of the plan under this surface? */
  function inside(surface, p) { let yes = false; const ring = surface.rings[0]; ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length]; if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1])) yes = !yes; }); return yes; }

  // ------------------------------------------------------------------ windows and doors
  /** One piece of an opening: its casing, frame and sash, glass, or the leaf itself. Any outline; real depth. */
  function opening(pile, item, piece, base, fit, data) {
    const { frame, type } = item, { rings, pieces } = G.lifted(frame, 0), [u0, v0, u1, v1] = frame.box, w = u1 - u0, h = v1 - v0, glazed = type === 'window' || type === 'skylight', small = Math.min(w, h);
    const square = rings[0].length === 4 && rings[0].every((p) => (Math.abs(p[0] - u0) < .12 || Math.abs(p[0] - u1) < .12) && (Math.abs(p[1] - v0) < .12 || Math.abs(p[1] - v1) < .12));
    const all = ['side'], sided = { ...frame, edges: frame.edges.map((edge) => ({ ...edge, type: 'side' })) };
    /** Flat pieces standing from `low` to `high` feet off the wall. */
    const raise = (list, low, high, uv) => {
      const at = (p, lift) => ({ p: G.place(frame, p, base + lift), uv: uv ? uv(p) : [p[0] - u0, p[1] - v0], lay: [(p[0] - u0) / w, (p[1] - v0) / h] });
      for (const part of list) pile.fan(part.map((p) => at(p, high)), frame.n);
      for (const [p, q] of G.outline(list)) pile.quad(at(p, low), at(q, low), at(q, high), at(p, high), add(frame.across.map((v) => v * (q[1] - p[1])), frame.up, -(q[0] - p[0])));
    };
    const box = (x, y, bw, bh) => [[[x, y, 0], [x + bw, y, 0], [x + bw, y + bh, 0], [x, y + bh, 0]]];
    const rim = Math.min(.2, small * .09), ring = G.strips(sided, rings, pieces, all, rim), body = ring.left;
    pile.mark({ ...data, opening: item.id });
    if (piece === 'trim') {
      if (type === 'skylight' || !square) return; const c = Math.min(.3, small * .14);
      raise(box(u0 - c, v0 - (type === 'window' ? c : 0), c, h + c + (type === 'window' ? c : 0)), 0, .07); raise(box(u1, v0 - (type === 'window' ? c : 0), c, h + c + (type === 'window' ? c : 0)), 0, .07); raise(box(u0, v1, w, c), 0, .07); raise(box(u0 - c, v1 + c, w + c * 2, .06), 0, .12);
      if (type === 'window') { raise(box(u0, v0 - c, w, c), 0, .07); raise(box(u0 - c - .04, v0 - .05, w + c * 2 + .08, .1), 0, .16); }
    } else if (piece === 'frame') {
      const high = type === 'skylight' ? .3 : .05; raise(ring.strips.flatMap((strip) => strip.pieces), 0, high);
      if (type === 'window' && square) { const x = u0 + rim, y = v0 + rim, iw = w - rim * 2, ih = h - rim * 2, bar2 = Math.min(.12, small * .05); if (h > w * 1.15) raise(box(x, y + ih / 2 - bar2 / 2, iw, bar2), -.05, .035); else if (w > h * 1.3) { const count = w > h * 2.4 ? 2 : 1; for (let k = 1; k <= count; k += 1) raise(box(x + iw * k / (count + 1) - bar2 / 2, y, bar2, ih), -.05, .035); } }
    } else if (piece === 'glass') { if (glazed) raise(body, -.05, type === 'skylight' ? .24 : -.02); }
    else if (piece === 'panel' && !glazed && type !== 'vent') raise(body.length ? body : pieces, -.05, .01, fit && ((p) => [(p[0] - u0) / w * fit[0], (p[1] - v0) / h * fit[1]]));
    else if (piece === 'panel' && type === 'vent') { raise(body, -.06, -.03); for (let y = v0 + rim; y < v1 - rim - .1; y += .26) raise(G.split(body, [[0, 1, y], [0, -1, -(y + .15)]]).inside, -.03, .03); }
  }

  /**
   * One layer. `spec`: { ribs: { every_in, width_in, height_in }, fit: [w, h], base: feet the openings stand off the wall }.
   */
  function layer(house, on, spec = {}, data = {}) {
    const pile = new Pile(), bars = spec.ribs && { every: spec.ribs.every_in / 12, width: spec.ribs.width_in / 12, height: spec.ribs.height_in / 12 };
    if (on.surface === 'roof') house.roof.forEach((surface, index) => { onSurface(pile, surface, on, index, { ...data, face: surface.id }); if (bars && (on.cover || 'all') === 'all') ribs(pile, surface, bars); });
    else if (on.surface === 'walls') {
      const kinds = { corners: ['corner'], base: ['base'], around_openings: ['opening'] };
      house.walls.forEach((surface, index) => { const target = kinds[on.cover] ? { cover: 'edges', edges: kinds[on.cover], width_in: on.width_in || (on.cover === 'base' ? 8 : 4) } : on; onSurface(pile, surface, target, index, { ...data, wall: surface.id }); if (bars && (on.cover || 'all') === 'all') ribs(pile, surface, bars); });
    } else if (on.surface === 'openings') { const wanted = on.piece && on.piece !== 'all' ? [on.piece] : ['trim', 'frame', 'panel']; for (const item of house.openings) if (!on.types || on.types.includes(item.type)) for (const piece of wanted) opening(pile, item, piece, spec.base || 0, spec.fit, data); }
    else if (on.surface === 'trim') trim(pile, house, on.piece, data, spec);
    return pile;
  }
  /** The biggest chimney: where it stands and the way the roof falls under it, wherever this home has one. */
  function chimney(house) {
    const wide = (ring) => Math.max(...ring.map((p) => p[0])) - Math.min(...ring.map((p) => p[0])) + Math.max(...ring.map((p) => p[1])) - Math.min(...ring.map((p) => p[1]));
    const cut = house.chimneys.slice().sort((a, b) => wide(b.ring) - wide(a.ring))[0];
    if (cut) return { n: cut.face.n, points: cut.ring.flatMap((p) => [p, [p[0], p[1], p[2] + 2.6]]) };
    // Measured with walls of its own.
    const wall = house.walls.filter((entry) => entry.source?.label === 'chimney').sort((a, b) => wide(b.rings[0]) - wide(a.rings[0]))[0];
    return wall ? { n: wall.n, points: wall.rings[0] } : null;
  }
  /** What is there whatever the set says: framing under a roof laid open, walls and trim no layer covers, chimneys. */
  function fixed(house, what, spec = {}) {
    const pile = new Pile();
    if (what === 'walls') house.walls.forEach((surface, index) => { pile.mark({ wall: surface.id }, index); slab(pile, surface, G.lifted(surface, 0).pieces); });
    else if (what === 'roof') house.roof.forEach((surface, index) => { if ((surface.n[2] > .996) !== !!spec.flat) return; pile.mark({ face: surface.id }, index); slab(pile, surface, G.lifted(surface, 0).pieces); });
    else if (what === 'framing') house.roof.forEach((surface, index) => { pile.mark({ face: surface.id }, index); if (surface.n[2] > .05) ribs(pile, surface, { every: 2, width: .125, height: -.46 }); });
    else if (['glass', 'frame', 'panel', 'trim'].includes(what)) for (const item of house.openings) if (!spec.types || spec.types.includes(item.type)) opening(pile, item, what, spec.base || 0, spec.fit, {});
    if (what === 'fascia' || what === 'soffit') trim(pile, house, what, {});
    // The low wall round a flat roof, and the metal on top of it.
    if (what === 'parapets') sweep(pile, house, ['parapet'], [[.02, -.4], [.02, 1.5], [-.62, 1.5], [-.62, -.05]], { closed: true }, {});
    if (what === 'coping') sweep(pile, house, ['parapet'], [[.1, 1.38], [.1, 1.62], [-.72, 1.62], [-.72, 1.38]], { closed: true }, {});
    if (what === 'chimneys') for (const item of house.chimneys) {
      const top = Math.max(...item.ring.map((p) => p[2])) + 2.6, low = Math.min(...item.ring.map((p) => p[2])) - .4, mid = item.ring.reduce((sum, p) => add(sum, p, 1 / item.ring.length), [0, 0, 0]); let u = 0; pile.mark({ face: item.face.id });
      item.ring.forEach((a, i) => { const b = item.ring[(i + 1) % item.ring.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]), at = (p, z, s) => ({ p: [p[0], p[1], z], uv: [s, z] }), d = G.flatUnit(a, b), out = sub(add(a, sub(b, a), .5), mid); pile.quad(at(a, low, u), at(b, low, u + l), at(b, top, u + l), at(a, top, u), [out[0], out[1], 0]); void d; u += l; });
      const lid = item.ring.map((p) => [mid[0] + (p[0] - mid[0]) * 1.12, mid[1] + (p[1] - mid[1]) * 1.12]); for (const [z, h] of [[top, .22]]) { for (const tri of G.triangulate([lid])) pile.fan(tri.map((p) => ({ p: [p[0], p[1], z + h], uv: p })), [0, 0, 1]); lid.forEach((a, i) => { const b = lid[(i + 1) % lid.length], at = (p, y) => ({ p: [p[0], p[1], y], uv: [0, y] }); pile.quad(at(a, z), at(b, z), at(b, z + h), at(a, z + h), [(a[0] + b[0]) / 2 - mid[0], (a[1] + b[1]) / 2 - mid[1], 0]); }); }
    }
    return pile;
  }
  /** Where a stepped cut through a surface runs: `steps` lines, lower layers showing first. A line is x*a + y*b >= c. */
  function steps(surface, count) {
    const slant = .28, a = 1, b = slant, ring = surface.rings5[0], at = ring.map((p) => p[0] * a + p[1] * b), low = Math.min(...at), high = Math.max(...at), span = high - low;
    // Equal shares of the slope itself, so a triangle's corner is not a step nobody sees.
    const cuts = [], { pieces } = G.lifted(surface, 0), sum = (list) => list.reduce((total, piece) => total + G.area2(piece), 0), whole = sum(pieces);
    for (let i = 0; i < count; i += 1) { const share = i / count; let from = low, to = high; for (let k = 0; k < 14 && i; k += 1) { const mid = (from + to) / 2; if (sum(G.split(pieces, [[a, b, mid]]).outside) / whole < share) from = mid; else to = mid; } cuts.push([a, b, i ? (from + to) / 2 : low - span * .05]); }
    return cuts;
  }
  return { Pile, prepare, chimney, layer, fixed, slab, steps, ribs, runs, OVERHANG };
});
