/**
 * Photos, Activity and Team on a dashboard and in a conversation (docs/architecture/feed-views.md, "Widgets"; GP-800): the
 * kinds pool.json declares for the family `feed`. Each is the kind's own renderer (view-kinds.js) with `surface: 'widget'`,
 * given what the dashboard is about: a project, a contact, a period, a person. A Photos tile shows as many whole rows as
 * fit (`host.fill`, photos.js); Activity and Team scroll inside theirs.
 *
 * A widget's options: view_id (a saved view, or none for all), size (1 to 5, Photos), filter and search (what the assistant
 * found, crm/kinds/publication.ts), draft (Team: { text, project_id, media_ids } to send, never sent by itself).
 */
(function(){
  'use strict';
  const D = window.FirstMateDashboard, V = window.FirstMateViewKinds;
  if (!D?.pool || !V) return;
  const { text, arr, L } = V;
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const APP = 'portal.photos_feed', REFRESH_MS = 60000, NATURAL = 380;

  const STYLES = `
.fmd-tile .fmd-body.fmv-tile{padding:0 12px 12px;display:flex;flex-direction:column;overflow:hidden}
.fmv-tile>.fmvk{flex:1 1 auto;font-size:14px;--vk-back:var(--fm-surface,#fff)}
.fmv-tile>.fmvk>.fmvk-scroll{padding:0}
.fmv-tile>.fmvk-photos>.fmvk-scroll{overflow:hidden}
.fmv-tile>.fmvk-photos .vkp-row:last-child{margin-bottom:0}
.fmv-tile .fmvk-empty{min-height:100%;padding:16px}
.fmv-tile.is-natural>.fmvk{height:auto}
.fmv-tile.is-natural>.fmvk>.fmvk-scroll{flex:0 1 auto;max-height:${NATURAL}px}
.fmv-tile.is-natural>.fmvk-photos>.fmvk-scroll{max-height:none}
.fmv-tile.is-natural .fmvk-empty{min-height:140px}
.fmd-ib.fmv-open i{font-size:12px}
`;

  // ---- What a company has here, read once: its saved views, and how each kind starts -------------------------------------
  const companies = new Map();
  function companyOf(orgId){
    if (!companies.has(orgId)) {
      const entry = { views: [], kinds: null, ready: null };
      const api = window.PlatformAPI?.crm;
      entry.ready = Promise.all([api?.meta?.(orgId), api?.views?.(orgId)]).then(([meta, saved]) => {
        entry.kinds = new Map(arr(meta?.collections).map((kind) => [kind.id, kind])); entry.views = arr(saved?.views);
        for (const kind of Object.keys(KINDS)) D.pool._emit?.(kind);
      }, () => { companies.delete(orgId); });
      companies.set(orgId, entry);
    }
    return companies.get(orgId);
  }
  /** The view a widget shows: a saved one, or the kind as it starts. What the assistant found is a whole filter of its own. */
  const viewFor = (orgId, kind, options) => { const company = companyOf(orgId); return company.views.find((view) => view.id === text(options.view_id)) || (options.filter ? null : { definition: obj(company.kinds?.get(kind)?.start) }); };
  const hasApp = () => arr(window.Portal?.tabs?.list?.()).some((tab) => text(tab.id || tab.tabId) === 'photos_feed');

  const svg = (body) => `<svg viewBox="0 0 160 84" fill="none" aria-hidden="true">${body}</svg>`;
  const box = (x, y, w, h, opacity, r = 4) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="currentColor" opacity="${opacity}"/>`;
  const dot = (x, y, r, opacity) => `<circle cx="${x}" cy="${y}" r="${r}" fill="currentColor" opacity="${opacity}"/>`;
  const THUMBS = {
    photos: svg(`${box(12, 10, 58, 36, .8)}${box(74, 10, 32, 36, .35)}${box(110, 10, 38, 36, .55)}${box(12, 50, 34, 24, .45)}${box(50, 50, 44, 24, .7)}${box(98, 50, 50, 24, .3)}`),
    activity: svg([0, 1, 2].map((i) => `${dot(22, 20 + i * 22, 7, i ? .35 : .8)}${box(36, 13 + i * 22, 70 - i * 12, 6, .6, 3)}${box(36, 23 + i * 22, 42, 5, .25, 2)}${box(126, 15 + i * 22, 20, 5, .25, 2)}`).join('')),
    team_posts: svg(`${box(22, 8, 116, 68, .14, 8)}${dot(38, 23, 7, .8)}${box(50, 17, 40, 6, .6, 3)}${box(50, 26, 24, 4, .3, 2)}${box(32, 38, 60, 5, .45, 2)}${box(32, 48, 44, 20, .7)}${box(80, 48, 44, 20, .4)}`)
  };
  /** kind: [the kind of view, its field for a person, title, icon, columns, narrowest, height] */
  const KINDS = {
    photos: ['photos', 'person_id', () => L('place_photos', 'Photos'), 'fa-images', 6, 3, { grow: 2, min: 220 }],
    activity: ['activity', 'actor_id', () => L('place_activity', 'Activity'), 'fa-bolt', 4, 3, { grow: 1, min: 240 }],
    team_posts: ['team', 'author_id', () => L('place_team', 'Team'), 'fa-users', 4, 3, { grow: 1, min: 260 }]
  };

  /** One view definition for a widget: the saved view's filter, what the widget adds, and what the dashboard is about. */
  function definitionOf(ctx, person, view){
    const options = obj(ctx.options), scope = obj(ctx.scope), flat = (filter) => !filter ? [] : filter.match === 'any' ? [filter] : arr(filter.rules);
    const day = (part) => D.scopeValue(scope, `period.${part}`), local = (key, next = 0) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d + next); };
    const from = day('from'), through = day('through');
    return {
      layout: text(view?.definition?.layout), sort: arr(view?.definition?.sort), tiles: { size: Number(options.size) || Number(view?.definition?.tiles?.size) || 2 },
      filter: { match: 'all', rules: [...flat(view?.definition?.filter), ...flat(options.filter),
        ...(scope.assignee ? [{ field: person, operator: 'contains', value: text(scope.assignee) }] : []),
        // "after" leaves its own moment out, and the day's first moment is in.
        ...(from ? [{ field: 'at', operator: 'after', value: new Date(local(from) - 1).toISOString() }] : []),
        ...(through ? [{ field: 'at', operator: 'before', value: local(through, 1).toISOString() }] : [])] }
    };
  }

  function mountTile(body, first, [kind, person, title, icon]){
    let ctx = first, handle = null, natural = null, dead = false, view = null, timer = null;
    V.addStyles('widgets', STYLES);
    body.classList.add('fmv-tile');
    const orgId = () => text(ctx.scope.organization || ctx.orgId), options = () => obj(ctx.options);
    const scopeOf = () => ({ ...(ctx.scope.project ? { project_id: text(ctx.scope.project) } : {}), ...(ctx.scope.contact ? { contact_id: text(ctx.scope.contact) } : {}) });
    const openProject = (id, tab) => {
      const open = window.Portal?.modules?.request?.openProject, project = { id: text(id) };
      if (open) open(project, tab ? { tab } : {}); else window.dispatchEvent(new CustomEvent('fm:projects:open', { detail: { project, ...(tab ? { tab } : {}) } }));
    };
    /** The same thing, whole: the project's own Photos tab, or the Photos app with this view and filter. */
    const openWhole = () => {
      if (kind === 'photos' && ctx.scope.project) return openProject(ctx.scope.project, 'photos');
      const what = { kind, view: text(options().view_id), filter: definitionOf(ctx, person, view).filter, search: text(options().search) };
      return window.FirstMatePhotosApp ? window.FirstMatePhotosApp.open(what) : window.FirstMateEmbeddableApps?.prepare?.(APP).then(() => window.FirstMatePhotosApp?.open(what));
    };
    const gone = () => companyOf(orgId()).kinds?.has(kind) === false;
    const canOpen = () => !gone() && !options().draft && (kind === 'photos' && ctx.scope.project ? !!window.Portal?.modules?.request?.openProject : hasApp());
    function drawHead(){
      if (!ctx.head) return;
      let button = ctx.head.querySelector('.fmv-open');
      if (!canOpen()) { button?.remove(); return; }
      if (button) return;
      button = V.el(`<button type="button" class="fmd-ib fmv-open"><i class="fas fa-up-right-and-down-left-from-center" aria-hidden="true"></i></button>`);
      button.title = L('place_open', 'Open'); button.setAttribute('aria-label', button.title);
      button.onclick = () => openWhole(); ctx.head.append(button);
    }
    /**
     * Whether the dashboard gave this tile a height, or it is as tall as what is in it (a chat message, a tile on its own
     * row). A tile that may only grow to a height (stacked on a phone) is given that height, so nothing is cut off.
     */
    function isNatural(){
      const kept = [...body.children].map((node) => [node, node.style.display]); for (const [node] of kept) node.style.display = 'none';
      body.style.height = '';
      const free = body.clientHeight < 60, most = free ? parseFloat(getComputedStyle(body).maxHeight) : NaN;
      if (most > 0) body.style.height = `${most}px`;
      for (const [node, display] of kept) node.style.display = display;
      return free && !(most > 0);
    }
    function draw(){
      if (dead) return;
      handle?.destroy(); handle = null; body.classList.toggle('is-natural', natural);
      // The company turned it off, or it is not this person's: said once, with nothing to try again.
      body.replaceChildren();
      if (gone()) {
        const note = V.el(`<div class="fmvk"><div class="fmvk-empty"><i class="fas ${icon}" aria-hidden="true"></i><span></span></div></div>`);
        note.querySelector('span').textContent = L('place_off', '{name} is turned off', { name: title() }); body.append(note); return;
      }
      const draft = kind === 'team' ? options().draft : null;
      handle = V.mount(body, {
        orgId: orgId(), kind, surface: 'widget', scope: scopeOf(), canChange: false, tools: null, settings: false,
        definition: () => definitionOf(ctx, person, view), search: () => text(options().search), change(){},
        ...(kind === 'photos' ? { fill: natural ? 'content' : 'box' } : {}),
        ...(draft ? { draft, only: 'composer' } : {}),
        open: { project: openProject, photo: (id, items, more) => window.FirstMatePhotoViewer?.open?.({ orgId: orgId(), id, items: arr(items), more, scope: scopeOf(), route: false, changed: () => handle?.refresh(),
          tile: (one) => { const at = body.querySelector(`[data-photo="${CSS.escape(String(one))}"]`); return at?.querySelector('.vkp-open') || at; }, openProject: (project) => openProject(project?.id, 'photos') }) }
      });
    }
    const asked = () => JSON.stringify([orgId(), scopeOf(), options().draft || null]);
    let mounted = asked();
    async function start(){
      await Promise.all([companyOf(orgId()).ready, window.PlatformLanguage?.ensure?.(['feed_views'])]);
      if (dead) return;
      view = viewFor(orgId(), kind, options()); natural = isNatural(); drawHead(); draw();
    }
    start();
    const refresh = () => handle?.refresh(), events = kind === 'photos' ? ['fm:media-uploaded', 'fm:photos:changed', 'fm:project-media-upload-resolved'] : [];
    for (const name of events) window.addEventListener(name, refresh);
    const switched = () => { companies.delete(orgId()); if (natural !== null) start(); };
    window.addEventListener('fm:team-settings-saved', switched);
    timer = window.PlatformAttention?.every?.(REFRESH_MS, () => { if (body.getClientRects().length) return refresh(); });
    const fits = new ResizeObserver(() => { if (dead || natural === null || !body.clientWidth) return; const now = isNatural(); if (now !== natural) { natural = now; draw(); } });
    fits.observe(body);
    return {
      update(next){
        ctx = next; if (natural === null) return; drawHead();
        view = viewFor(orgId(), kind, options());
        if (asked() !== mounted) { mounted = asked(); draw(); } else handle?.update();
      },
      destroy(){ dead = true; window.removeEventListener('fm:team-settings-saved', switched); fits.disconnect(); if (typeof timer === 'function') timer(); else timer?.stop?.(); for (const name of events) window.removeEventListener(name, refresh); handle?.destroy(); body.style.height = ''; ctx.head?.querySelector?.('.fmv-open')?.remove(); body.classList.remove('fmv-tile', 'is-natural'); }
    };
  }

  /** Few settings: which of the saved views, and for photos how big. */
  const settingsOf = (kind) => (widget, ctx) => {
    const orgId = text(ctx?.scope?.organization || ctx?.orgId || window.__APP?.userOrgId), saved = orgId ? companyOf(orgId).views.filter((view) => view.collection === kind && !view.hidden) : [];
    const sizes = [[1, L('place_size_1', 'Extra small')], [2, L('place_size_2', 'Small')], [3, L('place_size_3', 'Medium')], [4, L('place_size_4', 'Large')], [5, L('place_size_5', 'Extra large')]];
    return [
      { key: 'title', type: 'text', label: L('place_name', 'Name') },
      { key: 'options.view_id', type: 'select', label: L('place_view', 'View'), options: [{ value: '', label: L('place_all', 'All') }, ...saved.map((view) => ({ value: view.id, label: view.name }))] },
      ...(kind === 'photos' ? [{ key: 'options.size', type: 'select', label: L('size', 'Size'), default: '2', options: sizes.map(([value, label]) => ({ value: String(value), label })) }] : [])
    ];
  };

  for (const [id, entry] of Object.entries(KINDS)) {
    const [kind, , title, icon, span, minSpan, height] = entry;
    D.pool.register(id, {
      title, icon, span, minSpan, height, thumbnail: THUMBS[id], settings: settingsOf(kind),
      // Offered only where the company has that kind of view and this person may see it: Team is a company switch.
      available: () => companyOf(text(window.__APP?.userOrgId || window.__APP?.orgId)).kinds?.has(kind) !== false,
      mount: (body, ctx) => mountTile(body, ctx, entry)
    });
  }
})();
