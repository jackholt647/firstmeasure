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
  // Whole amounts are shown without cents, others with them; a row names its own currency.
  const money = (cents, currency) => { const n = Number(cents); if (!Number.isFinite(n) || !n) return ''; const digits = n % 100 ? 2 : 0; return (n / 100).toLocaleString(undefined, { style:'currency', currency: /^[A-Za-z]{3}$/.test(currency || '') ? currency.toUpperCase() : 'USD', minimumFractionDigits:digits, maximumFractionDigits:digits }); };
  const initials = (name) => text(name).split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';
  const DAY = 86400000;
  // The phone layout (crm.css, "Phone width"): sheets instead of popovers, icons instead of labels.
  const phone = () => window.matchMedia?.('(max-width: 820px)').matches === true;
  /**
   * An (i) holding a heading's or a field's explanation, so settings are not paragraphs of text (FM-494). Hover
   * shows it on a desktop; a tap opens and closes it (onTip). It hangs from the left edge of its `.crm-tip-host`,
   * never centred on the icon, so it cannot run past the panel on a phone.
   */
  /** A panel's intro (Duplicates): an (i) at the right under the title, its tip hanging from the right (FM-493). */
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
    const fields = () => arr(state.result?.fields);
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
    const whoOf = (view) => `${view?.visibility || 'private'}:${view?.visibility === 'roles' ? arr(view.role_ids).slice().sort().join(',') : ''}`;
    const dirty = () => !!(state.saved && state.draft && (whoOf(state.saved) !== whoOf(state.draft) || state.saved.collection !== state.draft.collection || identityChanged() || !same(editsOf(state.saved.definition), editsOf(state.draft.definition, state.draft.look, normalizedDefinition(state.saved.definition)))));
    /** The saved view as a draft, on its primary layout, or on `layout` when it offers that one (GP-715). */
    const draftOf = (view, layout = '') => { const draft = clone(view), own = arr(draft.definition?.layouts); if (own.length) draft.definition.layout = own.includes(layout) ? layout : own[0]; return draft; };
    const toast = (message, ok = true) => {
      const ui = window.Portal?.ui || window.PlatformUI;
      if (ui?.showToast) { ui.showToast(ok ? L('done', 'Done') : L('not_done', 'Not done'), message, ok); return; }
      const el = document.createElement('div'); el.className = 'crm-toast'; el.textContent = message; host.appendChild(el); setTimeout(() => el.remove(), 2600);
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
    function readFilter(given, collection){
      const def = finishedDefinition(given);
      const tapped = arr(def.segments).find((s) => s.id === segmentNow());
      return withPicks(tapped ? { match:'all', rules:[...(def.filter.match === 'any' ? [def.filter] : arr(def.filter.rules)), ...(tapped.filter?.match === 'any' ? [tapped.filter] : arr(tapped.filter?.rules))] } : def.filter, collection);
    }
    /** A filter without the conditions still being written (no value yet): those neither hide rows nor are saved. */
    function finished(filter){
      const has = (value) => Array.isArray(value) ? value.length > 0 : text(value) !== '';
      const rules = arr(filter?.rules).map((rule) => Array.isArray(rule.rules) ? finished(rule) : rule).filter((rule) => Array.isArray(rule.rules) ? rule.rules.length > 0 : ['is_present', 'is_missing'].includes(rule.operator) || has(rule.value));
      return { ...obj(filter), match: filter?.match === 'any' ? 'any' : 'all', rules };
    }
    const finishedDefinition = (def) => ({ ...def, filter: finished(def.filter), ...(arr(def.segments).length ? { segments: def.segments.map((segment) => ({ ...segment, filter: finished(segment.filter) })) } : {}) });
    /** What /query is sent: an overview reads its rows as a board does (grouped, up to 500); `overview` is the view's alone. */
    function queryDefinition(definition, collection){
      const { overview, pipeline, quick, ...rest } = finishedDefinition(definition);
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
      if (!alone && text(route.crmView) === 'new') { const first = defaultView(); if (first) { state.saved = clone(first); state.draft = draftOf(first); } renderShell(); loadCounts(); void openNewView({ history:false }); return; }
      const initial = alone || viewById(text(route.crmView)) || defaultView();
      if (!alone && ['reports', 'duplicates'].includes(text(route.crmPanel))) { state.panel = text(route.crmPanel); renderShell(); renderPanel(); }
      else if (initial) openView(initial.id, { history:false });
      else { state.panel = 'view'; state.saved = null; state.draft = blankDraft('opportunities'); renderShell(); query(); }
      if (!alone) settingsLink(route);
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
      const pinned = state.views.filter((v) => !v.hidden && !rowless(v.collection)).slice(0, 20);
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
      endFresh();
      state.panel = 'view'; state.saved = clone(view); state.draft = draftOf(view); state.segment = null; state.picks = {}; state.selected.clear(); state.search = ''; closeDrawer(false); setRailOpen(false); forget();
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
      endFresh(); state.panel = panel; closeDrawer(false); state.selected.clear(); setRailOpen(false);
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
      const draft = state.draft; if (!draft || state.fresh?.picking) return;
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

    /** What the draft was before each change, for Undo in Edit view: by hand or by the assistant. Typing in one field is one step. */
    let past = { of:'', steps:[], typing:'' };
    function remember(draft, typing = ''){
      const of = text(draft.id);
      if (past.of !== of) past = { of, steps:[], typing:'' };
      if (typing && typing === past.typing) return;
      past.typing = typing; past.steps = [...past.steps, draft].slice(-40);
    }
    const forget = () => { past = { of:text(state.draft?.id), steps:[], typing:'' }; };
    function undoDraft(){
      if (past.of !== text(state.draft?.id) || !past.steps.length) return;
      state.draft = past.steps.at(-1); past.steps = past.steps.slice(0, -1); past.typing = '';
      state.selected.clear(); renderHeader(); renderTaps(); renderSavebar(); query(); editPanel()?.refresh();
    }
    function changeDraft(mutate, options = {}){
      if (!state.draft) return;
      const next = clone(state.draft); mutate(next.definition, next);
      remember(state.draft, options.typing);
      state.draft = next; state.selected.clear();
      renderHeader(); renderTaps(); renderSavebar(); editPanel()?.refresh();
      if (options.query !== false) query(); else renderView();
    }

    // ---- Shell ---------------------------------------------------------------
    function renderShell(){
      if (!host.querySelector('.crm-rail')) {
        host.innerHTML = `
          <aside class="crm-rail" id="crm-views-menu" aria-label="${esc(L('crm_navigation', 'CRM views'))}"></aside>
          <section class="crm-main">
            <header class="crm-head" data-app-header></header>
            <div class="crm-stage">
              <div class="crm-taps" hidden></div>
              <div class="crm-savebar" hidden></div>
              <div class="crm-content" tabindex="-1"></div>
              <div class="crm-bulkbar" hidden></div>
            </div>
          </section>
          <aside class="crm-drawer" hidden aria-label="${esc(L('record', 'Record'))}"></aside>
          <div class="crm-worklist" hidden></div>`;
        bindShell();
      }
      renderRail(); renderHeader(); renderTaps(); renderSavebar(); editPanel()?.refresh();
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
      const hiddenViews = shown.filter((v) => v.hidden);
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
          ${shown.filter((v) => !v.hidden).map(viewItem).join('')}
          ${alone ? '' : `<button type="button" class="crm-rail-item crm-rail-add" data-new-view aria-current="${!!state.fresh}"><i class="fas fa-plus" aria-hidden="true"></i><span class="crm-rail-name">${esc(L('new_view', 'New view'))}</span></button>`}
          ${hiddenViews.length && !alone ? `<button type="button" class="crm-rail-item crm-rail-hidden" data-hidden-views aria-expanded="${!!state.showHidden}"><i class="fas fa-chevron-right" aria-hidden="true"></i><span class="crm-rail-name">${esc(L('hidden', 'Hidden'))}</span><span class="crm-rail-count">${hiddenViews.length}</span></button><div class="crm-ev-fold${state.showHidden ? ' is-open' : ''}"><div>${hiddenViews.map(viewItem).join('')}</div></div>` : ''}
          ${alone ? '' : `${listsRailHtml()}
          <div class="crm-rail-section"><span>${esc(L('insights', 'Insights'))}</span></div>
          ${panelItem('reports', 'fa-chart-bar', term('crm.funnel', 'Funnel'), feature('funnel'))}
          ${panelItem('duplicates', 'fa-clone', L('duplicates', 'Duplicates'))}
          ${panelItem('settings', 'fa-gear', L('views_settings', '{views} settings', { views: term('crm.portal_tab', 'Views') }), state.meta?.can_share_views === true).replace('class="crm-rail-item"', 'class="crm-rail-item crm-rail-phone-only"')}`}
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
        const titles = { reports: term('crm.funnel', 'Funnel'), duplicates: L('duplicates', 'Duplicates') };
        const icons = { reports: 'fa-chart-bar', duplicates: 'fa-clone' };
        titleSlot.innerHTML = titleHtml(icons[state.panel] || 'fa-list', titles[state.panel] || '');
        showTopBarTitle(head, titleSlot, icons[state.panel] || 'fa-list', titles[state.panel] || '');
        search.hidden = true;
        actions.className = 'crm-head-actions crm-panel-actions';
        actions.innerHTML = settingsButton();
        return;
      }
      const draft = state.draft; if (!draft) return;
      if (state.fresh?.picking) {
        titleSlot.innerHTML = titleHtml('fa-plus', L('new_view', 'New view')); showTopBarTitle(head, titleSlot, 'fa-plus', L('new_view', 'New view'));
        search.hidden = true; actions.className = 'crm-head-actions'; actions.innerHTML = closeNewHtml(); return;
      }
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
          ${editButtonHtml(true)}`;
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
          ${layouts.length < 2 ? '' : `<div class="crm-seg" role="group" aria-label="${esc(L('layout', 'Layout'))}">${layouts.map(([id, icon, label]) => `<button type="button" data-layout="${id}" aria-pressed="${def.layout === id}" title="${esc(label)}" aria-label="${esc(label)}"><i class="fas ${icon}" aria-hidden="true"></i><span>${esc(label)}</span></button>`).join('')}</div>`}
          ${sizes(def) || ownLayout(def.layout) ? '<span class="crm-kind-tools" data-kind-tools></span>' : ''}
          <span class="crm-head-listactions" data-crm-actions></span>
          <span class="crm-head-slot" data-crm-head-slot></span>
          ${editButtonHtml()}
          ${state.fresh ? closeNewHtml() : settingsButton()}`;
      const place = actions.querySelector('[data-kind-tools]');
      if (place && tools?.dataset.of === `${draft.id}:${def.layout}`) place.replaceWith(tools);
      else if (place) { place.dataset.of = `${draft.id}:${def.layout}`; if (sizes(def)) place.append(sizeControl(def)); }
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
    /** Its settings, at the right end of the header like Financials' and Scheduling's (GP-508; on a phone, in the views menu); not on a pinned view. */
    function settingsButton(){
      if (state.meta?.can_share_views !== true || aloneView()) return '';
      const label = L('views_settings', '{views} settings', { views: term('crm.portal_tab', 'Views') });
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
    function sizeControl(def){
      const id = state.draft?.id, live = (size) => {
        kinds().setTileSize(id, size);
        host.querySelector('.crm-content > .crm-tiles')?.style.setProperty('--tile-w', `${kinds().tileWidth(size)}px`);
        own?.handle?.update(); watchMore();
      };
      return window.FirstMateViewKinds.sizeControl(kinds().tileSize(id, def), { live }).node;
    }
    /** The chips over a view: its one-tap filters with how many each holds, then the fields to pick from. Only what changed is written. */
    function renderTaps(){
      const row = host.querySelector('.crm-taps'); if (!row) return;
      const def = state.panel === 'view' && state.draft && !state.fresh?.picking ? normalizedDefinition(state.draft.definition) : null, kind = def && collectionInfo(state.draft.collection);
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
      if (value === '' || value == null) return '…';
      if (value === '$me') return L('me', 'me');
      if (value === '$my_branches') return L('my_branches', 'my branches');
      if (value === '$my_departments') return L('my_departments', 'my departments');
      const rel = RELATIVE.find(([v]) => v === value); if (rel) return rel[1];
      if (field?.type === 'bool') return String(value) === 'true' ? L('yes', 'Yes') : L('no', 'No');
      const opt = arr(field?.options).find((o) => o.value === String(value)); if (opt) return opt.label;
      if (field?.type === 'money') return money(Number(value)) || '$0';
      return String(value);
    }
    const closeNewHtml = () => `<button type="button" class="crm-btn icon ghost" data-leave-new aria-label="${esc(L('close', 'Close'))}" title="${esc(L('close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>`;
    /** Edit view: the one button for everything this view is (apps/crm/edit-view.js). */
    function editButtonHtml(small = false){
      const label = L('edit_view', 'Edit view'), on = !!editPanel();
      return `<button type="button" class="crm-btn crm-edit-btn${small ? ' icon' : ''}" data-edit-view aria-pressed="${on}" aria-label="${esc(label)}" title="${esc(label)}"><i class="fas fa-sliders" aria-hidden="true"></i>${small ? '' : `<span>${esc(label)}</span>`}</button>`;
    }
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

    // ---- Edit view (apps/crm/edit-view.js) ------------------------------------------------------------------------
    const stage = () => host.querySelector('.crm-stage');
    const editPanel = () => { const el = stage(); return el ? window.FirstMateCrmEditView?.of(el) || null : null; };
    let shareRoles = null;
    /** What the panel edits: the open draft, and the one way each thing about it changes. */
    function editing(){
      const definition = () => normalizedDefinition(state.draft.definition), kind = () => collectionInfo(state.draft.collection);
      const layouts = () => window.FirstMateCrmLayouts;
      return {
        L, term, definition, kind, fields, field: fieldByKey,
        kinds: () => arr(state.meta?.collections),
        setKind: (id) => switchCollection(id),
        groupOf: (field) => field.group === 'fields' ? L('project_fields', 'Fields') : field.group === 'funnel' ? term('crm.funnel', 'Funnel') : L('general', 'General'),
        operators: (field) => opsFor(field?.type || 'text'), dates: () => RELATIVE, me: () => ME_VALUES.map(([value, label]) => ({ value, label })), today: () => isoDay(new Date()),
        newRule: defaultRule, say: displayValue,
        summary: (rule) => ruleSummary(rule),
        change: changeDraft,
        undo: undoDraft, canUndo: () => past.of === text(state.draft?.id) && past.steps.length > 0,
        view: () => ({ name: state.draft.name, icon: text(state.draft.definition?.icon) || kind().icon || 'fa-list' }),
        rename: ({ name, icon }) => { if (name !== undefined && state.fresh) state.fresh.named = true; changeDraft((def, draft) => { if (name !== undefined) draft.name = name; if (icon) def.icon = icon; }, { query: false, typing: name === undefined ? '' : 'name' }); },
        saved: () => state.saved?.id ? state.saved : null, dirty,
        quick: () => kinds()?.quickFields(definition(), kind(), fields()) || [],
        layouts: () => collectionLayouts(state.draft.collection), offered: () => offeredLayouts(definition(), state.draft.collection), look: LAYOUT_LOOK,
        setLayout: switchLayout,
        dropLayout(id){
          const left = offeredLayouts(definition(), state.draft.collection).filter((layout) => layout !== id); if (!left.length) return;
          changeDraft((def) => { def.layouts = left; if (def.layout === id) { def.layout = left[0]; if (left[0] === 'board' && !def.group_by) def.group_by = defaultGroup(state.draft.collection); } }, { query: definition().layout === id });
        },
        columns: () => visibleColumns(definition()),
        tiles(){
          if (!layouts()?.tileSettings) return null;
          const now = layouts().tileSettings(definition(), state.draft.collection, kind()), contact = state.draft.collection === 'contacts';
          const names = { cover: L('tile_image_cover', 'Cover photo'), photo: L('ev_photo', 'Photo'), icon: L('tile_image_icon', 'Icon'), initials: contact ? L('ev_photo', 'Photo') : L('tile_image_initials', 'Initials') };
          return { ...now, images: (layouts().TILE_IMAGES[state.draft.collection] || arr(kind().card?.images)).map((id) => [id, names[id] || id]) };
        },
        setTiles: (next) => changeDraft((def) => { def.tiles = { ...layouts().tileSettings(normalizedDefinition(def), state.draft.collection, kind()), ...next }; }, { query: false }),
        // On a phone the header has no room for the size of the tiles: it is here.
        sized: () => phone() && sizes(definition()), sizeControl: () => sizeControl(definition()),
        get widgets(){ const edit = overview?.handle; return definition().layout === 'overview' && typeof edit?.edit === 'function' ? { edit: () => edit.edit(true), add: () => edit.openLibrary() } : null; },
        assistant: () => state.meta?.assistant !== false && !isAssistant(),
        // Off is saved as off when the view had the setting, so a default view's own is not put back.
        setAssistant: (on) => changeDraft((def) => { if (on) def.assistant_open = true; else if (typeof state.saved?.definition?.assistant_open === 'boolean') def.assistant_open = false; else delete def.assistant_open; }, { query: false }),
        who: () => ({ visibility: state.draft.visibility || 'private', role_ids: arr(state.draft.role_ids) }),
        roles: () => arr(shareRoles),
        async loadRoles(){
          if (shareRoles) return;
          try { const answer = await (window.PlatformAPI.workforce?.accessRoles || window.PlatformAPI.accessRoles)?.(orgId); shareRoles = arr(answer?.roles || answer?.access_roles || answer?.items).map((role) => ({ id: text(role.id), label: text(role.label || role.name || role.id) })).filter((role) => role.id); }
          catch { /* only Only me and Everyone are offered */ }
        },
        // Shared with someone, a view is in their menu without them looking for it.
        setWho: ({ visibility, role_ids }) => changeDraft((def, draft) => { draft.visibility = visibility; draft.role_ids = role_ids; draft.default_role_ids = visibility === 'private' ? [] : visibility === 'roles' ? role_ids : arr(shareRoles).map((role) => role.id); }, { query: false }),
        can: () => { const own = !!state.saved?.id && state.saved.editable === true; return { save: own || !state.saved?.id, share: state.meta?.can_share_views === true && (own || !state.saved?.id), remove: own, pin: typeof pins()?.setPinned === 'function' }; },
        save: () => state.saved?.id ? saveView() : saveNew(),
        saveAs: (anchor, name) => saveAsNew(anchor, name),
        discard: discardDraft,
        pinned: () => !!pins()?.isPinned?.(`${APP_ID}:${text(state.saved?.id).toLowerCase()}`),
        pin: () => { toggleLeftPin(state.saved.id); editPanel()?.refresh(); },
        listed: () => viewById(state.saved?.id)?.hidden !== true,
        async hide(){
          const view = viewById(state.saved.id), hidden = view?.hidden !== true;
          try { await api().setViewPreference(orgId, view.id, { pinned: !hidden, hidden }); await reloadViews(); toast(hidden ? L('hidden', 'Hidden') : L('ev_shown', 'Shown')); editPanel()?.refresh(); }
          catch (error) { toast(error?.message || L('failed', 'That did not work.'), false); }
        },
        async remove(){
          const view = state.saved;
          if (!(await confirmDialog(L('delete_confirm', 'Delete "{name}" for everyone who sees it?', { name: view.name }), { danger: true, okLabel: L('delete', 'Delete') }))) return;
          try { await api().deleteView(orgId, view.id, view.revision); await reloadViews(); const next = defaultView(); if (next) openView(next.id); }
          catch (error) { toast(error?.message || L('failed', 'That did not work.'), false); }
        },
        opened(){ host.classList.add('crm-editing'); makeRoom(); renderSavebar(); syncEditButton(); },
        closed(){ host.classList.remove('crm-editing'); makeRoom(); renderSavebar(); syncEditButton(); }
      };
    }
    /** Beside the view while the view keeps a width worth having; otherwise the panel lies over it. */
    let roomObserver = null;
    function makeRoom(){
      const el = stage(); if (!el) return;
      const editing = host.classList.contains('crm-editing');
      host.classList.toggle('crm-beside', editing && el.clientWidth >= 860);
      if (editing && !roomObserver && typeof ResizeObserver === 'function') { roomObserver = new ResizeObserver(() => makeRoom()); roomObserver.observe(el); }
      else if (!editing) { roomObserver?.disconnect(); roomObserver = null; }
    }
    function syncEditButton(){ host.querySelectorAll('[data-edit-view]').forEach((b) => b.setAttribute('aria-pressed', String(!!editPanel()))); }
    /** Opens the panel beside the view, at a section when one is asked for; the button closes it again. */
    async function openEdit(section = '', { toggle = false } = {}){
      if (state.panel !== 'view' || !state.draft || !stage()) return;
      if (toggle && editPanel()) { editPanel().close(); return; }
      closePop(); closeDrawer(false);
      await Promise.all([window.FirstMateCrmEditView ? null : loadScript('apps/crm/edit-view.js'), window.FirstMateSidePanel ? null : loadScript('side-panel/side-panel.js'), window.FirstMateSettingsKit?.menu ? null : loadScript('settings-kit/kit.js')]);
      if (host.isConnected && state.draft) window.FirstMateCrmEditView.open(stage(), editing(), { section });
    }
    function discardDraft(){ state.draft = draftOf(state.saved, normalizedDefinition(state.draft.definition).layout); state.search = ''; forget(); renderShell(); query(); }

    /**
     * Save, floating small at the bottom right (GP-722), only while the view has a real edit (dirty(): not a layout
     * switch or a look at another part of the pipeline) or is a new view with filters. Its caret holds Discard and
     * Save as new view. Written only when what it shows changes.
     */
    function renderSavebar(){
      const bar = host.querySelector('.crm-savebar'); if (!bar) return;
      const view = state.saved;
      const show = state.panel === 'view' && !editPanel() && !state.fresh?.picking && !!(dirty() || state.fresh || (!state.draft?.id && arr(normalizedDefinition(state.draft?.definition).filter.rules).length));
      if (bar.hidden === show) bar.hidden = !show;
      if (!show) { if (state.pop?.savePop) closePop(); return; }
      const canSaveHere = !!(view?.id && view.editable) || !!state.fresh;
      const note = view?.id ? L('changed_view', 'You changed this view. The change is only yours until you save it.') : L('unsaved_view', 'This view is not saved yet.');
      const primary = canSaveHere
        ? `<button type="button" class="crm-btn small primary" data-save>${esc((view || state.draft).visibility !== 'everyone' && (view || state.draft).visibility !== 'roles' ? L('save', 'Save') : L('save_for_everyone', 'Save for everyone'))}</button>`
        : `<button type="button" class="crm-btn small primary" data-save-as>${esc(L('save_as_new', 'Save as new view'))}</button>`;
      const menu = view?.id ? `<button type="button" class="crm-btn small primary icon" data-save-menu aria-haspopup="menu" aria-expanded="false" aria-label="${esc(L('more', 'More'))}"><i class="fas fa-chevron-down" aria-hidden="true"></i></button>` : '';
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
        discardDraft();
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
      host.classList.toggle('crm-starting', !!state.fresh?.picking);
      content.classList.remove('crm-fill');
      content.querySelector('.crm-loading')?.remove();
      // Tiles and boards sit on the page's grey in the full view (GP-700); their widgets keep a background.
      const isAgent = isAssistant() && !state.fresh?.picking;
      if (!isAgent) destroyAgentPage();
      host.classList.toggle('crm-agent-on', isAgent);
      host.classList.toggle('crm-no-pick', !selectable());
      if (isAgent) { destroyOverview(); destroyMap(); content.classList.remove('crm-bare'); renderBulkbar(); renderAgentPage(content); return; }
      if (state.fresh?.picking) { destroyOverview(); destroyMap(); destroyOwn(); content.classList.add('crm-bare'); renderBulkbar(); renderStarters(content); return; }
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
        const narrowed = !!state.search || !!segmentNow() || Object.keys(state.picks).length > 0;
        content.innerHTML = `<div class="crm-empty"><i class="fas ${esc(collectionInfo(state.draft.collection).icon || 'fa-list')}" aria-hidden="true"></i><h3>${esc(narrowed || arr(def.filter.rules).length ? L('nothing_matches', 'Nothing matches') : L('nothing_here', 'Nothing here yet'))}</h3>${narrowed ? `<button type="button" class="crm-btn" data-show-all>${esc(L('show_all', 'Show all'))}</button>` : ''}</div>`;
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
        case 'money': return esc(money(value, row.currency) || '0');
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
      const key = normalizedDefinition(state.draft.definition).group_by;
      if (movable === 'own') { // its browser file says which columns, and arrives with the first board
        if (!window.FirstMateViewKinds?.has(collection)) { kindClient(collectionInfo(collection)).then(() => { if (state.draft?.collection === collection && boardMovable()) renderView(); }, () => {}); return false; }
        return window.FirstMateViewKinds.movable(collection, key);
      }
      if (movable !== 'writable_field') return false;
      const field = fieldByKey(key);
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
      const ownMove = collectionInfo(state.draft.collection).movable === 'own' && boardMovable();
      if (contactField || ownMove) { /* the contact's own field, or the kind's own writer, below */ }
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
          else if (ownMove) await window.FirstMateViewKinds.move(state.draft.collection, { orgId, row, key, value: groupValue, from });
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
        openAutomations: (scope) => openAutomations(scope),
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
    /** A tap on an (i) opens or closes it. */
    function onTip(event){
      const tip = event.target.closest('[data-crm-tip]');
      if (!tip || !host.contains(tip)) return;
      event.preventDefault(); event.stopPropagation();
      closeTips(tip);
      tip.setAttribute('aria-expanded', String(tip.getAttribute('aria-expanded') !== 'true'));
    }
    function closeTips(except){
      let closed = false;
      host.querySelectorAll('[data-crm-tip][aria-expanded="true"]').forEach((tip) => { if (tip !== except) { tip.setAttribute('aria-expanded', 'false'); closed = true; } });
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
      else if (event.key === 'f') { event.preventDefault(); openEdit('only'); }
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

    /** Draws the view in another layout. */
    function switchLayout(layout){
      // The same view drawn another way shows what is here at once; when the layout wants other rows or fields of it,
      // they are read quietly after (after the morph, which anything drawn would end).
      // A grouping or order the switch picks by itself is the draft's `look` (GP-722): not a change to save, and taken
      // back (to the saved view's) when a layout that does not need it is shown again.
      const apply = (def, draft = null) => {
        const look = { ...obj(draft?.look) }, saved = normalizedDefinition(state.saved?.definition);
        drawAs(def, layout);
        if (layout === 'board' || layout === 'pipeline') { if (!def.group_by) def.group_by = look.group_by = defaultGroup(state.draft.collection); }
        else if (look.group_by != null) { if (def.group_by === look.group_by) def.group_by = saved.group_by; delete look.group_by; }
        if (layout === 'calendar') def.sort = look.sort = [{ key:'start_at', dir:'asc' }];
        else if (look.sort != null) { if (same(arr(def.sort), look.sort)) def.sort = saved.sort; delete look.sort; }
        if (draft) { if (Object.keys(look).length) draft.look = look; else delete draft.look; }
      };
      const next = clone(state.draft.definition); apply(next, clone(state.draft));
      const same = state.result && !state.error && state.resultKey === requestKey(viewRequest(state.draft, next));
      // Overview ↔ Board on the same rows morphs (GP-698).
      const m = same ? beginMorph(normalizedDefinition(state.draft.definition).layout, layout) : null;
      if (m) m.rendering = true;
      changeDraft(apply, { query: !same });
      const readRest = () => { if (needsRows()) query({ quiet: true }); };
      if (m) { m.rendering = false; m.after = readRest; void playMorph(m); }
      else if (same) readRest();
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
      if (d.hiddenViews !== undefined) { state.showHidden = !state.showHidden; t.setAttribute('aria-expanded', String(state.showHidden)); t.nextElementSibling?.classList.toggle('is-open', state.showHidden); return; }
      if (d.newView !== undefined) return void openNewView();
      if (d.nvIdea) { const idea = arr(renderStarters.ideas).find((x) => x.id === d.nvIdea); if (idea) startFrom({ collection: idea.collection, name: idea.name, definition: idea.definition }); return; }
      if (d.nvKind) return startFrom({ collection: d.nvKind });
      if (d.leaveNew !== undefined) return leaveFresh();
      if (d.layout) return switchLayout(d.layout);
      if (d.editView !== undefined) return openEdit('', { toggle: true });
      if (d.agentPage !== undefined) return agentPageAction(d.agentPage);
      if (d.worklist !== undefined) return openWorklist();
      if (d.openList) { setRailOpen(false); return openRunner({ listKey: d.openList }); }
      if (d.removeFilter !== undefined) { event.stopPropagation(); return changeDraft((def) => { def.filter = { ...def.filter, rules: arr(def.filter?.rules).filter((_, i) => i !== Number(d.removeFilter)) }; }); }
      if (d.filterMatch !== undefined) return changeDraft((def) => { def.filter = { ...def.filter, match: def.filter?.match === 'any' ? 'all' : 'any' }; });
      if (d.sortBy) return changeDraft((def) => { const cur = def.sort[0]; def.sort = [{ key: d.sortBy, dir: cur?.key === d.sortBy && cur.dir === 'asc' ? 'desc' : 'asc' }]; });
      if (d.loadMore !== undefined) { state.moreFailed.delete(d.loadMore); return loadMore(d.loadMore); }
      if (d.foldGroup !== undefined) return pressGroup(d.foldGroup);
      if (d.foldAll !== undefined) return foldAll(d.foldAll === 'fold');
      if (d.requery !== undefined) return query();
      if (d.showAll !== undefined) { state.search = ''; state.segment = ''; state.picks = {}; renderHeader(); renderTaps(); return query(); }
      if (d.saveMenu !== undefined) return openSaveMenu(t);
      if (d.discard !== undefined) return discardDraft();
      if (d.saveAs !== undefined) return saveAsNew(t);
      if (d.save !== undefined) return state.saved?.id ? saveView() : saveNew();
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
      const within = host; within.prepend(el);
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
    function closePop(){ const savePop = state.pop?.savePop; state.pop?.resize?.disconnect(); state.pop?.el.remove(); state.pop = null; if (savePop) host.querySelector('.crm-savebar [data-save-menu]')?.setAttribute('aria-expanded', 'false'); }


    function defaultRule(field){
      const type = field?.type || 'text';
      const op = opsFor(type)[0][0];
      const value = type === 'bool' ? 'true' : ['select', 'user'].includes(type) || op === 'in' ? [] : type === 'date' ? 'now-7d' : '';
      return { field: field?.key || '', operator: op, value };
    }

    function payload(view, overrides = {}){
      const own = state.draft?.id === view.id ? state.draft : view;
      return { name: text(own.name) || view.name, collection: state.draft?.collection || view.collection, definition: { ...finishedDefinition(comparable(state.draft.definition)), ...identityOf(own) }, visibility: own.visibility || 'private', role_ids: arr(own.role_ids), default_role_ids: arr(own.default_role_ids), expected_revision: view.revision, ...overrides };
    }
    function identityOf(view){ return Object.fromEntries(IDENTITY_KEYS.map((k) => [k, text(view?.definition?.[k])]).filter(([k, v]) => v || k !== 'suggestion')); }
    async function reloadViews(){ state.views = arr((await api().views(orgId)).views); setPinnableViews(state.views); renderRail(); }
    function afterSave(view){
      const showing = normalizedDefinition(state.draft?.definition).layout;
      const assistantWas = state.saved?.id === view.id && state.saved.definition?.assistant_open === true;
      state.saved = clone(view); state.draft = draftOf(view, showing); forget();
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
      try { const saved = await api().createView(orgId, { name: text(name), collection: state.draft.collection, definition: { ...finishedDefinition(comparable(state.draft.definition)), ...identityOf(state.draft), ...origin }, visibility:'private' }); afterSave(saved.view); }
      catch (error) { toast(error?.message || L('save_failed', 'The view could not be saved.'), false); }
    }
    // ---- New view (apps/crm/new-view.js) -------------------------------------------------------------------------
    // A view that is not saved yet, drawn from the first word: ideas and kinds to tap in its place, the assistant beside
    // it. `state.fresh`: where to go back to, whether something was picked yet, and whether its name is already one.
    let ideasRead = null, freshChat = null;
    async function openNewView(options = {}){
      if (!arr(state.meta?.collections).length || state.fresh?.picking) { setRailOpen(false); return; }
      closePop(); closeDrawer(false); setRailOpen(false); editPanel()?.close();
      const from = text(state.saved?.id);
      if (!window.FirstMateCrmNewView) await loadScript('apps/crm/new-view.js');
      if (!host.isConnected) return;
      endFresh();
      const kind = arr(state.meta.collections).find((c) => !c.rowless) || state.meta.collections[0];
      state.sequence += 1; state.loading = false; state.error = '';
      state.panel = 'view'; state.saved = null; state.result = null; state.resultCollection = ''; state.segment = null; state.picks = {}; state.search = ''; state.selected.clear();
      state.draft = blankDraft(kind.id); state.fresh = { from, picking:true, named:false }; forget();
      if (options.history !== false && !navigation?.applying) navigation?.push?.({ tab:'crm', crmView:'new', crmPanel:null }, { source:'crm-view-new', ownedKeys:['crmView', 'crmPanel'] });
      renderShell(); renderView(); assistantFollowsView();
      freshChat = state.meta?.assistant === false ? null : window.FirstMateCrmNewView.chat(host, { orgId, L, getContext: screenContext, onView: (render) => { if (render) showFromAssistant(render); else lastShown = ''; },
        onRoom: (on) => host.classList.toggle('crm-chatting', on) });
      ideasRead ??= api().viewSuggestions(orgId).then((answer) => arr(answer?.ideas), () => { ideasRead = null; return []; });
      await ideasRead; if (state.fresh?.picking) renderView();
    }
    function endFresh(){ state.fresh = null; freshChat?.close(); freshChat = null; }
    function leaveFresh(){ const next = viewById(state.fresh?.from) || defaultView(); endFresh(); if (next) openView(next.id); }
    function renderStarters(content){
      const html = window.FirstMateCrmNewView.startersHtml({ ideas: arr(renderStarters.ideas), kinds: arr(state.meta.collections), L, term });
      if (content.dataset.starters !== html || !content.querySelector('.crm-nv')) { content.dataset.starters = html; content.innerHTML = html; }
      if (!renderStarters.ideas) void ideasRead?.then((ideas) => { renderStarters.ideas = ideas; if (state.fresh?.picking) renderView(); });
    }
    /** The new view as something picked, or said, makes it. */
    function startFrom({ collection, name = '', definition = null }){
      const blank = blankDraft(collection), info = collectionInfo(collection);
      state.fresh = { ...state.fresh, picking:false, named: !!name };
      state.draft = { ...blank, name: name || term(info.term, info.label), definition: { ...blank.definition, ...(definition ? clone(definition) : {}) } };
      state.result = null; state.resultCollection = ''; state.segment = null; state.picks = {}; forget();
      const content = host.querySelector('.crm-content'); content.classList.remove('is-fresh'); void content.offsetWidth; content.classList.add('is-fresh');
      freshChat?.peek();
      renderShell(); void query();
      // With nobody to tell, what is left to say is in Edit view.
      if (!freshChat && !definition) void openEdit('only');
    }
    async function saveNew(){
      const named = state.fresh?.named !== false && text(state.draft.name);
      const name = named || text(await promptDialog(L('name_prompt', 'Name the new view'), state.draft.name, { title: L('new_view', 'New view') }));
      if (!name) return;
      const draft = state.draft;
      try {
        const saved = await api().createView(orgId, { name, collection: draft.collection, definition: { ...finishedDefinition(comparable(draft.definition)), ...identityOf(draft), ...(draft.definition?.origin === 'ai' ? { origin:'ai' } : {}) }, visibility: draft.visibility || 'private', role_ids: arr(draft.role_ids), default_role_ids: arr(draft.default_role_ids) });
        endFresh(); editPanel()?.close(); afterSave(saved.view);
      } catch (error) { toast(error?.message || L('save_failed', 'The view could not be saved.'), false); }
    }

    // ---- The assistant and the view on screen ----------------------------------------------------------------------
    /** This page, so a view the assistant shows arrives on the one that asked. */
    const PAGE_ID = uid().slice(0, 40);
    let lastShown = '';
    /** What is on screen, sent with every message to the assistant beside it (crm/assistant.ts). */
    function screenContext(){
      if (!host.isConnected || !host.getClientRects().length || !state.meta) return undefined;
      if (state.panel !== 'view' || !state.draft) return { page: PAGE_ID, panel: state.panel };
      if (state.fresh?.picking || isAssistant()) return { page: PAGE_ID, panel: state.fresh ? 'new' : 'assistant' };
      const { search: _search, ...definition } = finishedDefinition(comparable(state.draft.definition)), about = { ...definition, layout: normalizedDefinition(state.draft.definition).layout };
      return { page: PAGE_ID, panel: state.fresh ? 'new' : 'view', ...(state.draft.id ? { view_id: state.draft.id } : {}), view_name: text(state.draft.name).slice(0, 160), collection: state.draft.collection,
        ...(JSON.stringify(about).length < 12000 ? { definition: about } : {}), ...(state.search ? { search: state.search.slice(0, 200) } : {}), ...(Number.isInteger(state.result?.total) ? { matching: state.result.total } : {}),
        unsaved_changes: !state.saved?.id || dirty(), editable: state.saved?.editable === true };
    }
    /** A view the assistant shows: a saved one opens; anything else changes what is on screen, and Undo takes it back. */
    async function showFromAssistant(render){
      if (!host.isConnected || !state.meta) return;
      const key = JSON.stringify([render.view_id, render.saved, render.collection, render.definition, render.title]);
      if (key === lastShown) return;
      lastShown = key;
      if (render.view_id) { await reloadViews(); if (viewById(render.view_id)) { openView(render.view_id); loadCounts(); } return; }
      const collection = text(render.collection), title = text(render.title), definition = obj(render.definition);
      if (!arr(state.meta.collections).some((kind) => kind.id === collection)) return;
      if (state.panel !== 'view') { const back = defaultView(); if (back) await openView(back.id); }
      if (state.fresh?.picking || !state.draft) { startFrom({ collection, name: title, definition: { ...definition, origin:'ai' } }); return; }
      if (state.fresh && title) state.fresh.named = true;
      const other = collection !== state.draft.collection;
      changeDraft((def, draft) => {
        const keep = other ? {} : { icon: def.icon, description: def.description, suggestion: def.suggestion, pipeline: def.pipeline };
        for (const k of Object.keys(def)) delete def[k];
        Object.assign(def, { ...Object.fromEntries(Object.entries(keep).filter(([, v]) => v)), ...clone(definition), ...(state.fresh ? { origin:'ai' } : {}) });
        draft.collection = collection;
        if (title) draft.name = title;
      });
      if (other) { state.segment = null; state.picks = {}; renderTaps(); }
      freshChat?.peek();
    }
    const stopAssistant = [
      window.PlatformAssistant?.provideContext?.('crm', screenContext),
      window.PlatformAssistant?.watchTurns?.((phase, message) => { if (phase === 'sent') lastShown = ''; else if (phase === 'done') for (const render of arr(message?.data?.renders)) if (render?.type === 'crm_view') void showFromAssistant(render); }),
      window.PlatformRealtime?.subscribe?.(orgId, 'crm.view.shown', (event) => { const { page, render } = obj(event?.payload); if (page === PAGE_ID && render) void showFromAssistant(obj(render)); })
    ];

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
      if (!dropped.length) return '';
      const note = L('dc_filters_gone', 'Removed: {names}', { names: [...new Set(dropped)].join(', ') });
      toast(note);
      return note;
    }
    function openCommand(){
      const anchor = host.querySelector('.crm-head') || host;
      const items = [
        ...state.views.map((v) => ({ label: v.name, hint: term(collectionInfo(v.collection).term, collectionInfo(v.collection).label), run: () => openView(v.id) })),
        ...(feature('funnel') ? [{ label: term('crm.funnel', 'Funnel'), hint: L('insights', 'Insights'), run: () => openPanel('reports') }] : []),
        { label: L('duplicates', 'Duplicates'), hint: L('insights', 'Insights'), run: () => openPanel('duplicates') },
        ...(state.panel === 'view' && !isAssistant() ? [{ label: L('add_filter', 'Add a filter'), hint: 'F', run: () => openEdit('only') }, { label: term('crm.worklist', 'Work this list'), hint: '', run: () => openWorklist() }] : [])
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

    // ---- Panels: funnel, duplicates ------------------------------------
    function renderPanel(){
      destroyOverview(); destroyMap();
      host.querySelector('.crm-savebar').hidden = true; host.querySelector('.crm-bulkbar').hidden = true;
      const content = host.querySelector('.crm-content');
      content.classList.remove('crm-fill', 'crm-bare');
      content.innerHTML = '<div class="crm-loading"></div>';
      if (state.panel === 'reports') return renderReports(content);
      if (state.panel === 'duplicates') return renderDuplicates(content);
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

    /**
     * The gear: Views' settings (settings.js, docs/architecture/crm.md, "Views settings"), the same pages as in the main
     * Settings. Closing them leaves the view where it was, read again: a source or who gets a lead may have changed.
     */
    let settingsWindow = null;
    function openSettings(page = ''){
      if (aloneView() || settingsWindow || state.meta?.can_share_views !== true) return;
      closeDrawer(false); setRailOpen(false); closePop();
      const opened = settingsWindow = {}, closed = () => { if (settingsWindow === opened) settingsWindow = null; };
      runtime.ensureFiles(['/libraries/apps/crm/settings.js']).then(() => window.FirstMateViewsSettingsLoad()).then((settings) => {
        if (settingsWindow === opened) opened.modal = settings.open(page, { orgId, branchId: text(window.Portal?.branchModules?.currentBranchId?.() || window.__APP?.userBranchId) || 'default', onClose(){ closed(); if (host.isConnected && state.panel === 'view') query({ quiet: true }); } });
      }).catch((error) => { closed(); toast(error?.message || L('settings_missing', 'Settings could not be opened.'), false); });
    }
    /** A link to a page of the settings opens them over the view; the link is spent. The old Automations tab is the Automations app. */
    function settingsLink(route){
      const page = text(route.crmSettings) || (text(route.crmPanel) === 'sources' ? 'sources' : '');
      if (!page && text(route.crmPanel) !== 'settings') return false;
      setTimeout(() => {
        navigation?.replace?.({ tab:'crm', crmPanel:null, crmSettings:null }, { source:'crm-settings', ownedKeys:['crmPanel', 'crmSettings'] });
        if (page === 'automations') openAutomations(); else openSettings(page);
      }, 0);
      return true;
    }

    /** What a lead's drawer says automation did (automation-activity.js), loaded when first needed. */
    let activityPending = null;
    function activityLibrary(){
      if (window.FirstMateCrmAutomationActivity) return Promise.resolve();
      return activityPending ||= loadScript('apps/crm/automation-activity.js').catch((error) => { activityPending = null; throw error; });
    }
    /** A stage's automations: the Automations app (apps/automations/app.js), open where they are. A stage may be named as the rows name it ("<template id>:<stage id>") or by its own id. */
    function openAutomations(target = {}){
      const template = text(target.template_id), stage = text(target.stage_id), own = template && stage.startsWith(`${template}:`) ? stage.slice(template.length + 1) : stage;
      navigation?.navigate?.({ tab:'company_settings', sub:'automations', settingsView:'', settingsEntity: template ? `pipeline:${template}${own ? `:${own}` : ''}` : '' }, { source:'crm-automations', ownedKeys:['sub', 'settingsView', 'settingsEntity'] });
    }
    window.FirstMateCrmAutomations = Object.assign(window.FirstMateCrmAutomations || {}, { open: openAutomations });
    function mountAutomationActivity(record){
      const slot = host.querySelector('.crm-drawer [data-automation-slot]'); if (!slot || !record.project) return;
      activityLibrary().then(() => { if (slot.isConnected) window.FirstMateCrmAutomationActivity.mount(slot, { orgId, projectId: record.project.id, canManage: state.meta?.can_share_views === true, templateId: text(record.row?.scope_template_id), stageId: text(record.row?.stage_id) }); }, () => {});
    }

    boot();
    const unregisterRoute = navigation?.registerHandler?.(`crm:${context.instanceId || 'main'}`, {
      priority: 400,
      apply: (route) => {
        if (route.tab !== 'crm' || !state.meta) return;
        if (settingsLink(route)) return;
        if (text(route.crmPanel) && text(route.crmPanel) !== state.panel) openPanel(text(route.crmPanel));
        else if (text(route.crmView) === 'new') { if (!state.fresh) void openNewView({ history:false }); }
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
    return { destroy(){ endFresh(); stopAssistant.forEach((stop) => stop?.()); roomObserver?.disconnect(); moreObserver?.disconnect(); stackObserver?.disconnect(); contactMade.delete(onContactMade); window.Portal?.mobileHeader?.clear?.(APP_ID); pins()?.editApp?.(APP_ID, false); destroyOverview(); destroyMap(); destroyOwn(); destroyAgentPage(); listActionSurfaces?.destroy(); closeWorklist(); unregisterListHost?.(); document.removeEventListener('fm:list-actions:done', onListAction); unregisterRoute?.(); window.removeEventListener('fm:app-subviews:updated', onSubviews); document.removeEventListener('keydown', onDocumentKey); document.removeEventListener('mousedown', onOutside, true); host.remove(); } };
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
  const STYLE_REV = '20261230-gp792';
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
