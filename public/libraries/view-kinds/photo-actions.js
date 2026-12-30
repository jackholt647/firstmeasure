/**
 * What can be done with photos, once for every place that shows them (docs/architecture/feed-views.md, "Photos"): the
 * Photos view, the viewer and every gallery. A photo here is a row of the view, a project's own photo record, or what
 * the viewer holds. Each goes through the writer that existed: the project's photo list for trash, the media routes for
 * tags and moves, the markup library for downloads.
 *
 *   const { count, ids } = await FirstMatePhotoActions.trash(orgId, photos)     nothing changed: count 0
 */
(function(){
  'use strict';
  const V = window.FirstMateViewKinds;
  if (!V || window.FirstMatePhotoActions) return;
  const { text, arr, esc, L } = V;
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const feed = () => window.Portal?.PhotoFeed || {};
  const org = (orgId, path) => `/organizations/${encodeURIComponent(orgId)}${path}`;
  const can = (key) => window.Portal?.util?.hasPerm?.(key) !== false;
  const say = (title, body = '', good = true) => window.Portal?.ui?.showToast?.(title, body, good);
  const none = { count: 0, ids: [] };

  const recordOf = (photo) => obj(photo?.photo && typeof photo.photo === 'object' ? photo.photo : photo);
  const idOf = (photo) => text(recordOf(photo).media_id || recordOf(photo).id || photo?.id);
  /** The company's own, on no project yet (not a contact's or a channel's, which name no project either). */
  const isLoose = (photo) => !!idOf(photo) && !projectOf(photo) && ((photo?.__row || photo)?.on_project === false || recordOf(photo).owner?.type === 'organization');
  const projectOf = (photo) => text(photo?.project_id || photo?.__project?.id || photo?.project?.id || photo?.projectId || recordOf(photo).metadata?.project_id || recordOf(photo).__row?.project_id);
  const tagsOf = (photo) => [...new Set([...arr(recordOf(photo).tags), ...arr(recordOf(photo).metadata?.tags)].map(text).filter(Boolean))];
  const isPicture = (photo) => !/^(video|audio|application)\//.test(text(recordOf(photo).content_type || recordOf(photo).mime_type)) && photo?.kind !== 'video';
  const count = (n) => n === 1 ? L('photos_one', '1 photo') : L('photos_count', '{count} photos', { count: n });
  const normalTags = (value) => [...new Set((Array.isArray(value) ? value : String(value || '').split(',')).map((tag) => text(tag).replace(/^#+/, '').toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_-]/g, '').replace(/^[_-]+|[_-]+$/g, '').slice(0, 64)).filter(Boolean))].slice(0, 50);

  // ---- Trash: kept on the project's photo list, so a row's project is read first -----------------------------------------
  async function mutate(orgId, photos, action, { confirm = true, project, onList } = {}){
    const on = photos.filter((photo) => idOf(photo) && (projectOf(photo) || project || isLoose(photo) || action !== 'trash'));
    if (!on.length || (confirm && action !== 'restore' && !await feed().confirmPhotoMutation(action, on.length))) return none;
    const held = new Map(), items = [];
    for (const photo of on) {
      const id = text(project?.id) || projectOf(photo);
      // On no project: its own record is what is trashed.
      if (!id) { items.push({ photo: recordOf(photo), project: {}, projectId: '' }); continue; }
      if (!held.has(id)) held.set(id, project || arr(photo.project?.photos).length ? project || photo.project : { id, photos: await window.PlatformAPI.projectMedia.listPhotos(orgId, id) });
      const data = held.get(id), record = arr(data.photos).find((entry) => text(entry.media_id || entry.id) === idOf(photo)) || recordOf(photo);
      items.push({ photo: record, project: data, projectId: id });
    }
    const done = await feed().mutatePhotoItems(items, action, { onProjectPhotosChanged: onList });
    feed().photoMutationToast(action, done.count);
    return { ...done, ids: on.map(idOf) };
  }
  const trash = (orgId, photos, options) => mutate(orgId, photos, 'trash', options);
  const restore = (orgId, photos, options) => mutate(orgId, photos, 'restore', options);
  const remove = (orgId, photos, options) => mutate(orgId, photos, 'hard_delete', options);

  // ---- Tags ---------------------------------------------------------------------------------------------------------
  async function saveTags(orgId, photo, tags){
    const next = normalTags(tags), result = await window.PlatformAPI.media.updateTags(orgId, idOf(photo), next);
    window.dispatchEvent(new CustomEvent('fm:photos:changed', { detail: { action: 'tags', ids: [idOf(photo)], tags: next } }));
    return result;
  }
  /** Tags on several at once: the ones they all have can be taken off, any other put on. */
  function tag(orgId, photos, anchor, { known = [] } = {}){
    return new Promise((resolve) => {
      const start = new Map(photos.map((photo) => [idOf(photo), tagsOf(photo)])), add = new Set(), off = new Set();
      const every = [...new Set([...start.values()].flat())].filter((name) => [...start.values()].every((tags) => tags.includes(name)));
      let saved = false;
      const opened = V.popover(anchor, { label: L('photos_tag', 'Tag'), className: 'is-form', onClose: () => { if (!saved) resolve(none); }, build(node, close){
        node.innerHTML = `<form class="vkpa-tags"><input type="text" enterkeyhint="done" autocomplete="off" maxlength="64" placeholder="${esc(L('photos_add_tag', 'Add a tag'))}" aria-label="${esc(L('photos_add_tag', 'Add a tag'))}"><div data-chips></div><button type="submit" class="vkpa-go">${esc(L('photos_done', 'Done'))}</button></form>`;
        const input = node.querySelector('input'), chips = node.querySelector('[data-chips]');
        const draw = () => {
          const typed = normalTags(input.value)[0] || '', on = [...new Set([...every, ...add])].filter((name) => !off.has(name)), rest = known.filter((name) => !on.includes(name) && (!typed || name.includes(typed))).slice(0, 12);
          chips.innerHTML = [...on.map((name) => [name, true]), ...rest.map((name) => [name, false])].map(([name, is]) => `<button type="button" class="vkpa-chip" aria-pressed="${is}" data-tag="${esc(name)}">${esc(name.replace(/_/g, ' '))}</button>`).join('');
        };
        const put = (name) => { if (!name) return; off.delete(name); if (!every.includes(name)) add.add(name); input.value = ''; draw(); };
        input.addEventListener('input', draw);
        input.addEventListener('keydown', (event) => { if (['Enter', ','].includes(event.key) && text(input.value)) { event.preventDefault(); put(normalTags(input.value)[0]); } });
        chips.addEventListener('click', (event) => { const chip = event.target.closest('[data-tag]'); if (!chip) return; const name = chip.dataset.tag; if (chip.ariaPressed === 'true') { add.delete(name); if (every.includes(name)) off.add(name); } else put(name); draw(); });
        node.querySelector('form').addEventListener('submit', async (event) => {
          event.preventDefault(); put(normalTags(input.value)[0]);
          if (!add.size && !off.size) { close(); return; }
          saved = true; close();
          const ids = [], tags = {}; let failed = null;
          for (const photo of photos) {
            const id = idOf(photo), next = [...start.get(id).filter((name) => !off.has(name)), ...add];
            try { await saveTags(orgId, photo, next); ids.push(id); tags[id] = normalTags(next); } catch (error) { failed = error; }
          }
          if (failed) say(L('photos_tag_failed', 'Not every tag was saved'), failed.message, false);
          resolve({ count: ids.length, ids, tags });
        });
        draw();
      } });
      if (!opened) resolve(none);
    });
  }

  // ---- To a project ---------------------------------------------------------------------------------------------------
  let here = null;
  /** Where the person is, asked only when they allowed it before (`ask`: may the question be put). */
  async function position(ask = false){
    if (here && Date.now() - here.when < 300000) return here;
    if (!navigator.geolocation || (!ask && (await navigator.permissions?.query?.({ name: 'geolocation' }).catch(() => null))?.state !== 'granted')) return null;
    return new Promise((resolve) => navigator.geolocation.getCurrentPosition((at) => resolve(here = { lat: at.coords.latitude, lng: at.coords.longitude, when: Date.now() }), () => resolve(null), { timeout: 8000, maximumAge: 300000 }));
  }
  /** The projects around the person, nearest first; [] where that is not known. */
  async function near(orgId, ask){
    const at = await position(ask); if (!at) return [];
    return arr((await window.PlatformAPI.request(org(orgId, `/media/projects-near?lat=${at.lat}&lng=${at.lng}`)).catch(() => null))?.projects);
  }
  const far = (meters) => { const miles = /^en-(US|LR|MM)$/i.test(navigator.language || 'en-US'), n = miles ? meters / 1609.344 : meters / 1000; return n < .1 ? L('photos_here', 'Here') : `${n < 10 ? n.toFixed(1) : Math.round(n)} ${miles ? 'mi' : 'km'}`; };
  /** The shared project selector, open, with the projects nearby above the recent ones. pick({ id, title }). */
  async function projectList(node, orgId, pick){
    if (!window.FirstMateProjectSelector) await window.FirstMateEmbeddableApps?.ensureFiles?.(['/libraries/project-selector/project-selector.js']);
    const rows = new Map(), around = near(orgId), host = document.createElement('div'); host.className = 'vkpa-projects'; node.append(host);
    const picker = window.FirstMateProjectSelector.mount(host, { orgId, inline: true, search: async (query) => {
      const [found, close] = await Promise.all([window.PlatformAPI.search.projectsAndContacts(orgId, { query, types: 'projects', limit: 12 }), query ? [] : Promise.race([around, new Promise((done) => setTimeout(done, 900, []))])]);
      const list = [...close.map((row) => ({ id: row.id, title: row.title, subtitle: far(row.meters) })), ...arr(found?.results).map((row) => ({ ...row, id: text(row.project_id || row.id) }))].filter((row, i, all) => all.findIndex((other) => other.id === row.id) === i);
      list.forEach((row) => rows.set(row.id, row)); return { ...found, results: list };
    }, onSelect: async (id) => { if (!id) return; let title = text(rows.get(id)?.title); if (!title) title = text((await window.PlatformAPI.projects.get(orgId, id).catch(() => null))?.document?.data?.title); pick({ id, title }); } });
    return picker;
  }
  async function sendTo(orgId, photos, project){
    const ids = photos.map(idOf).filter(Boolean), moved = [], from = new Set();
    try {
      for (let i = 0; i < ids.length; i += 100) { const done = await window.PlatformAPI.request(org(orgId, '/media/move'), { method: 'POST', body: { project_id: project.id, media_ids: ids.slice(i, i + 100) } }); moved.push(...arr(done.moved), ...arr(done.already_assigned)); arr(done.from).forEach((id) => from.add(id)); }
    } catch (error) { if (!moved.length) { say(L('photos_move_failed', 'The photos were not moved'), error?.message || '', false); return none; } }
    say(L('photos_moved', 'Moved to {project}', { project: project.title || '' }), count(moved.length));
    window.dispatchEvent(new CustomEvent('fm:photos:changed', { detail: { action: 'move', ids: moved, count: moved.length, project_id: project.id, from: [...from] } }));
    return { count: moved.length, ids: moved, project };
  }
  function move(orgId, photos, anchor){
    return new Promise((resolve) => {
      let picked = false;
      const opened = V.popover(anchor, { label: L('photos_move', 'Move to a project'), className: 'is-form', onClose: () => { if (!picked) resolve(none); }, build(node, close){
        void projectList(node, orgId, (project) => { if (picked) return; picked = true; close(); resolve(sendTo(orgId, photos, project)); }).then((picker) => { if (!node.dataset.sheet) picker.input.focus({ preventScroll: true }); });
      } });
      if (!opened) resolve(none);
    });
  }

  // ---- Out of FirstMate -------------------------------------------------------------------------------------------------
  const asDownload = (photo) => ({ ...recordOf(photo), media_id: idOf(photo), __project: photo.__project || photo.project || { id: projectOf(photo), title: text(photo.project_title) } });
  async function download(photos, withMarkup = false){
    try { await (await V.library('markup')).downloadPhotoZip(photos.map(asDownload), { withMarkup }); return { count: photos.length, ids: photos.map(idOf) }; }
    catch (error) { say(L('photos_download_failed', 'The download did not work'), error?.message || '', false); return none; }
  }
  /** Does any of them have markup drawn on it? A row says so; a project's own record is asked for it. */
  async function marked(orgId, photos){
    const unknown = [];
    for (const photo of photos) { if (photo.marked_up === true) return true; if (photo.marked_up === undefined && isPicture(photo)) unknown.push(idOf(photo)); }
    if (!unknown.length) return false;
    const { loadMarkup } = await V.library('markup'); let found = false, next = 0;
    await Promise.all(Array.from({ length: Math.min(6, unknown.length) }, async () => { while (!found && next < unknown.length) if (arr(await loadMarkup(orgId, unknown[next++]).catch(() => [])).length) found = true; }));
    return found;
  }
  /** Straight away, or with the choice of markup when there is any. */
  async function downloadFrom(orgId, photos, anchor){
    if (!await marked(orgId, photos)) return download(photos, false);
    return new Promise((resolve) => { V.menu(anchor, [
      { icon: 'fa-pen', label: L('photos_download_markup', 'With markup'), run: () => resolve(download(photos, true)) },
      { icon: 'fa-image', label: L('photos_download_plain', 'Without markup'), run: () => resolve(download(photos, false)) }
    ], { label: L('photos_download', 'Download') }) || resolve(none); });
  }
  function linkTo(photo){
    const url = new URL('/portal/', location.origin), project = projectOf(photo);
    for (const [key, value] of Object.entries(project ? { project, projectTab: 'photos', photo: idOf(photo), photoScope: 'project' } : { tab: 'photos_feed', photo: idOf(photo), photoScope: 'view' })) url.searchParams.set(key, value);
    return url.href;
  }
  /** On a phone or tablet the files themselves go to the device's share sheet; elsewhere the links are copied. */
  async function share(orgId, photos){
    if (window.matchMedia('(pointer:coarse)').matches && navigator.canShare && photos.length <= 20) try {
      const files = await Promise.all(photos.map(async (photo) => { const blob = await (await fetch(window.PlatformAPI.media.fileUrl(orgId, idOf(photo), isPicture(photo) ? 'display' : 'original'), { credentials: 'same-origin' })).blob(); return new File([blob], text(recordOf(photo).file_name) || `${idOf(photo)}.${blob.type.split('/')[1] || 'jpg'}`, { type: blob.type }); }));
      if (navigator.canShare({ files })) { await navigator.share({ files }); return { count: files.length, ids: photos.map(idOf) }; }
    } catch (error) { if (error?.name === 'AbortError') return none; }
    try { await navigator.clipboard.writeText(photos.map(linkTo).join('\n')); say(photos.length === 1 ? L('photos_link_copied', 'Link copied') : L('photos_links_copied', 'Links copied')); return { count: photos.length, ids: photos.map(idOf) }; }
    catch (error) { say(L('photos_share_failed', 'This could not be shared'), error?.message || '', false); return none; }
  }

  const mine = (photo) => { const me = text(window.__APP?.userId || window.__APP?.user?.id); return !!me && me === text(photo?.person_id || photo?.metadata?.uploaded_by_user_id || recordOf(photo).metadata?.uploaded_by_user_id || recordOf(photo).__row?.person_id); };
  /** A photo on no project can be deleted by whoever took it, too. */
  const canTrash = (photo) => projectOf(photo) ? can('manage_projects') : isLoose(photo) && (can('manage_projects') || mine(photo));
  const canMove = (photo) => can('manage_projects') && !/^satellite_/.test(idOf(photo));
  /** The viewer's own menu: share and move; tags, downloads and trash are its own buttons. */
  function viewerActions({ orgId, scope, say: tell, drop }){
    const menuButton = (viewer) => viewer.el.querySelector('[data-photo-actions]');
    return [
      { id: 'share', icon: 'share-nodes', label: L('photos_share', 'Share'), onClick: ({ photo }) => share(orgId, [photo]) },
      { id: 'move', icon: 'folder-open', label: L('photos_move', 'Move to a project'), visible: ({ photo }) => canMove(photo), onClick: ({ photo, viewer }) => {
        // The menu closes behind this; the picker stands on its button.
        setTimeout(async () => { const done = await move(orgId, [photo], menuButton(viewer)); if (!done.count) return; tell({ action: 'move', ids: done.ids, project: done.project }); if (scope.project_id && scope.project_id !== done.project.id) drop(done.ids); else { photo.__project = done.project; if (photo.__row) Object.assign(photo.__row, { project_id: done.project.id, project_title: done.project.title }); if (!viewer.closed) { viewer.renderTitles(); viewer.refreshActions(); } } });
      } }
    ];
  }

  V.addStyles('photo-actions', `
.vkpa-tags{display:grid;gap:10px;margin:0}
.vkpa-tags input,.vkpa-projects .fm-project-selector input{width:100%;height:40px;padding:0 12px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit}
.vkpa-tags input:focus,.vkpa-projects .fm-project-selector input:focus{outline:none;border-color:var(--primary,#d93025);box-shadow:0 0 0 3px var(--fm-brand-soft,rgba(217,48,37,.1))}
.vkpa-tags [data-chips]{display:flex;flex-wrap:wrap;gap:6px}
.vkpa-tags [data-chips]:empty{display:none}
.vkpa-chip{height:30px;padding:0 11px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:999px;background:none;color:var(--fm-text-2,#344054);font:inherit;font-size:13px;cursor:pointer;transition:background .15s,border-color .15s}
.vkpa-chip:hover{background:var(--fm-hover,rgba(16,24,40,.05))}
.vkpa-chip[aria-pressed=true]{border-color:var(--primary-readable,var(--primary,#d93025));background:var(--fm-brand-soft,rgba(217,48,37,.1));color:var(--primary-readable,var(--primary,#d93025));font-weight:600}
.vkpa-go{justify-self:end;height:36px;padding:0 16px;border:0;border-radius:9px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:inherit;font-weight:700;cursor:pointer}
.vkpa-projects .fm-project-results{position:static;max-height:300px;border:0;box-shadow:none;background:none}
.vkpa-projects .fm-project-results [data-project-id=""]{display:none}
[data-sheet] .vkpa-tags input,[data-sheet] .vkpa-projects input{height:46px;font-size:16px}
[data-sheet] .vkpa-projects{min-height:52dvh}
@media (pointer:coarse){.vkpa-chip{height:36px}.vkpa-go{height:44px}}
`);

  window.FirstMatePhotoActions = { idOf, projectOf, tagsOf, isPicture, count, normalTags, trash, restore, remove, saveTags, tag, position, near, projectList, sendTo, move, download, downloadFrom, share, linkTo, canTrash, canMove, canTag: () => true, viewerActions };
})();
