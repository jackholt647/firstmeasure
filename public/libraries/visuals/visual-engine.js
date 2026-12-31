/**
 * FMVisualEngine: draws a visualization set (docs/architecture/presentation-visuals.md) in 3D.
 *
 * It knows surfaces, sizes and materials, never a trade or a product: a roof, a kitchen and a wall come out of the same
 * code from different data. visual-house.js says what a layer is, visual-patterns.js draws the materials nobody photographed;
 * this file lights them, moves them and answers a tap. Loaded by firstmate-visuals.js when a visualization is about to be seen.
 *
 *   const view = FMVisualEngine.create(host, { visual, reduced });   // visual: the server's bundle, `house` when there is one
 *   view.ready                  // a promise: a .glb has to load first
 *   view.showLayers(ids) / look(view) / choose(choice, ref) / cutaway(face | true | false) / spread(on)
 *   view.on(event => ...)       // { type: 'tap', layer?, part?, face?, edge? } | { type: 'moved' }
 *   view.inset({ left, right, top, bottom })   // what the controls cover, in the host's own pixels
 *   view.pause() / resume() / resize() / picture(w, h) / destroy()
 *
 * One WebGL context serves every view of a page: it draws a view, and the view keeps the picture. A phone allows few.
 */
(function (root) {
  'use strict';
  const T = root.THREE, G = root.FMVisualGeometry, H = root.FMVisualHouse, P = root.FMVisualPatterns;
  const arr = (value) => (Array.isArray(value) ? value : []);
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const splitRef = (ref) => { const [id, color] = String(ref || '').split('#'); return { id, color: color || '' }; };
  const linear = (hex) => new T.Color(hex || '#ffffff').convertSRGBToLinear();
  const now = () => performance.now();
  const small = () => Math.min(root.screen?.width || 2000, root.screen?.height || 2000) < 600;

  // ------------------------------------------------------------------ one context
  let shared = null;
  const GL = { antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: 'high-performance' };
  /** No graphics card to be had (a PDF, an old tablet): the same picture, drawn dot by dot. */
  function plainStage() {
    const C = root.FMVisualCanvas, own = shared = { plain: true, users: new Set(), anisotropy: 1, fresh() {}, info: () => ({ plain: true }), leave(view) { own.users.delete(view); if (!own.users.size) { shared = null; textures.clear(); P.clear(); } }, mirror: () => null };
    own.draw = (scene, camera, w, h, to, lights, how) => { const dots = w * h, share = how === 'fine' ? Math.min(2, Math.sqrt(5e6 / dots)) : how === 'quick' ? Math.min(1, Math.sqrt(9e4 / dots)) : Math.min(1.5, Math.sqrt(2.4e6 / dots)); C.draw({ meshes: lights.world.children.filter((mesh) => mesh.isMesh), camera, ...lights, width: w, height: h, to, share }); };
    return own;
  }
  function stage() {
    if (shared) { clearTimeout(shared.leaving); return shared; }
    let renderer = null; try { const probe = document.createElement('canvas'); renderer = new T.WebGLRenderer({ canvas: probe, context: probe.getContext('webgl2', GL) || probe.getContext('webgl', GL) || (() => { throw new Error('no 3D'); })() }); } catch (e) { return plainStage(); }
    renderer.outputEncoding = T.sRGBEncoding; renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFSoftShadowMap; renderer.shadowMap.autoUpdate = false; renderer.setPixelRatio(1); renderer.setScissorTest(false);
    const own = shared = { renderer, users: new Set(), w: 0, h: 0, sky: null, leaving: null, anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()) };
    own.fresh = () => { renderer.shadowMap.needsUpdate = true; }; own.info = () => ({ ...renderer.info.memory, calls: renderer.info.render.calls });
    renderer.domElement.addEventListener('webglcontextrestored', () => { own.sky = null; own.users.forEach((view) => view.again()); });
    own.draw = (scene, camera, w, h, to) => {
      if (own.w < w || own.h < h) { own.w = Math.max(own.w, w); own.h = Math.max(own.h, h); renderer.setSize(own.w, own.h, false); }
      renderer.setViewport(0, 0, w, h); renderer.setScissor(0, 0, w, h); renderer.setScissorTest(true); renderer.render(scene, camera);
      to.clearRect(0, 0, w, h); to.drawImage(renderer.domElement, 0, own.h - h, w, h, 0, 0, w, h);
    };
    own.leave = (view) => { own.users.delete(view); if (own.users.size) return; clearTimeout(own.leaving); own.leaving = setTimeout(() => { if (own.users.size || shared !== own) return; shared = null; textures.forEach((entry) => { entry.map?.dispose(); entry.normal?.dispose(); }); textures.clear(); P.clear(); renderer.dispose(); renderer.forceContextLoss?.(); }, 20000); };
    /** A plain bright sky, only for what mirrors it: metal, glass, water, glazed tile. */
    own.mirror = () => {
      if (own.sky) return own.sky;
      const sky = new T.Scene(), dome = new T.Mesh(new T.SphereGeometry(50, 24, 16), new T.ShaderMaterial({ side: T.BackSide, vertexShader: 'varying vec3 p;void main(){p=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}', fragmentShader: 'varying vec3 p;void main(){float h=normalize(p).y;vec3 c=mix(vec3(.86,.89,.93),vec3(.42,.56,.76),smoothstep(.0,.8,h));c=mix(c,vec3(.34,.33,.31),smoothstep(.02,-.12,h));float s=smoothstep(.9,.99,dot(normalize(p),normalize(vec3(.5,.62,.6))));gl_FragColor=vec4(c+s*5.,1.);\n#include <encodings_fragment>\n}' }));
      sky.add(dome); renderer.setScissorTest(false); const maker = new T.PMREMGenerator(renderer); own.sky = maker.fromScene(sky, .02).texture; maker.dispose(); dome.geometry.dispose(); dome.material.dispose();
      return own.sky;
    };
    return own;
  }

  // ------------------------------------------------------------------ materials
  const textures = new Map();
  const wrapped = (texture, w, h, color) => { texture.wrapS = texture.wrapT = T.RepeatWrapping; texture.repeat.set(1 / w, 1 / h); texture.encoding = color ? T.sRGBEncoding : T.LinearEncoding; texture.anisotropy = shared.anisotropy; return texture; };
  /** One shared pair of pictures per look, whatever it is laid on. `mean`: what it averages to, so a tint comes out as the color asked for. */
  function pictures(look, blend, redraw) {
    const key = JSON.stringify([look.type, look.image, look.normal, look.pattern, look.options, look.w, look.h, look.tint, blend]);
    if (textures.has(key)) { const entry = textures.get(key); if (entry.loading) entry.loading.push(redraw); return entry; }
    const w = look.w || 1, h = look.h || 1; let entry;
    if (look.type === 'image' && look.image) {
      const loading = [redraw]; entry = { w, h, mean: [1, 1, 1], tint: !!look.tint, fit: !!look.fit, lays: 'up', loading, map: null, normal: null, turn: look.turn || 0 };
      const loader = new T.TextureLoader(); loader.setCrossOrigin?.('anonymous');
      // Not drawn until it is there: a slope that is black for a moment looks broken.
      loader.load(look.image, (texture) => {
        entry.map = wrapped(texture, w, h, true);
        if (look.tint) try { const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); c.canvas.width = c.canvas.height = 64; c.drawImage(texture.image, 0, 0, 64, 64); entry.mean = P.mean(c); } catch (e) { /* another site's picture: taken as it is */ }
        entry.loading = null; loading.forEach((tell) => tell(entry));
      }, undefined, () => { entry.loading = null; });
      if (look.normal) entry.normal = wrapped(loader.load(look.normal, () => redraw()), w, h, false);
    } else if (look.type === 'pattern') {
      const made = P.render(look, blend, small() ? 512 : 1024);
      entry = { w: made.w, h: made.h, mean: made.mean, tint: made.tint, fit: made.fit, lays: made.lays, map: wrapped(new T.CanvasTexture(made.color), made.w, made.h, true), normal: wrapped(new T.CanvasTexture(made.normal), made.w, made.h, false), turn: look.turn || 0 };
    } else entry = { w: 1, h: 1, mean: [1, 1, 1], tint: true, fit: false, lays: 'up', map: null, normal: null };
    if (entry.turn) for (const texture of [entry.map, entry.normal]) if (texture) texture.rotation = entry.turn * Math.PI / 180;
    textures.set(key, entry);
    return entry;
  }
  /** Lifts a layer off what is under it, lays it from one end to the other, and cuts it open: the same few lines for every material. */
  function layered(material, u) {
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 aRise;attribute vec4 aLay;uniform float uLift,uThick;varying vec4 vLay;varying vec3 vBase;')
        .replace('#include <begin_vertex>', 'vec3 transformed=vec3(position)+aRise*(uLift+aLay.z*uThick);vLay=aLay;vBase=position;');
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uLaid,uRows,uFace;uniform vec4 uCut;varying vec4 vLay;varying vec3 vBase;')
        .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif(uLaid<1.){float r=uRows>0.?(floor(min(vLay.y,.999)*uRows)+vLay.x)/uRows:vLay.y;if(r>uLaid)discard;}\nif(uFace>=0.&&abs(vLay.w-uFace)<.5&&dot(vBase,uCut.xyz)<uCut.w)discard;');
    };
    material.customProgramCacheKey = () => 'fmv-layered-2'; material.userData.layer = u;
    return material;
  }

  // ------------------------------------------------------------------ moving
  /** A spring that starts and ends softly and never swings past. */
  class Glide {
    constructor(value) { this.value = value; this.goal = value; this.speed = 0; }
    set(value) { this.value = this.goal = value; this.speed = 0; }
    step(dt, quick) { const x = this.value - this.goal, w = quick, e = Math.exp(-w * dt), t = (this.speed + w * x) * dt; this.value = this.goal + (x + t) * e; this.speed = (this.speed - w * t) * e; }
    still(e) { return Math.abs(this.value - this.goal) < e && Math.abs(this.speed) < e * 4; }
  }
  /** When every picture asked for is there, or cannot be had. */
  const loaded = async () => { for (let i = 0; i < 160 && [...textures.values()].some((entry) => entry.loading); i += 1) await new Promise((resolve) => setTimeout(resolve, 50)); };
  const eased = (t) => (t < .5 ? 4 * t * t * t : 1 - (2 - 2 * t) ** 3 / 2);

  function lookFor(visual, ref) {
    const { id, color } = splitRef(ref), entry = obj(obj(visual.materials)[id]), option = arr(entry.colors).find((item) => item.id === color) || arr(entry.colors)[0]; let look = obj(option?.look || entry.look);
    // A pattern drawn in its own colors takes the material's, unless it says another.
    if (look.type === 'pattern' && option?.hex && !P.PATTERNS[look.pattern]?.tint && !obj(look.options).color) look = { ...look, options: { ...obj(look.options), color: option.hex } };
    return { entry, option, look, blend: arr(option?.blend) };
  }

  /** A flat piece of a material as a small picture, and its color: { image, hex }. Nothing while its picture is still on its way. */
  function sample(visual, ref, w, h, feet) {
    const { option, look, blend, entry } = lookFor(visual, ref); if (!entry.name) return null;
    const made = look.type && look.type !== 'color' ? pictures(look, blend, () => {}) : null, base = new T.Color(option?.hex || '#ffffff').convertSRGBToLinear(), c = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); if (made && !made.map) return null;
    c.canvas.width = w * 2; c.canvas.height = h * 2; const mean = made ? made.mean : [1, 1, 1], tinted = !made || made.tint;
    if (made) { const source = made.map.image, wide = Math.max(feet || 5, made.fit ? made.w : 0), k = w * 2 / wide, W = made.w * k, H = made.h * k; for (let y = h * 2; y > -H; y -= H) for (let x = 0; x < w * 2; x += W) c.drawImage(source, x, y - H, W + .5, H + .5); }
    if (tinted) { const l = made ? clamp(.2126 * mean[0] + .7152 * mean[1] + .0722 * mean[2], .15, 1) : 1; c.globalCompositeOperation = made ? 'multiply' : 'source-over'; c.fillStyle = `#${base.clone().multiplyScalar(Math.min(1 / l, 1 / Math.max(base.r, base.g, base.b, .01))).convertLinearToSRGB().getHexString()}`; c.fillRect(0, 0, w * 2, h * 2); }
    const hex = tinted && option?.hex ? option.hex : `#${new T.Color(mean[0], mean[1], mean[2]).convertLinearToSRGB().getHexString()}`;
    try { return { image: c.canvas.toDataURL('image/webp', .8), hex }; } catch (e) { return null; }
  }

  function create(host, options) {
    if (!options?.visual?.house && options?.visual?.scene?.shape?.type === 'photo') return root.FMVisualPhoto.create(host, options, { own: stage(), pictures, lookOf: lookFor, loaded, sample, Glide, P });
    const own = stage(), visual = obj(obj(options).visual), set = obj(visual.set), reduced = !!obj(options).reduced, listeners = new Set();
    const shape = visual.house ? { type: 'house', house: visual.house } : obj(obj(visual.scene).shape), isHouse = shape.type === 'house';
    const canvas = document.createElement('canvas'), paper = canvas.getContext('2d');
    canvas.className = 'fmv-canvas'; canvas.tabIndex = -1; Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%', touchAction: 'none', outline: 'none', cursor: 'grab' });
    host.appendChild(canvas);
    const scene = new T.Scene(), camera = new T.PerspectiveCamera(30, 1, .5, 4000), world = new T.Group();
    const sun = new T.DirectionalLight('#fff3e0', isHouse ? .74 : .5), fill = new T.HemisphereLight('#f4f8ff', isHouse ? '#c6c1b8' : '#d9d4cb', isHouse ? .6 : .62), front = new T.DirectionalLight('#ffffff', isHouse ? .1 : .16);
    scene.add(fill, sun, sun.target, front, front.target, world);
    sun.castShadow = true; const detail = small() ? 1024 : 2048; sun.shadow.mapSize.set(detail, detail); sun.shadow.bias = -.0004; sun.shadow.normalBias = isHouse ? .06 : .02; sun.shadow.radius = 2.5;

    const chosen = {}, layers = new Map(), fixed = new Map(), layerList = arr(set.layers), targets = new Map(), bounds = new T.Box3();
    arr(set.choices).forEach((choice) => { chosen[choice.id] = choice.start || arr(choice.options)[0] || ''; });
    const inset = { left: 0, right: 0, top: 0, bottom: 0 };
    let visible = new Set(), pulled = 0, opened = null, running = true, frame = 0, dirty = true, shadows = true, last = 0, parts = null, gone = false;
    const again = () => redraw();

    // -------------------------------------------------------------- what things are made of
    const refOf = (layer) => (layer.choice ? chosen[layer.choice] : layer.material) || '';
    const lookOf = (ref) => lookFor(visual, ref);
    /** What a material asks of the shape it lies on: a change of these builds it again, a change of color does not. */
    function specOf(ref) { const { entry, look } = lookOf(ref), pattern = P.PATTERNS[look.pattern], fit = look.fit || (look.type === 'pattern' && pattern?.fit); return { ribs: entry.ribs, thick: Math.max(.045, (entry.thickness_in || 0) / 12), fit: fit ? [look.w || 1, look.h || 1] : undefined }; }
    const freshLayer = () => ({ uLift: { value: 0 }, uThick: { value: 0 }, uLaid: { value: 1 }, uRows: { value: 0 }, uFace: { value: -1 }, uCut: { value: new T.Vector4() } });
    const finishOf = (material, { roughness = .85, metalness = 0, opacity = 1, glow = 0 }, hex) => {
      Object.assign(material, { roughness, metalness, opacity, transparent: opacity < 1, depthWrite: opacity >= 1, side: T.DoubleSide });
      if (roughness < .5 || metalness > .15 || opacity < 1) { material.envMap = own.mirror(); material.userData.mirror = true; material.envMapIntensity = clamp(.3 + metalness * .7 + (opacity < 1 ? .5 : 0) + (.5 - roughness) * .6, .2, 1.1); }
      if (glow) { material.emissive = linear(hex); material.emissiveIntensity = glow; }
    };
    /** What is hidden under a finished roof gets its pictures after the first one is shown, or the moment it could be seen. */
    let held = [], holding = 0;
    const hold = (make) => { held.push(make); clearTimeout(holding); holding = setTimeout(function next() { if (gone) return; held.shift()?.(); if (held.length) holding = setTimeout(next, 40); }, 700); };
    const reveal = () => { clearTimeout(holding); held.splice(0).forEach((make) => make()); };
    function materialOf(ref, u, hidden) {
      const { entry, option, look, blend } = lookOf(ref), finish = obj(entry.finish), hex = option?.hex || (look.type === 'pattern' || look.type === 'image' ? '#ffffff' : '#c9ced6');
      const material = layered(new T.MeshStandardMaterial(), u);
      const dress = (made) => {
        material.map = made.map; material.normalMap = made.normal; const deep = (finish.relief ?? 1) * 1.15; material.normalScale.set(deep, deep);
        const tinted = !made.map || made.tint, tint = linear(tinted ? hex : '#ffffff');
        if (tinted && made.map) { const m = made.mean, l = .2126 * m[0] + .7152 * m[1] + .0722 * m[2]; tint.multiplyScalar(1 / clamp(l, .15, 1)); }
        material.color.copy(tint); u.uRows.value = made.lays === 'across' ? 4 : 0; material.needsUpdate = true;
      };
      finishOf(material, finish, hex);
      const bare = { w: 1, h: 1, mean: [1, 1, 1], tint: true, map: null, normal: null }, full = () => pictures(look, blend, (loaded) => { if (gone) return; if (loaded) dress(loaded); redraw(); });
      if (!look.type || look.type === 'color') dress(bare); else if (hidden) { dress(bare); hold(() => { dress(full()); redraw(); }); } else dress(full());
      return material;
    }
    const plain = (hex, look, finish) => { const u = freshLayer(), material = layered(new T.MeshStandardMaterial({ color: linear(hex) }), u); finishOf(material, finish || {}, hex); if (look) { const made = pictures(look, [], again); material.map = made.map; material.normalMap = made.normal; const m = made.mean; material.color.multiplyScalar(1 / clamp(.2126 * m[0] + .7152 * m[1] + .0722 * m[2], .15, 1)); } return { material, u }; };

    // -------------------------------------------------------------- shapes
    const house = isHouse ? H.prepare(obj(shape.house)) : null, solids = shape.type === 'solids' ? arr(shape.solids) : [];
    /** A pile of triangles as something to draw. A house is z up, a scene y up. */
    function meshOf(pile, material, data) {
      const count = pile.count, geometry = new T.BufferGeometry(), at = new Float32Array(count * 3), n = new Float32Array(count * 3), rise = new Float32Array(count * 3), lay = new Float32Array(count * 4), up = pile.up !== 'y';
      for (let i = 0; i < count; i += 1) {
        const j = i * 3; for (const [to, from] of [[at, pile.at], [n, pile.n], [rise, pile.rise]]) { to[j] = from[j]; if (up) { to[j + 1] = from[j + 2]; to[j + 2] = -from[j + 1]; } else { to[j + 1] = from[j + 1]; to[j + 2] = from[j + 2]; } }
        lay[i * 4] = pile.lay[i * 2]; lay[i * 4 + 1] = pile.lay[i * 2 + 1]; lay[i * 4 + 2] = pile.thick[i]; lay[i * 4 + 3] = pile.face[i];
      }
      geometry.setAttribute('position', new T.BufferAttribute(at, 3)); geometry.setAttribute('normal', new T.BufferAttribute(n, 3)); geometry.setAttribute('uv', new T.BufferAttribute(new Float32Array(pile.uv), 2)); geometry.setAttribute('aRise', new T.BufferAttribute(rise, 3)); geometry.setAttribute('aLay', new T.BufferAttribute(lay, 4));
      const mesh = new T.Mesh(geometry, material); mesh.castShadow = mesh.receiveShadow = true; mesh.userData = { ...data, marks: pile.marks };
      return mesh;
    }
    const V = (p) => (isHouse ? new T.Vector3(p[0], p[2], -p[1]) : new T.Vector3(p[0], p[1], p[2]));

    function solidGeometry(entry) {
      const s = obj(entry); let g;
      if (s.type === 'box') {
        const [w, h, d] = s.size, r = Math.min(s.round || 0, w / 2.01, h / 2.01, d / 2.01);
        if (r > 0) { const c = Math.min(r, .5), k = new T.Shape(), a = w / 2 - r, b = h / 2 - r; k.moveTo(-a, -b); k.lineTo(a, -b); k.lineTo(a, b); k.lineTo(-a, b); k.closePath(); g = new T.ExtrudeGeometry(k, { depth: Math.max(.001, d - 2 * r), bevelEnabled: true, bevelSize: r, bevelThickness: r, bevelSegments: c > .15 ? 6 : 3, curveSegments: 1 }); g.translate(w / 2, h / 2, r); } else { g = new T.BoxGeometry(w, h, d); g.translate(w / 2, h / 2, d / 2); }
      } else if (s.type === 'cylinder') { g = new T.CylinderGeometry(s.r_top ?? s.r, s.r, s.h, 40); g.translate(0, s.h / 2, 0); }
      else if (s.type === 'sphere') { g = new T.SphereGeometry(s.r, 32, 20); if (s.scale) g.scale(...s.scale); }
      else if (s.type === 'turned') g = new T.LatheGeometry(s.profile.map((p) => new T.Vector2(p[0], p[1])), 48);
      else if (s.type === 'tube') g = new T.TubeGeometry(new T.CatmullRomCurve3(s.path.map((p) => new T.Vector3(...p)), !!s.closed, 'centripetal'), Math.min(160, s.path.length * 14), s.r, 14, !!s.closed);
      else { const outline = new T.Shape(s.points.map((p) => new T.Vector2(p[0], p[1]))); arr(s.holes).forEach((ring) => outline.holes.push(new T.Path(ring.map((p) => new T.Vector2(p[0], p[1]))))); g = new T.ExtrudeGeometry(outline, { depth: s.depth, bevelEnabled: !!s.bevel, bevelSize: s.bevel || 0, bevelThickness: s.bevel || 0, bevelSegments: 3, curveSegments: 1 }); }
      return g.index ? g.toNonIndexed() : g;
    }
    const applies = (solid) => !solid.when || solid.when.is.includes(chosen[solid.when.choice]) || solid.when.is.includes(splitRef(chosen[solid.when.choice]).id);
    /** Solids of a room as one pile: real sizes on every side, going on from one to the next. */
    function pileOf(list, fit) {
      const pile = new H.Pile(); pile.up = 'y'; const p = new T.Vector3(), n = new T.Vector3(), turn = new T.Quaternion(), ys = [];
      for (const solid of list.filter(applies)) {
        const g = solidGeometry(solid.shape), at = solid.at || [0, 0, 0], pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv, curved = ['turned', 'tube', 'sphere'].includes(solid.shape.type), count = solid.repeat?.count || [1, 1, 1], step = solid.repeat?.step || [0, 0, 0];
        g.computeBoundingBox(); const box = g.boundingBox, size = box.getSize(new T.Vector3()), scale = curved ? (solid.shape.type === 'tube' ? [solid.shape.path.reduce((sum, q, i, all) => (i ? sum + Math.hypot(q[0] - all[i - 1][0], q[1] - all[i - 1][1], q[2] - all[i - 1][2]) : 0), 0), solid.shape.r * 6.283] : [Math.max(size.x, size.z) * 3.14, Math.max(size.y, size.x / 2)]) : null;
        turn.setFromEuler(new T.Euler(...arr(solid.turn || [0, 0, 0]).map((degrees) => degrees * Math.PI / 180)));
        for (let i = 0; i < count[0]; i += 1) for (let j = 0; j < count[1]; j += 1) for (let k = 0; k < count[2]; k += 1) {
          const o = [at[0] + i * step[0], at[1] + j * step[1], at[2] + k * step[2]]; pile.mark({ part: solid.part });
          for (let v = 0; v < pos.count; v += 1) {
            p.fromBufferAttribute(pos, v); n.fromBufferAttribute(nor, v); const x = Math.abs(n.x), y = Math.abs(n.y), z = Math.abs(n.z);
            const own2 = scale ? [uv.getX(v) * scale[0], uv.getY(v) * scale[1]] : y >= x && y >= z ? [p.x + o[0], -(p.z + o[2])] : x >= z ? [(p.z + o[2]) * -Math.sign(n.x || 1), p.y + o[1]] : fit ? [(p.x - box.min.x) / size.x * fit[0], (p.y - box.min.y) / size.y * fit[1]] : [p.x + o[0], p.y + o[1]];
            p.applyQuaternion(turn); n.applyQuaternion(turn); pile.at.push(p.x + o[0], p.y + o[1], p.z + o[2]); pile.n.push(n.x, n.y, n.z); pile.uv.push(...own2); pile.rise.push(0, 0, 0); pile.thick.push(0); pile.face.push(-1); ys.push(p.y + o[1]);
          }
        }
        g.dispose();
      }
      const low = Math.min(...ys.slice(0, 1), ...thinned(ys)), high = Math.max(...ys.slice(0, 1), ...thinned(ys)), tall = high - low || 1; ys.forEach((y) => pile.lay.push((y - low) / tall, (y - low) / tall));
      return pile;
    }
    const thinned = (list, most = 4000) => { if (list.length <= most) return list; const step = Math.ceil(list.length / most), out = []; for (let i = 0; i < list.length; i += step) out.push(list[i]); return out; };

    // -------------------------------------------------------------- layers on it
    const stackOf = (layer) => { const on = obj(layer.on); return on.surface === 'trim' && /^ridge/.test(on.piece || '') ? 'roof' : on.surface === 'trim' ? 'trim' : on.surface; };
    function drop(mesh) { if (!mesh) return; world.remove(mesh); mesh.geometry.dispose(); }
    /** Builds a layer when it is first wanted: what is never looked at costs nothing. */
    function build(layer, hidden) {
      const ref = refOf(layer), spec = specOf(ref), was = layers.get(layer.id), key = JSON.stringify([spec, isHouse ? '' : solids.filter((solid) => solid.when).map(applies)]);
      if (was?.key === key) { if (was.ref !== ref) { const u = was.u, material = materialOf(ref, u); was.mesh.material.dispose(); was.mesh.material = material; if (was.lip) was.lip.material = material; was.ref = ref; redraw(); } return was; }
      const u = was?.u || freshLayer(), on = obj(layer.on), vented = layerList.some((other) => obj(other.on).piece === 'ridge_vent'); // caps go over the vent
      const pile = house ? H.layer(house, on, { ...spec, base: wallStack(), vented }, { layer: layer.id }) : parts ? parts.pile(on.parts, layer.id) : pileOf(solids.filter((solid) => arr(on.parts).includes(solid.part)), spec.fit);
      const mesh = meshOf(pile, was?.mesh.material || materialOf(ref, u, hidden), { layer: layer.id }), index = layerList.indexOf(layer);
      if (was) { if (was.ref !== ref) { mesh.material.dispose(); mesh.material = materialOf(ref, u); } mesh.visible = was.mesh.visible; mesh.position.copy(was.mesh.position); drop(was.mesh); }
      mesh.renderOrder = -index; if (mesh.material.transparent) mesh.renderOrder = 50;
      world.add(mesh);
      const made = { layer, mesh, u, key, ref, thick: spec.thick, lip: was?.lip || null, flat: stackOf(layer) === 'openings' };
      layers.set(layer.id, made); remember(`layer:${layer.id}`, mesh); if (!house) partTargets(mesh); shadows = true; redraw();
      return made;
    }
    /** How far each layer lies off the surface: on top of whatever of its own work is under it. */
    function lifts() {
      const at = {};
      layerList.forEach((layer) => { const stack = stackOf(layer), slot = `${stack}${layer.old ? ':old' : ''}`, made = layers.get(layer.id), cover = obj(layer.on).cover || 'all'; at[slot] = at[slot] || .02; const lift = at[slot]; if (made) made.lift = lift; at[slot] += Math.max(.045, made ? made.thick : specOf(refOf(layer)).thick) * (cover === 'all' ? 1 : .7); });
      return at;
    }
    const wallStack = () => (layerList.some((layer) => obj(layer.on).surface === 'walls') ? .05 + layerList.filter((layer) => obj(layer.on).surface === 'walls' && !layer.old).reduce((sum, layer) => sum + specOf(refOf(layer)).thick, 0) * .45 : 0);
    const remember = (key, mesh) => { const at = mesh.geometry.attributes.position, points = [], step = Math.max(1, Math.floor(at.count / 300)); for (let i = 0; i < at.count; i += step) points.push(new T.Vector3().fromBufferAttribute(at, i)); targets.set(key, points); };
    /** Where each part of a room is, so a tap can turn to it. */
    function partTargets(mesh) {
      const { marks } = mesh.userData, seen = new Map(), at = mesh.geometry.attributes.position;
      marks.forEach((mark, i) => { const end = marks[i + 1] ? marks[i + 1].from * 3 : at.count, part = mark.data?.part; if (!part) return; const list = seen.get(part) || []; const box = new T.Box3(); for (let v = mark.from * 3; v < end; v += 1) box.expandByPoint(new T.Vector3().fromBufferAttribute(at, v)); for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) list.push(new T.Vector3(x, y, z)); seen.set(part, list); });
      seen.forEach((list, part) => targets.set(`part:${part}`, list));
    }
    function addFixed(name, pile, hex, look, finish) {
      drop(fixed.get(name)); fixed.delete(name); if (!pile.count) return null;
      const made = plain(hex, look, finish), mesh = meshOf(pile, made.material, {}); if (/^roof/.test(name)) { made.u.uLift.value = .05; made.u.uThick.value = .03; } // clear of the boards along its edges
      world.add(mesh); fixed.set(name, mesh); return mesh;
    }
    function buildFixed() {
      if (house) {
        const laid = (surface, piece) => layerList.some((layer) => obj(layer.on).surface === surface && (!piece || (obj(layer.on).piece || 'all') === piece || obj(layer.on).piece === 'all' || (!obj(layer.on).piece && surface === 'openings')));
        const base = wallStack();
        addFixed('walls', H.fixed(house, 'walls'), layerList.some((layer) => obj(layer.on).surface === 'walls') ? '#c9b18c' : '#dfe3e8', layerList.some((layer) => obj(layer.on).surface === 'walls') ? null : { type: 'pattern', pattern: 'lap_siding', w: 2, h: 2 });
        if (!laid('trim', 'fascia')) addFixed('fascia', H.fixed(house, 'fascia'), '#f1f2f3');
        if (!laid('trim', 'soffit')) addFixed('soffit', H.fixed(house, 'soffit'), '#eceef0');
        addFixed('parapets', H.fixed(house, 'parapets'), '#dcdad5'); addFixed('coping', H.fixed(house, 'coping'), '#8d939b', null, { roughness: .45, metalness: .4 });
        addFixed('chimneys', H.fixed(house, 'chimneys'), '#a4715b', { type: 'pattern', pattern: 'brick', w: .667, h: .667 });
        addFixed('framing', H.fixed(house, 'framing'), '#d8b888', null);
        // A set about something else still shows a finished house.
        if (!layerList.some((layer) => obj(layer.on).surface === 'roof' && (obj(layer.on).cover || 'all') === 'all')) { addFixed('roof', H.fixed(house, 'roof'), '#5d6167', { type: 'pattern', pattern: 'shingles', w: 6, h: 5.6 }); addFixed('roof_flat', H.fixed(house, 'roof', { flat: true }), '#d5d7d8', { type: 'pattern', pattern: 'membrane', w: 10, h: 10 }); }
        const types = (piece) => { const list = layerList.filter((layer) => obj(layer.on).surface === 'openings' && [undefined, 'all', piece].includes(obj(layer.on).piece)); return { base, types: list.length || piece === 'panel' ? ['window', 'door', 'garage', 'skylight', 'vent', 'other'].filter((type) => !list.some((layer) => !layer.on.types || layer.on.types.includes(type))) : undefined }; };
        addFixed('opening_trim', H.fixed(house, 'trim', types('trim')), '#f6f6f4'); addFixed('opening_frame', H.fixed(house, 'frame', types('frame')), '#eceeef', null, { roughness: .5 }); addFixed('opening_glass', H.fixed(house, 'glass', laid('openings', 'glass') ? { base, types: types('glass').types } : { base }), '#5f7685', null, { roughness: .06, metalness: .35 });
        const leaves = types('panel'), only = (list) => ({ base, types: leaves.types.filter((type) => list.includes(type)) });
        addFixed('opening_door', H.fixed(house, 'panel', { ...only(['door', 'other']), fit: [3, 6.7] }), '#56616d', { type: 'pattern', pattern: 'panels', w: 3, h: 6.7, options: { columns: 2, rows: 3 } });
        addFixed('opening_garage', H.fixed(house, 'panel', { ...only(['garage']), fit: [16, 7] }), '#f0efeb', { type: 'pattern', pattern: 'panels', w: 16, h: 7, options: { columns: 8, rows: 4 } }); addFixed('opening_vent', H.fixed(house, 'panel', only(['vent'])), '#e6e7e8');
        if (!fixed.has('floor')) { const floor = new T.Mesh(new T.CircleGeometry(1, 48), new T.ShadowMaterial({ opacity: .2 })); floor.rotation.x = -Math.PI / 2; floor.position.y = house.ground; floor.scale.setScalar(600); floor.receiveShadow = true; floor.userData.floor = true; world.add(floor); fixed.set('floor', floor); }
      } else if (parts) {
        // What no layer lies on keeps the look the file gave it.
        [...fixed.keys()].forEach((key) => { drop(fixed.get(key)); fixed.delete(key); });
        parts.rest(new Set(layerList.flatMap((layer) => arr(obj(layer.on).parts)))).forEach((mesh, i) => { mesh.castShadow = mesh.receiveShadow = true; world.add(mesh); fixed.set(`file${i}`, mesh); if (mesh.userData.marks[0].data.part) partTargets(mesh); });
      }
      else {
        const covered = new Set(layerList.flatMap((layer) => arr(obj(layer.on).parts))), groups = new Map();
        solids.filter((solid) => !covered.has(solid.part)).forEach((solid) => { const key = `${solid.color || '#d9dde2'}|${solid.glow || 0}`; groups.set(key, [...(groups.get(key) || []), solid]); });
        [...fixed.keys()].forEach((key) => { drop(fixed.get(key)); fixed.delete(key); });
        groups.forEach((list, key) => { const [hex, glow] = key.split('|'), mesh = addFixed(key, pileOf(list), hex, null, { roughness: .7, glow: Number(glow) }); if (mesh) { if (Number(glow)) mesh.castShadow = false; partTargets(mesh); } });
      }
      shadows = true;
    }
    function measure() {
      bounds.makeEmpty(); const everything = [];
      world.children.forEach((mesh) => { if (!mesh.isMesh || mesh.userData.floor || !mesh.geometry.attributes.position?.count) return; mesh.geometry.computeBoundingBox(); bounds.union(mesh.geometry.boundingBox); });
      // Layers are built when they are first wanted; what they will lie on counts from the start.
      if (parts) bounds.union(parts.box());
      else if (!house) { const lain = new Set(layerList.flatMap((layer) => arr(obj(layer.on).parts))), { at } = pileOf(solids.filter((solid) => lain.has(solid.part))), p = new T.Vector3(); for (let i = 0; i < at.length; i += 3) bounds.expandByPoint(p.set(at[i], at[i + 1], at[i + 2])); }
      if (house) { house.roof.forEach((face) => { const points = face.rings[0].map(V); targets.set(`face:${face.id}`, points); everything.push(...points); }); house.walls.forEach((wall) => { const points = wall.rings[0].map(V); targets.set(`wall:${wall.id}`, points); everything.push(...points); }); targets.set('surface:roof', house.roof.flatMap((face) => face.rings[0].map(V))); const stack = H.chimney(house); if (stack) targets.set('part:chimney', stack.points.map(V)); }
      else { const { min, max } = bounds; for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) everything.push(new T.Vector3(x, y, z)); }
      targets.set('', everything.length ? everything : [new T.Vector3()]);
      const size = Math.max(1, bounds.getSize(new T.Vector3()).length() / 2), mid = bounds.getCenter(new T.Vector3());
      sun.target.position.copy(mid); front.target.position.copy(mid);
      Object.assign(sun.shadow.camera, { left: -size, right: size, top: size, bottom: -size, near: size * .1, far: size * 6 }); sun.shadow.camera.updateProjectionMatrix(); shadows = true;
    }

    // -------------------------------------------------------------- looking
    const eye = { x: new Glide(0), y: new Glide(0), z: new Glide(0), around: new Glide(.6), above: new Glide(.5), far: new Glide(60) };
    const base = { around: isHouse ? .62 : .3, above: isHouse ? .5 : .24 };
    const free = () => { const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight); return { x: clamp(1 - (inset.left + inset.right) / w, .35, 1), y: clamp(1 - (inset.top + inset.bottom) / h, .35, 1) }; };
    /** The nearest place, looking that way, from which all of it is in the free part of the picture. */
    function fit(points, around, above, room) {
      const f = new T.Vector3(Math.cos(above) * Math.sin(around), Math.sin(above), Math.cos(above) * Math.cos(around)), r = new T.Vector3(Math.cos(around), 0, -Math.sin(around)), u = new T.Vector3().crossVectors(f, r), open = free();
      const ty = Math.tan(camera.fov * Math.PI / 360) * open.y / room, tx = Math.tan(camera.fov * Math.PI / 360) * camera.aspect * open.x / room;
      let a = -Infinity, b = -Infinity, c = -Infinity, d = -Infinity, z = 0;
      for (const p of points) { const x = p.dot(r), y = p.dot(u), q = p.dot(f); a = Math.max(a, q + x / tx); b = Math.max(b, q - x / tx); c = Math.max(c, q + y / ty); d = Math.max(d, q - y / ty); z += q / points.length; }
      const at = new T.Vector3().addScaledVector(r, tx * (a - b) / 2).addScaledVector(u, ty * (c - d) / 2).addScaledVector(f, z);
      return { at, far: Math.max(.8, (a + b) / 2 - z, (c + d) / 2 - z) };
    }
    function lookAt(view, soon) {
      const entry = obj(view), key = ['face', 'wall', 'part', 'layer'].filter((name) => entry[name]).map((name) => `${name}:${entry[name]}`).find((name) => targets.get(name)?.length) || '', points = entry.at ? [V(entry.at)] : targets.get(key);
      let around = entry.around === undefined ? base.around : entry.around * Math.PI / 180, above = entry.above === undefined ? base.above : entry.above * Math.PI / 180;
      const stack = key === 'part:chimney' && house && H.chimney(house);
      const surface = house && (entry.face ? house.roof.find((face) => face.id === entry.face) : entry.wall ? house.walls.find((wall) => wall.id === entry.wall) : null);
      if (surface && entry.around === undefined) {
        const n = surface.n; if (Math.hypot(n[0], n[1]) > .05) around = Math.atan2(n[0], -n[1]) + (entry.wall ? .22 : 0); else around = eye.around.value;
        above = entry.wall ? .2 : clamp(Math.asin(clamp(n[2], 0, 1)) * .92, .35, 1.2);
      } else if (stack && entry.around === undefined) { around = Math.atan2(stack.n[0], -stack.n[1]) + .42; above = .5; }
      else if (key.startsWith('layer:') && entry.around === undefined) { around = eye.around.goal; above = house ? Math.max(eye.above.goal, .55) : eye.above.goal; }
      const place = entry.at ? { at: points[0], far: 16 / (entry.fill || 1) } : fit(points, around, above, (entry.fill && (key || !entry.part) ? 1 / entry.fill : 1) * (key ? 1.12 : 1.08));
      const whole = place.far < 2.4 ? 2.4 : place.far;
      // The short way round.
      around = eye.around.value + Math.atan2(Math.sin(around - eye.around.value), Math.cos(around - eye.around.value));
      const to = { x: place.at.x, y: place.at.y, z: place.at.z, around, above, far: whole };
      for (const name of Object.keys(to)) { eye[name].goal = to[name]; if (soon || reduced) eye[name].set(to[name]); }
      looked = entry; touched = false; redraw();
    }
    let looked = {}, touched = false;
    function aim(cam, w, h) {
      const c = Math.cos(eye.above.value), d = eye.far.value, s = eye;
      cam.position.set(s.x.value + d * c * Math.sin(s.around.value), s.y.value + d * Math.sin(s.above.value), s.z.value + d * c * Math.cos(s.around.value)); cam.lookAt(s.x.value, s.y.value, s.z.value);
      const size = bounds.isEmpty() ? 40 : bounds.getSize(new T.Vector3()).length();
      cam.aspect = w / h; cam.near = Math.max(.1, d / 60, (d - size * 1.2)); cam.far = d + size * 3 + 50; if (cam.near > d * .5) cam.near = d * .5; cam.updateProjectionMatrix();
      cam.projectionMatrix.elements[8] -= (inset.left - inset.right) / Math.max(1, host.clientWidth); cam.projectionMatrix.elements[9] += (inset.top - inset.bottom) / Math.max(1, host.clientHeight); cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    }
    function light() {
      const size = bounds.isEmpty() ? 20 : bounds.getSize(new T.Vector3()).length(), at = sun.target.position, way = isHouse ? obj(arr(obj(visual.scene).views)[0]).around ?? 35 : 30, turn = way * Math.PI / 180 + (isHouse ? .75 : .5);
      sun.position.set(at.x + Math.sin(turn) * size * .62, at.y + size * (isHouse ? .95 : .8), at.z + Math.cos(turn) * size * .62); front.position.copy(camera.position);
    }
    const lights = { world, sun, hemi: fill, front };
    function paint(quick) {
      const w = canvas.width, h = canvas.height; if (!w || !h) return;
      aim(camera, w, h); light(); if (shadows) { own.fresh(); shadows = false; }
      own.draw(scene, camera, w, h, paper, lights, quick ? 'quick' : '');
    }

    // -------------------------------------------------------------- moving
    const moving = new Map(), squeeze = new Glide(isHouse ? .4 : 1); // how much of its lift a finished roof shows; all of it once opened up
    const layMs = 850;
    function settle(time) {
      const at = lifts(); void at;
      layers.forEach((made, id) => {
        const move = moving.get(id), t = move ? (reduced ? 1 : clamp((time - move.start) / move.ms, 0, 1)) : 1, k = eased(t);
        if (move) {
          made.u.uLaid.value = move.show ? (t < 1 ? k : 1) : 1 - k; made.mesh.visible = made.mesh.visible || move.show; if (t >= 1) { moving.delete(id); made.mesh.visible = move.show; made.u.uLaid.value = 1; } shadows = true;
        }
        made.u.uLift.value = made.lift * squeeze.value + (move && !move.show ? k * .5 : 0); made.u.uThick.value = made.flat ? 0 : made.thick * squeeze.value; // both, or a thick layer comes through the one on it
        const index = layerList.indexOf(made.layer); made.mesh.position.y = pulled * index * (house ? 1.15 : .25);
      });
      const skin = house && !opened && !cut.open.value && pulled < .001 ? layerList.filter((layer) => visible.has(layer.id) && !moving.has(layer.id) && wraps(layer)).at(-1) : null, over = skin && !layers.get(skin.id)?.mesh.material.transparent ? layerList.indexOf(skin) : -1;
      layerList.forEach((layer, i) => { const made = layers.get(layer.id); if (made && wraps(layer) && visible.has(layer.id) && !moving.has(layer.id)) made.mesh.visible = i >= over; });
      const under = fixed.get('framing'); if (under) under.visible = !fixed.has('roof') && !fixed.has('roof_flat') && (!covers() || pulled > .02);
    }
    /** A layer over every wall. What lies under the last of them is drawn only once it can be seen, or its cut ends show as lines at the corners. */
    const wraps = (layer) => obj(layer.on).surface === 'walls' && (layer.on.cover || 'all') === 'all';
    /** Is there a layer over the whole roof, so nothing under it can be seen? */
    const covers = () => layerList.some((layer) => visible.has(layer.id) && obj(layer.on).surface === 'roof' && (layer.on.cover || 'all') === 'all' && !moving.has(layer.id));
    const cut = { open: new Glide(0) }, spreadTo = new Glide(0);
    function tick(time) {
      frame = 0; if (!running || gone) return;
      const dt = Math.min(.05, last ? (time - last) / 1000 : .016); last = time; let more = false;
      const size = eye.far.value;
      for (const [name, glide] of Object.entries(eye)) { const near = name === 'around' || name === 'above' ? .0004 : size * .0003; if (!glide.still(near)) { glide.step(dt, 5.2); more = true; } else if (glide.value !== glide.goal) { glide.set(glide.goal); dirty = true; } }
      for (const glide of [squeeze, spreadTo, cut.open]) if (!glide.still(.0008)) { glide.step(dt, reduced ? 80 : 5); more = true; shadows = true; } else if (glide.value !== glide.goal) { glide.set(glide.goal); dirty = shadows = true; }
      pulled = spreadTo.value;
      if (moving.size) more = true;
      if (more || dirty) { dirty = false; settle(time); if (opened || cut.open.value) carve(); paint(more); if (own.plain && more) dirty = true; }
      if (more || moving.size || dirty) { frame = requestAnimationFrame(tick); } else { last = 0; listeners.forEach((listener) => listener({ type: 'still' })); }
    }
    function redraw() { dirty = true; if (!frame && running && !gone) frame = requestAnimationFrame(tick); }

    /** Shows these layers and no others: what comes in is laid from its own end, what goes is taken off the same way. */
    function showLayers(ids, soon) {
      const next = new Set(ids); let order = 0;
      if (layers.size) reveal();
      const top = house && !opened && !pulled ? layerList.filter((layer) => next.has(layer.id) && obj(layer.on).surface === 'roof' && (layer.on.cover || 'all') === 'all').at(-1) : null, over = layerList.indexOf(top);
      layerList.forEach((layer, i) => { if (next.has(layer.id)) build(layer, i < over && obj(layer.on).surface === 'roof'); });
      lifts();
      layerList.forEach((layer) => {
        const made = layers.get(layer.id), show = next.has(layer.id); if (!made) return;
        const was = visible.has(layer.id);
        if (soon || reduced) { moving.delete(layer.id); made.mesh.visible = show; made.u.uLaid.value = 1; return; }
        if (show === was) { if (!moving.has(layer.id)) made.mesh.visible = show; return; }
        made.mesh.visible = true; if (show) made.u.uLaid.value = 0;
        moving.set(layer.id, { show, start: now() + (show ? order * 90 : 0), ms: layMs }); order += show ? 1 : 0;
      });
      visible = next; reopen(); shadows = true; redraw();
    }

    // -------------------------------------------------------------- one slope laid open, step by step
    /** The slope a cutaway opens: the one asked for, or the largest that faces whoever is looking. */
    function bestFace() { const a = eye.around.goal, way = [Math.sin(a), -Math.cos(a)]; let best = null; for (const face of house.roof) { const facing = face.n[2] < .999 ? face.n[0] * way[0] + face.n[1] * way[1] : .2, score = face.area * Math.max(.02, facing + .25); if (!best || score > best.score) best = { face, score }; } return best?.face || null; }
    function cutaway(ask, soon) {
      if (!house) return null; reveal();
      const list = opened?.walls || (ask && ask !== true && house.walls.some((wall) => wall.id === ask)), found = ask ? (ask === true ? (layerList.some((layer) => obj(layer.on).surface === 'roof') ? bestFace() : [...house.walls].sort((a, b) => b.area - a.area)[0]) : house.roof.find((face) => face.id === ask) || house.walls.find((wall) => wall.id === ask)) : null; void list;
      if (!found) { cut.open.goal = 0; squeeze.goal = pulled || spreadTo.goal ? 1 : .4; if (soon || reduced) { cut.open.set(0); squeeze.set(squeeze.goal); } redraw(); return null; }
      opened = { surface: found, walls: house.walls.includes(found) }; reopen(); cut.open.set(0); cut.open.goal = 1; squeeze.goal = 1; if (soon || reduced) { cut.open.set(1); squeeze.set(1); }
      redraw(); return found.id;
    }
    function reopen() {
      if (!opened) return;
      const surface = opened.surface, kind = opened.walls ? 'walls' : 'roof'; opened.index = (opened.walls ? house.walls : house.roof).indexOf(surface);
      // Only what lies on this slope takes a step; a strip that is not there would be an empty one.
      opened.list = layerList.filter((layer) => visible.has(layer.id) && obj(layer.on).surface === kind).filter((layer) => (layer.on.cover || 'all') === 'all' || layer.on.cover === 'joints' || surface.edges.some((edge) => arr(layer.on.edges).includes(edge.type)) || layer.on.surface === 'walls');
      opened.cuts = H.steps(surface, Math.max(1, opened.list.length));
    }
    function carve() {
      layers.forEach((made) => { made.u.uFace.value = -1; if (made.lip) made.lip.visible = false; });
      if (!cut.open.value) { if (!cut.open.goal && opened) { opened = null; dirty = true; } return; }
      if (!opened) return;
      const { surface, index, list, cuts } = opened, low = cuts[0][2];
      list.forEach((layer, i) => {
        const made = layers.get(layer.id); if (!made || !i) return;
        // The top layer opens first and furthest.
        const wait = (list.length - 1 - i) * .09, t = clamp((cut.open.value - wait) / Math.max(.1, 1 - (list.length - 1) * .09), 0, 1), [a, b, c] = cuts[i], at = low + (c - low) * t;
        const way = G.add(surface.across.map((v) => v * a), surface.up, b), w = G.dot(surface.o, way) + at, d = [way[0], way[2], -way[1]];
        made.u.uFace.value = index; made.u.uCut.value.set(d[0], d[1], d[2], w);
        if ((layer.on.cover || 'all') !== 'all') return;
        // The edge of the layer along the cut, as thick as it is.
        const pile = new H.Pile(), n = G.unit(way).map((v) => -v), { rings } = G.lifted(surface, 0); pile.mark({ layer: layer.id, face: surface.id }, -1);
        for (const [p, q] of G.crossing(rings, a, b, at)) { const corner = (x, thick, uv) => ({ p: G.place(surface, x), rise: G.rising(surface, x), thick, uv, lay: [0, 0] }), l = Math.hypot(q[0] - p[0], q[1] - p[1]); pile.quad(corner(p, 0, [0, 0]), corner(q, 0, [l, 0]), corner(q, 1, [l, .05]), corner(p, 1, [0, .05]), n); }
        drop(made.lip); made.lip = null; if (pile.count) { made.lip = meshOf(pile, made.mesh.material, { layer: layer.id }); made.lip.renderOrder = made.mesh.renderOrder; made.lip.castShadow = false; world.add(made.lip); }
      });
    }

    // -------------------------------------------------------------- hands
    const hands = new Map(), rays = new T.Raycaster(); let drag = null;
    const emit = (event) => listeners.forEach((listener) => listener(event));
    const seenAt = () => { const box = canvas.getBoundingClientRect(); return { box, k: (host.clientHeight || 1) / (box.height || 1) }; };
    function onDown(event) {
      if (event.button) return;
      hands.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (hands.size === 1) drag = { x: event.clientX, y: event.clientY, far: 0, time: now(), vx: 0, vy: 0 };
      else if (drag) { drag.far = 99; drag.pinch = pinch(); }
      canvas.setPointerCapture?.(event.pointerId); canvas.style.cursor = 'grabbing';
    }
    function pinch() { const [a, b] = [...hands.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
    /** Moves the picture with the hand, whatever the slide's scale is. */
    function shift(dx, dy, box) { const per = 2 * eye.far.value * Math.tan(camera.fov * Math.PI / 360) / box.height, a = eye.around.value, b = eye.above.value; const r = [Math.cos(a), 0, -Math.sin(a)], u = [-Math.sin(b) * Math.sin(a), Math.cos(b), -Math.sin(b) * Math.cos(a)]; ['x', 'y', 'z'].forEach((name, i) => eye[name].set(eye[name].value - (r[i] * dx - u[i] * dy) * per)); }
    const zoom = (k) => { const whole = bounds.getSize(new T.Vector3()).length(); eye.far.goal = clamp(eye.far.goal * k, Math.min(3, whole * .1), whole * 5); };
    function onMove(event) {
      const hand = hands.get(event.pointerId); if (!hand || !drag) return;
      const { box } = seenAt(), dx = event.clientX - hand.x, dy = event.clientY - hand.y; hand.x = event.clientX; hand.y = event.clientY;
      if (hands.size > 1) { const next = pinch(), was = drag.pinch || next; zoom(was.d / next.d); eye.far.set(eye.far.goal); shift(next.x - was.x, next.y - was.y, box); drag.pinch = next; touched = true; redraw(); return; }
      drag.far += Math.abs(dx) + Math.abs(dy); if (drag.far < 6) return;
      // The same turn for the same share of the picture, at any scale.
      const turn = 3.4 / Math.max(260, Math.min(box.width, 900)), t = now(), gap = Math.max(1, t - drag.time); drag.time = t; drag.vx = drag.vx * .5 + dx * turn / gap * .5; drag.vy = drag.vy * .5 + dy * turn / gap * .5;
      if (event.shiftKey) shift(dx, dy, box); else { eye.around.set(eye.around.value - dx * turn); eye.above.set(clamp(eye.above.value + dy * turn * .8, isHouse ? -.05 : -.1, 1.52)); }
      touched = true; redraw();
    }
    function onUp(event) {
      const start = drag; hands.delete(event.pointerId); if (hands.size) { if (drag) drag.pinch = null; return; } drag = null; canvas.style.cursor = 'grab';
      if (!start) return;
      if (start.far >= 6) { if (!reduced && !start.pinch && now() - start.time < 60) { eye.around.goal = eye.around.value - start.vx * 160; eye.above.goal = clamp(eye.above.value + start.vy * 130, 0, 1.5); } redraw(); emit({ type: 'moved' }); return; }
      if (event.type === 'pointercancel') return;
      const hit = hitAt(event.clientX, event.clientY); emit(hit ? { type: 'tap', ...hit } : { type: 'missed' });
    }
    function hitAt(x, y) {
      const { box } = seenAt(); aim(camera, canvas.width, canvas.height); camera.updateMatrixWorld();
      rays.setFromCamera(new T.Vector2((x - box.left) / box.width * 2 - 1, 1 - (y - box.top) / box.height * 2), camera);
      const found = rays.intersectObjects(world.children.filter((mesh) => mesh.visible && !mesh.userData.floor), false).filter((entry) => { const u = layers.get(entry.object.userData.layer)?.u, lay = entry.object.geometry.attributes.aLay; if (!u || u.uFace.value < 0 || !lay || Math.abs(lay.getW(entry.face.a) - u.uFace.value) > .5) return true; const p = entry.object.worldToLocal(entry.point.clone()), k = u.uCut.value; return p.x * k.x + p.y * k.y + p.z * k.z >= k.w; });
      if (!found.length) return null;
      // Layers lie closer than a hair: of those at one point, the last one laid is the one touched.
      const near = found.filter((entry) => entry.distance < found[0].distance + .12), top = near.reduce((a, b) => (layerList.findIndex((layer) => layer.id === b.object.userData.layer) > layerList.findIndex((layer) => layer.id === a.object.userData.layer) ? b : a)), data = top.object.userData;
      let mine = null; for (const mark of data.marks || []) { if (mark.from > top.faceIndex) break; mine = mark.data; }
      const p = top.point; return { ...(mine || {}), ...(data.layer ? { layer: data.layer } : {}), at: isHouse ? [p.x, -p.z, p.y] : [p.x, p.y, p.z] };
    }
    const onWheel = (event) => { if (!event.ctrlKey && !event.metaKey && document.activeElement !== canvas) return; event.preventDefault(); zoom(Math.exp(clamp(event.deltaY, -60, 60) * .006)); touched = true; redraw(); };
    canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove); canvas.addEventListener('pointerup', onUp); canvas.addEventListener('pointercancel', onUp); canvas.addEventListener('wheel', onWheel, { passive: false });

    function resize() {
      const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return;
      // The slide is scaled with a transform: draw at the size it is really seen, never more than it is worth.
      const seen = host.getBoundingClientRect().width / w || 1, ratio = clamp((root.devicePixelRatio || 1) * seen, .5, small() ? 2 : 2.5), most = small() ? 1.6e6 : 5e6, k = Math.min(1, Math.sqrt(most / (w * h * ratio * ratio)));
      const W = Math.round(w * ratio * k), HH = Math.round(h * ratio * k); if (W === canvas.width && HH === canvas.height) return;
      const was = camera.aspect; canvas.width = W; canvas.height = HH; camera.aspect = w / h;
      if (!touched && Math.abs(was - camera.aspect) > .001 && targets.size) lookAt(looked, true);
      dirty = true; if (running && targets.size && !frame) { settle(now()); if (opened) carve(); paint(); }
    }

    const view = {
      ready: Promise.resolve(), loaded: () => { reveal(); return loaded(); }, sample: (ref, w, h, feet) => sample(visual, ref, w, h, feet), canvas, again() { textures.forEach((entry) => { if (entry.map) entry.map.needsUpdate = true; if (entry.normal) entry.normal.needsUpdate = true; }); shadows = true; redraw(); },
      on: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
      look: lookAt, showLayers, cutaway,
      spread(on, soon) { reveal(); spreadTo.goal = on ? 1 : 0; squeeze.goal = on || opened ? 1 : .4; if (soon || reduced) { spreadTo.set(spreadTo.goal); squeeze.set(squeeze.goal); } redraw(); },
      /** Changes one choice; only the layers it decides are drawn again. */
      choose(choice, ref) {
        if (chosen[choice] === ref) return; chosen[choice] = ref;
        const swaps = solids.some((solid) => solid.when?.choice === choice); if (swaps) buildFixed();
        layerList.forEach((layer) => { if ((layer.choice === choice || swaps) && layers.has(layer.id)) build(layer); }); if (swaps) measure();
        lifts(); redraw();
      },
      chosen: () => ({ ...chosen }), layers: () => [...visible], resize, opened: () => (cut.open.goal ? opened?.surface.id || null : null),
      faces: () => (house ? house.roof.map((face) => ({ id: face.id, area: face.area, n: face.n })) : []),
      /** What the controls cover, so the picture sits in what is left. */
      inset(next) { if (['left', 'right', 'top', 'bottom'].every((side) => Math.abs((next[side] || 0) - inset[side]) < 1)) return; Object.assign(inset, { left: 0, right: 0, top: 0, bottom: 0 }, next); if (!touched) lookAt(looked, !frame && !last); else redraw(); },
      camera: () => ({ around: Math.round(eye.around.goal * 180 / Math.PI) % 360, above: Math.round(eye.above.goal * 180 / Math.PI), at: isHouse ? [eye.x.goal, -eye.z.goal, eye.y.goal] : [eye.x.goal, eye.y.goal, eye.z.goal], far: eye.far.goal }),
      hit: hitAt,
      pause() { running = false; if (frame) cancelAnimationFrame(frame); frame = 0; last = 0; moving.forEach((move, id) => { const made = layers.get(id); if (made) { made.mesh.visible = move.show; made.u.uLaid.value = 1; } }); moving.clear(); }, resume() { if (running) return; running = true; resize(); redraw(); },
      /** A still for a PDF, a list or a device without 3D. */
      picture(width, height, type) { const to = document.createElement('canvas'); to.width = width; to.height = height; const was = { ...inset }, state = Object.fromEntries(Object.entries(eye).map(([name, glide]) => [name, { ...glide }])), aspect = camera.aspect; Object.assign(inset, { left: 0, right: 0, top: 0, bottom: 0 }); camera.aspect = width / height; if (!touched) lookAt(looked, true); settle(now() + 1e6); if (opened) carve(); aim(camera, width, height); light(); own.fresh(); own.draw(scene, camera, width, height, to.getContext('2d'), lights, 'fine'); shadows = true; Object.assign(inset, was); camera.aspect = aspect; Object.entries(state).forEach(([name, glide]) => Object.assign(eye[name], glide)); redraw(); return to.toDataURL(type || 'image/webp', .9); },
      stats: () => ({ triangles: world.children.reduce((sum, mesh) => sum + (mesh.geometry?.attributes.position?.count || 0) / 3, 0), meshes: world.children.length, ...own.info() }),
      paint: () => { settle(now()); paint(); },
      destroy() { gone = true; running = false; clearTimeout(holding); held = []; if (frame) cancelAnimationFrame(frame); world.children.slice().forEach((mesh) => { mesh.geometry?.dispose(); mesh.material?.dispose?.(); }); sun.shadow.map?.dispose(); canvas.remove(); listeners.clear(); own.leave(view); }
    };
    own.users.add(view);
    const start = () => { buildFixed(); measure(); resize(); lookAt({}, true); };
    if (shape.type === 'file') view.ready = root.FMVisualFile.open(shape, { Pile: H.Pile, mirror: own.mirror }).then((file) => { if (gone) { file.close(); return; } parts = file; start(); });
    else start();
    return view;
  }
  root.FMVisualEngine = { create, live: () => (shared ? shared.users.size : 0) };
})(typeof globalThis !== 'undefined' ? globalThis : this);
