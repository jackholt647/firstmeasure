/**
 * The one way a photo or a video is opened (docs/architecture/feed-views.md, "The viewer"):
 *
 *   FirstMatePhotoViewer.open({ orgId, id, items, more, scope, changed, ... }) -> { viewer, close(), set(items), select(id) }
 *
 *   items     what the arrows go through, in order: rows of the Photos view, project photo records, or just media ids
 *   more      async () => further items ([] when there are none), asked for as the end comes near
 *   scope     { project_id } or { contact_id } where the photos are one record's; its address says so
 *   changed   ({ action: 'tags' | 'trash' | 'move' | 'rename' | 'markup', ids, ... }) after something was done here
 *   tile      (id) => the element a photo is drawn in now, so it grows out of it and shrinks back into it
 *   trash     { project, onList } where the photos are on a list the page holds (photo-actions.js)
 *   saveTags  (photo, tags) => saves them another way
 *   openProject (project) => opens one; route: false leaves the address alone; viewer: options of the markup viewer
 *
 * The screen itself is the markup library's MediaViewer (zoom, swipe, markup, video, comments, tags, downloads); this
 * gives it the photos, the address, what may be done with them and the way in and out.
 */
(function(){
  'use strict';
  const V = window.FirstMateViewKinds;
  if (!V || window.FirstMatePhotoViewer?.ready) return;
  const { text, arr, L } = V;
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const NEAR = 8;
  const nav = () => window.Portal?.navigation;
  let current = null;

  const idOf = (item) => typeof item === 'string' ? item : text(item?.media_id || item?.photo?.media_id || item?.id || item?.photo?.id);
  /** What the viewer reads: a project's own photo record as it is, a row or an id as one. */
  function photoOf(item){
    if (typeof item === 'string') return { id: item, media_id: item, __bare: true };
    const own = item?.photo && typeof item.photo === 'object' ? item.photo : null;
    if (own) return own.__project ? own : { ...own, __project: item.project || null, __row: item };
    if (item?.metadata || item?.src) return item;
    const row = obj(item), id = idOf(row), tags = arr(row.tags);
    return {
      id, media_id: id, content_type: text(row.content_type) || (row.kind === 'video' ? 'video/mp4' : 'image/jpeg'), label: text(row.title), uploaded_at: text(row.at), tags, ...(typeof row.marked_up === 'boolean' ? { marked_up: row.marked_up } : {}),
      metadata: { uploaded_by_user_id: text(row.person_id), uploaded_by_name: text(row.person_name), tags, project_id: text(row.project_id) },
      __project: row.project_id ? { id: text(row.project_id), title: text(row.project_title), address: text(row.project_address) } : {}, __row: row, __bare: !row.at
    };
  }

  /** The place and what is in the picture, under the project. Read with the photo's own record, once each. */
  function details({ photo, project }){
    const box = document.createElement('div'); box.className = 'vkv-about';
    const place = text(project?.address), about = text(photo.__about);
    if (place && place !== text(project?.title)) { const row = document.createElement('p'); row.className = 'vkv-place'; row.innerHTML = '<i class="fas fa-location-dot" aria-hidden="true"></i><span></span>'; row.lastChild.textContent = place; box.append(row); }
    if (about) { const row = document.createElement('p'); row.textContent = about; box.append(row); }
    return box.childElementCount ? box : null;
  }
  const STYLES = `
.vkv-about{display:grid;gap:8px;line-height:1.45}
.vkv-about p{margin:0;min-width:0;overflow-wrap:anywhere}
.vkv-place{display:flex;gap:7px;align-items:baseline;color:var(--fmv-muted)}
.vkv-place i{font-size:11px}
.vkv-shrink,.vkv-shade{position:fixed;pointer-events:none;z-index:2147483000;margin:0}
.vkv-shrink{object-fit:contain;transform-origin:0 0;will-change:transform,clip-path}
`;

  async function read(orgId, photo){
    if (photo.__read || !photo.media_id) return photo.__read;
    return photo.__read = window.PlatformAPI?.media?.get?.(orgId, photo.media_id).then((result) => {
      const media = obj(result?.media), meta = obj(media.metadata);
      // Someone drew on it after the list was read.
      if (photo.marked_up === false && arr(obj(media.markup).layers).length) { photo.marked_up = true; photo.__drawn = true; }
      photo.__about = text(meta.ai_description || media.ai_description);
      photo.metadata = { ...meta, ...obj(photo.metadata), ...(photo.__bare ? meta : {}) };
      for (const key of ['file_name', 'size_bytes', 'content_type']) if (!photo[key] || (photo.__bare && media[key])) photo[key] = media[key];
      if (photo.__bare) { photo.label = photo.label || text(meta.label || media.label); photo.uploaded_at = photo.uploaded_at || text(meta.uploaded_at || media.created_at); photo.tags = arr(media.tags).length ? media.tags : arr(meta.tags); }
      return true;
    }).catch(() => { photo.__read = null; });
  }

  /** The photo goes back into its tile: the picture itself moves there while what is behind fades in. */
  function shrink(viewer, tile){
    const img = viewer.el?.querySelector('[data-photo-img]'), target = tile?.isConnected ? (tile.tagName === 'IMG' ? tile : tile.querySelector('img') || tile) : null;
    if (V.reduced() || !viewer.el) return;
    const bounds = viewer.el.getBoundingClientRect(), shown = img && !img.hidden && img.naturalWidth ? img.getBoundingClientRect() : null;
    const shade = document.createElement('div'); shade.className = 'vkv-shade';
    shade.style.cssText = `left:${bounds.left}px;top:${bounds.top}px;width:${bounds.width}px;height:${bounds.height}px;background:${getComputedStyle(viewer.el.querySelector('[data-photo-stage]') || viewer.el).backgroundColor};border-radius:${getComputedStyle(viewer.el).borderRadius}`;
    document.body.append(shade);
    shade.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240, easing: 'ease-out', fill: 'forwards' }).finished.finally(() => shade.remove());
    const to = target?.getBoundingClientRect();
    if (!shown?.width || !to?.width || to.bottom < 0 || to.top > innerHeight) return;
    // The picture inside its box (object-fit: contain).
    const scale = Math.min(shown.width / img.naturalWidth, shown.height / img.naturalHeight), w = img.naturalWidth * scale, h = img.naturalHeight * scale;
    const from = { left: shown.left + (shown.width - w) / 2, top: shown.top + (shown.height - h) / 2 };
    const copy = img; copy.removeAttribute('data-photo-img'); copy.className = 'vkv-shrink'; copy.alt = '';
    copy.style.cssText = `left:${from.left}px;top:${from.top}px;width:${w}px;height:${h}px`;
    document.body.append(copy);
    const s = Math.max(to.width / w, to.height / h), cutX = Math.max(0, (w - to.width / s) / 2), cutY = Math.max(0, (h - to.height / s) / 2);
    const x = to.left + to.width / 2 - from.left - w * s / 2, y = to.top + to.height / 2 - from.top - h * s / 2, radius = parseFloat(getComputedStyle(target).borderRadius) || parseFloat(getComputedStyle(tile).borderRadius) || 0;
    const shownBefore = tile.style.visibility; tile.style.visibility = 'hidden';
    copy.animate([{ transform: 'none', clipPath: 'inset(0px round 0px)' }, { transform: `translate(${x}px,${y}px) scale(${s})`, clipPath: `inset(${cutY}px ${cutX}px round ${radius / s}px)` }], { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards' })
      .finished.finally(() => { tile.style.visibility = shownBefore; copy.remove(); });
  }

  async function open(options = {}){
    const { orgId, more, changed, tile } = options, scope = obj(options.scope), items = arr(options.items).slice();
    let id = text(options.id) || idOf(items[0]);
    if (!id) return null;
    if (!items.some((item) => idOf(item) === id)) items.unshift(id);
    // Pressed again while it opens, or another photo while one is open: there is one viewer.
    if (current) { current.set(items); current.select(id); return current; }
    const mine = current = { orgId, scope, viewer: null, close(){ mine.closed = true; }, set(next){ items.splice(0, items.length, ...next); }, select(next){ id = text(next); } };
    try {
      const [, actions] = await Promise.all([V.library('markup'), V.library('photo-actions').catch(() => null)]);
      if (mine.closed) { current = null; return null; }
      V.addStyles('viewer', STYLES);
      return show(mine, { ...options, orgId, more, changed, tile, scope, items, id: () => id, actions });
    } catch (error) { current = null; throw error; }
  }

  function show(mine, o){
    const { orgId, scope, actions } = o, routed = o.route !== false;
    let photos = o.items.map(photoOf), viewer = null, asking = null, dry = !o.more, fromRoute = false, leaving = false, unroute = null, last = '', shownId = '';
    const known = new Set(photos.map(idOf));
    const say = (detail) => { try { o.changed?.(detail); } catch (error) { console.warn('Photo viewer', error); } };
    const scopeName = scope.project_id ? 'project' : scope.contact_id ? 'contact' : 'view';
    const patchFor = (id) => ({ photo: id, photoScope: scopeName, ...(scope.project_id ? { project: scope.project_id, projectTab: 'photos' } : {}), ...obj(o.route) });
    const write = (id, history) => { if (routed) nav()?.write?.(patchFor(id), { history, source: history === 'push' ? 'photo-open' : 'photo-viewer', ownedKeys: ['photo', 'photoScope'] }); };

    async function further(){
      if (dry || asking || !viewer || viewer.closed || viewer.index < viewer.photos.length - NEAR) return;
      asking = Promise.resolve(o.more()).then((next) => {
        const added = arr(next).filter((item) => { const id = idOf(item); return id && !known.has(id) && known.add(id); }).map(photoOf);
        if (!arr(next).length) dry = true;
        if (viewer.closed) return;
        viewer.unended = !dry;
        if (added.length || dry) viewer.setItems([...viewer.photos, ...added]);
      }, () => { dry = true; }).finally(() => { asking = null; });
      await asking;
      if (!dry) void further();
    }
    /** Takes photos out of what is shown: the next one takes the place of the open one, or the viewer closes. */
    function drop(ids){
      const gone = new Set(ids), at = viewer.index, rest = viewer.photos.filter((photo) => !gone.has(idOf(photo)));
      if (!rest.length) { viewer.close(); return; }
      viewer.setItems(rest, { keepSelection: !gone.has(idOf(viewer.current())), index: Math.min(at, rest.length - 1) });
    }
    const own = !actions || o.actions === false ? [] : actions.viewerActions({ orgId, scope, say, drop: (ids) => drop(ids) });
    const given = obj(o.viewer), markup = window.FirstMateMarkup;
    const options = {
      grow: true, loop: false, unended: !dry, origin: o.origin || o.tile?.(o.id()) || undefined, details,
      project: scope.project_id ? obj(o.project) : {}, projectLinkEnabled: !scope.project_id,
      onTagsChange: actions?.canTag?.() === false ? undefined : async ({ photo, tags }) => { const saved = await (o.saveTags ? o.saveTags(photo, tags) : actions.saveTags(orgId, photo, tags)); say({ action: 'tags', ids: [idOf(photo)], tags }); return saved; },
      onDeletePhoto: actions ? async (photo) => { const done = await actions.trash(orgId, [photo], obj(o.trash)); if (done.count) { say({ action: 'trash', ids: [idOf(photo)] }); drop([idOf(photo)]); } return { ...done, stay: true }; } : undefined,
      canDelete: ({ photo }) => !!actions?.canTrash?.(photo),
      onOpenProject: (project) => {
        leaving = true;
        if (routed) nav()?.replace?.({ photo: null, photoScope: null }, { source: 'photo-project', ownedKeys: ['photo', 'photoScope'] });
        if (o.openProject) o.openProject(project); else window.Portal?.modules?.request?.openProject?.(project);
      },
      ...given,
      // The host's own list, so what it changes in it is seen by refreshActions().
      actions: Array.isArray(given.actions) ? (given.actions.push(...own), given.actions) : own,
      photos, index: Math.max(0, photos.findIndex((photo) => idOf(photo) === o.id())),
      onChange: (detail) => {
        const id = idOf(detail.photo), first = !shownId;
        if (detail.comment) return given.onChange?.(detail);
        if (id !== shownId) { shownId = id; if (!fromRoute) write(id, first ? 'push' : 'replace'); void read(orgId, detail.photo).then(() => { if (viewer && !viewer.closed && viewer.current() === detail.photo) { viewer.renderDetails(); viewer.renderTitles(); viewer.renderWho(); viewer.renderFacts(); viewer.renderTags(); viewer.refreshActions(); if (detail.photo.__drawn && !viewer.markup?.active) { detail.photo.__drawn = false; void markup.loadMarkup(orgId, id).then((drawn) => { if (!viewer.closed && viewer.current() === detail.photo) viewer.markup?.setItems(drawn); }); } } }); }
        given.onChange?.(detail);
        if (viewer) void further();
      },
      onClose: () => {
        current = null; unroute?.();
        window.removeEventListener('fm:media-renamed', renamed);
        window.removeEventListener('fm:media-markup-saved', drawnOn);
        if (routed && !fromRoute && !leaving) nav()?.backOrClose?.(['photo'], { photo: null, photoScope: null }, { source: 'photo-close' });
        given.onClose?.(viewer);
      }
    };
    const renamed = (event) => say({ action: 'rename', ids: [text(event.detail?.mediaId)], title: text(event.detail?.name) });
    window.addEventListener('fm:media-renamed', renamed);
    const drawnOn = (event) => { const photo = viewer?.photos.find((one) => idOf(one) === text(event.detail?.mediaId)); if (photo) photo.marked_up = event.detail.hasMarkup !== false; };
    window.addEventListener('fm:media-markup-saved', drawnOn);
    if (routed && text(nav()?.read?.()?.photo) === o.id()) shownId = o.id();
    viewer = markup.openMediaViewer(options);
    if (shownId) void read(orgId, viewer.current()).then(() => { if (!viewer.closed) { viewer.renderDetails(); viewer.renderWho(); viewer.renderTitles(); viewer.renderFacts(); viewer.renderTags(); } });
    const close = viewer.close.bind(viewer);
    viewer.close = () => {
      if (viewer.closed) return;
      last = idOf(viewer.current());
      try { shrink(viewer, leaving ? null : o.tile?.(last)); } catch { /* it closes without the way back */ }
      close();
      if (!leaving) (o.tile?.(last)?.querySelector?.('button') || o.tile?.(last))?.focus?.({ preventScroll: true });
    };
    mine.viewer = viewer;
    mine.close = () => viewer.close();
    mine.set = (next) => { photos = arr(next).map(photoOf); photos.forEach((photo) => known.add(idOf(photo))); viewer.setItems(photos); };
    mine.select = (id) => viewer.select(text(id));
    mine.drop = drop;
    // Back closes it, Forward and a changed address show what the address says.
    if (routed) unroute = nav()?.registerHandler?.('photo-viewer', { priority: 900, apply: (route) => {
      if (viewer.closed || !shownId) return;
      const asked = text(route.photo);
      if (asked === shownId) return;
      fromRoute = true;
      try { if (!asked || !viewer.select(asked)) viewer.close(); } finally { fromRoute = viewer.closed; }
    } }) || null;
    // The keys are the viewer's now, and go back to the photo's tile when it closes.
    if (viewer.el && !viewer.el.contains(document.activeElement)) { viewer.el.tabIndex = -1; viewer.el.style.outline = 'none'; viewer.el.focus({ preventScroll: true }); }
    void further();
    given.onOpen?.(viewer);
    return mine;
  }

  /** Opens the photo the address names, when a page is opened on it. `items` are the photos already read here. */
  function restore(options = {}){
    const route = obj(nav()?.read?.()), scope = obj(options.scope), id = text(route.photo), name = scope.project_id ? 'project' : scope.contact_id ? 'contact' : 'view';
    if (!id || current || (route.photoScope && route.photoScope !== name)) return null;
    return open({ ...options, id, items: arr(options.items).some((item) => idOf(item) === id) ? options.items : [id] });
  }

  window.FirstMatePhotoViewer = { ready: true, open, restore, get current(){ return current; }, photoOf, idOf };
})();
