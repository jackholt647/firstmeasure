/**
 * FMVisualEngine: draws a visualization set (docs/architecture/presentation-visuals.md) in 3D.
 *
 * It knows surfaces, sizes and materials, never a trade or a product: a roof, a kitchen and a wall come out of the same
 * code from different data. Loaded by firstmate-visuals.js when a visualization first comes into view.
 *
 *   const view = FMVisualEngine.create(host, { visual, reduced });   // visual: the server's bundle, `house` when there is one
 *   view.command({ do, ... })   // see COMMANDS in firstmate-visuals.js
 *   view.on(event => ...)       // { type: 'tap', layer?, part?, face?, edge? } | { type: 'moved' }
 *   view.pause() / resume() / resize() / picture() / destroy()
 *
 * House coordinates are the report's: feet, z up. The scene's are three.js's: y up.
 */
(function (root) {
  'use strict';
  const T = root.THREE;
  const arr = (value) => (Array.isArray(value) ? value : []);
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const splitRef = (ref) => { const [id, color] = String(ref || '').split('#'); return { id, color: color || '' }; };

  // ---------------------------------------------------------------- vectors, in feet
  const sub = (a, b) => a.map((v, i) => v - b[i]), dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0), len = (a) => Math.hypot(...a);
  const unit = (a) => { const l = len(a) || 1; return a.map((v) => v / l); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const V = (p) => new T.Vector3(p[0], p[2], -p[1]);
  function normalOf(ring) {
    const n = [0, 0, 0];
    ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length]; n[0] += (p[1] - q[1]) * (p[2] + q[2]); n[1] += (p[2] - q[2]) * (p[0] + q[0]); n[2] += (p[0] - q[0]) * (p[1] + q[1]); });
    return unit(n);
  }
  /** A flat surface's own axes: `across` level, `up` the slope. Materials are measured along them, so they lie on the slope. */
  function plane(ring, upwards) {
    let n = normalOf(ring);
    if (upwards && n[2] < 0) n = n.map((v) => -v);
    const across = Math.hypot(n[0], n[1]) > 1e-6 ? unit([-n[1], n[0], 0]) : [1, 0, 0], up = unit(cross(n, across));
    const o = ring.reduce((a, b) => (b[2] < a[2] ? b : a));
    const flat = (p) => [dot(sub(p, o), across), dot(sub(p, o), up)];
    return { n, across, up, o, flat, uv: ring.map(flat), out: (u, v, lift) => o.map((c, i) => c + across[i] * u + up[i] * v + n[i] * (lift || 0)) };
  }
  /** Keeps what is on the inner side of a line. */
  function clip(poly, nx, ny, c) {
    const out = [];
    poly.forEach((p, i) => {
      const q = poly[(i + 1) % poly.length], a = p[0] * nx + p[1] * ny - c, b = q[0] * nx + q[1] * ny - c;
      if (a >= 0) out.push(p);
      if ((a >= 0) !== (b >= 0)) { const t = a / (a - b); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    });
    return out;
  }

  // ---------------------------------------------------------------- drawn patterns
  // Each draws one repeat in gray or in its own colors, to its real proportions. `tint`: it takes the chosen color.
  const random = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const speckle = (c, w, h, rnd, count, strength) => { for (let i = 0; i < count; i += 1) { c.fillStyle = `rgba(${rnd() > .5 ? '0,0,0' : '255,255,255'},${rnd() * strength})`; c.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 2, 1 + rnd() * 2); } };
  const PATTERNS = {
    plain: { tint: true, draw(c, w, h) { c.fillStyle = '#fff'; c.fillRect(0, 0, w, h); } },
    shingles: { tint: true, draw(c, w, h, o, rnd) {
      const rows = Number(o.courses) || 4, row = h / rows, tab = w / 6;
      for (let r = 0; r < rows; r += 1) for (let k = -1; k < 7; k += 1) {
        const x = k * tab + (r % 2 ? tab / 2 : 0) + (rnd() - .5) * tab * .3, g = 200 + rnd() * 48;
        c.fillStyle = `rgb(${g},${g},${g})`; c.fillRect(x, r * row, tab * 1.05, row);
        if (rnd() > .45) { c.fillStyle = 'rgba(0,0,0,.18)'; c.fillRect(x, r * row, tab * (.4 + rnd() * .5), row * .55); }
      }
      speckle(c, w, h, rnd, 26000, .22);
      for (let r = 0; r < rows; r += 1) { const g = c.createLinearGradient(0, (r + 1) * row - 10, 0, (r + 1) * row); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.55)'); c.fillStyle = g; c.fillRect(0, (r + 1) * row - 10, w, 10); }
    } },
    /** 4 x 8 ft sheets, two rows staggered: one repeat is 8 x 8 ft. Options: old, gap color. */
    sheets: { draw(c, w, h, o, rnd) {
      const base = o.old ? ['#8d7a62', '#7d6c57', '#94826b'] : ['#dcb583', '#d6ad79', '#e0bb8b'];
      [0, 1].forEach((row) => [-1, 0, 1].forEach((k) => {
        const x = k * w + (row ? w / 2 : 0), y = row * h / 2;
        c.save(); c.beginPath(); c.rect(x, y, w, h / 2); c.clip();
        c.fillStyle = base[(k + row + 3) % 3]; c.fillRect(x, y, w, h / 2);
        for (let i = 0; i < 150; i += 1) { c.strokeStyle = `rgba(${o.old ? '45,32,20' : '150,98,45'},${.04 + rnd() * .13})`; c.lineWidth = 1 + rnd() * 2; const yy = y + rnd() * h / 2; c.beginPath(); c.moveTo(x, yy); c.bezierCurveTo(x + w / 3, yy + rnd() * 26 - 13, x + w * .66, yy + rnd() * 26 - 13, x + w, yy); c.stroke(); }
        c.restore();
      }));
      if (o.old) for (let i = 0; i < 16; i += 1) { const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 120, g = c.createRadialGradient(x, y, 2, x, y, r); g.addColorStop(0, 'rgba(35,25,18,.55)'); g.addColorStop(1, 'rgba(35,25,18,0)'); c.fillStyle = g; c.fillRect(0, 0, w, h); }
      PATTERNS.joints.draw(c, w, h, { color: o.old ? '#2c2219' : '#7b5730', width: .06 });
    } },
    /** The joints of `sheets` alone, on nothing: tape. Options: color, width (feet). */
    joints: { clear: true, draw(c, w, h, o) {
      c.strokeStyle = String(o.color || '#20262e'); c.lineWidth = (Number(o.width) || .31) / 8 * w;
      [0, h / 2, h].forEach((y) => { c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke(); });
      [[0, 0], [w, 0], [w / 2, h / 2]].forEach(([x, y]) => { c.beginPath(); c.moveTo(x, y); c.lineTo(x, y + h / 2); c.stroke(); });
    } },
    /** A lapped, printed roll. Options: print, color, ink, laps (rolls in one repeat), logo is a picture's job. */
    roll: { draw(c, w, h, o, rnd) {
      c.fillStyle = String(o.color || '#aeb7c2'); c.fillRect(0, 0, w, h); speckle(c, w, h, rnd, 9000, .12);
      if (o.print) { c.fillStyle = String(o.ink || 'rgba(255,255,255,.9)'); c.font = `900 ${Math.round(w * .085)}px Arial, sans-serif`; c.fillText(String(o.print), w * .05, h * .24, w * .42); c.fillText(String(o.print), w * .55, h * .74, w * .42); }
      const laps = Number(o.laps) || 2;
      for (let i = 0; i < laps; i += 1) { const y = i * h / laps, g = c.createLinearGradient(0, y, 0, y + h * .025); g.addColorStop(0, 'rgba(0,0,0,.45)'); g.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = g; c.fillRect(0, y, w, h * .025); }
    } },
    lap_siding: { tint: true, draw(c, w, h, o) {
      const rows = Number(o.courses) || 4, row = h / rows;
      c.fillStyle = '#fff'; c.fillRect(0, 0, w, h);
      for (let r = 0; r < rows; r += 1) { const g = c.createLinearGradient(0, r * row, 0, (r + 1) * row); g.addColorStop(0, 'rgba(0,0,0,.38)'); g.addColorStop(.1, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.05)'); c.fillStyle = g; c.fillRect(0, r * row, w, row); }
    } },
    /** Tiles in rows, offset by half. Options: across, rows, grout, offset. */
    tiles: { tint: true, draw(c, w, h, o, rnd) {
      const across = Number(o.across) || 4, rows = Number(o.rows) || 8, tw = w / across, th = h / rows, gap = Math.max(2, w * .006);
      c.fillStyle = String(o.grout || '#b9bec4'); c.fillRect(0, 0, w, h);
      for (let r = 0; r < rows; r += 1) for (let k = -1; k <= across; k += 1) { const g = 240 + rnd() * 15; c.fillStyle = `rgb(${g},${g},${g})`; c.fillRect(k * tw + (r % 2 ? tw * (o.offset === undefined ? .5 : Number(o.offset)) : 0) + gap / 2, r * th + gap / 2, tw - gap, th - gap); }
    } },
    planks: { tint: true, draw(c, w, h, o, rnd) {
      const rows = Number(o.rows) || 8, row = h / rows;
      for (let r = 0; r < rows; r += 1) {
        const g = 215 + rnd() * 40; c.fillStyle = `rgb(${g},${g},${g})`; c.fillRect(0, r * row, w, row);
        for (let i = 0; i < 40; i += 1) { c.strokeStyle = `rgba(40,20,5,${rnd() * .14})`; const y = r * row + rnd() * row; c.beginPath(); c.moveTo(0, y); c.bezierCurveTo(w * .3, y + 8, w * .7, y - 8, w, y); c.stroke(); }
        c.fillStyle = 'rgba(20,10,0,.5)'; c.fillRect(0, r * row, w, 3); c.fillRect((r * 397) % w, r * row, 3, row);
      }
    } },
    stone: { draw(c, w, h, o, rnd) {
      c.fillStyle = String(o.color || '#f4f3f0'); c.fillRect(0, 0, w, h); speckle(c, w, h, rnd, o.veins === false ? 60000 : 6000, o.veins === false ? .4 : .05);
      if (o.veins !== false) for (let i = 0; i < 11; i += 1) { let x = rnd() * w, y = rnd() * h; c.strokeStyle = String(o.vein || 'rgba(110,112,120,.3)'); c.lineWidth = 1 + rnd() * 6; c.beginPath(); c.moveTo(x, y); for (let k = 0; k < 7; k += 1) { x += rnd() * 190 - 40; y += rnd() * 150 - 30; c.lineTo(x, y); } c.stroke(); }
    } },
    seams: { tint: true, draw(c, w, h, o) {
      const ribs = Number(o.ribs) || 2, step = w / ribs;
      c.fillStyle = '#fff'; c.fillRect(0, 0, w, h);
      for (let i = 0; i < ribs; i += 1) { const x = i * step; c.fillStyle = 'rgba(0,0,0,.45)'; c.fillRect(x, 0, step * .035, h); c.fillStyle = 'rgba(255,255,255,.9)'; c.fillRect(x + step * .035, 0, step * .03, h); c.fillStyle = 'rgba(0,0,0,.14)'; c.fillRect(x + step * .065, 0, step * .06, h); }
    } }
  };
  const maps = new Map();
  let anisotropy = 4;
  function finishMap(texture) { texture.wrapS = texture.wrapT = T.RepeatWrapping; texture.encoding = T.sRGBEncoding; texture.anisotropy = anisotropy; return texture; }
  /** One shared texture per look, whatever it is laid on. */
  function mapFor(look, redraw) {
    const key = JSON.stringify([look.type, look.image, look.pattern, look.options, look.w, look.h]);
    if (maps.has(key)) return maps.get(key);
    let texture = null;
    if (look.type === 'image' && look.image) texture = finishMap(new T.TextureLoader().load(look.image, redraw));
    else if (look.type === 'pattern') {
      const pattern = PATTERNS[look.pattern] || PATTERNS.plain, canvas = document.createElement('canvas'), ratio = clamp((look.h || 1) / (look.w || 1), .25, 4);
      canvas.width = ratio > 1 ? Math.round(1024 / ratio) : 1024; canvas.height = ratio > 1 ? 1024 : Math.round(1024 * ratio);
      pattern.draw(canvas.getContext('2d'), canvas.width, canvas.height, obj(look.options), random([...key].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) | 0, 7)));
      texture = finishMap(new T.CanvasTexture(canvas));
    }
    maps.set(key, texture);
    return texture;
  }

  const linear = (hex) => new T.Color(hex || '#ffffff').convertSRGBToLinear();

  function create(host, options) {
    const visual = obj(obj(options).visual), set = obj(visual.set), listeners = new Set();
    const shape = visual.house ? { type: 'house', house: visual.house } : obj(obj(visual.scene).shape);
    const renderer = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    renderer.outputEncoding = T.sRGBEncoding; renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFSoftShadowMap; renderer.shadowMap.autoUpdate = false;
    anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    host.appendChild(renderer.domElement);
    Object.assign(renderer.domElement.style, { display: 'block', width: '100%', height: '100%', touchAction: 'none' });
    const scene = new T.Scene(), camera = new T.PerspectiveCamera(32, 1, .5, 4000), sun = new T.DirectionalLight('#fff4e2', .62), world = new T.Group();
    scene.add(new T.HemisphereLight('#ffffff', '#aab2bd', .62), sun, sun.target, world);
    sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -.0006; sun.shadow.normalBias = .05;

    const chosen = {}, groups = new Map(); // layer id -> three.js group
    arr(set.choices).forEach((choice) => { chosen[choice.id] = choice.start || choice.options[0] || ''; });
    let visible = new Set(), spread = 0, running = true, frame = 0, dirty = true;
    const materials = new Map(), bounds = new T.Box3(), partBounds = new Map();

    /** The three.js material for `material#color`, made once. `scale` is feet per repeat, read when geometry is made. */
    function surface(ref) {
      if (materials.has(ref)) return materials.get(ref);
      const { id, color } = splitRef(ref), entry = obj(obj(visual.materials)[id]), option = arr(entry.colors).find((item) => item.id === color) || arr(entry.colors)[0];
      const look = obj(option?.look || entry.look), finish = obj(entry.finish), map = look.type && look.type !== 'color' ? mapFor(look, redraw) : null;
      const pattern = look.type === 'pattern' ? PATTERNS[look.pattern] : null, tinted = !map || look.tint || pattern?.tint;
      const material = new T.MeshStandardMaterial({ map, color: linear(tinted ? option?.hex || '#c9ced6' : '#ffffff'), roughness: finish.roughness ?? .85, metalness: finish.metalness ?? 0, side: T.DoubleSide, transparent: (finish.opacity ?? 1) < 1 || !!pattern?.clear, opacity: finish.opacity ?? 1, alphaTest: pattern?.clear ? .4 : 0 });
      if (finish.glow) { material.emissive = linear(option?.hex || '#ffffff'); material.emissiveIntensity = finish.glow; }
      const made = { material, w: look.w || 1, h: look.h || 1, thickness: (entry.thickness_in || 0) / 12 };
      materials.set(ref, made);
      return made;
    }
    const refOf = (layer) => (layer.choice ? chosen[layer.choice] : layer.material) || '';

    // -------------------------------------------------------------- building
    function flatMesh(group, axes, poly, holes, made, lift, data) {
      if (poly.length < 3) return;
      const ccw = (ring, wanted) => (T.ShapeUtils.isClockWise(ring) === wanted ? ring.slice().reverse() : ring);
      const outer = ccw(poly.map((p) => new T.Vector2(p[0], p[1])), true), inner = arr(holes).map((ring) => ccw(ring.map((p) => new T.Vector2(p[0], p[1])), false));
      const points = [outer, ...inner].flat(), geometry = new T.BufferGeometry().setFromPoints(points.map((p) => V(axes.out(p.x, p.y, lift))));
      geometry.setAttribute('uv', new T.Float32BufferAttribute(points.flatMap((p) => [p.x / made.w, p.y / made.h]), 2));
      geometry.setIndex(T.ShapeUtils.triangulateShape(outer, inner).flat()); geometry.computeVertexNormals();
      const mesh = new T.Mesh(geometry, made.material);
      mesh.castShadow = mesh.receiveShadow = true; mesh.userData = data;
      group.add(mesh);
    }
    const house = shape.type === 'house' ? prepareHouse(obj(shape.house)) : null;
    function prepareHouse(model) {
      const faces = arr(model.faces).map((face) => Object.assign({ id: face.id, holes: arr(face.holes) }, { axes: plane(face.ring, true), ring: face.ring, edges: arr(model.edges).filter((edge) => edge.face === face.id) }));
      const all = faces.flatMap((face) => face.ring), ground = model.ground ?? Math.min(...all.map((p) => p[2])) - 9.5;
      return { faces, ground, walls: arr(model.walls).length ? model.walls : plainWalls(faces, ground), openings: arr(model.openings) };
    }
    /** Walls down from every outside edge, a foot in, when only the roof was measured. */
    function plainWalls(faces, ground) {
      const sides = new Map(), key = (a, b) => [a, b].map((p) => p.map((v) => v.toFixed(2)).join()).sort().join('|');
      faces.forEach((face) => face.ring.forEach((a, i) => { const b = face.ring[(i + 1) % face.ring.length], id = key(a, b); sides.set(id, [...(sides.get(id) || []), { a, b, face }]); }));
      return [...sides.values()].filter((list) => list.length === 1).map(([{ a, b, face }], index) => {
        const along = unit([b[0] - a[0], b[1] - a[1], 0]), middle = face.ring.reduce((sum, p) => [sum[0] + p[0] / face.ring.length, sum[1] + p[1] / face.ring.length], [0, 0]);
        let inward = [-along[1], along[0], 0];
        if (dot(inward, [middle[0] - a[0], middle[1] - a[1], 0]) < 0) inward = inward.map((v) => -v);
        const n = face.axes.n, rise = -(n[0] * inward[0] + n[1] * inward[1]) / (n[2] || 1);
        const top = [a, b].map((p) => [p[0] + inward[0], p[1] + inward[1], p[2] + rise - .1]);
        return { id: `side_${index}`, ring: [top[0], top[1], [top[1][0], top[1][1], ground], [top[0][0], top[0][1], ground]] };
      });
    }
    /** What a roof layer covers on one face: all of it, or a strip in from the edges of the types asked for. */
    function roofPieces(face, on) {
      if (!on.edges || on.cover === 'all' || on.cover === 'joints') return [face.axes.uv];
      const width = (on.width_in || 36) / 12, uv = face.axes.uv, middle = uv.reduce((sum, p) => [sum[0] + p[0] / uv.length, sum[1] + p[1] / uv.length], [0, 0]);
      return face.edges.filter((edge) => on.edges.includes(edge.type)).map((edge) => {
        const a = face.axes.flat(edge.a), b = face.axes.flat(edge.b), d = unit([b[0] - a[0], b[1] - a[1]]);
        let n = [-d[1], d[0]];
        if ((middle[0] - a[0]) * n[0] + (middle[1] - a[1]) * n[1] < 0) n = n.map((v) => -v);
        const at = a[0] * n[0] + a[1] * n[1], s = [a[0] * d[0] + a[1] * d[1], b[0] * d[0] + b[1] * d[1]];
        return clip(clip(clip(clip(uv, n[0], n[1], at - .01), -n[0], -n[1], -(at + width)), d[0], d[1], Math.min(...s) - .01), -d[0], -d[1], -Math.max(...s) - .01);
      });
    }
    function buildHouseLayer(group, layer, lift) {
      const on = obj(layer.on), made = surface(refOf(layer)), data = { layer: layer.id };
      if (on.surface === 'roof') house.faces.forEach((face) => roofPieces(face, on).forEach((piece, i) => flatMesh(group, face.axes, piece, on.cover === 'all' ? face.holes.map((ring) => ring.map(face.axes.flat)) : [], made, lift + i * .006, { ...data, face: face.id })));
      if (on.surface === 'walls') house.walls.forEach((wall) => { const axes = plane(wall.ring, false); flatMesh(group, axes, axes.uv, arr(wall.holes).map((ring) => ring.map(axes.flat)), made, lift, { ...data, wall: wall.id }); });
      if (on.surface === 'openings') house.openings.filter((opening) => !on.types || on.types.includes(opening.type)).forEach((opening) => { const axes = plane(opening.ring, false); flatMesh(group, axes, axes.uv, [], made, lift + .05, { ...data, opening: opening.id }); });
    }
    const solids = shape.type === 'solids' ? arr(shape.solids) : [];
    function solidGeometry(entry) {
      const s = obj(entry);
      if (s.type === 'box') { const g = new T.BoxGeometry(...s.size); g.translate(s.size[0] / 2, s.size[1] / 2, s.size[2] / 2); return g; }
      if (s.type === 'cylinder') { const g = new T.CylinderGeometry(s.r_top ?? s.r, s.r, s.h, 40); g.translate(0, s.h / 2, 0); return g; }
      if (s.type === 'sphere') { const g = new T.SphereGeometry(s.r, 32, 20); if (s.scale) g.scale(...s.scale); return g; }
      if (s.type === 'turned') return new T.LatheGeometry(s.profile.map((p) => new T.Vector2(p[0], p[1])), 48);
      if (s.type === 'tube') return new T.TubeGeometry(new T.CatmullRomCurve3(s.path.map((p) => new T.Vector3(...p)), !!s.closed), 64, s.r, 14, !!s.closed);
      const outline = new T.Shape(s.points.map((p) => new T.Vector2(p[0], p[1])));
      arr(s.holes).forEach((ring) => outline.holes.push(new T.Path(ring.map((p) => new T.Vector2(p[0], p[1])))));
      return new T.ExtrudeGeometry(outline, { depth: s.depth, bevelEnabled: !!s.bevel, bevelSize: s.bevel || 0, bevelThickness: s.bevel || 0, bevelSegments: 3 });
    }
    /** Real sizes on every side of a solid: each corner takes its two coordinates along the side it is on. */
    function measureUv(geometry, made) {
      const flat = geometry.index ? geometry.toNonIndexed() : geometry, p = flat.attributes.position, n = flat.attributes.normal, uv = [];
      for (let i = 0; i < p.count; i += 1) {
        const x = Math.abs(n.getX(i)), y = Math.abs(n.getY(i)), z = Math.abs(n.getZ(i));
        uv.push(...(y >= x && y >= z ? [p.getX(i) / made.w, p.getZ(i) / made.h] : x >= z ? [p.getZ(i) / made.w, p.getY(i) / made.h] : [p.getX(i) / made.w, p.getY(i) / made.h]));
      }
      flat.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
      return flat;
    }
    function addSolid(group, solid, made, data) {
      if (solid.when && !solid.when.is.includes(chosen[solid.when.choice]) && !solid.when.is.includes(splitRef(chosen[solid.when.choice]).id)) return;
      const curved = ['turned', 'tube', 'sphere'].includes(solid.shape.type), geometry = curved ? solidGeometry(solid.shape) : measureUv(solidGeometry(solid.shape), made);
      const count = solid.repeat?.count || [1, 1, 1], step = solid.repeat?.step || [0, 0, 0];
      for (let i = 0; i < count[0]; i += 1) for (let j = 0; j < count[1]; j += 1) for (let k = 0; k < count[2]; k += 1) {
        const mesh = new T.Mesh(geometry, made.material);
        mesh.position.set(solid.at[0] + i * step[0], solid.at[1] + j * step[1], solid.at[2] + k * step[2]);
        if (solid.turn) mesh.rotation.set(...solid.turn.map((degrees) => degrees * Math.PI / 180));
        mesh.castShadow = mesh.receiveShadow = true; mesh.userData = { ...data, part: solid.part };
        group.add(mesh);
      }
    }
    const covered = new Set(arr(set.layers).flatMap((layer) => (obj(layer.on).surface === 'parts' ? layer.on.parts : [])));
    const drop = (group) => { group.traverse((item) => item.geometry?.dispose()); group.clear(); };
    function buildLayer(layer, index) {
      let group = groups.get(layer.id);
      if (group) drop(group); else { group = new T.Group(); group.userData = { layer: layer.id }; groups.set(layer.id, group); world.add(group); }
      if (house) buildHouseLayer(group, layer, .03 + index * .05);
      else { const made = surface(refOf(layer)), parts = new Set(obj(layer.on).parts); solids.filter((solid) => parts.has(solid.part)).forEach((solid) => addSolid(group, solid, made, { layer: layer.id })); }
      dirty = true; renderer.shadowMap.needsUpdate = true;
    }
    function buildFixed() {
      const group = new T.Group(); world.add(group); groups.set('', group);
      if (house) {
        const wall = { material: new T.MeshStandardMaterial({ color: linear('#e4e7eb'), map: mapFor({ type: 'pattern', pattern: 'lap_siding', w: 2, h: 2 }), roughness: .9, side: T.DoubleSide }), w: 2, h: 2 }, trim = { material: new T.MeshStandardMaterial({ color: linear('#eef0f2'), side: T.DoubleSide }), w: 1, h: 1 };
        if (!arr(set.layers).some((layer) => obj(layer.on).surface === 'walls')) house.walls.forEach((entry) => { const axes = plane(entry.ring, false); flatMesh(group, axes, axes.uv, arr(entry.holes).map((ring) => ring.map(axes.flat)), wall, 0, { wall: entry.id }); });
        house.faces.forEach((face) => face.edges.filter((edge) => edge.type === 'eave' || edge.type === 'rake').forEach((edge) => { const ring = [edge.a, edge.b, [edge.b[0], edge.b[1], edge.b[2] - .6], [edge.a[0], edge.a[1], edge.a[2] - .6]], axes = plane(ring, false); flatMesh(group, axes, axes.uv, [], trim, 0, {}); }));
        const floor = new T.Mesh(new T.PlaneGeometry(900, 900), new T.ShadowMaterial({ opacity: .16 }));
        floor.rotation.x = -Math.PI / 2; floor.position.y = house.ground; floor.receiveShadow = true; floor.userData.floor = true; group.add(floor);
      } else solids.filter((solid) => !covered.has(solid.part)).forEach((solid) => {
        const made = { material: new T.MeshStandardMaterial({ color: linear(solid.color || '#d9dde2'), roughness: .7 }), w: 1, h: 1 };
        if (solid.glow) { made.material.emissive = linear(solid.color || '#ffffff'); made.material.emissiveIntensity = solid.glow; }
        addSolid(group, solid, made, {});
      });
    }

    // -------------------------------------------------------------- looking
    const aim = { at: new T.Vector3(), around: .6, above: .5, far: 60 }, goal = { at: new T.Vector3(), around: .6, above: .5, far: 60 };
    function measure() {
      bounds.makeEmpty(); partBounds.clear();
      world.traverse((mesh) => {
        if (!mesh.isMesh || mesh.userData.floor) return;
        const box = new T.Box3().setFromObject(mesh);
        bounds.union(box);
        ['layer', 'part', 'face'].forEach((name) => { const id = mesh.userData[name]; if (id) { const key = `${name}:${id}`; partBounds.set(key, (partBounds.get(key) || new T.Box3()).union(box)); } });
      });
      const size = bounds.getSize(new T.Vector3()).length() / 2, mid = bounds.getCenter(new T.Vector3()), reach = size * 1.1;
      sun.target.position.copy(mid);
      Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: size * 6 }); sun.shadow.camera.updateProjectionMatrix();
    }
    const farFor = (box, fill) => { const radius = Math.max(.6, box.getSize(new T.Vector3()).length() / 2), half = camera.fov * Math.PI / 360, narrow = Math.min(half, Math.atan(Math.tan(half) * camera.aspect)); return radius / Math.sin(narrow) / (fill || 1) * .92; };
    const home = () => ({ around: house ? .62 : .32, above: house ? .5 : .24 });
    function lookAt(view, soon) {
      const entry = obj(view), key = entry.layer ? `layer:${entry.layer}` : entry.part ? `part:${entry.part}` : entry.face ? `face:${entry.face}` : '', box = partBounds.get(key) || bounds, base = home();
      goal.at.copy(entry.at ? (house ? V(entry.at) : new T.Vector3(...entry.at)) : box.getCenter(new T.Vector3()));
      goal.above = entry.above === undefined ? base.above : entry.above * Math.PI / 180;
      goal.around = entry.around === undefined ? base.around : entry.around * Math.PI / 180;
      if (entry.face && house && entry.around === undefined) { const n = house.faces.find((face) => face.id === entry.face)?.axes.n; if (n && Math.hypot(n[0], n[1]) > .05) goal.around = Math.atan2(n[0], -n[1]); goal.above = clamp(Math.asin(n ? n[2] : .5), .3, 1.1); }
      goal.far = farFor(box, entry.fill || (key ? .8 : 1));
      // The short way round.
      goal.around = aim.around + Math.atan2(Math.sin(goal.around - aim.around), Math.cos(goal.around - aim.around));
      if (soon || obj(options).reduced) { aim.at.copy(goal.at); aim.around = goal.around; aim.above = goal.above; aim.far = goal.far; }
      dirty = true;
    }
    function draw() {
      const c = Math.cos(aim.above), d = aim.far;
      camera.position.set(aim.at.x + d * c * Math.sin(aim.around), aim.at.y + d * Math.sin(aim.above), aim.at.z + d * c * Math.cos(aim.around));
      camera.lookAt(aim.at);
      const size = bounds.getSize(new T.Vector3()).length() || 40;
      camera.near = Math.max(.2, d / 200); camera.far = d + size * 4; camera.updateProjectionMatrix();
      sun.position.set(sun.target.position.x + size * .55, sun.target.position.y + size * .95, sun.target.position.z + size * .6);
      renderer.render(scene, camera);
    }
    const moving = new Map(); // layer id -> { from, to, start }
    function tick(now) {
      frame = 0;
      if (!running) return;
      let more = false;
      const near = (a, b, e) => Math.abs(a - b) < e;
      if (!near(aim.around, goal.around, .0005) || !near(aim.above, goal.above, .0005) || !near(aim.far, goal.far, .01) || aim.at.distanceTo(goal.at) > .005) {
        const k = .11; aim.around += (goal.around - aim.around) * k; aim.above += (goal.above - aim.above) * k; aim.far += (goal.far - aim.far) * k; aim.at.lerp(goal.at, k); more = dirty = true;
      }
      moving.forEach((move, id) => {
        const group = groups.get(id), t = obj(options).reduced ? 1 : clamp((now - move.start) / 520, 0, 1), ease = 1 - (1 - t) ** 3;
        group.position.y = move.from + (move.to - move.from) * ease; group.visible = move.show || t < 1;
        if (t >= 1) moving.delete(id); more = dirty = true; renderer.shadowMap.needsUpdate = true;
      });
      if (dirty) { dirty = false; draw(); }
      if (more) redraw();
    }
    function redraw() { dirty = true; if (!frame && running) frame = requestAnimationFrame(tick); }
    /** Shows these layers and no others: what comes in settles from above, what goes lifts away. */
    function showLayers(ids, soon) {
      const next = new Set(ids), size = bounds.getSize(new T.Vector3()).length() || 40;
      arr(set.layers).forEach((layer, index) => {
        const group = groups.get(layer.id), show = next.has(layer.id), rest = spread ? index * spread * size * .02 : 0;
        if (soon) { group.visible = show; group.position.y = rest; return; }
        if (show === visible.has(layer.id) && group.position.y === rest) return;
        if (show && !visible.has(layer.id)) group.position.y = size * .09;
        group.visible = true;
        moving.set(layer.id, { from: group.position.y, to: show ? rest : size * .09, show, start: performance.now() });
      });
      visible = next; renderer.shadowMap.needsUpdate = true; redraw();
    }

    // -------------------------------------------------------------- hands
    let drag = null;
    const canvas = renderer.domElement, rays = new T.Raycaster();
    const onDown = (event) => { drag = { x: event.clientX, y: event.clientY, far: 0, id: event.pointerId }; canvas.setPointerCapture?.(event.pointerId); };
    const onMove = (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y; drag.x = event.clientX; drag.y = event.clientY; drag.far += Math.abs(dx) + Math.abs(dy);
      if (drag.far < 5) return;
      goal.around = aim.around -= dx * .008; goal.above = aim.above = clamp(aim.above + dy * .006, .02, 1.5); redraw();
    };
    const onUp = (event) => {
      const start = drag; drag = null;
      if (!start || start.far >= 5) { if (start) emit({ type: 'moved' }); return; }
      const box = canvas.getBoundingClientRect();
      rays.setFromCamera(new T.Vector2((event.clientX - box.left) / box.width * 2 - 1, 1 - (event.clientY - box.top) / box.height * 2), camera);
      const found = rays.intersectObjects(world.children.filter((group) => group.visible), true).find((entry) => !entry.object.userData.floor);
      if (found) emit({ type: 'tap', ...found.object.userData });
    };
    const onWheel = (event) => { if (!event.ctrlKey && document.activeElement !== canvas) return; event.preventDefault(); goal.far = clamp(goal.far * (1 + Math.sign(event.deltaY) * .12), 3, 3000); redraw(); };
    canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove); canvas.addEventListener('pointerup', onUp); canvas.addEventListener('pointercancel', () => { drag = null; }); canvas.addEventListener('wheel', onWheel, { passive: false });
    const emit = (event) => listeners.forEach((listener) => listener(event));

    function resize() {
      const w = host.clientWidth, h = host.clientHeight;
      if (!w || !h) return;
      // The slide is scaled with a transform: draw at the size it is really seen.
      const seen = host.getBoundingClientRect().width / w || 1;
      renderer.setPixelRatio(clamp((root.devicePixelRatio || 1) * seen, .5, 3)); renderer.setSize(w, h, false);
      camera.aspect = w / h; camera.updateProjectionMatrix(); redraw();
    }

    buildFixed();
    arr(set.layers).forEach(buildLayer);
    measure(); resize();
    return {
      on: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
      look: lookAt, showLayers,
      spread(on) { spread = on ? 1 : 0; showLayers([...visible]); },
      /** Changes one choice; only the layers it decides are built again. */
      choose(choice, ref) {
        chosen[choice] = ref;
        arr(set.layers).forEach((layer, index) => { if (layer.choice === choice) buildLayer(layer, index); });
        if (solids.some((solid) => solid.when?.choice === choice)) { drop(groups.get('')); world.remove(groups.get('')); buildFixed(); arr(set.layers).forEach((layer, index) => { if (obj(layer.on).surface === 'parts') buildLayer(layer, index); }); }
        redraw();
      },
      chosen: () => ({ ...chosen }), layers: () => [...visible], resize,
      pause() { running = false; if (frame) cancelAnimationFrame(frame); frame = 0; }, resume() { running = true; redraw(); },
      /** A still for a PDF, a list or a slow device. */
      picture(width, height) { const before = [host.clientWidth, host.clientHeight]; renderer.setPixelRatio(1); renderer.setSize(width, height, false); camera.aspect = width / height; lookAt({}, true); draw(); const url = canvas.toDataURL('image/webp', .9); if (before[0]) resize(); return url; },
      destroy() { running = false; if (frame) cancelAnimationFrame(frame); groups.forEach(drop); materials.forEach(({ material }) => material.dispose()); renderer.dispose(); renderer.forceContextLoss?.(); canvas.remove(); listeners.clear(); }
    };
  }
  root.FMVisualEngine = { create, PATTERNS, plane, clip };
})(typeof globalThis !== 'undefined' ? globalThis : this);
