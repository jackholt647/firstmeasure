/* scripts/topbar.js
 * Thin content top bar with search and notifications.
 */
(function(){
  if (!window.Portal) return;

  const cfg = window.Portal.cfg || {};
  const { escapeHtml } = window.Portal.util;

  const orgId = () => String(cfg.userOrgId || cfg.orgId || '').trim();
  const branchId = () => window.Portal.branchModules?.currentBranchId?.() || cfg.userBranchId || cfg.branchId || 'default';
  let searchData = { loaded: false, projects: [], contacts: [], customers: [] };
  let searchTimer = null;
  let searchRequest = null;
  let searchSequence = 0;
  const searchResultCache = new Map();
  const enabledSearchTypes = new Set((window.FirstMateArtifactSearch?.TYPES || []).map((type) => type.id));
  let notificationTimer = null;
  // Every portal tab polls, and over HTTP/1.1 all of a browser's tabs share six connections to the site:
  // one read at a time, and a tab nobody is looking at asks once a minute (its chime still plays) and
  // catches up when it is shown, so a reload elsewhere is not left waiting for a connection (GP-14).
  //
  // The server now says when either list changes (`notifications.changed`, `channels.*` on the page's one
  // realtime stream), so the page reads then, hidden or not (the chime still plays). What is left on a timer
  // is a slow read for what no event covers (a notification expiring, a preference changed elsewhere): once
  // every 60 to 90 s, a different moment in every tab, and only while the page is seen. Without the realtime
  // client the old 10 s poll stays.
  const PUSHED = typeof window.PlatformRealtime?.subscribe === 'function';
  const POLL_MS = PUSHED ? 60000 + Math.floor(Math.random() * 30000) : 10000, HIDDEN_POLL_MS = PUSHED ? 0 : 60000;
  let pollInFlight = null, lastPollAt = 0;
  // Several events for one change (a notification's bell, sound and toast each become available) are one read.
  let notificationsDue = 0, notificationsMissed = false;
  function notificationsChanged(){
    // A project window's document that nobody sees reads when it is seen again, as its poll did.
    if (window.Portal?.projectContentOnly && window.PlatformAttention && !window.PlatformAttention.seen) { notificationsMissed = true; return; }
    if (notificationsDue) return;
    notificationsDue = setTimeout(() => {
      notificationsDue = 0;
      window.PlatformNotifications?.load(orgId(), notificationLoadOptions()).catch(() => null);
    }, 250);
  }
  function pollTopbar(){
    if (pollInFlight || (document.hidden && Date.now() - lastPollAt < HIDDEN_POLL_MS)) return;
    lastPollAt = Date.now();
    pollInFlight = Promise.allSettled([
      window.PlatformNotifications?.load(orgId(), notificationLoadOptions()),
      loadMessagesInbox()
    ]).finally(() => { pollInFlight = null; });
  }

  function $(sel){ return document.querySelector(sel); }
  function cleanText(value){ return String(value ?? '').trim(); }
  function firstText(...values){
    for (const value of values) {
      if (value && typeof value === 'object') continue;
      const text = cleanText(value);
      if (text) return text;
    }
    return '';
  }

  function notificationMenus(){
    return Array.from(document.querySelectorAll('#platformNotificationMenu, #mobilePlatformNotificationMenu'));
  }

  function notificationLoadOptions(options = {}){
    return { branchId:branchId(), includeDismissed:true, ...options };
  }

  function wait(ms){
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // A phone sheet slides away first (its observer then leaves the top layer); a dropdown hides at once.
  function hideMenu(menu){
    menu.classList.remove('visible');
    if (menu.classList.contains('ptb-menu--sheet')) return;
    if (menu.hidePopover && menu.matches(':popover-open')) menu.hidePopover();
  }

  function closeNotificationMenus(){
    notificationMenus().forEach(hideMenu);
    document.body.classList.remove('mobile-notifications-open');
  }

  function showNotificationMenu(menu, bell){
    if (!menu || !bell) return;
    // On phones messages and notifications are bottom sheets, like the project window's trays.
    if (menu.classList.contains('ptb-menu--sheet')) { presentSheet(menu); return; }
    let rect = bell.getBoundingClientRect();
    // On phones these bells are folded into the More button; open under it.
    if (!rect.width && !rect.height) rect = $('#mobilePlatformMoreBtn')?.getBoundingClientRect() || rect;
    Object.assign(menu.style, {position:'fixed', margin:'0', inset:'auto', top:`${Math.min(rect.bottom + 8, innerHeight - 100)}px`, right:'12px', left:'auto', width:'min(380px, calc(100vw - 24px))', maxHeight:`${Math.max(90, innerHeight - rect.bottom - 24)}px`, zIndex:'2147483647'});
    menu.classList.add('visible');
    // The browser's top layer escapes every app/window stacking context.
    if (menu.showPopover) { menu.popover = 'manual'; menu.showPopover(); }
    else document.body.append(menu);
  }
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('#platformNotificationMenu,#mobilePlatformNotificationMenu,#platformBell,#mobilePlatformBell,#mobilePlatformMoreNotifications,.ptb-more-inline')) closeNotificationMenus();
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') { closeNotificationMenus(); closeMessagesMenus(); closeMoreMenu(); closePhoneSheets(); closePhoneAgent(); } });

  function setMobileNotificationsVisible(visible){
    const mobileTopbar = $('.mobile-topbar');
    const notifications = $('#mobilePlatformNotifications');
    const more = $('#mobilePlatformMoreSlot');
    mobileTopbar?.classList.toggle('topbar-enabled', !!visible);
    if (notifications) notifications.hidden = !visible;
    if (more) more.hidden = !visible;
    syncPhoneSearchTakeover();
  }

  // --- Phone header search ---------------------------------------------------
  // An app with its own search in its content declares presentation.phoneSearch
  // "icon" on its manifest entry (the CRM's "Search ..." field). While it is the
  // open tab on a phone, the header search folds into an icon left of More, so
  // the app's field is plainly the app's; the icon opens the header search under
  // the bar. Other apps keep the header search bar. Desktop is unchanged.

  let phoneSearchTabId = '';

  function appForTab(tabId){
    const runtime = window.FirstMateEmbeddableApps;
    if (!tabId || !runtime) return null;
    return runtime.getApp?.(`portal.${tabId}`)
      || runtime.listApps?.({ surface:'portal_tab' })?.find?.((meta) => meta?.app?.portalTabId === tabId)?.app
      || null;
  }

  function tabHasOwnPhoneSearch(tabId){
    const presentation = appForTab(tabId)?.presentation;
    return !!presentation && typeof presentation === 'object' && presentation.phoneSearch === 'icon';
  }

  function setPhoneSearchOpen(open, { focus = false } = {}){
    const topbar = $('.mobile-topbar');
    const toggle = $('#mobileSearchToggle');
    if (!topbar || !toggle) return;
    const next = !!open && topbar.classList.contains('search-icon');
    topbar.classList.toggle('search-open', next);
    toggle.setAttribute('aria-expanded', String(next));
    if (!next) closeSearchResults();
    if (next && focus) $('#mobilePlatformGlobalSearch')?.focus();
  }

  function syncPhoneSearch(tabId = phoneSearchTabId){
    phoneSearchTabId = cleanText(tabId);
    const topbar = $('.mobile-topbar');
    const toggle = $('#mobileSearchToggle');
    if (!topbar || !toggle) return;
    const icon = tabHasOwnPhoneSearch(phoneSearchTabId);
    if (topbar.classList.contains('search-icon') !== icon) {
      topbar.classList.toggle('search-icon', icon);
      setPhoneSearchOpen(false);
    }
    toggle.hidden = !icon;
    toggle.setAttribute('aria-label', phrase('ptb_search', 'Search'));
    syncPhoneSearchTakeover();
    syncPhoneSearchHidden();
  }

  // GP-666: an app whose main search belongs in the header (Settings, Canvassing) takes the header search over
  // while it is the open tab on a phone: same field, same place and style, its own placeholder ("Search
  // settings"), and the app's search runs instead of the global one. The app calls
  // Portal.topbar.takeOverPhoneSearch(tabId, { placeholder, bind(input, field) => cleanup }) when it mounts (again
  // on a re-render; the newest wins) and the returned release when it goes. While a takeover is on, <html> carries
  // data-fm-phone-search-takeover="<tabId>" so the app hides its own field on phones. Leaving the tab gives the
  // field back to the global search ("Search"). Desktop is unchanged: the header field is phone only.
  const phoneSearchTakeovers = new Map();
  let activeTakeover = null;

  function endPhoneSearchTakeover(input, { keepValue = false } = {}){
    const current = activeTakeover;
    activeTakeover = null;
    try { current?.cleanup?.(); } catch {}
    document.documentElement.removeAttribute('data-fm-phone-search-takeover');
    if (!input) return;
    delete input.dataset.searchTakeover;
    if (!keepValue) input.value = '';
    const label = phrase('ptb_search', 'Search');
    input.placeholder = label;
    input.setAttribute('aria-label', label);
  }

  function syncPhoneSearchTakeover(){
    const input = $('#mobilePlatformGlobalSearch');
    const enabled = !!$('.mobile-topbar')?.classList.contains('topbar-enabled');
    const tabId = phoneSearchTabId;
    const entry = enabled && tabId ? phoneSearchTakeovers.get(tabId) || null : null;
    if (activeTakeover?.entry === entry) return;
    const sameTab = !!entry && activeTakeover?.tabId === tabId;
    endPhoneSearchTakeover(input, { keepValue:sameTab });
    if (!entry || !input) return;
    if (!sameTab) closeSearchResults();
    input.dataset.searchTakeover = tabId;
    input.placeholder = entry.placeholder;
    input.setAttribute('aria-label', entry.label || entry.placeholder);
    document.documentElement.setAttribute('data-fm-phone-search-takeover', tabId);
    let cleanup = null;
    try { cleanup = entry.bind?.(input, input.closest('.platform-search')) || null; } catch (error) { console.warn('[topbar] phone search takeover failed', error); }
    activeTakeover = { tabId, entry, cleanup };
  }

  function takeOverPhoneSearch(tabId, options = {}){
    const id = cleanText(tabId);
    const placeholder = cleanText(options.placeholder);
    if (!id || !placeholder || typeof options.bind !== 'function') return () => {};
    const entry = { placeholder, label:cleanText(options.label), bind:options.bind };
    phoneSearchTakeovers.set(id, entry);
    syncPhoneSearchTakeover();
    return () => {
      if (phoneSearchTakeovers.get(id) !== entry) return;
      phoneSearchTakeovers.delete(id);
      syncPhoneSearchTakeover();
    };
  }

  // GP-685: a screen too short for the header search (a template open in the template editor) hides it while its tab
  // is open on a phone: Portal.topbar.hidePhoneSearch(tabId) returns the release. The bar is one row (56px) meanwhile.
  const phoneSearchHidden = new Map();

  function syncPhoneSearchHidden(){
    const topbar = $('.mobile-topbar');
    if (!topbar) return;
    const hidden = !!phoneSearchTabId && (phoneSearchHidden.get(phoneSearchTabId) || 0) > 0;
    if (topbar.classList.contains('search-hidden') === hidden) return;
    if (hidden) { setPhoneSearchOpen(false); closeSearchResults(); }
    topbar.classList.toggle('search-hidden', hidden);
  }

  function hidePhoneSearch(tabId){
    const id = cleanText(tabId);
    if (!id) return () => {};
    if (!document.getElementById('ptbSearchHiddenStyles')) {
      const style = document.createElement('style');
      style.id = 'ptbSearchHiddenStyles';
      style.textContent = '@media (max-width: 820px){.mobile-topbar.topbar-enabled.search-hidden.search-hidden{grid-template-rows:40px;height:56px}.mobile-topbar.topbar-enabled.search-hidden :is(.mobile-platform-search,.mob-search-toggle){display:none}}';
      document.head.append(style);
    }
    phoneSearchHidden.set(id, (phoneSearchHidden.get(id) || 0) + 1);
    syncPhoneSearchHidden();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (phoneSearchHidden.get(id) || 1) - 1;
      if (left > 0) phoneSearchHidden.set(id, left); else phoneSearchHidden.delete(id);
      syncPhoneSearchHidden();
    };
  }

  function bindPhoneSearch(){
    const toggle = $('#mobileSearchToggle');
    const search = $('#mobilePlatformGlobalSearch');
    if (!toggle || toggle.dataset.bound === '1') return;
    toggle.dataset.bound = '1';
    toggle.addEventListener('click', (event) => {
      event.stopPropagation();
      setPhoneSearchOpen(!$('.mobile-topbar')?.classList.contains('search-open'), { focus:true });
    });
    // An empty header search folds away again once it loses focus; one with a query stays until the icon closes it.
    search?.addEventListener('blur', () => setTimeout(() => {
      const box = search.closest('.platform-search');
      if (cleanText(search.value) || box?.contains(document.activeElement)) return;
      setPhoneSearchOpen(false);
    }, 150));
    search?.addEventListener('keydown', (event) => { if (event.key === 'Escape') { setPhoneSearchOpen(false); toggle.focus(); } });
  }

  window.addEventListener('fm:portal-tab:activated', (event) => syncPhoneSearch(event.detail?.id));
  window.addEventListener('fm:embeddable-apps:app-registered', (event) => {
    if (phoneSearchTabId && event.detail?.appId === `portal.${phoneSearchTabId}`) syncPhoneSearch();
  });

  // --- Mobile consolidated "More" sheet -------------------------------------
  // On phones every desktop top bar action (assistant, to-do, phone, messages,
  // notifications, development tools) collapses into one button whose top
  // sheet proxies to the real controls. Each item is shown exactly when its
  // desktop control is, so phone and desktop offer the same entries.
  // The sheet is one flat list with a divider between entries (GP-602): the
  // page's `.ptb-sheet-group` cards are merged into one when it is installed.
  // Scripts that add an item prepend a `.ptb-more-item` to the menu; it is
  // filed into that list, after the desktop top bar's own entries.

  const MORE_ORDER = ['mobilePlatformMoreAssistant', 'mobilePlatformMoreTodos', 'mobilePlatformMoreMessages', 'mobilePlatformMoreNotifications', 'mobilePlatformMorePhone'];
  let moreReturnFocus = null;

  function fileMoreItems(){
    const menu = $('#mobilePlatformMoreMenu');
    if (!menu) return;
    menu.querySelectorAll('#mobilePlatformMoreGuides > span, [data-dev-mobile] > span').forEach((label) => {
      label.textContent = label.parentElement.id === 'mobilePlatformMoreGuides'
        ? phrase('ptb_more_setups', 'Setups') : phrase('ptb_more_development', 'Development');
    });
    const group = menu.querySelector('.ptb-sheet-group');
    if (!group) return;
    menu.querySelectorAll(':scope > .ptb-more-item, :scope > .ptb-sheet > .ptb-more-item').forEach((item) => {
      const rank = MORE_ORDER.indexOf(item.id);
      const before = rank < 0 ? null : [...group.children].find((other) => MORE_ORDER.indexOf(other.id) > rank || MORE_ORDER.indexOf(other.id) < 0);
      group.insertBefore(item, before || null);
    });
  }

  function moreMenuOpen(){
    return $('#mobilePlatformMoreMenu')?.classList.contains('visible') === true;
  }

  function openMoreMenu(){
    const menu = $('#mobilePlatformMoreMenu');
    if (!menu) return;
    fileMoreItems();
    syncMoreMenu();
    const placement = 'top';
    menu.dataset.placement = placement;
    if (placement === 'top') {
      const rect = $('#mobilePlatformMoreBtn')?.getBoundingClientRect();
      menu.style.setProperty('--ptb-more-top', `${Math.round((rect?.bottom || 52) + 6)}px`);
    }
    presentSheet(menu);
    moreReturnFocus = $('#mobilePlatformMoreBtn');
    moreReturnFocus?.setAttribute('aria-expanded', 'true');
    moreReturnFocus?.setAttribute('aria-label', phrase('ptb_sheet_close', 'Close'));
    menu.querySelector('.ptb-more-item:not([hidden])')?.focus({ preventScroll:true });
  }

  // Other scripts close the sheet by removing `visible` (todo-tray.js); its
  // observer finishes that close the same way.
  function moreClosing(){
    const menu = $('#mobilePlatformMoreMenu');
    const button = $('#mobilePlatformMoreBtn');
    button?.setAttribute('aria-expanded', 'false');
    button?.setAttribute('aria-label', phrase('ptb_more', 'More'));
    if (menu?.contains(document.activeElement)) button?.focus({ preventScroll:true });
  }

  function closeMoreMenu(){
    $('#mobilePlatformMoreMenu')?.classList.remove('visible');
  }

  function installMoreSheet(){
    const menu = $('#mobilePlatformMoreMenu');
    if (!menu || menu.dataset.moreReady) return;
    menu.dataset.moreReady = '1';
    menu.dataset.placement = 'top';
    menu.classList.add('ptb-menu--sheet');
    const sheet = menu.querySelector('.ptb-sheet');
    if (sheet) {
      // One list, no cards inside the sheet: every group's items move into the first.
      const [list, ...rest] = sheet.querySelectorAll(':scope > .ptb-sheet-group');
      rest.forEach((group) => { list.append(...group.children); group.remove(); });
    }
    if (!document.getElementById('ptb-more-style')) {
      const style = document.createElement('style'); style.id = 'ptb-more-style';
      style.textContent = `
        .mobile-topbar #mobilePlatformMoreMenu{pointer-events:none}
        .mobile-topbar #mobilePlatformMoreMenu .ptb-sheet,.mobile-topbar #mobilePlatformMoreMenu .ptb-sheet-scrim{pointer-events:auto}
        .mobile-topbar #mobilePlatformMoreMenu .ptb-sheet-scrim{top:var(--ptb-more-top,56px)}
        .mobile-topbar #mobilePlatformMoreMenu .ptb-sheet{width:min(228px,calc(100vw - 20px));gap:0;padding:0;border-radius:14px;background:#fff}
        .mobile-topbar #mobilePlatformMoreMenu .ptb-sheet-group{flex:none;border-radius:0;box-shadow:none}
        .mobile-topbar #mobilePlatformMoreMenu .ptb-more-item{min-height:44px;padding:6px 10px;gap:10px;font-size:14px}
        .mobile-topbar #mobilePlatformMoreMenu .ptb-more-item > i{width:28px;height:28px;border-radius:8px;font-size:13px;background:var(--primary,#d93025);color:var(--on-primary,#fff)}
        .mobile-topbar #mobilePlatformMoreMenu .ptb-more-item::before{left:48px}
        .mobile-topbar #mobilePlatformMoreMenu .ptb-more-item::after{font-size:10px}
        .mobile-topbar #mobilePlatformMoreMenu .ptb-more-count{min-width:18px;padding:1px 5px;font-size:10px}
        #mobilePlatformMoreBtn>i{transition:transform .24s ease,opacity .18s ease}
        #mobilePlatformMoreBtn::after{content:"\\f00d";font-family:"Font Awesome 6 Free";font-weight:900;position:absolute;inset:0;display:grid;place-items:center;opacity:0;transform:rotate(-180deg);transition:transform .24s ease,opacity .18s ease;pointer-events:none}
        #mobilePlatformMoreBtn[aria-expanded=true]>i{opacity:0;transform:rotate(180deg)}
        #mobilePlatformMoreBtn[aria-expanded=true]::after{opacity:1;transform:rotate(0)}
        #mobilePlatformMoreBtn[aria-expanded=true]>.ptb-count{opacity:0}
        @media(prefers-reduced-motion:reduce){#mobilePlatformMoreBtn>i,#mobilePlatformMoreBtn::after{transition:none}}

      `;
      document.head.append(style);
    }
    fileMoreItems();
    new MutationObserver((records) => {
      if (records.some((record) => record.type === 'childList')) fileMoreItems();
    }).observe(menu, { childList:true });
    // Items other scripts add, show or hide (To Do, development tools, app trays) decide icons or More.
    let inlineFrame = 0;
    new MutationObserver(() => {
      if (inlineFrame) return;
      inlineFrame = requestAnimationFrame(() => { inlineFrame = 0; syncMoreInline(); });
    }).observe(menu, { childList:true, subtree:true, attributes:true, attributeFilter:['hidden'] });
    // Item visibility follows the desktop controls whenever they change.
    const mirrored = ['#mobilePlatformAssistantSlot', '#mobilePlatformMessagesSlot', '#platformPhoneSlot'].map($).filter(Boolean);
    const mirror = new MutationObserver(() => syncMoreMenu());
    mirrored.forEach((slot) => mirror.observe(slot, { attributes:true, attributeFilter:['hidden'] }));
    installSheet(menu, { onClosing:moreClosing });
  }

  // --- Phone sheets -----------------------------------------------------------
  // On a phone (the portal at 820px or narrower) the More sheet and everything it
  // opens (messages, notifications, To Do, development tools) are bottom sheets in
  // the browser's top layer, one at a time, as the project window's trays are; the
  // assistant is the project window's agent bar (below). A sheet is a
  // `.ptb-menu--sheet` whose `.ptb-sheet` slides up while it has `visible`.
  // Removing `visible`, here or from another script, slides it away and then takes
  // it out of the top layer. Other scripts get one from Portal.topbar.phoneSheet.

  const SHEET_LEAVE_MS = 320;
  const sheetTimers = new WeakMap();
  const phoneLayout = () => window.matchMedia?.('(max-width: 820px)')?.matches === true;
  const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
  const phrase = (key, fallback) => globalThis.PlatformLanguage?.text?.('platform', key, fallback) ?? fallback;

  function phoneSheets(){
    return Array.from(document.querySelectorAll('.ptb-menu--sheet'));
  }

  function closePhoneSheets(except){
    phoneSheets().forEach((menu) => { if (menu !== except) menu.classList.remove('visible'); });
  }

  function presentSheet(menu){
    if (!menu) return;
    closePhoneSheets(menu);
    // Another tray puts the assistant bar away, as in the project window; the More menu sits over it, and a
    // live voice conversation keeps it.
    if (menu.classList.contains('ptb-menu--panel') && !phoneAgent?.voice) closePhoneAgent();
    clearTimeout(sheetTimers.get(menu));
    menu.style.removeProperty('--ptb-sheet-drag');
    // The browser's top layer escapes every app/window stacking context.
    if (menu.showPopover && !menu.matches(':popover-open')) { menu.popover = 'manual'; menu.showPopover(); }
    void menu.offsetHeight;
    menu.classList.add('visible');
    if (menu.classList.contains('ptb-menu--panel')) menu.querySelector('.ptb-sheet-close')?.focus({ preventScroll:true });
  }

  function installSheet(menu, options = {}){
    if (!menu || menu.dataset.sheetReady) return;
    menu.dataset.sheetReady = '1';
    new MutationObserver((records) => {
      const wasOpen = records.some((record) => /(^|\s)visible(\s|$)/.test(record.oldValue || ''));
      if (!wasOpen || menu.classList.contains('visible')) return;
      clearTimeout(sheetTimers.get(menu));
      // Focus leaves a closing panel for the More button it was opened from.
      if (menu.classList.contains('ptb-menu--panel') && menu.contains(document.activeElement)) $('#mobilePlatformMoreBtn')?.focus({ preventScroll:true });
      options.onClosing?.();
      sheetTimers.set(menu, setTimeout(() => {
        if (menu.classList.contains('visible')) return;
        menu.style.removeProperty('--ptb-sheet-drag');
        if (menu.hidePopover && menu.matches(':popover-open')) menu.hidePopover();
        options.onClosed?.();
      }, reducedMotion() ? 0 : SHEET_LEAVE_MS));
    }).observe(menu, { attributes:true, attributeFilter:['class'], attributeOldValue:true });
    menu.addEventListener('click', (event) => {
      if (event.target.closest('[data-more-close]')) { event.stopPropagation(); menu.classList.remove('visible'); }
    });
    // Drag the sheet down to dismiss it: anywhere on a menu that is not scrolled,
    // by its grip or title on a panel (whose body scrolls). A dropdown is not dragged.
    const sheet = menu.querySelector('.ptb-sheet');
    const panel = menu.classList.contains('ptb-menu--panel');
    let drag = null;
    let suppressClick = false;
    sheet?.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || menu.dataset.placement === 'top' || event.target.closest('.ptb-sheet-close')) return;
      if (panel ? !event.target.closest('.ptb-sheet-grip,.ptb-sheet-head') : (sheet.scrollTop > 0 && !event.target.closest('.ptb-sheet-grip'))) return;
      drag = { id:event.pointerId, y:event.clientY, dy:0, moved:false };
    });
    sheet?.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      drag.dy = Math.max(0, event.clientY - drag.y);
      if (!drag.moved && drag.dy > 8) { drag.moved = true; menu.classList.add('is-dragging'); try { sheet.setPointerCapture(event.pointerId); } catch (_) {} }
      if (drag.moved) menu.style.setProperty('--ptb-sheet-drag', `${drag.dy}px`);
    });
    const endDrag = (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const { dy, moved } = drag;
      drag = null;
      menu.classList.remove('is-dragging');
      if (!moved) return;
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
      if (dy > Math.min(120, sheet.offsetHeight * 0.3)) menu.classList.remove('visible');
      else menu.style.removeProperty('--ptb-sheet-drag');
    };
    sheet?.addEventListener('pointerup', endDrag);
    sheet?.addEventListener('pointercancel', endDrag);
    // A drag that moved must not also tap the item under the finger.
    sheet?.addEventListener('click', (event) => {
      if (suppressClick) { event.stopPropagation(); event.preventDefault(); }
    }, true);
  }

  // Turns a top bar menu (a `.ptb-menu-head` and its list) into a panel sheet:
  // a grip, the head beside a Close button, and the rest in a scrolling body.
  function sheetify(menu, options = {}){
    if (!menu) return null;
    if (!menu.classList.contains('ptb-menu--sheet')) {
      let head = menu.querySelector(':scope > .ptb-menu-head');
      if (!head) { head = document.createElement('div'); head.className = 'ptb-menu-head'; head.textContent = cleanText(options.label); }
      const rest = [...menu.childNodes].filter((node) => node !== head);
      const scrim = document.createElement('div'); scrim.className = 'ptb-sheet-scrim'; scrim.dataset.moreClose = '';
      const grip = document.createElement('div'); grip.className = 'ptb-sheet-grip'; grip.setAttribute('aria-hidden', 'true');
      const close = document.createElement('button'); close.type = 'button'; close.className = 'ptb-sheet-close'; close.dataset.moreClose = '';
      close.setAttribute('aria-label', phrase('ptb_sheet_close', 'Close'));
      close.innerHTML = '<i class="fas fa-xmark" aria-hidden="true"></i>';
      const top = document.createElement('div'); top.className = 'ptb-sheet-head'; top.append(head, close);
      const body = document.createElement('div'); body.className = 'ptb-sheet-body'; body.append(...rest);
      const sheet = document.createElement('div'); sheet.className = 'ptb-sheet'; sheet.append(grip, top, body);
      menu.replaceChildren(scrim, sheet);
      menu.classList.add('ptb-menu--sheet', 'ptb-menu--panel');
      menu.setAttribute('role', 'dialog');
      menu.setAttribute('aria-modal', 'true');
      menu.setAttribute('aria-label', cleanText(options.label) || cleanText(head.textContent));
    }
    installSheet(menu, options);
    return menu;
  }

  // A bottom sheet for something else in the top bar on a phone (To Do, development tools):
  // { element, body, open(), close(), isOpen() }. onClosing runs as it starts to slide away,
  // onClosed once it has. Null without the phone top bar.
  function phoneSheet({ id, label:title, onClosing, onClosed } = {}){
    const host = $('.mobile-topbar');
    const key = cleanText(id);
    if (!host || !key) return null;
    let menu = document.getElementById(key);
    if (!menu) { menu = document.createElement('div'); menu.id = key; menu.className = 'ptb-menu'; host.append(menu); }
    sheetify(menu, { label:title, onClosing, onClosed });
    return {
      element: menu,
      body: menu.querySelector('.ptb-sheet-body'),
      open: () => presentSheet(menu),
      close: () => menu.classList.remove('visible'),
      isOpen: () => menu.classList.contains('visible')
    };
  }

  function installPhoneSheets(){
    sheetify($('#mobilePlatformMessagesMenu'));
    sheetify($('#mobilePlatformNotificationMenu'));
    window.addEventListener('resize', () => {
      if (phoneLayout()) return;
      closePhoneSheets();
      closePhoneAgent();
    }, { passive:true });
  }

  // --- Phone assistant: the project window's agent bar ------------------------
  // On a phone the assistant slides up from the bottom as the project window's
  // Agent does: the same bar (FirstMateAgentBar, project-trays.js) with its
  // conversation folded above the input, in the person's main conversation.
  // Desktop keeps the assistant window.
  let phoneAgent = null;

  function phoneAgentAvailable(){
    return !!window.FirstMateAgentBar?.create && !!window.FirstMateAgentBar.css && typeof window.PlatformAssistant?.mountSurface === 'function';
  }

  function phoneAgentOpen(){
    return phoneAgent?.host.dataset.trayOpen === 'true';
  }

  function phoneAgentBar(){
    if (phoneAgent) return phoneAgent;
    if (!phoneAgentAvailable()) return null;
    const style = document.createElement('style');
    style.id = 'ptbAgentBarStyle';
    style.textContent = `.ptb-agent-host{position:fixed;left:0;right:0;top:0;height:var(--fm-visual-vh,100dvh);z-index:2147483000;pointer-events:none}
.ptb-agent-host>.ptb-agent-bar{display:flex;flex-direction:column;pointer-events:auto}
.ptb-agent-panel{display:flex;flex-direction:column;min-height:0}
@media (min-width:821px){.ptb-agent-host{display:none}}
${window.FirstMateAgentBar.css({ host:'.ptb-agent-host', bar:'.ptb-agent-bar', panel:'.ptb-agent-panel' })}`;
    document.head.append(style);
    const host = document.createElement('div');
    host.className = 'ptb-agent-host';
    host.dataset.agentCompact = 'true';
    host.dataset.trayOpen = 'false';
    const element = document.createElement('aside');
    element.className = 'ptb-agent-bar';
    element.dataset.agentCompact = 'true';
    element.setAttribute('aria-label', phrase('ptb_agent_bar', 'AI Assistant'));
    element.inert = true;
    const panel = document.createElement('div');
    panel.className = 'ptb-agent-panel';
    element.append(panel);
    host.append(element);
    document.body.append(host);
    const agent = { host, element, panel, surface:null, voice:false, controller:null };
    agent.sync = () => agent.controller?.update(element, { open:host.dataset.trayOpen === 'true', voice:agent.voice });
    agent.controller = window.FirstMateAgentBar.create({ drawer:() => panel.querySelector('.fma-drawer'), sync:agent.sync });
    phoneAgent = agent;
    return agent;
  }

  function openPhoneAgent(){
    const agent = phoneAgentBar();
    if (!agent) return false;
    closePhoneSheets();
    if (!agent.surface) {
      agent.surface = window.PlatformAssistant.mountSurface(agent.panel, {
        orgId:orgId(),
        // The same place the desktop tray sends (GP-313).
        getContext:() => window.Portal?.assistantContext?.read?.() || { surface:'global' },
        onClose:closePhoneAgent,
        onTurn:(phase) => agent.controller.turn(phase),
        onState:(state) => { agent.voice = !!state?.voice; agent.sync(); }
      });
      Promise.resolve(agent.surface?.ready).then(() => agent.sync()).catch(() => null);
    } else {
      agent.surface.refresh?.();
    }
    agent.element.inert = false;
    agent.host.dataset.trayOpen = 'true';
    agent.sync();
    return true;
  }

  function closePhoneAgent(){
    if (!phoneAgentOpen()) return;
    // As the assistant window's Close does, putting it away ends a voice conversation.
    phoneAgent.surface?.endVoice?.();
    phoneAgent.host.dataset.trayOpen = 'false';
    phoneAgent.element.inert = true;
    phoneAgent.sync();
  }

  // `reveal` (the More menu's entry) only opens it; the top bar button toggles it.
  function toggleAssistant({ reveal = false } = {}){
    // The assistant is the page that is open (a CRM assistant view, GP-770): the button goes to it, never a second one.
    if (window.PlatformAssistant?.dock?.focusPage?.()) return;
    if (phoneLayout() && phoneAgentAvailable()) {
      if (phoneAgentOpen() && !reveal) closePhoneAgent();
      else if (!phoneAgentOpen()) openPhoneAgent();
      return;
    }
    window.PlatformAssistant?.toggle?.();
  }

  function syncMoreMenu(){
    const assistantItem = $('#mobilePlatformMoreAssistant');
    const messagesItem = $('#mobilePlatformMoreMessages');
    const phoneItem = $('#mobilePlatformMorePhone');
    if (assistantItem) assistantItem.hidden = $('#mobilePlatformAssistantSlot')?.hidden === true;
    if (messagesItem) messagesItem.hidden = $('#mobilePlatformMessagesSlot')?.hidden === true;
    if (phoneItem) phoneItem.hidden = $('#platformPhoneSlot')?.hidden !== false;
    const messagesCount = Number(messagesInbox.unread_total || 0);
    const notificationText = cleanText($('#mobilePlatformNotificationCount')?.textContent);
    const notificationVisible = $('#mobilePlatformNotificationCount')?.classList.contains('visible') === true;
    const notificationCount = notificationVisible ? (Number(notificationText.replace('+', '')) || 0) : 0;
    const setCount = (selector, count) => {
      const badge = $(selector);
      if (!badge) return;
      badge.textContent = count > 99 ? '99+' : String(count);
      badge.hidden = count <= 0;
    };
    setCount('#mobilePlatformMoreMessagesCount', messagesCount);
    setCount('#mobilePlatformMoreNotificationCount', notificationCount);
    const total = messagesCount + notificationCount;
    const totalBadge = $('#mobilePlatformMoreCount');
    if (totalBadge) {
      totalBadge.textContent = total > 99 ? '99+' : String(total);
      totalBadge.classList.toggle('visible', total > 0);
      totalBadge.closest('.ptb-bell')?.classList.toggle('has-unread', total > 0);
    }
    syncMoreInline();
  }

  // --- Few header actions: icon buttons instead of More --------------------------
  // When the More sheet would hold MORE_INLINE_MAX items or fewer (an assignee's
  // assistant and notifications), the phone header shows them as icon buttons,
  // each with its unread badge, and no More button. Which items is whatever the
  // sheet holds and shows (data, never a role): a third item brings More back.
  // A button taps its item, so it does exactly what the sheet's entry does.
  const MORE_INLINE_MAX = 2;
  let moreInlineKey = '';

  function visibleMoreItems(menu){
    return [...menu.querySelectorAll('.ptb-more-item')].filter((item) => !item.hidden && !item.parentElement?.closest('[hidden]'));
  }

  function syncMoreInline(){
    const menu = $('#mobilePlatformMoreMenu');
    const slot = $('#mobilePlatformMoreSlot');
    const button = $('#mobilePlatformMoreBtn');
    const topbar = $('.mobile-topbar');
    if (!menu || !slot || !button || !topbar) return;
    const items = visibleMoreItems(menu);
    const inline = items.length > 0 && items.length <= MORE_INLINE_MAX;
    let row = $('#mobilePlatformMoreInline');
    if (!row) {
      row = document.createElement('span');
      row.id = 'mobilePlatformMoreInline';
      row.className = 'ptb-more-inline';
      row.hidden = true;
      button.before(row);
    }
    if (inline && moreMenuOpen()) closeMoreMenu();
    row.hidden = !inline;
    button.hidden = inline;
    topbar.classList.toggle('more-inline', inline);
    topbar.style.setProperty('--mob-more-w', `${inline ? items.length * 40 + (items.length - 1) * 2 : 40}px`);
    if (!inline) { if (moreInlineKey) { row.replaceChildren(); moreInlineKey = ''; } return; }
    const views = items.map((item) => {
      const label = cleanText(item.querySelector(':scope > span')?.textContent) || cleanText(item.getAttribute('aria-label'));
      const icon = cleanText(item.querySelector(':scope > i')?.className) || 'fas fa-circle';
      const badge = item.querySelector('.ptb-more-count');
      const count = badge && !badge.hidden ? cleanText(badge.textContent) : '';
      return { item, label, icon, count };
    });
    const key = views.map((view) => `${view.item.id}|${view.label}|${view.icon}`).join('/');
    if (key !== moreInlineKey) {
      row.replaceChildren(...views.map((view) => {
        const control = document.createElement('button');
        control.type = 'button';
        control.className = 'ptb-bell ptb-more-inline-btn';
        control.dataset.moreItem = view.item.id;
        control.innerHTML = '<i aria-hidden="true"></i><span class="ptb-count"></span>';
        control.querySelector('i').className = view.icon;
        control.setAttribute('aria-label', view.label);
        control.dataset.fmTooltip = view.label;
        control.addEventListener('click', (event) => {
          event.stopPropagation();
          document.getElementById(control.dataset.moreItem)?.click();
        });
        return control;
      }));
      moreInlineKey = key;
    }
    views.forEach((view, index) => {
      const control = row.children[index];
      const badge = control?.querySelector('.ptb-count');
      if (!badge) return;
      badge.textContent = view.count;
      badge.classList.toggle('visible', !!view.count);
      control.classList.toggle('has-unread', !!view.count);
      control.setAttribute('aria-label', view.count ? `${view.label} (${view.count})` : view.label);
    });
  }

  function setTopbarVisible(visible){
    const topbar = $('#platformTopbar');
    if (topbar) topbar.style.display = visible ? '' : 'none';
    lastTopbarVisible = visible !== false;
    setMobileNotificationsVisible(visible);
    updateAssistantVisibility(visible);
    updateMessagesVisibility();
    window.dispatchEvent(new CustomEvent('fm:platform-topbar-visibility', { detail:{ visible:isTopbarVisible() } }));
  }

  let lastTopbarVisible = true;
  let leftSlotOwner = '';

  function isTopbarVisible(){
    const topbar = $('#platformTopbar');
    if (!topbar || !lastTopbarVisible) return false;
    return window.getComputedStyle(topbar).display !== 'none';
  }

  function mountTopbarLeft(owner, node){
    const slot = $('#platformTopbarAppLeft');
    const ownerId = cleanText(owner);
    if (!slot || !ownerId || !(node instanceof Node) || !isTopbarVisible()) return false;
    if (leftSlotOwner !== ownerId || slot.firstChild !== node || slot.childNodes.length !== 1) slot.replaceChildren(node);
    leftSlotOwner = ownerId;
    slot.dataset.owner = ownerId;
    return true;
  }

  function releaseTopbarLeft(owner){
    const slot = $('#platformTopbarAppLeft');
    const ownerId = cleanText(owner);
    if (!slot || (ownerId && leftSlotOwner && ownerId !== leftSlotOwner)) return false;
    slot.replaceChildren();
    delete slot.dataset.owner;
    leftSlotOwner = '';
    return true;
  }

  window.Portal.topbar = {
    ...(window.Portal.topbar || {}),
    isVisible: isTopbarVisible,
    // The organization has the top bar on (desktop row or the phone bar's More sheet).
    isEnabled: () => lastTopbarVisible,
    mountLeft: mountTopbarLeft,
    releaseLeft: releaseTopbarLeft,
    leftOwner: () => leftSlotOwner,
    // Phones: whether the portal is in its phone layout, and a bottom sheet for a top bar action.
    isPhone: phoneLayout,
    phoneSheet,
    // GP-666: an app's own search takes the phone header search over while its tab is open (see above).
    takeOverPhoneSearch,
    // GP-685: no header search on a phone while the tab holds this (a screen with no room for it).
    hidePhoneSearch
  };

  // --- Messages dropdown (personal channels inbox) --------------------------

  // GP-398: the poll and realtime events re-read the menus' lists; a list whose markup is unchanged is not touched,
  // otherwise only the rows that differ are patched, keyed by record id, so an open menu keeps its scroll, focus and
  // open sections. Only new or swapped nodes are bound (docs/architecture/incremental-refresh.md).
  const appliedListHtml = new WeakMap();
  const listRowKey = (node) => {
    const data = node.dataset || {};
    if (data.noteId) return `note:${data.noteId}`;
    if (data.dismissedNoteId) return `dismissed:${data.dismissedNoteId}`;
    if (data.attentionNoteId) return `attention:${data.attentionNoteId}`;
    if (data.messageEntry) return `message:${data.messageEntry}`;
    if (data.messageGroup) return `group:${data.messageGroup}`;
    return null;
  };
  // The binders look for controls inside the root they are given; a node just added is its own control too.
  const bindingRoot = (node) => ({ querySelectorAll:(selector) => [...(node.matches?.(selector) ? [node] : []), ...node.querySelectorAll(selector)] });
  function patchList(list, html, bind){
    if (appliedListHtml.get(list) === html) return;
    appliedListHtml.set(list, html);
    const patch = window.PlatformUI?.patchChildren;
    if (!patch) { list.innerHTML = html; bind(list); return; }
    patch(list, html, { key:listRowKey, added:(node) => { if (node.nodeType === 1) bind(bindingRoot(node)); } });
  }
  // Compared with the html last written, not innerHTML, which the browser re-serializes (&middot; reads back as ·).
  function setHtmlIfChanged(node, html){
    if (!node || appliedListHtml.get(node) === html) return;
    appliedListHtml.set(node, html);
    node.innerHTML = html;
  }

  let messagesInbox = { entries: [], unread_total: 0 };
  let messagesGeneration = 0;

  function messagesAllowed(){
    try {
      if (window.Portal?.can && window.Portal?.capabilities?.can) return window.Portal.can('apps.channels') !== false && window.Portal.can('topbar.messages') !== false;
    } catch (_) {}
    return true;
  }

  function updateMessagesVisibility(){
    const allowed = lastTopbarVisible && messagesAllowed() && !!window.ChannelsAPI;
    const desktop = $('#platformMessagesSlot');
    const mobile = $('#mobilePlatformMessagesSlot');
    if (desktop) desktop.hidden = !allowed;
    if (mobile) mobile.hidden = !allowed;
    if (!allowed) {
      messagesGeneration++;
      closeMessagesMenus();
      messagesInbox = { entries: [], unread_total: 0 };
      renderMessagesBadge();
      renderMessagesList();
    }
    syncMoreMenu();
  }

  function messagesMenus(){
    return Array.from(document.querySelectorAll('#platformMessagesMenu, #mobilePlatformMessagesMenu'));
  }

  function closeMessagesMenus(){
    messagesMenus().forEach(hideMenu);
  }

  function renderMessagesBadge(){
    const count = Number(messagesInbox.unread_total || 0);
    ['#platformMessagesCount', '#mobilePlatformMessagesCount'].forEach((selector) => {
      const badge = $(selector);
      if (!badge) return;
      badge.textContent = count > 99 ? '99+' : String(count);
      badge.classList.toggle('visible', count > 0);
      badge.closest('.ptb-bell')?.classList.toggle('has-unread', count > 0);
    });
  }

  const MESSAGE_KIND_META = {
    mention: { icon:'fa-at', label:(globalThis.PlatformLanguage?.text("platform","m_5e787a0581e68d","mentioned you") ?? "mentioned you") },
    dm: { icon:'fa-message', label:(globalThis.PlatformLanguage?.text("platform","m_e3cc894d04e408","sent you a message") ?? "sent you a message") },
    reply: { icon:'fa-reply', label:(globalThis.PlatformLanguage?.text("platform","m_68e3c79189e8dd","replied to you") ?? "replied to you") },
    reaction: { icon:'fa-face-smile', label:(globalThis.PlatformLanguage?.text("platform","m_a7e03e084a102a","reacted") ?? "reacted") },
    activity: { icon:'fa-message', label:'Channels update' },
    channel: { icon:'fa-hashtag', label:(globalThis.PlatformLanguage?.text("platform","m_4c04db54662b57","new messages") ?? "new messages") }
  };

  function messageEntryHtml(entry, index, groupedReaction = false){
    const meta = MESSAGE_KIND_META[entry.kind] || MESSAGE_KIND_META.channel;
    const who = escapeHtml(cleanText(entry.author?.name) || 'Someone');
    const line = entry.kind === 'activity' ? `<b>${escapeHtml(cleanText(entry.title) || 'Channels update')}</b>` : entry.kind === 'reaction'
      ? `<b>${who}</b> reacted ${escapeHtml(cleanText(entry.emoji))} to your message`
      : entry.kind === 'channel'
        ? `<b>${escapeHtml(cleanText(entry.channel_name))}</b> · ${Number(entry.count || 0)} new`
        : `<b>${who}</b> ${meta.label}`;
    return `
      <div class="ptb-msg-row ${entry.unread ? 'unread' : ''}" data-message-entry="${escapeHtml(messageEntryKey(entry, index))}" role="button" tabindex="0">
        <span class="ptb-msg-ico">${entry.kind === 'reaction' ? `<span class="ptb-msg-reaction-emoji" aria-hidden="true">${escapeHtml(cleanText(entry.emoji))}</span>` : `<i class="fas ${meta.icon}"></i>`}</span>
        <span class="ptb-msg-main">
          <span class="ptb-msg-line">${line}</span>
          ${groupedReaction ? '' : `<span class="ptb-msg-snippet">${escapeHtml(cleanText(entry.text))}</span>
          <span class="ptb-msg-snippet" style="font-size:10.5px;color:#98a2b3;font-weight:700">${escapeHtml(cleanText(entry.channel_name))}</span>`}
        </span>
        <span class="ptb-msg-meta">
          <span>${escapeHtml(timeAgoLabel(entry.at))}</span>
          ${entry.unread ? '<span class="ptb-msg-dot"></span>' : ''}
        </span>
      </div>
    `;
  }

  function messageEntryKey(entry, index){
    return cleanText(entry.entry_id) || `at-${index}`;
  }

  function timeAgoLabel(iso){
    const time = new Date(String(iso || '')).getTime();
    if (!Number.isFinite(time)) return '';
    const seconds = Math.max(0, Math.floor((Date.now() - time) / 1000));
    if (seconds < 60) return 'now';
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
    return `${Math.floor(seconds / 86400)}d`;
  }

  const openedMessageEntries = new Set();
  async function openMessageEntry(entry){
    if (openedMessageEntries.has(entry.entry_id)) return;
    openedMessageEntries.add(entry.entry_id);
    closeMessagesMenus();
    renderMessagesList();
    try {
      if (cleanText(entry.photo_id) && cleanText(entry.project_id)) {
        window.Portal?.navigation?.navigate?.({project:cleanText(entry.project_id),projectTab:'photos',projectNote:null,photo:cleanText(entry.photo_id),photoScope:'project'}, {source:'messages-inbox',ownedKeys:['project','projectTab','projectNote','photo','photoScope']});
        await window.Portal?.navigation?.applyCurrent?.();
      } else if (entry.channel_type === 'project' && cleanText(entry.project_id)) {
        window.Portal?.navigation?.navigate?.({project:cleanText(entry.project_id), projectTab:'materials', projectNote:cleanText(entry.kind === 'activity' ? entry.related_message_id : entry.message_id) || null}, {source:'messages-inbox'});
        await window.Portal?.navigation?.applyCurrent?.();
      } else {
        const detail = {channel_id:cleanText(entry.channel_id), message_id:cleanText(entry.kind === 'activity' ? entry.related_message_id : entry.message_id), parent_id:cleanText(entry.parent_id), huddle_id:cleanText(entry.huddle_id)};
        if (window.FirstMateChannelsNavigation?.openMessage) {
          if (await window.FirstMateChannelsNavigation.openMessage(detail) === false) throw new Error('This conversation could not be opened.');
        } else {
          window.Portal?.navigation?.navigate?.({tab:'channels', channel:detail.channel_id, channelThread:detail.parent_id || null, channelMessage:detail.message_id || null}, {source:'messages-inbox',ownedKeys:['tab','channel','channelThread','channelMessage']});
          await window.Portal?.navigation?.applyCurrent?.();
        }
      }
      await window.ChannelsAPI.readState.inboxRead(orgId(), entry);
      await loadMessagesInbox();
    } catch (error) {
      openedMessageEntries.delete(entry.entry_id);
      await loadMessagesInbox();
      // The message opened; marking it read needs a connection and is not worth a failure notice without one.
      if (!window.ChannelsAPI?.unreachable?.(error)) window.Portal?.ui?.showToast?.('Could not open message', error.message);
    }
  }

  function messageInboxHtml(entries){
    const groups = new Map();
    entries.forEach((entry, index) => {
      if (entry.kind !== 'reaction') return;
      const key = JSON.stringify([entry.channel_id, entry.message_id]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({entry, index});
    });
    const rendered = new Set();
    return entries.map((entry, index) => {
      if (entry.kind !== 'reaction') return messageEntryHtml(entry, index);
      const key = JSON.stringify([entry.channel_id, entry.message_id]);
      if (rendered.has(key)) return '';
      rendered.add(key);
      const group = groups.get(key);
      const preview = cleanText(entry.text) || 'Attachment or media message';
      return `<section class="ptb-msg-reaction-group" data-message-group="${escapeHtml(key)}" aria-label="Reactions to your message">
        <div class="ptb-msg-reaction-context"><strong>${group.length} ${group.length === 1 ? 'reaction' : 'reactions'} to your message</strong>
        <blockquote>${escapeHtml(preview)}</blockquote><small>${escapeHtml(cleanText(entry.channel_name))}</small></div>
        ${group.map(item => messageEntryHtml(item.entry, item.index, true)).join('')}
      </section>`;
    }).join('');
  }

  function renderMessagesList(){
    ['#platformMessagesList', '#mobilePlatformMessagesList'].forEach((selector) => {
      const list = $(selector);
      if (!list) return;
      const entries = (messagesInbox.entries || []).filter(entry => !openedMessageEntries.has(entry.entry_id));
      const html = entries.length
        ? messageInboxHtml(entries)
        : `<div class="ptb-empty">${(globalThis.PlatformLanguage?.htmlText("platform","m_56ea1e42b41667","No messages need your attention.") ?? "No messages need your attention.")}<br>${(globalThis.PlatformLanguage?.htmlText("platform","m_fcc1bb46a8b161","Mentions, DMs, replies, and reactions land here.") ?? "Mentions, DMs, replies, and reactions land here.")}</div>`;
      patchList(list, html, bindMessageRows);
    });
  }

  // A row is bound once; it opens the entry the inbox holds for it when it is clicked.
  function bindMessageRows(root){
    root.querySelectorAll('[data-message-entry]').forEach((row) => {
      const open = () => {
        const entries = (messagesInbox.entries || []).filter(entry => !openedMessageEntries.has(entry.entry_id));
        const entry = entries.find((item, index) => messageEntryKey(item, index) === row.dataset.messageEntry);
        if (entry) openMessageEntry(entry);
      };
      row.addEventListener('click', open);
      row.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } });
    });
  }

  // One inbox read at a time: a burst of channel events (after a reconnect the stream replays what was missed)
  // asks once more when the read in flight ends, instead of once per event.
  let inboxLoading = null, inboxAgain = false;
  function loadMessagesInbox(){
    if (inboxLoading) { inboxAgain = true; return inboxLoading; }
    const run = loadMessagesInboxNow().finally(() => {
      if (inboxLoading === run) inboxLoading = null;
      if (inboxAgain) { inboxAgain = false; loadMessagesInbox().catch(() => null); }
    });
    inboxLoading = run;
    return run;
  }

  async function loadMessagesInboxNow(){
    if (!window.ChannelsAPI?.readState?.inbox || !orgId() || !messagesAllowed()) return;
    const generation = messagesGeneration;
    try {
      const data = await window.ChannelsAPI.readState.inbox(orgId());
      if (generation !== messagesGeneration || !messagesAllowed()) return;
      const entries = (data.entries || []).filter(entry => !openedMessageEntries.has(entry.entry_id));
      messagesInbox = { entries, unread_total: entries.reduce((sum, entry) => sum + (entry.unread ? Math.max(1, Number(entry.count || 1)) : 0), 0) };
      renderMessagesBadge();
      renderMessagesList();
    } catch (_) {}
  }

  function assistantAllowed(){
    try {
      const mine = window.Portal?.currentUser?.permissions || {};
      if (Object.keys(mine).length && !['*', 'use_assistant', 'view_projects', 'manage_projects', 'manage_company_settings'].some((key) => mine[key])) return false;
      if (window.Portal?.can && window.Portal?.capabilities?.can) return window.Portal.can('apps.assistant') !== false;
    } catch (_) {}
    return true;
  }

  // The docked assistant (GP-338, platform.assistant_side): docked left, its button sits just right of the app's title
  // and the other icons stay on the right; docked right or the classic tray, it is beside them as before. It slides.
  function injectAssistantSideCss(){
    if (document.getElementById('ptb-assistant-side-css')) return;
    const style = document.createElement('style');
    style.id = 'ptb-assistant-side-css';
    style.textContent = `
      #platformTopbar[data-assistant-side=left] .platform-topbar-app-left{flex:0 1 auto;}
      #platformTopbar[data-assistant-side=left] #platformAssistantSlot{margin-right:auto;}
      #platformAssistantBtn[aria-pressed=true]{background:rgba(var(--primary-rgb,23,92,211),.12);color:var(--primary,#175cd3);}
    `;
    document.head.appendChild(style);
  }
  function placeAssistantButton(animate){
    const topbar = $('#platformTopbar'), slot = $('#platformAssistantSlot'), left = $('#platformTopbarAppLeft'), search = topbar?.querySelector(':scope > .platform-search');
    if (!topbar || !slot || !left || !search) return;
    injectAssistantSideCss();
    const side = window.PlatformAssistant?.dock?.side?.() || 'tray';
    const wantLeft = side === 'left';
    topbar.dataset.assistantSide = side;
    if (wantLeft === (slot.previousElementSibling === left)) return;
    const before = slot.getBoundingClientRect();
    if (wantLeft) left.after(slot); else search.after(slot);
    const after = slot.getBoundingClientRect();
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    if (animate && !reduce && before.width && after.width && slot.animate) {
      slot.animate([{ transform:`translateX(${before.left - after.left}px)` }, { transform:'none' }], { duration:420, easing:'cubic-bezier(.22,1,.36,1)' });
    }
    window.PlatformAssistant?.dock?.syncButton?.();
  }

  function updateAssistantVisibility(topbarVisible){
    if (topbarVisible !== undefined) lastTopbarVisible = topbarVisible !== false;
    const allowed = lastTopbarVisible && assistantAllowed();
    const desktop = $('#platformAssistantSlot');
    const mobile = $('#mobilePlatformAssistantSlot');
    if (desktop) desktop.hidden = !allowed;
    if (mobile) mobile.hidden = !allowed;
    if (!allowed) closePhoneAgent();
  }

  async function topbarEnabled(){
    if (!orgId()) return false;
    if (!window.PlatformAPI?.appFlags?.current?.()) {
      await window.Portal?.appFlags?.load?.().catch(() => null);
    }
    const current = window.PlatformAPI?.appFlags?.current?.();
    if (!current) return false;
    return !!window.PlatformAPI?.appFlags?.has?.('platform', 'top_bar');
  }

  async function loadSearchData(){
    if (searchData.loaded || !window.PlatformAPI || !orgId()) return searchData;
    // Contacts are the stored contacts by their own ids (GP-557, docs/architecture/contacts.md); a project's copy of
    // its contacts or the old customers collection is not a contact the contact window can open.
    const [projectResult, storedContacts] = await Promise.all([
      window.PlatformAPI.projects.list(orgId()).catch(() => ({ documents: [] })),
      window.PlatformAPI.contacts?.listAll ? window.PlatformAPI.contacts.listAll(orgId()).catch(() => []) : Promise.resolve([])
    ]);
    const projects = (projectResult.documents || []).map((doc) => {
      const data = doc?.data && typeof doc.data === 'object' ? doc.data : {};
      const id = firstText(data.platform_project_id, data.base_project_id, data.id, doc?.id);
      return { id, ...data, id, _type: 'project' };
    });
    const contacts = (Array.isArray(storedContacts) ? storedContacts : []).map((contact) => ({
      id: cleanText(contact?.id),
      name: contact?.name || '',
      email: contact?.email || '',
      phone: contact?.phone || '',
      address: contact?.address || '',
      _type: 'contact'
    })).filter((contact) => contact.id && (contact.name || contact.email || contact.phone));
    searchData = { loaded: true, projects, contacts, customers: [] };
    return searchData;
  }

  function openProject(project, options = {}){
    if (!project?.id) return;
    if (window.Portal.modules?.request?.openProject) window.Portal.modules.request.openProject(project, options);
    else window.dispatchEvent(new CustomEvent('fm:projects:open', { detail: { project, ...options } }));
  }

  async function openContact(contact = {}){
    if (window.Portal.modules?.contacts?.open) {
      await window.Portal.modules.contacts.open(contact, {
        projects: contact.project?.id ? [contact.project] : []
      }).catch((error) => window.PlatformUI?.showToast?.(error?.message || 'Could not open this contact.'));
      return;
    }
    if (contact.project?.id) {
      openProject(contact.project);
      return;
    }
    const ids = [
      contact.project_id,
      contact.primary_project_id,
      ...(Array.isArray(contact.project_ids) ? contact.project_ids : [])
    ].map(cleanText).filter(Boolean);
    const local = searchData.projects.find((project) => ids.includes(cleanText(project.id)));
    if (local) {
      openProject(local);
      return;
    }
    const matched = searchData.projects.find((project) => {
      const haystack = contactNeedlesForProject(project);
      return [contact.name, contact.email, contact.phone]
        .map((value) => cleanText(value).toLowerCase())
        .filter(Boolean)
        .some((value) => haystack.includes(value));
    });
    if (matched) {
      openProject(matched);
      return;
    }
    const id = ids[0];
    if (id && window.PlatformAPI?.projects?.get) {
      const result = await window.PlatformAPI.projects.get(orgId(), id).catch(() => null);
      const data = result?.document?.data;
      if (data) openProject({ id, ...data });
    }
  }

  function contactNeedlesForProject(project = {}){
    const contacts = Array.isArray(project.contacts) ? project.contacts : [];
    return [
      project.customer_name,
      project.customerName,
      project.primary_contact_name,
      project.customer_email,
      project.primary_contact_email,
      project.customer_phone,
      project.primary_contact_phone,
      project.resident_name,
      project.residentName,
      typeof project.resident === 'string' ? project.resident : '',
      ...contacts.flatMap((contact) => [contact?.name, contact?.email, contact?.phone])
    ].map((value) => cleanText(value).toLowerCase()).filter(Boolean).join(' ');
  }

  function projectSearchText(project = {}){
    return [
      project.address,
      project.project_address,
      project.property_address,
      project.title,
      project.project_title,
      project.project_name,
      project.projectName,
      project.name,
      project.project_type,
      project.stage,
      project.stage_id,
      project.status,
      contactNeedlesForProject(project)
    ].map((value) => cleanText(value).toLowerCase()).filter(Boolean).join(' ');
  }

  function contactSearchText(contact = {}){
    return [contact.name, contact.email, contact.phone].map((value) => cleanText(value).toLowerCase()).filter(Boolean).join(' ');
  }

  // A new-lead notification says so in its context (the lead.received rules set
  // context.lead_source); what a click opens is only its frontend_action.
  function isLeadNotification(item = {}){
    return !!String(item.context?.lead_source || '').trim();
  }

  // What a notification is about, shown as its icon so people learn at a glance which ones matter to them (GP-582).
  // The server stores `category` (a rule's Kind); older lead notices were stored as tasks and are told by their context.
  const NOTIFICATION_ICONS = {
    leads: 'fa-user-plus',
    messages: 'fa-comment',
    mentions: 'fa-at',
    tasks: 'fa-clipboard-check',
    scheduling: 'fa-calendar',
    payments: 'fa-dollar-sign',
    celebrations: 'fa-trophy',
    measurements: 'fa-ruler-combined',
    system: 'fa-gear'
  };
  function notificationCategory(item = {}){
    if (isLeadNotification(item)) return 'leads';
    if (String(item.kind || '').toLowerCase() === 'celebration') return 'celebrations';
    const category = String(item.category || '').trim().toLowerCase();
    return Object.hasOwn(NOTIFICATION_ICONS, category) ? category : 'system';
  }

  function notificationIconHtml(item = {}){
    const category = notificationCategory(item);
    return `<span class="ptb-note-icon cat-${category}" aria-hidden="true"><i class="fas ${NOTIFICATION_ICONS[category]}"></i></span>`;
  }

  function leadTitle(item = {}){
    return item.title || (globalThis.PlatformLanguage?.text("platform","m_8afbfeae955a57","Notification") ?? "Notification");
  }

  // `project_tab` names the project window tab to open; "overview" is the map tab.
  function notificationProjectTab(action = {}){
    const tab = String(action.project_tab || action.projectTab || '').trim();
    return tab === 'overview' ? 'map' : tab;
  }

  async function openNotificationProject(item = {}){
    const action = item.frontend_action && typeof item.frontend_action === 'object' ? item.frontend_action : {};
    // With no click action, a notification about a project opens that project.
    const projectId = String(action.project_id || action.projectId || (!action.kind ? item.context?.project_id || item.data?.project_id : '') || '').trim();
    if (!projectId || !window.PlatformAPI?.projects?.get || !orgId()) return false;
    try {
      const result = await window.PlatformAPI.projects.get(orgId(), projectId);
      const data = result?.document?.data || null;
      if (!data) return false;
      const project = { id: projectId, ...data };
      const tab = notificationProjectTab(action);
      openProject(project, tab ? { tab } : {});
      searchData.loaded = false;
      return true;
    } catch (error) {
      return false;
    }
  }

  function notificationOpensProject(item = {}){
    const action = item.frontend_action && typeof item.frontend_action === 'object' ? item.frontend_action : {};
    return String(action.kind || '').trim() === 'open_project' && !!String(action.project_id || action.projectId || '').trim();
  }

  async function openMeasurementReportNotification(item = {}){
    const action = item.frontend_action && typeof item.frontend_action === 'object' ? item.frontend_action : {};
    if (action.kind !== 'open_measurement_report') return false;
    const projectId = String(action.project_id || item.context?.project_id || '').trim();
    window.Portal?.navigation?.navigate?.({ tab:'viewer' }, { source:'measurement-notification' });
    await window.Portal?.modules?.viewer?.refresh?.(true);
    if (projectId) window.Portal?.modules?.viewer?.openProjectById?.(projectId);
    return true;
  }

  function mentionNotificationRoute(item = {}){
    if (String(item?.kind || '').toLowerCase() !== 'mention') return null;
    const action = item.frontend_action && typeof item.frontend_action === 'object' ? item.frontend_action : {};
    const context = item.context && typeof item.context === 'object' ? item.context : {};
    const comment = context.comment && typeof context.comment === 'object' ? context.comment : {};
    const source = cleanText(action.kind || context.mention_source || item.source || context.kind).toLowerCase();
    const projectId = firstText(action.project_id, action.projectId, context.project_id, context.projectId);
    if (!projectId) return null;
    if (source === 'open_project_photo' || source === 'photo_comment') {
      const photoId = firstText(action.photo_id, action.photoId, context.media_id, context.mediaId, context.photo_id, context.photoId);
      return photoId
        ? { project:projectId, projectTab:'photos', projectNote:null, photo:photoId, photoScope:'project' }
        : { project:projectId, projectTab:'photos', projectNote:null, photo:null, photoScope:null };
    }
    if (source === 'open_project_document') {
      const documentId = firstText(action.document_id, action.documentId);
      return { project:projectId, projectTab:'docs', projectNote:null, photo:null, photoScope:null, document:documentId || null };
    }
    if (source === 'open_project_note' || source === 'project_note' || source === 'open_project_message' || source === 'project_message') {
      const noteId = firstText(action.message_id, action.messageId, action.note_id, action.noteId, context.message_id, context.note_id, context.noteId, comment.id);
      return {
        project:projectId,
        projectTab:firstText(action.project_tab, action.projectTab, context.project_tab, context.projectTab, 'materials'),
        projectNote:noteId || null,
        photo:null,
        photoScope:null
      };
    }
    return { project:projectId };
  }

  function openChannelMessageNotification(item = {}){
    const action = item?.frontend_action && typeof item.frontend_action === 'object' ? item.frontend_action : {};
    if (String(action.kind || '').trim() !== 'open_channel_message') return false;
    const channelId = String(action.channel_id || item?.context?.channel_id || '').trim();
    if (!channelId) return false;
    const detail = {channel_id:channelId, message_id:String(action.message_id || '').trim(), parent_id:String(action.parent_id || '').trim()};
    if (window.FirstMateChannelsNavigation?.openMessage) void window.FirstMateChannelsNavigation.openMessage(detail);
    else window.dispatchEvent(new CustomEvent('fm:open-channel-message', {detail}));
    return true;
  }

  function openChatNotification(item = {}){
    const action = item?.frontend_action && typeof item.frontend_action === 'object' ? item.frontend_action : {};
    if (String(action.kind || '').trim() !== 'open_chat_conversation') return false;
    const conversationId = String(action.conversation_id || item?.context?.conversation_id || '').trim();
    window.Portal?.navigation?.navigate?.({ tab:'chat', chatConversation: conversationId || null }, {
      source:'notification-chat',
      ownedKeys:['chatConversation']
    });
    if (conversationId) window.dispatchEvent(new CustomEvent('fm:open-chat-conversation', { detail:{ conversation_id: conversationId } }));
    return true;
  }

  // A Team post (channels/team-posts.ts): someone was mentioned in it, or their post was commented on.
  function openTeamPostNotification(item = {}){
    const action = item?.frontend_action && typeof item.frontend_action === 'object' ? item.frontend_action : {};
    const postId = String(action.kind || '').trim() === 'open_team_post' ? String(action.post_id || '').trim() : '';
    if (!postId) return false;
    window.Portal?.navigation?.navigate?.({ tab:'photos_feed', feedPost:postId }, { source:'notification-team', ownedKeys:['feedPost'] });
    return true;
  }

  function openAssistantNotification(item = {}){
    const action = item?.frontend_action && typeof item.frontend_action === 'object' ? item.frontend_action : {};
    if (String(action.kind || '').trim() !== 'open_assistant' || !window.PlatformAssistant?.openConversation) return false;
    void window.PlatformAssistant.openConversation({ thread_id: String(action.thread_id || '').trim(), agent_id: String(action.agent_id || '').trim() });
    return true;
  }

  // A message in a contact's own notes (GP-523) opens the contact with its Notes tray.
  function openContactNotification(item = {}){
    const action = item?.frontend_action && typeof item.frontend_action === 'object' ? item.frontend_action : {};
    const contactId = String(action.kind || '').trim() === 'open_contact' ? String(action.contact_id || '').trim() : '';
    const open = window.Portal?.modules?.contacts?.open;
    if (!contactId || typeof open !== 'function') return false;
    const show = (contact) => open(contact, { layout:{ tray:'notes' } }).catch(() => open(contact));
    if (!window.PlatformAPI?.contacts?.get) void show({ id: contactId });
    else void window.PlatformAPI.contacts.get(orgId(), contactId).then((result) => show(result?.contact || { id: contactId })).catch(() => show({ id: contactId }));
    return true;
  }

  function openMerchantPortalNotification(item = {}){
    const action = item?.frontend_action && typeof item.frontend_action === 'object' ? item.frontend_action : {};
    if (String(action.kind || '').trim() !== 'open_merchant_portal') return false;
    // Open the tab synchronously (popup blockers), then point it at a freshly
    // minted single-use merchant-portal magic link.
    const win = window.open('about:blank', '_blank');
    (async () => {
      try {
        const result = await window.PaymentsAPI?.merchantPortal?.loginUrl?.(orgId());
        const loginUrl = String(result?.login_url || '').trim();
        if (loginUrl && win) win.location = loginUrl;
        else if (win) win.close();
      } catch (error) {
        if (win) win.close();
        window.PlatformUI?.showToast?.(error?.message || 'Could not open the merchant portal.');
      }
    })();
    return true;
  }

  async function openCommsNotification(item = {}){
    const action = item?.frontend_action && typeof item.frontend_action === 'object' ? item.frontend_action : {};
    if(action.kind==='open_customer_call'){await window.Portal?.Communications?.open?.(action);return true;}
    if (String(action.kind || '').trim() !== 'open_project_comms') return false;
    const projectId = String(action.project_id || item?.context?.project_id || '').trim();
    if (!projectId) return false;
    const opened = await openNotificationProject({ frontend_action:{ ...action, kind:'open_project', project_id:projectId } });
    if (!opened) return false;
    const commsView = String(action.comms_view || '').trim() || 'overview';
    const conversationId = String(action.conversation_id || '').trim();
    window.Portal?.navigation?.navigate?.({
      project:projectId,
      projectTab:'comms',
      commsView,
      commsConversation:conversationId || null
    }, {
      source:'notification-comms',
      ownedKeys:['projectTab', 'commsView', 'commsConversation']
    });
    window.dispatchEvent(new CustomEvent('fm:open-project-comms', { detail:{
      project_id: projectId,
      comms_view: commsView,
      conversation_id: conversationId,
      auto_reply_id: String(action.auto_reply_id || '').trim()
    } }));
    return true;
  }

  function openMentionNotification(item = {}){
    const route = mentionNotificationRoute(item);
    if (!route || !window.Portal?.navigation?.navigate) return false;
    window.Portal.navigation.navigate(route, {
      source:'notification-mention',
      ownedKeys:['project', 'projectTab', 'projectNote', 'photo', 'photoScope', 'document']
    });
    return true;
  }

  function searchBoxForInput(input){
    return input?.closest?.('.platform-search')?.querySelector?.('.ptb-search-results') || $('#platformSearchResults');
  }

  function cancelSearch(){
    clearTimeout(searchTimer);
    searchSequence++;
    searchRequest?.abort();
  }

  function closeSearchResults(){
    cancelSearch();
    document.querySelectorAll('.ptb-search-results.visible').forEach((box) => box.classList.remove('visible'));
  }

  async function projectForSearchResult(result = {}){
    const projectId = cleanText(result.project_id || result.id);
    if (!projectId) return null;
    const local = searchData.projects.find((project) => cleanText(project.id) === projectId);
    if (local) return local;
    if (window.PlatformAPI?.projects?.get) {
      const data = await window.PlatformAPI.projects.get(orgId(), projectId).catch(() => null);
      const doc = data?.document;
      if (doc?.data) return { id: doc.id || projectId, ...doc.data };
    }
    return { id: projectId, title: result.title || '', address: result.subtitle || '' };
  }

  async function openSearchResult(result = {}){
    if (result.type === 'contact') {
      // The contact's own id: the window reads the stored record by it (GP-557).
      const contact = {
        ...(result.contact || {}),
        id: firstText(result.contact?.contact_id, result.contact?.id, result.id),
        project_id: result.project_id || result.contact?.project_id || '',
        project_ids: Array.isArray(result.contact?.project_ids) ? result.contact.project_ids : [],
        name: result.contact?.name || result.title || '',
        email: result.contact?.email || '',
        phone: result.contact?.phone || ''
      };
      await openContact(contact);
      return;
    }
    if (result.type === 'project') {
      const project = await projectForSearchResult(result);
      openProject(project);
      return;
    }
    window.FirstMateArtifactSearch?.open?.(result);
  }

  function resultIcon(type){
    return window.FirstMateArtifactSearch?.type?.(type)?.icon || 'fa-magnifying-glass';
  }

  function resultLabel(type){
    return window.FirstMateArtifactSearch?.type?.(type)?.singular || 'Result';
  }

  function searchFiltersHtml(){
    // Only the result types this organization has (FirstMateArtifactSearch.loadOffered).
    const types = window.FirstMateArtifactSearch?.available?.() || [];
    return `<div class="ptb-search-filterbar" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform","m_682192c2691773","Search result types") ?? "Search result types")}">
      <div class="ptb-search-filters">${String(types.map((type) => {
        const active = enabledSearchTypes.has(type.id);
        return `<button type="button" class="ptb-search-filter ${active ? 'active' : ''}" data-search-filter="${escapeHtml(type.id)}" aria-pressed="${active}"><i class="fas ${escapeHtml(type.icon)}" aria-hidden="true"></i>${escapeHtml(type.label)}</button>`;
      }).join(''))}</div>
    </div>`;
  }

  function bindSearchFilters(box, input){
    box.querySelectorAll('[data-search-filter]').forEach((button) => button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const type = button.dataset.searchFilter;
      if (enabledSearchTypes.has(type)) enabledSearchTypes.delete(type);
      else enabledSearchTypes.add(type);
      runSearch(input).catch(() => null);
    }));
  }

  // A search with no matching project offers, under No matches: order a report
  // for what was typed, a new project for it and a new contact for it. Each is
  // offered only to people who can use it where the organization has it on
  // (permissions and feature switches; never a configuration). Nothing is saved
  // until the person saves: the project window opens an unsaved draft and the
  // contact window a new, unsaved contact.
  const ADDRESS_MATCH_SRC = '/libraries/address-match/address-match.js?v=20261026-search-order-v1';
  let addressMatchLoading = null;

  function searchFeatureOn(group, flag, fallback){
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    if (!flags?.current?.()) return fallback;
    if (flags.has?.(group, flag)) return true;
    const value = flags.value?.(group, flag, undefined);
    return typeof value === 'boolean' ? value : fallback;
  }

  function searchCanCreate(){
    return document.documentElement.dataset.fmAssignedOnly !== 'true';
  }

  // Whoever can use the New button can start a project from a search that found none.
  function canStartProjectFromSearch(){
    return typeof window.Portal?.modules?.request?.open === 'function'
      && window.Portal?.util?.hasPerm?.('order_reports') === true
      && searchCanCreate();
  }

  function canOrderReportFromSearch(){
    return canStartProjectFromSearch() && searchFeatureOn('firstmeasure', 'report_orders', true);
  }

  function canCreateContactFromSearch(){
    return typeof window.Portal?.modules?.contacts?.open === 'function'
      && searchFeatureOn('platform', 'contacts', false)
      && window.Portal?.util?.hasPerm?.('manage_projects') === true
      && searchCanCreate();
  }


  function searchOfferRowHtml(kind, icon, label){
    return `
        <button type="button" class="ptb-search-item ptb-search-offer" data-search-offer="${escapeHtml(kind)}">
          <i class="fas ${escapeHtml(icon)} ptb-search-kind" aria-hidden="true"></i>
          <span><strong>${escapeHtml(label)}</strong></span>
        </button>
      `;
  }

  function searchOffersHtml(query){
    const rows = [];
    if (canOrderReportFromSearch()) rows.push(searchOfferRowHtml('report', 'fa-file-lines', ((v0) => globalThis.PlatformLanguage?.text("platform","search_offer_order_measurement_report",`Order a measurement report for "${v0}"`,{v0}) ?? `Order a measurement report for "${v0}"`)(query)));
    if (canStartProjectFromSearch()) rows.push(searchOfferRowHtml('project', 'fa-folder-plus', ((v0) => globalThis.PlatformLanguage?.text("platform","search_offer_new_project",`New project for "${v0}"`,{v0}) ?? `New project for "${v0}"`)(query)));
    if (canCreateContactFromSearch()) rows.push(searchOfferRowHtml('contact', 'fa-address-book', ((v0) => globalThis.PlatformLanguage?.text("platform","search_offer_new_contact",`New contact for "${v0}"`,{v0}) ?? `New contact for "${v0}"`)(query)));
    return rows.join('');
  }

  function ensureSearchPhotoStyles(){
    if (document.getElementById('ptbSearchPhotoStyles')) return;
    const style = document.createElement('style');
    style.id = 'ptbSearchPhotoStyles';
    style.textContent = `
      .platform-topbar .platform-search{width:min(660px,46vw);min-width:0}
      .platform-search .ptb-search-results.visible{display:flex;flex-direction:column;overflow:hidden;max-height:min(620px,82dvh,calc(var(--fm-visual-vh,100dvh) - 112px))}
      .ptb-search-filterbar{flex:none}
      .ptb-search-result-list{display:flex;flex-direction:column;min-height:0;overflow:auto}
      .ptb-text-results{min-height:0;overflow:auto;overscroll-behavior:contain}
      .ptb-text-results:not(:empty){min-height:48px}
      .ptb-photo-preview{--row:clamp(32px,min(7.5dvh,calc((var(--fm-visual-vh,100dvh) - 280px) / 3)),66px);--columns:6;position:relative;flex:none;border-bottom:1px solid var(--fm-border,#eaecf0);padding:4px 10px 8px}
      .mobile-platform-search .ptb-photo-preview{--columns:4}
      .ptb-photo-preview [role=status]{position:absolute;left:12px;top:4px;line-height:36px;font-size:12px;color:var(--fm-text-2,#475467)}
      .ptb-search-item.ptb-photo-more{position:absolute;right:20px;bottom:12px;width:auto;padding:6px 10px;border:1px solid #ffffff59;border-radius:99px;background:#101828e6;box-shadow:0 1px 5px #0003;font-size:12px;font-weight:700;line-height:14px;color:white}
      .ptb-search-item.ptb-photo-more:is(:hover,:focus-visible){background:#101828;text-decoration:underline}
      .ptb-search-photos{display:grid;grid-template-columns:repeat(var(--columns),minmax(0,1fr));grid-auto-rows:var(--row);gap:5px;height:36px;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin}
      .ptb-search-photos:not(:empty){height:calc((var(--row) + 5px) * var(--rows) - 5px)}
      .ptb-search-item.ptb-search-photo{display:block;min-width:0;padding:0;border-radius:7px;overflow:hidden;background:var(--fm-hover,#eaecf0)}
      .ptb-search-item.ptb-search-photo img{display:block;width:100%;height:100%;object-fit:cover}
      .ptb-search-item.ptb-search-photo:is(:hover,:focus-visible){outline:2px solid var(--primary,#d93025);outline-offset:-2px}
      @media(prefers-reduced-motion:no-preference){
        .ptb-search-photos{transition:height .26s cubic-bezier(.2,.75,.3,1)}
        .ptb-search-photo img{opacity:0;transform:scale(.97);transition:opacity .2s ease,transform .25s ease}
        .ptb-search-photo img.ready{opacity:1;transform:none}
        .ptb-photo-preview[aria-busy=true] [role=status]{animation:ptb-photo-pulse .8s ease-in-out infinite alternate}
        @keyframes ptb-photo-pulse{to{opacity:.55}}
      }
    `;
    document.head.appendChild(style);
  }

  function ensureSearchOfferStyles(){
    if (document.getElementById('ptbSearchOfferStyles')) return;
    const style = document.createElement('style');
    style.id = 'ptbSearchOfferStyles';
    style.textContent = `
      .ptb-search-offers-label{padding:10px 12px 4px;font-size:11px;font-weight:900;color:#667085}
      .ptb-search-item.ptb-search-offer .ptb-search-kind{background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025))}
      .ptb-search-item.ptb-search-offer strong{white-space:normal;overflow-wrap:anywhere}
      .ptb-search-item:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:-2px;background:#f8fafc}
      .ptb-search-item.ptb-search-offer[aria-busy="true"]{opacity:.65;cursor:progress}
      .mobile-platform-search .ptb-search-item.ptb-search-offer{min-height:52px;padding:12px 14px;gap:12px}
      .mobile-platform-search .ptb-search-item.ptb-search-offer strong{font-size:14px}
      .mobile-platform-search .ptb-search-item.ptb-search-offer .ptb-search-kind{width:34px;height:34px;flex-basis:34px;font-size:14px}
    `;
    document.head.append(style);
  }

  function addressMatchLibrary(){
    if (window.FirstMateAddressMatch) return Promise.resolve(window.FirstMateAddressMatch);
    if (!addressMatchLoading) addressMatchLoading = new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = ADDRESS_MATCH_SRC;
      script.onload = () => resolve(window.FirstMateAddressMatch || null);
      script.onerror = () => { addressMatchLoading = null; resolve(null); };
      document.head.append(script);
    });
    return addressMatchLoading;
  }

  // Google's first answer for the typed text, or null (no Maps, no answer, an error).
  function geocodeSearchText(text){
    const Geocoder = window.google?.maps?.Geocoder;
    if (typeof Geocoder !== 'function') return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 8000);
      try {
        new Geocoder().geocode({ address:text }, (results, status) => {
          clearTimeout(timer);
          resolve(status === 'OK' && Array.isArray(results) && results[0]?.geometry?.location ? results[0] : null);
        });
      } catch (error) {
        clearTimeout(timer);
        resolve(null);
      }
    });
  }

  function placeLiteral(place){
    const location = place.geometry.location;
    const lat = typeof location.lat === 'function' ? location.lat() : Number(location.lat);
    const lng = typeof location.lng === 'function' ? location.lng() : Number(location.lng);
    return {
      formatted_address:cleanText(place.formatted_address),
      lat, lng,
      address_components:(Array.isArray(place.address_components) ? place.address_components : []).map((part) => ({
        long_name:part.long_name, short_name:part.short_name, types:Array.isArray(part.types) ? [...part.types] : []
      }))
    };
  }

  // A project this person can see at the address Google gave.
  async function projectAtAddress(place, library){
    const street = library.streetLine(place);
    if (!street) return null;
    let candidates = [];
    if (window.PlatformAPI?.search?.projectsAndContacts) {
      const result = await window.PlatformAPI.search.projectsAndContacts(orgId(), { query:street, types:'project', limit:20 }).catch(() => null);
      candidates = Array.isArray(result?.results) ? result.results.filter((row) => cleanText(row.type || 'project') === 'project') : [];
    } else {
      await loadSearchData();
      candidates = searchData.projects
        .filter((project) => library.sameAddress(firstText(project.address), place))
        .map((project) => ({ type:'project', id:project.id, project_id:project.id, title:project.title || '', subtitle:project.address || '' }));
    }
    for (const candidate of candidates.slice(0, 8)) {
      const project = await projectForSearchResult(candidate).catch(() => null);
      if (project?.id && library.sameAddress(firstText(project.address, candidate.subtitle), place)) return project;
    }
    return null;
  }

  // Order a report for the typed text. Google's answer is used only when it is
  // the typed address completed (FirstMateAddressMatch); then a project already
  // there opens on its order (or on Reports when it has a report), and otherwise
  // the order opens as a new draft with the address filled in. Anything else
  // opens a new draft with the text typed and Google's suggestions open.
  async function orderReportFromSearch(query, button){
    const request = window.Portal?.modules?.request;
    if (!request?.open) return;
    if (button) {
      button.setAttribute('aria-busy', 'true');
      button.disabled = true;
    }
    const [library, place] = await Promise.all([addressMatchLibrary(), geocodeSearchText(query)]);
    const clean = !!(library && place && library.matchesTyped(query, place));
    const existing = clean ? await projectAtAddress(place, library).catch(() => null) : null;
    closeSearchResults();
    if (button) {
      button.removeAttribute('aria-busy');
      button.disabled = false;
    }
    if (existing) {
      const ordered = request.hasReportOrder?.(existing) === true;
      openProject(existing, ordered ? { tab:'measurements' } : { workflow:'report', tab:'map', forceRefresh:true });
      return;
    }
    if (clean) {
      const resolved = placeLiteral(place);
      request.open(null, { workflow:'report', reportProject:'new', address:resolved.formatted_address || query, resolvedAddress:resolved });
      return;
    }
    request.open(null, { workflow:'report', reportProject:'new', address:query, addressSuggest:true });
  }

  // What the typed text most likely is, for the new contact's first field.
  function contactPrefill(query){
    const text = cleanText(query);
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return { email:text };
    const digits = text.replace(/\D/g, '');
    if (/^[\d\s()+.\-]+$/.test(text) && digits.length >= 7) return { phone:text };
    if (/^\d+[a-z]?\s+\S+/i.test(text)) return { address:text };
    return { name:text };
  }

  function runSearchOffer(kind, query, button){
    if (kind === 'report') {
      orderReportFromSearch(query, button).catch((error) => console.warn('Order from search failed', error));
      return;
    }
    closeSearchResults();
    if (kind === 'project') window.Portal?.modules?.request?.open?.(null, { workflow:'project', address:query });
    if (kind === 'contact') window.Portal?.modules?.contacts?.open?.(contactPrefill(query), { projects:[] });
  }

  // Arrow keys move from the search box through the results; Enter opens the focused one.
  function moveSearchFocus(input, step){
    const box = searchBoxForInput(input);
    if (!box?.classList.contains('visible')) return false;
    const items = [...box.querySelectorAll('.ptb-search-item:not([disabled])')];
    if (!items.length) return false;
    const at = items.indexOf(document.activeElement);
    if (at < 0) {
      if (step < 0) return false;
      items[0].focus();
      return true;
    }
    const next = at + step;
    if (next < 0) input.focus();
    else items[Math.min(next, items.length - 1)].focus();
    return true;
  }

  function bindSearchKeyboard(box, input){
    if (box.dataset.searchKeys === '1') return;
    box.dataset.searchKeys = '1';
    box.addEventListener('keydown', (event) => {
      if (!event.target.closest?.('.ptb-search-item')) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        moveSearchFocus(input, event.key === 'ArrowDown' ? 1 : -1);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeSearchResults();
        input.focus();
      }
    });
  }

  async function showPhotoSearch(query, input){
    closeSearchResults();
    try {
      if (!window.FirstMatePhotosApp) await window.FirstMateEmbeddableApps.prepare('portal.photos_feed');
      window.FirstMatePhotosApp.open({ kind:'photos', search:query });
    } catch {
      window.Portal.ui?.showToast?.('Photo search', 'Could not open photo search. Try again.');
      input.focus();
    }
  }

  const PHOTO_PREVIEW_LIMIT = 30;

  async function renderPhotoPreview(list, input, query, sequence){
    const group = document.createElement('section');
    group.className = 'ptb-photo-preview';
    group.setAttribute('aria-label', 'Photo results');
    group.innerHTML = `<div class="ptb-search-photos"></div>
      <span role="status"></span>
      <button type="button" class="ptb-search-item ptb-photo-more" aria-label="See more photos">See more &rarr;</button>`;
    // The rest of them are in the Photos app, for whoever has it.
    const more = group.querySelector('.ptb-photo-more');
    if (window.Portal?.tabs?.list?.().some((tab) => (tab.id || tab.tabId) === 'photos_feed')) more.onclick = () => showPhotoSearch(query, input); else more.remove();
    list.prepend(group);
    const status = group.querySelector('[role=status]');
    if (query.length < 2) {
      status.textContent = 'Type 2+ characters for photos';
      return;
    }
    group.setAttribute('aria-busy', 'true');
    status.textContent = 'Searching photos...';
    const grid = group.querySelector('.ptb-search-photos');
    const columns = Number(getComputedStyle(group).getPropertyValue('--columns'));
    let photos;
    try {
      photos = await window.FirstMateArtifactSearch.searchPhotos(query, {
        orgId:orgId(), limit:PHOTO_PREVIEW_LIMIT, signal:searchRequest?.signal
      });
    } catch {
      if (sequence === searchSequence) status.textContent = 'Photo search unavailable';
      return;
    } finally {
      group.removeAttribute('aria-busy');
    }
    if (sequence !== searchSequence) return;
    status.textContent = photos.length ? '' : 'No matching photos';
    if (!photos.length) return;
    const preview = photos.slice(0, PHOTO_PREVIEW_LIMIT);
    grid.style.setProperty('--rows', Math.min(3, Math.ceil(preview.length / columns)));
    grid.innerHTML = preview.map((result, index) => {
      const label = [result.title, result.subtitle].filter(Boolean).join(' / ');
      return `<button type="button" class="ptb-search-item ptb-search-photo" data-photo-index="${index}" aria-label="${escapeHtml(label)}">
        <img src="${escapeHtml(result.raw?.thumb_url || '')}" alt="" decoding="async">
      </button>`;
    }).join('');
    grid.querySelectorAll('img').forEach(img => {
      const reveal = () => img.classList.add('ready');
      if (img.complete) reveal();
      else img.addEventListener('load', reveal, { once:true });
    });
    grid.onclick = event => {
      const button = event.target.closest('[data-photo-index]');
      if (!button) return;
      closeSearchResults();
      openSearchResult(preview[button.dataset.photoIndex]);
    };
  }

  function renderSearchResults(input, box, results = []){
    if (!box) return;
    searchResultCache.clear();
    const query = cleanText(input?.value);
    const offerCreate = !!query && enabledSearchTypes.has('project')
      && !results.some((result) => cleanText(result.type || 'project') === 'project');
    const html = results.map((result, index) => {
      const requestedType = cleanText(result.type);
      const type = window.FirstMateArtifactSearch?.type?.(requestedType) ? requestedType : 'project';
      const key = `${type}:${result.id || index}`;
      searchResultCache.set(key, result);
      return `
        <button type="button" class="ptb-search-item ${type}" data-search-result="${escapeHtml(key)}">
          <i class="fas ${resultIcon(type)} ptb-search-kind" aria-hidden="true"></i>
          <span><strong>${escapeHtml(result.title || resultLabel(type))}</strong><small><b>${escapeHtml(resultLabel(type))}</b>${result.subtitle ? ` &middot; ${escapeHtml(result.subtitle)}` : ''}</small></span>
        </button>
      `;
    }).join('');
    const empty = enabledSearchTypes.size ? (globalThis.PlatformLanguage?.htmlText("platform","search_no_matches","No matches") ?? "No matches") : 'Select at least one result type';
    const offers = offerCreate ? searchOffersHtml(query) : '';
    if (offers) ensureSearchOfferStyles();
    const offerBlock = offers
      ? `${html ? '' : `<div class="ptb-search-offers-label">${empty}</div>`}<div class="ptb-search-offers" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform","search_offers_label","Start something new") ?? "Start something new")}">${offers}</div>`
      : '';
    const list = box.querySelector('.ptb-search-result-list');
    const hasPhotos = !!list.querySelector('.ptb-photo-preview');
    list.querySelector('.ptb-text-results').innerHTML = `${html}${offerBlock}${html || offers || hasPhotos ? '' : `<div class="ptb-empty">${empty}</div>`}`;
    if (hasPhotos) list.querySelector('.ptb-search-offers-label')?.remove();
    box.querySelectorAll('[data-search-offer]').forEach((button) => button.addEventListener('click', (event) => {
      event.preventDefault();
      runSearchOffer(button.dataset.searchOffer, query, button);
    }));
    box.querySelectorAll('[data-search-result]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const result = searchResultCache.get(btn.dataset.searchResult);
        closeSearchResults();
        openSearchResult(result).catch(() => null);
      });
    });
  }

  async function localProjectContactResults(query){
    const needle = String(query || '').trim().toLowerCase();
    await loadSearchData();
    return [
      ...(enabledSearchTypes.has('project') ? searchData.projects.filter((project) => projectSearchText(project).includes(needle)).slice(0, 40).map((project) => ({
        type:'project', id:project.id, project_id:project.id,
        title:firstText(project.title, project.project_title, project.project_name, project.customer_name, project.primary_contact_name, project.address, 'Project'),
        subtitle:firstText(project.address, project.project_type, project.stage)
      })) : []),
      ...(enabledSearchTypes.has('contact') ? searchData.contacts.filter((contact) => contactSearchText(contact).includes(needle)).slice(0, 40).map((contact) => ({
        type:'contact', id:contact.id, project_id:contact.project_id, title:contact.name || contact.email || 'Contact',
        subtitle:firstText(contact.email, contact.phone), contact
      })) : [])
    ];
  }

  async function runSearch(input){
    const box = searchBoxForInput(input);
    const query = cleanText(input?.value);
    if (!box) return;
    if (!query) {
      box.classList.remove('visible');
      box.innerHTML = '';
      return;
    }
    const sequence = ++searchSequence;
    if (searchRequest) searchRequest.abort();
    searchRequest = window.AbortController ? new AbortController() : null;
    await window.FirstMateArtifactSearch?.loadOffered?.({ orgId:orgId(), branchId:branchId() });
    if (sequence !== searchSequence) return;
    const offered = (type) => window.FirstMateArtifactSearch?.offered?.(type) === true;
    box.innerHTML = `${searchFiltersHtml()}<div class="ptb-search-result-list"><div class="ptb-text-results"><div class="ptb-empty">${globalThis.PlatformLanguage?.htmlText("platform","m_1868baee889a75","Searching...") ?? "Searching..."}</div></div></div>`;
    box.classList.add('visible');
    box.scrollTop = 0;
    bindSearchFilters(box, input);
    bindSearchKeyboard(box, input);
    if (enabledSearchTypes.has('photo') && offered('photo') && window.FirstMateArtifactSearch?.searchPhotos) {
      void renderPhotoPreview(box.querySelector('.ptb-search-result-list'), input, query, sequence);
    }
    const platformTypes = ['project','contact'].filter((type) => enabledSearchTypes.has(type) && offered(type));
    const artifactPromise = window.FirstMateArtifactSearch?.search?.(query, {
      orgId:orgId(), branchId:branchId(), types:[...enabledSearchTypes].filter((type) => offered(type) && !platformTypes.includes(type)), limit:100
    }) || Promise.resolve([]);
    let platformResults = [];
    if (platformTypes.length && window.PlatformAPI?.search?.projectsAndContacts) {
      try {
        const result = await window.PlatformAPI.search.projectsAndContacts(orgId(), {
          query,
          types: platformTypes.join(','),
          limit: 100,
          ...(searchRequest ? { signal: searchRequest.signal } : {})
        });
        if (sequence !== searchSequence) return;
        platformResults = Array.isArray(result?.results) ? result.results : [];
      } catch (error) {
        if (error?.name === 'AbortError') return;
        platformResults = await localProjectContactResults(query);
      }
    } else if (platformTypes.length) {
      platformResults = await localProjectContactResults(query);
    }
    const artifactResults = await artifactPromise;
    if (sequence !== searchSequence) return;
    const textResults = [...platformResults, ...artifactResults];
    renderSearchResults(input, box, textResults);
  }

  function activeNotificationHtml(item){
    return `
      <div class="ptb-note ${item.user_state?.seen_at ? 'seen' : 'unread'} ${notificationCategory(item) === 'leads' ? 'lead-note' : ''}" data-note-id="${escapeHtml(item.id)}">
        ${notificationIconHtml(item)}
        <div class="ptb-note-main">
          <strong>${escapeHtml(leadTitle(item))}</strong>
          <span>${escapeHtml(item.body || '')}</span>
        </div>
        ${item.manual_dismissible ? `<button type="button" class="ptb-note-dismiss" data-dismiss-note="${String(escapeHtml(item.id))}" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform","m_63fc9fb260d3a6","Mark notification done") ?? "Mark notification done")}" title="${(globalThis.PlatformLanguage?.htmlText("platform","m_8e85dc2d122c71","Mark done") ?? "Mark done")}"><i class="fas fa-check" aria-hidden="true"></i></button>` : ''}
      </div>
    `;
  }

  function dismissedNotificationHtml(item){
    return `
      <div class="ptb-note ptb-note-dismissed seen" data-dismissed-note-id="${String(escapeHtml(item.id))}">
        ${notificationIconHtml(item)}
        <div class="ptb-note-main">
          <strong>${String(escapeHtml(leadTitle(item)))}</strong>
          <span>${String(escapeHtml(item.body || ''))}</span>
        </div>
        <button type="button" class="ptb-note-restore" data-restore-note="${String(escapeHtml(item.id))}" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform","m_a38ee26b78adc6","Restore notification") ?? "Restore notification")}" title="${(globalThis.PlatformLanguage?.htmlText("platform","m_a38ee26b78adc6","Restore notification") ?? "Restore notification")}"><i class="fas fa-rotate-left" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("platform","m_4004b71744b54e","Undo") ?? "Undo")}</span></button>
      </div>
    `;
  }

  // Pinned attention entries (PlatformBanners "notification" surface): locked
  // above the regular rows, tone background, never dismissible from here.
  function pinnedAttentionEntries(){
    try {
      return window.PlatformBanners?.entriesForSurface?.('notification') || [];
    } catch (error) {
      return [];
    }
  }

  function pinnedAttentionHtml(entry){
    const tone = ['orange', 'primary', 'danger', 'neutral'].includes(String(entry.tone || '')) ? entry.tone : 'orange';
    return `
      <div class="ptb-note ptb-note-pinned tone-${tone}" data-attention-note-id="${escapeHtml(entry.id)}">
        <div class="ptb-note-main">
          <strong>${escapeHtml(entry.title || (globalThis.PlatformLanguage?.text("platform","m_633c5884c59d4e","Attention") ?? "Attention"))}</strong>
          ${entry.body ? `<span>${escapeHtml(entry.body)}</span>` : ''}
        </div>
        ${String(entry.state || '') === 'waiting' ? ("<i class=\"fas fa-hourglass-half ptb-note-pinned-wait\" aria-hidden=\"true\" title=\"" + (globalThis.PlatformLanguage?.htmlText("platform","m_c84286da8f58e9","Waiting") ?? "Waiting") + "\"></i>") : ''}
      </div>
    `;
  }

  function notificationListHtml(notifications, dismissed, dismissedOpen, pinned = []){
    const pinnedHtml = pinned.length ? pinned.map(pinnedAttentionHtml).join('') : '';
    const activeHtml = notifications.length
      ? notifications.map(activeNotificationHtml).join('')
      : `<div class="ptb-empty">${(globalThis.PlatformLanguage?.htmlText("platform","m_ef1f67ca1f3465","You're all caught up.") ?? "You're all caught up.")}</div>`;
    const activeSection = `${pinnedHtml}<div class="ptb-active-notifications">${activeHtml}</div>`;
    if (!dismissed.length) return activeSection;
    return (String(activeSection) + "\n      <details class=\"ptb-dismissed-section\" " + String(dismissedOpen ? 'open' : '') + ">\n        <summary><span><i class=\"fas fa-chevron-right\" aria-hidden=\"true\"></i>" + (globalThis.PlatformLanguage?.text("platform","m_cf7bc46e9e0379","Dismissed today") ?? "Dismissed today") + "</span><b>" + String(dismissed.length) + "</b></summary>\n        <div class=\"ptb-dismissed-list\">" + String(dismissed.map(dismissedNotificationHtml).join('')) + "</div>\n      </details>");
  }

  async function dismissNotification(button){
    const row = button.closest('[data-note-id]');
    if (!row || button.disabled) return;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    row.classList.add('is-dismissing');
    try {
      await Promise.all([
        window.PlatformNotifications?.dismiss(orgId(), button.dataset.dismissNote, notificationLoadOptions({ reload:false })),
        wait(180)
      ]);
      row.classList.add('is-dismissed');
      await wait(220);
      await window.PlatformNotifications?.load(orgId(), notificationLoadOptions({ silent:true }));
    } catch (error) {
      row.classList.remove('is-dismissing', 'is-dismissed');
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.classList.add('is-error');
      setTimeout(() => button.classList.remove('is-error'), 500);
    }
  }

  async function restoreNotification(button){
    const row = button.closest('[data-dismissed-note-id]');
    if (!row || button.disabled) return;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    row.classList.add('is-restoring');
    try {
      const notificationId = button.dataset.restoreNote;
      const restoreRequest = typeof window.PlatformNotifications?.restore === 'function'
        ? window.PlatformNotifications.restore(orgId(), notificationId, notificationLoadOptions({ reload:false }))
        : window.PlatformAPI?.notifications?.setUserState?.(orgId(), notificationId, { dismissed:false });
      if (!restoreRequest) throw new Error('Notification restore is unavailable.');
      const [restoredState] = await Promise.all([restoreRequest, wait(180)]);
      if (restoredState?.dismissed_at || restoredState?.state?.dismissed_at) {
        throw new Error('Notification remained dismissed after the restore request.');
      }
      await window.PlatformNotifications?.load(orgId(), notificationLoadOptions({ silent:true }));
    } catch (error) {
      row.classList.remove('is-restoring');
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.classList.add('is-error');
      setTimeout(() => button.classList.remove('is-error'), 500);
    }
  }

  function openSmsRegistrationNotification(item){
    if (item?.frontend_action?.kind !== 'open_sms_registration' || !window.Portal?.navigation?.navigate) return false;
    window.Portal.navigation.navigate({tab:'company_settings',sub:'sms',workflow:'10dlc',workflow_step:'summary'}, {source:'notification-sms-registration'});
    return true;
  }

  function openPaymentSettingsNotification(item){
    if (item?.frontend_action?.kind !== 'open_payment_settings' || !window.Portal?.navigation?.navigate) return false;
    window.Portal.navigation.navigate({tab:'company_settings',sub:'money',settingsView:'payments'}, {source:'notification-payment-settings'});
    return true;
  }

  // One record of Financials' Money in (payments/dispute_filing.ts).
  function openMoneyRecordNotification(item){
    const record = String(item?.frontend_action?.record || '');
    if (item?.frontend_action?.kind !== 'open_money_record' || !record || !window.Portal?.navigation?.navigate) return false;
    window.Portal.navigation.navigate({tab:'financials',financeView:'in',financeRecord:record}, {source:'notification-money-record'});
    return true;
  }

  // Opens the portal tab a notification names, only one it may name: the person's own time (workforce/crew_notifications.ts),
  // or Canvassing with a storm picked (weather/alerts.ts).
  const NOTIFICATION_TABS = new Set(['crew_timesheets', 'crew_overview', 'crew_schedule', 'canvassing']);
  function openPortalTabNotification(item){
    const tab = String(item?.frontend_action?.tab || '');
    if (item?.frontend_action?.kind !== 'open_portal_tab' || !NOTIFICATION_TABS.has(tab) || !window.Portal?.navigation?.navigate) return false;
    const storm = String(item.frontend_action.storm || '');
    window.Portal.navigation.navigate({ tab, ...(tab === 'canvassing' && /^\d{4}-\d{2}-\d{2}$/.test(storm) ? { storm } : {}) }, { source:'notification' });
    return true;
  }

  async function openNotificationItem(item){
    if (!item) return;
    window.PlatformNotifications?.markSeen(orgId(), item.id, notificationLoadOptions({ reload:true })).catch(() => null);
    if (openPortalTabNotification(item) || openSmsRegistrationNotification(item) || openPaymentSettingsNotification(item) || openMoneyRecordNotification(item) || openAssistantNotification(item) || openTeamPostNotification(item) || openChatNotification(item) || openMerchantPortalNotification(item) || openContactNotification(item) || await openCommsNotification(item) || openChannelMessageNotification(item) || openMentionNotification(item) || await openMeasurementReportNotification(item)) {
      closeNotificationMenus();
    } else if (notificationOpensProject(item) || (!item.frontend_action?.kind && (item.context?.project_id || item.data?.project_id))) {
      await openNotificationProject(item);
      closeNotificationMenus();
    }
  }

  // The rows read the notification they open from the last state drawn, so a row bound on an earlier refresh opens
  // what it shows now.
  let renderedNotifications = [];
  function bindNotificationList(list){
    if (!list) return;
    list.querySelectorAll('[data-attention-note-id]').forEach((node) => {
      node.addEventListener('click', () => {
        const entry = pinnedAttentionEntries().find((item) => String(item.id) === String(node.dataset.attentionNoteId));
        if (!entry) return;
        if (window.PlatformBanners?.applyEntryAction?.(entry)) closeNotificationMenus();
      });
    });
    list.querySelectorAll('[data-note-id]').forEach((node) => {
      node.addEventListener('click', async () => {
        const item = renderedNotifications.find((entry) => String(entry.id) === String(node.dataset.noteId));
        await openNotificationItem(item);
      });
    });
    list.querySelectorAll('[data-dismiss-note]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        dismissNotification(button);
      });
    });
    list.querySelectorAll('[data-restore-note]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        restoreNotification(button);
      });
    });
  }

  function renderNotifications(snapshot = window.PlatformNotifications?.getState?.() || {}){
    const count = $('#platformNotificationCount');
    const list = $('#platformNotificationList');
    const menuHead = $('#platformNotificationMenu .ptb-menu-head');
    const mobileCount = $('#mobilePlatformNotificationCount');
    const mobileList = $('#mobilePlatformNotificationList');
    const mobileMenuHead = $('#mobilePlatformNotificationMenu .ptb-menu-head');
    const unread = Number(snapshot.unread_count || 0);
    const total = Number(snapshot.active_count || 0);
    if (count) {
      count.textContent = unread > 99 ? '99+' : String(unread || 0);
      count.title = unread ? `${unread} unread, ${total} total` : `${total} total`;
      count.classList.toggle('visible', unread > 0);
      count.classList.toggle('has-unread', unread > 0);
    }
    if (mobileCount) {
      mobileCount.textContent = unread > 99 ? '99+' : String(unread || 0);
      mobileCount.title = unread ? `${unread} unread, ${total} total` : `${total} total`;
      mobileCount.classList.toggle('visible', unread > 0);
      mobileCount.classList.toggle('has-unread', unread > 0);
    }
    if (menuHead) {
      setHtmlIfChanged(menuHead, `<span>${(globalThis.PlatformLanguage?.htmlText("platform","m_5a9115e4033cb3","Notifications") ?? "Notifications")}</span><small>${((v0,v1) => globalThis.PlatformLanguage?.htmlText("platform","m_6d30e375168449",`${v0} unread &middot; ${v1} total`,{v0,v1}) ?? `${v0} unread &middot; ${v1} total`)(unread,total)}</small>`);
    }
    if (mobileMenuHead && menuHead) setHtmlIfChanged(mobileMenuHead, appliedListHtml.get(menuHead) ?? menuHead.innerHTML);
    if (!list) return;
    const notifications = Array.isArray(snapshot.notifications) ? snapshot.notifications : [];
    const dismissed = Array.isArray(snapshot.dismissed_notifications) ? snapshot.dismissed_notifications : [];
    const pinned = pinnedAttentionEntries();
    const desktopDismissedOpen = !!list.querySelector('.ptb-dismissed-section[open]');
    const mobileDismissedOpen = !!mobileList?.querySelector('.ptb-dismissed-section[open]');
    renderedNotifications = notifications;
    patchList(list, notificationListHtml(notifications, dismissed, desktopDismissedOpen, pinned), bindNotificationList);
    if (mobileList) patchList(mobileList, notificationListHtml(notifications, dismissed, mobileDismissedOpen, pinned), bindNotificationList);
  }

  async function bind(){
    if (!(await topbarEnabled())) {
      setTopbarVisible(false);
      return;
    }
    setTopbarVisible(true);
    ensureSearchPhotoStyles();
    document.querySelectorAll('[data-platform-search-input]').forEach((search) => {
      // GP-666: while an app has taken the phone header search over, its own handlers answer this field.
      const takenOver = () => !!search.dataset.searchTakeover;
      search.addEventListener('input', () => {
        if (takenOver()) return;
        cancelSearch();
        searchTimer = setTimeout(() => runSearch(search).catch(() => null), 120);
      });
      search.addEventListener('focus', () => {
        if (!takenOver() && cleanText(search.value)) runSearch(search).catch(() => null);
      });
      search.addEventListener('keydown', (event) => {
        if (takenOver()) return;
        if (event.key === 'Escape') {
          search.value = '';
          closeSearchResults();
        }
        if (event.key === 'ArrowDown' && moveSearchFocus(search, 1)) event.preventDefault();
      });
    });
    document.addEventListener('click', (event) => {
      if (!event.target.closest('.platform-search')) closeSearchResults();
      if (!event.target.closest('.platform-notifications,#platformNotificationMenu,#mobilePlatformNotificationMenu')) closeNotificationMenus();
      if (!event.target.closest('.platform-messages')) closeMessagesMenus();
      if (!event.target.closest('.platform-more')) closeMoreMenu();
    });
    $('#mobilePlatformMoreBtn')?.addEventListener('click', (event) => {
      event.stopPropagation();
      const opening = !moreMenuOpen();
      closeMessagesMenus();
      closeNotificationMenus();
      if (opening) openMoreMenu();
      else closeMoreMenu();
    });
    $('#mobilePlatformMoreAssistant')?.addEventListener('click', (event) => {
      event.stopPropagation();
      closeMoreMenu();
      closeMessagesMenus();
      closeNotificationMenus();
      toggleAssistant({ reveal:true });
    });
    $('#mobilePlatformMoreMessages')?.addEventListener('click', (event) => {
      event.stopPropagation();
      closeMoreMenu();
      $('#mobilePlatformMessagesBtn')?.click();
    });
    $('#mobilePlatformMoreNotifications')?.addEventListener('click', (event) => {
      event.stopPropagation();
      closeMoreMenu();
      $('#mobilePlatformBell')?.click();
    });
    $('#mobilePlatformMorePhone')?.addEventListener('click', (event) => {
      event.stopPropagation();
      closeMoreMenu();
      $('#platformPhoneBtn')?.click();
    });
    installMoreSheet();
    installPhoneSheets();
    [
      { button: '#platformMessagesBtn', menu: '#platformMessagesMenu' },
      { button: '#mobilePlatformMessagesBtn', menu: '#mobilePlatformMessagesMenu' }
    ].forEach(({ button, menu }) => {
      $(button)?.addEventListener('click', async (event) => {
        event.stopPropagation();
        if (!messagesAllowed()) return;
        const targetMenu = $(menu);
        const opening = !targetMenu?.classList.contains('visible');
        closeMessagesMenus();
        closeNotificationMenus();
        if (opening) {
          showNotificationMenu(targetMenu, $(button));
          await loadMessagesInbox();
          // Reading an individual item acknowledges it; opening the menu does not.
        }
      });
    });
    updateMessagesVisibility();
    loadMessagesInbox().catch(() => null);
    [
      { bell: '#platformBell', menu: '#platformNotificationMenu' },
      { bell: '#mobilePlatformBell', menu: '#mobilePlatformNotificationMenu' }
    ].forEach(({ bell, menu }) => {
      $(bell)?.addEventListener('click', async (event) => {
        event.stopPropagation();
        const targetMenu = $(menu);
        const opening = !targetMenu?.classList.contains('visible');
        // Only one topbar dropdown at a time.
        closeNotificationMenus();
        closeMessagesMenus();
        if (opening) showNotificationMenu(targetMenu, $(bell));
        document.body.classList.toggle('mobile-notifications-open', opening && menu === '#mobilePlatformNotificationMenu' && !targetMenu?.classList.contains('ptb-menu--sheet'));
        if (opening) await window.PlatformNotifications?.load(orgId(), notificationLoadOptions()).catch(() => null);
      });
    });
    ['#platformAssistantBtn', '#mobilePlatformAssistantBtn'].forEach((selector) => {
      $(selector)?.addEventListener('click', (event) => {
        event.stopPropagation();
        closeMessagesMenus();
        closeNotificationMenus();
        if (selector === '#mobilePlatformAssistantBtn') toggleAssistant();
        else if (window.PlatformAssistant?.dock?.toggle) window.PlatformAssistant.dock.toggle();
        else window.PlatformAssistant?.toggle?.();
      });
    });
    updateAssistantVisibility(true);
    placeAssistantButton(false);
    window.addEventListener('fm:assistant:dock', () => placeAssistantButton(true));
    window.addEventListener('fm:assistant:ready', () => placeAssistantButton(false));
    const refreshMessagesAccess = () => { updateAssistantVisibility(); placeAssistantButton(true); updateMessagesVisibility(); loadMessagesInbox().catch(() => null); };
    window.addEventListener('fm:capabilities:updated', refreshMessagesAccess);
    window.addEventListener('fm:app-flags:updated', refreshMessagesAccess);
    window.PlatformNotifications?.subscribe(renderNotifications);
    // onResync: events were missed (the stream was away too long), so read both lists once.
    window.PlatformRealtime?.subscribe?.(orgId(), "channels.", event => {
      if (['channels.read.updated','channels.read_state.updated','channels.unreads.changed','channels.message.created','channels.reaction.updated'].includes(event.topic)) loadMessagesInbox().catch(() => null);
    }, { onResync: () => { loadMessagesInbox().catch(() => null); } });
    window.PlatformRealtime?.subscribe?.(orgId(), "notifications.", notificationsChanged, { onResync: notificationsChanged });
    window.PlatformAttention?.on?.((seen) => { if (seen && notificationsMissed) { notificationsMissed = false; notificationsChanged(); } });
    window.addEventListener('fm:notification:open', async (event) => {
      const id = String(event.detail?.id || '');
      if (!id) return;
      const state = await window.PlatformNotifications?.load(orgId(), notificationLoadOptions({ silent:true })).catch(() => null);
      let item = state?.notifications?.find((entry) => String(entry.id) === id);
      if (!item) item = (await window.PlatformAPI?.notifications?.get?.(orgId(), id).catch(() => null))?.notification?.data;
      if (item) { await openNotificationItem(item); sessionStorage.removeItem('firstmate_pending_notification'); }
    });
    const pendingNotification = sessionStorage.getItem('firstmate_pending_notification');
    if (pendingNotification) window.dispatchEvent(new CustomEvent('fm:notification:open', { detail:{ id:pendingNotification } }));
    // Re-render the menus whenever the attention feed changes so pinned rows
    // stay current; unread counts still come from PlatformNotifications only.
    window.PlatformBanners?.subscribe?.(() => renderNotifications());
    window.PlatformNotifications?.load(orgId(), notificationLoadOptions()).catch(() => null);
    syncMoreMenu();
    if (!notificationTimer) {
      // While nobody sees this page (GP-441) the portal asks once a minute, as a hidden tab does, and a project
      // window's document not at all; seen again, it catches up at once.
      const tick = () => { pollTopbar(); syncMoreMenu(); };
      if (window.PlatformAttention) notificationTimer = window.PlatformAttention.every(POLL_MS, tick, { unseen: window.Portal?.projectContentOnly ? 0 : HIDDEN_POLL_MS });
      else {
        notificationTimer = setInterval(tick, POLL_MS);
        document.addEventListener('visibilitychange', () => {
          if (!document.hidden && Date.now() - lastPollAt >= POLL_MS) pollTopbar();
        });
      }
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindPhoneSearch();
    syncPhoneSearch(window.Portal.mobileHeader?.current?.().tabId || '');
    bind().catch(() => setTopbarVisible(true));
  });
  window.addEventListener('fm:app-flags:updated', () => {
    topbarEnabled()
      .then((enabled) => setTopbarVisible(enabled))
      .catch(() => setTopbarVisible(true));
  });
})();
