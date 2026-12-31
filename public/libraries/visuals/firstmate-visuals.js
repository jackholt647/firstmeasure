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
    { do: 'reset', name: 'Start again', fields: [] }
  ];

  const base = document.currentScript?.src || '';
  const scripts = new Map();
  const load = (path) => { const src = new URL(path, base || root.location.href).href; if (!scripts.has(src)) scripts.set(src, new Promise((resolve, reject) => { const tag = document.createElement('script'); tag.src = src; tag.onload = resolve; tag.onerror = () => { scripts.delete(src); tag.remove(); reject(new Error('It could not be loaded.')); }; document.head.appendChild(tag); })); return scripts.get(src); };
  /** The 3D code, only when a visualization is about to be seen. Kept with FirstMate's own files, so it works offline. */
  const engine = async () => { if (!root.THREE) await load('vendor/three-r128.min.js'); if (!root.FMVisualEngine) await load('visual-engine.js'); return root.FMVisualEngine; };

  const CSS = `
.fmv{position:absolute;inset:0;overflow:hidden;font-family:inherit;color:#1b2430}
.fmv-view{position:absolute;inset:0}
.fmv-layers{position:absolute;left:10px;top:10px;bottom:10px;display:flex;flex-direction:column;justify-content:center;gap:4px;pointer-events:none}
.fmv-layers button,.fmv-views button{pointer-events:auto;border:0;border-radius:9px;padding:7px 11px;background:rgba(255,255,255,.86);color:inherit;font:600 11px/1.2 inherit;text-align:left;cursor:pointer;opacity:.62;transition:opacity .2s,background .2s,transform .2s}
.fmv-layers button[aria-pressed=true]{opacity:1}
.fmv-layers button.on,.fmv-views button.on{background:var(--fm-primary,#2563eb);color:#fff;opacity:1}
.fmv-views{position:absolute;right:10px;top:10px;display:flex;gap:4px}
.fmv-choices{position:absolute;left:50%;bottom:10px;transform:translateX(-50%);max-width:calc(100% - 20px);display:flex;flex-direction:column;align-items:center;gap:6px}
.fmv-row{display:flex;gap:6px;max-width:100%;overflow-x:auto;padding:5px;border-radius:14px;background:rgba(255,255,255,.86);scrollbar-width:none}
.fmv-dot{flex:none;width:30px;height:30px;border-radius:50%;border:2px solid transparent;background-clip:content-box;padding:2px;cursor:pointer}
.fmv-dot[aria-pressed=true]{border-color:var(--fm-primary,#2563eb)}
.fmv-name{flex:none;border:0;border-radius:9px;padding:7px 11px;background:transparent;color:inherit;font:600 11px/1.2 inherit;cursor:pointer;white-space:nowrap}
.fmv-name[aria-pressed=true]{background:rgba(20,28,40,.1)}
.fmv-none{position:absolute;inset:0;display:grid;place-items:center;font:600 12px/1.4 inherit;color:#667085;text-align:center;padding:12px}
@media (prefers-reduced-motion:reduce){.fmv *{transition:none!important}}`;
  function styles(doc) { if (doc.getElementById('fmv-styles')) return; const style = doc.createElement('style'); style.id = 'fmv-styles'; style.textContent = CSS; doc.head.appendChild(style); }

  function mount(host, options) {
    const opts = Object.assign({}, options || {}), config = obj(opts.config), visual = obj(opts.visual), set = obj(visual.set), start = Object.assign({}, obj(set.start), obj(config.start));
    styles(host.ownerDocument);
    const el = h('div', 'fmv'), stage = h('div', 'fmv-view');
    el.append(stage); host.appendChild(el);
    if (!set.layers) { el.append(h('div', 'fmv-none', 'Choose a visualization')); return { command() {}, destroy: () => el.remove(), state: () => ({}) }; }

    const layers = arr(set.layers), show = Object.assign({ choices: true, layers: true, views: true }, obj(config.show));
    const views = [...arr(set.views), ...arr(obj(visual.scene).views)].filter((view, index, all) => all.findIndex((other) => other.id === view.id) === index);
    const finished = () => layers.filter((layer) => !layer.old).map((layer) => layer.id), before = () => layers.filter((layer) => layer.old).map((layer) => layer.id);
    const from = { finished, layers: () => finished().slice(0, 1), before: () => (before().length ? before() : finished()) };
    const state = { choices: {}, layers: (from[start.show] || finished)(), active: '', view: start.view || '' };
    arr(set.choices).forEach((choice) => { state.choices[choice.id] = obj(start.choices)[choice.id] || choice.start || full(choice.options[0]); });
    let view = null, gone = false, timer = null, waiting = null;

    /** `material` alone means its first color. */
    function full(ref) { const { id, color } = splitRef(ref); return id ? `${id}#${color || obj(arr(obj(obj(visual.materials)[id]).colors)[0]).id || ''}`.replace(/#$/, '') : ''; }
    const emit = (event) => { try { opts.onEvent?.(event); } catch (e) { /* host callback */ } };
    const stop = () => { clearTimeout(timer); timer = null; };
    const upTo = (id) => { const at = finished().indexOf(id); return at < 0 ? [id] : finished().slice(0, at + 1); };

    function command(input, by) {
      const ask = obj(input);
      if (ask.do !== 'play') stop();
      if (ask.do === 'look') { state.view = ask.view || ''; view?.look(ask.view ? views.find((entry) => entry.id === ask.view) : ask); }
      else if (ask.do === 'choose') choose(ask.choice, full(ask.option), by);
      else if (ask.do === 'layers') { const wanted = ask.show; layersTo(Array.isArray(wanted) ? wanted : wanted === 'none' ? [] : from[wanted] && wanted !== 'layers' ? from[wanted]() : upTo(wanted), typeof wanted === 'string' && !from[wanted] ? wanted : ''); }
      else if (ask.do === 'step') { const all = finished(), at = all.filter((id) => state.layers.includes(id)).length + (Number(ask.by) || 1), next = Math.max(1, Math.min(all.length, at)); layersTo(all.slice(0, next), all[next - 1]); }
      else if (ask.do === 'play') play();
      else if (ask.do === 'spread') view?.spread(ask.on !== false);
      else if (ask.do === 'reset') { layersTo((from[start.show] || finished)(), ''); view?.spread(false); state.view = start.view || ''; view?.look(views.find((entry) => entry.id === start.view)); }
      draw();
    }
    function layersTo(ids, active) { state.layers = layers.filter((layer) => ids.includes(layer.id)).map((layer) => layer.id); state.active = active || ''; view?.showLayers(state.layers); }
    /** What was there before, then each layer settling into place. */
    function play() {
      stop();
      const all = finished(), wait = opts.reduced ? 0 : 900; let at = 0;
      layersTo(before(), '');
      const next = () => { if (gone) return; at += 1; layersTo(all.slice(0, at), all[at - 1]); draw(); timer = at < all.length ? setTimeout(next, wait) : null; };
      timer = setTimeout(next, before().length ? wait : 60);
    }
    function choose(choice, ref, by) {
      if (!choice || !ref || state.choices[choice] === ref) return;
      state.choices[choice] = ref; view?.choose(choice, ref);
      if (by !== 'person') return;
      emit({ type: 'choice', choice, option: ref });
      const link = obj(obj(config.links)[choice]), option = link.group ? optionFor(link, ref) : '';
      if (option) emit({ type: 'input', input: { type: 'choice', group: link.group, option } });
    }
    /** The estimate's option a material stands for, and the material an option stands for: named in the link, else by its names. */
    let groups = [];
    const optionsOf = (link) => arr(groups.find((group) => group.id === link.group)?.options);
    const optionFor = (link, ref) => Object.entries(obj(link.options)).find(([, material]) => splitRef(material).id === splitRef(ref).id)?.[0] || optionsOf(link).find((option) => matches(option, splitRef(ref).id))?.id || '';
    function matches(option, id) { const entry = obj(obj(visual.materials)[id]), title = plain(option.title); return !!title && [entry.name, ...arr(entry.matches)].map(plain).some((name) => name && (title.includes(name) || name.includes(title))); }
    /** Another part of the slide changed the estimate: the picture follows. */
    function follow(live) {
      groups = arr(obj(live).groups);
      arr(set.choices).forEach((choice) => {
        const link = obj(obj(config.links)[choice.id]), picked = link.group && optionsOf(link).find((option) => option.selected);
        if (!picked || optionFor(link, state.choices[choice.id]) === picked.id) return;
        const named = obj(link.options)[picked.id], found = named || choice.options.find((ref) => matches(picked, splitRef(ref).id));
        if (found) choose(choice.id, full(found), 'estimate');
      });
      draw();
    }

    // ------------------------------------------------------------ controls
    const list = h('div', 'fmv-layers'), looks = h('div', 'fmv-views'), picks = h('div', 'fmv-choices');
    if (show.layers && layers.length > 1) el.append(list);
    if (show.views && views.length) el.append(looks);
    if (show.choices && arr(set.choices).length) el.append(picks);
    const button = (parent, cls, label, on, press) => { const node = h('button', cls, label); node.classList.toggle('on', !!on); node.setAttribute('aria-pressed', String(!!on)); node.addEventListener('click', (event) => { event.stopPropagation(); press(); }); parent.append(node); return node; };
    function draw() {
      list.replaceChildren(); looks.replaceChildren(); picks.replaceChildren();
      layers.filter((layer) => !layer.old).slice().reverse().forEach((layer) => { const node = button(list, '', layer.name, state.active === layer.id, () => { command({ do: 'layers', show: layer.id }); command({ do: 'look', layer: layer.id }); tapped({ layer: layer.id }); }); node.setAttribute('aria-pressed', String(state.layers.includes(layer.id))); });
      views.forEach((entry) => button(looks, '', entry.name, state.view === entry.id, () => { command({ do: 'look', view: entry.id }); tapped({ view: entry.id }); }));
      arr(set.choices).forEach((choice) => {
        const now = splitRef(state.choices[choice.id]), entry = obj(obj(visual.materials)[now.id]);
        if (choice.options.length > 1) { const row = h('div', 'fmv-row'); choice.options.forEach((ref) => { const id = splitRef(ref).id, material = obj(obj(visual.materials)[id]); if (material.name) button(row, 'fmv-name', material.name, now.id === id, () => command({ do: 'choose', choice: choice.id, option: ref }, 'person')); }); picks.append(row); }
        if (arr(entry.colors).length > 1) { const row = h('div', 'fmv-row'); entry.colors.forEach((color) => { const dot = button(row, 'fmv-dot', undefined, now.color === color.id, () => command({ do: 'choose', choice: choice.id, option: `${now.id}#${color.id}` }, 'person')); dot.style.backgroundColor = color.hex; dot.title = color.name; dot.setAttribute('aria-label', color.name); }); picks.append(row); }
      });
    }
    const layerName = (id) => layers.find((layer) => layer.id === id)?.name || '';
    function tapped(what) {
      emit({ type: 'tap', ...what, name: layerName(what.layer) });
      const tap = arr(config.taps).find((entry) => (entry.part && entry.part === what.part) || (entry.view && entry.view === what.view) || (entry.layer && entry.layer === what.layer));
      if (tap && !opts.authoring) emit({ type: 'action', action: tap.action });
    }

    // ------------------------------------------------------------- picture
    async function open() {
      if (view || gone) { view?.resume(); return; }
      waiting ||= engine().then((made) => {
        if (gone) return;
        view = made.create(stage, { visual, reduced: opts.reduced });
        Object.entries(state.choices).forEach(([choice, ref]) => view.choose(choice, ref));
        view.showLayers(state.layers, true); view.look(views.find((entry) => entry.id === state.view), true);
        view.on((event) => { if (event.type !== 'tap') { emit({ type: 'turned' }); return; } if (event.layer) state.active = event.layer; if (event.part || event.face || event.layer) view.look(event.part ? { part: event.part } : event.face ? { face: event.face } : { layer: event.layer }); draw(); tapped(event); });
        emit({ type: 'ready' });
      }).catch((error) => { waiting = null; if (!gone) stage.replaceChildren(h('div', 'fmv-none', error?.message || 'This cannot be shown here.')); });
      await waiting;
    }
    const seen = new IntersectionObserver((entries) => { if (entries.at(-1).isIntersecting) open(); else view?.pause(); }, { rootMargin: '80px' });
    const size = new ResizeObserver(() => view?.resize());
    seen.observe(el); size.observe(stage);
    draw();
    return {
      element: el, command, follow, open, state: () => JSON.parse(JSON.stringify(state)), picture: (w, hgt) => view?.picture(w, hgt) || '',
      pause: () => { stop(); view?.pause(); }, resume: () => view?.resume(),
      destroy() { gone = true; stop(); seen.disconnect(); size.disconnect(); view?.destroy(); el.remove(); }
    };
  }

  /** The bundle, for a page the server did not fill (a new widget in the editor). */
  const fetched = new Map();
  const bundle = (orgId, id) => { const path = `/v1/visuals/organizations/${encodeURIComponent(orgId)}/sets/${encodeURIComponent(id)}`; if (!fetched.has(path)) { const asked = (root.PlatformAPI?.fetch || root.fetch)(path, { credentials: 'same-origin' }).then(async (response) => { if (!response.ok) throw new Error('This visualization is no longer there.'); return (await response.json()).visual; }); asked.catch(() => fetched.delete(path)); fetched.set(path, asked); } return fetched.get(path); };

  function register(widgets) {
    if (!widgets || widgets.get('doc.visual')) return;
    const interactive = (el, ctx) => {
      el.textContent = '';
      const config = obj(ctx.config), frame = h('div'); frame.dataset.fmdpCommands = ''; frame.setAttribute('data-fmdp-no-swipe', ''); Object.assign(frame.style, { position: 'relative', width: '100%', height: '100%', minHeight: '120px' });
      el.appendChild(frame);
      let live = null, gone = false, last = null;
      const send = (name, detail) => frame.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }));
      const start = (visual) => {
        if (gone) return;
        live = mount(frame, { visual, config, authoring: ctx.authoring, reduced: !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches, onEvent(event) {
          if (event.type === 'action') send('fmdp:action', event.action);
          else if (event.type === 'input') send('fmdp:input', event.input);
          else if (event.type === 'tap') send('fmdp:activity', { type: 'visual', what: event.layer || event.part || event.view || '' });
          else if (event.type === 'choice') send('fmdp:activity', { type: 'visual', what: event.choice, value: event.option });
        } });
        if (last) live.follow(last);
      };
      const page = el.closest('.fmdoc-page'), hide = () => live?.pause(), see = () => live?.resume();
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
      renderInteractive: interactive, renderStatic: interactive
    });
  }
  root.FMVisuals = { mount, register, COMMANDS };
  if (root.FMDocWidgets) register(root.FMDocWidgets);
})(typeof globalThis !== 'undefined' ? globalThis : this);
