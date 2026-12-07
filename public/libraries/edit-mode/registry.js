/* public/libraries/edit-mode/registry.js
 *
 * The edit-mode registration contract (docs/architecture/edit-mode.md, "How slots and flows announce themselves").
 * THIS FILE IS THE CONTRACT the slot library (AppSlots) and the flow player implement; keep it the one shared file.
 * Loaded by platform-api.js on every page and every same-origin frame; it costs a Set and two listeners while edit
 * mode is off. The editor itself (edit-mode.js) loads only when edit mode is switched on, and only after the server
 * says this person may use it (GET /v1/edit-mode/organizations/:orgId/access).
 *
 *   const handle = FirstMateEditables.register(el, {
 *     kind: 'slot' | 'flow',
 *     target: 'slot:<slot id>' | 'flow:<flow id>',
 *     label: ['em_slot_project_header_actions', 'Project header buttons'],   // language key + English
 *     describe() { ... },          // what the editor needs, read when it opens (below)
 *     preview(draft) { ... },      // slot: re-resolve with FirstMateEditables.draftFor(target) and redraw;
 *                                  // flow: redraw the SAME run at the SAME step with the SAME answers in `presentation`
 *     try(itemId) { ... }          // slot, optional: run one button with the draft (a flow plays in preview, nothing saved)
 *   });
 *   handle.changed();              // the editable redrew (new items, new run step): outlines are refreshed
 *   handle.unregister();           // removed from the page (also automatic when el leaves the DOM)
 *
 *   FirstMateEditables.active          // is edit mode on in this tab (drafts apply while it is)
 *   FirstMateEditables.previewing      // edit mode's Preview: draw as published-with-draft (hidden items left out)
 *   FirstMateEditables.on('change', fn) // edit mode switched on/off, or the draft for a target changed: fn({ active, targets })
 *   FirstMateEditables.draftFor(target) // the draft value for a target while edit mode is on, else null
 *
 * DOM marks the editor hit-tests by: data-fm-editable="<target>" on the registered element (set by register),
 * data-fm-slot-item="<item id>" on each slot button (the slot library sets it; AppSlots' data-slot-item is read too),
 * data-fm-flow-surface on a flow's outer box (set by register for kind 'flow' when the element has none inside).
 *
 * describe() for a slot:
 *   { kind: 'slot', slot_id, context: { app, record? }, layout: 'row'|'menu'|'tabs'|'toolbar',
 *     items: [{ id, label, icon, emphasis, hidden, origin: 'code'|'library'|'organization', action, priority, group }],
 *     accepts: { emphasis: [...], actions: ['flow','action','route','url'], max_visible?, moves_from?: ['slot:...'],
 *                groups?: [{ id, add: boolean }] },
 *     locked?: boolean }                                   // a slot declared overlay: "none"
 * describe() for a flow:
 *   { kind: 'flow', flow_id, flow_kind: 'call'|'workflow', surface: 'modal'|'panel'|'call'|'page',
 *     presentation: {...},                                 // as resolved now, draft included
 *     inherited?: {...},                                   // what it would be without this flow's own override (for ↺)
 *     parameters: [{ key, label: [key, English], type: 'choice'|'boolean'|'number'|'color'|'size', options?: [{ value, label }], min?, max? }],
 *     editable: { flow: boolean }, hot_edit_id?: string }  // the hot-edit signal id when it is not the flow id
 *
 * The draft value a slot reads with draftFor is its overlay as slots.md stores it ({ added: SlotItem[], changes:
 * { [item id]: {...} } }) with the editor's draft applied; a flow's is { presentation: {...} }. Resolve declared ->
 * library -> organization -> draft, the same everywhere.
 */
(function(root){
  'use strict';
  if (typeof document === 'undefined') return;
  const stub = root.FirstMateEditables;
  if (stub && stub.version) return;
  const VERSION = '20261207-lazy-flows';
  const EDITOR = '/libraries/edit-mode/edit-mode.js?v=' + VERSION;
  const STORE = 'fm-edit-mode';
  const TARGET = /^[a-z][a-z0-9_]{0,20}:[A-Za-z0-9_.:-]{1,160}$/;
  const entries = new Set();
  const listeners = new Set();
  const state = { active: false, previewing: false, drafts: new Map() };

  function emit(detail){ for (const fn of [...listeners]) { try { fn(detail); } catch (error) { console.warn('[edit-mode]', error); } } }
  function sweep(){ for (const entry of entries) if (!entry.el.isConnected) { entries.delete(entry); entry.alive = false; } }

  function register(el, def){
    if (!el || typeof el.setAttribute !== 'function') throw new Error('FirstMateEditables.register needs an element.');
    if (!def || (def.kind !== 'slot' && def.kind !== 'flow')) throw new Error('An editable is a slot or a flow.');
    if (!TARGET.test(String(def.target || ''))) throw new Error('Not an edit target: ' + def.target);
    if (typeof def.describe !== 'function' || typeof def.preview !== 'function') throw new Error('An editable needs describe() and preview().');
    sweep();
    for (const entry of entries) if (entry.el === el) { entries.delete(entry); entry.alive = false; }
    el.setAttribute('data-fm-editable', def.target);
    if (def.kind === 'flow' && !el.hasAttribute('data-fm-flow-surface') && !el.querySelector('[data-fm-flow-surface]')) el.setAttribute('data-fm-flow-surface', '');
    const entry = { el, def, alive: true };
    entries.add(entry);
    const handle = {
      target: def.target,
      changed(){ if (entry.alive) emit({ type: 'changed', target: def.target, active: state.active }); },
      unregister(){
        if (!entry.alive) return;
        entry.alive = false; entries.delete(entry);
        if (el.getAttribute('data-fm-editable') === def.target) el.removeAttribute('data-fm-editable');
        emit({ type: 'unregistered', target: def.target, active: state.active });
      }
    };
    entry.handle = handle;
    if (state.active) emit({ type: 'registered', target: def.target, active: true });
    return handle;
  }

  /** Every editable on this page (not its frames), for the editor. */
  function list(){
    sweep();
    return [...entries].map((entry) => ({ el: entry.el, kind: entry.def.kind, target: entry.def.target, label: entry.def.label, def: entry.def, handle: entry.handle }));
  }

  /** The editor sets the state of this page's registry and of every frame's (same origin). */
  function setState(next){
    const was = state.active, wasPreviewing = state.previewing;
    if (typeof next.active === 'boolean') state.active = next.active;
    if (typeof next.previewing === 'boolean') state.previewing = next.previewing;
    const targets = [];
    if (next.drafts) {
      // The top page's editor passes its own Map: from a frame it is another realm's, so read it by its iterator.
      const incoming = typeof next.drafts.entries === 'function' && typeof next.drafts.get === 'function' ? new Map(next.drafts.entries()) : new Map(Object.entries(next.drafts));
      for (const target of new Set([...state.drafts.keys(), ...incoming.keys()])) {
        const before = JSON.stringify(state.drafts.get(target) ?? null), after = JSON.stringify(incoming.get(target) ?? null);
        if (before !== after) targets.push(target);
      }
      state.drafts = new Map(incoming);
    }
    if (!state.active) { state.drafts = new Map(); state.previewing = false; }
    if (was !== state.active || wasPreviewing !== state.previewing || targets.length) emit({ type: 'change', active: state.active, previewing: state.previewing, targets });
  }

  function on(type, fn){
    const listener = typeof type === 'function' ? type : (detail) => { if (type === '*' || detail.type === type || (type === 'change' && detail.type === 'change')) fn(detail); };
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  // ── Switching on: only the top page loads the editor; frames are driven by it. ──
  const isTop = (() => { try { return root.top === root; } catch (_) { return false; } })();
  const remembered = () => { try { return root.sessionStorage.getItem(STORE) === '1'; } catch (_) { return false; } };
  let loading = null;
  function orgId(){
    const cfg = root.Portal?.cfg || {}, app = root.__APP || {};
    return String(cfg.userOrgId || cfg.orgId || app.userOrgId || app.orgId || root.PlatformAPI?.session?.organization_id || '').trim();
  }
  async function enter(options = {}){
    if (!isTop) { try { return root.top.FirstMateEditables?.enter(options); } catch (_) { return false; } }
    if (loading) return loading;
    loading = (async () => {
      const org = orgId();
      if (!org) return false;
      const response = await fetch('/v1/edit-mode/organizations/' + encodeURIComponent(org) + '/access', { credentials: 'include', cache: 'no-store', headers: { Accept: 'application/json' } }).catch(() => null);
      const access = response && response.ok ? await response.json().catch(() => null) : null;
      if (!access?.allowed) { try { root.sessionStorage.removeItem(STORE); } catch (_) {} if (!options.quiet) console.info('[edit-mode] not available here'); return false; }
      const module = await import(EDITOR);
      await module.start({ registry: api, access, orgId: org });
      return true;
    })().finally(() => { loading = null; });
    return loading;
  }
  // Turning off while edit mode is still starting (the editor loads the draft first, a second or two on dev, while the
  // page already shows it on) waits for the start and then stops: the press or click is never lost.
  function exit(){
    if (!isTop) { try { root.top.FirstMateEditables?.exit(); } catch (_) {} return; }
    if (loading && !root.FirstMateEditMode) { const stop = () => root.FirstMateEditMode?.stop?.(); loading.then(stop, stop); return; }
    root.FirstMateEditMode?.stop?.();
  }
  function toggle(){ return state.active || loading ? exit() : enter(); }

  const api = {
    version: VERSION,
    register, list, on,
    get active(){ return state.active; },
    get previewing(){ return state.previewing; },
    draftFor(target){ return state.active && state.drafts.has(target) ? state.drafts.get(target) : null; },
    enter, exit, toggle,
    _setState: setState
  };
  root.FirstMateEditables = api;

  // Handles made by platform-api.js's stub before this file loaded keep working.
  if (stub && Array.isArray(stub.pending)) {
    for (const early of stub.pending) {
      if (early.gone) continue;
      try { const real = register(early.el, early.def); early.changed = real.changed; early.unregister = real.unregister; } catch (error) { console.warn('[edit-mode]', error); }
    }
    for (const [type, fn] of stub.listeners || []) on(type, fn);
  }

  // Ctrl+Shift+E (Cmd+Shift+E) from any document the platform owns: the top page and every frame (the project window
  // is one), in the capture phase so an editor's own keydown handler cannot swallow it, and in a text field too. A
  // frame's toggle goes to the top page's editor. The key's code is read as well as its value (layouts, Shift, Caps).
  root.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey || event.repeat) return;
    if (event.code !== 'KeyE' && String(event.key).toLowerCase() !== 'e') return;
    event.preventDefault();
    event.stopPropagation();
    toggle();
  }, true);
  if (isTop) {
    // The dev console's Edit mode section (docs/architecture/dev-console.md): its first toggle switches edit mode.
    const addSection = () => root.FirstMateDevConsole?.register?.({
      id: 'edit-mode', icon: 'fa-pen-ruler', label: ['em_section', 'Edit mode'],
      render: (el, ctx) => import(EDITOR).then((module) => module.mountSection(el, ctx, api))
    });
    if (root.FirstMateDevConsole) addSection(); else root.addEventListener('fm:dev-console:ready', addSection, { once: true });
    if (remembered()) {
      const go = () => enter({ quiet: true }).catch(() => {});
      if (document.readyState === 'complete') setTimeout(go, 0); else root.addEventListener('load', go, { once: true });
    }
  } else {
    // A frame mirrors the top page's edit mode: the top's editor pushes state here once it sees this frame.
    try { root.top.dispatchEvent(new CustomEvent('fm:editables-frame', { detail: { frame: root } })); } catch (_) {}
  }
})(window);
