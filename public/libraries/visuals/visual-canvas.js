/**
 * FMVisualCanvas: draws the engine's scene without a graphics card (docs/architecture/presentation-visuals.md, "Print").
 *
 * A PDF, a page picture and a device that will not give 3D still get the same view of the same triangles, with the sun, the
 * shadows and the materials, on an ordinary canvas. Exact, and slower: a second for a full page picture, so while something
 * moves it draws fewer dots.
 *
 *   FMVisualCanvas.draw({ scene, camera, sun, hemi, width, height, to, share, world })
 */
(function (root) {
  'use strict';
  const T = root.THREE;
  const LIGHT = new Float32Array(256); for (let i = 0; i < 256; i += 1) { const v = i / 255; LIGHT[i] = v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }
  const SHOWN = new Uint8ClampedArray(4097); for (let i = 0; i <= 4096; i += 1) { const v = i / 4096; SHOWN[i] = Math.round(255 * (v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055)); }
  const shown = (v) => SHOWN[v >= 1 ? 4096 : v <= 0 ? 0 : (v * 4096) | 0];

  // ------------------------------------------------------------------ pictures, small to large
  const kept = new WeakMap();
  function pyramid(texture) {
    const image = texture?.image; if (!image || !(image.width || image.naturalWidth)) return null;
    if (kept.has(image)) return kept.get(image);
    let levels = null;
    try {
      const most = 1024, W = image.naturalWidth || image.width, H = image.naturalHeight || image.height, two = (n) => 2 ** Math.round(Math.log2(Math.max(1, Math.min(most, n))));
      let c = document.createElement('canvas'); c.width = two(W); c.height = two(H); let p = c.getContext('2d', { willReadFrequently: true }); p.drawImage(image, 0, 0, c.width, c.height);
      let data = p.getImageData(0, 0, c.width, c.height).data, w = c.width, h = c.height; levels = [{ w, h, data }];
      while (w > 1 || h > 1) {
        const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1), next = new Uint8ClampedArray(nw * nh * 4), sx = w > 1 ? 1 : 0, sy = h > 1 ? 1 : 0;
        for (let y = 0; y < nh; y += 1) for (let x = 0; x < nw; x += 1) { const a = ((y << sy) * w + (x << sx)) * 4, b = a + sx * 4, d = a + sy * w * 4, e = d + sx * 4, o = (y * nw + x) * 4; for (let k = 0; k < 4; k += 1) next[o + k] = (data[a + k] + data[b + k] + data[d + k] + data[e + k] + 2) >> 2; }
        data = next; w = nw; h = nh; levels.push({ w, h, data });
      }
    } catch (e) { levels = null; /* another site's picture may not be read */ }
    kept.set(image, levels); return levels;
  }
  const out = new Float64Array(3);
  /** Between dots, at the size it is seen. `u`, `v` in repeats, up the picture. */
  function read(levels, u, v, level, linear) {
    const { w, h, data } = levels[level], x = (u - Math.floor(u)) * w - .5, y = (1 - (v - Math.floor(v))) * h - .5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const xa = (x0 + w) % w, xb = (x0 + 1) % w, ya = ((y0 + h) % h) * w, yb = ((y0 + 1) % h) * w, a = (ya + xa) * 4, b = (ya + xb) * 4, c = (yb + xa) * 4, d = (yb + xb) * 4, A = (1 - fx) * (1 - fy), B = fx * (1 - fy), C = (1 - fx) * fy, D = fx * fy;
    if (linear) for (let k = 0; k < 3; k += 1) out[k] = LIGHT[data[a + k]] * A + LIGHT[data[b + k]] * B + LIGHT[data[c + k]] * C + LIGHT[data[d + k]] * D;
    else for (let k = 0; k < 3; k += 1) out[k] = (data[a + k] * A + data[b + k] * B + data[c + k] * C + data[d + k] * D) / 255;
    return out;
  }

  // ------------------------------------------------------------------ triangles
  /** Every triangle to draw, in the room: corner by corner [x, y, z, u, v], cut open where the layer is. */
  function collect(meshes, each) {
    const a = [], step = 5;
    for (const mesh of meshes) {
      const g = mesh.geometry.attributes, at = g.position?.array; if (!at) continue;
      const n = g.normal?.array, uv = g.uv?.array, rise = g.aRise?.array, lay = g.aLay?.array, u = mesh.material.userData.layer, lift = u ? u.uLift.value : 0, thick = u ? u.uThick.value : 0, face = u ? u.uFace.value : -1, cut = u?.uCut.value, laid = u ? u.uLaid.value : 1, o = mesh.position, s = mesh.scale, flat = mesh.rotation.x;
      const index = mesh.geometry.index?.array, count = index ? index.length : g.position.count;
      for (let i = 0; i + 2 < count; i += 3) {
        a.length = 0; let k0 = 0, k1 = 0, k2 = 0, on = false;
        for (let c = 0; c < 3; c += 1) {
          const v = index ? index[i + c] : i + c, j = v * 3, up = rise ? lift + lay[v * 4 + 2] * thick : 0;
          if (flat) a.push(at[j] * s.x + o.x, o.y, -at[j + 1] * s.y + o.z, 0, 0); // the ground, lying down
          else a.push(at[j] * s.x + (rise ? rise[j] * up : 0) + o.x, at[j + 1] * s.y + (rise ? rise[j + 1] * up : 0) + o.y, at[j + 2] * s.z + (rise ? rise[j + 2] * up : 0) + o.z, uv ? uv[v * 2] : 0, uv ? uv[v * 2 + 1] : 0);
          if (face >= 0 && Math.abs(lay[v * 4 + 3] - face) < .5) { on = true; const k = at[j] * cut.x + at[j + 1] * cut.y + at[j + 2] * cut.z - cut.w; if (c === 0) k0 = k; else if (c === 1) k1 = k; else k2 = k; }
        }
        if (laid < 1 && lay && lay[(index ? index[i] : i) * 4 + 1] > laid) continue;
        const v = (index ? index[i] : i) * 3, N = flat ? [0, 1, 0] : n ? [n[v], n[v + 1], n[v + 2]] : null;
        if (!on || (k0 >= 0 && k1 >= 0 && k2 >= 0)) { each(mesh, a, 3, N); continue; }
        if (k0 < 0 && k1 < 0 && k2 < 0) continue;
        const k = [k0, k1, k2], left = []; for (let c = 0; c < 3; c += 1) { const d = (c + 1) % 3; if (k[c] >= 0) for (let e = 0; e < step; e += 1) left.push(a[c * step + e]); if ((k[c] >= 0) !== (k[d] >= 0)) { const t = k[c] / (k[c] - k[d]); for (let e = 0; e < step; e += 1) left.push(a[c * step + e] + (a[d * step + e] - a[c * step + e]) * t); } }
        each(mesh, left, left.length / step, N);
      }
    }
  }

  const SHADOW = 1536;
  /** How far the sun reaches, seen from the sun. */
  function shade(meshes, sun) {
    const shadow = sun.shadow; sun.updateMatrixWorld(); sun.target.updateMatrixWorld(); shadow.updateMatrices(sun);
    const m = new T.Matrix4().multiplyMatrices(shadow.camera.projectionMatrix, shadow.camera.matrixWorldInverse).elements, depth = new Float32Array(SHADOW * SHADOW).fill(2), px = [], N = SHADOW;
    collect(meshes.filter((mesh) => mesh.castShadow), (mesh, a, count) => {
      px.length = 0; for (let i = 0; i < count; i += 1) { const x = a[i * 5], y = a[i * 5 + 1], z = a[i * 5 + 2]; px.push((m[0] * x + m[4] * y + m[8] * z + m[12] + 1) * N / 2, (m[1] * x + m[5] * y + m[9] * z + m[13] + 1) * N / 2, m[2] * x + m[6] * y + m[10] * z + m[14]); }
      for (let t = 1; t + 1 < count; t += 1) fill(px[0], px[1], px[t * 3], px[t * 3 + 1], px[t * 3 + 3], px[t * 3 + 4], N, N, (y, from, to) => {
        const [x0, y0, z0] = px, x1 = px[t * 3], y1 = px[t * 3 + 1], z1 = px[t * 3 + 2], x2 = px[t * 3 + 3], y2 = px[t * 3 + 4], z2 = px[t * 3 + 5], area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0); if (!area) return;
        const dx = ((z1 - z0) * (y2 - y0) - (z2 - z0) * (y1 - y0)) / area, dy = ((z2 - z0) * (x1 - x0) - (z1 - z0) * (x2 - x0)) / area; let z = z0 + (from + .5 - x0) * dx + (y + .5 - y0) * dy; for (let i = y * N + from; i <= y * N + to; i += 1, z += dx) if (z < depth[i]) depth[i] = z;
      });
    });
    return { m, depth, N };
  }
  /** The dots of a triangle, line by line. */
  function fill(x0, y0, x1, y1, x2, y2, w, h, each) {
    const top = Math.max(0, Math.ceil(Math.min(y0, y1, y2) - .5)), low = Math.min(h - 1, Math.floor(Math.max(y0, y1, y2) - .5));
    for (let y = top; y <= low; y += 1) {
      const c = y + .5; let from = Infinity, to = -Infinity;
      if ((y0 <= c) !== (y1 <= c)) { const x = x0 + (c - y0) / (y1 - y0) * (x1 - x0); if (x < from) from = x; if (x > to) to = x; }
      if ((y1 <= c) !== (y2 <= c)) { const x = x1 + (c - y1) / (y2 - y1) * (x2 - x1); if (x < from) from = x; if (x > to) to = x; }
      if ((y2 <= c) !== (y0 <= c)) { const x = x2 + (c - y2) / (y0 - y2) * (x0 - x2); if (x < from) from = x; if (x > to) to = x; }
      const a = Math.max(0, Math.ceil(from - .5)), b = Math.min(w - 1, Math.ceil(to - .5) - 1); if (a <= b) each(y, a, b);
    }
  }

  const sky = (x, y, z, to) => { const up = Math.min(1, Math.max(0, y / .8)), s = up * up * (3 - 2 * up); to[0] = .86 + (.42 - .86) * s; to[1] = .89 + (.56 - .89) * s; to[2] = .93 + (.76 - .93) * s; if (y < .02) { const k = Math.min(1, (.02 - y) / .14); to[0] += (.34 - to[0]) * k; to[1] += (.33 - to[1]) * k; to[2] += (.31 - to[2]) * k; } if (x * .5 + y * .62 + z * .6 > .97) { to[0] += 1.5; to[1] += 1.5; to[2] += 1.5; } return to; };

  function draw({ meshes, camera, sun, hemi, front, width, height, to, share = 1 }) {
    const over = share, W = Math.max(8, Math.round(width * over)), H = Math.max(8, Math.round(height * over));
    camera.updateMatrixWorld(); const view = camera.matrixWorldInverse.elements, P = camera.projectionMatrix.elements, near = .05, eye = camera.position;
    const solid = meshes.filter((mesh) => mesh.visible && !mesh.material.transparent), clear = meshes.filter((mesh) => mesh.visible && mesh.material.transparent), shadow = shade(solid.concat(clear), sun);
    const depth = new Float32Array(W * H), which = new Int32Array(W * H).fill(-1), rows = [];
    // One row per triangle: what 1/w, u/w and v/w are across the picture, and how it faces.
    const add = (list, put) => collect(list, (mesh, a, count, N) => {
      const v = []; let behind = 0;
      for (let i = 0; i < count; i += 1) { const x = a[i * 5], y = a[i * 5 + 1], z = a[i * 5 + 2], q = [view[0] * x + view[4] * y + view[8] * z + view[12], view[1] * x + view[5] * y + view[9] * z + view[13], -(view[2] * x + view[6] * y + view[10] * z + view[14]), a[i * 5 + 3], a[i * 5 + 4]]; if (q[2] < near) behind += 1; v.push(q); }
      if (behind === count) return;
      let ring = v; if (behind) { ring = []; v.forEach((p, i) => { const q = v[(i + 1) % count]; if (p[2] >= near) ring.push(p); if ((p[2] >= near) !== (q[2] >= near)) { const t = (near - p[2]) / (q[2] - p[2]); ring.push(p.map((n, e) => n + (q[e] - n) * t)); } }); }
      const s = ring.map((p) => { const i = 1 / p[2]; return [((P[0] * p[0] * i - P[8]) + 1) * W / 2, (1 - (P[5] * p[1] * i - P[9])) * H / 2, i, p[3] * i, p[4] * i]; });
      for (let t = 1; t + 1 < s.length; t += 1) {
        const A = s[0], B = s[t], C = s[t + 1], area = (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]); if (Math.abs(area) < 1e-9) continue;
        const plane = (e) => { const dx = ((B[e] - A[e]) * (C[1] - A[1]) - (C[e] - A[e]) * (B[1] - A[1])) / area, dy = ((C[e] - A[e]) * (B[0] - A[0]) - (B[e] - A[e]) * (C[0] - A[0])) / area; return [dx, dy, A[e] - A[0] * dx - A[1] * dy]; };
        const row = { mesh, i: plane(2), u: plane(3), v: plane(4), n: N, p: a.slice(0, 15) }, id = rows.push(row) - 1;
        fill(A[0], A[1], B[0], B[1], C[0], C[1], W, H, (y, from, last) => put(id, row, y, from, last));
      }
    });
    add(solid, (id, row, y, from, last) => { const [dx, dy, c] = row.i; let z = (from + .5) * dx + (y + .5) * dy + c; for (let i = y * W + from; i <= y * W + last; i += 1, z += dx) if (z > depth[i]) { depth[i] = z; which[i] = id; } });

    const image = new ImageData(W, H), px = image.data, color = [0, 0, 0, 1], S = new T.Vector3().subVectors(sun.position, sun.target.position).normalize(), F = new T.Vector3().subVectors(front.position, front.target.position).normalize(), mirror = [0, 0, 0];
    const up = hemi.color, down = hemi.groundColor, m = shadow.m, N = shadow.N;
    /** What a row's material is, worked out once. */
    function ready(row) {
      const mat = row.mesh.material, map = mat.map && pyramid(mat.map), relief = mat.normalMap && pyramid(mat.normalMap), tex = mat.map || mat.normalMap, r = tex ? tex.repeat : { x: 1, y: 1 }, turn = tex ? tex.rotation : 0;
      Object.assign(row, { map, relief, r, cos: Math.cos(turn), sin: Math.sin(turn), mat, floor: !!row.mesh.userData.floor, tint: mat.color, metal: mat.metalness || 0, gloss: mat.envMap || mat.userData.mirror ? 1 - (mat.roughness ?? 1) : 0 });
      const p = row.p, a = [p[5] - p[0], p[6] - p[1], p[7] - p[2]], b = [p[10] - p[0], p[11] - p[1], p[12] - p[2]], ua = p[8] - p[3], va = p[9] - p[4], ub = p[13] - p[3], vb = p[14] - p[4], det = ua * vb - ub * va;
      if (det) { const t = [0, 1, 2].map((k) => (a[k] * vb - b[k] * va) / det), l = Math.hypot(...t) || 1, q = [0, 1, 2].map((k) => (b[k] * ua - a[k] * ub) / det), g = Math.hypot(...q) || 1; row.t = t.map((x) => x / l); row.b = q.map((x) => x / g); }
      return row;
    }
    function look(row, x, y) {
      if (!row.mat) ready(row);
      const X = x + .5, Y = y + .5, i = row.i[0] * X + row.i[1] * Y + row.i[2], w = 1 / i, u = (row.u[0] * X + row.u[1] * Y + row.u[2]) * w, v = (row.v[0] * X + row.v[1] * Y + row.v[2]) * w;
      const vx = (X / W * 2 - 1 + P[8]) * w / P[0], vy = (1 - Y / H * 2 + P[9]) * w / P[5], e = camera.matrixWorld.elements, wx = eye.x + e[0] * vx + e[4] * vy - e[8] * w, wy = eye.y + e[1] * vx + e[5] * vy - e[9] * w, wz = eye.z + e[2] * vx + e[6] * vy - e[10] * w;
      let nx = row.n ? row.n[0] : 0, ny = row.n ? row.n[1] : 1, nz = row.n ? row.n[2] : 0, dx = eye.x - wx, dy = eye.y - wy, dz = eye.z - wz; const far = Math.hypot(dx, dy, dz) || 1; dx /= far; dy /= far; dz /= far;
      if (nx * dx + ny * dy + nz * dz < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const bx = nx, by = ny, bz = nz; let r = row.tint.r, g = row.tint.g, b = row.tint.b;
      if (row.map || row.relief) {
        const tu = (u * row.cos + v * row.sin) * row.r.x, tv = (v * row.cos - u * row.sin) * row.r.y, big = (row.map || row.relief)[0];
        // How much of the picture one dot covers decides which size of it is read.
        const ux = (row.u[0] - u * row.i[0]) * w * row.r.x * big.w, uy = (row.u[1] - u * row.i[1]) * w * row.r.x * big.w, wx2 = (row.v[0] - v * row.i[0]) * w * row.r.y * big.h, wy2 = (row.v[1] - v * row.i[1]) * w * row.r.y * big.h, a = Math.hypot(ux, wx2), c = Math.hypot(uy, wy2), spread = Math.sqrt(Math.max(1e-6, a * c)) * .5 + Math.min(a, c) * .5;
        if (row.map) { const at = read(row.map, tu, tv, Math.max(0, Math.min(row.map.length - 1, Math.round(Math.log2(Math.max(1, spread))))), true); r *= at[0]; g *= at[1]; b *= at[2]; }
        if (row.relief && row.t) { const at = read(row.relief, tu, tv, Math.max(0, Math.min(row.relief.length - 1, Math.round(Math.log2(Math.max(1, spread * row.relief[0].w / big.w))))), false), deep = row.mat.normalScale.x, a1 = (at[0] * 2 - 1) * deep, b1 = (at[1] * 2 - 1) * deep; nx += row.t[0] * a1 + row.b[0] * b1; ny += row.t[1] * a1 + row.b[1] * b1; nz += row.t[2] * a1 + row.b[2] * b1; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l; }
      }
      let sunny = Math.max(0, nx * S.x + ny * S.y + nz * S.z);
      if (sunny > 0 || row.floor) {
        const ox = wx + bx * .07, oy = wy + by * .07, oz = wz + bz * .07, sx = (m[0] * ox + m[4] * oy + m[8] * oz + m[12] + 1) * N / 2 - .5, sy = (m[1] * ox + m[5] * oy + m[9] * oz + m[13] + 1) * N / 2 - .5, sz = m[2] * ox + m[6] * oy + m[10] * oz + m[14] - .0006; let hit = 0, all = 0;
        const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
        for (let j = -1; j <= 2; j += 1) for (let k = -1; k <= 2; k += 1) { const xx = x0 + k, yy = y0 + j, weight = (k < 0 ? 1 - fx : k > 1 ? fx : 1) * (j < 0 ? 1 - fy : j > 1 ? fy : 1); all += weight; if (xx < 0 || yy < 0 || xx >= N || yy >= N || shadow.depth[yy * N + xx] > sz) hit += weight; }
        const lit = hit / all; if (row.floor) { color[0] = color[1] = color[2] = 0; color[3] = (1 - lit) * row.mat.opacity; return color; } sunny *= lit;
      }
      const k = ny * .5 + .5, facing = Math.max(0, nx * F.x + ny * F.y + nz * F.z) * front.intensity, metal = row.metal, soft = 1 - metal;
      const lr = (down.r + (up.r - down.r) * k) * hemi.intensity + sun.color.r * sun.intensity * sunny + facing, lg = (down.g + (up.g - down.g) * k) * hemi.intensity + sun.color.g * sun.intensity * sunny + facing, lb = (down.b + (up.b - down.b) * k) * hemi.intensity + sun.color.b * sun.intensity * sunny + facing;
      color[0] = r * lr * soft; color[1] = g * lg * soft; color[2] = b * lb * soft;
      if (row.gloss > 0 || metal > 0) { const d = 2 * (nx * dx + ny * dy + nz * dz), at = sky(nx * d - dx, ny * d - dy, nz * d - dz, mirror), edge = .04 + .96 * (1 - Math.min(1, d / 2)) ** 5 * row.gloss, amount = Math.min(1, row.mat.envMapIntensity || 1); color[0] += at[0] * (r * metal + edge * soft) * amount; color[1] += at[1] * (g * metal + edge * soft) * amount; color[2] += at[2] * (b * metal + edge * soft) * amount; }
      const glow = row.mat.emissiveIntensity && row.mat.emissive; if (glow) { color[0] += glow.r * row.mat.emissiveIntensity; color[1] += glow.g * row.mat.emissiveIntensity; color[2] += glow.b * row.mat.emissiveIntensity; }
      color[3] = row.mat.opacity ?? 1; return color;
    }
    for (let y = 0, i = 0; y < H; y += 1) for (let x = 0; x < W; x += 1, i += 1) { const id = which[i]; if (id < 0) continue; const c = look(rows[id], x, y), o = i * 4; px[o] = shown(c[0]); px[o + 1] = shown(c[1]); px[o + 2] = shown(c[2]); px[o + 3] = 255; }
    // What is seen through, over what is behind it.
    clear.sort((a, b) => a.renderOrder - b.renderOrder);
    add(clear, (id, row, y, from, last) => { const [dx, dy, k] = row.i; for (let x = from; x <= last; x += 1) { const i = y * W + x, z = (x + .5) * dx + (y + .5) * dy + k; if (z <= depth[i]) continue; const c = look(row, x, y), a = c[3], o = i * 4, was = px[o + 3] / 255, all = a + was * (1 - a); if (!all) continue; for (let e = 0; e < 3; e += 1) px[o + e] = Math.round((shown(c[e]) * a + px[o + e] * was * (1 - a)) / all); px[o + 3] = Math.round(all * 255); } });
    to.clearRect(0, 0, width, height);
    if (W === width && H === height) { to.putImageData(image, 0, 0); return; }
    const c = document.createElement('canvas'); c.width = W; c.height = H; c.getContext('2d').putImageData(image, 0, 0); to.imageSmoothingEnabled = true; to.imageSmoothingQuality = 'high'; to.drawImage(c, 0, 0, width, height);
  }
  /** One area of a photo in a material: what visual-photo.js asks of a graphics card, dot by dot. */
  function lay({ to, w, h, at, part, uniforms: u }) {
    const x0 = Math.max(0, Math.floor((part.box[0] - at.left) / at.size * w)), x1 = Math.min(w, Math.ceil((part.box[2] - at.left) / at.size * w)), y0 = Math.max(0, Math.floor((part.box[1] - at.top) / at.tall * h)), y1 = Math.min(h, Math.ceil((part.box[3] - at.top) / at.tall * h)); if (x1 <= x0 || y1 <= y0) return;
    const image = to.getImageData(x0, y0, x1 - x0, y1 - y0), px = image.data, W = x1 - x0, small = (source) => { const c = document.createElement('canvas'); c.width = W; c.height = y1 - y0; const p = c.getContext('2d', { willReadFrequently: true }); p.imageSmoothingQuality = 'high'; p.drawImage(source, (at.left + x0 / w * at.size) * source.width, (at.top + y0 / h * at.tall) * source.height, W / w * at.size * source.width, (y1 - y0) / h * at.tall * source.height, 0, 0, W, y1 - y0); return p.getImageData(0, 0, W, y1 - y0).data; };
    const mask = small(part.mask), light = small(part.light), map = u.uMap.value && pyramid(u.uMap.value), relief = u.uRelief.value && pyramid(u.uRelief.value), m = part.plane, r = u.uRepeat.value, turn = u.uTurn.value, tint = u.uTint.value, deep = u.uDeep.value, big = (map || relief || [{ w: 1, h: 1 }])[0];
    const feet = (x, y) => { const X = at.left + (x0 + x + .5) / w * at.size, Y = at.top + (y0 + y + .5) / h * at.tall, z = m[6] * X + m[7] * Y + m[8], fx = (m[0] * X + m[1] * Y + m[2]) / z, fy = (m[3] * X + m[4] * Y + m[5]) / z; return [(fx * turn.x + fy * turn.y) * r.x, (fy * turn.x - fx * turn.y) * r.y]; };
    for (let y = 0, i = 0; y < y1 - y0; y += 1) for (let x = 0; x < W; x += 1, i += 4) {
      const a = mask[i] / 255 * u.uClear.value; if (a < .004) continue; const [tu, tv] = feet(x, y), [nu, nv] = feet(x + 1, y + 1), level = (list) => Math.max(0, Math.min(list.length - 1, Math.round(Math.log2(Math.max(1, Math.max(Math.abs(nu - tu) * big.w, Math.abs(nv - tv) * big.h)))))); let c0 = tint.r, c1 = tint.g, c2 = tint.b, k = Math.min(1.7, Math.max(.08, Math.exp((light[i] / 255 - .5) * 6)));
      if (map) { const t = read(map, tu, tv, level(map), true); c0 *= t[0]; c1 *= t[1]; c2 *= t[2]; }
      if (relief) { const t = read(relief, tu, tv, level(relief), false), nx = (t[0] * 2 - 1) * deep, ny = (t[1] * 2 - 1) * deep, nz = t[2] * 2 - 1; k *= Math.min(1.5, Math.max(.35, (nx * -.344 + ny * .533 + nz * .773) / Math.hypot(nx, ny, nz) / .775)); }
      c0 *= k; c1 *= k; c2 *= k; const most = 1 + Math.max(0, Math.max(c0, c1, c2) - .92); px[i] = shown(c0 / most) * a + px[i] * (1 - a); px[i + 1] = shown(c1 / most) * a + px[i + 1] * (1 - a); px[i + 2] = shown(c2 / most) * a + px[i + 2] * (1 - a);
    }
    to.putImageData(image, x0, y0);
  }
  root.FMVisualCanvas = { draw, lay };
})(typeof globalThis !== 'undefined' ? globalThis : this);
