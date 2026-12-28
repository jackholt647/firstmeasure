/* The Communications app (GP-745, docs/architecture/communications-app.md): one header (title, tabs, Send, settings) over
 * the inbox every channel shares (comms/kit.js), Call lists and Manager view (comms/workspace.js).
 *
 * This file is on the page from the start only to register the app; what draws it is loaded when it is first opened.
 * There is no agent of its own here (GP-687): the page's assistant is told what is on screen (Portal.assistantContext)
 * and works through the published comms actions.
 */
(function(){
  'use strict';
  const Portal = window.Portal = window.Portal || {};
  if (Portal.CommunicationsApp) return;
  const clean = (value) => String(value ?? '').trim();
  const t = (key, english) => globalThis.PlatformLanguage?.text?.('comms', key, english) ?? english;
  const title = () => globalThis.PlatformLanguage?.text?.('chat', 'm_643fa01aa77d59', 'Communications') ?? 'Communications';
  const reduced = () => !!window.matchMedia?.('(prefers-reduced-motion:reduce)').matches;
  const here = document.currentScript?.src || `${location.origin}/libraries/apps/chat/app.js`;
  const calls = () => Portal.CommunicationsWorkspace;
  const on = (group, key) => window.Portal?.appFlags?.has?.(group, key);
  const hub = () => !!on('apps', 'comms') && !!window.CommsAPI;

  // The tabs. Manager view is for people who supervise calls, once FirstMate calling is on.
  const VIEWS = [
    { id:'inbox', title:() => t('kit_inbox', 'Inbox'), icon:'fa-inbox' },
    { id:'lists', title:() => t('calls_lists', 'Call lists'), short:() => t('calls_lists_short', 'Lists'), icon:'fa-list-check', available:() => hub() && Portal.can?.('apps.comms') !== false },
    { id:'manager', title:() => t('calls_manager', 'Manager view'), short:() => t('calls_manager_short', 'Manager'), icon:'fa-headset', available:() => hub() && !!calls()?.canManage?.() }
  ];
  // What older addresses called the inbox's filters.
  const FILTERS = { open:'inbox', unclaimed:'unassigned' };
  const viewOf = (filter) => FILTERS[clean(filter)] || clean(filter);

  /** The inbox's own files, with the first look at Communications. */
  const load = () => Portal.CommunicationsUI.inbox();

  const shells = new Set();
  const current = () => [...shells].reverse().find((shell) => shell.active) || null;

  // Each part shows to who has it: phone setup with texts or calls, the layout to who may change it for everyone.
  const settingsTabs = () => [
      ...(hub() && (Portal.can?.('comms.sms') !== false || Portal.can?.('comms.voice') !== false) ? [{ id:'setup', title:t('calls_phone_setup', 'Phone setup'), icon:'fa-phone' }] : []),
      ...(hub() ? [{ id:'scripts', title:t('calls_scripts', 'Call scripts'), icon:'fa-file-lines' }] : []),
      ...(Portal.util?.mayUse?.('manage_company_settings') !== false && VIEWS.filter((view) => !view.available || view.available()).length > 1 ? [{ id:'layout', title:t('calls_app_layout', 'App layout'), icon:'fa-table-columns' }] : [])
    ];
  function openSettings(tab){
    const chrome = window.AppChrome, tabs = settingsTabs();
    if (!tabs.length) return null;
    // Escape in an open script goes back to the scripts; the next one closes the window.
    const canClose = (reason) => {
      const back = reason === 'escape' && document.querySelector('[data-settings-modal="communications-settings"] .fmcm-scripts-settings.is-editing :is([data-fmaf-leave],[data-fmaf-back],[data-editor-back])');
      if (!back) return true;
      back.click(); return false;
    };
    return chrome.settingsModal({ canClose, id:'communications-settings', title:t('calls_settings', 'Communications settings'), animated:true, selected:tabs.some((entry) => entry.id === tab) ? tab : tabs[0].id, tabs, render:(body, id) => {
      if (id === 'layout') { body.innerHTML = `<div class="fmcm-layout-settings">${chrome.settings('communications')}</div>`; return null; }
      const pane = document.createElement('div');
      pane.className = id === 'scripts' ? 'fmcm-scripts-settings' : 'fmcm-phone-settings';
      pane.dataset[id === 'scripts' ? 'callScripts' : 'phoneSettings'] = '';
      body.append(pane);
      if (id === 'scripts') return calls()?.mountScripts?.(pane, { onEditing:(open) => pane.classList.toggle('is-editing', !!open) }) || null;
      return window.FirstMateSmsRegistration?.mountPhoneSettings?.(pane, { orgId:clean(window.__APP?.userOrgId || window.__APP?.orgId) }) || null;
    } });
  }

  // ---- the app ------------------------------------------------------------------------------------------------------------
  function mount(root, { standalone = '' } = {}){
    const tab = standalone ? `chat.${standalone}` : 'chat', chrome = window.AppChrome;
    const node = document.createElement('div');
    node.className = 'ck-app';
    node.dataset.app = 'communications';
    // Nothing is drawn before its styles are here: one spinner, then the app fades in over it.
    const wait = Object.assign(document.createElement('div'), { innerHTML:'<i class="fas fa-circle-notch fa-spin" aria-hidden="true" style="font-size:22px;color:var(--fm-text-4,#98a2b3)"></i>' });
    wait.setAttribute('role', 'status'); wait.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center';
    node.style.opacity = '0';
    void load().catch(() => null).then(() => { node.style.transition = 'opacity .18s ease-out'; node.style.opacity = ''; wait.remove(); });
    root.replaceChildren(node, ...(window.CommsKit ? [] : [wait]));
    const shell = { active:true, tab, view:'', inbox:null, handle:null, gone:false, context };
    shells.add(shell);
    // Communications searches itself: a phone's header search would be a second box above it (GP-687).
    const showSearch = Portal.topbar?.hidePhoneSearch?.(tab);
    const available = () => VIEWS.filter((view) => !view.available || view.available());
    const strip = () => standalone ? '' : chrome.tabs('communications', shell.view, 'data-comms-tab', {}, { strip:true });
    node.innerHTML = `<div class="ck-app-top"><div>${chrome.header({ title:standalone ? VIEWS.find((view) => view.id === standalone)?.title() || title() : title(), icon:'fa-inbox', strip:'<span data-comms-strip></span>', end:'communications.header.end', context:{ comms:{ view:'inbox' } } })}</div></div><div class="ck-app-body"></div>`;
    const body = node.lastElementChild, slotEl = node.querySelector('app-slot');
    function paintStrip(){
      const place = node.querySelector('[data-comms-strip]'), html = available().length > 1 ? strip() : '';
      if (place.dataset.drawn === html) return;
      place.dataset.drawn = html; place.innerHTML = html;
    }

    function setView(wanted, { push = true, inbox = null } = {}){
      const next = standalone || (available().some((view) => view.id === wanted) ? wanted : '') || chrome.resolve('communications', wanted) || 'inbox';
      if (next !== shell.view) {
        const old = body.querySelector('.ck-app-view:not(.is-leaving)');
        shell.view = next;
        node.dataset.view = next;
        shell.handle?.destroy?.(); shell.handle = null;
        node.classList.remove('is-reading');
        if (old) {
          old.classList.add('is-leaving'); old.inert = true;
          const inboxWas = old.dataset.view === 'inbox';
          if (inboxWas) shell.inbox?.setActive(false);
          setTimeout(() => { if (inboxWas) { old.classList.remove('is-leaving'); if (shell.view !== 'inbox') old.hidden = true; } else old.remove(); }, reduced() ? 0 : 150);
        }
        if (next === 'inbox') showInbox(inbox); else {
          const place = view(next);
          shell.handle = calls()?.mountView?.(place, next, { tab, onRoute:() => {} }) || null;
        }
        paintStrip();
        slotEl?.__appSlot?.update?.({ comms:{ view:next } });
        if (push) Portal.navigation?.push?.({ tab, communicationsView:next === 'inbox' ? null : next });
      } else if (next === 'inbox' && inbox) shell.inbox?.route(inbox);
    }
    function view(id){
      const place = document.createElement('div');
      place.className = 'ck-app-view'; place.dataset.view = id;
      body.append(place);
      return place;
    }
    function showInbox(route){
      let place = body.querySelector('.ck-app-view[data-view=inbox]');
      if (place) { place.hidden = false; place.inert = false; place.classList.remove('is-leaving'); shell.inbox?.setActive(shell.active); if (route) shell.inbox?.route(route); return; }
      place = view('inbox');
      place.innerHTML = '<div class="ck-app-wait" role="status"></div>';
      load().then((kit) => {
        if (shell.gone) return;
        shell.inbox = kit.mount(place, { surface:'portal', ...(route || inboxRoute(Portal.navigation?.read?.() || {})), onReading:(reading) => node.classList.toggle('is-reading', reading && shell.view === 'inbox'),
          onRoute:(next, { push }) => Portal.navigation?.write?.({ tab, chatFilter:next.view || null, chatChannel:next.channel || null, chatConversation:next.conversation.startsWith('pending:') ? null : next.conversation || null }, { history:push ? 'push' : 'replace', source:'communications', ownedKeys:['chatFilter', 'chatChannel', 'chatConversation'] }) });
        shell.inbox.setActive(shell.active && shell.view === 'inbox');
        shell.waiting?.splice(0).forEach((run) => run(shell.inbox));
      }).catch(() => {
        place.innerHTML = `<div class="ck-app-wait" role="alert"><button type="button" class="ck-app-again">${t('kit_try_again', 'Try again')}</button></div>`;
        place.querySelector('button').onclick = () => { place.remove(); showInbox(route); };
      });
    }
    /** What this page shows, for the assistant. */
    function context(){ return { communications_view:shell.view, ...((shell.view === 'inbox' ? shell.inbox?.context() : shell.handle?.context?.()) || {}) }; }
    /** The inbox, once it is there. */
    shell.withInbox = (run) => { setView('inbox'); if (shell.inbox) return run(shell.inbox); (shell.waiting ||= []).push(run); return null; };
    shell.apply = (route) => { const at = calls()?.resolveRoute?.(route) || { view:clean(route.communicationsView) || 'inbox' }; if (at.view === 'scripts') { openSettings('scripts'); setView('inbox', { push:false }); return; } setView(at.view, { push:false, inbox:at.view === 'inbox' ? { ...inboxRoute(route), ...(at.inboxView ? { view:at.inboxView } : {}) } : null }); };
    shell.setActive = (value) => { shell.active = !!value; if (shell.view === 'inbox') shell.inbox?.setActive(shell.active); shell.handle?.setActive?.(shell.active); };
    const onClick = (event) => { const button = event.target.closest('[data-comms-tab]'); if (button) setView(button.dataset.commsTab); };
    const onLayout = () => { if (shell.gone) return; paintStrip(); if (!available().some((entry) => entry.id === shell.view)) setView('inbox', { push:false }); };
    node.addEventListener('click', onClick);
    const events = ['fm:comms:manager-changed', 'fm:app-placements:updated', 'fm:app-subviews:updated', 'fm:app-flags:updated'];
    events.forEach((name) => window.addEventListener(name, onLayout));
    shell.apply(Portal.navigation?.read?.() || {});
    paintStrip();
    return { setActive:shell.setActive, activate:() => shell.setActive(true), deactivate:() => shell.setActive(false), refresh:() => { shell.inbox?.refresh(); shell.handle?.refresh?.(); }, context,
      destroy(){ shell.gone = true; shells.delete(shell); showSearch?.(); events.forEach((name) => window.removeEventListener(name, onLayout)); shell.inbox?.destroy(); shell.handle?.destroy?.(); node.remove(); } };
  }
  const inboxRoute = (route) => ({ view:viewOf(route.chatFilter), channel:clean(route.chatChannel) === 'all' ? '' : clean(route.chatChannel), conversation:clean(route.chatConversation) });

  Portal.navigation?.registerSchema?.('communicationsView', { history:'push', values:['inbox', 'lists', 'manager', 'scripts', 'history', 'center'], scopes:[{ tab:'chat' }] });
  Portal.navigation?.registerHandler?.('communications', { priority:440, apply:(route) => {
    // The Call center was an app of its own; it is Call lists and Manager view here now.
    if (route.tab === 'chat.center') { const at = calls()?.resolveRoute?.(route) || { view:'lists' }; Portal.navigation.write?.({ tab:'chat', communicationsView:at.view === 'inbox' ? null : at.view, centerMode:null }, { history:'replace', source:'communications' }); return; }
    for (const shell of shells) if (route.tab === shell.tab && shell.active) shell.apply(route);
  } });
  window.addEventListener('fm:open-chat-conversation', (event) => {
    const id = clean(event.detail?.conversation_id), shell = current();
    if (!id) return;
    if (shell) shell.withInbox((inbox) => inbox.open(id, 'webchat'));
    else Portal.navigation?.write?.({ tab:'chat', chatConversation:id }, { history:'push', source:'chat-notification' });
  });
  let told = false;
  function tellAssistant(){
    if (told || typeof Portal.assistantContext?.set !== 'function') return;
    told = true;
    for (const tab of ['chat', 'chat.inbox', 'chat.lists', 'chat.manager']) Portal.assistantContext.set(tab, () => [...shells].find((shell) => shell.tab === tab)?.context() || {});
  }

  function registerHandlers(){
    const slots = window.AppSlots;
    if (!slots?.handler || registerHandlers.done) return;
    registerHandlers.done = true;
    slots.handler('comms.app_settings', { state:() => ({ hidden:!settingsTabs().length }), run:() => { openSettings(); } });
    // Send works from Call lists and Manager view too, before the inbox was ever drawn.
    void load().catch(() => null);
  }

  let registered = false, timer = null;
  const ready = () => !!Portal.apps?.registerPortalApp && !!document.getElementById('mainPanels');
  function sync(delay = 0){
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!ready()) return sync(100);
      if (Portal.appFlags?.load) await Portal.appFlags.load().catch(() => null);
      // It shows when either live chat or the comms hub is on; each channel gates itself inside.
      // GP-87: an offered Communications holds its switch off until started; it stays registered so More apps lists it
      // and the runtime shows its welcome, as Scheduling does.
      const offered = (Portal.currentUser?.appEntitlements || []).some?.((app) => app?.id === 'portal.chat' && app.offered === true);
      const shown = offered || on('apps', 'live_chat') || on('apps', 'comms');
      if (shown && !registered) {
        registered = true;
        const open = (root, options) => { tellAssistant(); registerHandlers(); window.CommsKit && window.CommsKit.registerHandlers(); return mount(root, options); };
        Portal.apps.registerPortalApp({ id:'portal.chat', tabId:'chat', title:title(), terminologyKey:'chat.portal_tab', icon:'fa-inbox', order:23, fullBleed:true, mount:(root) => open(root) });
        window.AppChrome.registerGroup({ id:'communications', parent:'portal.chat', routeParam:'communicationsView', title:title(), icon:'fa-inbox', default:'inbox',
          members:VIEWS.map((view) => ({ id:view.id, title:view.title(), icon:view.icon, ...(view.short ? { short:view.short() } : {}), ...(view.available ? { available:view.available } : {}) })),
          mount:(view, context) => open(context.root || context.roots.main, { standalone:view }) });
        Portal.tabs.renderTabs?.();
      } else if (!shown && registered) {
        registered = false;
        Portal.apps.unregisterPortalApp?.('chat');
      }
    }, delay);
  }
  window.addEventListener('fm:platform-session:updated', () => sync());
  window.addEventListener('fm:app-flags:updated', () => sync());
  document.addEventListener('DOMContentLoaded', () => sync());
  Portal.CommunicationsApp = { load, openSettings, current };
  sync();
})();
