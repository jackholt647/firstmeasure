/* scripts/core.js (DROP-IN REPLACEMENT)
 * Changes:
 * - Stores permissions from get_credits response into window.Portal.currentUser
 * - Adds window.Portal.util.hasPerm helper
 * - Tab injection UI moved OUTSIDE the credits card
 */


(function(){
  try {
    const inviteUrl=new URL(location.href);
    const token=new URLSearchParams(inviteUrl.hash.slice(1)).get('collaboration_invite')||inviteUrl.searchParams.get('collaboration_invite');
    if(token&&/^[A-Za-z0-9_-]{43}$/.test(token)){
      sessionStorage.setItem('fm_collaboration_invite',token);
      inviteUrl.searchParams.delete('collaboration_invite');inviteUrl.hash='';
      history.replaceState(history.state,'',inviteUrl.href);
    }
  } catch (_) {}
  const APP = window.__APP || {};
  const $ = (sel, root=document) => root.querySelector(sel);

  window.Portal = window.Portal || {};
  // Embedded project documents need shared services, but not a second portal
  // app mount (and its list polling). Validate ownership, not just a URL flag.
  window.Portal.projectContentOnly = false;
  try {
    const name = window.name || '';
    if (window.parent !== window) {
      window.Portal.projectContentOnly = !!(
        (name.startsWith('fm-project-window:') && window.parent.FirstMateProjectWindows?.accepts(name.slice(18), window)) ||
        (name.startsWith('fm-project-pane:') && window.parent.FirstMateProjectLayout?.accepts(name.slice(16), window))
      );
    }
  } catch (_) { /* Foreign frames use normal portal initialization. */ }
  window.Portal.currentUser = {
    permissions: {}, // populated by refreshCredits
    user: {},
    membership: {},
    identity: {},
    roleIds: [],
    entitlements: {}
  };
  // App experience (docs/architecture/app-experience.md): whether this person has an app on any device.
  window.Portal.currentUser.hasApp = (appId) => {
    const entitlements = window.Portal.currentUser.appEntitlements;
    const entry = Array.isArray(entitlements) ? entitlements.find((item) => item?.id === appId) : entitlements?.[appId];
    return !!entry && entry.allowed === true;
  };

  function escapeHtml(s){
    return String(s ?? '')
      .replaceAll('&','&amp;')
      .replaceAll('<','&lt;')
      .replaceAll('>','&gt;')
      .replaceAll('"','&quot;')
      .replaceAll("'","&#039;");
  }

  function injectCSS(id, cssText){
    const elId = `css_${id}`;
    let style = document.getElementById(elId);
    if (!style){
      style = document.createElement('style');
      style.id = elId;
      document.head.appendChild(style);
    }
    style.textContent = cssText || '';
  }

  const SIDEBAR_WIDTH_DEFAULT = 250;
  const SIDEBAR_WIDTH_MIN = 220;
  const SIDEBAR_WIDTH_MAX = 420;
  const GLOBAL_COMPACT_SIDEBAR_OWNER = 'platform.always-collapsible-left-column';
  const SIDEBAR_COMPACT_STATE_STORAGE_KEY = [
    'fm.sidebar.compact-expanded',
    String(APP.userOrgId || APP.orgId || 'organization'),
    String(APP.userId || APP.user_id || 'user')
  ].join(':');
  // GP-115: the thin column has no expand control for now. It is thin or wide,
  // switched only with More apps > Thin / Wide, and nothing pins it open.
  const SIDEBAR_EXPAND_CONTROL = false;
  const sidebarCompactOwners = new Set();
  let sidebarCompactExpanded = SIDEBAR_EXPAND_CONTROL && loadSidebarCompactExpandedPreference();
  let sidebarGlobalCompactEnabled = false;

  function loadSidebarCompactExpandedPreference(){
    try {
      return window.localStorage?.getItem(SIDEBAR_COMPACT_STATE_STORAGE_KEY) === '1';
    } catch (_) {
      return false;
    }
  }

  function saveSidebarCompactExpandedPreference(expanded){
    try {
      window.localStorage?.setItem(SIDEBAR_COMPACT_STATE_STORAGE_KEY, expanded ? '1' : '0');
    } catch (_) {
      // Storage can be unavailable in private or embedded browser contexts.
    }
  }

  function sidebarPreference(key, fallback){
    return window.Portal?.currentUser?.identity?.preferences?.[key] ?? fallback;
  }

  function sidebarBehavior(){
    const value = sidebarPreference('left_column_behavior', 'adaptive');
    return ['adaptive', 'tooltip', 'locked', 'forced_collapsed', 'forced_expanded'].includes(value) ? value : 'adaptive';
  }

  function sidebarTemporaryExpansionMode(){
    return String(sidebarPreference('left_column_expansion_mode', 'resize')).trim().toLowerCase() === 'overlap'
      ? 'overlap'
      : 'resize';
  }

  function normalizeSidebarWidth(value){
    const width = Math.round(Number(value));
    return Number.isFinite(width)
      ? Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, width))
      : SIDEBAR_WIDTH_DEFAULT;
  }

  function applySidebarWidth(value){
    const width = normalizeSidebarWidth(value);
    document.documentElement.style.setProperty('--sidebar', `${width}px`);
    return width;
  }

  async function loadSidebarWidthPreference(){
    const identityPreferences = window.Portal?.currentUser?.identity?.preferences || {};
    applySidebarWidth(identityPreferences.sidebar_width);
    if (!window.PlatformAPI?.preferences?.get) return;
    try {
      const result = await window.PlatformAPI.preferences.get();
      const preferences = result?.preferences || {};
      if (window.Portal?.currentUser?.identity) {
        window.Portal.currentUser.identity.preferences = preferences;
      }
      applySidebarWidth(preferences.sidebar_width);
      window.dispatchEvent(new CustomEvent('fm:user-preferences:updated', { detail:{ preferences } }));
    } catch (_) {
      // The wider default remains usable when preferences cannot be loaded.
    }
  }

  window.Portal.sidebarWidth = {
    default: SIDEBAR_WIDTH_DEFAULT,
    min: SIDEBAR_WIDTH_MIN,
    max: SIDEBAR_WIDTH_MAX,
    normalize: normalizeSidebarWidth,
    apply: applySidebarWidth
  };

  function syncSidebarMode(){
    const sidebar = document.getElementById('mainSidebar');
    const toggle = document.getElementById('sidebarCompactToggle');
    const mode = sidebar?.dataset.activeMode || 'apps';
    const perMode = sidebarPreference('left_column_auto_collapse', {});
    const behavior = sidebarBehavior();
    const compact = behavior === 'forced_expanded' ? false : behavior !== 'adaptive' ? true
      : typeof perMode[mode] === 'boolean' ? perMode[mode] : sidebarCompactOwners.size > 0;
    const expanded = behavior === 'forced_collapsed' ? false : behavior === 'locked'
      ? sidebarPreference('left_column_locked_expanded', sidebarCompactExpanded) === true : sidebarCompactExpanded;
    if (!sidebar) return compact;
    if (!compact || expanded || behavior !== 'adaptive') sidebar.classList.remove('sidebar-compact-edge-held');
    if (behavior !== 'adaptive') sidebar.classList.remove('sidebar-hover-expanded');
    // More apps keeps its pins and order controls in every behavior (GP-52).
    if (behavior !== 'adaptive' && !document.body.classList.contains('fm-advanced-app-menu-open')) sidebar.classList.remove('sidebar-advanced-apps-open');
    sidebar.classList.toggle('sidebar-forced', behavior.startsWith('forced_'));
    sidebar.classList.toggle('sidebar-manual', behavior !== 'adaptive');
    sidebar.classList.toggle('sidebar-instant-tooltips', behavior === 'tooltip');
    sidebar.classList.toggle('sidebar-compact', compact);
    sidebar.classList.toggle('sidebar-compact-expanded', compact && expanded);
    sidebar.classList.toggle('sidebar-compact-overlap', compact && sidebarTemporaryExpansionMode() === 'overlap');
    const resizeEdge = document.getElementById('sidebarResizeEdge');
    if (resizeEdge && !SIDEBAR_EXPAND_CONTROL) resizeEdge.style.display = compact && !expanded && behavior !== 'adaptive' ? 'none' : '';
    if (toggle) {
      toggle.setAttribute('aria-pressed', expanded ? 'true' : 'false');
      toggle.setAttribute('aria-label', expanded ? 'Collapse sidebar' : 'Keep sidebar expanded');
      toggle.title = expanded ? 'Collapse sidebar' : 'Keep sidebar expanded';
    }
    window.dispatchEvent(new CustomEvent('fm:sidebar-mode:changed', {
      detail: {
        mode: compact ? 'compact' : 'expanded',
        pinnedExpanded: compact && sidebarCompactExpanded,
        temporaryExpansion: sidebarTemporaryExpansionMode(),
        global: sidebarGlobalCompactEnabled
      }
    }));
    return compact;
  }

  function requestCompactSidebar(owner = 'portal'){
    const key = String(owner || 'portal');
    sidebarCompactOwners.add(key);
    syncSidebarMode();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      sidebarCompactOwners.delete(key);
      syncSidebarMode();
    };
  }

  function releaseCompactSidebar(owner = 'portal'){
    sidebarCompactOwners.delete(String(owner || 'portal'));
    syncSidebarMode();
  }

  let sidebarPositionSave = Promise.resolve();
  function setSidebarCompactExpanded(expanded){
    if (sidebarBehavior().startsWith('forced_')) return sidebarBehavior() === 'forced_expanded';
    if (!SIDEBAR_EXPAND_CONTROL) expanded = false;
    if (!expanded) {
      const sidebar = document.getElementById('mainSidebar');
      sidebar?.classList.remove('sidebar-hover-expanded', 'sidebar-compact-edge-held');
      // More apps keeps its pins and order controls while it is open (GP-52).
      if (!document.body.classList.contains('fm-advanced-app-menu-open')) sidebar?.classList.remove('sidebar-advanced-apps-open');
    }
    if (sidebarBehavior() === 'locked') {
      const preferences = window.Portal.currentUser.identity.preferences;
      preferences.left_column_locked_expanded = expanded === true;
      sidebarPositionSave = sidebarPositionSave.catch(() => {}).then(() => window.PlatformAPI.preferences.patch({ left_column_locked_expanded: expanded === true }));
      sidebarPositionSave.catch(error => window.Portal?.ui?.showToast?.('Could not save sidebar position', error?.message || 'Please try again.', false));
    }
    sidebarCompactExpanded = expanded === true;
    saveSidebarCompactExpandedPreference(sidebarCompactExpanded);
    syncSidebarMode();
    return sidebarCompactExpanded;
  }

  function applySidebarLayoutFeatureFlags(){
    const nextGlobal = sidebarPreference('always_collapsible_left_column', false) === true;
    if (nextGlobal !== sidebarGlobalCompactEnabled) {
      sidebarGlobalCompactEnabled = nextGlobal;
      if (nextGlobal) {
        sidebarCompactOwners.add(GLOBAL_COMPACT_SIDEBAR_OWNER);
      } else {
        sidebarCompactOwners.delete(GLOBAL_COMPACT_SIDEBAR_OWNER);
      }
    }
    document.getElementById('mainSidebar')?.classList.toggle(
      'sidebar-resize-enabled', sidebarPreference('resizable_left_column', true) === true
    );
    syncSidebarMode();
  }

  window.Portal.sidebarMode = {
    requestCompact: requestCompactSidebar,
    releaseCompact: releaseCompactSidebar,
    setExpanded: setSidebarCompactExpanded,
    toggleExpanded(){
      const expanded = sidebarBehavior() === 'locked' ? sidebarPreference('left_column_locked_expanded', sidebarCompactExpanded) : sidebarCompactExpanded;
      return setSidebarCompactExpanded(!expanded);
    },
    current(){ return document.getElementById('mainSidebar')?.classList.contains('sidebar-compact') ? 'compact' : 'expanded'; },
    expanded(){
      const sidebar = document.getElementById('mainSidebar');
      return !!sidebar && (!sidebar.classList.contains('sidebar-compact') ||
        ['sidebar-compact-expanded', 'sidebar-hover-expanded', 'sidebar-compact-edge-held'].some(name => sidebar.classList.contains(name)));
    },
    expansionMode: sidebarTemporaryExpansionMode
  };
  if (!SIDEBAR_EXPAND_CONTROL) document.getElementById('sidebarCompactToggle')?.remove();
  const sidebarCompactToggle = document.getElementById('sidebarCompactToggle');
  const sidebarResizeEdge = document.getElementById('sidebarResizeEdge');
  let sidebarResizeGesture = null;
  let sidebarResizeRevision = 0;
  let suppressSidebarToggleClick = false;
  sidebarCompactToggle?.addEventListener('click', (event) => {
    if (suppressSidebarToggleClick) {
      suppressSidebarToggleClick = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    window.Portal.sidebarMode.toggleExpanded();
  });
  function beginSidebarResize(event){
    if (sidebarBehavior().startsWith('forced_') || sidebarPreference('resizable_left_column', true) !== true ||
        (event.pointerType === 'mouse' && event.button !== 0) ||
        window.matchMedia('(max-width:820px)').matches) return;
    // Without the expand control a narrow column is not widened by dragging either (GP-115).
    if (!SIDEBAR_EXPAND_CONTROL && !window.Portal.sidebarMode.expanded()) return;
    sidebarResizeGesture = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: normalizeSidebarWidth(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar'))),
      wasExpanded: sidebarBehavior() === 'locked' ? sidebarPreference('left_column_locked_expanded', sidebarCompactExpanded) : sidebarCompactExpanded,
      revision: ++sidebarResizeRevision,
      fromToggle: event.currentTarget === sidebarCompactToggle,
      dragging: false
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveSidebarResize(event){
    const gesture = sidebarResizeGesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    if (!gesture.dragging && Math.abs(event.clientX - gesture.startX) < 5) return;
    if (!gesture.dragging) {
      gesture.dragging = true;
      document.getElementById('mainSidebar')?.classList.add('sidebar-resizing');
      if (SIDEBAR_EXPAND_CONTROL && !sidebarCompactExpanded) setSidebarCompactExpanded(true);
    }
    applySidebarWidth(gesture.startWidth + event.clientX - gesture.startX);
    event.preventDefault();
  }
  async function finishSidebarResize(event, cancelled = false){
    const gesture = sidebarResizeGesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    sidebarResizeGesture = null;
    document.getElementById('mainSidebar')?.classList.remove('sidebar-resizing');
    if (!gesture.dragging) return;
    if (gesture.fromToggle) {
      suppressSidebarToggleClick = true;
      setTimeout(() => { suppressSidebarToggleClick = false; }, 0);
    }
    if (cancelled) {
      applySidebarWidth(gesture.startWidth);
      if (!gesture.wasExpanded) setSidebarCompactExpanded(false);
      return;
    }
    const width = applySidebarWidth(gesture.startWidth + event.clientX - gesture.startX);
    try {
      sidebarPositionSave = sidebarPositionSave.catch(() => {}).then(() => window.PlatformAPI.preferences.patch({ sidebar_width: width }));
      const saved = await sidebarPositionSave;
      if (gesture.revision !== sidebarResizeRevision) return;
      // A width response must preserve sidebar choices made while it was saving.
      const preferences = { ...window.Portal?.currentUser?.identity?.preferences, sidebar_width: saved.preferences.sidebar_width };
      if (window.Portal?.currentUser?.identity) window.Portal.currentUser.identity.preferences = preferences;
      window.dispatchEvent(new CustomEvent('fm:user-preferences:updated', { detail:{ preferences } }));
    } catch (error) {
      if (gesture.revision !== sidebarResizeRevision) return;
      applySidebarWidth(gesture.startWidth);
      if (!gesture.wasExpanded) setSidebarCompactExpanded(false);
      window.Portal?.ui?.showToast?.((globalThis.PlatformLanguage?.text("platform","m_9a00fb620ffc1d","Could not save sidebar width") ?? "Could not save sidebar width"), error?.message || 'Please try again.', false);
      console.error('Could not save sidebar width', error);
    }
  }
  for (const handle of [sidebarCompactToggle, sidebarResizeEdge]) {
    handle?.addEventListener('pointerdown', beginSidebarResize);
    handle?.addEventListener('pointermove', moveSidebarResize);
    handle?.addEventListener('pointerup', (event) => { void finishSidebarResize(event); });
    handle?.addEventListener('pointercancel', (event) => { void finishSidebarResize(event, true); });
  }
  document.getElementById('mainSidebar')?.addEventListener('mouseenter', (event) => {
    event.currentTarget?.classList.remove('sidebar-compact-edge-held');
    if (sidebarBehavior() === 'adaptive') event.currentTarget?.classList.add('sidebar-hover-expanded');
  });
  document.getElementById('mainSidebar')?.addEventListener('mouseleave', (event) => {
    const sidebar = event.currentTarget;
    sidebar?.classList.remove('sidebar-hover-expanded');
    if (sidebarBehavior() !== 'adaptive') return;
    if (sidebar?.classList.contains('sidebar-compact') && !sidebar.classList.contains('sidebar-compact-expanded')) {
      const leftEdge = sidebar.getBoundingClientRect().left;
      if (event.relatedTarget === null && event.clientX <= leftEdge) {
        sidebar.classList.add('sidebar-compact-edge-held');
        return;
      }
      sidebar.classList.remove('sidebar-compact-edge-held');
      setSidebarPanel('apps');
    }
  });
  window.addEventListener('fm:user-preferences:updated', (event) => {
    if (window.Portal?.currentUser?.identity && event?.detail?.preferences) window.Portal.currentUser.identity.preferences = event.detail.preferences;
    applySidebarWidth(event?.detail?.preferences?.sidebar_width);
    applySidebarFeatureFlags();
  });

  function syncVisualViewportVars(){
    const viewport = window.visualViewport;
    const height = Math.max(320, Math.round(viewport?.height || window.innerHeight || document.documentElement.clientHeight || 0));
    const width = Math.max(320, Math.round(viewport?.width || window.innerWidth || document.documentElement.clientWidth || 0));
    document.documentElement.style.setProperty('--fm-visual-vh', `${height}px`);
    document.documentElement.style.setProperty('--fm-visual-vw', `${width}px`);
  }

  syncVisualViewportVars();
  window.addEventListener('resize', syncVisualViewportVars, { passive: true });
  window.addEventListener('orientationchange', () => setTimeout(syncVisualViewportVars, 80), { passive: true });
  window.visualViewport?.addEventListener?.('resize', syncVisualViewportVars, { passive: true });
  window.visualViewport?.addEventListener?.('scroll', syncVisualViewportVars, { passive: true });

  function formatDate(d){
    try{
      const s = String(d ?? '');
      const isoish = s.includes('T') ? s : s.replace(' ', 'T');
      const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(isoish) ? isoish : (isoish + 'Z');
      const date = new Date(withZone);
      if (!Number.isFinite(date.getTime())) return '';
      return new Intl.DateTimeFormat(globalThis.PlatformLanguage?.companyContext?.().locale || globalThis.PlatformLanguage?.context?.().locale || 'en-US', {year:'numeric',month:'long',day:'numeric',hour:'numeric',minute:'2-digit'}).format(date);
    }catch(e){
      return String(d ?? '');
    }
  }

  const AUTH_NOTICE_KEY = 'fm_login_notice';
  let authRedirecting = false;
  let focusSessionCheckSuppressedUntil = 0;

  function suppressFocusSessionCheck(durationMs = 1000){
    const duration = Math.max(0, Math.min(5000, Number(durationMs) || 0));
    focusSessionCheckSuppressedUntil = Math.max(focusSessionCheckSuppressedUntil, Date.now() + duration);
  }

  function currentReturnTarget(){
    return `${location.pathname || './'}${location.search || ''}${location.hash || ''}`;
  }

  function loginUrl(reason = 'expired'){
    const url = new URL('login.php', location.href);
    url.searchParams.set('redirect', currentReturnTarget());
    if (reason) url.searchParams.set(reason, '1');
    return url.toString();
  }

  function isAuthFailure(res, data, text = ''){
    const status = Number(res?.status || 0);
    const message = String(
      data?.error
      || data?.message
      // A successful payload may include historical provider errors in a
      // statement or report. Only the current response can expire the session.
      || (data == null && !res?.ok ? text : '')
      || ''
    ).toLowerCase();

    return status === 401
      || message.includes('authentication required')
      || message.includes('not authenticated')
      || message.includes('not logged in')
      || message.includes('login required')
      || message.includes('session expired');
  }

  function redirectToLogin(reason = 'expired'){
    if (authRedirecting || /\/login\.php$/i.test(location.pathname || '')) return;
    authRedirecting = true;
    try {
      sessionStorage.setItem(AUTH_NOTICE_KEY, 'Your session expired. Please log in again.');
    } catch(e) {}
    window.dispatchEvent(new CustomEvent('fm:auth:expired'));
    window.location.href = loginUrl(reason);
  }

  function authRequiredError(){
    const err = new Error('Authentication required.');
    err.code = 'AUTH_REQUIRED';
    return err;
  }

  async function checkSession({ redirect = true } = {}){
    const fd = new FormData();
    fd.append('action', 'auth_status');
    fd.append('actor_email', APP.userEmail || '');
    fd.append('actor_name', APP.userName || '');
    fd.append('actor_org_id', APP.userOrgId || '');
    fd.append('actor_team_id', APP.userTeamId || APP.userBranchId || '');
    const res = await fetch(APP.serverEndpoint, {
      method: 'POST',
      body: fd,
      cache: 'no-store',
      credentials: 'include'
    });
    const data = await res.json().catch(()=>null);
    if (!res.ok || !data || data.success !== true) return true;
    const authenticated = !!data.authenticated;
    if (!authenticated && redirect) redirectToLogin('expired');
    return authenticated;
  }

  function firstMeasureBaseUrl(){
    if (window.FirstMeasureAPI?.baseUrl) return window.FirstMeasureAPI.baseUrl();
    throw new Error('FirstMeasureAPI client is not loaded.');
  }

  function platformApiBaseUrl(){
    if (window.PlatformAPI?.baseUrl) return window.PlatformAPI.baseUrl();
    throw new Error('PlatformAPI client is not loaded.');
  }

  function currentActor(){
    const actor = {};
    const email = String(APP.userEmail || '').trim();
    const name = String(APP.userName || '').trim();
    const organizationId = String(APP.userOrgId || '').trim();
    const teamId = String(APP.userTeamId || '').trim();
    if (email) actor.email = email;
    if (name) actor.name = name;
    if (organizationId) actor.organization_id = organizationId;
    if (teamId) actor.team_id = teamId;
    return actor;
  }

  function fmUrl(path){
    if (window.FirstMeasureAPI?.url) return window.FirstMeasureAPI.url(path);
    throw new Error('FirstMeasureAPI client is not loaded.');
  }

  function platformUrl(path){
    if (window.PlatformAPI?.url) return window.PlatformAPI.url(path);
    throw new Error('PlatformAPI client is not loaded.');
  }

  function currentBranchId(){
    return String(APP.userBranchId || APP.branchId || 'default').trim() || 'default';
  }

  async function platformJson(path, options = {}){
    if (window.PlatformAPI?.request) return await window.PlatformAPI.request(path, options);
    throw new Error('PlatformAPI client is not loaded.');
  }

  async function getBranchModule(moduleId, branchId = currentBranchId()){
    const orgId = String(APP.userOrgId || '').trim();
    if (!orgId) return null;
    if (window.PlatformAPI?.branchModules?.get) return await window.PlatformAPI.branchModules.get(orgId, branchId, moduleId);
    return (await platformJson(`/organizations/${encodeURIComponent(orgId)}/branch/${encodeURIComponent(branchId)}/modules/${encodeURIComponent(moduleId)}`))?.module || null;
  }

  async function saveBranchModule(moduleId, data, metadata = {}, branchId = currentBranchId()){
    const orgId = String(APP.userOrgId || '').trim();
    if (!orgId) return null;
    if (window.PlatformAPI?.branchModules?.save) return await window.PlatformAPI.branchModules.save(orgId, branchId, moduleId, data || {}, metadata || {});
    return (await platformJson(`/organizations/${encodeURIComponent(orgId)}/branch/${encodeURIComponent(branchId)}/modules/${encodeURIComponent(moduleId)}`, {
      method: 'PUT',
      body: { data: data || {}, metadata: metadata || {} },
    }))?.module || null;
  }

  // Read once per set of scripts: a project list asks it for every project, and scanning every script each time
  // blocked the page for a large organization's list (GP-490).
  let googleMapsKeyScan = { count:-1, key:'' };
  function googleMapsApiKey(){
    const explicit = String(APP.googleMapsApiKey || '').trim();
    if (explicit) return explicit;
    const count = Number(document.scripts?.length || 0);
    if (count === googleMapsKeyScan.count) return googleMapsKeyScan.key;
    const scripts = Array.from(document.scripts || []);
    let found = '';
    for (const script of scripts) {
      const src = String(script?.src || '');
      if (!src.includes('maps.googleapis.com/maps/api/js')) continue;
      try{
        const url = new URL(src, location.href);
        const key = String(url.searchParams.get('key') || '').trim();
        if (key) { found = key; break; }
      }catch(e){}
    }
    googleMapsKeyScan = { count, key:found };
    return found;
  }

  function projectTypePrice(type){
    const key = String(type || '').trim().toLowerCase();
    return window.PlatformCommerce.price(key === 'commercial' || key === 'multifamily' ? key : 'residential');
  }

  function gutterReportAddon(){
    const amount = window.PlatformCommerce.price('gutters');
    return Number.isFinite(amount) ? amount : 2;
  }

  function weatherReportAddon(){
    const amount = window.PlatformCommerce.price('weather');
    return Number.isFinite(amount) ? amount : 5;
  }

  function instantReportAddon(projectType){
    const type = String(projectType || 'residential').trim().toLowerCase();
    return window.PlatformCommerce.price('instant_' + (type === 'commercial' || type === 'multifamily' ? type : 'residential'));
  }

  function firstMeasureFlagEnabled(flag, fallback = false){
    const appFlags = window.PlatformAPI?.appFlags;
    if (appFlags?.current?.()) {
      if (appFlags.has?.('firstmeasure', flag)) return true;
      const value = appFlags.value?.('firstmeasure', flag, undefined);
      return value === undefined ? fallback : value !== false;
    }
    return fallback;
  }

  function shouldIncludeGutterMeasurements(projectType, value){
    return firstMeasureFlagEnabled('gutter_reports', false)
      && String(projectType || '').trim().toLowerCase() === 'residential'
      && (value === true || value === '1' || value === 1 || String(value || '').trim().toLowerCase() === 'true');
  }

  function orderAmount(projectType, pinCount, includeGutterMeasurements){
    const base = projectTypePrice(projectType);
    if (projectType === 'commercial' || projectType === 'multifamily') {
      return base * Math.max(1, pinCount);
    }
    return base + (includeGutterMeasurements ? gutterReportAddon() : 0);
  }

  function orderAmountWithWeather(projectType, pinCount, includeGutterMeasurements, includeWeatherReport){
    return orderAmount(projectType, pinCount, includeGutterMeasurements) + (includeWeatherReport ? weatherReportAddon() : 0);
  }

  function moneyAmount(value){
    const n = Number(value);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  }

  function formatMoney(value){
    const amount = moneyAmount(value);
    return amount % 1 === 0 ? String(amount.toFixed(0)) : amount.toFixed(2);
  }

  function activeReferralDiscount(){
    const discount = window.Portal?.referralDiscount;
    if (!discount || typeof discount !== 'object') return null;
    const percent = Math.max(0, Math.min(100, parseInt(String(discount.discount_percent ?? 50), 10) || 0));
    const remaining = parseInt(String(discount.seconds_remaining ?? 0), 10) || 0;
    const status = String(discount.status || '').trim().toLowerCase();
    if (!discount.active || percent <= 0 || remaining <= 0 || (status && status !== 'active')) return null;
    return { ...discount, discount_percent: percent, seconds_remaining: remaining };
  }

  function standardBaseAmountForOrder(projectType, pinCount, reportMode = 'full'){
    const mode = String(reportMode || 'full').trim().toLowerCase();
    const type = String(projectType || 'residential').trim().toLowerCase();
    const count = Math.max(1, parseInt(String(pinCount || 1), 10) || 1);
    const base = projectTypePrice(type);
    if (mode === 'instant' || mode === 'both') {
      const unit = base + instantReportAddon(type);
      return type === 'commercial' || type === 'multifamily' ? unit * count : unit;
    }
    if (type === 'commercial' || type === 'multifamily') {
      return base * count;
    }
    return base;
  }

  function referralDiscountPreview(totalAmount, discountableAmount){
    const original = Math.max(0, moneyAmount(totalAmount));
    const discount = activeReferralDiscount();
    const discountable = Math.max(0, Math.min(original, moneyAmount(discountableAmount)));
    if (!discount || original < 1 || discountable < 1) {
      return {
        active: false,
        original_amount: original,
        final_amount: original,
        discount_amount: 0,
        discountable_amount: discountable,
        discount_percent: discount?.discount_percent || 0,
      };
    }
    const discountAmount = moneyAmount(discountable * (discount.discount_percent / 100));
    return {
      active: discountAmount > 0,
      original_amount: original,
      final_amount: Math.max(0.01, moneyAmount(original - discountAmount)),
      discount_amount: discountAmount,
      discountable_amount: discountable,
      discount_percent: discount.discount_percent,
      offer: discount,
    };
  }

  async function fmJson(path, options = {}){
    try {
      if (!window.FirstMeasureAPI?.request) throw new Error('FirstMeasureAPI client is not loaded.');
      return await window.FirstMeasureAPI.request(path, options);
    } catch (error) {
      const data = error?.data || null;
      const text = error?.responseText || '';
      if (data?.error === 'organization_forbidden') void window.FirstMateAccountGuard?.check?.();
      if (isAuthFailure({ status: error?.status || 0 }, data, text)) {
        redirectToLogin('expired');
        throw authRequiredError();
      }
      throw error;
    }
  }

  async function fmPost(path, payload){
    return await fmJson(path, { method: 'POST', body: /weather\/order/.test(path)?{...payload,commercial_pricing_revision:window.PlatformCommerce.current().pricing_revision}:payload || {} });
  }

  async function portalActionJson(action, fields = {}){
    const actor = currentActor();
    const fd = new FormData();
    fd.append('action', action);
    fd.append('actor_email', actor.email || APP.userEmail || '');
    fd.append('actor_name', actor.name || APP.userName || '');
    fd.append('actor_org_id', actor.organization_id || APP.userOrgId || '');
    fd.append('actor_team_id', actor.team_id || APP.userTeamId || APP.userBranchId || '');
    fd.append('return_base_url', `${location.origin}${location.pathname.replace(/\/[^/]*$/, '')}`);
    for (const [k, v] of Object.entries(fields || {})) fd.append(k, String(v ?? ''));
    try {
      console.log('[PlatformPortalAction]', {
        action,
        actor_email: actor.email || APP.userEmail || '',
        actor_org_id: actor.organization_id || APP.userOrgId || '',
        has_actor: !!(actor.email || APP.userEmail)
      });
    } catch(e) {}
    const csrfName = (APP.platformSessionCookieName || 'fm_platform_session') + '_csrf';
    const csrf = document.cookie.split('; ').find(row => row.startsWith(csrfName+'='))?.slice(csrfName.length+1);
    const res = await fetch(APP.serverEndpoint, { method:'POST', body: fd, credentials:'include', headers: csrf ? {'X-Platform-CSRF':decodeURIComponent(csrf)} : {} });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch(e) {
      data = null;
    }
    if (
      isAuthFailure(res, data, text)
      || (!data && /<title>\s*FirstMate\s*-\s*Login\s*<\/title>|id=["']loginForm["']/i.test(text || ''))
    ) {
      redirectToLogin('expired');
      throw authRequiredError();
    }
    // Another tab switched this browser to a different account.
    if (data?.error === 'organization_forbidden') void window.FirstMateAccountGuard?.check?.();
    return { res, data };
  }

  function parseJsonMaybe(value, fallback){
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') return value;
    const raw = String(value ?? '').trim();
    if (!raw) return fallback;
    try{
      const parsed = JSON.parse(raw);
      return parsed ?? fallback;
    }catch(e){
      return fallback;
    }
  }

  function asNumberOrNull(value){
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    const num = Number(raw);
    return Number.isFinite(num) ? num : null;
  }

  function cleanText(...values){
    for (const value of values) {
      if (value && typeof value === 'object') continue;
      const text = String(value ?? '').trim();
      if (!text) continue;
      const lowered = text.toLowerCase();
      if (lowered === 'n/a' || lowered === 'na' || lowered === 'none' || lowered === 'null' || lowered === 'undefined' || text === '-' || text === '\u2014') continue;
      return text;
    }
    return '';
  }

  function objectText(source, ...keys){
    if (!source || typeof source !== 'object') return '';
    return cleanText(...keys.map((key) => source?.[key]));
  }

  function syncBoolean(value, fallback = false){
    if (value === undefined || value === null || value === '') return Boolean(fallback);
    if (value === true || value === 1 || value === '1') return true;
    const text = String(value).trim().toLowerCase();
    return text === 'true' || text === 'yes' || text === 'on';
  }

  function firstMeasureRejectionMetadata(source = {}, fallback = {}){
    const sourceReorder = (source.rejection_reorder && typeof source.rejection_reorder === 'object' && !Array.isArray(source.rejection_reorder))
      ? source.rejection_reorder
      : null;
    const fallbackReorder = (fallback.rejection_reorder && typeof fallback.rejection_reorder === 'object' && !Array.isArray(fallback.rejection_reorder))
      ? fallback.rejection_reorder
      : null;
    return {
      rejection_reason: cleanText(source.rejection_reason, fallback.rejection_reason),
      rejection_reason_details: Array.isArray(source.rejection_reason_details)
        ? source.rejection_reason_details
        : (Array.isArray(fallback.rejection_reason_details) ? fallback.rejection_reason_details : []),
      rejection_message: cleanText(source.rejection_message, fallback.rejection_message),
      rejection_note: cleanText(source.rejection_note, source.rejection_notes, fallback.rejection_note, fallback.rejection_notes),
      customer_rejection_title: cleanText(source.customer_rejection_title, fallback.customer_rejection_title),
      customer_rejection_message: cleanText(source.customer_rejection_message, fallback.customer_rejection_message),
      correct_project_type: cleanText(source.correct_project_type, source.rejection_correct_project_type, fallback.correct_project_type, fallback.rejection_correct_project_type),
      rejection_correct_project_type: cleanText(source.rejection_correct_project_type, source.correct_project_type, fallback.rejection_correct_project_type, fallback.correct_project_type),
      reorder_project_type: cleanText(source.reorder_project_type, source.correct_project_type, fallback.reorder_project_type, fallback.correct_project_type),
      reorder_url: cleanText(source.reorder_url, sourceReorder?.url, fallback.reorder_url, fallbackReorder?.url),
      rejection_reorder: sourceReorder || fallbackReorder || null,
      instant_rejection_reason: cleanText(source.instant_rejection_reason, fallback.instant_rejection_reason),
      refund_issued: syncBoolean(source.refund_issued, fallback.refund_issued),
      refund_pending: syncBoolean(source.refund_pending, fallback.refund_pending),
      refund_amount: Number(source.refund_amount ?? fallback.refund_amount ?? 0) || 0,
      refund_reason: cleanText(source.refund_reason, fallback.refund_reason),
      refund_at: cleanText(source.refund_at, fallback.refund_at),
      refund_scope: cleanText(source.refund_scope, fallback.refund_scope),
      refund_to_email: cleanText(source.refund_to_email, fallback.refund_to_email),
      refund_to_organization_id: cleanText(source.refund_to_organization_id, fallback.refund_to_organization_id),
    };
  }

  function contactIdentityKey(contact = {}){
    const email = cleanText(contact.email).toLowerCase();
    if (email) return `email:${email}`;
    const digits = cleanText(contact.phone).replace(/\D+/g, '');
    if (digits.length >= 7) return `phone:${digits}`;
    const id = cleanText(contact.id, contact.contact_id, contact.primary_contact_id);
    if (id) return `id:${id}`;
    const name = cleanText(contact.name).toLowerCase();
    return name ? `name:${name}` : '';
  }

  function contactHasInfo(contact = {}){
    return !!cleanText(contact.name, contact.email, contact.phone);
  }

  function contactCandidates(project = {}){
    const contacts = Array.isArray(project.contacts) ? project.contacts : [];
    const customer = project.customer && typeof project.customer === 'object' && !Array.isArray(project.customer) ? project.customer : {};
    const resident = project.resident && typeof project.resident === 'object' && !Array.isArray(project.resident) ? project.resident : {};
    const candidates = contacts
      .filter((contact) => contact && typeof contact === 'object')
      .map((contact) => ({
        id: cleanText(contact.id, contact.contact_id),
        contact_id: cleanText(contact.contact_id, contact.id),
        name: cleanText(contact.name, contact.full_name, contact.display_name),
        email: cleanText(contact.email, contact.email_address),
        phone: cleanText(contact.phone, contact.phone_number, contact.mobile),
        address: cleanText(contact.address, contact.default_address),
        default_address: cleanText(contact.default_address, contact.address),
        role: cleanText(contact.role),
        primary: contact.primary === true
      }));

    candidates.push({
      id: cleanText(project.contact_id, project.primary_contact_id, customer.id, resident.id),
      contact_id: cleanText(project.contact_id, project.primary_contact_id, customer.id, resident.id),
      name: cleanText(
        project.customer_name,
        project.customerName,
        project.primary_contact_name,
        project.resident_name,
        project.residentName,
        typeof project.resident === 'string' ? project.resident : '',
        objectText(customer, 'name', 'full_name', 'display_name'),
        objectText(resident, 'name', 'full_name', 'display_name')
      ),
      email: cleanText(
        project.customer_email,
        project.customerEmail,
        project.primary_contact_email,
        project.resident_email,
        project.residentEmail,
        objectText(customer, 'email', 'email_address'),
        objectText(resident, 'email', 'email_address')
      ),
      phone: cleanText(
        project.customer_phone,
        project.customerPhone,
        project.primary_contact_phone,
        project.resident_phone,
        project.residentPhone,
        objectText(customer, 'phone', 'phone_number', 'mobile'),
        objectText(resident, 'phone', 'phone_number', 'mobile')
      ),
      address: cleanText(
        project.contact_address,
        project.customer_address,
        project.primary_contact_address,
        objectText(customer, 'address', 'default_address'),
        objectText(resident, 'address', 'default_address')
      ),
      default_address: cleanText(
        project.contact_address,
        project.customer_address,
        project.primary_contact_address,
        objectText(customer, 'address', 'default_address'),
        objectText(resident, 'address', 'default_address')
      ),
      role: '',
      primary: false
    });

    const byKey = new Map();
    const order = [];
    candidates.filter(contactHasInfo).forEach((contact) => {
      const key = contactIdentityKey(contact);
      if (!key) return;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, contact);
        order.push(key);
        return;
      }
      byKey.set(key, {
        id: cleanText(existing.id, contact.id),
        contact_id: cleanText(existing.contact_id, existing.id, contact.contact_id, contact.id),
        name: cleanText(existing.name, contact.name),
        email: cleanText(existing.email, contact.email),
        phone: cleanText(existing.phone, contact.phone),
        address: cleanText(existing.address, contact.address),
        default_address: cleanText(existing.default_address, contact.default_address, existing.address, contact.address),
        role: cleanText(existing.role, contact.role),
        primary: existing.primary === true || contact.primary === true
      });
    });
    return order.map((key) => byKey.get(key)).filter(Boolean);
  }

  const isPlatformProjectId = (value) => /^(project|base)_/i.test(String(value || '').trim());

  const isGeneratedProjectTitle = (value) => {
    const text = cleanText(value).toLowerCase();
    return !text || text === 'project' || text === 'new project' || /^\d+$/.test(text) || /^(project|base|platform_project)_[a-z0-9_-]+$/i.test(text);
  };

  const firstProjectDisplayText = (...values) => {
    for (const value of values) {
      const text = cleanText(value);
      if (text && !isGeneratedProjectTitle(text)) return text;
    }
    return '';
  };

  const cleanMeasurementText = (...values) => {
    for (const value of values) {
      const text = cleanText(value);
      if (text && !isPlatformProjectId(text)) return text;
    }
    return '';
  };

  const measurementIdFromAssetUrl = (...values) => {
    for (const value of values) {
      const text = cleanText(value);
      if (!text) continue;
      const match = text.match(/\/projects\/([^/?#]+)/i);
      const id = match ? cleanMeasurementText(decodeURIComponent(match[1] || '')) : '';
      if (id) return id;
    }
    return '';
  };

  const isFirstMeasureCompleteStatus = (...values) => values
    .map((value) => cleanText(value).toLowerCase())
    .some((status) => status === 'completed' || status === 'complete');

  const parseReleaseHoldDate = (value) => {
    const text = cleanText(value);
    if (!text) return null;
    const hasExplicitZone = /[zZ]|[+-]\d\d:?\d\d$/.test(text);
    const isoish = text.includes('T') ? text : text.replace(' ', 'T');
    const parsed = Date.parse(hasExplicitZone ? isoish : `${isoish}Z`);
    return Number.isFinite(parsed) ? new Date(parsed) : null;
  };

  const reportReleaseHoldIsActive = (...sources) => sources.some((source) => {
    if (!source || typeof source !== 'object') return false;
    const raw = (source.raw && typeof source.raw === 'object') ? source.raw : {};
    const manifest = (source.manifest && typeof source.manifest === 'object')
      ? source.manifest
      : ((raw.manifest && typeof raw.manifest === 'object') ? raw.manifest : source);
    const delivery = (manifest.delivery && typeof manifest.delivery === 'object') ? manifest.delivery : {};
    const hold = (manifest.delivery_release_hold && typeof manifest.delivery_release_hold === 'object')
      ? manifest.delivery_release_hold
      : ((delivery.release_hold && typeof delivery.release_hold === 'object') ? delivery.release_hold : {});
    const status = cleanText(manifest.delivery_hold_status, hold.status).toLowerCase();
    if (status !== 'holding') return false;
    const scheduled = parseReleaseHoldDate(manifest.delivery_hold_scheduled_release_at || hold.scheduled_release_at || '');
    return !!scheduled && scheduled.getTime() > Date.now();
  });

  // A report held for its release window is shown exactly as it was just before (FM-383): it is held only once QA has
  // approved it, so the project's report status stays "awaiting_review" until the report is released, and no reader
  // of it can tell the report is finished.
  const customerReportStatus = (status, ...holdSources) => {
    const text = cleanText(status);
    return isFirstMeasureCompleteStatus(text) && reportReleaseHoldIsActive(...holdSources) ? 'awaiting_review' : text;
  };

  function projectMediaOptions(){
    return {
      orgId: cleanText(APP.userOrgId, APP.orgId, window.__APP?.userOrgId, window.__APP?.orgId),
      firstMeasureUrlBuilder: (path) => fmUrl(path),
      googleMapsApiKey: googleMapsApiKey(),
      width: 640
    };
  }

  function hydrateProjectMedia(project){
    if (!window.PlatformAPI?.projectMedia?.hydrateProjectPhotos) return project;
    return window.PlatformAPI.projectMedia.hydrateProjectPhotos(project || {}, projectMediaOptions());
  }

  function normalizeProjectRecord(project){
    const p = (project && typeof project === 'object') ? { ...project } : {};
    const cleanText = (value) => {
      if (value && typeof value === 'object') return '';
      const text = String(value ?? '').trim();
      if (!text) return '';
      const lowered = text.toLowerCase();
      if (lowered === 'n/a' || lowered === 'na' || lowered === 'none' || lowered === 'null' || lowered === 'undefined' || text === '-' || text === '\u2014') return '';
      return text;
    };
    const residentObj = (p.resident && typeof p.resident === 'object' && !Array.isArray(p.resident))
      ? p.resident
      : ((p.manifest?.resident && typeof p.manifest.resident === 'object' && !Array.isArray(p.manifest.resident)) ? p.manifest.resident : null);
    const contacts = contactCandidates(p);
    const primaryContact = contacts[0] || {};
    const residentName = cleanText(p.resident) || cleanText(p.resident_name) || cleanText(p.residentName) || cleanText(residentObj?.name) || cleanText(primaryContact.name);
    const residentEmail = cleanText(p.resident_email) || cleanText(p.residentEmail) || cleanText(residentObj?.email) || cleanText(primaryContact.email);
    const residentPhone = cleanText(p.resident_phone) || cleanText(p.residentPhone) || cleanText(residentObj?.phone) || cleanText(primaryContact.phone);
    const projectTitle = firstProjectDisplayText(p.title, p.project_title, p.project_name, p.projectName, p.name, p.address, p.customer_name, p.customerName, p.primary_contact_name, primaryContact.name);
    const releaseHeld = reportReleaseHoldIsActive(p, p.manifest, p.measurement_project, p.measurement);
    const statusComplete = !releaseHeld && isFirstMeasureCompleteStatus(p.status, p.measurement_project?.status, p.measurement?.status);
    const reportUrl = statusComplete ? (p.report_url || p.pdf_url || null) : null;
    return hydrateProjectMedia({
      ...p,
      contacts,
      title: projectTitle || 'New Project',
      project_title: projectTitle || 'New Project',
      resident: residentName,
      resident_email: residentEmail,
      resident_phone: residentPhone,
      issuer: p.issuer || p.owner || '',
      issuer_email: p.issuer_email || p.owner_email || '',
      report_url: reportUrl,
      pdf_url: reportUrl,
      has_report: !!(statusComplete && (p.has_report || reportUrl)),
    });
  }

  function normalizeFirstMeasureProjectRecord(project = {}){
    const normalized = normalizeProjectRecord(project);
    const measurement = (normalized.measurement_project && typeof normalized.measurement_project === 'object')
      ? normalized.measurement_project
      : ((normalized.measurement && typeof normalized.measurement === 'object') ? normalized.measurement : {});
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const measurementId = cleanMeasurementText(
      normalized.project_id,
      normalized.folder,
      normalized.measurement_project_id,
      measurement.id,
      measurement.project_id,
      measurement.folder,
      raw.id,
      raw.project_id,
      raw.folder,
      measurementIdFromAssetUrl(
        normalized.report_url,
        normalized.pdf_url,
        normalized.summary_url,
        normalized.xml_url,
        measurement.report_url,
        measurement.pdf_url,
        measurement.summary_url,
        measurement.xml_url,
        raw.report_url,
        raw.pdf_url,
        raw.summary_url,
        raw.xml_url
      )
    );
    if (!measurementId) return normalized;
    const nextMeasurement = {
      ...measurement,
      id: measurementId,
      project_id: measurementId,
      folder: cleanText(measurement.folder, normalized.folder, measurementId),
      raw: Object.keys(raw).length ? raw : normalized
    };
    return normalizeProjectRecord({
      ...normalized,
      id: projectIdFromMeasurement(nextMeasurement),
      platform_project_id: cleanText(normalized.platform_project_id),
      base_project_id: cleanText(normalized.base_project_id),
      measurement: nextMeasurement,
      measurement_project: nextMeasurement
    });
  }

  const projectDateMs = (project) => {
    const raw = String(
      project?.completed_at
      || project?.uploaded_at
      || project?.created_at
      || project?.queued_at
      || project?.updated_at
      || project?.measurement_project?.submitted_at
      || project?.measurement?.submitted_at
      || ''
    );
    if (!raw) return 0;
    const isoish = raw.includes('T') ? raw : raw.replace(' ', 'T');
    const withZone = (isoish.includes('Z') || isoish.includes('+')) ? isoish : `${isoish}Z`;
    const ts = Date.parse(withZone);
    return Number.isFinite(ts) ? ts : 0;
  };

  const measurementKeys = (measurement = {}) => [
    measurement?.id,
    measurement?.project_id,
    measurement?.folder,
    measurement?.measurement_project_id,
    measurement?.raw?.id,
    measurement?.raw?.project_id,
    measurement?.raw?.project?.id,
    measurement?.raw?.project?.project_id,
    measurement?.raw?.folder,
    measurementIdFromAssetUrl(
      measurement?.report_url,
      measurement?.pdf_url,
      measurement?.summary_url,
      measurement?.xml_url,
      measurement?.instant_url,
      measurement?.instant_pdf_url,
      measurement?.raw?.report_url,
      measurement?.raw?.pdf_url,
      measurement?.raw?.summary_url,
      measurement?.raw?.xml_url,
      measurement?.raw?.instant_url,
      measurement?.raw?.instant_pdf_url
    ),
  ].map((value) => String(value || '').trim()).filter(Boolean);

  const hashId = (value) => {
    const input = String(value || '');
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < input.length; i += 1) {
      const ch = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
  };

  const projectIdFromMeasurement = (measurement = {}) => {
    const key = measurementKeys(measurement)[0];
    if (key) return `project_${hashId(`firstmeasure:${key}`)}`;
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const manifest = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : {};
    const fallback = [
      cleanText(raw.address, raw.project_address, manifest.address, manifest.project_address, measurement.address, measurement.project_address),
      cleanText(raw.created_at, raw.queued_at, raw.submitted_at, raw.updated_at, measurement.submitted_at),
      cleanText(raw.status, measurement.status)
    ].join('|').toLowerCase();
    if (fallback.replace(/\|/g, '')) return `project_${hashId(`firstmeasure-fallback:${fallback}`)}`;
    return `project_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  };

  const projectMeasurementKeys = (project = {}) => {
    const measurement = (project?.measurement_project && typeof project.measurement_project === 'object')
      ? project.measurement_project
      : ((project?.measurement && typeof project.measurement === 'object') ? project.measurement : {});
    return [
      ...measurementKeys(measurement),
      project?.measurement_project_id,
      project?.project_id,
      project?.folder,
      measurementIdFromAssetUrl(
        project?.report_url,
        project?.pdf_url,
        project?.summary_url,
        project?.xml_url,
        project?.instant_url,
        project?.instant_pdf_url
      ),
      project?.id && !String(project.id).startsWith('project_') ? project.id : '',
  ].map((value) => cleanText(value)).filter((value) => value && !isPlatformProjectId(value));
  };

  const projectIdentityKey = (project = {}) => {
    const measurementKey = projectMeasurementKeys(project)[0];
    if (measurementKey) return `measurement:${measurementKey}`;
    const platformKey = cleanText(project.platform_project_id, project.base_project_id, project.id);
    if (platformKey) return `platform:${platformKey}`;
    const address = cleanText(project.address).toLowerCase();
    const date = cleanText(project.created_at, project.queued_at, project.updated_at, project.measurement_project?.submitted_at, project.measurement?.submitted_at);
    return `address:${address}|${date}`;
  };

  const dedupeProjectsByIdentity = (projects = []) => {
    const byKey = new Map();
    const order = [];
    (Array.isArray(projects) ? projects : []).forEach((project) => {
      const key = projectIdentityKey(project);
      if (!byKey.has(key)) order.push(key);
      const existing = byKey.get(key);
      if (!existing || projectDateMs(project) >= projectDateMs(existing)) byKey.set(key, project);
    });
    return order.map((key) => byKey.get(key)).filter(Boolean);
  };

  const remoteProjectFromDocument = (document) => {
    const data = document?.data && typeof document.data === 'object' ? document.data : null;
    if (!data) return null;
    const documentId = cleanText(document?.id);
    const platformId = cleanText(data.platform_project_id, data.base_project_id, documentId);
    const projectTitle = firstProjectDisplayText(data.title, data.project_title, data.project_name, data.projectName, data.name, data.address, data.customer_name, data.customerName, data.primary_contact_name);
    return {
      ...data,
      id: platformId || cleanText(data.id, documentId),
      platform_project_id: cleanText(data.platform_project_id, platformId),
      base_project_id: cleanText(data.base_project_id, platformId),
      title: projectTitle || 'New Project',
      project_title: projectTitle || 'New Project'
    };
  };

  const firstContact = (project = {}) => {
    const contact = contactCandidates(project)[0] || {};
    return {
      name: cleanText(contact.name),
      email: cleanText(contact.email),
      phone: cleanText(contact.phone),
    };
  };

  const platformProjectToViewerProject = (base = {}) => {
    const measurement = (base.measurement_project && typeof base.measurement_project === 'object')
      ? base.measurement_project
      : ((base.measurement && typeof base.measurement === 'object') ? base.measurement : {});
    const raw = (measurement.raw && typeof measurement.raw === 'object') ? measurement.raw : {};
    const measurementId = cleanMeasurementText(
      measurement.id,
      measurement.project_id,
      raw.id,
      raw.project_id,
      measurementIdFromAssetUrl(
        base.report_url,
        base.pdf_url,
        base.summary_url,
        base.xml_url,
        measurement.report_url,
        measurement.pdf_url,
        measurement.summary_url,
        measurement.xml_url,
        raw.report_url,
        raw.pdf_url,
        raw.summary_url,
        raw.xml_url
      )
    );
    const hasMeasurementOrder = !!measurementId;
    const contact = firstContact(base);
    const projectTitle = firstProjectDisplayText(base.title, base.project_title, base.project_name, base.projectName, base.name, raw.title, raw.project_title, raw.project_name, raw.name, base.address, raw.address, base.customer_name, base.customerName, base.primary_contact_name, contact.name);
    const display = {
      ...raw,
      ...base,
      id: base.id || measurementId,
      platform_project_id: base.id,
      platform_project: base,
      title: projectTitle || 'New Project',
      project_title: projectTitle || 'New Project',
      measurement,
      measurement_project: measurement,
      address: cleanText(base.address) || cleanText(raw.address),
      project_type: cleanText(base.project_type) || cleanText(raw.project_type) || 'residential',
      status: cleanText(measurement.status) || cleanText(raw.status) || (hasMeasurementOrder ? cleanText(base.status, base.workflow_state, 'queued') : cleanText(base.status)),
      report_mode: cleanText(measurement.report_mode) || cleanText(raw.report_mode) || 'full',
      instant_enabled: measurement.include_instant ?? raw.instant_enabled ?? false,
      measurement_system: measurement.measurement_system || raw.measurement_system || "imperial",
      report_language: measurement.report_language || raw.report_language || "en-US",
      include_gutter_measurements: measurement.include_gutters ?? raw.include_gutter_measurements ?? false,
      is_expedited: Boolean(measurement.is_expedited ?? raw.is_expedited ?? base.is_expedited),
      report_expedite_option: cleanText(measurement.report_expedite_option) || cleanText(raw.report_expedite_option) || cleanText(base.report_expedite_option),
      report_expedite_label: cleanText(measurement.report_expedite_label) || cleanText(raw.report_expedite_label) || cleanText(base.report_expedite_label),
      report_due_window_start: cleanText(measurement.report_due_window_start) || cleanText(raw.report_due_window_start) || cleanText(base.report_due_window_start),
      report_due_window_end: cleanText(measurement.report_due_window_end) || cleanText(raw.report_due_window_end) || cleanText(base.report_due_window_end),
      report_due_window_label: cleanText(measurement.report_due_window_label) || cleanText(raw.report_due_window_label) || cleanText(base.report_due_window_label),
      amount_charged: Number(measurement.amount_charged ?? raw.amount_charged ?? base.amount_charged ?? 0) || 0,
      created_at: cleanText(measurement.submitted_at) || cleanText(raw.created_at) || cleanText(base.created_at) || cleanText(base.updated_at),
      updated_at: cleanText(raw.updated_at) || cleanText(base.updated_at),
      project_notes: cleanText(base.project_notes) || cleanText(raw.project_notes),
      resident: contact.name || cleanText(raw.resident),
      resident_email: contact.email || cleanText(raw.resident_email),
      resident_phone: contact.phone || cleanText(raw.resident_phone),
    };
    if (!measurementId) {
      display.has_report = false;
      display.instant_enabled = false;
      display._detailHydrated = true;
    }
    return normalizeProjectRecord(display);
  };

  const platformProjectStatusGroup = (project = {}) => {
    const status = String(project.status || '').toLowerCase();
    if (status === 'rejected_no_coverage' || status === 'rejected') return 'rejected';
    if (status === 'cancelled') return 'cancelled';
    if (reportReleaseHoldIsActive(project, project.manifest, project.measurement_project, project.measurement)) return 'processing';
    if (isFirstMeasureCompleteStatus(project.status, project.measurement_project?.status, project.measurement?.status)) return 'ready';
    if (project.instant_enabled && String(project.report_mode || '').toLowerCase() === 'instant') return 'ready';
    if (isDraftPlatformProject(project)) return 'draft';
    if (!projectMeasurementKeys(project).length) return isDraftPlatformProject(project) ? 'draft' : 'project';
    const measurementStatus = cleanText(project.measurement_project?.status, project.measurement?.status, project.status, project.workflow_state).toLowerCase();
    if (['submitted', 'queued', 'ready', 'measurement_ordered'].includes(measurementStatus)) return 'processing';
    return 'processing';
  };

  const hasProjectProposals = (project = {}) => {
    if (Array.isArray(project.proposals) && project.proposals.length) return true;
    if (Array.isArray(project.proposal_ids) && project.proposal_ids.length) return true;
    if (cleanText(project.proposal_id, project.active_proposal_id)) return true;
    return cleanText(project.workflow_state).toLowerCase() === 'proposal_only';
  };

  const isSalesAppointmentEvent = (event = {}) => {
    const ids = [
      event.event_type_default_id,
      event.event_type_id,
      event.eventTypeId,
      event.type,
      event.kind,
      event.id
    ].map((value) => cleanText(value).toLowerCase());
    return ids.some((value) => value === 'sales_appointment' || value.includes('sales_appointment'));
  };

  const hasScheduledAppointment = (project = {}) => {
    const events = Array.isArray(project.events) ? project.events : [];
    return events.some((event) => {
      if (!event || typeof event !== 'object' || !isSalesAppointmentEvent(event)) return false;
      const status = cleanText(event.status, event.state).toLowerCase();
      return status !== 'cancelled' && status !== 'canceled' && status !== 'deleted';
    });
  };

  // Left out of the list only while nothing was ever written to it: PlatformAPI.projectContent (FM-374), the same
  // rule the projects viewer uses.
  function isDraftPlatformProject(project = {}){
    if (projectMeasurementKeys(project).length || hasProjectProposals(project) || hasScheduledAppointment(project)) return false;
    const content = window.PlatformAPI?.projectContent;
    return !!content && content.isEmptyDraft(project);
  }

  const projectMatchesSearch = (project, search) => {
    const query = cleanText(search).toLowerCase();
    if (!query) return true;
    const contactText = contactCandidates(project)
      .flatMap((contact) => [contact.name, contact.email, contact.phone])
      .map((value) => cleanText(value).toLowerCase())
      .filter(Boolean)
      .join(' ');
    const haystack = [
      project.address,
      project.resident,
      project.resident_email,
      project.resident_phone,
      project.customer_name,
      project.customer_email,
      project.customer_phone,
      project.primary_contact_name,
      project.primary_contact_email,
      project.primary_contact_phone,
      contactText,
      project.project_type,
      project.status,
      project.platform_project_id,
      project.id,
    ].map((value) => String(value || '').toLowerCase()).join(' ');
    return haystack.includes(query);
  };

  const paginateProjects = (projects, fields = {}) => {
    const page = Math.max(1, Number(fields.page || 1));
    const requestedLimit = Number(fields.limit ?? 30);
    const wantsAll = Number.isFinite(requestedLimit) && requestedLimit === 0;
    const limit = wantsAll ? 0 : Math.max(1, Number(fields.limit || 30));
    const statusFilter = String(fields.status_filter || 'all').toLowerCase();
    const hideDrafts = fields.hide_drafts === true || fields.hide_drafts === 1 || String(fields.hide_drafts || '').toLowerCase() === '1' || String(fields.hide_drafts || '').toLowerCase() === 'true';
    const search = fields.search || '';
    const filtered = projects
      .filter((project) => !hideDrafts || !isDraftPlatformProject(project))
      .filter((project) => statusFilter === 'all' || platformProjectStatusGroup(project) === statusFilter)
      .filter((project) => projectMatchesSearch(project, search))
      .sort((a, b) => projectDateMs(b) - projectDateMs(a));
    const totalCount = filtered.length;
    const totalPages = wantsAll ? 1 : Math.max(1, Math.ceil(totalCount / limit));
    const safePage = Math.min(page, totalPages);
    const start = wantsAll ? 0 : (safePage - 1) * limit;
    return {
      projects: wantsAll ? filtered : filtered.slice(start, start + limit),
      platform_total_count: projects.length,
      unfiltered_count: projects.length,
      pagination: {
        current_page: safePage,
        page: safePage,
        limit: wantsAll ? 0 : limit,
        total_count: totalCount,
        total_pages: totalPages,
      }
    };
  };

  async function projectPageFromCandidates(projects = [], fields = {}, options = {}) {
    const page = paginateProjects(projects, fields);
    if (options.hydrateDetails === false) return page;
    const ids = [...new Set(page.projects.map(project => cleanMeasurementText(project?.measurement_project?.id, project?.measurement?.id, project?.id))
      .filter(id => id && !page.projects.some(project => cleanText(project.platform_project_id) === id)))];
    const summaries = new Map();
    for (let offset = 0; offset < ids.length; offset += 100) {
      const response = await refreshFirstMeasurePage({ actor: currentActor(), filter: 'org', page: 1, limit: 100,
        include_all: true, include_instant_only: true, summary_ids: ids.slice(offset, offset + 100).sort() });
      for (const row of response.projects || []) if (row.project?.summary_only) summaries.set(String(row.id), row.project);
    }
    // The summaries the batch left out are read one by one below; a list of them goes out as a few combined reads.
    readFirstMeasureSummariesTogether([...new Set(page.projects.map((project) => {
      const id = firstMeasureIdOfProject(project);
      return id && id !== cleanText(project.platform_project_id) && !summaries.has(id) ? id : '';
    }).filter(Boolean))]);
    page.projects = await Promise.all(page.projects.map((project) => hydratePlatformProjectFromFirstMeasure(project, { summaryOnly: true, summaries })));
    return page;
  }

  const firstMeasureSummaryCache = new Map();
  const firstMeasureSummaryPath = (id, prior) => `projects/${encodeURIComponent(id)}?view=portal-card${prior?.project?.revision ? '&revision=' + encodeURIComponent(prior.project.revision) : ''}`;
  /**
   * Announces the summary reads a list is about to make, so they travel as combined reads of 20
   * (docs/architecture/shared-reads.md). Each read is still made, and answered, as itself.
   */
  function readFirstMeasureSummariesTogether(ids) {
    const together = window.PlatformAPI?.readTogether, fm = window.FirstMeasureAPI;
    if (typeof together !== 'function' || typeof fm?.url !== 'function' || ids.length < 2) return;
    const actor = currentActor(), paths = [];
    for (const id of ids) {
      try {
        const url = new URL(fm.url(firstMeasureSummaryPath(id, firstMeasureSummaryCache.get(JSON.stringify([actor, id])))), location.href);
        if (url.origin === location.origin) paths.push(url.pathname + url.search);
      } catch (_) { /* read on its own */ }
    }
    for (let offset = 0; offset < paths.length; offset += 20) void together(paths.slice(offset, offset + 20));
  }
  async function readFirstMeasureSummary(id) {
    const actor = currentActor();
    const key = JSON.stringify([actor, id]);
    const prior = firstMeasureSummaryCache.get(key);
    let data;
    try { data = await fmJson(firstMeasureSummaryPath(id, prior)); }
    catch (error) { firstMeasureSummaryCache.delete(key); throw error; }
    if (data?.unchanged && prior) return prior;
    firstMeasureSummaryCache.delete(key); firstMeasureSummaryCache.set(key, data);
    while (firstMeasureSummaryCache.size > 500) firstMeasureSummaryCache.delete(firstMeasureSummaryCache.keys().next().value);
    return data;
  }

  function firstMeasureIdOfProject(project = {}){
    return cleanMeasurementText(
      project?.measurement_project?.id,
      project?.measurement?.id,
      project?.id,
      measurementIdFromAssetUrl(
        project?.report_url,
        project?.pdf_url,
        project?.summary_url,
        project?.xml_url,
        project?.measurement_project?.report_url,
        project?.measurement_project?.pdf_url,
        project?.measurement_project?.summary_url,
        project?.measurement_project?.xml_url,
        project?.measurement?.report_url,
        project?.measurement?.pdf_url,
        project?.measurement?.summary_url,
        project?.measurement?.xml_url
      )
    );
  }

  async function hydratePlatformProjectFromFirstMeasure(project = {}, options = {}){
    const measurementId = firstMeasureIdOfProject(project);
    if (!measurementId || measurementId === cleanText(project.platform_project_id)) return project;
    try {
      // The batched summary omits some ids (visibility filters, Full House ids); those read their own
      // summary so an old order never keeps the status it had when it was placed.
      const batched = options.summaries?.get(measurementId);
      const data = batched ? { project: batched }
        : (options.summaries || options.summaryOnly) ? await readFirstMeasureSummary(measurementId) : await fmJson(`projects/${encodeURIComponent(measurementId)}`);
      const fmProject = data?.project && typeof data.project === 'object' ? data.project : {};
      const manifest = fmProject?.manifest && typeof fmProject.manifest === 'object' ? fmProject.manifest : {};
      const files = Array.isArray(fmProject.files) ? fmProject.files : [];
      const summaryOnly = fmProject.summary_only === true;
      const names = new Set(files.map((file) => String(file?.name || '')));
      const releaseHeld = reportReleaseHoldIsActive(manifest, fmProject, project);
      const isComplete = !releaseHeld && isFirstMeasureCompleteStatus(fmProject.status, manifest.status, project.status);
      const hasReportPdf = isComplete && (summaryOnly ? fmProject.artifact_flags?.has_report_pdf === true : (names.has('Report.pdf') || names.has('report.pdf')));
      const hasSummaryPdf = isComplete && (summaryOnly ? fmProject.artifact_flags?.has_summary_pdf === true : names.has('Summary.pdf'));
      const firstMeasureRejection = firstMeasureRejectionMetadata({ ...fmProject, ...manifest }, project);
      const measurementRejection = firstMeasureRejectionMetadata({ ...fmProject, ...manifest }, project.measurement || {});
      const measurementProjectRejection = firstMeasureRejectionMetadata({ ...fmProject, ...manifest }, project.measurement_project || {});
      return normalizeProjectRecord({
        ...project,
        ...manifest,
        ...firstMeasureRejection,
        id: cleanText(project.platform_project_id, project.id) || measurementId,
        platform_project_id: project.platform_project_id,
        platform_project: project.platform_project,
        measurement: project.measurement,
        measurement_project: project.measurement_project,
        status: customerReportStatus(cleanText(fmProject.status, manifest.status, project.status), manifest, fmProject),
        is_expedited: Boolean(manifest.is_expedited ?? project.is_expedited),
        report_expedite_option: cleanText(manifest.report_expedite_option, project.report_expedite_option),
        report_expedite_label: cleanText(manifest.report_expedite_label, project.report_expedite_label),
        report_due_window_start: cleanText(manifest.report_due_window_start, project.report_due_window_start),
        report_due_window_end: cleanText(manifest.report_due_window_end, project.report_due_window_end),
        report_due_window_label: cleanText(manifest.report_due_window_label, project.report_due_window_label),
        amount_charged: Number(manifest.amount_charged ?? project.amount_charged ?? 0) || 0,
        include_weather_report: Boolean(manifest.include_weather_report ?? project.include_weather_report ?? project.weather_report_id),
        weather_report_tier: cleanText(manifest.weather_report_tier, project.weather_report_tier, 'history'),
        weather_report_id: cleanText(manifest.weather_report_id, project.weather_report_id),
        weather_report_pdf_url: cleanText(manifest.weather_report_pdf_url, project.weather_report_pdf_url),
        weather_report_status: cleanText(manifest.weather_report_status, project.weather_report_status),
        weather_report_error: cleanText(manifest.weather_report_error, project.weather_report_error),
        weather_report_generated_at: cleanText(manifest.weather_report_generated_at, project.weather_report_generated_at),
        measurement: {
          ...(project.measurement || {}),
          ...measurementRejection,
          is_expedited: Boolean(manifest.is_expedited ?? project.measurement?.is_expedited ?? project.is_expedited),
          report_expedite_option: cleanText(manifest.report_expedite_option, project.measurement?.report_expedite_option),
          report_expedite_label: cleanText(manifest.report_expedite_label, project.measurement?.report_expedite_label),
          report_due_window_start: cleanText(manifest.report_due_window_start, project.measurement?.report_due_window_start),
          report_due_window_end: cleanText(manifest.report_due_window_end, project.measurement?.report_due_window_end),
          report_due_window_label: cleanText(manifest.report_due_window_label, project.measurement?.report_due_window_label),
          amount_charged: Number(manifest.amount_charged ?? project.measurement?.amount_charged ?? 0) || 0,
          include_weather_report: Boolean(manifest.include_weather_report ?? project.measurement?.include_weather_report ?? project.include_weather_report ?? manifest.weather_report_id),
          weather_report_tier: cleanText(manifest.weather_report_tier, project.measurement?.weather_report_tier, 'history'),
          weather_report_id: cleanText(manifest.weather_report_id, project.measurement?.weather_report_id),
          weather_report_pdf_url: cleanText(manifest.weather_report_pdf_url, project.measurement?.weather_report_pdf_url),
          weather_report_status: cleanText(manifest.weather_report_status, project.measurement?.weather_report_status),
          weather_report_error: cleanText(manifest.weather_report_error, project.measurement?.weather_report_error),
          weather_report_generated_at: cleanText(manifest.weather_report_generated_at, project.measurement?.weather_report_generated_at),
        },
        measurement_project: {
          ...(project.measurement_project || {}),
          ...measurementProjectRejection,
          is_expedited: Boolean(manifest.is_expedited ?? project.measurement_project?.is_expedited ?? project.is_expedited),
          report_expedite_option: cleanText(manifest.report_expedite_option, project.measurement_project?.report_expedite_option),
          report_expedite_label: cleanText(manifest.report_expedite_label, project.measurement_project?.report_expedite_label),
          report_due_window_start: cleanText(manifest.report_due_window_start, project.measurement_project?.report_due_window_start),
          report_due_window_end: cleanText(manifest.report_due_window_end, project.measurement_project?.report_due_window_end),
          report_due_window_label: cleanText(manifest.report_due_window_label, project.measurement_project?.report_due_window_label),
          amount_charged: Number(manifest.amount_charged ?? project.measurement_project?.amount_charged ?? 0) || 0,
          include_weather_report: Boolean(manifest.include_weather_report ?? project.measurement_project?.include_weather_report ?? project.include_weather_report ?? manifest.weather_report_id),
          weather_report_tier: cleanText(manifest.weather_report_tier, project.measurement_project?.weather_report_tier, 'history'),
          weather_report_id: cleanText(manifest.weather_report_id, project.measurement_project?.weather_report_id),
          weather_report_pdf_url: cleanText(manifest.weather_report_pdf_url, project.measurement_project?.weather_report_pdf_url),
          weather_report_status: cleanText(manifest.weather_report_status, project.measurement_project?.weather_report_status),
          weather_report_error: cleanText(manifest.weather_report_error, project.measurement_project?.weather_report_error),
          weather_report_generated_at: cleanText(manifest.weather_report_generated_at, project.measurement_project?.weather_report_generated_at),
        },
        created_at: cleanText(manifest.created_at, fmProject.created_at, project.created_at),
        updated_at: cleanText(manifest.updated_at, fmProject.updated_at, project.updated_at),
        uploaded_at: cleanText(manifest.uploaded_at, fmProject.uploaded_at, project.uploaded_at),
        completed_at: cleanText(manifest.completed_at, fmProject.completed_at, project.completed_at),
        has_report: !!(isComplete && (project.has_report || hasReportPdf)),
        report_url: isComplete ? (project.report_url || project.pdf_url || (hasReportPdf ? fmUrl(`projects/${encodeURIComponent(measurementId)}/artifacts/Report.pdf`) : null)) : null,
        summary_url: isComplete ? (project.summary_url || (hasSummaryPdf ? fmUrl(`projects/${encodeURIComponent(measurementId)}/artifacts/Summary.pdf`) : null)) : null,
        xml_url: project.xml_url || ((summaryOnly ? fmProject.artifact_flags?.has_model_data === true : names.has('model_data.xml')) ? fmUrl(`projects/${encodeURIComponent(measurementId)}/artifacts/model_data.xml`) : null),
        _measurementRevision: fmProject.revision || null,
        _summaryHydrated: summaryOnly,
        _detailHydrated: !summaryOnly,
      });
    } catch (error) {
      return project;
    }
  }

  async function listPlatformProjectCandidates(){
    const orgId = cleanText(APP.userOrgId || APP.orgId);
    if (!orgId) return null;
    const result = await window.PlatformAPI.projects.list(orgId);
    const docs = Array.isArray(result?.documents) ? result.documents : [];
    return dedupeProjectsByIdentity(docs.map(remoteProjectFromDocument).filter(Boolean))
      .map(platformProjectToViewerProject);
  }

  async function listPlatformProjects(fields = {}){
    const projects = await listPlatformProjectCandidates();
    return await projectPageFromCandidates(projects || [], fields);
  }

  /* The project list, a page at a time (docs/architecture/paged-lists.md). The server filters (search, drafts),
   * orders (newest first) and cuts by the same rules as paginateProjects below, and sends cards: a project without
   * the parts of its measurement record that no list shows. A company whose projects fit in one page gets the
   * same rows in the same order as when the whole list was read. */
  const PROJECT_LIST_FIRST_PAGE = 200;
  const PROJECT_LIST_NEXT_PAGE = 500;
  const viewerProjectsFromDocuments = (documents) => dedupeProjectsByIdentity((Array.isArray(documents) ? documents : [])
    .map(remoteProjectFromDocument).filter(Boolean)).map(platformProjectToViewerProject);
  async function readPlatformProjectPage(fields, options = {}){
    const orgId = cleanText(APP.userOrgId || APP.orgId);
    if (!orgId) return null;
    const projects = window.PlatformAPI.projects;
    // A server from before paged lists answers every project, with no `paged`: the caller then works as it used to.
    const result = typeof projects.listPage === 'function'
      ? await projects.listPage(orgId, { ...options, search: fields.search || '', hideDrafts: truthyField(fields.hide_drafts), count: true, card: true })
      : await projects.list(orgId);
    if (!result?.paged) return { whole: true, projects: viewerProjectsFromDocuments(result?.documents) };
    return {
      projects: viewerProjectsFromDocuments(result.documents), next: result.next || '',
      total: Number(result.total) || 0, unfiltered: Number(result.unfiltered ?? result.total) || 0
    };
  }
  /**
   * What `list_projects` answers from the platform: `{ candidates, client }` when this page still has to filter and
   * cut them itself, else `{ candidates, pagination, unfiltered }` for rows the server already filtered and cut.
   * fields.limit 0 asks for every project: all of them, read page after page, unless `progressive` (or `after`)
   * asks for one page and the position of the next (`pagination.next`). fields.ids re-reads only those projects.
   */
  async function platformProjectListPage(fields = {}, everything = false){
    const statusFilter = String(fields.status_filter || 'all').toLowerCase();
    const requestedLimit = Number(fields.limit ?? 30);
    const wantsAll = Number.isFinite(requestedLimit) && requestedLimit === 0;
    if (everything || statusFilter !== 'all') {
      // Merged with FirstMeasure's own list, or filtered by a status the server has no key for: every project.
      const candidates = [];
      for (let after = '';;) {
        const page = await readPlatformProjectPage({}, { limit: PROJECT_LIST_NEXT_PAGE, after });
        if (!page) return null;
        candidates.push(...page.projects);
        if (page.whole || !page.next) return { candidates, client: true };
        after = page.next;
      }
    }
    if (Array.isArray(fields.ids)) {
      const page = await readPlatformProjectPage(fields, { limit: PROJECT_LIST_NEXT_PAGE, ids: fields.ids });
      if (!page) return null;
      if (page.whole) return { candidates: page.projects.filter((project) => fields.ids.includes(project.platform_project_id)), client: true };
      return { candidates: page.projects, unfiltered: page.unfiltered, pagination: { current_page: 1, page: 1, limit: 0, total_count: page.projects.length, total_pages: 1 } };
    }
    if (!wantsAll) {
      const limit = Math.max(1, Number(fields.limit || 30));
      let number = Math.max(1, Number(fields.page || 1));
      let page = await readPlatformProjectPage(fields, { limit, page: number });
      if (!page) return null;
      if (page.whole) return { candidates: page.projects, client: true };
      const totalPages = Math.max(1, Math.ceil(page.total / limit));
      if (number > totalPages) {
        number = totalPages;
        page = await readPlatformProjectPage(fields, { limit, page: number });
        if (!page || page.whole) return page ? { candidates: page.projects, client: true } : null;
      }
      return { candidates: page.projects, unfiltered: page.unfiltered,
        pagination: { current_page: number, page: number, limit, total_count: page.total, total_pages: totalPages } };
    }
    const onePage = truthyField(fields.progressive) || !!fields.after;
    const candidates = [];
    let after = cleanText(fields.after), total = 0, unfiltered = 0;
    for (let first = true;; first = false) {
      const page = await readPlatformProjectPage(fields, { limit: first && !after ? PROJECT_LIST_FIRST_PAGE : PROJECT_LIST_NEXT_PAGE, after });
      if (!page) return null;
      if (page.whole) return { candidates: page.projects, client: true };
      candidates.push(...page.projects);
      total = page.total; unfiltered = page.unfiltered; after = page.next;
      if (!after || onePage) break;
    }
    return { candidates, unfiltered,
      pagination: { current_page: 1, page: 1, limit: 0, total_count: total, total_pages: 1, ...(after ? { next: after } : {}) } };
  }

  async function existingPlatformProjectsByMeasurementKey(){
    const orgId = cleanText(APP.userOrgId || APP.orgId);
    const byKey = new Map();
    if (!orgId) return byKey;
    try {
      const result = await window.PlatformAPI.projects.list(orgId);
      const docs = Array.isArray(result?.documents) ? result.documents : [];
      docs.map(remoteProjectFromDocument).filter(Boolean).forEach((project) => {
        [...projectMeasurementKeys(project), ...(project.previous_measurement_ids || [])].forEach((key) => {
          if (!byKey.has(key)) byKey.set(key, project);
        });
      });
    } catch (error) {}
    return byKey;
  }

  function firstMeasureSyncStatus(project = {}){
    return customerReportStatus(cleanText(project.status, project.measurement_project?.status, project.measurement?.status), project).toLowerCase();
  }

  function platformSyncStatus(project = {}){
    return cleanText(project.measurement_project?.status, project.measurement?.status, project.status).toLowerCase();
  }

  function platformProjectNeedsFirstMeasureSync(existingProject = {}, firstMeasureProject = {}){
    const firstMeasureStatus = firstMeasureSyncStatus(firstMeasureProject);
    if (!firstMeasureStatus) return false;
    if (firstMeasureStatus !== platformSyncStatus(existingProject)) return true;
    const existingMeasurement = existingProject.measurement_project || existingProject.measurement || {};
    const firstMeasureHeld = reportReleaseHoldIsActive(firstMeasureProject);
    const existingHeld = reportReleaseHoldIsActive(existingProject, existingMeasurement);
    const existingReportUrl = cleanText(existingProject.report_url, existingProject.pdf_url, existingMeasurement.report_url, existingMeasurement.pdf_url);
    if (firstMeasureHeld !== existingHeld) return true;
    if (firstMeasureHeld && (existingProject.has_report || existingReportUrl)) return true;
    const hasFirstMeasureRejection = ['rejected', 'rejected_no_coverage'].includes(firstMeasureStatus)
      || !!cleanText(firstMeasureProject.rejection_reason, firstMeasureProject.customer_rejection_message);
    if (hasFirstMeasureRejection) {
      const firstRejection = firstMeasureRejectionMetadata(firstMeasureProject);
      const existingRejection = firstMeasureRejectionMetadata(existingProject, existingMeasurement);
      for (const key of ['rejection_reason', 'customer_rejection_message', 'reorder_url', 'refund_reason', 'refund_at']) {
        if (firstRejection[key] && firstRejection[key] !== existingRejection[key]) return true;
      }
      if (firstRejection.refund_issued !== existingRejection.refund_issued) return true;
      if (firstRejection.refund_pending !== existingRejection.refund_pending) return true;
      if (firstRejection.refund_amount !== existingRejection.refund_amount) return true;
    }
    const firstMeasureReportUrl = cleanText(firstMeasureProject.report_url, firstMeasureProject.pdf_url);
    if (firstMeasureReportUrl && firstMeasureReportUrl !== existingReportUrl) return true;
    const firstMeasureSummaryUrl = cleanText(firstMeasureProject.summary_url);
    const existingSummaryUrl = cleanText(existingProject.summary_url, existingMeasurement.summary_url);
    if (firstMeasureSummaryUrl && firstMeasureSummaryUrl !== existingSummaryUrl) return true;
    const firstMeasureCompletedAt = cleanText(firstMeasureProject.completed_at);
    const existingCompletedAt = cleanText(existingProject.completed_at, existingMeasurement.completed_at);
    if (firstMeasureCompletedAt && firstMeasureCompletedAt !== existingCompletedAt) return true;
    return false;
  }

  function platformProjectFromFirstMeasure(project = {}, existingProject = {}){
    const measurementId = cleanMeasurementText(
      project.id,
      project.project_id,
      project.folder,
      measurementIdFromAssetUrl(project.report_url, project.pdf_url, project.summary_url, project.xml_url)
    );
    if (!measurementId) return null;
    const existingMeasurement = existingProject.measurement_project || existingProject.measurement || {};
    const rejectionMeta = firstMeasureRejectionMetadata(project, existingProject);
    const measurementRejectionMeta = firstMeasureRejectionMetadata(project, existingMeasurement);
    const measurement = {
      ...existingMeasurement,
      ...measurementRejectionMeta,
      id: measurementId,
      project_id: measurementId,
      folder: cleanMeasurementText(project.folder, measurementId),
      status: customerReportStatus(cleanText(project.status, 'queued'), project),
      report_mode: cleanText(project.report_mode, project.instant_enabled ? 'both' : 'full'),
      measurement_system: project.measurement_system || "imperial",
      report_language: project.report_language || "en-US",
      include_gutters: project.include_gutter_measurements === true || project.include_gutter_measurements === 1 || project.include_gutter_measurements === '1',
      include_instant: !!project.instant_enabled || String(project.report_mode || '').trim().toLowerCase() === 'both',
      is_expedited: !!project.is_expedited,
      report_expedite_option: cleanText(project.report_expedite_option),
      report_expedite_label: cleanText(project.report_expedite_label),
      report_due_window_start: cleanText(project.report_due_window_start),
      report_due_window_end: cleanText(project.report_due_window_end),
      report_due_window_label: cleanText(project.report_due_window_label),
      amount_charged: Number(project.amount_charged ?? 0) || 0,
      submitted_at: cleanText(project.created_at, project.queued_at, project.submitted_at),
      completed_at: cleanText(project.completed_at),
      report_url: cleanText(project.report_url, project.pdf_url),
      pdf_url: cleanText(project.report_url, project.pdf_url),
      summary_url: cleanText(project.summary_url),
      xml_url: cleanText(project.xml_url),
      raw: project,
    };
    const contacts = [];
    const residentObj = project.resident && typeof project.resident === 'object' && !Array.isArray(project.resident) ? project.resident : {};
    const contact = {
      name: cleanText(typeof project.resident === 'string' ? project.resident : '', project.resident_name, project.residentName, residentObj.name),
      phone: cleanText(project.resident_phone, project.residentPhone, residentObj.phone),
      email: cleanText(project.resident_email, project.residentEmail, residentObj.email),
    };
    if (contact.name || contact.phone || contact.email) contacts.push(contact);
    const baseId = cleanText(existingProject.platform_project_id, existingProject.base_project_id, existingProject.id) || projectIdFromMeasurement(measurement);
    const releaseHeld = reportReleaseHoldIsActive(project, existingProject, measurement, existingMeasurement);
    const isComplete = !releaseHeld && isFirstMeasureCompleteStatus(measurement.status);
    const reportUrl = isComplete ? cleanText(project.report_url, project.pdf_url, existingProject.report_url, existingProject.pdf_url) : '';
    const summaryUrl = isComplete ? cleanText(project.summary_url, existingProject.summary_url) : '';
    measurement.report_url = reportUrl;
    measurement.pdf_url = reportUrl;
    measurement.summary_url = summaryUrl;
    const base = {
      ...existingProject,
      ...rejectionMeta,
      id: baseId,
      platform_project_id: cleanText(existingProject.platform_project_id, baseId),
      base_project_id: cleanText(existingProject.base_project_id, baseId),
      address: cleanText(project.address),
      project_type: cleanText(project.project_type, existingProject.project_type, 'residential'),
      status: measurement.status,
      contacts: contacts.length ? contacts : (Array.isArray(existingProject.contacts) ? existingProject.contacts : []),
      project_notes: cleanText(project.project_notes, existingProject.project_notes),
      photos: Array.isArray(existingProject.photos) ? existingProject.photos : [],
      workflow_state: cleanText(existingProject.workflow_state, 'measurement_ordered'),
      measurement,
      measurement_project: measurement,
      has_report: !!(isComplete && (project.has_report || existingProject.has_report || reportUrl)),
      report_url: reportUrl || null,
      pdf_url: reportUrl || null,
      summary_url: summaryUrl || null,
      xml_url: cleanText(project.xml_url) || null,
      created_at: cleanText(project.created_at, project.queued_at, project.submitted_at, existingProject.created_at),
      queued_at: cleanText(project.queued_at, existingProject.queued_at),
      uploaded_at: cleanText(project.uploaded_at, existingProject.uploaded_at),
      completed_at: cleanText(project.completed_at, existingProject.completed_at),
      updated_at: new Date().toISOString(),
    };
    return base;
  }

  // Platform projects exist only with expanded platform access. Without it the projects API refuses
  // these writes, so FirstMeasure orders are listed directly instead of mirrored.
  function platformExpandedAccess(){
    const capabilities = window.Portal?.capabilities || window.PlatformAPI?.capabilities;
    if (capabilities?.current?.()) return capabilities.value?.('platform.expanded_access', false) === true;
    return APP.platformExpandedAssets === true;
  }
  window.Portal.platformExpandedAccess = platformExpandedAccess;

  async function savePlatformProjectFromFirstMeasure(project = {}, existingProject = {}){
    if (!platformExpandedAccess()) return null;
    const orgId = cleanText(APP.userOrgId || APP.orgId);
    if (!orgId) return null;
    const base = platformProjectFromFirstMeasure(project, existingProject);
    if (!base) return null;
    await window.PlatformAPI.projects.save(orgId, base.id, base, {
      source: 'firstmeasure_compat_import',
      measurement_keys: measurementKeys(base.measurement),
    });
    // The order's resident becomes the project's contact through the contacts API, only
    // while the project has none (docs/architecture/contacts.md).
    const existingContacts = Array.isArray(existingProject.contacts) ? existingProject.contacts : [];
    if (!existingContacts.length && base.contacts.length && window.PlatformAPI.contacts?.setProjectContacts) {
      await window.PlatformAPI.contacts.setProjectContacts(orgId, base.id, base.contacts.map((contact, index) => ({ ...contact, primary: index === 0 })));
    }
    return base;
  }

  const firstMeasureRefreshPages = new Map();
  const firstMeasureRefreshPending = new Map();
  async function refreshFirstMeasurePage(payload) {
    const key = JSON.stringify(payload);
    if (firstMeasureRefreshPending.has(key)) return firstMeasureRefreshPending.get(key);
    const pending = (async () => {
      const prior = firstMeasureRefreshPages.get(key);
      const data = await fmPost('projects/list', { ...payload, refresh: true, cursor: prior?.cursor });
      if (!data?.refresh) return data; // Compatible with a rolling deployment.
      const delta = data.refresh;
      const rows = new Map(delta.reset ? [] : (prior?.rows || []));
      for (const id of delta.removed || []) rows.delete(id);
      for (const row of delta.projects || []) rows.set(String(row.id), row);
      const projects = (delta.order || []).map(id => rows.get(String(id))).filter(Boolean);
      if (projects.length !== (delta.order || []).length) {
        firstMeasureRefreshPages.delete(key);
        throw new Error('Incomplete project refresh; a fresh snapshot is required.');
      }
      firstMeasureRefreshPages.delete(key);
      firstMeasureRefreshPages.set(key, { cursor: delta.cursor, rows: [...rows] });
      while (firstMeasureRefreshPages.size > 100) firstMeasureRefreshPages.delete(firstMeasureRefreshPages.keys().next().value);
      return { ...data, projects };
    })();
    firstMeasureRefreshPending.set(key, pending);
    try { return await pending; } finally { firstMeasureRefreshPending.delete(key); }
  }

  async function listFirstMeasureProjectCandidates(fields = {}){
    const actor = currentActor();
    const requestedFilter = String(fields.filter || 'org');
    const collected = [];
    const collect = async (filter) => {
      const pageLimit = 200;
      const maxPages = Math.max(1, Math.min(250, Number(fields.max_pages || 250) || 250));
      let page = 1;
      let totalPages = 1;
      while (page <= totalPages && page <= maxPages) {
        const payload = {
          filter,
          page,
          limit: pageLimit,
          include_all: true,
          actor
        };
        if (fields.search) payload.search = String(fields.search);
        if (fields.status_filter) payload.status_filter = String(fields.status_filter);
        if (fields.include_instant_only != null) payload.include_instant_only = String(fields.include_instant_only);
        const data = await refreshFirstMeasurePage(payload);
        const batch = Array.isArray(data?.projects) ? data.projects : [];
        collected.push(...batch);
        const pagination = data && typeof data.pagination === 'object' ? data.pagination : {};
        const reportedTotalPages = Number(pagination.total_pages || 0) || 0;
        if (reportedTotalPages > 0) {
          totalPages = reportedTotalPages;
        } else {
          const totalCount = Number(pagination.total_count || data?.total_count || 0) || 0;
          totalPages = totalCount > 0 ? Math.ceil(totalCount / pageLimit) : page;
        }
        if (!batch.length || page >= totalPages) break;
        page += 1;
      }
    };
    await collect(requestedFilter);
    if (requestedFilter === 'org' && actor.email) {
      await collect('mine');
    }
    const projects = dedupeProjectsByIdentity(collected.map(normalizeFirstMeasureProjectRecord));
    if (projects.length) {
      const existingByMeasurementKey = await existingPlatformProjectsByMeasurementKey();
      projects.forEach((project) => {
        const existingProject = projectMeasurementKeys(project)
          .map((key) => existingByMeasurementKey.get(key))
          .find(Boolean);
        if (existingProject) {
          // A canceled/replaced report remains history of this project. It must
          // never overwrite the current measurement or reappear as a new project.
          const currentKeys = new Set(measurementKeys(existingProject.measurement_project || existingProject.measurement || {}));
          if (!projectMeasurementKeys(project).some((key) => currentKeys.has(key))) return;
          if (platformProjectNeedsFirstMeasureSync(existingProject, project)) {
            savePlatformProjectFromFirstMeasure(project, existingProject).catch((error) => console.warn('FirstMeasure project sync failed', error));
          }
          return;
        }
        savePlatformProjectFromFirstMeasure(project).catch((error) => console.warn('FirstMeasure project import failed', error));
      });
    }
    return projects;
  }

  // The listed order a project id names: the board's project id, or the order's own id from a link.
  window.Portal.firstMeasureOrderForProject = async (projectId) => {
    const id = cleanText(projectId);
    if (!id) return null;
    const orders = await listFirstMeasureProjectCandidates({ max_pages: 5 });
    return orders.find((order) => cleanText(order.id) === id || projectMeasurementKeys(order).includes(id)) || null;
  };

  const withTimeout = (promise, timeoutMs, fallback = null) => new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, timeoutMs);
    Promise.resolve(promise)
      .then((value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(fallback);
      });
  });

  function truthyField(value){
    const text = String(value ?? '').trim().toLowerCase();
    return text === '1' || text === 'true' || text === 'yes' || text === 'on';
  }

  let firstMeasureSupplementPending = null;
  let firstMeasureSupplementStartedAt = 0;
  function warmFirstMeasureProjectImport(fields = {}){
    const now = Date.now();
    if (firstMeasureSupplementPending || now - firstMeasureSupplementStartedAt < 120000) return;
    firstMeasureSupplementStartedAt = now;
    firstMeasureSupplementPending = listFirstMeasureProjectCandidates({ ...fields, max_pages: 5 })
      .catch((error) => console.warn('FirstMeasure project supplement failed', error))
      .finally(() => { firstMeasureSupplementPending = null; });
  }

  async function listFirstMeasureProjectPage(fields = {}){
    const projects = await listFirstMeasureProjectCandidates(fields);
    const page = await projectPageFromCandidates(projects, fields);
    page.import_source = 'firstmeasure';
    return page;
  }

  async function routeProjectAction(action, fields = {}){
    const actor = currentActor();

    if (action === 'submit_report_rework_request') {
      const data = await platformJson('portal-action', {
        method: 'POST',
        body: {
          ...fields,
          action,
          actor,
          actor_email: actor.email || APP.userEmail || '',
          actor_name: actor.name || APP.userName || '',
          actor_org_id: actor.organization_id || APP.userOrgId || '',
          actor_team_id: actor.team_id || APP.userTeamId || APP.userBranchId || ''
        }
      });
      return { res: { ok: true, status: 200 }, data };
    }

    if (!actor.email) return null;

    if (action === 'list_projects') {
      const includeFirstMeasure = truthyField(fields.include_firstmeasure) || truthyField(fields.duplicate_check);
      const platformPage = platformExpandedAccess() ? await platformProjectListPage(fields, includeFirstMeasure).catch((error) => {
        console.warn('Platform project list failed; falling back to FirstMeasure', error);
        return null;
      }) : null;
      if (platformPage && !platformPage.client && platformPage.unfiltered > 0) {
        // The server filtered, ordered and cut these; this page only fills in what FirstMeasure knows of each.
        warmFirstMeasureProjectImport(fields);
        const data = await projectPageFromCandidates(platformPage.candidates, { ...fields, page: 1, limit: 0, status_filter: 'all' });
        return {
          res: { ok: true, status: 200 },
          data: { ok: true, source: 'platform', ...data, platform_total_count: platformPage.unfiltered, unfiltered_count: platformPage.unfiltered, pagination: platformPage.pagination }
        };
      }
      const platformList = platformPage?.client && Array.isArray(platformPage.candidates) ? platformPage.candidates : [];
      if (platformList.length) {
        let candidates = platformList;
        if (includeFirstMeasure) {
          const firstMeasureProjects = await withTimeout(
            listFirstMeasureProjectCandidates({ ...fields, max_pages: Number(fields.max_pages || 5) || 5 }),
            10000,
            []
          );
          const firstMeasureList = Array.isArray(firstMeasureProjects) ? firstMeasureProjects : [];
          candidates = dedupeProjectsByIdentity([...platformList, ...firstMeasureList]);
        } else {
          warmFirstMeasureProjectImport(fields);
        }
        const data = await projectPageFromCandidates(candidates, fields);
        return {
          res: { ok: true, status: 200 },
          data: { ok: true, source: includeFirstMeasure ? 'platform_firstmeasure' : 'platform', ...data }
        };
      }
      const firstMeasureProjects = await withTimeout(
        listFirstMeasureProjectCandidates({ ...fields, max_pages: 5 }),
        10000,
        []
      );
      const firstMeasureList = Array.isArray(firstMeasureProjects) ? firstMeasureProjects : [];
      // Cache-only drafts at a listed order's address must not stand in for that order (1M8-234).
      try { window.Portal.ProjectStore?.discardDraftsShadowingOrders?.(firstMeasureList); } catch (error) { console.warn('Draft cleanup failed', error); }
      let data;
      data = await projectPageFromCandidates(firstMeasureList, fields, { hydrateDetails: false });
      data.import_source = 'firstmeasure';
      data.firstmeasure_only = true;
      return { res: { ok: true, status: 200 }, data };
    }

    if (action === 'queue') {
      const googleApiKey = googleMapsApiKey();
      if (!googleApiKey) {
        return {
          res: { ok: false, status: 400 },
          data: { success: false, error: 'Google Maps API key is unavailable for project processing.' }
        };
      }
      return await portalActionJson('queue', {
        ...fields,
        google_api_key: googleApiKey,
      });
    }

    return null;
  }

  async function postAction(action, fields={}){
    if(['queue','submit_report_rework_request','expedite_queued_report'].includes(action))fields={...fields,commercial_pricing_revision:window.PlatformCommerce.current().pricing_revision};
    const routed = await routeProjectAction(action, fields);
    if (routed) return routed;
    return await portalActionJson(action, fields);
  }

  function diagnosticDateMs(...values){
    for (const value of values) {
      const raw = cleanText(value);
      if (!raw) continue;
      const isoish = raw.includes('T') ? raw : raw.replace(' ', 'T');
      const withZone = (isoish.includes('Z') || /[+-]\d\d:?\d\d$/.test(isoish)) ? isoish : `${isoish}Z`;
      const ts = Date.parse(withZone);
      if (Number.isFinite(ts)) return ts;
    }
    return 0;
  }

  function projectCreditUsageAmount(project = {}){
    const measurement = (project.measurement_project && typeof project.measurement_project === 'object')
      ? project.measurement_project
      : ((project.measurement && typeof project.measurement === 'object') ? project.measurement : {});
    const raw = (measurement.raw && typeof measurement.raw === 'object') ? measurement.raw : {};
    const value = Number(
      project.amount_charged
      ?? measurement.amount_charged
      ?? raw.amount_charged
      ?? project.charged_amount
      ?? project.charge_amount
      ?? 0
    );
    return Number.isFinite(value) ? Math.abs(Math.round(value * 100) / 100) : 0;
  }

  function projectCreditUsageDateMs(project = {}){
    const measurement = (project.measurement_project && typeof project.measurement_project === 'object')
      ? project.measurement_project
      : ((project.measurement && typeof project.measurement === 'object') ? project.measurement : {});
    const raw = (measurement.raw && typeof measurement.raw === 'object') ? measurement.raw : {};
    const manifest = (project.manifest && typeof project.manifest === 'object') ? project.manifest : {};
    const timestamps = (raw.timestamps && typeof raw.timestamps === 'object') ? raw.timestamps : {};
    return diagnosticDateMs(
      measurement.submitted_at,
      measurement.queued_at,
      measurement.created_at,
      raw.submitted_at,
      raw.queued_at,
      raw.created_at,
      manifest.created_at,
      timestamps.created_at,
      timestamps.queued_at,
      project.submitted_at,
      project.queued_at,
      project.completed_at,
      project.uploaded_at,
      project.created_at,
      project.updated_at
    );
  }

  async function bonusDiagnosticsLoadOrg(){
    const fromPlatform = async () => {
      const orgId = cleanText(APP.userOrgId, APP.orgId);
      if (!orgId || !window.PlatformAPI?.organizations?.get) return null;
      const result = await window.PlatformAPI.organizations.get(orgId);
      return result?.organization || result?.document?.data || result?.data || result || null;
    };
    const fromPortalAction = async () => {
      const { data } = await postAction('org_get_my');
      return data?.org || null;
    };
    return (await fromPlatform().catch(() => null)) || (await fromPortalAction().catch(() => null)) || null;
  }

  async function bonusDiagnosticsLoadProjects(){
    const [platformProjects, firstMeasureProjects] = await Promise.all([
      listPlatformProjectCandidates().catch((error) => {
        console.warn('[BonusUsageDiagnostics] Platform project list failed', error);
        return [];
      }),
      listFirstMeasureProjectCandidates({ filter: 'org' }).catch((error) => {
        console.warn('[BonusUsageDiagnostics] FirstMeasure project list failed', error);
        return [];
      })
    ]);
    return dedupeProjectsByIdentity([
      ...(Array.isArray(firstMeasureProjects) ? firstMeasureProjects : []),
      ...(Array.isArray(platformProjects) ? platformProjects : [])
    ].map(normalizeProjectRecord));
  }

  function bonusDiagnosticBaseRoundingIncrement(twoMonthValue){
    const value = Math.abs(Number(twoMonthValue || 0));
    if (value < 500) return 100;
    if (value < 1000) return 250;
    return 500;
  }

  function anchoredBonusDiagnosticTier(monthlyUsage, months, bonusPercent, roundedCustomerPays, roundingIncrement){
    const rawCustomerPays = Math.abs(Math.round((Number(monthlyUsage || 0) * months) * 100) / 100);
    const rawBonus = Math.round(rawCustomerPays * (bonusPercent / 100) * 100) / 100;
    const roundedBonus = Math.round(roundedCustomerPays * (bonusPercent / 100) * 100) / 100;
    return {
      months,
      bonus_percent: bonusPercent,
      absolute_customer_pays: rawCustomerPays,
      absolute_bonus_dollars: rawBonus,
      absolute_total_account_value: Math.round((rawCustomerPays + rawBonus) * 100) / 100,
      rounded_customer_pays: roundedCustomerPays,
      rounded_bonus_dollars: roundedBonus,
      rounded_total_account_value: Math.round((roundedCustomerPays + roundedBonus) * 100) / 100,
      rounding_increment: roundingIncrement
    };
  }

  async function previewCreditUsageBonusOffer(options = {}){
    const nowMs = diagnosticDateMs(options.now) || Date.now();
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    const org = await bonusDiagnosticsLoadOrg();
    const projects = await bonusDiagnosticsLoadProjects();
    const allOrderEvents = projects.map((project) => ({
      project,
      amount: projectCreditUsageAmount(project),
      date_ms: projectCreditUsageDateMs(project)
    })).filter((event) => event.date_ms > 0 && event.date_ms <= nowMs);
    const usageEvents = allOrderEvents.filter((event) => event.amount > 0);

    const firstOrderMs = usageEvents.reduce((min, event) => Math.min(min, event.date_ms), Infinity);
    const signupMs = diagnosticDateMs(
      org?.created_at,
      org?.createdAt,
      org?.signup_at,
      org?.signed_up_at,
      org?.created,
      org?.metadata?.created_at,
      org?.metadata?.signup_at
    ) || (Number.isFinite(firstOrderMs) ? firstOrderMs : 0);
    const accountAgeDays = signupMs ? Math.max(0, (nowMs - signupMs) / (24 * 60 * 60 * 1000)) : 0;
    const useLastMonth = accountAgeDays > 30;
    const windowStartMs = useLastMonth ? nowMs - thirtyDaysMs : (signupMs || (Number.isFinite(firstOrderMs) ? firstOrderMs : nowMs));
    const windowLabel = useLastMonth ? 'last_30_days' : 'lifetime_prorated';
    const windowEvents = usageEvents.filter((event) => event.date_ms >= windowStartMs && event.date_ms <= nowMs);
    const windowCreditUsage = Math.round(windowEvents.reduce((sum, event) => sum + event.amount, 0) * 100) / 100;
    const observedDays = useLastMonth
      ? 30
      : Math.max(1, Math.min(30, accountAgeDays || ((nowMs - windowStartMs) / (24 * 60 * 60 * 1000)) || 1));
    const monthlyUsage = useLastMonth
      ? windowCreditUsage
      : Math.round((windowCreditUsage / observedDays) * 30 * 100) / 100;
    const twoMonthValue = Math.round(monthlyUsage * 2 * 100) / 100;
    const roundingIncrement = bonusDiagnosticBaseRoundingIncrement(twoMonthValue);
    const roundedTwoMonthValue = Math.max(0, Math.round(twoMonthValue / roundingIncrement) * roundingIncrement);
    const tiers = [
      anchoredBonusDiagnosticTier(monthlyUsage, 2, 25, roundedTwoMonthValue, roundingIncrement),
      anchoredBonusDiagnosticTier(monthlyUsage, 4, 50, roundedTwoMonthValue * 2, roundingIncrement),
      anchoredBonusDiagnosticTier(monthlyUsage, 8, 50, roundedTwoMonthValue * 4, roundingIncrement)
    ];
    const referenceUsage = {
      one_month: monthlyUsage,
      three_months: Math.round(monthlyUsage * 3 * 100) / 100,
      twelve_months: Math.round(monthlyUsage * 12 * 100) / 100
    };
    const result = {
      ok: true,
      diagnostic_only: true,
      org: {
        id: cleanText(org?.id, APP.userOrgId, APP.orgId),
        name: cleanText(org?.name, APP.userCompany),
        signup_at: signupMs ? new Date(signupMs).toISOString() : '',
        signup_date_source: signupMs && Number.isFinite(firstOrderMs) && signupMs === firstOrderMs ? 'first_charged_order_fallback' : 'organization'
      },
      basis: {
        window: windowLabel,
        account_age_days: Math.round(accountAgeDays * 10) / 10,
        observed_days: Math.round(observedDays * 10) / 10,
        window_start: new Date(windowStartMs).toISOString(),
        window_end: new Date(nowMs).toISOString(),
        charged_order_count: windowEvents.length,
        lifetime_charged_order_count: usageEvents.length,
        visible_order_count: allOrderEvents.length,
        visible_orders_missing_amount: allOrderEvents.filter((event) => event.amount <= 0).length,
        visible_orders_missing_date: projects.length - allOrderEvents.length,
        window_credit_usage: windowCreditUsage,
        monthly_credit_usage_estimate: monthlyUsage,
        average_order_value: windowEvents.length ? Math.round((windowCreditUsage / windowEvents.length) * 100) / 100 : 0,
        rounding_increment: roundingIncrement
      },
      reference_usage: referenceUsage,
      tiers
    };

    if (options.log !== false) {
      console.log('[BonusUsageDiagnostics] Customized credit usage bonus offer preview', result);
      console.table(tiers.map((tier) => ({
        months: tier.months,
        bonus: `${tier.bonus_percent}%`,
        absolute_customer_pays: tier.absolute_customer_pays,
        absolute_bonus: tier.absolute_bonus_dollars,
        absolute_total: tier.absolute_total_account_value,
        rounded_customer_pays: tier.rounded_customer_pays,
        rounded_bonus: tier.rounded_bonus_dollars,
        rounded_total: tier.rounded_total_account_value
      })));
    }
    return result;
  }

  /**
   * Check if current user has a specific permission.
   * Handles wildcard '*' permission (admin).
   */
  function hasPerm(key) {
    const p = window.Portal.currentUser.permissions || {};
    if (p['*']) return true;
    return !!p[key];
  }

  /**
   * Whether the server would let this person use a route that needs `permission` ("a|b": any of them), as
   * `requirePlatformAuth` checks it with scoped grants allowed: granted organization-wide or by a branch or department
   * grant, never where an administrator denied it, and always for an owner or administrator the server does not check
   * grants for (no access profile). Null until the session is read, so a caller that runs at start can wait for
   * `fm:platform-session:updated`. Only for not sending a request that would be refused: it never decides anything
   * the server does not, and a caller that is unsure asks the server.
   */
  function mayUse(permission) {
    const profile = window.Portal?.currentUser?.accessProfile;
    if (profile === undefined || profile === null) return null;
    if (!Object.keys(profile).length) return true;
    const names = String(permission || '').split('|').map((name) => name.trim()).filter(Boolean);
    if (!names.length) return true;
    const permissions = profile.effective_permissions || window.Portal.currentUser.permissions || {};
    const grants = Array.isArray(profile.scoped_access_grants) ? profile.scoped_access_grants : [];
    return names.some((name) => permissions[name] !== false
      && (permissions[name] === true || permissions['*'] === true || grants.some((grant) => grant?.permissions?.[name] === true)));
  }

  function frontendFallbackPermissions(){
    if (!String(APP.userOrgId || '').trim()) return {};
    return {
      manage_company_settings: true,
      manage_company_users: true,
      manage_report_settings: true,
      manage_billing: true,
      order_reports: true,
      view_reports: true,
      view_projects: true,
      manage_projects: true
    };
  }

  function stableJson(value){
    if (!value || typeof value !== 'object') return String(value ?? '');
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }

  function uniqueTextList(...values){
    const items = values.flatMap((value) => Array.isArray(value) ? value : (value == null || value === '' ? [] : [value]));
    return [...new Set(items.map((item) => cleanText(item?.id, item)).filter(Boolean))];
  }

  function normalizedAppEntitlements(...values){
    const sources = values.filter((value) => value && typeof value === 'object');
    return sources.reduce((result, source) => {
      if (Array.isArray(source)) {
        source.forEach((entry) => {
          const id = cleanText(entry?.id, entry?.app_id, entry?.appId, entry?.key);
          if (id) result[id] = entry;
        });
        return result;
      }
      Object.entries(source).forEach(([key, value]) => {
        if (value && typeof value === 'object' && !Array.isArray(value) && result[key] && typeof result[key] === 'object' && !Array.isArray(result[key])) {
          result[key] = { ...result[key], ...value };
        } else {
          result[key] = value;
        }
      });
      return result;
    }, {});
  }

  function setCurrentPermissions(nextPermissions){
    const next = (nextPermissions && typeof nextPermissions === 'object') ? nextPermissions : {};
    const prevKey = stableJson(window.Portal.currentUser.permissions || {});
    const nextKey = stableJson(next);
    if (prevKey === nextKey) return false;
    window.Portal.currentUser.permissions = next;
    window.dispatchEvent(new CustomEvent('fm:perms:updated'));
    window.dispatchEvent(new CustomEvent('fm:app-entitlements:updated', { detail: { source: 'permissions' } }));
    return true;
  }

  let platformSessionPromise = null;
  /** A person whose roles show them no app at all sees a notice instead of an empty portal. */
  function syncAppExperienceNotice(entitlements, accessProfile){
    const list = Array.isArray(entitlements) ? entitlements : [];
    const enabled = !accessProfile?.access_role_ids || list.some((entry) => entry?.allowed === true);
    document.documentElement.toggleAttribute('data-fm-management-access-denied', !enabled);
    const existing = document.getElementById('fmManagementAccessDenied');
    if (enabled) {
      existing?.remove();
      return;
    }
    if (existing) return;
    const notice = document.createElement('div');
    notice.id = 'fmManagementAccessDenied';
    notice.setAttribute('role', 'alert');
    notice.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;padding:24px;background:#f8fafc;color:#101828;font-family:inherit';
    notice.innerHTML = `<div style="width:min(520px,100%);padding:28px;border:1px solid #e4e7ec;border-radius:18px;background:#fff;box-shadow:0 24px 70px rgba(15,23,42,.14);text-align:center"><div style="font-size:34px;margin-bottom:12px"><i class="fas fa-lock"></i></div><h1 style="margin:0 0 8px;font-size:22px">${(globalThis.PlatformLanguage?.htmlText("platform","m_b126ae2c9d98e9","App access is not enabled") ?? "App access is not enabled")}</h1><p style="margin:0 0 20px;color:#667085;line-height:1.5">${(globalThis.PlatformLanguage?.htmlText("platform","m_9281c219072ec2","Your account is active, but no FirstMate application is enabled for it. Ask a company administrator to update your app access.") ?? "Your account is active, but no FirstMate application is enabled for it. Ask a company administrator to update your app access.")}</p><a href="/logout.php" style="display:inline-flex;padding:10px 16px;border-radius:10px;background:#111827;color:#fff;text-decoration:none;font-weight:900">${(globalThis.PlatformLanguage?.htmlText("platform","m_4a4225b26dcc30","Sign out") ?? "Sign out")}</a></div>`;
    document.body.appendChild(notice);
  }

  async function syncPlatformSession(){
    if (platformSessionPromise) return platformSessionPromise;
    platformSessionPromise = (async () => {
      if (!window.PlatformAPI?.auth?.me) return null;
      const session = await window.PlatformAPI.auth.me().catch(() => null);
      if (!session?.authenticated && !session?.membership && !session?.user) return session;

      const membership = session.membership || {};
      const user = session.user || {};
      const identity = session.identity || {};
      const accessProfile = session.access_profile || membership.access_profile || user.access_profile || {};
      const nextOrgId = cleanText(
        membership.organization_id,
        membership.org_id,
        session.session?.organization_id,
        user.organization_id,
        APP.userOrgId
      );
      const nextBranchId = cleanText(
        membership.branch_id,
        membership.branchId,
        session.session?.branch_id,
        user.branch_id,
        APP.userBranchId,
        'default'
      ) || 'default';
      const nextName = cleanText(user.name, identity.name, APP.userName);
      // The sign-in email: a user record's email can differ, and the account guard compares with the session (1M8-249).
      const nextEmail = cleanText(identity.email, user.email, APP.userEmail);
      const nextCompany = cleanText(session.organization?.name, APP.userCompany);
      const nextUserId = cleanText(user.id, membership.user_id, membership.userId, APP.userId, APP.user_id);
      const roleIds = uniqueTextList(accessProfile.access_role_ids, accessProfile.role_ids, user.roles, user.role_ids, membership.roles, membership.role_ids, user.role, membership.role, user.org_permissions?.level, membership.org_permissions?.level);
      const entitlements = normalizedAppEntitlements(
        accessProfile.app_entitlements,
        accessProfile.entitlements,
        membership.effective_app_access,
        membership.app_entitlements,
        membership.entitlements,
        membership.tab_access,
        user.effective_app_access,
        user.app_entitlements,
        user.entitlements,
        user.tab_access,
        session.app_entitlements,
        session.entitlements
      );

      if (nextOrgId) {
        APP.userOrgId = nextOrgId;
        APP.orgId = nextOrgId;
      }
      APP.userBranchId = nextBranchId;
      APP.branchId = nextBranchId;
      if (nextUserId) {
        APP.userId = nextUserId;
        APP.user_id = nextUserId;
        window.Portal.currentUser.id = nextUserId;
        window.Portal.currentUser.user_id = nextUserId;
      }
      if (nextName) APP.userName = nextName;
      if (nextEmail) APP.userEmail = nextEmail;
      if (nextCompany) APP.userCompany = nextCompany;

      window.__APP = APP;
      window.Portal.cfg = APP;
      window.Portal.currentUser.user = user;
      window.Portal.currentUser.membership = membership;
      window.Portal.currentUser.identity = identity;
      window.Portal.currentUser.accessProfile = accessProfile;
      window.Portal.currentUser.role = cleanText(user.role, membership.role, user.org_permissions?.level, membership.org_permissions?.level);
      window.Portal.currentUser.roleIds = roleIds;
      window.Portal.currentUser.roles = roleIds;
      window.Portal.currentUser.entitlements = entitlements;
      window.Portal.currentUser.appEntitlements = entitlements;
      window.Portal.currentUser.appEntitlements = Array.isArray(session.app_entitlements) ? session.app_entitlements : entitlements;
      window.Portal.appExperience = session.app_experience || window.Portal.appExperience || null;
      syncAppExperienceNotice(session.app_entitlements, session.access_profile);
      if (accessProfile.permissions || accessProfile.effective_permissions || membership.permissions || user.permissions || user.org_permissions?.items) {
        setCurrentPermissions(accessProfile.permissions || accessProfile.effective_permissions || membership.permissions || user.permissions || user.org_permissions.items || {});
      }
      window.dispatchEvent(new CustomEvent('fm:app-entitlements:updated', {
        detail: { source: 'session', entitlements, roleIds }
      }));
      window.dispatchEvent(new CustomEvent('fm:platform-session:updated', {
        detail: { orgId: APP.userOrgId || '', branchId: APP.userBranchId || 'default', session }
      }));
      return session;
    })().finally(() => { platformSessionPromise = null; });
    return platformSessionPromise;
  }

  // Toast (unchanged, sleek, universal)
  function ensureToast(){
    let el = $('#fmToast');
    if (el) return el;

    injectCSS('toast', `
      .fm-toast{
        position:fixed; right:18px; bottom:18px; z-index:2147483600;
        background:rgba(255,255,255,0.96);
        border:1px solid rgba(0,0,0,0.08);
        box-shadow:0 18px 50px rgba(0,0,0,0.16);
        border-radius:16px;
        padding:12px 12px;
        display:none;
        min-width:280px;
        max-width:min(520px, calc(100vw - 36px));
        backdrop-filter: blur(10px);
      }
      .fm-toast.show{display:flex; gap:10px; align-items:center; animation:fmFade .16s ease-out}
      .fm-toast .ic{
        width:36px; height:36px; border-radius:14px;
        display:flex; align-items:center; justify-content:center;
        border:1px solid rgba(0,0,0,0.06);
        flex-shrink:0;
      }
      .fm-toast .tx{display:flex; flex:1; flex-direction:column; min-width:0}
      .fm-toast .t1{font-weight:1000; font-size:13px; color:#111}
      .fm-toast .t2{font-weight:800; font-size:12px; color:#666; margin-top:2px; line-height:1.35; overflow:hidden; overflow-wrap:anywhere; white-space:normal; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:3}
      .fm-toast .x{
        flex-shrink:0; margin-left:auto;
        width:36px; height:36px; border-radius:14px;
        border:1px solid rgba(0,0,0,0.08);
        background:#fff;
        cursor:pointer;
        transition:.16s ease;
      }
      .fm-toast .x:hover{transform:translateY(-1px)}
      @keyframes fmFade{from{opacity:0; transform:translateY(6px)}to{opacity:1; transform:translateY(0)}}
    `);

    el = document.createElement('div');
    el.id = 'fmToast';
    el.className = 'fm-toast';
    el.innerHTML = `
      <div class="ic" id="fmToastIc"><i class="fas fa-check"></i></div>
      <div class="tx">
        <div class="t1" id="fmToastT1">${(globalThis.PlatformLanguage?.htmlText("platform","m_8cb6b086a0e69c","Done") ?? "Done")}</div>
        <div class="t2" id="fmToastT2">—</div>
      </div>
      <button class="x" id="fmToastX" data-fm-tooltip="Dismiss"><i class="fas fa-times"></i></button>
    `;
    document.body.appendChild(el);
    $('#fmToastX').addEventListener('click', hideToast);
    return el;
  }

  let toastTimer = null;
  function showToast(t1, t2, ok=true){
    if (window.FirstMateSettingsPages?.consumeAutosaveToast?.(t1, t2, ok)) return;
    if (window.PlatformUI?.showToast) return window.PlatformUI.showToast(t1, t2, ok);
    ensureToast();
    $('#fmToastT1').textContent = t1 || 'Done';
    $('#fmToastT2').textContent = t2 || '';
    const ic = $('#fmToastIc');
    ic.style.background = ok ? '#e6f4ea' : '#fce8e6';
    ic.style.borderColor = ok ? '#b7e1c1' : '#f4b4ae';
    ic.style.color = ok ? '#137333' : '#c5221f';
    ic.innerHTML = ok ? '<i class="fas fa-check"></i>' : '<i class="fas fa-triangle-exclamation"></i>';

    const el = $('#fmToast');
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 4200);
  }

  function hideToast(){
    if (window.PlatformUI?.hideToast) return window.PlatformUI.hideToast();
    const el = $('#fmToast');
    if (el) el.classList.remove('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = null;
  }

  function enableSafeBackdropClose(overlayEl, closeFn){
    if (!overlayEl) return;
    let downOnBackdrop = false;
    overlayEl.addEventListener('mousedown', (e)=>{ downOnBackdrop = (e.target === overlayEl); });
    overlayEl.addEventListener('mouseup', (e)=>{
      if (downOnBackdrop && e.target === overlayEl) closeFn();
      downOnBackdrop = false;
    });
    window.addEventListener('blur', ()=>{ downOnBackdrop = false; });
  }

  // ----------------------------
  // Tabs / Plugin system
  // ----------------------------
  const TabRegistry = {
    tabs: new Map(),
    activeId: null,
    previousId: null,
    mounted: new Set(),
    handles: new Map(),
    preferDefaultHome: false,
    routesReady: false,
  };

  function terminologyLabel(key, fallback = ''){
    if (!String(key || '').trim()) return String(fallback || '').trim();
    return window.PlatformTerminology?.get?.(key, fallback) || String(fallback || '').trim();
  }

  function appTerminologyLabel(app = {}, fallback = ''){
    return window.PlatformTerminology?.appLabel?.(app, fallback) || String(fallback || app?.title || app?.label || '').trim();
  }

  function advancedAppMenuEnabled(){
    const capabilities = window.Portal?.capabilities || window.PlatformAPI?.capabilities;
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    return capabilities?.current?.()
      ? capabilities.value?.('platform.advanced_app_menu', false) === true
      : (flags?.current?.() && flags.value?.('platform', 'advanced_app_menu', false) === true);
  }

  // The left column says just "Setup" (GP-52), as the tabs do since GP-67.
  function sidebarSetupPillLabel(){
    return globalThis.PlatformLanguage?.text("platform","m_b06faf127e1505","Setup") ?? "Setup";
  }

  function portalAppPill(appId){
    const pill = window.FirstMateTabGuides?.pill?.(appId);
    if (pill) return pill;
    const entitlements = window.Portal?.currentUser?.appEntitlements || [];
    return entitlements.some?.(app => app.id === appId && app.offered)
      ? {kind:'new',label:window.PlatformLanguage?.text?.('tab-guides','tg_pill_new','New') || 'New'} : null;
  }

  function announcePortalTab(t, panelEl){
    if (!t || t.entitlement?.offered || TabRegistry.activeId !== t.id || TabRegistry.handles.get(t.id)?.offered) return;
    window.FirstMateTabGuides?.opened?.({ appId:t.appId, tabId:t.id, container:panelEl,
      isActive:() => TabRegistry.activeId === t.id && !!panelEl?.isConnected });
  }

  function setPortalTabEntry(def){
    if (!def || !def.id) throw new Error('setPortalTabEntry: missing id');
    const runtimeAppId = def.appId || `portal.${def.id}`;
    const previous = TabRegistry.tabs.get(def.id);
    if (previous && (previous.entitlement?.offered === true) !== (def.entitlement?.offered === true)) {
      try { TabRegistry.handles.get(def.id)?.destroy?.(); } catch (error) { console.warn('App offer remount failed', error); }
      TabRegistry.handles.delete(def.id);
      TabRegistry.mounted.delete(def.id);
    }
    TabRegistry.tabs.set(def.id, {
      id: def.id,
      appId: runtimeAppId,
      title: def.title || def.id,
      terminologyKey: def.terminologyKey || '',
      icon: def.icon || 'fa-circle',
      order: Number.isFinite(def.order) ? def.order : 1000,
      placement: def.placement || 'main',
      settingsTabId: cleanText(def.settingsTabId),
      css: def.css || '',
      fullBleed: def.fullBleed === true,
      mount: def.mount || null,
      onShow: def.onShow || null,
      onHide: def.onHide || null,
      params: def.params && typeof def.params === 'object' ? { ...def.params } : {},
      layout: def.layout && typeof def.layout === 'object' ? { ...def.layout } : {},
      presentation: def.presentation && typeof def.presentation === 'object' ? { ...def.presentation } : {},
      defaultHome: def.defaultHome === true,
      access: def.access && typeof def.access === 'object' ? { ...def.access } : {},
      entitlement: def.entitlement,
      eligibilityReasons: Array.isArray(def.reasons) ? [...def.reasons] : [],
      runtimeManaged: def.runtimeManaged !== false,
    });
  }

  // A split-test version picked in More apps (development only, GP-607): a portal tab of that app opens again in it,
  // now if it is showing, else the next time it is opened.
  window.addEventListener('fm:embeddable-apps:variant-changed', (event) => {
    const appId = cleanText(event.detail?.appId);
    for (const tab of [...TabRegistry.tabs.values()].filter((entry) => appId && entry.appId === appId && TabRegistry.mounted.has(entry.id))) {
      try { TabRegistry.handles.get(tab.id)?.destroy?.(); } catch (error) { console.warn('App version remount failed', error); }
      TabRegistry.handles.delete(tab.id);
      TabRegistry.mounted.delete(tab.id);
      if (TabRegistry.activeId === tab.id) activateTab(tab.id, false, { source:'app-variant' });
    }
  });

  function removePortalTabEntry(id, options = {}){
    if (!id || !TabRegistry.tabs.has(id)) return;
    const wasActive = TabRegistry.activeId === id;
    const tab = TabRegistry.tabs.get(id);
    if (wasActive) tab?.onHide && tab.onHide();
    const handle = TabRegistry.handles.get(id);
    if (handle?.destroy) {
      try { handle.destroy(); } catch(e) {}
    }
    TabRegistry.handles.delete(id);
    if (options.unregisterRuntime !== false) window.FirstMateEmbeddableApps?.unregisterApp?.(tab?.appId);
    TabRegistry.tabs.delete(id);
    TabRegistry.mounted.delete(id);
    if (wasActive) {
      const next = [...TabRegistry.tabs.values()].sort((a,b)=>a.order-b.order)[0];
      TabRegistry.activeId = next?.id || null;
    }
    if (!options.skipRender) renderTabs();
  }

  function portalTabIdFromApp(app = {}){
    const explicit = cleanText(app.portalTabId, app.tabId);
    if (explicit) return explicit;
    const appId = cleanText(app.id);
    return appId.startsWith('portal.') ? appId.slice('portal.'.length) : appId;
  }

  function portalAppPlacement(app = {}, fallback = 'sidebar'){
    const appId = cleanText(app.id, app.appId).toLowerCase();
    const configured = window.PlatformAPI?.appFlags?.current?.()?.app_placements?.[appId];
    // Settings is shell chrome, never an ordinary app-list item. It may be
    // removed for an org with no settings surface, but every visible form is
    // permanently docked in the bottom launcher.
    if (appId === 'portal.company_settings') return configured === 'hidden' ? 'hidden' : 'settings';
    // A chosen Settings placement needs the app's Settings tab: without one (Feedback's was removed, GP-587) the app
    // would be reachable nowhere, so it keeps its own placement.
    const placed = cleanText(configured).toLowerCase() === 'settings' && !cleanText(app.settingsTabId) ? '' : configured;
    const requested = cleanText(placed || app.placement || fallback).toLowerCase();
    // The advanced launcher revives `more` as an app-menu-only placement. With
    // the experiment off, preserve the legacy projection back to the sidebar,
    // unless the app declares another home without the apps menu (the
    // Pricebook page stays in Settings).
    if (requested === 'more') {
      if (appId === 'portal.assistant' || advancedAppMenuEnabled()) return 'more';
      const without = cleanText(app.placementWithoutAppsMenu).toLowerCase();
      return ['sidebar', 'settings', 'hidden'].includes(without) ? without : 'sidebar';
    }
    return ['sidebar', 'more', 'settings', 'hidden'].includes(requested) ? requested : fallback;
  }

  function syncPortalTabsFromRuntime(){
    const runtime = window.FirstMateEmbeddableApps;
    if (!runtime?.listApps) return;
    const metas = runtime.listApps({ surface: 'portal_tab', source: 'portal_shell', chrome: 'tab' })
      .filter((meta) => meta?.app?.kind === 'portal_tab' || meta?.surfaces?.includes?.('portal_tab'));
    const nextIds = new Set();
    metas.forEach((meta) => {
      const app = meta.app || {};
      const tabId = portalTabIdFromApp(app);
      if (!tabId) return;
      nextIds.add(tabId);
      setPortalTabEntry({
        id: tabId,
        appId: meta.id,
        title: appTerminologyLabel(app, meta.title || meta.label || app.title || app.label || tabId),
        terminologyKey: app.terminologyKey || meta.terminologyKey || '',
        icon: meta.icon || app.icon || 'fa-circle',
        order: Number.isFinite(meta.order) ? meta.order : (Number.isFinite(app.order) ? app.order : 1000),
        placement: portalAppPlacement(app),
        settingsTabId: cleanText(app.settingsTabId),
        css: app.css || '',
        fullBleed: app.fullBleed === true,
        onShow: app.onShow || null,
        onHide: app.onHide || null,
        params: meta.params || {},
        layout: meta.layout || {},
        presentation: meta.presentation || {},
        defaultHome: meta.defaultHome === true,
        access: meta.access || {},
        entitlement: meta.entitlement,
        reasons: meta.reasons || [],
        runtimeManaged: true
      });
    });
    [...TabRegistry.tabs.values()].forEach((tab) => {
      if (tab.runtimeManaged && !nextIds.has(tab.id)) removePortalTabEntry(tab.id, { unregisterRuntime: false, skipRender: true });
    });
  }

  function registerPortalApp(def = {}){
    const tabId = cleanText(def.tabId, def.portalTabId, def.id);
    if (!tabId) throw new Error('registerPortalApp: missing tabId');
    const appId = cleanText(def.appId, def.runtimeAppId, def.id && String(def.id).startsWith('portal.') ? def.id : '', `portal.${tabId}`);
    if (!window.FirstMateEmbeddableApps?.registerApp) return null;
    const app = window.FirstMateEmbeddableApps.registerApp({
      ...def,
      id: appId,
      portalTabId: tabId,
      kind: 'portal_tab',
      title: def.title || def.label || tabId,
      label: def.label || def.title || tabId,
      icon: def.icon || 'fa-circle',
      order: Number.isFinite(def.order) ? def.order : 1000,
      surfaces: ['portal_tab'],
      regions: ['main'],
      visible: def.visible,
      enabled: def.enabled,
      disabled: def.disabled,
      pending: def.pending,
      mount(context = {}){
        const panel = context.roots?.main || context.root || null;
        if (def.css) injectCSS(`tab_${tabId}`, def.css);
        const result = typeof def.mount === 'function' ? def.mount(panel, context) : null;
        if (result && typeof result === 'object') return result;
        return {
          destroy(){
            if (typeof def.destroy === 'function') def.destroy(panel, context);
          }
        };
      }
    });
    renderTabs();
    return app;
  }

  function unregisterPortalApp(id){
    const tabId = cleanText(id);
    if (!tabId) return;
    const entry = TabRegistry.tabs.get(tabId) || [...TabRegistry.tabs.values()].find((tab) => tab.appId === tabId || tab.appId === `portal.${tabId}`);
    const appId = entry?.appId || (tabId.startsWith('portal.') ? tabId : `portal.${tabId}`);
    window.FirstMateEmbeddableApps?.unregisterApp?.(appId);
    removePortalTabEntry(entry?.id || tabId.replace(/^portal\./, ''), { unregisterRuntime: false });
  }

  let sidebarTodoController = null;
  let sidebarTodoLoadedAt = 0;
  let sidebarChannelsController = null;
  let sidebarModeUserSelected = false;

  function ensureSidebarLinksContainer(){
    let links = document.getElementById('sidebarLinks');
    if (links) return links;

    const creditsCard = document.getElementById('creditsCard') || document.querySelector('.credits-card');
    const sidebarAppsPanel = document.getElementById('sidebarAppsPanel');
    const sidebarScroll = sidebarAppsPanel || document.querySelector('.sidebar-scroll') || document.querySelector('.sidebar-content') || document.querySelector('.sidebar');
    if (!sidebarScroll) return null;

    links = document.createElement('div');
    links.id = 'sidebarLinks';

    if (creditsCard && creditsCard.parentElement === sidebarScroll){
      creditsCard.insertAdjacentElement('afterend', links);
    } else {
      sidebarScroll.appendChild(links);
    }
    return links;
  }

  function setSidebarPanel(panelName){
    const requestedMode = ['apps', 'todo', 'channels', 'agents'].includes(panelName) ? panelName : 'apps';
    const sidebar = document.getElementById('mainSidebar');
    const appsTab = document.getElementById('sidebarAppsTab');
    const todoTab = document.getElementById('sidebarTodoTab');
    const channelsTab = document.getElementById('sidebarChannelsTab');
    const agentsTab = document.getElementById('sidebarAgentsTab');
    const appsPanel = document.getElementById('sidebarAppsPanel');
    const todoPanel = document.getElementById('sidebarTodoPanel');
    const channelsPanel = document.getElementById('sidebarChannelsPanel');
    const agentsPanel = document.getElementById('sidebarAgentsPanel');
    if (!appsTab || !todoTab || !appsPanel || !todoPanel) return;

    const panes = [
      { key: 'apps', enabledClass: 'apps-list-enabled', tab: appsTab, panel: appsPanel },
      { key: 'todo', enabledClass: 'todo-list-enabled', tab: todoTab, panel: todoPanel },
      ...(channelsTab && channelsPanel ? [{ key: 'channels', enabledClass: 'channels-tab-enabled', tab: channelsTab, panel: channelsPanel }] : []),
      ...(agentsTab && agentsPanel ? [{ key: 'agents', enabledClass: 'agents-tab-enabled', tab: agentsTab, panel: agentsPanel }] : [])
    ];
    const available = panes.filter((pane) => sidebar?.classList.contains(pane.enabledClass));
    const mode = available.some((pane) => pane.key === requestedMode) ? requestedMode : (available[0]?.key || '');
    for (const pane of panes) {
      const active = pane.key === mode;
      pane.tab.classList.toggle('active', active);
      pane.tab.setAttribute('aria-selected', active ? 'true' : 'false');
      pane.panel.classList.toggle('active', active);
      pane.panel.hidden = !active;
    }
    if (mode === 'todo') mountSidebarTodo();
    if (mode === 'channels') mountSidebarChannels();
    if (mode === 'agents') mountSidebarAgents();
    if (sidebar) sidebar.dataset.activeMode = mode;
    syncSidebarMode();
  }

  function sidebarDefaultMode(){
    const configured = String(sidebarPreference('left_column_default_mode', 'apps') || 'apps').trim().toLowerCase();
    return ['apps', 'todo', 'channels', 'agents'].includes(configured) ? configured : 'apps';
  }

  function sidebarAppsFeatureEnabled(){
    return sidebarPreference('left_column_apps', true) !== false;
  }

  // Whether a left-column section could be on for this person here, whatever
  // their preference says (GP-52: More apps lists these with switches).
  function sidebarSectionAvailable(key){
    const phone = window.matchMedia?.('(max-width: 820px)')?.matches;
    if (key === 'apps') return true;
    if (key === 'todo') return window.Portal?.util?.hasPerm?.('view_projects') === true;
    // On phones the sidebar is a pop-out drawer, so the left-column channels
    // integration only adds indirection: mobile always uses the standalone
    // channels tab, regardless of the desktop preference.
    if (key === 'channels') return !phone && window.Portal?.can?.('apps.channels') !== false;
    if (key === 'agents') {
      return !phone && window.Portal?.can?.('apps.assistant') !== false
        && ['use_assistant', 'view_projects', 'manage_projects', 'manage_company_settings'].some((permission) => window.Portal?.util?.hasPerm?.(permission));
    }
    return false;
  }

  function applySidebarAppsFeatureFlag(){
    const sidebar = document.getElementById('mainSidebar');
    const enabled = sidebarAppsFeatureEnabled();
    sidebar?.classList.toggle('apps-list-enabled', enabled);
    return enabled;
  }

  function sidebarTodoFeatureEnabled(){
    return sidebarSectionAvailable('todo')
      && sidebarPreference('left_column_todo_list', false) === true;
  }

  function applySidebarTodoFeatureFlag(){
    const sidebar = document.getElementById('mainSidebar');
    const enabled = sidebarTodoFeatureEnabled();
    sidebar?.classList.toggle('todo-list-enabled', enabled);
    // GP-488: To Do moves to the top bar while it is not in the left column.
    window.Portal?.TodoTray?.refresh?.();
    if (!enabled) {
      sidebarTodoController?.destroy?.();
      sidebarTodoController = null;
      sidebarTodoLoadedAt = 0;
    }
    return enabled;
  }

  function mountSidebarTodo(force = false){
    const container = document.getElementById('sidebarTodoList');
    if (!container) return;
    const orgId = cleanText(APP.userOrgId, APP.orgId, window.__APP?.userOrgId, window.__APP?.orgId);
    if (!orgId || !window.PlatformActionItems?.renderTodayList) {
      container.innerHTML = `<div class="pai-today-list"><div class="pai-state">${(globalThis.PlatformLanguage?.htmlText("platform","m_b46ce5290a86bd","To-dos are not available.") ?? "To-dos are not available.")}</div></div>`;
      return;
    }
    if (!sidebarTodoController) {
      sidebarTodoController = window.PlatformActionItems.renderTodayList(container, {
        orgId,
        branchId: currentBranchId(),
        userId: cleanText(APP.userId, APP.user_id, window.Portal?.currentUser?.id),
        completedOpen: true,
        showProjectContext: true,
        showUpcoming: false,
        showFuture: false,
        scrollItemsOnly: true,
        query: { includeAll: true, serverFilterDueBefore: true }
      });
      sidebarTodoLoadedAt = Date.now();
      return;
    }
    if (force || Date.now() - sidebarTodoLoadedAt > 60000) {
      sidebarTodoLoadedAt = Date.now();
      sidebarTodoController.load().catch(() => null);
    }
  }

  function sidebarChannelsFeatureEnabled(){
    return sidebarSectionAvailable('channels') && sidebarPreference('left_column_channels', false) === true;
  }

  function applySidebarChannelsFeatureFlag(){
    const sidebar = document.getElementById('mainSidebar');
    const enabled = sidebarChannelsFeatureEnabled();
    sidebar?.classList.toggle('channels-tab-enabled', enabled);
    if (!enabled) {
      sidebarChannelsController?.destroy?.();
      sidebarChannelsController = null;
    }
    return enabled;
  }

  function sidebarAgentsFeatureEnabled(){
    return sidebarSectionAvailable('agents') && sidebarPreference('left_column_agents', false) === true;
  }

  function applySidebarAgentsFeatureFlag(){
    const enabled = sidebarAgentsFeatureEnabled();
    document.getElementById('mainSidebar')?.classList.toggle('agents-tab-enabled', enabled);
    if (!enabled) window.PlatformAssistant?.unmountSidebar?.();
    return enabled;
  }

  function mountSidebarAgents(){
    const container = document.getElementById('sidebarAgentsList');
    if (!container) return;
    if (!window.PlatformAssistant?.mountSidebar) {
      container.textContent = (globalThis.PlatformLanguage?.text("platform","m_854ab579641f94","Agent conversations are loading…") ?? "Agent conversations are loading…");
      return;
    }
    window.PlatformAssistant.mountSidebar(container);
  }

  function mountSidebarChannels(){
    const container = document.getElementById('sidebarChannelsList');
    if (!container) return;
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    if (sidebarChannelsController) {
      sidebarChannelsController.refresh?.();
      return;
    }
    const orgId = cleanText(APP.userOrgId, APP.orgId, window.__APP?.userOrgId, window.__APP?.orgId);
    if (!orgId || !window.FirstMateChannels?.create || !window.ChannelsAPI) {
      container.innerHTML = `<div style="padding:14px 8px;color:#667085;font-size:12px;font-weight:850">${(globalThis.PlatformLanguage?.htmlText("platform","m_ab82fba58e1b16","Channels are not available.") ?? "Channels are not available.")}</div>`;
      return;
    }
    container.innerHTML = '';
    sidebarChannelsController = window.FirstMateChannels.create(container, {
      mode: 'list',
      orgId,
      currentUser: {
        id: cleanText(APP.userId, APP.user_id, window.Portal?.currentUser?.id),
        name: cleanText(APP.userName, APP.userEmail),
        email: cleanText(APP.userEmail).toLowerCase()
      },
      realtime: true,
      features: {
        saved: false,
        search: false,
        threads: !!flags.has?.('channels', 'threads', true),
        reactions: !!flags.has?.('channels', 'reactions', true),
        dms: !!flags.has?.('channels', 'dms', true),
        attachments: !!flags.has?.('channels', 'attachments', true),
        pins: !!flags.has?.('channels', 'pins', true),
        attention: !!flags.has?.('channels', 'attention_v2', true),
        richMessages: !!flags.has?.('channels', 'rich_messages', true),
        resources: !!flags.has?.('channels', 'resources', true),
        clips: !!flags.has?.('channels', 'clips', true),
        workflows: !!flags.has?.('channels', 'workflows', true),
        ai: !!flags.has?.('channels', 'ai', true),
        huddles: !!flags.has?.('channels', 'huddles', true),
        recording: !!flags.has?.('channels', 'recording', false),
        recordVideo: !!flags.has?.('channels', 'record_video', true)
      },
      onOpenChannel(channelId, options){
        window.FirstMateChannelsOverlay?.open?.(channelId, options);
        window.__mobileSidebar?.close?.();
      },
      onOpenView(view){
        window.FirstMateChannelsOverlay?.openView?.(view);
        window.__mobileSidebar?.close?.();
      }
    });
  }

  function applySidebarFeatureFlags(){
    applySidebarLayoutFeatureFlags();
    const sidebar = document.getElementById('mainSidebar');
    const modes = [
      { key: 'apps', enabled: applySidebarAppsFeatureFlag(), tab: document.getElementById('sidebarAppsTab') },
      { key: 'todo', enabled: applySidebarTodoFeatureFlag(), tab: document.getElementById('sidebarTodoTab') },
      { key: 'channels', enabled: applySidebarChannelsFeatureFlag(), tab: document.getElementById('sidebarChannelsTab') },
      { key: 'agents', enabled: applySidebarAgentsFeatureFlag(), tab: document.getElementById('sidebarAgentsTab') }
    ];
    if (!modes.some((mode) => mode.enabled)) {
      modes[0].enabled = true;
      sidebar?.classList.add('apps-list-enabled');
    }
    const available = modes.filter((mode) => mode.enabled);
    sidebar?.classList.toggle('sidebar-modes-switchable', available.length > 1);
    for (const mode of modes) {
      if (mode.tab) mode.tab.hidden = !mode.enabled;
    }
    const active = modes.find((mode) => mode.tab?.classList.contains('active'))?.key || '';
    const preferred = available.some((mode) => mode.key === 'agents') && window.PlatformAssistant?.isFull?.()
      ? 'agents'
      : sidebarModeUserSelected && available.some((mode) => mode.key === active)
        ? active
        : sidebarDefaultMode();
    setSidebarPanel(available.some((mode) => mode.key === preferred) ? preferred : (available[0]?.key || ''));
    renderSidebarSections();
  }

  // While More apps is open the left column lists every section this person
  // could have (Apps, To Do, Channels, AI), on or off, each with a switch for
  // their own left column (GP-52). These are the personal `left_column_*`
  // preferences My Settings also sets; one section always stays on.
  const SIDEBAR_SECTION_PREFERENCES = { apps:'left_column_apps', todo:'left_column_todo_list', channels:'left_column_channels', agents:'left_column_agents' };
  let sidebarSectionSave = Promise.resolve();
  function sidebarSectionsMarkup(){
    const sidebar = document.getElementById('mainSidebar');
    if (!sidebar) return '';
    const modes = [
      { key:'apps', tab:document.getElementById('sidebarAppsTab'), enabled:sidebar.classList.contains('apps-list-enabled') },
      { key:'todo', tab:document.getElementById('sidebarTodoTab'), enabled:sidebar.classList.contains('todo-list-enabled') },
      { key:'channels', tab:document.getElementById('sidebarChannelsTab'), enabled:sidebar.classList.contains('channels-tab-enabled') },
      { key:'agents', tab:document.getElementById('sidebarAgentsTab'), enabled:sidebar.classList.contains('agents-tab-enabled') }
    ];
    // Channels is offered once Channels is on and this person has it.
    const offered = (mode) => mode.tab && sidebarSectionAvailable(mode.key)
      && (mode.key !== 'channels' || (window.Portal?.can?.('apps.channels') === true && launcherAppInExperience({ appId:'portal.channels' })));
    const sections = advancedAppMenuEnabled() ? modes.filter(offered) : [];
    if (sections.length < 2) return '';
    const onCount = sections.filter((mode) => mode.enabled).length;
    return sections.map((mode) => {
      const label = escapeHtml(cleanText(mode.tab.textContent) || mode.key);
      const lastOn = mode.enabled && onCount < 2;
      return `<button type="button" class="fm-sidebar-section${mode.enabled ? ' is-on' : ''}" data-sidebar-section="${escapeHtml(mode.key)}" aria-pressed="${mode.enabled ? 'true' : 'false'}"${lastOn ? ' disabled' : ''} title="${lastOn ? `${(globalThis.PlatformLanguage?.htmlText("platform","m_425aa108496d81","One section stays on") ?? "One section stays on")}` : mode.enabled ? `${(globalThis.PlatformLanguage?.htmlText("platform","m_0baabd1bb6cfd1","Hide from your left column") ?? "Hide from your left column")}` : `${(globalThis.PlatformLanguage?.htmlText("platform","m_1194a6e6b708e7","Show in your left column") ?? "Show in your left column")}`}"><span>${label}</span></button>`;
    }).join('');
  }
  function onSidebarSectionClick(event){
    const button = event.target.closest?.('[data-sidebar-section]');
    if (button && !button.disabled) toggleSidebarSection(button.dataset.sidebarSection);
  }
  // A wide column shows the switches in place of its section headers; a thin
  // one has no room, so it shows none.
  function renderSidebarSections(){
    const tabs = document.querySelector('#mainSidebar .sidebar-mode-tabs');
    if (!tabs) return;
    const markup = sidebarSectionsMarkup();
    let row = document.getElementById('sidebarSections');
    if (!markup) {
      row?.remove();
      return;
    }
    if (!row) {
      row = document.createElement('div');
      row.id = 'sidebarSections';
      row.className = 'fm-sidebar-sections';
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("platform","m_121f1beba90822","Left column sections") ?? "Left column sections"));
      tabs.after(row);
      row.addEventListener('click', onSidebarSectionClick);
    }
    const focused = row.contains(document.activeElement) ? document.activeElement.dataset.sidebarSection : '';
    row.innerHTML = markup;
    if (focused) row.querySelector(`[data-sidebar-section="${CSS.escape(focused)}"]`)?.focus({ preventScroll:true });
  }
  // A left-column preference changes at once and saves behind it; a failed
  // save puts it back.
  function saveSidebarPreference(preference, value){
    const identity = window.Portal?.currentUser?.identity;
    if (!identity || !window.PlatformAPI?.preferences?.patch) return;
    const previous = identity.preferences?.[preference];
    identity.preferences = { ...(identity.preferences || {}), [preference]: value };
    applySidebarFeatureFlags();
    if (advancedAppMenuOpen) renderAdvancedAppMenu();
    sidebarSectionSave = sidebarSectionSave.catch(() => {}).then(() => window.PlatformAPI.preferences.patch({ [preference]: value }));
    sidebarSectionSave.then(() => {
      // What is shown now wins: a newer click is not undone by this save's answer.
      const preferences = { ...(identity.preferences || {}) };
      window.dispatchEvent(new CustomEvent('fm:user-preferences:updated', { detail:{ preferences } }));
    }).catch((error) => {
      identity.preferences = { ...(identity.preferences || {}), [preference]: previous };
      applySidebarFeatureFlags();
      if (advancedAppMenuOpen) renderAdvancedAppMenu();
      window.PlatformUI?.showToast?.(error?.message || 'Could not update your left column.');
    });
  }
  function toggleSidebarSection(key){
    const preference = SIDEBAR_SECTION_PREFERENCES[key];
    if (!preference) return;
    saveSidebarPreference(preference, !(key === 'apps' ? sidebarAppsFeatureEnabled() : sidebarPreference(preference, false) === true));
  }
  // More apps switches the left column between thin (narrow, with instant
  // tooltips) and wide (full width all the time) on desktop (GP-52): the
  // personal `left_column_behavior` My Settings also sets.
  function setLeftColumnWidthMode(mode){
    const behavior = mode === 'thin' ? 'tooltip' : 'forced_expanded';
    if (sidebarBehavior() !== behavior) saveSidebarPreference('left_column_behavior', behavior);
    else if (mode === 'thin' && !sidebarShownThin()) setSidebarCompactExpanded(false);
  }
  // Whether the left column is narrow right now, as More apps shows it: an
  // adaptive column widens in More apps, a thin one stays narrow.
  function sidebarShownThin(){
    const sidebar = document.getElementById('mainSidebar');
    return !!sidebar?.classList.contains('sidebar-compact') && sidebar.classList.contains('sidebar-manual')
      && !sidebar.classList.contains('sidebar-compact-expanded');
  }

  function initializeSidebarModes(){
    const appsTab = document.getElementById('sidebarAppsTab');
    const todoTab = document.getElementById('sidebarTodoTab');
    const channelsTab = document.getElementById('sidebarChannelsTab');
    const agentsTab = document.getElementById('sidebarAgentsTab');
    if (!appsTab || !todoTab) return;
    appsTab.addEventListener('click', () => {
      sidebarModeUserSelected = true;
      setSidebarPanel('apps');
    });
    todoTab.addEventListener('click', () => {
      if (sidebarTodoFeatureEnabled()) {
        sidebarModeUserSelected = true;
        setSidebarPanel('todo');
      }
    });
    channelsTab?.addEventListener('click', () => {
      if (sidebarChannelsFeatureEnabled()) {
        sidebarModeUserSelected = true;
        setSidebarPanel('channels');
      }
    });
    agentsTab?.addEventListener('click', () => {
      if (sidebarAgentsFeatureEnabled()) {
        sidebarModeUserSelected = true;
        setSidebarPanel('agents');
      }
    });
    window.addEventListener('fm:assistant:ready', () => {
      if (document.getElementById('sidebarAgentsTab')?.classList.contains('active')) mountSidebarAgents();
    });
    window.addEventListener('resize', applySidebarFeatureFlags, { passive:true });
    window.addEventListener('fm:app-flags:updated', applySidebarFeatureFlags);
    window.addEventListener('fm:perms:updated', applySidebarFeatureFlags);
    window.addEventListener('fm:platform-session:updated', applySidebarFeatureFlags);
    window.addEventListener('fm:app-flags:failed', applySidebarFeatureFlags);
    // Closing the conversation overlay clears the rail's active highlight.
    window.addEventListener('fm:channels-overlay:closed', () => {
      sidebarChannelsController?.setChannel?.('');
    });
    applySidebarFeatureFlags();
  }

  window.Portal.sidebarModes = { activate:setSidebarPanel, agentsEnabled:sidebarAgentsFeatureEnabled };

  // --- Mobile header -------------------------------------------------------
  // On phones the bar above search shows the open app's icon and title, read
  // from the same registry/manifest entry as its left-column link (`icon`,
  // `title`, `terminologyKey`), so apps do not repeat them in their content.
  // While it is open, an app may change what the bar shows:
  //   Portal.mobileHeader.set(appOrTabId, { title, icon, actions })
  //   Portal.mobileHeader.clear(appOrTabId)
  // `title` and `icon` replace the registry values (icon:'' shows none) and
  // `actions` is a node of compact icon buttons shown beside the title.
  // `menu` makes the title a dropdown (GP-710, the CRM's view picker): the
  // title gets a caret, is a button, and a tap calls menu({ anchor });
  // `expanded` says whether the app's menu is open (aria-expanded, caret up).
  // Settings are kept per app and apply whenever that app is the open one.
  const mobileHeaderOverrides = new Map();
  const MOBILE_HEADER_MENU_CSS = '@media (max-width:820px){'
    + '.mobile-topbar .mob-tab-heading.is-menu{cursor:pointer;margin:-4px -6px;padding:4px 8px 4px 6px;border-radius:12px;-webkit-tap-highlight-color:transparent;outline:none}'
    + '.mobile-topbar .mob-tab-heading.is-menu:active,.mobile-topbar .mob-tab-heading.is-menu[aria-expanded="true"]{background:rgba(0,0,0,.06)}'
    + '.mobile-topbar .mob-tab-heading.is-menu:focus-visible{box-shadow:0 0 0 2px var(--primary,#d93025)}'
    + '.mobile-topbar .mob-tab-caret{flex:none;margin-left:-3px;color:var(--fm-text-muted,#667085);font-size:12px;transition:transform .15s ease}'
    + '.mobile-topbar .mob-tab-caret[hidden]{display:none}'
    + '.mobile-topbar .mob-tab-heading[aria-expanded="true"] .mob-tab-caret{transform:rotate(180deg)}'
    + '}';
  function mobileHeaderMenu(){
    const tab = mobileHeaderTab;
    const menu = tab && mobileHeaderOverrides.get(tab.id)?.menu;
    return typeof menu === 'function' ? menu : null;
  }
  // The title as a dropdown: the caret, the button role and the tap are set up once, on first use.
  function wireMobileHeaderMenu(heading){
    if (heading.__fmMenuWired) return;
    heading.__fmMenuWired = true;
    if (!document.getElementById('css_mob_tab_menu')) {
      const style = document.createElement('style');
      style.id = 'css_mob_tab_menu';
      style.textContent = MOBILE_HEADER_MENU_CSS;
      document.head.appendChild(style);
    }
    const open = (event) => {
      const menu = mobileHeaderMenu();
      if (!menu) return;
      event.preventDefault();
      event.stopPropagation();
      try { menu({ anchor: heading }); } catch (error) { console.warn('[mobileHeader] menu failed', error); }
    };
    heading.addEventListener('click', open);
    heading.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') open(event); });
  }
  let mobileHeaderTab = null;
  let mobileHeaderKey = '';

  function mobileHeaderTabId(key){
    const id = cleanText(key);
    if (!id) return '';
    if (TabRegistry.tabs.has(id)) return id;
    for (const tab of TabRegistry.tabs.values()) if (tab.appId === id) return tab.id;
    return id.replace(/^portal\./, '');
  }

  function mobileHeaderIcon(value){
    return String(value || '').split(/\s+/).filter((token) => /^fa-[a-z0-9-]+$/.test(token) && token !== 'fa-circle').join(' ');
  }

  function renderMobileHeader(){
    const topbar = document.querySelector('.mobile-topbar');
    const title = document.getElementById('mobTabTitle');
    if (!topbar || !title) return;
    const tab = mobileHeaderTab;
    const override = (tab && mobileHeaderOverrides.get(tab.id)) || {};
    const text = cleanText(override.title) || terminologyLabel(tab?.terminologyKey, tab?.title || '');
    const iconName = Object.prototype.hasOwnProperty.call(override, 'icon') && !cleanText(override.icon)
      ? ''
      : mobileHeaderIcon(cleanText(override.icon) || tab?.icon);
    title.textContent = text;
    const icon = document.getElementById('mobTabIcon');
    if (icon) {
      icon.className = `mob-tab-icon fas ${iconName}`.trim();
      icon.hidden = !iconName || !text;
    }
    const heading = document.getElementById('mobTabHeading');
    if (heading) {
      heading.hidden = !text;
      const key = `${tab?.id || ''}|${text}|${iconName}`;
      if (text && key !== mobileHeaderKey) {
        heading.classList.remove('is-changing');
        void heading.offsetWidth;
        heading.classList.add('is-changing');
      }
      mobileHeaderKey = key;
      const menu = typeof override.menu === 'function' && !!text;
      if (menu) wireMobileHeaderMenu(heading);
      heading.classList.toggle('is-menu', menu);
      let caret = heading.querySelector(':scope > .mob-tab-caret');
      if (menu && !caret) {
        caret = document.createElement('i');
        caret.className = 'mob-tab-caret fas fa-chevron-down';
        caret.setAttribute('aria-hidden', 'true');
        heading.appendChild(caret);
      }
      if (caret) caret.hidden = !menu;
      if (menu) {
        heading.setAttribute('role', 'button');
        heading.tabIndex = 0;
        heading.setAttribute('aria-haspopup', 'true');
        heading.setAttribute('aria-expanded', String(override.expanded === true));
      } else {
        ['role', 'tabindex', 'aria-haspopup', 'aria-expanded'].forEach((name) => heading.removeAttribute(name));
      }
    }
    const actions = document.getElementById('mobTabActions');
    if (actions) {
      const node = override.actions instanceof Node ? override.actions : null;
      if (node) { if (actions.firstChild !== node || actions.childNodes.length !== 1) actions.replaceChildren(node); }
      else if (actions.childNodes.length) actions.replaceChildren();
      actions.hidden = !node;
      actions.closest('.mob-logo')?.classList.toggle('has-tab-actions', !!node);
    }
    topbar.classList.toggle('has-tab-title', !!text);
    // Also on <body>, for apps' rules about the top bar (no body:has(.mobile-topbar.has-tab-title): GP-440).
    document.body.classList.toggle('fm-mobile-tab-title', !!text);
    if (tab?.id) declarePhonePageTitle(tab.id);
  }

  // One page title on a phone (docs/architecture/app-experience.md, "The mobile top bar"). The bar shows the open
  // app's title, so the app's own heading is hidden there: an app marks it `data-fm-page-title` (index.php hides it),
  // or its manifest entry names it with `presentation.phonePageTitle` (a selector inside the tab), for markup the
  // app cannot mark. Desktop keeps every heading.
  const phonePageTitleRules = new Map();
  function phonePageTitleSelector(tabId){
    const runtime = window.FirstMateEmbeddableApps;
    const app = runtime?.getApp?.(`portal.${tabId}`)
      || runtime?.listApps?.({ surface:'portal_tab' })?.find?.((meta) => meta?.app?.portalTabId === tabId)?.app;
    const value = app?.presentation?.phonePageTitle;
    const list = (Array.isArray(value) ? value : [value]).map((item) => cleanText(item)).filter(Boolean);
    return list.filter((selector) => { try { document.createDocumentFragment().querySelector(selector); return true; } catch (_) { return false; } }).join(',');
  }
  function declarePhonePageTitle(tabId){
    if (phonePageTitleRules.has(tabId)) return;
    const selector = phonePageTitleSelector(tabId);
    if (!selector) return;
    const id = window.CSS?.escape ? CSS.escape(`tab_${tabId}`) : `tab_${tabId}`;
    phonePageTitleRules.set(tabId, `body.fm-mobile-tab-title #${id} :is(${selector}){display:none!important}`);
    injectCSS('phone_page_titles', `@media (max-width:820px){${[...phonePageTitleRules.values()].join('')}}`);
  }

  function updateMobileTabTitle(tab){
    mobileHeaderTab = tab || null;
    renderMobileHeader();
  }

  window.Portal.mobileHeader = {
    set(key, patch = {}){
      const id = mobileHeaderTabId(key);
      if (!id || !patch || typeof patch !== 'object') return false;
      mobileHeaderOverrides.set(id, { ...(mobileHeaderOverrides.get(id) || {}), ...patch });
      if (mobileHeaderTab?.id === id) renderMobileHeader();
      return true;
    },
    clear(key){
      const id = mobileHeaderTabId(key);
      if (!id || !mobileHeaderOverrides.delete(id)) return false;
      if (mobileHeaderTab?.id === id) renderMobileHeader();
      return true;
    },
    current(){
      return {
        tabId: mobileHeaderTab?.id || '',
        title: document.getElementById('mobTabTitle')?.textContent || '',
        icon: mobileHeaderIcon(document.getElementById('mobTabIcon')?.className)
      };
    }
  };

  function portalHomeTab(list = []){
    const home = window.Portal?.appExperience?.home;
    if (!home || typeof home !== 'object') return null;
    const device = cleanText(window.FirstMateEmbeddableApps?.device?.()?.type);
    const appId = cleanText(device && home[device]);
    return (appId && list.find((entry) => entry?.appId === appId)) || null;
  }
  function defaultPortalTab(list = []){
    // With no explicit route, the person's home app on this device type
    // (GP-641: `app_experience.home`, resolved on the server from roles,
    // groups, departments and their own setting) when it is in their list;
    // otherwise the sidebar order is the navigation contract. Entitlement
    // `defaultHome` hints are useful inside embedded/project surfaces, but
    // must not jump the top-level portal past its first app.
    const home = portalHomeTab(list);
    if (home?.id) return home.id;
    return list[0]?.id || null;
  }

  // What opens with no route: the home app when one is set, else the first item of the left column, a pinned view or
  // sub-tab included (GP-742). The whole route is written, replacing the empty one, before the app mounts and reads it.
  let launchedPin = '';
  function openPortalDefault(list = [], source = 'portal-launch'){
    const tabId = defaultPortalTab(list);
    const pin = tabId && tabId === list[0]?.id && !portalHomeTab(list) ? window.FirstMateLeftColumnPins?.launchPin?.(list) : null;
    launchedPin = pin && !window.FirstMateLeftColumnPins.launchRoute(pin.key) ? pin.key : '';
    if (pin) setRouteState(pin.patch, { history:'replace', source, ownedKeys:Object.keys(pin.patch) });
    return pin?.tabId || tabId;
  }
  // The view launched on was not declared yet (the CRM's saved views load with the CRM): complete its route once it is,
  // or open the next item when it no longer exists. Nothing happens once the person has gone somewhere else.
  function settleLaunchedPin(){
    if (!launchedPin) return;
    const pins = window.FirstMateLeftColumnPins;
    const key = launchedPin;
    if (cleanText(routeState().pinnedView).toLowerCase() !== key) { launchedPin = ''; return; }
    const route = pins?.launchRoute?.(key);
    if (route) {
      launchedPin = '';
      setRouteState(route, { history:'replace', source:'portal-launch', ownedKeys:Object.keys(route) });
    } else if (pins?.isMissing?.(key)) {
      const list = sidebarPortalTabs();
      setRouteState({ pinnedView:null }, { history:'replace', source:'portal-launch', ownedKeys:['pinnedView'] });
      const next = openPortalDefault(list);
      if (next) activateTab(next, true);
    }
  }

  // --- App catalog ----------------------------------------------------------
  // The org-facing "add apps" surface. Catalog entries are capability app
  // nodes (kind:"app") that the registry marks discoverable, joined with the
  // apps manifest for presentation (icon, portal tab). An app is *addable*
  // when it is available to the org but its capability currently resolves
  // off; the More Apps menu and the Manage My Apps settings view both render
  // from this list.
  const appSetupHandlers = new Map();
  const appSetupDefinitions = new Map();

  function appSetupDescription(capabilityKey){
    const key = cleanText(capabilityKey);
    const source = appSetupDefinitions.get(key) || {};
    let status = cleanText(source.status) || 'not_started';
    if (typeof source.getStatus === 'function') {
      try { status = cleanText(source.getStatus()) || status; } catch (error) {}
    }
    if (!['not_started', 'in_progress', 'complete', 'blocked'].includes(status)) status = 'not_started';
    return {
      ...source,
      key,
      mode: ['required', 'optional', 'none'].includes(cleanText(source.mode)) ? cleanText(source.mode) : 'none',
      status,
      external: source.external === true,
      summary: cleanText(source.summary),
      actionLabel: cleanText(source.actionLabel),
      launchable: appSetupHandlers.has(key)
    };
  }

  // The required setup an app waits on: its switch's setup workflow, or the nearest parent switch's (Financials is
  // part of Money, so Money's setup is its setup). Only a switch the organization has on counts.
  function appSetupForApp(appId){
    const runtimeApp = window.FirstMateEmbeddableApps?.getApp?.(cleanText(appId)) || {};
    const capabilities = window.PlatformAPI?.capabilities?.current?.() || {};
    const byKey = capabilities.definitions_by_key || {};
    let key = cleanText(runtimeApp.access?.capability);
    const seen = new Set();
    while (key && !seen.has(key)) {
      seen.add(key);
      if (capabilities.effective_by_key?.[key] !== true) return null;
      const setup = appSetupDefinitions.has(key) ? appSetupDescription(key) : null;
      if (setup?.mode === 'required') return setup;
      key = cleanText(byKey[key]?.parent);
    }
    return null;
  }

  function manifestAppForCapability(capabilityKey){
    const apps = window.FirstMateAppsManifest?.apps || [];
    const matches = apps.filter((app) => app?.access?.capability === capabilityKey);
    return matches.find((app) => app.kind === 'portal_tab') || matches[0] || null;
  }

  function normalizeAppStatusPills(...sources){
    return sources.flatMap((source) => Array.isArray(source) ? source : [])
      .map((pill, index) => {
        const source = typeof pill === 'string' ? { label:pill } : (pill || {});
        const label = cleanText(source.label, source.text);
        if (!label) return null;
        const tone = cleanText(source.tone).toLowerCase();
        return {
          id: cleanText(source.id) || `status-${index}`,
          label,
          tone: ['neutral', 'info', 'success', 'warning', 'danger'].includes(tone) ? tone : 'neutral'
        };
      })
      .filter(Boolean);
  }

  function appCatalogEntries(){
    const capState = window.PlatformAPI?.capabilities?.current?.();
    if (!capState || window.PlatformAPI?.capabilities?.value?.("platform.more_apps", false) !== true) return [];
    return (capState.definitions || [])
      .filter((node) => node.kind === 'app' && node.discoverable !== false)
      .map((node) => {
        const manifestApp = manifestAppForCapability(node.key);
        // Icons usually arrive when the app bundle registers itself; the
        // runtime definition is available (getApp) even while the capability
        // resolves off, so disabled apps still present with their real icon.
        const runtimeApp = manifestApp ? window.FirstMateEmbeddableApps?.getApp?.(manifestApp.id) : null;
        const enabled = capState.effective_by_key?.[node.key] === true;
        const appId = cleanText(manifestApp?.id);
        const tabId = manifestApp?.kind === 'portal_tab' ? cleanText(manifestApp.portalTabId) : '';
        const configuredPlacement = cleanText(window.PlatformAPI?.appFlags?.current?.()?.app_placements?.[appId.toLowerCase()]).toLowerCase();
        const placement = cleanText(TabRegistry.tabs.get(tabId)?.placement)
          || (manifestApp ? portalAppPlacement(manifestApp) : (configuredPlacement || 'more'));
        return {
          key: node.key,
          appId,
          label: node.label || node.key,
          description: node.description || '',
          stub: node.catalog_stub || node.description || '',
          category: node.category || '',
          icon: cleanText(node.icon) || cleanText(runtimeApp?.icon) || cleanText(manifestApp?.icon) || 'fa-circle',
          tabId,
          placement,
          pinnable: !!(appId && tabId),
          pinned: !!(appId && tabId && placement === 'sidebar'),
          statusPills: normalizeAppStatusPills(node.status_pills, manifestApp?.statusPills, runtimeApp?.statusPills),
          enabled,
          addable: !enabled,
          setup: appSetupDescription(node.key)
        };
      });
  }

  // Enabling an app also enables any parent/required capabilities that are
  // currently off — "Add to Platform" must land the app in a working state.
  function appCatalogEnableValues(capabilityKey){
    const capState = window.PlatformAPI?.capabilities?.current?.();
    const byKey = capState?.definitions_by_key || {};
    const values = {};
    const visit = (nodeKey, stack) => {
      const node = byKey[nodeKey];
      if (!node || stack.includes(nodeKey)) return;
      const storesBoolean = node.stores_value !== false && (node.type || 'boolean') === 'boolean';
      if (storesBoolean && capState.effective_by_key?.[nodeKey] !== true) values[nodeKey] = true;
      [...(node.parent ? [node.parent] : []), ...(Array.isArray(node.requires) ? node.requires : [])]
        .forEach((dependency) => visit(dependency, [...stack, nodeKey]));
    };
    visit(cleanText(capabilityKey), []);
    return values;
  }

  async function addCatalogApp(capabilityKey){
    const values = appCatalogEnableValues(capabilityKey);
    if (!Object.keys(values).length) return window.PlatformAPI?.capabilities?.current?.() || null;
    return window.Portal.capabilities.update(values);
  }

  async function removeCatalogApp(capabilityKey){
    return window.Portal.capabilities.update({ [cleanText(capabilityKey)]: false });
  }

  // Post-add hand-off: a registered setup workflow wins (apps that need
  // configuration register one via Portal.appSetup); otherwise land the user
  // in the app's freshly enabled portal tab.
  function launchCatalogApp(entry, context = {}){
    if (!entry) return;
    const handler = appSetupHandlers.get(entry.key);
    const setup = appSetupDescription(entry.key);
    if (handler && setup.mode === 'required' && setup.status !== 'complete') {
      Promise.resolve(handler({ mode: 'post_add', entry, ...context })).catch(() => null);
      return;
    }
    if (entry.tabId && TabRegistry.tabs.has(entry.tabId)) {
      activateTab(entry.tabId, false, { history: 'push', source: 'app-catalog' });
    }
  }

  function ensureAppCatalogModalStyles(){
    injectCSS('app_catalog_modal', `
      .fm-app-catalog-overlay{position:fixed;inset:0;background:rgba(15,23,42,.44);display:grid;place-items:center;padding:14px;z-index:2147483200}
      .fm-app-catalog-overlay.is-over-advanced-apps{inset:0 0 0 var(--fm-app-catalog-sidebar-edge,0px);background:rgba(3,8,18,.58)}
      .fm-app-catalog-modal{position:relative;z-index:1;width:min(1120px,100%);height:min(760px,calc(100dvh - 28px));min-height:min(620px,calc(100dvh - 28px));background:#fff;border-radius:18px;box-shadow:0 28px 80px rgba(15,23,42,.3);display:grid;grid-template-rows:auto minmax(0,1fr) auto;overflow:hidden}
      .fm-app-catalog-modal header{display:flex;align-items:flex-start;gap:12px;padding:20px 22px 16px;border-bottom:1px solid #eaecf0}
      .fm-app-catalog-icon{width:52px;height:52px;border-radius:13px;background:#f1f3f5;display:grid;place-items:center;font-size:22px;color:#667085;flex:0 0 52px}
      .fm-app-catalog-heading h3{margin:2px 0 0;color:#101828;font-size:20px}
      .fm-app-catalog-category{display:inline-block;margin-top:3px;color:#98a2b3;font-size:10px;font-weight:850;text-transform:uppercase;letter-spacing:.04em}
      .fm-app-catalog-close{margin-left:auto;width:32px;height:32px;border:0;border-radius:50%;background:transparent;color:#667085;cursor:pointer;flex:0 0 32px}
      .fm-app-catalog-close:hover{background:#f1f3f5}
      .fm-app-catalog-body{display:grid;grid-template-columns:minmax(0,1.45fr) minmax(280px,.75fr);gap:0;min-height:0;overflow:auto}
      .fm-app-catalog-preview{position:relative;display:grid;place-items:center;min-height:420px;overflow:hidden;background:linear-gradient(145deg,#f8fafc 0%,#eef2f6 100%);border-right:1px solid #eaecf0;color:#98a2b3}
      .fm-app-catalog-preview:before,.fm-app-catalog-preview:after{position:absolute;border-radius:999px;background:rgba(var(--primary-rgb,217,48,37),.07);content:""}
      .fm-app-catalog-preview:before{width:360px;height:360px;top:-190px;right:-100px}.fm-app-catalog-preview:after{width:260px;height:260px;bottom:-150px;left:-80px}
      .fm-app-catalog-preview-icon{position:relative;z-index:1;display:grid;place-items:center;width:132px;height:132px;border:1px solid rgba(16,24,40,.08);border-radius:30px;background:#fff;box-shadow:0 22px 55px rgba(16,24,40,.12);font-size:52px;color:var(--primary-readable,var(--primary,#d93025))}
      .fm-app-catalog-details{align-self:start;padding:32px 30px}
      .fm-app-catalog-details h4{margin:0 0 12px;color:#101828;font-size:22px;line-height:1.25}
      .fm-app-catalog-body p{margin:0 0 18px;color:#475467;font-size:14px;font-weight:650;line-height:1.65}
      .fm-app-catalog-state{padding:13px 14px;border-radius:10px;background:#f8fafc;color:#667085!important;font-size:11px!important;font-weight:850!important}
      .fm-app-catalog-modal footer{display:flex;align-items:center;gap:10px;padding:16px 22px;border-top:1px solid #eaecf0;background:#fff}
      .fm-app-catalog-status{flex:1;min-height:14px;color:#667085;font-size:11px;font-weight:800}
      .fm-app-catalog-btn{border:0;border-radius:10px;padding:10px 16px;font:inherit;font-size:12px;font-weight:900;cursor:pointer}
      .fm-app-catalog-btn.ghost{background:#f2f4f7;color:#475467}
      .fm-app-catalog-btn.primary{background:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fm-app-catalog-btn.danger{background:#fee4e2;color:#b42318}
      .fm-app-catalog-btn:disabled{opacity:.6;cursor:default}
      @media(max-width:720px){
        .fm-app-catalog-overlay{padding:0}
        .fm-app-catalog-modal{width:100%;height:100dvh;min-height:0;border-radius:0}
        .fm-app-catalog-modal header{padding:14px 16px 12px}.fm-app-catalog-heading h3{font-size:18px}
        .fm-app-catalog-body{grid-template-columns:1fr;align-content:start}
        .fm-app-catalog-preview{min-height:210px;border-right:0;border-bottom:1px solid #eaecf0}.fm-app-catalog-preview-icon{width:96px;height:96px;border-radius:24px;font-size:38px}
        .fm-app-catalog-details{padding:22px 18px}.fm-app-catalog-details h4{font-size:19px}
        .fm-app-catalog-modal footer{padding:12px 14px;flex-wrap:wrap}.fm-app-catalog-status{flex-basis:100%;order:-1;min-height:0}.fm-app-catalog-btn{flex:1;white-space:nowrap}
      }
    `);
  }

  function openAppCatalogModal(capabilityKey, options = {}){
    const entry = appCatalogEntries().find((item) => item.key === cleanText(capabilityKey));
    if (!entry) return null;
    ensureAppCatalogModalStyles();
    const overlay = document.createElement('div');
    const overAdvancedApps = options.preserveAdvancedMenu === true && advancedAppMenuOpen && advancedAppMenuOverlay;
    overlay.className = `fm-app-catalog-overlay${overAdvancedApps ? ' is-over-advanced-apps' : ''}`;
    if (overAdvancedApps) {
      overlay.style.setProperty(
        '--fm-app-catalog-sidebar-edge',
        advancedAppMenuOverlay.style.getPropertyValue('--fm-advanced-sidebar-edge') || '0px'
      );
    }
    const setup = entry.setup || appSetupDescription(entry.key);
    const setupNeeded = entry.enabled && setup.mode !== 'none' && setup.launchable;
    const setupStateCopy = setup.mode === 'required' && setup.status !== 'complete'
      ? (setup.status === 'in_progress' ? 'Setup is in progress. Continue before relying on this app.' : 'This app needs setup before it is ready to use.')
      : (setup.mode === 'optional' && setup.status !== 'complete'
        ? 'This app works now. Optional setup can tailor it to your organization.'
        : (setup.status === 'complete' ? 'Setup is complete. You can review it at any time.' : 'This app is ready to use.'));
    const setupActionLabel = setup.actionLabel || (setup.status === 'in_progress' ? 'Continue Setup' : (setup.status === 'complete' ? 'Review Setup' : 'Set Up'));
    overlay.innerHTML = `
      <div class="fm-app-catalog-modal" role="dialog" aria-modal="true" aria-label="${String(escapeHtml(entry.label))}">
        <header>
          <span class="fm-app-catalog-icon"><i class="fas ${String(escapeHtml(entry.icon))}" aria-hidden="true"></i></span>
          <div class="fm-app-catalog-heading">
            <h3>${String(escapeHtml(entry.label))}</h3>
            ${String(entry.category ? `<span class="fm-app-catalog-category">${escapeHtml(entry.category)}</span>` : '')}
          </div>
          <button type="button" class="fm-app-catalog-close" data-app-catalog-close aria-label="${(globalThis.PlatformLanguage?.htmlText("platform","m_3742924668fb10","Close") ?? "Close")}"><i class="fas fa-xmark" aria-hidden="true"></i></button>
        </header>
        <div class="fm-app-catalog-body">
          <div class="fm-app-catalog-preview" aria-hidden="true">
            <span class="fm-app-catalog-preview-icon"><i class="fas ${String(escapeHtml(entry.icon))}"></i></span>
          </div>
          <div class="fm-app-catalog-details">
            <h4>${((v5) => globalThis.PlatformLanguage?.htmlText("platform","m_661c04e299660b",`About ${v5}`,{v5}) ?? `About ${v5}`)(escapeHtml(entry.label))}</h4>
            <p>${String(escapeHtml(entry.description || 'No description yet.'))}</p>
          <p class="fm-app-catalog-state">${String(entry.enabled ? escapeHtml(setupStateCopy) : 'Included with your FirstMate plan — add it to start using it.')}</p>
          </div>
        </div>
        <footer>
          <span class="fm-app-catalog-status" data-app-catalog-status></span>
          <button type="button" class="fm-app-catalog-btn ghost" data-app-catalog-close>${(globalThis.PlatformLanguage?.htmlText("platform","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>
          ${String(entry.enabled
            ? `${setupNeeded ? `<button type="button" class="fm-app-catalog-btn primary" data-app-catalog-setup><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i> ${escapeHtml(setupActionLabel)}</button>` : ''}<button type="button" class="fm-app-catalog-btn danger" data-app-catalog-remove>${(globalThis.PlatformLanguage?.htmlText("platform","m_86ec40fa3f9758","Turn Off") ?? "Turn Off")}</button>`
            : `<button type="button" class="fm-app-catalog-btn primary" data-app-catalog-add><i class="fas fa-plus" aria-hidden="true"></i> ${setup.mode === 'required' ? 'Add & Set Up' : 'Add to Platform'}</button>`)}
        </footer>
      </div>`;
    document.body.appendChild(overlay);
    const handle = window.Portal?.modals?.register?.(overlay, {
      id: `app-catalog:${entry.key}`,
      closeOnEscape: true,
      closeOnBackdrop: true,
      onClose: () => overlay.remove()
    });
    const close = () => { if (!handle || handle.close() === false) overlay.remove(); };
    overlay.querySelectorAll('[data-app-catalog-close]').forEach((button) => button.addEventListener('click', close));
    const status = overlay.querySelector('[data-app-catalog-status]');
    overlay.querySelector('[data-app-catalog-setup]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      if (status) status.textContent = (globalThis.PlatformLanguage?.text("platform","m_283f5d2773ab22","Opening setup…") ?? "Opening setup…");
      try {
        close();
        await window.Portal?.appSetup?.run?.(entry.key, { mode:'manage', entry, source:options.source || 'app-catalog' });
      } catch (error) {
        button.disabled = false;
        if (status) status.textContent = error?.message || 'Could not open setup.';
      }
    });
    overlay.querySelector('[data-app-catalog-add]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      if (status) status.textContent = (globalThis.PlatformLanguage?.text("platform","m_b946036e58d1b2","Adding…") ?? "Adding…");
      try {
        await addCatalogApp(entry.key);
        close();
        window.PlatformUI?.showToast?.(((v0) => globalThis.PlatformLanguage?.text("platform","m_e2b1a9b22bb595",`${v0} added to your platform.`,{v0}) ?? `${v0} added to your platform.`)(entry.label));
        options.onChange?.('added', entry);
        launchCatalogApp(entry, { source: options.source || 'app-catalog' });
      } catch (error) {
        button.disabled = false;
        if (status) status.textContent = error?.message || 'Could not add this app.';
      }
    });
    overlay.querySelector('[data-app-catalog-remove]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      if (status) status.textContent = (globalThis.PlatformLanguage?.text("platform","m_a22c1eb370c1d8","Turning off…") ?? "Turning off…");
      try {
        await removeCatalogApp(entry.key);
        close();
        window.PlatformUI?.showToast?.(((v0) => globalThis.PlatformLanguage?.text("platform","m_28e5cf2a88847a",`${v0} turned off.`,{v0}) ?? `${v0} turned off.`)(entry.label));
        options.onChange?.('removed', entry);
      } catch (error) {
        button.disabled = false;
        if (status) status.textContent = error?.message || 'Could not turn this app off.';
      }
    });
    return handle;
  }

  let preservedSidebarAccountButton = document.getElementById('accountSwitcherButton');
  let advancedAppMenuOpen = false;
  let advancedAppMenuOverlay = null;
  let advancedAppMenuAbort = null;
  let advancedAppMenuLauncher = null;
  // Pin edit mode (FM-480): every tile wobbles and shows its pin, and a tap
  // pins or unpins. Tiles keep the order they opened with until the overlay
  // closes, so pinning never moves a tile from under a finger.
  let advancedAppMenuEditing = false;
  let advancedAppMenuOrder = null;
  let advancedAppMenuPopped = '';
  let moreAppsTourAsked = false;
  // Aborted when More apps closes: its tour ends, or never draws if it had not yet (GP-209).
  let moreAppsTourAbort = null;
  let advancedAppMenuQuietClicksUntil = 0;

  // Once the left column has an order (GP-52), a newly pinned app joins it
  // at the bottom and an unpinned one leaves it.
  async function updateAdvancedAppPin(appId, pinned){
    const normalizedId = cleanText(appId).toLowerCase();
    if (!normalizedId) return null;
    const placements = { ...(window.Portal?.appFlags?.current?.()?.app_placements || {}) };
    placements[normalizedId] = pinned ? 'sidebar' : 'more';
    const order = pinnedAppOrder();
    let nextOrder;
    if (order.length) {
      const ids = pinnedAppIds().filter((id) => id !== normalizedId);
      if (pinned) ids.push(normalizedId);
      nextOrder = [...ids, ...order.filter((id) => id !== normalizedId && !ids.includes(id))];
    }
    return window.Portal?.appFlags?.updatePlacements?.(placements, nextOrder);
  }

  function closeAdvancedAppMenu(options = {}){
    if (!advancedAppMenuOpen && !advancedAppMenuOverlay) return;
    advancedAppMenuOpen = false;
    advancedAppMenuEditing = false;
    advancedAppMenuOrder = null;
    advancedAppMenuAbort?.abort?.();
    advancedAppMenuAbort = null;
    moreAppsTourAbort?.abort?.();
    moreAppsTourAbort = null;
    const overlay = advancedAppMenuOverlay;
    advancedAppMenuOverlay = null;
    const launcher = advancedAppMenuLauncher;
    advancedAppMenuLauncher = null;
    document.body.classList.remove('fm-advanced-app-menu-open');
    document.querySelector('.sidebar')?.classList.remove('sidebar-advanced-apps-open');
    document.querySelectorAll('[data-launcher="more"]').forEach((button) => {
      button.classList.remove('active');
      button.setAttribute('aria-expanded', 'false');
    });
    if (overlay) {
      overlay.classList.add('closing');
      window.setTimeout(() => overlay.remove(), 230);
    }
    if (options.restoreFocus !== false) window.setTimeout(() => launcher?.focus?.(), 0);
  }

  // The launcher lists only apps this person has on this device (docs/architecture/app-experience.md).
  function launcherAppInExperience(entry){
    if (!entry.appId) return true;
    const result = window.FirstMateEmbeddableApps?.evaluateAccess?.(entry.appId);
    if (!result || result.reasons?.includes('missing_app')) return true;
    return !result.reasons.some((reason) => ['device', 'entitlement', 'organization_app_off'].includes(reason));
  }

  // The apps overlay lists apps a person opens: the portal tabs this person
  // has on this device (TabRegistry, already filtered by the organization's
  // switches and App experience) that the registry offers in the launcher
  // (`launcher_app_ids`; Settings and the Assistant say no) and whose
  // placement offers them here (left column or apps menu, never hidden).
  // Project window tabs, trays, banners and capability umbrellas are not
  // portal tabs, so they never appear. Adding apps is the separate catalog
  // (appCatalogEntries, behind "Manage apps and features").
  function appLauncherEntries(){
    const experience = window.Portal?.appExperience || {};
    const declared = new Set(Array.isArray(experience.app_ids) ? experience.app_ids : []);
    const launcher = Array.isArray(experience.launcher_app_ids) ? new Set(experience.launcher_app_ids) : null;
    return [...TabRegistry.tabs.values()]
      .filter((tab) => tab.appId && ['sidebar', 'more'].includes(tab.placement))
      .filter((tab) => !launcher || !declared.has(tab.appId) || launcher.has(tab.appId))
      .filter((tab) => launcherAppInExperience({ appId:tab.appId }))
      .map((tab) => {
        const runtimeApp = window.FirstMateEmbeddableApps?.getApp?.(tab.appId) || {};
        const capability = cleanText(runtimeApp.access?.capability, tab.access?.capability);
        return {
          key: tab.appId,
          appId: cleanText(tab.appId).toLowerCase(),
          capability,
          label: terminologyLabel(tab.terminologyKey, tab.title),
          icon: cleanText(tab.icon) || 'fa-circle',
          tabId: tab.id,
          placement: tab.placement,
          pinnable: true,
          pinned: tab.placement === 'sidebar',
          enabled: true,
          offered: tab.entitlement?.offered === true,
          statusPills: [...normalizeAppStatusPills(window.PlatformAPI?.capabilities?.current?.()?.definitions_by_key?.[capability]?.status_pills, runtimeApp.statusPills), ...(portalAppPill(tab.appId) ? [portalAppPill(tab.appId).kind === 'setup' ? {id:'setup',tone:'warning',label:portalAppPill(tab.appId).label} : {id:'new',tone:'new',label:portalAppPill(tab.appId).label}] : [])],
          setup: capability ? appSetupDescription(capability) : null
        };
      });
  }

  // An app in the apps menu, not in the left column, that shows "New" (offered, or not opened yet) puts "New" on the
  // More apps launcher too, or nobody would find it (GP-70). Only "New": a pending setup never marks the launcher.
  function moreAppsNewPill(){
    for (const entry of appLauncherEntries()) {
      if (entry.placement !== 'more') continue;
      const pill = portalAppPill(entry.key);
      if (pill?.kind === 'new') return pill;
    }
    return null;
  }

  // Opening an app from the overlay opens it. Its setup workflow runs instead
  // only while setup is required and not complete; optional or finished setup
  // stays in Settings and the add-apps catalog.
  function launcherSetupPending(entry){
    const setup = entry?.setup;
    return !!(!entry?.offered && setup && setup.launchable && setup.mode === 'required' && setup.status !== 'complete');
  }

  // An app with split-test versions carries a dev marker for picking one (development tools audience only, GP-607).
  function launcherVariantMarker(entry){
    try { return window.FirstMateEmbeddableApps?.variants?.marker?.(entry?.appId) || ''; } catch (_) { return ''; }
  }

  function openLauncherEntry(entry){
    if (!entry) return;
    closeAdvancedAppMenu({ restoreFocus:false });
    if (launcherSetupPending(entry)) {
      Promise.resolve(window.Portal?.appSetup?.run?.(entry.capability, { mode:'launch', entry, source:'advanced-app-menu' })).catch(() => null);
      return;
    }
    activateTab(entry.tabId, false, { history:'push', source:'advanced-app-menu' });
  }

  function renderAdvancedAppMenu(launcher = advancedAppMenuLauncher){
    if (!advancedAppMenuOpen || !advancedAppMenuEnabled()) {
      if (advancedAppMenuOpen) closeAdvancedAppMenu({ restoreFocus:false });
      return;
    }
    if (launcher) advancedAppMenuLauncher = launcher;
    advancedAppMenuAbort?.abort?.();
    advancedAppMenuAbort = new AbortController();
    const signal = advancedAppMenuAbort.signal;
    const sidebar = document.querySelector('.sidebar');
    sidebar?.classList.add('sidebar-advanced-apps-open');
    document.body.classList.add('fm-advanced-app-menu-open');
    document.querySelectorAll('[data-launcher="more"]').forEach((button) => {
      button.classList.add('active');
      button.setAttribute('aria-expanded', 'true');
    });

    const entries = appLauncherEntries();
    // Pinned apps lead in the left column's order, its home app first (GP-52).
    const pinnedOrder = pinnedAppIds();
    // A pinned view above every app opens first, so no app wears the house then (GP-742).
    const homeAppId = window.FirstMateLeftColumnPins?.launchPin?.(sidebarPortalTabs()) ? '' : pinnedOrder[0] || '';
    const pinnedRank = (entry) => {
      const index = pinnedOrder.indexOf(entry.appId);
      return index < 0 ? pinnedOrder.length : index;
    };
    const sorted = [...entries]
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (a.pinned && b.pinned ? pinnedRank(a) - pinnedRank(b) : 0) || a.label.localeCompare(b.label));
    if (!advancedAppMenuOrder) advancedAppMenuOrder = sorted.map((entry) => entry.key);
    const rank = (entry) => {
      const index = advancedAppMenuOrder.indexOf(entry.key);
      return index < 0 ? advancedAppMenuOrder.length : index;
    };
    const enabled = sorted.sort((a, b) => rank(a) - rank(b));
    const popped = advancedAppMenuPopped;
    advancedAppMenuPopped = '';
    const appTile = (entry, index) => {
      const setupRequired = launcherSetupPending(entry);
      const statusPills = entry.statusPills || [];
      const subviewExtras = window.FirstMateLeftColumnPins?.overlayTileExtras?.(entry) || { className:'', html:'' };
      return `
      <article class="fm-advanced-app-tile${entry.pinned ? ' is-pinned' : ' is-unpinned'}${subviewExtras.className}" style="--i:${index}" data-advanced-app-tile="${escapeHtml(entry.key)}"${entry.pinnable ? ` data-pin-drag-app="${escapeHtml(entry.appId)}"` : ''}>
        ${!entry.pinnable ? '' : `<button type="button" class="fm-advanced-app-pin${String(entry.pinned ? ' is-pinned' : '')}${entry.appId === popped ? ' is-pop' : ''}" data-advanced-app-pin="${String(escapeHtml(entry.appId))}" aria-pressed="${entry.pinned ? 'true' : 'false'}" aria-label="${((v2,v3,v4) => globalThis.PlatformLanguage?.htmlText("platform","m_be9d2ffc499cb4",`${v2} ${v3} ${v4} the sidebar`,{v2,v3,v4}) ?? `${v2} ${v3} ${v4} the sidebar`)(entry.pinned ? 'Unpin' : 'Pin',escapeHtml(entry.label),entry.pinned ? 'from' : 'to')}" title="${String(entry.pinned ? 'Unpin from sidebar' : 'Pin to sidebar')}"><i class="fas fa-thumbtack" aria-hidden="true"></i></button>`}
        ${statusPills.length ? ("<div class=\"fm-advanced-app-status-pills\" aria-label=\"" + (globalThis.PlatformLanguage?.htmlText("platform","m_bd09496c83ccd1","App status") ?? "App status") + "\">" + String(statusPills.map((pill) => `<span class="fm-advanced-app-status-pill is-${escapeHtml(pill.tone)}" data-status-pill="${escapeHtml(pill.id)}">${escapeHtml(pill.label)}</span>`).join('')) + "</div>") : ''}
        <div class="fm-advanced-app-icon-wrap">
          <button type="button" class="fm-advanced-app-icon-button" data-advanced-app-open="${escapeHtml(entry.key)}" aria-label="${setupRequired ? 'Set up' : 'Open'} ${escapeHtml(entry.label)}">
            <span class="fm-advanced-app-icon"><i class="fas ${escapeHtml(entry.icon)}" aria-hidden="true"></i></span>
          </button>
        </div>
        <button type="button" class="fm-advanced-app-open" data-advanced-app-open="${escapeHtml(entry.key)}" aria-label="${setupRequired ? 'Set up' : 'Open'} ${escapeHtml(entry.label)}"><strong>${entry.pinned && entry.appId === homeAppId ? `<i class="fas fa-house fm-advanced-app-home" data-advanced-app-home title="${(globalThis.PlatformLanguage?.htmlText("platform","m_ca7b8b550c1acc","Home: the app that opens first") ?? "Home: the app that opens first")}" aria-hidden="true"></i>` : ''}${escapeHtml(entry.label)}</strong></button>
        ${subviewExtras.html}
        ${launcherVariantMarker(entry)}
      </article>`;
    };

    let overlay = advancedAppMenuOverlay;
    const firstRender = !overlay;
    const focused = overlay?.contains(document.activeElement) && document.activeElement.matches?.(':focus-visible') ? document.activeElement : null;
    const focusSelector = !focused ? '' : focused.dataset.advancedAppPin ? `[data-advanced-app-pin="${CSS.escape(focused.dataset.advancedAppPin)}"]`
      : focused.dataset.advancedAppOpen ? `.${CSS.escape(focused.classList[0] || 'fm-advanced-app-open')}[data-advanced-app-open="${CSS.escape(focused.dataset.advancedAppOpen)}"]`
      : focused.dataset.advancedSidebarWidth ? `[data-advanced-sidebar-width="${CSS.escape(focused.dataset.advancedSidebarWidth)}"]`
      : focused.hasAttribute('data-advanced-apps-edit') ? '[data-advanced-apps-edit]' : '';
    const scrollTop = overlay?.querySelector('.fm-advanced-apps-scroll')?.scrollTop || 0;
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'fm-advanced-apps-overlay';
      document.body.appendChild(overlay);
      advancedAppMenuOverlay = overlay;
    }
    const setSidebarEdge = () => {
      const edge = Math.max(0, Math.round(sidebar?.getBoundingClientRect?.().right || 0));
      overlay.style.setProperty('--fm-advanced-sidebar-edge', `${edge}px`);
    };
    setSidebarEdge();
    window.setTimeout(setSidebarEdge, 210);
    const thinColumn = sidebarShownThin();
    overlay.dataset.thinColumn = String(thinColumn);
    overlay.innerHTML = `
      <section class="fm-advanced-apps-panel" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform","m_a151b65da51bfd","All apps") ?? "All apps")}">
        <button type="button" class="fm-advanced-apps-close" data-advanced-apps-close aria-label="${(globalThis.PlatformLanguage?.htmlText("platform","m_0838136c759dc3","Close apps") ?? "Close apps")}"><i class="fas fa-xmark" aria-hidden="true"></i></button>
        <div class="fm-advanced-apps-column"><div class="fm-advanced-apps-width" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform","m_7af6be7c241afb","Left column width") ?? "Left column width")}"><button type="button" data-advanced-sidebar-width="thin" aria-pressed="${thinColumn ? 'true' : 'false'}" title="${(globalThis.PlatformLanguage?.htmlText("platform","m_dedf030c4eae88","Narrow left column with instant tooltips") ?? "Narrow left column with instant tooltips")}"><i class="fas fa-grip-lines-vertical" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("platform","m_17c93bdd5a0f99","Thin") ?? "Thin")}</button><button type="button" data-advanced-sidebar-width="wide" aria-pressed="${thinColumn ? 'false' : 'true'}" title="${(globalThis.PlatformLanguage?.htmlText("platform","m_606db014592e3c","Full-width left column all the time") ?? "Full-width left column all the time")}"><i class="fas fa-table-columns" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("platform","m_9246870f32f935","Wide") ?? "Wide")}</button></div></div>
        <div class="fm-advanced-apps-scroll">
          <nav class="fm-advanced-apps-grid" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform","m_290b7f9d844e1e","Active apps") ?? "Active apps")}">${String(enabled.map((entry, index) => appTile(entry, index)).join(''))}</nav>
        </div>
        <footer><span class="fm-advanced-apps-edit-hint" aria-live="polite"></span><button type="button" class="fm-advanced-apps-edit" data-advanced-apps-edit aria-pressed="false"></button><button type="button" data-advanced-apps-manage><i class="fas fa-sliders" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("platform","m_1575b4a4cbcb3d"," Manage apps and features") ?? " Manage apps and features")}</button></footer>
      </section>`;

    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay) closeAdvancedAppMenu();
    }, { signal });
    overlay.querySelector('[data-advanced-apps-close]')?.addEventListener('click', () => closeAdvancedAppMenu(), { signal });
    overlay.querySelectorAll('[data-advanced-sidebar-width]').forEach((button) => button.addEventListener('click', () => setLeftColumnWidthMode(button.dataset.advancedSidebarWidth), { signal }));
    overlay.querySelector('[data-advanced-apps-manage]')?.addEventListener('click', () => {
      closeAdvancedAppMenu({ restoreFocus:false });
      window.Portal?.navigation?.navigate?.(
        { tab:'company_settings', sub:'app_flags', settingsView:'manage_apps', settingsEntity:'' },
        { source:'advanced-app-menu', ownedKeys:['tab', 'sub', 'settingsView'] }
      );
    }, { signal });
    const scroller = overlay.querySelector('.fm-advanced-apps-scroll');
    if (scroller && scrollTop) scroller.scrollTop = scrollTop;
    const setEditing = (editing) => {
      advancedAppMenuEditing = editing;
      overlay.classList.toggle('is-editing', editing);
      const edit = overlay.querySelector('[data-advanced-apps-edit]');
      if (edit) {
        edit.setAttribute('aria-pressed', String(editing));
        edit.innerHTML = editing
          ? `<i class="fas fa-check" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("platform","m_8cb6b086a0e69c","Done") ?? "Done")}`
          : `<i class="fas fa-thumbtack" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("platform","m_e29e003014f22e","Edit pins") ?? "Edit pins")}`;
      }
      const hint = overlay.querySelector('.fm-advanced-apps-edit-hint');
      // A finger also moves the pinned apps here (GP-126); a mouse moves them in the left column.
      const touch = window.matchMedia?.('(pointer: coarse)').matches === true;
      if (hint) hint.textContent = !editing ? '' : touch
        ? (globalThis.PlatformLanguage?.text("platform","m_3fde6ba70e6b09","Tap apps to pin or unpin them. Hold a pinned app and drag it to change the order.") ?? "Tap apps to pin or unpin them. Hold a pinned app and drag it to change the order.")
        : (globalThis.PlatformLanguage?.text("platform","m_03ae7f7f0d0d32","Tap apps to pin or unpin them.") ?? "Tap apps to pin or unpin them.");
    };
    setEditing(advancedAppMenuEditing);
    // The tile changes before the save: the left column moves with it at
    // once (Portal.appFlags.updatePlacements) and a failed save moves back.
    const toggleAppPin = (appId) => {
      const tile = [...overlay.querySelectorAll('[data-pin-drag-app]')].find((node) => node.dataset.pinDragApp === appId);
      if (!tile) return;
      const pinned = !tile.classList.contains('is-pinned');
      const pin = tile.querySelector('[data-advanced-app-pin]');
      tile.classList.toggle('is-pinned', pinned);
      tile.classList.toggle('is-unpinned', !pinned);
      pin?.classList.toggle('is-pinned', pinned);
      pin?.classList.add('is-pop');
      pin?.setAttribute('aria-pressed', String(pinned));
      advancedAppMenuPopped = appId;
      Promise.resolve(updateAdvancedAppPin(appId, pinned)).then(() => {
        if (!advancedAppMenuEditing) window.PlatformUI?.showToast?.(((v0) => globalThis.PlatformLanguage?.text("platform","m_3619e3a723d857",`${v0} the sidebar.`,{v0}) ?? `${v0} the sidebar.`)(pinned ? 'Pinned to' : 'Removed from'));
      }).catch((error) => {
        window.PlatformUI?.showToast?.(error?.message || 'Could not update the sidebar.');
        if (advancedAppMenuOpen) renderAdvancedAppMenu();
      });
    };
    overlay.querySelectorAll('[data-advanced-app-pin]').forEach((button) => button.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleAppPin(button.dataset.advancedAppPin);
    }, { signal }));
    overlay.querySelector('[data-advanced-apps-edit]')?.addEventListener('click', () => setEditing(!advancedAppMenuEditing), { signal });
    window.FirstMateLeftColumnPins?.bindOverlay?.(overlay, { signal });
    // A split-test version picked from a tile's dev marker (GP-607) opens that app in it.
    window.FirstMateEmbeddableApps?.variants?.bind?.(overlay, { signal, onPicked:(appId) => {
      const entry = appLauncherEntries().find((item) => item.appId === appId);
      if (entry) openLauncherEntry(entry);
    } });
    overlay.querySelectorAll('[data-advanced-app-open]').forEach((button) => button.addEventListener('click', () => {
      const entry = entries.find((item) => item.key === button.dataset.advancedAppOpen);
      if (advancedAppMenuEditing && entry?.pinnable) toggleAppPin(entry.appId);
      else if (!advancedAppMenuEditing) openLauncherEntry(entry);
    }, { signal }));
    // Touching and holding a tile starts pin edit mode, as on a phone's home
    // screen; the tap that ends the hold does nothing. Holding a pinned app
    // picks it up: dragging it puts the left column in a new order, the first
    // being the home app (GP-126). That is how touch orders the left column; a
    // mouse drags the column itself. A drag lets go of nothing until the save.
    let press = null;
    let lift = null;
    const endPress = () => {
      window.clearTimeout(press?.timer);
      press = null;
    };
    const gridTiles = () => [...overlay.querySelectorAll('.fm-advanced-apps-grid > .fm-advanced-app-tile')];
    const placeLifted = () => {
      if (!lift) return;
      lift.tile.style.translate = 'none';
      const rect = lift.tile.getBoundingClientRect();
      lift.tile.style.translate = `${Math.round(lift.x - lift.grabX - rect.left)}px ${Math.round(lift.y - lift.grabY - rect.top)}px`;
    };
    // The pinned app under the finger takes the lifted one's place, and the
    // tiles between slide to theirs.
    const reorderUnder = () => {
      const target = gridTiles().find((tile) => {
        if (tile === lift.tile || !tile.classList.contains('is-pinned')) return false;
        const rect = tile.getBoundingClientRect();
        return lift.x >= rect.left && lift.x <= rect.right && lift.y >= rect.top && lift.y <= rect.bottom;
      }) || null;
      if (target === lift.over) return;
      lift.over = target;
      if (!target) return;
      const before = new Map(gridTiles().map((tile) => [tile, tile.getBoundingClientRect()]));
      if (lift.tile.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING) target.after(lift.tile);
      else target.before(lift.tile);
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      before.forEach((from, tile) => {
        if (tile === lift.tile) return;
        tile.style.transition = 'none';
        tile.style.translate = 'none';
        const to = tile.getBoundingClientRect();
        if (Math.abs(from.left - to.left) < 1 && Math.abs(from.top - to.top) < 1) { tile.style.removeProperty('transition'); tile.style.removeProperty('translate'); return; }
        tile.style.translate = `${Math.round(from.left - to.left)}px ${Math.round(from.top - to.top)}px`;
        void tile.offsetWidth;
        tile.style.transition = 'translate .2s cubic-bezier(.2,.8,.2,1)';
        tile.style.translate = '0px 0px';
        window.setTimeout(() => { tile.style.removeProperty('transition'); tile.style.removeProperty('translate'); }, 220);
      });
    };
    // Near the top or bottom of the apps the grid scrolls under the finger.
    const scrollWhileLifted = () => {
      if (!lift) return;
      const scroller = overlay.querySelector('.fm-advanced-apps-scroll');
      const rect = scroller?.getBoundingClientRect();
      const edge = 56;
      const speed = !rect ? 0 : lift.y < rect.top + edge ? -Math.ceil((rect.top + edge - lift.y) / 5)
        : lift.y > rect.bottom - edge ? Math.ceil((lift.y - rect.bottom + edge) / 5) : 0;
      if (speed && scroller.scrollHeight > scroller.clientHeight) {
        const top = scroller.scrollTop;
        scroller.scrollTop = top + speed;
        if (scroller.scrollTop !== top) { reorderUnder(); placeLifted(); }
      }
      lift.frame = window.requestAnimationFrame(scrollWhileLifted);
    };
    const dropApp = (cancel = false) => {
      const drop = lift;
      lift = null;
      if (!drop) return;
      window.cancelAnimationFrame(drop.frame);
      ['pointermove', 'pointerup', 'pointercancel', 'keydown'].forEach((type) => window.removeEventListener(type, drop.listener, true));
      drop.tile.classList.remove('is-lifted');
      drop.tile.style.removeProperty('translate');
      overlay.classList.remove('is-reordering');
      advancedAppMenuQuietClicksUntil = Date.now() + 600;
      const pinnedIds = pinnedAppIds();
      const shown = gridTiles().filter((tile) => tile.classList.contains('is-pinned'))
        .map((tile) => cleanText(tile.dataset.pinDragApp).toLowerCase()).filter((id) => pinnedIds.includes(id));
      const ids = [...shown, ...pinnedIds.filter((id) => !shown.includes(id))];
      if (ids.join('|') === pinnedIds.join('|')) return;
      if (cancel || signal.aborted) {
        if (!signal.aborted && advancedAppMenuOpen) renderAdvancedAppMenu();
        return;
      }
      navigator.vibrate?.(8);
      Promise.resolve(saveSidebarAppOrder(ids)).catch((error) => {
        window.PlatformUI?.showToast?.(error?.message || 'Could not update the sidebar.');
        if (advancedAppMenuOpen) renderAdvancedAppMenu();
      });
    };
    const liftApp = (tile, x, y, pointerId) => {
      if (lift || !tile?.isConnected || !tile.classList.contains('is-pinned')) return;
      if (gridTiles().filter((node) => node.classList.contains('is-pinned')).length < 2) return;
      const rect = tile.getBoundingClientRect();
      lift = { tile, pointerId, x, y, grabX:x - rect.left, grabY:y - rect.top, over:null, frame:0 };
      lift.listener = (event) => {
        if (event.type === 'keydown') {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          dropApp(true);
          return;
        }
        if (!lift || event.pointerId !== lift.pointerId) return;
        if (event.type === 'pointermove') {
          lift.x = event.clientX;
          lift.y = event.clientY;
          reorderUnder();
          placeLifted();
        } else dropApp(event.type === 'pointercancel');
      };
      ['pointermove', 'pointerup', 'pointercancel', 'keydown'].forEach((type) => window.addEventListener(type, lift.listener, true));
      tile.classList.add('is-lifted');
      overlay.classList.add('is-reordering');
      placeLifted();
      lift.frame = window.requestAnimationFrame(scrollWhileLifted);
      navigator.vibrate?.(12);
    };
    signal.addEventListener('abort', () => dropApp(true), { once:true });
    overlay.addEventListener('pointerdown', (event) => {
      endPress();
      if (lift || event.pointerType !== 'touch' || event.isPrimary === false) return;
      const tile = event.target.closest?.('[data-pin-drag-app]');
      if (!tile || event.target.closest('.fm-advanced-app-subviews,[data-advanced-subviews-toggle]')) return;
      if (advancedAppMenuEditing && !tile.classList.contains('is-pinned')) return;
      const pointerId = event.pointerId;
      press = { x:event.clientX, y:event.clientY, timer:window.setTimeout(() => {
        const { x, y } = press || { x:event.clientX, y:event.clientY };
        press = null;
        advancedAppMenuQuietClicksUntil = Date.now() + 800;
        if (!advancedAppMenuEditing) {
          setEditing(true);
          navigator.vibrate?.(12);
        }
        liftApp(tile, x, y, pointerId);
      }, advancedAppMenuEditing ? 260 : 480) };
    }, { signal });
    overlay.addEventListener('pointermove', (event) => {
      if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) endPress();
    }, { signal });
    ['pointerup', 'pointercancel'].forEach((type) => overlay.addEventListener(type, endPress, { signal }));
    overlay.querySelector('.fm-advanced-apps-scroll')?.addEventListener('scroll', () => { if (!lift) endPress(); }, { signal, passive:true });
    // A lifted app is moved, not the page: the touch that carries it does not
    // scroll (this listener is there from the touch's start, so it may say so).
    overlay.addEventListener('touchmove', (event) => {
      if (lift && event.cancelable) event.preventDefault();
    }, { signal, passive:false });
    overlay.addEventListener('click', (event) => {
      if (Date.now() >= advancedAppMenuQuietClicksUntil) return;
      advancedAppMenuQuietClicksUntil = 0;
      event.preventDefault();
      event.stopPropagation();
    }, { signal, capture:true });
    overlay.addEventListener('contextmenu', (event) => {
      if (event.target.closest?.('.fm-advanced-app-tile')) event.preventDefault();
    }, { signal });
    overlay.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (advancedAppMenuEditing) setEditing(false);
      else closeAdvancedAppMenu();
    }, { signal });
    // An app's name stays on one line, smaller where it is wider than its
    // tile (and its sub-view chevron) allows, never broken mid-word
    // ("Communications", GP-473). A name of several words that would need a
    // font smaller than the floor wraps at a space instead. Every label is
    // reset, then measured together, then sized: no read after a write per label.
    const fitAppLabels = (base) => {
      const labels = [...overlay.querySelectorAll('.fm-advanced-apps-grid .fm-advanced-app-open strong')];
      const floor = Math.max(7, Math.round(base * 1.5) / 2);
      const sizeFor = (room, natural) => Math.floor(base * Math.max(0, room - 1) / natural * 2) / 2;
      // Measured unclamped and to the fraction of a pixel: a name a fraction
      // wider than its room otherwise reads as fitting and is cut to an
      // ellipsis ("Communicatio…" on a phone, GP-674).
      labels.forEach((label) => { label.style.removeProperty('font-size'); label.classList.remove('is-wrapped'); label.classList.add('is-measuring'); });
      const measured = labels.map((label) => {
        const box = label.parentElement;
        const style = box ? window.getComputedStyle(box) : null;
        const room = box ? box.getBoundingClientRect().width - parseFloat(style.paddingLeft || 0) - parseFloat(style.paddingRight || 0) : label.clientWidth;
        return [label.getBoundingClientRect().width, Math.max(0, room)];
      });
      labels.forEach((label) => label.classList.remove('is-measuring'));
      const wrapped = [];
      labels.forEach((label, index) => {
        const [natural, room] = measured[index];
        if (!room || natural <= room + 0.25) return;
        const size = sizeFor(room, natural);
        if (size >= floor || !/\s/.test(label.textContent.trim())) {
          label.style.fontSize = `${Math.max(floor, size)}px`;
          return;
        }
        label.classList.add('is-wrapped');
        wrapped.push(label);
      });
      if (!wrapped.length) return;
      // Wrapped at a space, the longest word is what must fit.
      const words = wrapped.map((label) => [label.scrollWidth, label.clientWidth]);
      wrapped.forEach((label, index) => {
        const [natural, room] = words[index];
        if (room && natural > room + 1) label.style.fontSize = `${Math.max(floor, sizeFor(room, natural))}px`;
      });
    };
    const fitAppGrid = () => {
      const viewport = overlay.querySelector('.fm-advanced-apps-scroll');
      const grid = overlay.querySelector('.fm-advanced-apps-grid');
      const count = enabled.length;
      const width = Math.max(0, viewport?.clientWidth || 0);
      const height = Math.max(0, viewport?.clientHeight || 0);
      if (!grid || !count || !width || !height) return;
      // Phones and small tablets: at least three columns of large tiles that
      // fill the width and scroll, with room for two lines of label (FM-480).
      const compact = window.matchMedia?.('(max-width: 820px)').matches === true;
      overlay.classList.toggle('is-compact', compact);
      if (compact) {
        const gap = width < 380 ? 8 : 12;
        const columns = Math.max(3, Math.min(6, Math.floor((width + gap) / (124 + gap))));
        const tile = Math.max(1, Math.floor(Math.min(156, (width - gap * (columns - 1)) / columns)));
        const controlSize = Math.max(26, Math.min(32, Math.round(tile * 0.24)));
        // A tile is only as tall as its parts (GP-130): the icon's glyph
        // starts just under a status pill (6px inset + 18px), then two lines
        // of label (an app's sub-view chevron sits beside it, not under it).
        const iconSize = Math.round(tile * 0.36);
        const iconFont = Math.round(tile * 0.25);
        const labelSize = tile < 112 ? 11 : 12;
        const iconTop = Math.max(6, 26 - Math.round((iconSize - iconFont) / 2));
        const tileHeight = iconTop + iconSize + 4 + Math.ceil(labelSize * 2.3) + 7;
        grid.style.setProperty('--fm-advanced-columns', String(columns));
        grid.style.setProperty('--fm-advanced-tile-size', `${tile}px`);
        grid.style.setProperty('--fm-advanced-tile-height', `${tileHeight}px`);
        grid.style.setProperty('--fm-advanced-grid-gap', `${gap}px`);
        grid.style.setProperty('--fm-advanced-icon-size', `${iconSize}px`);
        grid.style.setProperty('--fm-advanced-icon-font', `${iconFont}px`);
        grid.style.setProperty('--fm-advanced-label-size', `${labelSize}px`);
        grid.style.setProperty('--fm-advanced-control-size', `${controlSize}px`);
        grid.style.setProperty('--fm-advanced-tile-radius', `${Math.max(14, Math.round(tile * 0.14))}px`);
        grid.style.setProperty('--fm-advanced-icon-radius', '12px');
        grid.style.setProperty('--fm-advanced-tile-padding', '6px');
        grid.style.setProperty('--fm-advanced-tile-top', `${iconTop}px`);
        grid.style.setProperty('--fm-advanced-tile-gap', '4px');
        grid.style.setProperty('--fm-advanced-control-inset', '6px');
        grid.style.setProperty('--fm-advanced-control-radius', `${Math.round(controlSize * 0.32)}px`);
        grid.style.setProperty('--fm-advanced-control-font', `${Math.round(controlSize * 0.44)}px`);
        grid.style.setProperty('--fm-advanced-pill-height', '18px');
        grid.style.setProperty('--fm-advanced-pill-padding', '7px');
        grid.style.setProperty('--fm-advanced-pill-font', '10px');
        fitAppLabels(labelSize);
        return;
      }
      const gapRatio = 0.5;
      const edgeRatio = 1;
      let best = { columns:1, rows:count, tile:0 };
      for (let columns = 1; columns <= count; columns += 1) {
        const rows = Math.ceil(count / columns);
        const tile = Math.min(
          width / (columns + gapRatio * Math.max(0, columns - 1) + edgeRatio * 2),
          height / (rows + gapRatio * Math.max(0, rows - 1) + edgeRatio * 2)
        );
        const fill = count / (columns * rows);
        const score = tile * Math.pow(fill, 0.12);
        if (score > best.score || best.score == null) best = { columns, rows, tile, score };
      }
      const tileCap = Math.max(84, Math.min(width, height) * 0.28);
      const tile = Math.max(1, Math.floor(Math.min(best.tile, tileCap)));
      const gap = Math.max(1, Math.round(tile * gapRatio));
      grid.style.setProperty('--fm-advanced-columns', String(best.columns));
      grid.style.setProperty('--fm-advanced-tile-size', `${tile}px`);
      grid.style.setProperty('--fm-advanced-grid-gap', `${gap}px`);
      grid.style.setProperty('--fm-advanced-icon-size', `${Math.round(tile * 0.54)}px`);
      grid.style.setProperty('--fm-advanced-icon-font', `${Math.round(tile * 0.25)}px`);
      const labelSize = Math.max(9, Math.min(14, Math.round(tile * 0.075)));
      grid.style.setProperty('--fm-advanced-label-size', `${labelSize}px`);
      const controlSize = Math.max(22, Math.min(34, Math.round(tile * 0.18)));
      grid.style.setProperty('--fm-advanced-control-size', `${controlSize}px`);
      grid.style.setProperty('--fm-advanced-tile-radius', `${Math.max(12, Math.round(tile * 0.13))}px`);
      grid.style.setProperty('--fm-advanced-icon-radius', `${Math.max(10, Math.round(tile * 0.1))}px`);
      grid.style.setProperty('--fm-advanced-tile-padding', `${Math.max(5, Math.round(tile * 0.055))}px`);
      grid.style.setProperty('--fm-advanced-tile-gap', `${Math.max(2, Math.round(tile * 0.025))}px`);
      grid.style.setProperty('--fm-advanced-control-inset', `${Math.max(5, Math.round(tile * 0.055))}px`);
      grid.style.setProperty('--fm-advanced-control-radius', `${Math.max(6, Math.round(controlSize * 0.3))}px`);
      grid.style.setProperty('--fm-advanced-control-font', `${Math.max(9, Math.round(controlSize * 0.42))}px`);
      grid.style.setProperty('--fm-advanced-pill-height', `${Math.max(16, Math.round(controlSize * 0.72))}px`);
      grid.style.setProperty('--fm-advanced-pill-padding', `${Math.max(6, Math.round(controlSize * 0.3))}px`);
      grid.style.setProperty('--fm-advanced-pill-font', `${Math.max(8, Math.round(tile * 0.061))}px`);
      fitAppLabels(labelSize);
    };
    const syncAdvancedAppLayout = () => window.requestAnimationFrame(() => {
      setSidebarEdge();
      fitAppGrid();
    });
    window.addEventListener('resize', syncAdvancedAppLayout, { signal });
    // The overlay starts where the left column ends, however its width changes
    // (Thin and Wide, a resize).
    sidebar?.addEventListener('transitionend', setSidebarEdge, { signal });
    window.addEventListener('fm:sidebar-mode:changed', () => window.requestAnimationFrame(() => {
      if (!advancedAppMenuOpen || advancedAppMenuOverlay !== overlay) return;
      setSidebarEdge();
      if (overlay.dataset.thinColumn !== String(sidebarShownThin())) renderAdvancedAppMenu();
    }), { signal });
    if (window.ResizeObserver) {
      const resizeObserver = new ResizeObserver(syncAdvancedAppLayout);
      resizeObserver.observe(overlay.querySelector('.fm-advanced-apps-scroll'));
      if (sidebar) resizeObserver.observe(sidebar);
      signal.addEventListener('abort', () => resizeObserver.disconnect(), { once:true });
    }
    syncAdvancedAppLayout();
    window.setTimeout(syncAdvancedAppLayout, 220);
    // Names are measured in the portal font, so measure again once it has loaded.
    document.fonts?.ready?.then(() => { if (!signal.aborted) syncAdvancedAppLayout(); });
    if (focusSelector) overlay.querySelector(focusSelector)?.focus({ preventScroll:true });
    // A phone shows no focus ring but would light the first tile up.
    else if (firstRender && !window.matchMedia?.('(pointer: coarse)').matches) window.setTimeout(() => overlay.querySelector('[data-advanced-app-open]')?.focus(), 0);
  }

  function openAdvancedAppMenu(launcher){
    if (advancedAppMenuOpen) {
      closeAdvancedAppMenu();
      return;
    }
    window.FirstMateAccountSwitcher?.close?.();
    advancedAppMenuOpen = true;
    advancedAppMenuLauncher = launcher;
    // The left column shows its apps, to pin and order them (GP-52).
    if (sidebarAppsFeatureEnabled()) {
      sidebarModeUserSelected = true;
      setSidebarPanel('apps');
    }
    renderSidebarSections();
    renderAdvancedAppMenu(launcher);
    offerMoreAppsTour();
  }

  // The first time someone opens More apps, the guided experience
  // platform.more_apps_tour (config library) shows what it is for (GP-52):
  // every app, pins, the left column's order and home app, thin or wide, and
  // its sections. The guides runtime keeps who has seen it. Asked once per page.
  // The tour belongs to this opening of the menu (GP-209): closing it, even
  // while the runtime still waits on the server, ends the tour or keeps it from
  // drawing, and the next opening asks again.
  function offerMoreAppsTour(){
    if (moreAppsTourAsked || typeof window.FirstMateGuides?.play !== 'function') return;
    moreAppsTourAsked = true;
    const abort = new AbortController();
    moreAppsTourAbort?.abort?.();
    moreAppsTourAbort = abort;
    const showing = () => advancedAppMenuOpen && moreAppsTourAbort === abort && !abort.signal.aborted;
    window.setTimeout(() => {
      if (!showing()) { moreAppsTourAsked = false; return; }
      Promise.resolve(window.FirstMateGuides.play('platform.more_apps_tour', { showing, signal: abort.signal }))
        .then((outcome) => { if (['dropped', 'ended'].includes(outcome?.status)) moreAppsTourAsked = false; })
        .catch(() => { moreAppsTourAsked = false; })
        .finally(() => { if (moreAppsTourAbort === abort) moreAppsTourAbort = null; });
    }, 450);
  }

  function initSidebarAppScrolling(){
    const panel = document.getElementById('sidebarAppsPanel');
    const list = document.getElementById('sidebarMainLinks');
    const up = document.getElementById('sidebarAppsScrollUp');
    const down = document.getElementById('sidebarAppsScrollDown');
    if (!panel || !list || !up || !down) return;

    if (panel.__appScrollList !== list) {
      panel.__appScrollAbort?.abort?.();
      panel.__appScrollResizeObserver?.disconnect?.();
      panel.__appScrollMutationObserver?.disconnect?.();

      const abort = new AbortController();
      const update = () => {
        const maxScroll = Math.max(0, list.scrollHeight - list.clientHeight);
        const overflowing = maxScroll > 1;
        const canScrollUp = overflowing && list.scrollTop > 1;
        const canScrollDown = overflowing && list.scrollTop < maxScroll - 1;
        panel.classList.toggle('sidebar-apps-overflowing', overflowing);
        panel.classList.toggle('sidebar-apps-can-scroll-up', canScrollUp);
        panel.classList.toggle('sidebar-apps-can-scroll-down', canScrollDown);
        up.hidden = !canScrollUp;
        down.hidden = !canScrollDown;
      };
      const scrollByPage = (direction) => {
        const distance = Math.max(64, Math.min(240, list.clientHeight * .72));
        list.scrollBy({ top:direction * distance, behavior:'smooth' });
      };

      up.addEventListener('click', () => scrollByPage(-1), { signal:abort.signal });
      down.addEventListener('click', () => scrollByPage(1), { signal:abort.signal });
      list.addEventListener('scroll', update, { signal:abort.signal, passive:true });

      const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
      resizeObserver?.observe(panel);
      resizeObserver?.observe(list);
      const mutationObserver = typeof MutationObserver === 'function' ? new MutationObserver(update) : null;
      mutationObserver?.observe(list, { childList:true, subtree:true });

      panel.__appScrollList = list;
      panel.__appScrollAbort = abort;
      panel.__appScrollResizeObserver = resizeObserver;
      panel.__appScrollMutationObserver = mutationObserver;
      panel.__updateAppScrollControls = update;
    }

    requestAnimationFrame(() => panel.__updateAppScrollControls?.());
  }

  /* Settings is offered only when it has a page for this person (1M8-236): one of their own pages that the organization has
     switched on, or a page their permissions open. These are the gates of the sections in settings/company.js, which the
     server enforces per section; until the session's permissions arrive Settings stays. */
  const SETTINGS_PERMISSIONS = ['manage_company_settings', 'manage_company_users', 'manage_company_user_permissions', 'manage_report_settings', 'manage_billing', 'manage_payroll', 'manage_feed', 'manage_channels', 'view_platform_billing', 'manage_platform_billing'];
  function settingsAvailable(){
    const permissions = window.Portal?.currentUser?.permissions || {};
    if (!Object.keys(permissions).length) return true;
    if (SETTINGS_PERMISSIONS.some((key) => hasPerm(key))) return true;
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    const on = (group, key) => flags?.has?.(group, key) === true || flags?.value?.(group, key, false) === true;
    return on('platform', 'my_settings') || on('platform', 'left_column_settings') || on('apps', 'channels') || on('apps', 'notifications')
      || on('apps', 'comms') || on('mobile', 'app_download')
      || window.PlatformOffline?.state?.().controlled === true   // this device's offline settings
      || (on('apps', 'assistant') && ['use_assistant', 'view_projects', 'manage_projects'].some((key) => hasPerm(key)));
  }

  function renderSidebarLaunchers(container, list = []){
    if (!container) return;
    container.__launcherAbort?.abort?.();
    const launcherAbort = new AbortController();
    container.__launcherAbort = launcherAbort;
    const accountButton = preservedSidebarAccountButton || document.getElementById('accountSwitcherButton');
    if (accountButton) preservedSidebarAccountButton = accountButton;
    const accountFooter = document.querySelector('.sidebar-footer');
    if (accountButton && accountFooter && container.contains(accountButton)) accountFooter.appendChild(accountButton);
    container.innerHTML = '';
    container.classList.remove('sidebar-launchers-single', 'sidebar-launchers-split', 'sidebar-launchers-integrated');
    // The More Apps menu is the add-apps catalog: every discoverable app the
    // org has not enabled yet. Once that catalog is empty, this launcher
    // becomes a direct Apps Settings shortcut instead of opening an empty menu.
    const catalogApps = appCatalogEntries().filter((entry) => entry.addable);
    const assistantApp = list.find((tab) => tab.id === 'assistant');
    const hasMoreApps = catalogApps.length > 0 || !!assistantApp;
    const advancedMenu = advancedAppMenuEnabled();
    if (!advancedMenu && advancedAppMenuOpen) closeAdvancedAppMenu({ restoreFocus:false });
    const settingsTabId = ['company', 'settings'].join('_');
    const settingsTab = settingsAvailable() ? list.find((tab) => tab.id === settingsTabId && tab.placement === 'settings') : null;
    const capabilities = window.Portal?.capabilities || window.PlatformAPI?.capabilities;
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    // The organization's sidebar footer layout (platform.sidebar_footer_layout): "stacked" keeps the account on its
    // own full-width row at the bottom with the launchers in a row above it; "inline" puts the account in that row.
    const footerLayout = capabilities?.current?.()
      ? capabilities.value?.('platform.sidebar_footer_layout', 'stacked')
      : (flags?.current?.() ? flags.value?.('platform', 'sidebar_footer_layout', 'stacked') : 'stacked');
    const integratedUser = footerLayout === 'inline' && !!accountButton;
    document.getElementById('mainSidebar')?.setAttribute('data-footer-layout', integratedUser ? 'inline' : 'stacked');
    if (accountButton && !accountButton.querySelector('.fm-account-launcher-user')) {
      accountButton.insertAdjacentHTML('afterbegin', '<i class="fas fa-user fm-account-launcher-user" aria-hidden="true"></i>');
    }
    accountFooter?.classList.toggle('sidebar-user-integrated', integratedUser);
    accountButton?.classList.toggle('sidebar-launcher-icon', integratedUser);
    if (!integratedUser && accountButton && accountFooter && accountButton.parentElement !== accountFooter) accountFooter.appendChild(accountButton);
    const split = !!settingsTab;
    const iconRow = split || integratedUser;
    container.classList.add(integratedUser ? 'sidebar-launchers-integrated' : (split ? 'sidebar-launchers-split' : 'sidebar-launchers-single'));
    let closeMoreApps = () => {};
    let moreButtonRef = null;
    let morePopoverRef = null;
    let settingsButtonRef = null;

    const makeSingleLink = (icon, label) => {
      const item = document.createElement('div');
      item.className = 'fm-link bottom';
      item.setAttribute('role', 'button');
      item.tabIndex = 0;
      const iconHtml = icon === 'fm-nine-dot-icon'
        ? '<span class="fm-nine-dot-icon" aria-hidden="true"></span>'
        : `<i class="fas ${icon}" aria-hidden="true"></i>`;
      item.innerHTML = `<div class="ic">${iconHtml}</div><div class="tx">${label}</div>`;
      return item;
    };
    // Someone who does not arrange their own apps (App experience's experience option `arrange_apps`, off for crew
    // roles, GP-563) has no More apps: they keep the apps they are given, where they are given.
    const catalogEnabled = (capabilities?.current?.()
      ? capabilities.value?.('platform.more_apps', false) === true
      : flags?.value?.('platform', 'more_apps', false) === true) && window.Portal?.appExperience?.options?.arrange_apps !== false;
    if (catalogEnabled) {
      const launcherLabel = hasMoreApps ? 'More apps' : 'Apps';
      const resolvedLauncherLabel = advancedMenu ? 'Apps' : launcherLabel;
      const moreButton = iconRow ? document.createElement('button') : makeSingleLink('fm-nine-dot-icon', resolvedLauncherLabel);
      if (iconRow) moreButton.type = 'button';
      if (iconRow) moreButton.className = 'sidebar-launcher-icon';
      moreButton.dataset.launcher = 'more';
      moreButton.setAttribute('aria-label', resolvedLauncherLabel);
      if (hasMoreApps || advancedMenu) {
        moreButton.setAttribute('aria-haspopup', 'menu');
        moreButton.setAttribute('aria-expanded', 'false');
      }
      moreButton.title = resolvedLauncherLabel;
      if (iconRow) moreButton.innerHTML = '<span class="fm-nine-dot-icon" aria-hidden="true"></span>';
      const newPill = moreAppsNewPill();
      if (newPill) {
        const pill = document.createElement('span');
        pill.className = iconRow ? 'fm-more-apps-new' : 'fm-global-app-new';
        pill.dataset.moreAppsNew = '';
        pill.dataset.fmTooltipPill = 'new';
        pill.setAttribute('aria-hidden', 'true');
        pill.textContent = newPill.label;
        (iconRow ? moreButton : moreButton.querySelector('.tx'))?.appendChild(pill);
        moreButton.setAttribute('aria-label', `${resolvedLauncherLabel} (${newPill.label})`);
      }

      const popover = document.createElement('section');
      popover.className = 'fm-more-apps-popover';
      popover.setAttribute('role', 'menu');
      popover.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("platform","m_cba67dfaef4579","More FirstMate apps") ?? "More FirstMate apps"));
      popover.hidden = true;
      const preferredCatalogColumns = (count) => {
        if (count <= 3) return Math.max(1, count);
        if (count === 4) return 2;
        if (count <= 9) return 3;
        if (count <= 16) return 4;
        if (count <= 19) return 5;
        if (count <= 23) return 6;
        return 7;
      };
      const assistantTile = assistantApp ? `<div style="position:relative"><button type="button" class="fm-more-app" role="menuitem" data-active-app="assistant"><span class="fm-more-app-icon"><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i></span><span class="fm-more-app-name">${(globalThis.PlatformLanguage?.htmlText("platform","m_4aaef822b47692","FirstMate Assistant") ?? "FirstMate Assistant")}</span></button><button type="button" data-assistant-pin="${assistantApp.placement === 'sidebar' ? 'unpin' : 'pin'}" aria-label="${((v1) => globalThis.PlatformLanguage?.htmlText("platform","m_c411108185658e",`${v1} FirstMate Assistant`,{v1}) ?? `${v1} FirstMate Assistant`)(assistantApp.placement === 'sidebar' ? 'Unpin' : 'Pin')}" title="${((v2) => globalThis.PlatformLanguage?.htmlText("platform","m_75157fa1305ecd",`${v2} FirstMate Assistant`,{v2}) ?? `${v2} FirstMate Assistant`)(assistantApp.placement === 'sidebar' ? 'Unpin' : 'Pin')}" style="position:absolute;top:0;right:0;border:0;background:transparent;padding:8px;cursor:pointer;color:#667085"><i class="fas fa-thumbtack" aria-hidden="true"></i></button></div>` : '';
      const catalogGrid = (catalogApps.length || assistantApp) ? `<nav class="fm-more-apps-grid">${assistantTile}${catalogApps.map((entry) => `
        <button type="button" class="fm-more-app" role="menuitem" data-catalog-app="${escapeHtml(entry.key)}">
          <span class="fm-more-app-icon"><i class="fas ${escapeHtml(entry.icon)}" aria-hidden="true"></i></span>
          <span class="fm-more-app-name">${escapeHtml(entry.label)}</span>
          <span class="fm-more-app-desc">${escapeHtml(entry.stub)}</span>
        </button>`).join('')}</nav>` : `<div class="fm-more-apps-empty">${(globalThis.PlatformLanguage?.htmlText("platform","m_5f329f8bb1c9f0","Every available app is already on your platform.") ?? "Every available app is already on your platform.")}</div>`;
      popover.innerHTML = `<header class="fm-more-apps-head"><strong class="fm-more-apps-title">${(globalThis.PlatformLanguage?.htmlText("platform","m_cba67dfaef4579","More FirstMate apps") ?? "More FirstMate apps")}</strong><button type="button" data-more-apps-close aria-label="${(globalThis.PlatformLanguage?.htmlText("platform","m_3742924668fb10","Close") ?? "Close")}"><i class="fas fa-xmark" aria-hidden="true"></i></button></header>${String(catalogGrid)}<footer class="fm-more-apps-foot"><button type="button" data-more-apps-manage role="menuitem"><i class="fas fa-sliders" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("platform","m_c2d1b0f24c343f"," Manage my apps") ?? " Manage my apps")}</button></footer>`;
      let closeTimer = 0;
      const finishClose = () => {
        window.clearTimeout(closeTimer);
        closeTimer = 0;
        popover.hidden = true;
        popover.classList.remove('closing');
      };
      const close = () => {
        if (popover.hidden || popover.classList.contains('closing')) return;
        popover.classList.add('closing');
        moreButton.setAttribute('aria-expanded', 'false');
        closeTimer = window.setTimeout(finishClose, 220);
      };
      const positionPopover = () => {
        if (window.innerWidth <= 820) return;
        const anchor = moreButton.getBoundingClientRect();
        const viewportMargin = 16;
        const anchorGap = 12;
        const tileWidth = 124;
        const tileHeight = 116;
        const gridGap = 10;
        const horizontalChrome = 48;
        const verticalChrome = 146;
        const availableWidth = window.innerWidth - (viewportMargin * 2);
        const availableHeight = Math.max(240, anchor.top - anchorGap - viewportMargin);
        const maximumColumns = Math.max(1, Math.floor((availableWidth - horizontalChrome + gridGap) / (tileWidth + gridGap)));
        const tileCount = catalogApps.length + (assistantApp ? 1 : 0);
        const columns = Math.min(preferredCatalogColumns(tileCount), maximumColumns);
        const rows = Math.max(1, Math.ceil(tileCount / columns));
        const width = Math.min(960, availableWidth, Math.max(300, (columns * tileWidth) + ((columns - 1) * gridGap) + horizontalChrome));
        const height = Math.min(640, availableHeight, (rows * tileHeight) + ((rows - 1) * gridGap) + verticalChrome);
        const anchorCenter = anchor.left + (anchor.width / 2);
        const left = Math.max(viewportMargin, Math.min(anchorCenter - 32, window.innerWidth - viewportMargin - width));
        popover.style.setProperty('--fm-more-app-columns', String(columns));
        popover.style.setProperty('--fm-more-apps-left', `${Math.round(left)}px`);
        popover.style.setProperty('--fm-more-apps-bottom', `${Math.round(window.innerHeight - anchor.top + anchorGap)}px`);
        popover.style.setProperty('--fm-more-apps-width', `${Math.round(width)}px`);
        popover.style.setProperty('--fm-more-apps-height', `${Math.round(height)}px`);
        popover.style.setProperty('--fm-more-apps-caret-left', `${Math.round(anchorCenter - left)}px`);
      };
      closeMoreApps = advancedMenu ? () => closeAdvancedAppMenu({ restoreFocus:false }) : close;
      moreButtonRef = moreButton;
      morePopoverRef = popover;
      moreButton.addEventListener('click', (event) => {
        event.stopPropagation();
        window.FirstMateAccountSwitcher?.close?.();
        if (advancedMenu) {
          openAdvancedAppMenu(moreButton);
          return;
        }
        if (!hasMoreApps) {
          if (window.Portal?.navigation?.navigate) {
            window.Portal.navigation.navigate(
              { tab: settingsTabId, sub:'app_flags', settingsView:'manage_apps', settingsEntity:'' },
              { source:'apps-launcher', ownedKeys:['tab', 'sub', 'settingsView'] }
            );
          } else activateTab(settingsTabId, false, { history:'push', source:'apps-launcher' });
          return;
        }
        const opening = popover.hidden || popover.classList.contains('closing');
        if (opening) {
          window.clearTimeout(closeTimer);
          popover.classList.remove('closing');
          positionPopover();
          popover.hidden = false;
        } else close();
        moreButton.setAttribute('aria-expanded', opening ? 'true' : 'false');
        if (opening) (popover.querySelector('.fm-more-app') || popover.querySelector('[data-more-apps-manage]'))?.focus();
      });
      moreButton.addEventListener('keydown', (event) => {
        if (!iconRow && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); moreButton.click(); }
      });
      popover.querySelector('[data-more-apps-close]')?.addEventListener('click', () => { close(); moreButton.focus(); });
      popover.addEventListener('click', (event) => {
        const pin = event.target.closest?.('[data-assistant-pin]');
        if (pin) {
          pin.disabled = true;
          updateAdvancedAppPin('portal.assistant', pin.dataset.assistantPin === 'pin')
            .catch((error) => { pin.disabled = false; window.PlatformUI?.showToast?.(error?.message || 'Could not update the sidebar.'); });
          return;
        }
        if (event.target.closest?.('[data-active-app="assistant"]')) {
          close();
          activateTab('assistant', false, {history:'push', source:'more-apps'});
          return;
        }
        if (event.target.closest?.('[data-more-apps-manage]')) {
          close();
          if (window.Portal?.navigation?.navigate) {
            window.Portal.navigation.navigate(
              { tab: settingsTabId, sub:'app_flags', settingsView:'manage_apps', settingsEntity:'' },
              { source:'more-apps', ownedKeys:['tab', 'sub', 'settingsView'] }
            );
          } else activateTab(settingsTabId, false, { history:'push', source:'more-apps' });
          return;
        }
        const item = event.target.closest?.('[data-catalog-app]');
        if (!item) return;
        close();
        openAppCatalogModal(item.dataset.catalogApp, { source:'more-apps' });
      });
      popover.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') { close(); moreButton.focus(); }
      });
      document.addEventListener('click', (event) => {
        if (!container.contains(event.target)) close();
      }, { signal: launcherAbort.signal });
      window.addEventListener('resize', () => {
        if (!popover.hidden) positionPopover();
      }, { signal: launcherAbort.signal });
      container.append(moreButton, popover);
      if (advancedMenu && advancedAppMenuOpen) renderAdvancedAppMenu(moreButton);
    }
    if (split && !integratedUser) {
      const divider = document.createElement('span');
      divider.className = 'sidebar-launcher-divider';
      divider.setAttribute('aria-hidden', 'true');
      container.appendChild(divider);
    }
    if (settingsTab) {
      const settingsButton = iconRow ? document.createElement('button') : makeSingleLink('fa-gear', 'Settings');
      if (iconRow) settingsButton.type = 'button';
      if (iconRow) settingsButton.className = 'sidebar-launcher-icon';
      settingsButton.dataset.tab = settingsTab.id;
      settingsButton.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("platform","m_7d461dc7d355cc","Settings") ?? "Settings"));
      settingsButton.title = (globalThis.PlatformLanguage?.text("platform","m_7d461dc7d355cc","Settings") ?? "Settings");
      if (iconRow) settingsButton.innerHTML = '<i class="fas fa-gear" aria-hidden="true"></i>';
      settingsButton.addEventListener('click', () => {
        closeMoreApps();
        activateTab(settingsTab.id, false, { history:'push', source:'settings-launcher' });
      });
      settingsButton.addEventListener('keydown', (event) => {
        if (!iconRow && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); settingsButton.click(); }
      });
      container.appendChild(settingsButton);
      settingsButtonRef = settingsButton;
      if (split && !integratedUser) {
        // Settings leads the row. With the More apps launcher off there is nothing after the divider yet (the
        // help divider follows); append() would write a missing node as the text "null", so only real nodes move.
        const moreButton = container.querySelector('[data-launcher="more"]');
        const divider = moreButton ? container.querySelector('.sidebar-launcher-divider') : null;
        const popover = container.querySelector('.fm-more-apps-popover');
        if (!moreButton) container.querySelector('.sidebar-launcher-divider')?.remove();
        container.append(...[settingsButton, divider, moreButton, popover].filter(Boolean));
      }
    }
    // Help & support is offered to everyone, whatever their permissions or apps (1M8-243): it opens the help card
    // (libraries/apps/help/app.js, support@1m8.ai). It sits with the launchers; a floating button covered chat composers.
    const helpLabel = (globalThis.PlatformLanguage?.text("platform","help_and_support","Help & support") ?? "Help & support");
    const helpButton = iconRow ? document.createElement('button') : makeSingleLink('fa-circle-question', '');
    if (iconRow) {
      helpButton.type = 'button';
      helpButton.className = 'sidebar-launcher-icon';
      helpButton.innerHTML = '<i class="fas fa-circle-question" aria-hidden="true"></i>';
    } else {
      helpButton.querySelector('.tx').textContent = helpLabel;
    }
    helpButton.dataset.launcher = 'help';
    helpButton.dataset.fmHelpOpen = '';
    helpButton.setAttribute('aria-label', helpLabel);
    helpButton.setAttribute('aria-haspopup', 'dialog');
    helpButton.title = helpLabel;
    helpButton.addEventListener('click', () => {
      closeMoreApps();
      window.FirstMateHelp?.toggle?.(helpButton);
    });
    helpButton.addEventListener('keydown', (event) => {
      if (!iconRow && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); helpButton.click(); }
    });
    if (split && !integratedUser) {
      const last = [...container.children].filter((node) => !node.classList.contains('fm-more-apps-popover')).pop();
      if (last && !last.classList.contains('sidebar-launcher-divider')) {
        const divider = document.createElement('span');
        divider.className = 'sidebar-launcher-divider';
        divider.setAttribute('aria-hidden', 'true');
        container.appendChild(divider);
      }
      container.appendChild(helpButton);
    } else if (!integratedUser) {
      container.appendChild(helpButton);
    }
    if (integratedUser && accountButton) {
      accountButton.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("platform","m_5daff8195c98c2","User and accounts") ?? "User and accounts"));
      accountButton.title = (globalThis.PlatformLanguage?.text("platform","m_5daff8195c98c2","User and accounts") ?? "User and accounts");
      accountButton.addEventListener('click', closeMoreApps, { signal: launcherAbort.signal });
      const launchers = [settingsButtonRef, moreButtonRef, helpButton, accountButton].filter(Boolean);
      const row = [];
      launchers.forEach((launcher, index) => {
        if (index) {
          const divider = document.createElement('span');
          divider.className = 'sidebar-launcher-divider';
          divider.setAttribute('aria-hidden', 'true');
          row.push(divider);
        }
        row.push(launcher);
      });
      document.getElementById('sidebarLogoutLow')?.remove();
      container.append(...row, ...(morePopoverRef ? [morePopoverRef] : []));
    } else if (accountButton) {
      accountButton.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("platform","m_306d6be0a27c61","Choose account") ?? "Choose account"));
      accountButton.removeAttribute('title');
    }
    // The row holds only launchers and dividers: a stray text node (a missing launcher written as "null") is
    // never shown, and nor is a divider with nothing after it.
    [...container.childNodes].forEach((node) => { if (node.nodeType !== Node.ELEMENT_NODE) node.remove(); });
    const shown = [...container.children].filter((node) => !node.classList.contains('fm-more-apps-popover'));
    if (shown.at(-1)?.classList.contains('sidebar-launcher-divider')) shown.at(-1).remove();
  }

  // The left column's order: by placement, then the pinned apps in the organization's order (`app_order`, GP-52:
  // set in More apps, the first is the home app the portal opens on), then apps in use, then apps still waiting on
  // setup ("Setup required"), then apps not started yet ("New"), each by the tab's order (FM-479). A new app never
  // sits above one people use unless it was put there.
  function portalTabUseRank(tab){
    const kind = portalAppPill(tab?.appId)?.kind;
    return kind === 'new' ? 2 : kind === 'setup' ? 1 : 0;
  }
  function pinnedAppOrder(){
    const order = window.PlatformAPI?.appFlags?.current?.()?.app_order;
    return Array.isArray(order) ? order.map((id) => cleanText(id).toLowerCase()).filter(Boolean) : [];
  }
  function sortPortalTabs(tabs){
    const placementOrder = { sidebar:0, more:1, settings:2 };
    const rank = new Map(tabs.map((tab) => [tab, portalTabUseRank(tab)]));
    const order = pinnedAppOrder();
    const listed = new Map(tabs.map((tab) => {
      const index = tab.placement === 'sidebar' ? order.indexOf(cleanText(tab.appId).toLowerCase()) : -1;
      return [tab, index < 0 ? order.length : index];
    }));
    return [...tabs].sort((a, b) => (
      (placementOrder[a.placement] ?? 3) - (placementOrder[b.placement] ?? 3)
      || listed.get(a) - listed.get(b)
      || rank.get(a) - rank.get(b)
      || a.order - b.order
    ));
  }
  // The apps in the left column, top first: the first is the home app.
  function pinnedAppIds(){
    return sortPortalTabs([...TabRegistry.tabs.values()].filter((tab) => tab.placement === 'sidebar' && tab.appId))
      .map((tab) => cleanText(tab.appId).toLowerCase());
  }
  // Saves the left column's apps in this order. Apps this person does not see
  // keep their place in the saved order after them.
  function saveSidebarAppOrder(ids){
    const next = [...ids, ...pinnedAppOrder().filter((id) => !ids.includes(id))];
    advancedAppMenuOrder = null;
    const placements = { ...(window.Portal?.appFlags?.current?.()?.app_placements || {}) };
    return window.Portal?.appFlags?.updatePlacements?.(placements, next);
  }
  // Dragging an app up or down the left column while More apps is open moves
  // it there (GP-52). Mouse and pen only: on touch the arrows do it, and the
  // column keeps scrolling.
  let sidebarAppDrag = null;
  function sidebarAppLinks(){
    return [...document.querySelectorAll('#sidebarMainLinks .fm-link[data-sidebar-app]')];
  }
  // Every row of the left column, apps and pinned views alike, top first.
  function sidebarColumnLinks(){
    return [...(document.getElementById('sidebarMainLinks')?.children || [])].filter((node) => node.classList.contains('fm-link'));
  }
  const sidebarColumnLayout = () => sidebarColumnLinks().map((node) => node.dataset.sidebarApp || node.dataset.subviewKey || node.dataset.tab || '').join('|');
  function endSidebarAppDrag(cancel = false){
    const drag = sidebarAppDrag;
    sidebarAppDrag = null;
    if (!drag) return;
    window.removeEventListener('pointermove', moveSidebarAppDrag, true);
    window.removeEventListener('pointerup', finishSidebarAppDrag, true);
    window.removeEventListener('pointercancel', cancelSidebarAppDrag, true);
    window.removeEventListener('keydown', escapeSidebarAppDrag, true);
    if (!drag.started) return;
    drag.link.classList.remove('is-reordering');
    drag.link.style.removeProperty('transform');
    document.getElementById('sidebarMainLinks')?.classList.remove('fm-sidebar-apps-reordering');
    const block = (event) => { event.preventDefault(); event.stopPropagation(); };
    window.addEventListener('click', block, { capture:true, once:true });
    window.setTimeout(() => window.removeEventListener('click', block, { capture:true }), 400);
    const ids = sidebarAppLinks().map((node) => node.dataset.sidebarApp);
    const moved = sidebarColumnLayout() !== drag.layout;
    if (cancel || !moved) {
      if (moved) renderTabs();
      return;
    }
    // The column stays as it was dropped (GP-719): the pinned views keep the places they are shown in, so none of
    // them moves in above or below the app after the save; then the apps' order is saved.
    window.FirstMateLeftColumnPins?.saveColumnPlaces?.();
    if (ids.join('|') === drag.before) return;
    Promise.resolve(saveSidebarAppOrder(ids)).catch((error) => window.PlatformUI?.showToast?.(error?.message || 'Could not update the sidebar.'));
  }
  function moveSidebarAppDrag(event){
    const drag = sidebarAppDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.started) {
      if (Math.abs(event.clientY - drag.startY) < 5) return;
      drag.started = true;
      drag.link.classList.add('is-reordering');
      document.getElementById('sidebarMainLinks')?.classList.add('fm-sidebar-apps-reordering');
      window.getSelection?.()?.removeAllRanges?.();
    }
    event.preventDefault();
    // The app moves among every row the column shows, pinned views included, so it lands where the pointer lets go
    // (GP-719: hiding the pinned views while dragging moved the rows under the pointer, and they came back on drop).
    const others = sidebarColumnLinks().filter((node) => node !== drag.link);
    const before = others.find((node) => {
      const rect = node.getBoundingClientRect();
      return event.clientY < rect.top + rect.height / 2;
    });
    const last = others.at(-1);
    if (before) {
      if (drag.link.nextElementSibling !== before) before.before(drag.link);
    } else if (last && last.nextElementSibling !== drag.link) last.after(drag.link);
    drag.link.style.transform = 'none';
    const rect = drag.link.getBoundingClientRect();
    drag.link.style.transform = `translateY(${Math.round(event.clientY - drag.grabY - rect.top)}px)`;
  }
  function finishSidebarAppDrag(event){
    if (sidebarAppDrag && event.pointerId === sidebarAppDrag.pointerId) endSidebarAppDrag(false);
  }
  function cancelSidebarAppDrag(){
    endSidebarAppDrag(true);
  }
  function escapeSidebarAppDrag(event){
    if (event.key !== 'Escape' || !sidebarAppDrag?.started) return;
    event.preventDefault();
    event.stopPropagation();
    endSidebarAppDrag(true);
  }
  function startSidebarAppDrag(event){
    if (sidebarAppDrag || event.button !== 0 || event.pointerType === 'touch' || event.isPrimary === false) return;
    const link = event.target.closest?.('#sidebarMainLinks .fm-link[data-sidebar-app]');
    if (!link || !link.closest('.sidebar-advanced-apps-open') || event.target.closest('button')) return;
    if (sidebarAppLinks().length < 2) return;
    sidebarAppDrag = {
      link,
      pointerId: event.pointerId,
      startY: event.clientY,
      grabY: event.clientY - link.getBoundingClientRect().top,
      started: false,
      before: sidebarAppLinks().map((node) => node.dataset.sidebarApp).join('|'),
      layout: sidebarColumnLayout()
    };
    window.addEventListener('pointermove', moveSidebarAppDrag, true);
    window.addEventListener('pointerup', finishSidebarAppDrag, true);
    window.addEventListener('pointercancel', cancelSidebarAppDrag, true);
    window.addEventListener('keydown', escapeSidebarAppDrag, true);
  }
  document.addEventListener('pointerdown', startSidebarAppDrag, true);
  function moveSidebarApp(appId, offset){
    const ids = pinnedAppIds();
    const from = ids.indexOf(cleanText(appId).toLowerCase());
    const to = from + offset;
    if (from < 0 || to < 0 || to >= ids.length) return null;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    return saveSidebarAppOrder(ids);
  }

  // The tabs the portal can open, in the left column's order.
  function sidebarPortalTabs(){
    return sortPortalTabs([...TabRegistry.tabs.values()].filter((tab) => (
      tab.placement !== 'hidden' && (tab.placement !== 'settings' || tab.id === 'company_settings')
    )));
  }

  // Pinned app subviews are personal (left-column-pins.js). Each sits where
  // the person dragged it (after an app's link, or at the top; GP-474), else
  // follows its app's link, or the last link before it when the app is not pinned.
  function insertSidebarSubviewLinks(mainLinks = document.getElementById('sidebarMainLinks'), list = null){
    const pins = window.FirstMateLeftColumnPins;
    if (!mainLinks || !pins?.pinnedSubviews) return;
    mainLinks.querySelectorAll('.fm-link-subview').forEach((node) => node.remove());
    const tabs = list || sidebarPortalTabs();
    const placed = pins.placedSubviews?.(tabs.map((tab) => tab.id));
    let cursor = null;
    const add = (subview) => {
      const parent = tabs.find((tab) => tab.id === subview.tabId);
      const link = pins.sidebarLink(subview, {
        showUnpin: advancedAppMenuEnabled(),
        parentLabel: parent ? terminologyLabel(parent.terminologyKey, parent.title) : ''
      });
      if (cursor) cursor.after(link);
      else mainLinks.prepend(link);
      cursor = link;
    };
    (placed?.top || []).forEach(add);
    tabs.forEach((tab) => {
      const own = [...mainLinks.children].find((node) => node.dataset?.tab === tab.id);
      if (own) cursor = own;
      (placed ? placed.after.get(tab.id) || [] : pins.pinnedSubviews(tab.appId)).forEach(add);
    });
    pins.syncActive?.();
    window.requestAnimationFrame(() => pins.syncActive?.());
  }

  function renderTabs(){
    if (!TabRegistry.routesReady) return;
    syncPortalTabsFromRuntime();
    const links = ensureSidebarLinksContainer();
    const panels = document.getElementById('mainPanels');
    if (!links || !panels) return;

    const list = sidebarPortalTabs();
    const availableIds = new Set(list.map((tab) => tab.id));
    let currentRoute = routeState();
    // A tab we do not recognise yet may belong to a project modal — but not
    // when the route points at a global-scope viewer, where the tab is a
    // portal tab whose app simply has not registered yet.
    const globalScopeRoute = String(currentRoute.photoScope || '').toLowerCase() === 'feed';
    if (currentRoute.project && currentRoute.tab && !availableIds.has(currentRoute.tab) && !currentRoute.projectTab && !globalScopeRoute) {
      setRouteState({ projectTab: currentRoute.tab, tab: null });
    }

    // While impersonating, the banner's offset (a class, not body:has(#impersonationBanner): GP-440).
    document.body.classList.toggle('fm-impersonating', !!document.getElementById('impersonationBanner'));
    injectCSS('sidebar_links', `
      .fm-global-app-new{display:inline-block;margin-left:7px;padding:2px 6px;border-radius:99px;background:#e8f5ee;color:#0f6b3a;font-size:9px;font-weight:800;line-height:1.4;vertical-align:middle}
      .fm-global-app-new.fm-global-app-pill--setup{background:#fff0cb;color:#794c00}
      .fm-advanced-app-status-pill.is-new{background:#e8f5ee;color:#0f6b3a}
      #sidebarLinks{
        margin-top: 0;
        display:flex;
        flex-direction:column;
        flex:1;
        min-height:0;
        overflow:hidden;
        gap: 10px;
        padding: 0 6px;
      }
      #sidebarMainLinks,
      #sidebarBottomLinks{
        display:flex;
        flex-direction:column;
        gap: 10px;
      }
      #sidebarMainLinks{
        flex:1 1 auto;
        min-height:0;
        overflow-x:hidden;
        overflow-y:auto;
        overscroll-behavior:contain;
        scrollbar-width:none;
        scroll-behavior:smooth;
      }
      #sidebarMainLinks::-webkit-scrollbar{display:none}
      #sidebarBottomLinks{
        margin-top:auto!important;
        flex:0 0 auto;
        position:relative;
      }
      #sidebarBottomLinks.sidebar-launchers-split{display:grid;grid-template-columns:none;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr) 1px;align-items:center;gap:0}
      .sidebar-scroll:has(>#sidebarBottomLinks.sidebar-launchers-integrated){padding-bottom:var(--fm-sidebar-safe-bottom,env(safe-area-inset-bottom,0px))}
      #sidebarBottomLinks.sidebar-launchers-integrated{display:flex;flex-direction:row;align-items:center;gap:0;border-top:1px solid rgba(0,0,0,.06);padding:7px 0}
      #sidebarBottomLinks.sidebar-launchers-integrated>.sidebar-launcher-icon{flex:1 1 0;width:auto}
      #sidebarBottomLinks.sidebar-launchers-single{flex-direction:column;align-items:stretch}
      #sidebarBottomLinks>.fm-link{width:100%;text-align:left}
      .sidebar-launcher-icon{display:grid;place-items:center;justify-self:center;width:28px;height:32px;padding:0;border:0;background:transparent;color:#6b7280;font:inherit;font-size:15px;line-height:1;text-align:center;cursor:pointer}
      #sidebarBottomLinks .sidebar-launcher-icon.active{color:#6b7280}
      /* "New" on the More apps icon (GP-70); on phones a round star badge, as the project window's tabs (tab-guides.js). */
      .sidebar-launcher-icon[data-launcher="more"]{position:relative}
      .fm-more-apps-new{position:absolute;top:-6px;right:-9px;padding:1px 4px;border-radius:99px;background:#e8f5ee;color:#0f6b3a;box-shadow:0 0 0 1.5px #fff;font-size:8px;font-weight:800;line-height:1.4;white-space:nowrap;pointer-events:none}
      @media(max-width:820px){.fm-more-apps-new{top:2px;right:auto;left:calc(50% + 3px);width:13px;height:13px;padding:0;display:grid;place-items:center;border-radius:50%;background:#16a34a;box-shadow:0 0 0 1.5px #fff,0 1px 2px 1.5px rgba(15,23,42,.18);font-size:0;line-height:0}.fm-more-apps-new::before{content:"";width:9px;height:9px;background:#fff;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M12 1.5l3.2 6.9 7.5.9-5.5 5.2 1.4 7.5L12 18.3 5.4 22l1.4-7.5L1.3 9.3l7.5-.9z'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M12 1.5l3.2 6.9 7.5.9-5.5 5.2 1.4 7.5L12 18.3 5.4 22l1.4-7.5L1.3 9.3l7.5-.9z'/%3E%3C/svg%3E") center/contain no-repeat}}
      .sidebar-launcher-divider{width:1px;height:22px;background:#e3e6eb;flex:0 0 1px}
      #sidebarBottomLinks.sidebar-launchers-split + .sidebar-footer{margin-top:-6px;padding-top:7px}
      .sidebar-footer.sidebar-user-integrated{display:none!important}
      #sidebarBottomLinks .fm-account-switcher-trigger.sidebar-launcher-icon{display:grid;min-width:0;border-radius:0;background:transparent!important;text-align:center!important}
      #sidebarBottomLinks .fm-account-switcher-trigger.sidebar-launcher-icon .fm-account-avatar,#sidebarBottomLinks .fm-account-switcher-trigger.sidebar-launcher-icon .fm-account-trigger-copy,#sidebarBottomLinks .fm-account-switcher-trigger.sidebar-launcher-icon .fm-account-trigger-chevron{display:none}
      .fm-account-launcher-user{display:none}.fm-account-switcher-trigger.sidebar-launcher-icon .fm-account-launcher-user{display:inline-block}
      @keyframes fmAdvancedAppsReveal{from{opacity:0}to{opacity:1}}
      @keyframes fmAdvancedAppsPanelIn{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:translateY(0)}}
      @keyframes fmAdvancedAppsDismiss{to{opacity:0}}
      @keyframes fmSidebarPinIn{from{opacity:0;transform:translate(10px,-50%) rotate(-18deg)}to{opacity:1;transform:translate(0,-50%) rotate(0)}}
      @media(min-width:821px){.sidebar.sidebar-compact:not(.sidebar-manual).sidebar-advanced-apps-open{width:var(--sidebar);margin-right:0}.sidebar.sidebar-compact.sidebar-compact-overlap.sidebar-advanced-apps-open{margin-right:0}}
      .fm-sidebar-app-pin{position:absolute;top:50%;right:2px;width:28px;height:28px;padding:0;border:0;border-radius:8px;background:transparent;color:#98a2b3;opacity:0;pointer-events:none;cursor:pointer;transform:translate(10px,-50%) rotate(-18deg);transition:opacity .16s ease,background .16s ease,color .16s ease,transform .22s ease}
      /* Editing the left column (More apps open, GP-700): a grip on the left of what can be dragged, the pin on the right. The grip is 8x12 on a 4px grid: two columns, three whole rows of dots (GP-714). */
      .sidebar-advanced-apps-open .fm-link{padding-left:18px;padding-right:32px}
      .sidebar-advanced-apps-open .fm-link[data-sidebar-app]::before{content:'';position:absolute;left:4px;top:50%;width:8px;height:12px;transform:translateY(-50%);background-image:radial-gradient(circle,#98a2b3 1.25px,transparent 1.6px);background-size:4px 4px;pointer-events:none}
      .sidebar-advanced-apps-open .fm-sidebar-app-pin{opacity:1;pointer-events:auto;transform:translate(0,-50%);animation:fmSidebarPinIn .28s cubic-bezier(.2,.9,.25,1) both}
      .fm-sidebar-app-home,.fm-sidebar-app-move{display:none}
      .sidebar-advanced-apps-open .fm-link[data-sidebar-app]{padding-right:32px}
      #sidebarMainLinks>.fm-link:not(:first-child) .fm-sidebar-app-home{display:none}
      .sidebar-advanced-apps-open .fm-sidebar-app-home{display:inline-grid;place-items:center;flex:0 0 auto;width:20px;height:20px;margin-left:auto;border-radius:6px;background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025));font-size:10px}
      .sidebar-advanced-apps-open .fm-sidebar-app-move{position:absolute;top:50%;right:32px;display:flex;gap:2px;padding:2px;border-radius:8px;background:#fff;box-shadow:0 2px 8px rgba(15,23,42,.14);opacity:0;pointer-events:none;transform:translateY(-50%);transition:opacity .14s ease}
      .sidebar-advanced-apps-open .fm-link[data-sidebar-app]:hover .fm-sidebar-app-move,.sidebar-advanced-apps-open .fm-link[data-sidebar-app]:focus-within .fm-sidebar-app-move{opacity:1;pointer-events:auto}
      .fm-sidebar-app-move button{width:22px;height:22px;padding:0;border:0;border-radius:6px;background:transparent;color:#667085;font-size:10px;cursor:pointer}
      .fm-sidebar-app-move button:hover,.fm-sidebar-app-move button:focus-visible{background:#f1f3f5;color:var(--primary-readable,var(--primary,#d93025));outline:none}
      .fm-sidebar-app-move button:disabled{opacity:.3;cursor:default;background:transparent;color:#98a2b3}
      .sidebar-advanced-apps-open .fm-link[data-sidebar-app]{cursor:grab}
      .fm-sidebar-apps-reordering .fm-link{transition:none}
      .fm-link.is-reordering{z-index:3;cursor:grabbing;background:#fff;box-shadow:0 8px 20px rgba(15,23,42,.18)}
      .fm-link.is-reordering .fm-sidebar-app-move{opacity:0!important}
      @media(min-width:821px){.sidebar.sidebar-compact.sidebar-manual:not(.sidebar-compact-expanded) .fm-sidebar-app-move,.sidebar.sidebar-compact.sidebar-manual:not(.sidebar-compact-expanded) .fm-sidebar-app-home{display:none}}
      .fm-advanced-apps-column{position:absolute;z-index:3;top:calc(-1 * clamp(10px,1.5vw,24px));left:calc(-1 * clamp(10px,1.5vw,24px));display:flex;align-items:center;gap:8px}
      .fm-advanced-apps-width{display:flex;gap:2px;padding:3px;border:1px solid rgba(255,255,255,.18);border-radius:11px;background:rgba(16,24,40,.92);box-shadow:0 6px 18px rgba(0,0,0,.24)}
      .fm-advanced-apps-width button{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 11px;border:0;border-radius:8px;background:transparent;color:rgba(255,255,255,.72);font:inherit;font-size:11px;font-weight:900;cursor:pointer;transition:background .16s ease,color .16s ease}
      .fm-advanced-apps-width button:hover,.fm-advanced-apps-width button:focus-visible{background:rgba(255,255,255,.15);color:#fff;outline:none}
      .fm-advanced-apps-width button[aria-pressed="true"]{background:#fff;color:#101828}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-apps-column{display:none}
      @media(max-width:820px){.fm-advanced-apps-column{display:none}}
      .fm-advanced-app-home{margin-right:.4em;color:var(--primary-readable,var(--primary,#d93025));font-size:.9em}
      .fm-sidebar-sections{display:none}
      @media(min-width:821px){.sidebar.sidebar-instant-tooltips.sidebar-compact:not(.sidebar-compact-expanded) .sidebar-mode-tabs{display:none!important}}
      .fm-sidebar-section{position:relative;display:flex;align-items:center;justify-content:center;min-width:0;min-height:28px;padding:0 8px;border:0;background:transparent;color:#202124;font:inherit;font-size:12px;font-weight:950;line-height:1;cursor:pointer;transition:background .16s ease,color .16s ease}
      .fm-sidebar-section>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-decoration:line-through transparent;text-decoration-thickness:1.5px;transition:text-decoration-color .16s ease}
      .fm-sidebar-section:not(.is-on){color:#a0a6b1}
      .fm-sidebar-section:not(.is-on)>span{text-decoration-color:currentColor}
      .fm-sidebar-section:hover,.fm-sidebar-section:focus-visible{background:#fff;outline:none}
      .fm-sidebar-section.is-on:not(:disabled):hover>span,.fm-sidebar-section.is-on:not(:disabled):focus-visible>span{text-decoration-color:rgba(32,33,36,.45)}
      .fm-sidebar-section:not(.is-on):hover,.fm-sidebar-section:not(.is-on):focus-visible{color:#475467}
      .fm-sidebar-section:not(.is-on):hover>span,.fm-sidebar-section:not(.is-on):focus-visible>span{text-decoration-color:transparent}
      .fm-sidebar-section:disabled{cursor:default}
      .fm-sidebar-section:disabled:hover{background:transparent}
      @media(prefers-reduced-motion:reduce){.fm-sidebar-section,.fm-sidebar-section>span,.fm-sidebar-app-move{transition:none}}
      .sidebar.sidebar-advanced-apps-open:not(.sidebar-manual) .fm-sidebar-sections,.sidebar.sidebar-advanced-apps-open.sidebar-manual:not(.sidebar-compact) .fm-sidebar-sections,.sidebar.sidebar-advanced-apps-open.sidebar-manual.sidebar-compact-expanded .fm-sidebar-sections{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);margin:0 -14px;border:1px solid rgba(0,0,0,.07);border-bottom:0;background:#f7f8fa}
      .sidebar.sidebar-advanced-apps-open:not(.sidebar-manual) .sidebar-mode-tabs,.sidebar.sidebar-advanced-apps-open.sidebar-manual:not(.sidebar-compact) .sidebar-mode-tabs,.sidebar.sidebar-advanced-apps-open.sidebar-manual.sidebar-compact-expanded .sidebar-mode-tabs{display:none!important}
      .sidebar-advanced-apps-open .fm-link .ic{transform:translateX(3px);transition:transform .24s cubic-bezier(.2,.8,.2,1),color .14s ease}
      .fm-sidebar-app-pin:hover,.fm-sidebar-app-pin:focus-visible{background:#f1f3f5;color:var(--primary-readable,var(--primary,#d93025));outline:none;transform:translate(0,-50%) rotate(-12deg)}
      .fm-sidebar-app-pin:disabled{opacity:.45;cursor:wait}
      .fm-advanced-apps-overlay{position:fixed;z-index:2147483003;inset:0 0 0 var(--fm-advanced-sidebar-edge,var(--sidebar));display:block;padding:clamp(20px,2.5vw,40px);box-sizing:border-box;background:rgba(3,8,18,.86);animation:fmAdvancedAppsReveal .2s ease both}
      body.has-attention-topbar .fm-advanced-apps-overlay{top:var(--attention-topbar-offset,48px)}
      html body.fm-impersonating .fm-advanced-apps-overlay{top:max(44px,var(--attention-topbar-offset,0px))}
      .fm-advanced-apps-overlay.closing{pointer-events:none;animation:fmAdvancedAppsDismiss .2s ease both}
      .fm-advanced-apps-panel{position:relative;width:100%;height:100%;min-height:0;display:block;overflow:visible;border:0;border-radius:0;background:transparent;box-shadow:none;animation:fmAdvancedAppsPanelIn .32s cubic-bezier(.16,1,.3,1) both}
      .fm-advanced-apps-close{position:absolute;z-index:3;top:calc(-1 * clamp(10px,1.5vw,24px));right:calc(-1 * clamp(10px,1.5vw,24px));width:40px;height:40px;border:1px solid rgba(255,255,255,.18);border-radius:50%;background:rgba(255,255,255,.08);color:rgba(255,255,255,.82);cursor:pointer;transition:transform .18s ease,background .18s ease,color .18s ease}.fm-advanced-apps-close:hover,.fm-advanced-apps-close:focus-visible{background:rgba(255,255,255,.18);color:#fff;transform:rotate(5deg) scale(1.06);outline:none}
      .fm-advanced-apps-scroll{width:100%;height:100%;min-height:0;overflow:hidden;padding:0;box-sizing:border-box}.fm-advanced-apps-grid{width:100%;height:100%;display:grid;grid-template-columns:repeat(var(--fm-advanced-columns,1),var(--fm-advanced-tile-size,120px));grid-auto-rows:var(--fm-advanced-tile-size,120px);gap:var(--fm-advanced-grid-gap,60px);justify-content:center;align-content:center;padding:var(--fm-advanced-tile-size,120px);box-sizing:border-box}.fm-advanced-app-tile{position:relative;width:var(--fm-advanced-tile-size,120px);height:var(--fm-advanced-tile-size,120px);min-width:0;overflow:hidden;border:1px solid #dfe3e8;border-radius:var(--fm-advanced-tile-radius,16px);background:#f2f4f7;box-shadow:0 9px 22px rgba(0,0,0,.14);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:var(--fm-advanced-tile-gap,3px);padding:var(--fm-advanced-tile-padding,7px) 3px;box-sizing:border-box;transition:transform .24s cubic-bezier(.2,.8,.2,1),background .2s ease,border-color .2s ease,box-shadow .2s ease}.fm-advanced-app-tile:hover,.fm-advanced-app-tile:focus-within{z-index:1;border-color:#fff;background:#fff;box-shadow:0 14px 29px rgba(0,0,0,.24);transform:translateY(-4px)}.fm-advanced-app-icon-wrap{display:grid;place-items:center;width:var(--fm-advanced-icon-size,65px);height:var(--fm-advanced-icon-size,65px);flex:0 0 auto}.fm-advanced-app-icon-button{width:100%;height:100%;padding:0;border:0;border-radius:var(--fm-advanced-icon-radius,12px);background:transparent;color:inherit;font:inherit;cursor:pointer}.fm-advanced-app-icon-button:focus-visible{outline:2px solid rgba(53,56,205,.42);outline-offset:2px}.fm-advanced-app-open{max-width:100%;min-width:0;min-height:1.4em;display:grid;place-items:center;padding:1px 2px;border:0;border-radius:7px;background:transparent;color:#344054;font:inherit;cursor:pointer;transition:color .18s ease}.fm-advanced-app-open:hover{color:#101828}.fm-advanced-app-open:focus-visible{outline:2px solid rgba(53,56,205,.42);outline-offset:1px}.fm-advanced-app-icon{width:100%;height:100%;display:grid;place-items:center;border-radius:inherit;background:transparent;color:#344054;font-size:var(--fm-advanced-icon-font,30px);line-height:1;transition:transform .26s cubic-bezier(.2,.9,.2,1),color .2s ease}.fm-advanced-app-tile:hover .fm-advanced-app-icon,.fm-advanced-app-tile:focus-within .fm-advanced-app-icon{color:#101828;transform:scale(1.06) rotate(-2deg)}.fm-advanced-app-open strong{max-width:100%;overflow:hidden;white-space:nowrap;overflow-wrap:normal;word-break:normal;text-overflow:ellipsis;text-align:center;font-size:var(--fm-advanced-label-size,10px);line-height:1.15;font-weight:900;text-shadow:none}.fm-advanced-app-open strong.is-wrapped{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;white-space:normal}.fm-advanced-app-open strong.is-measuring{max-width:none;overflow:visible;text-overflow:clip}
      .fm-advanced-app-pin{position:absolute;z-index:4;top:var(--fm-advanced-control-inset,7px);left:var(--fm-advanced-control-inset,7px);display:grid;place-items:center;width:var(--fm-advanced-control-size,24px);height:var(--fm-advanced-control-size,24px);margin:0;padding:0;border:0;border-radius:var(--fm-advanced-control-radius,7px);background:transparent;color:#667085;font-size:var(--fm-advanced-control-font,10px);visibility:hidden;opacity:0;pointer-events:none;cursor:pointer;transform:translateY(3px) rotate(-8deg) scale(.88);box-shadow:none;transition:visibility 0s linear .12s,opacity .12s ease,transform .18s cubic-bezier(.2,.9,.2,1),background .16s ease,color .16s ease}.fm-advanced-app-pin.is-pinned{visibility:visible;opacity:1;pointer-events:auto;background:#344054;color:#fff;box-shadow:0 4px 10px rgba(15,23,42,.22);transform:rotate(-12deg);transition-delay:0s}.fm-advanced-app-tile.is-unpinned:hover>.fm-advanced-app-pin,.fm-advanced-app-tile.is-unpinned:focus-within>.fm-advanced-app-pin{visibility:visible;opacity:1;pointer-events:auto;background:transparent;color:#667085;box-shadow:none;transform:rotate(-12deg) scale(1);transition-delay:0s}.fm-advanced-app-pin:not(.is-pinned):hover,.fm-advanced-app-pin:not(.is-pinned):focus-visible{background:transparent;color:#475467;outline:none;transform:rotate(-12deg) scale(1.1)!important}.fm-advanced-app-pin.is-pinned:hover,.fm-advanced-app-pin.is-pinned:focus-visible{background:var(--primary-readable,var(--primary,#d93025));color:#fff;outline:none;transform:rotate(-12deg) scale(1.1)!important}.fm-advanced-app-pin:disabled{opacity:.45;cursor:wait}
      .fm-advanced-app-status-pills{position:absolute;z-index:4;top:var(--fm-advanced-control-inset,7px);right:var(--fm-advanced-control-inset,7px);max-width:58%;display:flex;justify-content:flex-end;gap:4px;pointer-events:none}.fm-advanced-app-status-pill{display:inline-flex;align-items:center;min-height:var(--fm-advanced-pill-height,18px);padding:0 var(--fm-advanced-pill-padding,7px);border-radius:999px;background:#667085;color:#fff;font-size:var(--fm-advanced-pill-font,8px);font-weight:950;line-height:1;white-space:nowrap;box-shadow:0 3px 9px rgba(15,23,42,.18)}.fm-advanced-app-status-pill.is-info{background:#175cd3}.fm-advanced-app-status-pill.is-success{background:#067647}.fm-advanced-app-status-pill.is-warning{background:#b54708}.fm-advanced-app-status-pill.is-danger{background:#b42318}
      .fm-advanced-apps-panel>footer{position:absolute;z-index:3;right:calc(-1 * clamp(10px,1.5vw,24px));bottom:calc(-1 * clamp(10px,1.5vw,24px));display:flex;align-items:center;gap:8px;padding:0}.fm-advanced-apps-panel>footer button{border:1px solid rgba(255,255,255,.14);border-radius:10px;background:rgba(255,255,255,.07);padding:9px 13px;color:rgba(255,255,255,.72);font:inherit;font-size:10px;font-weight:900;cursor:pointer;transition:background .16s ease,color .16s ease,transform .16s ease}.fm-advanced-apps-panel>footer button:hover,.fm-advanced-apps-panel>footer button:focus-visible{background:rgba(255,255,255,.15);color:#fff;transform:translateY(-1px);outline:none}
      @media(max-width:820px){.fm-advanced-apps-overlay{inset:0;padding:20px;z-index:2147483100}.fm-advanced-apps-panel{width:100%;height:100%;min-height:0}.fm-advanced-apps-close{top:-10px;right:-10px}.fm-advanced-apps-scroll{padding:2px}.fm-advanced-apps-panel>footer{right:-8px;bottom:-12px}}
      .fm-advanced-apps-edit-hint{color:rgba(255,255,255,.88);font-size:11px;font-weight:800}.fm-advanced-apps-edit-hint:empty{display:none}.fm-advanced-apps-edit i{margin-right:6px}.fm-advanced-apps-overlay.is-editing .fm-advanced-apps-edit,.fm-advanced-apps-overlay.is-editing .fm-advanced-apps-edit:hover{border-color:#fff;background:#fff;color:#101828}.fm-advanced-app-tile{-webkit-touch-callout:none}
      @keyframes fmAdvancedAppWobble{from{transform:rotate(-1.5deg)}to{transform:rotate(1.5deg)}}@keyframes fmAdvancedAppPinPop{0%{transform:rotate(-12deg) scale(.55)}60%{transform:rotate(-12deg) scale(1.22)}100%{transform:rotate(-12deg) scale(1)}}
      .fm-advanced-apps-overlay.is-editing .fm-advanced-app-tile{-webkit-user-select:none;user-select:none;animation:fmAdvancedAppWobble .26s ease-in-out infinite alternate;animation-delay:calc(var(--i,0) * -.11s)}.fm-advanced-apps-overlay.is-editing .fm-advanced-app-tile:nth-child(2n){animation-direction:alternate-reverse}.fm-advanced-apps-overlay.is-editing .fm-advanced-app-tile.is-unpinned .fm-advanced-app-icon-wrap,.fm-advanced-apps-overlay.is-editing .fm-advanced-app-tile.is-unpinned .fm-advanced-app-open{opacity:.62}
      .fm-advanced-apps-overlay .fm-advanced-app-tile.is-lifted{z-index:5;animation:none;scale:1.07;border-color:#fff;background:#fff;box-shadow:0 18px 38px rgba(0,0,0,.34);transition:scale .14s ease,box-shadow .14s ease}.fm-advanced-apps-overlay.is-reordering .fm-advanced-app-tile.is-unpinned{opacity:.55}
      .fm-advanced-apps-overlay.is-editing .fm-advanced-app-pin{visibility:visible;opacity:1;pointer-events:auto;background:#fff;color:#667085;box-shadow:inset 0 0 0 1.5px #d0d5dd,0 3px 8px rgba(15,23,42,.14);transform:rotate(-12deg);transition-delay:0s}.fm-advanced-apps-overlay.is-editing .fm-advanced-app-pin.is-pinned{background:#344054;color:#fff;box-shadow:0 4px 10px rgba(15,23,42,.22)}.fm-advanced-app-pin.is-pop{animation:fmAdvancedAppPinPop .26s cubic-bezier(.2,.9,.2,1)}
      /* Phones have no hover: an app that can be pinned always shows its pin, outlined until it is pinned (GP-674) */
      .fm-advanced-apps-overlay.is-compact .fm-advanced-app-tile.is-unpinned>.fm-advanced-app-pin{visibility:visible;opacity:1;pointer-events:auto;background:#fff;color:#667085;box-shadow:inset 0 0 0 1.5px #d0d5dd,0 3px 8px rgba(15,23,42,.14);transform:rotate(-12deg);transition-delay:0s}
      @media(hover:none){.fm-advanced-apps-overlay .fm-advanced-app-tile.is-unpinned>.fm-advanced-app-pin{visibility:visible;opacity:1;pointer-events:auto;background:#fff;color:#667085;box-shadow:inset 0 0 0 1.5px #d0d5dd,0 3px 8px rgba(15,23,42,.14);transform:rotate(-12deg);transition-delay:0s}}
      .fm-advanced-apps-overlay.is-compact{padding:10px 14px calc(10px + var(--fm-window-safe-bottom,env(safe-area-inset-bottom,0px)))}.fm-advanced-apps-overlay.is-compact .fm-advanced-apps-panel{display:flex;flex-direction:column}.fm-advanced-apps-overlay.is-compact .fm-advanced-apps-close{top:0;right:0;width:44px;height:44px}.fm-advanced-apps-overlay.is-compact .fm-advanced-apps-scroll{flex:1 1 auto;height:auto;min-height:0;margin-top:48px;padding:0;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none}.fm-advanced-apps-overlay.is-compact .fm-advanced-apps-scroll::-webkit-scrollbar{display:none}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-apps-grid{height:auto;min-height:100%;grid-template-columns:repeat(var(--fm-advanced-columns,3),minmax(0,1fr));grid-auto-rows:var(--fm-advanced-tile-height,128px);padding:4px 0 8px}.fm-advanced-apps-overlay.is-compact .fm-advanced-app-tile{width:100%;height:var(--fm-advanced-tile-height,128px);justify-content:flex-end;padding-top:var(--fm-advanced-tile-top,34px);padding-bottom:7px}.fm-advanced-apps-overlay.is-compact .fm-advanced-app-open{max-width:100%;min-height:calc(var(--fm-advanced-label-size,12px) * 2.3);padding-block:0;align-items:start}.fm-advanced-apps-overlay.is-compact .fm-advanced-app-open strong{font-weight:800}
      .fm-advanced-apps-overlay.is-compact .fm-advanced-apps-panel>footer{position:static;flex:0 0 auto;flex-wrap:wrap;padding:10px 0 0}.fm-advanced-apps-overlay.is-compact .fm-advanced-apps-panel>footer button{flex:1 1 auto;min-height:44px;font-size:13px;white-space:nowrap}.fm-advanced-apps-overlay.is-compact .fm-advanced-apps-panel>footer .fm-advanced-apps-edit{flex:0 0 auto;padding:9px 16px}.fm-advanced-apps-overlay.is-compact .fm-advanced-apps-edit-hint{flex:1 0 100%;text-align:center;font-size:13px}.fm-advanced-apps-overlay.is-compact.is-editing [data-advanced-apps-manage]{display:none}.fm-advanced-apps-overlay.is-compact.is-editing .fm-advanced-apps-panel>footer .fm-advanced-apps-edit{flex:1 1 auto}
      @media(prefers-reduced-motion:reduce){.fm-advanced-apps-overlay,.fm-advanced-apps-panel,.sidebar-advanced-apps-open .fm-sidebar-app-pin,.fm-advanced-apps-overlay.is-editing .fm-advanced-app-tile,.fm-advanced-app-pin.is-pop{animation:none}.fm-advanced-app-tile,.fm-advanced-app-icon,.fm-advanced-app-pin{transition:none}}
      @keyframes fmMoreAppsOpen{from{opacity:0;transform:translateY(10px) scale(.92)}to{opacity:1;transform:translateY(0) scale(1)}}
      @keyframes fmMoreAppsClose{from{opacity:1;transform:translateY(0) scale(1)}to{opacity:0;transform:translateY(8px) scale(.94)}}
      .sidebar:has(>:where(.sidebar-scroll)>:where(#sidebarBottomLinks)>.fm-more-apps-popover:not([hidden])),.sidebar-scroll:has(>:where(#sidebarBottomLinks)>.fm-more-apps-popover:not([hidden])){overflow:visible}
      .fm-more-apps-popover{position:absolute;z-index:2600;left:0;bottom:calc(100% + 8px);width:340px;border:1px solid #dfe3e8;border-radius:14px;background:#fff;box-shadow:0 16px 38px rgba(15,23,42,.18);padding:15px;transform-origin:75% 100%}
      .fm-more-apps-popover:not([hidden]){animation:fmMoreAppsOpen .2s cubic-bezier(.2,.8,.2,1)}
      .fm-more-apps-popover.closing{animation:fmMoreAppsClose .18s cubic-bezier(.4,0,1,1) forwards}
      .fm-more-apps-popover[hidden]{display:none}
      .fm-nine-dot-icon{display:inline-block;width:15px;height:15px;background-image:radial-gradient(circle,currentColor 1.5px,transparent 1.7px);background-size:5px 5px;background-position:0 0}
      .fm-more-apps-head{display:flex;align-items:center;gap:8px;padding:0 0 10px 3px}.fm-more-apps-title{display:block;flex:1;color:#344054;font-size:13px;font-weight:1000}.fm-more-apps-head button{width:30px;height:30px;border:0;border-radius:50%;background:transparent;color:#667085;cursor:pointer}.fm-more-apps-head button:hover{background:#f1f3f5}
      .fm-more-apps-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;max-height:420px;overflow-y:auto}
      .fm-more-app{min-width:0;border:0;border-radius:10px;background:transparent;color:#344054;display:flex;flex-direction:column;align-items:center;gap:6px;padding:12px 8px;font:inherit;font-size:11px;font-weight:850;cursor:pointer;text-align:center}
      .fm-more-app:hover,.fm-more-app:focus-visible{background:#f5f6f8;color:var(--primary-readable,var(--primary,#d93025));outline:none}
      .fm-more-app-icon{width:52px;height:52px;border-radius:13px;background:#f1f3f5;display:grid;place-items:center;font-size:22px;color:#667085}
      .fm-more-app-name{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fm-more-app-desc{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;color:#98a2b3;font-size:9px;font-weight:750;line-height:1.35}
      .fm-more-apps-empty{padding:14px 6px;color:#667085;font-size:11px;font-weight:800;text-align:center}
      .fm-more-apps-foot{display:block;margin-top:10px;padding-top:10px;border-top:1px solid #eef0f3}
      .fm-more-apps-foot button{width:100%;border:0;border-radius:9px;background:transparent;padding:8px 6px;color:#475467;font:inherit;font-size:11px;font-weight:900;cursor:pointer;text-align:center}
      .fm-more-apps-foot button:hover,.fm-more-apps-foot button:focus-visible{background:#f5f6f8;color:var(--primary-readable,var(--primary,#d93025));outline:none}
      @media(prefers-reduced-motion:reduce){.fm-more-apps-popover:not([hidden]),.fm-more-apps-popover.closing{animation:none}}
      /* The thin column is desktop only: on a phone the left column is the full-width drawer, so its launchers stay in a row (GP-654). */
      @media(min-width:821px){
        .sidebar.sidebar-compact:not(.sidebar-hover-expanded):not(.sidebar-compact-edge-held):not(.sidebar-compact-expanded):not(.sidebar-advanced-apps-open:not(.sidebar-manual)) #sidebarBottomLinks.sidebar-launchers-split{grid-template-columns:1fr;grid-template-rows:none;grid-auto-flow:row;grid-auto-rows:auto 1px;gap:4px}
        .sidebar.sidebar-compact:not(.sidebar-hover-expanded):not(.sidebar-compact-edge-held):not(.sidebar-compact-expanded):not(.sidebar-advanced-apps-open:not(.sidebar-manual)) #sidebarBottomLinks.sidebar-launchers-integrated{flex-direction:column;gap:4px;padding-bottom:15px}
        .sidebar.sidebar-compact:not(.sidebar-hover-expanded):not(.sidebar-compact-edge-held):not(.sidebar-compact-expanded):not(.sidebar-advanced-apps-open:not(.sidebar-manual)) #sidebarBottomLinks.sidebar-launchers-integrated>.sidebar-launcher-icon{flex:none;width:28px}
        .sidebar.sidebar-compact:not(.sidebar-hover-expanded):not(.sidebar-compact-edge-held):not(.sidebar-compact-expanded):not(.sidebar-advanced-apps-open:not(.sidebar-manual)) .sidebar-launcher-divider{justify-self:center;width:22px;height:1px;flex-basis:1px}
      }
      @media(min-width:821px){
        .fm-more-apps-popover{position:fixed;left:var(--fm-more-apps-left,16px);right:auto;bottom:var(--fm-more-apps-bottom,70px);width:var(--fm-more-apps-width,min(960px,calc(100vw - 32px)));height:var(--fm-more-apps-height,640px);max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);box-sizing:border-box;flex-direction:column;padding:clamp(16px,1.5vw,24px);border-radius:20px;transform-origin:var(--fm-more-apps-caret-left,32px) 100%}
        .fm-more-apps-popover:not([hidden]){display:flex}
        .fm-more-apps-popover:before,.fm-more-apps-popover:after{position:absolute;left:clamp(18px,var(--fm-more-apps-caret-left,32px),calc(100% - 18px));width:0;height:0;content:"";pointer-events:none;transform:translateX(-50%)}
        .fm-more-apps-popover:before{bottom:-10px;border-left:10px solid transparent;border-right:10px solid transparent;border-top:10px solid #dfe3e8}.fm-more-apps-popover:after{bottom:-8px;border-left:9px solid transparent;border-right:9px solid transparent;border-top:9px solid #fff}
        .fm-more-apps-head{padding:0 0 14px 2px}.fm-more-apps-title{font-size:16px}.fm-more-apps-grid{flex:1;grid-template-columns:repeat(var(--fm-more-app-columns,7),minmax(0,1fr));grid-auto-rows:minmax(116px,1fr);gap:10px;max-height:none;min-height:0;overflow-y:auto;padding:1px 2px 4px}.fm-more-app{min-height:116px;padding:6px 8px}.fm-more-apps-foot{display:flex;justify-content:flex-end;margin-top:12px;padding-top:12px}.fm-more-apps-foot button{width:auto;padding:9px 14px}
      }
      .fm-link{
        position:relative;
        display:flex;
        align-items:center;
        gap: 10px;
        cursor:pointer;
        user-select:none;
        color: #333;
        font-weight: 950;
        font-size: 13px;
        padding: 6px 2px;
        line-height: 1.1;
        border-radius: 10px;
        transition: .14s ease;
      }
      .fm-link .ic{
        width: 18px;
        text-align:center;
        color:#6b7280;
        font-size: 14px;
        flex-shrink:0;
      }
      .fm-link:hover{ color: var(--primary-readable, var(--primary, #d93025)); }
      .fm-link:hover .ic{ color: var(--primary-readable, var(--primary, #d93025)); }
      .fm-link.active{ color: var(--primary-readable, var(--primary, #d93025)); }
      .fm-link.active .ic{ color: var(--primary-readable, var(--primary, #d93025)); }
      #sidebarBottomLinks>.fm-link.active,#sidebarBottomLinks>.fm-link.active .ic{color:#333}
      .fm-link.bottom{ padding-top:12px; }
      .fm-tabpanel{display:none;min-height:100%}
      .fm-tabpanel:not(.active){display:none!important}
      .fm-tabpanel.active{display:block;height:100%}
      .main-panels:has(>.fm-tabpanel.active.full-bleed){padding:0;overflow:hidden}
      .fm-tabpanel.full-bleed{height:100%;min-height:0;overflow:hidden}
    `);

    links.innerHTML = '';
    const mainLinks = document.createElement('div');
    mainLinks.id = 'sidebarMainLinks';
    const bottomLinks = document.getElementById('sidebarBottomLinks');
    links.append(mainLinks);
    const wantedPanelIds = new Set(list.map((t) => `tab_${t.id}`));
    panels.querySelectorAll('.fm-tabpanel').forEach((panel) => {
      if (!wantedPanelIds.has(panel.id)) {
        const oldId = String(panel.id || '').replace(/^tab_/, '');
        TabRegistry.mounted.delete(oldId);
        panel.remove();
      }
    });

    // In More apps the left column's apps can be reordered (GP-52): up and down
    // arrows, or a drag; the top one is the home app and shows a house.
    const orderedAppIds = advancedAppMenuEnabled()
      ? list.filter((tab) => tab.placement === 'sidebar' && tab.appId).map((tab) => cleanText(tab.appId).toLowerCase())
      : [];
    for (const t of list){
      const title = terminologyLabel(t.terminologyKey, t.title);
      const item = document.createElement('div');
      item.className = 'fm-link';
      item.dataset.tab = t.id;
      const orderIndex = t.placement === 'sidebar' ? orderedAppIds.indexOf(cleanText(t.appId).toLowerCase()) : -1;
      if (orderIndex >= 0) item.dataset.sidebarApp = orderedAppIds[orderIndex];
      const moveControls = orderIndex < 0 ? '' : `${orderIndex === 0 ? `<span class="fm-sidebar-app-home" title="${(globalThis.PlatformLanguage?.htmlText("platform","m_ca7b8b550c1acc","Home: the app that opens first") ?? "Home: the app that opens first")}"><i class="fas fa-house" aria-hidden="true"></i></span>` : ''}${orderedAppIds.length > 1 ? `<span class="fm-sidebar-app-move"><button type="button" data-sidebar-app-move="-1" aria-label="${((v0) => globalThis.PlatformLanguage?.htmlText("platform","m_6c49b60faab921",`Move ${v0} up`,{v0}) ?? `Move ${v0} up`)(escapeHtml(title))}" title="${(globalThis.PlatformLanguage?.htmlText("platform","m_f51d0d563b4d76","Move up") ?? "Move up")}"${orderIndex === 0 ? ' disabled' : ''}><i class="fas fa-chevron-up" aria-hidden="true"></i></button><button type="button" data-sidebar-app-move="1" aria-label="${((v2) => globalThis.PlatformLanguage?.htmlText("platform","m_c3ae6be7678b0c",`Move ${v2} down`,{v2}) ?? `Move ${v2} down`)(escapeHtml(title))}" title="${(globalThis.PlatformLanguage?.htmlText("platform","m_8dda6677ff0f34","Move down") ?? "Move down")}"${orderIndex === orderedAppIds.length - 1 ? ' disabled' : ''}><i class="fas fa-chevron-down" aria-hidden="true"></i></button></span>` : ''}`;
      item.innerHTML = `
        ${advancedAppMenuEnabled() && t.placement === 'sidebar' ? `<button type="button" class="fm-sidebar-app-pin is-pinned" data-sidebar-app-pin="${String(escapeHtml(t.appId))}" aria-label="${((v1) => globalThis.PlatformLanguage?.htmlText("platform","m_db4217ef113961",`Unpin ${v1} from the sidebar`,{v1}) ?? `Unpin ${v1} from the sidebar`)(escapeHtml(title))}" title="${(globalThis.PlatformLanguage?.htmlText("platform","m_faf31575fe991d","Unpin from sidebar") ?? "Unpin from sidebar")}"><i class="fas fa-thumbtack" aria-hidden="true"></i></button>` : ''}
        <div class="ic"><i class="fas ${escapeHtml(t.icon)}"></i></div>
        <div class="tx">${escapeHtml(title)}${portalAppPill(t.appId) ? `<span class="fm-global-app-new fm-global-app-pill--${escapeHtml(portalAppPill(t.appId).kind || 'new')}" data-fm-tooltip-pill="${escapeHtml(portalAppPill(t.appId).kind || 'new')}">${escapeHtml(portalAppPill(t.appId).kind === 'setup' ? sidebarSetupPillLabel() : portalAppPill(t.appId).label)}</span>` : ''}</div>
        ${moveControls}
      `;
      item.querySelectorAll('[data-sidebar-app-move]').forEach((button) => button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const appId = item.dataset.sidebarApp;
        Promise.resolve(moveSidebarApp(appId, Number(button.dataset.sidebarAppMove))).then(() => {
          const moved = [...document.querySelectorAll('#sidebarMainLinks [data-sidebar-app]')].find((node) => node.dataset.sidebarApp === appId);
          moved?.querySelector(`[data-sidebar-app-move="${button.dataset.sidebarAppMove}"]:not(:disabled)`)?.focus({ preventScroll:true });
        }).catch((error) => window.PlatformUI?.showToast?.(error?.message || 'Could not update the sidebar.'));
      }));
      item.addEventListener('click', ()=>activateTab(t.id, false, { history:'push', source:'portal-tab' }));
      item.querySelector('[data-sidebar-app-pin]')?.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await updateAdvancedAppPin(button.dataset.sidebarAppPin, false);
          window.PlatformUI?.showToast?.(((v0) => globalThis.PlatformLanguage?.text("platform","m_48dd38adcaba37",`${v0} removed from the sidebar.`,{v0}) ?? `${v0} removed from the sidebar.`)(title));
        } catch (error) {
          button.disabled = false;
          window.PlatformUI?.showToast?.(error?.message || 'Could not update the sidebar.');
        }
      });
      if (t.placement === 'sidebar') mainLinks.appendChild(item);

      let panel = document.getElementById(`tab_${t.id}`);
      if (!panel) {
        panel = document.createElement('div');
        panel.className = 'fm-tabpanel';
        panel.id = `tab_${t.id}`;
      }
      panel.classList.toggle('full-bleed', !!t.fullBleed);
      panels.appendChild(panel);
    }
    insertSidebarSubviewLinks(mainLinks, list);
    renderSidebarLaunchers(bottomLinks, list);
    initSidebarAppScrolling();

    let routeTab = currentRoute.tab && availableIds.has(currentRoute.tab) ? currentRoute.tab : '';
    if (!routeTab && currentRoute.tab && TabRegistry.routesReady) {
      const fallbackTab = (TabRegistry.activeId && availableIds.has(TabRegistry.activeId))
        ? TabRegistry.activeId
        : openPortalDefault(list, 'unavailable-tab-fallback');
      if (fallbackTab) {
        currentRoute = setRouteState({ tab:fallbackTab }, { history:'replace', source:'unavailable-tab-fallback', ownedKeys:['tab'] });
        routeTab = fallbackTab;
      }
    }
    // App bundles register incrementally. With no explicit route, do not let an
    // early registration (commonly Settings) become durable URL state before
    // the complete accessible sidebar order is known.
    if (!currentRoute.tab && !TabRegistry.routesReady) {
      TabRegistry.activeId = null;
      updateMobileTabTitle(null);
      return;
    }
    // Apps such as Scheduling register after their feature flags load.  Do not
    // replace a requested portal tab with the default tab while that happens.
    const hasUnresolvedRouteTab = !!(currentRoute.tab && !routeTab);
    if (routeTab && TabRegistry.activeId !== routeTab) {
      TabRegistry.activeId = routeTab;
    }
    if (!routeTab && !currentRoute.tab && TabRegistry.routesReady) {
      TabRegistry.activeId = openPortalDefault(list);
      TabRegistry.preferDefaultHome = false;
    }
    if (!TabRegistry.activeId || !availableIds.has(TabRegistry.activeId)){
      TabRegistry.activeId = routeTab || defaultPortalTab(list);
    }
    if (TabRegistry.activeId) {
      const alreadyMounted = TabRegistry.mounted.has(TabRegistry.activeId);
      activateTab(TabRegistry.activeId, true, { skipOnShow: alreadyMounted, skipRoute: hasUnresolvedRouteTab });
    } else {
      updateMobileTabTitle(null);
    }
  }

  function ensurePortalTabLoadingStyles(){
    injectCSS('portal_tab_loading', `
      .fm-tab-loading{width:100%;height:100%;min-height:220px;display:grid;place-content:center;justify-items:center;gap:10px;background:#fff;color:#475467;text-align:center;box-sizing:border-box}
      .fm-tab-loading.is-overlay{position:absolute;inset:0;z-index:3;min-height:0}
      .fm-tab-loading-spinner{font-size:24px;color:var(--primary-readable,var(--primary,#d93025))}
      .fm-tab-loading-title{font-size:14px;font-weight:1000;color:#101828}
      .fm-tab-loading-detail{font-size:12px;font-weight:750;color:#667085}
    `);
  }

  function portalTabLoadingMarkup(options = {}){
    ensurePortalTabLoadingStyles();
    const title = String(options.title || (globalThis.PlatformLanguage?.text("platform","m_d2da77452877dd","Loading…") ?? "Loading…"));
    const detail = String(options.detail || 'Opening this app.');
    const dataName = String(options.dataName || '').trim().toLowerCase();
    const titleDataName = String(options.titleDataName || '').trim().toLowerCase();
    const dataAttribute = /^[a-z0-9-]+$/.test(dataName) ? ` data-${dataName}` : '';
    const titleDataAttribute = /^[a-z0-9-]+$/.test(titleDataName) ? ` data-${titleDataName}` : '';
    return `<div class="fm-tab-loading ${options.overlay ? 'is-overlay' : ''}" role="status" aria-live="polite"${dataAttribute}><i class="fas fa-circle-notch fa-spin fm-tab-loading-spinner" aria-hidden="true"></i><strong class="fm-tab-loading-title"${titleDataAttribute}>${escapeHtml(title)}</strong><span class="fm-tab-loading-detail">${escapeHtml(detail)}</span></div>`;
  }

  function showPortalTabLoading(panel, options = {}){
    if (!panel) return;
    panel.innerHTML = portalTabLoadingMarkup(options);
  }

  // Opening another app populates it (GP-530): the panel fades in and its pieces (title, tools, rows, cards, columns)
  // rise into place in a wave from the top left, so every portal tab gets the same entrance with no code of its own.
  // Pieces are found from the layout once (wrappers with one child are walked through, large blocks split again);
  // only opacity and `translate` move, through Web Animations that leave nothing behind. A first open waits for the
  // app to replace its loader. An app picks `presentation: { transition: 'fade' }` (the panel only) or `'none'`.
  function portalTabTransition(tab){
    const value = tab?.presentation?.transition;
    if (value === false || value === 'none') return 'none';
    return value === 'fade' ? 'fade' : 'populate';
  }

  const PORTAL_ENTRANCE = { panelMs: 200, pieceMs: 420, waveMs: 320, rise: 12, split: 0.06, maxPieces: 36, firstOpenWaitMs: 4000, arrivalsMs: 1500 };
  const ENTRANCE_SKIP = new Set(['SCRIPT', 'STYLE', 'LINK', 'TEMPLATE', 'DIALOG']);

  // The pieces of `roots` that animate: a large block is split into its shown children (walking through wrappers
  // with one child), anything else is one piece. Layout is read once, before any animation is written.
  function portalEntrancePieces(panel, roots){
    const box = panel.getBoundingClientRect();
    if (!box.width || !box.height) return { box, pieces: [] };
    const view = { top: Math.max(box.top, 0), bottom: Math.min(box.bottom, window.innerHeight), area: box.width * box.height };
    const rects = new Map();
    const rect = (node) => { if (!rects.has(node)) rects.set(node, node.getBoundingClientRect()); return rects.get(node); };
    const visible = (node) => {
      if (ENTRANCE_SKIP.has(node.tagName)) return false;
      const r = rect(node);
      return r.width > 0 && r.height > 0 && r.bottom > view.top && r.top < view.bottom;
    };
    const shown = (node) => [...node.children].filter(visible);
    const through = (node) => {
      for (let depth = 0; depth < 6; depth += 1) {
        const kids = shown(node);
        if (kids.length !== 1) return kids;
        node = kids[0];
      }
      return shown(node);
    };
    const pieces = [];
    const take = (nodes, depth) => {
      for (const node of nodes) {
        if (pieces.length >= PORTAL_ENTRANCE.maxPieces) return;
        const r = rect(node);
        const kids = depth < 4 && r.width * r.height > view.area * PORTAL_ENTRANCE.split && pieces.length < PORTAL_ENTRANCE.maxPieces - 4 ? through(node) : [];
        if (kids.length) take(kids, depth + 1);
        else pieces.push(node);
      }
    };
    take(roots ? roots.filter(visible) : through(panel), roots ? 0 : 1);
    return { box, pieces: pieces.map((node) => ({ node, rect: rect(node) })) };
  }

  let endPortalTabEntrance = null;
  function playPortalTabEntrance(panel, tab){
    endPortalTabEntrance?.();
    const transition = portalTabTransition(tab);
    if (!panel || transition === 'none' || document.hidden || typeof panel.animate !== 'function') return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const animations = [];
    let observer = null;
    let timer = 0;
    const end = () => {
      observer?.disconnect();
      clearTimeout(timer);
      animations.forEach((animation) => animation.cancel());
      if (endPortalTabEntrance === end) endPortalTabEntrance = null;
    };
    endPortalTabEntrance = end;
    const current = () => endPortalTabEntrance === end && panel.classList.contains('active');
    const ease = 'cubic-bezier(.2,.75,.25,1)';
    const populate = (roots) => {
      if (!current() || transition !== 'populate') return;
      const { box, pieces } = portalEntrancePieces(panel, roots);
      const opacities = pieces.map(({ node }) => Number(getComputedStyle(node).opacity) || 1);
      pieces.forEach(({ node, rect }, index) => {
        const wave = ((rect.top - box.top) / Math.max(box.height, 1)) * 0.75 + ((rect.left - box.left) / Math.max(box.width, 1)) * 0.25;
        const rise = rect.bottom + PORTAL_ENTRANCE.rise < box.bottom ? PORTAL_ENTRANCE.rise : 0;
        animations.push(node.animate([
          { opacity: 0, translate: `0 ${rise}px` },
          { opacity: opacities[index], translate: '0 0' }
        ], { duration: PORTAL_ENTRANCE.pieceMs, delay: Math.round(Math.min(1, Math.max(0, wave)) * PORTAL_ENTRANCE.waveMs), easing: ease, fill: 'backwards' }));
      });
    };
    animations.push(panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: PORTAL_ENTRANCE.panelMs, easing: 'ease-out' }));
    const loading = () => !panel.children.length || [...panel.children].some((child) => child.matches('.fm-tab-loading:not(.is-overlay)'));
    if (!loading()) { requestAnimationFrame(() => populate()); return; }
    // A first open shows the host's loader. When the app replaces it, the app populates; for a moment after that,
    // what it adds inside (its rows and cards as the data comes) populates too. Redrawing its whole page does not
    // animate again, so nothing already shown blinks.
    let arrivals = 0;
    observer = new MutationObserver((records) => {
      if (loading()) return;
      if (!arrivals) {
        arrivals = performance.now();
        clearTimeout(timer);
        timer = setTimeout(() => observer?.disconnect(), PORTAL_ENTRANCE.arrivalsMs);
        requestAnimationFrame(() => populate());
        return;
      }
      const added = [];
      for (const record of records) {
        if (record.target === panel) continue;
        record.addedNodes.forEach((node) => { if (node.nodeType === 1 && node.isConnected) added.push(node); });
      }
      const top = added.filter((node) => !added.some((other) => other !== node && other.contains(node)));
      if (top.length) requestAnimationFrame(() => populate(top.filter((node) => node.isConnected)));
    });
    observer.observe(panel, { childList: true, subtree: true });
    timer = setTimeout(() => observer?.disconnect(), PORTAL_ENTRANCE.firstOpenWaitMs);
  }

  // An app's files load when its tab is first opened (docs/architecture/lazy-apps.md). Resting on a tab starts
  // loading its app, and once the page is quiet the files of the person's tabs are fetched (not run), so a first
  // open does not wait for the network.
  function tabAppToPrepare(id){
    const tab = TabRegistry.tabs.get(id || '');
    return tab && tab.appId && !tab.entitlement?.offered && !TabRegistry.mounted.has(tab.id) ? tab.appId : '';
  }
  let tabPrepareTimer = 0, tabPrepareId = '';
  function tabPrepareSoon(event){
    const id = event.target?.closest?.('.fm-link[data-tab]')?.dataset?.tab || '';
    if (id === tabPrepareId) return;
    clearTimeout(tabPrepareTimer);
    tabPrepareId = id;
    if (!id || !tabAppToPrepare(id)) return;
    tabPrepareTimer = setTimeout(() => {
      const appId = tabAppToPrepare(id);
      if (appId) Promise.resolve(window.FirstMateEmbeddableApps?.prepare?.(appId)).catch(() => null);
    }, 120);
  }
  if (!window.Portal.projectContentOnly) {
    document.addEventListener('pointerover', tabPrepareSoon, { passive: true });
    document.addEventListener('focusin', tabPrepareSoon);
    const fetchTabFilesAhead = () => {
      // The service worker already keeps every file on the device; a data saver asks for nothing it may not use.
      if (navigator.serviceWorker?.controller || navigator.connection?.saveData) return;
      const appIds = [...TabRegistry.tabs.values()].filter((tab) => tab.placement !== 'hidden').map((tab) => tabAppToPrepare(tab.id)).filter(Boolean);
      window.FirstMateEmbeddableApps?.fetchAhead?.(appIds);
    };
    const fetchWhenQuiet = () => (window.requestIdleCallback ? window.requestIdleCallback(fetchTabFilesAhead, { timeout: 10000 }) : setTimeout(fetchTabFilesAhead, 4000));
    if (document.readyState === 'complete') fetchWhenQuiet();
    else window.addEventListener('load', () => setTimeout(fetchWhenQuiet, 2000), { once: true });
  }

  function activateTab(id, isInitial=false, options = {}){
    if (window.Portal.projectContentOnly) return;
    if (!TabRegistry.tabs.has(id)) return;
    if (TabRegistry.tabs.get(id)?.placement === 'hidden') return;
    if (TabRegistry.tabs.get(id)?.placement === 'settings' && id !== 'company_settings') return;

    if (!isInitial) closeAdvancedAppMenu({ restoreFocus:false });

    const prevId = TabRegistry.activeId;
    if (prevId && prevId !== id){
      // The tab before this one, for a Back that returns to it (a setup's welcome, GP-54).
      TabRegistry.previousId = prevId;
      const prev = TabRegistry.tabs.get(prevId);
      if (!prev?.entitlement?.offered) prev?.onHide && prev.onHide();
      try { TabRegistry.handles.get(prevId)?.setActive?.(false); }
      catch (error) { console.warn(`Embeddable portal tab deactivation failed: ${prevId}`, error); }
    }

    TabRegistry.activeId = id;

    document.querySelectorAll('.fm-link').forEach(el=>{
      el.classList.toggle('active', el.dataset.tab === id);
    });

    document.querySelectorAll('.fm-tabpanel').forEach(p=>{
      p.classList.toggle('active', p.id === `tab_${id}`);
    });

    const t = TabRegistry.tabs.get(id);
    updateMobileTabTitle(t);
    if (t.css) injectCSS(`tab_${id}`, t.css);

    const panelEl = document.getElementById(`tab_${id}`);
    if (panelEl && !TabRegistry.mounted.has(id)){
      TabRegistry.mounted.add(id);
      showPortalTabLoading(panelEl, { title:((v0) => globalThis.PlatformLanguage?.text("platform","m_be9d536e280edc",`Loading ${v0}…`,{v0}) ?? `Loading ${v0}…`)(terminologyLabel(t.terminologyKey, t.title)), detail:'Opening your workspace.' });
      if (window.FirstMateEmbeddableApps?.mount && t.appId) {
        window.FirstMateEmbeddableApps.mount(panelEl, t.appId, {
          surface: 'portal_tab',
          source: `portal_tab_${id}`,
          chrome: 'tab',
          appId: t.appId,
          params: t.params || {},
          layout: t.layout || {},
          presentation: t.presentation || {},
          entitlement: t.entitlement,
          defaultHome: t.defaultHome === true,
          currentUser: window.Portal.currentUser,
          host: window.FirstMateEmbeddableApps.createHostBridge?.({
            surface: 'portal_tab',
            onSetActiveApp: (appId) => {
              const tab = [...TabRegistry.tabs.values()].find((entry) => entry.appId === appId || entry.id === appId);
              if (tab) activateTab(tab.id);
            },
            onSetRoute: (patch, routeOptions = {}) => setRouteState(patch, routeOptions),
            showToast
          })
        }).then((handle) => {
          TabRegistry.handles.set(id, handle);
          if (handle && !handle.offered) announcePortalTab(t, panelEl);
        }).catch((error) => {
          console.warn(`Embeddable portal tab mount failed: ${id}`, error);
          if (t.mount && !t.entitlement?.offered) t.mount(panelEl);
        });
      } else if (t.mount && !t.entitlement?.offered) t.mount(panelEl);
    } else if (panelEl && TabRegistry.mounted.has(id)) {
      const handle = TabRegistry.handles.get(id);
      try {
        handle?.update?.({
          active: true,
          params: t.params || {},
          layout: t.layout || {},
          presentation: t.presentation || {},
          entitlement: t.entitlement,
          defaultHome: t.defaultHome === true,
          currentUser: window.Portal.currentUser
        });
        handle?.setActive?.(true);
      } catch (error) {
        console.warn(`Embeddable portal tab update failed: ${id}`, error);
      }
    }

    if (!options.skipRoute) setRouteState({ tab: id }, {
      history: options.history || (isInitial ? 'replace' : 'push'),
      source: options.source || (isInitial ? 'portal-initial' : 'portal-tab'),
      ownedKeys: ['tab']
    });
    if (!options.skipOnShow && !t?.entitlement?.offered) t?.onShow && t.onShow(isInitial);
    if (TabRegistry.handles.has(id)) announcePortalTab(t, panelEl);
    // After the app's update and onShow, which may redraw it, so the pieces that animate are the ones that stay.
    if (!isInitial && prevId && prevId !== id) playPortalTabEntrance(panelEl, t);
    // Overlays riding on top of the viewport (e.g. the channels conversation
    // pop-over) listen for this: choosing an app must bring that app forward.
    window.dispatchEvent(new CustomEvent('fm:portal-tab:activated', {
      detail: { id, isInitial, source: options.source || (isInitial ? 'portal-initial' : 'portal-tab') }
    }));
  }

  // Credits helper
  let lastCredits = null;
  let creditsRefreshPromise = null;
  let appFlagsPromise = null;
  let lastAppFlagsKey = '';
  async function loadAppFlags(options = {}){
    if (!APP.userOrgId || !window.PlatformAPI?.appFlags?.load) return null;
    if (appFlagsPromise && !options.refresh) return appFlagsPromise;
    appFlagsPromise = window.PlatformAPI.appFlags.load(APP.userOrgId, options)
      .then((flags) => {
        const key = stableJson(flags || {});
        if (options.refresh || key !== lastAppFlagsKey) {
          lastAppFlagsKey = key;
          window.dispatchEvent(new CustomEvent('fm:app-flags:updated', { detail: flags || {} }));
        }
        return flags;
      })
      .catch((error) => {
        window.dispatchEvent(new CustomEvent('fm:app-flags:failed', { detail: { error } }));
        return null;
      })
      .finally(() => { appFlagsPromise = null; });
    return appFlagsPromise;
  }
  let capabilitiesPromise = null;
  async function loadCapabilities(options = {}){
    if (!APP.userOrgId || !window.PlatformAPI?.capabilities?.load) return null;
    if (capabilitiesPromise && !options.refresh) return capabilitiesPromise;
    capabilitiesPromise = window.PlatformAPI.capabilities.load(APP.userOrgId, options)
      .then((state) => {
        window.dispatchEvent(new CustomEvent('fm:capabilities:updated', { detail: state || {} }));
        return state;
      })
      .catch((error) => {
        window.dispatchEvent(new CustomEvent('fm:capabilities:failed', { detail: { error } }));
        return null;
      })
      .finally(() => { capabilitiesPromise = null; });
    return capabilitiesPromise;
  }
  // The balance and the session its permissions come from. Boot starts these
  // beside its other reads and applies them once billing settings are set.
  // The balance is read only by someone the server lets read it (order_reports or
  // manage_billing, checked as auth.ts hasPermission does), so an assignee's page
  // load makes no request that answers 403.
  function sessionPermissionsOf(session){
    return session?.membership?.permissions || session?.membership?.org_permissions?.items || session?.user?.permissions || session?.user?.org_permissions?.items || null;
  }
  function permissionsAllow(permissions, keys){
    return keys.some((name) => permissions[name] === true || (permissions[name] !== false && permissions['*'] === true));
  }
  function readCredits(orgId){
    const sessionRead = window.PlatformAPI.auth?.me ? window.PlatformAPI.auth.me().catch(() => null) : Promise.resolve(null);
    return sessionRead.then((session) => {
      const permissions = sessionPermissionsOf(session);
      const allowed = !permissions || typeof permissions !== 'object' || permissionsAllow(permissions, ['order_reports', 'manage_billing']);
      return Promise.all([allowed ? window.PlatformAPI.credits.get(orgId).catch(() => null) : null, session]);
    });
  }
  async function refreshCredits(options = {}){
    if (creditsRefreshPromise) return creditsRefreshPromise;

    creditsRefreshPromise = (async ()=>{
      let data = null;
      const orgId = String(APP.userOrgId || '').trim();
      if (orgId && window.PlatformAPI?.credits?.get) {
        const [directCredits, session] = await (options?.reads || readCredits(orgId));
        const sessionPermissions = session?.membership?.permissions || session?.membership?.org_permissions?.items || session?.user?.permissions || session?.user?.org_permissions?.items || null;
        const creditsMissing = directCredits?.missing === true;
        const hasDirectBalance = directCredits
          && directCredits.ok !== false
          && !creditsMissing
          && (
            directCredits.balance !== undefined
            || directCredits.credits_balance !== undefined
            || directCredits.organization?.credits_balance !== undefined
          );
        if (hasDirectBalance) {
          data = {
            success: true,
            commerce: directCredits.commerce,
            credits_balance: directCredits.balance ?? directCredits.credits_balance ?? directCredits.organization?.credits_balance ?? 0,
            free_expedite_uses: directCredits.free_expedite_uses ?? directCredits.organization?.free_expedite_uses ?? 0,
            permissions: sessionPermissions,
            referral_discount: null
          };
          if (!data.permissions) data.permissions = frontendFallbackPermissions();
        } else if (sessionPermissions) {
          // The balance is refused to people who neither order reports nor
          // manage billing; they keep their own permissions, not the fallback.
          setCurrentPermissions(sessionPermissions);
          return { ok:false, balance: lastCredits };
        } else {
          const portalActionCredits = await postAction('get_credits').catch(() => null);
          data = portalActionCredits?.data || null;
        }
      } else {
        const portalActionCredits = await postAction('get_credits').catch(() => null);
        data = portalActionCredits?.data || null;
      }
      if (!data || !data.success) {
        const permissions = frontendFallbackPermissions();
        if (!Object.keys(permissions).length) return { ok:false };
        setCurrentPermissions(permissions);
        return { ok:false, balance: lastCredits };
      }

      if (data.commerce) window.PlatformCommerce.set({...window.PlatformCommerce.current(), ...data.commerce});
      const bal = moneyAmount(data.credits_balance ?? 0);
      lastCredits = bal;
      window.Portal.freeExpediteUses = Math.max(0, parseInt(String(data.free_expedite_uses ?? 0), 10) || 0);

      // Capture permissions from server
      if (data.permissions && typeof data.permissions === 'object') setCurrentPermissions(data.permissions);
      window.Portal.referralDiscount = data.referral_discount || null;

      document.querySelectorAll('.credits-val-target').forEach(el => el.textContent = window.PlatformCommerce.credit(bal));
      document.querySelectorAll('#creditsSub,.credits-sub-target').forEach((sub) => {
        sub.textContent = '';
        sub.style.display = 'none';
      });

      return { ok:true, balance: bal };
    })();

    try{
      return await creditsRefreshPromise;
    }finally{
      creditsRefreshPromise = null;
    }
  }

  function routeState(){
    if (window.Portal?.navigation?.read) return window.Portal.navigation.read();
    const params = new URLSearchParams(window.location.search || '');
    let tab = cleanText(params.get('tab'));
    // Scheduling used the dashboard tab ID before it was given its own portal tab.
    // Keep existing bookmarked URLs working and rewrite them on the next route update.
    if (tab === 'dashboard') tab = 'scheduling';
    return {
      tab,
      projectTab: cleanText(params.get('projectTab')),
      project: cleanText(params.get('project')),
      photo: cleanText(params.get('photo')),
      photoScope: cleanText(params.get('photoScope')),
      projectFullscreen: cleanText(params.get('projectFullscreen'))
    };
  }

  function setRouteState(patch = {}, options = {}){
    if (window.Portal?.navigation?.write) return window.Portal.navigation.write(patch, {
      ...options,
      history: options.history || (options.push ? 'push' : 'replace')
    });
    const url = new URL(window.location.href);
    Object.entries(patch || {}).forEach(([key, value]) => {
      const text = cleanText(value);
      if (text) url.searchParams.set(key, text);
      else url.searchParams.delete(key);
    });
    const next = `${url.pathname}${url.search}${url.hash}`;
    if (next === `${window.location.pathname}${window.location.search}${window.location.hash}`) return routeState();
    const method = options.push || options.history === 'push' ? 'pushState' : 'replaceState';
    try { window.history?.[method]?.({ ...(window.history.state || {}), fmRoute: true }, '', next); } catch(e) {}
    const state = routeState();
    window.dispatchEvent(new CustomEvent('fm:route-state:updated', { detail: state }));
    return state;
  }

  function clearRouteState(keys = []){
    const patch = {};
    (Array.isArray(keys) ? keys : [keys]).forEach((key) => { if (key) patch[key] = null; });
    return setRouteState(patch, { history:'replace', source:'route-clear' });
  }

  // The one stack of what is open over a page (Portal.modals), one per document: a project window's frame has its own.
  // Whatever registers last is on top, whoever opened it and whatever opened under it (GP-580): never give an overlay a
  // z-index of its own to beat another. Each entry's z-index follows the order (never lower than its own CSS put it). A
  // native modal (dialog.showModal()) lies in the browser's top layer, above every z-index, and makes the rest of the
  // page inert: an overlay registered while one is open joins the top layer after it, in a transparent host <dialog>
  // of its own, and goes back where it was when it leaves the stack.
  function createModalManager(){
    const stack = [];
    let serial = 0;
    const baseZ = 2147483200;
    const step = 20;
    const maxZ = 2147483647;
    const ownZ = new WeakMap();

    const normalizeEl = (target) => {
      if (!target) return null;
      if (target instanceof Element) return target;
      if (typeof target === 'string') return document.getElementById(target) || document.querySelector(target);
      if (target.el instanceof Element) return target.el;
      return null;
    };

    const findEntry = (target) => {
      const el = normalizeEl(target);
      if (el) return stack.find((entry) => entry.el === el) || null;
      const id = String(target || '');
      return stack.find((entry) => entry.id === id) || null;
    };

    const refresh = () => {
      let z = 0;
      stack.forEach((entry, index) => {
        z = Math.min(maxZ, Math.max(index ? z + step : baseZ, ownZ.get(entry.el) || 0));
        entry.el.style.setProperty('--fm-modal-z', String(z));
        entry.el.style.zIndex = String(z);
        entry.el.dataset.fmModalIndex = String(index);
        entry.el.dataset.fmModalTop = index === stack.length - 1 ? 'true' : 'false';
      });
    };

    const unregister = (target) => {
      const entry = findEntry(target);
      if (!entry) return false;
      entry.cleanup.forEach((fn) => {
        try { fn(); } catch(e) {}
      });
      const idx = stack.indexOf(entry);
      if (idx >= 0) stack.splice(idx, 1);
      lower(entry);
      entry.el.removeAttribute('data-fm-modal-id');
      entry.el.removeAttribute('data-fm-modal-index');
      entry.el.removeAttribute('data-fm-modal-top');
      entry.el.style.removeProperty('--fm-modal-z');
      refresh();
      window.dispatchEvent(new CustomEvent('fm:modal-stack:changed', { detail: { stack: snapshot() } }));
      return true;
    };

    const closeEntry = (entry, reason = 'programmatic') => {
      if (!entry || entry.closing) return false;
      if (entry.closePredicate && entry.closePredicate(reason) === false) return false;
      entry.closing = true;
      try {
        const route = entry.options?.route;
        if (route && reason !== 'route' && !window.Portal?.navigation?.applying) {
          const key = String(route.key || 'modal');
          window.Portal?.navigation?.backOrClose?.([key], route.clear || { [key]:null }, { source:`modal-close:${entry.id}` });
        }
        if (typeof entry.onClose === 'function') entry.onClose(reason, entry);
        else entry.el.remove();
      } finally {
        unregister(entry.el);
        entry.closing = false;
      }
      return true;
    };

    // ── The top layer (GP-580) ──
    const move = (parent, node, before = null) => {
      if (typeof parent.moveBefore === 'function') {
        try { parent.moveBefore(node, before); return; } catch(e) {}
      }
      parent.insertBefore(node, before);
    };
    // The modal the page is blocked by: the one focus is in (it cannot leave it), else the last open one.
    const blockingModal = () => {
      let modals = [];
      try { modals = [...document.querySelectorAll(':modal')]; } catch(e) {}
      const focused = document.activeElement;
      return modals.find((modal) => modal.contains(focused)) || modals.at(-1) || null;
    };
    // Outside the blocking modal it would be under it and inert. A dialog or a popover is in the top layer already
    // (platform-ui's confirm opens inside the blocking modal). Moving a frame reloads it where the browser cannot move
    // nodes in place (moveBefore): such an overlay stays where it is.
    const coveredByModal = (node) => {
      if (node.localName === 'dialog') return false;
      try { if (node.matches(':popover-open')) return false; } catch(e) {}
      const modal = blockingModal();
      return !!modal && !modal.contains(node) && !node.contains(modal)
        && (typeof node.moveBefore === 'function' || !node.querySelector('iframe'));
    };
    const addLayerCss = () => {
      if (document.getElementById('fm-modal-layer-css')) return;
      const style = document.createElement('style');
      style.id = 'fm-modal-layer-css';
      // The host is the whole viewport and draws nothing; the window library's backdrop policy dims under it.
      style.textContent = 'dialog.fm-modal-layer{position:fixed;inset:0;width:auto;height:auto;max-width:none;max-height:none;margin:0;padding:0;border:0;background:transparent;color:inherit;overflow:visible;outline:none;pointer-events:none}'
        + ':where(dialog.fm-modal-layer)::backdrop{background:transparent}:where(dialog.fm-modal-layer)>*{pointer-events:auto}';
      document.head.appendChild(style);
    };
    const lift = (entry) => {
      const node = entry.el;
      if (entry.layer || !document.body || !coveredByModal(node)) return;
      addLayerCss();
      const host = document.createElement('dialog');
      host.className = 'fm-modal-layer';
      host.dataset.fmModalLayer = entry.id;
      // Opening focuses the host, not the overlay's first field: the overlay moves focus itself, as it always has.
      host.autofocus = true;
      const layer = { host, home: { parent: node.parentNode, next: node.nextSibling } };
      document.body.appendChild(host);
      move(host, node);
      // Escape belongs to the stack (closeTop) and the overlay; the host never closes by itself.
      host.addEventListener('cancel', (event) => event.preventDefault());
      host.addEventListener('close', () => {
        if (entry.layer === layer && node.parentNode === host) {
          try { host.showModal(); } catch(e) {}
        }
      });
      // Its owner took the overlay out (removed or moved it): the host goes, the page is not left inert.
      layer.watch = new MutationObserver(() => {
        if (node.parentNode !== host) lower(entry);
      });
      layer.watch.observe(host, { childList: true });
      entry.layer = layer;
      try { host.showModal(); } catch(e) { lower(entry); }
    };
    const lower = (entry) => {
      const layer = entry.layer;
      if (!layer) return;
      entry.layer = null;
      layer.watch?.disconnect();
      if (entry.el.parentNode === layer.host) {
        const parent = layer.home.parent?.isConnected ? layer.home.parent : document.body;
        move(parent, entry.el, layer.home.next?.parentNode === parent ? layer.home.next : null);
      }
      if (layer.host.open) layer.host.close();
      layer.host.remove();
    };

    const top = () => stack[stack.length - 1] || null;
    const isTop = (target) => {
      const entry = findEntry(target);
      return !!entry && top() === entry;
    };
    const bringToFront = (target) => {
      const entry = findEntry(target);
      if (!entry) return null;
      const idx = stack.indexOf(entry);
      if (idx >= 0) stack.splice(idx, 1);
      stack.push(entry);
      const options = entry.options || {};
      if (options.route && !window.Portal?.navigation?.applying && options.fromRoute !== true) {
        const key = String(options.route.key || 'modal');
        const value = String(options.route.value || entry.id);
        window.Portal?.navigation?.push?.({ ...(options.route.patch || {}), [key]:value }, {
          source:`modal-open:${entry.id}`,
          ownedKeys:options.route.ownedKeys || [key]
        });
      }
      refresh();
      window.dispatchEvent(new CustomEvent('fm:modal-stack:changed', { detail: { stack: snapshot() } }));
      return entry.handle;
    };
    const snapshot = () => stack.map((entry, index) => ({ id: entry.id, index, zIndex: entry.el.style.zIndex, top: index === stack.length - 1 }));

    const register = (el, options = {}) => {
      const node = normalizeEl(el);
      if (!node) return null;
      const existing = findEntry(node);
      if (existing) {
        existing.options = { ...existing.options, ...options };
        existing.onClose = options.onClose ?? existing.onClose;
        existing.closePredicate = options.closePredicate ?? existing.closePredicate;
        return bringToFront(node);
      }
      const entry = {
        id: String(options.id || node.id || `modal-${++serial}`),
        el: node,
        options: { ...options },
        onClose: options.onClose,
        closePredicate: options.closePredicate,
        cleanup: [],
        closing: false,
        handle: null,
        layer: null
      };
      // Registering never puts an overlay lower than its own CSS did (read once, before the stack sets it inline).
      if (!ownZ.has(node)) {
        let own = 0;
        try { own = Number(getComputedStyle(node).zIndex) || 0; } catch(e) {}
        ownZ.set(node, own);
      }
      const handle = {
        id: entry.id,
        el: node,
        close: (reason = 'programmatic') => closeEntry(entry, reason),
        unregister: () => unregister(node),
        bringToFront: () => bringToFront(node),
        isTop: () => isTop(node)
      };
      entry.handle = handle;
      node.dataset.fmModalId = entry.id;
      const onFocusDown = () => bringToFront(node);
      node.addEventListener('mousedown', onFocusDown, true);
      entry.cleanup.push(() => node.removeEventListener('mousedown', onFocusDown, true));
      if (options.closeOnBackdrop) {
        let downOnBackdrop = false;
        const onDown = (event) => {
          downOnBackdrop = event.target === node;
        };
        const onUp = (event) => {
          const shouldClose = downOnBackdrop && event.target === node && isTop(node);
          downOnBackdrop = false;
          if (shouldClose) closeEntry(entry, 'backdrop');
        };
        node.addEventListener('mousedown', onDown);
        node.addEventListener('mouseup', onUp);
        entry.cleanup.push(() => node.removeEventListener('mousedown', onDown));
        entry.cleanup.push(() => node.removeEventListener('mouseup', onUp));
      }
      stack.push(entry);
      lift(entry);
      refresh();
      window.dispatchEvent(new CustomEvent('fm:modal-stack:changed', { detail: { stack: snapshot() } }));
      return handle;
    };

    const closeTop = (reason = 'escape') => {
      const entry = top();
      if (!entry) return false;
      if (entry.options.closeOnEscape === false && reason === 'escape') return false;
      return closeEntry(entry, reason);
    };

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // What is open inside the window takes the key first: a side panel (which asks before it drops what was typed)
      // says so on the event, a field or menu with its own use for it carries data-fm-escape.
      if (event.fmEscapeTaken || event.target?.closest?.('[data-fm-escape]')) return;
      if (closeTop('escape')) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
      }
    }, true);

    const applyRoute = (route = {}) => {
      [...stack].reverse().forEach((entry) => {
        const config = entry.options?.route;
        if (!config) return;
        const key = String(config.key || 'modal');
        const value = String(config.value || entry.id);
        if (String(route[key] || '') !== value) closeEntry(entry, 'route');
      });
    };

    return { register, unregister, bringToFront, top, isTop, closeTop, snapshot, applyRoute };
  }

  function projectRouteId(project = {}){
    return cleanText(project?.platform_project_id, project?.base_project_id, project?.id);
  }

  function mediaRouteId(media = {}){
    return cleanText(media?.media_id, media?.mediaId, media?.photo_id, media?.id, media?.src, media?.url, media?.thumb);
  }

  function projectFromDocument(document){
    const data = document?.data && typeof document.data === 'object' ? document.data : null;
    if (!data) return null;
    const documentId = cleanText(document.id);
    const platformId = cleanText(data.platform_project_id, data.base_project_id, documentId);
    const projectTitle = firstProjectDisplayText(data.title, data.project_title, data.project_name, data.projectName, data.name, data.address, data.customer_name, data.customerName, data.primary_contact_name);
    return {
      ...data,
      id: platformId || cleanText(data.id, documentId),
      platform_project_id: cleanText(data.platform_project_id, platformId),
      base_project_id: cleanText(data.base_project_id, platformId),
      title: projectTitle || 'New Project',
      project_title: projectTitle || 'New Project'
    };
  }

  function projectFromCrewResponse(response){
    if (!response || typeof response !== 'object') return null;
    const nested = response.project && typeof response.project === 'object' ? response.project : {};
    const id = cleanText(nested.id, response.project_id, response.id);
    if (!id) return null;
    const customer = response.customer && typeof response.customer === 'object' ? response.customer : {};
    const projectTitle = firstProjectDisplayText(
      nested.title,
      nested.project_title,
      response.title,
      response.project_title,
      nested.address,
      response.address,
      nested.customer_name,
      response.customer_name,
      customer.name
    );
    return {
      ...response,
      ...nested,
      id,
      platform_project_id: id,
      base_project_id: id,
      title: projectTitle || 'Project',
      project_title: projectTitle || 'Project',
      address: cleanText(nested.address, response.address),
      customer_name: cleanText(nested.customer_name, response.customer_name, customer.name),
      customer_phone: cleanText(nested.customer_phone, response.customer_phone, customer.phone),
      project_notes: cleanText(nested.project_notes, nested.notes, response.project_notes, response.notes),
      contacts: Array.isArray(response.contacts) ? response.contacts : (Array.isArray(nested.contacts) ? nested.contacts : []),
      events: Array.isArray(response.assigned_events) ? response.assigned_events : (Array.isArray(nested.events) ? nested.events : [])
    };
  }

  function mergeResolvedProject(base = {}, incoming = {}){
    if (!base || base === incoming) return base || incoming;
    const merged = { ...base };
    const keepIncoming = (key) => {
      const value = incoming?.[key];
      if (value === undefined || value === null || value === '') return;
      merged[key] = value;
    };
    const keepBetterArray = (key) => {
      const baseValue = Array.isArray(base?.[key]) ? base[key] : [];
      const incomingValue = Array.isArray(incoming?.[key]) ? incoming[key] : [];
      if (incomingValue.length) merged[key] = incomingValue;
      else if (baseValue.length) merged[key] = baseValue;
      else if (Object.prototype.hasOwnProperty.call(incoming || {}, key)) merged[key] = incomingValue;
    };
    [
      'title',
      'project_title',
      'project_name',
      'projectName',
      'customer_name',
      'customerName',
      'primary_contact_name',
      'customer_email',
      'primary_contact_email',
      'customer_phone',
      'primary_contact_phone',
      'address',
      'project_type',
      'work_projection',
      'lifecycle',
      'workflow_state',
      'status'
    ].forEach(keepIncoming);
    ['contacts', 'photos', 'proposals', 'events'].forEach(keepBetterArray);
    const baseMeasurement = (base.measurement_project && typeof base.measurement_project === 'object')
      ? base.measurement_project
      : ((base.measurement && typeof base.measurement === 'object') ? base.measurement : {});
    const incomingMeasurement = (incoming.measurement_project && typeof incoming.measurement_project === 'object')
      ? incoming.measurement_project
      : ((incoming.measurement && typeof incoming.measurement === 'object') ? incoming.measurement : {});
    const measurement = { ...baseMeasurement, ...incomingMeasurement };
    if (Object.keys(measurement).length) {
      merged.measurement = measurement;
      merged.measurement_project = measurement;
    }
    merged.id = cleanText(base.id, incoming.id, merged.id);
    merged.platform_project_id = cleanText(base.platform_project_id, incoming.platform_project_id, merged.id);
    merged.base_project_id = cleanText(base.base_project_id, incoming.base_project_id, merged.id);
    return merged;
  }

  function routeProjectMediaOwnerId(item = {}){
    const metadata = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
    const owner = item.owner && typeof item.owner === 'object'
      ? item.owner
      : (metadata.owner && typeof metadata.owner === 'object' ? metadata.owner : {});
    const ownerType = cleanText(owner.type, item.owner_type, item.ownerType, metadata.owner_type, metadata.ownerType).toLowerCase();
    const collection = cleanText(owner.collection, item.collection, metadata.collection).toLowerCase();
    const slot = cleanText(owner.slot, item.slot, metadata.slot).toLowerCase();
    const projectOwned = ownerType === 'project' || collection === 'projects' || (slot === 'photos' && ownerType !== 'organization');
    return projectOwned ? cleanText(owner.id, item.owner_id, item.ownerId, metadata.owner_id, metadata.ownerId) : '';
  }

  function routeProjectMediaReference(item = {}){
    const mediaId = cleanText(item.media_id, item.mediaId, item.id);
    if (!mediaId) return null;
    if (window.PlatformAPI?.media?.referenceFromUpload) {
      return window.PlatformAPI.media.referenceFromUpload(item, { field:'photos', variant:'original' });
    }
    return {
      kind:'media_reference',
      id:mediaId,
      media_id:mediaId,
      field:'photos',
      variant:'original',
      file_name:cleanText(item.file_name, item.fileName),
      content_type:cleanText(item.content_type, item.contentType),
      size_bytes:Number(item.size_bytes || item.sizeBytes || 0),
      uploaded_at:cleanText(item.created_at, item.uploaded_at, item.updated_at),
      updated_at:cleanText(item.updated_at, item.created_at),
      metadata:item.metadata && typeof item.metadata === 'object' ? item.metadata : {},
      owner:item.owner && typeof item.owner === 'object' ? item.owner : {}
    };
  }

  function routeProjectMediaIdentity(item = {}){
    return cleanText(item.media_id, item.mediaId, item.id, item.photo_id, item.src, item.url, item.thumb);
  }

  async function hydrateRouteProjectMedia(project, projectId, orgId){
    const id = cleanText(projectId);
    const existing = Array.isArray(project?.photos) ? project.photos : [];
    if (!id || !window.PlatformAPI?.media?.list) return project;
    const result = await window.PlatformAPI.media.list(orgId).catch(() => null);
    const owned = (Array.isArray(result?.media) ? result.media : [])
      .filter((item) => routeProjectMediaOwnerId(item) === id)
      .map(routeProjectMediaReference)
      .filter(Boolean);
    if (!owned.length) return project;
    const photos = [];
    const photoIds = new Set();
    [...existing, ...owned].forEach((photo) => {
      const photoId = routeProjectMediaIdentity(photo);
      if (photoId && photoIds.has(photoId)) return;
      if (photoId) photoIds.add(photoId);
      photos.push(photo);
    });
    return {
      ...(project || {}),
      id:cleanText(project?.id, id),
      platform_project_id:cleanText(project?.platform_project_id, id),
      base_project_id:cleanText(project?.base_project_id, id),
      photos
    };
  }

  async function resolveRouteProject(projectId){
    const id = cleanText(projectId);
    if (!id) return null;
    const cached = window.Portal.ProjectStore?.get?.(id);
    const orgId = cleanText(APP.userOrgId, APP.orgId, window.__APP?.userOrgId, window.__APP?.orgId);
    if (!orgId) return null;
    // People who work with every project can open any of them; everyone else only their assigned ones.
    const managementEnabled = ['view_projects', 'manage_projects'].some((permission) => window.Portal?.util?.hasPerm?.(permission));
    const direct = window.PlatformAPI?.projects?.get
      ? await window.PlatformAPI.projects.get(orgId, id).catch(() => null)
      : null;
    const directProject = projectFromDocument(direct?.document);
    if (directProject) {
      const merged = cached ? mergeResolvedProject(directProject, cached) : directProject;
      const hydrated = await hydrateRouteProjectMedia(merged, id, orgId);
      return window.Portal.ProjectStore?.cache?.(hydrated) || window.Portal.ProjectStore?.save?.(hydrated) || hydrated;
    }

    // Field-only users cannot use the management Platform project collection.
    // Re-resolve through the assignment-scoped Crew endpoint before trusting any
    // browser cache so a prior user's cached project cannot bypass authorization.
    if (!managementEnabled) {
      const crewResult = window.CrewAPI?.projects?.get
        ? await window.CrewAPI.projects.get(orgId, id).catch(() => null)
        : null;
      const crewProject = projectFromCrewResponse(crewResult);
      const hydrated = await hydrateRouteProjectMedia(crewProject, id, orgId);
      return hydrated ? (window.Portal.ProjectStore?.cache?.(hydrated) || hydrated) : null;
    }

    if (cached) {
      const hydrated = await hydrateRouteProjectMedia(cached, id, orgId);
      return window.Portal.ProjectStore?.cache?.(hydrated) || hydrated;
    }
    const result = window.PlatformAPI?.projects?.list
      ? await window.PlatformAPI.projects.list(orgId).catch(() => null)
      : null;
    const docs = Array.isArray(result?.documents) ? result.documents : [];
    const found = docs.map(projectFromDocument).find((project) => project && cleanText(project.id) === id) || null;
    const hydrated = await hydrateRouteProjectMedia(found, id, orgId);
    return hydrated ? (window.Portal.ProjectStore?.cache?.(hydrated) || window.Portal.ProjectStore?.save?.(hydrated) || hydrated) : null;
  }

  // Export
  window.Portal.cfg = APP;
  window.Portal.util = { $, escapeHtml, injectCSS, formatDate, postAction, enableSafeBackdropClose, hasPerm, mayUse, fmUrl, fmJson, fmPost, platformUrl, platformJson, currentActor, googleMapsApiKey };
  window.Portal.commerce = window.PlatformCommerce;
  window.Portal.pricing = { projectTypePrice, gutterReportAddon, weatherReportAddon, instantReportAddon, orderAmount, orderAmountWithWeather, activeReferralDiscount, standardBaseAmountForOrder, referralDiscountPreview, moneyAmount, formatMoney };
  window.Portal.ui = {
    showToast,
    hideToast,
    tabLoading: {
      markup: portalTabLoadingMarkup,
      show: showPortalTabLoading
    },
    showTooltip: (...args) => window.PlatformUI?.showTooltip?.(...args),
    hideTooltip: (...args) => window.PlatformUI?.hideTooltip?.(...args),
    initTooltips: (...args) => window.PlatformUI?.initTooltips?.(...args),
    alert: (...args) => window.PlatformUI?.alert?.(...args) || Promise.resolve((window.PlatformUI?.native?.alert || window.alert)(args[0] || '')),
    confirm: (...args) => window.PlatformUI?.confirm?.(...args) || Promise.resolve((window.PlatformUI?.native?.confirm || window.confirm)(args[0] || '')),
    choose: (...args) => window.PlatformUI?.choose?.(...args) || Promise.resolve(null),
    prompt: (...args) => window.PlatformUI?.prompt?.(...args) || Promise.resolve((window.PlatformUI?.native?.prompt || window.prompt)(args[0] || '', args[1] || '')),
  };
  window.Portal.auth = { checkSession, redirectToLogin, isAuthFailure, syncPlatformSession, suppressFocusSessionCheck };
  window.Portal.branchModules = { get: getBranchModule, save: saveBranchModule, currentBranchId };
  window.Portal.bonusDiagnostics = { previewCreditUsageOffer: previewCreditUsageBonusOffer };
  window.previewCreditUsageBonusOffer = previewCreditUsageBonusOffer;
  window.Portal.apps = {
    ...(window.Portal.apps || {}),
    registerPortalApp,
    unregisterPortalApp,
    syncPortalTabs: syncPortalTabsFromRuntime
  };
  /**
   * The tab to go back to from the one showing (GP-54): the one open before it, else the first in the sidebar that is
   * not this one; null when there is none.
   */
  function previousPortalTab(){
    const usable = (tab) => tab && tab.id !== TabRegistry.activeId && tab.placement !== 'hidden' && (tab.placement !== 'settings' || tab.id === 'company_settings');
    const before = TabRegistry.tabs.get(TabRegistry.previousId);
    if (usable(before)) return before.id;
    return sortPortalTabs([...TabRegistry.tabs.values()].filter(usable))[0]?.id || null;
  }
  // The tabs this person has (their App experience already applied), for the agent navigator
  // (docs/architecture/agent-navigation.md). Hidden tabs are left out: nothing navigates to them.
  function listPortalTabs(){
    return sortPortalTabs([...TabRegistry.tabs.values()].filter((tab) => tab.placement !== 'hidden' && (tab.placement !== 'settings' || tab.id === 'company_settings')))
      .map((tab) => ({ id: tab.id, app_id: cleanText(tab.appId), title: terminologyLabel(tab.terminologyKey, tab.title), placement: tab.placement || 'sidebar', active: tab.id === TabRegistry.activeId }));
  }
  window.Portal.tabs = { renderTabs, activateTab, previous: previousPortalTab, list: listPortalTabs, get activeId(){ return TabRegistry.activeId; } };
  // What the assistant tray is told about where the person is (GP-313), sent with every message as ui_context: the open
  // app and tab, the route (the URL's navigation keys: sub-tab, an open project or contact window, ...) and whatever the
  // open app adds with Portal.assistantContext.set(appId, () => ({ ... })). Short strings only; the server treats it as
  // untrusted navigation metadata.
  const assistantContextHooks = new Map();
  function shortContextValues(value, limit){
    const result = {};
    Object.entries(value && typeof value === 'object' ? value : {}).forEach(([key, item]) => {
      const text = typeof item === 'number' || typeof item === 'boolean' ? String(item) : (typeof item === 'string' ? item.trim() : '');
      if (text && key.length <= 60 && text.length <= 200 && Object.keys(result).length < limit) result[key] = text;
    });
    return result;
  }
  // The open one of an app's views (its manifest `subviews` and AppChrome sub-tabs, as the left column's pins list
  // them): the one whose route params the route holds, the most specific when several do.
  function currentSubtab(appId, route){
    try {
      const items = window.FirstMateLeftColumnPins?.subviews?.(appId) || window.AppChrome?.subtabs?.(appId) || [];
      const matches = (item) => { const params = Object.entries(item?.route || {}); return params.length && params.every(([key, value]) => cleanText(route[key]) === cleanText(value)) ? params.length : 0; };
      const item = items.reduce((best, entry) => matches(entry) > matches(best) ? entry : best, null);
      return item ? { subtab:cleanText(item.id), subtab_label:cleanText(item.label).slice(0, 160) } : null;
    } catch (_) { return null; }
  }
  function assistantContext(){
    const route = shortContextValues(routeState(), 32);
    const tab = TabRegistry.tabs.get(TabRegistry.activeId) || TabRegistry.tabs.get(route.tab);
    const context = { surface:'global', route };
    if (tab) Object.assign(context, { app:tab.appId, tab:tab.id, app_label:terminologyLabel(tab.terminologyKey, tab.title).slice(0, 160) });
    // The app's open sub-tab (Financials › Cash flow, Documents › Invoices; GP-513), from the route param its
    // AppChrome sub-tabs declare. The assistant's suggested questions are per sub-tab (portal.financials.cashflow).
    const subtab = tab && currentSubtab(tab.appId, route);
    if (subtab) Object.assign(context, subtab);
    if (route.project) Object.assign(context, { projectId:route.project, projectOpen:true });
    if (route.contact) context.contactId = route.contact;
    const hook = tab && (assistantContextHooks.get(tab.id) || assistantContextHooks.get(tab.appId));
    if (hook) {
      try { const detail = shortContextValues(hook(), 16); if (Object.keys(detail).length) context.detail = detail; }
      catch (error) { console.warn('[assistant] app context failed', error); }
    }
    return context;
  }
  window.Portal.assistantContext = {
    read: assistantContext,
    set(appId, read){
      const key = cleanText(appId);
      if (!key || typeof read !== 'function') return () => {};
      assistantContextHooks.set(key, read);
      return () => { if (assistantContextHooks.get(key) === read) assistantContextHooks.delete(key); };
    }
  };
  // A live voice conversation hears where the person went (text turns read the context as they are sent).
  window.addEventListener('fm:route-state:updated', () => window.PlatformAssistant?.setWorkspaceContext?.());
  window.Portal.language = window.PlatformLanguage;
  window.Portal.terminology = {
    get: terminologyLabel,
    appLabel: appTerminologyLabel,
    load: (options = {}) => window.PlatformTerminology?.load?.(
      cleanText(APP.userOrgId, APP.orgId, window.__APP?.userOrgId, window.__APP?.orgId),
      currentBranchId(),
      options
    ),
    current: () => window.PlatformTerminology?.current?.() || null,
    sections: (...args) => window.PlatformTerminology?.sections?.(...args) || []
  };
  window.Portal.modals = window.Portal.modals || createModalManager();
  window.Portal.navigation?.registerHandler?.('managed-modals', {
    priority:900,
    apply:(route) => window.Portal.modals?.applyRoute?.(route)
  });
  window.Portal.navigation?.registerSchema?.('tab', { normalize:(value) => value === 'dashboard' ? 'scheduling' : value });
  window.Portal.navigation?.registerHandler?.('portal-tabs', {
    priority: 100,
    apply: (route) => {
      const tab = cleanText(route?.tab);
      if (!tab) return;
      if (!TabRegistry.tabs.has(tab)) {
        // Feature-gated apps may register after their bundles or permissions
        // arrive. renderTabs() will re-read the unchanged route at that point.
        return;
      }
      if (TabRegistry.activeId === tab && document.getElementById(`tab_${tab}`)?.classList.contains('active')) return;
      activateTab(tab, false, { skipRoute:true, source:'history' });
    }
  });
  window.Portal.routeState = {
    get: routeState,
    set: setRouteState,
    clear: clearRouteState,
    push: (patch, options = {}) => setRouteState(patch, { ...options, history:'push' }),
    replace: (patch, options = {}) => setRouteState(patch, { ...options, history:'replace' }),
    backOrClose: (...args) => window.Portal.navigation?.backOrClose?.(...args),
    registerHandler: (...args) => window.Portal.navigation?.registerHandler?.(...args),
    projectId: projectRouteId,
    mediaId: mediaRouteId,
    resolveProject: resolveRouteProject
  };
  // A placement change shows at once (FM-480): the left column and the apps
  // overlay move before the save, saves run one at a time carrying the
  // newest placements and pinned-app order (GP-52), and a failed save puts
  // back what the server last confirmed. Every caller of the change still
  // gets the save's outcome.
  const placementSaves = { confirmed:null, queued:null, shown:'', running:false, waiters:[] };
  function announcePlacements(detail){
    window.dispatchEvent(new CustomEvent('fm:app-placements:updated', { detail: detail || {} }));
  }
  function placementLayoutKey(state){
    return stableJson({ placements: state?.app_placements || {}, order: state?.app_order || [] });
  }
  // `order` is the pinned apps' new order; left out, the current one is kept.
  function savePlacementsOptimistically(placements = {}, order){
    const api = window.PlatformAPI.appFlags;
    const current = api.current?.() || {};
    if (!placementSaves.confirmed) placementSaves.confirmed = { placements:{ ...(current.app_placements || {}) }, order:[...(current.app_order || [])] };
    placementSaves.queued = { placements:{ ...placements }, order:[...(Array.isArray(order) ? order : (current.app_order || []))] };
    if (!api.applyPlacements(placementSaves.queued.placements, placementSaves.queued.order)) {
      placementSaves.confirmed = null;
      placementSaves.queued = null;
      return api.updatePlacements(APP.userOrgId, placements, order).then((result) => {
        lastAppFlagsKey = stableJson(result || {});
        announcePlacements(result);
        return result;
      });
    }
    placementSaves.shown = placementLayoutKey(api.current?.());
    announcePlacements(api.current());
    const saved = new Promise((resolve, reject) => placementSaves.waiters.push({ resolve, reject }));
    drainPlacementSaves();
    return saved;
  }
  async function drainPlacementSaves(){
    if (placementSaves.running) return;
    placementSaves.running = true;
    const api = window.PlatformAPI.appFlags;
    let result = null;
    let failure = null;
    try {
      while (placementSaves.queued) {
        const next = placementSaves.queued;
        placementSaves.queued = null;
        result = await api.updatePlacements(APP.userOrgId, next.placements, next.order);
        placementSaves.confirmed = { placements:{ ...(result?.app_placements || next.placements) }, order:[...(result?.app_order || next.order)] };
        // The save replaced the cache; keep showing changes made meanwhile.
        if (placementSaves.queued) {
          api.applyPlacements(placementSaves.queued.placements, placementSaves.queued.order);
          placementSaves.shown = placementLayoutKey(api.current?.());
        }
      }
    } catch (error) {
      failure = error;
      placementSaves.queued = null;
    }
    const shown = placementSaves.shown;
    const confirmed = placementSaves.confirmed || { placements:{}, order:[] };
    const waiters = placementSaves.waiters.splice(0);
    placementSaves.confirmed = null;
    placementSaves.running = false;
    if (failure) {
      api.applyPlacements(confirmed.placements, confirmed.order);
      announcePlacements(api.current());
      waiters.forEach((waiter) => waiter.reject(failure));
      return;
    }
    lastAppFlagsKey = stableJson(result || {});
    if (placementLayoutKey(result) !== shown) announcePlacements(result);
    waiters.forEach((waiter) => waiter.resolve(result));
  }
  window.Portal.appFlags = {
    load: loadAppFlags,
    has: (group, flag, fallback = false)=>{
      if (window.PlatformAPI?.appFlags?.has?.(group, flag)) return true;
      const value = window.PlatformAPI?.appFlags?.value?.(group, flag, undefined);
      return typeof value === 'boolean' ? value : !!fallback;
    },
    value: (group, flag, fallback = null)=>window.PlatformAPI?.appFlags?.value?.(group, flag, fallback) ?? fallback,
    reason: (group, flag)=>window.PlatformAPI?.appFlags?.reason?.(group, flag) || null,
    variant: (family, fallback = null)=>window.PlatformAPI?.appFlags?.variant?.(family, fallback) ?? fallback,
    variantReason: (family)=>window.PlatformAPI?.appFlags?.variantReason?.(family) || null,
    update: async (flags = {}) => {
      if (!APP.userOrgId || !window.PlatformAPI?.appFlags?.update) return null;
      const result = await window.PlatformAPI.appFlags.update(APP.userOrgId, flags);
      lastAppFlagsKey = stableJson(result || {});
      window.dispatchEvent(new CustomEvent('fm:app-flags:updated', { detail: result || {} }));
      return result;
    },
    updatePlacements: async (placements = {}, order) => {
      if (!APP.userOrgId || !window.PlatformAPI?.appFlags?.updatePlacements) return null;
      if (window.PlatformAPI.appFlags.applyPlacements) return savePlacementsOptimistically(placements, order);
      const result = await window.PlatformAPI.appFlags.updatePlacements(APP.userOrgId, placements, order);
      lastAppFlagsKey = stableJson(result || {});
      window.dispatchEvent(new CustomEvent('fm:app-placements:updated', { detail: result || {} }));
      return result;
    },
    current: ()=>window.PlatformAPI?.appFlags?.current?.() || null
  };
  window.Portal.capabilities = {
    load: loadCapabilities,
    current: ()=>window.PlatformAPI?.capabilities?.current?.() || null,
    can: (key)=>window.PlatformAPI?.capabilities?.can?.(key) === true,
    value: (key, fallback = null)=>window.PlatformAPI?.capabilities?.value?.(key, fallback) ?? fallback,
    reason: (key)=>window.PlatformAPI?.capabilities?.reason?.(key) || null,
    definition: (key)=>window.PlatformAPI?.capabilities?.definition?.(key) || null,
    update: async (values = {}) => {
      if (!APP.userOrgId || !window.PlatformAPI?.capabilities?.update) return null;
      const result = await window.PlatformAPI.capabilities.update(APP.userOrgId, values);
      window.dispatchEvent(new CustomEvent('fm:capabilities:updated', { detail: result || {} }));
      // Capability writes change app-flag resolution too; refresh that cache.
      loadAppFlags({ refresh: true }).catch(()=>null);
      return result;
    },
    validate: (values = {}) => window.PlatformAPI?.capabilities?.validate?.(APP.userOrgId, values),
    resolveDraft: (definitions, values) => window.PlatformAPI?.capabilities?.resolveDraft?.(definitions, values) || { effective_by_key: {}, reasons: {} },
    presets: {
      create: (payload = {}) => window.PlatformAPI?.capabilities?.createPreset?.(APP.userOrgId, payload),
      update: (presetId, payload = {}) => window.PlatformAPI?.capabilities?.updatePreset?.(APP.userOrgId, presetId, payload),
      remove: (presetId) => window.PlatformAPI?.capabilities?.deletePreset?.(APP.userOrgId, presetId),
      apply: async (presetId) => {
        const result = await window.PlatformAPI?.capabilities?.applyPreset?.(APP.userOrgId, presetId);
        window.dispatchEvent(new CustomEvent('fm:capabilities:updated', { detail: result || {} }));
        loadAppFlags({ refresh: true }).catch(()=>null);
        return result;
      },
      setSignup: (presetId) => window.PlatformAPI?.capabilities?.setSignupPreset?.(APP.userOrgId, presetId)
    }
  };
  window.Portal.can = (key)=>window.Portal.capabilities.can(key);
  // Org-facing add-apps catalog: discoverable capability app nodes joined
  // with manifest presentation. Backs the More Apps menu and Manage My Apps.
  window.Portal.appCatalog = {
    list: appCatalogEntries,
    entry: (key) => appCatalogEntries().find((item) => item.key === cleanText(key)) || null,
    add: addCatalogApp,
    remove: removeCatalogApp,
    open: (key, options = {}) => openAppCatalogModal(key, options)
  };
  // Per-app setup workflows. Apps that need configuration after being added
  // (e.g. SMS registration, channels rollout to existing users) register a
  // handler keyed by their capability key; it runs instead of the default
  // "jump to the new tab" hand-off and typically opens a wizard modal.
  window.Portal.appSetup = {
    declare: (key, definition = {}) => {
      const normalizedKey = cleanText(key);
      if (!normalizedKey || !definition || typeof definition !== 'object') return null;
      appSetupDefinitions.set(normalizedKey, { ...definition, key:normalizedKey });
      return appSetupDescription(normalizedKey);
    },
    register: (key, handler, definition) => {
      const normalizedKey = cleanText(key);
      if (typeof handler === 'function' && normalizedKey) appSetupHandlers.set(normalizedKey, handler);
      if (definition && typeof definition === 'object' && normalizedKey) appSetupDefinitions.set(normalizedKey, { ...definition, key:normalizedKey });
    },
    unregister: (key) => appSetupHandlers.delete(cleanText(key)),
    has: (key) => appSetupHandlers.has(cleanText(key)),
    describe: (key) => appSetupDescription(key),
    forApp: (appId) => appSetupForApp(appId),
    // An app someone has started whose required setup is not finished yet ("Setup required" on its tab and link).
    pendingFor: (appId) => {
      if ((window.Portal?.currentUser?.appEntitlements || []).some?.((app) => app.id === cleanText(appId) && app.offered)) return null;
      const setup = appSetupForApp(appId);
      return setup && setup.status !== 'complete' ? setup : null;
    },
    list: () => [...new Set([...appSetupDefinitions.keys(), ...appSetupHandlers.keys()])].map(appSetupDescription),
    run: (key, context = {}) => {
      const handler = appSetupHandlers.get(cleanText(key));
      return handler ? Promise.resolve(handler(context)) : Promise.resolve(null);
    }
  };
  // Money setup workflow: starting it switches on merchant processing
  // (`payments.setup.start`, run as the person: the capabilities route is
  // operator only, GP-128) and opens Forward's application, or else the Money
  // onboarding wizard at step 1 (Company Settings -> Payments). Registered
  // here, next to the appSetup seam itself, because core.js is guaranteed to
  // be parsed before any catalog surface can run a handler (payments-api.js
  // loads earlier in the shell, before window.Portal exists).
  window.Portal.appSetup.register('platform.money', async () => {
    try {
      if (window.Portal.capabilities.value('money.merchant_processing', false) !== true) {
        await window.PlatformAPI.publication.invoke(APP.userOrgId, 'payments.setup.start', { scope: 'organization', organizationId: APP.userOrgId }, {},
          { idempotencyKey: `payments.setup.start:${APP.userOrgId}:${Date.now().toString(36)}${Math.random().toString(36).slice(2)}` });
        // The wizard pane gates on the derived app flag; make sure both caches
        // hold the write before opening anything.
        await Promise.all([loadCapabilities({ refresh: true }), loadAppFlags({ refresh: true })].map((load) => Promise.resolve(load).catch(() => null)));
      }
    } catch (error) {
      console.warn('Money app setup could not enable merchant processing', error);
    }
    try {
      if (await window.FirstMatePaymentsSetup?.open?.()) return;
    } catch (error) {
      console.warn('Forward hosted setup could not open', error);
    }
    window.Portal.navigation?.navigate?.(
      { tab: 'company_settings', sub: 'money', settingsView: 'payments', workflow: 'money_onboarding', workflow_step: 'business' },
      { source: 'money-app-setup', ownedKeys: ['tab', 'sub', 'workflow', 'workflow_step'] }
    );
  });
  window.Portal.credits = { refreshCredits, get lastCredits(){ return lastCredits; } };

  window.addEventListener('fm:embeddable-apps:app-registered', (event) => {
    const app = event?.detail?.app || {};
    if (app.kind === 'portal_tab' || app.surfaces?.includes?.('portal_tab')) renderTabs();
  });
  window.addEventListener('fm:embeddable-apps:app-unregistered', renderTabs);

  // The boot cover is painted by portal/index.php before any script runs, in
  // English; its copy is switched to the person's language once that loads.
  function localizeBootCover(){
    const cover=document.getElementById('fmPlatformBootCover');
    if(!cover)return;
    const copy={
      loading:(globalThis.PlatformLanguage?.text("platform","m_db92249b608747","Loading your workspace…") ?? "Loading your workspace…"),
      slow:(globalThis.PlatformLanguage?.text("platform","m_09433ffb5eaccb","This is taking longer than usual. Still trying…") ?? "This is taking longer than usual. Still trying…"),
      reload:(globalThis.PlatformLanguage?.text("platform","m_b39f2fc77d6729","Reload workspace") ?? "Reload workspace")
    };
    cover.querySelectorAll('[data-fm-boot-copy]').forEach((node)=>{node.textContent=copy[node.dataset.fmBootCopy]||node.textContent;});
  }
  function showBootCoverSlow(){
    const cover=document.getElementById('fmPlatformBootCover');
    if(cover?.isConnected && cover.dataset.state==='loading')cover.dataset.state='slow';
  }
  function finishBootCover(){
    const cover=document.getElementById('fmPlatformBootCover');
    if(!cover)return;
    // Fade out over the first screen rather than cutting to it.
    cover.classList.add('is-leaving');
    setTimeout(()=>cover.remove(),200);
  }
  // Prices and the credit display are read synchronously all over the portal,
  // so the boot waits for them; a failed read is retried by itself with
  // backoff (GP-200), never shown as a dead end. The cover says it is taking
  // longer while it keeps trying; coming back online or to the tab retries at once.
  // An attempt that has not answered by its deadline is stalled, not slow (a
  // stuck connection never fails by itself): it is aborted and asked again
  // with a fresh request (GP-202).
  const BOOT_RETRY_DELAYS=[1000,2000,4000,8000,15000];
  const BOOT_READ_DEADLINE_MS=12000;
  // index.php's cover reloads a boot that stops moving (GP-202); each step that lands says it moved.
  const bootProgress=(value)=>{try{window.fmBootProgress?.();}catch(_){}return value;};
  async function loadBootCommerce(orgId){
    const path=`${window.PlatformAPI.baseUrl()}/organizations/${encodeURIComponent(orgId)}/commerce`;
    for(let attempt=0;;attempt++){
      const abort=new AbortController();
      const deadline=setTimeout(()=>abort.abort(),BOOT_READ_DEADLINE_MS);
      try {
        const commerce=await window.PlatformAPI.request(path,{signal:abort.signal}).finally(()=>clearTimeout(deadline));
        return bootProgress(window.PlatformCommerce.set(commerce.commerce || commerce));
      } catch(error) {
        console.warn('Workspace boot read failed; retrying',attempt+1,error);
        if(attempt>=1)showBootCoverSlow();
        // Signed out meanwhile: checkSession sends the person to sign in.
        if(error?.status===401||error?.status===403)await checkSession().catch(()=>null);
        const base=BOOT_RETRY_DELAYS[Math.min(attempt,BOOT_RETRY_DELAYS.length-1)];
        await new Promise((resolve)=>{
          const wake=()=>{clearTimeout(timer);window.removeEventListener('online',wake);document.removeEventListener('visibilitychange',visible);resolve();};
          const visible=()=>{if(document.visibilityState==='visible')wake();};
          const timer=setTimeout(wake,base+Math.round(Math.random()*base*0.3));
          window.addEventListener('online',wake);
          document.addEventListener('visibilitychange',visible);
        });
      }
    }
  }

  // Boot
  document.addEventListener('DOMContentLoaded', async ()=>{
    // Manifests are registered synchronously above. Prune stale nested route
    // state before session, flags, or lazy app bundles can react to it.
    window.Portal?.navigation?.reconcile?.({ source:'portal-boot' });
    bootProgress();
    await syncPlatformSession().catch(()=>null).then(bootProgress);
    const languageReady = Promise.resolve(window.PlatformLanguage?.refresh?.()).catch(error => console.warn("Language initialization failed", error)).then(bootProgress);
    loadSidebarWidthPreference().catch(()=>null);
    window.FirstMateStatsig?.init?.({ source: 'platform' }).catch(()=>null);
    const appFlagsReady = loadAppFlags().catch(()=>null).then(bootProgress);
    const capabilitiesReady = loadCapabilities().catch(()=>null).then(bootProgress);
    const terminologyReady = Promise.resolve(window.Portal.terminology.load()).catch(()=>null).then(bootProgress);
    initializeSidebarModes();
    languageReady.then(localizeBootCover);
    const orgId=String(APP.userOrgId || '').trim();
    // The balance read also carries permissions, so the cover waits for it;
    // it runs beside the reads below and is applied after billing settings.
    const creditReads=orgId && window.PlatformAPI?.credits?.get ? readCredits(orgId) : null;
    // These reads share the resolved session, not one another's results.
    // Start commerce alongside flags/language instead of adding another RTT.
    await Promise.all([
      loadBootCommerce(orgId),
      appFlagsReady, capabilitiesReady, terminologyReady, languageReady
    ]);
    TabRegistry.routesReady = true;
    renderTabs();
    bootProgress();
    await refreshCredits({ reads:creditReads }).catch(()=>null);
    document.body.classList.remove('platform-booting');
    finishBootCover();
    setTimeout(()=>checkSession().catch(()=>null), 1000);
    // Paused while nobody sees this document (GP-441); seen again, it checks once.
    if(window.PlatformAttention)window.PlatformAttention.every(240000,()=>checkSession().catch(()=>null));else setInterval(()=>checkSession().catch(()=>null), 240000);
  });

  document.addEventListener('visibilitychange', ()=>{
    if (document.visibilityState === 'visible') {
      checkSession().catch(()=>null);
    }
  });

  window.addEventListener('focus', ()=>{
    if (Date.now() < focusSessionCheckSuppressedUntil) return;
    checkSession().catch(()=>null);
  });

  // Subview pins are personal; dragging an app pins it as the apps overlay does.
  window.FirstMateLeftColumnPins?.configure?.({
    dragEnabled: () => advancedAppMenuEnabled(),
    describeApp: (appId) => {
      const tab = [...TabRegistry.tabs.values()].find((item) => cleanText(item.appId).toLowerCase() === appId);
      const entry = appCatalogEntries().find((item) => item.appId === appId);
      if (!tab && !entry?.pinnable) return null;
      return {
        tabId: tab?.id || entry?.tabId,
        label: tab ? terminologyLabel(tab.terminologyKey, tab.title) : entry.label,
        icon: tab?.icon || entry?.icon,
        pinned: (tab?.placement || entry?.placement) === 'sidebar'
      };
    },
    pinApp: (appId) => updateAdvancedAppPin(appId, true),
    landingBefore: (payload) => {
      // An ordered left column takes a new app at the bottom (updateAdvancedAppPin).
      if (pinnedAppOrder().length) return null;
      const order = TabRegistry.tabs.get(payload.tabId)?.order ?? 1000;
      return [...(document.getElementById('sidebarMainLinks')?.children || [])].find((node) => (
        node.dataset?.tab && TabRegistry.tabs.get(node.dataset.tab)?.order > order
      )) || null;
    },
    closeOverlay: () => closeAdvancedAppMenu({ restoreFocus:false }),
    beforeOpen: () => closeAdvancedAppMenu({ restoreFocus:false })
  });
  window.addEventListener('fm:left-column-pins:updated', () => { insertSidebarSubviewLinks(); settleLaunchedPin(); });
  window.addEventListener('fm:perms:updated', () => renderTabs());
  window.addEventListener('fm:app-flags:updated', () => renderTabs());
  window.addEventListener('fm:guides:updated', () => {
    const id=TabRegistry.activeId;
    if (id && TabRegistry.handles.has(id)) announcePortalTab(TabRegistry.tabs.get(id),document.getElementById(`tab_${id}`));
  });
  window.addEventListener('fm:app-placements:updated', () => renderTabs());
  window.addEventListener('fm:capabilities:updated', () => {
    const expanded = window.Portal?.capabilities?.value?.('platform.expanded_access', false) === true;
    if (typeof APP.platformExpandedAssets === 'boolean' && expanded !== APP.platformExpandedAssets) {
      window.location.reload();
      return;
    }
    renderTabs();
  });
  window.addEventListener('fm:terminology:updated', () => renderTabs());
  window.addEventListener('fm:branch-module:updated', (event) => {
    if (cleanText(event?.detail?.moduleId) !== 'variable_mappings') return;
    if (event?.detail?.config) {
      window.PlatformTerminology?.setConfig?.(event.detail.config);
      return;
    }
    Promise.resolve(window.Portal.terminology.load({ refresh:true })).catch(()=>null);
  });
  window.addEventListener('fm:app-entitlements:updated', (event) => {
    if (event?.detail?.source === 'session') TabRegistry.preferDefaultHome = true;
    renderTabs();
  });
  // A setup's status arrived or changed, or the person launched an app (tab-guides.js): the pills follow it.
  let appSetupPillSignature = '';
  const syncAppPills = () => {
    const signature = [...TabRegistry.tabs.values()].map((tab) => `${tab.appId}:${portalAppPill(tab.appId)?.kind || ''}`).join('|');
    if (signature === appSetupPillSignature) return;
    appSetupPillSignature = signature;
    renderTabs();
  };
  window.addEventListener('fm:app-setup:updated', syncAppPills);
  window.addEventListener('fm:tab-guides:updated', syncAppPills);
})();
