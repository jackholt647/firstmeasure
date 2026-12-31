/**
 * FMVisualGeometry: where a layer lies, worked out in feet, without a browser or 3D (docs/architecture/presentation-visuals.md).
 *
 * A surface (a slope of a roof, a wall) is a ring with holes in its own plane: u across, v up it, w off it. A layer covers
 * all of it, a strip along some of its edges, the joints of its sheets, or a row of ribs. Everything is cut to the surface
 * exactly, concave outlines and holes included, by cutting its triangles with the convex piece asked for.
 *
 * Layers lie on each other. Where two surfaces meet, each layer is carried to where its two lifted planes meet, so a ridge
 * has no gap and a valley no layer through another.
 *
 * House coordinates are the report's: feet, z up. Used by visual-engine.js and by the still picture (visual-still.js).
 */
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.FMVisualGeometry = make();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const arr = (value) => (Array.isArray(value) ? value : []);
  const EPS = 1e-6, NEAR = .03;
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], len = (a) => Math.hypot(a[0], a[1], a[2]), unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const key3 = (p) => `${Math.round(p[0] * 50)},${Math.round(p[1] * 50)},${Math.round(p[2] * 50)}`;
  const area2 = (ring) => ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

  /** The plane a ring lies in, whichever way it is wound. */
  function newell(ring) {
    const n = [0, 0, 0], o = ring[0];
    for (let i = 0; i < ring.length; i += 1) { const p = sub(ring[i], o), q = sub(ring[(i + 1) % ring.length], o); n[0] += (p[1] - q[1]) * (p[2] + q[2]); n[1] += (p[2] - q[2]) * (p[0] + q[0]); n[2] += (p[0] - q[0]) * (p[1] + q[1]); }
    return len(n) > 1e-9 ? unit(n) : null;
  }
  /** Points twice in a row and spikes that go out and straight back say nothing about a surface. */
  function tidy(ring) {
    let out = ring.filter((p, i) => len(sub(p, ring[(i + ring.length - 1) % ring.length])) > .01), again = true;
    while (again && out.length > 3) {
      again = false;
      out = out.filter((p, i) => { if (again) return true; const a = sub(out[(i + out.length - 1) % out.length], p), b = sub(out[(i + 1) % out.length], p), spike = len(cross(unit(a), unit(b))) < .002 && dot(a, b) > 0; if (spike) again = true; return !spike; });
    }
    return out.length >= 3 ? out : null;
  }

  // ------------------------------------------------------------------ cutting
  /** One cut through a polygon, `keep` where x*a + y*b >= c. Every number a point carries is carried along. */
  function clip(poly, a, b, c) {
    const out = [], at = (p) => p[0] * a + p[1] * b - c;
    for (let i = 0; i < poly.length; i += 1) {
      const p = poly[i], q = poly[(i + 1) % poly.length], s = at(p), t = at(q);
      if (s >= 0) out.push(p);
      // Always worked out from the same end, so two triangles that share a side are cut at the very same point.
      if ((s >= 0) !== (t >= 0)) { const first = p[0] < q[0] || (p[0] === q[0] && p[1] < q[1]), [x, y, k] = first ? [p, q, s / (s - t)] : [q, p, t / (t - s)]; out.push(x.map((v, j) => v + (y[j] - v) * k)); }
    }
    return out.length >= 3 && Math.abs(area2(out)) > 1e-7 ? out : null;
  }
  /** Splits convex pieces by a convex region, a list of [a, b, c]: what is in it, and what is left. */
  function split(pieces, region) {
    let inside = pieces; const outside = [];
    for (const [a, b, c] of region) {
      const next = [];
      for (const piece of inside) { const yes = clip(piece, a, b, c), no = clip(piece, -a, -b, -c); if (yes) next.push(yes); if (no) outside.push(no); }
      inside = next;
      if (!inside.length) break;
    }
    return { inside, outside };
  }

  /** Ear cutting with holes. `rings`: the outline, then the holes, each a list of points in the plane. */
  function triangulate(rings) {
    let outer = rings[0].slice(); if (area2(outer) < 0) outer.reverse();
    const holes = rings.slice(1).map((ring) => (area2(ring) > 0 ? ring.slice().reverse() : ring.slice())).sort((a, b) => Math.max(...b.map((p) => p[0])) - Math.max(...a.map((p) => p[0])));
    const crosses = (a, b, p, q) => { const o = (x, y, z) => (y[0] - x[0]) * (z[1] - x[1]) - (y[1] - x[1]) * (z[0] - x[0]); return o(a, b, p) * o(a, b, q) < -EPS * EPS && o(p, q, a) * o(p, q, b) < -EPS * EPS; };
    holes.forEach((hole, index) => {
      // A bridge from the hole to the nearest corner it can see.
      const waiting = holes.slice(index); let best = null;
      hole.forEach((h, i) => outer.forEach((p, j) => {
        const d = (p[0] - h[0]) ** 2 + (p[1] - h[1]) ** 2; if (best && d >= best.d) return;
        const before = outer[(j + outer.length - 1) % outer.length], after = outer[(j + 1) % outer.length], turn = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        const open = turn(before, p, after) >= 0 ? turn(p, after, h) >= 0 && turn(before, p, h) >= 0 : turn(p, after, h) >= 0 || turn(before, p, h) >= 0;
        if (!open || [outer, ...waiting].some((ring) => ring.some((a, k) => crosses(p, h, a, ring[(k + 1) % ring.length])))) return;
        best = { d, i, j };
      }));
      if (best) outer = [...outer.slice(0, best.j + 1), ...hole.slice(best.i), ...hole.slice(0, best.i + 1), ...outer.slice(best.j)];
    });
    const out = [], list = outer, turn = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]), same = (a, b) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
    while (list.length > 3) {
      let pick = -1, score = -Infinity;
      for (let i = 0; i < list.length; i += 1) {
        const a = list[(i + list.length - 1) % list.length], b = list[i], c = list[(i + 1) % list.length], t = turn(a, b, c);
        if (Math.abs(t) < 1e-10) { pick = i; score = Infinity; break; }
        if (t < 0) continue;
        if (list.some((p) => !same(p, a) && !same(p, b) && !same(p, c) && turn(a, b, p) > -1e-10 && turn(b, c, p) > -1e-10 && turn(c, a, p) > -1e-10)) continue;
        // The roundest ear first: long slivers shade badly.
        const s = t / ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (b[0] - c[0]) ** 2 + (b[1] - c[1]) ** 2 + (a[0] - c[0]) ** 2 + (a[1] - c[1]) ** 2);
        if (s > score) { score = s; pick = i; }
      }
      if (pick < 0) pick = list.findIndex((b, i) => turn(list[(i + list.length - 1) % list.length], b, list[(i + 1) % list.length]) > 0);
      if (pick < 0) break;
      const a = list[(pick + list.length - 1) % list.length], b = list[pick], c = list[(pick + 1) % list.length];
      if (Math.abs(turn(a, b, c)) >= 1e-10) out.push([a, b, c]);
      list.splice(pick, 1);
    }
    if (list.length === 3 && Math.abs(turn(...list)) > 1e-10) out.push(list.slice());
    return rounder(out, turn);
  }
  /** Turns the shared side of two triangles where the other way round leaves no sliver: on a slope that is slightly bent, a sliver stands up like a wall. */
  function rounder(out, turn) {
    const cosine = (p, a, b) => { const x = [a[0] - p[0], a[1] - p[1]], y = [b[0] - p[0], b[1] - p[1]]; return (x[0] * y[0] + x[1] * y[1]) / (Math.hypot(...x) * Math.hypot(...y) || 1); };
    for (let round = 0, again = out.length > 1; again && round < 40; round += 1) {
      again = false;
      for (let i = 0; i < out.length; i += 1) for (let j = i + 1; j < out.length; j += 1) {
        const k = out[i].findIndex((p, at) => { const q = out[i][(at + 1) % 3], m = out[j].indexOf(q); return m >= 0 && out[j][(m + 1) % 3] === p; }); if (k < 0) continue;
        const a = out[i][k], b = out[i][(k + 1) % 3], c = out[i][(k + 2) % 3], d = out[j].find((p) => p !== a && p !== b);
        // The two corners across from the side, together more than half a turn: the other side is the better one.
        if (!d || Math.acos(clampOne(cosine(c, a, b))) + Math.acos(clampOne(cosine(d, a, b))) < Math.PI + 1e-6 || turn(c, d, b) < 1e-9 || turn(d, c, a) < 1e-9) continue;
        out[i] = [c, d, b]; out[j] = [d, c, a]; again = true;
      }
    }
    return out;
  }
  const clampOne = (v) => Math.min(1, Math.max(-1, v));

  // ------------------------------------------------------------------ surfaces
  /**
   * Prepares surfaces that meet each other. `list`: [{ id, ring, holes?, normal? }]; `up`: which way is out when the ring
   * does not say (a roof faces the sky); `typeOf(surface, a, b, hole)`: the kind of an edge.
   */
  function prepare(list, up, typeOf) {
    const surfaces = [], corners = new Map(), sides = new Map();
    // A corner of one surface on another's side is a corner of both, or a hair of light shows between them.
    const all = [...new Map(list.flatMap((entry) => [entry.ring, ...arr(entry.holes)].flat()).map((p) => [key3(p), p])).values()];
    const cells = new Map(), size = 8, cell = (p) => `${Math.floor(p[0] / size)},${Math.floor(p[1] / size)}`;
    all.forEach((p) => { const at = cell(p); if (!cells.has(at)) cells.set(at, []); cells.get(at).push(p); });
    const joined = (ring) => ring.flatMap((a, i) => {
      const b = ring[(i + 1) % ring.length], d = sub(b, a), l = len(d), between = [];
      if (l < .1) return [a];
      for (let x = Math.floor(Math.min(a[0], b[0]) / size - .01); x <= Math.floor(Math.max(a[0], b[0]) / size + .01); x += 1) for (let y = Math.floor(Math.min(a[1], b[1]) / size - .01); y <= Math.floor(Math.max(a[1], b[1]) / size + .01); y += 1) {
        for (const p of cells.get(`${x},${y}`) || []) { const t = dot(sub(p, a), d) / l; if (t > .05 && t < l - .05 && len(sub(p, add(a, d, t / l))) < NEAR) between.push([t, p]); }
      }
      return [a, ...between.sort((p, q) => p[0] - q[0]).map(([, p]) => p)];
    });
    for (const entry of list) {
      const ring = tidy(arr(entry.ring).map((p) => p.map(Number)));
      if (!ring) continue;
      let n = newell(ring); if (!n) continue;
      const facing = entry.normal || (up ? up(entry, n) : n);
      if (dot(n, facing) < 0) n = n.map((v) => -v);
      const across = Math.hypot(n[0], n[1]) > .02 ? unit([-n[1], n[0], 0]) : [1, 0, 0], rise = unit(cross(n, across));
      const o = ring.reduce((a, b) => (b[2] < a[2] - .01 ? b : a)), flat = (p) => { const d = sub(p, o); return [dot(d, across), dot(d, rise), dot(d, n)]; };
      const wind = (points, hole) => { const uv = points.map(flat), flip = (area2(uv) < 0) !== !!hole; return flip ? points.slice().reverse() : points; };
      const rings = [wind(joined(ring), false), ...arr(entry.holes).map((hole) => tidy(hole)).filter(Boolean).map((hole) => wind(joined(hole), true))];
      const surface = { id: entry.id, source: entry, n, across, up: rise, o, flat, rings, uv: rings.map((points) => points.map(flat)), edges: [] };
      // Rows and joints start at the lowest edge, at its left end.
      const low = surface.uv[0].filter((p) => p[1] < .2); surface.start = low.length ? Math.min(...low.map((p) => p[0])) : Math.min(...surface.uv[0].map((p) => p[0]));
      surface.box = surface.uv[0].reduce((box, p) => [Math.min(box[0], p[0]), Math.min(box[1], p[1]), Math.max(box[2], p[0]), Math.max(box[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity]);
      surface.area = surface.uv.reduce((sum, points) => sum + area2(points), 0);
      rings.forEach((points, r) => points.forEach((a, i) => {
        const b = points[(i + 1) % points.length], edge = { surface, ring: r, index: i, a, b, type: '' };
        surface.edges.push(edge);
        const side = `${key3(a)}|${key3(b)}`; sides.set(side, [...(sides.get(side) || []), edge]);
        const at = key3(a); if (!corners.has(at)) corners.set(at, new Set()); corners.get(at).add(surface);
      }));
      surfaces.push(surface);
    }
    for (const surface of surfaces) for (const edge of surface.edges) edge.twin = (sides.get(`${key3(edge.b)}|${key3(edge.a)}`) || []).find((other) => other.surface !== surface) || null;
    for (const surface of surfaces) {
      for (const edge of surface.edges) edge.type = typeOf ? typeOf(surface, edge) || 'other' : 'other';
      surface.lean = surface.rings.map((points) => points.map((p) => leanOf(p, surface, corners.get(key3(p)))));
      surface.rings5 = surface.uv.map((points, r) => points.map((p, i) => [...p, dot(surface.lean[r][i], surface.across), dot(surface.lean[r][i], surface.up)]));
    }
    return surfaces;
  }
  /**
   * Which way a corner goes, per foot of lift, to stay on every lifted plane that meets there: the shortest x with n·x = 1
   * for each. Where more planes meet than one point can stay on, the nearest to all. Every surface there gets the same
   * answer, so no light shows between two of them.
   */
  function leanOf(p, surface, met) {
    const planes = []; for (const { n } of [...(met || [surface])].sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))) if (planes.every((other) => dot(n, other) < .99999)) planes.push(n);
    if (planes.length < 2) return surface.n;
    const sum = planes.reduce((all, n) => add(all, n), [0, 0, 0]);
    for (const soft of [1e-7, 1e-3, .01, .05, .2]) {
      const [a, b, c] = [0, 1, 2].map((i) => [0, 1, 2].map((j) => planes.reduce((all, n) => all + n[i] * n[j], i === j ? soft : 0))), ab = cross(a, b), det = dot(ab, c); if (Math.abs(det) < 1e-18) continue;
      const bc = cross(b, c), ca = cross(c, a), x = [0, 1, 2].map((i) => (bc[i] * sum[0] + ca[i] * sum[1] + ab[i] * sum[2]) / det);
      if (len(x) < 2.6) return dot(x, surface.n) > .3 ? x : surface.n;
    }
    return surface.n;
  }
  /**
   * A point on a surface is [u, v, w, lu, lv]: across, up, what the report's own corner is off the plane, and how far it
   * moves across and up per foot of lift. Cutting carries all five along, so a cut corner stays on every lifted plane too.
   */
  function lifted(surface, lift) {
    const rings = lift ? surface.rings5.map((ring) => ring.map((p) => [p[0] + p[3] * lift, p[1] + p[4] * lift, p[2]])) : surface.rings5;
    return { rings, pieces: lift ? filled(rings) : surface.pieces || (surface.pieces = filled(rings)) };
  }
  /** The triangles of an outline without its holes. Where a hole touches the outline or another hole (a wall that is nearly all garage door), each is cut out of the plain outline instead. */
  function filled(rings) {
    const pieces = triangulate(rings); if (rings.length < 2) return pieces;
    const size = (list) => list.reduce((sum, piece) => sum + Math.abs(area2(piece)), 0), whole = Math.abs(area2(rings[0])), wanted = whole - size(rings.slice(1));
    if (Math.abs(size(pieces) - wanted) < whole * .002) return pieces;
    return rings.slice(1).flatMap((hole) => triangulate([hole])).reduce((left, tri) => {
      const region = tri.map((p, i) => { const q = tri[(i + 1) % 3], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, a = -(q[1] - p[1]) / l, b = (q[0] - p[0]) / l; return [a, b, p[0] * a + p[1] * b]; });
      return left.flatMap((piece) => { const { inside, outside } = split([piece], region); return inside.length ? outside : [piece]; });
    }, triangulate([rings[0]]));
  }
  const place = (surface, p, lift) => { const k = lift || 0, u = p[0] + (p[3] || 0) * k, v = p[1] + (p[4] || 0) * k, w = p[2] + k, { o, across, up, n } = surface; return [o[0] + across[0] * u + up[0] * v + n[0] * w, o[1] + across[1] * u + up[1] * v + n[1] * w, o[2] + across[2] * u + up[2] * v + n[2] * w]; };
  /** Where a point goes per foot of lift. */
  const rising = (surface, p) => { const { across, up, n } = surface, lu = p[3] || 0, lv = p[4] || 0; return [n[0] + across[0] * lu + up[0] * lv, n[1] + across[1] * lu + up[1] * lv, n[2] + across[2] * lu + up[2] * lv]; };

  /** The strip in from an edge, as a convex region and the way its own material runs: along the edge, then in from it. */
  function band(surface, rings, edge, width, types, from = 0) {
    const ring = rings[edge.ring], a = ring[edge.index], b = ring[(edge.index + 1) % ring.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l < .02) return null;
    const d = [(b[0] - a[0]) / l, (b[1] - a[1]) / l], n = [-d[1], d[0]], base = a[0] * n[0] + a[1] * n[1], s0 = a[0] * d[0] + a[1] * d[1], s1 = s0 + l;
    const list = surface.edges.filter((other) => other.ring === edge.ring), next = list[(edge.index + 1) % list.length], last = list[(edge.index + list.length - 1) % list.length];
    // Where the outline turns back on itself the strip goes on around the corner; on a straight run it just stops.
    const past = (other, end) => { if (!types.includes(other.type)) return 0; const p = other.ring === undefined ? null : rings[other.ring], q = p[other.index], r = p[(other.index + 1) % p.length], e = [r[0] - q[0], r[1] - q[1]], turn = end ? d[0] * e[1] - d[1] * e[0] : e[0] * d[1] - e[1] * d[0]; return turn < -.02 * Math.hypot(...e) ? width + from : 0; };
    return { region: [[n[0], n[1], base + from - (from ? 0 : .005)], [-n[0], -n[1], -(base + from + width)], [d[0], d[1], s0 - past(last, false) - .002], [-d[0], -d[1], -(s1 + past(next, true)) - .002]], along: d, inward: n, at: [s0, base + from], length: l };
  }
  /**
   * What a strip layer covers: [{ pieces, frame }]. A corner two strips share belongs to the first type asked for, so
   * nothing lies in the same place twice.
   */
  function strips(surface, rings, pieces, types, width, from = 0) {
    let left = pieces; const out = [];
    for (const type of types) for (const edge of surface.edges.filter((entry) => entry.type === type)) {
      const wide = typeof width === 'function' ? width(edge) : width, strip = wide > 0 && band(surface, rings, edge, wide, types, from);
      if (!strip) continue;
      const cut = split(left, strip.region); left = cut.outside;
      if (cut.inside.length) out.push({ pieces: cut.inside, edge, frame: { along: strip.along, inward: strip.inward, at: strip.at, length: strip.length } });
    }
    return { strips: out, left };
  }
  /** The joints between sheets laid from the lowest edge, every other row moved half a sheet. */
  function joints(surface, pieces, sheet, width) {
    const [long, tall] = sheet, [u0, v0, u1, v1] = surface.box, half = width / 2, out = [];
    let left = pieces;
    const take = (region, along, at) => { const cut = split(left, region); left = cut.outside; if (cut.inside.length) out.push({ pieces: cut.inside, frame: { along, inward: [-along[1], along[0]], at } }); };
    for (let row = 1; row * tall < v1; row += 1) if (row * tall > v0) take([[0, 1, row * tall - half], [0, -1, -(row * tall + half)]], [1, 0], [0, row * tall - half]);
    for (let row = Math.floor(v0 / tall); row * tall < v1; row += 1) {
      const first = surface.start + (row % 2 ? long / 2 : 0);
      for (let k = Math.ceil((u0 - first) / long); first + k * long < u1; k += 1) { const u = first + k * long; if (u > u0 + half) take([[1, 0, u - half], [-1, 0, -(u + half)], [0, 1, row * tall], [0, -1, -(row + 1) * tall]], [0, 1], [row * tall, -(u + half)]); }
    }
    return out;
  }
  /** Where the line x*a + y*b = c is on a surface: [[from, to], ...] from its right to its left end. */
  function crossing(rings, a, b, c) {
    const at = [], side = (p) => p[0] * a + p[1] * b - c, along = (p) => p[1] * a - p[0] * b;
    for (const ring of rings) ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length], s = side(p), t = side(q); if ((s > 0) !== (t > 0)) { const k = s / (s - t); at.push(p.map((v, j) => v + (q[j] - v) * k)); } });
    at.sort((p, q) => along(p) - along(q));
    const out = []; for (let i = 0; i + 1 < at.length; i += 2) if (along(at[i + 1]) - along(at[i]) > .02) out.push([at[i], at[i + 1]]);
    return out;
  }
  /** The outside of a set of pieces: every side that no other piece of it shares. */
  function outline(pieces) {
    const k = (p) => `${Math.round(p[0] * 2000)},${Math.round(p[1] * 2000)}`, sides = new Map();
    for (const piece of pieces) piece.forEach((p, i) => { const q = piece[(i + 1) % piece.length], a = k(p), b = k(q); if (a === b) return; if (sides.has(`${b}|${a}`)) sides.delete(`${b}|${a}`); else sides.set(`${a}|${b}`, [p, q]); });
    return [...sides.values()];
  }

  // ------------------------------------------------------------------ a house
  /** What an edge is when a scene drawn by hand did not say. A report always says. */
  function guess(surface, edge) {
    const { a, b, twin } = edge, level = Math.abs(a[2] - b[2]) < .12 * Math.max(.5, Math.hypot(a[0] - b[0], a[1] - b[1]));
    if (edge.ring) return 'chimney';
    if (twin) {
      const mid = add(a, sub(b, a), .5), inward = cross(surface.n, unit(sub(b, a))), folded = dot(inward, twin.surface.n); // > 0: the other plane rises over this one
      if (Math.abs(folded) < .01) return 'other';
      return folded > 0 ? 'valley' : level && mid ? 'ridge' : 'hip';
    }
    if (surface.n[2] > .999) return 'eave';
    return !level ? 'rake' : a[2] < surface.o[2] + surface.up[2] * (surface.box[3] - surface.box[1]) * .5 ? 'eave' : 'ridge';
  }
  /** Reports call every open side of a small roof an eave. Water runs off the low one only: a sloped side is a rake, the top one is where a wall stands. */
  function low(surface, edge) {
    if (edge.twin || edge.ring || surface.n[2] > .996) return 'eave';
    const d = unit(sub(edge.b, edge.a)); if (Math.abs(d[2]) > .16) return 'rake';
    return cross(surface.n, d)[2] < -.05 ? 'wall_head' : 'eave';
  }
  function roofOf(house) {
    const said = new Map(), side = (face, a, b) => `${face}|${[key3(a), key3(b)].sort().join('|')}`, known = new Set();
    arr(house.edges).forEach((edge) => { said.set(side(edge.face, edge.a, edge.b), edge.type); known.add(edge.face); });
    return prepare(arr(house.faces), () => [0, 0, 1], (surface, edge) => {
      const type = said.get(side(surface.id, edge.a, edge.b));
      if (type) return type === 'eave' ? low(surface, edge) : type;
      if (edge.ring || !known.has(surface.id)) return guess(surface, edge);
      // A side cut in two by another surface's corner keeps the kind of the whole side.
      const whole = arr(house.edges).find((entry) => { if (entry.face !== surface.id) return false; const d = sub(entry.b, entry.a), l = len(d); return l > .1 && [edge.a, edge.b].every((p) => { const t = dot(sub(p, entry.a), d) / l; return t > -.05 && t < l + .05 && len(sub(p, add(entry.a, d, t / l))) < .06; }); });
      return whole?.type === 'eave' ? low(surface, edge) : whole?.type || 'other';
    });
  }
  /**
   * The open edges of a roof in the order one walks around it, on over ridges and valleys from slope to slope: what walls,
   * gutters and fascia follow. Each is { edges, closed }.
   */
  function rims(roof) {
    const seen = new Set(), next = (edge) => { let at = edge; for (let i = 0; i < 40; i += 1) { const list = at.surface.edges.filter((other) => other.ring === at.ring); at = list[(at.index + 1) % list.length]; if (!at.twin) return at; at = at.twin; } return null; };
    const out = [];
    for (const surface of roof) for (const edge of surface.edges) {
      if (edge.twin || edge.ring || seen.has(edge)) continue;
      const edges = []; let at = edge;
      while (at && !seen.has(at) && !at.ring) { seen.add(at); edges.push(at); at = next(at); }
      out.push({ edges, closed: at === edge });
    }
    return out;
  }
  const flatUnit = (a, b) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
  const outOf = (edge) => { const d = flatUnit(edge.a, edge.b); return [d[1], -d[0]]; }; // the slope is on the left of its own edges
  const meets = (p, d, q, e) => { const t = d[0] * e[1] - d[1] * e[0]; if (Math.abs(t) < .05) return null; return ((q[0] - p[0]) * e[1] - (q[1] - p[1]) * e[0]) / t; };
  /** Height of a surface over a point of the plan. */
  const heightAt = (surface, x, y) => surface.o[2] - (surface.n[0] * (x - surface.o[0]) + surface.n[1] * (y - surface.o[1])) / (surface.n[2] || 1);

  /** The same on the slope as it is drawn: a report's corners are not always in one plane. */
  function drawnAt(surface, x, y) {
    const plane = heightAt(surface, x, y);
    if (!surface.uv.some((ring) => ring.some((p) => Math.abs(p[2]) > .05))) return plane;
    let best = null;
    for (const piece of lifted(surface, 0).pieces) {
      const [a, b, c] = piece.map((p) => place(surface, p)), t = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); if (Math.abs(t) < 1e-9) continue;
      const k = ((x - a[0]) * (c[1] - a[1]) - (y - a[1]) * (c[0] - a[0])) / t, m = ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / t, off = Math.max(0, -k, -m, k + m - 1), z = a[2] + (b[2] - a[2]) * k + (c[2] - a[2]) * m;
      if (!best || off < best.off) best = { off, z };
    }
    return best && best.off < .05 ? best.z : plane;
  }

  /** Plain walls under the eaves and rakes, an overhang in from them, when only the roof was measured. */
  function plainWalls(roof, ground, overhang = 1) {
    const out = [], stands = (edge) => ['eave', 'rake', 'parapet', 'other', 'transition', 'ridge', 'wall_head'].includes(edge.type);
    for (const rim of rims(roof)) {
      const xs = rim.edges.flatMap((edge) => [edge.a[0], edge.b[0]]), ys = rim.edges.flatMap((edge) => [edge.a[1], edge.b[1]]), small = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
      const over = Math.min(overhang, small * .12), into = (edge) => (stands(edge) && edge.type !== 'parapet' ? over : .05);
      const line = rim.edges.filter((edge) => Math.hypot(edge.a[0] - edge.b[0], edge.a[1] - edge.b[1]) > .05).map((edge) => { const o = outOf(edge), k = into(edge); return { edge, d: flatUnit(edge.a, edge.b), a: [edge.a[0] - o[0] * k, edge.a[1] - o[1] * k], b: [edge.b[0] - o[0] * k, edge.b[1] - o[1] * k] }; });
      const count = line.length;
      line.forEach((entry, i) => {
        const l = Math.hypot(entry.b[0] - entry.a[0], entry.b[1] - entry.a[1]), after = rim.closed || i + 1 < count ? line[(i + 1) % count] : null, before = rim.closed || i ? line[(i + count - 1) % count] : null;
        const end = after && meets(entry.a, entry.d, after.a, after.d), start = before && meets(entry.a, entry.d, before.a, before.d), t1 = end == null || Math.abs(end - l) > 6 ? l : end, t0 = start == null || Math.abs(start) > 6 ? 0 : start;
        if (t1 - t0 < .15 || !stands(entry.edge)) return;
        const at = (t) => [entry.a[0] + entry.d[0] * t, entry.a[1] + entry.d[1] * t], p = at(t0), q = at(t1), under = (x) => Math.max(ground + .1, drawnAt(entry.edge.surface, x[0], x[1]) - .12 / Math.max(.3, entry.edge.surface.n[2])), o = outOf(entry.edge);
        out.push({ id: `side_${out.length}`, normal: [o[0], o[1], 0], ring: [[p[0], p[1], ground], [q[0], q[1], ground], [q[0], q[1], under(q)], [p[0], p[1], under(p)]] });
      });
    }
    return out;
  }
  const within = (ring, p) => ring.reduce((is, a, i) => { const b = ring[(i + 1) % ring.length]; return (a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) ? !is : is; }, false);
  /**
   * Which way is out of a wall: from places all over it, the side that sees the open air. A wall with a garage against its
   * lower half is only outside above it; one that sees the air both ways, a gable up in the roof, has the roof over its
   * back; one that sees none either way goes by how many walls a level line crosses.
   */
  function outward(walls, roof) {
    const covers = roof.map((surface) => ({ surface, rings: surface.rings[0].map((p) => [p[0], p[1]]) })), under = (p) => covers.some(({ surface, rings }) => Math.abs(surface.n[2]) > .05 && within(rings, p) && heightAt(surface, p[0], p[1]) > p[2] - .3);
    const plan = walls.map((wall) => { const zs = wall.ring.map((p) => p[2]); return { wall, low: Math.min(...zs), high: Math.max(...zs) }; });
    const hits = (own, from, d) => {
      const z = from[2]; let count = 0;
      for (const { wall, low, high } of plan) {
        if (wall === own || z < low || z > high) continue;
        const cut = []; wall.ring.forEach((p, i) => { const q = wall.ring[(i + 1) % wall.ring.length]; if ((p[2] > z) !== (q[2] > z)) { const t = (z - p[2]) / (q[2] - p[2]); cut.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); } });
        cut.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
        for (let i = 0; i + 1 < cut.length; i += 2) { const [p, q] = [cut[i], cut[i + 1]], e = [q[0] - p[0], q[1] - p[1]], t = d[0] * e[1] - d[1] * e[0]; if (Math.abs(t) < 1e-6) continue; const s = ((p[0] - from[0]) * e[1] - (p[1] - from[1]) * e[0]) / t, k = ((p[0] - from[0]) * d[1] - (p[1] - from[1]) * d[0]) / t; if (s > 0 && k >= 0 && k < 1) count += 1; }
      }
      return count;
    };
    return (entry, n) => {
      if (Math.hypot(n[0], n[1]) < .3) return n;
      const d = unit([n[0], n[1], 0]), back = [-d[0], -d[1], 0], along = [-d[1], d[0], 0], o = entry.ring[0], uv = entry.ring.map((p) => [dot(sub(p, o), along), p[2]]); let open = 0, odd = 0, free = 0, roofed = 0;
      for (const piece of triangulate([uv])) for (const [a, b, c] of [[1, 1, 1], [4, 1, 1], [1, 4, 1], [1, 1, 4]]) {
        const k = a + b + c, size = Math.abs(area2(piece)), u = (piece[0][0] * a + piece[1][0] * b + piece[2][0] * c) / k, z = (piece[0][1] * a + piece[1][1] * b + piece[2][1] * c) / k, at = [o[0] + along[0] * u, o[1] + along[1] * u, z];
        const ahead = hits(entry, add(at, d, .05), d), behind = hits(entry, add(at, back, .05), back); open += size * ((ahead ? 0 : 1) - (behind ? 0 : 1)); odd += size * (ahead % 2 ? -1 : 1);
        if (!ahead && !behind) { free += size; for (const far of [2.5, 4.5]) roofed += size * ((under(add(at, back, far)) ? 1 : 0) - (under(add(at, d, far)) ? 1 : 0)); }
      }
      return (Math.abs(open) > .5 ? open : free && Math.abs(roofed) > free * .2 ? roofed : odd) < 0 ? n.map((v) => -v) : n;
    };
  }
  /** Walls with their openings cut out, facing out. Edge kinds: corner, inside, base, top, opening, end. */
  function wallsOf(list, openings, roof = []) {
    const over = (wall, n, p) => { const flat = Math.abs(n[0]) > Math.abs(n[1]) ? 1 : 0, at = (q) => (Math.abs(n[2]) > .7 ? [q[0], q[1]] : [q[flat], q[2]]); return within(wall.ring.map(at), at(p)); };
    // Reports draw a wall up to the roof's own face; a real one stops under the deck, or its top edge shows through the roof.
    const under = (p) => { let z = p[2]; for (const surface of roof) if (surface.n[2] > .2 && within(surface.rings[0], p)) { const top = heightAt(surface, p[0], p[1]); if (Math.abs(top - p[2]) < .25) z = Math.min(z, top - .1); } return z === p[2] ? p : [p[0], p[1], z]; };
    const cut = list.map((entry) => {
      const wall = { ...entry, ring: entry.ring.map(under) };
      const holes = arr(wall.holes).slice(), n = newell(wall.ring);
      for (const opening of openings) {
        if (!n) continue;
        const mid = opening.ring.reduce((sum, p) => add(sum, p, 1 / opening.ring.length), [0, 0, 0]);
        // A window can be a small wall of its own, lying in a bigger one: the bigger one is cut too.
        if (opening.wall !== wall.id && (opening.ring.some((p) => Math.abs(dot(sub(p, wall.ring[0]), n)) > .35) || !over(wall, n, mid))) continue;
        if (holes.some((hole) => len(sub(hole.reduce((sum, p) => add(sum, p, 1 / hole.length), [0, 0, 0]), mid)) < .3)) continue;
        holes.push(opening.ring.map((p) => add(p, n, -dot(sub(p, wall.ring[0]), n))));
      }
      return { ...wall, holes };
    });
    return prepare(cut, outward(cut, roof), (surface, edge) => {
      if (edge.ring) return 'opening';
      const d = unit(sub(edge.b, edge.a));
      if (Math.abs(d[2]) > .9) { if (!edge.twin) return 'end'; const inward = cross(surface.n, d), fold = dot(inward, edge.twin.surface.n); return Math.abs(fold) < .1 ? 'flat' : fold < 0 ? 'corner' : 'inside'; }
      return cross(surface.n, d)[2] > 0 ? 'base' : 'top';
    });
  }

  return { arr, sub, add, dot, len, unit, cross, area2, newell, tidy, clip, split, triangulate, prepare, lifted, place, rising, band, strips, joints, crossing, outline, guess, roofOf, rims, outOf, flatUnit, meets, heightAt, plainWalls, wallsOf, key3 };
});
