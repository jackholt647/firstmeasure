/* libraries/apps/canvassing/app.js
 * The Canvassing app (portal.canvassing; docs/architecture/canvassing.md, "The browser").
 *
 * The apps manifest declares the tab (initialAppDefinitions) and this file registers its mount, so the tab exists
 * while the app is offered (its welcome shows in More apps) and nothing here runs at page start: the file waits in
 * lazy-files.json and loads, with map-layer.js, knock-sheet.js, territories.js, settings.js and the API client, on
 * the first open. Nothing is asked of the server until then.
 *
 * The map fills the tab and everything else floats over it (GP-640, the My Projects map's look: map-view.js).
 * Desktop: a glass tray on the left with tabs: Doors (today's numbers, the outcomes as coloured filter chips with
 * their counts, more filters, the doors in view grouped by outcome), Lists (door-knocking lists and their progress)
 * and, for managers, Team (each rep's knocks, talks and appointments today, this week or this month; a rep shows their
 * doors). Map controls float on the right; a door, territories and settings slide in as a glass panel on the right.
 * Phone (≤820px): the full-screen map with floating buttons, today's strip, and the same content in bottom sheets
 * (window manager mobileSheet). Tapping the map drops a pin where the door will be; it can be dragged to the right
 * house and becomes the door with the first knock.
 *
 * Doors are read for the area in view (GET /doors?bbox=, at any zoom; the server caps a read at 2000 and says when
 * it did) when the map settles, and patched by id and revision; the outcome chips filter in the page, so their counts
 * stay true. Realtime `canvassing.changed` re-reads the doors it names. Nothing polls. The camera opens where the
 * person left it, else on the doors in view of the whole branch, else on their location.
 *
 * Door-knocking lists (canvassing/lists.ts): the Lists button shows the person's lists (GET /door-lists?mine=1) with
 * their progress; picking one (or opening /portal/?tab=canvassing&door_list=<id>, or the `fm:canvassing:open-door-list`
 * event, or FirstMateCanvassing.openDoorList(id)) enters list mode: the map fits the list's doors and marks them
 * (to knock, knocked, skipped), a bar shows the progress and Next door walks the list in order, and a knock sends the
 * list's id and ticks the door off at once. Realtime `canvassing.changed` naming the list re-reads it and patches the
 * pins, the bar and the rows.
 *
 * Storms (canvassing/storms.js) are there only when the company has them (`weather.storms`): the Storm button, the hail and
 * the strip of storms on the map, the doors a storm hit in the list, and /portal/?tab=canvassing&storm=<YYYY-MM-DD>.
 */
(function(){
  const fmtText = (text, vars) => String(text).replace(/\{(\w+)\}/g, (match, name) => vars && vars[name] != null ? String(vars[name]) : match);
  const runtime = window.FirstMateEmbeddableApps;
  const NS = window.FirstMateCanvassing = window.FirstMateCanvassing || {};
  const STYLE_REV = '20261231-dock';
  const SCRIPT_SRC = document.currentScript?.src || '';
  const PHONE = '(max-width: 820px)';
  const AREA_DEBOUNCE_MS = 350;
  const FIX_MAX_AGE_MS = 120000;
  const NOT_KNOCKED = '_none';
  const NOT_KNOCKED_COLOR = '#94a3b8';
  const NO_KNOCK_COLOR = '#991b1b';
  const WORLD = [-85, -180, 85, 180];
  const CAMERA_KEY = 'fm_canvassing_camera_v1';
  const TRAY_KEY = 'fm_canvassing_tray_v1';
  const GROUPS_KEY = 'fm_canvassing_groups_v1';
  const HIDDEN_TERRITORIES_KEY = 'fm_canvassing_hidden_territories_v1';
  const AVATAR_COLORS = ['#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#4f46e5', '#059669'];

  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeColor = (value) => /^#[0-9a-f]{3,8}$/i.test(String(value || '')) ? String(value) : NOT_KNOCKED_COLOR;
  const safeIcon = (value) => /^fa-[a-z0-9-]{1,40}$/.test(String(value || '')) ? String(value) : 'fa-circle';
  const isPhone = () => !!window.matchMedia?.(PHONE)?.matches;
  const toast = (title, body, ok = true) => window.Portal?.ui?.showToast?.(title, body || '', ok);
  const ask = async (text) => !!(await window.confirm(text));
  /** Copy in the canvassing namespace with its English fallback; {name} values filled either way. */
  const L = (key, fallback, values) => (values ? globalThis.PlatformLanguage?.text?.('canvassing', key, fallback, values) : globalThis.PlatformLanguage?.text?.('canvassing', key, fallback)) ?? (values ? fmtText(fallback, values) : fallback);
  const readStore = (key, fallback) => { try { const raw = localStorage.getItem(key); return raw == null ? fallback : JSON.parse(raw); } catch { return fallback; } };
  const writeStore = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
  const reducedMotion = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };
  /** Brings host's children to html in place (docs/architecture/incremental-refresh.md); keyed by data-key. */
  function patch(host, html){
    if (!host) return;
    if (host.__html === html) return;
    host.__html = html;
    if (window.PlatformUI?.patchChildren) window.PlatformUI.patchChildren(host, html, { key: (node) => node.dataset?.key || null });
    else host.innerHTML = html;
  }
  /** A short stable hash of a string (FNV-1a), for marking when drawn content changed. */
  function hashText(text){
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
    return (hash >>> 0).toString(36);
  }
  function initials(name){
    const parts = String(name || '').trim().split(/[\s@.]+/).filter(Boolean);
    return ((parts[0]?.[0] || '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  }
  function avatarColor(key){
    let hash = 0;
    for (const char of String(key || '')) hash = (hash * 31 + char.charCodeAt(0)) | 0;
    return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
  }
  function ago(value){
    const at = Date.parse(value || '');
    if (!Number.isFinite(at)) return '';
    const minutes = Math.round((Date.now() - at) / 60000);
    if (minutes < 1) return L('ui_just_now', 'just now');
    if (minutes < 60) return L('ui_minutes_ago', '{count} min ago', { count: minutes });
    const hours = Math.round(minutes / 60);
    if (hours < 24) return L('ui_hours_ago', '{count} h ago', { count: hours });
    return new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  let instance = null;

  function orgId(){ return String(window.__APP?.userOrgId || window.Portal?.cfg?.orgId || '').trim(); }
  function branchId(){ return String(window.Portal?.branchModules?.currentBranchId?.() || window.__APP?.userBranchId || 'default').trim() || 'default'; }

  function ensureStyles(){
    const existing = document.getElementById('canvassing-app-styles');
    if (existing) return existing.sheet ? Promise.resolve() : new Promise((resolve) => { existing.addEventListener('load', resolve, { once: true }); existing.addEventListener('error', resolve, { once: true }); setTimeout(resolve, 8000); });
    const link = document.createElement('link');
    link.id = 'canvassing-app-styles';
    link.rel = 'stylesheet';
    const script = SCRIPT_SRC || [...document.scripts].map((s) => s.src).find((s) => /\/apps\/canvassing\/app\.js/.test(s)) || '';
    const href = script ? script.replace(/app\.js(\?.*)?$/, 'canvassing.css$1') : '/libraries/apps/canvassing/canvassing.css';
    link.href = `${href}${href.includes('?') ? '&' : '?'}s=${STYLE_REV}`;
    const ready = new Promise((resolve) => { link.addEventListener('load', resolve, { once: true }); link.addEventListener('error', resolve, { once: true }); setTimeout(resolve, 8000); });
    document.head.appendChild(link);
    return ready;
  }

  function mount(context = {}){
    const host = context.roots?.main || context.root;
    if (!host) return { destroy(){} };
    instance?.destroy();
    instance = createApp(host);
    return { destroy(){ instance?.destroy(); instance = null; } };
  }

  function createApp(host){
    const api = window.CanvassingAPI;
    const S = {
      org: orgId(), branch: branchId(), config: null, outcomes: [], you: {}, enabled: true,
      doors: new Map(), territories: [], people: new Map(), team: [],
      filters: { outcomes: new Set(), user: '', territory_id: '', due: false, since: '' },
      today: null, map: null, panel: null, current: null, areaTimer: 0, areaAbort: null, areaSeq: 0,
      truncated: false, loadingArea: false, watchId: null, fix: null, following: false, centredOnce: false,
      shown: true, unsubscribe: null, unroute: null, destroyed: false, mapType: 'roadmap', drawing: null,
      lists: [], listsLoaded: false, dl: null, dlOpening: '', dlSeq: 0, dlBusy: false, started: false, ready: null,
      tab: 'doors', trayOpen: readStore(TRAY_KEY, true) !== false, collapsed: new Set(readStore(GROUPS_KEY, [])),
      teamSince: 'today', teamRows: null, teamTeams: [], teamScope: 'all', teamLoading: false, teamSeq: 0, allLists: null, assigneeNames: null,
      hotId: '', cameraTimer: 0, draft: null, storms: null
    };
    S.hiddenTerritories = new Set((readStore(`${HIDDEN_TERRITORIES_KEY}:${S.org}:${S.branch}`, []) || []).map(String));
    let markReady = () => {};
    S.ready = new Promise((resolve) => { markReady = resolve; });
    const root = document.createElement('div');
    root.className = 'cv-app' + (S.trayOpen ? ' is-tray-open' : '');
    // The docked assistant floats over the map as a panel like the tray, beside it (GP-809, docs/architecture/
    // assistant-dock.md); it sets --fma-dock-inset-left/right here and canvassing.css moves everything over.
    root.dataset.fmaDockEdge = 'float';
    const icon = (name) => `<i class="fas ${name}" aria-hidden="true"></i>`;
    const ctl = (attr, fa, label, extra = '') => `<button type="button" class="cv-ctl" ${attr} aria-label="${esc(label)}" data-fm-tooltip="${esc(label)}" ${extra}>${icon(fa)}</button>`;
    const search = (attr) => `<label class="cv-search">${icon('fa-magnifying-glass')}<input ${attr} type="search" placeholder="${esc(L('m_b8cf20a8534aaa', 'Search an address'))}" autocomplete="off" enterkeyhint="search"></label>`;
    root.innerHTML = `
      <section class="cv-map">
        <div class="cv-map-host" data-cv-map></div>
      </section>
      <aside class="cv-tray" data-cv-tray data-fma-dock-match aria-label="${esc(L('ui_tray', 'Canvassing'))}">
        <div class="cv-tray-head">
          ${search('data-cv-search')}
          <button type="button" class="cv-tray-toggle" data-cv-tray-toggle aria-label="${esc(L('ui_hide_tray', 'Hide the list'))}">${icon('fa-chevron-left')}</button>
        </div>
        <nav class="cv-tabs" role="tablist" data-cv-tabs>
          <button type="button" role="tab" class="cv-tab" data-cv-tab="doors" aria-selected="true">${icon('fa-door-open')}<span>${esc(L('m_8ae2e9a6cede9b', 'Doors'))}</span></button>
          <button type="button" role="tab" class="cv-tab" data-cv-tab="lists" aria-selected="false">${icon('fa-route')}<span>${esc(L('ui_tab_lists', 'Lists'))}</span><b class="cv-tab-badge" data-cv-tab-lists-badge hidden></b></button>
          <button type="button" role="tab" class="cv-tab" data-cv-tab="team" aria-selected="false" hidden>${icon('fa-users')}<span>${esc(L('ui_tab_team', 'Team'))}</span></button>
          <span class="cv-tabs-ink" aria-hidden="true"></span>
        </nav>
        <div class="cv-panes">
          <section class="cv-pane" data-cv-pane="doors">
            <div class="cv-today" data-cv-today></div>
            <div class="cv-filter-block" data-cv-filters></div>
            <div class="cv-list-head" data-cv-count></div>
            <div class="cv-list" data-cv-list></div>
          </section>
          <section class="cv-pane" data-cv-pane="lists" hidden><div class="cv-pane-scroll" data-cv-lists-pane></div></section>
          <section class="cv-pane" data-cv-pane="team" hidden><div class="cv-pane-scroll" data-cv-team-pane></div></section>
        </div>
      </aside>
      <button type="button" class="cv-reopen" data-cv-tray-open aria-label="${esc(L('ui_show_tray', 'Show the list'))}">${icon('fa-list-ul')}<span>${esc(L('m_8ae2e9a6cede9b', 'Doors'))}</span><span class="cv-reopen-count" data-cv-reopen-count>0</span></button>
      <div class="cv-float cv-float-top cv-phone-only">
        ${search('data-cv-search-phone')}
        <button type="button" class="cv-fab" data-cv-filter-open aria-label="${esc(L('m_0d8247840db54d', 'Filters'))}">${icon('fa-sliders')}<span class="cv-fab-dot" data-cv-filter-dot hidden></span></button>
      </div>
      <div class="cv-controls" data-cv-controls>
        <div class="cv-ctl-group">
          ${ctl('data-cv-fit', 'fa-expand', L('ui_fit', 'Show all doors'), 'data-cv-desktop')}
          ${ctl('data-cv-maptype aria-pressed="false"', 'fa-satellite', L('m_4e79abf4cb5e17', 'Satellite'))}
          ${ctl('data-cv-storm-toggle aria-pressed="false" hidden', 'fa-cloud-showers-heavy', L('storm_button', 'Storms'))}
        </div>
        <div class="cv-ctl-group" data-cv-work-group>
          <button type="button" class="cv-ctl cv-phone-only" data-cv-lists hidden aria-label="${esc(L('dl_lists', 'Door-knocking lists'))}">${icon('fa-route')}<span class="cv-fab-badge" data-cv-lists-badge hidden></span></button>
          ${ctl('data-cv-team-open hidden', 'fa-users', L('ui_team', 'Team'), 'data-cv-phone-ctl')}
        </div>
        <div class="cv-ctl-group" data-cv-manage-group hidden>
          ${ctl('data-cv-territories hidden', 'fa-draw-polygon', L('m_60e5f7c5fefef2', 'Territories'))}
          ${ctl('data-cv-settings hidden', 'fa-gear', L('m_141bec1a8f993b', 'Canvassing settings'))}
        </div>
      </div>
      <button type="button" class="cv-fab cv-locate" data-cv-locate aria-label="${esc(L('m_eb2eb50a585898', 'Show where I am'))}">${icon('fa-location-crosshairs')}</button>
      <div class="cv-today cv-today-float cv-phone-only" data-cv-today-phone></div>
        <div class="cv-storm-bar" data-cv-storm-bar hidden></div>
        <div class="cv-dl-bar" data-cv-dl-bar hidden>
          <div class="cv-dl-bar-row">
            <i class="fas fa-route cv-dl-bar-icon" aria-hidden="true"></i>
            <div class="cv-dl-bar-text"><strong data-cv-dl-name></strong><span data-cv-dl-progress></span></div>
            <button type="button" class="cv-btn cv-btn-primary" data-cv-dl-next><i class="fas fa-person-walking" aria-hidden="true"></i><span>${esc((globalThis.PlatformLanguage?.text("canvassing","dl_next_door","Next door") ?? "Next door"))}</span></button>
            <button type="button" class="cv-icon-btn" data-cv-dl-leave aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","dl_leave","Leave the list") ?? "Leave the list"))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>
          </div>
          <div class="cv-progress" aria-hidden="true"><span data-cv-dl-fill></span></div>
        </div>
        <div class="cv-status" data-cv-status hidden></div>
        <div class="cv-draw-bar" data-cv-draw hidden>
          <div class="cv-draw-text" data-cv-draw-text></div>
          <div class="cv-draw-actions">
            <label class="cv-switch" title="${esc(L('ui_outline_overlap_tip', 'Off: the part of the outline other territories already cover is left out.'))}"><input type="checkbox" data-cv-draw-overlap><span class="cv-switch-track" aria-hidden="true"></span><span>${esc(L('ui_outline_overlap', 'Allow overlap'))}</span></label>
            <button type="button" class="cv-btn" data-cv-draw-undo disabled><i class="fas fa-rotate-left" aria-hidden="true"></i>${esc(L('ui_outline_undo', 'Undo'))}</button>
            <button type="button" class="cv-btn" data-cv-draw-cancel>${esc((globalThis.PlatformLanguage?.text("canvassing","m_cbef679b21abb4","Cancel") ?? "Cancel"))}</button>
            <button type="button" class="cv-btn cv-btn-primary" data-cv-draw-done disabled>${esc((globalThis.PlatformLanguage?.text("canvassing","m_8cb6b086a0e69c","Done") ?? "Done"))}</button>
          </div>
        </div>
      <aside class="cv-panel" data-cv-panel hidden>
        <header class="cv-panel-head"><span class="cv-panel-icon" data-cv-panel-icon aria-hidden="true"></span><h2 data-cv-panel-title></h2><button type="button" class="cv-icon-btn" data-cv-panel-close aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_3742924668fb10","Close") ?? "Close"))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></header>
        <div class="cv-panel-body" data-cv-panel-body></div>
      </aside>`;
    root.hidden = true;
    host.appendChild(root);
    const $ = (selector) => root.querySelector(selector);

    /* ---------- Start ---------- */
    async function start(){
      await ensureStyles();
      if (S.destroyed) return;
      root.hidden = false;
      if (!api || !NS.MapLayer) { status((globalThis.PlatformLanguage?.text("canvassing","m_e1085e5027080c","Canvassing could not load. Please try again.") ?? "Canvassing could not load. Please try again.")); return; }
      setStatus((globalThis.PlatformLanguage?.text("canvassing","m_d2da77452877dd","Loading…") ?? "Loading…"));
      let config;
      try {
        [config] = await Promise.all([api.config.get(S.org, { branchId: S.branch }), loadTeam()]);
      } catch (error) {
        status(error.status === 403 ? (globalThis.PlatformLanguage?.text("canvassing","m_3d1b8dcdc964b5","You do not have access to canvassing here.") ?? "You do not have access to canvassing here.") : (globalThis.PlatformLanguage?.text("canvassing","m_e1085e5027080c","Canvassing could not load. Please try again.") ?? "Canvassing could not load. Please try again."), error.message);
        return;
      }
      if (S.destroyed) return;
      applyConfig(config);
      S.map = NS.MapLayer.create($('[data-cv-map]'), {
        onIdle: () => { scheduleArea(); rememberCamera(); },
        onTapMap: (point) => openDraft(point),
        onTapDoor: (id) => openDoorById(id),
        onDraftMove: (point) => moveDraft(point),
        onHoverDoor: (id) => setHot(id, 'map')
      });
      const ok = await S.map.ready;
      if (S.destroyed) return;
      if (!ok) { status((globalThis.PlatformLanguage?.text("canvassing","m_6de59f6f988872","The map could not load. Check your connection and try again.") ?? "The map could not load. Check your connection and try again.")); return; }
      setStatus('');
      S.map.setOutcomes(S.outcomes);
      S.map.setHiddenTerritories(S.hiddenTerritories);
      S.map.map().addListener('dragstart', () => setFollowing(false));
      syncInsets();
      bindSearch($('[data-cv-search]'));
      bindSearch($('[data-cv-search-phone]'));
      // GP-666: on a phone the portal header's search field is Canvassing's address search ("Search an address")
      // while this tab is open, and the map's own floating field is hidden (canvassing.css,
      // html[data-fm-phone-search-takeover]). Google's Autocomplete cannot be taken off a field again, so it lives on
      // a field of Canvassing's own that stands in for the header's while the tab is open, styled by the header.
      S.releasePhoneSearch = window.Portal?.topbar?.takeOverPhoneSearch?.('canvassing', {
        placeholder: L('m_b8cf20a8534aaa', 'Search an address'),
        bind: (input) => {
          if (S.destroyed) return null;
          if (!S.headerSearch) {
            const field = document.createElement('input');
            field.type = 'search';
            field.autocomplete = 'off';
            field.enterKeyHint = 'search';
            field.placeholder = L('m_b8cf20a8534aaa', 'Search an address');
            field.setAttribute('aria-label', field.placeholder);
            field.dataset.cvSearchHeader = '';
            bindSearch(field);
            S.headerSearch = field;
          }
          input.style.display = 'none';
          input.after(S.headerSearch);
          return () => {
            S.headerSearch.value = '';
            S.headerSearch.remove();
            input.style.display = '';
          };
        }
      }) || null;
      renderFilters();
      renderToday();
      renderList();
      await loadTerritories();
      loadLists();
      const route = window.Portal?.navigation?.read?.() || Object.fromEntries(new URLSearchParams(location.search));
      if (!route.door_list && !route.door) await placeCamera();
      if (!S.enabled) status((globalThis.PlatformLanguage?.text("canvassing","m_9f7bcee071d524","Canvassing is off in this branch.") ?? "Canvassing is off in this branch."), S.you.can_configure ? (globalThis.PlatformLanguage?.text("canvassing","m_5f27eab5c78bdb","Turn it on in Canvassing settings.") ?? "Turn it on in Canvassing settings.") : '');
      startLocation();
      startStorms(!!route.storm);
      S.unsubscribe = window.PlatformRealtime?.subscribe?.(S.org, 'canvassing.changed', onRealtime, { onResync: () => scheduleArea(0) }) || null;
      S.unroute = window.Portal?.navigation?.registerHandler?.('canvassing-door', { priority: 450, apply: applyRoute }) || null;
      S.started = true;
      applyRoute(window.Portal?.navigation?.read?.() || Object.fromEntries(new URLSearchParams(location.search)));
    }

    function applyConfig(config){
      S.config = config || {};
      S.outcomes = (config?.outcomes || []).slice().sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
      S.you = config?.you || {};
      S.enabled = config?.settings?.enabled !== false;
      $('[data-cv-territories]').hidden = !S.you.can_manage;
      $('[data-cv-settings]').hidden = !S.you.can_configure;
      $('[data-cv-manage-group]').hidden = !(S.you.can_manage || S.you.can_configure);
      // Managers see the team: a tab in the tray, a button on a phone.
      $('[data-cv-tab="team"]').hidden = !S.you.can_manage;
      $('[data-cv-team-open]').hidden = !S.you.can_manage;
      root.classList.toggle('is-manager', !!S.you.can_manage);
      S.map?.setOutcomes(S.outcomes);
      syncTabInk();
    }

    /* ---------- Camera: where the person left it, else the branch's doors, else where they are ---------- */
    function cameraKey(){ return `${CAMERA_KEY}:${S.org}:${S.branch}:${window.__APP?.userId || ''}`; }
    function rememberCamera(){
      clearTimeout(S.cameraTimer);
      S.cameraTimer = setTimeout(() => {
        const map = S.map?.map();
        const center = map?.getCenter?.();
        if (!center || S.destroyed) return;
        writeStore(cameraKey(), { lat: +center.lat().toFixed(6), lng: +center.lng().toFixed(6), zoom: +(map.getZoom() || 0).toFixed(2) });
      }, 600);
    }
    async function placeCamera(){
      // On a phone the rep is out at the doors: the first location fix centres the map (startLocation); this is only
      // where it opens until then.
      const phone = isPhone();
      const saved = readStore(cameraKey(), null);
      const map = S.map?.map();
      if (saved && Number.isFinite(saved.lat) && Number.isFinite(saved.lng) && Number.isFinite(saved.zoom) && map) {
        if (!phone) S.centredOnce = true;
        if (map.moveCamera) map.moveCamera({ center: { lat: saved.lat, lng: saved.lng }, zoom: saved.zoom });
        else { map.setZoom?.(saved.zoom); map.setCenter?.({ lat: saved.lat, lng: saved.lng }); }
        return;
      }
      try {
        const result = await api.doors.list(S.org, WORLD, {}, { branchId: S.branch });
        if (S.destroyed) return;
        const doors = (Array.isArray(result?.doors) ? result.doors : []).filter((door) => !door.archived_at);
        if (doors.length) {
          if (!phone) S.centredOnce = true;
          mergeDoors(doors);
          S.map.fitPoints(doors, { maxZoom: 17 });
          return;
        }
      } catch {}
      // No doors yet: the first location fix centres the map (startLocation), and the list says how to start.
      if (S.fix && !S.centredOnce) { S.centredOnce = true; S.map.panTo(S.fix, 18); }
    }

    /* ---------- Storms (storms.js): nothing of them is on the page when the company has them off ---------- */
    function startStorms(fromLink){
      if (!NS.Storms?.available() || !S.enabled) return;
      const button = $('[data-cv-storm-toggle]');
      button.hidden = false;
      S.storms = NS.Storms.create({
        root, bar: $('[data-cv-storm-bar]'), button, orgId: S.org, map: () => S.map, readStore, writeStore, toast,
        doors: stormDoors, onChange: () => renderList(), onLayout: syncInsets, canManage: () => !!S.you.can_manage,
        allDoors: async () => (await api.doors.list(S.org, WORLD, {}, { branchId: S.branch }))?.doors || [],
        openTerritory: (territory) => openTerritoryEditor(territory),
        typedTerritory: () => { const { polygon, ...typed } = S.panel?.handle?.values?.() || {}; return typed; },
        route: (day) => { const nav = window.Portal?.navigation; if (nav && String(nav.read?.()?.storm || '') !== day) nav.replace?.({ storm: day || null }, { source: 'canvassing-storm', ownedKeys: ['storm'] }); }
      });
      if (!fromLink) S.storms.restore();
    }
    /** Every door the page knows: those in view and the open list's. */
    function* stormDoors(){
      yield* S.doors.values();
      if (S.dl) for (const id of S.dl.order) { const door = S.doors.has(id) ? null : listDoor(id); if (door) yield door; }
    }

    /* ---------- The tray ---------- */
    function setTrayOpen(open){
      S.trayOpen = !!open;
      writeStore(TRAY_KEY, S.trayOpen);
      root.classList.toggle('is-tray-open', S.trayOpen);
      const toggle = $('[data-cv-tray-toggle]');
      toggle.setAttribute('aria-expanded', String(S.trayOpen));
      syncInsets();
    }
    function setTab(tab){
      if (tab === 'team' && !S.you.can_manage) tab = 'doors';
      S.tab = tab;
      for (const button of root.querySelectorAll('[data-cv-tab]')) button.setAttribute('aria-selected', String(button.dataset.cvTab === tab));
      for (const pane of root.querySelectorAll('[data-cv-pane]')) {
        const show = pane.dataset.cvPane === tab;
        if (pane.hidden === show) { pane.hidden = !show; if (show && !reducedMotion()) { pane.classList.remove('is-entering'); void pane.offsetWidth; pane.classList.add('is-entering'); } }
      }
      syncTabInk();
      if (tab === 'team') loadTeamPane();
      if (tab === 'lists') { renderListsPane($('[data-cv-lists-pane]')); loadLists({ all: true }); }
    }
    /** The sliding highlight under the chosen tab. */
    function syncTabInk(){
      const ink = $('.cv-tabs-ink');
      const tab = root.querySelector(`[data-cv-tab="${S.tab}"]`);
      if (!ink || !tab || tab.hidden || !tab.offsetWidth) return;
      ink.style.width = `${tab.offsetWidth}px`;
      ink.style.transform = `translateX(${tab.offsetLeft}px)`;
    }
    /** Tells the map how much of it the tray, the panel and the bars cover, so the camera aims at what is visible. */
    function syncInsets(){
      if (!S.map?.setInsets) return;
      const insets = { top: 20, right: 70, bottom: 30, left: 20 };
      if (isPhone()) {
        insets.top = 70; insets.right = 64; insets.bottom = 96;
        const panel = $('[data-cv-panel]');
        if (S.panel && !S.panel.win && panel?.offsetHeight) insets.bottom = panel.offsetHeight + 24;
      }
      else {
        const tray = $('[data-cv-tray]');
        if (S.trayOpen && tray?.offsetWidth) insets.left = tray.offsetWidth + 34;
        const panel = $('[data-cv-panel]');
        if (S.panel && !S.panel.win && panel?.offsetWidth) insets.right = panel.offsetWidth + 34 + 56; // and the map buttons beside it
        const dock = (side) => parseFloat(root.style.getPropertyValue(`--fma-dock-inset-${side}`)) || 0; // the assistant's
        insets.left += dock('left'); insets.right += dock('right');
      }
      if (!$('[data-cv-dl-bar]').hidden) insets.bottom += 90;
      const storm = S.storms?.height() || 0;
      if (storm) insets.bottom += storm + (isPhone() ? -50 : 10);
      const lift = `${storm ? storm + (isPhone() ? 8 : 12) : 0}px`;
      if (root.style.getPropertyValue('--cv-storm-h') !== lift) root.style.setProperty('--cv-storm-h', lift);
      if (!$('[data-cv-draw]').hidden) insets.bottom += 110;
      S.map.setInsets(insets);
    }
    function onResize(){ syncTabInk(); syncInsets(); }
    window.addEventListener('resize', onResize);
    window.addEventListener('fm:assistant:dock-column', syncInsets);

    /* ---------- Hover: a row and its pin light up together ---------- */
    function setHot(id, from){
      id = String(id || '');
      if (S.hotId === id) return;
      const before = S.hotId;
      S.hotId = id;
      if (from !== 'map') S.map?.setHot?.(id);
      for (const target of [before, id]) {
        if (!target) continue;
        root.querySelector(`.cv-row[data-door="${CSS.escape(target)}"]`)?.classList.toggle('is-hot', target === id);
      }
    }

    /* GP-663: the reps this person sees (the roster, zeros included) plus the names of everyone who knocked, for doors. */
    function setTodayTeam(result){
      S.team = Array.isArray(result?.people) ? result.people : [];
      const names = result?.names && typeof result.names === 'object' ? result.names : {};
      S.people = new Map([...Object.entries(names).map(([id, name]) => [String(id), { user_id: id, name }]), ...S.team.map((person) => [String(person.user_id), person])]);
    }
    async function loadTeam(){
      try { setTodayTeam(await api.team.list(S.org, { branchId: S.branch })); } catch { S.team = []; }
    }

    async function loadTerritories(){
      try {
        const result = await api.territories.list(S.org, { branchId: S.branch });
        S.territories = Array.isArray(result?.territories) ? result.territories : [];
      } catch { S.territories = []; }
      S.map?.setTerritories(S.territories);
      renderFilters();
      if (S.panel?.key === 'territories') openTerritoryList();
    }

    function status(title, detail){
      const el = $('[data-cv-status]');
      el.hidden = !title;
      el.innerHTML = title ? `<strong>${esc(title)}</strong>${detail ? `<span>${esc(detail)}</span>` : ''}` : '';
      if (S.you?.can_configure && !S.enabled && title) {
        el.insertAdjacentHTML('beforeend', `<button type="button" class="cv-btn" data-cv-status-settings>${esc((globalThis.PlatformLanguage?.text("canvassing","m_141bec1a8f993b","Canvassing settings") ?? "Canvassing settings"))}</button>`);
      }
    }
    function setStatus(text){ status(text); }

    /* ---------- Doors in view ---------- */
    function scheduleArea(delay = AREA_DEBOUNCE_MS){
      clearTimeout(S.areaTimer);
      S.areaTimer = setTimeout(loadArea, delay);
    }

    async function loadArea(){
      if (!S.map || S.destroyed || !S.enabled) return;
      const box = S.map.bbox();
      if (!box) return;
      S.areaAbort?.abort();
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      S.areaAbort = controller;
      const seq = ++S.areaSeq;
      // Outcome chips filter in the page (their counts stay true); the rest is asked of the server.
      const filters = {};
      if (S.filters.user) filters.user = S.filters.user;
      if (S.filters.territory_id) filters.territory_id = S.filters.territory_id;
      if (S.filters.due) filters.due = 1;
      if (S.filters.since) filters.since = sinceDate(S.filters.since);
      S.loadingArea = true;
      renderCount();
      try {
        const result = await api.doors.list(S.org, box, filters, { branchId: S.branch, signal: controller?.signal });
        if (seq !== S.areaSeq || S.destroyed) return;
        const doors = Array.isArray(result?.doors) ? result.doors : [];
        const keep = new Set([...doors.map((door) => String(door.id)), ...listDoorIds()]);
        if (S.current?.door?.id) keep.add(String(S.current.door.id));
        for (const id of [...S.doors.keys()]) if (!keep.has(id)) S.doors.delete(id);
        mergeDoors(doors);
        S.truncated = result?.truncated === true;
        S.loadingArea = false;
        syncMapDoors();
        renderFilters();
        renderList();
      } catch (error) {
        if (error?.name === 'AbortError') return;
        if (seq === S.areaSeq) { S.loadingArea = false; renderCount(); toast((globalThis.PlatformLanguage?.text("canvassing","m_62999c6f0c0dd5","Doors could not load") ?? "Doors could not load"), error.message, false); }
      }
    }

    function sinceDate(value){
      const days = { today: 0, week: 7, month: 30 }[value];
      if (days == null) return '';
      const date = new Date();
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() - days);
      return date.toISOString();
    }

    /** Merge doors by id and revision into what the page knows; returns the doors that changed. */
    function mergeDoors(doors){
      const changed = [];
      for (const door of doors || []) {
        const id = String(door?.id || '');
        if (!id) continue;
        const known = S.doors.get(id);
        if (known && known.revision != null && door.revision != null && Number(door.revision) < Number(known.revision)) continue;
        if (known && known.revision != null && Number(door.revision) === Number(known.revision) && known.outcome_id === door.outcome_id && !!known.archived_at === !!door.archived_at) continue;
        if (door.archived_at) S.doors.delete(id); else S.doors.set(id, door);
        changed.push(door);
      }
      if (changed.length) syncMapDoors(changed);
      return changed;
    }

    /** The doors drawn: those loaded that the outcome chips let through, and the open list's, and the open door. */
    function shownDoors(){ return [...S.doors.values()].filter((door) => outcomeShown(door) || isPinned(door)); }
    function isPinned(door){
      const id = String(door?.id || '');
      return !!id && (S.dl?.entries.has(id) || String(S.current?.door?.id || '') === id);
    }
    function outcomeKey(door){ return String(door?.outcome_id || '') || NOT_KNOCKED; }
    function outcomeShown(door){ return !S.filters.outcomes.size || S.filters.outcomes.has(outcomeKey(door)); }
    /** Patches the pins: the changed doors that are shown, and every pin that should no longer be there leaves. */
    function syncMapDoors(changed){
      if (!S.map) return;
      const shown = shownDoors();
      const ids = new Set(shown.map((door) => String(door.id)));
      S.map.upsertDoors((changed || shown).filter((door) => ids.has(String(door.id))));
      S.map.retainDoors(ids);
      S.storms?.doorsChanged();
      const count = $('[data-cv-reopen-count]');
      const inList = String(S.storms?.picking() ? shown.filter(S.storms.isHit).length : ids.size);
      if (count && count.textContent !== inList) count.textContent = inList;
    }

    function matchesFilters(door){
      // The open list's doors stay on the map whatever the filters and the area.
      if (S.dl?.entries.has(String(door?.id || ''))) return true;
      const f = S.filters;
      if (f.user && String(door.last_knock_user_id || '') !== f.user) return false;
      if (f.territory_id && String(door.territory_id || '') !== f.territory_id) return false;
      if (f.due && !(door.revisit_after && new Date(door.revisit_after) <= new Date())) return false;
      if (f.since && !(door.outcome_at && door.outcome_at >= sinceDate(f.since))) return false;
      const box = S.map?.bbox();
      if (box && !(door.lat >= box[0] && door.lat <= box[2] && door.lng >= box[1] && door.lng <= box[3])) return false;
      return true;
    }

    /* ---------- Realtime ---------- */
    async function onRealtime(event){
      const payload = event?.payload || {};
      if (payload.branch_id && String(payload.branch_id) !== S.branch) return;
      const listIds = [...new Set((payload.list_ids || []).map(String))];
      if (listIds.length) {
        if (S.dl && listIds.includes(S.dl.id)) refreshDoorList();
        if (S.panel?.key === 'lists' || S.lists.some((list) => listIds.includes(String(list.id)))) loadLists();
      }
      const doorIds = [...new Set((payload.door_ids || []).map(String))];
      if (Array.isArray(payload.territory_ids) && payload.territory_ids.length) loadTerritories();
      if (!doorIds.length) return;
      if (doorIds.length > 200) { scheduleArea(0); return; }
      // One read for the doors that changed (GET /doors?ids=); the open door's sheet also wants its knocks.
      const openId = String(S.current?.door?.id || '');
      const [listed] = await Promise.all([
        api.doors.list(S.org, null, { ids: doorIds.join(',') }, { branchId: S.branch }).catch(() => null),
        openId && doorIds.includes(openId) ? refreshDoor(openId) : null
      ]);
      if (S.destroyed || !listed) return;
      const found = new Map((listed.doors || []).map((door) => [String(door.id), door]));
      const fresh = [];
      for (const id of doorIds) {
        const door = found.get(id);
        if (!door || door.archived_at || !matchesFilters(door)) { if (S.doors.delete(id)) syncMapDoors([]); continue; }
        fresh.push(door);
      }
      mergeDoors(fresh);
      renderList();
    }

    /* ---------- The doors in view: grouped by outcome, in the tray ---------- */
    const LIST_LIMIT = 300;
    function doorTitle(door){ return door.address ? String(door.address).split(',')[0] : `${Number(door.lat).toFixed(5)}, ${Number(door.lng).toFixed(5)}`; }
    function doorPlace(door){ return door.address ? String(door.address).split(',').slice(1).join(',').replace(/,?\s*(USA|United States)\s*$/i, '').trim() : ''; }
    function outcomeOf(id){ return S.outcomes.find((outcome) => String(outcome.id) === String(id || '')) || null; }
    function doorColor(door){ if (door.do_not_knock) return NO_KNOCK_COLOR; const outcome = outcomeOf(door.outcome_id); return outcome ? safeColor(outcome.color) : NOT_KNOCKED_COLOR; }
    /** The groups, in the outcomes' order, then Not knocked: { key, label, color, icon }. */
    function outcomeGroups(){
      return [
        ...S.outcomes.map((outcome) => ({ key: String(outcome.id), label: outcome.label || String(outcome.id), color: safeColor(outcome.color), icon: safeIcon(outcome.icon) })),
        { key: NOT_KNOCKED, label: L('m_88323afe58d91e', 'Not knocked'), color: NOT_KNOCKED_COLOR, icon: 'fa-house' }
      ];
    }

    /** Patches the side list's rows by door id (the list-mode rows; ul > li). */
    function patchRows(list, items){
      const rows = new Map([...list.children].filter((li) => li.dataset.doorId).map((li) => [li.dataset.doorId, li]));
      let before = list.firstElementChild;
      for (const item of items) {
        let li = rows.get(item.id);
        rows.delete(item.id);
        if (!li) { li = document.createElement('li'); li.dataset.doorId = item.id; }
        if (li.dataset.sig !== item.sig) { li.dataset.sig = item.sig; li.className = item.className; li.innerHTML = item.html; }
        if (li !== before) list.insertBefore(li, before);
        before = li.nextElementSibling;
      }
      for (const li of rows.values()) li.remove();
    }

    /** The doors the list shows: those on the map, or of those the ones the picked storm hit. */
    function listedDoors(){ const doors = shownDoors(); return S.storms?.picking() ? doors.filter(S.storms.isHit) : doors; }
    function renderCount(){
      const count = $('[data-cv-count]');
      if (!count || S.dl) return;
      const shown = listedDoors().length;
      const total = S.doors.size;
      let text = S.truncated ? L('ui_count_truncated', 'The first {count} doors here. Zoom in for the rest.', { count: total })
        : total === shown ? L('m_0ce66a3ffd6f60', '{count} doors in view', { count: shown })
        : L('ui_count_filtered', '{shown} of {count} doors in view', { shown, count: total });
      const html = `<span>${esc(text)}</span>${S.loadingArea ? `<i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i>` : ''}`;
      if (count.__html !== html) { count.__html = html; count.innerHTML = html; }
    }

    function rowHtml(door, sayOutcome = false){
      const id = String(door.id);
      const outcome = outcomeOf(door.outcome_id);
      const selected = String(S.current?.door?.id || '') === id;
      const who = S.people.get(String(door.last_knock_user_id || ''))?.name || '';
      const meta = [sayOutcome && outcome ? outcome.label : '', door.outcome_at ? ago(door.outcome_at) : '', who, door.knock_count > 1 ? L('m_6bf0a86ddff07c', '{count} knocks', { count: door.knock_count }) : ''].filter(Boolean).join(' · ');
      const flags = `${door.project_id ? `<span class="cv-flag is-lead">${icon('fa-star')}${esc(L('m_a63709a1d4eb08', 'Lead'))}</span>` : ''}${door.do_not_knock ? `<span class="cv-flag is-dnk">${icon('fa-ban')}</span>` : ''}${door.revisit_after && new Date(door.revisit_after) <= new Date() ? `<span class="cv-flag is-due">${icon('fa-clock-rotate-left')}</span>` : ''}`;
      return `<button type="button" class="cv-row${selected ? ' is-selected' : ''}${S.hotId === id ? ' is-hot' : ''}" data-key="d:${esc(id)}" data-door="${esc(id)}" data-cv-open-door="${esc(id)}" style="--pin-color:${doorColor(door)}">`
        + `<span class="cv-row-pin">${icon(door.do_not_knock ? 'fa-ban' : outcome ? safeIcon(outcome.icon) : 'fa-house')}</span>`
        + `<span class="cv-row-main"><span class="cv-row-title">${esc(doorTitle(door))}</span><span class="cv-row-meta">${esc(meta || doorPlace(door) || (outcome ? '' : L('m_88323afe58d91e', 'Not knocked')))}</span></span>`
        + `<span class="cv-row-side">${flags}${S.storms?.tagHtml(door) || ''}</span></button>`;
    }

    function renderList(){
      if (S.dl) { renderDoorListRows(); return; }
      renderFilters(); // the chip counts follow the doors
      renderCount();
      if (isPhone()) return;
      const list = $('[data-cv-list]');
      if (list.tagName !== 'DIV') return;
      const storm = !!S.storms?.picking();
      const doors = listedDoors().sort((a, b) => String(b.outcome_at || '').localeCompare(String(a.outcome_at || '')) || doorTitle(a).localeCompare(doorTitle(b)));
      if (!doors.length) {
        const filtered = S.doors.size > 0;
        const html = storm && S.doors.size ? `<div class="cv-empty" data-key="empty-s"><span class="cv-empty-icon">${icon('fa-cloud-showers-heavy')}</span><strong>${esc(L('storm_none_hit', 'No doors hit here'))}</strong></div>`
          : S.loadingArea && !S.doors.size ? `<div class="cv-empty is-loading" data-key="loading">${icon('fa-circle-notch fa-spin')}</div>`
          : `<div class="cv-empty" data-key="empty-${filtered ? 'f' : 'n'}"><span class="cv-empty-icon">${icon(filtered ? 'fa-filter' : 'fa-map-pin')}</span><strong>${esc(filtered ? L('ui_empty_filtered', 'No doors match these filters') : L('ui_empty_title', 'No doors here yet'))}</strong><span>${esc(filtered ? L('ui_empty_filtered_detail', 'Tap a chip again to show its doors.') : L('ui_empty_detail', 'Click a house on the map to drop a pin, drag it into place, then record what happened at the door.'))}</span></div>`;
        patch(list, html);
        return;
      }
      if (storm) {
        patch(list, S.storms.groups(doors.slice()).map((group) => groupHtml(group, group.doors.slice(0, LIST_LIMIT), group.doors.length)).join(''));
        return;
      }
      const byGroup = new Map();
      for (const door of doors.slice(0, LIST_LIMIT)) {
        const key = door.outcome_id && outcomeOf(door.outcome_id) ? String(door.outcome_id) : NOT_KNOCKED;
        if (!byGroup.has(key)) byGroup.set(key, []);
        byGroup.get(key).push(door);
      }
      let html = '';
      for (const group of outcomeGroups()) html += groupHtml(group, byGroup.get(group.key) || []);
      patch(list, html);
    }
    /** One foldable group of rows: an outcome's doors, or (`note`) the doors hit by one size of hail. */
    function groupHtml(group, rows, total = rows.length){
      if (!rows.length) return '';
      const open = !S.collapsed.has(group.key);
      return `<div class="cv-group" data-key="g:${esc(group.key)}" style="--pin-color:${group.color}">`
        + `<button type="button" class="cv-group-head" data-cv-group="${esc(group.key)}" aria-expanded="${open}"><span class="cv-group-dot"></span><span class="cv-group-title">${esc(group.label)}${group.note ? ` <small>${esc(group.note)}</small>` : ''}</span><span class="cv-group-count">${total}</span>${icon('fa-chevron-down cv-group-caret')}</button>`
        + (open ? rows.map((door) => rowHtml(door, !!group.note)).join('') : '')
        + `</div>`;
    }

    function toggleGroup(key){
      if (S.collapsed.has(key)) S.collapsed.delete(key); else S.collapsed.add(key);
      writeStore(GROUPS_KEY, [...S.collapsed]);
      renderList();
    }

    /* ---------- Filters: the outcomes as chips (a legend you can click), then rep, territory, when ---------- */
    function chipCounts(){
      const counts = new Map();
      for (const door of S.doors.values()) {
        const key = door.outcome_id && outcomeOf(door.outcome_id) ? String(door.outcome_id) : NOT_KNOCKED;
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      return counts;
    }
    function filterHtml(){
      const f = S.filters;
      const counts = chipCounts();
      const picking = f.outcomes.size > 0;
      const chips = outcomeGroups().map((group) => {
        const on = f.outcomes.has(group.key);
        const n = counts.get(group.key) || 0;
        return `<button type="button" class="cv-chip-filter${on ? ' is-on' : ''}${picking && !on ? ' is-muted' : ''}${n ? '' : ' is-zero'}" data-key="c:${esc(group.key)}" data-cv-chip="${esc(group.key)}" aria-pressed="${on}" style="--chip:${group.color}"><span class="cv-chip-dot">${icon(group.icon)}</span><span class="cv-chip-label">${esc(group.label)}</span><span class="cv-chip-n">${n}</span></button>`;
      }).join('');
      const option = (value, label, selected) => `<option value="${esc(value)}" ${selected ? 'selected' : ''}>${esc(label)}</option>`;
      // GP-664: each pill is the shared select list (libraries/select-list, a bottom sheet on a phone), never the OS
      // dropdown; the native select inside stays as the value and its change event. The pill is opaque to patch():
      // its data-cv-pill (the options and choice) changing swaps it whole and enhancePills attaches the new one.
      const pill = (key, fa, active, options) => `<span class="cv-pill${active ? ' is-on' : ''}" data-key="p:${key}" data-patch-opaque data-cv-pill="${esc(key)}" data-cv-pill-icon="${esc(fa)}" data-cv-pill-sig="${esc(hashText(options))}">${icon(fa)}<select data-cv-filter="${key}">${options}</select>${icon('fa-chevron-down cv-pill-caret')}</span>`;
      const territories = S.territories.filter((t) => t.status !== 'archived' && t.kind !== 'no_knock');
      return `<div class="cv-filter-title"><span>${esc(L('ui_filter_title', 'Outcomes'))}</span>${picking ? `<button type="button" class="cv-link" data-cv-chips-clear>${esc(L('ui_show_all', 'Show all'))}</button>` : ''}</div>
        <div class="cv-chips">${chips}</div>
        <div class="cv-pills">
          ${pill('user', 'fa-user', !!f.user, option('', L('m_ba4c0181dbbab5', 'Everyone'), !f.user) + S.team.map((p) => option(p.user_id, p.name || p.user_id, f.user === String(p.user_id))).join(''))}
          ${territories.length ? pill('territory_id', 'fa-draw-polygon', !!f.territory_id, option('', L('m_d082ebb4dce65d', 'Any territory'), !f.territory_id) + territories.map((t) => option(t.id, t.name || L('m_1a45d4feab18fa', 'Untitled territory'), f.territory_id === String(t.id))).join('')) : ''}
          ${pill('since', 'fa-calendar-day', !!f.since, option('', L('ui_any_time', 'Any time'), !f.since) + option('today', L('m_23929ba4ba84dd', 'Today'), f.since === 'today') + option('week', L('m_c1e4d1e5a02b34', 'Last 7 days'), f.since === 'week') + option('month', L('m_f7935277bb452f', 'Last 30 days'), f.since === 'month'))}
          <button type="button" class="cv-pill cv-pill-toggle${f.due ? ' is-on' : ''}" data-cv-due aria-pressed="${!!f.due}">${icon('fa-clock-rotate-left')}<span>${esc(L('m_641846ca137554', 'Revisit due'))}</span></button>
        </div>`;
    }
    /** GP-664: the filter pills' selects become the shared select list (the pill is its button); a pill already done is skipped. */
    function enhancePills(host){
      const List = window.FirstMateSelectList;
      if (!host || !List?.attach) return;
      for (const pillNode of host.querySelectorAll('.cv-pill[data-cv-pill]')) {
        const select = pillNode.querySelector('select[data-cv-filter]');
        if (!select || pillNode.__cvList) continue;
        const fa = pillNode.dataset.cvPillIcon || '';
        // Attributes stay as drawn (patch() compares them on an opaque node); the icon moves into the list's button.
        pillNode.querySelectorAll(':scope > i').forEach((node) => node.remove());
        pillNode.__cvList = List.attach(select, {
          trigger: (item) => `${icon(fa)}<span class="fm-select-list-value">${esc(item.label)}</span>`,
          label: select.options[0]?.textContent || '',
          compact: true, floating: true, sheet: true
        });
      }
    }
    function renderFilters(){
      const inline = $('[data-cv-filters]');
      patch(inline, filterHtml());
      enhancePills(inline);
      const sheet = S.panel?.key === 'filters' ? S.panel.body.querySelector('[data-cv-filters-sheet]') : null;
      if (sheet) { patch(sheet, filterHtml()); enhancePills(sheet); }
      const active = S.filters.outcomes.size || S.filters.user || S.filters.territory_id || S.filters.due || S.filters.since;
      $('[data-cv-filter-dot]').hidden = !active;
    }
    function onFilterChange(event){
      const input = event.target.closest('[data-cv-filter]');
      if (!input) return;
      S.filters[input.dataset.cvFilter] = input.value;
      renderFilters();
      scheduleArea(0);
    }
    /** Chips, Show all and Revisit due; true when the click was one of them. */
    function onFilterClick(event){
      const chip = event.target.closest('[data-cv-chip]');
      if (chip) {
        const key = chip.dataset.cvChip;
        if (S.filters.outcomes.has(key)) S.filters.outcomes.delete(key); else S.filters.outcomes.add(key);
        applyOutcomeFilter();
        return true;
      }
      if (event.target.closest('[data-cv-chips-clear]')) { S.filters.outcomes.clear(); applyOutcomeFilter(); return true; }
      if (event.target.closest('[data-cv-due]')) { S.filters.due = !S.filters.due; renderFilters(); scheduleArea(0); return true; }
      return false;
    }
    function applyOutcomeFilter(){
      syncMapDoors();
      renderFilters();
      renderList();
    }
    function setRepFilter(userId){
      S.filters.user = String(userId || '');
      renderFilters();
      scheduleArea(0);
    }

    /* ---------- Today ---------- */
    function renderToday(){
      const me = S.people.get(String(S.you.user_id || ''));
      if (!S.today) {
        S.today = {
          doors: Number(me?.knocks ?? me?.knocks_today ?? 0) || 0,
          conversations: Number(me?.conversations ?? me?.conversations_today ?? 0) || 0,
          appointments: Number(me?.appointments ?? me?.appointments_today ?? 0) || 0
        };
      }
      const html = [
        ['doors', L('ui_today_doors', 'Knocks'), 'fa-door-closed'],
        ['conversations', L('m_3b98e0aa5ece6e', 'Talks'), 'fa-comments'],
        ['appointments', L('m_b8bf208aedd013', 'Appts'), 'fa-calendar-check']
      ].map(([key, label, fa]) => `<div class="cv-stat cv-stat-${key}" data-cv-stat="${key}"><span class="cv-stat-icon">${icon(fa)}</span><span class="cv-stat-text"><strong>${Number(S.today[key] || 0)}</strong><span>${esc(label)}</span></span></div>`).join('');
      const label = `<div class="cv-today-label">${esc(L('ui_today_you', 'You today'))}</div>`;
      for (const el of [$('[data-cv-today]'), $('[data-cv-today-phone]')]) {
        if (el.dataset.html === html) continue;
        const bumped = el.dataset.html ? [...el.querySelectorAll('[data-cv-stat]')].map((stat) => stat.querySelector('strong')?.textContent) : null;
        el.dataset.html = html;
        el.innerHTML = label + html;
        // The number that went up pops.
        if (bumped && !reducedMotion()) el.querySelectorAll('[data-cv-stat]').forEach((stat, index) => { if (stat.querySelector('strong').textContent !== bumped[index]) stat.classList.add('is-bumped'); });
      }
    }

    /* ---------- Location ---------- */
    function startLocation(){
      if (S.watchId != null || !navigator.geolocation?.watchPosition || !S.shown || document.visibilityState === 'hidden') return;
      S.watchId = navigator.geolocation.watchPosition((position) => {
        S.fix = { lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy, at: Date.now() };
        S.map?.setLocation(S.fix);
        if (!S.centredOnce && !S.current && !S.drawing) { S.centredOnce = true; S.map?.panTo(S.fix, 18); }
        else if (S.following) S.map?.panTo(S.fix);
      }, () => {}, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
    }
    function stopLocation(){
      if (S.watchId != null) navigator.geolocation?.clearWatch?.(S.watchId);
      S.watchId = null;
    }
    function setFollowing(on){
      S.following = !!on;
      $('[data-cv-locate]').classList.toggle('is-on', S.following);
    }
    function onVisibility(){ if (document.visibilityState === 'hidden') stopLocation(); else startLocation(); }
    document.addEventListener('visibilitychange', onVisibility);

    function deviceFix(){
      const fix = S.fix;
      if (!fix || Date.now() - fix.at > FIX_MAX_AGE_MS) return null;
      return { lat: fix.lat, lng: fix.lng, accuracy_m: Math.round(Number(fix.accuracy) || 0) };
    }

    /* ---------- Search ---------- */
    function bindSearch(input){
      if (!input) return;
      const go = (location) => { setFollowing(false); S.map.panTo({ lat: location.lat(), lng: location.lng() }, 19); input.blur(); };
      const places = window.google?.maps?.places;
      if (places?.Autocomplete) {
        try {
          const auto = new places.Autocomplete(input, { fields: ['geometry', 'formatted_address', 'place_id'], types: ['address'] });
          auto.addListener('place_changed', () => {
            const location = auto.getPlace()?.geometry?.location;
            if (location) go(location);
          });
        } catch {}
      }
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || !input.value.trim()) return;
        event.preventDefault();
        geocoder()?.geocode({ address: input.value.trim() }, (results, code) => {
          const location = code === 'OK' ? results?.[0]?.geometry?.location : null;
          if (location) go(location);
          else toast((globalThis.PlatformLanguage?.text("canvassing","m_1985f4d07c9a94","Address not found") ?? "Address not found"), input.value.trim(), false);
        });
      });
    }
    let geocoderInstance = null;
    function geocoder(){
      if (!geocoderInstance && window.google?.maps?.Geocoder) geocoderInstance = new window.google.maps.Geocoder();
      return geocoderInstance;
    }

    /* ---------- The panel: desktop side panel, phone bottom sheet ---------- */
    let panelTimer = 0;
    let closing = null; // the panel sliding out: its content is destroyed when it is gone, or at once if another opens
    function finishClosing(){
      clearTimeout(panelTimer);
      const panel = closing;
      closing = null;
      if (!panel) return;
      panel.handle?.destroy?.();
      if (S.panel) return;
      panel.element.hidden = true;
      panel.body.innerHTML = '';
    }
    function openPanel({ key, title, icon: fa, render, onClose, inline = false }){
      const swapping = !!S.panel && !S.panel.win;
      closePanel({ quiet: true });
      // inline: the app's own panel even on a phone (a short sheet with no backdrop, so the map above stays usable).
      const phone = !inline && isPhone() && !!window.FirstMateWindows?.attach;
      let element, body, win = null;
      if (phone) {
        element = document.createElement('aside');
        element.className = 'cv-sheet-window';
        element.hidden = true;
        element.innerHTML = `<header class="cv-sheet-window-head"><h2></h2></header><div class="cv-sheet-window-body"></div>`;
        document.body.appendChild(element);
        element.querySelector('h2').textContent = title;
        body = element.querySelector('.cv-sheet-window-body');
        win = window.FirstMateWindows.attach({
          element, header: element.querySelector('header'), title: element.querySelector('h2'), body,
          host: document.body, name: `canvassing-${key.split(':')[0]}`, label: title, mode: 'fullscreen',
          mobileSheet: true, titleMenu: false, allowFullscreen: false,
          onClose: () => closePanel()
        });
        win.setVisible(true);
      } else {
        // Desktop: a glass panel that slides in from the right; switching panels swaps its content in place.
        finishClosing();
        element = $('[data-cv-panel]');
        $('[data-cv-panel-title]').textContent = title;
        $('[data-cv-panel-icon]').innerHTML = fa ? icon(fa) : '';
        body = $('[data-cv-panel-body]');
        body.scrollTop = 0;
        const wasOpen = !element.hidden && element.classList.contains('is-open');
        element.classList.toggle('is-inline', inline && isPhone());
        element.hidden = false;
        root.classList.add('has-panel');
        if (!wasOpen) { void element.offsetWidth; element.classList.add('is-open'); }
        else if ((swapping || wasOpen) && !reducedMotion()) { body.classList.remove('is-swapping'); void body.offsetWidth; body.classList.add('is-swapping'); }
      }
      // A door's title is its address (GP-657): the street, with the town under it; set again when the address is found.
      const titleEl = phone ? element.querySelector('h2') : $('[data-cv-panel-title]');
      titleEl.classList.remove('cv-door-title');
      const setTitle = (main, sub = '') => {
        if (S.panel !== panel) return;
        titleEl.classList.add('cv-door-title');
        const html = `<span class="cv-title-main">${esc(main)}</span>${sub ? `<span class="cv-title-sub">${esc(sub)}</span>` : ''}`;
        if (titleEl.innerHTML !== html) titleEl.innerHTML = html;
      };
      const panel = { key, element, body, win, onClose, handle: null, setTitle };
      S.panel = panel;
      panel.handle = render(body) || null;
      syncInsets();
      return panel;
    }

    function closePanel(options = {}){
      const panel = S.panel;
      if (!panel) return;
      S.panel = null;
      if (panel.win) { panel.handle?.destroy?.(); panel.win.setVisible?.(false); panel.win.destroy?.(); panel.element.remove(); }
      else if (options.quiet) {
        panel.handle?.destroy?.();
        panel.body.innerHTML = '';
        // Quiet: another panel usually opens in this one's place at once. When none does, or it is a phone's sheet
        // window (a door tapped while a dropped pin's inline sheet was open), put the app's panel away now; left
        // open it stayed docked at the bottom, empty, under the old address, once the window closed (GP-660).
        queueMicrotask(() => {
          if ((S.panel && !S.panel.win) || closing) return;
          panel.element.classList.remove('is-open', 'is-inline');
          panel.element.hidden = true;
          root.classList.remove('has-panel');
          syncInsets();
        });
      }
      else {
        // Slides out with its content, then empties.
        finishClosing();
        panel.element.classList.remove('is-open');
        root.classList.remove('has-panel');
        closing = panel;
        panelTimer = setTimeout(finishClosing, reducedMotion() ? 0 : 300);
      }
      panel.onClose?.(options);
      syncInsets();
    }

    /* ---------- A door ---------- */
    function territoryAt(point){
      if (!point) return null;
      const inside = S.territories.filter((t) => t.status !== 'archived' && Array.isArray(t.polygon) && t.polygon.length > 2 && NS.MapLayer.pointInPolygon(point, t.polygon));
      return inside.find((t) => t.kind === 'no_knock') || inside[0] || null;
    }

    function sheetContext(){
      const current = S.current;
      return {
        door: current.door, knocks: current.knocks, knocksLoaded: current.knocksLoaded, outcomes: S.outcomes, you: S.you,
        people: S.people, territory: territoryAt(current.door),
        onKnock, onSaveDetails, onPromote, onArchive: archiveDoor, onOpenProject: openProject,
        appointment: current.appointment || null, onOpenAppointment: openAppointment,
        listEntry: listEntryFor(current.door?.id), listBusy: S.dlBusy, onListEntry: setListEntryState,
        onNextDoor: goNextDoor, hasNextDoor: !!(S.dl && nextPendingId()),
        storms: S.storms ? { orgId: S.org, onPick: (day) => S.storms.open(day) } : null,
        sameAddress: sameAddressDoor(current.door), onOpenDoor: (id) => openDoorById(id)
      };
    }

    /** A dropped pin whose looked-up address already has a door further than a house away: that door, to offer opening. */
    function sameAddressDoor(draft){
      const address = String(draft?.address || '').trim().toLowerCase();
      if (!draft?.draft || !address) return null;
      let best = null;
      for (const door of S.doors.values()) {
        if (!door.id || String(door.address || '').trim().toLowerCase() !== address) continue;
        const distance = NS.MapLayer.metresBetween({ lat: Number(door.lat), lng: Number(door.lng) }, { lat: Number(draft.lat), lng: Number(draft.lng) });
        if (distance > 12 && (!best || distance < best.distance)) best = { id: door.id, distance: Math.round(distance) };
      }
      return best;
    }

    /**
     * The open door in the route. Only the first door opened is a history step (so Back or the panel's close leaves
     * Canvassing as it was); opening another door replaces it and dropping a new pin takes its step back, so closing
     * never walks back through every door opened before (GP-640).
     */
    function routeDoor(id){
      const nav = window.Portal?.navigation;
      if (!nav) return;
      const current = String(nav.read?.()?.door || '');
      const next = String(id || '');
      if (current === next) return;
      const options = { source: next ? 'canvassing-door-open' : 'canvassing-door-new', ownedKeys: ['door'] };
      if (next && !current) nav.push?.({ tab: 'canvassing', door: next }, options);
      else if (next) nav.replace?.({ tab: 'canvassing', door: next }, options);
      // A new pin: the open door's step is taken back, so pin after pin leaves one step in history, not one each.
      else if (nav.backOrClose) nav.backOrClose(['door'], { door: null }, options);
      else nav.replace?.({ door: null }, options);
    }

    function openDoorPanel(door, options = {}){
      // Close what is open first: its onClose clears S.current.
      closePanel({ quiet: true });
      S.current = { door, knocks: [], knocksLoaded: !door.id };
      S.map.select(door.id || '');
      if (door.id && S.draft) { S.draft = null; S.map.setDraft?.(null); }
      openPanel({
        key: `door:${door.id || 'new'}`,
        title: door.id ? (globalThis.PlatformLanguage?.text("canvassing","m_46d0d436a9d811","Door") ?? "Door") : (globalThis.PlatformLanguage?.text("canvassing","m_66d8a4b428767b","New door") ?? "New door"),
        icon: door.id ? 'fa-door-closed' : 'fa-map-pin',
        // On a phone a new door's sheet is short and leaves the map above it, so the dropped pin can be dragged.
        inline: !door.id && isPhone(),
        render: (body) => { S.current.sheet = NS.KnockSheet.render(body, { ...sheetContext(), onTitle: (main, sub) => S.panel?.setTitle?.(main, sub) }); return S.current.sheet; },
        onClose: (closeOptions) => {
          const wasId = S.current?.door?.id;
          S.current = null;
          S.map?.select('');
          // A pin dropped for a door never knocked goes away with its panel.
          if (S.draft && !closeOptions.keepDraft) { S.draft = null; S.map?.setDraft?.(null); }
          renderList();
          if (wasId && !closeOptions.quiet && !closeOptions.fromRoute && !window.Portal?.navigation?.applying) {
            window.Portal?.navigation?.backOrClose?.(['door'], { door: null }, { source: 'canvassing-door-close' });
          }
        }
      });
      if (door.id) keepInView(door, () => S.current?.door === door, `.cv-pin[data-door-id="${CSS.escape(door.id)}"]`);
      if (!options.fromRoute) routeDoor(door.id || '');
      renderList();
    }

    /** Open a door's sheet at once (from what the map has, or a placeholder) and fill it from GET /doors/:id. */
    function openDoorById(id, options = {}){
      if (S.drawing) return;
      const key = String(id);
      const known = S.doors.get(key);
      openDoorPanel(known || { id: key, address: '', locating: true }, options);
      return refreshDoor(key, { pan: !known });
    }

    /** Re-read a door; patch its marker and, if it is the open one, its sheet. */
    async function refreshDoor(id, options = {}){
      try {
        const result = await api.doors.get(S.org, id, { branchId: S.branch });
        if (S.destroyed || !result?.door) return;
        if (!result.door.archived_at && matchesFilters(result.door)) mergeDoors([result.door]);
        if (String(S.current?.door?.id || '') !== String(id)) return;
        S.current.door = result.door;
        S.current.knocks = Array.isArray(result.knocks) ? result.knocks : [];
        S.current.appointment = result.appointment || null;
        S.current.knocksLoaded = true;
        S.current.sheet?.update(sheetContext());
        if (options.pan) S.map.panTo(result.door, 18);
      } catch (error) {
        toast((globalThis.PlatformLanguage?.text("canvassing","m_9c4f1b041d6fcf","The door could not load") ?? "The door could not load"), error.message, false);
      }
    }

    /** Desktop: once the panel has slid in, a pin close to the panel, the map buttons or the tray (or hidden in a
     *  cluster) slides into the open part of the map with its label. */
    function keepInView(point, still, selector){
      if (isPhone() || !point || !Number.isFinite(Number(point.lat)) || !Number.isFinite(Number(point.lng))) return;
      setTimeout(() => {
        if (!S.map || !still()) return;
        syncInsets();
        const el = root.querySelector(selector);
        const pin = el && !el.classList.contains('is-clustered') ? el.getBoundingClientRect() : null;
        const panel = $('[data-cv-panel]').getBoundingClientRect();
        const tray = S.trayOpen ? $('[data-cv-tray]').getBoundingClientRect() : null;
        if (!pin || !pin.width || pin.right + 110 > panel.left || (tray && pin.left - 110 < tray.right) || pin.top < 70) S.map.panTo(point);
      }, reducedMotion() ? 0 : 340);
    }

    /** A tap on the map: a pin drops there for the door (drag it onto the right house) and the panel asks what happened. */
    function openDraft(point){
      if (S.drawing || !S.enabled) return;
      // With a pin already down, a tap moves it.
      if (S.draft && S.current?.door === S.draft) { S.map.setDraft?.(point); moveDraft(point); return; }
      const draft = { lat: point.lat, lng: point.lng, address: '', place_id: '', locating: true, draft: true };
      openDoorPanel(draft);
      S.draft = draft;
      S.map.setDraft?.(point);
      // Keep the pin in the part of the map the sheet leaves (a phone's sheet covers the bottom).
      if (isPhone()) requestAnimationFrame(() => { syncInsets(); S.map.panTo(point); });
      else keepInView(point, () => S.draft === draft, '.cv-draft');
      locateDraft(draft);
    }
    /** The pin was dragged or moved: look the address up again. */
    function moveDraft(point){
      const draft = S.draft;
      if (!draft || S.current?.door !== draft) return;
      draft.lat = point.lat; draft.lng = point.lng;
      draft.locating = true; draft.address = ''; draft.place_id = '';
      S.current.sheet?.update(sheetContext());
      locateDraft(draft);
    }
    function locateDraft(draft){
      const seq = (draft.seq || 0) + 1;
      draft.seq = seq;
      if (!geocoder()) { draft.locating = false; S.current?.sheet?.update(sheetContext()); return; }
      geocoder().geocode({ location: { lat: draft.lat, lng: draft.lng } }, (results, code) => {
        if (S.current?.door !== draft || draft.seq !== seq) return;
        const best = code === 'OK' ? (results || []).find((r) => (r.types || []).some((t) => t === 'street_address' || t === 'premise' || t === 'subpremise')) || results?.[0] : null;
        draft.locating = false;
        if (best) { draft.address = best.formatted_address || ''; draft.place_id = best.place_id || ''; }
        S.current.sheet?.update(sheetContext());
      });
    }

    function applyRoute(route = {}, context = {}){
      if (route.tab && route.tab !== 'canvassing') return;
      const listId = route.door_list ? String(route.door_list) : '';
      if (listId && listId !== S.dl?.id) openDoorList(listId, { fromRoute: true });
      else if (!listId && S.dl && context?.applying) leaveDoorList({ fromRoute: true });
      if (route.storm && S.storms && String(route.storm) !== S.storms.day()) S.storms.open(route.storm, { fit: !route.door && !listId });
      const id = route.door ? String(route.door) : '';
      if (!id) { if (S.panel?.key?.startsWith('door:') && S.current?.door?.id) closePanel({ fromRoute: true }); return; }
      if (S.current?.door?.id && String(S.current.door.id) === id) return;
      openDoorById(id, { fromRoute: true });
    }

    async function onKnock(outcome, details){
      const current = S.current;
      if (!current) return false;
      const door = current.door;
      if (outcome.appointment && typeof NS.setAppointment === 'function') {
        try {
          // A new door is saved before the booking opens: it takes the dropped pin's place and the panel becomes its own.
          const adopt = (saved) => {
            if (!saved?.id) return;
            if (S.draft === door) { S.draft = null; S.map.setDraft?.(null, { adopt: true }); }
            mergeDoors([saved]);
            if (S.current === current && !current.door.id) {
              current.door = { ...current.door, ...saved }; S.panel.key = `door:${saved.id}`; current.knocksLoaded = true;
              routeDoor(saved.id);
              $('[data-cv-panel-icon]').innerHTML = icon('fa-door-closed');
              current.sheet?.update(sheetContext());
            }
          };
          const result = await NS.setAppointment(door, { outcome, details, branchId: S.branch, note: details?.note || '', device: deviceFix() || undefined, onDoorSaved: adopt });
          const doorId = result?.door?.id || door.id;
          if (!door.id && result?.door && S.draft === door) { S.draft = null; S.map.setDraft?.(null, { adopt: true }); }
          if (result?.door) mergeDoors([result.door]);
          if (result?.knock) markListKnocked(doorId, result.knock);
          if (doorId && S.current === current) {
            if (!current.door.id) { current.door = { ...current.door, id: doorId }; S.panel.key = `door:${doorId}`; }
            await refreshDoor(doorId);
          }
          return !!result;
        } catch (error) { toast((globalThis.PlatformLanguage?.text("canvassing","m_f77c88ac3ff3b2","The appointment could not be set") ?? "The appointment could not be set"), error.message, false); return false; }
      }
      const territory = territoryAt(door);
      if (!outcome.do_not_knock && (door.do_not_knock || territory?.kind === 'no_knock')) {
        const text = door.do_not_knock ? (globalThis.PlatformLanguage?.text("canvassing","m_567c05d5d0a90e","This home asked not to be knocked. Record a knock anyway?") ?? "This home asked not to be knocked. Record a knock anyway?") : (globalThis.PlatformLanguage?.text("canvassing","m_13ded6260e9f8b","This door is in a no-knock area. Record a knock anyway?") ?? "This door is in a no-knock area. Record a knock anyway?");
        if (!(await ask(text))) return false;
      }
      const body = { outcome_id: outcome.id, idempotency_key: api.idempotencyKey() };
      if (door.id) body.door_id = door.id;
      else body.door = { lat: door.lat, lng: door.lng, address: door.address || undefined, place_id: door.place_id || undefined };
      if (details?.note) body.note = details.note;
      if (details?.contact) body.contact = details.contact;
      const device = deviceFix();
      if (device) body.device = device;
      if (S.dl) body.list_id = S.dl.id;
      current.sheet?.setBusy(true);
      try {
        const result = await api.knocks.create(S.org, body, { branchId: S.branch });
        if (S.destroyed) return false;
        const saved = result?.door;
        if (saved?.id) {
          const wasNew = !current.door.id;
          // The dropped pin becomes the door's pin where it stands.
          if (wasNew && S.draft === current.door) { S.draft = null; S.map.setDraft?.(null, { adopt: true }); }
          if (S.current === current) current.door = saved;
          mergeDoors([saved]);
          markListKnocked(saved.id, result.knock);
          if (S.current === current) {
            current.knocksLoaded = true;
            if (result.knock && !result.duplicate && !current.knocks.some((k) => k.id === result.knock.id)) current.knocks = [result.knock, ...current.knocks];
            S.map.select(saved.id);
            if (wasNew) {
              S.panel.key = `door:${saved.id}`;
              routeDoor(saved.id);
            }
          }
        }
        if (!result?.duplicate) {
          S.today.doors += 1;
          if (outcome.contact) S.today.conversations += 1;
          if (outcome.appointment) S.today.appointments += 1;
          renderToday();
        }
        toast(outcome.label, saved?.address || '', true);
        renderList();
        return true;
      } catch (error) {
        toast((globalThis.PlatformLanguage?.text("canvassing","m_52c5d6c62958d9","The knock was not saved") ?? "The knock was not saved"), error.message, false);
        return false;
      } finally {
        if (S.current === current) { current.sheet?.setBusy(false); current.sheet?.update(sheetContext()); }
      }
    }

    async function onSaveDetails(details){
      const door = S.current?.door;
      if (!door?.id) return false;
      const patch = { expected_revision: door.revision };
      if (details.note) patch.notes = [door.notes, details.note].filter(Boolean).join('\n');
      if (details.contact) patch.contact = details.contact;
      if (Object.keys(patch).length === 1) return false;
      try {
        const result = await api.doors.patch(S.org, door.id, patch, { branchId: S.branch });
        if (result?.door) { mergeDoors([result.door]); if (S.current?.door?.id === door.id) { S.current.door = result.door; S.current.sheet?.update(sheetContext()); } }
        toast((globalThis.PlatformLanguage?.text("canvassing","m_2de4cae9c9682b","Details saved") ?? "Details saved"), door.address || '', true);
        return true;
      } catch (error) {
        toast((globalThis.PlatformLanguage?.text("canvassing","m_5774f738e28f04","Details were not saved") ?? "Details were not saved"), error.message, false);
        return false;
      }
    }

    async function onPromote(details){
      const door = S.current?.door;
      if (!door?.id) return;
      try {
        const lead = {};
        if (details?.contact) lead.contact = details.contact;
        if (details?.note) lead.summary = details.note;
        const result = await api.doors.promote(S.org, door.id, lead, { branchId: S.branch });
        const projectId = result?.project_id || result?.project?.id || result?.door?.project_id;
        if (result?.door) mergeDoors([result.door]);
        if (S.current?.door?.id === door.id) {
          S.current.door = { ...(result?.door || door), project_id: projectId || result?.door?.project_id || door.project_id };
          S.current.sheet?.update(sheetContext());
        }
        toast(result?.duplicate ? (globalThis.PlatformLanguage?.text("canvassing","m_6d10eedb5a2e7a","Already a lead") ?? "Already a lead") : (globalThis.PlatformLanguage?.text("canvassing","m_546e337a0ad168","Lead created") ?? "Lead created"), door.address || '', true);
      } catch (error) {
        toast((globalThis.PlatformLanguage?.text("canvassing","m_00a7551b7ce09e","The lead was not created") ?? "The lead was not created"), error.message, false);
      }
    }

    function openProject(projectId){
      if (!projectId) return;
      if (window.FirstMateProjectWindows?.open) window.FirstMateProjectWindows.open(projectId);
      else window.Portal?.navigation?.push?.({ tab: 'projects', project: projectId }, { source: 'canvassing-open-lead' });
    }

    /**
     * The door's appointment, opened in the platform's own event editor (GP-683): the lead's window on its Schedule tab,
     * then that tab's editor on the event (ProjectScheduleApp.editEvent, what the item's own Edit opens). Nothing here
     * edits an event. Once the window is put away the door is read again, so a moved appointment shows its new time.
     */
    async function openAppointment(appointment){
      const projectId = String(appointment?.project_id || ''), eventId = String(appointment?.event_id || '');
      if (!projectId || !eventId) return;
      const record = window.FirstMateProjectWindows?.open?.({ id: projectId }, { tab: 'schedule' });
      if (!record) { openProject(projectId); return; }
      try {
        await record.ready;
        const app = await scheduleAppIn(record.frame?.contentWindow, projectId);
        if (!app || !(await app.editEvent(eventId))) throw new Error((globalThis.PlatformLanguage?.text("canvassing","ui_appt_open_failed_hint","It is on the lead's Schedule tab.") ?? "It is on the lead's Schedule tab."));
      } catch (error) {
        toast((globalThis.PlatformLanguage?.text("canvassing","ui_appt_open_failed","The appointment could not be opened") ?? "The appointment could not be opened"), error?.message || '', false);
      }
    }

    /* A project window's schedule saved (relayed up as fm:calendar:refresh): the open door with an appointment is read
       again, so an appointment moved or canceled there shows its new time here (GP-683). */
    function onCalendarRefresh(){
      const current = S.current;
      const id = String(current?.door?.id || '');
      if (!id || !current.door.project_id || !(current.appointment || (current.knocks || []).some((knock) => knock?.event_id))) return;
      clearTimeout(S.appointmentTimer);
      S.appointmentTimer = setTimeout(() => { if (String(S.current?.door?.id || '') === id) refreshDoor(id); }, 400);
    }
    window.addEventListener('fm:calendar:refresh', onCalendarRefresh);
    window.addEventListener('fm:canvassing:settings', onSettings);

    /** The Schedule tab's app in a project window once it shows that project, or null after a few seconds. */
    function scheduleAppIn(child, projectId, ms = 10000){
      const read = () => {
        const app = child?.Portal?.ProjectScheduleApp;
        const context = typeof app?.editEvent === 'function' ? app.context?.() : null;
        return context?.mounted && String(context.projectId || '') === projectId ? app : null;
      };
      const now = read();
      if (now || !child?.document?.body) return Promise.resolve(now);
      return new Promise((resolve) => {
        let done = false;
        const finish = () => { if (done) return; done = true; observer.disconnect(); clearTimeout(timer); resolve(read()); };
        const observer = new child.MutationObserver(() => { if (read()) finish(); });
        observer.observe(child.document.body, { childList: true, subtree: true });
        const timer = setTimeout(finish, ms);
      });
    }

    async function archiveDoor(){
      const door = S.current?.door;
      if (!door?.id || !(await ask((globalThis.PlatformLanguage?.text("canvassing","m_42acc64fa6e056","Archive this door? It disappears from the map; its knocks are kept.") ?? "Archive this door? It disappears from the map; its knocks are kept.")))) return;
      try {
        await api.doors.archive(S.org, door.id, { branchId: S.branch });
        S.doors.delete(String(door.id));
        S.map.removeDoor(door.id);
        closePanel();
        renderList();
        toast((globalThis.PlatformLanguage?.text("canvassing","m_7988b0530ade00","Door archived") ?? "Door archived"), door.address || '', true);
      } catch (error) {
        toast((globalThis.PlatformLanguage?.text("canvassing","m_8750990574e583","The door was not archived") ?? "The door was not archived"), error.message, false);
      }
    }

    /* ---------- Door-knocking lists ---------- */
    function listDoorIds(){ return new Set(S.dl ? S.dl.order : []); }

    function progressOf(list){
      const p = list?.progress || {};
      return { total: Number(p.total) || 0, knocked: Number(p.knocked) || 0, skipped: Number(p.skipped) || 0, remaining: Number(p.remaining) || 0 };
    }

    /** The open list's progress, counted from its entries (so a knock made here moves it at once). */
    function openListProgress(){
      const counts = { total: 0, knocked: 0, skipped: 0, remaining: 0 };
      for (const entry of S.dl?.entries.values() || []) {
        counts.total += 1;
        if (entry.state === 'knocked') counts.knocked += 1;
        else if (entry.state === 'skipped') counts.skipped += 1;
        else counts.remaining += 1;
      }
      return counts;
    }

    function dayText(value){
      const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
      if (!match) return '';
      const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const days = Math.round((date - today) / 86400000);
      if (days === 0) return (globalThis.PlatformLanguage?.text("canvassing","m_23929ba4ba84dd","Today") ?? "Today");
      if (days === 1) return (globalThis.PlatformLanguage?.text("canvassing","dl_tomorrow","Tomorrow") ?? "Tomorrow");
      return date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    }

    function knockedText(progress){
      return ((values) => globalThis.PlatformLanguage?.text("canvassing","dl_progress","{knocked} of {total} knocked",values) ?? fmtText("{knocked} of {total} knocked",values))({ knocked: progress.knocked, total: progress.total });
    }

    /** The person's lists (the badge, the Lists pane); with { all } a manager's read of every list too. */
    async function loadLists(options = {}){
      if (!api.doorLists || S.destroyed) return;
      // Every list only while a manager is looking at them (the Lists tab or sheet).
      const wantAll = !!S.you.can_manage && !!(options.all || S.tab === 'lists' || S.panel?.key === 'lists');
      try {
        const [mine, all] = await Promise.all([
          api.doorLists.list(S.org, { mine: true, branchId: S.branch }),
          wantAll ? api.doorLists.list(S.org, { branchId: S.branch }).catch(() => null) : null
        ]);
        if (S.destroyed) return;
        S.lists = (Array.isArray(mine?.lists) ? mine.lists : []).filter((list) => list && list.id && list.status !== 'archived');
        if (all) S.allLists = (Array.isArray(all.lists) ? all.lists : []).filter((list) => list && list.id && list.status !== 'archived');
      } catch { if (!S.listsLoaded) S.lists = []; }
      S.listsLoaded = true;
      if (wantAll && !S.assigneeNames && api.doorLists.assignees) {
        S.assigneeNames = new Map();
        api.doorLists.assignees(S.org, { branchId: S.branch }).then((result) => {
          S.assigneeNames = new Map((result?.assignees || []).map((assignee) => [String(assignee.key), assignee.name || '']));
          renderListsPanes();
        }).catch(() => {});
      }
      if (S.dl) syncOpenListSummary();
      renderListsControl();
      renderListsPanes();
    }

    /** The Lists button (phone) and the Lists tab's badge: how many of the person's lists still have doors to knock. */
    function renderListsControl(){
      const button = $('[data-cv-lists]');
      button.hidden = !(S.lists.length || S.dl);
      button.classList.toggle('is-on', !!S.dl);
      const open = S.lists.filter((list) => progressOf(list).remaining > 0).length;
      for (const badge of [$('[data-cv-lists-badge]'), $('[data-cv-tab-lists-badge]')]) {
        badge.hidden = !open;
        if (badge.textContent !== String(open)) badge.textContent = String(open);
      }
    }

    function openListsPanel(){
      openPanel({
        key: 'lists',
        title: L('dl_lists', 'Door-knocking lists'),
        icon: 'fa-route',
        render: (body) => {
          body.innerHTML = `<div class="cv-panel-pad" data-cv-lists-sheet></div>`;
          renderListsPane(body.querySelector('[data-cv-lists-sheet]'));
          loadLists({ all: true });
          return { destroy(){ body.innerHTML = ''; } };
        }
      });
    }
    function renderListsPanes(){
      if (S.tab === 'lists') renderListsPane($('[data-cv-lists-pane]'));
      const sheet = S.panel?.key === 'lists' ? S.panel.body.querySelector('[data-cv-lists-sheet]') : null;
      if (sheet) renderListsPane(sheet);
    }
    function listRowHtml(list){
      const progress = S.dl?.id === list.id ? openListProgress() : progressOf(list);
      const share = progress.total ? progress.knocked / progress.total : 0;
      const skipShare = progress.total ? progress.skipped / progress.total : 0;
      const active = S.dl?.id === list.id;
      const who = (list.assignee_refs || []).map((ref) => S.assigneeNames?.get(String(ref))).filter(Boolean).join(', ');
      const meta = [dayText(list.scheduled_on), who].filter(Boolean).join(' · ');
      const done = !progress.remaining && progress.total;
      return `<button type="button" class="cv-dl-row${active ? ' is-active' : ''}${done ? ' is-done' : ''}" data-key="l:${esc(list.id)}" data-cv-dl-open="${esc(list.id)}">
        <span class="cv-dl-row-top"><span class="cv-dl-row-icon">${icon(done ? 'fa-check' : 'fa-route')}</span><span class="cv-dl-row-name"><strong>${esc(list.name || L('dl_untitled', 'Door-knocking list'))}</strong>${meta ? `<span class="cv-meta">${esc(meta)}</span>` : ''}</span><span class="cv-dl-row-pct">${Math.round(share * 100)}%</span></span>
        <span class="cv-progress" aria-hidden="true"><span style="--p:${share.toFixed(3)}"></span><span class="is-skipped" style="--p:${skipShare.toFixed(3)};--o:${share.toFixed(3)}"></span></span>
        <span class="cv-dl-row-foot"><span>${esc(knockedText(progress))}</span><span>${esc(progress.remaining ? L('dl_left', '{count} left', { count: progress.remaining }) : L('dl_done', 'Done'))}${progress.skipped ? ` · ${esc(L('dl_skipped_count', '{count} skipped', { count: progress.skipped }))}` : ''}</span></span>
      </button>`;
    }
    /** The lists, patched row by row: yours, then (managers) every list. */
    function renderListsPane(host){
      if (!host) return;
      const mine = S.lists;
      const mineIds = new Set(mine.map((list) => String(list.id)));
      const others = S.you.can_manage && S.allLists ? S.allLists.filter((list) => !mineIds.has(String(list.id))) : [];
      let html = '';
      if (!S.listsLoaded) html = `<div class="cv-empty is-loading" data-key="loading">${icon('fa-circle-notch fa-spin')}</div>`;
      else {
        if (mine.length) html += `<div class="cv-section-title" data-key="t:mine">${esc(L('ui_lists_yours', 'Yours'))}</div>${mine.map(listRowHtml).join('')}`;
        if (others.length) html += `<div class="cv-section-title" data-key="t:all">${esc(L('ui_lists_team', 'The team’s lists'))}</div>${others.map(listRowHtml).join('')}`;
        if ((mine.length || others.length) && S.you.can_manage) html += `<div class="cv-hint" data-key="hint">${icon('fa-circle-info')}<span>${esc(L('ui_lists_how_short', 'To make a list, select leads in the CRM and choose Door-knocking list.'))}</span></div>`;
        if (!mine.length && !others.length) {
          html = `<div class="cv-empty" data-key="empty"><span class="cv-empty-icon">${icon('fa-route')}</span><strong>${esc(L('dl_none', 'No door-knocking lists for you yet.'))}</strong><span>${esc(S.you.can_manage ? L('ui_lists_how', 'Make one from the CRM: select leads, then choose Door-knocking list. The doors appear here in walking order.') : L('ui_lists_wait', 'When a manager gives you a list it appears here.'))}</span></div>`;
        }
      }
      patch(host, html);
    }
    function patchListsPanel(){ renderListsPanes(); }

    /* ---------- Team (managers): every rep they see, with what each knocked today, this week or this month (GP-663) ---------- */
    async function loadTeamPane(){
      if (!S.you.can_manage || S.destroyed) return;
      const seq = ++S.teamSeq;
      S.teamLoading = true;
      renderTeamPanes();
      try {
        const result = await api.team.list(S.org, { branchId: S.branch, since: sinceDate(S.teamSince) });
        if (S.destroyed || seq !== S.teamSeq) return;
        S.teamRows = Array.isArray(result?.people) ? result.people : [];
        S.teamTeams = Array.isArray(result?.teams) ? result.teams : [];
        S.teamScope = result?.scope || 'all';
        if (S.teamSince === 'today') { setTodayTeam(result); renderFilters(); }
      } catch (error) {
        if (seq === S.teamSeq) toast(L('ui_team_failed', 'The team could not load'), error.message, false);
      } finally {
        if (seq === S.teamSeq) { S.teamLoading = false; renderTeamPanes(); }
      }
    }
    function renderTeamPanes(){
      if (S.tab === 'team') renderTeamPane($('[data-cv-team-pane]'));
      const sheet = S.panel?.key === 'team' ? S.panel.body.querySelector('[data-cv-team-sheet]') : null;
      if (sheet) renderTeamPane(sheet);
    }
    function renderTeamPane(host){
      if (!host) return;
      const rows = S.teamRows || [];
      const totals = rows.reduce((sum, row) => ({ knocks: sum.knocks + (Number(row.knocks) || 0), conversations: sum.conversations + (Number(row.conversations) || 0), appointments: sum.appointments + (Number(row.appointments) || 0) }), { knocks: 0, conversations: 0, appointments: 0 });
      const max = Math.max(1, ...rows.map((row) => Number(row.knocks) || 0));
      const seg = [['today', L('m_23929ba4ba84dd', 'Today')], ['week', L('ui_7_days', '7 days')], ['month', L('ui_30_days', '30 days')]]
        .map(([key, label]) => `<button type="button" class="cv-seg-btn${S.teamSince === key ? ' is-on' : ''}" data-cv-team-since="${key}" aria-pressed="${S.teamSince === key}">${esc(label)}</button>`).join('');
      const stat = (key, value, label, fa) => `<div class="cv-stat cv-stat-${key}"><span class="cv-stat-icon">${icon(fa)}</span><span class="cv-stat-text"><strong>${value}</strong><span>${esc(label)}</span></span></div>`;
      let html = `<div class="cv-team-head" data-key="head"><div class="cv-seg">${seg}</div>${S.teamLoading ? icon('fa-circle-notch fa-spin') : ''}</div>`
        + `<div class="cv-today cv-team-totals" data-key="totals">${stat('doors', totals.knocks, L('ui_today_doors', 'Knocks'), 'fa-door-closed')}${stat('conversations', totals.conversations, L('m_3b98e0aa5ece6e', 'Talks'), 'fa-comments')}${stat('appointments', totals.appointments, L('m_b8bf208aedd013', 'Appts'), 'fa-calendar-check')}</div>`;
      if (!rows.length) {
        html += S.teamRows == null ? '' : `<div class="cv-empty" data-key="empty"><span class="cv-empty-icon">${icon('fa-users')}</span><strong>${esc(L('ui_team_no_reps', 'No reps yet'))}</strong><span>${esc(L('ui_team_no_reps_detail', 'Everyone with the Canvasser role shows here, at zero until they knock. Give people the role in People.'))}</span></div>`;
      } else {
        const repHtml = (row, team) => {
          const id = String(row.user_id);
          const on = S.filters.user === id;
          const knocks = Number(row.knocks) || 0;
          const share = knocks / max;
          const rate = knocks ? Math.round((Number(row.conversations) || 0) / knocks * 100) : 0;
          const meta = row.last_knock_at ? ago(row.last_knock_at) : row.invited ? L('ui_rep_invited', 'Invited') : L('ui_rep_no_knocks', 'No knocks');
          return `<button type="button" class="cv-rep${on ? ' is-on' : ''}${knocks ? '' : ' is-idle'}" data-key="r:${esc(team)}:${esc(id)}" data-cv-rep="${esc(id)}" style="--avatar:${avatarColor(id)}">
            <span class="cv-avatar">${esc(initials(row.name))}</span>
            <span class="cv-rep-main"><span class="cv-rep-top"><strong>${esc(row.name || id)}</strong><span class="cv-meta">${esc(meta)}</span></span>
              <span class="cv-rep-bar" aria-hidden="true"><span style="--p:${share.toFixed(3)}"></span></span>
              <span class="cv-rep-nums"><span><b>${knocks}</b> ${esc(L('ui_rep_knocks', 'knocks'))}</span><span><b>${Number(row.conversations) || 0}</b> ${esc(L('ui_rep_talks', 'talks'))}</span><span><b>${Number(row.appointments) || 0}</b> ${esc(L('ui_rep_appts', 'appts'))}</span><span class="cv-rep-rate">${esc(L('ui_rep_rate', '{rate}% talk', { rate }))}</span></span>
            </span>
          </button>`;
        };
        const teams = S.teamTeams || [];
        const groupCount = (list) => {
          const knocks = list.reduce((total, row) => total + (Number(row.knocks) || 0), 0);
          return `${list.length === 1 ? L('ui_team_one_rep', '1 rep') : L('ui_team_reps_n', '{count} reps', { count: list.length })} · ${knocks === 1 ? L('ui_team_one_knock', '1 knock') : L('ui_team_knocks_n', '{count} knocks', { count: knocks })}`;
        };
        const hint = `<span>${esc(L('ui_team_hint', 'Click a rep to see their doors'))}</span>`;
        // GP-663: one team (or none) is one list; two or more are broken down by team, in tree order, indented by depth.
        if (teams.length < 2) {
          html += `<div class="cv-section-title" data-key="t:reps">${esc(teams.length === 1 ? teams[0].name : L('ui_team_reps', 'Reps'))}${hint}</div>`;
          html += rows.map((row) => repHtml(row, 'all')).join('');
        } else {
          for (const team of teams) {
            const members = rows.filter((row) => (row.team_ids || []).includes(team.id));
            const sum = members.reduce((total, row) => total + (Number(row.knocks) || 0), 0);
            const depth = Math.min(4, Number(team.depth) || 0);
            html += `<div class="cv-team-group" data-key="g:${esc(team.id)}" style="--depth:${depth}"><div class="cv-section-title cv-team-title">${esc(team.name)}<span>${esc(groupCount(members))}</span></div>`
              + (members.length ? members.map((row) => repHtml(row, team.id)).join('') : `<div class="cv-team-empty">${esc(L('ui_team_group_empty', 'No reps in this team'))}</div>`) + `</div>`;
          }
          const loose = rows.filter((row) => !(row.team_ids || []).length);
          if (loose.length) html += `<div class="cv-team-group" data-key="g:_none" style="--depth:0"><div class="cv-section-title cv-team-title">${esc(L('ui_team_no_team', 'Not on a team'))}<span>${esc(groupCount(loose))}</span></div>${loose.map((row) => repHtml(row, '_none')).join('')}</div>`;
        }
      }
      patch(host, html);
    }
    function openTeamPanel(){
      openPanel({
        key: 'team',
        title: L('ui_team', 'Team'),
        icon: 'fa-users',
        render: (body) => {
          body.innerHTML = `<div class="cv-panel-pad" data-cv-team-sheet></div>`;
          renderTeamPane(body.querySelector('[data-cv-team-sheet]'));
          loadTeamPane();
          return { destroy(){ body.innerHTML = ''; } };
        }
      });
    }
    /** Team, Lists and filter clicks inside the tray and inside a phone sheet. */
    function onPaneClick(event){
      if (onFilterClick(event)) return true;
      const since = event.target.closest('[data-cv-team-since]');
      if (since) { S.teamSince = since.dataset.cvTeamSince; loadTeamPane(); return true; }
      const rep = event.target.closest('[data-cv-rep]');
      if (rep) {
        const id = rep.dataset.cvRep;
        setRepFilter(S.filters.user === id ? '' : id);
        renderTeamPanes();
        if (S.filters.user) {
          if (S.panel?.key === 'team') closePanel();
          setTab('doors');
          const name = (S.teamRows || []).find((row) => String(row.user_id) === id)?.name || '';
          toast(L('ui_rep_doors', 'Showing {name}’s doors', { name }), L('ui_rep_doors_clear', 'Choose Everyone to see all doors again.'), true);
        }
        return true;
      }
      const row = event.target.closest('[data-cv-dl-open]');
      if (row) { openDoorList(row.dataset.cvDlOpen); return true; }
      return false;
    }

    /** Enters list mode for a list: reads it, fits the map to its doors and marks them. */
    async function openDoorList(id, options = {}){
      const listId = String(id || '').trim();
      if (!listId || S.destroyed) return false;
      await S.ready;
      if (S.destroyed || !S.started) return false;
      if (S.dl?.id === listId) { if (S.panel?.key === 'lists') closePanel({ quiet: true }); return true; }
      if (S.dlOpening === listId) return false;
      S.dlOpening = listId;
      try {
        const result = await api.doorLists.read(S.org, listId, { branchId: S.branch });
        if (S.destroyed || S.dlOpening !== listId || !result?.list) return false;
        if (S.panel?.key === 'lists') closePanel({ quiet: true });
        S.dlSeq += 1;
        S.dl = { id: listId, list: result.list, entries: new Map(), order: [] };
        root.classList.add('in-list');
        $('[data-cv-dl-bar]').hidden = false;
        setTab('doors');
        if (!S.trayOpen && !isPhone()) setTrayOpen(true);
        syncInsets();
        applyListRead(result);
        fitList();
        const route = window.Portal?.navigation?.read?.() || {};
        if (!options.fromRoute && route.door_list !== listId) window.Portal?.navigation?.replace?.({ tab: 'canvassing', door_list: listId }, { source: 'canvassing-door-list' });
        return true;
      } catch (error) {
        toast((globalThis.PlatformLanguage?.text("canvassing","dl_open_failed","The list could not open") ?? "The list could not open"), error.message, false);
        if (options.fromRoute && !S.dl) window.Portal?.navigation?.replace?.({ door_list: null }, { source: 'canvassing-door-list-close' });
        return false;
      } finally {
        if (S.dlOpening === listId) S.dlOpening = '';
      }
    }

    function leaveDoorList(options = {}){
      if (!S.dl) return;
      S.dl = null;
      S.dlSeq += 1;
      root.classList.remove('in-list');
      $('[data-cv-dl-bar]').hidden = true;
      syncInsets();
      S.map?.setListMarks(null);
      renderListsControl();
      if (S.panel?.key === 'lists') patchListsPanel(S.panel.body);
      if (S.current?.sheet) S.current.sheet.update(sheetContext());
      renderList();
      scheduleArea(0);
      const route = window.Portal?.navigation?.read?.() || {};
      if (!options.fromRoute && route.door_list) window.Portal?.navigation?.replace?.({ door_list: null }, { source: 'canvassing-door-list-close' });
    }

    /** Takes a read of the open list (GET /door-lists/:id, or a PATCH's answer): entries, doors, pins, bar, rows. */
    function applyListRead(result){
      const dl = S.dl;
      if (!dl || !result?.list || String(result.list.id) !== dl.id) return;
      dl.list = result.list;
      if (Array.isArray(result.outcomes) && result.outcomes.length && !S.outcomes.length) applyConfig({ ...S.config, outcomes: result.outcomes });
      const entries = (Array.isArray(result.entries) ? result.entries : []).slice().sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0));
      dl.entries = new Map(entries.map((entry) => [String(entry.door_id), entry]));
      dl.order = entries.map((entry) => String(entry.door_id));
      mergeDoors(entries.map((entry) => entry.door).filter((door) => door && door.id && !door.archived_at));
      afterListChange();
    }

    function afterListChange(){
      if (!S.dl) return;
      S.map?.setListMarks(new Map(S.dl.order.map((id, index) => {
        const entry = S.dl.entries.get(id);
        return [id, { state: entry.state, n: index + 1, label: entry.label || '' }];
      })));
      renderListBar();
      renderList();
      if (S.current?.sheet) S.current.sheet.update(sheetContext());
      syncOpenListSummary();
    }

    /** Keeps the open list's row in the lists (badge, panel) in step with what this page knows. */
    function syncOpenListSummary(){
      const known = S.lists.find((list) => String(list.id) === S.dl.id);
      const progress = openListProgress();
      if (known) known.progress = progress;
      else if (S.dl.list) S.lists = [{ ...S.dl.list, progress }, ...S.lists];
      renderListsControl();
      if (S.panel?.key === 'lists') patchListsPanel(S.panel.body);
    }

    function renderListBar(){
      const dl = S.dl;
      if (!dl) return;
      const progress = openListProgress();
      const name = dl.list?.name || (globalThis.PlatformLanguage?.text("canvassing","dl_untitled","Door-knocking list") ?? "Door-knocking list");
      const text = progress.remaining
        ? `${knockedText(progress)} · ${((values) => globalThis.PlatformLanguage?.text("canvassing","dl_left","{count} left",values) ?? fmtText("{count} left",values))({ count: progress.remaining })}`
        : `${knockedText(progress)} · ${(globalThis.PlatformLanguage?.text("canvassing","dl_done","Done") ?? "Done")}`;
      const nameEl = $('[data-cv-dl-name]'), textEl = $('[data-cv-dl-progress]');
      if (nameEl.textContent !== name) nameEl.textContent = name;
      if (textEl.textContent !== text) textEl.textContent = text;
      const share = (progress.total ? progress.knocked / progress.total : 0).toFixed(3);
      const fill = $('[data-cv-dl-fill]');
      if (fill.style.getPropertyValue('--p') !== share) fill.style.setProperty('--p', share);
      const next = $('[data-cv-dl-next]');
      if (next.disabled !== !progress.remaining) next.disabled = !progress.remaining;
    }

    function listEntryFor(doorId){
      const id = String(doorId || '');
      const entry = id && S.dl?.entries.get(id);
      if (!entry) return null;
      return { list_name: S.dl.list?.name || '', position: S.dl.order.indexOf(id) + 1, label: entry.label || '', state: entry.state || 'pending' };
    }

    function listDoor(id){ return S.doors.get(String(id)) || S.dl?.entries.get(String(id))?.door || null; }

    function fitList(){
      const dl = S.dl;
      if (!dl || !S.map) return;
      const doors = dl.order.map((id) => ({ id, door: listDoor(id), state: dl.entries.get(id)?.state })).filter((item) => item.door && Number.isFinite(Number(item.door.lat)));
      const pending = doors.filter((item) => item.state === 'pending');
      const points = (pending.length ? pending : doors).map((item) => item.door);
      if (points.length === 1) S.map.panTo(points[0], 18);
      else if (points.length) S.map.fitPoints(points);
    }

    /** The next door to knock in walking order after the one open (from the start when none is), wrapping around. */
    function nextPendingId(){
      const dl = S.dl;
      if (!dl) return '';
      const order = dl.order;
      const at = order.indexOf(String(S.current?.door?.id || ''));
      for (let step = 1; step <= order.length; step += 1) {
        const id = order[(at + step) % order.length];
        if (dl.entries.get(id)?.state === 'pending' && listDoor(id)) return id;
      }
      return '';
    }

    function goNextDoor(){
      const id = nextPendingId();
      if (!id) { toast((globalThis.PlatformLanguage?.text("canvassing","dl_all_done","Every door on this list is done") ?? "Every door on this list is done"), S.dl?.list?.name || '', true); return; }
      const door = listDoor(id);
      setFollowing(false);
      S.map.panTo(door, 18);
      openDoorById(id);
    }

    async function refreshDoorList(){
      const dl = S.dl;
      if (!dl) return;
      const seq = ++S.dlSeq;
      try {
        const result = await api.doorLists.read(S.org, dl.id, { branchId: S.branch });
        if (S.destroyed || S.dl !== dl || seq !== S.dlSeq) return;
        applyListRead(result);
      } catch {}
    }

    /** A knock on a door of the open list ticks it off here at once; the server does the same when the knock arrives. */
    function markListKnocked(doorId, knock){
      const entry = S.dl?.entries.get(String(doorId || ''));
      if (!entry || entry.state !== 'pending') return;
      entry.state = 'knocked';
      entry.knock_id = knock?.id || entry.knock_id || '';
      entry.outcome_id = knock?.outcome_id || entry.outcome_id || '';
      entry.knocked_at = knock?.at || new Date().toISOString();
      S.dlSeq += 1; // a re-read already on its way predates this knock
      afterListChange();
    }

    /** Skip this door (state skipped) or put it back (pending), from the door's sheet. */
    async function setListEntryState(state){
      const dl = S.dl;
      const doorId = String(S.current?.door?.id || '');
      const entry = doorId && dl?.entries.get(doorId);
      if (!entry || entry.state === 'knocked' || entry.state === state || S.dlBusy) return;
      const before = entry.state;
      entry.state = state;
      S.dlBusy = true;
      S.dlSeq += 1;
      afterListChange();
      try {
        const result = await api.doorLists.setEntry(S.org, dl.id, doorId, state, { branchId: S.branch });
        if (S.destroyed) return;
        if (S.dl === dl) applyListRead(result);
        toast(state === 'skipped' ? (globalThis.PlatformLanguage?.text("canvassing","dl_skipped_toast","Door skipped") ?? "Door skipped") : (globalThis.PlatformLanguage?.text("canvassing","dl_put_back_toast","Door put back on the list") ?? "Door put back on the list"), entry.label || listDoor(doorId)?.address || '', true);
      } catch (error) {
        if (S.dl === dl && dl.entries.get(doorId) === entry) entry.state = before;
        toast((globalThis.PlatformLanguage?.text("canvassing","dl_entry_failed","The list was not changed") ?? "The list was not changed"), error.message, false);
      } finally {
        S.dlBusy = false;
        if (S.dl === dl) afterListChange();
      }
    }

    /** The tray in list mode: the list's doors in walking order with their state. */
    function renderDoorListRows(){
      const dl = S.dl;
      const progress = openListProgress();
      const count = $('[data-cv-count]');
      const countHtml = `<span>${esc(`${dl.list?.name || ''} · ${knockedText(progress)}`)}</span>`;
      if (count.__html !== countHtml) { count.__html = countHtml; count.innerHTML = countHtml; }
      if (isPhone()) return;
      const list = $('[data-cv-list]');
      if (!dl.order.length) { patch(list, `<div class="cv-empty" data-key="dl-empty">${esc(L('dl_empty', 'No doors on this list.'))}</div>`); return; }
      const html = dl.order.slice(0, 1000).map((id, index) => {
        const entry = dl.entries.get(id);
        const door = listDoor(id);
        const outcome = outcomeOf(door?.outcome_id);
        const selected = String(S.current?.door?.id || '') === id;
        const stateText = entry.state === 'knocked' ? (outcome?.label || L('dl_state_knocked', 'Knocked'))
          : entry.state === 'skipped' ? L('dl_state_skipped', 'Skipped')
          : L('dl_state_pending', 'To knock');
        const title = entry.label || (door ? doorTitle(door) : '');
        const color = entry.state === 'knocked' && door ? doorColor(door) : entry.state === 'skipped' ? NOT_KNOCKED_COLOR : 'var(--primary,#d93025)';
        return `<button type="button" class="cv-row cv-dl-door is-${esc(entry.state)}${selected ? ' is-selected' : ''}${S.hotId === id ? ' is-hot' : ''}" data-key="dl:${esc(id)}" data-door="${esc(id)}" data-cv-open-door="${esc(id)}" style="--pin-color:${color}" ${door ? '' : 'disabled'}>`
          + `<span class="cv-row-pin cv-row-n">${entry.state === 'knocked' ? icon('fa-check') : index + 1}</span>`
          + `<span class="cv-row-main"><span class="cv-row-title">${esc(title)}</span><span class="cv-row-meta">${esc([entry.label && door?.address ? doorTitle(door) : '', stateText].filter(Boolean).join(' · '))}</span></span>`
          + `<span class="cv-row-side">${(door && S.storms?.tagHtml(door)) || ''}${entry.state === 'knocked' && outcome ? `<span class="cv-flag" style="--chip:${safeColor(outcome.color)}">${icon(safeIcon(outcome.icon))}</span>` : ''}</span></button>`;
      }).join('');
      patch(list, `<div class="cv-group is-list" data-key="dl">${html}</div>`);
    }

    function onOpenListEvent(event){
      const id = event?.detail?.id;
      if (id) openDoorList(id);
    }
    window.addEventListener('fm:canvassing:open-door-list', onOpenListEvent);

    /* ---------- Territories (managers) ---------- */
    function openTerritoryList(){
      openPanel({
        key: 'territories',
        title: (globalThis.PlatformLanguage?.text("canvassing","m_60e5f7c5fefef2","Territories") ?? "Territories"),
        icon: 'fa-draw-polygon',
        render: (body) => NS.Territories.list(body, {
          territories: S.territories,
          onNew: () => startDrawing(null),
          onEdit: (id) => { const t = S.territories.find((x) => String(x.id) === String(id)); if (t) openTerritoryEditor(t); },
          onFocus: (id) => { const t = S.territories.find((x) => String(x.id) === String(id)); if (t) S.map.fitPoints((t.polygon || []).map(([lat, lng]) => ({ lat, lng }))); },
          isHidden: (id) => S.hiddenTerritories.has(String(id)),
          onToggleVisible: (id) => toggleTerritoryVisible(id)
        })
      });
    }

    /** Shows or hides one territory's outline on this device only (GP-655): kept per organization and branch in
     * browser storage, never sent to the server. Answers whether it is now hidden. */
    function hiddenTerritoriesKey(){ return `${HIDDEN_TERRITORIES_KEY}:${S.org}:${S.branch}`; }
    function toggleTerritoryVisible(id){
      const key = String(id);
      if (S.hiddenTerritories.has(key)) S.hiddenTerritories.delete(key); else S.hiddenTerritories.add(key);
      writeStore(hiddenTerritoriesKey(), [...S.hiddenTerritories]);
      S.map?.setHiddenTerritories?.(S.hiddenTerritories);
      return S.hiddenTerritories.has(key);
    }

    function openTerritoryEditor(territory){
      openPanel({
        key: `territory:${territory.id || 'new'}`,
        icon: 'fa-draw-polygon',
        title: territory.id ? (globalThis.PlatformLanguage?.text("canvassing","m_640c525d2de9d5","Edit territory") ?? "Edit territory") : (globalThis.PlatformLanguage?.text("canvassing","m_7b2d8d36994435","New territory") ?? "New territory"),
        // The outline being made or edited stays on the map while its form is open.
        onClose: () => { S.map?.previewOutline?.(null); S.storms?.clearOutlines(); },
        render: (body) => { S.map?.previewOutline?.(territory.polygon || null, { hideId: territory.id || '', color: territory.color }); return NS.Territories.editor(body, {
          territory, people: S.team,
          onCancel: () => { if (territory.fromStorm) closePanel(); else openTerritoryList(); },
          // What was typed in the form goes along and comes back with the outline.
          onRedraw: (values) => startDrawing({ ...territory, ...(values || {}), polygon: territory.polygon || [] }),
          onArchive: async () => {
            if (!(await ask((globalThis.PlatformLanguage?.text("canvassing","m_1e221eaff3a55d","Archive this territory?") ?? "Archive this territory?")))) return;
            try { await api.territories.archive(S.org, territory.id, { branchId: S.branch }); toast((globalThis.PlatformLanguage?.text("canvassing","m_1a8bc5a78f6227","Territory archived") ?? "Territory archived"), territory.name || '', true); await loadTerritories(); openTerritoryList(); }
            catch (error) { toast((globalThis.PlatformLanguage?.text("canvassing","m_a7dddc24549c0a","The territory was not archived") ?? "The territory was not archived"), error.message, false); }
          },
          onSave: async (payload) => {
            if (!payload.name) { toast((globalThis.PlatformLanguage?.text("canvassing","m_981799df06d733","Name the territory") ?? "Name the territory"), '', false); return; }
            // The kind changed after drawing: the outline is cut again against the territories of its new kind.
            if (!territory.allowOverlap && Array.isArray(territory.drawn) && territory.drawnKind && payload.kind !== territory.drawnKind) {
              const clipped = NS.MapLayer.clipOutline(territory.drawn, S.map.territoryOutlines(payload.kind, territory.id));
              payload.polygon = clipped.points.map((p) => [Number(p.lat.toFixed(7)), Number(p.lng.toFixed(7))]);
            }
            if ((payload.polygon || []).length < 3) { toast((globalThis.PlatformLanguage?.text("canvassing","m_5aa2d6211e76ab","Draw the outline first") ?? "Draw the outline first"), (globalThis.PlatformLanguage?.text("canvassing","m_2fff13a77d295a","Tap at least three corners on the map.") ?? "Tap at least three corners on the map."), false); return; }
            try {
              if (territory.id) await api.territories.patch(S.org, territory.id, { ...payload, expected_revision: territory.revision }, { branchId: S.branch });
              else await api.territories.create(S.org, payload, { branchId: S.branch });
              toast((globalThis.PlatformLanguage?.text("canvassing","m_7ff891ef03ea33","Territory saved") ?? "Territory saved"), payload.name, true);
              await loadTerritories();
              openTerritoryList();
            } catch (error) { toast((globalThis.PlatformLanguage?.text("canvassing","m_e04e3d740d0f52","The territory was not saved") ?? "The territory was not saved"), error.message, false); }
          }
        }); }
      });
    }

    /**
     * Drawing a new territory's outline, or editing an existing one's (its corners can be dragged, edges pulled out into
     * new corners, corners removed with a double-click): map-layer.js startDrawing. The panel slides away while the
     * outline is on the map and the editor comes back with it on Done.
     */
    function startDrawing(territory){
      closePanel();
      const draft = { ...(territory || { kind: 'turf', color: NS.Territories.COLORS[0], assignee_refs: [] }) };
      S.drawing = draft;
      $('[data-cv-draw]').hidden = false;
      root.classList.add('is-drawing');
      S.storms?.setQuiet(true);
      syncInsets();
      const update = (points, info = {}) => {
        const count = points.length;
        let text = info.closed
          ? L('ui_outline_edit', 'Drag a corner to move it, or the dot in the middle of an edge to add one. Double-click a corner to remove it.')
          : count < 3
            ? L('ui_outline_add', 'Click the map to add corners ({count} so far).', { count })
            : L('ui_outline_close', '{count} corners. Click the first corner, or Done, to close the outline.', { count });
        if (info.empty) text = L('ui_outline_inside', 'This outline is all inside other territories. Turn on Allow overlap to keep it.');
        else if (info.cut) text += ' ' + (info.pieces > 1 ? L('ui_outline_cut_split', 'Other territories split it: only the largest part is kept.') : L('ui_outline_cut', 'The part other territories cover is left out.'));
        const el = $('[data-cv-draw-text]');
        if (el.textContent !== text) el.textContent = text;
        $('[data-cv-draw-done]').disabled = count < 3 || !!info.empty;
        $('[data-cv-draw-undo]').disabled = !info.canUndo;
      };
      const overlap = $('[data-cv-draw-overlap]');
      overlap.checked = false; // off every time (GP-640): territories do not overlap unless asked
      draft.drawnKind = draft.kind === 'no_knock' ? 'no_knock' : 'turf';
      const points = (draft.drawn || draft.polygon || []).map((p) => Array.isArray(p) ? { lat: Number(p[0]), lng: Number(p[1]) } : { lat: Number(p.lat), lng: Number(p.lng) });
      S.map.startDrawing(points, update, { hideId: draft.id || '', kind: draft.drawnKind, allowOverlap: false });
      if (points.length >= 3) S.map.fitPoints(points, { maxZoom: 18 });
      document.addEventListener('keydown', onDrawKey, true);
    }
    function onDrawKey(event){
      if (!S.drawing || event.defaultPrevented) return;
      const target = event.target;
      if (target?.closest?.('input,textarea,select,[contenteditable="true"]')) return;
      const undo = (event.key === 'z' && (event.ctrlKey || event.metaKey) && !event.shiftKey) || event.key === 'Backspace' || event.key === 'Delete';
      if (undo) { event.preventDefault(); S.map.undoDrawPoint(); return; }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finishDrawing(false); return; }
      if (event.key === 'Enter' && !$('[data-cv-draw-done]').disabled) { event.preventDefault(); finishDrawing(true); }
    }
    function finishDrawing(save){
      const draft = S.drawing;
      if (!draft) return;
      document.removeEventListener('keydown', onDrawKey, true);
      const points = S.map.stopDrawing();
      S.drawing = null;
      $('[data-cv-draw]').hidden = true;
      root.classList.remove('is-drawing');
      S.storms?.setQuiet(false);
      syncInsets();
      if (!save) { if (draft.id || draft.name) openTerritoryEditor(draft); else openTerritoryList(); return; }
      const pair = (p) => [Number(p.lat.toFixed(7)), Number(p.lng.toFixed(7))];
      openTerritoryEditor({ ...draft, polygon: points.map(pair), drawn: points.drawn || points, allowOverlap: !!points.allowOverlap });
    }

    /* ---------- Settings ---------- */
    // The pages Settings › Canvassing has (canvassing/settings.js), in the settings window over the map.
    function openSettings(){
      closePanel();
      window.FirstMateAppSettings.open('canvassing', '', { orgId: S.org, branchId: S.branch })
        .catch((error) => toast((globalThis.PlatformLanguage?.text("canvassing","m_141bec1a8f993b","Canvassing settings") ?? "Canvassing settings"), error.message, false));
    }
    // Saved in that window, or in Settings while this is open: the map follows at once.
    function onSettings(event){
      const { org, branch, config } = event.detail || {};
      if (org !== S.org || (branch || '') !== (S.branch || '') || !config?.outcomes) return;
      applyConfig({ ...S.config, ...config, you: config.you || S.you });
      renderFilters();
      renderList();
      status(S.enabled ? '' : (globalThis.PlatformLanguage?.text("canvassing","m_9f7bcee071d524","Canvassing is off in this branch.") ?? "Canvassing is off in this branch."));
      if (S.enabled) scheduleArea(0);
    }

    /* ---------- Controls ---------- */
    function onClick(event){
      const open = event.target.closest('[data-cv-open-door]');
      if (open) { const door = S.doors.get(open.dataset.cvOpenDoor) || listDoor(open.dataset.cvOpenDoor); if (door) { setFollowing(false); openDoorById(door.id); syncInsets(); S.map.panTo(door, 18); } return; }
      const group = event.target.closest('[data-cv-group]');
      if (group) { toggleGroup(group.dataset.cvGroup); return; }
      const tab = event.target.closest('[data-cv-tab]');
      if (tab) { setTab(tab.dataset.cvTab); return; }
      if (event.target.closest('[data-cv-tray-toggle]')) { setTrayOpen(false); return; }
      if (event.target.closest('[data-cv-tray-open]')) { setTrayOpen(true); return; }
      if (onPaneClick(event)) return;
      if (event.target.closest('[data-cv-panel-close]')) { closePanel(); return; }
      if (event.target.closest('[data-cv-fit]')) {
        const doors = S.dl ? S.dl.order.map(listDoor).filter(Boolean) : listedDoors();
        if (doors.length) S.map.fitPoints(doors, { maxZoom: 18 });
        else toast(L('ui_fit_none', 'No doors to show here yet'), '', true);
        return;
      }
      if (event.target.closest('[data-cv-maptype]')) {
        const type = S.map?.setMapType(S.map.mapType() === 'hybrid' ? 'roadmap' : 'hybrid');
        const button = $('[data-cv-maptype]');
        button.setAttribute('aria-pressed', String(type === 'hybrid'));
        button.querySelector('i').className = `fas ${type === 'hybrid' ? 'fa-map' : 'fa-satellite'}`;
        const label = type === 'hybrid' ? L('m_9afd0eccc8e530', 'Map') : L('m_4e79abf4cb5e17', 'Satellite');
        button.setAttribute('aria-label', label);
        button.setAttribute('data-fm-tooltip', label);
        return;
      }
      if (event.target.closest('[data-cv-locate]')) {
        if (!navigator.geolocation) { toast((globalThis.PlatformLanguage?.text("canvassing","m_678a8b963ad06f","Location is not available on this device") ?? "Location is not available on this device"), '', false); return; }
        startLocation();
        const next = !S.following;
        setFollowing(next);
        if (next && S.fix) S.map.panTo(S.fix, 18);
        return;
      }
      if (event.target.closest('[data-cv-filter-open]')) {
        openPanel({ key: 'filters', title: L('m_0d8247840db54d', 'Filters'), icon: 'fa-sliders', render: (body) => {
          body.innerHTML = `<div class="cv-panel-pad"><div class="cv-filter-block" data-cv-filters-sheet></div></div>`;
          patch(body.querySelector('[data-cv-filters-sheet]'), filterHtml());
          enhancePills(body.querySelector('[data-cv-filters-sheet]'));
          const onSheetClick = (clickEvent) => { onFilterClick(clickEvent); };
          body.addEventListener('change', onFilterChange);
          body.addEventListener('click', onSheetClick);
          return { destroy(){ body.removeEventListener('change', onFilterChange); body.removeEventListener('click', onSheetClick); body.innerHTML = ''; } };
        } });
        return;
      }
      if (event.target.closest('[data-cv-team-open]')) {
        if (S.panel?.key === 'team') { closePanel(); return; }
        openTeamPanel();
        return;
      }
      if (event.target.closest('[data-cv-lists]')) {
        if (S.panel?.key === 'lists') { closePanel(); return; }
        if (S.current?.door?.id) closePanel(); // takes the door out of the route too
        openListsPanel();
        return;
      }
      if (event.target.closest('[data-cv-dl-next]')) { goNextDoor(); return; }
      if (event.target.closest('[data-cv-dl-leave]')) { leaveDoorList(); return; }
      if (event.target.closest('[data-cv-territories]')) { if (S.panel?.key === 'territories') closePanel(); else openTerritoryList(); return; }
      if (event.target.closest('[data-cv-settings],[data-cv-status-settings]')) { openSettings(); return; }
      if (event.target.closest('[data-cv-draw-undo]')) { S.map.undoDrawPoint(); return; }
      const overlapToggle = event.target.closest('[data-cv-draw-overlap]');
      if (overlapToggle) { S.map.setDrawOverlap?.(overlapToggle.checked); return; }
      if (event.target.closest('[data-cv-draw-cancel]')) { finishDrawing(false); return; }
      if (event.target.closest('[data-cv-draw-done]')) { finishDrawing(true); return; }
    }
    /** Phone sheets (Team, Lists) live outside the app's root: their clicks come here. */
    function onDocumentClick(event){
      if (root.contains(event.target) || !S.panel?.win || !S.panel.element.contains(event.target)) return;
      if (S.panel.key === 'team' || S.panel.key === 'lists') onPaneClick(event);
    }
    document.addEventListener('click', onDocumentClick);
    function onListHover(event){
      const row = event.target.closest?.('.cv-row[data-door]');
      setHot(row ? row.dataset.door : '', 'list');
    }
    $('[data-cv-list]').addEventListener('mouseover', onListHover);
    $('[data-cv-list]').addEventListener('mouseleave', () => setHot('', 'list'));
    root.addEventListener('click', onClick);
    root.addEventListener('change', onFilterChange);

    start().finally(() => markReady());

    return {
      root,
      state: S,
      openDoorList: (id) => openDoorList(id),
      leaveDoorList: () => leaveDoorList(),
      show(){ S.shown = true; startLocation(); },
      hide(){ S.shown = false; stopLocation(); setFollowing(false); },
      destroy(){
        if (S.destroyed) return;
        S.destroyed = true;
        S.releasePhoneSearch?.();
        document.removeEventListener('keydown', onDrawKey, true);
        clearTimeout(S.areaTimer);
        S.areaAbort?.abort();
        stopLocation();
        closePanel({ quiet: true });
        S.unsubscribe?.();
        S.unroute?.();
        document.removeEventListener('visibilitychange', onVisibility);
        document.removeEventListener('click', onDocumentClick);
        window.removeEventListener('resize', onResize);
        window.removeEventListener('fm:assistant:dock-column', syncInsets);
        clearTimeout(S.cameraTimer);
        finishClosing();
        window.removeEventListener('fm:canvassing:open-door-list', onOpenListEvent);
        window.removeEventListener('fm:calendar:refresh', onCalendarRefresh);
        window.removeEventListener('fm:canvassing:settings', onSettings);
        clearTimeout(S.appointmentTimer);
        root.removeEventListener('click', onClick);
        root.removeEventListener('change', onFilterChange);
        S.storms?.destroy();
        S.map?.destroy();
        root.remove();
      }
    };
  }

  // For tests and the sibling issues: the open app's state, read-only use.
  NS.app = () => instance;
  /** Opens a door-knocking list in list mode: in the open app, else by going to the tab with the list in the route. */
  NS.openDoorList = (id) => {
    const listId = String(id || '').trim();
    if (!listId) return Promise.resolve(false);
    if (instance) return instance.openDoorList(listId);
    window.Portal?.navigation?.navigate?.({ tab: 'canvassing', door_list: listId }, { source: 'door-knocking-list', ownedKeys: ['door_list'] });
    return Promise.resolve(true);
  };

  if (!runtime?.registerApp) return;
  runtime.registerApp({
    id: 'portal.canvassing', package: 'canvassing', kind: 'portal_tab',
    title: (globalThis.PlatformLanguage?.text("canvassing","m_88f66f0b968bb2","Canvassing") ?? "Canvassing"), label: (globalThis.PlatformLanguage?.text("canvassing","m_88f66f0b968bb2","Canvassing") ?? "Canvassing"), icon: 'fa-map-location-dot', order: 55,
    surfaces: ['portal_tab'], regions: ['main'], visible: true, fullBleed: true,
    access: { capability: 'canvassing.app' },
    mount,
    onShow(){ instance?.show(); },
    onHide(){ instance?.hide(); }
  });
})();
