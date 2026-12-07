// My Projects: checking several projects in Tiles and List, the dock that appears while any is checked, and the action
// button on each stage in Stages (docs/architecture/list-actions.md). The viewer (viewer.js) owns the views and tells
// this file when it has drawn them (`sync`); this file owns the checkboxes, what is checked and the dock. What an
// action is and does belongs to the list actions library (window.FirstMateListActions): this file only hands it the
// surface, the scope and the subjects. Nothing here is drawn on the Map.
//
// The dock is the slot `projects.selection.dock` (docs/architecture/slots.md): AppSlots draws it from its defaults when
// it has them; without AppSlots (a stub page, or before the defaults are saved) the same parts are put in by hand.
(function(){
  'use strict';
  const DOCK_SLOT = 'projects.selection.dock';
  const DOCK_PART = 'projects.selection_part';
  const SELECTION_SURFACE = 'projects.selection';
  const STAGE_SURFACE = 'projects.stage';
  const LONG_PRESS_MS = 450;   // Photos' long press (apps/photos/feed.js)
  const ROWS = '.v-tile[data-id], .v-lrow[data-id]';

  const language = () => globalThis.PlatformLanguage;
  const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (match, name) => (vars && name in vars ? String(vars[name]) : match));
  const T = (key, fallback, vars) => language()?.text?.('projects', key, fill(fallback, vars), vars) ?? fill(fallback, vars);
  const listActions = () => window.FirstMateListActions || null;
  const docks = new Map();   // dock key -> that dock's parts, for the slot control
  let dockSeq = 0;

  const CSS = `
    .v-sel{position:absolute;z-index:3;box-sizing:border-box;width:24px;height:24px;border-radius:8px;border:1px solid rgba(255,255,255,.76);background:rgba(15,23,42,.56);color:#fff;display:flex;align-items:center;justify-content:center;opacity:0;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:opacity .12s ease,background-color .12s ease,border-color .12s ease}
    .v-sel i{font-size:12px;opacity:0}
    .v-sel:focus-visible{opacity:1;outline:2px solid var(--primary,#d93025);outline-offset:2px}
    .v-sel::after{content:'';position:absolute;inset:-9px}
    .v-tile>.v-sel{top:9px;left:9px}
    /* A phone's compact card (no picture) has its badges at the top left: the checkbox takes the free corner. */
    .v-tile.v-tile-compact>.v-sel{left:auto;right:9px}
    .v-lrow{position:relative}
    .v-lrow>.v-sel{z-index:1;left:6px;top:50%;margin-top:-11px;width:22px;height:22px;border-radius:7px;background:#fff;border-color:#98a2b3;color:#fff}
    @media(hover:hover){.v-tile:hover>.v-sel,.v-lrow:hover>.v-sel{opacity:1}}
    .v-selecting .v-sel,.is-selected>.v-sel{opacity:1}
    .is-selected>.v-sel,.v-lrow.is-selected>.v-sel{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
    .is-selected>.v-sel i{opacity:1}
    .v-tile.is-selected{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.18)}
    .v-lrow.is-selected,.v-lrow.is-selected:hover{background:rgba(var(--primary-rgb,217,48,37),.08);box-shadow:inset 0 0 0 1px rgba(var(--primary-rgb,217,48,37),.35)}
    /* A row makes room for its checkbox inside its first cell, so the columns stay under their headings. */
    .v-lrow>.v-sel+.v-lcell{transition:padding-left .12s ease}
    @container v-app (min-width:821px){
      .v-selecting .v-lrow>.v-sel+.v-lcell{padding-left:36px}
      @media(hover:hover){.v-lrow:hover>.v-sel+.v-lcell{padding-left:36px}}
    }
    .v-selecting .v-tile,.v-selecting .v-lrow{-webkit-touch-callout:none;-webkit-user-select:none;user-select:none}
    .v-tile.v-sel-pop>.v-sel,.v-lrow.v-sel-pop>.v-sel{animation:vSelPop .28s cubic-bezier(.3,1.6,.5,1)}
    @keyframes vSelPop{from{transform:scale(.55)}}
    .v-wrap{position:relative}
    .v-seldock{position:absolute;left:50%;bottom:16px;z-index:25;display:flex;align-items:center;gap:6px;max-width:calc(100% - 24px);box-sizing:border-box;padding:6px;border:1px solid #e4e7ec;border-radius:14px;background:#fff;box-shadow:0 12px 32px rgba(16,24,40,.16),0 2px 6px rgba(16,24,40,.06);color:#101828;opacity:0;transform:translate(-50%,14px) scale(.98);pointer-events:none;transition:opacity .16s ease,transform .2s cubic-bezier(.2,.8,.2,1)}
    .v-seldock.open{opacity:1;transform:translate(-50%,0) scale(1);pointer-events:auto}
    .v-seldock-count{display:flex;align-items:center;gap:2px;white-space:nowrap;flex:none}
    .v-seldock-count strong{font-size:13px;font-weight:800;padding:0 6px 0 8px;font-variant-numeric:tabular-nums}
    .v-seldock-link{height:30px;border:0;border-radius:8px;background:transparent;color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-size:12px;font-weight:800;padding:0 8px;cursor:pointer;white-space:nowrap}
    .v-seldock-link:hover{background:#f2f4f7}
    .v-seldock-link[aria-busy=true]{opacity:.6;cursor:progress}
    .v-seldock-sep{width:1px;height:22px;background:#e4e7ec;flex:none;margin:0 2px}
    .v-seldock-actions{display:flex;align-items:center;gap:4px;min-width:0;flex:0 1 auto;overflow-x:auto;scrollbar-width:none}
    .v-seldock-actions::-webkit-scrollbar{display:none}
    .v-seldock-sep[hidden],.v-seldock-actions[hidden]{display:none}
    /* The dock already says how many are checked and has Clear beside Select all: the library's own are not repeated. */
    .v-seldock-actions .fla-bar-count,.v-seldock-actions [data-fla-clear]{display:none}
    .v-stage-actions .fla-btn{height:26px;padding:0 6px;border-color:transparent;background:transparent;color:#667085}
    .v-stage-actions .fla-btn:hover,.v-stage-actions .fla-btn[aria-expanded=true]{background:rgba(15,23,42,.06);color:#1f2937}
    .v-stage-actions{display:inline-flex;align-items:center;flex:none}
    .v-stage-col.has-actions .v-stage-title{flex:1 1 auto}
    @container (max-width:560px){
      .v-seldock{bottom:calc(10px + env(safe-area-inset-bottom,0px));gap:3px;max-width:calc(100% - 12px)}
      .v-seldock-count strong{padding:0 4px 0 6px}
      .v-seldock-link{padding:0 6px}
    }
    /* The phone layout (the viewer's own breakpoint): a row is a card, and a card being checked makes room on its left. */
    @container v-app (max-width:820px){
      .v-lrow>.v-sel{left:11px}
      .v-selecting .v-lrow{padding-left:44px!important}
    }
    @media(prefers-reduced-motion:reduce){.v-sel,.v-seldock,.v-lrow>.v-sel+.v-lcell{transition:none}.v-sel-pop>.v-sel{animation:none!important}}
  `;

  /**
   * host: {
   *   panel(): the app's panel element,
   *   mode(): 'tiles' | 'list' | 'stages' | 'map',
   *   project(id): the project a tile or row shows, or null for one that cannot be checked (a project another
   *     organization shares, one still being created),
   *   subject(project): { type: 'project', project_id, contact_id? },
   *   name(project): what the checkbox calls the project,
   *   allMatching(): Promise of every project the current filter matches that can be checked (not only the page drawn),
   *   blocked(): true while Esc belongs to something else (an open project window),
   *   actionDone(): an action ran on some projects; the app reads its rows again,
   *   injectCSS(id, text)
   * }
   */
  function create(host){
    const selected = new Map();        // project id -> subject, kept while pages and rows come and go
    const listeners = new Set();
    let anchorId = '';
    let signature = null;
    let dock = null, dockSlot = null, dockParts = null;
    let suppressClickUntil = 0;
    let escBound = false;
    const dockKey = `d${++dockSeq}`;

    const results = () => host.panel()?.querySelector('#vResults') || null;
    const active = () => ['tiles', 'list'].includes(host.mode());
    const rowId = (row) => String(row?.dataset?.id || '');
    const selectable = (id) => !!id && !!host.project(id);
    const rows = () => [...(results()?.querySelectorAll(ROWS) || [])].filter((row) => selectable(rowId(row)));

    // What the list actions library is given for the checked rows (the contract's `selection`).
    const selection = {
      get count(){ return selected.size; },
      subjects: async () => [...selected.values()].map((subject) => ({ ...subject })),
      clear: () => clear(),
      onChange: (listener) => { listeners.add(listener); return () => listeners.delete(listener); }
    };

    function changed(){
      paint();
      for (const listener of listeners) { try { listener(selection); } catch (error) { console.warn('Projects selection listener failed', error); } }
    }
    function clear(){
      if (!selected.size) return;
      selected.clear();
      anchorId = '';
      changed();
    }
    function toggle(id, event = {}){
      if (!selectable(id)) return;
      // The range runs over the rows as drawn; a folded group's rows are not in it.
      const order = rows().filter((row) => row.getClientRects().length).map(rowId);
      if (event.shiftKey && anchorId && order.includes(anchorId) && order.includes(id)) {
        // A shift range adds to what is already checked; it never drops earlier picks outside the range (as Photos).
        const a = order.indexOf(anchorId), b = order.indexOf(id);
        for (const each of order.slice(Math.min(a, b), Math.max(a, b) + 1)) selected.set(each, host.subject(host.project(each)));
      } else {
        if (selected.has(id)) selected.delete(id); else selected.set(id, host.subject(host.project(id)));
        anchorId = id;
      }
      if (!selected.size) anchorId = '';
      changed();
    }
    async function selectAll(button){
      if (button?.getAttribute('aria-busy') === 'true') return;
      button?.setAttribute('aria-busy', 'true');
      const at = signature;
      try {
        const projects = await host.allMatching();
        if (at !== signature || !active()) return;   // the view or the filter changed while it was read
        for (const project of projects || []) {
          const id = String(project?.id || '');
          if (id) selected.set(id, host.subject(project));
        }
        changed();
      } catch (error) { console.warn('Could not select every project', error); }
      finally { button?.removeAttribute('aria-busy'); }
    }

    // ---- checkboxes ------------------------------------------------------------------------------------------------
    function checkbox(row){
      const box = document.createElement('span');
      box.className = 'v-sel';
      box.setAttribute('role', 'checkbox');
      box.setAttribute('aria-checked', 'false');
      box.tabIndex = 0;
      box.dataset.projectSelect = rowId(row);
      box.setAttribute('aria-label', T('sel_toggle', 'Select {v0}', { v0: host.name(host.project(rowId(row))) }));
      box.innerHTML = '<i class="fas fa-check" aria-hidden="true"></i>';
      return box;
    }
    /** Puts a checkbox on every tile and row that lacks one and marks the checked ones; writes only what differs. */
    function paint(){
      const root = results();
      if (!root) return;
      const on = active();
      const selecting = on && selected.size > 0;
      if (on) {
        bind(root);
        for (const row of root.querySelectorAll(ROWS)) {
          const id = rowId(row);
          if (!selectable(id)) continue;
          let box = row.querySelector(':scope > .v-sel');
          if (!box) { box = checkbox(row); row.prepend(box); }
          const checked = selected.has(id);
          if (row.classList.contains('is-selected') !== checked) {
            row.classList.toggle('is-selected', checked);
            box.setAttribute('aria-checked', checked ? 'true' : 'false');
          }
        }
      }
      if (root.classList.contains('v-selecting') !== selecting) root.classList.toggle('v-selecting', selecting);
      paintDock(selecting);
    }

    function bind(root){
      if (root.__projectsSelectionBound) return;
      root.__projectsSelectionBound = true;
      // Capture: a click on the checkbox never reaches the tile's or row's own click, which opens the project.
      root.addEventListener('click', (event) => {
        if (!active()) return;
        const box = event.target.closest?.('.v-sel');
        if (box && root.contains(box)) {
          event.preventDefault(); event.stopPropagation();
          toggle(box.dataset.projectSelect, event);
          return;
        }
        // The click a long press ends with selected the row; it does not also open it.
        if (Date.now() < suppressClickUntil && event.target.closest?.(ROWS)) { event.preventDefault(); event.stopPropagation(); suppressClickUntil = 0; }
      }, true);
      // A shift-click on a checkbox takes a range of rows, not a range of the page's text.
      root.addEventListener('mousedown', (event) => { if (event.shiftKey && event.target.closest?.('.v-sel')) event.preventDefault(); }, true);
      root.addEventListener('keydown', (event) => {
        const box = event.target.closest?.('.v-sel');
        if (!box || !active() || !['Enter', ' '].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        toggle(box.dataset.projectSelect, event);
      }, true);
      // A phone has no hover: a long press starts (or adds to) the selection, as in Photos. A press that moves is a scroll.
      root.addEventListener('pointerdown', (event) => {
        if (!active() || event.pointerType !== 'touch') return;
        const row = event.target.closest?.(ROWS);
        const id = rowId(row);
        if (!row || !selectable(id) || event.target.closest('.v-sel,button,a,input,select')) return;
        const x = event.clientX, y = event.clientY;
        const cancel = () => { window.clearTimeout(timer); root.removeEventListener('pointermove', moved); root.removeEventListener('pointerup', cancel); root.removeEventListener('pointercancel', cancel); };
        const moved = (move) => { if (Math.hypot(move.clientX - x, move.clientY - y) > 8) cancel(); };
        const timer = window.setTimeout(() => {
          cancel();
          suppressClickUntil = Date.now() + 700;
          if (!selected.has(id)) toggle(id, {});
          try { navigator.vibrate?.(12); } catch (error) { /* not allowed before a tap in some browsers */ }
          const live = [...root.querySelectorAll(ROWS)].find((each) => rowId(each) === id);
          if (live) { live.classList.add('v-sel-pop'); window.setTimeout(() => live.classList.remove('v-sel-pop'), 320); }
        }, LONG_PRESS_MS);
        root.addEventListener('pointermove', moved, { passive: true });
        root.addEventListener('pointerup', cancel);
        root.addEventListener('pointercancel', cancel);
      }, { passive: true });
      // A long press selects; it must not also open the browser's menu.
      root.addEventListener('contextmenu', (event) => {
        if (active() && event.target.closest?.(ROWS) && window.matchMedia?.('(pointer:coarse)')?.matches) event.preventDefault();
      });
      if (!escBound) {
        escBound = true;
        document.addEventListener('keydown', (event) => {
          if (event.key !== 'Escape' || event.defaultPrevented || !selected.size) return;
          const panel = host.panel();
          if (!panel?.isConnected || !panel.getClientRects().length || host.blocked?.()) return;
          if (event.target?.closest?.('input,textarea,select,[contenteditable],[role="menu"],[role="dialog"]')) return;
          clear();
        });
      }
    }

    // ---- the dock --------------------------------------------------------------------------------------------------
    /** One part of the dock by its slot item id; the same element whether AppSlots or this file places it. */
    function dockPart(id){
      if (!dockParts) dockParts = new Map();
      if (dockParts.has(id)) return dockParts.get(id);
      let el = null;
      if (id === 'selection') {
        el = document.createElement('div');
        el.className = 'v-seldock-count';
        el.innerHTML = `<strong data-sel-count aria-live="polite"></strong><button type="button" class="v-seldock-link" data-sel-all></button><button type="button" class="v-seldock-link" data-sel-clear></button>`;
        el.querySelector('[data-sel-all]').textContent = T('sel_select_all', 'Select all');
        el.querySelector('[data-sel-clear]').textContent = T('sel_clear', 'Clear');
        el.querySelector('[data-sel-all]').addEventListener('click', (event) => selectAll(event.currentTarget));
        el.querySelector('[data-sel-clear]').addEventListener('click', () => clear());
      } else if (id === 'actions_separator') {
        el = document.createElement('span');
        el.className = 'v-seldock-sep';
        el.hidden = true;
      } else if (id === 'actions') {
        el = document.createElement('div');
        el.className = 'v-seldock-actions';
        el.hidden = true;
      }
      if (el) dockParts.set(id, el);
      return el;
    }
    function registerDockSlot(){
      const slots = window.AppSlots;
      if (!slots || registerDockSlot.done === slots) return;
      registerDockSlot.done = slots;
      // The slot's context is data, so a dock is found by its key (one per mounted viewer).
      slots.control(DOCK_PART, { render: (ctx, item) => docks.get(String(ctx?.projects_selection?.key || ''))?.(item.id) || null, update(){} });
    }
    function ensureDock(){
      const parent = host.panel()?.querySelector('.v-wrap');
      if (!parent) return null;
      if (dock?.isConnected && dock.parentElement === parent) return dock;
      dockSlot?.destroy?.(); dockSlot = null;
      dock?.remove();
      const label = T('sel_dock_label', 'Actions for the checked rows');
      if (window.AppSlots?.has?.(DOCK_SLOT)) {
        registerDockSlot();
        dock = document.createElement('app-slot');
        parent.appendChild(dock);
        docks.set(dockKey, dockPart);
        dockSlot = window.AppSlots.mount(dock, DOCK_SLOT, { context: { projects_selection: { key: dockKey } } });
      } else {
        dock = document.createElement('div');
        dock.className = 'v-seldock';
        dock.append(dockPart('selection'), dockPart('actions_separator'), dockPart('actions'));
        parent.appendChild(dock);
      }
      dock.classList.add('v-seldock');
      dock.setAttribute('role', 'toolbar');
      dock.setAttribute('aria-label', label);
      return dock;
    }
    /** Draws the list actions for the checked rows, once per dock; the library keeps them current from `selection`. */
    function mountActions(){
      const holder = dockPart('actions'), separator = dockPart('actions_separator');
      const library = listActions();
      if (!library?.bar) { if (!holder.hidden) { holder.hidden = true; separator.hidden = true; } return; }
      if (holder.__listActionsLibrary === library) return;
      holder.__listActionsLibrary = library;
      try { holder.__listActionsBar?.destroy?.(); } catch (error) { /* a bar of a library that is gone */ }
      holder.replaceChildren();
      try {
        holder.__listActionsBar = library.bar(holder, { surface: SELECTION_SURFACE, selection, scope: { kind: 'selection' }, subjectTypes: ['project'], onDone: () => host.actionDone?.() }) || null;
        holder.hidden = false; separator.hidden = false;
      } catch (error) { console.warn('Projects selection: the list actions bar could not be drawn', error); holder.hidden = true; separator.hidden = true; }
    }
    function paintDock(open){
      const tell = (next) => { try { dockParts?.get('actions')?.__listActionsBar?.update?.(next); } catch (error) { console.warn('Projects selection: the list actions bar could not be updated', error); } };
      if (!open) {
        if (dock?.classList.contains('open')) { dock.classList.remove('open'); dock.setAttribute('aria-hidden', 'true'); tell(); }
        return;
      }
      const el = ensureDock();
      if (!el) return;
      mountActions();
      // Read, then write: the dock sits just above whatever is under the results (the page numbers in Tiles).
      const wrap = el.parentElement, list = results();
      const frame = wrap?.getBoundingClientRect();
      const offset = frame && list ? Math.max(0, Math.round(frame.bottom - list.getBoundingClientRect().bottom)) : 0;
      // The library's bar follows the count (an action for exactly two, say) and the room the panel has: how many
      // actions are buttons before its More. It writes only what changed.
      const width = frame?.width || 0;
      tell({ inline: width && width < 480 ? 1 : width < 700 ? 2 : width < 980 ? 3 : 5 });
      const count = el.querySelector('[data-sel-count]');
      const text = T('sel_count', '{v0} selected', { v0: selected.size });
      if (count && count.textContent !== text) count.textContent = text;
      const bottom = offset ? `${offset + 12}px` : '';
      if (el.style.bottom !== bottom) el.style.bottom = bottom;
      if (!el.classList.contains('open')) { el.classList.add('open'); el.removeAttribute('aria-hidden'); }
    }

    // ---- the viewer's side -----------------------------------------------------------------------------------------
    /** Called after the viewer draws. `filter` names the view and its filters: when it differs, nothing stays checked. */
    function sync(filter){
      host.injectCSS('viewer_selection', CSS);
      const next = String(filter ?? '');
      if (signature !== null && signature !== next && selected.size) { selected.clear(); anchorId = ''; signature = next; changed(); return; }
      signature = next;
      if (!active() && selected.size) { selected.clear(); anchorId = ''; changed(); return; }
      paint();
    }

    /**
     * The action button of one stage column. `info`: { scope: { kind: 'stage', template_id, stage_id }, count,
     * subjects(): every project in the stage under the current filters }, or null for a column that is not a stage.
     * `subjects` is read when an action runs, from what the column holds then.
     */
    function stageButton(column, info){
      host.injectCSS('viewer_selection', CSS);
      const row = column?.querySelector(':scope > .v-stage-head .v-stage-title-row');
      if (!row) return;
      let holder = row.querySelector(':scope > .v-stage-actions');
      const library = listActions();
      if (!info || !library?.button) {
        if (holder) { holder.remove(); column.classList.remove('has-actions'); }
        column.__stageActions = null;
        return;
      }
      column.__stageActions = info;
      const key = JSON.stringify([info.scope, info.count]);
      if (holder && holder.__stageKey === key && holder.__listActionsLibrary === library) return;
      // An open dropdown is not redrawn under the person; the next draw brings the new count.
      if (holder?.querySelector('[aria-expanded="true"]')) return;
      // The same stage with another count: the library's own button is told, not drawn again.
      if (holder && holder.__listActionsLibrary === library && holder.__stageScope === JSON.stringify(info.scope) && holder.__listActionsButton?.refresh) {
        holder.__stageKey = key;
        holder.__listActionsButton.refresh({ count: info.count });
        return;
      }
      try { holder?.__listActionsButton?.destroy?.(); } catch (error) { /* a button of a library that is gone */ }
      const fresh = document.createElement('span');
      fresh.className = 'v-stage-actions';
      fresh.__stageKey = key;
      fresh.__stageScope = JSON.stringify(info.scope);
      fresh.__listActionsLibrary = library;
      if (holder) holder.replaceWith(fresh); else row.appendChild(fresh);
      column.classList.add('has-actions');
      try {
        fresh.__listActionsButton = library.button(fresh, {
          surface: STAGE_SURFACE,
          scope: { ...info.scope },
          count: info.count,
          variant: 'icon',
          subjectTypes: ['project'],
          subjects: async () => (await column.__stageActions?.subjects?.()) || [],
          onDone: () => host.actionDone?.()
        }) || null;
      } catch (error) { console.warn('Projects stages: the action button could not be drawn', error); fresh.remove(); column.classList.remove('has-actions'); }
    }

    return { sync, clear, toggle, stageButton, selection, ids: () => [...selected.keys()] };
  }

  window.FirstMateProjectsSelection = { create };
})();
