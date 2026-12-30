/* public/libraries/apps/finance/app.js
 *
 * Financials at its two sizes (GP-750): the company's app and a project's tab. This file is the header, the places and
 * the routes; what is in them is each screen's own file (docs/architecture/financials-app.md).
 *
 *   Company   Overview, Money in, Money out, Jobs        tab=financials&financeView=in&financeList=overdue
 *   Project   what it makes, beside its money in and out  projectTab=money&financeList=in
 *   Both      financeRecord=invoice:inv_1 opens a record, financeNew=payment a form (over the record it is about)
 *
 * The assistant is the page's own: it is told what is on screen and opens the same routes.
 */
(function(){
  'use strict';
  const runtime = window.FirstMateEmbeddableApps;
  const core = window.FirstMateFinance;
  if (!runtime?.registerApp || !core) return;
  const { t, clean, obj, arr, num, esc, ui, allows, feature, orgOf } = core;
  const nav = () => window.Portal?.navigation;

  const LOCKED = () => `<div class="fms">${ui.state({ icon:'fa-lock', title:t('not_available', 'Financials is not available to you.') })}</div>`;

  // ---- What the two sizes share ----------------------------------------------------------------------------

  /* The header's buttons are the slots financials.header.end and project.financials.header.end (docs/architecture/slots.md):
     which, in what order and with what words is data. New is one button; its menu is what someone may add. */
  const BUTTONS = {
    attention:{ needs:'view', icon:'fa-triangle-exclamation', label:() => t('needs_attention', 'Needs attention') },
    new:{ needs:'', icon:'fa-plus', label:() => t('new', 'New') },
    export:{ needs:'export', icon:'fa-arrow-up-from-bracket', label:() => t('export', 'Export') },
    settings:{ needs:'settings', icon:'fa-gear', label:() => t('settings', 'Financials settings') }
  };
  const NEW = [
    ['payment', 'fa-arrow-down', () => t('new_payment', 'Payment')], ['invoice', 'fa-file-invoice-dollar', () => t('new_invoice', 'Invoice')], ['statement', 'fa-envelope-open-text', () => t('new_statement', 'Statement'), 'credits'], null,
    ['bill', 'fa-file-lines', () => t('new_bill', 'Bill')], ['expense', 'fa-arrow-up', () => t('new_expense', 'Expense')], ['receipt', 'fa-receipt', () => t('new_receipt', 'Receipt')]
  ];
  const newItems = (ctx) => { const items = NEW.map((entry) => (!entry ? { separator:true } : ctx.can(`new.${entry[0]}`) ? { id:entry[0], icon:entry[1], label:entry[2]() } : null)).filter(Boolean); return items.some((item) => item.id) ? items : []; };
  for (const id of Object.keys(BUTTONS)) window.AppSlots?.handler?.(`financials.${id}`, {
    run:(ctx, _item, event) => obj(ctx.finance).press?.(id, event?.target?.closest?.('button') || obj(ctx.finance).button?.(id)),
    state(ctx){ const finance = obj(ctx.finance); if (!finance.has?.(id)) return { hidden:true }; return id === 'attention' ? { badge:num(finance.attention) } : {}; },
    attributes:(ctx) => ({ 'data-finance-act':id, ...(id === 'new' ? { 'aria-haspopup':'menu', 'data-payments':obj(ctx?.finance).payments || 'on' } : {}) }),
    content:(_ctx, _item, { label, icon, state }) => ui.icon(icon) + (id === 'settings' || id === 'export' ? '' : `<span>${esc(label)}</span>`) + (state.badge ? `<b class="fms-count">${esc(state.badge)}</b>` : '')
  });

  /** Financials' settings, the same pages in this window and in the main menu's Settings (settings.js, on the settings kit). */
  let settingsPages = null;
  core.settings = () => (settingsPages ||= runtime.ensureFiles(['/libraries/settings-kit/kit.js']).then(() => Promise.all([core.load('settings.js'), core.ensureStyles?.(), window.FirstMateSettingsKit.styled()])).then(() => window.FirstMateFinanceSettings).catch((error) => { settingsPages = null; throw error; }));
  /** In a window, from the toolbar or a figure that needs one (`section`: cash, reminders, ...). */
  core.openSettings = (context, scope = {}, { section = '', onClose } = {}) => {
    if (!allows('settings', context)) return null;
    let modal = null, closed = false;
    void core.settings().then((pages) => { if (!closed) modal = pages.open(section, { context, scope, orgId:orgOf(context), projectId:clean(scope.project_id), focus:section, onClose }); }).catch((error) => { onClose?.(); core.toast(BUTTONS.settings.label(), clean(error?.message), false); });
    return { close(){ closed = true; modal?.close(); } };
  };

  /** What has an address of its own besides records and forms (record.js, PLACE): how each is opened. */
  const screen = (id, width) => (ctx, record) => core.load('record.js').then(() => core.record.openScreen(ctx, id, { label:BUTTONS[id].label(), icon:BUTTONS[id].icon, width, params:id === 'export' ? { of:ctx, place:record } : {}, record }));
  core.places = {
    cash:(ctx, record) => core.load('chart.js').then(() => { const [, from, through] = record.split(':'); return core.openCash(ctx, { from, through }, { named:true }); }),
    attention:screen('attention', 480), export:screen('export', 600)
  };

  /** The buttons, wherever the app puts them, and what they open. `ctx()` is the screen on show. */
  function toolbar({ slotId, ctx, context, scope, hides = () => '' }){
    let host = null, slot = null, attention = 0, payments = 'on', settings = null, alive = true;
    const has = (id) => id !== hides() && (id === 'new' ? !!ctx() && newItems(ctx()).length > 0 : (id !== 'attention' || attention > 0) && allows(BUTTONS[id].needs, context));
    const button = (id) => host?.querySelector(`[data-finance-act="${id}"]`);
    async function press(id, anchor){
      const now = ctx();
      if (!now) return;
      if (id === 'new') { ui.menu(anchor || button(id), { align:'end', items:newItems(now), onSelect:(item) => now.openNew(item.id) }); return; }
      if (id === 'settings') { openSettings(); return; }
      await core.load('record.js');
      if (now.routed) { now.go({ record:core.record.shown(now) === `screen:${id}` ? '' : id, form:'' }); return; }
      core.places[id](now, id);
    }
    function openSettings(section = ''){
      const opened = settings || core.openSettings(context, scope, { section, onClose(){ settings = null; button('settings')?.focus({ preventScroll:true }); } });
      settings = opened;
    }
    const model = () => ({ finance:{ attention, payments, has, press, button } });
    const drawn = () => Object.entries(BUTTONS).filter(([id]) => has(id)).map(([id, one]) => (id === 'settings' || id === 'export' ? ui.iconButton({ label:one.label(), icon:one.icon, attrs:`data-finance-act="${id}"` }) : ui.button({ label:one.label(), icon:one.icon, tone:id === 'new' ? 'primary' : 'warn', attrs:`data-finance-act="${id}"${id === 'new' ? ` data-payments="${payments}"` : ''}`, collapse:true, count:id === 'attention' ? attention : 0 }))).join('');
    function draw(){
      if (!host || !alive) return;
      if (slot) { slot.update(model()); return; }
      if (window.AppSlots?.has?.(slotId)) {
        const element = document.createElement('app-slot');
        // In the header it takes its host's place: a slot measures its room by what it stands in.
        if (host.parentElement?.classList.contains('app-header-tools')) { host.removeEventListener('click', onClick); element.className = host.className; host.replaceWith(element); host = element; } else host.replaceChildren(element);
        slot = window.AppSlots.mount(element, slotId, { context:model() });
        return;
      }
      ui.patch(host, drawn());
    }
    // Before the slot's data arrived the same buttons are drawn here and answer their own press.
    const onClick = (event) => { const at = event.target.closest('[data-finance-act]'); if (at && !at.closest('app-slot')) void press(at.dataset.financeAct, at); };
    const name = core.queryName('attention', { project_id:scope.project_id });
    let watch = null;
    /** Counts what waits in the scope as it is now: again when another branch is chosen. */
    function count(){
      watch?.stop();
      if (!allows('view', context)) return;
      // A project's tour points at New while payments are not set up (guided experience money.tab_tutorial).
      const data = core.store(orgOf(context), { ...scope }), names = scope.project_id ? [name, 'summary'] : [name];
      const read = () => {
        const next = num(obj(data.get(name)).total), ready = scope.project_id && obj(obj(data.get('summary')).used).payments_ready === false ? 'off' : 'on';
        if (next !== attention || ready !== payments) { attention = next; payments = ready; draw(); }
      };
      watch = data.watch(names, read); read();
    }
    count();
    window.AppSlots?.ready?.then?.(draw);
    return {
      /** Puts the buttons in `next`; they stay the same elements when the place around them is drawn again. */
      into(next){ if (slot && slot.element === host) { if (host !== next) next.replaceWith(host); draw(); return; } if (host && host !== next) { host.removeEventListener('click', onClick); next.replaceChildren(...host.childNodes); } if (host !== next) { host = next; host.classList.add('fms-header-actions'); host.addEventListener('click', onClick); } draw(); },
      draw, openSettings, count,
      pause:(value) => watch?.pause(value),
      destroy(){ alive = false; watch?.stop(); slot?.destroy(); settings?.close?.(); host?.removeEventListener('click', onClick); }
    };
  }

  // ---- The branch ------------------------------------------------------------------------------------------
  /*
   * The one place to choose whose money every screen shows: a branch, or all this person may see. Nothing is drawn for a
   * company with one branch. The choice is kept in this browser. Which branches someone sees is the server's
   * (docs/architecture/branches.md); the words are the organization's (terminology branches.*).
   */
  function branchPicker({ context, scope, onChoose }){
    const orgId = orgOf(context), key = `fm:finance:branch:${orgId}`, data = core.store(orgId, {});
    let host = null;
    const word = (id, fallback) => clean(window.Portal?.terminology?.get?.(`branches.${id}`, fallback)) || fallback;
    const structure = () => obj(data.get('branches'));
    function choices(){
      if (structure().multiple !== true) return [];
      const access = obj(structure().access), names = new Map(arr(structure().branches).map((branch) => [clean(branch.id), clean(branch.name) || word('main_branch', 'Main branch')]));
      const words = { branches:word('branches', 'Branches').replace(/^./, (letter) => letter.toLowerCase()) }, all = access.restricted ? t('my_branches', 'My {branches}', words) : t('all_branches', 'All {branches}', words);
      const own = arr(access.visible_branch_ids).map((id) => ({ id:clean(id), label:names.get(clean(id)) || clean(id) }));
      return own.length > 1 ? [{ id:'', label:all }, ...own] : [];
    }
    function choose(id, { quiet = false } = {}){
      if (id === clean(scope.branch_id)) return;
      if (id) scope.branch_id = id; else delete scope.branch_id;
      try { if (id) localStorage.setItem(key, id); else localStorage.removeItem(key); } catch (_) {}
      if (!quiet) draw();
      onChoose();
    }
    function draw(){
      if (!host) return;
      const list = choices(), now = list.find((one) => one.id === clean(scope.branch_id)) || list[0];
      ui.patch(host, now ? `<button type="button" class="fms-btn collapse fmf-branch" data-branch-menu aria-haspopup="menu" aria-label="${esc(`${word('branch', 'Branch')}: ${now.label}`)}"${now.id ? ' data-chosen' : ''}${core.tip(now.label)}><i class="fas fa-location-dot" aria-hidden="true"></i><span>${esc(now.label)}</span><i class="fas fa-chevron-down" aria-hidden="true"></i></button>` : '');
    }
    const onClick = (event) => { const at = event.target.closest('[data-branch-menu]'); if (at) ui.menu(at, { align:'end', label:word('branch', 'Branch'), items:choices().map((one) => ({ label:one.label, chosen:one.id === clean(scope.branch_id), onSelect:() => choose(one.id) })) }); };
    // The kept choice counts from the first read; one that is gone, or no longer this person's, is all of them again.
    try { const kept = clean(localStorage.getItem(key)); if (kept) scope.branch_id = kept; } catch (_) {}
    const watch = allows('view', context) ? data.watch(['branches'], () => { if (scope.branch_id && !choices().some((one) => one.id === scope.branch_id)) choose('', { quiet:true }); draw(); }) : null;
    return {
      into(next){ if (host !== next) { host?.removeEventListener('click', onClick); host = next; host.addEventListener('click', onClick); } draw(); },
      destroy(){ watch?.stop(); host?.removeEventListener('click', onClick); }
    };
  }

  // ---- The company's app -----------------------------------------------------------------------------------

  const VIEWS = {
    overview:{ screen:'overview', title:() => t('overview', 'Overview'), about:() => t('about_overview', 'What is owed, what is due and the cash ahead.') },
    in:{ screen:'list', params:{ direction:'in' }, title:() => t('money_in', 'Money in'), about:() => t('about_in', 'Invoices, payments and payouts.') },
    out:{ screen:'list', params:{ direction:'out' }, title:() => t('money_out', 'Money out'), about:() => t('about_out', 'Bills, expenses and receipts.') },
    jobs:{ screen:'jobs', title:() => t('jobs', 'Jobs'), about:() => t('about_jobs', 'What each project makes.') }
  };
  /** What is looked for in a list: words, days, order. Its part of the address. */
  const FIND = { q:'financeFind', period:'financePeriod', sort:'financeSort' };
  const KEYS = ['financeView', 'financeList', 'financeRecord', 'financeNew', ...Object.values(FIND)];
  const findOf = (route) => Object.fromEntries(Object.entries(FIND).map(([id, key]) => [id, clean(route[key])]));
  const NO_FIND = Object.fromEntries(Object.values(FIND).map((key) => [key, null]));
  /* Links made before GP-750, by other apps, notifications and pins: read once, and the address says the new words. */
  const OLD_VIEWS = { projects:['jobs'], cashflow:['overview'], payouts:['in', 'payouts'], invoices:['in'], receipts:['out', 'receipts'], disputes:['in', 'disputes'] };
  /* A list named without its place is in the one that has it. */
  const LIST_VIEWS = { to_pay:'out', receipts:'out', expenses:'out', open:'in', overdue:'in', to_invoice:'in', financing:'in', payments:'in', payouts:'in', credits:'in', disputes:'in' };
  function modern(route){
    const next = { ...route }, old = OLD_VIEWS[clean(route.financialView)];
    if (!clean(route.financeView) && !old && LIST_VIEWS[clean(route.financeList)]) next.financeView = LIST_VIEWS[clean(route.financeList)];
    if (old) { next.financeView = old[0]; next.financeList = clean(route.financeList) || old[1] || ''; }
    if (!clean(next.financeRecord)) { if (clean(route.invoice)) next.financeRecord = `invoice:${clean(route.invoice)}`; else if (clean(route.receipt)) next.financeRecord = `receipt:${clean(route.receipt)}`; }
    const form = { take_payment:'payment', new_invoice:'invoice', new_expense:'expense' }[clean(route.moneyView)];
    if (form && !clean(next.financeNew)) next.financeNew = form;
    return next;
  }
  const isOld = (route) => ['financialView', 'invoice', 'receipt', 'moneyView'].some((key) => clean(route[key]));
  const FORGET = { financialView:null, invoice:null, receipt:null, moneyView:null };

  function createCompany(context = {}){
    const root = context.roots?.main || context.root;
    if (!root) return { destroy(){} };
    core.ensureStyles();
    const standalone = clean(context.params?.standalone), scope = {};
    let view = null, screen = null, alive = true, active = true, params = {}, standing = null; // standing: the address as it was last shown; view: null = nothing drawn yet, '' = nothing to show
    root.innerHTML = '<div class="fms-app fmf-app"><div data-head></div><div class="fms-app-body" data-area></div></div>';
    const head = root.querySelector('[data-head]'), area = root.querySelector('[data-area]');
    // Overview shows what needs attention itself.
    const branch = branchPicker({ context, scope, onChoose(){ tools?.count(); if (screen) { screen.ctx.setScope({ branch_id:clean(scope.branch_id) }); if (clean(read().financeRecord) || clean(read().financeNew)) go({ record:'' }, { replace:true }); } } });
    const tools = toolbar({ slotId:'financials.header.end', context, scope, ctx:() => screen?.ctx, hides:() => (view === 'overview' ? 'attention' : '') });
    const read = () => modern(obj(nav()?.read?.()));

    /** next: { view, list, find, record, form, params }. What is given changes; a new place closes what was open. */
    function go(next = {}, { replace = false, quiet = false } = {}){
      const route = { tab:'financials', ...FORGET };
      if (next.view !== undefined) Object.assign(route, { financeView:clean(next.view) || null, financeList:null, financeRecord:null, financeNew:null, ...NO_FIND });
      if (next.list !== undefined) Object.assign(route, { financeList:clean(next.list) || null, ...NO_FIND });
      if (next.find) for (const [id, key] of Object.entries(FIND)) route[key] = clean(next.find[id]) || null;
      if (next.record !== undefined) Object.assign(route, { financeRecord:clean(next.record) || null, financeNew:null });
      if (next.form !== undefined) { route.financeNew = clean(next.form) || null; if (clean(next.form)) route.financeRecord = clean(obj(next.params).record_id || obj(obj(next.params).record).id) || null; }
      const wanted = { ...read(), ...route }, target = { record:clean(wanted.financeRecord), form:clean(wanted.financeNew) };
      if (!quiet && core.record?.holds(area, target, () => go(next, { replace }), { moved:next.view !== undefined && next.view !== view })) return;
      params = obj(next.params);
      core.travel(nav(), route, { source:'financials', keys:[...KEYS, ...Object.keys(FORGET)], replace });
      if (!quiet) apply(wanted);
    }
    function apply(route){
      if (!alive || (!standalone && route.tab && route.tab !== 'financials')) return;
      const now = modern(route), wanted = standalone || window.AppChrome.resolve('financials', clean(now.financeView), context);
      const target = { record:clean(now.financeRecord), form:clean(now.financeNew), params };
      // Back, with something typed: the address goes back to it until the person has answered.
      if (core.record?.holds(area, target, () => apply(route), { moved:wanted !== view, stay:() => { if (standing) core.travel(nav(), { tab:'financials', ...standing }, { source:'financials', keys:KEYS }); } })) return;
      standing = Object.fromEntries(KEYS.map((key) => [key, clean(now[key]) || null]));
      if (wanted !== view) { view = wanted; drawHead(); drawScreen(now); }
      if (!screen) return;
      screen.show({ list:clean(now.financeList), find:findOf(now), record:clean(now.financeRecord) });
      params = {};
      // The panel's file is read when something is first opened, or when what is open has to close.
      if (target.record || target.form || core.record) void core.load('record.js').then(() => { if (alive && screen) core.record.sync(screen.ctx, target); });
    }
    function drawHead(){
      if (standalone) return;
      head.innerHTML = window.AppChrome.header({ title:t('financials', 'Financials'), icon:'fa-chart-line', tabs:window.AppChrome.tabs('financials', view, 'data-finance-view', context), actions:'<span class="fmf-branch-place" data-branch></span><span data-actions></span>' });
      tools.into(head.querySelector('[data-actions]')); branch.into(head.querySelector('[data-branch]'));
    }
    function drawScreen(route){
      screen?.destroy(); screen = null;
      window.FirstMateSidePanel?.of(area)?.close('host');
      if (!allows('view', context) || !view) { area.innerHTML = LOCKED(); return; }
      area.replaceChildren();
      const place = VIEWS[view];
      screen = core.mountView(place.screen, area, context, { params:{ ...place.params, list:clean(route.financeList), ...findOf(route) }, scope, go, area:() => area });
      if (!active) screen.setActive(false);
      tools.draw();
    }
    const onClick = (event) => { const tab = event.target.closest('[data-finance-view]'); if (tab && head.contains(tab)) go({ view:tab.dataset.financeView }); };
    root.addEventListener('click', onClick);
    const unregister = standalone ? null : nav()?.registerHandler?.(`financials:${context.instanceId || 'main'}`, { priority:400, apply });
    const layout = () => { if (!standalone) { const next = window.AppChrome.resolve('financials', clean(read().financeView), context); if (next !== view) apply(read()); else drawHead(); } };
    window.addEventListener('fm:app-placements:updated', layout); window.addEventListener('fm:app-subviews:updated', layout);
    const release = standalone ? null : window.Portal?.assistantContext?.set?.('financials', () => ({ subtab:view, ...(scope.branch_id ? { branch_id:scope.branch_id } : {}), ...screen?.context() }));
    // Mounted while the address still names another tab: the first screen is drawn all the same.
    const at = standalone ? {} : obj(nav()?.read?.()), first = at.tab && at.tab !== 'financials' ? {} : at;
    apply(first);
    if (isOld(first)) core.travel(nav(), { tab:'financials', ...FORGET, ...Object.fromEntries(KEYS.map((key) => [key, clean(modern(first)[key]) || null])) }, { source:'financials', keys:[...KEYS, ...Object.keys(FORGET)], replace:true });
    // The other places' files once this one is up: the first switch to each is not a blank page.
    (window.requestIdleCallback || setTimeout)(() => { if (alive) for (const id of ['list', 'jobs', 'overview', 'attention', 'cash']) core.view(id).catch(() => {}); });
    return {
      setActive(value){ active = !!value; tools.pause(!active); screen?.setActive(active); },
      refresh:() => screen?.refresh(),
      update(next){ context = { ...context, ...next }; drawHead(); },
      destroy(){ alive = false; release?.(); unregister?.(); branch.destroy(); tools.destroy(); screen?.destroy(); root.removeEventListener('click', onClick); window.removeEventListener('fm:app-placements:updated', layout); window.removeEventListener('fm:app-subviews:updated', layout); root.replaceChildren(); }
    };
  }

  // ---- A project's tab -------------------------------------------------------------------------------------

  const projectOf = (context) => clean(obj(context.project || context.activeProject || context.entity).id || context.projectId || context.entityId);

  function createProject(context = {}){
    const root = context.panelRoot || context.roots?.main || context.root;
    let made = null, active = context.active !== false;
    function make(){
      const projectId = projectOf(context);
      if (made?.projectId === projectId) return;
      made?.destroy(); made = null;
      if (!root || !projectId) return;
      core.ensureStyles();
      const scope = { project_id:projectId };
      root.innerHTML = '<div class="fms-app fmf-app"><div class="fmf-project" data-area><div class="fmf-rail" data-rail></div><div class="fmf-list" data-list></div></div></div>';
      const area = root.querySelector('[data-area]');
      if (!allows('view', context)) { area.innerHTML = LOCKED(); made = { projectId, destroy(){ root.replaceChildren(); } }; return; }
      const OWN = ['financeList', 'financeRecord', 'financeNew'];
      let params = {}, alive = true, standing = null;
      const read = () => modern(obj(nav()?.read?.()));
      const mine = (route) => !clean(route.project) || clean(route.project) === projectId;
      function go(next = {}, { replace = false, quiet = false } = {}){
        const route = { ...FORGET };
        if (next.list !== undefined) route.financeList = clean(next.list) || null;
        if (next.record !== undefined) Object.assign(route, { financeRecord:clean(next.record) || null, financeNew:null });
        if (next.form !== undefined) { route.financeNew = clean(next.form) || null; if (clean(next.form)) route.financeRecord = clean(obj(next.params).record_id || obj(obj(next.params).record).id) || null; }
        const wanted = { ...read(), ...route };
        if (!quiet && core.record?.holds(area, { record:clean(wanted.financeRecord), form:clean(wanted.financeNew) }, () => go(next, { replace }))) return;
        params = obj(next.params);
        core.travel(nav(), route, { source:'project-money', keys:[...OWN, ...Object.keys(FORGET)], replace });
        if (!quiet) apply(wanted);
      }
      let list = null;
      const tools = toolbar({ slotId:'project.financials.header.end', context, scope, ctx:() => list?.ctx });
      const options = { scope, go, area:() => area };
      list = core.mountView('list', area.querySelector('[data-list]'), context, { ...options, params:{ list:clean(read().financeList), end:(host) => tools.into(host) } });
      const rail = core.mountView('profit', area.querySelector('[data-rail]'), context, options);
      function apply(route){
        if (!alive || !active || !mine(route) || (route.projectTab && route.projectTab !== 'money')) return;
        const now = modern(route), target = { record:clean(now.financeRecord), form:clean(now.financeNew), params };
        if (core.record?.holds(area, target, () => apply(route), { stay:() => { if (standing) core.travel(nav(), { ...standing }, { source:'project-money', keys:OWN }); } })) return;
        standing = Object.fromEntries(OWN.map((key) => [key, clean(now[key]) || null]));
        params = {};
        list.show({ list:clean(now.financeList), record:target.record });
        if (target.record || target.form || core.record) void core.load('record.js').then(() => { if (alive) core.record.sync(list.ctx, target); });
      }
      const unregister = nav()?.registerHandler?.('project-money-route', { priority:600, apply });
      made = {
        projectId, apply:() => apply(obj(nav()?.read?.())),
        setActive(value){ tools.pause(!value); list.setActive(value); rail.setActive(value); if (value) made.apply(); },
        refresh:() => list.ctx.data.reload(),
        context:() => ({ project_id:projectId, ...rail.context(), ...list.context() }),
        openSettings:tools.openSettings,
        destroy(){ alive = false; unregister?.(); tools.destroy(); list.destroy(); rail.destroy(); root.replaceChildren(); }
      };
      made.setActive(active);
    }
    make();
    return {
      setActive(value, next){ if (next) context = { ...context, ...next }; active = !!value; make(); made?.setActive?.(active); },
      setVisible(value){ this.setActive(value); },
      activate(next){ this.setActive(true, next); },
      deactivate(){ this.setActive(false); },
      update(next){ context = { ...context, ...next }; make(); },
      refresh:() => made?.refresh?.(),
      context:() => made?.context?.() || {},
      openSettings:() => made?.openSettings?.(),
      reset(){ made?.destroy(); made = null; },
      unmount(){ this.reset(); },
      destroy(){ this.reset(); }
    };
  }

  // ---- Registration ----------------------------------------------------------------------------------------

  /** One screen for a widget, a pin, the assistant or another app: `params.view` is overview, in, out, jobs, profit, attention, cash or one (one record or form). */
  function mountView(context = {}){
    const root = context.roots?.main || context.root, params = obj(context.params), view = clean(params.view) || 'overview';
    if (!root) return { destroy(){} };
    if (!allows('view', context)) { root.innerHTML = LOCKED(); return { ctx:{ setScope(){} }, refresh(){}, setActive(){}, serialize:() => ({}), context:() => ({}), destroy(){ root.replaceChildren(); } }; }
    const place = VIEWS[view] || { screen:view };
    // On a dashboard it is a tile: as tall as its row, or as a few of its rows where the page has no height of its own.
    const tile = clean(params.tile) || (context.surface === 'dashboard' ? view : '');
    const screen = core.mountView(place.screen, root, context, { params:{ widget:true, ...place.params, ...params, ...(tile ? { tile } : {}) }, scope:{ ...(clean(params.project_id) ? { project_id:clean(params.project_id) } : {}), ...(clean(params.branch_id) ? { branch_id:clean(params.branch_id) } : {}) } });
    if (tile) screen.root.classList.add('in-tile');
    return screen;
  }

  runtime.registerApp({
    id:'portal.financials', package:'financials', kind:'portal_tab', title:t('financials', 'Financials'), label:t('financials', 'Financials'), icon:'fa-chart-line', order:52,
    surfaces:['portal_tab'], regions:['main'], visible:true, fullBleed:true, mount:createCompany
  });
  window.AppChrome?.registerGroup?.({ id:'financials', parent:'portal.financials', routeParam:'financeView', title:t('financials', 'Financials'), icon:'fa-chart-line', default:'overview',
    members:Object.entries(VIEWS).map(([id, view]) => ({ id, title:view.title(), description:view.about() })),
    mount:(view, context) => createCompany({ ...context, params:{ ...context.params, standalone:view } }) });
  runtime.registerApp({
    id:'project.money', kind:'project_modal_app', terminologyKey:'money.project_tab', title:t('financials', 'Financials'), label:t('financials', 'Financials'), icon:'fa-dollar-sign', order:60,
    visible:true, enabled:(context = {}) => context.moneyEnabled !== false && moneyOn(), surfaces:['project_modal'], regions:['main'], requiresContext:['project'],
    // The one loader the project window shows while the tab opens is the tab's own.
    panelHtml(){ core.ensureStyles(); return `<div class="fms-app fmf-app" role="status" aria-label="${esc(t('loading', 'Loading'))}"><div class="fmf-project"><div class="fmf-rail"><div class="fms">${ui.skeleton(5, { lead:false })}</div></div><div class="fmf-list"><div class="fms">${ui.skeleton(7)}</div></div></div></div>`; },
    mount:createProject
  });
  // Whether the organization has Financials on (platform.money), asked before the tab opens: only a yes shows it.
  function moneyOn(){ const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags; return !!flags?.current?.() && (flags.has?.('platform', 'money') === true || flags.value?.('platform', 'money', undefined) === true); }

  window.FirstMateFinanceApp = { mountView, VIEWS:Object.keys(VIEWS) };
  window.Portal = window.Portal || {};
  window.Portal.modules = window.Portal.modules || {};
})();
