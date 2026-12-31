/**
 * FMVisuals: a visualization set on a page (docs/architecture/presentation-visuals.md, "The widget").
 *
 * `doc.visual` is the one widget for all of them: a roof opened layer by layer, siding and windows on the home's own
 * model, a kitchen whose cabinets change. What it shows is the set (data); this file is the frame around the picture,
 * the few controls on it, and how the slide, the assistant and the picture talk to each other.
 *
 *   const visual = FMVisuals.mount(el, { visual, config, reduced, authoring, onEvent });
 *   visual.command({ do: 'layers', show: 'all' });
 *
 * config: {
 *   set: 'roof_layers',
 *   show:  { choices, layers, views }     // which controls are on it; all by default
 *   start: { show, view, choices: { shingle: 'gaf_timberline_hdz#charcoal' } },
 *   links: { shingle: { group: 'shingles', options: { <option id>: 'gaf_timberline_hdz' } } },  // a choice priced in the estimate
 *   taps:  [{ layer | part | view, action }]   // what a tap on that thing does (firstmate-present-actions.js)
 * }
 */
(function (root) {
  'use strict';
  const arr = (value) => (Array.isArray(value) ? value : []);
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const plain = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const splitRef = (ref) => { const [id, color] = String(ref || '').split('#'); return { id, color: color || '' }; };
  const h = (tag, cls, label) => { const el = document.createElement(tag); if (cls) el.className = cls; if (label !== undefined) el.textContent = label; if (tag === 'button') el.type = 'button'; return el; };

  /** What can be asked of a visualization, by a tap, the assistant or a step. */
  const COMMANDS = [
    { do: 'look', name: 'Turn to', fields: ['view', 'layer', 'part', 'face'] },
    { do: 'choose', name: 'Choose', fields: ['choice', 'option'] },
    { do: 'layers', name: 'Show layers', fields: ['show'] },   // 'finished' | 'before' | 'none' | a layer's id: up to and with it | [ids]
    { do: 'step', name: 'Next layer', fields: ['by'] },
    { do: 'play', name: 'Build it', fields: [] },
    { do: 'spread', name: 'Pull apart', fields: ['on'] },
    { do: 'cutaway', name: 'Cut open', fields: ['on', 'face'] }, // one slope in steps, every layer showing
    { do: 'reset', name: 'Start again', fields: [] }
  ];

  const base = document.currentScript?.src || '';
  const scripts = new Map();
  const load = (path) => { const src = new URL(path, base || root.location.href).href; if (!scripts.has(src)) scripts.set(src, new Promise((resolve, reject) => { const tag = document.createElement('script'); tag.src = src; tag.onload = resolve; tag.onerror = () => { scripts.delete(src); tag.remove(); reject(new Error('It could not be loaded.')); }; document.head.appendChild(tag); })); return scripts.get(src); };
  /** The 3D code, only when a visualization is about to be seen. Kept with FirstMate's own files, so it works offline. */
  const FILES = [['THREE', 'vendor/three-r128.min.js'], ['FMVisualGeometry', 'visual-geometry.js'], ['FMVisualHouse', 'visual-house.js'], ['FMVisualPatterns', 'visual-patterns.js'], ['FMVisualEngine', 'visual-engine.js']];
  const has3d = (() => { let known; return () => { if (known === undefined) { const c = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl'); known = !!c; c?.getExtension('WEBGL_lose_context')?.loseContext(); } return known; }; })();
  const engine = async (visual) => {
    const type = visual?.house ? 'house' : obj(obj(visual?.scene).shape).type, files = [...FILES];
    if (!has3d()) files.splice(1, 0, ['FMVisualCanvas', 'visual-canvas.js']);
    if (type === 'file') files.splice(1, 0, ['FMVisualFile', 'visual-file.js']);
    if (type === 'photo') files.splice(1, 0, ['FMVisualPhoto', 'visual-photo.js']);
    // Asked for at once, run in this order.
    if (type === 'file') { if (!root.THREE) await load(FILES[0][1]); if (!root.THREE.GLTFLoader) await load('vendor/three-r128-gltf.min.js'); }
    for (const [name, file] of files) if (!root[name]) await load(file);
    return root.FMVisualEngine;
  };

  const CSS = `
.fmv{--ink:var(--fmdoc-text,#1b2430);--key:var(--fmdoc-primary,var(--fm-primary,#2563eb));--on-key:#fff;--pane:rgba(255,255,255,.82);--line:color-mix(in srgb,var(--ink) 16%,transparent);--quiet:color-mix(in srgb,var(--ink) 62%,transparent);position:absolute;inset:0;overflow:hidden;font-family:inherit;color:var(--ink);-webkit-tap-highlight-color:transparent}
.fmv[data-dark]{--pane:rgba(38,44,55,.82);--key:color-mix(in srgb,var(--fmdoc-primary,var(--fm-primary,#2563eb)) 62%,#fff)}
.fmv-view{position:absolute;inset:0;opacity:0;transition:opacity .35s ease}
.fmv.ready .fmv-view{opacity:1}
.fmv-wait{position:absolute;pointer-events:none;left:50%;top:50%;width:26px;height:26px;margin:-13px;color:var(--quiet);opacity:.5;animation:fmv-breathe 1.6s ease-in-out infinite;transition:opacity .25s}
.fmv.ready .fmv-wait{opacity:0;animation:none}
@keyframes fmv-breathe{50%{opacity:.15}}
.fmv-ui{position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:none;font-size:12.5px;line-height:1.25;opacity:0;transition:opacity .35s ease}
.fmv.ready .fmv-ui{opacity:1}
.fmv-ui[hidden]{display:none}
.fmv-ui button{pointer-events:auto;border:0;margin:0;background:none;color:inherit;font:inherit;padding:0;cursor:pointer;-webkit-user-select:none;user-select:none;touch-action:manipulation}
.fmv-ui button:focus-visible{outline:2px solid var(--key);outline-offset:2px}
.fmv-edge{position:absolute;top:0;bottom:0;width:0;touch-action:pan-y}
.fmv-edge.l{left:0}.fmv-edge.r{right:0}
@media (pointer:coarse){.fmv-edge{width:20px}}
.fmv svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;display:block}
.fmv-rail{position:absolute;left:12px;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;max-width:42%}
.fmv-rail button{position:relative;display:flex;align-items:center;min-height:30px;padding:4px 10px 4px 24px;text-align:left;color:var(--quiet);font-weight:500;text-shadow:0 0 5px var(--back),0 0 2px var(--back);transition:color .2s}
.fmv-rail button::before{content:"";position:absolute;left:8px;top:0;bottom:0;width:2px;margin-left:-1px;background:var(--line);transition:background .3s}
.fmv-rail button:first-child::before{top:50%}.fmv-rail button:last-child::before{bottom:50%}
.fmv-rail button::after{content:"";position:absolute;left:8px;top:50%;width:9px;height:9px;margin:-4.5px;border-radius:50%;box-sizing:border-box;background:var(--tint,var(--ink));box-shadow:0 0 0 2px var(--halo);opacity:0;transform:scale(.4);transition:opacity .25s,transform .25s,box-shadow .2s}
.fmv-rail i{position:absolute;left:8px;top:50%;width:7px;height:7px;margin:-3.5px;border-radius:50%;box-sizing:border-box;border:1.5px solid var(--quiet);background:var(--halo);z-index:0;transition:opacity .2s}
.fmv-rail button.in{color:var(--ink)}.fmv-rail button.in::after{opacity:1;transform:none;z-index:1}
.fmv-rail button.on{font-weight:700;color:var(--ink)}.fmv-rail button.on::after{box-shadow:0 0 0 2px var(--halo),0 0 0 4px var(--key)}
.fmv{--halo:#fff;--back:rgba(255,255,255,.75)}.fmv[data-dark]{--halo:#171b22;--back:rgba(14,18,24,.75)}
.fmv[data-over] .fmv-ui:not(.narrow) .fmv-rail{padding:5px 2px 5px 6px;border-radius:12px;background:var(--pane)}.fmv[data-over] .fmv-rail button{text-shadow:none}
.fmv-rail span{overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
@media (hover:hover){.fmv-rail button:hover{color:var(--ink)}.fmv-tools button:hover,.fmv-pick:hover{background:color-mix(in srgb,var(--ink) 8%,transparent)}}
.fmv-ui.narrow .fmv-rail{left:12px;right:12px;top:auto;bottom:var(--under,10px);transform:none;max-width:none;flex-direction:row-reverse;align-items:center;justify-content:center;height:30px}
.fmv-ui.narrow .fmv-rail button{min-height:30px;padding:0;flex:0 1 26px;height:30px}
.fmv-ui.narrow .fmv-rail button::before,.fmv-ui.narrow .fmv-rail button:first-child::before,.fmv-ui.narrow .fmv-rail button:last-child::before{left:0;right:0;top:50%;bottom:auto;width:auto;height:2px;margin:-1px 0}
.fmv-ui.narrow .fmv-rail button:first-child::before{right:50%}.fmv-ui.narrow .fmv-rail button:last-child::before{left:50%}
.fmv-ui.narrow .fmv-rail button::after,.fmv-ui.narrow .fmv-rail i{left:50%}
.fmv-ui.narrow .fmv-rail span{display:none}
.fmv-said{position:absolute;left:50%;bottom:calc(var(--under,10px) + 29px);transform:translateX(-50%);max-width:calc(100% - 24px);padding:3px 10px;border-radius:99px;background:var(--pane);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:0;transition:opacity .2s}
.fmv-ui.narrow .fmv-said.on,.fmv-said.alone.on{opacity:1}
.fmv.close:not(.photo) .fmv-view{-webkit-mask:linear-gradient(90deg,transparent,#000 6%,#000 94%,transparent),linear-gradient(transparent,#000 6%,#000 94%,transparent);-webkit-mask-composite:source-in;mask:linear-gradient(90deg,transparent,#000 6%,#000 94%,transparent),linear-gradient(transparent,#000 6%,#000 94%,transparent);mask-composite:intersect}
.fmv-tools{position:absolute;right:10px;top:10px;display:flex;gap:2px;padding:3px;border-radius:12px;background:var(--pane)}
.fmv-tools button{width:32px;height:32px;border-radius:9px;display:grid;place-items:center;color:var(--quiet);transition:color .2s,background .2s}
.fmv-tools button.on{color:var(--key);background:color-mix(in srgb,var(--key) 13%,transparent)}
.fmv-pop{position:absolute;pointer-events:auto;background:var(--pane);border-radius:12px;padding:4px;box-shadow:0 8px 28px rgba(15,23,42,.16);opacity:0;visibility:hidden;transition:opacity .18s ease,transform .22s cubic-bezier(.3,.8,.3,1),visibility 0s .2s}
.fmv-pop.open{opacity:1;visibility:visible;transform:none!important;transition:opacity .18s ease,transform .22s cubic-bezier(.3,.8,.3,1)}
.fmv-views{right:10px;top:54px;display:flex;flex-direction:column;min-width:120px;max-width:min(230px,calc(100% - 20px));max-height:calc(100% - 66px);overflow:auto;transform:translateY(-6px)}
.fmv-views button{padding:8px 11px;border-radius:9px;text-align:left;font-weight:550}
.fmv-views button.on,.fmv-tabs button.on{color:var(--key);font-weight:700}
.fmv-pick-bar{position:absolute;left:50%;bottom:10px;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:4px;max-width:calc(100% - 20px)}
.fmv-tabs{display:flex;gap:2px;max-width:100%;overflow-x:auto;scrollbar-width:none;pointer-events:auto;touch-action:pan-x;padding:3px;border-radius:12px;background:var(--pane)}
.fmv-tabs button{flex:none;padding:6px 10px;border-radius:9px;font-weight:550;white-space:nowrap}
.fmv-ui.low .fmv-tabs{display:none}
.fmv-row{display:flex;align-items:center;gap:6px;max-width:100%;box-sizing:border-box;padding:4px;border-radius:15px;background:var(--pane)}
.fmv-pick{flex:none;display:flex;align-items:center;gap:7px;height:36px;padding:0 10px!important;border-radius:11px;font-weight:650;max-width:190px;white-space:nowrap;transition:background .2s}
.fmv-pick span{overflow:hidden;text-overflow:ellipsis}.fmv-pick svg{width:11px;height:11px;flex:none;transition:transform .22s;color:var(--quiet)}.fmv-pick[aria-expanded=true] svg{transform:rotate(180deg)}
.fmv-ui.narrow .fmv-pick{max-width:148px}
.fmv-pick img{max-height:18px;max-width:52px;object-fit:contain;flex:none}
.fmv-dots{display:flex;gap:1px;overflow-x:auto;scrollbar-width:none;pointer-events:auto;touch-action:pan-x;min-width:0;scroll-behavior:smooth}
.fmv-dots::-webkit-scrollbar,.fmv-tabs::-webkit-scrollbar,.fmv-goods::-webkit-scrollbar{display:none}
.fmv-dots.more-l{-webkit-mask-image:linear-gradient(90deg,transparent,#000 22px);mask-image:linear-gradient(90deg,transparent,#000 22px)}
.fmv-dots.more-r{-webkit-mask-image:linear-gradient(270deg,transparent,#000 22px);mask-image:linear-gradient(270deg,transparent,#000 22px)}
.fmv-dots.more-l.more-r{-webkit-mask-image:linear-gradient(90deg,transparent,#000 22px,#000 calc(100% - 22px),transparent);mask-image:linear-gradient(90deg,transparent,#000 22px,#000 calc(100% - 22px),transparent)}
.fmv-dots button{flex:none;width:36px;height:36px;display:grid;place-items:center;border-radius:50%}
.fmv-dots button::before{content:"";width:26px;height:26px;border-radius:50%;background:var(--c) center/cover;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ink) 22%,transparent);transition:transform .18s,box-shadow .18s}
.fmv-dots button.on::before{transform:scale(.8);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ink) 22%,transparent),0 0 0 3px var(--halo),0 0 0 5.5px var(--key)}
.fmv-color{flex:none;padding:0 9px 0 2px;font-weight:550;white-space:nowrap;max-width:150px;overflow:hidden;text-overflow:ellipsis}
.fmv-ui.narrow .fmv-color{display:none}
.fmv-goods{left:50%;bottom:var(--goods,62px);max-width:calc(100% - 20px);box-sizing:border-box;display:flex;gap:4px;overflow-x:auto;scrollbar-width:none;touch-action:pan-x;translate:-50% 0;transform:translateY(8px)}
.fmv-goods button{flex:none;width:112px;padding:5px;border-radius:9px;text-align:left}
.fmv-goods button.on{background:color-mix(in srgb,var(--key) 13%,transparent)}
.fmv-goods em{display:grid;place-items:center;height:64px;border-radius:7px;overflow:hidden;background:var(--c,#d5dae1) center/cover}
.fmv-goods b{display:block;margin-top:5px;font-weight:650;font-size:12px;line-height:1.2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmv-goods small{display:flex;align-items:center;height:16px;margin-top:2px;font-size:11px;color:var(--quiet);overflow:hidden;white-space:nowrap}.fmv-goods small img{max-height:13px;max-width:60px;object-fit:contain}
.fmv-none{position:absolute;inset:0;display:grid;place-items:center;font:600 12px/1.4 inherit;color:var(--quiet,#667085);text-align:center;padding:12px}
.fmv-still{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;display:block}
.fmv-names{position:absolute;left:10px;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;gap:5px;font:600 10px/1.25 inherit;max-width:34%}
.fmv-names span{display:flex;gap:6px;align-items:center}.fmv-names span::before{content:"";flex:none;width:9px;height:9px;border-radius:50%;background:var(--tint);box-shadow:0 0 0 1px rgba(0,0,0,.18)}
@media (prefers-reduced-motion:reduce){.fmv *,.fmv{transition:none!important;animation:none!important;scroll-behavior:auto!important}}`;
  function styles(doc) { if (doc.getElementById('fmv-styles')) return; const style = doc.createElement('style'); style.id = 'fmv-styles'; style.textContent = CSS; doc.head.appendChild(style); }
  const ICONS = {
    play: '<path d="M6 4.5v11l9-5.5z"/>', pause: '<path d="M7 5v10M13 5v10"/>', cut: '<path d="M2.5 13.5 10 17l7.5-3.5M2.5 10H7v2.2l3 1.3 7.5-3.5M2.5 6.5 10 3l7.5 3.5-4 1.9V10l-3.5 1.6"/>',
    spread: '<path d="m3 6 7-3 7 3-7 3zM3 10.2l7 3 7-3M3 14l7 3 7-3"/>', views: '<path d="M1.8 10S4.8 4.8 10 4.8 18.2 10 18.2 10 15.2 15.2 10 15.2 1.8 10 1.8 10z"/><circle cx="10" cy="10" r="2.3"/>', down: '<path d="m4 12.5 6-6 6 6"/>', cube: '<path d="m10 2 7 4v8l-7 4-7-4V6zM3 6l7 4 7-4M10 10v8"/>'
  };
  const icon = (name) => { const box = document.createElement('span'); box.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true">${ICONS[name]}</svg>`; return box.firstChild; };
  const rgba = (value) => { const got = /(rgba?|color)\(([^)]*)\)/.exec(value || ''); if (!got) return null; const c = (got[2].replace(/^\s*[a-z][\w-]*/i, '').match(/[\d.]+/g) || []).map(Number), k = got[1] === 'color' ? 255 : 1; return c.length < 3 ? null : { light: (.299 * c[0] + .587 * c[1] + .114 * c[2]) * k, alpha: c[3] ?? 1 }; };
  /** Dark or light goes by what is behind the picture (the page, or a shape lying under it); on a photo, by the slide's own words. */
  function tune(el) {
    el.removeAttribute('data-dark'); el.style.removeProperty('--ink');
    const words = (rgba(getComputedStyle(el).color)?.light ?? 0) > 150, box = el.getBoundingClientRect(), under = el.ownerDocument.elementsFromPoint?.(box.left + box.width * .06, box.top + box.height / 2) || [], first = under.indexOf(under.find((node) => el.contains(node))), behind = first < 0 ? [] : under.slice(first).filter((node) => !el.contains(node));
    for (let node = el.parentElement; node; node = node.parentElement) if (!behind.includes(node)) behind.push(node);
    let dark = null, over = el.classList.contains('photo');
    for (const node of behind) {
      if (/^(img|video|canvas)$/i.test(node.tagName)) { over = true; break; }
      const look = getComputedStyle(node), back = rgba(look.backgroundColor), blend = /gradient/.test(look.backgroundImage) && !/url\(/.test(look.backgroundImage) ? rgba(look.backgroundImage) : null;
      if (/url\(/.test(look.backgroundImage)) { over = true; break; } if (blend?.alpha > .5) { dark = blend.light < 128; break; } if (back?.alpha > .5) { dark = back.light < 128; break; }
    }
    el.toggleAttribute('data-over', over); el.toggleAttribute('data-dark', dark ?? words); if (dark !== null && dark !== words) el.style.setProperty('--ink', dark ? '#f3f5f8' : '#1b2430');
  }

  /** What a set starts as: the same for the live view and its still. */
  function plan(visual, config) {
    const set = obj(visual.set), layers = arr(set.layers), start = Object.assign({}, obj(set.start), obj(obj(config).start));
    /** `material` alone means its first color. */
    const full = (ref) => { const { id, color } = splitRef(ref); return id ? `${id}#${color || obj(arr(obj(obj(visual.materials)[id]).colors)[0]).id || ''}`.replace(/#$/, '') : ''; };
    const finished = () => layers.filter((layer) => !layer.old).map((layer) => layer.id), before = () => layers.filter((layer) => layer.old).map((layer) => layer.id);
    const from = { finished, cutaway: finished, layers: () => finished().slice(0, 1), before: () => (before().length ? before() : obj(obj(visual.scene).shape).type === 'photo' ? [] : finished()) };
    // A layer's id opens on everything up to it.
    const initial = () => { const all = finished(), at = all.indexOf(start.show); return at < 0 ? (from[start.show] || finished)() : all.slice(0, at + 1); };
    const views = [...arr(set.views), ...arr(obj(visual.scene).views)].filter((view, index, all) => all.findIndex((other) => other.id === view.id) === index && !(view.part === 'chimney' && visual.house && !JSON.stringify(visual.house).includes('"chimney"')));
    const choices = {}; arr(set.choices).forEach((choice) => { choices[choice.id] = obj(start.choices)[choice.id] || choice.start || full(choice.options[0]); });
    const swatch = (ref) => { const { id, color } = splitRef(ref), entry = obj(obj(visual.materials)[id]), option = arr(entry.colors).find((item) => item.id === color) || obj(arr(entry.colors)[0]); return option.hex || '#c9ced6'; };
    return { set, layers, start, full, finished, before, from, views, choices, swatch, initial, dress(view) { Object.entries(choices).forEach(([choice, ref]) => view.choose(choice, ref)); view.showLayers(initial(), true); view.look(views.find((entry) => entry.id === start.view), true); if (start.show === 'cutaway') { const face = view.cutaway(true, true); if (face) view.look({ face }, true); } } };
  }

  /** The material (`id#color`) an option of the estimate looks like: named in the link, else by its words. */
  function lookOf(option, choice, materials, link) {
    const named = obj(obj(link).options)[option.id];
    if (named) return named;
    // Whole words, and the longest name that fits: "Timberline UHDZ" is not Timberline HDZ, nor just any Timberline.
    // A whole package ("Best") looks like what is in it.
    const like = (words) => { const title = ` ${plain(words)} `, fits = (name) => (name && title.trim() && (title.includes(` ${name} `) || ` ${name} `.includes(title)) ? Math.min(name.length, title.length - 2) : 0); return arr(choice.options).map((ref) => { const material = obj(obj(materials)[splitRef(ref).id]); return { ref, points: Math.max(0, ...[material.name, ...arr(material.matches)].map(plain).map(fits)) }; }).reduce((most, one) => (one.points > most.points ? one : most), { ref: '', points: 0 }); };
    const best = like(option.title);
    return best.ref || arr(option.includes).concat(arr(option.highlights)).map(like).reduce((most, one) => (one.points > most.points ? one : most), best).ref;
  }
  function mount(host, options) {
    const opts = Object.assign({}, options || {}), config = obj(opts.config), visual = obj(opts.visual), set = obj(visual.set);
    styles(host.ownerDocument);
    const el = h('div', 'fmv'), stage = h('div', 'fmv-view');
    el.classList.toggle('photo', !visual.house && obj(obj(visual.scene).shape).type === 'photo'); el.append(stage); host.appendChild(el); tune(el);
    if (!set.layers) { if (opts.authoring) el.append(h('div', 'fmv-none', 'Choose a visualization')); return { command() {}, follow() {}, pause() {}, resume() {}, picture: () => '', destroy: () => el.remove(), state: () => ({}) }; }

    const made = plan(visual, config), { layers, start, full, finished, before, from, views } = made;
    const show = Object.assign({ choices: true, layers: true, views: true }, obj(config.show));
    const state = { choices: made.choices, layers: made.initial(), active: '', view: start.view || '', cut: false, spread: false, playing: false };
    /** Another product in the color that was on, when it comes in it. */
    const sameColor = (ref, choice) => {
      const { id, color } = splitRef(ref), was = splitRef(state.choices[choice]); if (!color && was.id === id) return state.choices[choice]; if (color || !was.color) return full(ref);
      const name = arr(obj(obj(visual.materials)[was.id]).colors).find((entry) => entry.id === was.color)?.name, like = arr(obj(obj(visual.materials)[id]).colors).find((entry) => entry.id === was.color || (name && plain(entry.name) === plain(name)));
      return full(like ? `${id}#${like.id}` : ref);
    };
    let view = null, gone = false, timer = null, waiting = null, current = arr(set.choices)[0]?.id || '';

    const emit = (event) => { try { opts.onEvent?.(event); } catch (e) { /* host callback */ } };
    const stop = () => { clearTimeout(timer); timer = null; state.playing = false; };
    const upTo = (id) => { const at = finished().indexOf(id); return at < 0 ? [id] : finished().slice(0, at + 1); };
    let ordered = null, turned = ''; // where the slide last asked to look, and what a finger turned to since
    let edge = null; // the picture's soft edge while close, kept until the view is back
    const soft = (on) => { clearTimeout(edge); if (on) el.classList.add('close'); else edge = setTimeout(() => el.classList.remove('close'), 700); };
    const home = () => { turned = ''; soft(false); view?.look(ordered || views.find((entry) => entry.id === state.view)); };

    function command(input, by) {
      const ask = obj(input);
      if (ask.do !== 'play') stop();
      if (by === 'tap' && turned && ask.do !== 'look') home();
      if (ask.do === 'look') { turned = ''; soft(false); state.view = ask.view || ''; const at = ask.view ? views.find((entry) => entry.id === ask.view) : ask; if (by !== 'person') ordered = at; else if (ask.view) ordered = null; view?.look(at); }
      else if (ask.do === 'choose') choose(ask.choice, sameColor(ask.option, ask.choice), by);
      else if (ask.do === 'layers') { const wanted = ask.show; layersTo(Array.isArray(wanted) ? wanted : wanted === 'none' ? [] : from[wanted] && wanted !== 'layers' ? from[wanted]() : upTo(wanted), typeof wanted === 'string' && !from[wanted] ? wanted : wanted === 'before' ? 'before' : ''); }
      else if (ask.do === 'step') { const all = finished(), at = all.filter((id) => state.layers.includes(id)).length + (Number(ask.by) || 1), next = Math.max(1, Math.min(all.length, at)); layersTo(all.slice(0, next), all[next - 1]); }
      else if (ask.do === 'play') play();
      else if (ask.do === 'spread') { state.spread = ask.on !== false; view?.spread(state.spread); }
      else if (ask.do === 'cutaway') cutaway(ask.on === false ? null : ask.face || true);
      else if (ask.do === 'reset') { Object.entries(plan(visual, config).choices).forEach(([choice, ref]) => choose(choice, ref, by)); state.spread = false; view?.spread(false); state.view = start.view || ''; ordered = null; layersTo(made.initial(), ''); if (start.show === 'cutaway') cutaway(true); else { state.cut = false; view?.cutaway(null); home(); } }
      draw();
    }
    function cutaway(ask) { const face = view?.cutaway(ask); if (face) { if (!state.cut || typeof ask === 'string') view.look({ face }); } else if (state.cut) home(); state.cut = !!face; }
    function layersTo(ids, active) { state.layers = layers.filter((layer) => ids.includes(layer.id)).map((layer) => layer.id); state.active = active || ''; view?.showLayers(state.layers); }
    /** What was there before, then each layer settling into place. */
    function play() {
      stop();
      const all = finished(), wait = opts.reduced ? 1200 : 1150; let at = 0; state.playing = true; state.spread = false; view?.spread(false); if (state.cut) cutaway(null);
      layersTo(from.before() === all ? [] : before(), before().length ? 'before' : '');
      const next = () => { if (gone) return; at += 1; layersTo(all.slice(0, at), all[at - 1]); if (at < all.length) timer = setTimeout(next, wait); else { timer = null; state.playing = false; } draw(); };
      timer = setTimeout(next, before().length ? wait : 120);
    }
    function choose(choice, ref, by) {
      if (!choice || !ref || state.choices[choice] === ref) return;
      state.choices[choice] = ref; view?.choose(choice, ref);
      if (by !== 'person') return;
      emit({ type: 'choice', choice, option: ref });
      const link = obj(obj(config.links)[choice]), option = link.group ? optionFor(arr(set.choices).find((entry) => entry.id === choice), link, ref) : '';
      if (option) emit({ type: 'input', input: { type: 'choice', group: link.group, ...(groupOf(link) && groupOf(link).id !== link.group ? { group_id: groupOf(link).id } : {}), option } });
    }
    /** The estimate's option a material stands for, and the material an option stands for: named in the link, else by its names. */
    let groups = [];
    // An estimate puts the piece of work before a group's own id ("piece_x:roof_package"); a slide names the group itself.
    const groupOf = (link) => groups.find((group) => group.id === link.group) || groups.find((group) => String(group.id).split(':').pop() === link.group);
    const optionsOf = (link) => arr(groupOf(link)?.options);
    const shows = (option, choice, link) => splitRef(lookOf(option, choice, visual.materials, link)).id;
    const optionFor = (choice, link, ref) => Object.entries(obj(link.options)).find(([id, material]) => splitRef(material).id === splitRef(ref).id && (!optionsOf(link).length || optionsOf(link).some((option) => option.id === id)))?.[0] || optionsOf(link).find((option) => shows(option, choice, link) === splitRef(ref).id)?.id || '';
    /** Another part of the slide changed the estimate: the picture follows. */
    function follow(live) {
      groups = arr(obj(live).groups);
      arr(set.choices).forEach((choice) => {
        const link = obj(obj(config.links)[choice.id]), picked = link.group && optionsOf(link).find((option) => option.selected);
        if (!picked || optionFor(choice, link, state.choices[choice.id]) === picked.id) return;
        const found = lookOf(picked, choice, visual.materials, link);
        if (found) choose(choice.id, sameColor(found, choice.id), 'estimate');
      });
      draw();
    }

    // ------------------------------------------------------------ controls
    const wait = h('div', 'fmv-wait'), ui = h('div', 'fmv-ui'), rail = h('div', 'fmv-rail'), said = h('div', 'fmv-said'), tools = h('div', 'fmv-tools'), looks = h('div', 'fmv-pop fmv-views'), bar = h('div', 'fmv-pick-bar'), tabs = h('div', 'fmv-tabs'), row = h('div', 'fmv-row'), goods = h('div', 'fmv-pop fmv-goods');
    wait.append(icon('cube'));
    const material = (id) => obj(obj(visual.materials)[id]), dark = () => el.hasAttribute('data-dark');
    const press = (parent, node, act) => { node.addEventListener('click', (event) => { event.stopPropagation(); act(); }); parent.append(node); return node; };
    const tip = (node, words) => { node.title = words; node.setAttribute('aria-label', words); return node; };
    const isHouse = !!visual.house || obj(obj(visual.scene).shape).type === 'house', isPhoto = !visual.house && obj(obj(visual.scene).shape).type === 'photo';
    // ---- layers, the last one put on at the top
    const nodes = new Map(), oldTop = layers.filter((layer) => layer.old).at(-1), stepped = show.layers && layers.length > 1;
    if (stepped) {
      finished().slice().reverse().forEach((id) => { const layer = layers.find((entry) => entry.id === id), node = h('button'); node.append(h('i'), h('span', '', layer.name)); tip(node, layer.name); nodes.set(id, press(rail, node, () => { if (tab.has(layer.choice)) current = layer.choice; command({ do: 'layers', show: id }, 'person'); if (!state.cut && !state.spread) command({ do: 'look', layer: id }); tapped({ layer: id }); })); });
      if (oldTop || isPhoto) { const node = h('button'), name = oldTop?.name || 'Today'; node.append(h('i'), h('span', '', name)); tip(node, name); nodes.set('before', press(rail, node, () => { command({ do: 'layers', show: 'before' }, 'person'); tapped({ layer: oldTop?.id || '' }); })); }
      ui.append(rail);
    }
    ui.append(said);
    // ---- play, cut open, pull apart, views
    const tool = {};
    if (show.layers && layers.filter((layer) => !layer.old).length > 2) tool.play = press(tools, tip(h('button'), 'Build it'), () => { if (state.playing) { stop(); draw(); } else command({ do: 'play' }, 'person'); });
    if (isHouse && show.layers && layers.length > 2) { tool.cut = press(tools, tip(h('button'), 'Cut open'), () => command({ do: 'cutaway', on: !state.cut }, 'person')); tool.cut.append(icon('cut')); tool.spread = press(tools, tip(h('button'), 'Pull apart'), () => command({ do: 'spread', on: !state.spread }, 'person')); tool.spread.append(icon('spread')); }
    if (show.views && views.length > 1) { tool.views = press(tools, tip(h('button'), 'Views'), () => { pop(goods, false); pop(looks); }); tool.views.append(icon('views')); }
    const seenFrom = new Map(views.map((entry) => { const node = h('button', '', entry.name); press(looks, node, () => { command({ do: 'look', view: entry.id }, 'person'); pop(looks, false); tapped({ view: entry.id }); }); return [entry.id, node]; }));
    if (tools.children.length) ui.append(tools, looks);
    // ---- what it is made of
    const choices = show.choices ? arr(set.choices).filter((choice) => choice.options.length > 1 || choice.options.some((ref) => arr(material(splitRef(ref).id).colors).length > 1)) : [], tab = new Map();
    if (choices.length && !choices.some((choice) => choice.id === current)) current = choices[0].id;
    if (choices.length > 1) { choices.forEach((choice) => tab.set(choice.id, press(tabs, h('button', '', choice.name), () => { current = choice.id; pop(goods, false); const layer = layers.find((entry) => entry.choice === choice.id); draw(); if (layer && !isHouse) command({ do: 'look', layer: layer.id }); }))); bar.append(tabs); }
    const pick = press(row, h('button', 'fmv-pick'), () => { pop(looks, false); pop(goods); }), dots = h('div', 'fmv-dots'), color = h('span', 'fmv-color'); row.append(dots, color); bar.append(row);
    if (choices.length) ui.append(goods, bar);
    const logoOf = (entry) => { const brand = obj(obj(visual.brands)[entry.brand]), src = dark() ? brand.logo_dark || '' : brand.logo || ''; return { name: brand.name || '', src }; };
    const mark = (entry) => { const { name, src } = logoOf(entry); if (!src) return name ? document.createTextNode(name) : null; const image = h('img'); image.src = src; image.alt = name; image.addEventListener('error', () => image.replaceWith(name)); return image; };
    /** A product's name without its maker's: the maker stands beside it, and what is left is what tells it from the next. */
    const called = (entry) => { const by = `${logoOf(entry).name} `, name = entry.name || ''; return by.length > 1 && name.toLowerCase().startsWith(by.toLowerCase()) && name.length > by.length + 1 ? name.slice(by.length) : name; };
    let drawn = '', filled = '';
    /** The products to pick from are drawn when somebody opens them: a picture of each is work the first picture
        should not wait for, nor the tray while it opens. */
    /** What can be picked: all of it, or where the estimate decides, what the estimate has (another product would show without its price). */
    function offered(choice) { const link = obj(obj(config.links)[choice.id]), kept = link.group && optionsOf(link).length ? choice.options.filter((ref) => optionFor(choice, link, ref)) : []; return kept.length ? kept : choice.options; }
    function fill() {
      const choice = choices.find((entry) => entry.id === current), key = `${current}|${dark()}|${choice ? offered(choice).length : 0}`; if (!choice || filled === key) return;
      filled = key; goods.replaceChildren(); [...new Set(offered(choice).map((ref) => splitRef(ref).id))].forEach((id) => { const item = material(id); if (!item.name) return; const card = tip(h('button'), item.name), face = h('em'); card.dataset.id = id; face.style.setProperty('--c', made.swatch(id)); const photo = item.photo?.image || (item.look?.type === 'image' && !item.look.tint ? item.look.image : ''); if (photo) face.style.backgroundImage = `url("${photo}")`; else setTimeout(() => { if (face.isConnected) face.style.backgroundImage = sample(id, 102, 64); }, samples.has(`${id}|102`) ? 0 : 240); const maker = h('small'), by = mark(item); if (by) maker.append(by); card.append(face, h('b', '', called(item)), maker); press(goods, card, () => { command({ do: 'choose', choice: choice.id, option: choice.options.find((ref) => splitRef(ref).id === id && splitRef(ref).color === splitRef(state.choices[choice.id]).color) || id }, 'person'); pop(goods, false); }); });
    }
    function drawChoice() {
      const choice = choices.find((entry) => entry.id === current); if (!choice) return;
      const now = splitRef(state.choices[choice.id]), entry = material(now.id), key = `${choice.id}|${now.id}|${dark()}|${offered(choice).length}`;
      if (drawn !== key) {
        drawn = key;
        pick.replaceChildren(h('span', '', called(entry))); tip(pick, entry.name || ''); const many = new Set(offered(choice).map((ref) => splitRef(ref).id)).size > 1;
        if (many) pick.append(icon('down')); pick.disabled = !many; pick.style.cursor = many ? '' : 'default'; pick.setAttribute('aria-expanded', String(goods.classList.contains('open')));
        dots.replaceChildren(); arr(entry.colors).forEach((option) => { const dot = tip(h('button'), option.name); dot.dataset.color = option.id; dot.style.setProperty('--c', option.hex); press(dots, dot, () => command({ do: 'choose', choice: choice.id, option: `${now.id}#${option.id}` }, 'person')); }); dots.hidden = arr(entry.colors).length < 2; color.hidden = dots.hidden;
      }
      [...dots.children].forEach((dot) => { const on = dot.dataset.color === now.color || (!now.color && dot === dots.firstChild); if (on && !dot.classList.contains('on')) reveal(dots, dot); dot.classList.toggle('on', on); dot.setAttribute('aria-pressed', String(on)); if (on) color.textContent = dot.getAttribute('aria-label') || ''; });
      if (goods.classList.contains('open')) fill();
      [...goods.children].forEach((card) => { card.classList.toggle('on', card.dataset.id === now.id); card.setAttribute('aria-pressed', String(card.dataset.id === now.id)); });
      tab.forEach((node, id) => { node.classList.toggle('on', id === current); node.setAttribute('aria-pressed', String(id === current)); });
    }
    const reveal = (box, node) => { const left = node.offsetLeft - box.offsetLeft - (box.clientWidth - node.offsetWidth) / 2; box.scrollLeft = left; faded(); };
    const faded = () => { dots.classList.toggle('more-l', dots.scrollLeft > 4); dots.classList.toggle('more-r', dots.scrollLeft + dots.clientWidth < dots.scrollWidth - 4); };
    dots.addEventListener('scroll', faded, { passive: true });
    /** Opens or closes a small panel; it leaves the way it came. */
    function pop(panel, on = !panel.classList.contains('open')) { panel.classList.toggle('open', on); if (panel === goods && on) drawChoice(); if (panel === goods) pick.setAttribute('aria-expanded', String(on)); if (panel === looks) tool.views?.classList.toggle('on', on); }
    const away = (event) => { if (!event.target.closest?.('.fmv-pop,.fmv-pick,.fmv-tools')) { pop(goods, false); pop(looks, false); } };
    el.addEventListener('pointerdown', away);
    el.addEventListener('keydown', (event) => { if (event.key === 'Escape' && el.querySelector('.fmv-pop.open')) { event.stopPropagation(); pop(goods, false); pop(looks, false); } });

    function draw() {
      nodes.forEach((node, id) => { const layer = layers.find((entry) => entry.id === id), old = id === 'before', on = old ? state.active === 'before' || (!!oldTop && state.layers.includes(oldTop.id)) : state.layers.includes(id); node.classList.toggle('in', on); node.classList.toggle('on', state.active === id); node.setAttribute('aria-pressed', String(state.active === id)); node.style.setProperty('--tint', tone(old ? refOf(oldTop) : refOf(layer))); });
      const active = nodes.get(state.active)?.getAttribute('aria-label') || (state.active ? layerName(state.active) : ''); if (active) said.textContent = active; said.classList.toggle('on', !!active); said.classList.toggle('alone', !stepped);
      if (tool.play && tool.play.dataset.is !== String(state.playing)) { tool.play.dataset.is = String(state.playing); tool.play.replaceChildren(icon(state.playing ? 'pause' : 'play')); tip(tool.play, state.playing ? 'Stop' : 'Build it'); }
      tool.play?.classList.toggle('on', state.playing); tool.cut?.classList.toggle('on', state.cut); tool.spread?.classList.toggle('on', state.spread);
      seenFrom.forEach((node, id) => node.classList.toggle('on', id === state.view));
      drawChoice(); place();
    }
    /** A piece of the material itself, for what nobody photographed; its color, for a dot. */
    const samples = new Map(), sampled = (ref, w, hgt) => { const key = `${ref}|${w}`; if (!samples.has(key) && view?.sample) { const got = view.sample(ref, w, hgt); if (got) samples.set(key, got); } return samples.get(key); };
    const sample = (ref, w, hgt) => { const got = sampled(ref, w, hgt); return got ? `url("${got.image}")` : ''; };
    const tone = (ref) => (arr(material(splitRef(ref).id).colors).length || !ref ? made.swatch(ref) : sampled(ref, 102, 64)?.hex || made.swatch(ref));
    const refOf = (layer) => (layer ? layer.choice ? state.choices[layer.choice] : layer.material : '') || '';
    /** The controls keep a readable size however far the slide is scaled, and lay themselves out by their own width. */
    function place() {
      const w = el.clientWidth, tall = el.clientHeight; if (!w || !tall) return;
      // While a slide is made its size on the screen is only how far it is zoomed: the view is laid out as it will be shown.
      const scale = opts.authoring ? 1 : el.getBoundingClientRect().width / w || 1, k = Math.min(2, Math.max(1, scale)) / scale, W = w / k, H = tall / k, narrow = W < 560 || H - (choices.length ? 56 : 0) < 60 + nodes.size * 31;
      ui.hidden = W < 230 || H < 150; ui.style.width = `${W}px`; ui.style.height = `${H}px`; ui.style.transform = `scale(${k})`; ui.classList.toggle('narrow', narrow); ui.classList.toggle('low', H < 330);
      if (ui.hidden) { view?.inset({}); return; }
      const under = choices.length ? bar.offsetHeight + 10 : 0; ui.style.setProperty('--under', `${under + 6}px`); ui.style.setProperty('--goods', `${under + 6}px`); faded();
      view?.inset({ left: stepped && !narrow ? Math.min(W * .34, rail.offsetWidth + 14) * k : 0, right: 0, top: tools.children.length ? (narrow ? 44 : 20) * k : 0, bottom: (under + (stepped && narrow ? 50 : 0)) * k });
    }
    const layerName = (id) => layers.find((layer) => layer.id === id)?.name || '';
    function tapped(what) {
      emit({ type: 'tap', ...what, name: layerName(what.layer) });
      const tap = arr(config.taps).find((entry) => (entry.part && entry.part === what.part) || (entry.view && entry.view === what.view) || (entry.layer && entry.layer === what.layer));
      if (tap && !opts.authoring) emit({ type: 'action', action: tap.action });
    }

    // ------------------------------------------------------------- picture
    /** Something in the picture was touched: it turns to face whoever is looking. */
    function touched(event) {
      // The same thing again, or nothing at all: back to how the slide shows it.
      const what = event.part || event.face || event.wall || event.layer || '';
      if (event.type === 'missed' || (what && what === turned)) { if (turned || event.type !== 'missed') { stop(); if (!stepped) state.active = ''; home(); draw(); } return; }
      const layer = layers.find((entry) => entry.id === event.layer); if (event.layer) state.active = event.layer; if (layer?.choice && choices.some((choice) => choice.id === layer.choice)) current = layer.choice;
      const surface = event.face || event.wall;
      if (state.cut && surface && surface !== view.opened()) cutaway(surface); else if (event.part || surface || event.layer) { turned = what; soft(true); view.look(event.part ? { part: event.part } : event.face ? { face: event.face } : event.wall ? { wall: event.wall } : { layer: event.layer }); }
      stop(); draw(); tapped(event);
    }
    async function open() {
      if (view || gone) { view?.resume(); return; }
      waiting ||= engine(visual).then(async (kind) => {
        if (gone) return;
        const next = kind.create(stage, { visual, reduced: opts.reduced }); await next.ready; if (gone) { next.destroy(); return; }
        view = next; drawn = filled = ''; tune(el); place();
        Object.entries(state.choices).forEach(([choice, ref]) => view.choose(choice, ref));
        view.showLayers(state.layers, true); view.look(views.find((entry) => entry.id === state.view), true);
        if (start.show === 'cutaway') { const face = view.cutaway(true, true); state.cut = !!face; if (face) view.look({ face }, true); }
        view.on((event) => { if (event.type === 'tap' || event.type === 'missed') touched(event); else if (event.type === 'moved') { turned ||= 'by hand'; emit({ type: 'turned' }); } });
        view.canvas.style.touchAction = scrolls() ? 'pan-y' : 'none';
        draw(); requestAnimationFrame(() => el.classList.add('ready')); emit({ type: 'ready' });
      }).catch((error) => { waiting = null; if (!gone) { wait.remove(); el.append(h('div', 'fmv-none', error?.constructor === Error ? error.message : 'This cannot be shown here.')); } });
      await waiting;
    }
    /** On a page that scrolls, up and down stays the page's. */
    function scrolls() { for (let node = el.parentElement; node; node = node.parentElement) { const style = getComputedStyle(node); if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 8) return true; } const page = document.scrollingElement; return !!page && page.scrollHeight > page.clientHeight + 8 && getComputedStyle(document.body).overflowY !== 'hidden'; }
    // The sides of the picture are left to the page, so a finger can still go to the next slide.
    for (const side of ['l', 'r']) { const edge = h('div', `fmv-edge ${side}`); edge.addEventListener('click', (event) => { const hit = view?.hit(event.clientX, event.clientY); if (hit) touched({ type: 'tap', ...hit }); }); el.append(edge); }
    stage.setAttribute('data-fmdp-no-swipe', ''); ui.querySelectorAll('.fmv-dots,.fmv-tabs,.fmv-goods').forEach((node) => node.setAttribute('data-fmdp-no-swipe', ''));
    el.append(wait, ui);
    const seen = new IntersectionObserver((entries) => { if (entries.at(-1).isIntersecting) open(); else { stop(); view?.pause(); } }, { rootMargin: '80px' });
    const size = new ResizeObserver(() => { place(); view?.resize(); });
    seen.observe(el); size.observe(el);
    draw();
    return {
      element: el, command, follow, open, state: () => JSON.parse(JSON.stringify(state)), picture: (w, hgt, type) => view?.picture(w, hgt, type) || '', view: () => view,
      pause: () => { stop(); view?.pause(); }, resume: () => { tune(el); place(); view?.resume(); },
      destroy() { gone = true; stop(); seen.disconnect(); size.disconnect(); view?.destroy(); el.remove(); }
    };
  }

  // -------------------------------------------------------------- a still
  const stills = new Map();
  /** One picture of what a set starts as, for a PDF, a list of slides or a page picture. The same set is drawn once. */
  function still(asked2, config, w, hgt) {
    // A printed page carries its pictures with it.
    const held = root.__fmvPictures, visual = held ? JSON.parse(JSON.stringify(asked2), (key, value) => (typeof value === 'string' && Object.prototype.hasOwnProperty.call(held, value) ? held[value] : value)) : asked2;
    const key = JSON.stringify([visual, obj(config).start || null, w, hgt]); if (stills.has(key)) return stills.get(key);
    if (stills.size > 24) stills.delete(stills.keys().next().value);
    const asked = (async () => {
      const kind = await engine(visual), host = h('div'); Object.assign(host.style, { position: 'fixed', left: '-9999px', top: '0', width: `${w}px`, height: `${hgt}px`, visibility: 'hidden' }); document.body.append(host);
      let view = null; try { view = kind.create(host, { visual, reduced: true }); await view.ready; plan(visual, config).dress(view); await view.loaded?.(); const k = Math.min(2, 1800 / Math.max(w, hgt)); return view.picture(Math.round(w * k), Math.round(hgt * k)); } finally { view?.destroy(); host.remove(); }
    })();
    asked.catch(() => stills.delete(key)); stills.set(key, asked); return asked;
  }
  function drawStill(host, visual, config) {
    styles(host.ownerDocument); host.replaceChildren(); const el = h('div', 'fmv'); host.append(el); if (getComputedStyle(host).position === 'static') host.style.position = 'relative'; tune(el);
    if (!obj(visual).set?.layers) return Promise.resolve();
    const w = Math.max(80, host.clientWidth || 560), hgt = Math.max(60, host.clientHeight || 360), made = plan(visual, config);
    return still(visual, config, w, hgt).then((src) => new Promise((resolve) => { const image = h('img', 'fmv-still'); image.alt = made.set.name || ''; image.onload = image.onerror = resolve; image.src = src; el.append(image); })).then(() => {
      if (!['cutaway', 'layers'].includes(made.start.show) || w < 340 || obj(config).show?.layers === false) return;
      const names = h('div', 'fmv-names'); made.finished().slice().reverse().forEach((id) => { const layer = made.layers.find((entry) => entry.id === id), line = h('span', '', layer.name); line.style.setProperty('--tint', made.swatch(layer.choice ? made.choices[layer.choice] : layer.material)); names.append(line); }); el.append(names);
    }).catch(() => { el.replaceChildren(h('div', 'fmv-none', made.set.name || '')); });
  }

  /** The bundle, for a page the server did not fill (a new widget in the editor). */
  const fetched = new Map();
  const bundle = (orgId, id) => { const path = `/v1/visuals/organizations/${encodeURIComponent(orgId)}/sets/${encodeURIComponent(id)}`; if (!fetched.has(path)) { const asked = (root.PlatformAPI?.fetch || root.fetch)(path, { credentials: 'same-origin' }).then(async (response) => { if (!response.ok) throw new Error('This visualization is no longer there.'); return (await response.json()).visual; }); asked.catch(() => fetched.delete(path)); fetched.set(path, asked); } return fetched.get(path); };

  function register(widgets) {
    if (!widgets || widgets.get('doc.visual')) return;
    const interactive = (el, ctx) => {
      el.textContent = '';
      const config = obj(ctx.config), frame = h('div'); frame.dataset.fmdpCommands = ''; Object.assign(frame.style, { position: 'relative', width: '100%', height: '100%', minHeight: '120px' });
      el.appendChild(frame);
      let live = null, gone = false, last = null;
      const send = (name, detail) => frame.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }));
      let seen = false;
      const start = (visual) => {
        if (gone) return;
        // Before it was ever looked at there is nothing on its canvas: a small picture of the slide asks for one.
        frame.fmPicture = (w, hgt) => (seen ? null : still(visual, config, w, hgt));
        live = mount(frame, { visual, config, authoring: ctx.authoring, reduced: !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches, onEvent(event) {
          if (event.type === 'action') send('fmdp:action', event.action);
          else if (event.type === 'input') send('fmdp:input', event.input);
          else if (event.type === 'tap') send('fmdp:activity', { type: 'visual', what: event.layer || event.part || event.view || '' });
          else if (event.type === 'choice') send('fmdp:activity', { type: 'visual', what: event.choice, value: event.option });
        } });
        if (last) live.follow(last);
      };
      const page = el.closest('.fmdoc-page'), hide = () => live?.pause(), see = () => { seen = true; live?.resume(); };
      page?.addEventListener('fmdp:hidden', hide); page?.addEventListener('fmdp:shown', see);
      frame.addEventListener('fmdp:command', (event) => live?.command(event.detail, 'tap'));
      frame.addEventListener('fmdp:state', (event) => { last = event.detail; live?.follow(last); });
      if (ctx.data?.set) start(ctx.data);
      else if (config.set && ctx.api?.orgId) bundle(ctx.api.orgId, config.set).then(start, (error) => { frame.replaceChildren(h('div', 'fmv-none', error.message)); });
      else start({});
      return { destroy() { gone = true; page?.removeEventListener('fmdp:hidden', hide); page?.removeEventListener('fmdp:shown', see); live?.destroy(); } };
    };
    widgets.register({
      id: 'doc.visual', version: 1, title: '3D and layers', icon: 'fa-cube', category: 'media', configPanel: [],
      defaults: { config: { set: 'roof_layers' }, frame: { w: 560, h: 360 } },
      renderInteractive: interactive,
      renderStatic(el, ctx) {
        const config = obj(ctx.config), put = (visual) => { const frame = h('div'); Object.assign(frame.style, { position: 'relative', width: '100%', height: '100%', minHeight: '120px' }); el.replaceChildren(frame); return drawStill(frame, visual, config); };
        return ctx.data?.set ? put(ctx.data) : config.set && ctx.api?.orgId ? bundle(ctx.api.orgId, config.set).then(put, () => undefined) : undefined;
      }
    });
  }
  root.FMVisuals = { mount, still, register, lookOf, COMMANDS };
  if (root.FMDocWidgets) register(root.FMDocWidgets);
})(typeof globalThis !== 'undefined' ? globalThis : this);
