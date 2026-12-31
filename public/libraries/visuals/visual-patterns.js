/**
 * FMVisualPatterns: materials we draw ourselves (docs/architecture/presentation-visuals.md, "Drawn patterns").
 *
 * A pattern draws one repeat in feet, y up the surface, twice at once: its color, and how far it stands out (0..1 of
 * `deep` inches), which becomes the relief light falls on. Whatever is drawn over an edge comes back in on the other side,
 * so every repeat is seamless by construction. `tint`: drawn in gray around 1, and takes the chosen color; a color with a
 * `blend` is drawn in those colors instead. The mean is measured, so on a slope in daylight the color is the color.
 */
(function (root) {
  'use strict';
  const arr = (value) => (Array.isArray(value) ? value : []);
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const random = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const num = (value, fallback) => (Number.isFinite(Number(value)) && value !== '' && value !== null && value !== undefined && typeof value !== 'boolean' ? Number(value) : fallback);
  const gray = (value) => { const g = Math.round(clamp(value, 0, 1) * 255); return `rgb(${g},${g},${g})`; };
  const rgb = (hex) => { const n = parseInt(String(hex || '#888888').slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
  /** A color made lighter (above 1) or darker. */
  const shade = (hex, k) => { const p = rgb(hex).map((v) => Math.round(clamp(v * k, 0, 255))); return `rgb(${p.join()})`; };

  let grain = null;
  /** One tile of fine noise, 256 across, used at every size. */
  function noiseTile() {
    if (grain) return grain;
    grain = document.createElement('canvas'); grain.width = grain.height = 256; // kept off the graphics card: reading back what it was drawn into would wait for everything drawn there
    const c = grain.getContext('2d', { willReadFrequently: true }), data = c.createImageData(256, 256), rnd = random(11);
    for (let i = 0; i < data.data.length; i += 4) { const v = rnd() > .5 ? 255 : 0; data.data[i] = data.data[i + 1] = data.data[i + 2] = v; data.data[i + 3] = Math.round(rnd() ** 2 * 255); }
    c.putImageData(data, 0, 0);
    return grain;
  }
  /** Both pictures of one repeat, `w` by `h` feet. */
  class Painter {
    constructor(w, h, px, py, rnd) {
      Object.assign(this, { w, h, px, py, rnd });
      const make = (k) => { const canvas = document.createElement('canvas'); canvas.width = px / k; canvas.height = py / k; const c = canvas.getContext('2d', { willReadFrequently: true }); c.setTransform(canvas.width / w, 0, 0, -canvas.height / h, 0, canvas.height); return c; };
      this.c = make(1); this.d = make(2);
      this.d.fillStyle = gray(.5); this.d.fillRect(0, 0, w, h);
    }
    /** Runs `paint` once for every place the box comes back in. */
    each(c, x, y, w, h, paint) {
      for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) {
        const X = x + dx * this.w, Y = y + dy * this.h;
        if (X >= this.w || Y >= this.h || X + w <= 0 || Y + h <= 0) continue;
        c.save(); c.translate(dx * this.w, dy * this.h); paint(c); c.restore();
      }
    }
    fill(color, tall) { if (color) { this.c.fillStyle = color; this.c.fillRect(0, 0, this.w, this.h); } if (tall !== undefined) { this.d.fillStyle = gray(tall); this.d.fillRect(0, 0, this.w, this.h); } return this; }
    box(x, y, w, h, color, tall) { if (color) this.each(this.c, x, y, w, h, (c) => { c.fillStyle = color; c.fillRect(x, y, w, h); }); if (tall !== undefined) this.each(this.d, x, y, w, h, (c) => { c.fillStyle = gray(tall); c.fillRect(x, y, w, h); }); return this; }
    /** A box whose color or height changes from its low (or left) side to its high side. `stops`: [[at, color], ...]. */
    fade(x, y, w, h, stops, talls, sideways) {
      const grad = (c, list, to) => { const g = c.createLinearGradient(x, y, sideways ? x + w : x, sideways ? y : y + h); list.forEach(([at, v]) => g.addColorStop(at, to(v))); return g; };
      if (stops) this.each(this.c, x, y, w, h, (c) => { c.fillStyle = grad(c, stops, (v) => v); c.fillRect(x, y, w, h); });
      if (talls) this.each(this.d, x, y, w, h, (c) => { c.fillStyle = grad(c, talls, gray); c.fillRect(x, y, w, h); });
      return this;
    }
    shape(points, color, tall) {
      const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]), x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x, h = Math.max(...ys) - y;
      const trace = (c) => { c.beginPath(); points.forEach((p, i) => (i ? c.lineTo(...p) : c.moveTo(...p))); c.closePath(); };
      if (color) this.each(this.c, x, y, w, h, (c) => { trace(c); c.fillStyle = color; c.fill(); });
      if (tall !== undefined) this.each(this.d, x, y, w, h, (c) => { trace(c); c.fillStyle = gray(tall); c.fill(); });
      return this;
    }
    /** A line that wanders from one side to the other and meets itself. */
    strand(x, y, w, sway, width, color, tall) {
      const k = this.rnd() * 6.28, m = this.rnd() * 6.28, trace = (c) => { c.beginPath(); for (let i = 0; i <= 24; i += 1) { const t = i / 24, at = [x + w * t, y + sway * (Math.sin(t * 6.283 + k) + .5 * Math.sin(t * 12.566 + m))]; if (i) c.lineTo(...at); else c.moveTo(...at); } c.lineWidth = width; };
      if (color) this.each(this.c, x - width, y - sway * 2 - width, w + width * 2, sway * 4 + width * 2, (c) => { trace(c); c.strokeStyle = color; c.stroke(); });
      if (tall !== undefined) this.each(this.d, x - width, y - sway * 2 - width, w + width * 2, sway * 4 + width * 2, (c) => { trace(c); c.strokeStyle = gray(tall); c.stroke(); });
      return this;
    }
    dot(x, y, r, color, tall, squash = 1, alpha = .9) {
      const blob = (c, paint) => { c.save(); c.translate(x, y); c.scale(1, squash); const g = c.createRadialGradient(0, 0, 0, 0, 0, r); paint(g); c.fillStyle = g; c.beginPath(); c.arc(0, 0, r, 0, 7); c.fill(); c.restore(); };
      if (color) this.each(this.c, x - r, y - r, r * 2, r * 2, (c) => blob(c, (g) => { g.addColorStop(0, `rgba(${color},${alpha})`); g.addColorStop(1, `rgba(${color},0)`); }));
      if (tall !== undefined) this.each(this.d, x - r, y - r, r * 2, r * 2, (c) => blob(c, (g) => { const v = Math.round(clamp(tall, 0, 1) * 255); g.addColorStop(0, `rgba(${v},${v},${v},1)`); g.addColorStop(1, `rgba(${v},${v},${v},0)`); }));
      return this;
    }
    /** Fine speckle over everything, `size` pixels to a grain. */
    speck(strength, relief = 0, size = 1) {
      for (const [c, k] of [[this.c, strength], [this.d, relief]]) { if (!k) continue; c.save(); c.setTransform(size, 0, 0, size, 0, 0); c.globalAlpha = k; c.fillStyle = c.createPattern(noiseTile(), 'repeat'); c.fillRect(0, 0, this.px, this.py); c.restore(); }
      return this;
    }
    text(value, x, y, size, color, weight = 800) {
      const c = this.c; c.save(); c.font = `${weight} 100px Inter, Arial, sans-serif`; const w = c.measureText(value).width / 100 * size; c.restore();
      this.each(c, x, y - size * .3, w, size * 1.2, (to) => { to.translate(x, y); to.scale(size / 100, -size / 100); to.font = `${weight} 100px Inter, Arial, sans-serif`; to.fillStyle = color; to.fillText(value, 0, 0); });
      return w;
    }
  }

  const middle = (blend) => { const all = blend.map(rgb); return [0, 1, 2].map((i) => all.reduce((sum, c) => sum + c[i], 0) / all.length); };
  const mix = (hex, to, k) => `#${rgb(hex).map((v, i) => Math.round(v + (to[i] - v) * k).toString(16).padStart(2, '0')).join('')}`;
  /** What one piece is colored: its own gray, or one of the blend's colors. */
  const pick = (blend, rnd, low = .86, high = 1.04) => (blend.length ? shade(mix(blend[Math.floor(rnd() * blend.length)], middle(blend), .3 + rnd() * .3), .94 + rnd() * .12) : gray((low + rnd() * (high - low)) * .92));
  /** How many rows of this real height (inches) a repeat holds, when the look does not say. */
  const rowsIn = (feet, inches) => Math.max(1, Math.round(feet * 12 / inches));
  const over = (color, alpha) => `rgba(${color},${alpha})`;

  /** `about`: feet a repeat should cover, so the eye does not find it. `size(o, w, h)`: the repeat's own real size, when the look's is not it. */
  const PATTERNS = {
    plain: { tint: true, deep: .02, about: 2, draw(p) { p.fill(gray(.94), .5).speck(.02, .04); } },

    // ---------------------------------------------------------------- roofs
    /** Options: courses, style (laminate | three_tab | shake | slate), tab_in (width of one piece). */
    shingles: { tint: true, deep: .3, about: 10, draw(p, o, rnd, unit, blend) {
      const row = unit.h / num(o.courses, rowsIn(unit.h, 5.63)), rows = Math.round(p.h / row), style = String(o.style || 'laminate');
      if (style === 'shake' || style === 'slate') { PATTERNS[style].draw(p, { ...o, courses: rows / (p.h / unit.h) }, rnd, unit, blend); return; }
      for (let r = 0; r < rows; r += 1) {
        const y = r * row;
        if (style === 'three_tab') {
          const tab = num(o.tab_in, 12) / 12, count = Math.max(1, Math.round(p.w / tab)), w = p.w / count;
          for (let k = 0; k < count; k += 1) { const x = (k + (r % 2) / 2) * w; p.box(x, y, w, row, pick(blend, rnd, .9, 1.02)).fade(x, y, w, row, null, [[0, .8], [1, .35]]).box(x, y, .03, row * .92, over('0,0,0', .55), .15); }
        } else {
          // The lower ply, in shadow, then teeth of the upper one laid over it.
          for (let x = 0; x < p.w; x += .5) p.box(x, y, .52, row, blend.length ? shade(blend[Math.floor(rnd() * blend.length)], .72 + rnd() * .1) : gray(.68 + rnd() * .1));
          p.fade(0, y, p.w, row, null, [[0, .45], [1, .22]]);
          let x = rnd() * .5; const end = x + p.w;
          while (x < end - .05) { const w = Math.min(end - x, .33 + rnd() * .62), gap = rnd() > .3 ? .16 + rnd() * .34 : 0, wide = Math.min(w, Math.max(.12, w - gap)); p.box(x, y, wide, row, pick(blend, rnd)).fade(x, y, wide, row, null, [[0, .95], [1, .42]]); x += w; }
        }
      }
      p.speck(.2, .16);
      for (let r = 0; r < rows; r += 1) p.fade(0, r * row - .09, p.w, .09, [[0, over('0,0,0', 0)], [.55, over('0,0,0', .28)], [1, over('0,0,0', .62)]]);
    } },
    shake: { tint: true, deep: .6, about: 8, draw(p, o, rnd, unit, blend) {
      const row = unit.h / num(o.courses, rowsIn(unit.h, 9)), rows = Math.round(p.h / row);
      for (let r = 0; r < rows; r += 1) { let x = rnd() * .5; const end = x + p.w; while (x < end - .02) { let w = .3 + rnd() * .6; if (end - x - w < .25) w = end - x; const drop = rnd() * row * .1, tall = .72 + rnd() * .25; p.box(x, r * row - drop, w - .025, row + drop, pick(blend, rnd, .74, 1.04)).fade(x, r * row - drop, w - .025, row + drop, null, [[0, tall], [1, tall * .4]]); for (let i = 0; i < w * 22; i += 1) { const at = x + rnd() * (w - .03); p.box(at, r * row - drop, .006 + rnd() * .014, row + drop, over(rnd() > .4 ? '30,18,8' : '255,250,240', rnd() * .2)); } p.box(x + w - .025, r * row, .025, row, over('0,0,0', .6), .05); x += w; } }
      for (let r = 0; r < rows; r += 1) p.fade(0, r * row - row * .1 - .06, p.w, .06 + row * .1, [[0, over('0,0,0', 0)], [.5, over('0,0,0', .3)], [1, over('0,0,0', .12)]]);
      p.speck(.07, .08);
    } },
    slate: { tint: true, deep: .35, about: 8, draw(p, o, rnd, unit, blend) {
      const row = unit.h / num(o.courses, rowsIn(unit.h, 8.5)), rows = Math.max(2, Math.round(p.h / row / 2) * 2), step = p.h / rows, count = Math.max(1, Math.round(p.w / (num(o.tab_in, 10) / 12))), w = p.w / count;
      for (let r = 0; r < rows; r += 1) for (let k = 0; k < count; k += 1) { const x = (k + (r % 2) / 2) * w, tall = .75 + rnd() * .2; p.box(x, r * step, w - .02, step, pick(blend, rnd, .78, 1.04)).fade(x, r * step, w - .02, step, null, [[0, tall], [1, tall * .5]]).box(x + w - .02, r * step, .02, step, over('0,0,0', .6), .08); for (let i = 0; i < 3; i += 1) p.strand(x, (r + rnd()) * step, w, .01, .004, over('0,0,0', .12), .6); }
      for (let r = 0; r < rows; r += 1) p.fade(0, r * step - .05, p.w, .05, [[0, over('0,0,0', 0)], [1, over('0,0,0', .5)]]);
      p.speck(.06, .06);
    } },
    /** Curved tile. Options: courses, across (tiles in one repeat). */
    barrel_tile: { tint: true, deep: 2.4, about: 8, draw(p, o, rnd, unit, blend) {
      const row = unit.h / num(o.courses, rowsIn(unit.h, 14)), rows = Math.round(p.h / row), w = unit.w / num(o.across, 2), count = Math.round(p.w / w);
      for (let r = 0; r < rows; r += 1) for (let k = 0; k < count; k += 1) { const x = k * w; p.box(x, r * row, w, row, pick(blend, rnd, .82, 1.03)); p.fade(x, r * row, w, row, [[0, over('0,0,0', .5)], [.16, over('0,0,0', .05)], [.4, over('255,255,255', .1)], [.62, over('0,0,0', .06)], [.8, over('0,0,0', .42)], [1, over('0,0,0', .5)]], [[0, .1], [.12, .45], [.38, .95], [.62, .5], [.8, .12], [1, .1]], true); }
      for (let r = 0; r < rows; r += 1) p.fade(0, r * row - .07, p.w, .07, [[0, over('0,0,0', 0)], [1, over('0,0,0', .55)]]);
      p.speck(.06, .02);
    } },
    /** Metal in flat pans; what stands up between them is the material's `ribs`. Options: ribs (pans in one repeat). */
    seams: { tint: true, deep: .12, about: 5, lays: 'across', draw(p, o, rnd, unit) {
      const w = unit.w / num(o.ribs, 1), count = Math.round(p.w / w);
      p.fill(gray(.95), .5);
      for (let k = 0; k < count; k += 1) { p.fade(k * w, 0, w, p.h, [[0, over('0,0,0', .3)], [.04, over('0,0,0', .1)], [.1, over('0,0,0', 0)], [.96, over('0,0,0', 0)], [1, over('0,0,0', .14)]], null, true); if (o.stiffen !== false) for (const at of [.36, .64]) p.box((k + at) * w - .03, 0, .06, p.h, over('255,255,255', .05), .62); }
    } },
    corrugated: { tint: true, deep: .9, about: 4, lays: 'across', draw(p, o, rnd, unit) { const w = unit.w / num(o.ribs, 4), count = Math.round(p.w / w); p.fill(gray(.94)); for (let k = 0; k < count; k += 1) p.fade(k * w, 0, w, p.h, [[0, over('0,0,0', .28)], [.5, over('255,255,255', .1)], [1, over('0,0,0', .28)]], [[0, .05], [.25, .5], [.5, .95], [.75, .5], [1, .05]], true); } },

    // ------------------------------------------------------- what is under it
    /** 4 x 8 ft sheets laid in rows. Options: old, osb. Its repeat is 8 x 8 ft. */
    sheets: { deep: .12, size: () => [8, 8], lays: 'across', draw(p, o, rnd) {
      const base = o.old ? ['#8b7961', '#7c6b56', '#91806a'] : o.osb ? ['#c9a26b', '#c39b64', '#cfa973'] : ['#d9b583', '#d3ad7a', '#ddbb8c'];
      for (const row of [0, 1]) for (const k of [0]) {
        const x = row ? 4 : 0, y = row * 4; p.box(x + k * 8, y, 8, 4, base[(k + row) % 3], .55);
        if (o.osb) for (let i = 0; i < 2600; i += 1) { const a = rnd() * 3.14, l = .1 + rnd() * .22, w = .03 + rnd() * .07, cx = x + rnd() * 8, cy = y + rnd() * 4, dx = Math.cos(a) * l / 2, dy = Math.sin(a) * l / 2, nx = -Math.sin(a) * w / 2, ny = Math.cos(a) * w / 2, t = .8 + rnd() * .36; if (cy - .15 < y || cy + .15 > y + 4) continue; p.shape([[cx - dx - nx, cy - dy - ny], [cx + dx - nx, cy + dy - ny], [cx + dx + nx, cy + dy + ny], [cx - dx + nx, cy - dy + ny]], shade(base[i % 3], t), .5 + rnd() * .12); }
        else { for (let i = 0; i < 90; i += 1) p.strand(x, y + .06 + rnd() * 3.88, 8, .02 + rnd() * .05, .008 + rnd() * .03, over(o.old ? '45,32,20' : '146,94,42', .05 + rnd() * .14)); for (let i = 0; i < 5; i += 1) p.dot(x + rnd() * 8, y + .3 + rnd() * 3.4, .05 + rnd() * .06, o.old ? '40,28,18' : '120,72,30', undefined, .6, .7); }
        // Nails along the rafters, 2 ft apart.
        for (let n = 0; n < 4; n += 1) for (let m = 0; m < 7; m += 1) p.box(x + n * 2 + .02, y + .12 + m * .625, .03, .03, over('60,55,50', .8), .3);
      }
      if (o.old) for (let i = 0; i < 13; i += 1) p.dot(rnd() * 8, rnd() * 8, .3 + rnd() * 1.1, i % 3 ? '40,29,20' : '72,60,46', undefined, .5 + rnd() * .5, .28 + rnd() * .3);
      p.speck(.06, .04);
      const joint = o.old ? '#2a2018' : '#6d4a28', gap = .035;
      p.box(0, -gap / 2, 8, gap, joint, .05).box(0, 4 - gap / 2, 8, gap, joint, .05).box(-gap / 2, 0, gap, 4, joint, .05).box(4 - gap / 2, 4, gap, 4, joint, .05);
    } },
    /** The tape or strip itself; where joints are is the layer's `cover`. */
    joints: { deep: .02, about: 2, draw(p, o) { p.fill(String(o.color || '#20262e'), .5).speck(.07, .06); } },
    /** Rolls lapped over each other. Options: color, print, ink, laps (rolls in one repeat), nails, wrinkle. */
    roll: { deep: .1, lays: 'across', draw(p, o, rnd, unit) {
      const laps = Math.max(1, num(o.laps, 2)), tall = p.h / laps, ink = String(o.ink || 'rgba(255,255,255,.85)');
      p.fill(String(o.color || '#aeb7c2'), .5);
      for (let i = 0; i < num(o.wrinkle, 10); i += 1) p.strand(0, rnd() * p.h, p.w, .03 + rnd() * .08, .03 + rnd() * .05, over(rnd() > .5 ? '255,255,255' : '0,0,0', .035), .5 + (rnd() - .5) * .35);
      p.speck(.05, .05);
      for (let i = 0; i < laps; i += 1) {
        const y = i * tall;
        if (o.print) { const size = Math.min(tall * .16, num(o.print_ft, .42)), c = p.c; c.save(); c.font = '800 100px Inter, Arial, sans-serif'; const wide = c.measureText(String(o.print)).width / 100 * size; c.restore(); const count = Math.max(1, Math.floor(p.w / (wide * 1.6))), gap = p.w / count; for (let k = 0; k < count; k += 1) for (const at of tall > 2 ? [.28, .66] : [.42]) p.text(String(o.print), k * gap + (at > .5 ? gap / 2 : gap * .12) + (i % 2 ? gap * .25 : 0), y + tall * at, size, ink); }
        if (o.nails !== false) for (let k = 0; k < p.w; k += 1) for (const at of tall > 2 ? [.12, .5, .88] : []) p.dot(k + .5, y + tall * at, .045, '235,240,245', .75);
        // The upper roll lies over the lower: its edge, and the shadow under it.
        p.fade(0, y - .1, p.w, .1, [[0, over('0,0,0', 0)], [1, over('0,0,0', .45)]]).box(0, y, p.w, .02, over('255,255,255', .4), .95).fade(0, y, p.w, .5, null, [[0, .85], [1, .5]]);
      }
    } },
    /** Wide sheets welded at their seams. Options: color, sheet_ft. */
    membrane: { tint: true, deep: .06, size: (o) => [num(o.sheet_ft, 10), num(o.sheet_ft, 10)], lays: 'across', draw(p) { p.fill(gray(.95), .5); for (let i = 0; i < 9; i += 1) p.dot(p.rnd() * p.w, p.rnd() * p.h, 1 + p.rnd() * 2, '0,0,0', undefined, .4, .045); p.box(0, 0, p.w, .02, over('0,0,0', .4), .95).fade(0, 0, p.w, .45, [[0, over('0,0,0', .1)], [1, over('0,0,0', 0)]], [[0, .85], [.9, .8], [1, .5]]).fade(0, -.12, p.w, .12, [[0, over('0,0,0', 0)], [1, over('0,0,0', .22)]]).speck(.03, .05); } },
    /** Rigid boards, 4 x 8 ft. Options: color, print, plates (fasteners). */
    boards: { deep: .12, size: () => [8, 8], lays: 'across', draw(p, o) {
      const color = String(o.color || '#d8c48f'); p.fill(color, .55).speck(.07, .08);
      for (const row of [0, 1]) { const x = row * 4, y = row * 4; if (o.print) for (const k of [0, 1]) p.text(String(o.print), x + .5 + k * 4, y + 1.8, .4, String(o.ink || 'rgba(60,60,70,.55)')); if (o.plates !== false) for (let n = 0; n < 4; n += 1) for (let m = 0; m < 2; m += 1) p.dot(x + 1 + n * 2, y + 1 + m * 2, .13, '170,176,182', .8); }
      const gap = .03, joint = shade(color.startsWith('#') ? color : '#888888', .5); p.box(0, -gap / 2, 8, gap, joint, .1).box(0, 4 - gap / 2, 8, gap, joint, .1).box(-gap / 2, 0, gap, 4, joint, .1).box(4 - gap / 2, 4, gap, 4, joint, .1);
    } },
    /** Soft insulation between framing, 16 in apart. Options: color, stud. */
    batts: { deep: 1.2, size: () => [16 / 12 * 3, 4], draw(p, o, rnd) {
      const w = 16 / 12; for (let k = 0; k < 3; k += 1) { p.box(k * w, 0, w, p.h, String(o.color || '#f0a9b8')).fade(k * w, 0, w, p.h, [[0, over('0,0,0', .35)], [.2, over('0,0,0', 0)], [.85, over('0,0,0', 0)], [1, over('0,0,0', .35)]], [[0, .2], [.3, .6], [.75, .6], [1, .2]], true); for (let i = 0; i < 60; i += 1) p.dot(k * w + rnd() * w, rnd() * p.h, .05 + rnd() * .16, rnd() > .5 ? '255,255,255' : '120,40,60', .4 + rnd() * .35, 1, .22); }
      p.c.globalAlpha = 1; for (let k = 0; k < 3; k += 1) p.box(k * w - .0625, 0, .125, p.h, String(o.stud || '#d9b683'), .9); p.speck(.08, .1);
    } },

    // ---------------------------------------------------------------- walls
    /** Options: courses, grain (wood), style (dutch). */
    lap_siding: { tint: true, deep: .5, about: 6, lays: 'up', draw(p, o, rnd, unit) {
      const row = unit.h / num(o.courses, 4), rows = Math.round(p.h / row); p.fill(gray(.95));
      for (let r = 0; r < rows; r += 1) { const y = r * row; if (o.style === 'dutch') p.fade(0, y, p.w, row, [[0, over('0,0,0', 0)], [.72, over('0,0,0', 0)], [.8, over('0,0,0', .24)], [1, over('0,0,0', .05)]], [[0, .85], [.7, .85], [.8, .3], [1, .5]]); else p.fade(0, y, p.w, row, null, [[0, .95], [1, .25]]); if (o.grain) for (let i = 0; i < 9; i += 1) p.strand(0, y + rnd() * row, p.w, .008 + rnd() * .012, .006, over('0,0,0', .08), .45 + rnd() * .2); p.box(((r * 7) % 5) / 5 * p.w, y, .012, row, over('0,0,0', .3), .1); p.fade(0, y - .07, p.w, .07, [[0, over('0,0,0', 0)], [1, over('0,0,0', .5)]]).box(0, y, p.w, .012, over('255,255,255', .16)); }
      p.speck(.025, .03);
    } },
    /** Upright boards; the battens over their joints are the material's `ribs`. Options: boards (in one repeat). */
    upright: { tint: true, deep: .25, about: 6, draw(p, o, rnd, unit) { const w = unit.w / num(o.boards, 1), count = Math.round(p.w / w); p.fill(gray(.95), .6); for (let k = 0; k < count; k += 1) { p.box(k * w, 0, w, p.h, over(rnd() > .5 ? '255,255,255' : '0,0,0', rnd() * .04)).box(k * w, 0, .02, p.h, over('0,0,0', .45), .1); if (o.grain) for (let i = 0; i < 8; i += 1) p.fade(k * w + rnd() * w, 0, .012, p.h, [[0, over('0,0,0', .07)], [.5, over('0,0,0', .02)], [1, over('0,0,0', .07)]]); } p.speck(.025, .03); } },
    /** Options: grout, across, courses, running (offset, default .5). Without a color of its own it is clay. */
    brick: { tint: true, deep: .35, about: 5, draw(p, o, rnd, unit, blend) {
      const row = unit.h / num(o.courses, Math.max(1, Math.round(unit.h / .222))), rows = Math.max(2, Math.round(p.h / row / 2) * 2), step = p.h / rows, w = unit.w / num(o.across, Math.max(1, Math.round(unit.w / .667))), count = Math.round(p.w / w), gap = num(o.grout_in, .375) / 12;
      p.fill(String(o.grout || '#c9c4bb'), .15).speck(.12, .1);
      for (let r = 0; r < rows; r += 1) for (let k = 0; k < count; k += 1) { const x = (k + (r % 2) * num(o.running, .5)) * w + gap / 2, y = r * step + gap / 2; p.box(x, y, w - gap, step - gap, pick(blend, rnd, .74, 1.06), .7 + rnd() * .25); if (rnd() > .4) p.dot(x + rnd() * w, y + rnd() * step, .12, rnd() > .5 ? '0,0,0' : '255,235,215', undefined, .5, .16); }
      p.speck(.12, .14);
    } },
    /** Laid stone. Options: grout, style (ledge | field). */
    laid_stone: { tint: true, deep: 1.1, about: 5, size: (o, w, h) => [Math.max(3, w), Math.max(3, h)], draw(p, o, rnd, unit, blend) {
      p.fill(String(o.grout || '#8d8981'), .08); const ledge = o.style !== 'field', rows = Math.max(3, Math.round(p.h / (ledge ? .27 : .62))), row = p.h / rows;
      for (let r = 0; r < rows; r += 1) { let x = rnd(); const end = x + p.w; while (x < end - .02) { let w = ledge ? .4 + rnd() * 1.1 : .45 + rnd() * .75; if (end - x - w < .35) w = end - x; const g = ledge ? .012 : .04, wob = () => (ledge ? 0 : (rnd() - .5) * .1), y = r * row, tall = .5 + rnd() * .5; p.shape([[x + g, y + g + wob()], [x + w * .5, y + g + wob() * .6], [x + w - g, y + g + wob()], [x + w - g + wob() * .4, y + row * .5], [x + w - g, y + row - g + wob()], [x + w * .5, y + row - g + wob() * .6], [x + g, y + row - g + wob()], [x + g + wob() * .4, y + row * .5]], pick(blend, rnd, .62, 1.08), tall); for (let i = 0; i < 4; i += 1) p.dot(x + .1 + rnd() * (w - .2), y + row * (.25 + rnd() * .5), .06 + rnd() * .16, rnd() > .5 ? '255,250,240' : '30,28,25', tall + (rnd() - .5) * .3, .5, .13); x += w; } }
      p.speck(.13, .1);
    } },
    stucco: { tint: true, deep: .12, about: 4, draw(p, o, rnd) { p.fill(gray(.95), .5); for (let i = 0; i < 420; i += 1) p.dot(rnd() * p.w, rnd() * p.h, .04 + rnd() * .14, undefined, rnd(), .7); p.speck(.05, .3, 2); } },
    concrete: { tint: true, deep: .06, about: 6, draw(p, o, rnd) { p.fill(gray(.93), .5); for (let i = 0; i < 40; i += 1) p.dot(rnd() * p.w, rnd() * p.h, .3 + rnd() * .9, rnd() > .5 ? '255,255,255' : '0,0,0', undefined, .6, .07); p.speck(.08, .15); } },

    // ---------------------------------------------------------------- rooms
    /** Options: across, rows, grout, grout_in, offset, style (grid | herringbone | hex), gloss relief. */
    tiles: { tint: true, deep: .12, about: 3, draw(p, o, rnd, unit, blend) {
      const w = unit.w / num(o.across, 4), h = unit.h / num(o.rows, 8), gap = num(o.grout_in, .12) / 12, grout = String(o.grout || '#c4c8cc'), face = (points) => p.shape(points, pick(blend, rnd, .97 - num(o.vary, .06), 1.02), .8 + rnd() * .06);
      p.fill(grout, .15).speck(.06, .06);
      if (o.style === 'hex') { const rows = Math.max(2, Math.round(p.h / (h * .75) / 2) * 2), step = p.h / rows, count = Math.round(p.w / w), k = p.w / count, r = step / 1.5 - gap / 2; for (let j = 0; j < rows; j += 1) for (let i = 0; i < count; i += 1) { const x = (i + (j % 2) / 2 + .5) * k, y = (j + .5) * step; face([0, 1, 2, 3, 4, 5].map((n) => [x + Math.sin(n * Math.PI / 3) * (k / 2 - gap / 2) / Math.sin(Math.PI / 3), y + Math.cos(n * Math.PI / 3) * r])); } return; }
      if (o.style === 'herringbone') { const s = h, n = Math.max(2, Math.round(w / s)), cells = 2 * n, cols = Math.round(p.w / s), rows = Math.round(p.h / s); for (let i = 0; i < cols; i += 1) for (let j = 0; j < rows; j += 1) { const m = (((i - j) % cells) + cells) % cells; if (m === 0) face([[i * s + gap / 2, j * s + gap / 2], [(i + n) * s - gap / 2, j * s + gap / 2], [(i + n) * s - gap / 2, (j + 1) * s - gap / 2], [i * s + gap / 2, (j + 1) * s - gap / 2]]); if (m === cells - 1) face([[i * s + gap / 2, j * s + gap / 2 - (n - 1) * s], [(i + 1) * s - gap / 2, j * s + gap / 2 - (n - 1) * s], [(i + 1) * s - gap / 2, (j + 1) * s - gap / 2], [i * s + gap / 2, (j + 1) * s - gap / 2]]); } return; }
      const offset = o.offset === undefined ? .5 : Number(o.offset), cols = Math.round(p.w / w), rows = Math.round(p.h / h);
      for (let j = 0; j < rows; j += 1) for (let i = 0; i < cols; i += 1) { const x = (i + (offset ? (j * offset) % 1 : 0)) * w + gap / 2, y = j * h + gap / 2; face([[x, y], [x + w - gap, y], [x + w - gap, y + h - gap], [x, y + h - gap]]); }
    }, size: (o, w, h) => { const herring = o.style === 'herringbone', s = h / num(o.rows, 8), n = Math.max(2, Math.round(w / num(o.across, 4) / s)); return herring ? [s * 2 * n, s * 2 * n] : [w, h * (o.offset === undefined || Number(o.offset) === .5 ? Math.max(1, num(o.rows, 8) % 2 ? 2 : 1) : 1)]; } },
    /** Floor boards. Options: rows, gap (dark joints), tone. */
    planks: { tint: true, deep: .06, about: 8, draw(p, o, rnd, unit, blend) {
      const h = unit.h / num(o.rows, 8), rows = Math.round(p.h / h);
      for (let r = 0; r < rows; r += 1) { let x = rnd() * p.w; const cuts = 1 + Math.round(p.w / 6); for (let k = 0; k < cuts; k += 1) { const w = p.w / cuts; p.box(x, r * h, w, h, pick(blend, rnd, .76, 1.04), .55 + rnd() * .1); for (let i = 0; i < 16; i += 1) { const y = r * h + rnd() * h * .94, dark = rnd() > .35; p.each(p.c, x, r * h, w, h, (c) => { c.beginPath(); c.rect(x, r * h, w, h); c.clip(); c.strokeStyle = over(dark ? '40,20,5' : '255,240,215', rnd() * .16); c.lineWidth = .004 + rnd() * .012; c.beginPath(); c.moveTo(x, y); c.bezierCurveTo(x + w * .3, y + (rnd() - .5) * h * .5, x + w * .7, y + (rnd() - .5) * h * .5, x + w, y); c.stroke(); }); } if (o.gap !== false) p.box(x, r * h, .01, h, over('20,10,0', .6), .1); x += w; } if (o.gap !== false) p.box(0, r * h, p.w, .009, over('20,10,0', .6), .1); }
      p.speck(.03, .04);
    } },
    /** Wood of one piece: a cabinet door, a beam. The grain runs up unless `flat`. */
    wood: { tint: true, deep: .04, about: 3, draw(p, o, rnd) {
      p.fill(gray(.93), .5); const flat = !!o.flat; if (!flat) { for (const c of [p.c, p.d]) c.save(); }
      for (let i = 0; i < 120; i += 1) { const dark = rnd() > .3, at = rnd() * (flat ? p.h : p.w), wide = .004 + rnd() * .03, color = over(dark ? '45,22,6' : '255,238,210', .03 + rnd() * .1); if (flat) p.strand(0, at, p.w, .01 + rnd() * .04, wide, color, .4 + rnd() * .2); else { const k = rnd() * 6.28, s = .01 + rnd() * .04; p.each(p.c, at - .1, 0, .2, p.h, (c) => { c.strokeStyle = color; c.lineWidth = wide; c.beginPath(); for (let j = 0; j <= 24; j += 1) { const t = j / 24, x = at + s * Math.sin(t * 6.283 + k); if (j) c.lineTo(x, t * p.h); else c.moveTo(x, 0); } c.stroke(); }); } }
      if (!flat) for (const c of [p.c, p.d]) c.restore(); p.speck(.03, .05);
    } },
    /** A slab. Options: color, vein (color or false), grains (granite), flecks. */
    stone: { deep: .01, about: 5, draw(p, o, rnd) {
      const color = String(o.color || '#f4f3f0'); p.fill(color, .5);
      if (o.grains) for (let i = 0; i < 5200; i += 1) p.box(rnd() * p.w, rnd() * p.h, .01 + rnd() * .035, .01 + rnd() * .03, shade(color, .45 + rnd() * .95));
      if (o.veins !== false && o.vein !== false) {
        const vein = String(o.vein || 'rgba(110,112,120,.3)'), soft = (k) => vein.replace(/[\d.]+\)$/, (v) => `${Math.round(parseFloat(v) * k * 1000) / 1000})`);
        const run = (x, y, way, steps, wide, k) => { const points = [[x, y]]; for (let i = 0; i < steps; i += 1) { way += (rnd() - .5) * .55; const l = .12 + rnd() * .3; x += Math.cos(way) * l; y += Math.sin(way) * l; points.push([x, y]); if (k > .4 && rnd() > .86) run(x, y, way + (rnd() > .5 ? .7 : -.7), 3 + Math.floor(rnd() * 6), wide * .5, k * .55); } const xs = points.map((q) => q[0]), ys = points.map((q) => q[1]), lx = Math.min(...xs), ly = Math.min(...ys); for (const [w, a] of [[wide * 9, .1], [wide * 3.5, .22], [wide, 1]]) p.each(p.c, lx - w, ly - w, Math.max(...xs) - lx + w * 2, Math.max(...ys) - ly + w * 2, (c) => { c.strokeStyle = soft(k * a); c.lineWidth = w; c.lineJoin = c.lineCap = 'round'; c.beginPath(); points.forEach((q, i) => { if (!i) c.moveTo(...q); else { const m = points[i - 1]; c.quadraticCurveTo(m[0], m[1], (m[0] + q[0]) / 2, (m[1] + q[1]) / 2); } }); c.stroke(); }); };
        const slope = .5 + rnd() * .4; for (let i = 0; i < num(o.count, 7); i += 1) run(rnd() * p.w, rnd() * p.h, slope + (rnd() - .5) * .5, 12 + Math.floor(rnd() * 10), .012 + rnd() * .035, .5 + rnd() * .5);
      }
      p.speck(o.grains || o.veins === false ? .12 : .03);
    } },
    /** Metal with a grain. */
    brushed: { tint: true, deep: .006, about: 2, draw(p, o, rnd) { p.fill(gray(.95), .5); for (let i = 0; i < 260; i += 1) p.box(0, rnd() * p.h, p.w, .002 + rnd() * .006, over(rnd() > .5 ? '255,255,255' : '0,0,0', rnd() * .07), rnd()); } },
    /** Still water or old glass: only light moves on it. */
    ripples: { tint: true, deep: .35, about: 4, draw(p, o, rnd) { p.fill(gray(.97), .5); for (let i = 0; i < 46; i += 1) p.dot(rnd() * p.w, rnd() * p.h, .3 + rnd() * .7, undefined, rnd(), .35); } },
    cloth: { tint: true, deep: .05, about: 1, draw(p, o, rnd) { p.fill(gray(.9), .4); for (let i = 0; i < 48; i += 1) { p.box(0, i / 48 * p.h, p.w, p.h / 96, over('0,0,0', .05 + rnd() * .08), .7); p.box(i / 48 * p.w, 0, p.w / 96, p.h, over('255,255,255', .05 + rnd() * .06), .65); } p.speck(.08, .1); } },
    grass: { tint: true, deep: .5, about: 5, draw(p, o, rnd) { p.fill(gray(.7), .3); for (let i = 0; i < 5200; i += 1) { const x = rnd() * p.w, y = rnd() * p.h; p.box(x, y, .015, .06 + rnd() * .12, gray(.55 + rnd() * .5), .3 + rnd() * .7); } } },
    /** Holes in a sheet: a guard, a vent. Options: holes (across one repeat). */
    mesh: { tint: true, deep: .08, about: .5, draw(p, o, rnd, unit) { const n = Math.round(p.w / (unit.w / num(o.holes, 8))), s = p.w / n, m = Math.max(1, Math.round(p.h / s)); p.fill(gray(.95), .7); for (let i = 0; i < n; i += 1) for (let j = 0; j < m; j += 1) p.dot((i + .5) * s, (j + .5) * p.h / m, s * .42, '12,14,16', .1); } },

    // ------------------------------------------------- one picture of a whole thing (`fit`)
    /** A door leaf. Options: columns, rows, glass (rows of glass from the top), arch. */
    panels: { tint: true, deep: .5, fit: true, draw(p, o, rnd) {
      const cols = num(o.columns, 2), rows = num(o.rows, 3), glass = num(o.glass, 0), m = Math.min(p.w, p.h) * .07; p.fill(gray(.95), .7);
      if (o.grain) for (let i = 0; i < 50; i += 1) p.fade(rnd() * p.w, 0, .02, p.h, [[0, over('40,20,5', .09)], [.5, over('40,20,5', .02)], [1, over('40,20,5', .09)]]);
      const w = (p.w - m * (cols + 1)) / cols, h = (p.h - m * (rows + 1)) / rows;
      for (let r = 0; r < rows; r += 1) for (let k = 0; k < cols; k += 1) { const x = m + k * (w + m), y = p.h - m - h - r * (h + m), pane = r < glass, e = Math.min(w, h) * .1; if (pane) p.box(x, y, w, h, '#33424c', .2).shape([[x, y + h * .35], [x + w * .8, y + h], [x + w, y + h], [x, y + h * .05]], 'rgba(200,225,240,.25)'); else p.box(x, y, w, h, over('0,0,0', .1), .25).box(x + e, y + e, w - e * 2, h - e * 2, over('255,255,255', .1), .62); p.box(x, y + h - .02, w, .02, over('0,0,0', .3)).box(x, y, w, .015, over('255,255,255', .25)); }
    } }
  };

  // ---------------------------------------------------------------- made once
  const made = new Map();
  const seedOf = (key) => [...key].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) | 0, 7);
  const LINEAR = new Float32Array(256).map((_, i) => { const c = i / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; });
  /** The average of a picture as light, not as numbers. */
  function mean(c) {
    const { width, height } = c.canvas, data = c.getImageData(0, 0, width, height).data, sum = [0, 0, 0]; let count = 0;
    for (let i = 0; i < data.length; i += 4 * 37) { sum[0] += LINEAR[data[i]]; sum[1] += LINEAR[data[i + 1]]; sum[2] += LINEAR[data[i + 2]]; count += 1; }
    return sum.map((v) => v / count);
  }
  /** The way light falls on it, from how far each point stands out. `per`: feet per pixel; `deep`: feet from 0 to 1. */
  function relief(c, perX, perY, deep) {
    const { width: w, height: h } = c.canvas, from = new Uint32Array(c.getImageData(0, 0, w, h).data.buffer), tall = new Uint8Array(w * h), out = new ImageData(w, h), to = new Uint32Array(out.data.buffer), kx = deep / (255 * 2 * perX), ky = deep / (255 * 2 * perY);
    for (let i = 0; i < tall.length; i += 1) tall[i] = from[i] & 255;
    for (let y = 0; y < h; y += 1) {
      const up = ((y + h - 1) % h) * w, down = ((y + 1) % h) * w, at = y * w;
      for (let x = 0; x < w; x += 1) {
        const l = x ? x - 1 : w - 1, r = x + 1 < w ? x + 1 : 0, dx = (tall[at + l] - tall[at + r]) * kx, dy = (tall[down + x] - tall[up + x]) * ky, k = 127.5 / Math.sqrt(dx * dx + dy * dy + 1);
        to[at + x] = (0xff000000 | ((k + 128) << 16) | ((dy * k + 128) << 8) | (dx * k + 128)) >>> 0;
      }
    }
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h; canvas.getContext('2d', { willReadFrequently: true }).putImageData(out, 0, 0);
    return canvas;
  }
  /**
   * A look's pictures: { color, normal, w, h, mean, tint, fit }, w and h the feet one repeat covers. `detail` is how many
   * pixels across at most. Nothing in here knows 3D, so the picker can show a material with it too.
   */
  function render(look, blend, detail) {
    const spec = PATTERNS[look.pattern] || PATTERNS.plain, options = look.options || {}, size = detail || 1024, key = JSON.stringify([look.pattern, options, look.w, look.h, blend, size]);
    if (made.has(key)) return made.get(key);
    const unit = { w: Number(look.w) || 1, h: Number(look.h) || 1 }, own = spec.size ? spec.size(options, unit.w, unit.h) : [unit.w, unit.h], fit = !!(spec.fit || look.fit);
    // Enough repeats that the eye does not find them, no more than still draws sharp.
    const times = (feet) => (fit || !spec.about ? 1 : clamp(Math.round(spec.about / feet), 1, 24)), w = own[0] * times(own[0]), h = own[1] * times(own[1]);
    const long = Math.max(w, h), px = (feet) => 2 ** clamp(Math.ceil(Math.log2(size * feet / long) - .3), 6, Math.log2(size));
    const painter = new Painter(w, h, px(w), px(h), random(seedOf(key))), list = arr(blend);
    spec.draw(painter, options, painter.rnd, unit, list);
    const out = { color: painter.c.canvas, normal: relief(painter.d, w / painter.d.canvas.width, h / painter.d.canvas.height, (spec.deep || .05) / 12), w, h, mean: mean(painter.c), tint: !!spec.tint && !list.length, fit, lays: spec.lays || 'up' };
    made.set(key, out);
    return out;
  }
  root.FMVisualPatterns = { PATTERNS, render, mean, random, shade, clear: () => made.clear() };
})(typeof globalThis !== 'undefined' ? globalThis : this);
