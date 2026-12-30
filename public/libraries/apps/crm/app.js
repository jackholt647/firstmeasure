/* public/libraries/apps/crm/app.js
 * The CRM tab (docs/architecture/crm.md, "The CRM app"): saved views of leads, contacts,
 * follow-ups and appointments as lists, boards and an agenda; filters in the one condition
 * contract; the lead drawer; worklists; bulk actions; the funnel; duplicates; sources and
 * CRM settings. It writes nothing of its own: every action goes through an existing writer.
 */
(function(){
  'use strict';
  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;
  const SCRIPT_SRC = document.currentScript?.src || '';

  // ---- Small helpers ------------------------------------------------------------
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  // Catalog text for a key, with {name} placeholders filled from values.
  const L = (key, fallback, values) => {
    const message = globalThis.PlatformLanguage?.text?.('crm', key, fallback, values) ?? fallback;
    return values ? String(message).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : message;
  };
  const term = (key, fallback) => (key && globalThis.PlatformTerminology?.get?.(key, fallback)) || fallback;
  const api = () => window.PlatformAPI?.crm;
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
  const money = (cents) => Number.isFinite(Number(cents)) && Number(cents) ? (Number(cents) / 100).toLocaleString(undefined, { style:'currency', currency:'USD', maximumFractionDigits:0 }) : '';
  const initials = (name) => text(name).split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';
  const DAY = 86400000;
  // The phone layout (crm.css, "Phone width"): sheets instead of popovers, icons instead of labels.
  const phone = () => window.matchMedia?.('(max-width: 820px)').matches === true;
  /**
   * An (i) holding a heading's or a field's explanation, so settings are not paragraphs of text (FM-494). Hover
   * shows it on a desktop; a tap opens and closes it (onTip). It hangs from the left edge of its `.crm-tip-host`,
   * never centred on the icon, so it cannot run past the panel on a phone.
   */
  /** A panel's intro (Sources, Duplicates): an (i) at the right under the title, its tip hanging from the right (FM-493). */
  const introTip = (tip) => `<div class="crm-intro crm-tip-host">${infoTip(tip)}</div>`;
  const infoTip = (tip) => text(tip) ? `<button type="button" class="crm-hint" data-crm-tip aria-expanded="false" aria-label="${esc(tip)}"><i class="fas fa-circle-info" aria-hidden="true"></i><span class="crm-hint-tip" role="tooltip">${esc(tip)}</span></button>` : '';
  /** The magic tag on a view the assistant made (FM-551). */
  const aiTag = (view) => view?.definition?.origin === 'ai' ? `<i class="fas fa-wand-magic-sparkles crm-ai-tag" title="${esc(L('ai_made', 'Made by the AI'))}" aria-label="${esc(L('ai_made', 'Made by the AI'))}" role="img"></i>` : '';
  /** A time relative to now, by calendar day: "12 min ago", "Today 3:00 PM", "Tomorrow 9:30 AM", "3 days ago". */
  function when(value){
    const t = Date.parse(text(value)); if (!Number.isFinite(t)) return '';
    const now = Date.now(), mins = Math.round((t - now) / 60000);
    if (Math.abs(mins) < 1) return L('just_now', 'Just now');
    if (Math.abs(mins) < 60) return mins > 0 ? L('in_minutes', 'in {n} min', { n: mins }) : L('minutes_ago', '{n} min ago', { n: -mins });
    const dayOf = (ms) => { const d = new Date(ms); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY); };
    const days = dayOf(t) - dayOf(now), at = new Date(t).toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' });
    if (days === 0) return t > now ? L('today_at', 'Today {time}', { time: at }) : L('hours_ago', '{n} h ago', { n: Math.max(1, Math.round((now - t) / 3_600_000)) });
    if (days === 1) return L('tomorrow_at', 'Tomorrow {time}', { time: at });
    if (days === -1) return L('yesterday', 'Yesterday');
    if (days > 1 && days < 7) return `${new Date(t).toLocaleDateString(undefined, { weekday:'short' })} ${at}`;
    if (days < 0 && days > -7) return L('days_ago', '{n} days ago', { n: -days });
    return new Date(t).toLocaleDateString(undefined, { month:'short', day:'numeric', ...(new Date(t).getFullYear() !== new Date().getFullYear() ? { year:'numeric' } : {}) });
  }
  const fullDate = (value) => { const t = Date.parse(text(value)); return Number.isFinite(t) ? new Date(t).toLocaleString(undefined, { dateStyle:'medium', timeStyle:'short' }) : ''; };
  const timeOf = (value) => { const t = Date.parse(text(value)); return Number.isFinite(t) ? new Date(t).toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' }) : ''; };
  const dayKey = (value) => { const d = new Date(Date.parse(text(value))); return Number.isFinite(d.getTime()) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : ''; };
  const isoDay = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  function clone(v){ return v == null ? v : JSON.parse(JSON.stringify(v)); }
  function same(a, b){ return JSON.stringify(a) === JSON.stringify(b); }

  const OPERATORS = {
    text: [['contains', 'contains'], ['equals', 'is'], ['not_contains', 'does not contain'], ['is_present', 'has a value'], ['is_missing', 'is empty']],
    number: [['greater_or_equal', 'is at least'], ['less_or_equal', 'is at most'], ['equals', 'is'], ['greater_than', 'is more than'], ['less_than', 'is less than'], ['is_present', 'has a value'], ['is_missing', 'is empty']],
    date: [['after', 'is after'], ['before', 'is before'], ['is_present', 'has a value'], ['is_missing', 'is empty']],
    select: [['in', 'is any of'], ['not_in', 'is none of'], ['is_present', 'has a value'], ['is_missing', 'is empty']],
    multi: [['contains', 'includes'], ['not_contains', 'does not include'], ['is_present', 'has any'], ['is_missing', 'has none']],
    user: [['contains', 'includes'], ['in', 'is any of'], ['not_contains', 'does not include'], ['is_present', 'has someone'], ['is_missing', 'has no one']],
    bool: [['equals', 'is']]
  };
  const opsFor = (type) => OPERATORS[type === 'money' ? 'number' : type === 'contact' ? 'text' : type] || OPERATORS.text;
  const RELATIVE = [['now-1d', 'the last day'], ['now-7d', 'the last 7 days'], ['now-30d', 'the last 30 days'], ['now-90d', 'the last 90 days'], ['now', 'now'], ['now+1d', 'the next day'], ['now+7d', 'the next 7 days'], ['now+30d', 'the next 30 days']];
  const ME_VALUES = [['$me', 'me']];

  // ---- Views as left-column pins (GP-508) ------------------------------------------
  // Each saved view is a subview of the CRM (left-column-pins.js): dragged onto the left column it is its own tab, with
  // the view's icon and name, the view alone and no settings, its title a menu of the other views (GP-720); until it is
  // unpinned the CRM leaves it out of its views menu and its default view. The views are the organization's data, so they are declared here from the
  // last list read (kept on this device so a pin draws before the CRM opens) and the manifest marks `dynamicSubviews`.
  const APP_ID = 'portal.crm';
  const pins = () => window.FirstMateLeftColumnPins;
  const pinsOrg = () => text(window.__APP?.userOrgId || window.__APP?.orgId);
  const viewsCacheKey = () => `fm:crm:view-pins:${pinsOrg() || 'default'}:${text(window.__APP?.userId || window.Portal?.currentUser?.id) || 'me'}`;
  let pinnableViews = (() => { try { return arr(JSON.parse(localStorage.getItem(viewsCacheKey()) || '[]')); } catch { return []; } })();
  // Only the views under "Views" in the views menu (pinned there) are subviews (GP-520): More views and Insights are
  // left out, except a view someone already dragged onto the left column, so that pin keeps working.
  function setPinnableViews(views){
    const next = arr(views).filter((v) => text(v?.id) && !v.hidden).map((v) => ({ id: text(v.id), title: text(v.name) || text(v.id), icon: text(v.definition?.icon) || 'fa-filter', menu: v.pinned === true }));
    if (!same(next, pinnableViews)) {
      pinnableViews = next;
      try { localStorage.setItem(viewsCacheKey(), JSON.stringify(next)); } catch { /* the pins still draw once the CRM opens */ }
      pins()?.refresh?.();
    }
    // The whole list was read: a pin of a view that is not in it is gone (GP-742).
    pins()?.declared?.(APP_ID);
  }
  const menuSubviews = () => {
    const onLeft = new Set(arr(pins()?.pinnedKeys?.()));
    return pinnableViews.filter((v) => v.menu || onLeft.has(`${APP_ID}:${v.id.toLowerCase()}`));
  };
  window.AppChrome?.registerSubtabs?.(APP_ID, { param:'crmView', icon:'fa-filter', items: menuSubviews });
  // A pin of a view this device has not seen yet (another device, a new view): read the views once.
  const appKeys = () => arr(pins()?.pinnedKeys?.()).filter((key) => key.startsWith(`${APP_ID}:`));
  if (appKeys().some((key) => !pinnableViews.some((v) => `${APP_ID}:${v.id.toLowerCase()}` === key)) && pinsOrg()) {
    Promise.resolve(api()?.views?.(pinsOrg())).then((r) => { if (r) setPinnableViews(r.views); }, () => {});
  }

  // ---- The app ------------------------------------------------------------------
  function mount(context = {}){
    const root = context.roots?.main || context.root;
    if (!root) return {};
    const orgId = context.orgId || window.__APP?.userOrgId || window.__APP?.orgId;
    const navigation = window.Portal?.navigation;
    ensureStyles();
    const host = document.createElement('div');
    host.className = 'crm';
    host.setAttribute('data-crm-app', '');
    // Replace the portal's loading placeholder (and anything a previous mount left).
    root.replaceChildren(host);

    const state = {
      meta: null, views: [], viewId: '', saved: null, draft: null, panel: 'view',
      result: null, resultKey: '', resultShape: '', pending: null, plainQueries: false, loading: false, error: '', search: '',
      picked: new Map(), folds: {}, foldsAt: null, moreBusy: new Set(), moreFailed: new Set(),
      segment: null, picks: {}, selected: new Set(), openRow: '', drawer: null, worklist: null, pop: null, sequence: 0, counts: {}, report: null, reportInput: null
    };
    const viewById = (id) => state.views.find((v) => v.id === id) || state.views.find((v) => v.id.toLowerCase() === text(id).toLowerCase()) || null;
    // The view this CRM shows alone because it was opened from its pin, else null (GP-508).
    const aloneView = (route) => { const id = pins()?.standalone?.(APP_ID, route); return id ? viewById(id) : null; };
    // Views pinned on their own, left out of the views menu and the default view; none while one is open alone.
    const pinnedOut = () => (aloneView() ? new Set() : pins()?.pinnedOut?.(APP_ID) || new Set());
    const shownViews = () => { const out = pinnedOut(); return state.views.filter((v) => !out.has(v.id.toLowerCase())); };
    const defaultView = () => { const shown = shownViews(); return shown.find((v) => v.pinned) || shown[0] || state.views[0]; };
    /** A kind of view as the server declares it (crm/kinds): its words, layouts, fields to tap, how a row opens. */
    const NO_KIND = { label:'', term:'', one:{ label:'' }, icon:'fa-list', layouts:['list'], usual_layouts:['list'], own_layouts:[], group_by:'', quick:[], card:null, row_keys:null, rowless:false, paged:false, movable:'', opens:'', subject:'', client:'' };
    const collectionInfo = (id) => arr(state.meta?.collections).find((c) => c.id === id) || { ...NO_KIND, id, label: id };
    const kinds = () => window.FirstMateCrmKinds;
    // A settings panel that edits conditions over leads (routing, scoring) sets fieldScope to the leads' fields.
    let fieldScope = null;
    const fields = () => fieldScope || arr(state.result?.fields);
    const fieldByKey = (key) => fields().find((f) => f.key === key) || null;
    const feature = (key) => state.meta?.features?.[key] === true;
    // What a view lists is part of it: a changed collection is an unsaved change like a changed filter.
    /** What a view says about itself (View › Name, icon and description; Start over from a suggestion). */
    const IDENTITY_KEYS = ['icon', 'description', 'suggestion'];
    const identityChanged = () => text(state.saved?.name) !== text(state.draft?.name) || IDENTITY_KEYS.some((k) => text(state.saved?.definition?.[k]) !== text(state.draft?.definition?.[k]));
    // A view that lists its layouts (GP-715) opens on the first and switching between them is not a change to save.
    const comparable = (def) => { const n = normalizedDefinition(def); return n.layouts ? { ...n, layout: n.layouts[0] } : n; };
    /**
     * What a view is once what someone merely looks at is left out (GP-722): the layout it is drawn in, the grouping or
     * order a layout switch picked by itself (the draft's `look`, set by the switch) and the pipeline's look (its style
     * and Open hand-offs). Switching layouts or looking at another part of the pipeline is not a change to save;
     * filters, columns, grouping, order, tiles, widgets and the pipeline's own board layout are.
     */
    const editsOf = (def, look = null, base = null) => {
      const { layout, pipeline, ...rest } = comparable(def);
      if (look && base) {
        if (look.group_by != null && rest.group_by === look.group_by) rest.group_by = base.group_by;
        if (look.sort != null && same(rest.sort, look.sort)) rest.sort = base.sort;
      }
      const { open, ...options } = obj(pipeline?.options);
      return { ...rest, ...(Object.keys(options).length ? { pipeline: { options } } : {}) };
    };
    const dirty = () => !!(state.saved && state.draft && (state.saved.collection !== state.draft.collection || identityChanged() || !same(editsOf(state.saved.definition), editsOf(state.draft.definition, state.draft.look, normalizedDefinition(state.saved.definition)))));
    /** The saved view as a draft, on its primary layout, or on `layout` when it offers that one (GP-715). */
    const draftOf = (view, layout = '') => { const draft = clone(view), own = arr(draft.definition?.layouts); if (own.length) draft.definition.layout = own.includes(layout) ? layout : own[0]; return draft; };
    const toast = (message, ok = true) => {
      const ui = window.Portal?.ui || window.PlatformUI;
      if (ui?.showToast) { ui.showToast(ok ? L('done', 'Done') : L('not_done', 'Not done'), message, ok); return; }
      const el = document.createElement('div'); el.className = 'crm-toast'; el.textContent = message; layer().appendChild(el); setTimeout(() => el.remove(), 2600);
    };
    const confirmDialog = async (message, options = {}) => (window.PlatformUI?.confirm ? window.PlatformUI.confirm(message, options) : window.confirm(message));
    const promptDialog = async (message, value = '', options = {}) => (window.PlatformUI?.prompt ? window.PlatformUI.prompt(message, value, options) : window.prompt(message, value));
    // The list action surfaces (crm/actions.js): the view's button, each board column's button and the bulk bar.
    let listActionSurfaces;
    const listActions = () => listActionSurfaces === undefined ? (listActionSurfaces = window.FirstMateCrmActions?.mount({
      orgId, draft: () => state.draft, result: () => state.result, search: () => state.search, meta: () => state.meta, fields: () => fields(), selected: state.selected,
      definition: () => normalizedDefinition(state.draft.definition), groupKey: () => normalizedDefinition(state.draft.definition).group_by || defaultGroup(state.draft.collection),
      text: L, everyRow: (group) => everyRow(group), groupCount: (value) => groupCount(state.result, value), pipelines: () => pipelineIds(), pickedRows: () => pickedRows(), refresh: () => query(), redraw: () => renderView(), openWorklist: (rows) => openWorklist(rows)
    }) || null) : listActionSurfaces;

    function normalizedDefinition(def = {}){
      const widgets = arr(def.overview?.widgets);
      // `tiles` (GP-700): what a tile shows; kept only when the view sets it, so a view without it is unchanged.
      const tiles = def.tiles && typeof def.tiles === 'object' ? def.tiles : null;
      // `layouts` (GP-715): the layouts the view offers, kept only when the view lists them; it is drawn in one of them.
      const layouts = [...new Set(arr(def.layouts).map(text).filter(Boolean))];
      const layout = text(def.layout) || 'list';
      // `pipeline` (GP-717): the pipeline layout's own style and options; kept only when the view sets it.
      const pipeline = def.pipeline && typeof def.pipeline === 'object' ? def.pipeline : null;
      return { filter: def.filter || { match:'all', rules:[] }, ...(arr(def.segments).length ? { segments: def.segments, segment: text(def.segment) } : {}), ...(Array.isArray(def.quick) ? { quick: def.quick } : {}), ...(def.options && typeof def.options === 'object' ? { options: def.options } : {}), sort: arr(def.sort), group_by: text(def.group_by), layout: layouts.length && !layouts.includes(layout) ? layouts[0] : layout, columns: arr(def.columns), ...(layouts.length ? { layouts } : {}), ...(widgets.length ? { overview: { widgets } } : {}), ...(tiles ? { tiles } : {}), ...(pipeline ? { pipeline } : {}), ...(typeof def.assistant_open === 'boolean' ? { assistant_open: def.assistant_open } : {}) };
    }
    /** The assistant as a view (GP-770): it lists nothing, so nothing that finds, filters or arranges rows is offered on it. */
    const isAssistant = (collection = state.draft?.collection) => collection === 'assistant';
    /** Kinds that list no rows of their own (what goes out, the assistant). */
    const rowless = (collection) => collectionInfo(collection).rowless === true;
    /** Whether rows are picked and acted on together: only of a kind whose rows are projects or contacts. */
    const selectable = (collection = state.draft?.collection) => !!collectionInfo(collection).subject;
    /** Every layout a kind can be drawn in, in the switch's order. */
    const collectionLayouts = (collection) => arr(collectionInfo(collection).layouts);
    /** The layouts a view that does not say offers (GP-735, offeredLayouts in crm/views.ts): the one it opens on and its kind's usual ones. */
    const defaultLayouts = (collection, layout) => [...new Set([layout, ...arr(collectionInfo(collection).usual_layouts)])].filter((id) => collectionLayouts(collection).includes(id));
    /** The one-tap filter the view is on: the one tapped, else the one it opens on. */
    const segmentNow = () => { const def = normalizedDefinition(state.draft?.definition), id = state.segment ?? text(def.segment); return arr(def.segments).some((s) => s.id === id) ? id : ''; };
    /** The layouts a view offers in its switch (GP-715): its own list; the server sends every saved view with one. */
    function offeredLayouts(def, collection){
      const all = collectionLayouts(collection), own = arr(def?.layouts).filter((id) => all.includes(id));
      return own.length ? own : defaultLayouts(collection, text(def?.layout) || 'list');
    }
    const LAYOUT_LOOK = () => ({ assistant: ['fa-wand-magic-sparkles', L('assistant_layout', 'Assistant')], overview: ['fa-chart-pie', L('ov_layout', 'Overview')], list: ['fa-list', L('list', 'List')], board: ['fa-table-columns', L('board', 'Board')], calendar: ['fa-calendar-day', L('agenda', 'Agenda')], pipeline: ['fa-diagram-next', L('pipeline_layout', 'Pipeline')], tiles: ['fa-grip', L('tiles', 'Tiles')], map: ['fa-map-location-dot', L('map', 'Map')] , ...Object.fromEntries(arr(state.meta?.collections).flatMap((c) => arr(c.own_layouts)).map((l) => [l.id, [l.icon, L(`layout_${l.id}`, l.label)]])) });
    /** A layout only this kind has, drawn by the kind's own browser file. */
    const ownLayout = (layout, collection = state.draft?.collection) => arr(collectionInfo(collection).own_layouts).find((l) => l.id === layout) || null;
    /** Draws the view in a layout; one the view does not offer yet is added to the ones it offers. */
    function drawAs(def, layout){
      def.layout = layout;
      if (arr(def.layouts).length && !def.layouts.includes(layout)) def.layouts = [...def.layouts, layout];
    }
    /** What is tapped (a one-tap filter, a few picked values) narrows this reading of the view and is never saved with it. */
    function withPicks(filter, collection){
      const picked = kinds()?.pickRules(state.picks, state.resultCollection === collection ? state.result?.fields : []) || [];
      return picked.length ? { match:'all', rules:[filter, ...picked] } : filter;
    }
    /** The one filter a view is read with now: its own, the tapped one and what was picked. */
    function readFilter(def, collection){
      const tapped = arr(def.segments).find((s) => s.id === segmentNow());
      return withPicks(tapped ? { match:'all', rules:[...(def.filter.match === 'any' ? [def.filter] : arr(def.filter.rules)), ...(tapped.filter?.match === 'any' ? [tapped.filter] : arr(tapped.filter?.rules))] } : def.filter, collection);
    }
    /** What /query is sent: an overview reads its rows as a board does (grouped, up to 500); `overview` is the view's alone. */
    function queryDefinition(definition, collection){
      const { overview, pipeline, quick, ...rest } = definition;
      if (arr(rest.segments).length) rest.segment = segmentNow();
      rest.filter = withPicks(rest.filter, collection);
      // The map (GP-700) and the full-screen pipeline (GP-717) read them grouped too: the map's list has a header per group.
      const grouped = !!collectionInfo(collection).group_by && ['board', 'overview', 'map', 'pipeline'].includes(rest.layout);
      return { ...rest, layout: ['overview', 'map', 'pipeline'].includes(rest.layout) ? 'board' : rest.layout, ...(grouped && !rest.group_by ? { group_by: defaultGroup(collection) } : {}) };
    }

    // ---- Loading --------------------------------------------------------------
    async function boot(){
      host.innerHTML = `<div class="crm-loading"></div>`;
      try {
        // Both are bundles of the CRM; loaded here where the app runs without the manifest.
        const [meta, views] = await Promise.all([api().meta(orgId), api().views(orgId), window.FirstMateCrmKinds ? null : loadScript('apps/crm/kinds.js').catch(() => null), window.FirstMateViewKinds ? null : loadScript('view-kinds/view-kinds.js').catch(() => null)]);
        state.meta = meta; state.views = arr(views.views); setPinnableViews(state.views);
        loadLists();
      } catch (error) {
        // The tab belongs to the CRM app (apps.crm); its views are the crm.views feature, which a company can turn off.
        const off = error?.status === 403 && JSON.stringify(error?.data || {}).includes('capability_denied');
        host.innerHTML = `<div class="crm-empty" style="grid-column:1/-1"><h3>${esc(off ? L('views_off', 'CRM views are turned off') : L('load_failed', 'The CRM could not be loaded'))}</h3><p>${esc(off ? L('views_off_hint', 'Someone who manages company settings can turn them on under Settings, in the CRM app’s features.') : error?.message || '')}</p><button type="button" class="crm-btn" data-retry>${esc(L('try_again', 'Try again'))}</button></div>`;
        host.querySelector('[data-retry]')?.addEventListener('click', boot);
        return;
      }
      const route = navigation?.read?.() || {};
      const alone = aloneView(route);
      const initial = alone || viewById(text(route.crmView)) || defaultView();
      if (text(route.crmSettings)) state.settingsTab = text(route.crmSettings);
      if (!alone && ['reports', 'duplicates', 'sources'].includes(text(route.crmPanel))) { state.panel = text(route.crmPanel); renderShell(); renderPanel(); }
      else if (initial) openView(initial.id, { history:false });
      else { state.panel = 'view'; state.saved = null; state.draft = blankDraft('opportunities'); renderShell(); query(); }
      // A link to CRM settings (crmPanel=settings, the page it used to be) opens the settings window over the view.
      if (!alone && text(route.crmPanel) === 'settings') openSettingsFromRoute();
      loadCounts();
    }

    function blankDraft(collection){
      // A new view starts on its kind's usual layout. Outreach lists nothing: its overview is
      // what goes out, the week and everything scheduled, with no pipeline or list.
      if (isAssistant(collection)) return { id:'', name: L('untitled_view', 'New view'), collection, definition: { filter:{ match:'all', rules:[] }, sort:[], group_by:'', layout:'assistant', layouts:['assistant'], columns:[] } };
      const overview = collection === 'outreach' ? { overview: { widgets: [{ id:'w1', kind:'schedule', style:'week', span:12 }, { id:'w2', kind:'schedule', style:'agenda', span:12 }] } } : {};
      return { id:'', name: L('untitled_view', 'New view'), collection, definition: { filter:{ match:'all', rules:[] }, sort:[], group_by:'', layout: collectionInfo(collection).usual_layouts[0] || 'list', layouts: defaultLayouts(collection, collectionInfo(collection).usual_layouts[0]), columns:[], ...overview, ...clone(collectionInfo(collection).start || {}) } };
    }

    // The counts wait for the open view's rows, so a click never queues behind the sidebar's numbers, and then come in
    // one request (/counts builds each collection once). A view left out of the answer keeps a blank count.
    let countsRun = 0;
    async function loadCounts(){
      const run = ++countsRun;
      const pinned = state.views.filter((v) => v.pinned && !rowless(v.collection)).slice(0, 20);
      if (api().counts) {
        while (state.loading && state.pending) await state.pending;
        if (run !== countsRun || !pinned.length) return;
        let counts = null;
        // A failed /counts (an older server, a hiccup) falls back to one /query per view below.
        try { counts = (await api().counts(orgId, pinned.map((v) => v.id)))?.counts || {}; } catch { counts = null; }
        if (run !== countsRun) return;
        if (counts) {
          for (const view of pinned) {
            // The open view's own query is newer than this answer when it landed meanwhile.
            if (view.id === state.draft?.id && state.loading) continue;
            if (Number.isFinite(counts[view.id])) { state.counts[view.id] = counts[view.id]; showCount(view.id); }
          }
          return;
        }
      }
      for (const view of pinned) {
        while (state.loading && state.pending) await state.pending;
        if (run !== countsRun) return;
        // The open view's own query already counted it.
        if (view.id === state.draft?.id && state.counts[view.id] != null && !state.search) continue;
        try { const r = await api().query(orgId, { view_id: view.id, limit: 1, definition:{ group_by:'' } }); state.counts[view.id] = r.total; } catch { /* a count that fails stays blank */ }
        if (run !== countsRun) return;
        showCount(view.id);
      }
    }
    /** A count that arrived: only its number changes, never the rail (incremental-refresh.md). */
    function showCount(id){
      const el = host.querySelector(`.crm-rail [data-open-view="${CSS.escape(id)}"] .crm-rail-count`);
      const value = String(state.counts[id] ?? '');
      if (!el) renderRail(); else if (el.textContent !== value) el.textContent = value;
    }

    function openView(id, options = {}){
      const view = viewById(id); if (!view) return;
      fieldScope = null; state.panel = 'view'; state.saved = clone(view); state.draft = draftOf(view); state.segment = null; state.picks = {}; state.selected.clear(); state.search = ''; closeDrawer(false); setRailOpen(false);
      if (options.history !== false && !navigation?.applying) navigation?.push?.({ tab:'crm', crmView:id, crmPanel:null }, { source:'crm-view', ownedKeys:['crmView', 'crmPanel'] });
      renderShell(); assistantFollowsView();
      return query();
    }
    /**
     * The page's assistant opens with a view that says so (`assistant_open`, GP-732); a person's own open or close is kept
     * per view (docs/architecture/assistant-dock.md). `changed`: the setting was just saved, so it applies to them again.
     */
    function assistantFollowsView(changed = false){
      const view = state.panel === 'view' ? state.saved : null;
      window.PlatformAssistant?.dock?.setView?.('crm', text(view?.id), view?.definition?.assistant_open === true, { forget: changed });
    }

    // From a view open alone (its pin), another view opens as its own pin would: alone when it is pinned too, else in
    // the CRM with its views menu (GP-720). The route changes and the CRM follows it (the route handler, onSubviews).
    function openFromAlone(id){
      const view = viewById(id); if (!view) return;
      setRailOpen(false);
      if (view.id === aloneView()?.id) return;
      const key = `${APP_ID}:${view.id.toLowerCase()}`;
      const patch = { tab:'crm', crmView:view.id, crmPanel:null, pinnedView: pins()?.isPinned?.(key) ? key : null };
      const options = { source:'crm-view', ownedKeys:Object.keys(patch) };
      if (navigation?.navigate) navigation.navigate(patch, options); else navigation?.push?.(patch, options);
    }

    function openPanel(panel){
      if (panel === 'settings') return openSettings();
      state.panel = panel; closeDrawer(false); state.selected.clear(); setRailOpen(false);
      if (!navigation?.applying) navigation?.push?.({ tab:'crm', crmPanel:panel, crmView:null }, { source:'crm-panel', ownedKeys:['crmView', 'crmPanel'] });
      renderShell(); renderPanel(); assistantFollowsView();
    }

    // ---- What is asked for (docs/architecture/crm.md, "What a query sends"; GP-772) -----------------------------
    // A layout asks for the first rows of each group, with every group's true count and sum, and only the fields it
    // draws; the rest is fetched as the person scrolls to it (loadMore) or acts on it (everyRow).
    const GROUP_ROWS = 30, MORE_ROWS = 60, LIST_ROWS = 100, OVERVIEW_ROWS = 200, EVERY_ROWS = 1000;
    /** The row fields a view needs: the ones above and every field its own settings name. Null: whole rows. */
    function rowFields(definition, collection){
      const base = collectionInfo(collection).row_keys; if (!base) return null;
      const keys = new Set(base);
      const walk = (node) => {
        if (typeof node === 'string') { if (/^[a-z][\w-]*(\.[\w-]+)*$/i.test(node) && node.length <= 200) keys.add(node); }
        else if (Array.isArray(node)) node.forEach(walk);
        else if (node && typeof node === 'object') Object.values(node).forEach(walk);
      };
      // Its own columns, or (none picked) the ones the collection shows by itself, which the server knows.
      if (!definition.columns.length) { keys.add('@columns'); for (const f of arr(state.resultCollection === collection ? state.result?.fields : null)) if (f.column) keys.add(f.key); }
      walk([definition.group_by, definition.columns, arr(definition.sort).map((s) => s.key), definition.tiles, definition.overview, definition.pipeline]);
      for (const key of ['title', 'sub', 'pills']) walk(collectionInfo(collection).card?.[key]);
      for (const key of [...keys]) { const sub = arr(state.resultCollection === collection ? state.result?.fields : null).find((f) => f.key === key)?.sub; if (sub) keys.add(sub); }
      return keys.size > 80 ? null : [...keys].sort();
    }
    /** Layouts that draw rows by group and load more of one as it is scrolled. The pipeline and the overview draw no such
     *  groups: they share the board's request, so switching between the three reads nothing again. */
    const byGroup = (layout) => ['list', 'board', 'tiles', 'pipeline', 'overview'].includes(layout);
    /** The request behind the view as it is drawn now. */
    function viewRequest(draft = state.draft, inDefinition = draft.definition){
      const definition = normalizedDefinition(inDefinition), collection = draft.collection, layout = definition.layout;
      const body = { collection, definition: queryDefinition(definition, collection), search: state.search };
      // A layout the kind draws reads its own rows; the app asks only for the fields and the counts over it.
      if (ownLayout(layout, collection)) return { ...body, row_fields: ['id'], limit: 1 };
      if (collectionInfo(collection).paged) return { ...body, limit: LIST_ROWS };
      // A server that does not know these yet (a release being rolled out) is asked for whole rows, as before.
      if (state.plainQueries) return { ...body, limit: EVERY_ROWS };
      const keys = rowFields(definition, collection); if (keys) body.row_fields = keys;
      if (byGroup(layout) && body.definition.group_by) {
        body.per_group = GROUP_ROWS;
        if (collection === 'opportunities' && layout !== 'tiles' && body.definition.group_by === 'stage_id') body.ends = true;
      } else body.limit = byGroup(layout) ? LIST_ROWS : EVERY_ROWS;
      return body;
    }
    /** Which rows a request is about, whatever it asks to see of them. */
    const requestKey = (body) => { const { layout, layouts, tiles, columns, assistant_open, ...about } = body.definition; void layout; void layouts; void tiles; void columns; void assistant_open; return JSON.stringify([body.collection, body.search, about, body.range || null]); };
    /** What a request asks to see: a layout with the same shape needs nothing new. */
    const requestShape = (body) => JSON.stringify([body.row_fields || null, body.per_group || 0, !!body.ends, body.limit || 0]);

    /** The group a row is drawn in: an end of the pipeline (Lost, Cancelled), else its value. */
    const groupOfRow = (r, key) => { if (r._end) return r._end; const v = r[key]; return Array.isArray(v) ? text(v[0]) : typeof v === 'boolean' ? String(v) : text(v); };
    const groupKeyNow = () => normalizedDefinition(state.draft?.definition).group_by || defaultGroup(state.draft?.collection);
    const rowsOfGroup = (result, value, key = groupKeyNow()) => arr(result?.rows).filter((r) => groupOfRow(r, key) === value);
    const groupCount = (result, value) => Number(arr(result?.groups).find((g) => text(g.value) === value)?.count) || 0;
    /** The result as a layout without ends reads it: the view's own rows and stages. */
    function withoutEnds(result){
      if (!result || !arr(result.groups).some((g) => g.end)) return result;
      if (withoutEnds.of !== result || withoutEnds.size !== result.rows.length) { withoutEnds.of = result; withoutEnds.size = result.rows.length; withoutEnds.is = { ...result, rows: result.rows.filter((r) => !r._end), groups: result.groups.filter((g) => !g.end) }; }
      return withoutEnds.is;
    }
    /** The pipelines the view's rows are in ('' for rows in none). */
    function pipelineIds(){
      const result = state.result, ids = new Set();
      if (groupKeyNow() === 'stage_id' && arr(result?.groups).length) { for (const g of result.groups) if (g.count && !g.end) ids.add(text(g.value).split(':')[0]); }
      for (const r of arr(result?.rows)) if (!r._end) ids.add(text(r.scope_template_id));
      return [...ids];
    }

    async function query(options = {}){
      const draft = state.draft; if (!draft) return;
      const ticket = ++state.sequence;
      if (isAssistant(draft.collection)) { state.loading = false; state.result = null; state.resultCollection = draft.collection; state.error = ''; renderView(); return; }
      let settled; state.pending = new Promise((resolve) => { settled = resolve; });
      // What a kind draws by itself is there at once and reads its own rows; this request is for the fields and counts.
      const drawsItself = !!ownLayout(normalizedDefinition(draft.definition).layout, draft.collection);
      if (drawsItself) { state.error = ''; if (options.quiet) own?.handle.refresh(); else renderView(); }
      state.loading = true; state.quietLoading = !!options.quiet || drawsItself; if (!state.quietLoading) renderLoading();
      const definition = normalizedDefinition(draft.definition);
      const body = viewRequest(), key = requestKey(body), shape = requestShape(body);
      const held = state.result && state.resultCollection === draft.collection ? state.result : null;
      if (held?.fields_key && !state.plainQueries) body.fields_key = held.fields_key;
      // Asked again, a view keeps the depth it was scrolled to; a folded group sends nothing until it is opened.
      const again = held && state.resultKey === key;
      if (body.per_group) {
        const groupKey = body.definition.group_by, loaded = new Map(), limits = {};
        if (again && state.resultByGroup) for (const r of held.rows) { const v = groupOfRow(r, groupKey); loaded.set(v, (loaded.get(v) || 0) + 1); }
        for (const [value, n] of loaded) if (n > GROUP_ROWS && value.length <= 400) limits[value] = Math.min(EVERY_ROWS, n);
        if (definition.layout === 'list') for (const value of foldedGroups(groupKey, arr(held?.groups))) limits[value] = 0;
        if (Object.keys(limits).length) body.group_limits = limits;
      } else if (again && shape === state.resultShape && byGroup(definition.layout) && !state.plainQueries) body.limit = Math.min(EVERY_ROWS, Math.max(LIST_ROWS, held.rows.length));
      try {
        let result;
        try { result = await api().query(orgId, body); if (state.plainQueries === 'trying') state.plainQueries = true; }
        catch (error) {
          if (error?.status !== 400 || state.plainQueries || ticket !== state.sequence) { if (state.plainQueries === 'trying') state.plainQueries = false; throw error; }
          state.plainQueries = 'trying'; settled(); return query(options);
        }
        if (ticket !== state.sequence) return;
        if (!result.fields && held) { result.fields = held.fields; result.labels = held.labels; }
        const fieldsChanged = state.result?.fields?.length !== result.fields?.length || state.resultCollection !== draft.collection;
        state.result = result; state.resultCollection = draft.collection; state.resultKey = key; state.resultShape = shape; state.resultByGroup = !!body.per_group && !state.plainQueries; state.error = ''; state.moreFailed.clear();
        // Filter chips name fields by label, which arrive with the first result of a collection.
        if (fieldsChanged) renderFilters();
        renderTaps();
        if (draft.id && !state.search && result.total != null && segmentNow() === text(definition.segment) && !Object.keys(state.picks).length && same(normalizedDefinition(state.saved?.definition), definition)) { state.counts[draft.id] = result.total; showCount(draft.id); }
      } catch (error) {
        if (ticket !== state.sequence) return;
        state.error = error?.message || L('query_failed', 'This view could not be loaded.');
      } finally {
        if (ticket === state.sequence && !(state.plainQueries === 'trying' && !state.result && !state.error)) { state.loading = false; renderView(); }
        settled();
      }
    }
    /** Whether the rows shown came from a request with another shape than this layout's (drawn at once, then read again). */
    const needsRows = () => { if (!state.draft || !state.result || isAssistant()) return false; const body = viewRequest(); return requestKey(body) !== state.resultKey || requestShape(body) !== state.resultShape; };

    // ---- More rows as they are reached ----------------------------------------------------------------------------
    const ALL_ROWS = '*';
    /** How many rows of a group (or of a list with no groups) are not here yet. */
    function rowsLeft(result, value){
      if (state.plainQueries || result.done?.has(value)) return 0;
      if (collectionInfo(state.resultCollection).paged) return value === ALL_ROWS && result.next ? Math.max(1, Number(result.total || 0) - result.rows.length) : 0;
      const n = value === ALL_ROWS ? result.total - result.rows.length : groupCount(result, value) - rowsOfGroup(result, value).length;
      return Math.max(0, n);
    }
    /** The end of what is loaded: seen (or nearly), it loads the next rows; a button when that failed. */
    function moreHtml(value, left){
      if (!left) return '';
      const label = L('load_more', 'Show more ({n} left)', { n: left.toLocaleString() });
      return `<div class="crm-more-rows" data-more="${esc(value)}"><i class="crm-more-probe" aria-hidden="true"></i>${state.moreFailed.has(value) ? `<button type="button" class="crm-btn small" data-load-more="${esc(value)}">${esc(label)}</button>` : `<span class="crm-more-wait" role="status"><i class="crm-more-spin" aria-hidden="true"></i>${esc(L('loading_more', 'Loading {n} more', { n: left.toLocaleString() }))}</span>`}</div>`;
    }
    let moreObserver = null, moreTop = -1;
    function watchMore(){
      const content = host.querySelector('.crm-content'); if (!content || typeof IntersectionObserver !== 'function') return;
      // The end of a group that is hidden under the list's headers is not reached: loading it would push down what is read.
      const table = content.querySelector(':scope > .crm-grouped'), heads = !table ? 0 : table.classList.contains('is-stacked') ? table.querySelectorAll('.crm-group-head').length : 1;
      const top = table ? Math.round((table.querySelector('thead')?.offsetHeight || 0) + heads * (table.querySelector('.crm-group-head td')?.offsetHeight || 0)) : 0;
      if (moreObserver && moreTop !== top) { moreObserver.disconnect(); moreObserver = null; }
      moreTop = top;
      moreObserver ||= new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting) { const more = e.target.closest('[data-more]'); if (more && host.contains(more) && !state.moreFailed.has(more.dataset.more)) void loadMore(more.dataset.more); } }, { root: content, rootMargin: `${-top}px 0px 0px 0px` });
      moreObserver.disconnect();
      content.querySelectorAll('.crm-more-probe').forEach((el) => moreObserver.observe(el));
    }
    /** Draws rows into the list without moving what the person is looking at: rows that arrive above it do not push it down. */
    function keepPlace(content, draw){
      const top = content.getBoundingClientRect().top + Math.max(0, moreTop);
      const held = content.scrollTop ? [...content.querySelectorAll('tr[data-row]')].find((el) => el.getBoundingClientRect().top >= top) : null, was = held?.getBoundingClientRect().top;
      draw();
      if (held?.isConnected) { const by = held.getBoundingClientRect().top - was; if (Math.abs(by) >= 1) content.scrollTop += by; }
    }
    async function loadMore(value){
      const result = state.result; if (!result || state.loading || state.moreBusy.has(value) || !rowsLeft(result, value)) return;
      const key = groupKeyNow(), body = viewRequest();
      delete body.per_group;
      const have = value === ALL_ROWS ? result.rows.length : rowsOfGroup(result, value, key).length;
      Object.assign(body, { ...(result.next ? { cursor: result.next } : { offset: have }), limit: value === ALL_ROWS ? LIST_ROWS : MORE_ROWS, ...(value === ALL_ROWS ? {} : { group: value }), ...(result.fields_key ? { fields_key: result.fields_key } : {}) });
      state.moreBusy.add(value); state.moreFailed.delete(value);
      let fresh = [];
      try {
        const page = await api().query(orgId, body);
        // A newer answer took this one's place: it has its own ends to reach.
        if (state.result !== result) return;
        const known = new Set(result.rows.map((r) => r.id));
        fresh = arr(page.rows).filter((r) => !known.has(r.id));
        result.rows.push(...fresh);
        if (result.next) { result.next = text(page.next); if (fresh.length < 1 && result.next) result.next = ''; }
        for (const g of arr(page.groups)) { const own = result.groups.find((x) => text(x.value) === text(g.value)); if (own) { own.count = g.count; own.value_cents = g.value_cents; } }
        // Nothing new where more was expected: the view changed meanwhile, and the next refresh sorts it out.
        if (!fresh.length) (result.done ||= new Set()).add(value);
      } catch { if (state.result !== result) return; state.moreFailed.add(value); }
      finally { state.moreBusy.delete(value); if (state.result === result) drawMore(value, fresh); }
    }
    /** Puts rows that arrived where their group ends, leaving everything drawn as it is. */
    function drawMore(value, fresh){
      const content = host.querySelector('.crm-content'), more = content?.querySelector(`[data-more="${CSS.escape(value)}"]`);
      if (state.panel !== 'view' || !more) return;
      const def = normalizedDefinition(state.draft.definition), at = def.layout === 'list' ? more.closest('tr') : more;
      if (!at || !['list', 'board'].includes(def.layout)) { renderView(); return; }
      const left = rowsLeft(state.result, value);
      const board = def.layout === 'board', cols = board ? [] : listColumns(def);
      const draw = () => {
        at.insertAdjacentHTML('beforebegin', fresh.map((r) => board ? cardHtml(r, state.draft.collection) : rowHtml(r, cols)).join(''));
        if (left) at.outerHTML = board ? moreHtml(value, left) : moreRowHtml(value, left, cols.length + 1); else at.remove();
      };
      if (board) draw(); else keepPlace(content, draw);
      if (board) bindBoard(content); else syncChecks();
      watchMore();
    }
    /** Every row of the view, or of one of its groups, not only those loaded: what an action or Select all is about. */
    async function everyRow(group){
      if (group != null) group = text(group);
      const result = state.result; if (!result) return [];
      const key = groupKeyNow(), loaded = group == null ? result.rows.filter((r) => !r._end) : rowsOfGroup(result, group, key);
      if (loaded.length >= (group == null ? result.total : groupCount(result, group))) return loaded;
      if (collectionInfo(state.resultCollection).paged) return loaded;
      const body = viewRequest(); delete body.per_group; if (group == null) delete body.ends;
      const rows = new Map();
      for (let offset = 0; ; offset += EVERY_ROWS) {
        const page = await api().query(orgId, { ...body, offset, limit: EVERY_ROWS, ...(group == null || state.plainQueries ? {} : { group }), ...(result.fields_key && !state.plainQueries ? { fields_key: result.fields_key } : {}) });
        for (const r of arr(page.rows)) rows.set(r.id, r);
        if (arr(page.rows).length < EVERY_ROWS) break;
      }
      return group != null && state.plainQueries ? [...rows.values()].filter((r) => groupOfRow(r, key) === group) : [...rows.values()];
    }

    const defaultGroup = (collection) => collectionInfo(collection).group_by;

    function changeDraft(mutate, options = {}){
      if (!state.draft) return;
      const next = clone(state.draft); mutate(next.definition, next);
      state.draft = next; state.selected.clear();
      renderHeader(); renderFilters(); renderTaps(); renderSavebar();
      if (options.query !== false) query(); else renderView();
    }

    // ---- Shell ---------------------------------------------------------------
    function renderShell(){
      if (!host.querySelector('.crm-rail')) {
        host.innerHTML = `
          <aside class="crm-rail" id="crm-views-menu" aria-label="${esc(L('crm_navigation', 'CRM views'))}"></aside>
          <section class="crm-main">
            <header class="crm-head" data-app-header></header>
            <div class="crm-taps" hidden></div>
            <div class="crm-savebar" hidden></div>
            <div class="crm-content" tabindex="-1"></div>
            <div class="crm-bulkbar" hidden></div>
          </section>
          <aside class="crm-drawer" hidden aria-label="${esc(L('record', 'Record'))}"></aside>
          <div class="crm-worklist" hidden></div>`;
        bindShell();
      }
      renderRail(); renderHeader(); renderFilters(); renderTaps(); renderSavebar();
    }

    /**
     * The views menu (GP-360): views, New view, more views and the insights panels. It drops down from the header's
     * title on a desktop and is a sheet from the bottom on a phone; there is no left column.
     */
    function renderRail(){
      const rail = host.querySelector('.crm-rail'); if (!rail) return;
      const focused = rail.contains(document.activeElement) ? document.activeElement : null;
      const focusKey = focused && (focused.dataset.openView ? `[data-open-view="${CSS.escape(focused.dataset.openView)}"]` : focused.dataset.openPanel ? `[data-open-panel="${CSS.escape(focused.dataset.openPanel)}"]` : focused.matches('[data-new-view]') ? '[data-new-view]' : '');
      // Every view is listed, those on the left column too (GP-700): the pin at the right of each says whether it is
      // there and puts it there or takes it off.
      const shown = state.views;
      // A view open alone (from its pin) lists only the views to go to: no New view, lists or Insights (GP-720).
      const alone = !!aloneView();
      const pinned = shown.filter((v) => v.pinned);
      const others = shown.filter((v) => !v.pinned && !v.hidden);
      const onLeft = new Set(arr(pins()?.pinnedKeys?.()));
      const pinHtml = (v) => {
        if (typeof pins()?.setPinned !== 'function') return '';
        const on = onLeft.has(`${APP_ID}:${v.id.toLowerCase()}`);
        const label = on ? L('unpin_left', 'Take off the left column') : L('pin_left', 'Pin to the left column');
        return `<span class="crm-rail-pin${on ? ' is-on' : ''}" role="button" data-pin-view="${esc(v.id)}" aria-pressed="${on}" aria-label="${esc(label)}" title="${esc(label)}"><i class="fas fa-thumbtack" aria-hidden="true"></i></span>`;
      };
      // A view can be dragged from here onto the left column (left-column-pins.js, GP-508), or pinned with its pin.
      const viewItem = (v) => `<button type="button" class="crm-rail-item" data-open-view="${esc(v.id)}" data-app-subview="${esc(`${APP_ID}:${v.id.toLowerCase()}`)}" aria-current="${state.panel === 'view' && state.draft?.id === v.id}">
          <i class="fas ${esc(v.definition?.icon || collectionInfo(v.collection).icon || 'fa-list')}" aria-hidden="true"></i><span class="crm-rail-name">${esc(v.name)}</span>${aiTag(v)}<span class="crm-rail-count">${state.counts[v.id] ?? ''}</span>${pinHtml(v)}</button>`;
      const panelItem = (panel, icon, label, visible = true) => visible ? `<button type="button" class="crm-rail-item" data-open-panel="${panel}" aria-current="${state.panel === panel}"><i class="fas ${icon}" aria-hidden="true"></i><span class="crm-rail-name">${esc(label)}</span></button>` : '';
      rail.innerHTML = `
        <div class="crm-rail-head"><h1>${esc(term('crm.portal_tab', 'Views'))}</h1><button type="button" class="crm-btn icon ghost crm-rail-close" data-rail-toggle aria-label="${esc(L('close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>
        <div class="crm-rail-scroll">
          <div class="crm-rail-section"><span>${esc(term('crm.views', 'Views'))}</span></div>
          ${pinned.map(viewItem).join('') || `<p class="crm-dim" style="padding:4px 10px">${esc(L('no_pinned', 'Pin a view to keep it here.'))}</p>`}
          ${alone ? '' : `<button type="button" class="crm-rail-item crm-rail-add" data-new-view><i class="fas fa-plus" aria-hidden="true"></i><span class="crm-rail-name">${esc(L('new_view', 'New view'))}</span></button>`}
          ${others.length ? `<div class="crm-rail-section"><span>${esc(L('more_views', 'More views'))}</span></div>${others.map(viewItem).join('')}` : ''}
          ${alone ? '' : `${listsRailHtml()}
          <div class="crm-rail-section"><span>${esc(L('insights', 'Insights'))}</span></div>
          ${panelItem('reports', 'fa-chart-bar', term('crm.funnel', 'Funnel'), feature('funnel'))}
          ${panelItem('duplicates', 'fa-clone', L('duplicates', 'Duplicates'))}
          ${panelItem('sources', 'fa-sitemap', term('crm.sources', 'Sources'), feature('sources'))}
          ${panelItem('settings', 'fa-gear', L('crm_settings', 'CRM settings'), state.meta?.can_share_views === true).replace('class="crm-rail-item"', 'class="crm-rail-item crm-rail-phone-only"')}`}
        </div>`;
      if (focusKey) rail.querySelector(focusKey)?.focus({ preventScroll:true });
    }

    /**
     * One header row: the title (the view picker), then search, Filters, the layout switch (Overview, List, Board),
     * Display, Actions, the view menu and settings. The search field is drawn once and kept, so typing in it is never
     * interrupted by a redraw; the title and the buttons are redrawn. On a narrow panel the buttons are icons
     * (container width, crm.css); when even that does not fit, the title takes its own line.
     */
    function renderHeader(){
      const head = host.querySelector('.crm-head'); if (!head) return;
      if (!head.querySelector(':scope > .crm-head-title')) {
        head.innerHTML = `<div class="crm-head-title"></div><label class="crm-search" hidden><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-search aria-label="${esc(L('search_view', 'Search this view'))}" enterkeyhint="search"></label><div class="crm-head-actions"></div>`;
      }
      const titleSlot = head.querySelector(':scope > .crm-head-title'), search = head.querySelector(':scope > .crm-search'), actions = head.querySelector(':scope > .crm-head-actions');
      // The assistant's view has the things it shows between its name and its buttons, kept across redraws (it draws them).
      const onAssistant = state.panel === 'view' && isAssistant();
      head.classList.toggle('is-assistant', onAssistant);
      if (!onAssistant) head.querySelector(':scope > .fma-page-tabs')?.remove();
      if (state.panel !== 'view') {
        const titles = { reports: term('crm.funnel', 'Funnel'), duplicates: L('duplicates', 'Duplicates'), sources: term('crm.sources', 'Sources') };
        const icons = { reports: 'fa-chart-bar', duplicates: 'fa-clone', sources: 'fa-sitemap' };
        titleSlot.innerHTML = titleHtml(icons[state.panel] || 'fa-list', titles[state.panel] || '');
        showTopBarTitle(head, titleSlot, icons[state.panel] || 'fa-list', titles[state.panel] || '');
        search.hidden = true;
        actions.className = 'crm-head-actions crm-panel-actions';
        actions.innerHTML = settingsButton();
        return;
      }
      const draft = state.draft; if (!draft) return;
      const def = normalizedDefinition(draft.definition);
      const info = collectionInfo(draft.collection);
      // The layouts the view offers (GP-715), in its order; a view drawn in one layout has no switch.
      const look = LAYOUT_LOOK();
      const layouts = offeredLayouts(def, draft.collection).map((id) => [id, ...look[id]]);
      // On the map the header floats over it with no search (crm/layouts.js); the switch stays when there is another layout.
      const fixedMap = def.layout === 'map';
      const total = state.result?.total;
      titleSlot.innerHTML = titleHtml(draft.definition?.icon || info.icon || 'fa-list', draft.name, total == null ? '' : countLabel(draft.collection, total), aiTag(draft));
      showTopBarTitle(head, titleSlot, draft.definition?.icon || info.icon || 'fa-list', draft.name);
      if (onAssistant) {
        search.hidden = true;
        actions.className = 'crm-head-actions';
        const button = (action, icon, label) => `<button type="button" class="crm-btn icon" data-agent-page="${action}" aria-label="${esc(label)}" title="${esc(label)}"><i class="${icon}" aria-hidden="true"></i></button>`;
        const html = `${button('new', 'fas fa-pen-to-square', L('ag_new', 'New conversation'))}${button('conversations', 'fas fa-clock-rotate-left', L('ag_conversations', 'Conversations'))}
          <button type="button" class="crm-btn icon" data-view-menu aria-label="${esc(L('view_options', 'View options'))}" title="${esc(L('view_options', 'View options'))}"><i class="fas fa-ellipsis"></i></button>`;
        if (!actions.querySelector('[data-agent-page]')) actions.innerHTML = html;
        return;
      }
      search.hidden = fixedMap;
      const input = search.querySelector('input');
      const placeholder = L('search_in_view', 'Search {name}', { name: draft.name });
      if (input.placeholder !== placeholder) input.placeholder = placeholder;
      if (document.activeElement !== input && input.value !== state.search) input.value = state.search;
      actions.className = 'crm-head-actions';
      // The size slider and a kind's own buttons keep their node: a slider being dragged is not drawn again under the finger.
      const tools = actions.querySelector('[data-kind-tools]');
      actions.innerHTML = `
          ${viewButtonHtml()}
          ${layouts.length < 2 ? '' : `<div class="crm-seg" role="group" aria-label="${esc(L('layout', 'Layout'))}">${layouts.map(([id, icon, label]) => `<button type="button" data-layout="${id}" aria-pressed="${def.layout === id}" title="${esc(label)}" aria-label="${esc(label)}"><i class="fas ${icon}" aria-hidden="true"></i><span>${esc(label)}</span></button>`).join('')}</div>`}
          ${sizes(def) || ownLayout(def.layout) ? '<span class="crm-kind-tools" data-kind-tools></span>' : ''}
          <span class="crm-head-listactions" data-crm-actions></span>
          <span class="crm-head-slot" data-crm-head-slot></span>
          <button type="button" class="crm-btn icon" data-view-menu aria-label="${esc(L('view_options', 'View options'))}" title="${esc(L('view_options', 'View options'))}"><i class="fas fa-ellipsis"></i></button>
          ${settingsButton()}`;
      const place = actions.querySelector('[data-kind-tools]');
      if (place && tools?.dataset.of === `${draft.id}:${def.layout}`) place.replaceWith(tools);
      else if (place) { place.dataset.of = `${draft.id}:${def.layout}`; if (sizes(def)) sizeSlider(place, def); }
      if (selectable()) listActions()?.header(actions.querySelector('[data-crm-actions]'));
      mountHeadSlot(actions.querySelector('[data-crm-head-slot]'), draft);
    }
    /**
     * The view's own buttons beside Actions (GP-718): the declared slot crm.view.header, drawn by AppSlots. Its items are
     * data (slot_defaults/crm.view.header plus the organization's overlay); the built-in New contact shows on a view of
     * contacts (`when` crm.collection). An organization adds its own buttons there (start a flow, run an action).
     */
    function mountHeadSlot(spot, draft){
      const slots = window.AppSlots;
      if (!spot || !slots?.mount) return;
      const go = () => {
        if (!spot.isConnected || spot.querySelector('app-slot') || !slots.has?.(CRM_HEAD_SLOT)) return;
        slots.mount(spot, CRM_HEAD_SLOT, { context: { crm: { collection: text(draft.collection), view: text(draft.id) } } });
      };
      if (slots.has?.(CRM_HEAD_SLOT)) go(); else slots.ready?.then?.(go);
    }
    /**
     * On a phone the view picker is the portal's top bar (GP-710): the bar shows the open view's icon and name with a
     * caret and opens the views menu, and the in-page title is the page title it replaces (data-fm-page-title, hidden
     * on a phone while the bar shows a title), so the header keeps one line. A panel (Funnel, Duplicates, Sources) has
     * nothing else in its header on a phone, so the header goes too (crm.css). A view open alone keeps its picker (GP-720).
     */
    function showTopBarTitle(head, titleSlot, icon, name){
      const bar = window.Portal?.mobileHeader;
      const on = !!bar?.set && !!text(name);
      titleSlot.toggleAttribute('data-fm-page-title', on);
      head.classList.toggle('is-panel', on && state.panel !== 'view');
      if (!bar?.set) return;
      if (!on) { bar.clear?.(APP_ID); return; }
      bar.set(APP_ID, { title: name, icon, menu: topBarMenu, expanded: host.classList.contains('rail-open') });
    }
    /** The view picker on screen: the title, or on a phone the top bar's title (GP-710). */
    function pickerControl(){ const pick = host.querySelector('.crm-view-pick'); return pick?.getClientRects().length ? pick : document.querySelector('#mobTabHeading.is-menu') || pick; }
    function topBarMenu(){ if (host.isConnected) setRailOpen(!host.classList.contains('rail-open')); }
    /** CRM settings, at the right end of the header like Financials' and Scheduling's (GP-508; on a phone, in the views menu); not on a pinned view. */
    function settingsButton(){
      if (state.meta?.can_share_views !== true || aloneView()) return '';
      const label = L('crm_settings', 'CRM settings');
      return `<button type="button" class="crm-btn icon crm-settings-btn" data-open-panel="settings" aria-haspopup="dialog" aria-label="${esc(label)}" title="${esc(label)}"><i class="fas fa-gear" aria-hidden="true"></i></button>`;
    }
    /**
     * The title, drawn like the shared app header (My Projects, My Contacts): the view's icon on a tile, its name and
     * count. It is the view picker: it opens the views menu, a dropdown on a desktop and a sheet on a phone (GP-360).
     */
    function titleHtml(icon, name, count = '', tag = ''){
      const inner = `<span class="crm-pick-icon" aria-hidden="true"><i class="fas ${esc(icon)}"></i></span>
        <span class="crm-pick-text"><span class="crm-pick-line"><span class="crm-pick-name">${esc(name)}</span>${tag}</span>${count ? `<span class="crm-count">${esc(count)}</span>` : ''}</span>`;
      // A view opened from its pin is its own tab, titled with its icon and name; its title still opens the views menu,
      // which then lists the other views to go to (GP-720). The open saved view can be dragged from its title onto the
      // left column, unless it is there already.
      const subview = state.panel === 'view' && state.draft?.id && !aloneView() ? ` data-app-subview="${esc(`${APP_ID}:${state.draft.id.toLowerCase()}`)}"` : '';
      return `<div class="crm-title"><h2><button type="button" class="crm-view-pick" data-rail-toggle${subview} aria-haspopup="true" aria-controls="crm-views-menu" aria-expanded="${host.classList.contains('rail-open')}" title="${esc(name)}">
        ${inner}
        <i class="fas fa-chevron-down crm-pick-caret" aria-hidden="true"></i></button></h2></div>`;
    }

    // ---- One-tap filters and tile size (crm/kinds.js) ------------------------------
    const sizes = (def) => !!window.FirstMateViewKinds && !!kinds() && (def.layout === 'tiles' || ownLayout(def.layout)?.sizes === true);
    /** Bigger or smaller tiles follow the slider; nothing is asked for again, and nothing needs saving. */
    function sizeSlider(place, def){
      const id = state.draft?.id, live = (size) => {
        kinds().setTileSize(id, size);
        host.querySelector('.crm-content > .crm-tiles')?.style.setProperty('--tile-w', `${kinds().tileWidth(size)}px`);
        own?.handle?.update(); watchMore();
      };
      place.append(window.FirstMateViewKinds.sizeControl(kinds().tileSize(id, def), { live }).node);
    }
    /** The chips over a view: its one-tap filters with how many each holds, then the fields to pick from. Only what changed is written. */
    function renderTaps(){
      const row = host.querySelector('.crm-taps'); if (!row) return;
      const def = state.panel === 'view' && state.draft ? normalizedDefinition(state.draft.definition) : null, kind = def && collectionInfo(state.draft.collection);
      const current = def && state.resultCollection === state.draft.collection ? state.result : null;
      const html = !def || kind.rowless || !kinds() ? '' : kinds().tapsHtml({ definition: def, segment: segmentNow(), counts: current?.segments, fields: current?.fields, kind, picks: state.picks, L, term });
      if (row.hidden !== !html) row.hidden = !html;
      if (row.dataset.html === html) return;
      row.dataset.html = html;
      if (row.childElementCount && window.PlatformUI?.patchChildren) window.PlatformUI.patchChildren(row, html); else row.innerHTML = html;
    }
    function tapSegment(id){
      const next = id === segmentNow() ? '' : id;
      if (next === segmentNow()) return;
      state.segment = next; state.selected.clear(); renderTaps(); query();
    }
    function openQuick(anchor, key){
      if (state.pop?.quick === key) { closePop(); return; }
      const field = fieldByKey(key); if (!field) return;
      const el = openPop(anchor, kinds().pickHtml(field, state.picks, { L, term }), { width: 240, role: 'menu' });
      state.pop.quick = key;
      el.addEventListener('input', (e) => { if (!e.target.matches('[data-tap-search]')) return; const q = text(e.target.value).toLowerCase(); el.querySelectorAll('[data-tap-value]').forEach((b) => { b.hidden = !!q && !b.textContent.toLowerCase().includes(q); }); });
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-tap-value]'); if (!b) return;
        state.picks = kinds().togglePick(state.picks, field, b.dataset.tapValue);
        const on = new Set(arr(state.picks[key]));
        el.querySelectorAll('[data-tap-value]').forEach((o) => o.setAttribute('aria-checked', String(on.has(o.dataset.tapValue))));
        state.selected.clear(); renderTaps(); query();
        if (['date', 'bool'].includes(field.type)) closePop();
      });
    }

    // ---- Filters -------------------------------------------------------------
    function ruleSummary(rule){
      const field = fieldByKey(rule.field);
      const label = field ? term(field.term, field.label) : rule.field;
      const op = opsFor(field?.type || 'text').find(([id]) => id === rule.operator)?.[1] || rule.operator;
      if (['is_present', 'is_missing'].includes(rule.operator)) return `<b>${esc(label)}</b> ${esc(op)}`;
      const values = arr(Array.isArray(rule.value) ? rule.value : [rule.value]).map((v) => displayValue(field, v));
      return `<b>${esc(label)}</b> ${esc(op)} <b>${esc(values.join(', '))}</b>`;
    }
    function displayValue(field, value){
      if (value === '$me') return L('me', 'me');
      if (value === '$my_branches') return L('my_branches', 'my branches');
      if (value === '$my_departments') return L('my_departments', 'my departments');
      const rel = RELATIVE.find(([v]) => v === value); if (rel) return rel[1];
      if (field?.type === 'bool') return String(value) === 'true' ? L('yes', 'Yes') : L('no', 'No');
      const opt = arr(field?.options).find((o) => o.value === String(value)); if (opt) return opt.label;
      if (field?.type === 'money') return money(Number(value) * 100) || String(value);
      return String(value);
    }
    /**
     * View: one header button for how the view looks (Filters, Display and, on an overview, its widgets). It carries
     * the number of filters on; narrow, it is an icon with that number.
     */
    function viewButtonHtml(){
      const rules = arr(normalizedDefinition(state.draft?.definition).filter.rules);
      const label = L('ov_view', 'View');
      return `<button type="button" class="crm-btn crm-filters-btn crm-view-btn${rules.length ? ' is-on' : ''}" data-view-pop aria-haspopup="menu" aria-expanded="${state.pop?.filters || state.pop?.viewPop ? 'true' : 'false'}" aria-label="${esc(rules.length ? (rules.length === 1 ? L('ov_view_filter_one', 'View, 1 filter on') : L('ov_view_filters_n', 'View, {n} filters on', { n: rules.length })) : label)}" title="${esc(label)}"><i class="fas fa-sliders" aria-hidden="true"></i><span>${esc(label)}</span>${rules.length ? `<b class="crm-filter-count">${rules.length}</b>` : ''}</button>`;
    }
    function renderFilters(){
      const button = host.querySelector('.crm-head [data-view-pop]');
      if (!button || state.panel !== 'view' || !state.draft) return;
      button.outerHTML = viewButtonHtml();
    }
    /** The filters panel from the View button (F, the command menu, a new view). */
    function openFilters(options){ const button = host.querySelector('.crm-head [data-view-pop]'); if (button) openFiltersPanel(button, options); }
    /** The View menu: Filters, Display and (on an overview) Widgets › Edit layout and Add widget. */
    /** The view pinned from the menu while it was on screen: it stays on screen (onSubviews). */
    let keepOnScreen = '';
    /** Puts a view on the left column or takes it off (left-column-pins.js); the menu shows the change at once. */
    function toggleLeftPin(id){
      const api = pins(); if (!api?.setPinned) return;
      const key = `${APP_ID}:${id.toLowerCase()}`, on = !!api.isPinned?.(key);
      // Pinning the view on screen keeps it on screen (a view pinned out is otherwise left for the default view).
      if (!on && state.panel === 'view' && state.draft?.id === id) {
        keepOnScreen = id;
        if (!navigation?.applying) navigation?.replace?.({ tab:'crm', crmView:id }, { source:'crm-view', ownedKeys:['crmView'] });
      }
      const done = api.setPinned(key, !on);
      api.refresh?.(); renderRail();
      Promise.resolve(done).then(() => { if (host.isConnected) renderRail(); }, () => { if (host.isConnected) { renderRail(); toast(L('pin_failed', 'That could not be saved. Try again.'), false); } });
    }

    function openViewPop(anchor){
      if (state.pop?.viewPop || state.pop?.filters) { closePop(); renderFilters(); return; }
      const def = normalizedDefinition(state.draft.definition), n = arr(def.filter.rules).length;
      const widgets = def.layout === 'overview' && typeof overview?.handle?.edit === 'function';
      const item = (action, icon, label, hint = '') => `<button type="button" class="crm-pop-item" role="menuitem" data-vp="${action}"><i class="fas ${icon}" aria-hidden="true"></i><span class="crm-vp-label">${esc(label)}</span>${hint ? `<span class="crm-pop-hint">${esc(hint)}</span>` : ''}</button>`;
      const el = openPop(anchor, `<h5>${esc(L('ov_filters', 'Filters'))}</h5>
        ${item('filters', 'fa-filter', n ? (n === 1 ? L('ov_filter_on_one', '1 filter on') : L('ov_filters_on_n', '{n} filters on', { n })) : L('ov_add_filters', 'Filter the rows'), 'F')}
        <h5>${esc(L('display', 'Display'))}</h5>
        ${item('display', 'fa-table-columns', def.layout === 'tiles' ? L('ov_display_tiles', 'Group, sort and tiles') : L('ov_display_options', 'Group, sort and columns'))}
        ${widgets ? `<h5>${esc(L('ov_widgets', 'Widgets'))}</h5>${item('edit', 'fa-pen-ruler', L('dash_edit_layout', 'Edit layout'))}${item('add', 'fa-plus', L('dash_add_widget', 'Add widget'))}` : ''}
        <h5>${esc(L('vp_this_view', 'This view'))}</h5>
        ${item('details', 'fa-pen', L('vd_menu', 'Name, icon and description'))}
        ${item('start_over', 'fa-wand-magic-sparkles', L('so_menu', 'Start over from a suggestion'))}`, { width: 260, alignRight: true, role: 'menu' });
      state.pop.viewPop = true;
      anchor.setAttribute('aria-expanded', 'true');
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-vp]'); if (!b) return;
        const action = b.dataset.vp; closePop();
        const button = host.querySelector('.crm-head [data-view-pop]') || anchor;
        if (action === 'filters') return openFiltersPanel(button);
        if (action === 'display') return openDisplay(button);
        if (action === 'edit') return overview?.handle?.edit(true);
        if (action === 'add') return overview?.handle?.openLibrary();
        if (action === 'details') return openViewDetails(button);
        if (action === 'start_over') return openStartOver(button);
      });
    }
    /** The Filters panel: every condition of the view, in the one condition contract (the filter editor). */
    function openFiltersPanel(anchor, options = {}){
      if (state.pop?.filters) { closePop(); renderFilters(); return; }
      openFilterEditor(anchor, -1, options);
      if (state.pop) state.pop.filters = true;
      anchor.setAttribute('aria-expanded', 'true');
    }

    /**
     * Save, floating small at the bottom right (GP-722), only while the view has a real edit (dirty(): not a layout
     * switch or a look at another part of the pipeline) or is a new view with filters. Its caret holds Discard and
     * Save as new view. Written only when what it shows changes.
     */
    function renderSavebar(){
      const bar = host.querySelector('.crm-savebar'); if (!bar) return;
      const view = state.saved;
      const show = state.panel === 'view' && !!(dirty() || (!state.draft?.id && arr(normalizedDefinition(state.draft?.definition).filter.rules).length));
      if (bar.hidden === show) bar.hidden = !show;
      if (!show) { if (state.pop?.savePop) closePop(); return; }
      const canSaveHere = !!(view?.id && view.editable);
      const note = view?.id ? L('changed_view', 'You changed this view. The change is only yours until you save it.') : L('unsaved_view', 'This view is not saved yet.');
      const primary = canSaveHere
        ? `<button type="button" class="crm-btn small primary" data-save>${esc(view.visibility === 'private' ? L('save', 'Save') : L('save_for_everyone', 'Save for everyone'))}</button>`
        : `<button type="button" class="crm-btn small primary" data-save-as>${esc(L('save_as_new', 'Save as new view'))}</button>`;
      const menu = canSaveHere || view?.id ? `<button type="button" class="crm-btn small primary icon" data-save-menu aria-haspopup="menu" aria-expanded="false" aria-label="${esc(L('more', 'More'))}"><i class="fas fa-chevron-down" aria-hidden="true"></i></button>` : '';
      const html = `<span class="crm-savebar-note" role="status" title="${esc(note)}"><i class="fas fa-pen" aria-hidden="true"></i><span>${esc(note)}</span></span>${primary}${menu}`;
      if (bar.dataset.html !== html) { bar.dataset.html = html; bar.innerHTML = html; }
    }
    /** The save caret's menu: Discard (a saved view) and Save as new view (when Save saves this one). */
    function openSaveMenu(anchor){
      if (state.pop?.savePop) { closePop(); return; }
      const view = state.saved, canSaveHere = !!(view?.id && view.editable);
      const item = (action, icon, label) => `<button type="button" class="crm-pop-item" role="menuitem" data-sm="${action}"><i class="fas ${icon}" aria-hidden="true"></i><span class="crm-vp-label">${esc(label)}</span></button>`;
      const el = openPop(anchor, `${canSaveHere ? item('as', 'fa-copy', L('save_as_new', 'Save as new view')) : ''}${view?.id ? item('discard', 'fa-rotate-left', L('discard', 'Discard')) : ''}`, { width: 220, alignRight: true, role: 'menu' });
      state.pop.savePop = true; anchor.setAttribute('aria-expanded', 'true');
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-sm]'); if (!b) return;
        closePop(); anchor.setAttribute('aria-expanded', 'false');
        if (b.dataset.sm === 'as') return saveAsNew(host.querySelector('.crm-savebar [data-save-menu]') || anchor);
        state.draft = draftOf(state.saved, normalizedDefinition(state.draft.definition).layout); state.search = ''; renderShell(); query();
      });
    }

    function renderLoading(){
      const content = host.querySelector('.crm-content'); if (!content) return;
      if (!content.querySelector('.crm-loading')) content.insertAdjacentHTML('afterbegin', '<div class="crm-loading" role="progressbar" aria-label="Loading"></div>');
    }

    // ---- Rendering a view -------------------------------------------------------
    function renderView(){
      // Anything else drawn during a transition ends it at once (GP-698).
      if (morph && !morph.rendering) endMorph();
      if (state.panel !== 'view') return;
      renderHeader();
      const content = host.querySelector('.crm-content'); if (!content) return;
      content.classList.remove('crm-fill');
      content.querySelector('.crm-loading')?.remove();
      // Tiles and boards sit on the page's grey in the full view (GP-700); their widgets keep a background.
      const isAgent = isAssistant();
      if (!isAgent) destroyAgentPage();
      host.classList.toggle('crm-agent-on', isAgent);
      host.classList.toggle('crm-no-pick', !selectable());
      if (isAgent) { destroyOverview(); destroyMap(); content.classList.remove('crm-bare'); renderBulkbar(); renderAgentPage(content); return; }
      const bare = !state.error && (['tiles', 'board', 'pipeline'].includes(normalizedDefinition(state.draft.definition).layout) || !!ownLayout(normalizedDefinition(state.draft.definition).layout));
      if (content.classList.contains('crm-bare') !== bare) content.classList.toggle('crm-bare', bare);
      // The full-screen pipeline (GP-717) is the overview with its one pipeline widget as the whole view.
      const isOverview = !state.error && !!state.result && ['overview', 'pipeline'].includes(normalizedDefinition(state.draft.definition).layout);
      if (!isOverview) destroyOverview();
      // The map (GP-700) draws its own empty state and keeps its map between queries.
      const isOwn = !state.error && !!ownLayout(normalizedDefinition(state.draft.definition).layout);
      if (!isOwn) destroyOwn();
      const isMap = !state.error && normalizedDefinition(state.draft.definition).layout === 'map';
      if (!isMap) destroyMap();
      if (isOwn) { renderOwn(content); renderBulkbar(); return; }
      if (isMap) { renderMap(content); return; }
      if (isOverview) { renderOverview(content); renderBulkbar(); return; }
      if (state.error) { content.innerHTML = `<div class="crm-empty"><h3>${esc(L('query_failed_title', 'This view could not be loaded'))}</h3><p>${esc(state.error)}</p><button type="button" class="crm-btn" data-requery>${esc(L('try_again', 'Try again'))}</button></div>`; return; }
      const result = state.result; if (!result) { content.innerHTML = '<div class="crm-loading"></div>'; return; }
      const def = normalizedDefinition(state.draft.definition);
      if (!result.rows.length && !arr(result.groups).some((g) => g.count)) {
        const filtered = arr(def.filter.rules).length || state.search;
        content.innerHTML = `<div class="crm-empty"><h3>${esc(filtered ? L('nothing_matches', 'Nothing matches') : L('nothing_here', 'Nothing here yet'))}</h3><p>${esc(filtered ? L('nothing_matches_hint', 'Try removing a filter or clearing the search.') : L('nothing_here_hint', 'New records show up here as they arrive.'))}</p></div>`;
        renderBulkbar(); return;
      }
      // What is already shown is patched (GP-528, GP-772): cards and rows keep their nodes, lists and columns their scroll, a moved card flies.
      const patch = window.PlatformUI?.patchChildren;
      if (def.layout === 'board' && patch && content.querySelector(':scope > .crm-board')) patch(content, boardHtml(result, def), { key: (node) => node.dataset?.row ?? node.dataset?.col ?? null });
      else if (def.layout === 'board') content.innerHTML = boardHtml(result, def);
      else if (def.layout === 'calendar') content.innerHTML = agendaHtml(result);
      else if (def.layout === 'tiles' && window.FirstMateCrmLayouts) {
        const html = window.FirstMateCrmLayouts.tilesHtml({ result, def, kind: collectionInfo(state.draft.collection), width: kinds()?.tileWidth(kinds().tileSize(state.draft.id, def)), collection: state.draft.collection, orgId, selected: state.selected, openRow: state.openRow, count: (value) => groupCount(result, value), more: (value) => moreHtml(value, rowsLeft(result, value)), when, fullDate, emptyLabel: emptyGroupLabel, L });
        // Patched, not redrawn, when it is already there (incremental-refresh.md): tiles keep their nodes and the scroll.
        if (patch && content.querySelector(':scope > .crm-tiles')) patch(content, html, { key: (node) => node.dataset?.row ?? (node.classList?.contains('crm-tiles') ? 'tiles' : null) });
        else content.innerHTML = html;
      }
      else if (patch && content.querySelector(':scope > .crm-table')) keepPlace(content, () => patch(content, listHtml(result, def), { key: (node) => node.dataset?.row ?? (node.dataset?.groupHead !== undefined ? `head:${node.dataset.groupHead}` : node.dataset?.rowsOf !== undefined ? `rows:${node.dataset.rowsOf}` : null) }));
      else content.innerHTML = listHtml(result, def);
      if (def.layout === 'list') { watchStack(content); syncChecks(); }
      watchMore();
      if (state.loading && !state.quietLoading) renderLoading();
      renderBulkbar();
      if (def.layout === 'board') { bindBoard(content); listActions()?.board(content); }
    }

    function visibleColumns(def){
      const cols = arr(def.columns).filter((key) => fieldByKey(key));
      return cols.length ? cols : fields().filter((f) => f.column).map((f) => f.key);
    }
    /** "1 lead", "12 leads": the collection's own words, from the terminology catalog. */
    function countLabel(collection, n){
      const kind = collectionInfo(collection), one = n === 1;
      if (rowless(collection)) return '';
      return `${Number(n).toLocaleString()} ${(one ? term(kind.one.term, kind.one.label) : term(kind.term, kind.label)).toLowerCase()}`;
    }
    /** What a group with no value is called: leads with no scope are new leads. */
    function emptyGroupLabel(key){
      return ['stage_id', 'scope_template_id'].includes(key) ? term('crm.new_leads', 'New leads') : L('not_set', 'Not set');
    }
    function cellHtml(field, row){
      const value = row[field.key];
      if (value == null || value === '' || (Array.isArray(value) && !value.length)) return '<span class="crm-dim">—</span>';
      switch (field.type) {
        case 'money': return esc(money(value));
        case 'number': return esc(Number(value).toLocaleString());
        case 'bool': return value === true ? '<i class="fas fa-check" aria-label="Yes"></i>' : '<span class="crm-dim">—</span>';
        case 'date': {
          const late = field.key.includes('due') && Date.parse(value) < Date.now();
          return `<span title="${esc(fullDate(value))}" class="${late ? 'crm-due-late' : ''}">${esc(when(value))}</span>`;
        }
        case 'select': {
          const opt = arr(field.options).find((o) => o.value === String(value));
          return opt ? `<span class="crm-pill" style="${opt.color ? `color:${esc(opt.color)};background:${esc(opt.color)}14` : ''}"><span class="dot"></span>${esc(opt.label)}</span>` : esc(String(value).replace(/_/g, ' '));
        }
        case 'user': {
          const ids = Array.isArray(value) ? value : [value];
          return ids.slice(0, 2).map((id) => { const name = arr(field.options).find((o) => o.value === id)?.label || state.result?.labels?.[`user:${id}`] || id; return `<span class="crm-person"><span class="crm-avatar">${esc(initials(name))}</span>${esc(name)}</span>`; }).join(' ') + (ids.length > 2 ? ` <span class="crm-dim">+${ids.length - 2}</span>` : '');
        }
        case 'multi': return arr(value).slice(0, 3).map((v) => `<span class="crm-tag">${esc(arr(field.options).find((o) => o.value === v)?.label || v)}</span>`).join('') + (arr(value).length > 3 ? `<span class="crm-dim">+${arr(value).length - 3}</span>` : '');
        default: return esc(Array.isArray(value) ? value.join(', ') : value);
      }
    }
    const listColumns = (def) => visibleColumns(def).map(fieldByKey).filter(Boolean);
    const isNumber = (f) => ['number', 'money'].includes(f.type);
    function rowHtml(r, cols){
      const on = state.selected.has(r.id);
      return `<tr data-row="${esc(r.id)}" aria-selected="${on}" class="${state.openRow === r.id ? 'crm-row-open' : ''}"><td class="crm-check"><input type="checkbox" data-select="${esc(r.id)}" aria-label="${esc(L('select', 'Select'))}" ${on ? 'checked' : ''}></td>${cols.map((f, i) => `<td data-label="${esc(term(f.term, f.label))}" class="${i === 0 ? 'crm-primary-cell' : ''} ${isNumber(f) ? 'crm-num' : ''}">${cellHtml(f, r)}${i === 0 && f.sub && text(r[f.sub]) && text(r[f.sub]) !== text(r[f.key]) ? `<div class="crm-cell-sub">${esc(r[f.sub])}</div>` : ''}</td>`).join('')}</tr>`;
    }
    const moreRowHtml = (value, left, span) => left ? `<tr class="crm-more-line"><td colspan="${span}">${moreHtml(value, left)}</td></tr>` : '';
    const safeColor = (color) => /^#[0-9a-f]{3,8}$/i.test(text(color)) ? text(color) : '#667085';
    /** What a group is called; an end that holds only the last days says so. */
    const groupLabel = (g, key) => g.end ? (g.end === 'lost' ? term('crm.lost', 'Lost') : L('cancelled_end', 'Cancelled')) : g.value ? g.label : emptyGroupLabel(key);
    const windowLabel = (g) => g.window_days ? L('last_days', 'Last {n} days', { n: g.window_days }) : '';
    /**
     * The list (GP-772): one table whose groups fold. A group's header stays in reach while its rows scroll, stacked with
     * the others at the top and the bottom when they fit (crm.css, "Groups that fold"), and says how many rows and how
     * much money the whole group has, loaded or not.
     */
    function listHtml(result, def){
      const cols = listColumns(def), span = cols.length + 1, sort = def.sort[0];
      const groups = def.group_by ? arr(result.groups).filter((g) => g.count) : [];
      const folded = new Set(groups.length ? foldedGroups(def.group_by, groups) : []);
      const allFolded = groups.length > 0 && folded.size === groups.length;
      const foldButton = groups.length > 1 ? `<button type="button" class="crm-fold-all" data-fold-all="${allFolded ? 'open' : 'fold'}" aria-label="${esc(allFolded ? L('expand_all', 'Expand all') : L('collapse_all', 'Collapse all'))}" title="${esc(allFolded ? L('expand_all', 'Expand all') : L('collapse_all', 'Collapse all'))}"><i class="fas ${allFolded ? 'fa-angles-down' : 'fa-angles-up'}" aria-hidden="true"></i></button>` : '';
      const head = `<tr><th class="crm-check"><input type="checkbox" data-select-all aria-label="${esc(L('select_all', 'Select all'))}"></th>${cols.map((f, i) => `<th class="${isNumber(f) ? 'crm-num' : ''}"><button type="button" data-sort-by="${esc(f.key)}">${esc(term(f.term, f.label))}${sort?.key === f.key ? `<i class="fas fa-arrow-${sort.dir === 'desc' ? 'down' : 'up'}" aria-hidden="true"></i>` : ''}</button>${i === cols.length - 1 ? foldButton : ''}</th>`).join('')}</tr>`;
      if (!groups.length) return `<table class="crm-table"><thead>${head}</thead><tbody data-rows-of="${ALL_ROWS}">${result.rows.map((r) => rowHtml(r, cols)).join('')}${moreRowHtml(ALL_ROWS, rowsLeft(result, ALL_ROWS), span)}</tbody></table>`;
      const rows = new Map(groups.map((g) => [text(g.value), []]));
      // Two pipelines may each have an Appointment stage: those say which pipeline theirs is.
      const names = groups.map((g) => text(g.label)), scopeNames = new Map(arr(fieldByKey('scope_template_id')?.options).map((o) => [o.value, o.label]));
      const pipelineOf = (g) => def.group_by === 'stage_id' && !g.end && names.filter((n) => n === text(g.label)).length > 1 ? text(scopeNames.get(text(g.value).split(':')[0])) : '';
      for (const r of result.rows) rows.get(groupOfRow(r, def.group_by))?.push(r);
      const body = groups.map((g, i) => {
        const value = text(g.value), open = !folded.has(value), label = groupLabel(g, def.group_by), days = windowLabel(g) || pipelineOf(g);
        return `<tbody class="crm-group-head${open ? ' is-open' : ''}${g.end ? ' is-end' : ''}" data-group-head="${esc(value)}" style="--i:${i};--stage-color:${esc(safeColor(g.color))}"><tr><td colspan="${span}"><div class="crm-group-bar"><input type="checkbox" data-select-group="${esc(value)}" aria-label="${esc(L('select_group', 'Select all in {name}', { name: label }))}"><button type="button" class="crm-group-fold" data-fold-group="${esc(value)}" aria-expanded="${open}"><i class="fas fa-chevron-right crm-group-chev" aria-hidden="true"></i><span class="crm-group-dot" aria-hidden="true"></span><span class="crm-group-name">${esc(label)}</span><span class="crm-group-count">${Number(g.count).toLocaleString()}</span>${days ? `<span class="crm-group-note">${esc(days)}</span>` : ''}${g.value_cents ? `<span class="crm-group-sum">${esc(money(g.value_cents))}</span>` : ''}</button></div></td></tr></tbody>`
          + `<tbody class="crm-group-rows" data-rows-of="${esc(value)}" style="--i:${i}">${open ? rows.get(value).map((r) => rowHtml(r, cols)).join('') + moreRowHtml(value, rowsLeft(result, value), span) : ''}</tbody>`;
      }).join('');
      return `<table class="crm-table crm-grouped" style="--n:${groups.length}"><thead>${head}</thead>${body}</table>`;
    }

    // Which groups are folded: a person's own, kept in this browser for each view. Lost and Cancelled start folded.
    const foldStore = () => `fm.crm.folds.${orgId}.${state.draft?.id || state.draft?.collection || ''}`;
    function folds(){
      const at = foldStore();
      if (state.foldsAt !== at) { state.foldsAt = at; try { state.folds = obj(JSON.parse(localStorage.getItem(at) || '{}')); } catch { state.folds = {}; } }
      return state.folds;
    }
    const isFolded = (key, value) => { const own = folds()[`${key}|${value}`]; return own === undefined ? value.startsWith('end:') : own === 1; };
    /** The folded ones of these groups, and the ends, which a first request does not know of yet. */
    const foldedGroups = (key, groups) => (groups.length ? groups.map((g) => text(g.value)) : [...new Set([...Object.keys(folds()).filter((k) => k.startsWith(`${key}|`)).map((k) => k.slice(key.length + 1)), 'end:lost', 'end:cancelled'])]).filter((value) => value.length <= 400 && isFolded(key, value));
    function setFolded(values, fold){
      const key = groupKeyNow(), own = folds();
      for (const value of values) own[`${key}|${value}`] = fold ? 1 : 0;
      try { localStorage.setItem(foldStore(), JSON.stringify(own)); } catch { /* private browsing: kept until the page closes */ }
    }
    function foldAll(fold){ setFolded(arr(state.result?.groups).map((g) => text(g.value)), fold); renderView(); host.querySelector('.crm-content').scrollTop = 0; }
    /**
     * A press on a group's header folds or opens it. One whose rows are out of sight (its header waits in the stack at
     * the top or the bottom) goes to them instead.
     */
    function pressGroup(value){
      const content = host.querySelector('.crm-content');
      const head = content?.querySelector(`[data-group-head="${CSS.escape(value)}"]`), rows = content?.querySelector(`[data-rows-of="${CSS.escape(value)}"]`); if (!head || !rows) return;
      const bar = () => (head.querySelector('td') || head).getBoundingClientRect(), box = content.getBoundingClientRect();
      const stacked = content.querySelector('.crm-grouped')?.classList.contains('is-stacked');
      const heads = [...content.querySelectorAll('.crm-group-head')], at = heads.indexOf(head), high = bar().height;
      const thead = content.querySelector('thead')?.getBoundingClientRect().height || 0;
      // Where the group's rows start under the headers above them, and where the headers below begin.
      const top = box.top + thead + (stacked ? at + 1 : 1) * high, bottom = box.bottom - (stacked ? (heads.length - 1 - at) * high : 0);
      const place = () => rows.getBoundingClientRect();
      // A long way is jumped: gliding past the groups between would load each of them, and push this one further off.
      const go = () => { const by = place().top - top; content.scrollBy({ top: by, behavior: reducedMotion() || Math.abs(by) > box.height ? 'auto' : 'smooth' }); };
      const fold = !isFolded(groupKeyNow(), value), r = place();
      if (fold && r.height && Math.min(r.bottom, bottom) - Math.max(r.top, top) < 20) { go(); return; }
      const above = r.top - top, was = content.scrollTop;
      setFolded([value], fold); renderView();
      content.scrollTop = was;
      const showOpened = () => { if (!fold && rows.isConnected && place().top > bottom - 90) go(); };
      if (!fold && !rowsOfGroup(state.result, value).length) void loadMore(value).then(showOpened);
      // Folding a group read half way leaves its header where it was; opening one at the bottom brings its rows up.
      if (fold && above < 0) content.scrollTop += above;
      else showOpened();
    }
    /** Headers stack while they take at most two fifths of the list; more than that and only the current one stays. */
    function stackGroups(){
      const content = host.querySelector('.crm-content'), table = content?.querySelector(':scope > .crm-grouped'); if (!table) return;
      const high = table.querySelector('.crm-group-head td')?.offsetHeight || 40, thead = table.querySelector('thead')?.offsetHeight || 0;
      const n = table.querySelectorAll('.crm-group-head').length, stacked = n * high <= content.clientHeight * .42;
      if (table.classList.contains('is-stacked') !== stacked) table.classList.toggle('is-stacked', stacked);
      const wanted = [`${high}px`, `${thead}px`];
      ['--group-h', '--thead-h'].forEach((name, i) => { if (content.style.getPropertyValue(name) !== wanted[i]) content.style.setProperty(name, wanted[i]); });
    }
    let stackObserver = null;
    function watchStack(content){
      if (!stackObserver && typeof ResizeObserver === 'function') { stackObserver = new ResizeObserver(() => stackGroups()); stackObserver.observe(content); }
      stackGroups();
    }

    // ---- Checked rows -----------------------------------------------------------------------------------------------
    /** Checked rows, those a group's or the whole list's box checked without loading them included. */
    function pickedRows(){
      const out = new Map([...state.picked].filter(([id]) => state.selected.has(id)));
      for (const r of arr(state.result?.rows)) if (state.selected.has(r.id)) out.set(r.id, r);
      return [...out.values()];
    }
    async function selectRows(box, group){
      const on = box.checked;
      if (!on) { for (const r of pickedRows()) if (group === undefined ? !r._end : groupOfRow(r, groupKeyNow()) === group) state.selected.delete(r.id); }
      else {
        const result = state.result; box.disabled = true;
        const key = state.resultKey;
        // Another view, filter or search came up meanwhile: what was asked for is not on the screen any more.
        try { const rows = await everyRow(group); if (result && state.resultKey === key) for (const r of rows) { state.picked.set(r.id, r); state.selected.add(r.id); } }
        catch (error) { toast(error?.message || L('failed', 'That did not work.'), false); }
        box.disabled = false;
      }
      renderView();
    }
    /** The boxes over the rows: checked when every row under them is, half when some are. */
    function syncChecks(){
      const content = host.querySelector('.crm-content'), result = state.result; if (!content || !result || !content.querySelector('.crm-table')) return;
      const key = groupKeyNow(), counts = new Map(); let own = 0;
      for (const r of state.selected.size ? pickedRows() : []) { const v = groupOfRow(r, key); counts.set(v, (counts.get(v) || 0) + 1); if (!r._end) own += 1; }
      const set = (box, n, total) => { if (!box) return; box.checked = total > 0 && n >= total; box.indeterminate = n > 0 && n < total; };
      set(content.querySelector('[data-select-all]'), own, result.rows.some((r) => r._end) ? withoutEnds(result).groups.reduce((n, g) => n + g.count, 0) : result.total);
      content.querySelectorAll('[data-select-group]').forEach((box) => set(box, counts.get(box.dataset.selectGroup) || 0, groupCount(result, box.dataset.selectGroup)));
    }

    // Board cards and columns are the shared stage board (GP-528, libraries/stage-board/stage-board.js, .fm-stage-*), the
    // same look and the same drag and drop as My Projects' Stages; crm.css "Board" keeps only what is the CRM's own.
    /** Cards move on a board of stages, or of contacts grouped by a select field they can write (crm-overview.md, "Contact boards"). */
    function boardMovable(){
      const collection = state.draft?.collection;
      const movable = collectionInfo(collection).movable;
      if (movable === 'always') return true;
      if (movable !== 'writable_field') return false;
      const field = fieldByKey(normalizedDefinition(state.draft.definition).group_by);
      return field?.type === 'select' && field.writable === true;
    }
    function cardHtml(r, collection){
      const draggable = boardMovable();
      const card = collectionInfo(collection).card || { title:['name', 'title'], sub:[] }, title = card.title.map((k) => text(r[k])).find(Boolean) || '';
      // A lead named by its address does not repeat the address under it.
      const sub = card.sub.map((k) => text(r[k])).find((v) => v && v !== title) || '';
      const meta = [];
      if (r.value_cents) meta.push(`<span><i class="fas fa-dollar-sign" aria-hidden="true"></i>${esc(money(r.value_cents).replace('$', ''))}</span>`);
      if (r.next_appointment_at) meta.push(`<span title="${esc(fullDate(r.next_appointment_at))}"><i class="far fa-calendar" aria-hidden="true"></i>${esc(when(r.next_appointment_at))}</span>`);
      if (r.due_at) meta.push(`<span class="${Date.parse(r.due_at) < Date.now() ? 'crm-due-late' : ''}"><i class="far fa-clock" aria-hidden="true"></i>${esc(when(r.due_at))}</span>`);
      if (r.start_at) meta.push(`<span><i class="far fa-clock" aria-hidden="true"></i>${esc(fullDate(r.start_at))}</span>`);
      // An opportunity's footer says how long it has sat in its stage (age since created when the server has no stage time).
      let foot = '';
      if (collection === 'opportunities') {
        const inStage = r.days_in_stage != null;
        const days = inStage ? r.days_in_stage : r.age_days;
        if (days != null) foot = `<span class="crm-card-days" title="${esc(inStage ? L('days_in_stage_tip', 'In this stage since {date}', { date: fullDate(r.stage_entered_at) }) : L('age', 'Age'))}"><i class="fas fa-hourglass-half" aria-hidden="true"></i>${esc(inStage ? L('days_in_stage', '{n}d in stage', { n: days }) : L('days_old', '{n}d old', { n: days }))}</span>`;
      }
      return `<div class="crm-card fm-stage-card" data-row="${esc(r.id)}" ${draggable ? 'draggable="true"' : ''} tabindex="0"><div class="crm-card-top fm-stage-card-top"><div class="crm-card-title fm-stage-card-name">${esc(title || L('untitled', 'Untitled'))}</div>${draggable ? `<span class="crm-card-handle fm-stage-handle" title="${esc(L('drag_to_move', 'Drag to another column'))}" aria-hidden="true"><i class="fas fa-grip-vertical"></i></span>` : ''}</div>${sub ? `<div class="crm-card-sub">${esc(sub)}</div>` : ''}${meta.length ? `<div class="crm-card-meta">${meta.join('')}</div>` : ''}${foot ? `<div class="crm-card-foot fm-stage-card-foot">${foot}<span>${esc(L('open', 'Open'))} <i class="fas fa-chevron-right" aria-hidden="true"></i></span></div>` : ''}</div>`;
    }
    function boardHtml(result, def){
      const groupKey = def.group_by || defaultGroup(state.draft.collection);
      let groups = arr(result.groups);
      // A board of stages shows only the stages of the scopes its rows are in, plus the rows with no scope yet, then the
      // pipeline's ends (GP-772): Cancelled and Lost.
      if (groupKey === 'stage_id') {
        const staying = result.rows.filter((r) => !r._end), scopes = new Set([...pipelineIds(), ...(staying.length ? [] : result.rows.map((r) => text(r.scope_template_id)))].filter(Boolean));
        groups = groups.filter((g) => !g.value || g.end || scopes.has(g.value.split(':')[0]));
        if (!groups.some((g) => !g.value) && staying.some((r) => !text(r.stage_id))) groups = [{ value:'', label:'', count:staying.filter((r) => !text(r.stage_id)).length, value_cents:0 }, ...groups];
      }
      const movable = boardMovable();
      const byValue = new Map(groups.map((g) => [text(g.value), []]));
      for (const r of result.rows) byValue.get(groupOfRow(r, groupKey))?.push(r);
      const cols = groups.map((g) => {
        const rows = byValue.get(text(g.value)), label = groupLabel(g, groupKey), days = windowLabel(g);
        const below = [g.value_cents ? `<b>${esc(money(g.value_cents))}</b>` : '', days ? `<span>${esc(days)}</span>` : ''].join('');
        return `<section class="crm-col fm-stage-col${g.end ? ' is-end' : ''}" data-col="${esc(g.value)}" aria-label="${esc(label)}" style="--stage-color:${esc(safeColor(g.color))}">${window.FirstMateStageBoard.headHtml({ name: label, icon: g.icon, count: g.count, classes: { head: 'crm-col-head' }, dropLabel: movable ? L('drop_here', 'Drop to move here') : '', below: below ? `<div class="crm-col-sum">${below}</div>` : '' })}<div class="crm-col-body fm-stage-list">${rows.length || g.count ? rows.map((r) => cardHtml(r, state.draft.collection)).join('') + moreHtml(text(g.value), rowsLeft(result, text(g.value))) : `<div class="crm-col-empty fm-stage-empty"><i class="fas fa-layer-group" aria-hidden="true"></i>${esc(L('board_column_empty', 'Nothing here'))}</div>`}</div></section>`;
      }).join('');
      return `<div class="crm-board">${cols}</div>`;
    }
    function agendaHtml(result){
      const byDay = new Map();
      for (const r of result.rows) { const k = dayKey(r.start_at) || 'none'; byDay.set(k, [...(byDay.get(k) || []), r]); }
      return `<div class="crm-agenda">${[...byDay].map(([k, rows]) => `<div class="crm-agenda-day"><h4>${esc(k === 'none' ? L('no_date', 'No date') : new Date(`${k}T12:00:00`).toLocaleDateString(undefined, { weekday:'long', month:'long', day:'numeric' }))}</h4>${rows.map((r) => {
        const confirm = arr(fieldByKey('confirmation')?.options).find((o) => o.value === r.confirmation);
        return `<div class="crm-agenda-item" data-row="${esc(r.id)}" tabindex="0"><span class="crm-agenda-time">${esc(timeOf(r.start_at))}</span><span><b>${esc(r.contact_name || r.title)}</b><br><span class="crm-dim">${esc([r.title, r.address].filter(Boolean).join(' · '))}</span></span>${confirm ? `<span class="crm-pill" style="color:${esc(confirm.color || '#344054')};background:${esc(confirm.color || '#344054')}14"><span class="dot"></span>${esc(confirm.label)}</span>` : ''}</div>`;
      }).join('')}</div>`).join('')}</div>`;
    }

    // ---- Board drag and drop -------------------------------------------------------
    // The shared stage board (libraries/stage-board/stage-board.js) drags the cards and takes the drops; binding again
    // after a redraw only refreshes its options.
    function bindBoard(content){
      const board = window.FirstMateStageBoard; if (!board) return;
      content.querySelectorAll('.crm-card[draggable="true"]').forEach((card) => board.bindCard(card, { payload: () => card.dataset.row, canStart: () => !state.moving }));
      content.querySelectorAll('.crm-col').forEach((col) => board.bindColumn(col, {
        accepts: (rowId) => !!rowId && boardMovable(),
        onDrop: (rowId) => { void moveCard(rowId, col.dataset.col); }
      }));
    }
    // A drop moves the card at once (the row changes here, the board is patched and the card flies into place), the
    // server is told in the background, and only a refusal moves it back with a toast. Success says nothing.
    async function moveCard(rowId, groupValue){
      const row = arr(state.result?.rows).find((r) => r.id === rowId); if (!row) return;
      const def = normalizedDefinition(state.draft.definition), key = def.group_by || defaultGroup(state.draft.collection);
      const from = groupOfRow(row, key);
      let end = arr(state.result?.groups).find((g) => g.end && g.value === groupValue) || null;
      if (from === text(groupValue)) return;
      const [templateId, stageId] = text(groupValue).split(':');
      let refusal = '', commitEnd = null;
      const contactField = state.draft.collection === 'contacts' && boardMovable();
      if (contactField) { /* the contact's own field, written below */ }
      else if (end) {
        // A lead that leaves a stage it can be cancelled from is a cancellation, whichever of the two it is dropped on.
        const cancelled = arr(state.result?.groups).find((g) => g.end === 'cancelled');
        const inWindow = Date.parse(row.rescission_until) > Date.now();
        if (end.end === 'lost' && cancelled && (inWindow || arr(cancelled.from).includes(from))) { end = cancelled; groupValue = cancelled.value; }
        if (row._end) refusal = L('end_to_end', 'This lead is already closed. Drop it on a stage to start it again.');
        else if (row.state === 'won' && !inWindow) refusal = L('won_not_lost', 'This one is sold, so it cannot be marked lost here.');
        else if (end.end === 'cancelled' && !inWindow && !arr(end.from).includes(from)) {
          const stages = arr(state.result?.groups).filter((g) => arr(end.from).includes(g.value)).map((g) => g.label);
          refusal = stages.length ? L('cancel_from', 'Only leads in {stages} can be cancelled. Drop it on Lost instead.', { stages: stages.join(', ') }) : L('cancel_not_here', 'This lead cannot be cancelled from here. Drop it on Lost instead.');
        }
        if (!refusal) {
          const reason = end.end === 'cancelled'
            ? await promptDialog(L('cancel_reason', 'What did the customer say?'), '', { title: L('customer_cancelled', 'Customer cancelled') })
            : await promptDialog(L('lost_reason_one', 'Why was it lost?'), '', { title: L('mark_lost', 'Mark lost') });
          if (reason === null || reason === undefined) return;
          commitEnd = () => inWindow ? api().cancelSale(orgId, row.project_id, text(reason)) : window.PlatformAPI.work.markProjectLost(orgId, row.project_id, { reason: text(reason) || 'lost' });
        }
      }
      else if (key === 'stage_id') { if (!templateId) refusal = row._end ? L('reopen_on_stage', 'Drop it on a stage to start it again.') : L('cannot_unscope', 'A lead cannot be moved back to having no scope.'); }
      else if (!(key.startsWith('cf.') && fieldByKey(key)?.type === 'user')) refusal = L('cannot_move', 'Cards on this board cannot be moved.');
      if (refusal) { toast(refusal, false); return; }
      const content = host.querySelector('.crm-content');
      state.moving = true;
      const moved = await window.FirstMateStageBoard?.move({
        root: content, selector: '.crm-card[data-row]', idOf: (node) => node.dataset.row, id: rowId,
        apply: () => moveRowLocally(row, key, groupValue, end),
        render: () => renderView(),
        commit: async () => {
          if (commitEnd) await commitEnd();
          else if (contactField) await writeContactField(row, key, groupValue);
          else if (key === 'stage_id') {
            // A lost lead's scope was stopped: it starts again, at the stage it was dropped on.
            if (from.startsWith('end:') || !row.plan_id || row.scope_template_id !== templateId) {
              const started = await window.PlatformAPI.scopes.startOnProject(orgId, row.project_id, templateId);
              const planId = text(started?.plan?.id);
              if (planId && stageId) await window.PlatformAPI.work.setManualStage(orgId, planId, stageId).catch((error) => toast(error?.message || L('started_first_stage', 'It started at the first stage.'), false));
            } else await window.PlatformAPI.work.setManualStage(orgId, row.plan_id, stageId);
          } else await writeProjectField(row.project_id, key.slice(3), groupValue ? { subject_type:'organization_user', subject_id: groupValue } : null);
        },
        onError: (error) => toast(error?.message || L('move_failed', 'That card could not be moved.'), false)
      });
      state.moving = false;
      // What the server now says (time in stage, sums, a filter the card no longer matches) is patched in, never redrawn.
      if (moved) query({ quiet: true });
    }
    /** Moves a row to another group in the result shown, with the groups' counts and sums; returns the undo. */
    function moveRowLocally(row, key, groupValue, end){
      const before = { ...row }, result = state.result, total = result.total;
      const groupOf = (value) => arr(result.groups).find((g) => text(g.value) === text(value));
      const from = groupOf(groupOfRow(row, key)), to = groupOf(groupValue), cents = Number(row.value_cents) || 0;
      const shift = (group, by) => { if (!group) return; group.count = Math.max(0, (Number(group.count) || 0) + by); group.value_cents = (Number(group.value_cents) || 0) + by * cents; };
      if (end) row._end = groupValue; else { delete row._end; row[key] = groupValue; }
      if (key === 'stage_id' && !end) { row.scope_template_id = text(groupValue).split(':')[0]; row.days_in_stage = 0; row.stage_entered_at = new Date().toISOString(); }
      if (end && !before._end) result.total -= 1; else if (!end && before._end) result.total += 1;
      withoutEnds.of = null; shift(from, -1); shift(to, 1);
      return () => { for (const name of Object.keys(row)) if (!(name in before)) delete row[name]; Object.assign(row, before); result.total = total; withoutEnds.of = null; shift(from, 1); shift(to, -1); };
    }
    /** A contact's select field, through the published contact field writer with the row's revision (crm-overview.md, "Contact boards"). */
    async function writeContactField(row, key, value){
      const path = key.startsWith('cf.') ? key.slice(3) : key;
      const target = { scope:'organization', organizationId: orgId, id: text(row.contact_id || row.id) };
      const written = await window.PlatformAPI.publication.invoke(orgId, 'custom-fields.contact.write', target, { values:{ [path]: value === '' ? null : value }, expectedRevision: Number(row.revision) || undefined }, { version:'1', idempotencyKey: uid() });
      const result = written?.result || written;
      if (result?.status && result.status !== 'succeeded') throw new Error(result.message || L('field_not_saved', 'The field could not be saved.'));
      const revision = Number(result?.revision ?? result?.value?.revision);
      if (revision) row.revision = revision;
    }
    async function writeProjectField(projectId, path, value){
      const target = { scope:'project', organizationId: orgId, projectId };
      const read = await window.PlatformAPI.publication.read(orgId, { provider:'custom-fields-project', export:'contract', target });
      const contract = read.result || read;
      const field = arr(contract.value?.fields).find((f) => f.path === path);
      if (contract.status !== 'ready' || !field?.writable) throw new Error(L('field_not_writable', 'You cannot change this field on that project.'));
      const written = await window.PlatformAPI.publication.invoke(orgId, 'custom-fields.project.write', target, { values:{ [path]: value }, expectedRevision: contract.value.recordRevision }, { idempotencyKey: uid() });
      const result = written.result || written;
      if (result.status && result.status !== 'succeeded') throw new Error(result.message || L('field_not_saved', 'The field could not be saved.'));
    }

    // ---- Overview (docs/architecture/crm-overview.md) -------------------------------------
    // overview.js (with overview.css and the schedule widget) loads the first time an overview is shown.
    let overview = null, overviewPending = null;
    /** One file of the app's, at its own version when the page lists one, else next to this script (with its ?v=). */
    function loadScript(path){
      return new Promise((resolve, reject) => {
        const tag = document.createElement('script');
        const version = window.__FM_APP_FILES?.versions?.[`libraries/${path}`];
        const rel = path.startsWith('apps/crm/') ? path.slice('apps/crm/'.length) : `../../${path}`; // from libraries/apps/crm/
        const base = SCRIPT_SRC ? SCRIPT_SRC.replace(/app\.js(\?.*)?$/, rel) : `../libraries/${path}`;
        tag.src = version ? `${base}?v=${encodeURIComponent(version)}` : SCRIPT_SRC ? SCRIPT_SRC.replace(/app\.js(\?.*)?$/, `${rel}$1`) : base;
        tag.onload = () => resolve();
        tag.onerror = () => reject(new Error(L('ov_missing', 'The overview could not be loaded.')));
        document.head.appendChild(tag);
      });
    }
    function overviewLibrary(){
      if (window.FirstMateCrmOverview?.mount && window.FirstMateDashboard?.mount) return Promise.resolve();
      // CRM bundles (firstmate-apps-manifest.js), so on the portal they are already here at their own content versions;
      // this loads them where the app runs without the manifest: the shared dashboard first, then the overview.
      if (!overviewPending) overviewPending = (window.FirstMateDashboard?.mount ? Promise.resolve() : loadScript('platform-dashboard/dashboard.js'))
        // The pipeline boards' automation marks and arrow router, before the overview that uses them. Without them the
        // pipeline draws its compact tiles, so a file that fails to load never stops the overview.
        .then(() => Promise.all([window.FirstMateAutomationMarks ? null : loadScript('automation-marks/marks.js').catch(() => null), window.FirstMateFlowRouter ? null : loadScript('apps/crm/flow-router.js').catch(() => null)]))
        .then(() => window.FirstMateCrmOverview?.mount ? null : loadScript('apps/crm/overview.js'))
        // The map widget kind (GP-700) registers itself from crm/layouts.js once the overview is there.
        .then(() => mapLibrary().then(() => window.FirstMateCrmLayouts?.registerWidget?.()).catch(() => null))
        .catch((error) => { overviewPending = null; throw error; });
      return overviewPending;
    }
    function renderOverview(content){
      content.classList.add('crm-ov-host');
      const only = normalizedDefinition(state.draft?.definition).layout === 'pipeline' ? 'pipeline' : '';
      if (overview && overview.content === content && content.contains(overview.node) && overview.only === only) {
        overview.handle.update();
        if (state.loading && !state.quietLoading) renderLoading();
        return;
      }
      destroyOverview(); content.classList.add('crm-ov-host');
      if (!window.FirstMateCrmOverview?.mount || !window.FirstMateDashboard?.mount) {
        content.innerHTML = '<div class="crm-loading"></div>';
        overviewLibrary().then(() => { if (state.panel === 'view' && ['overview', 'pipeline'].includes(normalizedDefinition(state.draft?.definition).layout)) renderView(); },
          (error) => { content.innerHTML = `<div class="crm-empty"><h3>${esc(error?.message || '')}</h3><button type="button" class="crm-btn" data-requery>${esc(L('try_again', 'Try again'))}</button></div>`; });
        return;
      }
      const node = document.createElement('div');
      node.className = 'crm-ov-mount';
      content.replaceChildren(node);
      const handle = window.FirstMateCrmOverview.mount(node, {
        orgId, L, view: () => state.draft, filter: () => readFilter(normalizedDefinition(state.draft?.definition), state.draft?.collection), result: () => withoutEnds(state.result), search: () => state.search, only,
        change: (widgets) => changeDraft((def) => { def.overview = { widgets }; }, { query: false }),
        changePipeline: (pipeline) => changeDraft((def) => { def.pipeline = pipeline; }, { query: false }),
        openDrawer: (rowId) => openDrawer(rowId),
        openAutomations: (scope) => window.FirstMateCrmAutomations?.open?.(scope),
        // A stage board's menu (FirstMateStageBoard.menu): the view's rows in that stage (its map id, "<template>:<stage>",
        // as the board groups by stage_id), every one of them, not only those loaded.
        stageMenu: (stageId) => {
          const collection = text(state.draft?.collection), of = (row) => { const v = row.stage_id; return Array.isArray(v) ? text(v[0]) : text(v); };
          const pick = (rows) => arr(rows).filter((row) => of(row) === stageId).map((row) => window.FirstMateCrmActions?.subjectOf?.(row, collection)).filter(Boolean);
          return {
            subjects: async () => {
              try { return pick(await everyRow(groupKeyNow() === 'stage_id' ? stageId : undefined)); }
              catch { return pick(state.result?.rows); }
            },
            subjectTypes: collection === 'contacts' ? ['contact'] : undefined,
            context: { collection, fields: arr(fields()), meta: state.meta || {}, openWorklist: (rows) => openWorklist(rows) },
            onDone: () => { state.selected.clear(); query(); }
          };
        },
        // What the overview's list shows: the view's first rows in order, or those of the stage it is narrowed to.
        stageRows: async (focus) => {
          const result = state.result; if (!result || state.plainQueries || (focus && text(focus.field) !== groupKeyNow())) return null;
          const { ends, per_group, ...body } = viewRequest(); void ends; void per_group;
          const rows = arr((await api().query(orgId, { ...body, limit: OVERVIEW_ROWS, ...(focus ? { group: text(focus.value) } : {}), ...(result.fields_key ? { fields_key: result.fields_key } : {}) })).rows);
          for (const r of rows) state.picked.set(r.id, r);
          return rows;
        },
        // With no list widget, Show these rows shows the view as a list filtered to them (an unsaved change).
        showRows: (patch) => changeDraft((def) => {
          const rule = text(patch?.value) ? { field: patch.field, operator: 'in', value: [patch.value] } : { field: patch.field, operator: 'is_missing' };
          drawAs(def, 'list'); def.filter = { ...(def.filter || { match:'all' }), match: def.filter?.match || 'all', rules: [...arr(def.filter?.rules), rule] };
        }),
        // The pipeline's Lost lane: the view's own one-tap "Lost" as a list, or (without one) this view as that list.
        showLost: () => {
          if (arr(normalizedDefinition(state.draft?.definition).segments).some((s) => s.id === 'lost')) { state.segment = 'lost'; return changeDraft((def) => { drawAs(def, 'list'); }); }
          return changeDraft((def) => { drawAs(def, 'list'); def.group_by = ''; def.filter = { match:'all', rules:[{ field:'state', operator:'in', value:['lost'] }, { field:'lost_at', operator:'after', value:'now-30d' }] }; });
        },
        refresh: () => query({ quiet: true })
      });
      overview = { handle, content, node, only };
      if (state.loading && !state.quietLoading) renderLoading();
    }
    // ---- A kind's own layout and its own way to open a row (crm/kinds.js) ----------------------------------------------
    let own = null;
    const clients = new Map();
    /** The kind's browser file, loaded once with the first view that needs it. */
    function kindClient(kind){
      if (!kind.client) return Promise.resolve();
      if (!clients.has(kind.id)) clients.set(kind.id, loadScript(kind.client).catch((error) => { clients.delete(kind.id); throw error; }));
      return clients.get(kind.id);
    }
    /** What a kind's own drawing is given (view-kinds.js `host`). Its definition is the view as it is read now: the tapped
     *  filters are in its filter, and the person's tile size in its tiles. */
    function kindHost(collection){
      const now = () => normalizedDefinition(state.draft.definition), read = () => { const { segments, segment, ...def } = { ...now(), filter: readFilter(now(), collection) }; void segments; void segment; return { ...def, tiles: { ...(def.tiles || {}), size: kinds()?.tileSize(state.draft?.id, def) } }; };
      return {
        orgId, kind: collection, surface: 'view', scope: {}, canChange: true, term,
        definition: read, search: () => state.search, change: (mutate, options) => changeDraft(mutate, options),
        tools: host.querySelector('.crm-head [data-kind-tools]'),
        open: { project: (id, tab) => openProjectWindow({ id }, tab) },
        /** Rows of this view: `range` for the days shown, `cursor` or `offset` for the next ones. */
        read: (more = {}) => api().query(orgId, { collection, definition: queryDefinition(now(), collection), search: state.search, ...more })
      };
    }
    function destroyOwn(){ if (!own) return; const { handle } = own; own = null; try { handle?.destroy(); } catch { /* already gone */ } }
    function renderOwn(content){
      const collection = state.draft.collection, key = `${collection}:${text(state.draft.id)}`, library = window.FirstMateViewKinds;
      if (!library?.has(collection)) {
        if (!content.querySelector('.crm-loading')) content.innerHTML = '<div class="crm-loading"></div>';
        kindClient(collectionInfo(collection)).then(() => { if (state.panel === 'view' && state.draft?.collection === collection && window.FirstMateViewKinds?.has(collection)) renderView(); },
          (error) => { content.innerHTML = `<div class="crm-empty"><h3>${esc(error?.message || '')}</h3><button type="button" class="crm-btn" data-requery>${esc(L('try_again', 'Try again'))}</button></div>`; });
        return;
      }
      content.classList.add('crm-fill');
      if (own && (own.key !== key || !content.contains(own.handle.root))) destroyOwn();
      if (own) own.handle.update(); else own = { key, handle: library.mount(content, kindHost(collection)) };
    }
    /** A pressed row: the project and contact drawer, or what its kind opens. */
    async function openRow(id){
      const row = rowById(id), kind = collectionInfo(state.draft?.collection); if (!row) return;
      if (kind.opens === 'record') return openDrawer(id);
      try { if (!window.FirstMateViewKinds?.has(kind.id)) await kindClient(kind); window.FirstMateViewKinds?.openRow(kind.id, row, kindHost(kind.id)); }
      catch (error) { toast(error?.message || L('failed', 'That did not work.'), false); }
    }
    // ---- Map layout (GP-700, crm/layouts.js and crm/map-widget.js) ---------------------------------------------------
    let mapView = null, mapPending = null;
    function mapLibrary(){
      if (window.FirstMateCrmMap?.create && window.FirstMateCrmLayouts) return Promise.resolve();
      if (!mapPending) mapPending = (window.FirstMateCrmMap?.create ? Promise.resolve() : loadScript('apps/crm/map-widget.js'))
        .then(() => window.FirstMateCrmLayouts ? null : loadScript('apps/crm/layouts.js'))
        .catch((error) => { mapPending = null; throw error; });
      return mapPending;
    }
    function renderMap(content){
      const layouts = window.FirstMateCrmLayouts;
      if (!window.FirstMateCrmMap?.create || !layouts) {
        content.innerHTML = '<div class="crm-loading"></div>';
        mapLibrary().then(() => { if (state.panel === 'view' && normalizedDefinition(state.draft?.definition).layout === 'map') renderView(); },
          (error) => { content.innerHTML = `<div class="crm-empty"><h3>${esc(error?.message || '')}</h3><button type="button" class="crm-btn" data-requery>${esc(L('try_again', 'Try again'))}</button></div>`; });
        return;
      }
      layouts.floatHeader(host, true);
      if (!mapView || mapView.content !== content || !content.contains(mapView.node)) {
        destroyMap(); layouts.floatHeader(host, true);
        const node = document.createElement('div');
        node.className = 'crm-map-mount';
        content.replaceChildren(node);
        mapView = { content, node, handle: window.FirstMateCrmMap.create(node, { mode: 'full' }) };
      }
      content.querySelector(':scope > .crm-loading')?.remove();
      if (state.result) {
        const def = normalizedDefinition(state.draft.definition);
        mapView.handle.update(layouts.mapModel({ result: withoutEnds(state.result), collection: state.draft.collection, groupBy: def.group_by || defaultGroup(state.draft.collection), viewId: state.draft.id, filtered: !!(arr(def.filter.rules).length || state.search), emptyLabel: emptyGroupLabel('stage_id'), open: (project) => openProjectWindow(project) }));
      }
      if (state.loading && !state.quietLoading) renderLoading();
    }
    function destroyMap(){
      window.FirstMateCrmLayouts?.floatHeader(host, false);
      if (!mapView) return;
      try { mapView.handle?.destroy?.(); } catch (_) { /* already gone */ }
      mapView.node.remove(); mapView = null;
    }
    // ---- The assistant as a view (GP-770) -------------------------------------------------------------------
    // The page's own assistant, not another one: PlatformAssistant drawn as a page (global-assistant.md "As a page") in
    // the view's place, on a new conversation. While it is on screen it is the page's assistant (dock.host): the docked
    // column stays away and the top bar's button comes here.
    let agentPage = null;
    function renderAgentPage(content){
      if (agentPage?.content === content && content.contains(agentPage.node)) return;
      destroyAgentPage();
      if (state.meta?.assistant === false || !window.PlatformAssistant?.mountSurface) {
        content.innerHTML = `<div class="crm-empty"><h3>${esc(L('ag_off', 'The assistant is turned off'))}</h3></div>`; return;
      }
      const node = document.createElement('div');
      node.className = 'crm-agent';
      content.replaceChildren(node);
      const head = host.querySelector('.crm-head');
      let tabs = head.querySelector(':scope > .fma-page-tabs');
      if (!tabs) { tabs = document.createElement('div'); tabs.className = 'fma-page-tabs'; head.querySelector(':scope > .crm-head-actions').before(tabs); }
      tabs.setAttribute('role', 'group'); tabs.setAttribute('aria-label', L('ag_shown', 'What the assistant showed'));
      const leave = window.PlatformAssistant.dock?.host?.(node, { tray:true, isOpen:() => true, toggle:() => agentPage?.surface?.focusInput?.(), focus:() => agentPage?.surface?.focusInput?.() });
      agentPage = { content, node, tabs, leave, surface:null };
      agentPage.surface = window.PlatformAssistant.mountSurface(node, {
        orgId,
        page:{ tabs, onConversations:(open) => host.querySelector('[data-agent-page="conversations"]')?.setAttribute('aria-expanded', String(open)) },
        // Where the person is, as the page's assistant says it; `assistant_view` tells it that it is the page.
        getContext:() => ({ ...(window.Portal?.assistantContext?.read?.() || {}), surface:'global', app:APP_ID, tab:'crm', subtab:'assistant', subtab_label:text(state.draft?.name).slice(0, 160), assistant_view:true })
      });
      if (!window.matchMedia?.('(pointer: coarse)').matches) setTimeout(() => agentPage?.surface?.focusInput?.(), 60);
    }
    function agentPageAction(action){
      if (action === 'conversations') { agentPage?.surface?.toggleConversations?.(); return; }
      // A reply still being written finishes in its own conversation, found under Conversations; the new one does not wait.
      if (agentPage?.surface?.newConversation?.() === false) { const { content } = agentPage; destroyAgentPage(); renderHeader(); renderAgentPage(content); }
    }
    function destroyAgentPage(){
      if (!agentPage) return;
      const { surface, leave, node, tabs } = agentPage;
      agentPage = null;
      try { surface?.destroy?.(); } catch (_) { /* already gone */ }
      leave?.(); node.remove(); tabs.remove();
    }
    function destroyOverview(){
      if (!overview) return;
      try { overview.handle?.destroy?.(); } catch (_) { /* already gone */ }
      overview.node.remove(); overview.content.classList.remove('crm-ov-host'); overview = null;
    }

    // ---- Overview ↔ Board transition (GP-698) ---------------------------------------------------------------
    // Switching a view between Overview and Board morphs the stages the two share: the first pipeline widget's stage
    // boards and the board's columns, matched by the stage key ("<template>:<stage>", data-ov-col = data-col). Inside
    // a box the old contents leave first (automations fade; cards slide out to the left, last first), the box glides
    // to its new place and size, then the new contents flow in (cards, or automations, slide in from the left one after
    // another, top down). Everything else crossfades. A copy of the old content stays on top while the new one is drawn
    // underneath, so neither layout knows about the other; the boxes are stand-ins in that layer. Off under reduced
    // motion, when the switch has to query again, or when no stage is shared.
    let morph = null;
    const MORPH = { fade: 220, glide: 420, step: 55, out: 40, slide: 280, cards: 12 };
    const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    /** The boxes a layout can morph: the board's columns, or the stage boards of the first pipeline widget only. */
    function morphBoxes(content, layout){
      if (layout === 'board') return [...content.querySelectorAll(':scope > .crm-board > .crm-col[data-col]')].map((el) => ({ key: el.dataset.col, el }));
      const widget = content.querySelector('.crm-ov-pipeline'); if (!widget) return [];
      const seen = new Set();
      return [...widget.querySelectorAll('.crm-ov-bd[data-ov-col]')].filter((el) => !seen.has(el.dataset.ovCol) && seen.add(el.dataset.ovCol)).map((el) => ({ key: el.dataset.ovCol, el }));
    }
    /** What flows in or out inside a box: a column's cards, a stage board's automation lines, those in view, top down. */
    function morphItems(box, layout, clip){
      const items = layout === 'board' ? box.querySelectorAll('.crm-card') : box.querySelectorAll('.crm-ov-bd-list .crm-ov-bd-row, .crm-ov-bd-list .crm-ov-bd-none, .crm-ov-bd-list .crm-ov-bd-phase>h6, .crm-ov-bd-list .crm-ov-addauto');
      const list = box.querySelector(layout === 'board' ? '.crm-col-body' : '.crm-ov-bd-list');
      const r = list ? list.getBoundingClientRect() : box.getBoundingClientRect();
      const top = Math.max(r.top, clip.top), bottom = Math.min(r.bottom, clip.bottom), out = [];
      for (const el of items) { const b = el.getBoundingClientRect(); if (b.height && b.bottom > top && b.top < bottom) out.push(el); if (out.length >= MORPH.cards || b.top >= bottom) break; }
      return out;
    }
    function endMorph(){
      const m = morph; if (!m) return;
      morph = null; m.done = true;
      for (const a of m.anims) { try { a.cancel(); } catch (_) { /* gone */ } }
      m.layer.remove(); m.content.style.opacity = '';
      if (m.after) setTimeout(m.after, 0);
    }
    /** Before the switch: copy what is on screen into a layer over the content. Returns null when this switch does not morph. */
    function beginMorph(from, to){
      endMorph();
      const ov = (layout) => layout === 'overview' || layout === 'pipeline';
      if (!((ov(from) && to === 'board') || (from === 'board' && ov(to))) || reducedMotion() || typeof Element.prototype.animate !== 'function') return null;
      const content = host.querySelector('.crm-content'), main = content?.closest('.crm-main');
      if (!content || !main || !content.offsetWidth) return null;
      const sources = morphBoxes(content, from).filter((s) => { s.rect = s.el.getBoundingClientRect(); return s.rect.width > 0 && s.rect.height > 0; });
      if (!sources.length) return null;
      // Read (scroll offsets the copy has to take over), then write.
      const all = content.querySelectorAll('*'), scrolled = [];
      for (let i = 0; i < all.length; i++) if (all[i].scrollTop || all[i].scrollLeft) scrolled.push([i, all[i].scrollTop, all[i].scrollLeft]);
      const box = { left: content.offsetLeft, top: content.offsetTop, width: content.offsetWidth, height: content.offsetHeight }, keep = [content.scrollTop, content.scrollLeft];
      sources.forEach((s, i) => s.el.setAttribute('data-crm-morph', String(i)));
      const old = content.cloneNode(true);
      sources.forEach((s) => s.el.removeAttribute('data-crm-morph'));
      old.classList.add('crm-morph-old'); old.removeAttribute('tabindex');
      const layer = document.createElement('div');
      layer.className = 'crm-morph'; layer.setAttribute('aria-hidden', 'true');
      layer.style.cssText = `left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px`;
      layer.appendChild(old); main.appendChild(layer);
      old.scrollTop = keep[0]; old.scrollLeft = keep[1];
      if (scrolled.length) { const copy = old.querySelectorAll('*'); for (const [i, t, l] of scrolled) if (copy[i]) { copy[i].scrollTop = t; copy[i].scrollLeft = l; } }
      sources.forEach((s, i) => { s.copy = old.querySelector(`[data-crm-morph="${i}"]`); });
      return (morph = { from, to, content, layer, old, sources, anims: [], done: false });
    }
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
    /** After the switch drew the new layout (hidden under the copy): wait until it has settled, then play. */
    async function playMorph(m){
      if (!m || m !== morph) return;
      const { content, layer, old, from, to } = m;
      content.style.opacity = '0';
      if (to === 'overview' || to === 'pipeline') await Promise.race([Promise.resolve(overview?.handle?.ready?.()).catch(() => null), new Promise((r) => setTimeout(r, 700))]);
      let last = '';
      for (let i = 0; i < 12; i++) {
        await frame(); if (m.done) return;
        const sig = morphBoxes(content, to).map((t) => { const r = t.el.getBoundingClientRect(); return `${t.key}@${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`; }).join('|');
        if (sig && sig === last) break; last = sig;
      }
      if (m.done) return;
      const anim = (el, frames, options) => { const a = el.animate(frames, { fill: 'both', easing: 'cubic-bezier(.2,.7,.2,1)', ...options }); m.anims.push(a); return a; };
      // Read everything first.
      const clip = layer.getBoundingClientRect(), targets = new Map(morphBoxes(content, to).map((t) => [t.key, t]));
      const pairs = m.sources.filter((s) => s.copy && targets.has(s.key)).map((s) => { const t = targets.get(s.key); return { s, t, rect: t.el.getBoundingClientRect(), leaving: morphItems(s.copy, from, clip), arriving: morphItems(t.el, to, clip) }; });
      const others = to === 'board' ? [...targets.values()].filter((t) => !pairs.some((p) => p.t === t)).map((t) => morphItems(t.el, to, clip)) : [];
      const bodyScroll = pairs.map((p) => p.s.copy.querySelector('.crm-col-body')?.scrollTop || 0);
      if (!pairs.length) {
        // Nothing shared: a plain crossfade.
        anim(old, [{ opacity: 1 }, { opacity: 0 }], { duration: MORPH.fade });
        anim(content, [{ opacity: 0 }, { opacity: 1 }], { duration: MORPH.fade, delay: 80 });
        content.style.opacity = '';
        Promise.all(m.anims.map((a) => a.finished)).then(() => { if (morph === m) endMorph(); }, () => {});
        return;
      }
      // When the old contents are out: automations fade at once; cards slide out last first, a step apart.
      const leaveFor = Math.max(...pairs.map((p) => from === 'board' ? (Math.max(p.leaving.length, 1) - 1) * MORPH.out + 200 : 180));
      const glideAt = Math.min(420, Math.max(120, leaveFor - 100)), landAt = glideAt + MORPH.glide;
      const glides = [];
      // Then write: the stand-in boxes, each the old box over the new one, at the old place and size.
      pairs.forEach((p, i) => {
        const a = p.s.copy.cloneNode(true), b = p.t.el.cloneNode(true);
        a.removeAttribute('data-crm-morph'); a.classList.add('crm-morph-face'); b.classList.add('crm-morph-face');
        if (to === 'board') b.querySelectorAll('.crm-card').forEach((el) => el.remove()); else b.querySelector('.crm-ov-bd-list')?.replaceChildren();
        const g = document.createElement('div'); g.className = 'crm-morph-ghost'; g.dataset.key = p.s.key;
        const x0 = p.s.rect.left - clip.left, y0 = p.s.rect.top - clip.top, x1 = p.rect.left - clip.left, y1 = p.rect.top - clip.top;
        g.style.cssText = `width:${p.s.rect.width}px;height:${p.s.rect.height}px;transform:translate(${x0}px,${y0}px)`;
        g.append(b, a); layer.appendChild(g);
        if (bodyScroll[i]) { const body = a.querySelector('.crm-col-body'); if (body) body.scrollTop = bodyScroll[i]; }
        p.s.copy.style.visibility = 'hidden';
        // The old contents leave.
        if (from === 'board') {
          const cards = [...a.querySelectorAll('.crm-card')].filter((_, k) => k < p.leaving.length);
          cards.reverse().forEach((card, k) => anim(card, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(-22px)' }], { duration: 200, delay: k * MORPH.out, easing: 'ease-in' }));
        } else {
          const list = a.querySelector('.crm-ov-bd-list');
          if (list) anim(list, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(6px)' }], { duration: 180, easing: 'ease-in' });
        }
        // The box glides to its new place and size; its face turns into the new one on the way.
        glides.push(anim(g, [{ transform: `translate(${x0}px,${y0}px)`, width: `${p.s.rect.width}px`, height: `${p.s.rect.height}px` }, { transform: `translate(${x1}px,${y1}px)`, width: `${p.rect.width}px`, height: `${p.rect.height}px` }], { duration: MORPH.glide, delay: glideAt, easing: 'cubic-bezier(.45,0,.2,1)' }));
        anim(a, [{ opacity: 1 }, { opacity: 0 }], { duration: 300, delay: glideAt + 40, easing: 'linear' });
        anim(b, [{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: glideAt, easing: 'linear' });
        // The real box shows when the stand-in lands; its contents flow in from the left, top down, overlapping.
        anim(p.t.el, [{ opacity: 0 }, { opacity: 0 }], { duration: landAt, fill: 'none' });
        p.arriving.forEach((el, k) => anim(el, [{ opacity: 0, transform: 'translateX(-22px)' }, { opacity: 1, transform: 'none' }], { duration: MORPH.slide, delay: landAt - 40 + k * MORPH.step + i * 20, fill: 'backwards' }));
      });
      // Columns with no stage board fill in with the rest.
      others.forEach((items) => items.forEach((el, k) => anim(el, [{ opacity: 0, transform: 'translateX(-22px)' }, { opacity: 1, transform: 'none' }], { duration: MORPH.slide, delay: landAt + k * MORPH.step, fill: 'backwards' })));
      // Everything else crossfades: the old copy out, the new layout in behind the boxes.
      anim(old, [{ opacity: 1 }, { opacity: 0 }], { duration: MORPH.fade, easing: 'ease-out' });
      anim(content, [{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: Math.max(0, landAt - 220), easing: 'ease-out', fill: 'backwards' });
      content.style.opacity = '';
      Promise.all(m.anims.map((a) => a.finished)).then(() => { if (morph === m) endMorph(); }, () => {});
      // The layer itself goes as the boxes land, so nothing over the page lingers while the contents flow in.
      Promise.all(glides.map((a) => a.finished)).then(() => { if (morph === m) m.layer.remove(); }, () => {});
    }

    // ---- Events ----------------------------------------------------------------
    function bindShell(){
      host.addEventListener('click', onTip, true);
      host.addEventListener('click', onClick);
      host.addEventListener('change', onChange);
      host.addEventListener('input', onInput);
      document.addEventListener('keydown', onDocumentKey);
      document.addEventListener('mousedown', onOutside, true);
    }
    /** Shortcuts work while the CRM is on screen and nothing else (a dialog, another app) has focus. */
    function onDocumentKey(event){
      if (!host.isConnected || !host.offsetParent) return;
      const active = document.activeElement;
      if (!host.contains(active) && active && active !== document.body && active !== document.documentElement) return;
      onKey(event);
    }
    /** A tap on an (i) opens or closes it; settings sections stop their buttons' clicks, so this listens first. */
    function onTip(event){
      const tip = event.target.closest('[data-crm-tip]');
      if (!tip || !inCrm(tip)) return;
      event.preventDefault(); event.stopPropagation();
      closeTips(tip);
      tip.setAttribute('aria-expanded', String(tip.getAttribute('aria-expanded') !== 'true'));
    }
    function closeTips(except){
      let closed = false;
      [host, settingsWindow?.layer].filter(Boolean).flatMap((root) => [...root.querySelectorAll('[data-crm-tip][aria-expanded="true"]')]).forEach((tip) => { if (tip !== except) { tip.setAttribute('aria-expanded', 'false'); closed = true; } });
      return closed;
    }
    function onOutside(event){
      if (!event.target.closest?.('[data-crm-tip]')) closeTips();
      // The CRM's pinned views in the left column are part of the open menu (GP-700): dragging or unpinning one keeps it open.
      // So is the view picker in the phone's top bar (GP-710): its own tap opens and closes the menu.
      if (host.classList.contains('rail-open') && !host.contains(event.target) && !event.target.closest?.('.fm-link-subview.is-pin-editable, #mobTabHeading.is-menu')) setRailOpen(false);
      if (!state.pop) return;
      if (state.pop.el.contains(event.target) || state.pop.anchor?.contains?.(event.target)) return;
      closePop();
    }
    let searchTimer = 0;
    function onInput(event){
      const t = event.target;
      if (t.closest?.('.crm-drawer-pane')) return;
      if (t.matches('[data-search]')) { state.search = t.value; clearTimeout(searchTimer); searchTimer = setTimeout(() => query(), 220); }
      if (t.matches('[data-pop-filter]')) { const q = t.value.toLowerCase(); state.pop?.el.querySelectorAll('[data-pick-field]').forEach((b) => { b.hidden = !b.textContent.toLowerCase().includes(q); }); }
    }
    function onChange(event){
      const t = event.target;
      if (t.closest?.('.crm-drawer-pane')) return;
      if (t.matches('[data-select]')) { t.checked ? state.selected.add(t.dataset.select) : state.selected.delete(t.dataset.select); t.closest('tr')?.setAttribute('aria-selected', String(t.checked)); syncChecks(); renderBulkbar(); return; }
      if (t.matches('[data-select-all]')) { void selectRows(t, undefined); return; }
      if (t.matches('[data-select-group]')) { void selectRows(t, t.dataset.selectGroup); return; }
    }
    function onKey(event){
      const t = event.target;
      if (event.key === 'Escape') { if (event.defaultPrevented && t.closest?.('.crm-drawer-pane')) return; if (closeTips()) return; if (state.pop) { closePop(); return; } if (host.classList.contains('rail-open')) { setRailOpen(false); pickerControl()?.focus({ preventScroll:true }); return; } if (!host.querySelector('.crm-worklist').hidden) { closeWorklist(); return; } if (state.drawer) { closeDrawer(); return; } }
      if (t.closest?.('.crm-drawer-pane')) return;
      if (['ArrowLeft', 'ArrowRight'].includes(event.key) && t.matches?.('[data-drawer-tab]')) {
        const tabs = [...host.querySelectorAll('[data-drawer-tab]')], next = tabs[(tabs.indexOf(t) + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
        event.preventDefault(); showDrawerTab(next.dataset.drawerTab); next.focus(); return;
      }
      if ((event.key === 'Enter' || event.key === ' ') && t.matches('[data-edit-filter], .crm-card, .crm-agenda-item')) { event.preventDefault(); t.click(); return; }
      if (host.classList.contains('rail-open') && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && (t.closest?.('.crm-rail') || t.matches?.('.crm-view-pick'))) { event.preventDefault(); stepRail(event.key); return; }
      if (t.matches('input, textarea, select, [contenteditable]')) return;
      if ((event.ctrlKey || event.metaKey || event.altKey) && event.key.toLowerCase() !== 'k') return;
      if (state.worklist) { worklistKey(event); return; }
      if (state.panel === 'view' && isAssistant() && ['/', 'f', 'j', 'k'].includes(event.key) && !(event.ctrlKey || event.metaKey)) { if (event.key === '/') { event.preventDefault(); agentPage?.surface?.focusInput?.(); } return; }
      if (event.key === '/') { event.preventDefault(); host.querySelector('[data-search]')?.focus(); }
      else if (event.key === 'f') { event.preventDefault(); openFilters(); }
      else if (event.key === 'j' || event.key === 'k') { event.preventDefault(); stepRow(event.key === 'j' ? 1 : -1); }
      else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); openCommand(); }
    }
    function setRailOpen(open){
      if (open === host.classList.contains('rail-open')) return;
      if (open) {
        closePop();
        // On a desktop the menu drops down from the title.
        const pick = host.querySelector('.crm-view-pick');
        if (pick && !phone()) {
          const a = pick.getBoundingClientRect(), h = host.getBoundingClientRect();
          host.style.setProperty('--crm-rail-top', `${Math.round(a.bottom - h.top + 6)}px`);
          host.style.setProperty('--crm-rail-left', `${Math.round(Math.max(12, a.left - h.left))}px`);
        }
      }
      host.classList.toggle('rail-open', open);
      // While the menu is open the views pinned from it show in the left column with a grip and their pin (GP-700).
      pins()?.editApp?.(APP_ID, open && !phone());
      host.querySelectorAll('.crm-view-pick').forEach((b) => b.setAttribute('aria-expanded', String(open)));
      if (host.querySelector('.crm-head-title[data-fm-page-title]')) window.Portal?.mobileHeader?.set?.(APP_ID, { expanded: open });
      if (open && !phone()) { const rail = host.querySelector('.crm-rail'); (rail?.querySelector('.crm-rail-item[aria-current="true"]') || rail?.querySelector('.crm-rail-item'))?.focus({ preventScroll:true }); }
    }
    function stepRail(key){
      const items = [...host.querySelectorAll('.crm-rail .crm-rail-item')];
      if (!items.length) return;
      const at = items.indexOf(document.activeElement);
      const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1 : at < 0 ? 0 : (at + (key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next].focus();
    }
    function stepRow(delta){
      // In the order they are drawn: a list's groups, a board's columns.
      const rows = [...host.querySelectorAll('.crm-content [data-row]')]; if (!rows.length) return;
      const i = Math.max(0, rows.findIndex((el) => el.dataset.row === state.openRow));
      const next = rows[Math.min(rows.length - 1, Math.max(0, state.openRow ? i + delta : 0))];
      openRow(next.dataset.row);
      next.scrollIntoView({ block:'nearest' });
    }

    async function onClick(event){
      // The views menu closes on a click anywhere else (onOutside closes it for clicks outside the CRM).
      if (host.classList.contains('rail-open') && !event.target.closest('.crm-rail, [data-rail-toggle]')) setRailOpen(false);
      // The drawer's Notes and History are other libraries' widgets: their clicks are theirs.
      if (event.target.closest?.('.crm-drawer-pane')) return;
      const t = event.target.closest('button, [data-row], [data-edit-filter], [role="button"]');
      if (!t || !host.contains(t)) return;
      const d = t.dataset;
      if (d.railToggle !== undefined) { setRailOpen(!host.classList.contains('rail-open')); return; }
      if (d.pinView) { event.preventDefault(); event.stopPropagation(); return toggleLeftPin(d.pinView); }
      if (d.openView) return aloneView() ? openFromAlone(d.openView) : openView(d.openView);
      if (d.openPanel) return openPanel(d.openPanel);
      if (d.newView !== undefined) return openNewView(t);
      if (d.layout) {
        // The same view drawn another way shows what is here at once; when the layout wants other rows or fields of it,
        // they are read quietly after (after the morph, which anything drawn would end).
        // A grouping or order the switch picks by itself is the draft's `look` (GP-722): not a change to save, and taken
        // back (to the saved view's) when a layout that does not need it is shown again.
        const apply = (def, draft = null) => {
          const look = { ...obj(draft?.look) }, saved = normalizedDefinition(state.saved?.definition);
          drawAs(def, d.layout);
          if (d.layout === 'board' || d.layout === 'pipeline') { if (!def.group_by) def.group_by = look.group_by = defaultGroup(state.draft.collection); }
          else if (look.group_by != null) { if (def.group_by === look.group_by) def.group_by = saved.group_by; delete look.group_by; }
          if (d.layout === 'calendar') def.sort = look.sort = [{ key:'start_at', dir:'asc' }];
          else if (look.sort != null) { if (same(arr(def.sort), look.sort)) def.sort = saved.sort; delete look.sort; }
          if (draft) { if (Object.keys(look).length) draft.look = look; else delete draft.look; }
        };
        const next = clone(state.draft.definition); apply(next, clone(state.draft));
        const same = state.result && !state.error && state.resultKey === requestKey(viewRequest(state.draft, next));
        // Overview ↔ Board on the same rows morphs (GP-698).
        const m = same ? beginMorph(normalizedDefinition(state.draft.definition).layout, d.layout) : null;
        if (m) m.rendering = true;
        changeDraft(apply, { query: !same });
        const readRest = () => { if (needsRows()) query({ quiet: true }); };
        if (m) { m.rendering = false; m.after = readRest; void playMorph(m); }
        else if (same) readRest();
        return;
      }
      if (d.display !== undefined) return openDisplay(t);
      if (d.viewPop !== undefined) return openViewPop(t);
      if (d.agentPage !== undefined) return agentPageAction(d.agentPage);
      if (d.viewMenu !== undefined) return openViewMenu(t);
      if (d.worklist !== undefined) return openWorklist();
      if (d.openList) { setRailOpen(false); return openRunner({ listKey: d.openList }); }
      if (d.addFilter !== undefined) return openFiltersPanel(t);
      if (d.removeFilter !== undefined) { event.stopPropagation(); return changeDraft((def) => { def.filter = { ...def.filter, rules: arr(def.filter?.rules).filter((_, i) => i !== Number(d.removeFilter)) }; }); }
      if (d.editFilter !== undefined) return openFilterEditor(t, Number(d.editFilter));
      if (d.filterMatch !== undefined) return changeDraft((def) => { def.filter = { ...def.filter, match: def.filter?.match === 'any' ? 'all' : 'any' }; });
      if (d.sortBy) return changeDraft((def) => { const cur = def.sort[0]; def.sort = [{ key: d.sortBy, dir: cur?.key === d.sortBy && cur.dir === 'asc' ? 'desc' : 'asc' }]; });
      if (d.loadMore !== undefined) { state.moreFailed.delete(d.loadMore); return loadMore(d.loadMore); }
      if (d.foldGroup !== undefined) return pressGroup(d.foldGroup);
      if (d.foldAll !== undefined) return foldAll(d.foldAll === 'fold');
      if (d.requery !== undefined) return query();
      if (d.saveMenu !== undefined) return openSaveMenu(t);
      if (d.discard !== undefined) { state.draft = draftOf(state.saved, normalizedDefinition(state.draft.definition).layout); state.search = ''; renderShell(); return query(); }
      if (d.saveAs !== undefined) return saveAsNew(t);
      if (d.save !== undefined) return saveView();
      if (d.closeDrawer !== undefined) return closeDrawer();
      if (d.drawerAction) return drawerAction(d.drawerAction, t);
      if (d.drawerTab) return showDrawerTab(d.drawerTab);
      if (d.segment !== undefined) return tapSegment(d.segment);
      if (d.quick !== undefined) return openQuick(t, d.quick);
      if (d.row && !event.target.closest('input, .crm-check')) return openRow(d.row);
    }

    // ---- Popovers -------------------------------------------------------------
    function openPop(anchor, html, options = {}){
      closePop();
      const el = document.createElement('div');
      el.className = 'crm-pop'; el.setAttribute('role', options.role || 'dialog'); el.innerHTML = html;
      // First in its layer: the docked assistant moves what follows the app's header over by its width, and a popover
      // placed against its anchor must not move with it. Its z-index keeps it on top.
      const within = layer(); within.prepend(el);
      const a = anchor.getBoundingClientRect(), h = within.getBoundingClientRect();
      const width = Math.min(options.width || 300, h.width - 24);
      el.style.width = `${width}px`;
      let left = a.left - h.left; if (options.alignRight) left = a.right - h.left - width;
      left = Math.max(12, Math.min(left, h.width - width - 12));
      el.style.left = `${left}px`;
      // Below the anchor; above it when it would not fit below; otherwise as low as the whole popover stays on the page.
      // Placed again when its content changes size (editors draw after opening).
      const place = () => {
        const tall = el.offsetHeight, below = a.bottom - h.top + 6, above = a.top - h.top - tall - 6;
        el.style.top = `${below + tall <= h.height - 12 ? below : above >= 12 ? above : Math.max(12, h.height - tall - 12)}px`;
      };
      place();
      const resize = typeof ResizeObserver === 'function' && !phone() ? new ResizeObserver(place) : null;
      resize?.observe(el);
      state.pop = { el, anchor, resize };
      if (phone()) { el.tabIndex = -1; setTimeout(() => el.focus({ preventScroll:true }), 0); }
      else setTimeout(() => el.querySelector('[autofocus], input, select, button')?.focus(), 0);
      return el;
    }
    function closePop(){ const filters = state.pop?.filters, viewPop = state.pop?.viewPop, savePop = state.pop?.savePop; state.pop?.resize?.disconnect(); state.pop?.el.remove(); state.pop = null; if (filters || viewPop) host.querySelector('.crm-head [data-view-pop]')?.setAttribute('aria-expanded', 'false'); if (savePop) host.querySelector('.crm-savebar [data-save-menu]')?.setAttribute('aria-expanded', 'false'); }

    function fieldOptionsHtml(selected, predicate = () => true){
      const groups = new Map();
      for (const f of fields().filter(predicate)) { const g = f.group === 'fields' ? L('project_fields', 'Fields') : f.group === 'funnel' ? term('crm.funnel', 'Funnel') : L('general', 'General'); groups.set(g, [...(groups.get(g) || []), f]); }
      return [...groups].map(([g, list]) => `<optgroup label="${esc(g)}">${list.map((f) => `<option value="${esc(f.key)}" ${f.key === selected ? 'selected' : ''}>${esc(term(f.term, f.label))}</option>`).join('')}</optgroup>`).join('');
    }

    function openFieldPicker(anchor){
      const list = fields();
      const el = openPop(anchor, `<input type="search" data-pop-filter placeholder="${esc(L('filter_by', 'Filter by…'))}" aria-label="${esc(L('filter_by', 'Filter by…'))}" autofocus>
        <div class="crm-options" style="margin-top:6px">${list.map((f) => `<button type="button" class="crm-pop-item" data-pick-field="${esc(f.key)}">${esc(term(f.term, f.label))}<span class="crm-pop-hint">${esc(f.group === 'funnel' ? term('crm.funnel', 'Funnel') : f.group === 'fields' ? L('field', 'Field') : '')}</span></button>`).join('')}</div>`, { width: 280 });
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-pick-field]'); if (!b) return;
        const field = fieldByKey(b.dataset.pickField);
        const rule = defaultRule(field);
        const def = normalizedDefinition(state.draft.definition);
        const index = arr(def.filter.rules).length;
        state.draft.definition.filter = { match: def.filter.match || 'all', rules: [...arr(def.filter.rules), rule] };
        closePop(); renderFilters();
        const chip = host.querySelector(`[data-edit-filter="${index}"]`) || anchor;
        openFilterEditor(chip, index, { fresh: true });
      });
    }
    function defaultRule(field){
      const type = field?.type || 'text';
      const op = opsFor(type)[0][0];
      const value = type === 'bool' ? 'true' : ['select', 'user'].includes(type) || op === 'in' ? [] : type === 'date' ? 'now-7d' : '';
      return { field: field?.key || '', operator: op, value };
    }

    /** The filter editor: every condition of the view, with all-or-any groups one level deep; or any conditions, given options.filter and options.onApply. */
    function openFilterEditor(anchor, focusIndex = -1, options = {}){
      let working = clone(options.filter || normalizedDefinition(state.draft.definition).filter);
      if (!arr(working.rules).length) working = { match:'all', rules:[defaultRule(fields()[0])] };
      const valueControl = (rule, path) => {
        const field = fieldByKey(rule.field), type = field?.type || 'text';
        if (['is_present', 'is_missing'].includes(rule.operator)) return '<span class="crm-dim">—</span>';
        if (type === 'bool') return `<select data-fval="${path}"><option value="true" ${String(rule.value) === 'true' ? 'selected' : ''}>${esc(L('yes', 'Yes'))}</option><option value="false" ${String(rule.value) === 'false' ? 'selected' : ''}>${esc(L('no', 'No'))}</option></select>`;
        if (type === 'date') {
          const rel = RELATIVE.some(([v]) => v === rule.value);
          return `<select data-fval="${path}">${RELATIVE.map(([v, l]) => `<option value="${v}" ${v === rule.value ? 'selected' : ''}>${esc(l)}</option>`).join('')}<option value="__date" ${!rel ? 'selected' : ''}>${esc(L('a_date', 'A date…'))}</option></select>${!rel ? `<input type="date" data-fdate="${path}" value="${esc(text(rule.value).slice(0, 10))}" style="margin-top:4px">` : ''}`;
        }
        const listed = ['select', 'user', 'multi'].includes(type) && arr(field?.options).length;
        if (listed) {
          const chosen = new Set((Array.isArray(rule.value) ? rule.value : [rule.value]).map(String));
          const opts = [...(type === 'user' ? ME_VALUES.map(([value, label]) => ({ value, label })) : []), ...arr(field.options)];
          return `<details class="crm-multi"><summary class="crm-btn small" style="width:100%;justify-content:space-between">${esc(chosen.size ? [...chosen].map((v) => displayValue(field, v)).join(', ') : L('choose', 'Choose…'))}<i class="fas fa-caret-down"></i></summary><div class="crm-options">${opts.map((o) => `<label class="crm-option"><input type="checkbox" data-fopt="${path}" value="${esc(o.value)}" ${chosen.has(o.value) ? 'checked' : ''}>${esc(o.label)}</label>`).join('')}</div></details>`;
        }
        return `<input type="${['number', 'money'].includes(type) ? 'number' : 'text'}" data-fval="${path}" value="${esc(Array.isArray(rule.value) ? rule.value.join(', ') : rule.value)}" placeholder="${esc(L('value', 'Value'))}">`;
      };
      const rowHtml = (rule, path) => {
        const field = fieldByKey(rule.field);
        return `<div class="crm-frow" data-frow="${path}"><select data-ffield="${path}" aria-label="${esc(L('field', 'Field'))}">${fieldOptionsHtml(rule.field)}</select><select data-fop="${path}" aria-label="${esc(L('operator', 'Condition'))}">${opsFor(field?.type || 'text').map(([id, l]) => `<option value="${id}" ${id === rule.operator ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select><div>${valueControl(rule, path)}</div><button type="button" class="crm-btn icon ghost" data-fremove="${path}" aria-label="${esc(L('remove', 'Remove'))}"><i class="fas fa-xmark"></i></button></div>`;
      };
      const render = () => {
        const groupHtml = (group, prefix) => `${arr(group.rules).map((rule, i) => {
          const path = prefix ? `${prefix}.${i}` : String(i);
          if (Array.isArray(rule.rules)) return `<div class="crm-fgroup"><div class="crm-pop-row"><select data-fmatch="${path}" aria-label="${esc(L('match', 'Match'))}"><option value="all" ${rule.match !== 'any' ? 'selected' : ''}>${esc(L('all_of', 'All of these'))}</option><option value="any" ${rule.match === 'any' ? 'selected' : ''}>${esc(L('any_of', 'Any of these'))}</option></select><button type="button" class="crm-btn icon ghost" data-fremove="${path}" aria-label="${esc(L('remove_group', 'Remove group'))}"><i class="fas fa-trash"></i></button></div>${groupHtml(rule, path)}<button type="button" class="crm-btn small ghost" data-fadd="${path}"><i class="fas fa-plus"></i>${esc(L('add_condition', 'Add condition'))}</button></div>`;
          return rowHtml(rule, path);
        }).join('')}`;
        el.innerHTML = `<h5>${esc(options.title || L('filter_rows', 'Show rows that match'))}</h5>
          <div class="crm-pop-row"><select data-fmatch="" aria-label="${esc(L('match', 'Match'))}"><option value="all" ${working.match !== 'any' ? 'selected' : ''}>${esc(L('all_of', 'All of these'))}</option><option value="any" ${working.match === 'any' ? 'selected' : ''}>${esc(L('any_of', 'Any of these'))}</option></select></div>
          ${groupHtml(working, '')}
          <div class="crm-pop-row"><button type="button" class="crm-btn small ghost" data-fadd=""><i class="fas fa-plus"></i>${esc(L('add_condition', 'Add condition'))}</button><button type="button" class="crm-btn small ghost" data-faddgroup><i class="fas fa-layer-group"></i>${esc(L('add_group', 'Add group'))}</button></div>
          <div class="crm-pop-foot"><button type="button" class="crm-btn small ghost" data-fcancel>${esc(L('cancel', 'Cancel'))}</button><button type="button" class="crm-btn small primary" data-fapply>${esc(L('apply', 'Apply'))}</button></div>`;
        if (focusIndex >= 0 && !phone()) el.querySelector(`[data-frow="${focusIndex}"] select[data-fop]`)?.focus();
        focusIndex = -1;
      };
      const at = (path) => { const parts = text(path) === '' ? [] : String(path).split('.').map(Number); let node = working, parent = null, idx = -1; for (const p of parts) { parent = node; idx = p; node = arr(node.rules)[p]; } return { node, parent, idx }; };
      const el = openPop(anchor, '', { width: Math.min(680, layer().clientWidth - 24) });
      render();
      el.addEventListener('change', (e) => {
        const t = e.target;
        if (t.dataset.ffield !== undefined) { const { parent, idx } = at(t.dataset.ffield); parent.rules[idx] = defaultRule(fieldByKey(t.value)); render(); }
        else if (t.dataset.fop !== undefined) { const { node } = at(t.dataset.fop); node.operator = t.value; const type = fieldByKey(node.field)?.type; if (['in', 'not_in'].includes(t.value) && !Array.isArray(node.value)) node.value = node.value ? [node.value] : []; if (!['in', 'not_in'].includes(t.value) && Array.isArray(node.value) && !['user', 'multi'].includes(type)) node.value = node.value[0] ?? ''; render(); }
        else if (t.dataset.fval !== undefined) { const { node } = at(t.dataset.fval); if (t.value === '__date') { node.value = isoDay(new Date()); render(); } else node.value = t.type === 'number' ? (t.value === '' ? '' : Number(t.value)) : t.value; }
        else if (t.dataset.fdate !== undefined) { const { node } = at(t.dataset.fdate); node.value = t.value; }
        else if (t.dataset.fopt !== undefined) { const { node } = at(t.dataset.fopt); const values = new Set(Array.isArray(node.value) ? node.value : node.value ? [node.value] : []); t.checked ? values.add(t.value) : values.delete(t.value); node.value = [...values]; const summary = t.closest('details')?.querySelector('summary'); if (summary) summary.firstChild.textContent = node.value.length ? node.value.map((v) => displayValue(fieldByKey(node.field), v)).join(', ') : L('choose', 'Choose…'); }
        else if (t.dataset.fmatch !== undefined) { const target = t.dataset.fmatch === '' ? working : at(t.dataset.fmatch).node; target.match = t.value; }
      });
      el.addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.fremove !== undefined) { const { parent, idx } = at(b.dataset.fremove); parent.rules.splice(idx, 1); render(); }
        else if (b.dataset.fadd !== undefined) { const target = b.dataset.fadd === '' ? working : at(b.dataset.fadd).node; target.rules = [...arr(target.rules), defaultRule(fields()[0])]; render(); }
        else if (b.dataset.faddgroup !== undefined) { working.rules = [...arr(working.rules), { match:'any', rules:[defaultRule(fields()[0])] }]; render(); }
        else if (b.dataset.fcancel !== undefined && options.onApply) closePop();
        else if (b.dataset.fcancel !== undefined) { if (options.fresh) changeDraft((def) => { def.filter = { ...def.filter, rules: arr(def.filter.rules).slice(0, -1) }; }, { query:false }); closePop(); renderFilters(); }
        else if (b.dataset.fapply !== undefined) { const clean = (g) => ({ match: g.match === 'any' ? 'any' : 'all', rules: arr(g.rules).map((r) => Array.isArray(r.rules) ? clean(r) : r).filter((r) => Array.isArray(r.rules) ? r.rules.length : r.field) }); const next = clean(working); closePop(); if (options.onApply) options.onApply(next); else changeDraft((def) => { def.filter = next; }); }
      });
    }

    function openDisplay(anchor){
      const def = normalizedDefinition(state.draft.definition);
      const cols = visibleColumns(def);
      const el = openPop(anchor, '', { width: 320, alignRight: true });
      let switchNote = '';
      const collections = arr(state.meta?.collections).filter((c) => !isAssistant(c.id));
      const render = () => {
        const current = normalizedDefinition(state.draft.definition), columns = visibleColumns(current), sort = current.sort[0] || {};
        // What it lists: changing it is an ordinary unsaved change (switchCollection).
        const listsHtml = collections.length > 1 ? `<h5>${esc(L('dc_lists', 'What it lists'))}</h5>
          <div class="crm-pop-row"><select data-dcollection aria-label="${esc(L('dc_lists', 'What it lists'))}">${collections.map((c) => `<option value="${esc(c.id)}" ${c.id === state.draft.collection ? 'selected' : ''}>${esc(term(c.term, c.label))}</option>`).join('')}</select></div>
          ${switchNote ? `<p class="crm-dc-note" role="status">${esc(switchNote)}</p>` : ''}` : '';
        // Whether the page's assistant opens with the view (GP-732).
        const assistantHtml = `<h5>${esc(L('dc_assistant', 'Assistant'))}</h5>
          <div class="crm-options"><div class="crm-option"><input type="checkbox" data-dassistant ${current.assistant_open === true ? 'checked' : ''} id="crm-assistant-open"><label for="crm-assistant-open" style="flex:1">${esc(L('dc_assistant_open', 'Open the assistant with this view'))}</label></div></div>`;
        if (state.draft.collection === 'outreach') { el.innerHTML = `${listsHtml}${assistantHtml}`; return; }
        el.innerHTML = `${listsHtml}
          ${layoutsHtml(current)}
          ${assistantHtml}
          <h5>${esc(L('group_by', 'Group by'))}</h5>
          <div class="crm-pop-row"><select data-dgroup aria-label="${esc(L('group_by', 'Group by'))}"><option value="">${esc(L('no_grouping', 'No grouping'))}</option>${fieldOptionsHtml(current.group_by, (f) => f.groupable !== false && ['select', 'bool', 'user', 'text'].includes(f.type))}</select></div>
          <h5>${esc(L('sort_by', 'Sort by'))}</h5>
          <div class="crm-pop-row"><select data-dsort aria-label="${esc(L('sort_by', 'Sort by'))}"><option value="">${esc(L('default', 'Default'))}</option>${fieldOptionsHtml(sort.key)}</select><select data-ddir aria-label="${esc(L('direction', 'Direction'))}" style="width:110px"><option value="asc" ${sort.dir !== 'desc' ? 'selected' : ''}>${esc(L('ascending', 'Ascending'))}</option><option value="desc" ${sort.dir === 'desc' ? 'selected' : ''}>${esc(L('descending', 'Descending'))}</option></select></div>
          ${current.layout === 'tiles' && window.FirstMateCrmLayouts?.tileSettings ? tilesSettingsHtml(current) : `<h5>${esc(L('columns', 'Columns'))}</h5>
          <div class="crm-options">${[...columns.map(fieldByKey), ...fields().filter((f) => !columns.includes(f.key))].filter(Boolean).map((f) => {
            const on = columns.includes(f.key), i = columns.indexOf(f.key);
            return `<div class="crm-option"><input type="checkbox" data-dcol="${esc(f.key)}" ${on ? 'checked' : ''} id="crm-col-${esc(f.key)}"><label for="crm-col-${esc(f.key)}" style="flex:1">${esc(term(f.term, f.label))}</label>${on ? `<button type="button" class="crm-btn icon ghost small" data-dup="${i}" aria-label="${esc(L('move_up', 'Move up'))}" ${i === 0 ? 'disabled' : ''}><i class="fas fa-chevron-up"></i></button>` : ''}</div>`;
          }).join('')}</div>`}`;
      };
      // Layouts (GP-715): which layouts the view offers in its switch and in what order; the first is the one it opens on.
      function layoutsHtml(current){
        const all = collectionLayouts(state.draft.collection), look = LAYOUT_LOOK();
        if (all.length < 2) return '';
        const offered = offeredLayouts(current, state.draft.collection);
        const ordered = [...offered, ...all.filter((id) => !offered.includes(id))];
        return `<h5>${esc(L('dc_layouts', 'Layouts'))}</h5>
          <p class="crm-dc-hint" style="margin:0 0 6px;color:var(--crm-muted,#667085);font-size:11.5px;line-height:1.4">${esc(L('dc_layouts_hint', 'The first is the one the view opens on. Leave one on and the view has no layout switch.'))}</p>
          <div class="crm-options" data-dlayouts>${ordered.map((id) => {
            const on = offered.includes(id), i = offered.indexOf(id);
            return `<div class="crm-option"><input type="checkbox" data-dlayout="${id}" ${on ? 'checked' : ''} ${on && offered.length === 1 ? 'disabled' : ''} id="crm-dl-${id}"><label for="crm-dl-${id}" style="flex:1"><i class="fas ${look[id][0]}" aria-hidden="true" style="width:18px;color:var(--crm-muted,#667085)"></i> ${esc(look[id][1])}</label>${on ? `<button type="button" class="crm-btn icon ghost small" data-dlayout-up="${i}" aria-label="${esc(L('move_up', 'Move up'))}" ${i === 0 ? 'disabled' : ''}><i class="fas fa-chevron-up"></i></button>` : ''}</div>`;
          }).join('')}</div>`;
      }
      const setLayouts = (list) => changeDraft((d) => {
        d.layouts = list;
        // Off is the layout it is drawn in: it is drawn in the first one left.
        if (!list.includes(d.layout)) { d.layout = list[0]; if (list[0] === 'board' && !d.group_by) d.group_by = defaultGroup(state.draft.collection); }
      }, { query: !list.includes(normalizedDefinition(state.draft.definition).layout) });
      // Tiles (GP-700): the picture, up to four pills and one text value, saved as the view's `tiles` setting.
      const tileNow = () => window.FirstMateCrmLayouts.tileSettings(normalizedDefinition(state.draft.definition), state.draft.collection, collectionInfo(state.draft.collection));
      function tilesSettingsHtml(current){
        const t = window.FirstMateCrmLayouts.tileSettings(current, state.draft.collection, collectionInfo(state.draft.collection));
        const contact = state.draft.collection === 'contacts';
        const imageLabel = { cover: L('tile_image_cover', 'Cover photo'), icon: L('tile_image_icon', 'Icon'), initials: contact ? L('tile_image_photo', 'Photo, else initials') : L('tile_image_initials', 'Initials') };
        const images = window.FirstMateCrmLayouts.TILE_IMAGES[state.draft.collection] || ['icon'];
        const pillFields = fields().filter((f) => ['select', 'multi'].includes(f.type));
        const ordered = [...t.pills.map(fieldByKey).filter(Boolean), ...pillFields.filter((f) => !t.pills.includes(f.key))];
        const full = t.pills.length >= 4;
        return `<h5>${esc(L('tile_picture', 'Picture'))}</h5>
          <div class="crm-pop-row"><select data-dtile-image aria-label="${esc(L('tile_picture', 'Picture'))}">${images.map((v) => `<option value="${v}" ${v === t.image ? 'selected' : ''}>${esc(imageLabel[v])}</option>`).join('')}</select></div>
          <h5>${esc(L('tile_text', 'Text'))}</h5>
          <div class="crm-pop-row"><select data-dtile-text aria-label="${esc(L('tile_text', 'Text'))}"><option value="">${esc(L('tile_text_none', 'None'))}</option>${fieldOptionsHtml(t.text)}</select></div>
          <h5>${esc(L('tile_pills', 'Pills'))}</h5>
          <div class="crm-options">${ordered.map((f) => { const on = t.pills.includes(f.key); return `<div class="crm-option"><input type="checkbox" data-dtile-pill="${esc(f.key)}" ${on ? 'checked' : ''} ${!on && full ? 'disabled' : ''} id="crm-tp-${esc(f.key)}"><label for="crm-tp-${esc(f.key)}" style="flex:1">${esc(term(f.term, f.label))}</label></div>`; }).join('')}</div>`;
      }
      const setTiles = (patch) => changeDraft((d) => { d.tiles = { ...tileNow(), ...patch }; }, { query:false });
      render();
      el.addEventListener('change', async (e) => {
        const t = e.target;
        if (t.matches('[data-dcollection]')) { ensurePickerStyles(); t.disabled = true; switchNote = await switchCollection(t.value); await state.pending; if (el.isConnected) render(); return; }
        if (t.matches('[data-dgroup]')) changeDraft((d) => { d.group_by = t.value; }); else if (t.matches('[data-dsort], [data-ddir]')) { const key = el.querySelector('[data-dsort]').value, dir = el.querySelector('[data-ddir]').value; changeDraft((d) => { d.sort = key ? [{ key, dir }] : []; }); }
        else if (t.matches('[data-dcol]')) { const now = visibleColumns(normalizedDefinition(state.draft.definition)); changeDraft((d) => { d.columns = t.checked ? [...now, t.dataset.dcol] : now.filter((k) => k !== t.dataset.dcol); }, { query:false }); }
        // Off is saved as off when the view had the setting, so a default view's own (the Dashboard's) is not put back.
        else if (t.matches('[data-dassistant]')) changeDraft((d) => { if (t.checked) d.assistant_open = true; else if (typeof state.saved?.definition?.assistant_open === 'boolean') d.assistant_open = false; else delete d.assistant_open; }, { query:false });
        else if (t.matches('[data-dtile-image]')) setTiles({ image: t.value });
        else if (t.matches('[data-dtile-text]')) setTiles({ text: t.value });
        else if (t.matches('[data-dlayout]')) { const now = offeredLayouts(normalizedDefinition(state.draft.definition), state.draft.collection); const next = t.checked ? [...now, t.dataset.dlayout] : now.filter((id) => id !== t.dataset.dlayout); if (next.length) setLayouts(next); }
        else if (t.matches('[data-dtile-pill]')) { const now = tileNow().pills; setTiles({ pills: t.checked ? [...now, t.dataset.dtilePill].slice(0, 4) : now.filter((k) => k !== t.dataset.dtilePill) }); }
        render();
      });
      el.addEventListener('click', (e) => {
        const up = e.target.closest('[data-dlayout-up]'); if (!up) return;
        const i = Number(up.dataset.dlayoutUp), now = offeredLayouts(normalizedDefinition(state.draft.definition), state.draft.collection);
        if (i <= 0) return; [now[i - 1], now[i]] = [now[i], now[i - 1]]; setLayouts(now); render();
      });
      el.addEventListener('click', (e) => { const b = e.target.closest('[data-dup]'); if (!b) return; const i = Number(b.dataset.dup); const now = visibleColumns(normalizedDefinition(state.draft.definition)); if (i <= 0) return; [now[i - 1], now[i]] = [now[i], now[i - 1]]; changeDraft((d) => { d.columns = now; }, { query:false }); render(); });
      void cols;
    }

    function openViewMenu(anchor){
      const view = state.saved;
      const can = view?.editable;
      const el = openPop(anchor, `
        ${isAssistant() ? '' : `<button type="button" class="crm-pop-item crm-phone-only" data-vm="display"><i class="fas fa-sliders"></i>${esc(L('display', 'Display'))}</button>`}
        ${view?.id ? `<button type="button" class="crm-pop-item" data-vm="pin"><i class="fas fa-thumbtack"></i>${esc(viewById(view.id)?.pinned ? L('unpin_views', 'Unpin from the views menu') : L('pin_views', 'Pin to the views menu'))}</button>` : ''}
        <button type="button" class="crm-pop-item" data-vm="details"><i class="fas fa-pen"></i>${esc(L('vd_menu', 'Name, icon and description'))}</button>
        ${isAssistant() ? '' : `<button type="button" class="crm-pop-item" data-vm="start_over"><i class="fas fa-wand-magic-sparkles"></i>${esc(L('so_menu', 'Start over from a suggestion'))}</button>`}
        <button type="button" class="crm-pop-item" data-vm="duplicate"><i class="fas fa-copy"></i>${esc(L('duplicate_view', 'Save a copy'))}</button>
        ${view?.id && state.meta?.can_share_views ? `<button type="button" class="crm-pop-item" data-vm="share"><i class="fas fa-user-group"></i>${esc(L('who_sees', 'Who sees this view'))}</button>` : ''}
        ${view?.id && !can ? `<button type="button" class="crm-pop-item" data-vm="hide"><i class="fas fa-eye-slash"></i>${esc(L('hide_view', 'Hide this view'))}</button>` : ''}
        ${can ? `<button type="button" class="crm-pop-item" data-vm="delete" style="color:#b42318"><i class="fas fa-trash"></i>${esc(L('delete_view', 'Delete view'))}</button>` : ''}`, { width: 240, alignRight: true, role:'menu' });
      el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-vm]'); if (!b) return;
        const action = b.dataset.vm; closePop();
        if (action === 'display') return openDisplay(anchor);
        if (action === 'details') return openViewDetails(anchor);
        if (action === 'start_over') return openStartOver(anchor);
        try {
          if (action === 'pin') { const pinned = !viewById(view.id)?.pinned; await api().setViewPreference(orgId, view.id, { pinned, hidden: false }); await reloadViews(); toast(pinned ? L('pinned', 'Pinned') : L('unpinned', 'Unpinned')); }
          else if (action === 'hide') { await api().setViewPreference(orgId, view.id, { pinned:false, hidden:true }); await reloadViews(); toast(L('hidden', 'Hidden')); }
          else if (action === 'duplicate') saveAsNew(anchor, `${state.draft.name} ${L('copy', '(copy)')}`);
          else if (action === 'share') openShare(anchor);
          else if (action === 'delete') { if (!(await confirmDialog(L('delete_confirm', 'Delete "{name}" for everyone who sees it?', { name: view.name }), { danger:true, okLabel: L('delete', 'Delete') }))) return; await api().deleteView(orgId, view.id); await reloadViews(); const next = defaultView(); if (next) openView(next.id); }
        } catch (error) { toast(error?.message || L('failed', 'That did not work.'), false); }
      });
    }

    function payload(view, overrides = {}){
      const own = state.draft?.id === view.id ? state.draft : view;
      return { name: text(own.name) || view.name, collection: state.draft?.collection || view.collection, definition: { ...comparable(state.draft.definition), ...identityOf(own) }, visibility: view.visibility || 'private', role_ids: arr(view.role_ids), default_role_ids: arr(view.default_role_ids), expected_revision: view.revision, ...overrides };
    }
    function identityOf(view){ return Object.fromEntries(IDENTITY_KEYS.map((k) => [k, text(view?.definition?.[k])]).filter(([k, v]) => v || k !== 'suggestion')); }
    async function reloadViews(){ state.views = arr((await api().views(orgId)).views); setPinnableViews(state.views); renderRail(); }
    function afterSave(view){
      const showing = normalizedDefinition(state.draft?.definition).layout;
      const assistantWas = state.saved?.id === view.id && state.saved.definition?.assistant_open === true;
      state.saved = clone(view); state.draft = draftOf(view, showing);
      assistantFollowsView(assistantWas !== (view.definition?.assistant_open === true));
      // The save's answer does not say what the person may do with the view; the list does (a second change saves in place).
      reloadViews().then(() => { const listed = viewById(view.id); if (listed && state.saved?.id === view.id) state.saved.editable = listed.editable === true; renderShell(); loadCounts(); });
      if (!navigation?.applying) navigation?.replace?.({ tab:'crm', crmView: view.id }, { source:'crm-view-save', ownedKeys:['crmView'] });
      toast(L('saved', 'Saved'));
    }
    async function saveView(){
      try { const saved = await api().saveView(orgId, state.saved.id, payload(state.saved)); afterSave(saved.view); }
      catch (error) { toast(error?.message || L('save_failed', 'The view could not be saved.'), false); }
    }
    async function saveAsNew(anchor, suggested){
      const name = await promptDialog(L('name_prompt', 'Name the new view'), suggested || (state.saved?.id ? `${state.draft.name} ${L('copy', '(copy)')}` : state.draft.name), { title: L('save_as_new', 'Save as new view') });
      if (!text(name)) return;
      const origin = !state.saved?.id && state.draft.definition?.origin === 'ai' ? { origin:'ai' } : {};
      try { const saved = await api().createView(orgId, { name: text(name), collection: state.draft.collection, definition: { ...comparable(state.draft.definition), ...identityOf(state.draft), ...origin }, visibility:'private' }); afterSave(saved.view); }
      catch (error) { toast(error?.message || L('save_failed', 'The view could not be saved.'), false); }
    }
    /**
     * New view: start from a suggestion (crm/suggestions.ts, data on the server) or from scratch. A suggestion sets what
     * the view lists and its filters; "Start from scratch" asks a plain question (people, projects, to-dos,
     * appointments, outreach). Then the person names it and may go straight on to adjust its filters. Saving is
     * createView, the same writer as Save as new view. Each suggestion can also be pinned into the views menu as it is.
     */
    async function openNewView(anchor){
      if (!arr(state.meta?.collections).length) return;
      // New view opens from the views menu, which closes: on a phone this sheet takes its place rather than opening
      // under it (FM-492); on a desktop it hangs from the title the menu dropped down from (GP-360).
      if (anchor?.closest?.('.crm-rail')) { setRailOpen(false); if (!phone()) anchor = host.querySelector('.crm-view-pick') || anchor; }
      ensurePickerStyles();
      const el = openPop(anchor, `<div class="crm-newview crm-nvp" data-nvp><h5>${esc(L('new_view', 'New view'))}</h5><p class="crm-dim"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ${esc(L('nvp_loading', 'Loading suggestions'))}</p></div>`, { width: 420, role:'dialog' });
      el.setAttribute('aria-label', L('new_view', 'New view'));
      let data = null;
      try { data = await api().viewSuggestions(orgId); } catch { data = null; }
      if (!el.isConnected) return;
      // A server without suggestions yet: from scratch over the collections it has.
      const scratch = arr(data?.scratch).length ? arr(data.scratch) : arr(state.meta.collections).map((c) => ({ id: c.id, collection: c.id, icon: c.icon, name: { key: '', text: term(c.term, c.label) }, hint: { key: '', text: '' } }));
      const picker = { suggestions: arr(data?.suggestions), scratch, everyone: data?.can_pin_for_everyone === true, pinAsk: '' };
      drawSuggestions(el, picker);
    }
    /** A suggestion's words: its language key with each {placeholder} the organization's term. */
    function suggestionText(copy){
      const values = {};
      for (const [name, entry] of Object.entries(obj(copy?.terms))) { const word = term(entry.term, entry.text); values[name] = entry.lower ? word.toLowerCase() : word; }
      const fallback = text(copy?.text).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match);
      return copy?.key ? L(copy.key, text(copy.text), values) : fallback;
    }
    function drawSuggestions(el, picker){
      const pinAsk = picker.pinAsk;
      el.innerHTML = `<div class="crm-newview crm-nvp" data-nvp>
          <h5>${esc(L('new_view', 'New view'))}</h5>
          ${picker.suggestions.length ? `<p class="crm-nvp-lead">${esc(L('nvp_start_from', 'Start from a suggestion'))}</p>
          <ul class="crm-nvp-list">${picker.suggestions.map((s) => `<li class="crm-nvp-item">
            <button type="button" class="crm-nvp-pick" data-nvp-pick="${esc(s.id)}"><i class="fas ${esc(s.icon)}" aria-hidden="true"></i><span><b>${esc(suggestionText(s.name))}</b><small>${esc(suggestionText(s.hint))}</small></span></button>
            <button type="button" class="crm-btn icon ghost small crm-nvp-pin" data-nvp-pin="${esc(s.id)}" aria-pressed="${s.pinned ? 'true' : 'false'}" title="${esc(s.pinned ? L('nvp_unpin', 'Unpin from the views menu') : L('nvp_pin', 'Pin to the views menu'))}" aria-label="${esc(s.pinned ? L('nvp_unpin', 'Unpin from the views menu') : L('nvp_pin', 'Pin to the views menu'))}"><i class="fas fa-thumbtack" aria-hidden="true"></i></button>
            ${pinAsk === s.id ? `<div class="crm-nvp-pinask"><span>${esc(L('nvp_pin_for', 'Pin it for'))}</span><button type="button" class="crm-btn small" data-nvp-pin-me="${esc(s.id)}">${esc(L('nvp_pin_me', 'Me'))}</button><button type="button" class="crm-btn small" data-nvp-pin-all="${esc(s.id)}">${esc(L('nvp_pin_everyone', 'Everyone'))}</button></div>` : ''}
          </li>`).join('')}</ul>` : ''}
          <button type="button" class="crm-nvp-scratch" data-nvp-scratch><i class="fas fa-plus" aria-hidden="true"></i><span>${esc(L('nvp_scratch', 'Start from scratch'))}</span></button>
          <div class="crm-pop-foot"><button type="button" class="crm-btn small ghost" data-nv-cancel>${esc(L('cancel', 'Cancel'))}</button></div>
        </div>`;
      el.onclick = async (e) => {
        const t = e.target.closest('button'); if (!t) return;
        if (t.matches('[data-nv-cancel]')) return closePop();
        if (t.dataset.nvpScratch !== undefined) return drawScratch(el, picker);
        if (t.dataset.nvpPick) { const s = picker.suggestions.find((x) => x.id === t.dataset.nvpPick); if (s) drawNaming(el, picker, { suggestion: s, collection: s.collection, name: suggestionText(s.name), definition: s.definition, icon: s.icon }); return; }
        const pinId = t.dataset.nvpPin || t.dataset.nvpPinMe || t.dataset.nvpPinAll;
        if (!pinId) return;
        const s = picker.suggestions.find((x) => x.id === pinId); if (!s) return;
        // Someone who may share views is asked whether the pin is theirs or everyone's, as a preset view is pinned for everyone.
        if (t.dataset.nvpPin && !s.pinned && picker.everyone) { picker.pinAsk = picker.pinAsk === s.id ? '' : s.id; return drawSuggestions(el, picker); }
        t.disabled = true;
        try {
          const done = await api().pinSuggestion(orgId, s.id, { name: suggestionText(s.name), pinned: !s.pinned, everyone: t.dataset.nvpPinAll !== undefined });
          s.pinned = done.pinned === true; s.view_id = text(done.view_id) || s.view_id; picker.pinAsk = '';
          await reloadViews(); loadCounts();
          toast(s.pinned ? L('pinned', 'Pinned') : L('unpinned', 'Unpinned'));
        } catch (error) { toast(error?.message || L('failed', 'That did not work.'), false); }
        if (el.isConnected) drawSuggestions(el, picker);
      };
    }
    function drawScratch(el, picker){
      let chosen = picker.scratch[0]?.id || '';
      el.innerHTML = `<form class="crm-newview crm-nvp" novalidate>
          <h5>${esc(L('nvp_scratch', 'Start from scratch'))}</h5>
          <fieldset class="crm-nv-kinds"><legend>${esc(L('nvp_what', 'What should it list?'))}</legend>
            ${picker.scratch.map((c) => `<label class="crm-option crm-nv-kind"><input type="radio" name="crm-nvp-kind" value="${esc(c.id)}" ${c.id === chosen ? 'checked' : ''}><i class="fas ${esc(c.icon)}" aria-hidden="true"></i><span><b>${esc(suggestionText(c.name))}</b>${text(c.hint?.text) ? `<small>${esc(suggestionText(c.hint))}</small>` : ''}</span></label>`).join('')}
          </fieldset>
          <div class="crm-pop-foot"><button type="button" class="crm-btn small ghost" data-nvp-back>${esc(L('back', 'Back'))}</button><button type="submit" class="crm-btn small primary">${esc(L('next', 'Next'))}</button></div>
        </form>`;
      const form = el.querySelector('form');
      form.addEventListener('change', (e) => { if (e.target.name === 'crm-nvp-kind') chosen = e.target.value; });
      el.onclick = (e) => { if (e.target.closest('[data-nvp-back]')) drawSuggestions(el, picker); };
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const c = picker.scratch.find((x) => x.id === chosen); if (!c) return;
        drawNaming(el, picker, { collection: c.collection, name: '', definition: normalizedDefinition(blankDraft(c.collection).definition), icon: c.icon, scratch: true });
      });
    }
    /** Name it, then create it; "Adjust filters" opens the filter editor on the new view. */
    function drawNaming(el, picker, start){
      const filterable = !rowless(start.collection);
      el.innerHTML = `<form class="crm-newview crm-nvp" data-nv-form novalidate>
          <h5><i class="fas ${esc(start.icon || 'fa-list')}" aria-hidden="true"></i> ${esc(L('nvp_name_it', 'Name the view'))}</h5>
          <label class="crm-field"><span>${esc(L('nv_name', 'Name'))}</span><input type="text" data-nv-name maxlength="120" required autocomplete="off" value="${esc(start.name)}" placeholder="${esc(L('nv_name_placeholder', 'For example: Hot roofing leads'))}" aria-describedby="crm-nv-error"></label>
          <p class="crm-nv-error" id="crm-nv-error" hidden>${esc(L('nv_name_needed', 'Give the view a name.'))}</p>
          <p class="crm-nv-next"><i class="fas ${filterable ? 'fa-filter' : isAssistant(start.collection) ? 'fa-wand-magic-sparkles' : 'fa-bullhorn'}" aria-hidden="true"></i><span>${esc(isAssistant(start.collection) ? L('nvp_assistant_next', 'It opens on a new conversation each time.') : !filterable ? L('nvp_outreach_next', 'It lists no one: its overview shows what is scheduled to go out.') : start.suggestion ? L('nvp_suggestion_next', 'Its filters are set for you. Adjust them now or any time.') : L('nv_next', 'Next you add filters to choose which of them it shows. You can change them any time.'))}</span></p>
          <div class="crm-pop-foot"><button type="button" class="crm-btn small ghost" data-nvp-back>${esc(L('back', 'Back'))}</button>
            ${filterable && start.suggestion ? `<button type="button" class="crm-btn small" data-nvp-adjust>${esc(L('nvp_adjust', 'Create and adjust filters'))}</button>` : ''}
            <button type="submit" class="crm-btn small primary" data-nv-create>${esc(L('nv_create', 'Create view'))}</button></div>
        </form>`;
      const nameInput = el.querySelector('[data-nv-name]'), error = el.querySelector('.crm-nv-error');
      setTimeout(() => { nameInput.focus(); nameInput.select(); }, 0);
      nameInput.addEventListener('input', () => { error.hidden = true; nameInput.removeAttribute('aria-invalid'); });
      const create = async (adjust) => {
        const name = text(nameInput.value);
        if (!name) { error.hidden = false; nameInput.setAttribute('aria-invalid', 'true'); nameInput.focus(); return; }
        el.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        let view;
        const definition = { ...start.definition, icon: text(start.definition?.icon) || text(start.icon), ...(start.suggestion ? { suggestion: start.suggestion.id } : {}) };
        try { view = (await api().createView(orgId, { name, collection: start.collection, definition, visibility:'private' })).view; }
        catch (failure) { el.querySelectorAll('button').forEach((b) => { b.disabled = false; }); toast(failure?.message || L('save_failed', 'The view could not be saved.'), false); return; }
        closePop();
        await reloadViews();
        await openView(view.id);
        loadCounts();
        if (adjust && filterable) openNewViewFilters(view);
      };
      el.onclick = (e) => {
        if (e.target.closest('[data-nvp-back]')) return start.scratch ? drawScratch(el, picker) : drawSuggestions(el, picker);
        if (e.target.closest('[data-nvp-adjust]')) create(true);
      };
      el.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); create(!!start.scratch); });
    }
    /** The filter editor on a view just made; applying saves the filters into it. */
    function openNewViewFilters(view){
      const filterButton = host.querySelector('.crm-head [data-view-pop]');
      if (!filterButton || state.draft?.id !== view.id || !fields().length || state.pop) return;
      const info = collectionInfo(view.collection);
      openFiltersPanel(filterButton, {
        title: L('nv_filters_title', 'Which {things} does {name} show?', { things: term(info.term, info.label).toLowerCase(), name: view.name }),
        filter: normalizedDefinition(state.draft.definition).filter,
        onApply: (filter) => { changeDraft((def) => { def.filter = filter; }); if (state.saved?.id === view.id) saveView(); }
      });
    }
    /**
     * View › Display › What it lists: changes the open view's collection as an unsaved change. Filters, sort, grouping
     * and columns on fields the new collection has are kept; the rest are dropped and named in a note.
     */
    async function switchCollection(next){
      const from = state.draft?.collection;
      if (!next || next === from) return '';
      let nextFields = [];
      if (next !== 'outreach') {
        try { nextFields = arr((await api().query(orgId, { collection: next, definition: { filter: { match:'all', rules:[] }, group_by:'' }, limit: 1 })).fields); }
        catch (error) { toast(error?.message || L('failed', 'That did not work.'), false); return ''; }
      }
      const keys = new Set(nextFields.map((f) => f.key));
      const labelOf = (key) => { const f = fieldByKey(key); return f ? term(f.term, f.label) : key; };
      const dropped = [];
      const prune = (group) => ({ match: group.match === 'any' ? 'any' : 'all', rules: arr(group.rules).map((r) => Array.isArray(r.rules) ? prune(r) : r)
        .filter((r) => { if (Array.isArray(r.rules)) return r.rules.length > 0; if (keys.has(r.field)) return true; dropped.push(labelOf(r.field)); return false; }) });
      changeDraft((def, draft) => {
        draft.collection = next;
        def.filter = prune(def.filter || { match:'all', rules:[] });
        def.sort = arr(def.sort).filter((s) => keys.has(s.key));
        if (def.group_by && !keys.has(def.group_by)) def.group_by = '';
        def.columns = arr(def.columns).filter((k) => keys.has(k));
        if (next === 'outreach') { def.layout = 'overview'; def.overview = blankDraft('outreach').definition.overview; }
        else {
          if (from === 'outreach') delete def.overview;
          if (def.layout === 'calendar' && next !== 'appointments') def.layout = 'list';
          if (def.layout === 'pipeline' && !['projects', 'opportunities', 'contacts'].includes(next)) def.layout = 'list';
        }
        // The layouts it offers that the new collection cannot be drawn in go (GP-715). A view that offered the old
        // collection's usual ones, or has none left, offers the new one's (GP-735).
        const own = arr(def.layouts), usual = !own.length || same(own, defaultLayouts(from, own[0]));
        const kept = usual ? [] : own.filter((id) => collectionLayouts(next).includes(id));
        if (!(kept.length ? kept : collectionLayouts(next)).includes(def.layout)) def.layout = kept[0] || (collectionLayouts(next).includes('list') ? 'list' : 'overview');
        def.layouts = kept.length ? kept : defaultLayouts(next, def.layout);
      });
      const info = collectionInfo(next);
      const note = dropped.length
        ? L('dc_dropped', 'Now lists {what}. These filters do not apply and were dropped: {names}.', { what: term(info.term, info.label).toLowerCase(), names: [...new Set(dropped)].join(', ') })
        : L('dc_kept', 'Now lists {what}. Save the view to keep it.', { what: term(info.term, info.label).toLowerCase() });
      toast(note);
      return note;
    }
    /** Suggestions, read once per open of the CRM (they are server data and do not change while it is open). */
    let suggestionsRead = null;
    function readSuggestions(){ return suggestionsRead ??= api().viewSuggestions(orgId).catch((error) => { suggestionsRead = null; throw error; }); }
    const VIEW_ICONS = ['fa-list', 'fa-filter', 'fa-bullseye', 'fa-users', 'fa-user-check', 'fa-clock-rotate-left', 'fa-helmet-safety', 'fa-handshake', 'fa-phone-volume', 'fa-calendar-check', 'fa-bullhorn', 'fa-star', 'fa-fire', 'fa-flag', 'fa-house', 'fa-dollar-sign'];
    /**
     * View › Name, icon and description. Everything New view set stays editable here: the name, icon and description,
     * and the suggestion it started from (Start over). Like any change to a view it is unsaved until Save; Discard
     * undoes it.
     */
    async function openViewDetails(anchor){
      ensurePickerStyles();
      const el = openPop(anchor, '', { width: 360, alignRight: true });
      el.setAttribute('aria-label', L('vd_menu', 'Name, icon and description'));
      let picked = text(state.draft.definition?.icon) || collectionInfo(state.draft.collection).icon || 'fa-list';
      const icons = VIEW_ICONS.includes(picked) ? VIEW_ICONS : [picked, ...VIEW_ICONS];
      const from = text(state.draft.definition?.suggestion);
      let fromName = '';
      const draw = () => {
        el.innerHTML = `<form class="crm-newview crm-nvp crm-vd" novalidate>
            <h5>${esc(L('vd_menu', 'Name, icon and description'))}</h5>
            <label class="crm-field"><span>${esc(L('nv_name', 'Name'))}</span><input type="text" data-vd-name maxlength="120" required autocomplete="off" value="${esc(state.draft.name)}"></label>
            <p class="crm-nv-error" data-vd-error hidden>${esc(L('nv_name_needed', 'Give the view a name.'))}</p>
            <fieldset class="crm-vd-icons"><legend>${esc(L('vd_icon', 'Icon'))}</legend>${icons.map((icon) => `<label class="crm-vd-icon${icon === picked ? ' on' : ''}"><input type="radio" name="crm-vd-icon" value="${esc(icon)}" ${icon === picked ? 'checked' : ''}><i class="fas ${esc(icon)}" aria-hidden="true"></i><span class="crm-sr">${esc(icon.replace(/^fa-/, '').replace(/-/g, ' '))}</span></label>`).join('')}</fieldset>
            <label class="crm-field"><span>${esc(L('vd_description', 'Description'))}</span><textarea data-vd-description rows="2" maxlength="1000">${esc(text(state.draft.definition?.description))}</textarea></label>
            <p class="crm-vd-from" data-vd-from><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i><span>${esc(from ? L('vd_from', 'Started from: {name}', { name: fromName || from }) : L('vd_from_scratch', 'Started from scratch'))}</span><button type="button" class="crm-btn small ghost" data-vd-start-over>${esc(L('so_menu', 'Start over from a suggestion'))}</button></p>
            <div class="crm-pop-foot"><button type="button" class="crm-btn small ghost" data-vd-cancel>${esc(L('cancel', 'Cancel'))}</button><button type="submit" class="crm-btn small primary" data-vd-apply>${esc(L('apply', 'Apply'))}</button></div>
          </form>`;
        const form = el.querySelector('form');
        form.addEventListener('change', (e) => {
          if (e.target.name !== 'crm-vd-icon') return;
          picked = e.target.value;
          form.querySelectorAll('.crm-vd-icon').forEach((label) => label.classList.toggle('on', label.querySelector('input')?.value === picked));
        });
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          const name = text(el.querySelector('[data-vd-name]').value), description = text(el.querySelector('[data-vd-description]').value);
          if (!name) { el.querySelector('[data-vd-error]').hidden = false; el.querySelector('[data-vd-name]').focus(); return; }
          closePop();
          changeDraft((def, draft) => { draft.name = name; def.icon = picked; def.description = description; }, { query:false });
        });
        el.onclick = (e) => {
          if (e.target.closest('[data-vd-cancel]')) closePop();
          else if (e.target.closest('[data-vd-start-over]')) openStartOver(anchor);
        };
      };
      draw();
      setTimeout(() => el.querySelector('[data-vd-name]')?.focus(), 0);
      if (from) {
        try { const s = arr((await readSuggestions()).suggestions).find((x) => x.id === from); fromName = s ? suggestionText(s.name) : ''; } catch { fromName = ''; }
        const line = el.isConnected && el.querySelector('[data-vd-from] span');
        if (line && fromName) line.textContent = L('vd_from', 'Started from: {name}', { name: fromName });
      }
    }
    /**
     * View › Start over from a suggestion: puts a suggestion's lists, filters, sort, grouping and layout on the open
     * view as an unsaved change. The view keeps its id, sharing, pins, overview widgets (unless it moves to or from
     * Outreach) and what is scheduled on it; Discard undoes it.
     */
    async function openStartOver(anchor){
      ensurePickerStyles();
      const el = openPop(anchor, `<div class="crm-newview crm-nvp"><h5>${esc(L('so_menu', 'Start over from a suggestion'))}</h5><p class="crm-dim"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ${esc(L('nvp_loading', 'Loading suggestions'))}</p></div>`, { width: 400, alignRight: true });
      el.setAttribute('aria-label', L('so_menu', 'Start over from a suggestion'));
      let suggestions = [];
      try { suggestions = arr((await readSuggestions()).suggestions); } catch (error) { if (el.isConnected) closePop(); toast(error?.message || L('failed', 'That did not work.'), false); return; }
      if (!el.isConnected) return;
      const current = text(state.draft.definition?.suggestion);
      el.innerHTML = `<div class="crm-newview crm-nvp" data-start-over>
          <h5>${esc(L('so_menu', 'Start over from a suggestion'))}</h5>
          <p class="crm-nvp-lead crm-so-lead">${esc(L('so_lead', 'Its filters and layout are replaced. It keeps its name, who sees it and what is scheduled on it. Nothing is saved until you save.'))}</p>
          <ul class="crm-nvp-list">${suggestions.map((s) => `<li class="crm-nvp-item"><button type="button" class="crm-nvp-pick" data-so-pick="${esc(s.id)}" ${s.id === current ? 'aria-current="true"' : ''}><i class="fas ${esc(s.icon)}" aria-hidden="true"></i><span><b>${esc(suggestionText(s.name))}${s.id === current ? ` <em class="crm-so-now">${esc(L('so_current', 'started from'))}</em>` : ''}</b><small>${esc(suggestionText(s.hint))}</small></span></button></li>`).join('')}</ul>
          <div class="crm-pop-foot"><button type="button" class="crm-btn small ghost" data-so-cancel>${esc(L('cancel', 'Cancel'))}</button></div>
        </div>`;
      el.onclick = (e) => {
        if (e.target.closest('[data-so-cancel]')) return closePop();
        const b = e.target.closest('[data-so-pick]'); if (!b) return;
        const s = suggestions.find((x) => x.id === b.dataset.soPick); if (!s) return;
        closePop();
        applySuggestion(s, suggestions);
      };
    }
    function applySuggestion(s, suggestions = []){
      const before = state.draft, keep = before.definition || {};
      const suggestionIcon = (x) => text(x?.definition?.icon) || text(x?.icon);
      const old = suggestions.find((x) => x.id === text(keep.suggestion));
      // An icon the person chose stays; one that came with the old suggestion (or none) follows the new one.
      const icon = !text(keep.icon) || (old && text(keep.icon) === suggestionIcon(old)) ? suggestionIcon(s) : text(keep.icon);
      changeDraft((def, draft) => {
        // The overview's widgets are the person's arrangement: kept unless the view moves out of Outreach.
        const overview = before.collection !== 'outreach' && keep.overview ? { overview: keep.overview } : {};
        draft.collection = s.collection;
        draft.definition = { ...normalizedDefinition(s.definition), ...overview, ...identityOf(before), icon, suggestion: s.id };
        if (keep.origin) draft.definition.origin = keep.origin;
      });
      toast(L('so_done', 'Started over from {name}. Save to keep it, or Discard.', { name: suggestionText(s.name) }));
    }
    function ensurePickerStyles(){
      if (document.getElementById('crm-nvp-css')) return;
      const style = document.createElement('style');
      style.id = 'crm-nvp-css';
      style.textContent = `
        .crm-nvp h5 i{color:var(--primary-readable,#d93025);margin-right:4px}
        .crm-nvp-lead{margin:2px 0 6px;color:var(--crm-muted,#667085);font-size:12px;font-weight:700}
        .crm-nvp-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px;max-height:min(420px,60vh);overflow:auto}
        .crm-nvp-item{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:4px}
        .crm-nvp-pick{display:flex;align-items:center;gap:10px;min-width:0;padding:7px 8px;border:0;border-radius:9px;background:transparent;font:inherit;text-align:left;cursor:pointer;color:inherit}
        .crm-nvp-pick:hover,.crm-nvp-pick:focus-visible{background:var(--crm-hover,#f2f4f7);outline:none}
        .crm-nvp-pick>i{width:18px;text-align:center;color:var(--primary-readable,#d93025)}
        .crm-nvp-pick>span{display:flex;flex-direction:column;min-width:0}
        .crm-nvp-pick b{font-size:13px;font-weight:700}
        .crm-nvp-pick small{color:var(--crm-muted,#667085);font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .crm-nvp-pin{opacity:.45}.crm-nvp-item:hover .crm-nvp-pin,.crm-nvp-pin:focus-visible{opacity:1}
        .crm-nvp-pin[aria-pressed="true"]{opacity:1;color:var(--primary-readable,#d93025)}
        .crm-nvp-pinask{grid-column:1/-1;display:flex;align-items:center;gap:6px;padding:2px 8px 6px 36px;font-size:12px;color:var(--crm-muted,#667085)}
        .crm-nvp-scratch{display:flex;align-items:center;gap:10px;width:100%;margin-top:6px;padding:9px 8px;border:0;border-top:1px solid var(--crm-line,#eaecf0);background:transparent;font:inherit;font-weight:700;text-align:left;cursor:pointer;color:inherit}
        .crm-nvp-scratch:hover,.crm-nvp-scratch:focus-visible{background:var(--crm-hover,#f2f4f7);outline:none}
        .crm-nvp-scratch i{width:18px;text-align:center}
        .crm-dc-note{margin:4px 0 0;color:var(--crm-muted,#667085);font-size:11.5px;line-height:1.4}
        .crm-vd textarea{width:100%;box-sizing:border-box;font:inherit;padding:6px 8px;border:1px solid var(--crm-line,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);color:inherit;resize:vertical}
        .crm-vd-icons{display:flex;flex-wrap:wrap;gap:4px;border:0;margin:6px 0;padding:0}
        .crm-vd-icons legend{font-size:12px;font-weight:700;color:var(--crm-muted,#667085);margin-bottom:4px;padding:0}
        .crm-vd-icon{position:relative;display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border:1px solid var(--crm-line,#eaecf0);border-radius:8px;cursor:pointer}
        .crm-vd-icon input{position:absolute;opacity:0;inset:0;margin:0;cursor:pointer}
        .crm-vd-icon.on{border-color:var(--primary-readable,#d93025);color:var(--primary-readable,#d93025);background:var(--crm-hover,#f2f4f7)}
        .crm-vd-icon:focus-within{outline:2px solid var(--primary-readable,#d93025);outline-offset:1px}
        .crm-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
        .crm-vd-from{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:8px 0 0;font-size:12px;color:var(--crm-muted,#667085)}
        .crm-vd-from i{color:var(--primary-readable,#d93025)}
        .crm-vd-from span{flex:1 1 calc(100% - 24px);min-width:0}
        .crm-vd-from button{margin-left:18px}
        .crm-so-lead{font-weight:500;line-height:1.4}
        [data-start-over] .crm-nvp-list{max-height:min(340px,calc(100vh - 260px))}
        .crm-so-now{font-style:normal;font-weight:600;font-size:11px;color:var(--primary-readable,#d93025);margin-left:4px}
        .crm-nvp-pick[aria-current="true"]{background:var(--crm-hover,#f2f4f7)}
      `;
      document.head.append(style);
    }
    async function openShare(anchor){
      const view = state.saved;
      let roles = [];
      try { const r = await (window.PlatformAPI.workforce?.accessRoles || window.PlatformAPI.accessRoles)?.(orgId); roles = arr(r?.roles || r?.access_roles || r?.items).map((x) => ({ id: text(x.id), label: text(x.label || x.name || x.id) })).filter((x) => x.id); } catch { roles = []; }
      const el = openPop(anchor, '', { width: 340, alignRight: true });
      let draft = { visibility: view.visibility, role_ids: arr(view.role_ids), default_role_ids: arr(view.default_role_ids) };
      const render = () => {
        el.innerHTML = `<h5>${esc(L('who_sees', 'Who sees this view'))}</h5>
          ${[['private', L('only_me', 'Only me')], ['roles', L('some_roles', 'People in some roles')], ['everyone', L('everyone', 'Everyone')]].map(([v, l]) => `<label class="crm-option"><input type="radio" name="crm-vis" value="${v}" ${draft.visibility === v ? 'checked' : ''}>${esc(l)}</label>`).join('')}
          ${draft.visibility === 'roles' ? `<div class="crm-options" style="margin:4px 0 0 22px">${roles.map((r) => `<label class="crm-option"><input type="checkbox" data-role="${esc(r.id)}" ${draft.role_ids.includes(r.id) ? 'checked' : ''}>${esc(r.label)}</label>`).join('') || `<span class="crm-dim">${esc(L('no_roles', 'No roles found'))}</span>`}</div>` : ''}
          ${draft.visibility !== 'private' ? `<h5>${esc(L('default_for', 'Pinned by default for'))}</h5><div class="crm-options">${roles.map((r) => `<label class="crm-option"><input type="checkbox" data-default-role="${esc(r.id)}" ${draft.default_role_ids.includes(r.id) ? 'checked' : ''}>${esc(r.label)}</label>`).join('')}</div>` : ''}
          <div class="crm-pop-foot"><button type="button" class="crm-btn small ghost" data-share-cancel>${esc(L('cancel', 'Cancel'))}</button><button type="button" class="crm-btn small primary" data-share-save>${esc(L('save', 'Save'))}</button></div>`;
      };
      render();
      el.addEventListener('change', (e) => {
        const t = e.target;
        if (t.name === 'crm-vis') draft.visibility = t.value;
        if (t.dataset.role) draft.role_ids = t.checked ? [...draft.role_ids, t.dataset.role] : draft.role_ids.filter((x) => x !== t.dataset.role);
        if (t.dataset.defaultRole) draft.default_role_ids = t.checked ? [...draft.default_role_ids, t.dataset.defaultRole] : draft.default_role_ids.filter((x) => x !== t.dataset.defaultRole);
        render();
      });
      el.addEventListener('click', async (e) => {
        if (e.target.closest('[data-share-cancel]')) return closePop();
        if (!e.target.closest('[data-share-save]')) return;
        try { const saved = await api().saveView(orgId, view.id, payload(view, { visibility: draft.visibility, role_ids: draft.visibility === 'roles' ? draft.role_ids : [], default_role_ids: draft.visibility === 'private' ? [] : draft.default_role_ids })); closePop(); afterSave(saved.view); }
        catch (error) { toast(error?.message || L('save_failed', 'The view could not be saved.'), false); }
      });
    }

    function openCommand(){
      const anchor = host.querySelector('.crm-head') || host;
      const items = [
        ...state.views.map((v) => ({ label: v.name, hint: term(collectionInfo(v.collection).term, collectionInfo(v.collection).label), run: () => openView(v.id) })),
        ...(feature('funnel') ? [{ label: term('crm.funnel', 'Funnel'), hint: L('insights', 'Insights'), run: () => openPanel('reports') }] : []),
        { label: L('duplicates', 'Duplicates'), hint: L('insights', 'Insights'), run: () => openPanel('duplicates') },
        ...(state.panel === 'view' && !isAssistant() ? [{ label: L('add_filter', 'Add a filter'), hint: 'F', run: () => openFilters() }, { label: term('crm.worklist', 'Work this list'), hint: '', run: () => openWorklist() }] : [])
      ];
      const el = openPop(anchor, `<input type="search" data-pop-filter placeholder="${esc(L('command', 'Go to a view or run a command'))}" aria-label="${esc(L('command', 'Go to a view or run a command'))}" autofocus><div class="crm-options" style="margin-top:6px">${items.map((it, i) => `<button type="button" class="crm-pop-item" data-pick-field="${i}" data-cmd="${i}">${esc(it.label)}<span class="crm-pop-hint">${esc(it.hint)}</span></button>`).join('')}</div>`, { width: 420 });
      el.style.left = `${Math.max(12, (host.clientWidth - 420) / 2)}px`; el.style.top = '64px';
      el.addEventListener('click', (e) => { const b = e.target.closest('[data-cmd]'); if (!b) return; closePop(); items[Number(b.dataset.cmd)]?.run(); });
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const first = [...el.querySelectorAll('[data-cmd]')].find((b) => !b.hidden); if (first) { e.preventDefault(); first.click(); } } });
    }

    // ---- Bulk actions ------------------------------------------------------------
    // The bulk bar is drawn by FirstMateListActions from the organization's `crm.selection` menu (crm/actions.js).
    function renderBulkbar(){
      const bar = host.querySelector('.crm-bulkbar'); if (!bar) return;
      if (!listActions() || (state.panel === 'view' && state.draft && !selectable())) { bar.hidden = true; return; }
      listActions().bulk(bar, state.panel === 'view');
      // Save floats above the bulk bar while it is up (GP-722, crm.css).
      if (host.classList.contains('crm-bulk-on') !== !bar.hidden) host.classList.toggle('crm-bulk-on', !bar.hidden);
    }

    // ---- The lead drawer -----------------------------------------------------------
    function rowById(id){ return arr(state.result?.rows).find((r) => r.id === id) || arr(state.worklist?.rows).find((r) => r.id === id) || state.picked.get(id) || null; }
    async function loadRecord(row){
      const projectId = text(row.project_id || (state.draft?.collection === 'opportunities' ? row.id : ''));
      const contactId = text(row.contact_id || (state.draft?.collection === 'contacts' ? row.id : ''));
      const [project, contact, results] = await Promise.all([
        projectId ? window.PlatformAPI.projects.get(orgId, projectId).then((r) => ({ id: projectId, ...obj(r.document?.data), revision: r.document?.revision })).catch(() => null) : null,
        contactId ? window.PlatformAPI.contacts.get(orgId, contactId).then((r) => ({ ...obj(r.contact || r), project_ids: arr(r.project_ids) })).catch(() => null) : null,
        projectId ? api().projectResults(orgId, projectId).then((r) => arr(r.results)).catch(() => []) : []
      ]);
      // A lead row may not name its contact: the project's projection does (primary_contact_id).
      const linkedId = !contact && project ? text(project.primary_contact_id || project.contact_id || arr(project.contact_ids)[0]) : '';
      const linked = linkedId ? await window.PlatformAPI.contacts.get(orgId, linkedId).then((r) => ({ ...obj(r.contact || r), project_ids: arr(r.project_ids) })).catch(() => null) : null;
      if (linked) return { row, project, contact: linked, results, contactProjects: [] };
      let contactProjects = [];
      if (contact && !projectId && contact.project_ids?.length) contactProjects = (await Promise.all(contact.project_ids.slice(0, 12).map((id) => window.PlatformAPI.projects.get(orgId, id).then((r) => ({ id, ...obj(r.document?.data) })).catch(() => null)))).filter(Boolean);
      return { row, project, contact, results, contactProjects };
    }
    async function openDrawer(rowId){
      const row = rowById(rowId); if (!row) return;
      const drawer = host.querySelector('.crm-drawer');
      // The same record again (after a result, a booking, a scope): read it again and redraw in place, keeping the
      // open tab and its Notes and History; another record starts from its loading state.
      const same = state.openRow === rowId && !drawer.hidden && state.drawer;
      state.openRow = rowId;
      host.querySelectorAll('.crm-row-open').forEach((el) => el.classList.remove('crm-row-open'));
      host.querySelector(`tr[data-row="${CSS.escape(rowId)}"]`)?.classList.add('crm-row-open');
      drawer.hidden = false;
      if (!same) {
        destroyDrawerPanes(); state.drawerTab = 'details';
        drawer.innerHTML = `<div class="crm-drawer-head"><span class="crm-avatar">${esc(initials(row.contact_name || row.name || row.title))}</span><div class="crm-drawer-who"><h3>${esc(row.contact_name || row.name || row.title || '')}</h3><div class="crm-sub">${esc(L('loading', 'Loading…'))}</div></div><button type="button" class="crm-btn icon ghost" data-close-drawer aria-label="${esc(L('close', 'Close'))}" data-fm-tooltip="${esc(L('close', 'Close'))}"><i class="fas fa-xmark"></i></button></div><div class="crm-loading"></div>`;
      }
      const ticket = (state.drawerTicket = (state.drawerTicket || 0) + 1);
      let record;
      try { record = await loadRecord(row); } catch (error) { record = { row, error: error?.message }; }
      if (ticket !== state.drawerTicket || drawer.hidden) return;
      state.drawer = record;
      renderDrawer();
    }
    function closeDrawer(focus = true){
      const drawer = host.querySelector('.crm-drawer'); if (!drawer) return;
      destroyDrawerPanes();
      drawer.hidden = true; drawer.innerHTML = ''; state.drawer = null;
      if (state.openRow) { const el = host.querySelector(`[data-row="${CSS.escape(state.openRow)}"]`); el?.classList.remove('crm-row-open'); if (focus) el?.focus?.(); }
      state.openRow = '';
    }
    // Notes and History are the project window's own widgets (FirstMateProjectTrays: the standard notes UI and the
    // project's Activity), mounted once per record and kept across redraws of the drawer.
    function destroyDrawerPanes(){
      for (const pane of Object.values(obj(state.drawerPanes?.panes))) { try { pane.handle?.destroy?.(); } catch (error) { /* already gone */ } pane.node.remove(); }
      state.drawerPanes = null;
    }
    function drawerPaneKey(record){ return record?.project?.id ? `project:${record.project.id}` : ''; }
    function drawerTabs(record){
      const trays = window.FirstMateProjectTrays;
      const has = (id) => !!record?.project?.id && !!trays?.mountWidget && arr(trays.definitions?.()).some((d) => d.id === id);
      return [['details', 'fa-address-card', L('details', 'Details')], ...(has('notes') ? [['notes', 'fa-note-sticky', L('notes', 'Notes')]] : []), ...(record?.project ? [['history', 'fa-clock-rotate-left', L('history', 'History')]] : [])];
    }
    function showDrawerTab(tab){
      const drawer = host.querySelector('.crm-drawer'); const record = state.drawer; if (!record || drawer.hidden) return;
      if (!drawerTabs(record).some(([id]) => id === tab)) tab = 'details';
      state.drawerTab = tab;
      drawer.querySelectorAll('[data-drawer-tab]').forEach((b) => { const on = b.dataset.drawerTab === tab; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
      drawer.querySelector('.crm-drawer-body').hidden = tab !== 'details';
      const key = drawerPaneKey(record);
      if (state.drawerPanes && state.drawerPanes.key !== key) destroyDrawerPanes();
      for (const [id, pane] of Object.entries(obj(state.drawerPanes?.panes))) { pane.node.hidden = id !== tab; pane.handle?.setVisible?.(id === tab); }
      if (tab === 'details') return;
      if (!key) { if (tab === 'history') mountDrawerPane(tab, (node) => { node.classList.add('crm-drawer-history'); node.innerHTML = timelineHtml(record); }); return; }
      if (state.drawerPanes?.panes?.[tab]) return;
      const project = record.project;
      mountDrawerPane(tab, (node) => window.FirstMateProjectTrays.mountWidget(node, tab === 'history' ? 'activity' : 'notes', { orgId, projectId: project.id, getProject: () => state.drawer?.project?.id === project.id ? state.drawer.project : project }));
    }
    function mountDrawerPane(tab, mount){
      const drawer = host.querySelector('.crm-drawer'); const record = state.drawer;
      state.drawerPanes ||= { key: drawerPaneKey(record), panes: {} };
      const node = document.createElement('div'); node.className = 'crm-drawer-pane'; node.dataset.drawerPane = tab; node.setAttribute('role', 'tabpanel');
      drawer.append(node);
      const pane = (state.drawerPanes.panes[tab] = { node, handle: null });
      Promise.resolve().then(() => mount(node)).then((handle) => {
        if (state.drawerPanes?.panes?.[tab] !== pane) { handle?.destroy?.(); return; }
        pane.handle = handle || null; pane.handle?.setVisible?.(state.drawerTab === tab);
      }).catch((error) => { if (state.drawerPanes?.panes?.[tab] === pane) node.innerHTML = `<p class="crm-dim crm-drawer-pane-error">${esc(error?.message || L('failed', 'That did not work.'))}</p>`; });
    }
    function phonesOf(contact, row){ return [...new Set([...arr(contact?.phones).map((p) => p.value || p), contact?.phone, row?.contact_phone, row?.phone].map(text).filter(Boolean))]; }
    function emailsOf(contact, row){ return [...new Set([...arr(contact?.emails).map((p) => p.value || p), contact?.email, row?.contact_email, row?.email].map(text).filter(Boolean))]; }
    function timelineHtml(record){
      const items = [];
      const project = record.project;
      if (project?.lead_source?.received_at || project?.created_at) items.push({ at: project.lead_source?.received_at || project.created_at, what: L('lead_arrived', 'Arrived as a lead from {source}', { source: text(project.lead_source?.source_path || project.lead_source?.provider || project.lead_source?.kind || project.source).replace(/_/g, ' ') || L('unknown', 'unknown') }) });
      for (const r of arr(record.results)) items.push({ at: r.created_at, what: `${arr(state.meta?.outcomes).find((o) => o.id === r.outcome_id)?.label || r.outcome_id} · ${r.channel}`, note: r.note });
      for (const e of arr(project?.events)) if (text(e.start_at) && !['canceled', 'cancelled'].includes(text(e.status).toLowerCase())) items.push({ at: e.start_at, what: `${e.title || L('appointment', 'Appointment')}${text(e.status) === 'completed' ? ` · ${L('completed', 'completed')}` : ''}`, future: Date.parse(e.start_at) > Date.now() });
      const life = obj(project?.lifecycle);
      if (life.sold_at) items.push({ at: life.sold_at, what: L('won', 'Won') });
      if (project?.lost_at) items.push({ at: project.lost_at, what: `${L('lost', 'Lost')}${project.lost_reason ? ` · ${project.lost_reason}` : ''}` });
      items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
      if (!items.length) return `<p class="crm-dim">${esc(L('no_history', 'Nothing has happened yet.'))}</p>`;
      return `<ul class="crm-timeline">${items.slice(0, 40).map((i) => `<li><div class="crm-when" title="${esc(fullDate(i.at))}">${esc(i.future ? L('upcoming_when', 'Upcoming · {when}', { when: when(i.at) }) : when(i.at))}</div><div class="crm-what">${esc(i.what)}</div>${i.note ? `<div class="crm-note">${esc(i.note)}</div>` : ''}</li>`).join('')}</ul>`;
    }
    function overviewFields(project){
      const schema = obj(project?.custom_field_schema), values = obj(project?.custom_field_values || project?.custom_fields);
      const at = (path) => String(path).split('.').reduce((n, k) => (n && typeof n === 'object' ? n[k] : undefined), values);
      return arr(schema.fields).filter((f) => f.show_in_overview !== false && !f.background_only).map((f) => {
        let v = at(f.path || f.key); if (v == null || v === '' || (Array.isArray(v) && !v.length)) return null;
        if (v && typeof v === 'object' && !Array.isArray(v)) v = v.name || v.label || state.result?.labels?.[`user:${v.subject_id}`] || v.subject_id || v.value || JSON.stringify(v);
        if (Array.isArray(v)) v = v.map((x) => typeof x === 'object' ? (x.name || x.label || JSON.stringify(x)) : x).join(', ');
        if (['currency', 'money'].includes(f.type)) v = money(Math.round(Number(v) * 100));
        const option = arr(f.options).find((o) => String(typeof o === 'object' ? o.value : o) === String(v));
        if (option && typeof option === 'object') v = option.label || v;
        if (f.type === 'date' || f.type === 'datetime') v = f.type === 'date' ? new Date(`${v}T12:00:00`).toLocaleDateString(undefined, { dateStyle:'medium' }) : fullDate(v);
        return [f.label || f.path, String(v)];
      }).filter(Boolean).slice(0, 14);
    }
    function renderDrawer(){
      const drawer = host.querySelector('.crm-drawer'); const record = state.drawer; if (!record || drawer.hidden) return;
      const { row, project, contact } = record;
      const name = contact?.name || row.contact_name || row.name || project?.title || row.title || '';
      const phones = phonesOf(contact, row), emails = emailsOf(contact, row);
      const life = obj(project?.lifecycle);
      const instances = arr(project?.work_projection?.instances).filter((i) => !['canceled'].includes(i.status));
      const stateOpt = (key, value) => arr(fieldByKey(key)?.options).find((o) => o.value === value);
      const leadState = stateOpt('state', row.state);
      const fieldsList = overviewFields(project);
      const canOpenContact = !!(contact?.id && window.Portal?.modules?.contacts?.open);
      // GP-522: one row of icon buttons, each named by its tooltip, so nothing is squeezed or spills out of the tray.
      // A phone has no hover, so there the label shows under the icon.
      const action = (id, icon, label, extra = '') => `<button type="button" class="crm-dact" data-drawer-action="${id}" aria-label="${esc(label)}" data-fm-tooltip="${esc(label)}"${extra}><i class="fas ${icon}" aria-hidden="true"></i><span class="crm-dact-label" aria-hidden="true">${esc(label)}</span></button>`;
      const tabs = drawerTabs(record);
      if (!tabs.some(([id]) => id === state.drawerTab)) state.drawerTab = 'details';
      const kept = Object.values(obj(state.drawerPanes?.key === drawerPaneKey(record) ? state.drawerPanes.panes : {})).map((pane) => pane.node);
      kept.forEach((node) => node.remove());
      drawer.innerHTML = `
        <div class="crm-drawer-head"><span class="crm-avatar">${esc(initials(name))}</span><div class="crm-drawer-who">${canOpenContact ? `<h3><button type="button" class="crm-drawer-name" data-drawer-action="open_contact" data-fm-tooltip="${esc(L('open_contact', 'Open contact'))}">${esc(name || L('unnamed', 'Unnamed'))}</button></h3>` : `<h3>${esc(name || L('unnamed', 'Unnamed'))}</h3>`}<div class="crm-sub">${esc([phones[0], emails[0]].filter(Boolean).join(' · ') || project?.address || '')}</div>${leadState || instances[0]?.stage_title ? `<div class="crm-drawer-pills">${leadState ? `<span class="crm-pill" style="color:${esc(leadState.color || '#344054')};background:${esc(leadState.color || '#344054')}14"><span class="dot"></span>${esc(leadState.label)}</span>` : ''}${instances[0]?.stage_title ? `<span class="crm-pill">${esc(instances[0].stage_title)}</span>` : ''}</div>` : ''}</div><button type="button" class="crm-btn icon ghost" data-close-drawer aria-label="${esc(L('close', 'Close'))}" data-fm-tooltip="${esc(L('close', 'Close'))}"><i class="fas fa-xmark"></i></button></div>
        <div class="crm-drawer-actions" role="toolbar" aria-label="${esc(L('actions', 'Actions'))}">
          ${phones.length ? action('call', 'fa-phone', L('call', 'Call')) : ''}
          ${project ? action('text', 'fa-comment', L('text', 'Text')) : ''}
          ${emails.length ? `<a class="crm-dact" href="mailto:${esc(emails[0])}" aria-label="${esc(L('email', 'Email'))}" data-fm-tooltip="${esc(L('email', 'Email'))}"><i class="fas fa-envelope" aria-hidden="true"></i><span class="crm-dact-label" aria-hidden="true">${esc(L('email', 'Email'))}</span></a>` : ''}
          ${project && feature('appointment_slots') && window.FirstMateBooking?.open ? action('book', 'fa-calendar-plus', L('set_appointment', 'Set appointment')) : ''}
          ${project ? action('result', 'fa-check-to-slot', term('crm.disposition', 'Result')) : ''}
          <span class="crm-dact-gap"></span>
          ${canOpenContact ? action('open_contact', 'fa-address-card', L('open_contact', 'Open contact')) : ''}
          ${project ? action('open', 'fa-arrow-up-right-from-square', L('open_project', 'Open project')) : ''}
          ${project ? action('more', 'fa-ellipsis', L('more', 'More'), ' aria-haspopup="menu"') : ''}
        </div>
        ${tabs.length > 1 ? `<div class="crm-drawer-tabs" role="tablist" aria-label="${esc(L('record', 'Record'))}">${tabs.map(([id, icon, label]) => `<button type="button" role="tab" data-drawer-tab="${id}" aria-selected="${state.drawerTab === id}" tabindex="${state.drawerTab === id ? 0 : -1}"><i class="fas ${icon}" aria-hidden="true"></i><span>${esc(label)}</span></button>`).join('')}</div>` : ''}
        <div class="crm-drawer-body" role="tabpanel" ${state.drawerTab === 'details' ? '' : 'hidden'}>
          ${row.rescission_until && Date.parse(row.rescission_until) > Date.now() ? `<div class="crm-callout"><i class="fas fa-hourglass-half"></i><div style="flex:1">${esc(L('in_window', 'Sold. The customer can cancel until {when}.', { when: fullDate(row.rescission_until) }))}</div>${feature('rescission') ? `<button type="button" class="crm-btn small" data-drawer-action="cancel_sale">${esc(L('customer_cancelled', 'Customer cancelled'))}</button>` : ''}</div>` : ''}
          <div data-result-slot></div>
          ${contact ? `<div class="crm-section"><h4>${esc(term('contacts.contact', 'Contact'))}</h4><dl class="crm-kv">
            ${phones.map((p) => `<div class="crm-f"><dt>${esc(L('phone', 'Phone'))}</dt><dd><a href="tel:${esc(p)}" data-fm-customer-call="${esc(p)}" data-contact-id="${esc(contact.id || row.contact_id || '')}" data-project-id="${esc(project?.id || '')}" data-customer-name="${esc(contact.name || row.contact_name || '')}">${esc(p)}</a></dd></div>`).join('')}
            ${emails.map((e) => `<div class="crm-f wide"><dt>${esc(L('email', 'Email'))}</dt><dd><a href="mailto:${esc(e)}">${esc(e)}</a></dd></div>`).join('')}
            ${contact.address ? `<div class="crm-f wide"><dt>${esc(L('address', 'Address'))}</dt><dd>${esc(contact.address)}</dd></div>` : ''}
            ${arr(contact.tags).length ? `<div class="crm-f wide"><dt>${esc(L('tags', 'Tags'))}</dt><dd>${arr(contact.tags).map((t) => `<span class="crm-tag">${esc(t)}</span>`).join('')}</dd></div>` : ''}
          </dl></div>` : ''}
          ${project ? `<div class="crm-section"><h4>${esc(term('crm.opportunity', 'Opportunity'))}</h4>
            ${instances.length ? instances.map((i) => `<div class="crm-opp"><div class="crm-opp-head"><span>${esc(i.title || i.template_id)}</span>${i.stage_title ? `<span class="crm-pill">${esc(i.stage_title)}</span>` : ''}</div><div class="crm-dim" style="margin-top:4px">${esc([i.sales ? (i.outcome === 'won' ? L('won', 'Won') : i.outcome === 'lost' ? L('lost', 'Lost') : L('open', 'Open')) : L('production', 'Work'), i.started_at ? L('started_when', 'started {when}', { when: when(i.started_at) }) : ''].filter(Boolean).join(' · '))}</div></div>`).join('') : `<div class="crm-opp"><div class="crm-opp-head"><span>${esc(term('crm.new_lead', 'New lead'))}</span></div><div class="crm-dim" style="margin-top:4px">${esc(L('no_scope_yet', 'No scope yet. Start the scope it needs, or close it if it is not a lead.'))}</div><div style="margin-top:8px"><button type="button" class="crm-btn small" data-drawer-action="start_scope"><i class="fas fa-play"></i>${esc(L('start_scope', 'Start a scope'))}</button></div></div>`}
            <dl class="crm-kv">
              ${row.source_id || project.lead_source ? `<div class="crm-f"><dt>${esc(term('crm.source', 'Source'))}</dt><dd>${esc(text(project.lead_source?.source_path) || text(project.lead_source?.provider || project.lead_source?.kind || project.source).replace(/_/g, ' ') || '—')}</dd></div>` : ''}
              ${row.value_cents ? `<div class="crm-f"><dt>${esc(L('value', 'Value'))}</dt><dd>${esc(money(row.value_cents))}</dd></div>` : ''}
              ${row.next_appointment_at ? `<div class="crm-f"><dt>${esc(term('crm.next_appointment', 'Next appointment'))}</dt><dd>${esc(fullDate(row.next_appointment_at))}</dd></div>` : ''}
              ${row.next_follow_up_at ? `<div class="crm-f"><dt>${esc(L('next_todo', 'Next to-do'))}</dt><dd>${esc(when(row.next_follow_up_at))}</dd></div>` : ''}
              ${life.sold_at ? `<div class="crm-f"><dt>${esc(L('won', 'Won'))}</dt><dd>${esc(fullDate(life.sold_at))}</dd></div>` : ''}
              ${row.feedback_rating != null && row.feedback_rating !== '' ? `<div class="crm-f"><dt>${esc(term('feedback.rating', 'Rating'))}</dt><dd><span class="crm-stars" aria-label="${esc(L('rating_of', '{n} out of 5', { n: row.feedback_rating }))}">${'★'.repeat(Math.max(0, Math.min(5, Math.round(Number(row.feedback_rating) || 0))))}${'☆'.repeat(5 - Math.max(0, Math.min(5, Math.round(Number(row.feedback_rating) || 0))))}</span></dd></div>` : ''}
              ${project.address && project.address !== contact?.address ? `<div class="crm-f wide"><dt>${esc(L('address', 'Address'))}</dt><dd>${esc(project.address)}</dd></div>` : ''}
              ${project.created_at ? `<div class="crm-f"><dt>${esc(L('created', 'Created'))}</dt><dd>${esc(fullDate(project.created_at))}</dd></div>` : ''}
            </dl></div>` : ''}
          ${project ? '<div class="crm-section" data-automation-slot></div>' : ''}
          ${fieldsList.length ? `<div class="crm-section"><h4>${esc(L('details', 'Details'))}</h4><dl class="crm-kv">${fieldsList.map(([k, v]) => `<div class="crm-f${String(v).length > 26 ? ' wide' : ''}"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl></div>` : ''}
          ${record.contactProjects?.length ? `<div class="crm-section"><h4>${esc(term('projects.projects', 'Projects'))}</h4>${record.contactProjects.map((p) => `<div class="crm-opp"><div class="crm-opp-head"><span>${esc(p.title || p.address || p.id)}</span><span class="crm-pill">${esc(arr(fieldByKey('state')?.options).find((o) => o.value === (p.lifecycle?.new_lead ? 'new_lead' : p.lifecycle?.sold_at ? 'customer' : 'lead'))?.label || '')}</span></div></div>`).join('')}</div>` : ''}
        </div>`;
      drawer.append(...kept);
      showDrawerTab(state.drawerTab);
      mountAutomationActivity(record);
    }
    async function drawerAction(action, anchor){
      const record = state.drawer; if (!record) return;
      const { row, project, contact } = record;
      const phones = phonesOf(contact, row);
      if (action === 'call') {
        // FM-546: the FirstMate phone (calling-runtime.js), or the device's dialer when it is off.
        const phone = window.Portal?.CustomerPhone;
        if (!phone?.call) { window.location.href = `tel:${String(phones[0] || '').replace(/[^+0-9*#,;]/g, '')}`; return; }
        return phone.call({ project_id: project?.id || '', contact_id: contact?.id || row.contact_id || '', customer_name: contact?.name || row.contact_name || '', customer_number: phones[0] || '' });
      }
      if (action === 'text') return openProjectWindow(project, 'comms');
      if (action === 'open') return openProjectWindow(project);
      if (action === 'open_contact') return window.Portal?.modules?.contacts?.open?.(contact);
      if (action === 'book') return window.FirstMateBooking.open({ orgId, projectId: project.id, lockProject: true, onBooked: () => { toast(L('booked', 'Booked')); query(); openDrawer(row.id); } });
      if (action === 'result') { if (state.drawerTab !== 'details') showDrawerTab('details'); const slot = host.querySelector('.crm-drawer [data-result-slot]'); if (slot) mountResultForm(slot, row, project, contact, { onDone: () => { query(); openDrawer(row.id); } }); return; }
      if (action === 'start_scope') return bulkStartScope(anchor, [row], () => { query(); openDrawer(row.id); });
      if (action === 'cancel_sale') {
        const reason = await promptDialog(L('cancel_reason', 'What did the customer say?'), '', { title: L('customer_cancelled', 'Customer cancelled') });
        if (reason === null || reason === undefined) return;
        try { await api().cancelSale(orgId, project.id, text(reason)); toast(L('sale_cancelled', 'The sale is cancelled and its work stopped.')); query(); openDrawer(row.id); }
        catch (error) { toast(error?.message || L('failed', 'That did not work.'), false); }
        return;
      }
      if (action === 'more') {
        const el = openPop(anchor, `<button type="button" class="crm-pop-item" data-dm="scope"><i class="fas fa-diagram-project"></i>${esc(L('start_scope', 'Start a scope'))}</button><button type="button" class="crm-pop-item" data-dm="lost" style="color:#b42318"><i class="fas fa-circle-xmark"></i>${esc(L('mark_lost', 'Mark lost'))}</button>`, { width: 220, alignRight: true, role:'menu' });
        el.addEventListener('click', async (e) => {
          const b = e.target.closest('[data-dm]'); if (!b) return; closePop();
          if (b.dataset.dm === 'scope') return bulkStartScope(anchor, [row], () => { query(); openDrawer(row.id); });
          const reason = await promptDialog(L('lost_reason_one', 'Why was it lost?'), '', { title: L('mark_lost', 'Mark lost') });
          if (reason === null || reason === undefined) return;
          try { await window.PlatformAPI.work.markProjectLost(orgId, project.id, { reason: text(reason) || 'lost' }); toast(L('marked_lost', 'Marked lost')); query(); openDrawer(row.id); } catch (error) { toast(error?.message || L('failed', 'That did not work.'), false); }
        });
      }
    }
    async function bulkStartScope(anchor, rows, done){
      const templates = arr((await window.PlatformAPI.scopes.list(orgId, 'default')).templates).filter((t) => t.enabled !== false && t.status !== 'archived');
      const rank = (t) => arr(t.definition?.category_ids).includes('sales') ? 0 : arr(t.definition?.category_ids).includes('intake') ? 1 : 2;
      templates.sort((a, b) => rank(a) - rank(b) || text(a.name).localeCompare(text(b.name)));
      const el = openPop(anchor, `<h5>${esc(L('start_scope', 'Start a scope'))}</h5><div class="crm-options">${templates.map((t) => `<button type="button" class="crm-pop-item" data-st="${esc(t.id)}">${esc(t.name || t.id)}</button>`).join('')}</div>`, { width: 280, alignRight: true });
      el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-st]'); if (!b) return; closePop();
        const results = await Promise.allSettled(rows.map((r) => window.PlatformAPI.scopes.startOnProject(orgId, r.project_id, b.dataset.st)));
        const failed = results.filter((r) => r.status === 'rejected');
        toast(failed.length ? failed[0].reason?.message || L('failed', 'That did not work.') : L('scope_started', 'Scope started'), !failed.length);
        done?.();
      });
    }
    function openProjectWindow(project, tab){
      if (!project) return;
      const open = window.Portal?.modules?.request?.openProject;
      if (open) open({ ...project }, tab ? { tab } : {});
      else window.dispatchEvent(new CustomEvent('fm:projects:open', { detail:{ project, ...(tab ? { tab } : {}) } }));
    }

    /** Recording a result: the list runner's form (libraries/list-actions/list-runner.js), with this organization's outcomes. */
    function mountResultForm(slot, row, project, contact, options = {}){
      window.FirstMateListRunner.resultForm(slot, { orgId, row, project, contact, outcomes: arr(state.meta?.outcomes), toast, ...options });
    }

    // ---- Worklists and lists ---------------------------------------------------------
    // Going through rows one at a time is the list runner (docs/architecture/list-actions.md, "Lists"); the CRM draws
    // it over its own tab, for a view's rows, checked rows or one of the person's saved lists.
    function openRunner(options = {}){
      const runner = window.FirstMateListRunner; if (!runner?.open) return null;
      closeDrawer(false);
      const el = host.querySelector('.crm-worklist');
      const done = options.onClose;
      const opened = runner.open({
        orgId, outcomes: arr(state.meta?.outcomes), features: obj(state.meta?.features), toast, timeline: timelineHtml,
        // A view's rows name their project or contact by the collection; a saved list's entries name them outright.
        ...(options.listKey ? {} : { loadRecord }),
        closeLabel: L('back_to_view', 'Back to the view'), ...options, el,
        onClose: (summary) => { if (state.worklist?.runner === opened) state.worklist = null; if (summary?.worked) query(); loadLists(); done?.(summary); }
      });
      state.worklist = { rows: arr(options.rows), runner: opened };
      return opened;
    }
    async function openWorklist(rows){
      if (!rows) {
        try { rows = await everyRow(); } catch { rows = arr(state.result?.rows).filter((r) => !r._end); }
      }
      if (!rows.length) return;
      // Rows as the runner and a saved list need them: each names its project or contact.
      const collection = state.draft?.collection;
      rows = rows.map((r) => ({ ...r, project_id: text(r.project_id || (collection === 'opportunities' ? r.id : '')), contact_id: text(r.contact_id || (collection === 'contacts' ? r.id : '')) }));
      openRunner({ rows, title: state.draft?.name || '', kind: 'mixed' });
    }
    function closeWorklist(){ state.worklist?.runner?.close(); }
    function worklistKey(event){ state.worklist?.runner?.key(event); }
    /** The person's saved lists, reopened from the views menu. */
    async function loadLists(){
      if (!window.FirstMateLists?.mine || !(feature('worklists') || feature('call_lists'))) return;
      state.lists = await window.FirstMateLists.mine(orgId);
      renderRail();
    }
    function listsRailHtml(){
      const lists = arr(state.lists); if (!lists.length) return '';
      const icons = window.FirstMateLists?.KIND_ICON || {};
      return `<div class="crm-rail-section"><span>${esc(L('lists', 'Lists'))}</span></div>${lists.map((l) => `<button type="button" class="crm-rail-item" data-open-list="${esc(l.key)}" title="${esc(l.title)}"><i class="fas ${esc(icons[l.list_kind] || 'fa-list-check')}" aria-hidden="true"></i><span class="crm-rail-name">${esc(l.title)}</span><span class="crm-rail-count">${Number(l.counts?.pending || 0)}</span></button>`).join('')}`;
    }

    // ---- Panels: funnel, duplicates, sources, settings ------------------------------------
    function renderPanel(){
      destroyOverview(); destroyMap();
      fieldScope = null;
      host.querySelector('.crm-savebar').hidden = true; host.querySelector('.crm-bulkbar').hidden = true;
      const content = host.querySelector('.crm-content');
      content.classList.remove('crm-fill', 'crm-bare');
      content.innerHTML = '<div class="crm-loading"></div>';
      if (state.panel === 'reports') return renderReports(content);
      if (state.panel === 'duplicates') return renderDuplicates(content);
      if (state.panel === 'sources') return renderSources(content);
    }

    function periodRange(id){
      const now = new Date(), y = now.getFullYear(), m = now.getMonth();
      const start = { this_month: new Date(y, m, 1), last_month: new Date(y, m - 1, 1), last_30: new Date(Date.now() - 29 * DAY), last_90: new Date(Date.now() - 89 * DAY), this_quarter: new Date(y, Math.floor(m / 3) * 3, 1), this_year: new Date(y, 0, 1) }[id] || new Date(y, m, 1);
      const end = id === 'last_month' ? new Date(y, m, 0) : now;
      return { from: isoDay(start), to: isoDay(end) };
    }
    async function renderReports(content){
      const input = state.reportInput ||= { period:'this_month', group:'source', ...periodRange('this_month') };
      const groups = [['source', term('crm.source', 'Source')], ['source_kind', L('source_type', 'Source type')], ['scope', L('scope', 'Scope')], ['setter', L('setter', 'Setter')], ['rep', L('rep', 'Rep')], ['branch', term('branches.branch', 'Branch')], ['month', L('month', 'Month')], ['none', L('everyone', 'Everyone')]];
      content.innerHTML = `<div class="crm-page"><div class="crm-toolbar">
          <select class="crm-btn" data-rp-period aria-label="${esc(L('period', 'Period'))}">${[['this_month', L('this_month', 'This month')], ['last_month', L('last_month', 'Last month')], ['last_30', L('last_30', 'Last 30 days')], ['last_90', L('last_90', 'Last 90 days')], ['this_quarter', L('this_quarter', 'This quarter')], ['this_year', L('this_year', 'This year')], ['custom', L('custom', 'Custom…')]].map(([v, l]) => `<option value="${v}" ${input.period === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
          ${input.period === 'custom' ? `<input type="date" class="crm-btn" data-rp-from value="${esc(input.from)}" aria-label="${esc(L('from', 'From'))}"><input type="date" class="crm-btn" data-rp-to value="${esc(input.to)}" aria-label="${esc(L('to', 'To'))}">` : `<span class="crm-dim">${esc(input.from)} – ${esc(input.to)}</span>`}
          <span style="flex:1"></span><span class="crm-dim">${esc(L('grouped_by', 'Grouped by'))}</span><select class="crm-btn" data-rp-group aria-label="${esc(L('grouped_by', 'Grouped by'))}">${groups.map(([v, l]) => `<option value="${v}" ${input.group === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        </div><div data-rp-body><div class="crm-loading"></div></div></div>`;
      content.querySelector('[data-rp-period]').addEventListener('change', (e) => { input.period = e.target.value; if (input.period !== 'custom') Object.assign(input, periodRange(input.period)); renderReports(content); });
      content.querySelector('[data-rp-group]').addEventListener('change', (e) => { input.group = e.target.value; renderReports(content); });
      content.querySelector('[data-rp-from]')?.addEventListener('change', (e) => { input.from = e.target.value; renderReports(content); });
      content.querySelector('[data-rp-to]')?.addEventListener('change', (e) => { input.to = e.target.value; renderReports(content); });
      let report;
      try { report = await api().funnelReport(orgId, { from: input.from, to: input.to, group: input.group }); }
      catch (error) { content.querySelector('[data-rp-body]').innerHTML = `<div class="crm-empty"><h3>${esc(L('report_failed', 'The funnel could not be loaded'))}</h3><p>${esc(error?.message || '')}</p></div>`; return; }
      state.report = report;
      const milestones = arr(report.milestones), totals = report.totals;
      const body = content.querySelector('[data-rp-body]');
      if (!totals || !totals.milestones?.[0]?.count) { body.innerHTML = `<div class="crm-empty"><h3>${esc(L('no_leads_period', 'No leads in this period'))}</h3><p>${esc(L('no_leads_period_hint', 'Pick a longer period, or check back as leads arrive.'))}</p></div>`; return; }
      const max = totals.milestones[0].count || 1;
      const showCost = report.spend_cents != null;
      const pct = (v) => v == null ? '' : `${Math.round(v * 100)}%`;
      const cell = (g, m, i) => {
        const detail = [i && m.count ? pct(m.rate_from_previous) : '', showCost && m.cost_cents ? L('cost_each', '{cost} each', { cost: money(m.cost_cents) }) : ''].filter(Boolean).join(' · ');
        return `<td><button type="button" class="crm-cell" data-rp-cell="${esc(g.key)}:${esc(m.id)}" ${m.count ? '' : 'disabled'} title="${esc(L('open_leads', 'Open these leads'))}"><b>${m.count.toLocaleString()}</b>${detail ? `<small>${esc(detail)}</small>` : ''}</button></td>`;
      };
      body.innerHTML = `
        <div class="crm-bars">${totals.milestones.map((m, i) => `<div class="crm-bar"><span>${esc(term(milestones[i]?.term, milestones[i]?.label || m.id))}</span><div class="crm-bar-track"><span style="width:${m.count ? Math.max(2, Math.round(m.count / max * 100)) : 0}%;${milestones[i]?.color ? `background:${esc(milestones[i].color)}` : ''}"></span></div><span class="crm-num"><b>${m.count.toLocaleString()}</b> ${esc(i ? pct(m.rate_from_previous) : '')}</span></div>`).join('')}</div>
        <div class="crm-report"><table><thead><tr><th>${esc(groups.find(([v]) => v === input.group)?.[1] || '')}</th>${milestones.map((m) => `<th>${esc(term(m.term, m.label))}</th>`).join('')}${showCost ? `<th>${esc(L('spend', 'Spend'))}</th>` : ''}</tr></thead>
          <tbody>${arr(report.groups).map((g) => `<tr><td>${esc(g.label)}</td>${g.milestones.map((m, i) => cell(g, m, i)).join('')}${showCost ? `<td>${esc(money(g.spend_cents) || '—')}</td>` : ''}</tr>`).join('')}</tbody>
          <tfoot><tr><td>${esc(L('total', 'Total'))}</td>${totals.milestones.map((m, i) => cell(totals, m, i)).join('')}${showCost ? `<td>${esc(money(report.spend_cents) || '—')}</td>` : ''}</tr></tfoot></table></div>
        <p class="crm-dim" style="margin-top:10px">${esc(L('cohort_note', 'Leads that arrived in the period, and how far each got. Percentages are from the step before.'))}</p>`;
      body.querySelectorAll('[data-rp-cell]').forEach((b) => b.addEventListener('click', () => {
        const [gKey, mId] = b.dataset.rpCell.split(':');
        const group = gKey === 'total' ? report.totals : arr(report.groups).find((g) => g.key === gKey);
        const ms = group?.milestones.find((m) => m.id === mId); if (!ms) return;
        const label = `${group.label} · ${term(milestones.find((m) => m.id === mId)?.term, milestones.find((m) => m.id === mId)?.label || mId)}`;
        state.panel = 'view'; state.saved = null;
        state.draft = { ...blankDraft('opportunities'), name: label, definition: { filter:{ match:'all', rules:[{ field:'id', operator:'in', value: ms.project_ids }] }, sort:[{ key:'created_at', dir:'desc' }], group_by:'', layout:'list', layouts: defaultLayouts('opportunities', 'list'), columns:[] } };
        renderShell(); query(); assistantFollowsView();
      }));
    }

    async function renderDuplicates(content){
      let list = [];
      try { const [contacts, projects] = await Promise.all([window.PlatformAPI.contacts.duplicates(orgId, 'contact'), window.PlatformAPI.contacts.duplicates(orgId, 'project')]); list = [...arr(contacts.duplicates || contacts.suggestions), ...arr(projects.duplicates || projects.suggestions)]; }
      catch (error) { content.innerHTML = `<div class="crm-empty"><h3>${esc(L('dups_failed', 'Duplicates could not be loaded'))}</h3><p>${esc(error?.message || '')}</p></div>`; return; }
      if (!list.length) { content.innerHTML = `<div class="crm-empty"><h3>${esc(L('no_dups', 'No duplicates to review'))}</h3><p>${esc(L('no_dups_hint', 'New contacts and sales are checked as they arrive; suggestions show up here.'))}</p></div>`; return; }
      const describe = async (kind, id) => {
        if (kind === 'contact') { const r = await window.PlatformAPI.contacts.get(orgId, id).catch(() => null); const c = obj(r?.contact); return { title: c.name || c.email || c.phone || id, sub: [c.phone, c.email].filter(Boolean).join(' · ') }; }
        const r = await window.PlatformAPI.projects.get(orgId, id).catch(() => null); const p = obj(r?.document?.data); return { title: p.title || p.address || id, sub: [p.customer_name, p.address].filter(Boolean).join(' · ') };
      };
      const rows = await Promise.all(list.slice(0, 50).map(async (d) => ({ ...d, a: await describe(d.kind, d.first_id), b: await describe(d.kind, d.second_id) })));
      content.innerHTML = `<div class="crm-page">${introTip(L('dups_intro', 'Pick which record to keep; the other is merged into it. Merging cannot be undone.'))}${rows.map((d, i) => `<div class="crm-dup"><div><b>${esc(d.a.title)}</b><div class="crm-dim">${esc(d.a.sub)}</div></div><div><b>${esc(d.b.title)}</b><div class="crm-dim">${esc(d.b.sub)}</div></div><div style="display:flex;gap:6px;flex-wrap:wrap"><button type="button" class="crm-btn small" data-dup-keep="${i}:a">${esc(L('keep_left', 'Keep left'))}</button><button type="button" class="crm-btn small" data-dup-keep="${i}:b">${esc(L('keep_right', 'Keep right'))}</button><button type="button" class="crm-btn small ghost" data-dup-dismiss="${i}">${esc(L('not_duplicates', 'Not the same'))}</button></div><div class="crm-dim" style="grid-column:1/-1;font-size:12px">${esc(d.kind === 'project' ? L('same_sale', 'Possibly one sale that came in twice') : L('same_person', 'Possibly the same person'))}${arr(d.reasons).length ? ` · ${esc(arr(d.reasons).join(', ').replace(/_/g, ' '))}` : ''}</div></div>`).join('')}</div>`;
      content.onclick = async (e) => {
        const keep = e.target.closest('[data-dup-keep]'), dismiss = e.target.closest('[data-dup-dismiss]');
        if (!keep && !dismiss) return;
        const [i, side] = (keep?.dataset.dupKeep || dismiss.dataset.dupDismiss).split(':'); const d = rows[Number(i)];
        try {
          if (dismiss) await window.PlatformAPI.contacts.dismissDuplicate(orgId, d.kind, d.first_id, d.second_id);
          else {
            const survivor = side === 'a' ? d.first_id : d.second_id, merged = side === 'a' ? d.second_id : d.first_id;
            if (!(await confirmDialog(L('merge_confirm', 'Merge these? This cannot be undone.'), { okLabel: L('merge', 'Merge') }))) return;
            if (d.kind === 'contact') await window.PlatformAPI.contacts.merge(orgId, survivor, merged, {}); else await window.PlatformAPI.contacts.mergeProjects(orgId, survivor, merged);
          }
          toast(dismiss ? L('dismissed', 'Dismissed') : L('merged', 'Merged')); renderDuplicates(content);
        } catch (error) { toast(error?.message || L('failed', 'That did not work.'), false); }
      };
    }

    const SOURCE_FIELDS = [['lead_source.kind', L('lead_type', 'How it arrived')], ['lead_source.provider', L('provider', 'Provider')], ['lead_source.utm_source', L('utm_source', 'UTM source')], ['lead_source.utm_medium', L('utm_medium', 'UTM medium')], ['lead_source.utm_campaign', L('utm_campaign', 'UTM campaign')], ['lead_source.gclid', L('gclid', 'Google ad click')], ['lead_source.fbclid', L('fbclid', 'Facebook ad click')], ['lead_source.page_url', L('page_url', 'Page address')], ['lead_source.form_id', L('form', 'Form')], ['lead_source.tracking_number', L('tracking_number', 'Tracking number')], ['lead_source.connection_id', L('connection', 'Connection')]];
    const SOURCE_OPERATORS = { equals: L('is', 'is'), in: L('is_any_of', 'is any of'), contains: L('contains', 'contains'), not_equals: L('is_not', 'is not'), starts_with: L('starts_with', 'starts with'), is_present: L('is_set', 'is set'), is_missing: L('is_empty', 'is empty') };
    async function renderSources(content){
      let sources = [], channels = [], spend = [];
      try { const r = await api().sources(orgId); sources = arr(r.sources); channels = arr(r.channels); if (feature('source_spend') && state.meta?.can_share_views) spend = arr((await api().spend(orgId)).spend); }
      catch (error) { content.innerHTML = `<div class="crm-empty"><h3>${esc(L('sources_failed', 'Sources could not be loaded'))}</h3><p>${esc(error?.message || '')}</p></div>`; return; }
      const canEdit = state.meta?.can_share_views === true;
      const draft = sources.map(({ path_label: _p, depth: _d, ...s }) => clone(s));
      const byId = new Map(sources.map((s) => [s.id, s]));
      const ruleText = (s) => arr(s.rules?.rules).map((r) => {
        const field = SOURCE_FIELDS.find(([k]) => k === r.field)?.[1] || text(r.field).replace(/^lead_source\./, '').replace(/_/g, ' ');
        const value = ['is_present', 'is_missing'].includes(r.operator) ? '' : (Array.isArray(r.value) ? r.value : [r.value]).map((v) => text(v).replace(/_/g, ' ')).join(', ');
        return [field, SOURCE_OPERATORS[r.operator] || text(r.operator).replace(/_/g, ' '), value].filter(Boolean).join(' ');
      }).join(` ${s.rules?.match === 'any' ? L('or', 'or') : L('and', 'and')} `);
      content.innerHTML = `<div class="crm-page">
        ${introTip(L('sources_intro', 'Where leads come from. A new lead gets the most specific source whose rules match it; a person can correct it on the lead.'))}
        ${canEdit ? `<div class="crm-toolbar"><button type="button" class="crm-btn" data-src-add><i class="fas fa-plus"></i>${esc(L('add_source', 'Add a source'))}</button></div>` : ''}
        <ul class="crm-tree">${sources.map((s) => `<li style="padding-left:${10 + (s.depth || 0) * 22}px"><i class="fas ${s.depth ? 'fa-turn-up fa-rotate-90' : 'fa-circle-dot'} crm-dim"></i><div style="flex:1;min-width:0"><b>${esc(s.label)}</b> <span class="crm-tag">${esc(s.channel.replace(/_/g, ' '))}</span>${s.active ? '' : ` <span class="crm-tag">${esc(L('inactive', 'Off'))}</span>`}<div class="crm-dim" style="font-size:12px">${esc(ruleText(s) || L('no_rules', 'Matched by hand only'))}</div></div>${canEdit ? `<button type="button" class="crm-btn small" data-src-child="${esc(s.id)}">${esc(L('add_sub', 'Add under'))}</button><button type="button" class="crm-btn small" data-src-edit="${esc(s.id)}">${esc(L('edit', 'Edit'))}</button>` : ''}</li>`).join('') || `<li class="crm-dim">${esc(L('no_sources', 'No sources yet.'))}</li>`}</ul>
        ${feature('source_spend') && canEdit ? `<h3 style="margin:24px 0 8px;font-size:14px">${esc(L('spend', 'Spend'))}</h3><div class="crm-toolbar"><button type="button" class="crm-btn" data-spend-add ${sources.length ? '' : 'disabled'}><i class="fas fa-plus"></i>${esc(L('add_spend', 'Add spend'))}</button></div><div class="crm-report"><table><thead><tr><th>${esc(term('crm.source', 'Source'))}</th><th>${esc(L('period', 'Period'))}</th><th>${esc(L('amount', 'Amount'))}</th><th></th></tr></thead><tbody>${spend.map((x) => `<tr><td>${esc(byId.get(x.source_id)?.path_label || x.source_id)}</td><td>${esc(x.period_start)} – ${esc(x.period_end)}</td><td>${esc(money(x.amount_cents))}</td><td><button type="button" class="crm-btn small ghost" data-spend-del="${esc(x.id)}" aria-label="${esc(L('delete', 'Delete'))}"><i class="fas fa-trash"></i></button></td></tr>`).join('') || `<tr><td colspan="4" class="crm-dim" style="text-align:left">${esc(L('no_spend', 'No spend entered yet.'))}</td></tr>`}</tbody></table></div>` : ''}
      </div>`;
      const editSource = (anchor, source) => {
        const s = source || { id: '', label: '', parent_id: '', channel: 'other', rules: { match:'all', rules:[] }, active: true, position: draft.length };
        const isNew = !source;
        const rules = clone(arr(s.rules?.rules));
        const el = openPop(anchor, '', { width: 460 });
        const render = () => {
          el.innerHTML = `<h5>${esc(isNew ? L('add_source', 'Add a source') : L('edit_source', 'Edit source'))}</h5>
            <label class="crm-field" style="margin:6px 4px"><span>${esc(L('name', 'Name'))}</span><input type="text" data-sl value="${esc(s.label)}" autofocus></label>
            <label class="crm-field" style="margin:6px 4px"><span>${esc(L('channel', 'Channel'))}</span><select data-sc>${channels.map((c) => `<option value="${c}" ${s.channel === c ? 'selected' : ''}>${esc(c.replace(/_/g, ' '))}</option>`).join('')}</select></label>
            <label class="crm-field" style="margin:6px 4px"><span>${esc(L('under', 'Under'))}</span><select data-sp><option value="">${esc(L('top_level', 'Top level'))}</option>${draft.filter((x) => x.id !== s.id).map((x) => `<option value="${esc(x.id)}" ${s.parent_id === x.id ? 'selected' : ''}>${esc(byId.get(x.id)?.path_label || x.label)}</option>`).join('')}</select></label>
            <h5>${esc(L('matches_when', 'A lead gets this source when'))}</h5>
            ${rules.map((r, i) => `<div class="crm-frow" style="grid-template-columns:minmax(0,1fr) 110px minmax(0,1fr) 28px"><select data-rf="${i}">${SOURCE_FIELDS.map(([k, l]) => `<option value="${k}" ${r.field === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select><select data-ro="${i}">${[['equals', L('is', 'is')], ['contains', L('contains', 'contains')], ['in', L('is_any_of', 'is any of')]].map(([v, l]) => `<option value="${v}" ${r.operator === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select><input type="text" data-rv="${i}" value="${esc(Array.isArray(r.value) ? r.value.join(', ') : r.value)}"><button type="button" class="crm-btn icon ghost" data-rx="${i}" aria-label="${esc(L('remove', 'Remove'))}"><i class="fas fa-xmark"></i></button></div>`).join('')}
            <div class="crm-pop-row"><button type="button" class="crm-btn small ghost" data-radd><i class="fas fa-plus"></i>${esc(L('add_condition', 'Add condition'))}</button></div>
            <label class="crm-option"><input type="checkbox" data-sa ${s.active ? 'checked' : ''}>${esc(L('active', 'On'))}</label>
            <div class="crm-pop-foot">${isNew ? '' : `<button type="button" class="crm-btn small ghost" data-sdel style="color:#b42318;margin-right:auto">${esc(L('delete', 'Delete'))}</button>`}<button type="button" class="crm-btn small ghost" data-scancel>${esc(L('cancel', 'Cancel'))}</button><button type="button" class="crm-btn small primary" data-ssave>${esc(L('save', 'Save'))}</button></div>`;
        };
        render();
        el.addEventListener('change', (e) => { const t = e.target; if (t.dataset.rf) rules[Number(t.dataset.rf)].field = t.value; if (t.dataset.ro) rules[Number(t.dataset.ro)].operator = t.value; });
        el.addEventListener('input', (e) => { const t = e.target; if (t.dataset.rv) { const r = rules[Number(t.dataset.rv)]; r.value = r.operator === 'in' ? t.value.split(',').map(text).filter(Boolean) : t.value; } });
        el.addEventListener('click', async (e) => {
          const b = e.target.closest('button'); if (!b) return;
          if (b.dataset.radd !== undefined) { rules.push({ field:'lead_source.kind', operator:'equals', value:'' }); s.label = el.querySelector('[data-sl]').value; render(); }
          else if (b.dataset.rx !== undefined) { rules.splice(Number(b.dataset.rx), 1); render(); }
          else if (b.dataset.scancel !== undefined) closePop();
          else if (b.dataset.sdel !== undefined || b.dataset.ssave !== undefined) {
            const label = text(el.querySelector('[data-sl]').value);
            let next = draft.filter((x) => x.id !== s.id);
            if (b.dataset.ssave !== undefined) {
              if (!label) return toast(L('name_required', 'Give it a name.'), false);
              const id = s.id || label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 50) || `source_${Date.now().toString(36)}`;
              const unique = s.id ? id : (draft.some((x) => x.id === id) ? `${id}_${Date.now().toString(36).slice(-4)}` : id);
              next = [...next, { ...s, id: unique, label, channel: el.querySelector('[data-sc]').value, parent_id: el.querySelector('[data-sp]').value, active: el.querySelector('[data-sa]').checked, rules: { match:'all', rules: rules.map((r) => ({ ...r, value: r.operator === 'in' && !Array.isArray(r.value) ? text(r.value).split(',').map(text).filter(Boolean) : r.value })).filter((r) => text(Array.isArray(r.value) ? r.value.join('') : r.value)) } }];
            } else next = next.map((x) => x.parent_id === s.id ? { ...x, parent_id: s.parent_id } : x);
            try { await api().saveSources(orgId, next); closePop(); toast(L('saved', 'Saved')); renderSources(content); } catch (error) { toast(error?.message || L('save_failed', 'Not saved.'), false); }
          }
        });
      };
      content.onclick = async (e) => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.srcAdd !== undefined) editSource(b, null);
        if (b.dataset.srcEdit) editSource(b, draft.find((x) => x.id === b.dataset.srcEdit));
        if (b.dataset.srcChild) { editSource(b, null); const sel = state.pop?.el.querySelector('[data-sp]'); if (sel) sel.value = b.dataset.srcChild; }
        if (b.dataset.spendDel) { if (!(await confirmDialog(L('delete_spend', 'Delete this spend entry?'), { danger:true }))) return; await api().deleteSpend(orgId, b.dataset.spendDel).catch((err) => toast(err.message, false)); renderSources(content); }
        if (b.dataset.spendAdd !== undefined) {
          const month = periodRange('this_month');
          const el = openPop(b, `<h5>${esc(L('add_spend', 'Add spend'))}</h5><label class="crm-field" style="margin:6px 4px"><span>${esc(term('crm.source', 'Source'))}</span><select data-xs>${sources.map((s) => `<option value="${esc(s.id)}">${esc(s.path_label)}</option>`).join('')}</select></label><div class="crm-pop-row"><input type="date" data-xf value="${month.from}" aria-label="${esc(L('from', 'From'))}"><input type="date" data-xt value="${isoDay(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0))}" aria-label="${esc(L('to', 'To'))}"></div><label class="crm-field" style="margin:6px 4px"><span>${esc(L('amount', 'Amount'))}</span><input type="number" min="0" step="1" data-xa placeholder="0"></label><div class="crm-pop-foot"><button type="button" class="crm-btn small primary" data-xsave>${esc(L('save', 'Save'))}</button></div>`, { width: 320 });
          el.querySelector('[data-xsave]').addEventListener('click', async () => {
            try { await api().saveSpend(orgId, 'new', { source_id: el.querySelector('[data-xs]').value, period_start: el.querySelector('[data-xf]').value, period_end: el.querySelector('[data-xt]').value, amount_cents: Math.round(Number(el.querySelector('[data-xa]').value || 0) * 100) }); closePop(); renderSources(content); }
            catch (error) { toast(error?.message || L('save_failed', 'Not saved.'), false); }
          });
        }
      };
    }

    /** Setting the CRM up for an industry and a team size: adds what the organization does not have yet. */
    async function renderSetup(section){
      if (!section) return;
      let packs = [];
      try { packs = arr((await api().presets(orgId)).packs); } catch { section.remove(); return; }
      const pick = { industry: packs[0]?.id || 'general', employees: 5, capabilities: true };
      const render = async () => {
        let tier = null; try { tier = (await api().presets(orgId, pick.employees)).tier; } catch { /* shown without it */ }
        section.innerHTML = `<h3 class="crm-h crm-tip-host">${esc(L('setup', 'Set up for your business'))}${infoTip(L('setup_intro', 'Adds the views, sources, funnel, cancellation rules and sales scopes that fit your kind of business. Nothing you already set is replaced.'))}</h3>
          <div class="crm-packs" role="radiogroup" aria-label="${esc(L('kind_of_business', 'Kind of business'))}">${packs.map((p) => `<label class="crm-pack ${pick.industry === p.id ? 'on' : ''}"><input type="radio" name="crm-pack" value="${esc(p.id)}" ${pick.industry === p.id ? 'checked' : ''}><b>${esc(p.label)}</b><span class="crm-dim">${esc(p.description)}</span></label>`).join('')}</div>
          <div class="crm-toolbar" style="margin-top:12px"><label class="crm-field" style="margin:0;max-width:200px"><span>${esc(L('team_size', 'People on the team'))}</span><input type="number" min="1" max="100000" data-su-size value="${esc(pick.employees)}"></label>
          <span class="crm-tip-host" style="display:flex;align-items:center;align-self:flex-end"><label class="crm-option"><input type="checkbox" data-su-caps ${pick.capabilities ? 'checked' : ''}>${esc(L('setup_features', 'Turn features on or off to fit this size'))}</label>${tier && pick.capabilities ? infoTip(L('setup_tier', 'For this size: {on}.', { on: Object.entries(tier.capabilities).filter(([, v]) => v).map(([k]) => ({ 'crm.views': L('f_views', 'views'), 'crm.sources': L('f_sources', 'sources'), 'crm.worklists': L('f_worklists', 'worklists'), 'crm.funnel': L('f_funnel', 'the funnel'), 'crm.call_lists': L('f_call_lists', 'call lists'), 'crm.source_spend': L('f_spend', 'spend and cost per lead') }[k] || k)).join(', ') })) : ''}</span></div>
          <div class="crm-toolbar" style="margin-top:12px"><span style="flex:1"></span><button type="button" class="crm-btn primary" data-su-apply>${esc(L('setup_apply', 'Set it up'))}</button></div>`;
      };
      await render();
      section.addEventListener('change', (e) => {
        if (e.target.name === 'crm-pack') { pick.industry = e.target.value; render(); }
        if (e.target.matches('[data-su-size]')) { pick.employees = Math.max(1, Number(e.target.value) || 1); render(); }
        if (e.target.matches('[data-su-caps]')) { pick.capabilities = e.target.checked; render(); }
      });
      section.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-su-apply]'); if (!b) return;
        b.disabled = true;
        try {
          const { applied } = await api().applyPreset(orgId, pick);
          const parts = [applied.views ? L('n_views', '{n} views', { n: applied.views }) : '', applied.sources ? L('n_sources', '{n} sources', { n: applied.sources }) : '', applied.funnel ? L('a_funnel', 'a funnel') : '', applied.rescission ? L('a_rescission', 'cancellation rules') : '', ...arr(applied.scopes).map((id) => L('a_scope', 'the {id} scope', { id: id.replace(/_/g, ' ') }))].filter(Boolean);
          toast(parts.length ? L('setup_added', 'Added {what}.', { what: parts.join(', ') }) : L('setup_nothing', 'You already had everything in this preset.'));
          await boot();
        } catch (error) { b.disabled = false; toast(error?.message || L('failed', 'That did not work.'), false); }
      });
    }

    /**
     * CRM settings (GP-617): the shared settings window (AppChrome.settingsModal) over the view, as every app's gear
     * opens its settings; closing it leaves the CRM as it was. Tabs: General (funnel, routing, rules, cancellation
     * windows), Automations and Forms. Its content sits in a `.crm` layer of its own, which takes the CRM's events,
     * popovers and tips the way the CRM itself does.
     */
    let settingsWindow = null;
    const layer = () => settingsWindow?.layer?.isConnected ? settingsWindow.layer : host;
    const inCrm = (node) => host.contains(node) || !!settingsWindow?.layer?.contains(node);
    function openSettings(tab){
      if (tab) state.settingsTab = tab;
      if (aloneView() || state.meta?.can_share_views !== true) return;
      const chrome = window.AppChrome;
      if (typeof chrome?.settingsModal !== 'function') { toast(L('settings_missing', 'CRM settings could not be opened.'), false); return; }
      closeDrawer(false); setRailOpen(false); closePop();
      // Forms is the window's first tab and where it opens; a link to the old Flows tab lands there too.
      const asked = state.settingsTab === 'flows' ? 'forms' : state.settingsTab;
      const selected = ['forms', 'automations', 'general'].includes(asked) ? asked : 'forms';
      const modal = chrome.settingsModal({
        id: 'crm-settings', title: L('crm_settings', 'CRM settings'), selected,
        tabs: [{ id: 'forms', icon: 'fa-clipboard-list', title: L('settings_forms', 'Forms') }, { id: 'general', icon: 'fa-sliders', title: L('settings_general', 'General') }, { id: 'automations', icon: 'fa-bolt', title: L('settings_automations', 'Automations') }],
        render: (body, id) => {
          closePop();
          state.settingsTab = id;
          // A form's editor covers all of the window under its tabs.
          body.toggleAttribute('data-fms-space', id === 'forms');
          body.classList.remove('fm-settings-fullscreen');
          const root = document.createElement('div');
          root.className = 'crm crm-settings-window';
          root.addEventListener('click', onTip, true);
          root.addEventListener('click', onClick);
          root.addEventListener('change', onChange);
          root.addEventListener('input', onInput);
          const content = document.createElement('div');
          root.append(content); body.append(root);
          if (settingsWindow) settingsWindow.layer = root;
          content.classList.toggle('crm-fill', id === 'automations' || id === 'forms');
          if (id === 'automations') renderAutomations(content);
          else if (id === 'forms') return renderFormsSettings(content);
          else renderGeneralSettings(content);
        },
        // Escape closes an open tip or popover first; the window closes on the next one.
        canClose: (reason) => { if (reason !== 'escape' || !(closeTips() || state.pop)) return true; closePop(); return false; },
        onClose: () => { closePop(); settingsWindow = null; }
      });
      settingsWindow = { modal, layer: modal.body.querySelector('.crm-settings-window') };
    }
    /** A link to CRM settings (crmPanel=settings, the page it used to be) opens the window over the view; the link is spent. */
    function openSettingsFromRoute(){
      if (!settingsWindow) openSettings();
      setTimeout(() => navigation?.replace?.({ tab:'crm', crmPanel:null, crmSettings:null }, { source:'crm-settings', ownedKeys:['crmPanel', 'crmSettings'] }), 0);
    }

    /**
     * The automation screens live in their own files (automation-activity.js, automations.js), loaded when first
     * needed. FirstMateCrmAutomations.open({ template_id, stage_id }) is how a stage's menu gets to its automations.
     */
    let automationLibraryPending = null;
    function automationLibrary(){
      if (window.FirstMateCrmAutomationActivity && window.FirstMateCrmAutomations?.mount && window.FirstMateAutomations?.mount) return Promise.resolve();
      if (!automationLibraryPending) {
        const from = (file) => SCRIPT_SRC ? SCRIPT_SRC.replace(/app\.js(\?.*)?$/, `${file}$1`) : `../libraries/apps/crm/${file}`;
        const load = (file) => new Promise((resolve, reject) => { const tag = document.createElement('script'); tag.src = from(file); tag.onload = resolve; tag.onerror = () => reject(new Error(L('automations_missing', 'Automations could not be loaded.'))); document.head.appendChild(tag); });
        // CRM settings › Automations is the Automations app (apps/automations, docs/architecture/automations-app.md) on the CRM's own groups.
        automationLibraryPending = Promise.all([window.FirstMateCrmAutomationActivity ? null : load('automation-activity.js'), window.FirstMateCrmAutomations?.mount ? null : load('automations.js'), window.FirstMateAutomations?.mount ? null : load('../automations/app.js')]).catch((error) => { automationLibraryPending = null; throw error; });
      }
      return automationLibraryPending;
    }
    let automationTarget = null;
    window.FirstMateCrmAutomations = Object.assign(window.FirstMateCrmAutomations || {}, {
      // A stage may be named as the CRM rows name it ("<template id>:<stage id>") or by its own id.
      open(target = {}){ const template = text(target.template_id), stage = text(target.stage_id); automationTarget = { template_id: template, stage_id: template && stage.startsWith(`${template}:`) ? stage.slice(template.length + 1) : stage }; openSettings('automations'); }
    });
    async function renderAutomations(body){
      try { await automationLibrary(); } catch (error) { body.innerHTML = `<div class="crm-empty"><h3>${esc(error?.message || '')}</h3></div>`; return; }
      const target = automationTarget; automationTarget = null;
      body.classList.add('crm-automations-app');
      window.FirstMateAutomations.mount(body, {
        orgId, branchId: 'default', toast,
        // The CRM's part of the organization's automations: new leads, its pipelines, contacts.
        scope: { groups: ['new_leads', 'pipeline', 'contacts'] },
        focus: target ? { template_id: target.template_id, stage_id: target.stage_id } : {},
        conditionEditor: (anchor, options) => { fieldScope = options.fields; openFilterEditor(anchor, -1, { filter: options.filter, title: options.title, onApply: options.onApply }); },
        openEditor: (entry) => { if (entry?.edit?.where !== 'lead_routing' && entry?.edit?.where !== 'contact_automations') return false; state.settingsTab = 'general'; settingsWindow?.modal?.select('general'); return true; }
      });
    }
    /**
     * CRM settings › Forms: the organization's website forms, as Templates › Forms has them (settings/forms.js,
     * FirstMateFormsSettings), mounted here with what the CRM knows. Its editor fills this tab's space
     * (`data-fms-space`, on the window's body), not the page under the window.
     */
    async function renderFormsSettings(content){
      content.classList.add('crm-forms-settings');
      if (!window.FirstMateFormsSettings?.mount) {
        try { await window.FirstMateEmbeddableApps?.need?.('FirstMateFormsSettings'); } catch (_) {}
      }
      if (!content.isConnected) return null;
      if (!window.FirstMateFormsSettings?.mount) { content.innerHTML = `<div class="crm-empty"><h3>${esc(L('forms_not_loaded', 'Forms could not be loaded.'))}</h3></div>`; return null; }
      const css = getComputedStyle(document.documentElement);
      const primary = text(css.getPropertyValue('--primary-readable')) || text(css.getPropertyValue('--primary'));
      const panel = document.createElement('div');
      panel.className = 'crm-forms-panel';
      content.replaceChildren(panel);
      return window.FirstMateFormsSettings.mount(panel, {
        orgId, branchId: text(window.Portal?.branchModules?.currentBranchId?.() || window.__APP?.userBranchId) || 'default',
        branding: { primary: /^#[0-9a-f]{6}$/i.test(primary) ? primary : '' },
        showToast: (title, body, ok = true) => toast([title, body].filter(Boolean).join(' '), ok !== false),
        confirm: (message, options) => window.PlatformUI?.confirm ? window.PlatformUI.confirm(message, options) : Promise.resolve(window.confirm(message)),
        openProject: window.FirstMateProjectWindows?.open ? (projectId) => window.FirstMateProjectWindows.open(projectId) : null
      });
    }
    function mountAutomationActivity(record){
      const slot = host.querySelector('.crm-drawer [data-automation-slot]'); if (!slot || !record.project) return;
      automationLibrary().then(() => { if (slot.isConnected) window.FirstMateCrmAutomationActivity.mount(slot, { orgId, projectId: record.project.id, canManage: state.meta?.can_share_views === true, templateId: text(record.row?.scope_template_id), stageId: text(record.row?.stage_id) }); }, () => {});
    }

    async function renderGeneralSettings(content){
      let funnel = null, rescission = null;
      try { [funnel, rescission] = await Promise.all([feature('funnel') ? api().funnel(orgId).then((r) => r.funnel) : null, feature('rescission') ? api().rescission(orgId).then((r) => r.rescission) : null]); }
      catch (error) { content.innerHTML = `<div class="crm-empty"><h3>${esc(L('settings_failed', 'Settings could not be loaded'))}</h3><p>${esc(error?.message || '')}</p></div>`; return; }
      const EVENTS = [['lead.received', L('ev_lead', 'A lead arrives')], ['project.event_scheduled', L('ev_scheduled', 'An appointment is booked')], ['appointment.confirmed', L('ev_confirmed', 'An appointment is confirmed')], ['project.event.completed', L('ev_completed', 'An appointment is completed')], ['document.sent', L('ev_doc_sent', 'A document is sent')], ['document.signed', L('ev_doc_signed', 'A document is signed')], ['payment.received', L('ev_paid', 'A payment is received')], ['opportunity.won', L('ev_won', 'The sale is won')], ['opportunity.lost', L('ev_lost', 'The sale is lost')], ['work.node.completed', L('ev_step_done', 'A scope step is completed')], ['work.node.skipped', L('ev_step_skipped', 'A scope step is skipped')], ['crm.disposition.recorded', L('ev_result', 'A result is recorded')]];
      content.innerHTML = `<div class="crm-page">
        ${state.meta?.can_share_views ? `<section class="crm-panel" style="margin-bottom:16px" data-setup><div class="crm-loading"></div></section>` : ''}
        ${state.meta?.can_share_views ? `<section class="crm-panel" style="margin-bottom:16px" data-routing><div class="crm-loading"></div></section>` : ''}
        ${state.meta?.can_share_views ? `<section class="crm-panel" style="margin-bottom:16px" data-contact-rules><div class="crm-loading"></div></section>` : ''}
        ${funnel ? `<section class="crm-panel" style="margin-bottom:16px"><h3 class="crm-h crm-tip-host">${esc(term('crm.funnel', 'Funnel'))}${infoTip(L('funnel_intro', 'Each step is reached when the first matching event happens on a lead. Reports count leads by the steps they reached.'))}</h3>
          <div data-funnel></div>
          <div class="crm-toolbar" style="margin-top:12px"><button type="button" class="crm-btn" data-fn-add><i class="fas fa-plus"></i>${esc(L('add_step', 'Add a step'))}</button><span style="flex:1"></span><button type="button" class="crm-btn primary" data-fn-save>${esc(L('save', 'Save'))}</button></div></section>` : ''}
        ${rescission ? `<section class="crm-panel"><h3 class="crm-h crm-tip-host">${esc(L('rescission', 'Cancellation windows'))}${infoTip(L('rescission_intro', 'How long a customer may cancel a sale. A scope with a cancellation step uses the first rule that matches; without one, the sale has no window.'))}</h3>
          <label class="crm-option"><input type="checkbox" data-rs-enabled ${rescission.enabled ? 'checked' : ''}>${esc(L('rescission_on', 'Use cancellation windows'))}</label>
          <div data-rescission></div>
          <div class="crm-toolbar" style="margin-top:12px"><button type="button" class="crm-btn" data-rs-add><i class="fas fa-plus"></i>${esc(L('add_rule', 'Add a rule'))}</button><span style="flex:1"></span><button type="button" class="crm-btn primary" data-rs-save>${esc(L('save', 'Save'))}</button></div></section>` : ''}
        ${!funnel && !rescission && !state.meta?.can_share_views ? `<div class="crm-empty"><h3>${esc(L('no_settings', 'Nothing to set here'))}</h3><p>${esc(L('no_settings_hint', 'Turn on the funnel or cancellation windows in the CRM app settings.'))}</p></div>` : ''}
      </div>`;
      const steps = clone(arr(funnel?.milestones));
      const rules = clone(arr(rescission?.rules));
      const renderFunnel = () => {
        const host2 = content.querySelector('[data-funnel]'); if (!host2) return;
        host2.innerHTML = steps.map((m, i) => { const note = `${Object.keys(obj(m.when?.[0]?.conditions)).length || (m.when?.length > 1) ? L('with_conditions', 'with conditions') : ''}${m.unless?.length ? `${Object.keys(obj(m.when?.[0]?.conditions)).length || (m.when?.length > 1) ? ' · ' : ''}${L('unless', 'unless {steps}', { steps: m.unless.map((u) => steps.find((s) => s.id === u)?.label || u).join(', ') })}` : ''}`; return `<div class="crm-frow crm-step"><span class="crm-step-n" aria-hidden="true">${i + 1}</span><input type="text" data-fl="${i}" value="${esc(m.label)}" aria-label="${esc(L('step_name', 'Step name'))}"><select data-fe="${i}" aria-label="${esc(L('reached_when', 'Reached when'))}">${EVENTS.map(([v, l]) => `<option value="${v}" ${m.when?.[0]?.event === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}${m.when?.[0] && !EVENTS.some(([v]) => v === m.when[0].event) ? `<option value="${esc(m.when[0].event)}" selected>${esc(m.when[0].event)}</option>` : ''}</select>${note ? `<span class="crm-step-note"><i class="fas fa-filter" aria-hidden="true"></i>${esc(note)}</span>` : ''}<button type="button" class="crm-btn icon ghost" data-fx="${i}" aria-label="${esc(L('remove', 'Remove'))}"><i class="fas fa-xmark"></i></button></div>`; }).join('');
      };
      const renderRescission = () => {
        const host2 = content.querySelector('[data-rescission]'); if (!host2) return;
        host2.innerHTML = rules.map((r, i) => `<div class="crm-fgroup"><div class="crm-frow crm-rrow"><input type="text" data-rl="${i}" value="${esc(r.label)}" aria-label="${esc(L('rule_name', 'Rule name'))}"><input type="number" min="0" max="60" data-rdays="${i}" value="${esc(r.days)}" aria-label="${esc(L('days', 'Days'))}"><select data-rc="${i}" aria-label="${esc(L('counting', 'Counting'))}"><option value="business" ${r.count === 'business' ? 'selected' : ''}>${esc(L('business_days', 'Business days (not Sundays)'))}</option><option value="weekdays" ${r.count === 'weekdays' ? 'selected' : ''}>${esc(L('weekdays', 'Weekdays'))}</option><option value="calendar" ${r.count === 'calendar' ? 'selected' : ''}>${esc(L('calendar_days', 'Calendar days'))}</option></select><select data-rh="${i}" aria-label="${esc(L('holidays', 'Holidays'))}"><option value="us_federal" ${r.holidays !== 'none' ? 'selected' : ''}>${esc(L('no_federal_holidays', 'Skip federal holidays'))}</option><option value="none" ${r.holidays === 'none' ? 'selected' : ''}>${esc(L('count_holidays', 'Count holidays'))}</option></select><button type="button" class="crm-btn icon ghost" data-rx2="${i}" aria-label="${esc(L('remove', 'Remove'))}"><i class="fas fa-xmark"></i></button></div>
          <div class="crm-pop-row crm-rwhen"><span class="crm-dim">${esc(L('applies_when', 'Applies when'))}</span><select data-rcf="${i}" aria-label="${esc(L('applies_when', 'Applies when'))}">${[['', L('always', 'Always')], ['address.state', L('state', 'State')], ['contact.age', L('customer_age', 'Customer age')], ['lead_source.kind', L('lead_type', 'How it arrived')]].map(([v, l]) => `<option value="${v}" ${(r.conditions?.rules?.[0]?.field || '') === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>${r.conditions?.rules?.[0] ? `<select data-rco="${i}" aria-label="${esc(L('condition', 'Condition'))}">${[['in', L('is_any_of', 'is any of')], ['greater_or_equal', L('is_at_least', 'is at least')], ['equals', L('is', 'is')]].map(([v, l]) => `<option value="${v}" ${r.conditions.rules[0].operator === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select><input type="text" data-rcv="${i}" value="${esc(Array.isArray(r.conditions.rules[0].value) ? r.conditions.rules[0].value.join(', ') : r.conditions.rules[0].value)}" placeholder="${esc(L('rule_value_hint', 'CA, NY  or  65'))}">` : ''}</div></div>`).join('') || `<p class="crm-dim">${esc(L('no_rules_yet', 'No rules yet. The federal cooling-off rule is three business days.'))}</p>`;
      };
      renderFunnel(); renderRescission(); renderSetup(content.querySelector('[data-setup]')); renderRouting(content.querySelector('[data-routing]')); renderContactRules(content.querySelector('[data-contact-rules]'));
      content.oninput = (e) => {
        const t = e.target;
        if (t.dataset.fl) steps[Number(t.dataset.fl)].label = t.value;
        if (t.dataset.rl) rules[Number(t.dataset.rl)].label = t.value;
        if (t.dataset.rdays) rules[Number(t.dataset.rdays)].days = Number(t.value || 0);
        if (t.dataset.rcv) { const c = rules[Number(t.dataset.rcv)].conditions.rules[0]; c.value = c.operator === 'in' ? t.value.split(',').map(text).filter(Boolean) : (c.field === 'contact.age' ? Number(t.value) : t.value); }
      };
      content.onchange = (e) => {
        const t = e.target;
        if (t.dataset.fe) { steps[Number(t.dataset.fe)].when = [{ event: t.value, conditions: {} }]; renderFunnel(); }
        if (t.dataset.rc) rules[Number(t.dataset.rc)].count = t.value;
        if (t.dataset.rh) rules[Number(t.dataset.rh)].holidays = t.value;
        if (t.dataset.rcf !== undefined) { const r = rules[Number(t.dataset.rcf)]; r.conditions = t.value ? { match:'all', rules:[{ field: t.value, operator: t.value === 'contact.age' ? 'greater_or_equal' : 'in', value: t.value === 'contact.age' ? 65 : [] }] } : {}; renderRescission(); }
        if (t.dataset.rco) { const c = rules[Number(t.dataset.rco)].conditions.rules[0]; c.operator = t.value; }
      };
      content.onclick = async (e) => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.fnAdd !== undefined) { steps.push({ id: `step_${Date.now().toString(36)}`, label: L('new_step', 'New step'), when:[{ event:'opportunity.won', conditions:{} }], unless:[], credit:'', term:'', color:'' }); renderFunnel(); }
        if (b.dataset.fx !== undefined) { const [gone] = steps.splice(Number(b.dataset.fx), 1); steps.forEach((s) => { s.unless = arr(s.unless).filter((u) => u !== gone.id); }); renderFunnel(); }
        if (b.dataset.fnSave !== undefined) { try { await api().saveFunnel(orgId, { milestones: steps }); toast(L('saved', 'Saved')); } catch (error) { toast(error?.message || L('save_failed', 'Not saved.'), false); } }
        if (b.dataset.rsAdd !== undefined) { rules.push({ id: `rule_${Date.now().toString(36)}`, label: L('federal_rule', 'Federal cooling-off rule'), days: 3, count:'business', holidays:'us_federal', conditions:{}, note:'' }); renderRescission(); }
        if (b.dataset.rx2 !== undefined) { rules.splice(Number(b.dataset.rx2), 1); renderRescission(); }
        if (b.dataset.rsSave !== undefined) { try { await api().saveRescission(orgId, { enabled: content.querySelector('[data-rs-enabled]').checked, rules }); toast(L('saved', 'Saved')); } catch (error) { toast(error?.message || L('save_failed', 'Not saved.'), false); } }
      };
    }

    /**
     * Lead routing and scoring (docs/architecture/crm.md, "Lead routing and scoring"). The settings are data:
     * saving them writes organization rules whose action is a sandbox program that selects from the published
     * CRM leads. The method, people, rules and points are the standard program's inputs; Custom code replaces
     * the program itself and keeps the same inputs.
     */
    async function renderRouting(section){
      if (!section) return;
      let loaded, leadFields = [];
      try {
        [loaded, leadFields] = await Promise.all([api().routing(orgId), api().query(orgId, { collection:'opportunities', definition:{ filter:{ match:'all', rules:[] } }, limit:1 }).then((r) => arr(r.fields))]);
      } catch (error) { section.innerHTML = `<p class="crm-dim">${esc(L('routing_failed', 'Lead routing could not be loaded.'))} ${esc(error?.message || '')}</p>`; return; }
      const settings = clone(loaded.routing), presets = obj(loaded.presets);
      const r = settings.routing, sc = settings.scoring, custom = settings.custom ||= { routing_source:'', scoring_source:'' };
      const people = arr(leadFields.find((f) => f.key === 'cf.crm.owner')?.options || leadFields.find((f) => f.type === 'user')?.options);
      const conditionFields = leadFields.filter((f) => !['cf.crm.routed_at', 'cf.crm.route_count'].includes(f.key));
      const nameOf = (id) => people.find((p) => p.value === id)?.label || id;
      const slug = (label, taken) => { let base = text(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'rule'; let id = base, n = 2; while (taken.includes(id)) id = `${base}_${n++}`; return id; };
      const METHODS = [
        ['rotation', L('m_rotation', 'Take turns'), L('m_rotation_hint', 'Each new lead goes to whoever has waited longest for one.')],
        ['weighted', L('m_weighted', 'By share'), L('m_weighted_hint', 'Each person gets their share of new leads over the last 30 days.')],
        ['balanced', L('m_balanced', 'Fewest open leads'), L('m_balanced_hint', 'Each new lead goes to whoever has the fewest open leads.')],
        ['rules', L('m_rules', 'By rules'), L('m_rules_hint', 'The first rule the lead matches picks the people, who then take turns. A lead no rule matches goes to the people below.')]
      ];
      const peoplePicker = (key, chosen) => `<details class="crm-multi"><summary class="crm-btn small" style="width:100%;justify-content:space-between">${esc(arr(chosen).length ? arr(chosen).map(nameOf).join(', ') : L('choose_people', 'Choose people…'))}<i class="fas fa-caret-down"></i></summary><div class="crm-options">${people.map((p) => `<label class="crm-option"><input type="checkbox" data-rt-person="${esc(key)}" value="${esc(p.value)}" ${arr(chosen).includes(p.value) ? 'checked' : ''}>${esc(p.label)}</label>`).join('') || `<p class="crm-dim">${esc(L('no_people', 'Nobody to choose yet.'))}</p>`}</div></details>`;
      const conditionsText = (c) => {
        const rules = arr(obj(c).rules); if (!rules.length) return esc(L('every_lead', 'Every lead'));
        return rules.map((x) => Array.isArray(x.rules) ? esc(L('a_group', '(a group of conditions)')) : ruleSummary(x)).join(` <span class="crm-dim">${esc(obj(c).match === 'any' ? L('or', 'or') : L('and', 'and'))}</span> `);
      };
      const conditionRow = (kind, i, conditions) => `<div class="crm-pop-row"><span class="crm-dim">${esc(L('when', 'When'))}</span><span style="flex:1;min-width:0">${conditionsText(conditions)}</span><button type="button" class="crm-btn small" data-rt-${kind}cond="${i}"><i class="fas fa-filter"></i>${esc(L('conditions', 'Conditions'))}</button></div>`;
      const render = () => {
        fieldScope = conditionFields;
        const codeOpen = section.querySelector('details[data-rt-custom]')?.open || text(custom.routing_source) || text(custom.scoring_source);
        const hint = METHODS.find(([v]) => v === r.method)?.[2] || '';
        section.innerHTML = `<h3 class="crm-h crm-tip-host">${esc(L('routing', 'Lead routing'))}${infoTip(L('routing_intro', 'Who owns each new lead. The owner is the Lead owner field, so views, worklists and pay rules can use it.'))}</h3>
          <label class="crm-option"><input type="checkbox" data-rt-enabled ${r.enabled ? 'checked' : ''}>${esc(L('routing_on', 'Route new leads automatically'))}</label>
          <div ${r.enabled ? '' : 'hidden'} style="display:grid;gap:12px;margin-top:8px">
            <div class="crm-field"><label class="crm-tip-host">${esc(L('routing_method', 'How leads are shared'))}${infoTip(hint)}</label><select data-rt-method>${METHODS.map(([v, l]) => `<option value="${v}" ${r.method === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
            ${r.method === 'rules' ? `<div><div class="crm-dim" style="font-weight:700;font-size:12px">${esc(L('routing_rules', 'Rules, first match wins'))}</div>${arr(r.rules).map((rule, i) => `<div class="crm-fgroup"><div class="crm-frow" style="grid-template-columns:minmax(0,1fr) minmax(0,1.2fr) 28px"><input type="text" data-rt-rlabel="${i}" value="${esc(rule.label)}" placeholder="${esc(L('rule_name', 'Rule name'))}">${peoplePicker(`rule:${i}`, rule.user_ids)}<button type="button" class="crm-btn icon ghost" data-rt-rremove="${i}" aria-label="${esc(L('remove', 'Remove'))}"><i class="fas fa-xmark"></i></button></div>${conditionRow('r', i, rule.conditions)}</div>`).join('')}<button type="button" class="crm-btn small" data-rt-radd><i class="fas fa-plus"></i>${esc(L('add_rule', 'Add a rule'))}</button></div>` : ''}
            <div class="crm-field"><label>${esc(r.method === 'rules' ? L('routing_people_else', 'Everyone else goes to') : L('routing_people', 'People who get leads'))}</label>${peoplePicker('pool', r.user_ids)}</div>
            ${r.method === 'weighted' && arr(r.user_ids).length ? `<div class="crm-field"><label class="crm-tip-host">${esc(L('shares', 'Shares'))}${infoTip(L('shares_hint', 'Someone with 2 gets twice as many leads as someone with 1; 0 gets none.'))}</label>${arr(r.user_ids).map((id) => `<div class="crm-pop-row"><span style="flex:1">${esc(nameOf(id))}</span><input type="number" min="0" max="100" style="width:80px" data-rt-weight="${esc(id)}" value="${esc(r.weights?.[id] ?? 1)}" aria-label="${esc(L('share_of', 'Share for {name}', { name: nameOf(id) }))}"></div>`).join('')}</div>` : ''}
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px">
              <div class="crm-field"><label>${esc(L('max_open', 'Most open leads per person'))}</label><input type="number" min="0" data-rt-max value="${esc(r.max_open_leads || '')}" placeholder="${esc(L('no_limit', 'No limit'))}"></div>
              <div class="crm-field"><label>${esc(L('reassign_after', 'Pass on if untouched after (minutes)'))}</label><input type="number" min="0" max="10080" data-rt-reassign value="${esc(r.reassign_after_minutes || '')}" placeholder="${esc(L('never', 'Never'))}"></div>
              <div class="crm-field"><label>${esc(L('reassign_limit', 'Times a lead may be passed on'))}</label><input type="number" min="0" max="20" data-rt-rlimit value="${esc(r.reassign_limit ?? 2)}"></div>
            </div>
            <div class="crm-field"><label>${esc(L('fallback', 'When nobody can take it'))}</label>${peoplePicker('fallback', r.fallback_user_ids)}</div>
            <label class="crm-option"><input type="checkbox" data-rt-notify ${r.notify !== false ? 'checked' : ''}>${esc(L('routing_notify', 'Tell the owner when a lead is routed to them'))}</label>
          </div>
          <h3 class="crm-h crm-tip-host" style="margin-top:20px">${esc(L('scoring', 'Lead scoring'))}${infoTip(L('scoring_intro', 'Points for each rule a lead matches, added up into the Lead score field. The score is worked out again when a lead arrives, a result is recorded, an appointment is booked or held, and when the sale is won or lost.'))}</h3>
          <label class="crm-option"><input type="checkbox" data-rt-scoring ${sc.enabled ? 'checked' : ''}>${esc(L('scoring_on', 'Score leads'))}</label>
          <div ${sc.enabled ? '' : 'hidden'}>${arr(sc.rules).map((rule, i) => `<div class="crm-fgroup"><div class="crm-frow" style="grid-template-columns:minmax(0,1fr) 90px 28px"><input type="text" data-rt-slabel="${i}" value="${esc(rule.label)}" placeholder="${esc(L('rule_name', 'Rule name'))}"><input type="number" min="-1000" max="1000" data-rt-spoints="${i}" value="${esc(rule.points)}" aria-label="${esc(L('points', 'Points'))}"><button type="button" class="crm-btn icon ghost" data-rt-sremove="${i}" aria-label="${esc(L('remove', 'Remove'))}"><i class="fas fa-xmark"></i></button></div>${conditionRow('s', i, rule.conditions)}</div>`).join('')}<button type="button" class="crm-btn small" data-rt-sadd><i class="fas fa-plus"></i>${esc(L('add_points', 'Add points'))}</button></div>
          <details data-rt-custom style="margin-top:16px" ${codeOpen ? 'open' : ''}><summary class="crm-tip-host" style="cursor:pointer;font-weight:700">${esc(L('custom_code', 'Custom code'))}${infoTip(L('custom_code_intro', 'The programs that do the routing and scoring. They run in the sandbox with the settings above as inputs, can select from any published data (api.data.select) and write through the lead update action. Edit one to change how it works; use the standard program to go back.'))}</summary>
            ${[['routing_source', L('routing_program', 'Routing program')], ['scoring_source', L('scoring_program', 'Scoring program')]].map(([key, label]) => `<div class="crm-field" style="margin-bottom:10px"><label>${esc(label)}${text(custom[key]) ? ` <span class="crm-dim">· ${esc(L('customized', 'customized'))}</span>` : ''}</label><textarea data-rt-code="${key}" spellcheck="false" style="min-height:220px;font-family:ui-monospace,Consolas,monospace;font-size:12px;white-space:pre">${esc(text(custom[key]) ? custom[key] : text(presets[key]))}</textarea><div class="crm-toolbar" style="margin:6px 0 0"><button type="button" class="crm-btn small ghost" data-rt-reset="${key}">${esc(L('use_standard', 'Use the standard program'))}</button></div></div>`).join('')}
          </details>
          <div class="crm-toolbar" style="margin-top:12px"><span style="flex:1"></span><button type="button" class="crm-btn primary" data-rt-save>${esc(L('save', 'Save'))}</button></div>`;
      };
      const peopleOf = (key) => key === 'pool' ? (r.user_ids ||= []) : key === 'fallback' ? (r.fallback_user_ids ||= []) : (r.rules[Number(key.split(':')[1])].user_ids ||= []);
      const editConditions = (anchor, target) => {
        fieldScope = conditionFields;
        const start = arr(obj(target.conditions).rules).length ? clone(target.conditions) : { match:'all', rules:[defaultRule(conditionFields[0])] };
        openFilterEditor(anchor, -1, { filter: start, title: L('lead_matches', 'The lead matches'), onApply: (next) => { target.conditions = arr(next.rules).length ? next : {}; render(); } });
        fieldScope = conditionFields;
      };
      render();
      section.addEventListener('input', (e) => {
        const t = e.target, d = t.dataset;
        if (d.rtRlabel !== undefined) r.rules[Number(d.rtRlabel)].label = t.value;
        if (d.rtSlabel !== undefined) sc.rules[Number(d.rtSlabel)].label = t.value;
        if (d.rtSpoints !== undefined) sc.rules[Number(d.rtSpoints)].points = Math.round(Number(t.value || 0));
        if (d.rtWeight !== undefined) (r.weights ||= {})[d.rtWeight] = Number(t.value || 0);
        if (d.rtMax !== undefined) r.max_open_leads = Math.max(0, Math.round(Number(t.value || 0)));
        if (d.rtReassign !== undefined) r.reassign_after_minutes = Math.max(0, Math.round(Number(t.value || 0)));
        if (d.rtRlimit !== undefined) r.reassign_limit = Math.max(0, Math.round(Number(t.value || 0)));
        if (d.rtCode !== undefined) custom[d.rtCode] = t.value.trim() === text(presets[d.rtCode]) ? '' : t.value;
        e.stopPropagation();
      });
      section.addEventListener('change', (e) => {
        const t = e.target, d = t.dataset;
        if (d.rtEnabled !== undefined) { r.enabled = t.checked; render(); }
        if (d.rtScoring !== undefined) { sc.enabled = t.checked; render(); }
        if (d.rtNotify !== undefined) r.notify = t.checked;
        if (d.rtMethod !== undefined) { r.method = t.value; render(); }
        if (d.rtPerson !== undefined) {
          const list = peopleOf(d.rtPerson), at = list.indexOf(t.value);
          if (t.checked && at < 0) list.push(t.value);
          if (!t.checked && at >= 0) list.splice(at, 1);
          const summary = t.closest('details')?.querySelector('summary');
          if (summary) summary.firstChild.textContent = list.length ? list.map(nameOf).join(', ') : L('choose_people', 'Choose people…');
        }
        e.stopPropagation();
      });
      // Shares are listed per person, so closing the people list redraws them.
      section.addEventListener('toggle', (e) => { if (r.method === 'weighted' && !e.target.open && e.target.querySelector?.('[data-rt-person="pool"]')) render(); }, true);
      section.addEventListener('click', async (e) => {
        const b = e.target.closest('button'); if (!b) return;
        e.stopPropagation();
        const d = b.dataset;
        if (d.rtRadd !== undefined) { r.rules = [...arr(r.rules), { id: slug('rule', arr(r.rules).map((x) => x.id)), label: L('new_rule', 'New rule'), conditions: {}, user_ids: [] }]; render(); }
        if (d.rtRremove !== undefined) { r.rules.splice(Number(d.rtRremove), 1); render(); }
        if (d.rtRcond !== undefined) editConditions(b, r.rules[Number(d.rtRcond)]);
        if (d.rtSadd !== undefined) { sc.rules = [...arr(sc.rules), { id: slug('points', arr(sc.rules).map((x) => x.id)), label: '', conditions: {}, points: 10 }]; render(); }
        if (d.rtSremove !== undefined) { sc.rules.splice(Number(d.rtSremove), 1); render(); }
        if (d.rtScond !== undefined) editConditions(b, sc.rules[Number(d.rtScond)]);
        if (d.rtReset !== undefined) { custom[d.rtReset] = ''; const area = section.querySelector(`[data-rt-code="${d.rtReset}"]`); if (area) area.value = text(presets[d.rtReset]); }
        if (d.rtSave !== undefined) {
          b.disabled = true;
          try { const saved = await api().saveRouting(orgId, settings); const next = clone(saved.routing); Object.assign(r, next.routing); Object.assign(sc, next.scoring); Object.assign(custom, next.custom); toast(L('saved', 'Saved')); render(); }
          catch (error) { toast(error?.message || L('save_failed', 'Not saved.'), false); b.disabled = false; }
        }
      });
    }

    /**
     * Contact automations (docs/architecture/crm.md, "Contact automations"): rules that start from a contact.
     * Each is a trigger (created, updated, tagged, merged, or a date on the contact), conditions over the
     * contact in the shared filter editor, and actions (text, email, a to-do, start a lead). Saving writes
     * organization rules with ids starting contact_rule_; the engine runs them like any other rule.
     */
    async function renderContactRules(section){
      if (!section) return;
      let loaded, people = [];
      try {
        [loaded, people] = await Promise.all([
          api().contactRules(orgId),
          api().query(orgId, { collection:'opportunities', definition:{ filter:{ match:'all', rules:[] } }, limit:1 }).then((r) => arr(arr(r.fields).find((f) => f.type === 'user')?.options)).catch(() => [])
        ]);
      } catch (error) { section.innerHTML = `<p class="crm-dim">${esc(L('contact_rules_failed', 'Contact automations could not be loaded.'))} ${esc(error?.message || '')}</p>`; return; }
      const settings = clone(loaded.contact_rules || { rules: [] });
      const rules = settings.rules ||= [];
      const fieldsList = arr(loaded.fields), dateFields = arr(loaded.date_fields), roles = arr(loaded.roles), tags = arr(loaded.tags);
      const TRIGGERS = [['created', L('ct_created', 'A contact is created')], ['tagged', L('ct_tagged', 'A tag is added')], ['updated', L('ct_updated', 'A contact is changed')], ['merged', L('ct_merged', 'Two contacts are merged')], ['date', L('ct_date', 'A date on the contact')]];
      const ACTIONS = [['text', L('ca_text', 'Text the contact')], ['email', L('ca_email', 'Email the contact')], ['todo', L('ca_todo', 'Create a to-do')], ['lead', L('ca_lead', 'Start a lead')], ['field', L('ca_field', 'Set a contact field')]];
      // Choice fields on the contact: setting one moves the contact on a board grouped by it (docs/architecture/crm-overview.md).
      const choiceFields = fieldsList.filter((f) => f.key.startsWith('contact.cf.') && f.type === 'select').map((f) => ({ key: f.key.slice('contact.'.length), label: f.label, options: arr(f.options) }));
      const CHANGED = [['', L('any_field', 'Any field')], ['emails', L('email', 'Email')], ['phones', L('phone', 'Phone')], ['addresses', L('address', 'Address')], ['tags', L('tags', 'Tags')], ['name', L('name', 'Name')], ['company', L('company', 'Company')], ['birthday', L('birthday', 'Birthday')], ...fieldsList.filter((f) => f.key.startsWith('contact.cf.')).map((f) => [f.key.slice('contact.'.length), f.label])];
      const slug = (label, taken) => { let base = text(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'rule'; if (!/^[a-z0-9]/.test(base)) base = `r_${base}`; let id = base, n = 2; while (taken.includes(id)) id = `${base}_${n++}`; return id; };
      const blankAction = (kind) => kind === 'text' ? { kind, text: L('ca_text_default', 'Hi {{contact.first_name}}, ') } : kind === 'email' ? { kind, subject: '', text: '' } : kind === 'todo' ? { kind, title: L('ca_todo_default', 'Call {{contact.name}}'), message: '', role_ids: [], user_ids: [], due_minutes: 0 } : kind === 'field' ? { kind, field: choiceFields[0]?.key || '', value: choiceFields[0]?.options[0]?.value || '' } : { kind, summary: '', source_kind: '', role: '' };
      const picker = (key, options, chosen, empty) => `<details class="crm-multi"><summary class="crm-btn small" style="width:100%;justify-content:space-between">${esc(arr(chosen).length ? arr(chosen).map((id) => options.find((o) => o.value === id)?.label || id).join(', ') : empty)}<i class="fas fa-caret-down"></i></summary><div class="crm-options">${options.map((o) => `<label class="crm-option"><input type="checkbox" data-cr-pick="${esc(key)}" value="${esc(o.value)}" ${arr(chosen).includes(o.value) ? 'checked' : ''}>${esc(o.label)}</label>`).join('') || `<p class="crm-dim">${esc(L('none_yet', 'None yet.'))}</p>`}</div></details>`;
      const conditionsText = (c) => { const list = arr(obj(c).rules); if (!list.length) return esc(L('every_contact', 'Every contact')); fieldScope = fieldsList; return list.map((x) => Array.isArray(x.rules) ? esc(L('a_group', '(a group of conditions)')) : ruleSummary(x)).join(` <span class="crm-dim">${esc(obj(c).match === 'any' ? L('or', 'or') : L('and', 'and'))}</span> `); };
      const triggerHtml = (rule, i) => {
        const t = rule.trigger;
        const extra = t.kind === 'tagged' ? `<input type="text" list="cr-tags" data-cr-tag="${i}" value="${esc(t.tag)}" placeholder="${esc(L('any_tag', 'Any tag'))}" aria-label="${esc(L('tag', 'Tag'))}">`
          : t.kind === 'updated' ? `<select data-cr-field="${i}" aria-label="${esc(L('field', 'Field'))}">${CHANGED.map(([v, l]) => `<option value="${esc(v)}" ${t.field === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`
          : t.kind === 'date' ? `<select data-cr-datefield="${i}" aria-label="${esc(L('date', 'Date'))}">${dateFields.map((f) => `<option value="${esc(f.key)}" ${t.date_field === f.key ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}</select>` : '';
        const when = t.kind === 'date' ? `<div class="crm-pop-row" style="flex-wrap:wrap"><input type="number" min="0" max="365" style="width:72px" data-cr-days="${i}" value="${esc(Math.abs(t.offset_days || 0))}" aria-label="${esc(L('days', 'Days'))}"><select data-cr-dir="${i}" aria-label="${esc(L('before_after', 'Before or after'))}"><option value="before" ${t.offset_days < 0 ? 'selected' : ''}>${esc(L('days_before', 'days before'))}</option><option value="after" ${t.offset_days >= 0 ? 'selected' : ''}>${esc(L('days_after', 'days after (0: on the day)'))}</option></select><span class="crm-dim">${esc(L('at', 'at'))}</span><input type="time" data-cr-time="${i}" value="${esc(t.time || '09:00')}" aria-label="${esc(L('time', 'Time'))}"><label class="crm-option"><input type="checkbox" data-cr-yearly="${i}" ${t.yearly !== false ? 'checked' : ''}>${esc(L('every_year', 'Every year'))}</label></div>` : '';
        return `<div class="crm-frow" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)"><select data-cr-trigger="${i}" aria-label="${esc(L('when', 'When'))}">${TRIGGERS.map(([v, l]) => `<option value="${v}" ${t.kind === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>${extra || '<span></span>'}</div>${when}`;
      };
      const actionHtml = (a, i, j) => {
        const head = `<div class="crm-pop-row"><b style="flex:1">${esc(ACTIONS.find(([v]) => v === a.kind)?.[1] || a.kind)}</b><button type="button" class="crm-btn icon ghost" data-cr-aremove="${i}.${j}" aria-label="${esc(L('remove', 'Remove'))}"><i class="fas fa-xmark"></i></button></div>`;
        const area = (key, value, ph) => `<textarea data-cr-a="${i}.${j}.${key}" rows="2" placeholder="${esc(ph)}" style="width:100%;border:1px solid var(--crm-line-strong);border-radius:8px;padding:6px 9px;font:inherit">${esc(value)}</textarea>`;
        const input = (key, value, ph) => `<input type="text" data-cr-a="${i}.${j}.${key}" value="${esc(value)}" placeholder="${esc(ph)}" style="width:100%">`;
        if (a.kind === 'text') return head + area('text', a.text, L('message', 'Message'));
        if (a.kind === 'email') return head + input('subject', a.subject, L('subject', 'Subject')) + area('text', a.text, L('message', 'Message'));
        if (a.kind === 'todo') return head + input('title', a.title, L('todo_title', 'What needs doing')) + `<div class="crm-frow" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr) 110px">${picker(`roles:${i}.${j}`, roles.map((r) => ({ value: r.id, label: r.label })), a.role_ids, L('roles', 'Roles…'))}${picker(`users:${i}.${j}`, people, a.user_ids, L('people', 'People…'))}<input type="number" min="0" data-cr-a="${i}.${j}.due_minutes" value="${esc(a.due_minutes || '')}" placeholder="${esc(L('due_minutes', 'Due in min'))}" aria-label="${esc(L('due_minutes', 'Due in minutes'))}"></div>`;
        if (a.kind === 'field') {
          if (!choiceFields.length) return head + `<p class="crm-dim">${esc(L('no_choice_fields', 'Add a choice field for contacts in Settings › Fields first.'))}</p>`;
          const chosen = choiceFields.find((f) => f.key === a.field) || choiceFields[0];
          return head + `<div class="crm-frow" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)"><select data-cr-a="${i}.${j}.field" aria-label="${esc(L('field', 'Field'))}">${choiceFields.map((f) => `<option value="${esc(f.key)}" ${f.key === chosen.key ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}</select><select data-cr-a="${i}.${j}.value" aria-label="${esc(L('value', 'Value'))}"><option value="" ${!a.value ? 'selected' : ''}>${esc(L('clear_field', 'Clear it'))}</option>${chosen.options.map((o) => `<option value="${esc(o.value)}" ${o.value === a.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></div>`;
        }
        return head + input('summary', a.summary, L('lead_for', 'What the lead is for, such as Yearly service'));
      };
      const render = () => {
        fieldScope = fieldsList;
        section.innerHTML = `<h3 class="crm-h crm-tip-host">${esc(L('contact_rules', 'Contact automations'))}${infoTip(L('contact_rules_intro', 'Do something when a contact is created, changed, tagged or merged, or on a date on the contact such as a birthday. Messages can use {{contact.first_name}}, {{contact.name}} and other contact fields.'))}</h3>
          <datalist id="cr-tags">${tags.map((t) => `<option value="${esc(t.value)}">`).join('')}</datalist>
          ${rules.map((rule, i) => `<div class="crm-fgroup" data-cr-rule="${i}">
            <div class="crm-pop-row"><input type="text" data-cr-title="${i}" value="${esc(rule.title)}" placeholder="${esc(L('rule_name', 'Rule name'))}" style="flex:1"><label class="crm-option"><input type="checkbox" data-cr-enabled="${i}" ${rule.enabled !== false ? 'checked' : ''}>${esc(L('on', 'On'))}</label><button type="button" class="crm-btn icon ghost" data-cr-remove="${i}" aria-label="${esc(L('remove', 'Remove'))}"><i class="fas fa-trash"></i></button></div>
            ${triggerHtml(rule, i)}
            <div class="crm-pop-row"><span class="crm-dim">${esc(L('only_if', 'Only if'))}</span><span style="flex:1;min-width:0">${conditionsText(rule.conditions)}</span><button type="button" class="crm-btn small" data-cr-cond="${i}"><i class="fas fa-filter"></i>${esc(L('conditions', 'Conditions'))}</button></div>
            ${arr(rule.actions).map((a, j) => `<div style="border-top:1px solid var(--crm-line);padding:6px 4px;display:grid;gap:6px">${actionHtml(a, i, j)}</div>`).join('')}
            <div class="crm-pop-row"><select data-cr-add-action="${i}" aria-label="${esc(L('add_action', 'Add an action'))}"><option value="">${esc(L('add_action', 'Add an action…'))}</option>${ACTIONS.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select></div>
          </div>`).join('') || `<p class="crm-dim">${esc(L('no_contact_rules', 'No contact automations yet.'))}</p>`}
          <div class="crm-toolbar" style="margin-top:12px"><button type="button" class="crm-btn" data-cr-add><i class="fas fa-plus"></i>${esc(L('add_contact_rule', 'Add a contact automation'))}</button><span style="flex:1"></span><button type="button" class="crm-btn primary" data-cr-save>${esc(L('save', 'Save'))}</button></div>`;
      };
      const at = (path) => { const [i, j, key] = String(path).split('.'); return { rule: rules[Number(i)], action: rules[Number(i)]?.actions?.[Number(j)], key }; };
      render();
      section.addEventListener('input', (e) => {
        const t = e.target, d = t.dataset;
        if (d.crTitle !== undefined) rules[Number(d.crTitle)].title = t.value;
        if (d.crTag !== undefined) rules[Number(d.crTag)].trigger.tag = t.value.trim();
        if (d.crDays !== undefined) { const tr = rules[Number(d.crDays)].trigger; const n = Math.max(0, Math.round(Number(t.value || 0))); tr.offset_days = tr.offset_days < 0 ? -n : n; }
        if (d.crTime !== undefined) rules[Number(d.crTime)].trigger.time = t.value || '09:00';
        if (d.crA !== undefined) { const { action, key } = at(d.crA); action[key] = key === 'due_minutes' ? Math.max(0, Math.round(Number(t.value || 0))) : t.value; }
        e.stopPropagation();
      });
      section.addEventListener('change', (e) => {
        const t = e.target, d = t.dataset;
        if (d.crEnabled !== undefined) rules[Number(d.crEnabled)].enabled = t.checked;
        if (d.crYearly !== undefined) rules[Number(d.crYearly)].trigger.yearly = t.checked;
        if (d.crField !== undefined) rules[Number(d.crField)].trigger.field = t.value;
        if (d.crDatefield !== undefined) rules[Number(d.crDatefield)].trigger.date_field = t.value;
        if (d.crDir !== undefined) { const tr = rules[Number(d.crDir)].trigger; tr.offset_days = (t.value === 'before' ? -1 : 1) * Math.abs(tr.offset_days || 0); }
        if (d.crTrigger !== undefined) { const tr = rules[Number(d.crTrigger)].trigger; tr.kind = t.value; if (t.value === 'date' && !tr.date_field) tr.date_field = dateFields[0]?.key || 'birthday'; render(); }
        if (d.crAddAction !== undefined && t.value) { rules[Number(d.crAddAction)].actions.push(blankAction(t.value)); render(); }
        if (d.crA !== undefined) {
          const { action, key } = at(d.crA);
          action[key] = t.value;
          // A different field offers its own values: start from its first.
          if (action.kind === 'field' && key === 'field') { action.value = choiceFields.find((f) => f.key === t.value)?.options[0]?.value || ''; render(); }
        }
        if (d.crPick !== undefined) {
          const [kind, path] = d.crPick.split(':'); const { action } = at(`${path}.x`);
          const list = action[kind === 'roles' ? 'role_ids' : 'user_ids'] ||= [];
          const k = list.indexOf(t.value); if (t.checked && k < 0) list.push(t.value); if (!t.checked && k >= 0) list.splice(k, 1);
        }
        e.stopPropagation();
      });
      section.addEventListener('click', async (e) => {
        const b = e.target.closest('button'); if (!b) return;
        const d = b.dataset;
        if (d.crAdd !== undefined) { e.stopPropagation(); rules.push({ id: slug('contact_rule', rules.map((r) => r.id)), title: L('new_contact_rule', 'New contact automation'), enabled: true, trigger: { kind: 'tagged', tag: '', field: '', date_field: '', offset_days: 0, yearly: true, time: '09:00' }, conditions: {}, actions: [blankAction('todo')] }); render(); }
        if (d.crRemove !== undefined) { e.stopPropagation(); rules.splice(Number(d.crRemove), 1); render(); }
        if (d.crAremove !== undefined) { e.stopPropagation(); const [i, j] = d.crAremove.split('.').map(Number); rules[i].actions.splice(j, 1); render(); }
        if (d.crCond !== undefined) {
          e.stopPropagation();
          const rule = rules[Number(d.crCond)];
          fieldScope = fieldsList;
          const start = arr(obj(rule.conditions).rules).length ? clone(rule.conditions) : { match:'all', rules:[defaultRule(fieldsList[0])] };
          openFilterEditor(b, -1, { filter: start, title: L('contact_matches', 'The contact matches'), onApply: (next) => { rule.conditions = arr(next.rules).length ? next : {}; render(); } });
          fieldScope = fieldsList;
        }
        if (d.crSave !== undefined) {
          e.stopPropagation();
          b.disabled = true;
          try { const saved = await api().saveContactRules(orgId, settings); rules.splice(0, rules.length, ...clone(saved.contact_rules.rules)); toast(L('saved', 'Saved')); render(); }
          catch (error) { toast(error?.message || L('save_failed', 'Not saved.'), false); b.disabled = false; }
        }
      });
    }

    boot();
    const unregisterRoute = navigation?.registerHandler?.(`crm:${context.instanceId || 'main'}`, {
      priority: 400,
      apply: (route) => {
        if (route.tab !== 'crm' || !state.meta) return;
        if (text(route.crmPanel) === 'settings') openSettingsFromRoute();
        else if (text(route.crmPanel) && text(route.crmPanel) !== state.panel) openPanel(text(route.crmPanel));
        else if (text(route.crmView) && text(route.crmView) !== state.draft?.id) openView(text(route.crmView), { history:false });
      }
    });
    // A view pinned, unpinned, or opened from or left for its pin (GP-508): open it alone, or leave a view that is
    // pinned out now for the default one; otherwise redraw the menu and the header.
    const onSubviews = () => {
      if (!state.meta || !host.isConnected) return;
      const alone = aloneView();
      if (alone && (state.panel !== 'view' || state.draft?.id !== alone.id)) { openView(alone.id, { history:false }); return; }
      if (!alone && state.panel === 'view' && state.draft?.id && state.draft.id !== keepOnScreen && pinnedOut().has(state.draft.id.toLowerCase()) && !text(navigation?.read?.()?.crmView)) {
        const next = defaultView(); if (next && next.id !== state.draft.id) { openView(next.id, { history:false }); return; }
      }
      renderRail(); renderHeader();
    };
    window.addEventListener('fm:app-subviews:updated', onSubviews);
    // Lists made by a list action are worked here while this tab is on screen, and join the views menu.
    const unregisterListHost = window.FirstMateLists?.registerHost?.({ isActive: () => host.isConnected && host.getClientRects().length > 0, open: (options) => openRunner(options) });
    const onListAction = () => loadLists();
    document.addEventListener('fm:list-actions:done', onListAction);
    // A contact made from the header's New contact (GP-718): a view of contacts shows it.
    const onContactMade = () => { if (host.isConnected && state.panel === 'view' && state.draft?.collection === 'contacts') query({ quiet: true }); };
    registerSlotHandlers(); contactMade.add(onContactMade);
    return { destroy(){ moreObserver?.disconnect(); stackObserver?.disconnect(); contactMade.delete(onContactMade); window.Portal?.mobileHeader?.clear?.(APP_ID); pins()?.editApp?.(APP_ID, false); destroyOverview(); destroyMap(); destroyOwn(); destroyAgentPage(); listActionSurfaces?.destroy(); closeWorklist(); unregisterListHost?.(); document.removeEventListener('fm:list-actions:done', onListAction); unregisterRoute?.(); window.removeEventListener('fm:app-subviews:updated', onSubviews); document.removeEventListener('keydown', onDocumentKey); document.removeEventListener('mousedown', onOutside, true); host.remove(); } };
  }

  // ---- The view header's slot (GP-718) ------------------------------------------------------------------------
  const CRM_HEAD_SLOT = 'crm.view.header';
  /** Every mounted CRM's "a contact was made from my New contact" (each re-reads a view of contacts). */
  const contactMade = new Set();
  /**
   * New contact: the contact window on a blank contact (the same as My Contacts' New contact); it is created on its first
   * save, which announces fm:projects:refresh, and a CRM showing contacts then reads its view again.
   */
  function registerSlotHandlers(){
    const slots = window.AppSlots;
    if (!slots?.handler || registerSlotHandlers.done) return;
    registerSlotHandlers.done = true;
    slots.handler('crm.new_contact', {
      run(){
        const contacts = window.Portal?.modules?.contacts;
        if (!contacts?.open) { (window.Portal?.ui || window.PlatformUI)?.showToast?.(L('contact_unavailable', 'Contact unavailable'), L('contact_loading', 'Contact details are still loading.'), false); return; }
        window.addEventListener('fm:projects:refresh', () => { for (const made of contactMade) made(); }, { once: true });
        contacts.open({ contact_kind: 'human', tags: [] }, { projects: [], projectsComplete: true });
      }
    });
  }
  registerSlotHandlers();

  // crm.css rides on this script's version; this script only gets a new one when its own text changes. Change
  // STYLE_REV with every crm.css edit, so the stylesheet's address changes with it and no browser keeps the old one.
  const STYLE_REV = '20261230-gp774a';
  function ensureStyles(){
    if (document.getElementById('crm-app-styles')) return;
    const link = document.createElement('link');
    link.id = 'crm-app-styles'; link.rel = 'stylesheet';
    const script = SCRIPT_SRC || [...document.scripts].map((s) => s.src).find((s) => /\/apps\/crm\/app\.js/.test(s)) || '';
    const href = script ? script.replace(/app\.js(\?.*)?$/, 'crm.css$1') : '../libraries/apps/crm/crm.css';
    link.href = `${href}${href.includes('?') ? '&' : '?'}s=${STYLE_REV}`;
    document.head.appendChild(link);
  }

  runtime.registerApp({
    id:'portal.crm', package:'crm', kind:'portal_tab',
    title: globalThis.PlatformTerminology?.get?.('crm.portal_tab', 'Views') || 'Views', label: globalThis.PlatformTerminology?.get?.('crm.portal_tab', 'Views') || 'Views',
    icon:'fa-gauge-high', surfaces:['portal_tab'], regions:['main'], visible:true, fullBleed:true,
    access:{ capability:'apps.crm' },
    mount
  });
})();
