/* public/libraries/apps/photos/app.js
 * The Photos app (docs/architecture/feed-views.md, "The Photos app"; GP-776, GP-800): Photos, Activity and Team for
 * everyone, with or without the Views app. A thin host: the saved views of those kinds (crm/views.ts) in the header's
 * picker, the search, the one-tap filters (crm/kinds.js), and the kind's own drawing (view-kinds/). It looks like the
 * Views app because it is drawn with the Views app's styles (crm/crm.css); it has no list, gallery or composer of its own.
 */
(function(){
  'use strict';
  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;
  const APP_ID = 'portal.photos_feed', TAB = 'photos_feed', REFRESH_MS = 45000;
  const NARROW_OFF = { user: null, photosFind: null, photosWhen: null, photosKind: null }, WHEN = { day:'now-1d', week:'now-7d', month:'now-30d', quarter:'now-90d' };
  const SCRIPT_SRC = document.currentScript?.src || '';

  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const clone = (v) => v == null ? v : JSON.parse(JSON.stringify(v));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  /** Words: the feed views' own catalog, and the chips' from the Views app's (they are the same chips). */
  const words = (area) => (key, fallback, values) => {
    const message = globalThis.PlatformLanguage?.text?.(area, key, fallback, values) ?? fallback;
    return values ? String(message).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : message;
  };
  const L = words('feed_views'), chipWords = words('crm');
  const term = (key, fallback) => (key && globalThis.PlatformTerminology?.get?.(key, fallback)) || fallback;
  const api = () => window.PlatformAPI?.crm;
  const pins = () => window.FirstMateLeftColumnPins;
  const chips = () => window.FirstMateCrmKinds;
  const views = () => window.FirstMateViewKinds;
  const navigation = () => window.Portal?.navigation;
  const phone = () => window.matchMedia?.('(max-width: 820px)').matches === true;
  const orgNow = () => text(window.__APP?.userOrgId || window.__APP?.orgId);
  const appName = () => term('photos.portal_tab', 'Photos');

  // ---- Files loaded when they are first needed ---------------------------------------------------------------------
  const loading = new Map();
  function fileUrl(path){
    const version = window.__FM_APP_FILES?.versions?.[`libraries/${path}`];
    const base = SCRIPT_SRC ? SCRIPT_SRC.replace(/apps\/photos\/app\.js(\?.*)?$/, path) : `../libraries/${path}`;
    return version ? `${base}?v=${encodeURIComponent(version)}` : `${base}${SCRIPT_SRC.match(/\?.*$/)?.[0] || ''}`;
  }
  function loadScript(path){
    if (!loading.has(path)) loading.set(path, new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = fileUrl(path); tag.onload = () => resolve(); tag.onerror = () => { loading.delete(path); tag.remove(); reject(new Error(L('load_failed', 'This could not be loaded.'))); };
      document.head.appendChild(tag);
    }));
    return loading.get(path);
  }
  // Pictures go to the edges: no card behind them, unlike the Views app's lists.
  const STYLES = `
/* The shared header's colours as tokens, so it is readable in dark too (crm.css has them as fixed light colours). */
.crm.fm-photos{--crm-bg:var(--fm-bg,#f9fafb);--crm-text:var(--fm-text,#101828);--crm-soft:var(--fm-text-2,#344054);--crm-muted:var(--fm-text-3,#667085);--crm-faint:var(--fm-text-4,#98a2b3);--crm-line:var(--fm-border,#eaecf0);--crm-line-strong:var(--fm-border-strong,#d0d5dd);--crm-hover:var(--fm-hover,#f2f4f7)}
.crm.fm-photos :is(.crm-head>.crm-search,.crm-seg,.crm-rail,.crm-pop,.crm-view-pick:is(:hover,[aria-expanded=true])){background:var(--fm-surface,#fff)}
.crm.fm-photos .crm-rail-item[aria-current=true]{background:var(--fm-surface-3,#fff)}
.crm.fm-photos .crm-search input{background:none!important}
.fm-photos .crm-content{margin:0;border:0;border-radius:0;background:none}.fm-photos .crm-content.crm-fill>.fmvk{flex:1 1 auto}.crm-rail-item .crm-rail-pin.is-delete i{transform:none}.crm-rail-item .crm-rail-pin.is-delete:hover i{color:var(--fm-danger,#b42318)}`;
  function ensureStyles(){
    if (!document.getElementById('fm-photos-styles')) { const tag = document.createElement('style'); tag.id = 'fm-photos-styles'; tag.textContent = STYLES; document.head.appendChild(tag); }
    // The Views app's stylesheet, under its own id: whichever app opens first loads it for both.
    if (document.getElementById('crm-app-styles')) return;
    const link = document.createElement('link');
    link.id = 'crm-app-styles'; link.rel = 'stylesheet'; link.href = fileUrl('apps/crm/crm.css');
    document.head.appendChild(link);
  }

  // ---- The views as left-column pins (left-column-pins.js) ------------------------------------------------------------
  // The list is the organization's data, so the last one read is kept on this device and a pin draws before the app opens.
  const cacheKey = () => `fm:photos:views:${orgNow() || 'default'}:${text(window.__APP?.userId || window.Portal?.currentUser?.id) || 'me'}`;
  let pinnable = (() => { try { return arr(JSON.parse(localStorage.getItem(cacheKey()) || '[]')); } catch { return []; } })();
  function declareViews(list){
    const next = list.map((v) => ({ id: v.id, title: v.name, icon: iconOf(v) }));
    if (!same(next, pinnable)) {
      pinnable = next;
      try { localStorage.setItem(cacheKey(), JSON.stringify(next)); } catch { /* the pins draw once the app opens */ }
      pins()?.refresh?.();
    }
    pins()?.declared?.(APP_ID);
  }
  window.AppChrome?.registerSubtabs?.(APP_ID, { param:'photosView', icon:'fa-images', items: () => pinnable });

  /**
   * The views this person has here: the saved views of the kinds that live in this app, and for a kind with none but
   * their own, the kind itself as it starts (its id is the kind's). Views read rows through the kind, so what each shows is checked there.
   */
  function listViews(meta, saved){
    const kinds = arr(meta?.collections).filter((c) => c.app === APP_ID), rank = new Map(kinds.map((kind, i) => [kind.id, i]));
    const list = arr(saved).filter((v) => rank.has(v.collection) && !v.hidden);
    for (const kind of kinds) if (!list.some((v) => v.collection === kind.id && (v.preset_key || v.visibility !== 'private'))) list.push({ id: kind.id, name: term(kind.term, kind.label), collection: kind.id, definition: { layout: arr(kind.usual_layouts)[0], ...clone(kind.start || {}) }, start: true });
    const place = (v) => rank.get(v.collection);
    return { kinds, views: list.map((v, i) => [v, i]).sort(([a, i], [b, j]) => (a.start || a.preset_key ? 0 : 1) - (b.start || b.preset_key ? 0 : 1) || place(a) - place(b) || i - j).map(([v]) => v) };
  }
  let iconOf = (view) => text(view?.definition?.icon) || ({ photos:'fa-images', activity:'fa-bolt', team:'fa-users' })[view?.collection] || 'fa-images';
  // A pin of a view this device has not seen yet: read the views once.
  if (arr(pins()?.pinnedKeys?.()).some((key) => key.startsWith(`${APP_ID}:`) && !pinnable.some((v) => `${APP_ID}:${v.id.toLowerCase()}` === key)) && orgNow()) {
    Promise.all([api()?.meta?.(orgNow()), api()?.views?.(orgNow())]).then(([meta, saved]) => { if (meta && saved) declareViews(listViews(meta, saved.views).views); }, () => {});
  }

  /** The app on screen, for the ones who ask it to show something (a person's photos, the assistant). */
  let shown = null, asked = null;

  function mount(context = {}){
    const root = context.roots?.main || context.root;
    if (!root) return {};
    const orgId = context.orgId || orgNow();
    ensureStyles();
    const host = document.createElement('div');
    host.className = 'crm fm-photos'; host.dataset.photosApp = '';
    root.replaceChildren(host);
    const state = { meta: null, kinds: [], views: [], view: null, definition: null, segment: '', picks: {}, search: '', fields: [], counts: null, pop: null, error: null };
    let own = null, dead = false, searchTimer = 0;

    const byId = (id) => { const wanted = text(id).toLowerCase(); return wanted ? state.views.find((v) => v.id.toLowerCase() === wanted) || state.views.find((v) => v.collection === wanted) || null : null; };
    const kindOf = (view = state.view) => state.kinds.find((k) => k.id === view?.collection) || {};
    const alone = (route) => { const id = pins()?.standalone?.(APP_ID, route); return id ? byId(id) : null; };
    const first = () => { const out = alone() ? new Set() : pins()?.pinnedOut?.(APP_ID) || new Set(); return state.views.find((v) => !out.has(v.id.toLowerCase())) || state.views[0] || null; };
    const toast = (message, ok = true) => window.PlatformUI?.showToast?.(ok ? L('place_done', 'Done') : L('place_not_done', 'Not done'), message, ok);

    // ---- What is on screen ---------------------------------------------------------------------------------------
    const segments = () => arr(state.definition?.segments);
    /** The view's own filter with the tapped chip and the picked values: one filter, never a change to save. */
    function filterNow(){
      const base = state.definition?.filter || { match:'all', rules:[] }, tapped = segments().find((s) => s.id === state.segment)?.filter;
      const flat = (filter) => !filter ? [] : filter.match === 'any' ? [filter] : arr(filter.rules);
      return { match:'all', rules: [...flat(base), ...flat(tapped), ...(chips()?.pickRules(state.picks, state.fields) || [])] };
    }
    const definitionNow = () => {
      const { segments: _s, segment: _g, ...rest } = state.definition || {};
      return { ...rest, filter: filterNow(), tiles: { ...(rest.tiles || {}), size: chips()?.tileSize(state.view?.id, state.definition) || 3 } };
    };
    const layouts = () => { const all = arr(kindOf().own_layouts), offered = arr(state.definition?.layouts); return all.filter((l) => offered.length ? offered.includes(l.id) : arr(kindOf().usual_layouts).includes(l.id)); };
    function kindHost(tools){
      const kind = state.view.collection;
      return {
        orgId, kind, surface:'app', scope:{}, canChange:true, term, tools,
        // The view's own chips stand in the row of filters.
        chips: { get node(){ return host.querySelector('[data-view-chips]'); }, changed: renderTaps },
        definition: definitionNow, search: () => state.search,
        change(mutate){
          const next = definitionNow(), before = clone(next); mutate(next);
          if (next.tiles?.size !== before.tiles.size) chips()?.setTileSize(state.view.id, next.tiles.size);
          if (next.layout && next.layout !== before.layout) state.definition = { ...state.definition, layout: next.layout };
          if (!same(next.filter, before.filter)) state.definition = { ...state.definition, filter: next.filter };
          renderHeader(); own?.handle.update();
        },
        async read(more = {}){
          const { filter, sort } = definitionNow();
          const page = await api().kindQuery(orgId, kind, { definition: { filter, sort: arr(sort) }, search: state.search, scope: {}, ...more });
          if (dead || state.view?.collection !== kind) return page;
          if (page.fields) state.fields = page.fields;
          if (page.segments) state.counts = page.segments;
          if (page.fields || page.segments) { renderTaps(); usePending(); }
          return page;
        },
        /** What was asked for from outside: the post to open (team.js), a draft the person sends. Used once. */
        ...(state.given || {}),
        open: {
          project: (id, tab) => openProject(id, tab),
          // The photos view opens its own photos (it knows their tiles and keeps the address); this is for the other two.
          ...(kind === 'photos' ? {} : { photo: (id, items, more) => window.FirstMatePhotoViewer?.open?.({ orgId, id, items: arr(items), more, changed: () => own?.handle.refresh(),
            tile: (one) => host.querySelector('.crm-content')?.querySelector(`[data-photo="${CSS.escape(String(one))}"]`), openProject: (project) => openProject(project?.id, 'photos') }) })
        }
      };
    }
    /** The project's window; the page knows how to open it from its id. */
    function openProject(id, tab){
      const project = text(id); if (!project) return;
      const openIt = window.Portal?.modules?.request?.openProject;
      if (openIt) openIt({ id: project }, tab ? { tab } : {});
      else window.dispatchEvent(new CustomEvent('fm:projects:open', { detail:{ project:{ id: project }, ...(tab ? { tab } : {}) } }));
    }

    // ---- Shell -----------------------------------------------------------------------------------------------------
    function shell(){
      host.innerHTML = `
        <aside class="crm-rail" id="photos-views-menu" aria-label="${esc(appName())}"></aside>
        <section class="crm-main">
          <header class="crm-head" data-app-header>
            <div class="crm-head-title"></div>
            <label class="crm-search"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-search enterkeyhint="search"></label>
            <div class="crm-head-actions"><span class="crm-kind-tools" data-kind-tools></span><span class="crm-kind-tools" data-layouts></span></div>
          </header>
          <div class="crm-taps" hidden><div data-taps style="display:contents"></div><div data-view-chips style="display:contents"></div></div>
          <div class="crm-content crm-fill" tabindex="-1"></div>
        </section>`;
    }
    function renderHeader(){
      if (!state.view) return;
      const name = state.view.name, icon = iconOf(state.view), open = host.classList.contains('rail-open');
      const slot = host.querySelector('.crm-head-title');
      const drag = state.view && !alone() ? ` data-app-subview="${esc(`${APP_ID}:${state.view.id.toLowerCase()}`)}"` : '';
      const title = `<div class="crm-title"><h2><button type="button" class="crm-view-pick" data-rail-toggle${drag} aria-haspopup="true" aria-controls="photos-views-menu" aria-expanded="${open}" title="${esc(name)}">
        <span class="crm-pick-icon" aria-hidden="true"><i class="fas ${esc(icon)}"></i></span><span class="crm-pick-text"><span class="crm-pick-line"><span class="crm-pick-name">${esc(name)}</span></span></span>
        <i class="fas fa-chevron-down crm-pick-caret" aria-hidden="true"></i></button></h2></div>`;
      if (slot.dataset.html !== title) { slot.dataset.html = title; slot.innerHTML = title; }
      // On a phone the top bar is the picker (GP-710), so the header is the search and the buttons.
      const bar = window.Portal?.mobileHeader;
      slot.toggleAttribute('data-fm-page-title', !!bar?.set);
      bar?.set?.(APP_ID, { title: name, icon, menu: () => { if (host.isConnected) setRail(!host.classList.contains('rail-open')); }, expanded: open });
      const input = host.querySelector('[data-search]'), hint = chipWords('search_in_view', 'Search {name}', { name });
      if (input.placeholder !== hint) { input.placeholder = hint; input.setAttribute('aria-label', hint); }
      if (document.activeElement !== input && input.value !== state.search) input.value = state.search;
      const list = layouts(), at = definitionNow().layout, spot = host.querySelector('[data-layouts]');
      const seg = list.length < 2 ? '' : `<div class="crm-seg" role="group" aria-label="${esc(chipWords('layout', 'Layout'))}">${list.map((l) => `<button type="button" data-layout="${esc(l.id)}" aria-pressed="${l.id === at}" title="${esc(l.label)}" aria-label="${esc(l.label)}"><i class="fas ${esc(l.icon)}" aria-hidden="true"></i><span>${esc(l.label)}</span></button>`).join('')}</div>`;
      if (spot.dataset.html !== seg) { spot.dataset.html = seg; if (window.PlatformUI?.patchChildren && spot.childElementCount) window.PlatformUI.patchChildren(spot, seg); else spot.innerHTML = seg; }
    }
    function renderTaps(){
      const line = host.querySelector('.crm-taps'), row = line?.querySelector('[data-taps]'); if (!row || !state.view) return;
      const html = chips()?.tapsHtml({ definition: state.definition, segment: state.segment, counts: state.counts, fields: state.fields, kind: kindOf(), picks: state.picks, L: chipWords, term }) || '';
      const none = !html && !line.querySelector('[data-view-chips]').childElementCount;
      if (line.hidden !== none) line.hidden = none;
      if (row.dataset.html === html) return;
      row.dataset.html = html;
      if (row.childElementCount && window.PlatformUI?.patchChildren) window.PlatformUI.patchChildren(row, html); else row.innerHTML = html;
    }
    /** The menu of views: each with its pin; what is tapped or searched for now can be kept as a view of one's own. */
    function renderRail(){
      const rail = host.querySelector('.crm-rail'); if (!rail) return;
      const focused = rail.contains(document.activeElement) ? document.activeElement.dataset : null;
      const left = new Set(arr(pins()?.pinnedKeys?.())), canPin = typeof pins()?.setPinned === 'function';
      const pin = (v) => {
        if (!canPin) return '';
        const on = left.has(`${APP_ID}:${v.id.toLowerCase()}`), label = on ? chipWords('unpin_left', 'Take off the left column') : chipWords('pin_left', 'Pin to the left column');
        return `<span class="crm-rail-pin${on ? ' is-on' : ''}" role="button" tabindex="0" data-pin-view="${esc(v.id)}" aria-pressed="${on}" aria-label="${esc(label)}" title="${esc(label)}"><i class="fas fa-thumbtack" aria-hidden="true"></i></span>`;
      };
      const mine = (v) => v.editable && v.visibility === 'private', gone = chipWords('delete_view', 'Delete view');
      const item = (v) => `<button type="button" class="crm-rail-item" data-open-view="${esc(v.id)}" data-app-subview="${esc(`${APP_ID}:${v.id.toLowerCase()}`)}" aria-current="${v.id === state.view?.id}"><i class="fas ${esc(iconOf(v))}" aria-hidden="true"></i><span class="crm-rail-name">${esc(v.name)}</span>${mine(v) ? `<span class="crm-rail-pin is-delete" role="button" tabindex="0" data-delete-view="${esc(v.id)}" aria-label="${esc(gone)}" title="${esc(gone)}"><i class="fas fa-trash" aria-hidden="true"></i></span>` : ''}${pin(v)}</button>`;
      const html = `<div class="crm-rail-head"><h1>${esc(appName())}</h1><button type="button" class="crm-btn icon ghost crm-rail-close" data-rail-toggle aria-label="${esc(chipWords('close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>
        <div class="crm-rail-scroll">${state.views.map(item).join('')}${changed() ? `<button type="button" class="crm-rail-item crm-rail-add" data-keep-view><i class="fas fa-plus" aria-hidden="true"></i><span class="crm-rail-name">${esc(L('place_keep_view', 'Save as a view'))}</span></button>` : ''}${window.Portal?.PhotoFeed?.openTrash && window.Portal?.util?.hasPerm?.('manage_projects') !== false ? `<button type="button" class="crm-rail-item crm-rail-add" data-open-trash aria-haspopup="dialog"><i class="fas fa-trash" aria-hidden="true"></i><span class="crm-rail-name">${esc(L('photos_trash', 'Trash'))}</span></button>` : ''}</div>`;
      if (rail.dataset.html === html) return;
      rail.dataset.html = html; rail.innerHTML = html;
      if (focused) (focused.openView && rail.querySelector(`[data-open-view="${CSS.escape(focused.openView)}"]`) || focused.pinView && rail.querySelector(`[data-pin-view="${CSS.escape(focused.pinView)}"]`))?.focus({ preventScroll:true });
    }
    const changed = () => !!(state.segment || state.search || Object.keys(state.picks).length || (state.view && !same(state.definition?.filter, state.view.definition?.filter)));

    // ---- The view --------------------------------------------------------------------------------------------------
    function drop(){ const gone = own; own = null; try { gone?.handle?.destroy(); } catch { /* already gone */ } }
    async function draw(){
      const content = host.querySelector('.crm-content'), view = state.view, kind = kindOf(view);
      if (!views()?.has(view.collection)) {
        drop(); content.innerHTML = '<div class="crm-loading"></div>';
        try { await loadScript(kind.client); } catch (error) { if (state.view === view && !dead) failed(content, error); return; }
        if (dead || state.view !== view) return;
      }
      if (own?.key === view.id) { own.handle.update(); return; }
      drop();
      const tools = host.querySelector('[data-kind-tools]'); tools.replaceChildren();
      own = { key: view.id, handle: views().mount(content, kindHost(tools)) };
      state.given = null;
    }
    function failed(node, error){
      node.innerHTML = `<div class="crm-empty"><h3>${esc(error?.message || L('load_failed', 'This could not be loaded.'))}</h3><button type="button" class="crm-btn" data-retry>${esc(chipWords('try_again', 'Try again'))}</button></div>`;
    }
    /** Opens a view; `given` is what the renderer is handed once (a post to open, a draft). */
    function open(view, { history = true, picks = {}, search, segment = '', given = null } = {}){
      if (!view || dead) return;
      const again = state.view?.id === view.id && !given;
      closePop(); setRail(false);
      state.view = view; state.definition = clone(view.definition || {}); state.segment = segment || text(view.definition?.segment); state.picks = picks; state.search = search ?? text(view.definition?.search); state.given = given;
      if (!again) { state.fields = []; state.counts = null; drop(); }
      renderHeader(); renderTaps(); renderRail(); void draw();
      if (history && !navigation()?.applying) {
        const key = `${APP_ID}:${view.id.toLowerCase()}`;
        followed = '';
        const patch = { tab: TAB, photosView: view.id, ...NARROW_OFF, feedPost: null, ...(alone() || navigation()?.read?.()?.pinnedView ? { pinnedView: pins()?.isPinned?.(key) ? key : null } : {}) };
        navigation()?.push?.(patch, { source:'photos-view', ownedKeys: Object.keys(patch) });
      }
    }
    const requery = () => { renderTaps(); renderRail(); own?.handle.update(); };

    // ---- Asked for from outside ------------------------------------------------------------------------------------
    /** A person's photos or what they did, a post, a search, a filter: what a link, another app or the assistant asks to see. */
    function show(what = {}, history = true){
      const kind = text(what.kind) || (what.post || what.draft ? 'team' : ''), view = byId(what.view) || byId(kind) || state.view || first();
      if (!view) return false;
      const picks = { ...(what.picks || {}) };
      if (text(what.person)) picks[view.collection === 'activity' ? 'actor_id' : view.collection === 'team' ? 'author_id' : 'person_id'] = [text(what.person)];
      const given = what.post ? { post: text(what.post) } : what.draft ? { draft: what.draft } : null;
      // A pick is read as a rule once the view's fields are here (they say what kind of value it is).
      const known = !Object.keys(picks).length || state.view?.collection === view.collection && state.fields.length;
      state.pending = known ? null : picks;
      open(view, { history, picks: known ? picks : {}, search: what.search === undefined ? '' : text(what.search), segment: text(what.segment), given });
      if (what.filter) { state.definition = { ...state.definition, filter: clone(what.filter) }; requery(); }
      if (what.size) { chips()?.setTileSize(view.id, Number(what.size)); own?.handle.update(); }
      return true;
    }
    function usePending(){ if (!state.pending || !state.fields.length) return; const picks = state.pending; state.pending = null; setTimeout(() => { if (dead) return; state.picks = picks; requery(); }, 0); }
    /** What the address can narrow a view to, for a link and for the assistant: it lands in the search box and the filters, where it can be taken off. */
    /** The address: this app's own parameters, and the links the Feed made before it (a person, a photo: the view opens that one itself). */
    function fromRoute(route = {}){
      const kind = text(route.userTab) === 'activity' ? 'activity' : text(route.feedDensity) === 'posts' ? 'team' : '';
      if (route.feedPost) return { post: route.feedPost };
      if (Object.keys(NARROW_OFF).some((key) => text(route[key]))) {
        const picks = { ...(WHEN[text(route.photosWhen)] ? { at: [WHEN[route.photosWhen]] } : {}), ...(['photo', 'video'].includes(text(route.photosKind)) ? { kind: [route.photosKind] } : {}) };
        return { kind: kind || byId(route.photosView)?.collection || 'photos', ...(text(route.user) ? { person: route.user } : {}), ...(text(route.photosFind) ? { search: route.photosFind } : {}), ...(Object.keys(picks).length ? { picks } : {}) };
      }
      if (route.photo && route.photoScope === 'feed' && !route.photosView) return { kind:'photos' };
      return kind ? { kind } : null;
    }
    const OLD = ['feedDensity', 'feedShown', 'feedListOrganize', 'mediaTags', 'userTab'];
    let followed = '';
    function follow(route){
      const what = fromRoute(route), asks = what ? JSON.stringify([what, text(route.photosView)]) : '';
      if (!asks) { followed = ''; return false; }
      if (asks === followed) return true;
      followed = asks;
      if (!show({ ...(text(route.photosView) ? { view: route.photosView } : {}), ...what }, false)) return false;
      // The address then says the same in this app's own words, so Back and a reload keep it.
      const fromFeed = text(route.photoScope) === 'feed';
      if (fromFeed || OLD.some((key) => text(route[key]))) {
        followed = JSON.stringify([{ ...what, kind: state.view.collection }, state.view.id]);
        navigation()?.replace?.({ ...Object.fromEntries(OLD.map((key) => [key, null])), ...(fromFeed ? { photoScope: null } : {}), tab: TAB, photosView: state.view.id }, { source:'photos-link', ownedKeys: [...OLD, 'photoScope', 'photosView'] });
      }
      return true;
    }
    /** Another person, or everyone again: the address no longer names the one a link asked for. */
    function forgetLink(){ if (followed) { followed = ''; navigation()?.replace?.({ ...NARROW_OFF, feedPost: null }, { source:'photos-view', ownedKeys:[...Object.keys(NARROW_OFF), 'feedPost'] }); } }

    // ---- Menus -----------------------------------------------------------------------------------------------------
    function setRail(open){
      if (open === host.classList.contains('rail-open')) return;
      if (open) {
        closePop(); renderRail();
        const pick = host.querySelector('.crm-view-pick');
        if (pick && !phone()) {
          const a = pick.getBoundingClientRect(), h = host.getBoundingClientRect();
          host.style.setProperty('--crm-rail-top', `${Math.round(a.bottom - h.top + 6)}px`);
          host.style.setProperty('--crm-rail-left', `${Math.round(Math.max(12, a.left - h.left))}px`);
        }
      }
      host.classList.toggle('rail-open', open);
      pins()?.editApp?.(APP_ID, open && !phone());
      host.querySelector('.crm-view-pick')?.setAttribute('aria-expanded', String(open));
      window.Portal?.mobileHeader?.set?.(APP_ID, { expanded: open });
      if (open && !phone()) (host.querySelector('.crm-rail-item[aria-current="true"]') || host.querySelector('.crm-rail-item'))?.focus({ preventScroll:true });
    }
    function closePop(){ const pop = state.pop; state.pop = null; pop?.el.remove(); pop?.anchor.setAttribute?.('aria-expanded', 'false'); }
    function openPick(anchor, key){
      if (state.pop?.key === key) return closePop();
      closePop();
      const field = state.fields.find((f) => f.key === key); if (!field) return;
      const el = document.createElement('div');
      el.className = 'crm-pop'; el.setAttribute('role', 'menu'); el.innerHTML = chips().pickHtml(field, state.picks, { L: chipWords, term });
      host.prepend(el); state.pop = { el, anchor, key };
      const a = anchor.getBoundingClientRect(), h = host.getBoundingClientRect(), width = Math.min(240, h.width - 24);
      el.style.width = `${width}px`; el.style.left = `${Math.max(12, Math.min(a.left - h.left, h.width - width - 12))}px`; el.style.top = `${a.bottom - h.top + 6}px`;
      anchor.setAttribute('aria-expanded', 'true');
      if (!phone()) el.querySelector('input, button')?.focus({ preventScroll:true });
      el.addEventListener('input', (event) => { if (!event.target.matches('[data-tap-search]')) return; const q = text(event.target.value).toLowerCase(); el.querySelectorAll('[data-tap-value]').forEach((b) => { b.hidden = !!q && !b.textContent.toLowerCase().includes(q); }); });
      el.addEventListener('click', (event) => {
        const b = event.target.closest('[data-tap-value]'); if (!b) return;
        state.picks = chips().togglePick(state.picks, field, b.dataset.tapValue);
        const on = new Set(arr(state.picks[key]));
        el.querySelectorAll('[data-tap-value]').forEach((o) => o.setAttribute('aria-checked', String(on.has(o.dataset.tapValue))));
        forgetLink(); requery();
        if (['date', 'bool'].includes(field.type)) closePop();
      });
    }
    async function pinView(id){
      const key = `${APP_ID}:${id.toLowerCase()}`, on = !!pins()?.isPinned?.(key);
      // Pinning the view on screen keeps it on screen: the address names it.
      if (!on && state.view?.id === id && !navigation()?.applying) navigation()?.replace?.({ tab: TAB, photosView: id }, { source:'photos-view', ownedKeys:['photosView'] });
      const done = pins().setPinned(key, !on); renderRail();
      try { await done; } catch { toast(L('place_not_saved', 'That could not be saved. Try again.'), false); }
      renderRail();
    }
    async function keepView(){
      const name = text(await window.PlatformUI?.prompt?.(L('place_name_view', 'Name'), '', { title: L('place_keep_view', 'Save as a view') }));
      if (!name) return;
      const definition = { ...definitionNow(), ...(state.search ? { search: state.search } : {}), ...(state.definition.quick ? { quick: state.definition.quick } : {}) };
      try { const { view } = await api().createView(orgId, { name, collection: state.view.collection, definition, visibility:'private' }); await readViews(); open(byId(view.id)); }
      catch (error) { toast(error?.message || L('place_not_saved', 'That could not be saved. Try again.'), false); }
    }
    async function deleteView(id){
      const view = byId(id); if (!view) return;
      if (!await window.PlatformUI?.confirm?.(chipWords('delete_confirm', 'Delete "{name}" for everyone who sees it?', { name: view.name }), { danger:true, okLabel: chipWords('delete', 'Delete') })) return;
      try { await api().deleteView(orgId, id); await readViews(); if (state.view?.id === id) open(first()); else renderRail(); }
      catch (error) { toast(error?.message || L('place_not_saved', 'That could not be saved. Try again.'), false); }
    }

    // ---- Events ----------------------------------------------------------------------------------------------------
    host.addEventListener('click', (event) => {
      if (host.classList.contains('rail-open') && !event.target.closest('.crm-rail, [data-rail-toggle]')) setRail(false);
      const t = event.target.closest('[data-pin-view], [data-delete-view], button'); if (!t) return;
      const d = t.dataset;
      if (d.pinView) return void pinView(d.pinView);
      if (d.deleteView) return void deleteView(d.deleteView);
      if (d.railToggle !== undefined) return setRail(!host.classList.contains('rail-open'));
      if (d.openView) { const view = byId(d.openView); if (view?.id === state.view?.id && !changed()) return setRail(false); return open(view); }
      if (d.openTrash !== undefined) { setRail(false); return void window.Portal.PhotoFeed.openTrash(); }
      if (d.keepView !== undefined) { setRail(false); return void keepView(); }
      if (d.retry !== undefined) return state.meta ? void draw() : void boot();
      if (d.layout) { state.definition = { ...state.definition, layout: d.layout }; renderHeader(); own?.handle.update(); return; }
      if (d.segment !== undefined) { state.segment = d.segment === state.segment ? '' : d.segment; requery(); return; }
      if (d.quick !== undefined) return openPick(t, d.quick);
    });
    host.addEventListener('input', (event) => {
      if (!event.target.matches('[data-search]')) return;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { state.search = text(event.target.value); forgetLink(); renderRail(); own?.handle.update(); }, 240);
    });
    host.addEventListener('keydown', (event) => {
      const t = event.target;
      if (event.key === 'Escape') { if (state.pop) { const { anchor } = state.pop; closePop(); anchor.focus?.({ preventScroll:true }); event.stopPropagation(); } else if (host.classList.contains('rail-open')) { setRail(false); host.querySelector('.crm-view-pick')?.focus({ preventScroll:true }); event.stopPropagation(); } return; }
      if (['Enter', ' '].includes(event.key) && t.matches?.('[data-pin-view], [data-delete-view]')) { event.preventDefault(); event.stopPropagation(); t.click(); return; }
      const list = t.closest?.('.crm-rail') || t.matches?.('.crm-view-pick') && host.classList.contains('rail-open') ? [...host.querySelectorAll('.crm-rail-item')] : t.closest?.('.crm-pop') ? [...t.closest('.crm-pop').querySelectorAll('[data-tap-value]:not([hidden])')] : null;
      if (!list?.length || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      list[(list.indexOf(t) + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length].focus();
    });
    const onOutside = (event) => {
      if (host.classList.contains('rail-open') && !host.contains(event.target) && !event.target.closest?.('.fm-link-subview.is-pin-editable, #mobTabHeading.is-menu')) setRail(false);
      if (state.pop && !state.pop.el.contains(event.target) && !state.pop.anchor.contains(event.target)) closePop();
    };
    const onSlash = (event) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || !host.getClientRects().length || event.target.closest?.('input, textarea, select, [contenteditable]')) return;
      event.preventDefault(); host.querySelector('[data-search]')?.focus();
    };
    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('keydown', onSlash);

    // ---- Start and follow --------------------------------------------------------------------------------------------
    async function readViews(){
      const saved = await api().views(orgId), found = listViews(state.meta, saved.views);
      state.kinds = found.kinds; state.views = found.views; declareViews(state.views);
      if (state.view) state.view = byId(state.view.id) || state.view;
    }
    async function boot(){
      host.innerHTML = '<div class="crm-loading"></div>';
      try {
        const [meta] = await Promise.all([api().meta(orgId), views() ? null : loadScript('view-kinds/view-kinds.js'), chips() ? null : loadScript('apps/crm/kinds.js'), window.PlatformLanguage?.ensure?.(['feed_views', 'crm'])]);
        state.meta = meta; await readViews();
      } catch (error) { if (!dead) failed(host, error); return; }
      if (dead) return;
      const route = navigation()?.read?.() || {}, pinned = alone(route);
      if (!state.views.length) { host.innerHTML = `<div class="crm-empty"><h3>${esc(L('place_nothing', 'Nothing to show here'))}</h3></div>`; return; }
      shell();
      if (asked) { const what = asked; asked = null; show(what); return; }
      if (follow(route)) return;
      open(pinned || byId(route.photosView) || first(), { history:false });
      // The address names the view from the start, so Back returns to it.
      if (!pinned && text(route.tab) === TAB && text(route.photosView) !== state.view.id) navigation()?.replace?.({ tab: TAB, photosView: state.view.id }, { source:'photos-view', ownedKeys:['photosView'] });
    }
    void boot();
    const poll = window.PlatformAttention?.every?.(REFRESH_MS, () => { if (host.getClientRects().length) return own?.handle.refresh(); });
    // A photo edited, renamed or added elsewhere shows at once.
    const changedPhoto = ['fm:media-photo-edited', 'fm:media-video-saved', 'fm:media-renamed', 'fm:media-markup-saved'], onPhoto = () => { if (state.view?.collection === 'photos') own?.handle.refresh(); };
    changedPhoto.forEach((name) => window.addEventListener(name, onPhoto));
    // Team turned off or on in its settings: its view goes or comes back here too.
    const onTeam = async () => {
      if (!state.meta || dead) return;
      try { state.meta = await api().meta(orgId); await readViews(); } catch { return; }
      if (dead) return;
      if (!state.view || !state.views.length) return void boot();
      if (!byId(state.view.id)) { open(first(), { history:false }); if (text(navigation()?.read?.()?.tab) === TAB) navigation()?.replace?.({ tab: TAB, photosView: state.view.id, feedPost: null }, { source:'photos-view', ownedKeys:['photosView', 'feedPost'] }); } else { renderRail(); renderHeader(); }
    };
    window.addEventListener('fm:team-settings-saved', onTeam);
    const offRoute = navigation()?.registerHandler?.(`photos-app:${context.instanceId || 'main'}`, {
      priority: 400,
      apply(route){
        if (route.tab !== TAB || !state.views.length || dead) return;
        if (follow(route)) return;
        const wanted = alone(route) || byId(route.photosView);
        if (wanted && wanted.id !== state.view?.id) open(wanted, { history:false });
      }
    });
    // Pinned, unpinned, or opened from its pin: that view alone, else the menu with the change.
    const onSubviews = () => {
      if (!state.view || !host.isConnected) return;
      const one = alone();
      if (one && one.id !== state.view.id) return open(one, { history:false });
      renderRail(); renderHeader();
    };
    window.addEventListener('fm:app-subviews:updated', onSubviews);
    // ---- The assistant beside this app ---------------------------------------------------------------------------------
    // It is the Views app's own contract (crm/assistant.ts): the view on screen goes with every message as ui_context.crm,
    // and crm_show and crm_save_view change it here at once. Nothing is saved that the person did not ask to save.
    const PAGE_ID = `photos-${Math.random().toString(36).slice(2, 12)}`;
    let lastShown = '';
    const onScreen = () => !dead && host.isConnected && host.getClientRects().length > 0 && !!state.view;
    function screenContext(){
      if (!onScreen()) return undefined;
      const { quick: _q, icon: _i, ...rest } = definitionNow(), definition = { ...rest, segments: segments() };
      return { page: PAGE_ID, panel:'view', ...(state.view.start ? {} : { view_id: state.view.id }), view_name: text(state.view.name).slice(0, 160), collection: state.view.collection,
        ...(JSON.stringify(definition).length < 12000 ? { definition } : {}), ...(state.search ? { search: state.search.slice(0, 200) } : {}), unsaved_changes: changed(), editable: state.view.editable === true };
    }
    async function showFromAssistant(render){
      if (!onScreen() || !render) return;
      const key = JSON.stringify([render.view_id, render.saved, render.collection, render.definition, render.title]);
      if (key === lastShown) return;
      lastShown = key;
      if (render.view_id) { await readViews(); const saved = byId(render.view_id); if (saved && !dead) open(saved); return; }
      const view = byId(render.collection), definition = render.definition;
      if (!view || !definition || typeof definition !== 'object') return;
      // The open view changes in place; a view of another kind is that kind's own, with what was asked.
      const target = state.view.collection === view.collection ? state.view : view;
      open(target, { search: text(definition.search) });
      state.definition = { ...state.definition, ...clone(definition) };
      if (definition.tiles?.size) chips()?.setTileSize(target.id, Number(definition.tiles.size));
      renderHeader(); requery();
    }
    const release = [
      window.PlatformAssistant?.provideContext?.('crm', screenContext),
      window.PlatformAssistant?.watchTurns?.((phase, message) => { if (phase === 'sent') lastShown = ''; else if (phase === 'done') for (const render of arr(message?.data?.renders)) if (render?.type === 'crm_view') void showFromAssistant(render); }),
      window.PlatformRealtime?.subscribe?.(orgId, 'crm.view.shown', (event) => { const { page, render } = event?.payload || {}; if (page === PAGE_ID) void showFromAssistant(render); }),
      // Which kind is open decides the suggested questions (config library guided_tab_faqs/portal.photos_feed).
      window.Portal?.assistantContext?.set?.(APP_ID, () => ({ kind: text(state.view?.collection), view_name: text(state.view?.name) }))
    ];
    const self = { show, refresh: () => own?.handle.refresh(), reload: async () => { if (!state.meta) return; await readViews(); renderRail(); renderHeader(); }, context: () => ({ view_id: state.view?.start ? '' : text(state.view?.id), kind: text(state.view?.collection), name: text(state.view?.name), search: state.search, filter: filterNow() }) };
    shown = self;
    return {
      destroy(){
        dead = true; if (shown === self) shown = null;
        clearTimeout(searchTimer); poll?.stop(); drop(); for (const stop of release) if (typeof stop === 'function') stop(); closePop(); offRoute?.();
        changedPhoto.forEach((name) => window.removeEventListener(name, onPhoto));
        window.removeEventListener('fm:app-subviews:updated', onSubviews); window.removeEventListener('fm:team-settings-saved', onTeam);
        document.removeEventListener('mousedown', onOutside, true); document.removeEventListener('keydown', onSlash);
        window.Portal?.mobileHeader?.clear?.(APP_ID); pins()?.editApp?.(APP_ID, false); host.remove();
      }
    };
  }

  /**
   * Show something in the Photos app from anywhere: { kind: 'photos' | 'activity' | 'team', view, person, search, filter,
   * post, draft }. Opens the app when it is not on screen.
   */
  window.FirstMatePhotosApp = {
    open(what = {}){
      const active = text(navigation()?.read?.()?.tab) === TAB;
      if (shown && active) return shown.show(what);
      if (shown) { const target = shown; navigation()?.navigate?.({ tab: TAB }, { source:'photos-open', ownedKeys:['tab'] }); return target.show(what); }
      asked = what; navigation()?.navigate?.({ tab: TAB }, { source:'photos-open', ownedKeys:['tab'] });
      return true;
    },
    reload: () => shown?.reload(),
    context: () => shown?.context() || null
  };

  runtime.registerApp({
    id: APP_ID, package:'photos', kind:'portal_tab', title: appName(), label: appName(), icon:'fa-images',
    surfaces:['portal_tab'], regions:['main'], visible:true, fullBleed:true, access:{ capability:'platform.photos_feed' }, mount
  });
})();
