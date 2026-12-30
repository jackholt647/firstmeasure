/* public/libraries/apps/payroll/app.js
 *
 * The Payroll app and the Timesheets app: the header, the four places and the routes (GP-743). What is in each place is
 * its own file, built from core.js; docs/architecture/payroll-app.md is the map. Money is not moved here: a pay run is
 * checked, approved, exported to Gusto, QuickBooks Payroll or similar, and marked done (docs/architecture/pay-rules.md).
 *
 *   Pay runs    (runs.js)        past and coming pay runs beside the one that is open
 *   People      (people.js)      what each person is owed; opening someone shows why and how they are paid (person.js)
 *   Timesheets  (timesheets.js)  everyone's hours for payroll managers, your own for someone with only the time clock
 *   My pay      (my-pay.js)      your own earnings and payments
 *
 * Header: what needs a person (attention.js), Export (export.js) and Settings (apps/settings/payroll.js).
 *
 * Every place can be linked to, so Back, a notification and the assistant all open it the same way:
 *   payrollView   upcoming | payees | timesheets | mine, and the names old links use: history, review, approvals (Pay
 *                 runs), exports (Export over Pay runs), settings (Settings over Pay runs)
 *   payrollRun    a pay run: its id, or <schedule id>~<pay date> for one not drafted
 *   payrollWhy    a person: <payee type>:<payee id>; payrollWhyTab opens a part of it
 *   payrollWeek   the week Timesheets shows, by its Monday; none is this week
 *   payrollPerson whose hours are open in Timesheets: <user id>, or <user id>~<day> for one day of them
 *
 * The assistant is the page's own (docs/architecture/assistant-dock.md): nothing here opens or draws one. The app tells
 * it what is on screen (Portal.assistantContext) and its suggested questions are config library data
 * (guided_tab_faqs/portal.payroll...).
 */
(function(){
  'use strict';

  const runtime = window.FirstMateEmbeddableApps;
  const core = window.FirstMatePayrollCore;
  if (!runtime?.registerApp || !core) return;
  const { clean, obj, arr, num, t, esc, allows, feature, orgOf, approvalsSeen, ui } = core;

  /* Each view a widget, a link or a pin may name: [id, title, the action it needs, the screen it is]. */
  const VIEWS = [
    ['upcoming', 'Pay runs', 'view.runs', 'runs'],
    ['payees', 'People', 'view.payees', 'people'],
    ['timesheets', 'Timesheets', 'view.timesheets', 'timesheets'],
    ['mine', 'My pay', 'view.mine', 'mine'],
    ['review', 'Needs attention', 'view.review', 'attention'],
    ['approvals', 'Approvals', 'view.approvals', 'runs'],
    ['history', 'Past pay runs', 'view.history', 'runs'],
    ['exports', 'Export', 'view.reports', 'export'],
    ['settings', 'Settings', 'view.settings', 'settings']
  ];
  const viewNeeds = Object.fromEntries(VIEWS.map(([id, , needs]) => [id, needs]));
  const screenOf = Object.fromEntries(VIEWS.map(([id, , , screen]) => [id, screen]));
  /* The app's tabs. The other views open inside one of them. */
  const TABS = [
    ['upcoming', 'Pay runs', 'Past and coming pay runs, who is in each and what they are paid.'],
    ['payees', 'People', 'What each person is owed, and why.'],
    ['timesheets', 'Timesheets', 'Clocked hours to approve.'],
    ['mine', 'My pay', 'What you have earned and been paid.']
  ];
  const RUN_VIEWS = ['upcoming', 'review', 'approvals', 'history', 'exports', 'settings'];
  const tabOf = (view) => RUN_VIEWS.includes(clean(view)) || !clean(view) ? 'upcoming' : clean(view);
  const tabAllowed = (id, context) => id === 'upcoming' ? allows('view.runs', context) || allows('view.approvals', context) : allows(viewNeeds[id], context);

  // Screens whose files load with the page.
  core.defineView('mine', { mount(host, ctx){
    if (!window.FirstMateMyPay?.mount) { host.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:t('view_failed', 'Payroll could not be opened.') }); return {}; }
    const handle = window.FirstMateMyPay.mount(host, { orgId:ctx.orgId, projected:ctx.can('mine.projected') });
    return { refresh:() => handle?.refresh?.(), destroy:() => handle?.destroy?.() };
  } });
  // Never routed: the page's route stays Payroll's.
  /** `at`: a place in them (who, plans, days, hours), or one thing (`pay:role:<id>`, `plan:<id>`, a pay schedule's id). */
  function mountSettings(host, orgId, at = '', beside = false){
    if (!window.FirstMatePayrollSettings?.mount) { host.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:t('settings_unavailable', 'Payroll settings could not be loaded.') }); return null; }
    return window.FirstMatePayrollSettings[beside ? 'open' : 'mount'](host, { className:'pp fmp-settings', orgId, branchId:clean(window.__APP?.userBranchId || 'default'), routeTab:'payroll', routed:false, at, embedded:true, showToast:(title, message, ok) => core.toast(title, message, ok !== false) });
  }
  core.defineView('settings', { mount(host, ctx){ const handle = mountSettings(host, ctx.orgId, clean(ctx.params.at || ctx.params.schedule_id)); return { destroy:() => handle?.destroy?.() }; } });

  /** A view for a widget, the assistant or another app: `params.standalone` names it (VIEWS). */
  function mountView(context = {}){
    const root = context.roots?.main || context.root;
    if (!root) return { destroy(){} };
    const view = clean(context.params?.standalone) || 'upcoming';
    // Someone's own hours need the time clock, whatever else they may see.
    const needs = view === 'timesheets' && context.params?.mine === true ? 'timesheets.mine' : viewNeeds[view];
    if (view !== 'my_timesheets' && needs && !allows(needs, context)) { core.ensureStyles(); root.innerHTML = `<div class="fmp">${ui.state({ icon:'fa-lock', title:t('not_available', 'Nothing in Payroll is available to you here.') })}</div>`; return { destroy(){ root.replaceChildren(); }, refresh(){} }; }
    return core.mountView(screenOf[view] || 'runs', root, context, { params:{ view } });
  }

  /** The part of a route that says where Timesheets is, in Payroll and in its own app. */
  const timesheetsPlace = (next) => ({ ...(next.week !== undefined ? { payrollWeek:clean(next.week) || null } : {}), ...(next.worker !== undefined ? { payrollPerson:clean(next.worker) || null } : {}) });

  /** Changes where the page is. What was opened from here and is closed again goes back to that entry: a new one like it would be a Back that does nothing. */
  function travel(nav, route, { source, replace }){
    const ownedKeys = Object.keys(route).filter((key) => key !== 'tab');
    if (!nav?.navigate) return;
    if (!replace || !nav.replace) { nav.navigate(route, { source, ownedKeys }); return; }
    const entries = window.navigation?.entries?.() || [], before = entries[window.navigation?.currentEntry?.index - 1];
    if (before?.url && before.url !== location.href && before.url === nav.urlFor?.(route)?.href) Promise.resolve(window.navigation.traverseTo(before.key).finished).catch(() => {});
    else nav.replace(route, { source, ownedKeys });
  }

  // ---- The Payroll tab -------------------------------------------------------------------------------------

  /*
   * The header's buttons (docs/architecture/slots.md): the slot payroll.header.end, whose items, words, icons and order
   * are data. A button does what the same button did before its data arrived, and is not drawn for someone who may not
   * use it (a permission is the handler's to know, never the item's `when`).
   */
  const HEADER_SLOT = 'payroll.header.end';
  const HEADER_BUTTONS = [['payroll.attention', 'attention', 'view.review'], ['payroll.export', 'export', 'view.reports'], ['payroll.settings', 'settings', 'view.settings']];
  for (const [id, act, needs] of HEADER_BUTTONS) window.AppSlots?.handler?.(id, {
    run:(ctx) => obj(ctx.payroll).open?.(act),
    state:(ctx) => (obj(ctx.payroll).can?.(needs) ? (act === 'attention' ? { badge:num(obj(ctx.payroll).attention) } : {}) : { hidden:true }),
    attributes:() => ({ 'data-payroll-act':act }),
    // The markup ui.button and ui.iconButton draw, so nothing moves when the slot takes the buttons' place.
    content:(ctx, item, { label, icon, state }) => ui.icon(icon) + (act === 'settings' ? '' : `<span>${esc(label)}</span>`) + (state.badge ? `<b class="fmp-count">${esc(state.badge)}</b>` : '')
  });

  function createTab(context = {}){
    const root = context.roots?.main || context.root;
    if (!root) return { destroy(){} };
    core.ensureStyles();
    const orgId = orgOf(context);
    const standalone = clean(context.params?.standalone);
    const nav = () => window.Portal?.navigation;
    const readRoute = () => obj(nav()?.read?.());
    let alive = true, active = true, view = '', screen = null, settingsWindow = null, settingsPage = null, watch = null, attention = 0, headerSlot = null, stripSize = null;

    /* What a route asks for: a tab this person has, and what to open in it. */
    function target(route){
      const asked = clean(route.payrollView);
      const tab = standalone || window.AppChrome.resolve('payroll', tabOf(asked), context);
      return { tab, focus:asked && asked !== tab && tab === 'upcoming' ? asked : '', run:clean(route.payrollRun), person:clean(route.payrollWhy), personTab:clean(route.payrollWhyTab), period:clean(route.payrollPeriod), week:clean(route.payrollWeek), worker:clean(route.payrollPerson) };
    }
    function go(next = {}, { replace = false } = {}){
      const route = { tab:'payroll' };
      if (next.view !== undefined) Object.assign(route, { payrollView:clean(next.view) || null, payrollRun:null, payrollWhy:null, payrollWhyTab:null, payrollPeriod:null, payrollWeek:null, payrollPerson:null });
      if (next.run !== undefined) route.payrollRun = clean(next.run) || null;
      if (next.person !== undefined) Object.assign(route, { payrollWhy:clean(next.person) || null, payrollWhyTab:clean(next.personTab) || null });
      if (next.period !== undefined) route.payrollPeriod = clean(next.period) || null;
      Object.assign(route, timesheetsPlace(next));
      travel(nav(), route, { source:'payroll', replace });
      apply({ ...readRoute(), ...route });
    }
    function openSettings(at = ''){
      if (!alive || !allows('view.settings', context)) return;
      // Already open: what was asked for is shown there.
      if (settingsWindow) { if (clean(at)) settingsPage?.show?.(clean(at)); return; }
      let settings = null;
      const opened = window.AppChrome?.settingsModal?.({ id:'payroll-settings', title:t('settings_title', 'Payroll settings'), icon:'fa-money-check-dollar', animated:true, onClose(){
        if (settingsWindow === opened) settingsWindow = settingsPage = null;
        // The header is drawn again by a save: focus goes to the gear that is there now.
        if (!root.contains(document.activeElement)) root.querySelector('[data-payroll-act="settings"]')?.focus({ preventScroll:true });
      },
        // Something typed is not saved: the X, Escape and a click outside ask first, at the X.
        canClose(_reason, modal){ if (!settings?.unsaved?.()) return true; settings.discard(modal.element.querySelector('[data-settings-modal-close]')).then((yes) => { if (yes) modal.close(); }); return false; }, render:(body) => {
        settings = settingsPage = mountSettings(body, orgId, clean(at), true);
        return settings;
      } }) || null;
      settingsWindow = opened;
    }
    /* Someone without payroll management has Pay runs only while a pay run is waiting for them: asked when Payroll opens or
       is come back to, and when a link names a run (they may have been asked to approve it since). */
    let asking = false;
    function askWaiting(){
      if (asking || !alive || allows('view.runs', context) || !feature('apps.payroll') || !window.PayrollAPI?.approvals?.mine || !orgId) return;
      asking = true;
      window.PayrollAPI.approvals.mine(orgId).then((result) => {
        const before = approvalsSeen.get(orgId);
        approvalsSeen.set(orgId, num(result?.count));
        if (alive && before !== num(result?.count)) layout();
      }).catch(() => {}).then(() => { asking = false; });
    }
    function apply(route){
      if (!alive || (!standalone && route.tab && route.tab !== 'payroll')) return;
      if (clean(route.payrollRun)) askWaiting();
      const wanted = target(route);
      // A link to Settings (payrollView 'settings', maybe with what to open there): the window opens over Pay runs,
      // and the route names Pay runs again, so Back and a reload do not open it a second time.
      if (clean(route.payrollView) === 'settings') {
        openSettings(route.settingsEntity);
        nav()?.replace?.({ tab:'payroll', payrollView:view || null, settingsEntity:null }, { source:'payroll-settings', ownedKeys:['payrollView', 'settingsEntity'] });
      }
      if (wanted.tab !== view) { view = wanted.tab; drawShell(); drawScreen(); }
      screen?.show(wanted);
    }

    function headerActions(){
      const buttons = [];
      if (allows('view.review', context) && attention) buttons.push(ui.button({ label:t('needs_attention', 'Needs attention'), icon:'fa-triangle-exclamation', tone:'warn', attrs:'data-payroll-act="attention"', collapse:true, count:attention }));
      if (allows('view.reports', context)) buttons.push(ui.button({ label:t('export', 'Export'), icon:'fa-arrow-up-from-bracket', attrs:'data-payroll-act="export"', collapse:true }));
      if (allows('view.settings', context)) buttons.push(ui.iconButton({ label:t('settings_title', 'Payroll settings'), icon:'fa-gear', attrs:'data-payroll-act="settings"' }));
      return buttons.join('');
    }
    function drawShell(){
      const tabs = standalone ? '' : window.AppChrome.tabs('payroll', view, 'data-payroll-view', context);
      const head = standalone ? '' : window.AppChrome.header({ title:t('payroll', 'Payroll'), icon:'fa-money-check-dollar', tabs, actions:`<span class="fmp-header-actions" data-payroll-actions>${headerActions()}</span>` });
      let frame = root.querySelector(':scope > .fmp-app');
      if (!frame) { root.innerHTML = '<div class="fmp-app"><div data-payroll-head></div><div class="fmp-app-body" data-payroll-host></div></div>'; frame = root.firstElementChild; }
      frame.querySelector('[data-payroll-head]').innerHTML = head;
      // On a phone the tabs scroll: the chosen one stays in sight, also when a button beside them grows.
      const strip = frame.querySelector('.app-tabs'), chosen = strip?.querySelector('[aria-current="page"]');
      stripSize?.disconnect();
      if (chosen) { stripSize = new ResizeObserver(() => { if (strip.scrollWidth > strip.clientWidth) strip.scrollLeft = chosen.offsetLeft - strip.offsetLeft - (strip.clientWidth - chosen.offsetWidth) / 2; }); stripSize.observe(strip); }
      mountHeaderSlot();
    }
    /* The buttons as data, in place of the ones just drawn. One slot for as long as the tab is open: a header drawn
       again takes it back, so it keeps its focus and an organization's own buttons. */
    function mountHeaderSlot(){
      const drawn = root.querySelector('[data-payroll-actions]'), slots = window.AppSlots;
      if (!drawn) return;
      const payroll = { view, attention, can:(action) => allows(action, context), open:pressed };
      if (headerSlot) { drawn.replaceWith(headerSlot.element); headerSlot.update({ payroll }); return; }
      if (!slots?.has?.(HEADER_SLOT)) return;
      const element = document.createElement('app-slot');
      element.dataset.payrollActions = '';
      drawn.replaceWith(element);
      headerSlot = slots.mount(element, HEADER_SLOT, { context:{ payroll } });
    }
    function drawActions(){
      if (headerSlot) { headerSlot.update({ payroll:{ attention } }); return; }
      const slot = root.querySelector('[data-payroll-actions]');
      if (slot) ui.patch(slot, headerActions());
    }
    /* Needs attention makes room for itself when there is something, and gives it back after the last: the tabs beside it slide. */
    function showAttention(next){
      const was = attention, button = () => root.querySelector('[data-payroll-act="attention"]');
      attention = next;
      const slide = (node, closing) => {
        if (!node?.offsetWidth || matchMedia('(prefers-reduced-motion:reduce)').matches) return null;
        const open = { width:`${node.offsetWidth}px`, overflow:'hidden' }, shut = { width:'0px', paddingInline:'0px', marginInlineEnd:'-8px', opacity:0, overflow:'hidden' };
        return node.animate(closing ? [open, shut] : [shut, open], { duration:260, easing:'cubic-bezier(.22,.8,.24,1)', fill:closing ? 'forwards' : 'none' });
      };
      const closing = was && !next ? slide(button(), true) : null;
      if (closing) { closing.onfinish = () => { if (alive) drawActions(); closing.cancel(); }; return; }
      drawActions();
      if (!was) slide(button(), false);
    }
    function pressed(act){ if (act === 'settings') openSettings(); else openHere(act); }
    function drawScreen(){
      const host = root.querySelector('[data-payroll-host]');
      const before = screen;
      screen = null;
      before?.destroy();
      host.replaceChildren();
      if (!view) { host.innerHTML = `<div class="fmp">${ui.state({ icon:'fa-money-check-dollar', title:t('not_available', 'Nothing in Payroll is available to you here.') })}</div>`; return; }
      screen = core.mountView(screenOf[view], host, context, { params:{ view, standalone:'' }, go });
      if (!active) screen.setActive(false);
    }
    async function openHere(id){
      const loaded = await core.view(id);
      if (alive && screen) loaded.open?.(screen.ctx, screen.context());
    }
    function onClick(event){
      const button = event.target.closest('[data-payroll-act]');
      if (button && root.contains(button)) {
        // The slot runs its own buttons.
        if (!button.closest('app-slot')) pressed(button.dataset.payrollAct);
        return;
      }
      const tab = event.target.closest('[data-payroll-view]');
      if (!tab || !root.contains(tab) || tab.closest('[data-payroll-host]')) return;
      go({ view:tab.dataset.payrollView });
    }
    const unregister = standalone ? null : nav()?.registerHandler?.(`payroll-tab:${context.instanceId || 'main'}`, { priority:400, apply });
    // GP-474: a view pinned to the left column on its own leaves the strip, and stands alone when opened from its pin.
    const layout = () => { if (standalone) return; const wanted = target(readRoute()); if (wanted.tab !== view) apply(readRoute()); else drawShell(); };
    root.addEventListener('click', onClick);
    // Reaching for Payroll settings (or the header's menu, on a phone) reads its assistant ahead, so both open together.
    const reach = (event) => {
      if (!event.target.closest?.('[data-payroll-act="settings"],[data-slot-more]') || !allows('view.settings', context)) return;
      root.removeEventListener('pointerover', reach);
      void window.FirstMatePayrollSettings?.warm?.(orgId);
    };
    root.addEventListener('pointerover', reach);
    window.addEventListener('fm:app-placements:updated', layout);
    window.addEventListener('fm:app-subviews:updated', layout);

    view = target(readRoute()).tab;
    drawShell();
    drawScreen();
    apply(standalone ? {} : readRoute());
    if (!standalone) window.AppSlots?.ready?.then?.(() => { if (alive && !headerSlot) mountHeaderSlot(); });

    if (orgId && allows('view.review', context)) {
      const data = core.store(orgId);
      watch = data.watch(['attention'], () => { const next = num(obj(data.get('attention')).total); if (next !== attention) showAttention(next); });
    }
    // The other tabs' files, once this one is up: the first switch to each is not a blank page.
    (window.requestIdleCallback || setTimeout)(() => { if (alive && !standalone) for (const [id] of TABS) if (id !== view && tabAllowed(id, context)) core.view(screenOf[id]).catch(() => {}); });
    askWaiting();
    // What the assistant is told is on screen; `suggest` picks its suggested questions for that state (guided_tab_faqs).
    const releaseAssistant = standalone ? null : window.Portal?.assistantContext?.set?.('payroll', () => ({ subtab:view, ...screen?.context() }));

    return {
      destroy(){
        alive = false; settingsWindow?.close?.(); settingsWindow = null; watch?.stop(); stripSize?.disconnect(); headerSlot?.destroy(); headerSlot = null; releaseAssistant?.(); unregister?.(); screen?.destroy();
        root.removeEventListener('click', onClick);
        window.removeEventListener('fm:app-placements:updated', layout); window.removeEventListener('fm:app-subviews:updated', layout);
        root.replaceChildren();
      },
      setActive(value){ active = !!value; watch?.pause(!active); screen?.setActive(active); if (active) askWaiting(); },
      refresh(){ return screen?.refresh(); },
      update(next){ context = { ...context, ...next }; drawShell(); }
    };
  }

  window.FirstMatePayroll = { mountView, ACTIONS:core.ACTIONS, allows, VIEWS:VIEWS.map(([id, title, needs]) => ({ id, title, needs })), TABS:TABS.map(([id, title]) => ({ id, title, sections:id === 'upcoming' ? RUN_VIEWS.slice() : [id] })) };

  runtime.registerApp({
    id:'portal.payroll', package:'payroll', kind:'portal_tab',
    title:t('payroll', 'Payroll'), label:t('payroll', 'Payroll'), icon:'fa-money-check-dollar', order:55,
    surfaces:['portal_tab'], regions:['main'], visible:true, fullBleed:true,
    // Which views open is decided inside by permission and app flag (ACTIONS); who has the tab is App experience.
    mount:createTab
  });

  // ---- The Timesheets app ----------------------------------------------------------------------------------
  /*
   * Timesheets as its own app (docs/architecture/timesheets.md): the same screen, alone under its own header. Whoever
   * has it (App experience) finds Timesheets there and not again inside Payroll; anyone else with Payroll keeps
   * Payroll's Timesheets tab.
   */
  function hasTimesheetsApp(){
    if (!feature('apps.timesheets')) return false;
    const entitlements = window.Portal?.currentUser?.appEntitlements;
    const entry = Array.isArray(entitlements) ? entitlements.find((app) => app?.id === 'portal.timesheets') : null;
    return entry ? entry.allowed === true && !entry.offered : false;
  }
  function createTimesheetsTab(context = {}){
    const root = context.roots?.main || context.root;
    if (!root) return { destroy(){} };
    core.ensureStyles();
    root.innerHTML = `<div class="fmp-app"><div class="fmp-app-title">${window.AppChrome?.header ? window.AppChrome.header({ title:t('timesheets', 'Timesheets'), icon:'fa-business-time', tabs:'' }) : ''}</div><div class="fmp-app-body" data-timesheets-host></div></div>`;
    const host = root.querySelector('[data-timesheets-host]');
    const nav = () => window.Portal?.navigation;
    const target = (route) => ({ week:clean(route.payrollWeek), worker:clean(route.payrollPerson), person:clean(route.payrollWhy), personTab:clean(route.payrollWhyTab) });
    function go(next = {}, { replace = false } = {}){
      const route = { tab:'timesheets', ...timesheetsPlace(next), ...(next.person !== undefined ? { payrollWhy:clean(next.person) || null, payrollWhyTab:clean(next.personTab) || null } : {}) };
      travel(nav(), route, { source:'timesheets', replace });
      screen?.show(target({ ...obj(nav()?.read?.()), ...route }));
    }
    const screen = allows('view.timesheets', context) ? core.mountView('timesheets', host, context, { params:{ view:'timesheets' }, go }) : null;
    const apply = (route) => { if (route?.tab === 'timesheets') screen?.show(target(route)); };
    const unregister = nav()?.registerHandler?.(`timesheets-tab:${context.instanceId || 'main'}`, { priority:400, apply });
    apply(obj(nav()?.read?.()));
    if (!screen) host.innerHTML = `<div class="fmp">${ui.state({ icon:'fa-business-time', title:t('ts_nothing_title', 'No timesheets for you here') })}</div>`;
    const release = window.Portal?.assistantContext?.set?.('timesheets', () => screen?.context() || {});
    return {
      destroy(){ release?.(); unregister?.(); screen?.destroy(); root.replaceChildren(); },
      setActive(value){ screen?.setActive(value); },
      refresh(){ return screen?.refresh(); },
      update(next){ screen?.update(next); }
    };
  }
  runtime.registerApp({
    id:'portal.timesheets', package:'timesheets', kind:'portal_tab',
    title:t('timesheets', 'Timesheets'), label:t('timesheets', 'Timesheets'), icon:'fa-business-time', order:54,
    surfaces:['portal_tab'], regions:['main'], visible:true, fullBleed:true,
    // What shows inside follows the organization's switches and the viewer's permissions (ACTIONS); who has the app is App experience.
    mount:createTimesheetsTab
  });

  window.AppChrome.registerGroup({ id:'payroll', parent:'portal.payroll', routeParam:'payrollView', title:t('payroll', 'Payroll'), icon:'fa-money-check-dollar', default:'upcoming',
    members:TABS.map(([id, title, description]) => ({ id, title:t(`tab_${id}`, title), description, available:(context) => tabAllowed(id, context) && !(id === 'timesheets' && hasTimesheetsApp()) })),
    mount:(view, context) => createTab({ ...context, params:{ ...context.params, standalone:view } }) });
})();
