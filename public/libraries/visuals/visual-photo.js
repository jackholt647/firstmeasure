/**
 * FMVisualPhoto: a photo as a scene (docs/architecture/presentation-visuals.md, "Photos").
 *
 * Areas are outlined on the photo and lie on a flat piece of the building whose real size is known, so a material is laid
 * at its real size, in the photo's own perspective. The light on the old wall stays: shadows of a tree or an eave fall on
 * the new siding, while the lines of what was there are taken out. Answers the same calls as the 3D view.
 */
(function (root) {
  'use strict';
  const T = root.THREE;
  const arr = (value) => (Array.isArray(value) ? value : []);
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

  /** Where a point of the photo is on the flat piece, in feet from its lower left corner: a 3 by 3, row by row. */
  function plane(quad, w, h) {
    const [a, b, c, d] = quad, dx1 = b[0] - c[0], dx2 = d[0] - c[0], dx3 = a[0] - b[0] + c[0] - d[0], dy1 = b[1] - c[1], dy2 = d[1] - c[1], dy3 = a[1] - b[1] + c[1] - d[1], det = dx1 * dy2 - dx2 * dy1; if (!det) return null;
    const g = (dx3 * dy2 - dx2 * dy3) / det, k = (dx1 * dy3 - dx3 * dy1) / det;
    // From the unit square to the photo, then the other way round.
    const m = [b[0] - a[0] + g * b[0], d[0] - a[0] + k * d[0], a[0], b[1] - a[1] + g * b[1], d[1] - a[1] + k * d[1], a[1], g, k, 1], [A, B, C, D, E, F, G, H, I] = m, n = [E * I - F * H, C * H - B * I, B * F - C * E, F * G - D * I, A * I - C * G, C * D - A * F, D * H - E * G, B * G - A * H, A * E - B * D], s = n[6] * a[0] + n[7] * a[1] + n[8] < 0 ? -1 : 1;
    // Down the photo is up the wall.
    return [0, 1, 2].map((i) => n[i] * w * s).concat([0, 1, 2].map((i) => (n[6 + i] - n[3 + i]) * h * s), [0, 1, 2].map((i) => n[6 + i] * s));
  }
  const inside = (rings, x, y) => rings.reduce((on, ring) => { for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) { const a = ring[i], b = ring[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) on = !on; } return on; }, false);

  const VERTEX = 'varying vec2 vAt;void main(){vAt=vec2(uv.x,1.-uv.y);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}';
  const FRAGMENT = `varying vec2 vAt;uniform sampler2D uMask,uLight,uMap,uRelief;uniform mat3 uPlane;uniform vec2 uRepeat,uTurn,uLay;uniform vec3 uTint;uniform float uHasMap,uHasRelief,uDeep,uLaid,uClear;
vec3 lin(vec3 c){return mix(c/12.92,pow((c+.055)/1.055,vec3(2.4)),step(.04045,c));}vec3 shown(vec3 c){return mix(c*12.92,1.055*pow(max(c,0.),vec3(1./2.4))-.055,step(.0031308,c));}
void main(){vec2 at=vec2(vAt.x,1.-vAt.y);float a=texture2D(uMask,at).r;vec3 f=uPlane*vec3(vAt,1.);vec2 ft=f.xy/f.z;vec2 t=vec2(ft.x*uTurn.x+ft.y*uTurn.y,ft.y*uTurn.x-ft.x*uTurn.y)*uRepeat;vec3 c=uTint;
if(uHasMap>.5)c*=lin(texture2D(uMap,t).rgb);float r=1.;if(uHasRelief>.5){vec3 n=texture2D(uRelief,t).xyz*2.-1.;n=normalize(vec3(n.xy*uDeep,n.z));r=dot(n,normalize(vec3(-.4,.62,.9)))/.775;}
float s=exp((texture2D(uLight,at).r-.5)*6.);c*=clamp(s,.08,1.7)*clamp(r,.35,1.5);c=c/(1.+max(0.,max(c.r,max(c.g,c.b))-.92));
float up=(uLay.y-vAt.y)/max(.0001,uLay.y-uLay.x);a*=(1.-smoothstep(uLaid*1.04-.04,uLaid*1.04,up)*step(uLaid,.9999))*uClear;if(a<.003)discard;gl_FragColor=vec4(shown(c)*a,a);}`;

  /**
   * What belongs to the surface, 0..255: a shrub, a railing or shutters in front of a wall have colors the wall has not,
   * and stay the photo's. The colors there are most of are the surface, in the sun and in the shade.
   */
  function surfaceOf(data, w, h, on) {
    const tone = (i) => { const o = i * 4, r = data[o] / 255, g = data[o + 1] / 255, b = data[o + 2] / 255, l = .3 * r + .59 * g + .11 * b, k = 1 / (l + .2); return [l * .55, (r - g) * k, ((r + g) / 2 - b) * k]; };
    const far = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2, all = []; for (let i = 0; i < on.length; i += 1) if (on[i]) all.push(i);
    const out = new Uint8ClampedArray(w * h); if (all.length < 200) { all.forEach((i) => { out[i] = 255; }); return out; }
    const step = Math.max(1, Math.floor(all.length / 2500)), some = []; for (let at = 0; at < all.length; at += step) some.push(tone(all[at]));
    const K = 7, mids = [some[some.length >> 1]], nearest = (p) => { let best = 0, least = 1e9; for (let j = 0; j < mids.length; j += 1) { const d = far(p, mids[j]); if (d < least) { least = d; best = j; } } return best; };
    while (mids.length < K) { let best = some[0], most = -1; for (const p of some) { let d = 1e9; for (const mid of mids) d = Math.min(d, far(p, mid)); if (d > most) { most = d; best = p; } } mids.push(best); }
    let share = [];
    for (let round = 0; round < 9; round += 1) { const sum = mids.map(() => [0, 0, 0, 0]); for (const p of some) { const s = sum[nearest(p)]; s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3] += 1; } sum.forEach((s, j) => { if (s[3]) mids[j] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; }); share = sum.map((s) => s[3] / some.length); }
    const most = share.indexOf(Math.max(...share)), plant = (mid) => mid[1] < -.05 && mid[2] > .1, much = share.map((part, j) => j === most || (part >= .1 && (!plant(mids[j]) || plant(mids[most]))));
    const kept = mids.map((mid, j) => much[j] || ((!plant(mid) || plant(mids[most])) && mids.some((other, q) => much[q] && far(mid, other) < .04)));
    if (share.reduce((sum, part, j) => sum + (kept[j] ? part : 0), 0) < .5) { all.forEach((i) => { out[i] = 255; }); return out; }
    const yes = new Uint8Array(w * h); all.forEach((i) => { yes[i] = kept[nearest(tone(i))] ? 1 : 0; });
    // A speck is not a thing: what is around decides, and softens the edge.
    const R = 2; all.forEach((i) => { const x = i % w, y = (i / w) | 0; let sum = 0, count = 0; for (let dy = -R; dy <= R; dy += 1) for (let dx = -R; dx <= R; dx += 1) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h || !on[yy * w + xx]) continue; sum += yes[yy * w + xx]; count += 1; } const t = Math.min(1, Math.max(0, (sum / count - .3) / .4)); out[i] = 255 * t * t * (3 - 2 * t); });
    return out;
  }

  function create(host, options, kit) {
    const { own, pictures, lookOf, loaded, sample, Glide } = kit, visual = obj(obj(options).visual), set = obj(visual.set), shape = visual.scene.shape, reduced = !!obj(options).reduced, listeners = new Set(), layerList = arr(set.layers), layers = new Map(), chosen = {};
    const canvas = document.createElement('canvas'), paper = canvas.getContext('2d'), scene = new T.Scene(), camera = new T.OrthographicCamera(0, 1, 1, 0, -10, 10);
    canvas.className = 'fmv-canvas'; canvas.tabIndex = -1; Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%', touchAction: 'none', outline: 'none', cursor: 'grab' }); host.appendChild(canvas);
    arr(set.choices).forEach((choice) => { chosen[choice.id] = choice.start || arr(choice.options)[0] || ''; });
    let photo = null, W = 1, H = 1, visible = new Set(), running = true, gone = false, frame = 0, last = 0, dirty = true, touched = false, looked = {};
    const eye = { x: new Glide(.5), y: new Glide(.5), size: new Glide(1) }, moving = new Map(), parts = new Map();
    const emit = (event) => listeners.forEach((listener) => listener(event)), pixels = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c.getContext('2d', { willReadFrequently: true }); };

    /** The light on each area, without the lines of what is on it now: neighbours that are much lighter or darker do not count. */
    function lightOf(rings) {
      const k = Math.min(1, 360 / Math.max(W, H)), w = Math.max(8, Math.round(W * k)), h = Math.max(8, Math.round(H * k)), c = pixels(w, h), to = pixels(w, h); let data;
      c.drawImage(photo, 0, 0, w, h); try { data = c.getImageData(0, 0, w, h).data; } catch (e) { return null; }
      const image = to.createImageData(w, h), on = new Uint8Array(w * h), tone = new Float32Array(w * h), R = 5, near = [];
      for (let y = 0, i = 0; y < h; y += 1) for (let x = 0; x < w; x += 1, i += 1) { const o = i * 4, l = .2126 * (data[o] / 255) ** 2.2 + .7152 * (data[o + 1] / 255) ** 2.2 + .0722 * (data[o + 2] / 255) ** 2.2; tone[i] = Math.log(Math.max(.004, l)); on[i] = inside(rings, (x + .5) / w, (y + .5) / h) ? 1 : 0; }
      const all = []; for (let i = 0; i < on.length; i += 1) if (on[i]) all.push(tone[i]); if (!all.length) return null;
      all.sort((a, b) => a - b); const mid = all[Math.floor(all.length * .62)]; for (let y = -R; y <= R; y += 1) for (let x = -R; x <= R; x += 1) near.push([x, y, Math.exp(-(x * x + y * y) / 18)]);
      for (let y = 0, i = 0; y < h; y += 1) for (let x = 0; x < w; x += 1, i += 1) {
        let sum = 0, weight = 0; for (const [dx, dy, g] of near) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue; const j = yy * w + xx; if (!on[j]) continue; const d = on[i] ? (tone[j] - tone[i]) / .42 : 0, q = g / (1 + d * d * d * d); sum += tone[j] * q; weight += q; }
        const v = weight ? (sum / weight - mid) / 6 + .5 : .5, o = i * 4; image.data[o] = image.data[o + 1] = image.data[o + 2] = Math.round(clamp(v, 0, 1) * 255); image.data[o + 3] = 255;
      }
      to.putImageData(image, 0, 0); return to.canvas;
    }
    /** Takes what stands in front of an area out of its mask. */
    function inFront(rings, mask) {
      const k = Math.min(1, 640 / Math.max(W, H)), w = Math.max(8, Math.round(W * k)), h = Math.max(8, Math.round(H * k)), c = pixels(w, h), shape_ = pixels(w, h); let data, area;
      c.drawImage(photo, 0, 0, w, h); shape_.drawImage(mask.canvas, 0, 0, w, h);
      try { data = c.getImageData(0, 0, w, h).data; area = shape_.getImageData(0, 0, w, h); } catch (e) { return; }
      const on = new Uint8Array(w * h); for (let i = 0; i < on.length; i += 1) on[i] = area.data[i * 4] > 127 ? 1 : 0;
      const kept = surfaceOf(data, w, h, on); for (let i = 0; i < on.length; i += 1) { const v = on[i] ? kept[i] : 255; area.data[i * 4] = area.data[i * 4 + 1] = area.data[i * 4 + 2] = v; area.data[i * 4 + 3] = 255; }
      shape_.putImageData(area, 0, 0); mask.globalCompositeOperation = 'multiply'; mask.imageSmoothingQuality = 'high'; mask.drawImage(shape_.canvas, 0, 0, mask.canvas.width, mask.canvas.height); mask.globalCompositeOperation = 'source-over';
    }
    function partOf(id) {
      if (parts.has(id)) return parts.get(id);
      const entry = arr(shape.parts).find((part) => part.id === id); if (!entry) return null;
      const flat = entry.outlines.flat(), box = [Math.min(...flat.map((p) => p[0])), Math.min(...flat.map((p) => p[1])), Math.max(...flat.map((p) => p[0])), Math.max(...flat.map((p) => p[1]))], w = entry.w || (entry.h ? entry.h * (box[2] - box[0]) * W / ((box[3] - box[1]) * H) : 10), h = entry.h || w * (box[3] - box[1]) * H / ((box[2] - box[0]) * W);
      const quad = entry.quad || [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]], k = Math.min(1, 1600 / Math.max(W, H)), mask = pixels(Math.round(W * k), Math.round(H * k)); mask.fillStyle = '#000'; mask.fillRect(0, 0, mask.canvas.width, mask.canvas.height); mask.fillStyle = '#fff'; mask.beginPath();
      entry.outlines.forEach((ring) => { ring.forEach(([x, y], i) => mask[i ? 'lineTo' : 'moveTo'](x * mask.canvas.width, y * mask.canvas.height)); mask.closePath(); }); mask.fill('evenodd');
      if (!entry.whole) inFront(entry.outlines, mask);
      const texture = (c) => { const made = new T.CanvasTexture(c); made.minFilter = T.LinearFilter; made.generateMipmaps = false; return made; }, light = lightOf(entry.outlines) || (() => { const c = pixels(1, 1); c.fillStyle = '#808080'; c.fillRect(0, 0, 1, 1); return c.canvas; })();
      const part = { id, rings: entry.outlines, box, w, h, plane: plane(quad, w, h), mask: mask.canvas, light, masked: texture(mask.canvas), lit: texture(light) }; parts.set(id, part); return part;
    }
    const refOf = (layer) => (layer.choice ? chosen[layer.choice] : layer.material) || '';
    function dress(made) {
      const { entry, option, look, blend } = lookOf(visual, refOf(made.layer)), finish = obj(entry.finish), hex = option?.hex || (look.type === 'color' || !look.type ? '#c9ced6' : '#ffffff');
      const put = (got) => made.pieces.forEach(({ part, uniforms: u }) => {
        const tinted = !got.map || got.tint, c = new T.Color(tinted ? hex : '#ffffff').convertSRGBToLinear(); if (tinted && got.map) c.multiplyScalar(1 / clamp(.2126 * got.mean[0] + .7152 * got.mean[1] + .0722 * got.mean[2], .15, 1));
        const turn = (got.turn || 0) * Math.PI / 180; u.uTint.value = c; u.uMap.value = got.map; u.uHasMap.value = got.map ? 1 : 0; u.uRelief.value = got.normal; u.uHasRelief.value = got.normal ? 1 : 0; u.uRepeat.value = got.fit ? new T.Vector2(1 / part.w, 1 / part.h) : new T.Vector2(1 / got.w, 1 / got.h); u.uTurn.value = new T.Vector2(Math.cos(turn), Math.sin(turn)); u.uDeep.value = (finish.relief ?? 1) * 1.1; u.uClear.value = finish.opacity ?? 1;
      });
      made.ref = refOf(made.layer); put(look.type && look.type !== 'color' ? pictures(look, blend, (loaded) => { if (gone) return; if (loaded) put(loaded); redraw(); }) : { w: 1, h: 1, mean: [1, 1, 1], tint: true, map: null, normal: null }); redraw();
    }
    function build(layer) {
      if (layers.has(layer.id)) { const made = layers.get(layer.id); if (made.ref !== refOf(layer)) dress(made); return made; }
      const group = new T.Group(), pieces = arr(obj(layer.on).parts).map(partOf).filter((part) => part?.plane).map((part) => {
        const p = part.plane, uniforms = { uMask: { value: part.masked }, uLight: { value: part.lit }, uMap: { value: null }, uRelief: { value: null }, uPlane: { value: new T.Matrix3().set(...p) }, uRepeat: { value: new T.Vector2(1, 1) }, uTurn: { value: new T.Vector2(1, 0) }, uLay: { value: new T.Vector2(part.box[1], part.box[3]) }, uTint: { value: new T.Color() }, uHasMap: { value: 0 }, uHasRelief: { value: 0 }, uDeep: { value: 1 }, uLaid: { value: 1 }, uClear: { value: 1 } };
        const mesh = new T.Mesh(new T.PlaneGeometry(1, 1), new T.ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, premultipliedAlpha: true, blending: T.CustomBlending, blendSrc: T.OneFactor, blendDst: T.OneMinusSrcAlphaFactor, depthTest: false, depthWrite: false })); mesh.position.set(.5, .5, 0); mesh.renderOrder = 1 + layerList.indexOf(layer); group.add(mesh); return { part, uniforms, mesh };
      });
      const made = { layer, group, pieces, ref: '' }; group.visible = false; scene.add(group); layers.set(layer.id, made); dress(made); return made;
    }

    // -------------------------------------------------------------- looking: the photo fills the frame, a part of it on a tap
    const whole = () => Math.min(1, (host.clientWidth || 1) / (host.clientHeight || 1) * H / W); // how much of its width the frame shows, filled edge to edge
    const held = (size, w = host.clientWidth || 1, h = host.clientHeight || 1) => { const tall = size * W / H * h / w; return { tall, x: [size / 2, 1 - size / 2], y: [Math.min(.5, tall / 2), Math.max(.5, 1 - tall / 2)] }; };
    function settle() { const size = eye.size.goal = clamp(eye.size.goal, whole() / 6, whole()), at = held(size); eye.x.goal = clamp(eye.x.goal, ...at.x); eye.y.goal = clamp(eye.y.goal, ...at.y); }
    function look(view, soon) {
      const entry = obj(view), layer = layerList.find((item) => item.id === entry.layer), ids = entry.part ? [entry.part] : arr(obj(layer?.on).parts), boxes = ids.map(partOf).filter(Boolean).map((part) => part.box), k = (host.clientWidth || 1) / (host.clientHeight || 1);
      if (boxes.length) { const b = [Math.min(...boxes.map((x) => x[0])), Math.min(...boxes.map((x) => x[1])), Math.max(...boxes.map((x) => x[2])), Math.max(...boxes.map((x) => x[3]))]; eye.x.goal = (b[0] + b[2]) / 2; eye.y.goal = (b[1] + b[3]) / 2; eye.size.goal = Math.max(b[2] - b[0], (b[3] - b[1]) * H / W * k) * 1.12 / (entry.fill || 1); } else { eye.x.goal = arr(entry.at)[0] ?? .5; eye.y.goal = arr(entry.at)[1] ?? .5; eye.size.goal = whole() / (entry.fill || 1); }
      settle(); if (soon || reduced) Object.values(eye).forEach((glide) => glide.set(glide.goal)); looked = entry; touched = false; redraw();
    }
    function aim(w, h) { const size = eye.size.value, tall = size * W / H * h / w; camera.left = eye.x.value - size / 2; camera.right = eye.x.value + size / 2; camera.top = 1 - eye.y.value + tall / 2; camera.bottom = 1 - eye.y.value - tall / 2; camera.updateProjectionMatrix(); return { left: camera.left, top: eye.y.value - tall / 2, size, tall }; }
    function drawPlain(w, h, to, at) {
      const C = root.FMVisualCanvas; to.clearRect(0, 0, w, h); to.drawImage(photo, at.left * W, at.top * H, at.size * W, at.tall * H, 0, 0, w, h);
      [...layers.values()].filter((made) => made.group.visible).sort((a, b) => layerList.indexOf(a.layer) - layerList.indexOf(b.layer)).forEach((made) => made.pieces.forEach((piece) => C.lay({ to, w, h, at, ...piece })));
    }
    function paint(to = paper, w = canvas.width, h = canvas.height) { if (!w || !h || !photo) return; const at = aim(w, h); if (own.plain) drawPlain(w, h, to, at); else own.draw(scene, camera, w, h, to); }
    function lay(time) { moving.forEach((move, id) => { const made = layers.get(id), t = clamp((time - move.start) / 800, 0, 1), k = t < .5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2; made.group.visible = t < 1 || move.show; made.pieces.forEach(({ uniforms }) => { uniforms.uLaid.value = t >= 1 ? 1 : move.show ? k : 1 - k; }); if (t >= 1) moving.delete(id); }); }
    function tick(time) {
      frame = 0; if (!running || gone || !photo) return; const dt = Math.min(.05, last ? (time - last) / 1000 : .016); last = time; let more = moving.size > 0;
      Object.values(eye).forEach((glide) => { if (!glide.still(.0003)) { glide.step(dt, 6); more = true; } else if (glide.value !== glide.goal) { glide.set(glide.goal); dirty = true; } }); lay(time);
      if (more || dirty) { dirty = false; paint(); } if (more) frame = requestAnimationFrame(tick); else { last = 0; emit({ type: 'still' }); }
    }
    function redraw() { dirty = true; if (!frame && running && !gone && photo) frame = requestAnimationFrame(tick); }
    function showLayers(ids, soon) {
      const next = new Set(ids); if (!photo) { visible = next; return; }
      let order = 0; layerList.forEach((layer) => { const show = next.has(layer.id), was = visible.has(layer.id); if (show) build(layer); const made = layers.get(layer.id); if (!made) return; if (soon || reduced || show === was) { if (!moving.has(layer.id) || soon) { moving.delete(layer.id); made.group.visible = show; made.pieces.forEach(({ uniforms }) => { uniforms.uLaid.value = 1; }); } return; } made.group.visible = true; made.pieces.forEach(({ uniforms }) => { uniforms.uLaid.value = show ? 0 : 1; }); moving.set(layer.id, { show, start: performance.now() + (show ? (order += 1) * 90 : 0) }); });
      visible = next; redraw();
    }

    // -------------------------------------------------------------- hands
    const hands = new Map(); let drag = null;
    const pinch = () => { const [a, b] = [...hands.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
    const where = (x, y) => { const box = canvas.getBoundingClientRect(), size = eye.size.value, tall = size * W / H * box.height / box.width; return [eye.x.value + ((x - box.left) / box.width - .5) * size, eye.y.value + ((y - box.top) / box.height - .5) * tall]; };
    function hit(x, y) { const at = where(x, y), order = (part) => Math.max(-1, ...layerList.map((layer, i) => (visible.has(layer.id) && arr(obj(layer.on).parts).includes(part.id) ? i : -1))), found = arr(shape.parts).filter((part) => inside(part.outlines, ...at)).sort((a, b) => order(b) - order(a))[0]; if (!found) return null; const i = order(found); return { part: found.id, ...(i >= 0 ? { layer: layerList[i].id } : {}), at: [at[0], at[1], 0] }; }
    const move = (dx, dy) => { const box = canvas.getBoundingClientRect(); eye.x.goal -= dx / box.width * eye.size.goal; eye.y.goal -= dy / box.width * eye.size.goal * W / H; settle(); eye.x.set(eye.x.goal); eye.y.set(eye.y.goal); touched = true; redraw(); };
    function zoom(k, x, y) { const was = where(x, y), box = canvas.getBoundingClientRect(); eye.size.goal *= k; settle(); eye.size.set(eye.size.goal); eye.x.goal = was[0] - ((x - box.left) / box.width - .5) * eye.size.goal; eye.y.goal = was[1] - ((y - box.top) / box.height - .5) * eye.size.goal * W / H * box.height / box.width; settle(); eye.x.set(eye.x.goal); eye.y.set(eye.y.goal); touched = true; redraw(); }
    canvas.addEventListener('pointerdown', (event) => { if (event.button) return; hands.set(event.pointerId, { x: event.clientX, y: event.clientY }); if (hands.size === 1) drag = { far: 0 }; else if (drag) { drag.far = 99; drag.pinch = pinch(); } canvas.setPointerCapture?.(event.pointerId); });
    canvas.addEventListener('pointermove', (event) => { const hand = hands.get(event.pointerId); if (!hand || !drag) return; const dx = event.clientX - hand.x, dy = event.clientY - hand.y; hand.x = event.clientX; hand.y = event.clientY; if (hands.size > 1) { const next = pinch(), was = drag.pinch || next; zoom(was.d / next.d, next.x, next.y); move(next.x - was.x, next.y - was.y); drag.pinch = next; return; } drag.far += Math.abs(dx) + Math.abs(dy); if (drag.far >= 6) move(dx, dy); });
    const up = (event) => { const start = drag; hands.delete(event.pointerId); if (hands.size) { if (drag) drag.pinch = null; return; } drag = null; if (!start) return; if (start.far >= 6) { emit({ type: 'moved' }); return; } if (event.type === 'pointercancel') return; const found = hit(event.clientX, event.clientY); emit(found ? { type: 'tap', ...found } : { type: 'missed' }); };
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', (event) => { if (!event.ctrlKey && !event.metaKey && document.activeElement !== canvas) return; event.preventDefault(); zoom(Math.exp(clamp(event.deltaY, -60, 60) * .006), event.clientX, event.clientY); }, { passive: false });
    function resize() {
      const w = host.clientWidth, h = host.clientHeight; if (!w || !h || !photo) return; const seen = host.getBoundingClientRect().width / w || 1, ratio = clamp((root.devicePixelRatio || 1) * seen, .5, 2.5), k = Math.min(1, Math.sqrt(5e6 / (w * h * ratio * ratio))), cw = Math.round(w * ratio * k), ch = Math.round(h * ratio * k);
      if (cw === canvas.width && ch === canvas.height) return; canvas.width = cw; canvas.height = ch; if (!touched) look(looked, true); dirty = true; if (running && !frame) paint();
    }
    const view = {
      canvas, loaded, sample: (ref, w, h, feet) => sample(visual, ref, w, h, feet), again() { dirty = true; redraw(); }, on: (listener) => { listeners.add(listener); return () => listeners.delete(listener); }, look, showLayers, cutaway: () => null, spread() {}, opened: () => null, faces: () => [], inset() {}, chosen: () => ({ ...chosen }), layers: () => [...visible], resize, hit, parts: () => arr(shape.parts).map((part) => part.id),
      choose(choice, ref) { if (chosen[choice] === ref) return; chosen[choice] = ref; layerList.forEach((layer) => { if (layer.choice === choice && layers.has(layer.id)) build(layer); }); },
      camera: () => ({ at: [eye.x.goal, eye.y.goal, 0], fill: whole() / eye.size.goal }), stats: () => ({ meshes: scene.children.length, ...own.info() }), paint: () => paint(),
      picture(w, h, type) { const c = pixels(w, h); if (!photo) return ''; const was = Object.values(eye).map((glide) => glide.value); if (!touched) { eye.size.value = Math.min(eye.size.value, w / h * H / W, 1); } paint(c, w, h); Object.values(eye).forEach((glide, i) => { glide.value = was[i]; }); redraw(); return c.canvas.toDataURL(type || 'image/webp', .9); },
      pause() { running = false; if (frame) cancelAnimationFrame(frame); frame = 0; last = 0; lay(performance.now() + 1e6); }, resume() { if (running) return; running = true; resize(); redraw(); },
      destroy() { gone = true; running = false; if (frame) cancelAnimationFrame(frame); parts.forEach((part) => { part.masked.dispose(); part.lit.dispose(); }); scene.traverse((mesh) => { mesh.geometry?.dispose(); mesh.material?.dispose?.(); }); photoTexture?.dispose(); canvas.remove(); listeners.clear(); own.leave(view); }
    };
    let photoTexture = null; own.users.add(view);
    view.ready = new Promise((resolve, reject) => { const image = new Image(); image.crossOrigin = 'anonymous'; image.onload = resolve; image.onerror = () => reject(new Error('The photo is no longer there.')); image.src = shape.image; photo = null; view.image = image; }).then(() => {
      if (gone) return; photo = view.image; W = photo.naturalWidth; H = photo.naturalHeight; photoTexture = new T.Texture(photo); photoTexture.needsUpdate = true; photoTexture.anisotropy = own.anisotropy;
      const back = new T.Mesh(new T.PlaneGeometry(1, 1), new T.ShaderMaterial({ uniforms: { uPhoto: { value: photoTexture } }, vertexShader: VERTEX, fragmentShader: 'varying vec2 vAt;uniform sampler2D uPhoto;void main(){gl_FragColor=vec4(texture2D(uPhoto,vec2(vAt.x,1.-vAt.y)).rgb,1.);}', depthTest: false, depthWrite: false })); back.position.set(.5, .5, 0); scene.add(back);
      const wanted = [...visible]; visible = new Set(); resize(); look(looked, true); showLayers(wanted, true);
    });
    return view;
  }
  root.FMVisualPhoto = { create, plane, inside };
})(typeof globalThis !== 'undefined' ? globalThis : this);
