/**
 * FMPhotoTools: working on a photo with a finger (docs/architecture/presentation-visuals.md, "Making your own").
 *
 *   areas(host, { url, parts, selected, mode, onChange, onSelect, onDrawn })   outline areas by tapping corners, and lay
 *                                                       the flat rectangle they are part of (its perspective)
 *                                                       look(on) while they are being found, found(parts) shows them arrive
 *                                                       hold(points) keeps one that is being named on the photo
 *   crop(host, { url, corners, onChange })              the four corners of a sample, wherever the camera stood
 *   flatten(image, corners, longest)                    what is between those corners, seen straight on
 *   seamless(canvas)                                    its edges run into each other, so it repeats without lines
 *
 * Points are 0..1 across and down the photo. Four corners go top left, top right, bottom right, bottom left.
 */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
  const el = (tag, cls) => { const node = document.createElement(tag); if (cls) node.className = cls; if (tag === 'button') node.type = 'button'; return node; };
  const svg = (tag, attrs) => { const node = document.createElementNS(NS, tag); Object.entries(attrs || {}).forEach(([key, value]) => node.setAttribute(key, value)); return node; };
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const inside = (point, ring) => { let odd = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) { const [ax, ay] = ring[i], [bx, by] = ring[j]; if ((ay > point[1]) !== (by > point[1]) && point[0] < (bx - ax) * (point[1] - ay) / (by - ay) + ax) odd = !odd; } return odd; };

  const CSS = `
.fmpt{position:absolute;inset:0;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.fmpt-photo{position:absolute;background:center/100% 100% no-repeat;border-radius:4px}
.fmpt svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.fmpt .area{fill:rgba(255,255,255,.14);stroke:#fff;stroke-width:2;paint-order:stroke;filter:drop-shadow(0 0 1px rgba(0,0,0,.7));cursor:pointer;transition:fill .15s}
.fmpt .area:hover{fill:rgba(255,255,255,.26)}
.fmpt .area.on{fill:color-mix(in srgb,var(--fm-primary,#2563eb) 26%,transparent);stroke:var(--fm-primary,#2563eb);stroke-width:2.5}
.fmpt .line{fill:none;stroke:var(--fm-primary,#2563eb);stroke-width:2.5;filter:drop-shadow(0 0 1px #fff)}
.fmpt .line.next{stroke-dasharray:5 5;opacity:.8}
.fmpt .grid{fill:none;stroke:#fff;stroke-width:1;opacity:.75;filter:drop-shadow(0 0 1px rgba(0,0,0,.8));pointer-events:none}
.fmpt .dot{fill:#fff;stroke:var(--fm-primary,#2563eb);stroke-width:3;cursor:grab}
.fmpt .dot.mid{r:4.5;stroke-width:2;opacity:.75}
.fmpt .dot.first{fill:var(--fm-primary,#2563eb);stroke:#fff}
.fmpt .dot.first.ready{animation:fmpt-ready 1s ease-in-out infinite alternate}
.fmpt .hit{fill:transparent;cursor:grab}
.fmpt .shade{fill:rgba(10,14,22,.52);pointer-events:none}
.fmpt-loupe{position:absolute;z-index:3;width:112px;height:112px;margin:-56px 0 0 -56px;border-radius:50%;box-shadow:0 0 0 3px #fff,0 10px 30px rgba(0,0,0,.4);background-repeat:no-repeat;pointer-events:none;opacity:0;scale:.7;transition:opacity .12s,scale .12s}
.fmpt-loupe.on{opacity:1;scale:1}
.fmpt-loupe::after{content:"";position:absolute;left:50%;top:50%;width:14px;height:14px;margin:-7px;border:1.5px solid #fff;border-radius:50%;box-shadow:0 0 0 1px rgba(0,0,0,.6),inset 0 0 0 1px rgba(0,0,0,.6)}
@keyframes fmpt-ready{to{stroke-width:7}}
.fmpt .area.found{animation:fmpt-found .5s cubic-bezier(.2,.8,.25,1) both}
@keyframes fmpt-found{from{opacity:0;fill:rgba(255,255,255,.75);stroke-width:7}}
.fmpt-look{position:absolute;inset:0;border-radius:4px;overflow:hidden;pointer-events:none;animation:fmpt-in .3s ease both;transition:opacity .25s}
.fmpt-look::after{content:"";position:absolute;inset:0 auto 0 0;width:34%;background:linear-gradient(90deg,transparent,rgba(255,255,255,.12) 40%,rgba(255,255,255,.42) 94%,#fff 98%,transparent);animation:fmpt-look 2.1s cubic-bezier(.45,.05,.55,.95) infinite alternate}
@keyframes fmpt-look{from{translate:-100% 0}to{translate:295% 0}}@keyframes fmpt-in{from{opacity:0}}
@media (prefers-reduced-motion:reduce){.fmpt *,.fmpt-loupe{transition:none!important;animation:none!important}}`;
  function styles() { if (document.getElementById('fmpt-styles')) return; const style = document.createElement('style'); style.id = 'fmpt-styles'; style.textContent = CSS; document.head.appendChild(style); }

  // --------------------------------------------------------------------- the flat rectangle
  /** From the unit square to four corners, as a camera would see it. */
  function perspective([a, b, c, d]) {
    const sx = a[0] - b[0] + c[0] - d[0], sy = a[1] - b[1] + c[1] - d[1], x1 = b[0] - c[0], x2 = d[0] - c[0], y1 = b[1] - c[1], y2 = d[1] - c[1], den = x1 * y2 - x2 * y1 || 1e-9;
    const g = (sx * y2 - x2 * sy) / den, h = (x1 * sy - sx * y1) / den;
    const m = [b[0] - a[0] + g * b[0], d[0] - a[0] + h * d[0], a[0], b[1] - a[1] + g * b[1], d[1] - a[1] + h * d[1], a[1], g, h];
    return (u, v) => { const w = m[6] * u + m[7] * v + 1; return [(m[0] * u + m[1] * v + m[2]) / w, (m[3] * u + m[4] * v + m[5]) / w]; };
  }
  /** Four corners in order, however they were tapped; of more than four, the box around them. */
  function squared(ring) {
    let four = ring;
    if (ring.length !== 4) { const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]); four = [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)], [Math.min(...xs), Math.max(...ys)]]; }
    const mid = [0, 1].map((at) => four.reduce((sum, p) => sum + p[at], 0) / 4), around = four.slice().sort((p, q) => Math.atan2(p[1] - mid[1], p[0] - mid[0]) - Math.atan2(q[1] - mid[1], q[0] - mid[0]));
    const start = around.reduce((best, p, at) => (p[0] + p[1] < around[best][0] + around[best][1] ? at : best), 0);
    return [0, 1, 2, 3].map((step) => around[(start + step) % 4].slice());
  }
  /** How wide against how tall the rectangle is, from its sides as they appear. */
  function ratioOf(corners, w, h) { const side = (p, q) => Math.hypot((p[0] - q[0]) * w, (p[1] - q[1]) * h); return (side(corners[0], corners[1]) + side(corners[3], corners[2])) / Math.max(1e-6, side(corners[0], corners[3]) + side(corners[1], corners[2])); }

  /** What lies between four corners of a picture, seen straight on, its longest side at most `longest` pixels. */
  function flatten(image, corners, longest = 1024) {
    const w = image.naturalWidth || image.width, h = image.naturalHeight || image.height, fit = Math.min(1, 2400 / Math.max(w, h)), from = document.createElement('canvas');
    from.width = Math.round(w * fit); from.height = Math.round(h * fit);
    const read = from.getContext('2d', { willReadFrequently: true }); read.drawImage(image, 0, 0, from.width, from.height);
    const source = read.getImageData(0, 0, from.width, from.height), ratio = ratioOf(corners, from.width, from.height), size = Math.round(longest);
    const out = document.createElement('canvas'); out.width = ratio >= 1 ? size : Math.max(16, Math.round(size * ratio)); out.height = ratio >= 1 ? Math.max(16, Math.round(size / ratio)) : size;
    const write = out.getContext('2d'), made = write.createImageData(out.width, out.height), at = perspective(corners), S = source.data, D = made.data, sw = from.width, sh = from.height;
    for (let y = 0, i = 0; y < out.height; y += 1) for (let x = 0; x < out.width; x += 1, i += 4) {
      const [u, v] = at((x + .5) / out.width, (y + .5) / out.height), px = clamp(u * sw - .5, 0, sw - 1.001), py = clamp(v * sh - .5, 0, sh - 1.001), x0 = px | 0, y0 = py | 0, fx = px - x0, fy = py - y0, k = (y0 * sw + x0) * 4, n = k + sw * 4;
      for (let c = 0; c < 3; c += 1) D[i + c] = (S[k + c] * (1 - fx) + S[k + 4 + c] * fx) * (1 - fy) + (S[n + c] * (1 - fx) + S[n + 4 + c] * fx) * fy;
      D[i + 3] = 255;
    }
    write.putImageData(made, 0, 0);
    return out;
  }
  /** The last strip of each side is faded into the first, so one repeat runs into the next. Returns { canvas, kept }. */
  function seamless(input, part = .1) {
    const w = input.width, h = input.height, mx = Math.round(w * part), my = Math.round(h * part), W = w - mx, H = h - my;
    const read = input.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data, half = new Float32Array(W * h * 3), out = document.createElement('canvas'); out.width = W; out.height = H;
    for (let y = 0; y < h; y += 1) for (let x = 0; x < W; x += 1) { const t = x < mx ? (x + .5) / mx : 1, k = (y * w + x) * 4, far = (y * w + x + W) * 4, o = (y * W + x) * 3; for (let c = 0; c < 3; c += 1) half[o + c] = t < 1 ? read[k + c] * t + read[far + c] * (1 - t) : read[k + c]; }
    const write = out.getContext('2d'), made = write.createImageData(W, H);
    for (let y = 0; y < H; y += 1) { const t = y < my ? (y + .5) / my : 1; for (let x = 0; x < W; x += 1) { const o = (y * W + x) * 3, far = ((y + H) * W + x) * 3, i = (y * W + x) * 4; for (let c = 0; c < 3; c += 1) made.data[i + c] = t < 1 ? half[o + c] * t + half[far + c] * (1 - t) : half[o + c]; made.data[i + 3] = 255; } }
    write.putImageData(made, 0, 0);
    return { canvas: out, kept: [W / w, H / h] };
  }
  /** Its middle color, and the same picture in gray with an even light, which takes any color laid on it. */
  function toned(input) {
    const read = input.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, input.width, input.height), D = read.data, sum = [0, 0, 0], count = D.length / 4;
    for (let i = 0; i < D.length; i += 4) for (let c = 0; c < 3; c += 1) sum[c] += D[i + c];
    const mean = sum.map((value) => value / count), light = mean[0] * .3 + mean[1] * .59 + mean[2] * .11 || 1, gray = document.createElement('canvas'); gray.width = input.width; gray.height = input.height;
    for (let i = 0; i < D.length; i += 4) { const value = clamp((D[i] * .3 + D[i + 1] * .59 + D[i + 2] * .11) / light * 216, 0, 255); D[i] = D[i + 1] = D[i + 2] = value; }
    gray.getContext('2d').putImageData(read, 0, 0);
    return { hex: `#${mean.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`, gray };
  }

  // --------------------------------------------------------------------------- the stage
  /** A photo fitted into its place, an SVG exactly over it, and a loupe above the finger. */
  function stage(host, url, onReady, onSize) {
    styles();
    const box = el('div', 'fmpt'), photo = el('div', 'fmpt-photo'), over = svg('svg'), loupe = el('div', 'fmpt-loupe'), image = new Image();
    let rect = { w: 1, h: 1 };
    photo.append(over); box.append(photo, loupe); host.append(box);
    function fit() {
      const room = box.getBoundingClientRect(), w = image.naturalWidth || 4, h = image.naturalHeight || 3, pad = 14, scale = Math.min((room.width - pad * 2) / w, (room.height - pad * 2) / h);
      if (!(scale > 0)) return;
      rect = { w: w * scale, h: h * scale };
      Object.assign(photo.style, { width: `${rect.w}px`, height: `${rect.h}px`, left: `${(room.width - rect.w) / 2}px`, top: `${(room.height - rect.h) / 2}px` });
      loupe.style.backgroundSize = `${rect.w * 3}px ${rect.h * 3}px`;
      onSize?.();
    }
    const watch = new ResizeObserver(fit); watch.observe(box);
    image.onload = () => { photo.style.backgroundImage = loupe.style.backgroundImage = `url("${url}")`; fit(); onReady?.(image); };
    image.src = url;
    return {
      box, over, image, get size() { return rect; },
      at(event) { const seen = photo.getBoundingClientRect(); return [clamp((event.clientX - seen.left) / seen.width), clamp((event.clientY - seen.top) / seen.height)]; },
      px: ([x, y]) => [x * rect.w, y * rect.h],
      look(point) {
        loupe.classList.toggle('on', !!point);
        if (!point) return;
        const seen = photo.getBoundingClientRect(), mine = box.getBoundingClientRect(), x = seen.left - mine.left + point[0] * seen.width, y = seen.top - mine.top + point[1] * seen.height;
        loupe.style.left = `${clamp(x, 60, mine.width - 60)}px`; loupe.style.top = `${y > 150 ? y - 92 : y + 92}px`;
        loupe.style.backgroundPosition = `${56 - point[0] * rect.w * 3}px ${56 - point[1] * rect.h * 3}px`;
      },
      destroy() { watch.disconnect(); box.remove(); }
    };
  }
  const path = (points, px, closed = true) => points.map((point, at) => `${at ? 'L' : 'M'}${px(point).map((value) => value.toFixed(1)).join(' ')}`).join('') + (closed ? 'Z' : '');
  function gridPath(corners, px, across = 6, down = 4) {
    const to = perspective(corners), line = (a, b) => `M${px(to(...a)).join(' ')}L${px(to(...b)).join(' ')}`;
    return [...Array(across + 1)].map((_, at) => line([at / across, 0], [at / across, 1])).join('') + [...Array(down + 1)].map((_, at) => line([0, at / down], [1, at / down])).join('');
  }
  const tenth = (value) => Math.round(value * 1e4) / 1e4;
  /** Moves whatever `[data-point]` was pressed, with the loupe, and says when it was let go. */
  function dragging(st, from, move, done) {
    const press = (event) => {
      const dot = event.target.closest?.('[data-point]');
      if (!dot || event.button > 0) return;
      event.preventDefault(); event.stopPropagation();
      const which = from(dot);
      if (!which) return;
      const start = st.at(event); let far = 0;
      const on = (ev) => { if (ev.pointerId !== event.pointerId) return; const at = st.at(ev); far = Math.max(far, Math.hypot((at[0] - start[0]) * st.size.w, (at[1] - start[1]) * st.size.h)); if (far < 3) return; move(which, at.map(tenth)); st.look(at); };
      const off = (ev) => { if (ev.pointerId !== event.pointerId) return; root.removeEventListener('pointermove', on); root.removeEventListener('pointerup', off); root.removeEventListener('pointercancel', off); st.look(null); done(which, far >= 3); };
      st.look(start);
      root.addEventListener('pointermove', on); root.addEventListener('pointerup', off); root.addEventListener('pointercancel', off);
    };
    st.over.addEventListener('pointerdown', press);
  }
  const handle = (over, [x, y], data, cls = '') => { const hit = svg('circle', { cx: x, cy: y, r: 20, class: 'hit', 'data-point': data }), dot = svg('circle', { cx: x, cy: y, r: 7, class: `dot ${cls}`, 'data-point': data }); over.append(hit, dot); };

  function areas(host, options) {
    const opts = options || {};
    let parts = copy(opts.parts || []), selected = opts.selected || '', mode = opts.mode || 'outline', drawing = null, hover = null, held = null, mark = null, looking = null, fresh = 0;
    const st = stage(host, opts.url, () => { draw(); opts.onReady?.(st.image); }, draw), over = st.over;
    const part = () => parts.find((entry) => entry.id === selected);
    const say = () => { opts.onChange?.(copy(parts)); };
    function draw() {
      over.replaceChildren();
      const arriving = fresh > Date.now();
      parts.forEach((entry, at) => { const shape = svg('path', { d: entry.outlines.map((ring) => path(ring, st.px)).join(''), class: `area${entry.id === selected ? ' on' : ''}${arriving ? ' found' : ''}`, 'data-area': entry.id, 'fill-rule': 'evenodd' }); if (arriving) shape.style.animationDelay = `${Math.min(at * 45, 700) + fresh - 1300 - Date.now()}ms`; if (drawing) shape.style.pointerEvents = 'none'; over.append(shape); });
      if (held) { over.append(svg('path', { d: path(held, st.px), class: 'area on' })); return; }
      const now = part();
      if (drawing) {
        const points = drawing.points;
        if (points.length) over.append(svg('path', { d: path(points, st.px, false), class: 'line' }));
        if (points.length && hover) over.append(svg('path', { d: path([points.at(-1), hover], st.px, false), class: 'line next' }));
        points.forEach((point, at) => { const [cx, cy] = st.px(point); over.append(svg('circle', { cx, cy, r: at ? 5 : 8, class: `dot${at ? '' : ` first${points.length > 2 ? ' ready' : ''}`}` })); });
      } else if (now && mode === 'flat') {
        const corners = now.quad || squared(now.outlines[0]);
        over.append(svg('path', { d: gridPath(corners, st.px), class: 'grid' }));
        corners.forEach((point, at) => handle(over, st.px(point), `quad:${at}`));
      } else if (now) now.outlines.forEach((ring, r) => {
        ring.forEach((point, at) => { const next = ring[(at + 1) % ring.length], [ax, ay] = st.px(point), [bx, by] = st.px(next); if (Math.hypot(ax - bx, ay - by) > 56) handle(over, [(ax + bx) / 2, (ay + by) / 2], `mid:${r}:${at}`, 'mid'); });
        ring.forEach((point, at) => handle(over, st.px(point), `corner:${r}:${at}`));
      });
    }
    dragging(st, (dot) => {
      const now = part(); if (!now) return null;
      const [kind, a, b] = dot.dataset.point.split(':');
      if (kind === 'quad') { now.quad ||= squared(now.outlines[0]); return { list: now.quad, at: Number(a), kind }; }
      const ring = now.outlines[Number(a)];
      if (kind === 'mid') return { ring, after: Number(b), kind };
      return { list: ring, at: Number(b), kind };
    }, (which, point) => {
      if (which.kind === 'mid') { which.ring.splice(which.after + 1, 0, point); Object.assign(which, { list: which.ring, at: which.after + 1, kind: 'corner' }); }
      which.list[which.at] = point; draw();
    }, (which, moved) => { if (moved) say(); });
    // Two taps on a corner take it out, as long as an area is left.
    over.addEventListener('dblclick', (event) => { const at = event.target.closest?.('[data-point^="corner:"]'); if (!at || drawing) return; const [, r, i] = at.dataset.point.split(':').map(Number), ring = part()?.outlines[r]; if (ring?.length > 3) { ring.splice(i, 1); draw(); say(); } });

    // Drawing: a press shows the loupe, letting go puts the corner there; the first corner again closes the area.
    const nearFirst = (point) => { const first = drawing?.points[0]; return drawing?.points.length > 2 && Math.hypot((first[0] - point[0]) * st.size.w, (first[1] - point[1]) * st.size.h) < 18; };
    st.box.addEventListener('pointerdown', (event) => {
      if (event.button > 0 || event.target.closest?.('[data-point]')) return;
      if (!drawing) return;
      event.preventDefault(); drawing.pointer = event.pointerId; hover = st.at(event); st.look(hover); draw();
    });
    const onMove = (event) => { if (!drawing) return; if (drawing.pointer !== undefined && drawing.pointer !== event.pointerId) return; hover = st.at(event); if (drawing.pointer !== undefined) st.look(hover); draw(); };
    const onUp = (event) => {
      if (!drawing || drawing.pointer !== event.pointerId) return;
      drawing.pointer = undefined; st.look(null);
      const point = st.at(event).map(tenth);
      if (nearFirst(point)) { finish(); return; }
      drawing.points.push(point); opts.onDrawing?.(drawing.points.length); if (event.pointerType === 'touch') hover = null; draw();
    };
    st.box.addEventListener('pointermove', onMove); root.addEventListener('pointerup', onUp);
    st.box.addEventListener('click', (event) => { if (drawing) return; const id = event.target.closest?.('[data-area]')?.dataset.area; if (id && id !== selected) { selected = id; draw(); opts.onSelect?.(id); } });
    function finish() {
      if (!drawing || drawing.points.length < 3) { stop(); return; }
      const { points, into } = drawing; drawing = null; hover = null;
      if (into) { parts.find((entry) => entry.id === into)?.outlines.push(points); say(); } else opts.onDrawn?.(points, squared(points), ratioOf(squared(points), st.image.naturalWidth || 4, st.image.naturalHeight || 3));
      opts.onDrawing?.(0); draw();
    }
    function stop() { drawing = null; hover = null; opts.onDrawing?.(0); draw(); }
    return {
      element: st.box, finish, stop,
      /** Start outlining a new area, or one more piece of `into`. */
      start(into) { drawing = { points: [], into: into || '' }; selected = into || ''; hover = null; opts.onDrawing?.(0, true); draw(); },
      undo() { if (!drawing) return false; drawing.points.pop(); opts.onDrawing?.(drawing.points.length); draw(); return true; },
      get drawing() { return !!drawing; },
      /** Shows an area that has no name yet, and gives a place beside it to ask for one. hold(null) lets go. */
      hold(points) {
        held = points || null; mark?.remove(); mark = null;
        if (held) { mark = el('div'); Object.assign(mark.style, { position: 'absolute', width: '1px', height: '1px', left: `calc(${Math.max(...held.map((point) => point[0])) * 100}% + 10px)`, top: `${Math.min(...held.map((point) => point[1])) * 100}%`, pointerEvents: 'none' }); over.parentElement.append(mark); }
        draw(); return mark;
      },
      /** A light passes over the photo while its surfaces are being found. */
      look(on) { if (!on) { const old = looking; looking = null; if (old) { old.style.opacity = '0'; setTimeout(() => old.remove(), 260); } return; } if (!looking) { looking = el('div', 'fmpt-look'); over.parentElement.append(looking); } },
      /** The areas that were found light up one after the other. */
      found(list) { parts = copy(list); selected = ''; fresh = Date.now() + 1300; draw(); },
      set(next) { if (next.parts) parts = copy(next.parts); if (next.selected !== undefined) selected = next.selected; if (next.mode) mode = next.mode; draw(); },
      destroy() { root.removeEventListener('pointerup', onUp); st.destroy(); }
    };
  }

  function crop(host, options) {
    const opts = options || {};
    let corners = copy(opts.corners || [[.1, .1], [.9, .1], [.9, .9], [.1, .9]]);
    const st = stage(host, opts.url, (image) => { draw(); opts.onReady?.(image); }, draw), over = st.over;
    function draw() {
      const { w, h } = st.size;
      over.replaceChildren(svg('path', { d: `M0 0H${w}V${h}H0Z${path(corners, st.px)}`, class: 'shade', 'fill-rule': 'evenodd' }), svg('path', { d: gridPath(corners, st.px, 3, 3), class: 'grid' }), svg('path', { d: path(corners, st.px), class: 'line' }));
      corners.forEach((point, at) => handle(over, st.px(point), `quad:${at}`));
    }
    dragging(st, (dot) => ({ at: Number(dot.dataset.point.split(':')[1]) }), (which, point) => { corners[which.at] = point; draw(); }, (which, moved) => { if (moved) opts.onChange?.(copy(corners)); });
    return { element: st.box, image: st.image, corners: () => copy(corners), destroy: st.destroy };
  }
  root.FMPhotoTools = { areas, crop, flatten, seamless, toned, squared, perspective, ratioOf, inside };
})(typeof globalThis !== 'undefined' ? globalThis : this);
