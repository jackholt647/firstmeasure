/**
 * FMVisualSettings: what one visualization on a slide shows, set by pointing at it (docs/architecture/presentation-visuals.md,
 * "Settings"). A small live picture of the same thing sits on top: turn it, open it up, choose a color, and "Start here"
 * keeps that; tap a layer or a part and say what that tap does. Under it: which set, what is on the picture, and which
 * of the estimate's selections each choice follows, with a mark on an option that has no look yet.
 *
 *   const settings = FMVisualSettings.mount({ config, orgId, groups, onChange(config), actionField, onBuild(setId) });
 *   host.append(settings.element); settings.update({ config, groups }); settings.destroy();
 */
(function (root) {
  'use strict';
  const arr = (value) => (Array.isArray(value) ? value : []);
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const text = (value) => String(value ?? '').trim();
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const lt = (key, fallback, values) => { const said = root.PlatformLanguage?.text?.('visuals', key, fallback, values) ?? fallback; return values ? said.replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : said; };
  const el = (tag, cls, label) => { const node = document.createElement(tag); if (cls) node.className = cls; if (label !== undefined) node.textContent = label; if (tag === 'button') node.type = 'button'; return node; };
  const icon = (name) => { const node = el('i', `fas ${name}`); node.setAttribute('aria-hidden', 'true'); return node; };

  const CSS = `
.fmvs{display:flex;flex-direction:column;gap:14px;min-width:0;padding:2px 0 14px;color:var(--fm-text,#101828);font:500 12.5px/1.35 inherit}
.fmvs-live{position:relative;aspect-ratio:16/11;border-radius:12px;overflow:hidden;background:linear-gradient(180deg,#eef2f7,#dfe5ec)}
.fmvs .fmvs-start{position:absolute;left:50%;bottom:10px;translate:-50% 0;z-index:3;min-height:32px;padding:0 14px;border:0;border-radius:16px;background:var(--fm-primary,#2563eb);color:var(--on-primary,#fff);font:700 12px/1 inherit;font-family:inherit;box-shadow:0 8px 20px rgba(16,24,40,.24);cursor:pointer;transition:opacity .18s,translate .18s}
.fmvs .fmvs-start.away{opacity:0;translate:-50% 10px;pointer-events:none}
.fmvs-row{display:flex;align-items:center;gap:8px;min-width:0;min-height:34px}
.fmvs-row>span:first-child{flex:1 1 auto;min-width:0;max-width:62%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmvs-row>strong{flex:1;min-width:0;font-size:13.5px;font-weight:800;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmvs .fmvs-ib{flex:none;display:grid;place-items:center;width:34px;height:34px;padding:0;border:0;border-radius:9px;background:transparent;color:var(--fm-text-2,#475467);font-size:13px;cursor:pointer}
.fmvs .fmvs-ib:hover{background:var(--fm-surface-3,#f2f4f7);color:inherit}
.fmvs-title{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:800;color:var(--fm-text-2,#475467)}
.fmvs-part{display:flex;flex-direction:column;gap:6px}
.fmvs-chips{display:flex;flex-wrap:wrap;gap:6px}
.fmvs .fmvs-chip{min-height:30px;padding:0 12px;border:1px solid var(--fm-border,#e4e7ec);border-radius:15px;background:transparent;color:var(--fm-text-3,#667085);font:700 12px/1 inherit;font-family:inherit;cursor:pointer;transition:background .14s,color .14s,border-color .14s}
.fmvs .fmvs-chip[aria-pressed=true]{border-color:transparent;background:color-mix(in srgb,var(--primary-readable,var(--fm-primary,#2563eb)) 13%,transparent);color:var(--primary-readable,var(--fm-primary,#2563eb))}
.fmvs select{flex:1 1 44%;min-width:0;min-height:34px;padding:0 8px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);color:inherit;font:600 12.5px/1.2 inherit;font-family:inherit}
.fmvs .fmvs-look{display:flex;align-items:center;gap:9px;width:100%;min-height:34px;padding:3px 6px;border:0;border-radius:9px;background:none;color:inherit;font:600 12.5px/1.25 inherit;font-family:inherit;text-align:left;cursor:pointer}
.fmvs .fmvs-look:hover{background:var(--fm-surface-3,#f2f4f7)}
.fmvs-look span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmvs-look small{flex:0 1 auto;max-width:46%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--fm-text-3,#667085);font-size:11.5px}
.fmvs-look b{flex:none;display:grid;place-items:center;width:24px;height:24px;border-radius:50%;box-shadow:inset 0 0 0 1px rgba(16,24,40,.14);font-size:10px}
.fmvs-look.none b{box-shadow:none;border:1.5px dashed var(--fm-warning,#b54708);box-sizing:border-box;color:var(--fm-warning,#b54708)}
.fmvs-look.none small{color:var(--fm-warning,#b54708);font-weight:700}
.fmvs :is(button,select):focus-visible{outline:2px solid var(--primary-readable,var(--fm-primary,#2563eb));outline-offset:1px}
.fmvs-tap{display:flex;flex-direction:column;gap:6px;padding:0}
.fmvs-hint{color:var(--fm-text-3,#667085);font-size:12px}
@media (prefers-reduced-motion:reduce){.fmvs *{transition:none!important}}`;
  function styles() { if (document.getElementById('fmvs-styles')) return; const style = document.createElement('style'); style.id = 'fmvs-styles'; style.textContent = CSS; document.head.appendChild(style); }

  /** Until the slide editor hands in its own: the actions a tap can have, each with what it needs. */
  function plainAction(action, onChange) {
    const select = el('select'), actions = arr(root.FMPresentActions?.ACTIONS).filter((entry) => !Object.values(obj(entry.fields)).some((field) => field.required));
    select.append(new Option(lt('tap_nothing', 'Only shows it'), ''), ...actions.map((entry) => new Option(entry.name, entry.type)));
    select.value = text(obj(action).type); select.addEventListener('change', () => onChange(select.value ? { type: select.value } : null));
    return select;
  }
  const thingOf = (tap) => (tap.layer ? 'layer' : tap.part ? 'part' : 'view');

  function mount(options) {
    styles();
    const opts = obj(options), library = root.FMVisualLibrary.of(opts.orgId), box = el('div', 'fmvs');
    let config = obj(opts.config), groups = arr(opts.groups), visual = null, live = null, tapped = null, gone = false, loading = '';
    const picture = el('div', 'fmvs-live'), start = el('button', 'fmvs-start away', lt('settings_start', 'Start here')), body = el('div', 'fmvs-part');
    body.style.gap = '16px'; picture.append(start); box.append(picture, body);
    box.dataset.fmvs = '';

    const change = (next) => { config = Object.fromEntries(Object.entries({ ...config, ...next }).filter(([, value]) => value !== undefined)); opts.onChange?.(config); draw(); };
    /** What the picture shows now, as a start. */
    function shown() {
      const state = live?.state?.() || {}, layers = arr(obj(obj(visual).set).layers), done = layers.filter((layer) => !layer.old).map((layer) => layer.id), before = layers.filter((layer) => layer.old).map((layer) => layer.id), now = arr(state.layers);
      const show = state.cut ? 'cutaway' : same(now, done) ? 'finished' : before.length && same(now, before) ? 'before' : now.filter((id) => done.includes(id)).at(-1) || 'layers';
      const camera = turned ? root.FMVisualLibrary.cameraOf(live) : null;
      return { show, choices: obj(state.choices), ...(camera ? { camera } : state.view ? { view: state.view } : {}) };
    }
    let turned = false;
    function compare() {
      if (!live) return;
      const now = shown(), was = began;
      start.classList.toggle('away', same({ ...now, camera: undefined }, { ...was, camera: undefined }) && !turned);
    }
    let began = {};
    start.addEventListener('click', () => { const next = shown(); began = { ...next }; turned = false; compare(); change({ start: next }); });

    async function load() {
      const id = text(config.set);
      if (!id || loading === id) return;
      loading = id; tapped = null;
      live?.destroy(); live = null;
      try { visual = await library.set(id); } catch (error) { visual = null; }
      if (gone || loading !== id) return;
      if (visual && root.FMVisuals) {
        live = root.FMVisuals.mount(picture, { visual, config, authoring: true, reduced: !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches, onEvent(event) {
          if (event.type === 'turned') turned = true;
          if (event.type === 'tap') { tapped = event.layer ? { layer: event.layer } : event.part ? { part: event.part } : event.view ? { view: event.view } : null; draw(); }
          if (event.type === 'ready') { began = shown(); }
          setTimeout(compare, 0);
        } });
        live.follow?.({ groups });
        began = shown(); turned = false; compare();
        picture.append(start);
      }
      draw();
    }
    const nameOf = (tap) => {
      const set = obj(obj(visual).set), kind = thingOf(tap), id = tap[kind];
      const list = kind === 'layer' ? set.layers : kind === 'part' ? obj(obj(visual).scene).parts : [...arr(set.views), ...arr(obj(obj(visual).scene).views)];
      return arr(list).find((entry) => entry.id === id)?.name || id;
    };
    const chip = (name, on, press) => { const node = el('button', 'fmvs-chip', name); node.setAttribute('aria-pressed', String(on)); node.addEventListener('click', press); return node; };
    const part = (title, ...children) => { const node = el('div', 'fmvs-part'); if (title) node.append(el('div', 'fmvs-title', title)); node.append(...children.filter(Boolean)); return node; };

    function pickSet(anchor) {
      root.FMPicker.choose(anchor, { title: lt('settings_choose_set', 'Show'), recentKey: 'presentation', width: 360, items: () => library.rows(['visual_set']).then((rows) => ({ ...rows, items: rows.items.map((row) => ({ ...row, icon: 'fa-cube', selected: row.id === config.set, paint: (stage) => still(stage, row) })) })), groups: [{ id: 'three_d', name: '3D', kinds: ['visual_set'] }],
        async onPick(row) { if (row.id === config.set) return; const next = await library.set(row.id).catch(() => null); change({ set: row.id, start: undefined, taps: undefined, links: next ? root.FMVisualLibrary.links(next, groups) : undefined }); load(); } });
    }
    async function still(stage, row) { const url = await library.still(row); if (!url || !stage.isConnected) return; const img = el('img'); img.alt = ''; img.src = url; stage.replaceChildren(img); }

    /** Every option of the selection a choice follows, with how it looks here. */
    function looks(choice, link) {
      const group = groups.find((entry) => entry.id === link.group), node = el('div', 'fmvs-looks');
      arr(obj(group).options).forEach((option) => {
        const ref = root.FMVisualLibrary.lookOf(option, choice, visual.materials, link), { id, color } = root.FMVisualLibrary.splitRef(ref), material = obj(obj(visual.materials)[id]);
        const row = el('button', `fmvs-look${ref ? '' : ' none'}`), dot = el('b');
        row.dataset.fmvsOption = option.id;
        if (ref) library.paintSwatch(dot, { id, hex: obj(arr(material.colors)[0]).hex, colors: material.colors, image: obj(material.look).type === 'image' && !material.look.tint ? material.look.image : '', look: material.look }, color); else dot.append(icon('fa-exclamation'));
        row.append(dot, el('span', '', text(option.title) || option.id), ...(ref && text(material.name || id) === (text(option.title) || option.id) ? [] : [el('small', '', ref ? material.name || id : lt('settings_no_look', 'No look'))]));
        row.title = ref ? `${text(option.title)} · ${material.name || id}` : lt('settings_no_look_tip', 'The picture does not change when this is chosen. Pick how it looks.');
        row.addEventListener('click', () => root.FMPicker.choose(row, { title: text(option.title), small: true, recentKey: 'material', width: 320, groups: [],
          items: choice.options.flatMap((one) => { const found = obj(obj(visual.materials)[root.FMVisualLibrary.splitRef(one).id]), oneId = root.FMVisualLibrary.splitRef(one).id; if (!found.name) return []; const base = { kind: 'visual_material', name: found.name, terms: [...arr(found.terms), ...arr(found.matches)] };
            const rowOf = { id: oneId, colors: found.colors, hex: obj(arr(found.colors)[0]).hex, image: obj(found.look).type === 'image' && !found.look.tint ? found.look.image : '', look: found.look };
            return arr(found.colors).length > 1 ? found.colors.map((color) => ({ ...base, id: `${oneId}#${color.id}`, name: color.name, detail: found.name, icon: '', paint: (stage) => { stage.replaceChildren(); library.paintSwatch(stage, rowOf, color.id); } })) : [{ ...base, id: oneId, paint: (stage) => { stage.replaceChildren(); library.paintSwatch(stage, rowOf); } }]; }),
          onPick(item) { change({ links: { ...obj(config.links), [choice.id]: { ...link, options: { ...obj(link.options), [option.id]: item.id } } } }); } }));
        node.append(row);
      });
      return node;
    }
    function draw() {
      if (gone) return;
      const set = obj(obj(visual).set), show = { choices: true, layers: true, views: true, ...obj(config.show) }, parts = [];
      const head = el('div', 'fmvs-row'), swap = el('button', 'fmvs-ib'), edit = el('button', 'fmvs-ib');
      swap.append(icon('fa-arrows-rotate')); swap.title = lt('settings_change', 'Show something else'); swap.setAttribute('aria-label', swap.title); swap.dataset.fmvsSwap = ''; swap.addEventListener('click', () => pickSet(swap));
      edit.append(icon('fa-pen')); edit.title = lt('settings_edit', 'Change what it is made of'); edit.setAttribute('aria-label', edit.title); edit.dataset.fmvsEdit = ''; edit.addEventListener('click', () => opts.onBuild?.(text(config.set)));
      head.append(el('strong', '', set.name || (visual === null && loading ? lt('settings_gone', 'No longer there') : '')), swap, ...(opts.onBuild ? [edit] : []));
      parts.push(head);
      if (visual) {
        const views = arr(set.views).length + arr(obj(visual.scene).views).length;
        const can = [['layers', lt('settings_layers', 'Layers'), arr(set.layers).length > 1], ['choices', lt('settings_choices', 'Choices'), arr(set.choices).length > 0], ['views', lt('settings_views', 'Views'), views > 0]].filter((entry) => entry[2]);
        if (can.length) { const chips = el('div', 'fmvs-chips'); chips.append(...can.map(([key, name]) => { const node = chip(name, !!show[key], () => { change({ show: { ...show, [key]: !show[key] } }); again(); }); node.dataset.fmvsShow = key; return node; })); parts.push(part(lt('settings_buttons', 'Buttons on it'), chips)); }
        arr(set.choices).forEach((choice) => {
          const link = obj(obj(config.links)[choice.id]), row = el('div', 'fmvs-row'), select = el('select');
          select.append(new Option(lt('settings_follow_nothing', 'Nothing'), ''), ...groups.map((group) => new Option(text(group.title) || group.id, group.id)));
          if (link.group && !groups.some((group) => group.id === link.group)) select.append(new Option(link.group.replace(/[_:-]+/g, ' '), link.group));
          select.value = text(link.group); select.dataset.fmvsLink = choice.id; select.setAttribute('aria-label', lt('settings_follows', '{choice} follows', { choice: choice.name }));
          select.addEventListener('change', () => { const links = { ...obj(config.links) }; if (select.value) links[choice.id] = { group: select.value }; else delete links[choice.id]; change({ links }); });
          row.append(el('span', '', choice.name), select);
          row.title = lt('settings_follows_tip', 'Choosing it here chooses it in the estimate, and the other way around.');
          parts.push(part(parts.some((node) => node.dataset?.fmvsEstimate) ? '' : lt('settings_estimate', 'In the estimate'), row, link.group ? looks(choice, link) : null));
          parts.at(-1).dataset.fmvsEstimate = '1';
        });
        const taps = arr(config.taps), field = opts.actionField || plainAction, rows = [...taps];
        if (tapped && !taps.some((tap) => tap[thingOf(tapped)] === tapped[thingOf(tapped)])) rows.unshift({ ...tapped, action: null });
        const list = rows.map((tap) => {
          const node = el('div', 'fmvs-tap'), kind = thingOf(tap), row = el('div', 'fmvs-row');
          row.dataset.fmvsTap = tap[kind];
          const put = (whole, action) => { whole.taps = [...arr(whole.taps).filter((entry) => entry[kind] !== tap[kind]), ...(action ? [{ [kind]: tap[kind], action }] : [])]; return whole; };
          const control = field(tap.action || null, (action) => change(put({ ...config }, action)), { read: (whole) => arr(whole.taps).find((entry) => entry[kind] === tap[kind])?.action || null, write: put });
          if (control.matches('select')) { row.append(el('span', '', nameOf(tap)), control); node.append(row); } else { row.append(el('strong', '', nameOf(tap))); node.append(row, control); }
          return node;
        });
        parts.push(part(lt('settings_taps', 'When tapped'), ...(list.length ? list : [el('div', 'fmvs-hint', lt('settings_tap_hint', 'Tap something in the picture'))])));
      }
      body.replaceChildren(...parts);
    }
    /** The buttons on the picture changed: the same picture with the new ones. */
    function again() { loading = ''; load(); }
    draw(); load();
    return {
      element: box,
      update(next) { const before = text(config.set); if (next.groups) groups = arr(next.groups); if (next.config && !same(next.config, config)) { config = obj(next.config); if (text(config.set) !== before) load(); else draw(); } },
      reload() { loading = ''; load(); },
      destroy() { gone = true; live?.destroy(); box.remove(); }
    };
  }
  root.FMVisualSettings = { mount };
})(typeof globalThis !== 'undefined' ? globalThis : this);
