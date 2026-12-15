/* libraries/apps/canvassing/app.js
 * The Canvassing app (portal.canvassing; docs/architecture/canvassing.md, "The browser").
 *
 * The apps manifest declares the tab (initialAppDefinitions) and this file registers its mount, so the tab exists
 * while the app is offered (its welcome shows in More apps) and nothing here runs at page start: the file waits in
 * lazy-files.json and loads, with map-layer.js, knock-sheet.js, territories.js, settings.js and the API client, on
 * the first open. Nothing is asked of the server until then.
 *
 * Phone (≤820px): a full-screen Google map with floating controls, the person's location (only while the tab is
 * seen), a strip with today's numbers, and the door's bottom sheet (window manager mobileSheet). Desktop: filters,
 * today and the doors in view beside the map, the same sheet as a side panel. Doors are read for the area in view
 * (GET /doors?bbox=) when the map settles and patched by id and revision; realtime `canvassing.changed` re-reads
 * the doors it names. Nothing polls.
 *
 * Door-knocking lists (canvassing/lists.ts): the Lists button shows the person's lists (GET /door-lists?mine=1) with
 * their progress; picking one (or opening /portal/?tab=canvassing&door_list=<id>, or the `fm:canvassing:open-door-list`
 * event, or FirstMateCanvassing.openDoorList(id)) enters list mode: the map fits the list's doors and marks them
 * (to knock, knocked, skipped), a bar shows the progress and Next door walks the list in order, and a knock sends the
 * list's id and ticks the door off at once. Realtime `canvassing.changed` naming the list re-reads it and patches the
 * pins, the bar and the rows.
 */
(function(){
  const fmtText = (text, vars) => String(text).replace(/\{(\w+)\}/g, (match, name) => vars && vars[name] != null ? String(vars[name]) : match);
  const runtime = window.FirstMateEmbeddableApps;
  const NS = window.FirstMateCanvassing = window.FirstMateCanvassing || {};
  const STYLE_REV = '20261215-dl';
  const SCRIPT_SRC = document.currentScript?.src || '';
  const PHONE = '(max-width: 820px)';
  const MIN_DOOR_ZOOM = 11;
  const AREA_DEBOUNCE_MS = 350;
  const FIX_MAX_AGE_MS = 120000;

  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeColor = (value) => /^#[0-9a-f]{3,8}$/i.test(String(value || '')) ? String(value) : '#94a3b8';
  const safeIcon = (value) => /^fa-[a-z0-9-]{1,40}$/.test(String(value || '')) ? String(value) : 'fa-circle';
  const isPhone = () => !!window.matchMedia?.(PHONE)?.matches;
  const toast = (title, body, ok = true) => window.Portal?.ui?.showToast?.(title, body || '', ok);
  const ask = async (text) => !!(await window.confirm(text));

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
      filters: { outcome: '', user: '', territory_id: '', due: false, since: '' },
      today: null, map: null, panel: null, current: null, areaTimer: 0, areaAbort: null, areaSeq: 0,
      truncated: false, zoomedOut: true, watchId: null, fix: null, following: false, centredOnce: false,
      shown: true, unsubscribe: null, unroute: null, destroyed: false, mapType: 'roadmap', drawing: null,
      lists: [], listsLoaded: false, dl: null, dlOpening: '', dlSeq: 0, dlBusy: false, started: false, ready: null
    };
    let markReady = () => {};
    S.ready = new Promise((resolve) => { markReady = resolve; });
    const root = document.createElement('div');
    root.className = 'cv-app';
    root.innerHTML = `
      <aside class="cv-side" aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_82512d9190bc98","Doors in view") ?? "Doors in view"))}">
        <div class="cv-today" data-cv-today></div>
        <div class="cv-filters" data-cv-filters></div>
        <div class="cv-list-head" data-cv-count></div>
        <ul class="cv-list" data-cv-list></ul>
      </aside>
      <section class="cv-map">
        <div class="cv-map-host" data-cv-map></div>
        <div class="cv-float cv-float-top">
          <label class="cv-search"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input data-cv-search type="search" placeholder="${esc((globalThis.PlatformLanguage?.text("canvassing","m_b8cf20a8534aaa","Search an address") ?? "Search an address"))}" autocomplete="off" enterkeyhint="search"></label>
          <button type="button" class="cv-fab cv-phone-only" data-cv-filter-open aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_0d8247840db54d","Filters") ?? "Filters"))}"><i class="fas fa-sliders" aria-hidden="true"></i><span class="cv-fab-dot" data-cv-filter-dot hidden></span></button>
        </div>
        <div class="cv-float cv-float-right">
          <button type="button" class="cv-fab" data-cv-lists hidden aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","dl_lists","Door-knocking lists") ?? "Door-knocking lists"))}"><i class="fas fa-route" aria-hidden="true"></i><span class="cv-fab-badge" data-cv-lists-badge hidden></span></button>
          <button type="button" class="cv-fab" data-cv-maptype aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_4e79abf4cb5e17","Satellite") ?? "Satellite"))}"><i class="fas fa-satellite" aria-hidden="true"></i></button>
          <button type="button" class="cv-fab" data-cv-territories hidden aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_60e5f7c5fefef2","Territories") ?? "Territories"))}"><i class="fas fa-draw-polygon" aria-hidden="true"></i></button>
          <button type="button" class="cv-fab" data-cv-settings hidden aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_141bec1a8f993b","Canvassing settings") ?? "Canvassing settings"))}"><i class="fas fa-gear" aria-hidden="true"></i></button>
        </div>
        <button type="button" class="cv-fab cv-locate" data-cv-locate aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_eb2eb50a585898","Show where I am") ?? "Show where I am"))}"><i class="fas fa-location-crosshairs" aria-hidden="true"></i></button>
        <div class="cv-today cv-today-float cv-phone-only" data-cv-today-phone></div>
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
          <div class="cv-row-actions">
            <button type="button" class="cv-btn" data-cv-draw-undo>${esc((globalThis.PlatformLanguage?.text("canvassing","m_2d9479a26b766c","Undo point") ?? "Undo point"))}</button>
            <button type="button" class="cv-btn" data-cv-draw-cancel>${esc((globalThis.PlatformLanguage?.text("canvassing","m_cbef679b21abb4","Cancel") ?? "Cancel"))}</button>
            <button type="button" class="cv-btn cv-btn-primary" data-cv-draw-done disabled>${esc((globalThis.PlatformLanguage?.text("canvassing","m_8cb6b086a0e69c","Done") ?? "Done"))}</button>
          </div>
        </div>
      </section>
      <aside class="cv-panel" data-cv-panel hidden>
        <header class="cv-panel-head"><h2 data-cv-panel-title></h2><button type="button" class="cv-icon-btn" data-cv-panel-close aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_3742924668fb10","Close") ?? "Close"))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></header>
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
        onIdle: () => scheduleArea(),
        onTapMap: (point) => openDraft(point),
        onTapDoor: (id) => openDoorById(id)
      });
      const ok = await S.map.ready;
      if (S.destroyed) return;
      if (!ok) { status((globalThis.PlatformLanguage?.text("canvassing","m_6de59f6f988872","The map could not load. Check your connection and try again.") ?? "The map could not load. Check your connection and try again.")); return; }
      setStatus('');
      S.map.setOutcomes(S.outcomes);
      S.map.map().addListener('dragstart', () => setFollowing(false));
      bindSearch();
      renderFilters();
      renderToday();
      await loadTerritories();
      loadLists();
      if (!S.enabled) status((globalThis.PlatformLanguage?.text("canvassing","m_9f7bcee071d524","Canvassing is off in this branch.") ?? "Canvassing is off in this branch."), S.you.can_configure ? (globalThis.PlatformLanguage?.text("canvassing","m_5f27eab5c78bdb","Turn it on in Canvassing settings.") ?? "Turn it on in Canvassing settings.") : '');
      startLocation();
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
      S.map?.setOutcomes(S.outcomes);
    }

    async function loadTeam(){
      try {
        const result = await api.team.list(S.org, { branchId: S.branch });
        S.team = Array.isArray(result?.people) ? result.people : [];
        S.people = new Map(S.team.map((person) => [String(person.user_id), person]));
      } catch { S.team = []; }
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
      const zoom = S.map.map()?.getZoom?.() || 0;
      if (!box) return;
      S.zoomedOut = zoom < MIN_DOOR_ZOOM;
      const listed = listDoorIds();
      if (S.zoomedOut) {
        S.areaAbort?.abort();
        for (const id of [...S.doors.keys()]) if (!listed.has(id)) S.doors.delete(id);
        S.map.retainDoors(listed);
        S.truncated = false;
        renderList();
        return;
      }
      S.areaAbort?.abort();
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      S.areaAbort = controller;
      const seq = ++S.areaSeq;
      const filters = {};
      if (S.filters.outcome) filters.outcome = S.filters.outcome;
      if (S.filters.user) filters.user = S.filters.user;
      if (S.filters.territory_id) filters.territory_id = S.filters.territory_id;
      if (S.filters.due) filters.due = 1;
      if (S.filters.since) filters.since = sinceDate(S.filters.since);
      try {
        const result = await api.doors.list(S.org, box, filters, { branchId: S.branch, signal: controller?.signal });
        if (seq !== S.areaSeq || S.destroyed) return;
        const doors = Array.isArray(result?.doors) ? result.doors : [];
        const keep = new Set([...doors.map((door) => String(door.id)), ...listDoorIds()]);
        if (S.current?.door?.id) keep.add(String(S.current.door.id));
        for (const id of [...S.doors.keys()]) if (!keep.has(id)) S.doors.delete(id);
        mergeDoors(doors);
        S.map.retainDoors(keep);
        S.truncated = result?.truncated === true;
        renderList();
      } catch (error) {
        if (error?.name === 'AbortError') return;
        if (seq === S.areaSeq) toast((globalThis.PlatformLanguage?.text("canvassing","m_62999c6f0c0dd5","Doors could not load") ?? "Doors could not load"), error.message, false);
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

    /** Merge doors by id and revision; returns the doors that changed. Markers are patched, never all redrawn. */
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
      if (changed.length) S.map?.upsertDoors(changed);
      return changed;
    }

    function matchesFilters(door){
      // The open list's doors stay on the map whatever the filters and the area.
      if (S.dl?.entries.has(String(door?.id || ''))) return true;
      const f = S.filters;
      if (f.outcome && door.outcome_id !== f.outcome) return false;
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
      if (!doorIds.length || S.zoomedOut) return;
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
        if (!door || door.archived_at || !matchesFilters(door)) { if (S.doors.delete(id)) S.map.removeDoor(id); continue; }
        fresh.push(door);
      }
      mergeDoors(fresh);
      renderList();
    }

    /* ---------- Desktop list ---------- */
    const LIST_LIMIT = 200;
    function doorTitle(door){ return door.address || `${Number(door.lat).toFixed(5)}, ${Number(door.lng).toFixed(5)}`; }
    function outcomeOf(id){ return S.outcomes.find((outcome) => String(outcome.id) === String(id || '')) || null; }
    /** Patches the side list's rows by door id: a row is rebuilt only when its signature changed. */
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

    function renderList(){
      if (S.dl) { renderDoorListRows(); return; }
      const count = $('[data-cv-count]');
      const doors = [...S.doors.values()].sort((a, b) => String(b.outcome_at || '').localeCompare(String(a.outcome_at || '')) || doorTitle(a).localeCompare(doorTitle(b)));
      const countText = S.zoomedOut ? (globalThis.PlatformLanguage?.text("canvassing","m_d5e05a3e29656a","Zoom in to see doors.") ?? "Zoom in to see doors.")
        : S.truncated ? ((values) => globalThis.PlatformLanguage?.text("canvassing","m_0ca0ab9563cc0b","Showing the first {count} doors. Zoom in to see them all.",values) ?? fmtText("Showing the first {count} doors. Zoom in to see them all.",values))({ count: doors.length })
        : ((values) => globalThis.PlatformLanguage?.text("canvassing","m_0ce66a3ffd6f60","{count} doors in view",values) ?? fmtText("{count} doors in view",values))({ count: doors.length });
      if (count.textContent !== countText) count.textContent = countText;
      if (isPhone()) return;
      const list = $('[data-cv-list]');
      const shown = doors.slice(0, LIST_LIMIT);
      patchRows(list, shown.map((door) => {
        const id = String(door.id);
        const outcome = outcomeOf(door.outcome_id);
        return {
          id,
          sig: `${door.revision}|${door.outcome_id}|${door.address}|${outcome?.color}|${outcome?.label}|${S.current?.door?.id === door.id}`,
          className: `cv-list-row${S.current?.door?.id === door.id ? ' is-selected' : ''}`,
          html: `<button type="button" data-cv-open-door="${esc(id)}">
            <span class="cv-dot" style="--chip:${door.do_not_knock ? '#991b1b' : safeColor(outcome?.color)}"></span>
            <span class="cv-list-main"><strong>${esc(doorTitle(door))}</strong>
              <span class="cv-meta">${esc([outcome?.label || (globalThis.PlatformLanguage?.text("canvassing","m_88323afe58d91e","Not knocked") ?? "Not knocked"), door.knock_count ? ((values) => globalThis.PlatformLanguage?.text("canvassing","m_6bf0a86ddff07c","{count} knocks",values) ?? fmtText("{count} knocks",values))({ count: door.knock_count }) : '', door.project_id ? (globalThis.PlatformLanguage?.text("canvassing","m_a63709a1d4eb08","Lead") ?? "Lead") : ''].filter(Boolean).join(' · '))}</span></span>
          </button>`
        };
      }));
      if (!shown.length && !list.querySelector('.cv-empty')) list.innerHTML = `<li class="cv-empty">${esc(S.zoomedOut ? (globalThis.PlatformLanguage?.text("canvassing","m_d5e05a3e29656a","Zoom in to see doors.") ?? "Zoom in to see doors.") : (globalThis.PlatformLanguage?.text("canvassing","m_184e05d911a644","No doors here yet. Tap a house on the map to knock it.") ?? "No doors here yet. Tap a house on the map to knock it."))}</li>`;
      else if (shown.length) list.querySelector('.cv-empty')?.remove();
    }

    /* ---------- Filters ---------- */
    function filterHtml(){
      const f = S.filters;
      const option = (value, label, selected) => `<option value="${esc(value)}" ${selected ? 'selected' : ''}>${esc(label)}</option>`;
      return `
        <label class="cv-field"><span>${esc((globalThis.PlatformLanguage?.text("canvassing","m_fc3186dc27cdbe","Outcome") ?? "Outcome"))}</span><select data-cv-filter="outcome">${option('', (globalThis.PlatformLanguage?.text("canvassing","m_b78f9081f7e23f","Any outcome") ?? "Any outcome"), !f.outcome)}${S.outcomes.map((o) => option(o.id, o.label, f.outcome === o.id)).join('')}</select></label>
        <label class="cv-field"><span>${esc((globalThis.PlatformLanguage?.text("canvassing","m_a74884fbc706f0","Rep") ?? "Rep"))}</span><select data-cv-filter="user">${option('', (globalThis.PlatformLanguage?.text("canvassing","m_ba4c0181dbbab5","Everyone") ?? "Everyone"), !f.user)}${S.team.map((p) => option(p.user_id, p.name || p.user_id, f.user === String(p.user_id))).join('')}</select></label>
        <label class="cv-field"><span>${esc((globalThis.PlatformLanguage?.text("canvassing","m_a8a41e5daf08ea","Territory") ?? "Territory"))}</span><select data-cv-filter="territory_id">${option('', (globalThis.PlatformLanguage?.text("canvassing","m_d082ebb4dce65d","Any territory") ?? "Any territory"), !f.territory_id)}${S.territories.filter((t) => t.status !== 'archived').map((t) => option(t.id, t.name || (globalThis.PlatformLanguage?.text("canvassing","m_1a45d4feab18fa","Untitled territory") ?? "Untitled territory"), f.territory_id === String(t.id))).join('')}</select></label>
        <label class="cv-field"><span>${esc((globalThis.PlatformLanguage?.text("canvassing","m_440e83d5c8316b","Last knocked") ?? "Last knocked"))}</span><select data-cv-filter="since">${option('', (globalThis.PlatformLanguage?.text("canvassing","m_f57025acd22a28","Any time") ?? "Any time"), !f.since)}${option('today', (globalThis.PlatformLanguage?.text("canvassing","m_23929ba4ba84dd","Today") ?? "Today"), f.since === 'today')}${option('week', (globalThis.PlatformLanguage?.text("canvassing","m_c1e4d1e5a02b34","Last 7 days") ?? "Last 7 days"), f.since === 'week')}${option('month', (globalThis.PlatformLanguage?.text("canvassing","m_f7935277bb452f","Last 30 days") ?? "Last 30 days"), f.since === 'month')}</select></label>
        <label class="cv-check"><input type="checkbox" data-cv-filter="due" ${f.due ? 'checked' : ''}><span>${esc((globalThis.PlatformLanguage?.text("canvassing","m_641846ca137554","Revisit due") ?? "Revisit due"))}</span></label>`;
    }
    function renderFilters(){
      const host = $('[data-cv-filters]');
      const html = filterHtml();
      if (host.dataset.html !== html) { host.dataset.html = html; host.innerHTML = html; }
      const active = Object.values(S.filters).some(Boolean);
      $('[data-cv-filter-dot]').hidden = !active;
    }
    function onFilterChange(event){
      const input = event.target.closest('[data-cv-filter]');
      if (!input) return;
      const key = input.dataset.cvFilter;
      S.filters[key] = input.type === 'checkbox' ? input.checked : input.value;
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
        ['doors', (globalThis.PlatformLanguage?.text("canvassing","m_8ae2e9a6cede9b","Doors") ?? "Doors"), 'fa-door-closed'],
        ['conversations', (globalThis.PlatformLanguage?.text("canvassing","m_3b98e0aa5ece6e","Talks") ?? "Talks"), 'fa-comments'],
        ['appointments', (globalThis.PlatformLanguage?.text("canvassing","m_b8bf208aedd013","Appts") ?? "Appts"), 'fa-calendar-check']
      ].map(([key, label, icon]) => `<div class="cv-stat" data-cv-stat="${key}"><i class="fas ${icon}" aria-hidden="true"></i><strong>${Number(S.today[key] || 0)}</strong><span>${esc(label)}</span></div>`).join('');
      const label = `<div class="cv-today-label">${esc((globalThis.PlatformLanguage?.text("canvassing","m_23929ba4ba84dd","Today") ?? "Today"))}</div>`;
      for (const el of [$('[data-cv-today]'), $('[data-cv-today-phone]')]) if (el.dataset.html !== html) { el.dataset.html = html; el.innerHTML = label + html; }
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
    function bindSearch(){
      const input = $('[data-cv-search]');
      const places = window.google?.maps?.places;
      if (places?.Autocomplete) {
        try {
          const auto = new places.Autocomplete(input, { fields: ['geometry', 'formatted_address', 'place_id'], types: ['address'] });
          auto.addListener('place_changed', () => {
            const place = auto.getPlace();
            const location = place?.geometry?.location;
            if (location) S.map.panTo({ lat: location.lat(), lng: location.lng() }, 19);
          });
        } catch {}
      }
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || !input.value.trim()) return;
        event.preventDefault();
        geocoder()?.geocode({ address: input.value.trim() }, (results, code) => {
          const location = code === 'OK' ? results?.[0]?.geometry?.location : null;
          if (location) { S.map.panTo({ lat: location.lat(), lng: location.lng() }, 19); input.blur(); }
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
    function openPanel({ key, title, render, onClose }){
      closePanel({ quiet: true });
      const phone = isPhone() && !!window.FirstMateWindows?.attach;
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
        element = $('[data-cv-panel]');
        $('[data-cv-panel-title]').textContent = title;
        body = $('[data-cv-panel-body]');
        element.hidden = false;
        root.classList.add('has-panel');
      }
      const panel = { key, element, body, win, onClose, handle: null };
      S.panel = panel;
      panel.handle = render(body) || null;
      return panel;
    }

    function closePanel(options = {}){
      const panel = S.panel;
      if (!panel) return;
      S.panel = null;
      panel.handle?.destroy?.();
      if (panel.win) { panel.win.setVisible?.(false); panel.win.destroy?.(); panel.element.remove(); }
      else { panel.element.hidden = true; panel.body.innerHTML = ''; root.classList.remove('has-panel'); }
      panel.onClose?.(options);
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
        listEntry: listEntryFor(current.door?.id), listBusy: S.dlBusy, onListEntry: setListEntryState,
        onNextDoor: goNextDoor, hasNextDoor: !!(S.dl && nextPendingId())
      };
    }

    function openDoorPanel(door, options = {}){
      // Close what is open first: its onClose clears S.current.
      closePanel({ quiet: true });
      S.current = { door, knocks: [], knocksLoaded: !door.id };
      S.map.select(door.id || '');
      openPanel({
        key: `door:${door.id || 'new'}`,
        title: door.id ? (globalThis.PlatformLanguage?.text("canvassing","m_46d0d436a9d811","Door") ?? "Door") : (globalThis.PlatformLanguage?.text("canvassing","m_66d8a4b428767b","New door") ?? "New door"),
        render: (body) => { S.current.sheet = NS.KnockSheet.render(body, sheetContext()); return S.current.sheet; },
        onClose: (closeOptions) => {
          const wasId = S.current?.door?.id;
          S.current = null;
          S.map?.select('');
          renderList();
          if (wasId && !closeOptions.quiet && !closeOptions.fromRoute && !window.Portal?.navigation?.applying) {
            window.Portal?.navigation?.backOrClose?.(['door'], { door: null }, { source: 'canvassing-door-close' });
          }
        }
      });
      if (door.id && !options.fromRoute) window.Portal?.navigation?.push?.({ tab: 'canvassing', door: door.id }, { source: 'canvassing-door-open', ownedKeys: ['door'] });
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
        S.current.knocksLoaded = true;
        S.current.sheet?.update(sheetContext());
        if (options.pan) S.map.panTo(result.door, 18);
      } catch (error) {
        toast((globalThis.PlatformLanguage?.text("canvassing","m_9c4f1b041d6fcf","The door could not load") ?? "The door could not load"), error.message, false);
      }
    }

    function openDraft(point){
      if (S.drawing || !S.enabled) return;
      const draft = { lat: point.lat, lng: point.lng, address: '', place_id: '', locating: true };
      openDoorPanel(draft);
      geocoder()?.geocode({ location: point }, (results, code) => {
        if (S.current?.door !== draft) return;
        const best = code === 'OK' ? (results || []).find((r) => (r.types || []).some((t) => t === 'street_address' || t === 'premise' || t === 'subpremise')) || results?.[0] : null;
        draft.locating = false;
        if (best) { draft.address = best.formatted_address || ''; draft.place_id = best.place_id || ''; }
        S.current.sheet?.update(sheetContext());
      });
      if (!geocoder()) { draft.locating = false; S.current.sheet?.update(sheetContext()); }
    }

    function applyRoute(route = {}, context = {}){
      if (route.tab && route.tab !== 'canvassing') return;
      const listId = route.door_list ? String(route.door_list) : '';
      if (listId && listId !== S.dl?.id) openDoorList(listId, { fromRoute: true });
      else if (!listId && S.dl && context?.applying) leaveDoorList({ fromRoute: true });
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
          const result = await NS.setAppointment(door, { outcome, details, branchId: S.branch });
          const doorId = result?.door?.id || door.id;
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
          mergeDoors([saved]);
          markListKnocked(saved.id, result.knock);
          if (S.current === current) {
            const wasNew = !current.door.id;
            current.door = saved;
            current.knocksLoaded = true;
            if (result.knock && !result.duplicate && !current.knocks.some((k) => k.id === result.knock.id)) current.knocks = [result.knock, ...current.knocks];
            S.map.select(saved.id);
            if (wasNew) {
              S.panel.key = `door:${saved.id}`;
              window.Portal?.navigation?.push?.({ tab: 'canvassing', door: saved.id }, { source: 'canvassing-door-open', ownedKeys: ['door'] });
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

    async function loadLists(){
      if (!api.doorLists || S.destroyed) return;
      try {
        const result = await api.doorLists.list(S.org, { mine: true, branchId: S.branch });
        if (S.destroyed) return;
        S.lists = (Array.isArray(result?.lists) ? result.lists : []).filter((list) => list && list.id && list.status !== 'archived');
      } catch { if (!S.listsLoaded) S.lists = []; }
      S.listsLoaded = true;
      if (S.dl) syncOpenListSummary();
      renderListsControl();
      if (S.panel?.key === 'lists') patchListsPanel(S.panel.body);
    }

    /** The Lists button: shown while the person has lists (or one is open), with how many still have doors to knock. */
    function renderListsControl(){
      const button = $('[data-cv-lists]');
      button.hidden = !(S.lists.length || S.dl);
      button.classList.toggle('is-on', !!S.dl);
      const open = S.lists.filter((list) => progressOf(list).remaining > 0).length;
      const badge = $('[data-cv-lists-badge]');
      badge.hidden = !open;
      if (badge.textContent !== String(open)) badge.textContent = String(open);
    }

    function openListsPanel(){
      const onPanelClick = (event) => {
        const row = event.target.closest('[data-cv-dl-open]');
        if (row) openDoorList(row.dataset.cvDlOpen);
      };
      openPanel({
        key: 'lists',
        title: (globalThis.PlatformLanguage?.text("canvassing","dl_lists","Door-knocking lists") ?? "Door-knocking lists"),
        render: (body) => {
          body.innerHTML = `<div class="cv-panel-pad"><ul class="cv-dl-lists" data-cv-dl-lists></ul></div>`;
          body.addEventListener('click', onPanelClick);
          patchListsPanel(body);
          loadLists();
          return { destroy(){ body.removeEventListener('click', onPanelClick); body.innerHTML = ''; } };
        }
      });
    }

    /** The lists in the panel, patched row by row. */
    function patchListsPanel(body){
      const host = body?.querySelector('[data-cv-dl-lists]');
      if (!host) return;
      const items = S.lists.map((list) => {
        const progress = S.dl?.id === list.id ? openListProgress() : progressOf(list);
        const share = progress.total ? progress.knocked / progress.total : 0;
        const meta = [dayText(list.scheduled_on), progress.remaining ? ((values) => globalThis.PlatformLanguage?.text("canvassing","dl_left","{count} left",values) ?? fmtText("{count} left",values))({ count: progress.remaining }) : (globalThis.PlatformLanguage?.text("canvassing","dl_done","Done") ?? "Done")].filter(Boolean).join(' · ');
        const active = S.dl?.id === list.id;
        return {
          id: String(list.id),
          sig: `${list.name}|${list.scheduled_on}|${progress.total}|${progress.knocked}|${progress.skipped}|${progress.remaining}|${active}`,
          html: `<button type="button" class="cv-dl-row${active ? ' is-active' : ''}" data-cv-dl-open="${esc(list.id)}">
            <span class="cv-dl-row-top"><strong>${esc(list.name || (globalThis.PlatformLanguage?.text("canvassing","dl_untitled","Door-knocking list") ?? "Door-knocking list"))}</strong><span class="cv-meta">${esc(meta)}</span></span>
            <span class="cv-progress" aria-hidden="true"><span style="--p:${share.toFixed(3)}"></span></span>
            <span class="cv-meta">${esc(knockedText(progress))}${progress.skipped ? ` · ${esc(((values) => globalThis.PlatformLanguage?.text("canvassing","dl_skipped_count","{count} skipped",values) ?? fmtText("{count} skipped",values))({ count: progress.skipped }))}` : ''}</span>
          </button>`
        };
      });
      const rows = new Map([...host.children].filter((li) => li.dataset.dlId).map((li) => [li.dataset.dlId, li]));
      let before = host.firstElementChild;
      for (const item of items) {
        let li = rows.get(item.id);
        rows.delete(item.id);
        if (!li) { li = document.createElement('li'); li.dataset.dlId = item.id; }
        if (li.dataset.sig !== item.sig) { li.dataset.sig = item.sig; li.innerHTML = item.html; }
        if (li !== before) host.insertBefore(li, before);
        before = li.nextElementSibling;
      }
      for (const li of rows.values()) li.remove();
      const emptyText = items.length ? '' : S.listsLoaded ? (globalThis.PlatformLanguage?.text("canvassing","dl_none","No door-knocking lists for you yet.") ?? "No door-knocking lists for you yet.") : (globalThis.PlatformLanguage?.text("canvassing","m_d2da77452877dd","Loading…") ?? "Loading…");
      let empty = host.querySelector('.cv-empty');
      if (!emptyText) empty?.remove();
      else {
        if (!empty) { empty = document.createElement('li'); empty.className = 'cv-empty'; host.appendChild(empty); }
        if (empty.textContent !== emptyText) empty.textContent = emptyText;
      }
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

    /** Side list in list mode: the list's doors in walking order with their state. */
    function renderDoorListRows(){
      const dl = S.dl;
      const progress = openListProgress();
      const count = $('[data-cv-count]');
      const countText = `${dl.list?.name || ''} · ${knockedText(progress)}`;
      if (count.textContent !== countText) count.textContent = countText;
      if (isPhone()) return;
      const list = $('[data-cv-list]');
      list.querySelector('.cv-empty')?.remove();
      patchRows(list, dl.order.slice(0, 1000).map((id, index) => {
        const entry = dl.entries.get(id);
        const door = listDoor(id);
        const outcome = outcomeOf(door?.outcome_id);
        const selected = String(S.current?.door?.id || '') === id;
        const stateText = entry.state === 'knocked' ? (outcome?.label || (globalThis.PlatformLanguage?.text("canvassing","dl_state_knocked","Knocked") ?? "Knocked"))
          : entry.state === 'skipped' ? (globalThis.PlatformLanguage?.text("canvassing","dl_state_skipped","Skipped") ?? "Skipped")
          : (globalThis.PlatformLanguage?.text("canvassing","dl_state_pending","To knock") ?? "To knock");
        const title = entry.label || (door ? doorTitle(door) : '');
        return {
          id,
          sig: `L|${index}|${entry.state}|${entry.label}|${door?.revision}|${door?.outcome_id}|${door?.address}|${outcome?.label}|${selected}`,
          className: `cv-list-row cv-dl-door is-${entry.state}${selected ? ' is-selected' : ''}`,
          html: `<button type="button" data-cv-open-door="${esc(id)}" ${door ? '' : 'disabled'}>
            <span class="cv-dl-n is-${esc(entry.state)}">${entry.state === 'knocked' ? '<i class="fas fa-check" aria-hidden="true"></i>' : index + 1}</span>
            <span class="cv-list-main"><strong>${esc(title)}</strong>
              <span class="cv-meta">${esc([entry.label && door?.address ? door.address : '', stateText].filter(Boolean).join(' · '))}</span></span>
          </button>`
        };
      }));
      if (!dl.order.length) list.insertAdjacentHTML('beforeend', `<li class="cv-empty">${esc((globalThis.PlatformLanguage?.text("canvassing","dl_empty","No doors on this list.") ?? "No doors on this list."))}</li>`);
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
        render: (body) => NS.Territories.list(body, {
          territories: S.territories,
          onNew: () => startDrawing(null),
          onEdit: (id) => { const t = S.territories.find((x) => String(x.id) === String(id)); if (t) openTerritoryEditor(t); },
          onFocus: (id) => { const t = S.territories.find((x) => String(x.id) === String(id)); if (t) S.map.fitPoints((t.polygon || []).map(([lat, lng]) => ({ lat, lng }))); }
        })
      });
    }

    function openTerritoryEditor(territory){
      openPanel({
        key: `territory:${territory.id || 'new'}`,
        title: territory.id ? (globalThis.PlatformLanguage?.text("canvassing","m_640c525d2de9d5","Edit territory") ?? "Edit territory") : (globalThis.PlatformLanguage?.text("canvassing","m_7b2d8d36994435","New territory") ?? "New territory"),
        render: (body) => NS.Territories.editor(body, {
          territory, people: S.team,
          onCancel: () => openTerritoryList(),
          onRedraw: () => startDrawing(territory),
          onArchive: async () => {
            if (!(await ask((globalThis.PlatformLanguage?.text("canvassing","m_1e221eaff3a55d","Archive this territory?") ?? "Archive this territory?")))) return;
            try { await api.territories.archive(S.org, territory.id, { branchId: S.branch }); toast((globalThis.PlatformLanguage?.text("canvassing","m_1a8bc5a78f6227","Territory archived") ?? "Territory archived"), territory.name || '', true); await loadTerritories(); openTerritoryList(); }
            catch (error) { toast((globalThis.PlatformLanguage?.text("canvassing","m_a7dddc24549c0a","The territory was not archived") ?? "The territory was not archived"), error.message, false); }
          },
          onSave: async (payload) => {
            if (!payload.name) { toast((globalThis.PlatformLanguage?.text("canvassing","m_981799df06d733","Name the territory") ?? "Name the territory"), '', false); return; }
            if ((payload.polygon || []).length < 3) { toast((globalThis.PlatformLanguage?.text("canvassing","m_5aa2d6211e76ab","Draw the outline first") ?? "Draw the outline first"), (globalThis.PlatformLanguage?.text("canvassing","m_2fff13a77d295a","Tap at least three corners on the map.") ?? "Tap at least three corners on the map."), false); return; }
            try {
              if (territory.id) await api.territories.patch(S.org, territory.id, { ...payload, expected_revision: territory.revision }, { branchId: S.branch });
              else await api.territories.create(S.org, payload, { branchId: S.branch });
              toast((globalThis.PlatformLanguage?.text("canvassing","m_7ff891ef03ea33","Territory saved") ?? "Territory saved"), payload.name, true);
              await loadTerritories();
              openTerritoryList();
            } catch (error) { toast((globalThis.PlatformLanguage?.text("canvassing","m_e04e3d740d0f52","The territory was not saved") ?? "The territory was not saved"), error.message, false); }
          }
        })
      });
    }

    function startDrawing(territory){
      closePanel({ quiet: true });
      const draft = { ...(territory || { kind: 'turf', color: NS.Territories.COLORS[0], assignee_refs: [] }) };
      S.drawing = draft;
      const bar = $('[data-cv-draw]');
      bar.hidden = false;
      root.classList.add('is-drawing');
      const update = (points) => {
        $('[data-cv-draw-text]').textContent = points.length < 3 ? ((values) => globalThis.PlatformLanguage?.text("canvassing","m_4dac9aa607bf73","Tap the corners of the territory on the map ({count} so far).",values) ?? fmtText("Tap the corners of the territory on the map ({count} so far).",values))({ count: points.length }) : ((values) => globalThis.PlatformLanguage?.text("canvassing","m_c0ff36ed45ac3c","{count} corners. Tap Done when the outline is closed.",values) ?? fmtText("{count} corners. Tap Done when the outline is closed.",values))({ count: points.length });
        $('[data-cv-draw-done]').disabled = points.length < 3;
      };
      S.map.startDrawing([], update);
    }
    function finishDrawing(save){
      const draft = S.drawing;
      if (!draft) return;
      const points = S.map.stopDrawing();
      S.drawing = null;
      $('[data-cv-draw]').hidden = true;
      root.classList.remove('is-drawing');
      if (!save) { if (draft.id) openTerritoryEditor(draft); else openTerritoryList(); return; }
      openTerritoryEditor({ ...draft, polygon: points.map((p) => [Number(p.lat.toFixed(7)), Number(p.lng.toFixed(7))]) });
    }

    /* ---------- Settings ---------- */
    function openSettings(){
      openPanel({
        key: 'settings',
        title: (globalThis.PlatformLanguage?.text("canvassing","m_141bec1a8f993b","Canvassing settings") ?? "Canvassing settings"),
        render: (body) => NS.Settings.render(body, {
          outcomes: S.outcomes, enabled: S.enabled,
          onCancel: () => closePanel(),
          onSave: async (patch) => {
            try {
              const result = await api.config.save(S.org, patch, { branchId: S.branch });
              applyConfig(result?.outcomes ? { ...S.config, ...result, you: result.you || S.you } : { ...S.config, outcomes: patch.outcomes, settings: { enabled: patch.enabled } });
              renderFilters();
              renderList();
              status(S.enabled ? '' : (globalThis.PlatformLanguage?.text("canvassing","m_9f7bcee071d524","Canvassing is off in this branch.") ?? "Canvassing is off in this branch."));
              if (S.enabled) scheduleArea(0);
              closePanel();
              toast((globalThis.PlatformLanguage?.text("canvassing","m_4fcaedcd5796ec","Canvassing settings saved") ?? "Canvassing settings saved"), '', true);
            } catch (error) { toast((globalThis.PlatformLanguage?.text("canvassing","m_5caaab8ee97371","Settings were not saved") ?? "Settings were not saved"), error.message, false); }
          }
        })
      });
    }

    /* ---------- Controls ---------- */
    function onClick(event){
      const open = event.target.closest('[data-cv-open-door]');
      if (open) { const door = S.doors.get(open.dataset.cvOpenDoor); if (door) { S.map.panTo(door, 18); openDoorById(door.id); } return; }
      if (event.target.closest('[data-cv-panel-close]')) { closePanel(); return; }
      if (event.target.closest('[data-cv-maptype]')) {
        const type = S.map?.setMapType(S.map.mapType() === 'hybrid' ? 'roadmap' : 'hybrid');
        const button = $('[data-cv-maptype]');
        button.classList.toggle('is-on', type === 'hybrid');
        button.querySelector('i').className = `fas ${type === 'hybrid' ? 'fa-map' : 'fa-satellite'}`;
        button.setAttribute('aria-label', type === 'hybrid' ? (globalThis.PlatformLanguage?.text("canvassing","m_9afd0eccc8e530","Map") ?? "Map") : (globalThis.PlatformLanguage?.text("canvassing","m_4e79abf4cb5e17","Satellite") ?? "Satellite"));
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
        openPanel({ key: 'filters', title: (globalThis.PlatformLanguage?.text("canvassing","m_0d8247840db54d","Filters") ?? "Filters"), render: (body) => {
          body.innerHTML = `<div class="cv-panel-pad cv-filters">${filterHtml()}</div>`;
          body.addEventListener('change', onFilterChange);
          return { destroy(){ body.removeEventListener('change', onFilterChange); body.innerHTML = ''; } };
        } });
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
      if (event.target.closest('[data-cv-territories]')) { openTerritoryList(); return; }
      if (event.target.closest('[data-cv-settings],[data-cv-status-settings]')) { openSettings(); return; }
      if (event.target.closest('[data-cv-draw-undo]')) { S.map.undoDrawPoint(); return; }
      if (event.target.closest('[data-cv-draw-cancel]')) { finishDrawing(false); return; }
      if (event.target.closest('[data-cv-draw-done]')) { finishDrawing(true); return; }
    }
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
        clearTimeout(S.areaTimer);
        S.areaAbort?.abort();
        stopLocation();
        closePanel({ quiet: true });
        S.unsubscribe?.();
        S.unroute?.();
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('fm:canvassing:open-door-list', onOpenListEvent);
        root.removeEventListener('click', onClick);
        root.removeEventListener('change', onFilterChange);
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
