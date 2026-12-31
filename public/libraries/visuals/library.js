/**
 * FMVisualLibrary: the visualization library in the browser (docs/architecture/presentation-visuals.md).
 *
 * One client for the picker, the settings, the set builder and Templates: what there is, one set ready to draw, saving
 * the company's own, and pictures of both. A set's picture is drawn once and kept on the device until something in it
 * changes (its `stamp`), so a list of hundreds never holds a live 3D view.
 *
 *   const library = FMVisualLibrary.of(orgId);
 *   await library.rows(['visual_set'])            // { items, trades, names, words }
 *   await library.still(row, { w, h })            // an address of its picture
 *   await library.save('visual_set', data, id, revision)
 */
(function (root) {
  'use strict';
  const arr = (value) => (Array.isArray(value) ? value : []);
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const plain = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const splitRef = (ref) => { const [id, color] = String(ref || '').split('#'); return { id, color: color || '' }; };
  const enc = encodeURIComponent;

  // ---------------------------------------------------------------- pictures kept on the device
  const KEPT = 400;
  let store = null;
  const database = () => (store ||= new Promise((resolve) => {
    if (!root.indexedDB) return resolve(null);
    const asked = root.indexedDB.open('fm-visual-pictures', 1);
    asked.onupgradeneeded = () => asked.result.createObjectStore('pictures', { keyPath: 'key' }).createIndex('at', 'at');
    asked.onsuccess = () => resolve(asked.result); asked.onerror = () => resolve(null); asked.onblocked = () => resolve(null);
  }));
  const kept = async (key) => { const db = await database(); return db ? new Promise((resolve) => { const asked = db.transaction('pictures').objectStore('pictures').get(key); asked.onsuccess = () => resolve(asked.result?.url || ''); asked.onerror = () => resolve(''); }) : ''; };
  async function keep(key, url) {
    const db = await database();
    if (!db) return;
    const pictures = db.transaction('pictures', 'readwrite').objectStore('pictures');
    pictures.put({ key, url, at: Date.now() });
    const count = pictures.count();
    count.onsuccess = () => { let extra = count.result - KEPT; if (extra > 0) pictures.index('at').openCursor().onsuccess = (event) => { const at = event.target.result; if (at && extra-- > 0) { at.delete(); at.continue(); } }; };
  }
  /** One picture is drawn at a time, the last asked for first: what a person scrolled to, not what they passed. */
  const waiting = [];
  let drawing = false, touched = -Infinity, held = 0;
  // A picture takes a slow phone a moment: none is begun while somebody is tapping, typing or scrolling.
  ['pointerdown', 'pointerup', 'keydown', 'wheel', 'touchmove'].forEach((name) => root.addEventListener(name, () => { touched = performance.now(); }, { capture: true, passive: true }));
  function queue(work) {
    return new Promise((resolve, reject) => { waiting.push({ work, resolve, reject }); next(); });
  }
  async function next() {
    if (drawing || held || !waiting.length) return;
    const quiet = 500 - (performance.now() - touched);
    if (quiet > 0) { held = setTimeout(() => { held = 0; next(); }, quiet); return; }
    drawing = true;
    const job = waiting.pop();
    try { job.resolve(await job.work()); } catch (error) { job.reject(error); }
    drawing = false;
    root.requestIdleCallback ? root.requestIdleCallback(next, { timeout: 200 }) : setTimeout(next, 16);
  }
  /** The patterns are drawn flat by the engine's own painter, which needs nothing else of it. */
  const here_ = document.currentScript?.src || '';
  let painter = null;
  const patterns = () => (root.FMVisualPatterns ? Promise.resolve(root.FMVisualPatterns) : painter ||= new Promise((resolve, reject) => {
    const src = new URL('visual-patterns.js', here_ || root.location.href).href, there = [...document.scripts].find((node) => node.src === src), tag = there || document.createElement('script');
    tag.addEventListener('load', () => resolve(root.FMVisualPatterns)); tag.addEventListener('error', () => { painter = null; reject(new Error('')); });
    if (!there) { tag.src = src; document.head.appendChild(tag); }
  }));
  const linear = (value) => (value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4), shown = (value) => Math.round(255 * Math.min(1, value <= .0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - .055));
  /** A flat piece of a drawn material, `feet` wide, in one of its colors. */
  async function pieceOf(look, color, feet) {
    const P = await patterns(), made = P.render(look, arr(color?.blend), 256), c = document.createElement('canvas').getContext('2d'), size = 160, wide = Math.max(feet || Math.min(4, Math.max(2, made.w)), made.fit ? made.w : 0), W = made.w * size / wide, H = made.h * size / wide;
    c.canvas.width = c.canvas.height = size;
    for (let y = size; y > -H; y -= H) for (let x = 0; x < size; x += W) c.drawImage(made.color, x, y - H, W + .5, H + .5);
    if (made.tint && /^#[0-9a-f]{6}$/i.test(color?.hex || '')) {
      // The drawing is gray where it takes a color: made as light on average as the color asked for.
      const base = [1, 3, 5].map((at) => linear(parseInt(color.hex.slice(at, at + 2), 16) / 255)), light = Math.max(.15, Math.min(1, .2126 * made.mean[0] + .7152 * made.mean[1] + .0722 * made.mean[2])), more = Math.min(1 / light, 1 / Math.max(...base, .01));
      c.globalCompositeOperation = 'multiply'; c.fillStyle = `rgb(${base.map((value) => shown(value * more)).join()})`; c.fillRect(0, 0, size, size);
    }
    return c.canvas.toDataURL('image/webp', .8);
  }
  /** Drawn off the page by the widget itself, when there is no quicker way (FMVisuals.still). */
  async function drawn(visual, config, w, h) {
    if (root.FMVisuals?.still) return root.FMVisuals.still(visual, config, w, h);
    const box = document.createElement('div');
    Object.assign(box.style, { position: 'fixed', left: '0', top: '0', width: `${w}px`, height: `${h}px`, opacity: '0', pointerEvents: 'none', zIndex: '-1', overflow: 'hidden' });
    document.body.appendChild(box);
    let live = null;
    try {
      live = root.FMVisuals.mount(box, { visual, config: { ...obj(config), show: { choices: false, layers: false, views: false } }, reduced: true });
      await live.open();
      await new Promise((resolve) => setTimeout(resolve, 260));
      return live.picture(w, h);
    } finally { live?.destroy(); box.remove(); }
  }


  // ------------------------------------------------------------------ a picture that changes
  /** What a camera looks from, in the words of a view: { at, around, above, fill }. */
  function cameraOf(live) {
    const seen = live?.camera?.() || live?.view?.()?.camera?.(); if (!seen) return null;
    const out = { at: seen.at, around: seen.around, above: seen.above, fill: seen.fill ?? (seen.far ? 16 / seen.far : undefined) };
    return Object.fromEntries(Object.entries(out).filter(([, value]) => (Array.isArray(value) ? value.length === 3 && value.every(Number.isFinite) : Number.isFinite(value))));
  }
  /**
   * One live picture of something being made. show(visual) again and again: another material or color is laid where it
   * stands; another shape is drawn beside the old one, from the same side, and takes its place once it is there.
   */
  function picture(host, options) {
    const opts = obj(options), clean = (visual) => JSON.stringify([visual.scene, arr(visual.set.layers).map((layer) => ({ id: layer.id, on: layer.on, old: layer.old })), visual.set.views, visual.house ? 1 : 0]);
    let live = null, holder = null, shape = '', held = {}, names = new Map(), gone = false, last = null, turn = 0;
    /** A material by what it looks like: one that changed is another one to the picture. */
    const alias = (visual, ref) => { const { id, color } = splitRef(ref); if (!id) return ref; const data = visual.materials[id] || {}, key = `${id}|${JSON.stringify(data)}`; if (!names.has(key)) { const name = `m${names.size}`; names.set(key, name); held[name] = data; } return `${names.get(key)}${color ? `#${color}` : ''}`; };
    const refs = (visual, chosen) => Object.fromEntries(visual.set.layers.map((layer) => [`layer_${layer.id}`, alias(visual, layer.choice ? chosen[layer.choice] || obj(arr(visual.set.choices).find((choice) => choice.id === layer.choice)).start || '' : layer.material)]));
    const showing = (ask) => { try { live?.command({ do: 'layers', show: ask }); } catch (error) { /* being drawn */ } };
    return {
      get live() { return live; }, camera: () => cameraOf(live), command: (ask) => { try { live?.command(ask); } catch (error) { /* being drawn */ } },
      /** `start`: { show, view, choices }. Resolves when it can be seen. */
      async show(visual, start = {}) {
        if (gone) return; last = visual;
        const wanted = refs(visual, obj(start.choices)), key = clean(visual);
        if (live && key === shape) { Object.entries(wanted).forEach(([choice, option]) => live.command({ do: 'choose', choice, option })); if (start.show) showing(start.show); await live.view?.()?.loaded?.(); return; }
        shape = key;
        const camera = cameraOf(live), old = live, oldHolder = holder, now = document.createElement('div'), mine = (turn += 1);
        Object.assign(now.style, { position: 'absolute', inset: '0', opacity: '0', transition: 'opacity .2s' }); host.prepend(now); holder = now;
        const drawn_ = { id: visual.id, scene: visual.scene, house: visual.house, brands: {}, materials: held, set: { ...visual.set, layers: visual.set.layers.map(({ material, ...layer }) => ({ ...layer, choice: `layer_${layer.id}` })), choices: visual.set.layers.map((layer) => ({ id: `layer_${layer.id}`, name: layer.name, options: [wanted[`layer_${layer.id}`]], sorts: [], start: wanted[`layer_${layer.id}`] })) } };
        live = root.FMVisuals.mount(now, { visual: drawn_, config: { show: { choices: false, layers: false, views: false }, start: { show: Array.isArray(start.show) ? 'finished' : ['finished', 'layers', 'before', 'cutaway'].includes(start.show) ? start.show : 'finished', view: start.view } }, authoring: true, reduced: !!opts.reduced || !!old, onEvent: (event) => { if (mine === turn) opts.onEvent?.(event); } });
        const next = live;
        try { await Promise.race([Promise.resolve(next.open?.()).then(() => next.view?.()?.loaded?.()), new Promise((resolve) => setTimeout(resolve, 9000))]); } catch (error) { /* it says so itself */ }
        if (!gone && mine === turn) { if (start.show) showing(start.show); if (camera) next.view?.()?.look?.(camera, true); }
        await new Promise((resolve) => setTimeout(resolve, 50)); now.style.opacity = '1';
        setTimeout(() => { old?.destroy(); oldHolder?.remove(); }, old ? 230 : 0);
      },
      refresh() { if (last) { shape = ''; return this.show(last); } return Promise.resolve(); },
      destroy() { gone = true; live?.destroy(); holder?.remove(); held = {}; names.clear(); }
    };
  }

  const libraries = new Map();
  function create(orgId) {
    const base = `/v1/visuals/organizations/${enc(orgId)}`, rows = new Map(), sets = new Map(), pictures = new Map(), listeners = new Set();
    async function request(path, method = 'GET', body) {
      if (root.PlatformAPI?.request) return root.PlatformAPI.request(new URL(base + path, root.location.href).href, { method, ...(body === undefined ? {} : { body }) });
      const response = await root.fetch(base + path, { method, credentials: 'same-origin', headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(answer.message || 'It could not be loaded.'), { status: response.status, data: answer });
      return answer;
    }
    const once = (held, key, ask) => { if (!held.has(key)) { const asked = ask(); asked.catch(() => held.delete(key)); held.set(key, asked); } return held.get(key); };
    /** Everything of these kinds, searched on the page (FMFind) so typing never waits. */
    const list = (kinds = ['visual_set']) => once(rows, kinds.join(','), () => request(`/library?kinds=${kinds.join(',')}`).then((answer) => ({ items: [...arr(answer.items), ...arr(answer.others)], trades: arr(answer.trades), names: obj(answer.trade_names), words: obj(answer.trade_words) })));
    const bundle = (id) => once(sets, id, () => request(`/sets/${enc(id)}`).then((answer) => answer.visual));
    /** A house or a room with nothing laid on it yet. */
    const bare = (id) => entry('visual_scene', id).then((answer) => ({ id, set: { name: answer.data.name, trades: [], choices: [], layers: [], views: [], start: { show: 'finished' } }, scene: answer.drawn, materials: {}, brands: {} }));
    const entry = (kind, id) => request(`/entries/${kind}/${enc(id)}`);
    function changed(what) { rows.clear(); sets.clear(); listeners.forEach((fn) => { try { fn(what); } catch (error) { /* the listener's own */ } }); }
    const saved = (what) => (answer) => { changed(what); return answer.entry; };
    return {
      orgId, rows: list, set: bundle, entry, changed,
      save: (kind, data, id = '', revision) => request(id ? `/entries/${kind}/${enc(id)}` : `/entries/${kind}`, id ? 'PUT' : 'POST', { data, ...(id && revision ? { expected_revision: revision } : {}) }).then(saved({ kind, id })),
      start: (start, options) => request('/start', 'POST', { start, ...obj(options) }).then(saved({ kind: 'visual_set' })),
      remove: (id) => request(`/entries/${enc(id)}`, 'DELETE').then((answer) => { changed({ id }); return answer; }),
      onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      /** The picture of a set as it starts, or as `config` starts it. */
      still(row, { w = 360, h = 270, config = null } = {}) {
        const key = `${orgId}|${row.id}|${row.stamp || row.revision || ''}|${w}x${h}|${config ? JSON.stringify(config) : ''}`;
        return once(pictures, key, async () => {
          const held = await kept(key);
          if (held) return held;
          return queue(async () => { const url = await drawn(row.kind === 'visual_scene' ? await bare(row.id) : await bundle(row.id), config, w, h); if (url) keep(key, url).catch(() => {}); return url; });
        });
      },
      /** How a material looks on a small tile: at once by its color or picture, then as it is drawn. `row`: a row of the list. */
      paintSwatch(el, row, color, feet = 0) {
        const option = arr(row?.colors).find((entry) => entry.id === color) || arr(row?.colors)[0], shade = option?.hex || row?.hex || '#d5dae1', look = obj(row?.look), mark = `${row?.id}#${option?.id || ''}`;
        const own = option?.image || (obj(option?.look).type === 'image' && !option.look.tint ? option.look.image : '') || (color ? '' : row?.image);
        el.style.background = own ? `${shade} url("${String(own).replace(/["\\]/g, '\\$&')}") center/cover` : shade; el.dataset.swatch = mark;
        if (look.type === 'pattern') once(pictures, `swatch|${JSON.stringify([look, option?.hex, option?.blend, feet])}`, () => queue(() => pieceOf(look, option, feet))).then((url) => { if (url && el.dataset.swatch === mark) el.style.background = `${shade} url("${url}") center/cover`; }).catch(() => {});
      }
    };
  }

  // ------------------------------------------------------------------------- the estimate
  const alike = (a, b) => { const left = plain(a).split(' ').filter(Boolean).map(single), right = plain(b).split(' ').filter(Boolean).map(single); return left.some((word) => word.length > 2 && right.includes(word)); };
  const single = (word) => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word);
  /** The material that shows one option of the estimate: named by hand, else by its own names. '' when there is none. */
  function lookOf(option, choice, materials, link) {
    const named = obj(obj(link).options)[option.id];
    if (named) return named;
    // Whole words, and the longest name that fits: "Timberline UHDZ" is not Timberline HDZ, nor just any Timberline.
    const title = ` ${plain(option.title)} `, fits = (name) => (name && title.trim() && (title.includes(` ${name} `) || ` ${name} `.includes(title)) ? Math.min(name.length, title.length - 2) : 0);
    const best = arr(choice.options).map((ref) => { const material = obj(obj(materials)[splitRef(ref).id]); return { ref, points: Math.max(0, ...[material.name, ...arr(material.matches)].map(plain).map(fits)) }; }).reduce((most, one) => (one.points > most.points ? one : most), { ref: '', points: 0 });
    return best.ref;
  }
  /** Which selection of the estimate a choice follows: the one whose options it can show, else the one named like it. */
  function groupFor(choice, groups, materials) {
    const scored = arr(groups).map((group) => ({ group, points: arr(group.options).filter((option) => lookOf(option, choice, materials)).length * 2 + (alike(choice.name, group.title) || alike(choice.name, group.id) || alike(choice.id, group.id) ? 3 : 0) }));
    scored.sort((a, b) => b.points - a.points);
    return scored[0]?.points ? scored[0].group : null;
  }
  /** { choice: { group } } for every choice of a set the estimate has, for `config.links`. */
  function links(visual, groups) {
    const taken = new Set(), out = {};
    arr(obj(obj(visual).set).choices).forEach((choice) => { const group = groupFor(choice, arr(groups).filter((entry) => !taken.has(entry.id)), visual.materials); if (group) { taken.add(group.id); out[choice.id] = { group: group.id }; } });
    return out;
  }

  /** The same from a search row alone, for something just placed: only choices named like a selection. */
  function linksOf(row, groups) {
    const out = {}, taken = new Set();
    arr(row.choice_ids).forEach((id, at) => { const group = arr(groups).find((entry) => !taken.has(entry.id) && (alike(arr(row.choices)[at], entry.title) || alike(id, entry.id) || alike(arr(row.choices)[at], entry.id))); if (group) { taken.add(group.id); out[id] = { group: group.id }; } });
    return out;
  }

  const here = () => String(root.Portal?.cfg?.userOrgId || root.__APP?.userOrgId || '');
  root.FMVisualLibrary = { of(orgId) { const id = String(orgId || here()); if (!libraries.has(id)) libraries.set(id, create(id)); return libraries.get(id); }, picture, cameraOf, links, linksOf, groupFor, lookOf, splitRef };
})(typeof globalThis !== 'undefined' ? globalThis : this);
