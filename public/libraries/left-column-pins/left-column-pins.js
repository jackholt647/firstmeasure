/* public/libraries/left-column-pins/left-column-pins.js
 * Pinnable app subviews and drag-to-pin for the left column.
 *
 * An app declares the views a person may pin on their own as `subviews` on its
 * manifest entry ({ id, label, icon, route, requires: { appFlags } }) or as its
 * sub-tabs (AppChrome.registerGroup with `routeParam`, or
 * AppChrome.registerSubtabs; GP-113). A pinned
 * subview is a personal preference (`left_column_pins`, "<app id>:<subview id>")
 * and opens the app with the subview's route params. A pinned subview is its
 * own app (GP-474): opened from its pin the route carries `pinnedView` and the
 * app shows that view alone, without its view switcher; everywhere else the
 * app leaves it out of its switcher, its default and its remembered view, until
 * it is unpinned (pinnedOut, standalone, `fm:app-subviews:updated`). A person
 * orders an app's subviews by dragging them in its More apps list (their app's
 * switch follows, `app_subview_order`) and moves pinned subviews up and down the
 * left column while More apps is open (`left_column_pin_places`). Whole apps keep their
 * organization placement (`app_placements`); dragging an app onto the left
 * column pins it exactly as the apps overlay's pin does (the shell's pinApp).
 * An app whose subviews are its own data (the CRM's saved views, GP-508) marks
 * its manifest entry `dynamicSubviews` and declares them with
 * AppChrome.registerSubtabs when its bundle loads; a pin of one not declared
 * yet loads that bundle once, and the app calls refresh() when its list changes.
 * Docs: docs/architecture/app-experience.md ("Left-column pins").
 */
(function(root){
  'use strict';
  if (root.FirstMateLeftColumnPins) return;

  const PREFERENCE_KEY = 'left_column_pins';
  const STANDALONE_KEY = 'pinnedView';
  const PLACES_KEY = 'left_column_pin_places';
  const ORDER_KEY = 'app_subview_order';
  const SUBVIEW_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  const PIN_LIMIT = 48;
  const KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{1,119}:[a-z0-9][a-z0-9_-]{0,63}$/;
  const DRAG_THRESHOLD = 6;
  const hooks = {};
  const boundOverlays = new WeakSet();
  let saveChain = Promise.resolve();
  let expandedAppId = '';
  let lastPinsSignature = null;
  let arrivingKey = '';
  let lastLayoutSignature = '';
  const preparedApps = new Set();

  const clean = (value) => String(value ?? '').trim();
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const iconClass = (value) => /^fa-[a-z0-9-]+$/.test(clean(value)) ? clean(value) : 'fa-circle';
  const reducedMotion = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const toast = (message) => root.PlatformUI?.showToast?.(message);
  const call = (name, ...args) => (typeof hooks[name] === 'function' ? hooks[name](...args) : undefined);

  function preferences(){
    return root.Portal?.currentUser?.identity?.preferences || {};
  }

  function normalizePins(value){
    const pins = Array.isArray(value) ? value.map((pin) => clean(pin).toLowerCase()).filter((pin) => KEY_PATTERN.test(pin)) : [];
    return [...new Set(pins)].slice(0, PIN_LIMIT);
  }

  function pinnedKeys(){
    return normalizePins(preferences()[PREFERENCE_KEY]);
  }

  // Where each pinned subview sits: after the link of this tab ('' at the top). A pin without one follows its app.
  function pinPlaces(){
    const value = preferences()[PLACES_KEY];
    const out = {};
    if (value && typeof value === 'object' && !Array.isArray(value)) Object.entries(value).forEach(([key, place]) => {
      if (KEY_PATTERN.test(clean(key).toLowerCase())) out[clean(key).toLowerCase()] = clean(place).toLowerCase();
    });
    return out;
  }

  // This person's order of an app's subviews (ids), [] when they never changed it.
  function subviewOrder(appId){
    const value = preferences()[ORDER_KEY];
    const list = value && typeof value === 'object' ? value[clean(appId).toLowerCase()] : null;
    return Array.isArray(list) ? [...new Set(list.map((id) => clean(id).toLowerCase()).filter((id) => SUBVIEW_ID_PATTERN.test(id)))] : [];
  }

  // Items of an app (its subviews, sub-tabs or switch options) in this person's order; ones it does not list keep
  // their declared order after the listed ones.
  function orderSubviews(appId, items = [], idOf = (item) => item?.id){
    const order = subviewOrder(appId);
    if (!order.length) return [...items];
    const rank = new Map(order.map((id, index) => [id, index]));
    return items.map((item, index) => [item, rank.get(clean(idOf(item)).toLowerCase()) ?? order.length + index])
      .sort((a, b) => a[1] - b[1]).map(([item]) => item);
  }

  function manifestFor(appId){
    const id = clean(appId).toLowerCase();
    if (!id) return null;
    return (root.FirstMateAppsManifest?.apps || []).find((app) => clean(app?.id).toLowerCase() === id)
      || root.FirstMateEmbeddableApps?.getApp?.(id)
      || null;
  }

  function requirementsMet(requires = {}){
    const flags = root.Portal?.appFlags || root.PlatformAPI?.appFlags;
    const appFlags = Array.isArray(requires?.appFlags) ? requires.appFlags : [];
    return appFlags.every((pair) => Array.isArray(pair) && flags?.value?.(clean(pair[0]), clean(pair[1]), false) === true);
  }

  // The portal tab that shows an app: its manifest's, else the id after `portal.` (an app group member).
  function tabIdOf(appId, manifest = manifestFor(appId)){
    const id = clean(manifest?.id || appId).toLowerCase();
    return clean(manifest?.portalTabId, manifest?.tabId) || (id.startsWith('portal.') ? id.slice(7) : id);
  }

  const appOfKey = (key) => key.slice(0, key.lastIndexOf(':'));

  // The subviews an app declares that are available to this organization now: its manifest `subviews` (My Projects'
  // views), then the sub-tabs it declares with AppChrome (an app group's members, or its own view strip; GP-113).
  function subviews(appId){
    const manifest = manifestFor(appId);
    const id = clean(manifest?.id).toLowerCase();
    const listed = Array.isArray(manifest?.subviews) ? manifest.subviews : [];
    const listedIds = new Set(listed.map((subview) => clean(subview?.id).toLowerCase()));
    let subtabs = [];
    try { subtabs = id ? (root.AppChrome?.subtabs?.(id) || []) : []; } catch (_) { subtabs = []; }
    const declared = orderSubviews(id, [...listed, ...subtabs.filter((subview) => !listedIds.has(clean(subview?.id).toLowerCase()))]);
    const tabId = tabIdOf(id, manifest);
    return declared.map((subview) => {
      const subviewId = clean(subview?.id).toLowerCase();
      const key = `${id}:${subviewId}`;
      if (!KEY_PATTERN.test(key) || !requirementsMet(subview.requires)) return null;
      const route = {};
      Object.entries(subview.route && typeof subview.route === 'object' ? subview.route : {}).forEach(([param, value]) => {
        if (clean(param) && clean(value)) route[clean(param)] = clean(value);
      });
      return { key, appId:id, id:subviewId, tabId, label:clean(subview.label) || subviewId, icon:iconClass(subview.icon), route };
    }).filter(Boolean);
  }

  function subviewByKey(key){
    const normalized = clean(key).toLowerCase();
    const appId = normalized.slice(0, normalized.lastIndexOf(':'));
    return subviews(appId).find((subview) => subview.key === normalized) || null;
  }

  function isPinned(key){
    return pinnedKeys().includes(clean(key).toLowerCase());
  }

  function pinnedSubviews(appId){
    const pins = new Set(pinnedKeys());
    return subviews(appId).filter((subview) => pins.has(subview.key));
  }

  // The ids of an app's subviews pinned on their own: the app leaves them out of its switcher, default and remembered
  // view. Read from the pins alone, never subviews(): AppChrome asks while it lists its own sub-tabs.
  function pinnedOut(appId){
    const id = clean(appId).toLowerCase();
    return new Set(id ? pinnedKeys().filter((key) => appOfKey(key) === id).map((key) => key.slice(id.length + 1)) : []);
  }

  // The pin the route opened (`pinnedView`), while it is still pinned and its app's tab is the route's.
  function standaloneKey(route = currentRoute()){
    const key = clean(route?.[STANDALONE_KEY]).toLowerCase();
    if (!KEY_PATTERN.test(key) || !isPinned(key) || clean(route.tab) !== tabIdOf(appOfKey(key))) return '';
    return key;
  }

  // The subview of this app shown on its own from its pin, else ''.
  function standalone(appId, route){
    const key = standaloneKey(route);
    return key && appOfKey(key) === clean(appId).toLowerCase() ? key.slice(key.lastIndexOf(':') + 1) : '';
  }

  // The left column's pinned subviews by place: { top:[...], after:Map(tab id -> [...]) }, each list in the pins' order,
  // a pin with no place (or whose place is not among `tabIds`) after its own app, in the app's subview order.
  function placedSubviews(tabIds = []){
    prepareDynamicApps();
    const tabs = new Set(tabIds.map((id) => clean(id)));
    const places = pinPlaces();
    const top = [], after = new Map(), followers = new Map();
    const add = (map, key, subview) => { if (!map.has(key)) map.set(key, []); map.get(key).push(subview); };
    pinnedKeys().forEach((key) => {
      const subview = subviewByKey(key);
      if (!subview) return;
      const place = Object.prototype.hasOwnProperty.call(places, key) ? places[key] : null;
      if (place === '') top.push(subview);
      else if (place && tabs.has(place)) add(after, place, subview);
      else if (tabs.has(subview.tabId)) add(followers, subview.tabId, subview);
    });
    followers.forEach((list, tabId) => {
      const order = subviews(list[0].appId).map((subview) => subview.key);
      list.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)).forEach((subview) => add(after, tabId, subview));
    });
    return { top, after };
  }

  // A pin of a `dynamicSubviews` app that its subviews do not hold yet: load the app's bundle (once), which declares
  // them, then draw the pins again.
  function prepareDynamicApps(){
    pinnedKeys().forEach((key) => {
      const appId = appOfKey(key);
      if (preparedApps.has(appId) || manifestFor(appId)?.dynamicSubviews !== true || subviewByKey(key)) return;
      const prepare = root.FirstMateEmbeddableApps?.prepare;
      if (typeof prepare !== 'function') return;
      preparedApps.add(appId);
      Promise.resolve().then(() => prepare(appId)).then(() => emitPinsUpdated(), () => {});
    });
  }

  // Apps redraw their switchers when the pins, their order, or the pin the route opened, change.
  function emitLayout(){
    const signature = JSON.stringify([pinnedKeys(), standaloneKey(), preferences()[ORDER_KEY] || null]);
    if (signature === lastLayoutSignature) return;
    lastLayoutSignature = signature;
    root.dispatchEvent(new CustomEvent('fm:app-subviews:updated', { detail:{ pins:pinnedKeys(), standalone:standaloneKey() } }));
  }

  function announce(message){
    let region = document.getElementById('fmLeftColumnPinsLive');
    if (!region) {
      region = document.createElement('div');
      region.id = 'fmLeftColumnPinsLive';
      region.setAttribute('aria-live', 'polite');
      region.className = 'fm-pin-live';
      document.body.appendChild(region);
    }
    region.textContent = '';
    root.setTimeout(() => { region.textContent = message; }, 30);
  }

  function emitPinsUpdated(){
    lastPinsSignature = JSON.stringify(pinnedKeys());
    root.dispatchEvent(new CustomEvent('fm:left-column-pins:updated', { detail:{ pins:pinnedKeys() } }));
    emitLayout();
  }

  function writeLocalPins(pins){
    writeLocalPreferences({ [PREFERENCE_KEY]: pins });
  }

  function writeLocalPreferences(patch){
    const identity = root.Portal?.currentUser?.identity;
    if (!identity) return;
    identity.preferences = { ...(identity.preferences || {}), ...patch };
  }

  // Saves other personal layout preferences (pin places, subview order) the same way: shown at once, put back when
  // the save fails.
  function savePreferences(patch){
    const keys = Object.keys(patch);
    const before = Object.fromEntries(keys.map((key) => [key, preferences()[key]]));
    writeLocalPreferences(patch);
    emitPinsUpdated();
    const save = saveChain.catch(() => null).then(async () => {
      const api = root.PlatformAPI?.preferences;
      if (!api?.patch) return patch;
      const result = await api.patch(patch);
      const saved = Object.fromEntries(keys.map((key) => [key, result?.preferences?.[key] ?? patch[key]]));
      if (JSON.stringify(saved) !== JSON.stringify(patch)) { writeLocalPreferences(saved); emitPinsUpdated(); }
      return saved;
    });
    saveChain = save.catch((error) => {
      writeLocalPreferences(before);
      emitPinsUpdated();
      throw error;
    });
    return saveChain;
  }

  // This person's order of an app's subviews: its More apps list, its view switch and its pins that follow it.
  function setSubviewOrder(appId, ids){
    const id = clean(appId).toLowerCase();
    const list = [...new Set((ids || []).map((value) => clean(value).toLowerCase()).filter((value) => SUBVIEW_ID_PATTERN.test(value)))];
    const current = preferences()[ORDER_KEY];
    const next = { ...(current && typeof current === 'object' && !Array.isArray(current) ? current : {}) };
    if (list.length) next[id] = list; else delete next[id];
    if (JSON.stringify(next[id] || []) === JSON.stringify(subviewOrder(id))) return Promise.resolve(next);
    return savePreferences({ [ORDER_KEY]:next });
  }

  // Personal and saved to the person's preferences; the change shows at once
  // and is rolled back when the save fails.
  function setPinned(key, pinned){
    const normalized = clean(key).toLowerCase();
    if (!KEY_PATTERN.test(normalized)) return Promise.reject(new Error('Unknown view.'));
    const before = pinnedKeys();
    const next = pinned
      ? normalizePins([...before.filter((pin) => pin !== normalized), normalized])
      : before.filter((pin) => pin !== normalized);
    if (JSON.stringify(next) === JSON.stringify(before)) return Promise.resolve(next);
    const places = pinPlaces();
    const placed = !pinned && Object.prototype.hasOwnProperty.call(places, normalized);
    if (placed) { delete places[normalized]; writeLocalPreferences({ [PLACES_KEY]:places }); }
    writeLocalPins(next);
    // Unpinning the view on screen puts it back in its app, still showing it: the route no longer says it was opened
    // from a pin.
    if (!pinned && clean(currentRoute()[STANDALONE_KEY]).toLowerCase() === normalized) root.Portal?.navigation?.replace?.({ [STANDALONE_KEY]:null }, { source:'left-column-unpin' });
    emitPinsUpdated();
    const save = saveChain.catch(() => null).then(async () => {
      const api = root.PlatformAPI?.preferences;
      if (!api?.patch) return next;
      const result = await api.patch({ [PREFERENCE_KEY]: pinnedKeys(), ...(placed ? { [PLACES_KEY]:pinPlaces() } : {}) });
      const saved = normalizePins(result?.preferences?.[PREFERENCE_KEY] ?? pinnedKeys());
      if (JSON.stringify(saved) !== JSON.stringify(pinnedKeys())) {
        writeLocalPins(saved);
        emitPinsUpdated();
      }
      return saved;
    });
    saveChain = save.catch((error) => {
      const current = pinnedKeys();
      const reverted = pinned ? current.filter((pin) => pin !== normalized) : normalizePins([...current, normalized]);
      writeLocalPins(reverted);
      emitPinsUpdated();
      throw error;
    });
    return saveChain;
  }

  // A pinned subview's link is the active one only when the route was opened from that pin.
  function routeMatches(subview, route = currentRoute()){
    if (clean(route.tab) !== subview.tabId || clean(route[STANDALONE_KEY]).toLowerCase() !== subview.key) return false;
    const entries = Object.entries(subview.route);
    return entries.length > 0 && entries.every(([param, value]) => clean(route[param]) === value);
  }

  function currentRoute(){
    try {
      return root.Portal?.navigation?.read?.() || Object.fromEntries(new URLSearchParams(root.location.search || ''));
    } catch (_) {
      return {};
    }
  }

  function open(subviewOrKey){
    const subview = typeof subviewOrKey === 'string' ? subviewByKey(subviewOrKey) : subviewOrKey;
    if (!subview) return false;
    call('beforeOpen', subview);
    // A pinned subview opens as its own app; one that is not opens in its app.
    const patch = { tab:subview.tabId, ...subview.route, [STANDALONE_KEY]:isPinned(subview.key) ? subview.key : null };
    const options = { source:'left-column-subview', ownedKeys:Object.keys(patch) };
    if (root.Portal?.navigation?.navigate) root.Portal.navigation.navigate(patch, options);
    else root.Portal?.routeState?.push?.(patch, options);
    root.requestAnimationFrame?.(() => syncActive());
    return true;
  }

  // The parent app's link is the active one unless a pinned subview of it
  // matches the route exactly.
  function syncActive(){
    const route = currentRoute();
    const activeTabs = new Map();
    document.querySelectorAll('.fm-link-subview[data-subview-key]').forEach((link) => {
      const subview = subviewByKey(link.dataset.subviewKey);
      const active = !!subview && routeMatches(subview, route);
      link.classList.toggle('active', active);
      link.setAttribute('aria-current', active ? 'page' : 'false');
      const tabId = clean(link.dataset.subviewTab);
      activeTabs.set(tabId, activeTabs.get(tabId) || active);
    });
    activeTabs.forEach((subviewActive, tabId) => {
      if (clean(route.tab) !== tabId) return;
      document.querySelectorAll(`#sidebarMainLinks .fm-link[data-tab="${cssEscape(tabId)}"]`).forEach((link) => link.classList.toggle('active', !subviewActive));
    });
  }

  // Opening the app itself (its left-column link, its More apps tile) while one of its pins is on screen: the app
  // opens as itself, at its own view, in a new history entry; the tab switch that follows changes nothing more.
  function leaveStandalone(tabId){
    const key = standaloneKey();
    if (!key || tabIdOf(appOfKey(key)) !== clean(tabId)) return;
    const subview = subviewByKey(key);
    const patch = { [STANDALONE_KEY]:null };
    Object.keys(subview?.route || {}).forEach((param) => { patch[param] = null; });
    const options = { source:'left-column-parent', ownedKeys:Object.keys(patch) };
    if (root.Portal?.navigation?.navigate) root.Portal.navigation.navigate(patch, options);
    else root.Portal?.routeState?.push?.(patch, options);
  }

  function onParentOpen(event){
    if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target;
    const link = target?.closest?.('#sidebarMainLinks .fm-link[data-tab]:not(.fm-link-subview)');
    if (link) {
      if (!target.closest('button')) leaveStandalone(link.dataset.tab);
      return;
    }
    const openButton = target?.closest?.('.fm-advanced-app-tile [data-advanced-app-open]');
    const appId = openButton?.closest('.fm-advanced-app-tile')?.querySelector('[data-advanced-subviews-toggle]')?.dataset.advancedSubviewsToggle;
    if (appId) leaveStandalone(tabIdOf(appId));
  }

  function cssEscape(value){
    return root.CSS?.escape ? root.CSS.escape(value) : clean(value).replace(/["\\]/g, '\\$&');
  }

  function sidebarLink(subview, options = {}){
    ensureStyles();
    const parentLabel = clean(options.parentLabel);
    const fullLabel = parentLabel ? ((v0, v1) => globalThis.PlatformLanguage?.text("left-column-pins","lcp_subview_full_label",`${v0}: ${v1}`,{v0,v1}) ?? `${v0}: ${v1}`)(parentLabel, subview.label) : subview.label;
    const item = document.createElement('div');
    item.className = `fm-link fm-link-subview${subview.key === arrivingKey ? ' fm-pin-arriving' : ''}`;
    item.dataset.subviewKey = subview.key;
    item.dataset.subviewTab = subview.tabId;
    item.setAttribute('role', 'link');
    item.setAttribute('tabindex', '0');
    item.setAttribute('aria-label', fullLabel);
    item.innerHTML = `
      <div class="ic"><i class="fas ${escapeHtml(subview.icon)}"></i></div>
      <div class="tx">${escapeHtml(subview.label)}</div>`;
    if (options.showUnpin) item.prepend(unpinButton(subview, fullLabel));
    if (subviews(subview.appId).some((other) => other.key !== subview.key)) item.querySelector('.tx').after(viewsCaret(subview, fullLabel));
    item.addEventListener('click', () => open(subview));
    item.addEventListener('keydown', (event) => {
      if (event.target === item && event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && editable(item)) {
        event.preventDefault();
        moveLinkByKey(item, event.key === 'ArrowUp');
        return;
      }
      if (event.target !== item || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      open(subview);
    });
    markEditable(item);
    return item;
  }

  /** The pin that takes a pinned view off the left column. */
  function unpinButton(subview, fullLabel){
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'fm-sidebar-app-pin is-pinned';
    button.dataset.sidebarSubviewPin = subview.key;
    button.setAttribute('aria-label', ((v0) => globalThis.PlatformLanguage?.text("left-column-pins","lcp_unpin_from_left_column",`Unpin ${v0} from the left column`,{v0}) ?? `Unpin ${v0} from the left column`)(fullLabel));
    button.title = globalThis.PlatformLanguage?.text("left-column-pins","lcp_unpin_title","Unpin from the left column") ?? "Unpin from the left column";
    button.innerHTML = '<i class="fas fa-thumbtack" aria-hidden="true"></i>';
    button.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      button.disabled = true;
      try {
        await setPinned(subview.key, false);
        toast(((v0) => globalThis.PlatformLanguage?.text("left-column-pins","lcp_removed_toast",`${v0} removed from the left column.`,{v0}) ?? `${v0} removed from the left column.`)(fullLabel));
      } catch (error) {
        button.disabled = false;
        toast(error?.message || (globalThis.PlatformLanguage?.text("left-column-pins","lcp_save_failed","Could not update the left column.") ?? "Could not update the left column."));
      }
    });
    return button;
  }

  /* ---------- A pinned view's caret: the app's other views (GP-720) ---------- */
  // A pinned view shows its app alone, without the app's views menu; the caret after its name lists the app's other
  // views (its subviews, in the person's order), so another one is a click away from any pin. Choosing one opens it
  // exactly as its own pin or its row in More apps would (open()).
  let viewsMenu = null;

  function viewsCaret(subview, fullLabel){
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'fm-link-subview-views';
    button.dataset.sidebarSubviewViews = subview.key;
    const label = ((v0) => globalThis.PlatformLanguage?.text("left-column-pins","lcp_other_views_of",`Other views from ${v0}`,{v0}) ?? `Other views from ${v0}`)(fullLabel);
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.title = label;
    button.innerHTML = '<i class="fas fa-chevron-down" aria-hidden="true"></i>';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      // The link behind it opens its own view, and a phone's drawer closes on a link's click: neither here.
      event.stopPropagation();
      if (viewsMenu?.button === button) closeViewsMenu();
      else openViewsMenu(button, subview);
    });
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown') return;
      event.preventDefault();
      event.stopPropagation();
      if (viewsMenu?.button !== button) openViewsMenu(button, subview);
      viewsMenu?.element.querySelector('[data-views-menu-open]')?.focus();
    });
    return button;
  }

  function openViewsMenu(button, subview){
    closeViewsMenu();
    ensureStyles();
    const others = subviews(subview.appId).filter((other) => other.key !== subview.key);
    if (!others.length) return;
    const title = globalThis.PlatformLanguage?.text("left-column-pins","lcp_additional_views","Additional views") ?? "Additional views";
    const element = document.createElement('div');
    element.className = 'fm-pin-views-menu';
    element.setAttribute('role', 'menu');
    element.setAttribute('aria-label', title);
    element.innerHTML = `<div class="fm-advanced-app-subviews-card"><div class="fm-pin-views-menu-title" aria-hidden="true">${escapeHtml(title)}</div>${others.map((other) => `
      <button type="button" role="menuitem" class="fm-advanced-subview-open" data-views-menu-open="${escapeHtml(other.key)}"><i class="fas ${escapeHtml(other.icon)}" aria-hidden="true"></i><span>${escapeHtml(other.label)}</span>${isPinned(other.key) ? '<i class="fas fa-thumbtack fm-pin-views-menu-pinned" aria-hidden="true"></i>' : ''}</button>`).join('')}</div>`;
    document.body.appendChild(element);
    const controller = new AbortController();
    viewsMenu = { element, button, controller };
    button.setAttribute('aria-expanded', 'true');
    button.closest('.fm-link-subview')?.classList.add('has-views-menu');
    placeViewsMenu();
    const { signal } = controller;
    element.addEventListener('click', (event) => {
      const row = event.target.closest?.('[data-views-menu-open]');
      if (!row) return;
      event.stopPropagation();
      closeViewsMenu();
      if (root.document.querySelector('.sidebar.mob-open')) root.__mobileSidebar?.close?.();
      open(row.dataset.viewsMenuOpen);
    }, { signal });
    element.addEventListener('keydown', (event) => {
      const rows = [...element.querySelectorAll('[data-views-menu-open]')];
      const index = rows.indexOf(document.activeElement);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        rows[(index + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus();
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        rows[event.key === 'Home' ? 0 : rows.length - 1]?.focus();
      } else if (event.key === 'Tab') closeViewsMenu();
    }, { signal });
    // Escape here closes only the menu (not a phone's drawer behind it).
    root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeViewsMenu({ focus:true });
    }, { signal, capture:true });
    document.addEventListener('pointerdown', (event) => {
      if (!element.contains(event.target) && !button.contains(event.target)) closeViewsMenu();
    }, { signal, capture:true });
    root.addEventListener('resize', () => closeViewsMenu(), { signal });
    document.addEventListener('scroll', (event) => { if (!element.contains(event.target)) closeViewsMenu(); }, { signal, capture:true, passive:true });
    root.addEventListener('fm:route-state:updated', () => closeViewsMenu(), { signal });
    root.addEventListener('fm:left-column-pins:updated', () => { if (!button.isConnected) closeViewsMenu(); }, { signal });
  }

  // Under its link, starting at the link's left edge, or above it when only that fits; as tall as the room it has,
  // scrolling inside itself when the list is longer.
  function placeViewsMenu(){
    if (!viewsMenu) return;
    const { element, button } = viewsMenu;
    const link = button.closest('.fm-link-subview') || button;
    const rect = link.getBoundingClientRect();
    const card = element.firstElementChild;
    const height = card.scrollHeight + 2;
    const width = element.offsetWidth;
    const viewportWidth = root.innerWidth || document.documentElement.clientWidth || 0;
    const viewportHeight = root.innerHeight || document.documentElement.clientHeight || 0;
    const roomBelow = viewportHeight - rect.bottom - 12;
    const roomAbove = rect.top - 12;
    const above = height > roomBelow && roomAbove > roomBelow;
    const room = Math.max(120, Math.floor(above ? roomAbove : roomBelow));
    element.style.setProperty('--fm-subviews-max', `${room}px`);
    element.style.left = `${Math.round(Math.max(8, Math.min(rect.left, viewportWidth - width - 8)))}px`;
    if (above) { element.style.top = ''; element.style.bottom = `${Math.round(viewportHeight - rect.top + 4)}px`; }
    else { element.style.bottom = ''; element.style.top = `${Math.round(rect.bottom + 4)}px`; }
    element.classList.toggle('is-above', above);
  }

  function closeViewsMenu(options = {}){
    const menu = viewsMenu;
    if (!menu) return;
    viewsMenu = null;
    menu.controller.abort();
    menu.element.remove();
    menu.button.setAttribute('aria-expanded', 'false');
    menu.button.closest('.fm-link-subview')?.classList.remove('has-views-menu');
    if (options.focus && menu.button.isConnected) menu.button.focus({ preventScroll:true });
  }

  /* ---------- One app's pinned views, editable while its views menu is open (GP-700) ---------- */
  // An app that lists its views in a menu (the CRM's views menu) calls editApp(appId, true) while the menu is open: its
  // pinned views in the left column then look as they do while More apps is open (a grip on the left, the pin on the
  // right) and can be dragged to another place or unpinned there. Only those views; the column keeps its width.
  let editingApp = '';
  const editable = (link) => !!link?.closest?.('.sidebar-advanced-apps-open') || !!link?.classList?.contains('is-pin-editable');
  function markEditable(link){
    const key = clean(link.dataset.subviewKey).toLowerCase();
    const on = !!editingApp && appOfKey(key) === editingApp;
    if (link.classList.contains('is-pin-editable') !== on) link.classList.toggle('is-pin-editable', on);
    if (!on || link.querySelector('[data-sidebar-subview-pin]')) return;
    const subview = subviewByKey(key);
    if (subview) link.prepend(unpinButton(subview, link.getAttribute('aria-label') || subview.label));
  }
  function editApp(appId, on){
    const id = clean(appId).toLowerCase();
    if (on) editingApp = id;
    else if (editingApp === id) editingApp = '';
    else return;
    document.querySelectorAll('#sidebarMainLinks .fm-link-subview[data-subview-key]').forEach(markEditable);
  }

  /* ---------- Apps overlay: subviews roll out of their app's tile ---------- */

  function overlayTileExtras(entry = {}){
    const appId = clean(entry.appId).toLowerCase();
    const list = entry.tabId ? subviews(appId) : [];
    if (!list.length) return { className:'', html:'' };
    ensureStyles();
    const pins = new Set(pinnedKeys());
    const listId = `fmSubviews_${appId.replace(/[^a-z0-9_-]/g, '_')}`;
    const appLabel = clean(entry.label) || appId;
    const rows = list.map((subview, index) => {
      const pinned = pins.has(subview.key);
      const pinLabel = pinned
        ? ((v0) => globalThis.PlatformLanguage?.text("left-column-pins","lcp_unpin_view",`Unpin ${v0} from the left column`,{v0}) ?? `Unpin ${v0} from the left column`)(subview.label)
        : ((v0) => globalThis.PlatformLanguage?.text("left-column-pins","lcp_pin_view",`Pin ${v0} to the left column`,{v0}) ?? `Pin ${v0} to the left column`)(subview.label);
      return `
        <div class="fm-advanced-subview" style="--i:${index}" data-pin-drag-subview="${escapeHtml(subview.key)}">
          <button type="button" class="fm-advanced-subview-pin${pinned ? ' is-pinned' : ''}" data-advanced-subview-pin="${escapeHtml(subview.key)}" aria-pressed="${pinned}" aria-label="${escapeHtml(pinLabel)}" title="${escapeHtml(pinLabel)}"><i class="fas fa-thumbtack" aria-hidden="true"></i></button>
          <button type="button" class="fm-advanced-subview-open" data-advanced-subview-open="${escapeHtml(subview.key)}"><i class="fas ${escapeHtml(subview.icon)}" aria-hidden="true"></i><span>${escapeHtml(subview.label)}</span></button>
        </div>`;
    }).join('');
    const expanded = expandedAppId === appId;
    const toggleLabel = ((v0) => globalThis.PlatformLanguage?.text("left-column-pins","lcp_show_views",`Views of ${v0}`,{v0}) ?? `Views of ${v0}`)(appLabel);
    return {
      className:` has-subviews${expanded ? ' is-expanded' : ''}`,
      html:`
        <button type="button" class="fm-advanced-app-subviews-toggle" data-advanced-subviews-toggle="${escapeHtml(appId)}" aria-expanded="${expanded}" aria-controls="${listId}" aria-label="${escapeHtml(toggleLabel)}" title="${escapeHtml(toggleLabel)}"><i class="fas fa-chevron-down" aria-hidden="true"></i></button>
        <div class="fm-advanced-app-subviews" id="${listId}" role="group" aria-label="${escapeHtml(toggleLabel)}"><div class="fm-advanced-app-subviews-card">${rows}</div>${SUBVIEW_CUES}</div>`
    };
  }

  // A list taller than the room it has scrolls inside its card (GP-711): an arrow and a fade at an end show there is
  // more that way, one tap on the arrow scrolls a page. Drawn only while the list overflows.
  const SUBVIEW_CUES = ['above', 'below'].map((side) => `<button type="button" class="fm-advanced-app-subviews-more is-${side}" data-advanced-subviews-scroll="${side === 'above' ? -1 : 1}" tabindex="-1" aria-hidden="true"><i class="fas fa-chevron-${side === 'above' ? 'up' : 'down'}"></i></button>`).join('');
  // Never shorter than about three rows: with less room the apps area scrolls the list into sight instead.
  const SUBVIEW_MIN_HEIGHT = 150;

  // The cue classes follow the card's scroll position, written only when they change.
  function updateSubviewCues(list){
    const card = list?.querySelector?.('.fm-advanced-app-subviews-card');
    if (!card) return;
    const max = card.scrollHeight - card.clientHeight;
    const next = { 'has-more-above':max > 1 && card.scrollTop > 1, 'has-more-below':max > 1 && card.scrollTop < max - 1 };
    Object.entries(next).forEach(([name, on]) => { if (list.classList.contains(name) !== on) list.classList.toggle(name, on); });
  }

  // The list opens under its tile, or above it when only that fits, and is
  // slid sideways to stay inside the apps area: under a phone's first or
  // last column a centred list would be cut off at the screen's edge (GP-674).
  // When it fits neither way it opens on the roomier side, as tall as the room
  // there, and scrolls inside itself; the apps area never grows for it (GP-711).
  function placeSubviewList(tile){
    const list = tile?.querySelector?.('.fm-advanced-app-subviews');
    if (!list) return;
    const card = list.querySelector('.fm-advanced-app-subviews-card');
    const area = tile.closest('.fm-advanced-apps-scroll')?.getBoundingClientRect();
    const rect = tile.getBoundingClientRect();
    // scrollHeight is the whole list even while a cap holds the card shorter; +2 for its border.
    const height = card ? card.scrollHeight + 2 : list.scrollHeight || 0;
    const width = list.offsetWidth || 0;
    const viewportWidth = root.innerWidth || document.documentElement.clientWidth || 0;
    const top = Math.max(0, area?.top || 0);
    const bottom = Math.min(root.innerHeight || document.documentElement.clientHeight || 0, area?.bottom ?? Infinity);
    const left = Math.max(0, area?.left || 0) + 8;
    const right = Math.min(viewportWidth, area?.right ?? Infinity) - 8;
    const start = rect.left + rect.width / 2 - width / 2;
    const shift = width && right - left >= width ? Math.min(Math.max(start, left), right - width) - start : 0;
    const roomBelow = bottom - rect.bottom - 18;
    const roomAbove = rect.top - top - 18;
    const above = height > roomBelow && (height <= roomAbove || roomAbove > roomBelow);
    const room = Math.floor(above ? roomAbove : roomBelow);
    const cap = height > room ? `${Math.max(SUBVIEW_MIN_HEIGHT, room)}px` : '';
    if (tile.classList.contains('subviews-above') !== above) tile.classList.toggle('subviews-above', above);
    const shiftValue = `${Math.round(shift)}px`;
    if (list.style.getPropertyValue('--fm-subviews-shift') !== shiftValue) list.style.setProperty('--fm-subviews-shift', shiftValue);
    if (list.style.getPropertyValue('--fm-subviews-max') !== cap) {
      if (cap) list.style.setProperty('--fm-subviews-max', cap); else list.style.removeProperty('--fm-subviews-max');
    }
    updateSubviewCues(list);
  }

  function setTileExpanded(tile, expanded){
    if (!tile) return;
    tile.classList.toggle('is-expanded', expanded);
    tile.querySelector('[data-advanced-subviews-toggle]')?.setAttribute('aria-expanded', String(expanded));
    if (!expanded) return;
    placeSubviewList(tile);
    // A list that runs past the bottom of the apps area (only with less room than its shortest) is scrolled into sight.
    const card = tile.querySelector('.fm-advanced-app-subviews-card');
    const scroller = tile.closest('.fm-advanced-apps-scroll');
    if (!card || !scroller || tile.classList.contains('subviews-above')) return;
    const below = tile.getBoundingClientRect().bottom + 8 + card.offsetHeight + 12 - scroller.getBoundingClientRect().bottom;
    if (below > 0 && scroller.scrollHeight > scroller.clientHeight) scroller.scrollBy({ top:below, behavior:'smooth' });
  }

  function bindOverlay(overlay, options = {}){
    if (!overlay) return;
    if (!boundOverlays.has(overlay)) {
      boundOverlays.add(overlay);
      expandedAppId = '';
      overlay.querySelectorAll('.fm-advanced-app-tile.is-expanded').forEach((tile) => setTileExpanded(tile, false));
    }
    const signal = options.signal;
    overlay.querySelectorAll('.fm-advanced-app-tile.has-subviews').forEach((tile) => {
      tile.addEventListener('pointerenter', () => placeSubviewList(tile), { signal });
      tile.addEventListener('focusin', () => placeSubviewList(tile), { signal });
      if (tile.classList.contains('is-expanded')) placeSubviewList(tile);
    });
    overlay.addEventListener('scroll', (event) => {
      if (event.target?.classList?.contains('fm-advanced-app-subviews-card')) updateSubviewCues(event.target.parentElement);
    }, { signal, capture:true, passive:true });
    overlay.addEventListener('click', async (event) => {
      const more = event.target.closest?.('[data-advanced-subviews-scroll]');
      if (more && overlay.contains(more)) {
        event.stopPropagation();
        const card = more.parentElement?.querySelector('.fm-advanced-app-subviews-card');
        card?.scrollBy({ top:Number(more.dataset.advancedSubviewsScroll) * card.clientHeight * 0.7, behavior:reducedMotion() ? 'auto' : 'smooth' });
        return;
      }
      const toggle = event.target.closest?.('[data-advanced-subviews-toggle]');
      if (toggle && overlay.contains(toggle)) {
        event.stopPropagation();
        const tile = toggle.closest('.fm-advanced-app-tile');
        const expanded = !tile.classList.contains('is-expanded');
        overlay.querySelectorAll('.fm-advanced-app-tile.is-expanded').forEach((other) => { if (other !== tile) setTileExpanded(other, false); });
        setTileExpanded(tile, expanded);
        expandedAppId = expanded ? clean(toggle.dataset.advancedSubviewsToggle) : '';
        return;
      }
      const pin = event.target.closest?.('[data-advanced-subview-pin]');
      if (pin && overlay.contains(pin)) {
        event.stopPropagation();
        const key = pin.dataset.advancedSubviewPin;
        const subview = subviewByKey(key);
        const pinned = !pin.classList.contains('is-pinned');
        pin.disabled = true;
        setPinButton(pin, subview, pinned);
        try {
          await setPinned(key, pinned);
          toast(pinned
            ? ((v0) => globalThis.PlatformLanguage?.text("left-column-pins","lcp_pinned_toast",`${v0} pinned to the left column.`,{v0}) ?? `${v0} pinned to the left column.`)(subview?.label || '')
            : ((v0) => globalThis.PlatformLanguage?.text("left-column-pins","lcp_removed_toast",`${v0} removed from the left column.`,{v0}) ?? `${v0} removed from the left column.`)(subview?.label || ''));
          if (pinned) flashLanded(subview);
        } catch (error) {
          setPinButton(pin, subview, !pinned);
          toast(error?.message || (globalThis.PlatformLanguage?.text("left-column-pins","lcp_save_failed","Could not update the left column.") ?? "Could not update the left column."));
        } finally {
          pin.disabled = false;
        }
        return;
      }
      const openButton = event.target.closest?.('[data-advanced-subview-open]');
      if (openButton && overlay.contains(openButton)) {
        event.stopPropagation();
        call('closeOverlay');
        open(openButton.dataset.advancedSubviewOpen);
        return;
      }
      // A tap anywhere else closes an open list (phones have no hover to leave).
      if (!event.target.closest?.('.fm-advanced-app-subviews')) {
        overlay.querySelectorAll('.fm-advanced-app-tile.is-expanded').forEach((tile) => setTileExpanded(tile, false));
        expandedAppId = '';
      }
    }, { signal });
    overlay.addEventListener('keydown', (event) => {
      if (moveRowByKey(event)) return;
      if (event.key !== 'Escape') return;
      const tile = event.target.closest?.('.fm-advanced-app-tile.is-expanded');
      if (!tile) return;
      event.stopPropagation();
      setTileExpanded(tile, false);
      expandedAppId = '';
      tile.querySelector('[data-advanced-subviews-toggle]')?.focus();
    }, { signal, capture:true });
  }

  function setPinButton(button, subview, pinned){
    if (!button) return;
    const label = subview?.label || '';
    const text = pinned
      ? ((v0) => globalThis.PlatformLanguage?.text("left-column-pins","lcp_unpin_view",`Unpin ${v0} from the left column`,{v0}) ?? `Unpin ${v0} from the left column`)(label)
      : ((v0) => globalThis.PlatformLanguage?.text("left-column-pins","lcp_pin_view",`Pin ${v0} to the left column`,{v0}) ?? `Pin ${v0} to the left column`)(label);
    button.classList.toggle('is-pinned', pinned);
    button.setAttribute('aria-pressed', String(pinned));
    button.setAttribute('aria-label', text);
    button.setAttribute('title', text);
  }

  function landedElement(payload){
    if (!payload) return null;
    if (payload.type === 'subview') return document.querySelector(`#sidebarMainLinks .fm-link-subview[data-subview-key="${cssEscape(payload.key)}"]`);
    return payload.tabId ? document.querySelector(`#sidebarMainLinks .fm-link[data-tab="${cssEscape(payload.tabId)}"]`) : null;
  }

  function flashLanded(subview){
    root.requestAnimationFrame?.(() => pulse(landedElement(subview ? { type:'subview', key:subview.key } : null)));
  }

  /* ---------- Drag a tab button onto the left column to pin it ---------- */

  let drag = null;

  function sidebarElement(){
    return document.querySelector('.sidebar');
  }

  function sidebarDroppable(){
    const sidebar = sidebarElement();
    if (!sidebar) return false;
    const rect = sidebar.getBoundingClientRect();
    const style = root.getComputedStyle?.(sidebar);
    return rect.width > 24 && rect.right > 24 && rect.left < (root.innerWidth || 0) && style?.visibility !== 'hidden' && style?.display !== 'none';
  }

  function dragPayload(source){
    if (source.dataset.pinDragApp) {
      const appId = clean(source.dataset.pinDragApp).toLowerCase();
      const app = call('describeApp', appId);
      if (!app) return null;
      return { type:'app', appId, tabId:clean(app.tabId), label:clean(app.label) || appId, icon:iconClass(app.icon), pinned:app.pinned === true };
    }
    const key = clean(source.dataset.pinDragSubview || source.dataset.appSubview).toLowerCase();
    const subview = key ? subviewByKey(key) : null;
    if (!subview) return null;
    return { type:'subview', key:subview.key, appId:subview.appId, tabId:subview.tabId, label:subview.label, icon:subview.icon, pinned:isPinned(subview.key), subview };
  }

  function onPointerDown(event){
    if (drag || event.button !== 0 || event.pointerType === 'touch' || event.isPrimary === false) return;
    const source = event.target.closest?.('[data-pin-drag-app],[data-pin-drag-subview],[data-app-subview]');
    if (!source || event.target.closest('[data-advanced-app-pin],[data-advanced-subview-pin],[data-advanced-subviews-toggle],[data-sidebar-app-pin],[data-sidebar-subview-pin]')) return;
    if (source.closest('#sidebarMainLinks') || call('dragEnabled') !== true) return;
    // A row of an app's views in More apps also moves up and down its list, and a button of a view switch that follows
    // the person's order sideways along its switch (GP-589), while the pointer stays on it.
    const card = reorderListOf(source);
    const canPin = sidebarDroppable();
    if (!card && !canPin) return;
    drag = { source, row:card ? source : null, card, canPin, pointerId:event.pointerId, startX:event.clientX, startY:event.clientY, started:false, payload:null };
    root.addEventListener('pointermove', onPointerMove, true);
    root.addEventListener('pointerup', onPointerUp, true);
    root.addEventListener('pointercancel', cancelDrag, true);
  }

  function startDrag(event){
    const payload = dragPayload(drag.source);
    if (!payload) { stopListening(); drag = null; return false; }
    ensureStyles();
    drag.payload = payload;
    drag.started = true;
    drag.origin = drag.source.getBoundingClientRect();
    root.getSelection?.()?.removeAllRanges?.();
    const ghost = document.createElement('div');
    ghost.className = 'fm-pin-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.innerHTML = `<i class="fas ${escapeHtml(payload.icon)}"></i><span>${escapeHtml(payload.label)}</span>`;
    document.body.appendChild(ghost);
    drag.ghost = ghost;
    drag.offsetX = 18;
    drag.offsetY = 18;
    moveGhost(event.clientX, event.clientY);
    document.body.classList.add('fm-pin-dragging');
    sidebarElement()?.classList.add('fm-pin-drop-ready');
    root.addEventListener('keydown', onDragKey, true);
    announce(((v0) => globalThis.PlatformLanguage?.text("left-column-pins","lcp_drag_started",`Dragging ${v0}. Drop it on the left column to pin it.`,{v0}) ?? `Dragging ${v0}. Drop it on the left column to pin it.`)(payload.label));
    return true;
  }

  function moveGhost(x, y){
    if (!drag?.ghost) return;
    drag.ghost.style.transform = `translate3d(${Math.round(x - drag.offsetX)}px, ${Math.round(y - drag.offsetY)}px, 0)`;
  }

  function overSidebar(x, y){
    const sidebar = sidebarElement();
    if (!sidebar) return false;
    const rect = sidebar.getBoundingClientRect();
    return x >= rect.left && x <= rect.right + 16 && y >= rect.top && y <= rect.bottom;
  }

  function landingAnchor(payload){
    const links = document.getElementById('sidebarMainLinks');
    if (!links) return { parent:null, before:null };
    if (payload.type === 'subview') {
      const parentLink = links.querySelector(`.fm-link[data-tab="${cssEscape(payload.tabId)}"]:not(.fm-link-subview)`);
      const siblings = [...links.querySelectorAll(`.fm-link-subview[data-subview-tab="${cssEscape(payload.tabId)}"]`)];
      const last = siblings.at(-1) || parentLink;
      if (last) return { parent:links, before:last.nextElementSibling };
    }
    const before = call('landingBefore', payload);
    return { parent:links, before:before instanceof Element && before.parentElement === links ? before : null };
  }

  function showSlot(){
    if (!drag || drag.slot || drag.existing) return;
    const existing = drag.payload.pinned ? landedElement(drag.payload) : null;
    if (existing) {
      drag.existing = existing;
      existing.classList.add('fm-pin-drop-target');
      return;
    }
    const { parent, before } = landingAnchor(drag.payload);
    if (!parent) return;
    const slot = document.createElement('div');
    slot.className = 'fm-pin-drop-slot';
    slot.setAttribute('aria-hidden', 'true');
    slot.innerHTML = `<span class="ic"><i class="fas ${escapeHtml(drag.payload.icon)}"></i></span><span class="tx">${escapeHtml(drag.payload.label)}</span>`;
    parent.insertBefore(slot, before);
    drag.slot = slot;
    root.requestAnimationFrame?.(() => slot.classList.add('is-open'));
    slot.scrollIntoView?.({ block:'nearest', behavior:reducedMotion() ? 'auto' : 'smooth' });
  }

  function hideSlot(){
    if (!drag) return;
    drag.existing?.classList.remove('fm-pin-drop-target');
    drag.existing = null;
    const slot = drag.slot;
    drag.slot = null;
    if (!slot) return;
    slot.classList.remove('is-open');
    root.setTimeout(() => slot.remove(), reducedMotion() ? 0 : 200);
  }

  function onPointerMove(event){
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.started && !drag.reordering) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) return;
      if (drag.card && onCard(event)) startReorder();
      else if (!drag.canPin) { stopListening(); drag = null; return; }
      else if (!startDrag(event)) return;
    }
    if (drag.reordering) {
      event.preventDefault();
      if (onCard(event) || !drag.canPin) { moveRow(event); return; }
      // Off the list: the row goes back and the drag pins it instead.
      endReorder(true);
      if (!startDrag(event)) return;
    }
    event.preventDefault();
    moveGhost(event.clientX, event.clientY);
    const over = overSidebar(event.clientX, event.clientY);
    if (over !== drag.over) {
      drag.over = over;
      sidebarElement()?.classList.toggle('fm-pin-drop-over', over);
      drag.ghost.classList.toggle('is-over', over);
      if (over) showSlot(); else hideSlot();
    }
  }

  function stopListening(){
    root.removeEventListener('pointermove', onPointerMove, true);
    root.removeEventListener('pointerup', onPointerUp, true);
    root.removeEventListener('pointercancel', cancelDrag, true);
    root.removeEventListener('keydown', onDragKey, true);
  }

  function suppressNextClick(){
    const block = (event) => { event.preventDefault(); event.stopPropagation(); };
    root.addEventListener('click', block, { capture:true, once:true });
    root.setTimeout(() => root.removeEventListener('click', block, { capture:true }), 400);
  }

  function endDragChrome(){
    document.body.classList.remove('fm-pin-dragging');
    const sidebar = sidebarElement();
    sidebar?.classList.remove('fm-pin-drop-ready', 'fm-pin-drop-over');
  }

  // Moves the ghost onto a rectangle. It is removed afterwards unless `keep`.
  function flyGhost(ghost, rect, options = {}){
    if (!ghost) return Promise.resolve();
    const finish = () => { if (!options.keep) ghost.remove(); };
    if (!rect || reducedMotion()) { finish(); return Promise.resolve(); }
    const x = Math.round(rect.left);
    const y = Math.round(rect.top + Math.max(0, (rect.height - ghost.offsetHeight) / 2));
    const now = ghost.getBoundingClientRect();
    if (!options.fade && Math.abs(now.left - x) < 2 && Math.abs(now.top - y) < 2) { finish(); return Promise.resolve(); }
    return new Promise((resolve) => {
      ghost.classList.add('is-flying');
      if (options.fade) ghost.classList.add('is-fading');
      ghost.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      root.setTimeout(() => { finish(); resolve(); }, 290);
    });
  }

  const nextFrame = () => new Promise((resolve) => (root.requestAnimationFrame ? root.requestAnimationFrame(() => resolve()) : root.setTimeout(resolve, 16)));

  function pulse(target){
    if (!target) return;
    target.classList.remove('fm-pin-landed');
    void target.offsetWidth;
    target.classList.add('fm-pin-landed');
    root.setTimeout(() => target.classList.remove('fm-pin-landed'), 900);
  }

  function cancelDrag(){
    if (!drag) return;
    const current = drag;
    stopListening();
    if (current.reordering) {
      suppressNextClick();
      endReorder(true);
    } else if (current.started) {
      suppressNextClick();
      hideSlot();
      endDragChrome();
      flyGhost(current.ghost, current.origin, { fade:true });
    }
    drag = null;
  }

  function onDragKey(event){
    if (event.key !== 'Escape' || !drag) return;
    event.preventDefault();
    event.stopPropagation();
    cancelDrag();
  }

  async function onPointerUp(event){
    if (!drag || event.pointerId !== drag.pointerId) return;
    const current = drag;
    stopListening();
    if (current.reordering) {
      suppressNextClick();
      const ids = endReorder(false);
      drag = null;
      // Saved once the row has glided into its place: a switch drawn by a slot is drawn again in the new order.
      const settled = () => saveRowOrder(current.card, ids);
      if (current.row.__fmSlide) current.row.__fmSlide.finished.then(settled, settled); else settled();
      return;
    }
    if (!current.started) { drag = null; return; }
    suppressNextClick();
    if (!current.over) { cancelDrag(); return; }
    const { payload, ghost } = current;
    const slot = current.slot;
    const landingRect = slot?.getBoundingClientRect?.() || current.existing?.getBoundingClientRect?.() || null;
    // The ghost parks on the landing slot while the pin saves, then settles
    // onto the real link once the left column has rendered it.
    const parked = flyGhost(ghost, landingRect, { keep:true });
    drag = null;
    endDragChrome();
    current.existing?.classList.remove('fm-pin-drop-target');
    try {
      if (!payload.pinned) {
        if (payload.type === 'subview') {
          arrivingKey = payload.key;
          slot?.remove();
          await setPinned(payload.key, true);
        } else {
          await call('pinApp', payload.appId);
        }
      }
      await parked;
      await nextFrame();
      slot?.remove();
      const target = landedElement(payload);
      if (target) await flyGhost(ghost, target.getBoundingClientRect(), { keep:true });
      ghost.remove();
      arrivingKey = '';
      target?.classList.remove('fm-pin-arriving');
      pulse(target);
      const message = payload.pinned
        ? ((v0) => globalThis.PlatformLanguage?.text("left-column-pins","lcp_already_pinned",`${v0} is already in the left column.`,{v0}) ?? `${v0} is already in the left column.`)(payload.label)
        : ((v0) => globalThis.PlatformLanguage?.text("left-column-pins","lcp_pinned_toast",`${v0} pinned to the left column.`,{v0}) ?? `${v0} pinned to the left column.`)(payload.label);
      announce(message);
      if (!payload.pinned) toast(message);
    } catch (error) {
      arrivingKey = '';
      slot?.remove();
      await parked;
      flyGhost(ghost, current.origin, { fade:true });
      toast(error?.message || (globalThis.PlatformLanguage?.text("left-column-pins","lcp_save_failed","Could not update the left column.") ?? "Could not update the left column."));
    }
  }

  /* ---------- Reorder an app's views in its More apps list, or in its view switch ---------- */

  // A view switch marked `data-app-subview-order` (My Projects' Stages / List / Tiles / Map) is drawn in the person's
  // order of its app's views, so its buttons reorder in place, sideways; More apps' lists go up and down.
  const SWITCH_SELECTOR = '[data-app-subview-order]';
  const isSwitch = (card) => !!card?.matches?.(SWITCH_SELECTOR);
  const rowKey = (row) => row.dataset.pinDragSubview || row.dataset.appSubview;

  function reorderListOf(source){
    if (source.matches('.fm-advanced-subview')) return source.closest('.fm-advanced-app-subviews-card');
    const group = source.matches('[data-app-subview]') ? source.parentElement : null;
    return isSwitch(group) ? group : null;
  }

  function onCard(event){
    const rect = drag?.card?.getBoundingClientRect?.();
    return !!rect && event.clientX >= rect.left - 16 && event.clientX <= rect.right + 16 && event.clientY >= rect.top - 24 && event.clientY <= rect.bottom + 24;
  }

  const rowsOf = (card) => [...(card?.querySelectorAll(isSwitch(card) ? ':scope > [data-app-subview]' : '.fm-advanced-subview[data-pin-drag-subview]') || [])];
  const rowKeys = (card) => rowsOf(card).map(rowKey);
  const SLIDE = { duration:220, easing:'cubic-bezier(.2,.9,.2,1)' };

  // Rows that change places slide there (GP-511), so a move is seen even out of the corner of an eye: each row's
  // place is read, `change` moves them, and each is drawn from where it was to where it is now with a transform
  // only (FLIP; docs/architecture/frontend-performance.md). `skip` is a row that draws itself (the dragged one).
  function slideRows(card, change, skip = null){
    const rows = rowsOf(card).filter((node) => node !== skip);
    if (reducedMotion() || !rows.length || typeof rows[0].animate !== 'function') { change(); return; }
    const side = isSwitch(card) ? 'left' : 'top';
    const first = rows.map((node) => node.getBoundingClientRect()[side]);
    rows.forEach((node) => node.__fmSlide?.cancel());
    change();
    const last = rows.map((node) => node.getBoundingClientRect()[side]);
    rows.forEach((node, index) => {
      const dy = Math.round(first[index] - last[index]);
      if (Math.abs(dy) < 1) return;
      node.__fmSlide = node.animate([{ transform:`${side === 'left' ? 'translateX' : 'translateY'}(${dy}px)` }, { transform:'none' }], SLIDE);
      node.__fmSlide.onfinish = node.__fmSlide.oncancel = function(){ if (node.__fmSlide === this) node.__fmSlide = null; };
    });
  }

  // The dragged row stays under the pointer, within its list (along it: down a list, across a switch).
  function followPointer(event){
    const { row, card } = drag;
    const across = isSwitch(card);
    const [start, end, point, grab] = across ? ['left', 'right', event.clientX, drag.grabX] : ['top', 'bottom', event.clientY, drag.grabY];
    row.style.transform = 'none';
    const rect = row.getBoundingClientRect();
    const bounds = card.getBoundingClientRect();
    const offset = Math.min(Math.max(point - grab - rect[start], bounds[start] + (across ? 0 : 4) - rect[start]), bounds[end] - (across ? 0 : 4) - rect[end]);
    row.style.transform = `${across ? 'translateX' : 'translateY'}(${Math.round(offset)}px)`;
  }

  function startReorder(){
    ensureStyles();
    drag.reordering = true;
    drag.before = rowsOf(drag.card);
    const rect = drag.row.getBoundingClientRect();
    drag.grabX = drag.startX - rect.left;
    drag.grabY = drag.startY - rect.top;
    root.getSelection?.()?.removeAllRanges?.();
    drag.row.classList.add('is-reordering');
    drag.card.classList.add('is-reordering');
    document.body.classList.add('fm-pin-dragging');
    root.addEventListener('keydown', onDragKey, true);
    const label = drag.row.querySelector('.fm-advanced-subview-open span')?.textContent || subviewByKey(clean(rowKey(drag.row)).toLowerCase())?.label || drag.row.getAttribute('aria-label') || '';
    announce(((v0) => globalThis.PlatformLanguage?.text("left-column-pins","lcp_reorder_started",`Moving ${v0}. Drop it where it should be, or drag it to the left column to pin it.`,{v0}) ?? `Moving ${v0}. Drop it where it should be, or drag it to the left column to pin it.`)(label));
  }

  // Held near the top or bottom of a list that scrolls (GP-711), the list scrolls under the dragged row, faster the
  // nearer the edge, until the pointer moves away, the list ends or the drag does.
  function autoScrollCard(event){
    const { card } = drag;
    if (isSwitch(card) || card.scrollHeight <= card.clientHeight + 1) return;
    const rect = card.getBoundingClientRect();
    const edge = 36;
    const into = event.clientY < rect.top + edge ? event.clientY - rect.top - edge : event.clientY > rect.bottom - edge ? event.clientY - rect.bottom + edge : 0;
    drag.scrollSpeed = Math.round(Math.max(-edge, Math.min(edge, into)) / 3);
    drag.lastEvent = event;
    if (!drag.scrollSpeed || drag.scrollFrame) return;
    const current = drag;
    const step = () => {
      current.scrollFrame = 0;
      if (drag !== current || !current.reordering || !current.scrollSpeed) return;
      const before = current.card.scrollTop;
      current.card.scrollTop = before + current.scrollSpeed;
      if (current.card.scrollTop === before) return;
      moveRow(current.lastEvent, true);
      current.scrollFrame = root.requestAnimationFrame(step);
    };
    current.scrollFrame = root.requestAnimationFrame(step);
  }

  function moveRow(event, scrolling = false){
    if (!scrolling) autoScrollCard(event);
    const { row, card } = drag;
    const across = isSwitch(card);
    // A switch's hidden buttons (a view that is off or pinned out) keep their place among the others.
    const others = rowsOf(card).filter((node) => node !== row && !node.hidden);
    const before = others.find((node) => {
      const rect = node.getBoundingClientRect();
      return across ? event.clientX < rect.left + rect.width / 2 : event.clientY < rect.top + rect.height / 2;
    });
    if (before) { if (row.nextElementSibling !== before) slideRows(card, () => card.insertBefore(row, before), row); }
    else if (others.length && others.at(-1).nextElementSibling !== row) slideRows(card, () => others.at(-1).after(row), row);
    followPointer(event);
  }

  // Ends a reorder; `cancel` puts the rows back. Returns the subview ids in their order now.
  function endReorder(cancel){
    if (!drag?.reordering) return [];
    const { row, card, before } = drag;
    drag.reordering = false;
    if (drag.scrollFrame) root.cancelAnimationFrame(drag.scrollFrame);
    drag.scrollFrame = 0;
    // The dropped row glides into its place (or every row back to where it was), while transitions are still off.
    slideRows(card, () => {
      row.style.removeProperty('transform');
      if (cancel) before.forEach((node) => card.appendChild(node));
    });
    const settled = () => { if (!(drag?.reordering && drag.row === row)) row.classList.remove('is-reordering'); };
    if (row.__fmSlide) row.__fmSlide.finished.then(settled, settled); else settled();
    card.classList.remove('is-reordering');
    document.body.classList.remove('fm-pin-dragging');
    root.removeEventListener('keydown', onDragKey, true);
    return rowKeys(card);
  }

  function saveRowOrder(card, keys){
    const appId = keys.length ? appOfKey(keys[0]) : '';
    if (!appId) return;
    const ids = keys.map((key) => key.slice(appId.length + 1));
    const current = subviews(appId).map((subview) => subview.id);
    if (JSON.stringify(ids) === JSON.stringify(current)) return;
    setSubviewOrder(appId, ids).then(() => {
      announce(globalThis.PlatformLanguage?.text("left-column-pins","lcp_reordered","Views reordered.") ?? "Views reordered.");
    }).catch((error) => {
      // The list goes back to the saved order.
      const order = subviews(appId).map((subview) => subview.key);
      slideRows(card, () => rowsOf(card).sort((a, b) => order.indexOf(rowKey(a)) - order.indexOf(rowKey(b))).forEach((node) => card.appendChild(node)));
      toast(error?.message || (globalThis.PlatformLanguage?.text("left-column-pins","lcp_save_failed","Could not update the left column.") ?? "Could not update the left column."));
    });
  }

  // Alt+Up and Alt+Down move the focused row, for the keyboard.
  function moveRowByKey(event){
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return false;
    const row = event.target.closest?.('.fm-advanced-subview[data-pin-drag-subview]');
    const card = row?.closest('.fm-advanced-app-subviews-card');
    if (!row || !card) return false;
    event.preventDefault();
    event.stopPropagation();
    const sibling = event.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
    if (!sibling) return true;
    const focused = document.activeElement;
    slideRows(card, () => { if (event.key === 'ArrowUp') sibling.before(row); else sibling.after(row); });
    focused?.focus?.({ preventScroll:true });
    // In a list that scrolls, the moved row stays in sight.
    if (card.scrollHeight > card.clientHeight + 1) row.scrollIntoView?.({ block:'nearest' });
    saveRowOrder(card, rowKeys(card));
    return true;
  }

  /* ---------- Move pinned views up and down the left column ---------- */

  // While More apps is open (as apps move there, GP-52), mouse and pen only. A pinned view keeps the place it is
  // dropped in: after the app link above it (`left_column_pin_places`), in the pins' order.
  let columnDrag = null;

  function onColumnPointerDown(event){
    if (drag || columnDrag || event.button !== 0 || event.pointerType === 'touch' || event.isPrimary === false) return;
    const link = event.target.closest?.('#sidebarMainLinks .fm-link-subview[data-subview-key]');
    if (!link || !editable(link) || event.target.closest('button')) return;
    columnDrag = { link, pointerId:event.pointerId, startY:event.clientY, grabY:event.clientY - link.getBoundingClientRect().top, started:false };
    root.addEventListener('pointermove', moveColumnDrag, true);
    root.addEventListener('pointerup', finishColumnDrag, true);
    root.addEventListener('pointercancel', cancelColumnDrag, true);
    root.addEventListener('keydown', escapeColumnDrag, true);
  }

  const columnLinks = () => [...(document.getElementById('sidebarMainLinks')?.children || [])].filter((node) => node.classList.contains('fm-link'));

  function moveColumnDrag(event){
    const current = columnDrag;
    if (!current || event.pointerId !== current.pointerId) return;
    if (!current.started) {
      if (Math.abs(event.clientY - current.startY) < 5) return;
      current.started = true;
      current.link.classList.add('is-reordering');
      root.getSelection?.()?.removeAllRanges?.();
    }
    event.preventDefault();
    const others = columnLinks().filter((node) => node !== current.link);
    const before = others.find((node) => {
      const rect = node.getBoundingClientRect();
      return event.clientY < rect.top + rect.height / 2;
    });
    if (before) { if (current.link.nextElementSibling !== before) before.before(current.link); }
    else if (others.length && others.at(-1).nextElementSibling !== current.link) others.at(-1).after(current.link);
    current.link.style.transform = 'none';
    const rect = current.link.getBoundingClientRect();
    current.link.style.transform = `translateY(${Math.round(event.clientY - current.grabY - rect.top)}px)`;
  }

  function endColumnDrag(cancel){
    const current = columnDrag;
    columnDrag = null;
    if (!current) return;
    root.removeEventListener('pointermove', moveColumnDrag, true);
    root.removeEventListener('pointerup', finishColumnDrag, true);
    root.removeEventListener('pointercancel', cancelColumnDrag, true);
    root.removeEventListener('keydown', escapeColumnDrag, true);
    if (!current.started) return;
    current.link.classList.remove('is-reordering');
    current.link.style.removeProperty('transform');
    suppressNextClick();
    if (cancel) { emitPinsUpdated(); return; }
    saveColumnPlaces();
  }

  // The left column as it stands: each pinned view's place is the app link above it. The shell calls it too, when an
  // app is dragged past pinned views (GP-719).
  function saveColumnPlaces(){
    const places = pinPlaces();
    const order = [];
    let anchor = '';
    columnLinks().forEach((node) => {
      if (node.classList.contains('fm-link-subview')) {
        const key = clean(node.dataset.subviewKey).toLowerCase();
        if (!KEY_PATTERN.test(key)) return;
        places[key] = anchor;
        order.push(key);
      } else if (node.dataset.tab) anchor = clean(node.dataset.tab).toLowerCase();
    });
    const pins = normalizePins([...order, ...pinnedKeys().filter((key) => !order.includes(key))]);
    if (JSON.stringify(pins) === JSON.stringify(pinnedKeys()) && JSON.stringify(places) === JSON.stringify(pinPlaces())) return;
    savePreferences({ [PREFERENCE_KEY]:pins, [PLACES_KEY]:places }).catch((error) => {
      toast(error?.message || (globalThis.PlatformLanguage?.text("left-column-pins","lcp_save_failed","Could not update the left column.") ?? "Could not update the left column."));
    });
  }

  function finishColumnDrag(event){
    if (columnDrag && event.pointerId === columnDrag.pointerId) endColumnDrag(false);
  }
  function cancelColumnDrag(){ endColumnDrag(true); }
  function escapeColumnDrag(event){
    if (event.key !== 'Escape' || !columnDrag?.started) return;
    event.preventDefault();
    event.stopPropagation();
    endColumnDrag(true);
  }

  // Alt+Up and Alt+Down on a pinned view's link move it, for the keyboard.
  function moveLinkByKey(link, up){
    const sibling = up ? link.previousElementSibling : link.nextElementSibling;
    if (!sibling?.classList.contains('fm-link')) return;
    if (up) sibling.before(link); else sibling.after(link);
    link.focus({ preventScroll:true });
    saveColumnPlaces();
  }

  /* ---------- Styles ---------- */

  function ensureStyles(){
    if (document.getElementById('fmLeftColumnPinsStyles')) return;
    const style = document.createElement('style');
    style.id = 'fmLeftColumnPinsStyles';
    style.textContent = `
      .fm-pin-live{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
      @keyframes fmPinLanded{0%{background:rgba(var(--primary-rgb,217,48,37),.16);transform:scale(.96)}60%{background:rgba(var(--primary-rgb,217,48,37),.1);transform:scale(1.02)}100%{background:transparent;transform:scale(1)}}
      .fm-link.fm-pin-landed{animation:fmPinLanded .8s cubic-bezier(.2,.9,.25,1) both}
      .fm-link.fm-pin-arriving{opacity:0}
      .fm-link.fm-pin-drop-target{background:rgba(var(--primary-rgb,217,48,37),.1);box-shadow:inset 0 0 0 1.5px rgba(var(--primary-rgb,217,48,37),.45)}
      /* The thin column widens while the apps overlay is open so each pin sits beside its icon: the grip, the icon, then
         the pin on the right, as in the wide column (GP-700). */
      @media(min-width:821px){
        .sidebar.sidebar-compact.sidebar-manual.sidebar-advanced-apps-open:not(.sidebar-hover-expanded):not(.sidebar-compact-edge-held):not(.sidebar-compact-expanded){width:calc(var(--sidebar-compact,48px) + var(--fm-pin-rail,30px))}
        .sidebar.sidebar-compact.sidebar-manual.sidebar-advanced-apps-open:not(.sidebar-hover-expanded):not(.sidebar-compact-edge-held):not(.sidebar-compact-expanded) #sidebarMainLinks .fm-link{padding-left:14px;padding-right:0}
        .sidebar.sidebar-compact.sidebar-manual.sidebar-advanced-apps-open:not(.sidebar-hover-expanded):not(.sidebar-compact-edge-held):not(.sidebar-compact-expanded) #sidebarMainLinks .fm-sidebar-app-pin{left:auto;right:0}
        .sidebar.sidebar-compact.sidebar-manual.sidebar-advanced-apps-open:not(.sidebar-hover-expanded):not(.sidebar-compact-edge-held):not(.sidebar-compact-expanded) #sidebarMainLinks .fm-link .ic{transform:none}
      }
      /* Drop target and landing slot */
      #sidebarMainLinks{transition:box-shadow .18s ease,background-color .18s ease}
      .sidebar.fm-pin-drop-ready #sidebarMainLinks{border-radius:12px;box-shadow:inset 0 0 0 1.5px rgba(var(--primary-rgb,217,48,37),.22);background-color:rgba(var(--primary-rgb,217,48,37),.025)}
      .sidebar.fm-pin-drop-over #sidebarMainLinks{box-shadow:inset 0 0 0 2px rgba(var(--primary-rgb,217,48,37),.55);background-color:rgba(var(--primary-rgb,217,48,37),.06)}
      .fm-pin-drop-slot{display:flex;align-items:center;gap:10px;box-sizing:border-box;height:0;min-height:0;margin:-5px 0;padding:0 2px 0 8px;overflow:hidden;border-radius:10px;border:1.5px dashed transparent;color:var(--primary-readable,var(--primary,#d93025));font-size:13px;font-weight:950;white-space:nowrap;opacity:0;transition:height .2s cubic-bezier(.2,.9,.25,1),margin .2s cubic-bezier(.2,.9,.25,1),opacity .16s ease,border-color .16s ease}
      .fm-pin-drop-slot.is-open{height:32px;margin:0;opacity:1;border-color:rgba(var(--primary-rgb,217,48,37),.5);background:rgba(var(--primary-rgb,217,48,37),.07)}
      .fm-pin-drop-slot .ic{width:18px;flex:0 0 18px;text-align:center;font-size:14px}
      .fm-pin-drop-slot .tx{overflow:hidden;text-overflow:ellipsis;opacity:.8}
      body.fm-pin-dragging,body.fm-pin-dragging *{cursor:grabbing!important;user-select:none!important}
      .fm-pin-ghost{position:fixed;z-index:2147483300;left:0;top:0;display:inline-flex;align-items:center;gap:8px;max-width:220px;padding:8px 12px;border-radius:10px;background:#fff;color:#344054;font-size:12px;font-weight:900;white-space:nowrap;pointer-events:none;box-shadow:0 14px 32px rgba(15,23,42,.28),0 0 0 1px rgba(16,24,40,.08);transition:box-shadow .16s ease,color .16s ease;will-change:transform}
      .fm-pin-ghost i{color:var(--primary-readable,var(--primary,#d93025));font-size:14px}
      .fm-pin-ghost span{overflow:hidden;text-overflow:ellipsis}
      .fm-pin-ghost.is-over{box-shadow:0 18px 40px rgba(15,23,42,.32),0 0 0 2px rgba(var(--primary-rgb,217,48,37),.55)}
      .fm-pin-ghost.is-flying{transition:transform .28s cubic-bezier(.2,.9,.25,1),opacity .28s ease,box-shadow .2s ease}
      .fm-pin-ghost.is-fading{opacity:0}
      /* Apps overlay: an app's subviews roll out of its tile */
      .fm-advanced-app-tile.has-subviews{overflow:visible}
      .fm-advanced-app-tile.has-subviews:hover,.fm-advanced-app-tile.has-subviews:focus-within,.fm-advanced-app-tile.has-subviews.is-expanded{z-index:6}
      /* The chevron sits beside the app's name, never over it or in a corner (GP-130, GP-473); the name makes room for it */
      .fm-advanced-app-tile.has-subviews{--fm-advanced-chevron:max(12px,calc(var(--fm-advanced-label-size,10px) * 1.3));flex-flow:row wrap;justify-content:center;align-content:center;column-gap:0}
      .fm-advanced-app-tile.has-subviews>.fm-advanced-app-icon-wrap{margin-inline:calc((100% - var(--fm-advanced-icon-size,65px)) / 2)}
      .fm-advanced-apps-overlay .fm-advanced-app-tile.has-subviews>.fm-advanced-app-open{max-width:calc(100% - var(--fm-advanced-chevron) - 1px);padding-inline:1px}
      .fm-advanced-app-subviews-toggle{position:relative;z-index:4;display:grid;place-items:center;flex:0 0 var(--fm-advanced-chevron,14px);width:var(--fm-advanced-chevron,14px);height:calc(var(--fm-advanced-label-size,10px) * 1.15 + 8px);margin:-4px 0;padding:0;border:0;border-radius:6px;background:transparent;color:#98a2b3;font-size:max(9px,calc(var(--fm-advanced-label-size,10px) * .9));cursor:pointer;transition:transform .22s cubic-bezier(.2,.9,.2,1),background .16s ease,color .16s ease}
      .fm-advanced-app-subviews-toggle:hover,.fm-advanced-app-subviews-toggle:focus-visible{background:#f2f4f7;color:#344054;outline:none}
      /* Phones: the name and chevron sit at the foot of a taller tile */
      /* Phones (GP-674): name and chevron centred together; the chevron is a round button with a finger-sized target that opens the list on a tap */
      .fm-advanced-apps-overlay.is-compact .fm-advanced-app-tile.has-subviews{--fm-advanced-chevron:22px;justify-content:center;align-content:flex-end}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-app-subviews-toggle{align-self:flex-start;flex-basis:20px;width:20px;height:20px;margin:-3px 0 0 2px;border-radius:50%;background:#e4e7ec;color:#475467;font-size:10px;transition:transform .22s cubic-bezier(.2,.9,.2,1),background .16s ease,color .16s ease}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-app-subviews-toggle:after{position:absolute;inset:-14px -10px -16px -16px;border-radius:12px;content:""}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-app-tile.is-expanded .fm-advanced-app-subviews-toggle{background:#344054;color:#fff}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-app-subviews{width:min(280px,calc(100vw - 40px))}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-app-subviews-card{gap:2px;padding:6px;border-radius:16px;box-shadow:0 22px 48px rgba(0,0,0,.38),0 0 0 1px rgba(16,24,40,.06)}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-subview{grid-template-columns:40px minmax(0,1fr);border-radius:11px}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-subview+.fm-advanced-subview{box-shadow:0 -1px 0 #f2f4f7}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-subview-pin{width:34px;height:34px;margin-left:3px;border-radius:9px;font-size:12px}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-subview-pin:not(.is-pinned){box-shadow:inset 0 0 0 1.5px #d0d5dd}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-subview-open{min-height:46px;gap:12px;padding:10px 10px 10px 6px;font-size:15px;font-weight:800}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-subview-open i{width:20px;flex-basis:20px;font-size:15px}
      /* A closed list waits inside its tile, so it adds no blank space to scroll into under the last row */
      .fm-advanced-apps-overlay.is-compact .fm-advanced-app-subviews{transition:visibility 0s linear .2s,top 0s linear .2s,bottom 0s linear .2s,opacity .16s ease,transform .24s cubic-bezier(.2,.9,.2,1)}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-app-tile.has-subviews:not(.is-expanded):not(:has(:focus-visible)) .fm-advanced-app-subviews{top:auto;bottom:0}
      .fm-advanced-app-subviews{position:absolute;z-index:7;left:50%;top:calc(100% + 8px);width:max(190px,min(250px,var(--fm-advanced-tile-size,120px)));visibility:hidden;opacity:0;pointer-events:none;transform:translate(calc(-50% + var(--fm-subviews-shift,0px)),-8px) scale(.96);transform-origin:50% 0;transition:visibility 0s linear .2s,opacity .16s ease,transform .24s cubic-bezier(.2,.9,.2,1)}
      .fm-advanced-app-subviews:before{position:absolute;left:0;right:0;top:-10px;height:10px;content:""}
      .fm-advanced-app-tile.subviews-above .fm-advanced-app-subviews{top:auto;bottom:calc(100% + 8px);transform:translate(calc(-50% + var(--fm-subviews-shift,0px)),8px) scale(.96);transform-origin:50% 100%}
      .fm-advanced-app-tile.subviews-above .fm-advanced-app-subviews:before{top:auto;bottom:-10px}
      .fm-advanced-app-subviews-card{display:grid;gap:2px;padding:6px;border:1px solid #eaecf0;border-radius:12px;background:var(--fm-subviews-card,#fff);box-shadow:0 18px 38px rgba(0,0,0,.3)}
      /* GP-711: a list taller than the room it has scrolls inside its card, never the apps area. The fades are the
         card's own colour (the overlay is drawn light in both colour schemes), so one variable holds it for both. */
      .fm-advanced-app-subviews-card{max-height:var(--fm-subviews-max,none);box-sizing:border-box;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none;-webkit-overflow-scrolling:touch}
      .fm-advanced-app-subviews-card::-webkit-scrollbar{display:none}
      .fm-advanced-app-subviews-more{position:absolute;z-index:1;left:1px;right:1px;display:flex;justify-content:center;height:40px;padding:0;border:0;background:transparent;color:#475467;font:inherit;opacity:0;visibility:hidden;pointer-events:none;transition:opacity .16s ease,visibility 0s linear .16s}
      .fm-advanced-app-subviews-more.is-above{top:1px;align-items:flex-start;border-radius:11px 11px 0 0;background:linear-gradient(to bottom,var(--fm-subviews-card,#fff) 30%,transparent)}
      .fm-advanced-app-subviews-more.is-below{bottom:1px;align-items:flex-end;border-radius:0 0 11px 11px;background:linear-gradient(to top,var(--fm-subviews-card,#fff) 30%,transparent)}
      .fm-advanced-app-subviews-more i{display:grid;place-items:center;width:30px;height:20px;margin:3px 0;border-radius:10px;background:var(--fm-subviews-card,#fff);box-shadow:0 1px 4px rgba(15,23,42,.18),0 0 0 1px #eaecf0;font-size:11px;pointer-events:auto;cursor:pointer}
      .fm-advanced-app-subviews.has-more-above .fm-advanced-app-subviews-more.is-above,
      .fm-advanced-app-subviews.has-more-below .fm-advanced-app-subviews-more.is-below{opacity:1;visibility:visible;transition-delay:0s}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-app-subviews-more{height:48px}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-app-subviews-more.is-above{border-radius:15px 15px 0 0}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-app-subviews-more.is-below{border-radius:0 0 15px 15px}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-app-subviews-more i{width:36px;height:24px;margin:4px 0;border-radius:12px;font-size:12px}
      .fm-advanced-subview{display:grid;grid-template-columns:28px minmax(0,1fr);align-items:center;gap:2px;border-radius:9px;opacity:0;transform:translateY(-4px);transition:opacity .16s ease,transform .22s cubic-bezier(.2,.9,.2,1),background .14s ease}
      .fm-advanced-subview:hover,.fm-advanced-subview:focus-within{background:#f2f4f7}
      .fm-advanced-app-subviews-card.is-reordering .fm-advanced-subview{transition:opacity .16s ease,background .14s ease}
      .fm-advanced-subview.is-reordering{position:relative;z-index:1;cursor:grabbing;background:#fff;box-shadow:0 6px 16px rgba(15,23,42,.2),0 0 0 1px rgba(16,24,40,.06)}
      ${SWITCH_SELECTOR}.is-reordering > [data-app-subview]{transition-property:background-color,color,border-color,box-shadow}
      ${SWITCH_SELECTOR}.is-reordering > [data-app-subview].is-reordering{position:relative;z-index:1;cursor:grabbing;background:var(--fm-surface,#fff);box-shadow:inset 0 0 0 2px rgba(var(--primary-rgb,217,48,37),.4),0 4px 12px rgba(15,23,42,.16)}
      /* A pinned view's caret and its other views (GP-720): after the name, only where names show. */
      .fm-link-subview-views{display:grid;place-items:center;flex:0 0 20px;width:20px;height:20px;margin-left:-6px;padding:0;border:0;border-radius:6px;background:transparent;color:#98a2b3;font-size:9px;cursor:pointer;transition:background .14s ease,color .14s ease,transform .2s cubic-bezier(.2,.9,.2,1)}
      .fm-link-subview-views:hover,.fm-link-subview-views:focus-visible{background:#f2f4f7;color:#344054;outline:none}
      .fm-link-subview.has-views-menu .fm-link-subview-views{background:#f2f4f7;color:#344054;transform:rotate(180deg)}
      .sidebar.sidebar-compact:not(.sidebar-hover-expanded):not(.sidebar-compact-edge-held):not(.sidebar-compact-expanded) .fm-link-subview-views{display:none}
      .fm-pin-views-menu{position:fixed;z-index:2147483200;width:250px;max-width:calc(100vw - 16px);animation:fmPinViewsMenuIn .18s cubic-bezier(.2,.9,.2,1) both}
      .fm-pin-views-menu.is-above{animation-name:fmPinViewsMenuUp}
      @keyframes fmPinViewsMenuIn{from{opacity:0;transform:translateY(-6px) scale(.97)}to{opacity:1;transform:none}}
      @keyframes fmPinViewsMenuUp{from{opacity:0;transform:translateY(6px) scale(.97)}to{opacity:1;transform:none}}
      .fm-pin-views-menu .fm-advanced-app-subviews-card{box-shadow:0 14px 32px rgba(15,23,42,.22),0 0 0 1px rgba(16,24,40,.04)}
      .fm-pin-views-menu-title{padding:6px 8px 4px;color:#98a2b3;font-size:10px;font-weight:900;letter-spacing:.06em;text-transform:uppercase}
      .fm-pin-views-menu .fm-advanced-subview-open{padding:8px}
      .fm-pin-views-menu .fm-advanced-subview-open:hover,.fm-pin-views-menu .fm-advanced-subview-open:focus-visible{background:#f2f4f7}
      .fm-pin-views-menu .fm-advanced-subview-open span{flex:1}
      .fm-pin-views-menu .fm-advanced-subview-open i.fm-pin-views-menu-pinned{width:auto;flex:0 0 auto;color:#98a2b3;font-size:10px;transform:rotate(-12deg)}
      .fm-link-subview.is-reordering{z-index:3;cursor:grabbing;background:#fff;box-shadow:0 8px 20px rgba(15,23,42,.18)}
      .sidebar-advanced-apps-open .fm-link-subview{cursor:grab}
      /* An app's pinned views while its views menu is open (GP-700): only in a column wide enough to show names. */
      :is(.sidebar:not(.sidebar-compact),.sidebar.sidebar-compact-expanded,.sidebar.sidebar-hover-expanded,.sidebar.sidebar-compact-edge-held) .fm-link-subview.is-pin-editable{padding-left:18px;padding-right:32px;cursor:grab}
      :is(.sidebar:not(.sidebar-compact),.sidebar.sidebar-compact-expanded,.sidebar.sidebar-hover-expanded,.sidebar.sidebar-compact-edge-held) .fm-link-subview.is-pin-editable .fm-sidebar-app-pin{opacity:1;pointer-events:auto;transform:translate(0,-50%);animation:fmSidebarPinIn .28s cubic-bezier(.2,.9,.25,1) both}
      .sidebar-advanced-apps-open .fm-link-subview::before,:is(.sidebar:not(.sidebar-compact),.sidebar.sidebar-compact-expanded,.sidebar.sidebar-hover-expanded,.sidebar.sidebar-compact-edge-held) .fm-link-subview.is-pin-editable::before{content:'';position:absolute;left:4px;top:50%;width:8px;height:12px;transform:translateY(-50%);background-image:radial-gradient(circle,#98a2b3 1.25px,transparent 1.6px);background-size:4px 4px;pointer-events:none}
      @media(prefers-reduced-motion:reduce){.fm-link-subview.is-pin-editable .fm-sidebar-app-pin{animation:none}}
      .fm-advanced-subview-pin{display:grid;place-items:center;width:26px;height:26px;margin-left:2px;padding:0;border:0;border-radius:7px;background:transparent;color:#98a2b3;font-size:11px;cursor:pointer;transform:rotate(-12deg);transition:transform .18s cubic-bezier(.2,.9,.2,1),background .16s ease,color .16s ease,box-shadow .16s ease}
      .fm-advanced-subview-pin:hover,.fm-advanced-subview-pin:focus-visible{color:#344054;outline:none;transform:rotate(-12deg) scale(1.12)}
      .fm-advanced-subview-pin.is-pinned{background:#344054;color:#fff;box-shadow:0 3px 8px rgba(15,23,42,.22)}
      .fm-advanced-subview-pin.is-pinned:hover,.fm-advanced-subview-pin.is-pinned:focus-visible{background:var(--primary-readable,var(--primary,#d93025));color:#fff}
      .fm-advanced-subview-pin:disabled{opacity:.55;cursor:wait}
      .fm-advanced-subview-open{display:flex;align-items:center;gap:9px;min-width:0;padding:8px 8px 8px 4px;border:0;border-radius:8px;background:transparent;color:#344054;font:inherit;font-size:12px;font-weight:850;text-align:left;cursor:pointer}
      .fm-advanced-subview-open i{width:16px;flex:0 0 16px;color:#667085;text-align:center}
      .fm-advanced-subview-open span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fm-advanced-subview-open:hover,.fm-advanced-subview-open:focus-visible{color:#101828;outline:none}
      .fm-advanced-subview-open:focus-visible{box-shadow:inset 0 0 0 2px rgba(53,56,205,.42)}
      .fm-advanced-app-tile.is-expanded .fm-advanced-app-subviews-toggle{transform:rotate(180deg);color:#344054}
      .fm-advanced-app-tile.is-expanded .fm-advanced-app-subviews,
      .fm-advanced-app-tile.has-subviews:has(:focus-visible) .fm-advanced-app-subviews{visibility:visible;opacity:1;pointer-events:auto;transform:translate(calc(-50% + var(--fm-subviews-shift,0px)),0) scale(1);transition-delay:0s}
      .fm-advanced-app-tile.is-expanded .fm-advanced-subview,
      .fm-advanced-app-tile.has-subviews:focus-within .fm-advanced-subview{opacity:1;transform:none;transition-delay:calc(var(--i,0) * 35ms + 40ms)}
      @media(hover:hover) and (pointer:fine){
        .fm-advanced-app-tile.has-subviews:hover .fm-advanced-app-subviews{visibility:visible;opacity:1;pointer-events:auto;transform:translate(calc(-50% + var(--fm-subviews-shift,0px)),0) scale(1);transition-delay:0s}
        .fm-advanced-app-tile.has-subviews:hover .fm-advanced-subview{opacity:1;transform:none;transition-delay:calc(var(--i,0) * 35ms + 40ms)}
        .fm-advanced-app-tile.has-subviews:hover .fm-advanced-app-subviews-toggle{transform:rotate(180deg);color:#344054}
      }
      @media(prefers-reduced-motion:reduce){
        .fm-link.fm-pin-landed{animation:none;background:rgba(var(--primary-rgb,217,48,37),.1)}
        .fm-pin-views-menu{animation:none}
        .fm-pin-drop-slot,.fm-pin-ghost,.fm-pin-ghost.is-flying,.fm-link-subview-views,.fm-advanced-app-subviews,.fm-advanced-subview,.fm-advanced-app-subviews-toggle,.fm-advanced-subview-pin,.fm-advanced-app-subviews-more,#sidebarMainLinks{transition:none!important}
      }
    `;
    document.head.appendChild(style);
  }

  function configure(next = {}){
    Object.assign(hooks, next);
    ensureStyles();
  }

  root.Portal?.navigation?.registerSchema?.(STANDALONE_KEY, {
    history:'push',
    // Kept only beside its app's tab: any other tab drops it.
    normalize:(value, route) => {
      const key = clean(value).toLowerCase();
      return KEY_PATTERN.test(key) && clean(route?.tab) === tabIdOf(appOfKey(key)) ? key : '';
    }
  });
  lastLayoutSignature = JSON.stringify([pinnedKeys(), standaloneKey()]);
  root.addEventListener('fm:route-state:updated', () => { syncActive(); emitLayout(); });
  root.addEventListener('fm:user-preferences:updated', () => {
    const signature = JSON.stringify(pinnedKeys());
    if (signature !== lastPinsSignature) emitPinsUpdated();
  });
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointerdown', onColumnPointerDown, true);
  document.addEventListener('click', onParentOpen, true);
  document.addEventListener('keydown', onParentOpen, true);

  root.FirstMateLeftColumnPins = {
    preferenceKey:PREFERENCE_KEY,
    configure,
    subviews,
    subviewByKey,
    pinnedKeys,
    pinnedSubviews,
    pinnedOut,
    standalone,
    standaloneKey,
    standaloneRouteKey:STANDALONE_KEY,
    isPinned,
    setPinned,
    subviewOrder,
    orderSubviews,
    setSubviewOrder,
    pinPlaces,
    placedSubviews,
    saveColumnPlaces,
    // An app's dynamic subviews changed (a CRM view saved, renamed or deleted): draw the pins again.
    refresh:() => emitPinsUpdated(),
    open,
    routeMatches,
    syncActive,
    sidebarLink,
    editApp,
    overlayTileExtras,
    bindOverlay,
    ensureStyles
  };
})(window);
