/**
 * One record's own photos or files: a project's Photos, a contact's media, Docs, a channel's files, the trash
 * (docs/architecture/feed-views.md, "Galleries"). It is the Photos view over a list the host already has: a small header
 * (search, size, tags, the host's own buttons, Upload) and `host.gallery`, what the record adds to the view.
 *
 *   const gallery = FirstMatePhotoGallery.mount(node, options)      -> { set(photos, options), draw(), destroy(), api }
 *
 *   photos | projects   photo records as a project keeps them, or projects with theirs
 *   scope, project      { project_id } | { contact_id }, and { id, title } of the record
 *   counted(n)          the words for how many there are, when not photos
 *   upload()            adds files; without it nothing is added here
 *   tools               the host's own header buttons: [{ id, label, icon, tooltip, active, run(button) }] or a function
 *   layouts, look, onLook(look)   which of 'mosaic' | 'cards' | 'list' there are, { layout, size } to start with, and to keep
 *   types, receipts     a filter by kind of file; receipts are shown too
 *   actions(items)      the record's own actions for selected photos; basics, download, remove, select: false take the usual ones out
 *   trash               what is shown is the trash: restore and delete forever
 *   pinned(photo)       when it was pinned to the top, or ''; top() -> html above the photos; badge(photo) -> html
 *   card(photo), line(photo), ratio, drag(photo, event, photos)     a tile the host draws itself, its shape, dragging it out
 *   open(photo, photos, node), openId, viewer     opening it in another way; one to open at once; options of the viewer
 *   onList(photos, project), onTags(photo, tags)  the record's list as it now is, and its tags; saveTags(photo, tags) saves them another way
 *   addFiles(files)     files dropped here
 *   key(photo), keep    what a photo is known by, when not its media id; tiles once drawn stay while they are in the list
 *   empty               { icon, title, none }
 */
(function(){
  'use strict';
  const V = window.FirstMateViewKinds;
  if (!V || window.FirstMatePhotoGallery) return;
  const { text, arr, el, esc, L } = V;
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const org = () => text(window.__APP?.userOrgId || window.__APP?.orgId);
  const nav = () => window.Portal?.navigation;
  const NARROW = 600, SIZE_KEY = 'fm.photos.size';
  const STYLES = `
.vkg{position:relative;display:flex;flex-direction:column;height:100%;min-width:0;min-height:0;color:var(--fm-text,#101828);container-type:inline-size}
.vkg *,.vkg *::before,.vkg *::after{box-sizing:border-box}
.vkg [hidden]{display:none!important}
.vkg-head{position:relative;z-index:6;flex:none;display:flex;align-items:center;gap:12px;min-height:56px;padding:9px 22px;font-size:14px}
.vkg-name{flex:0 1 auto;min-width:0;display:flex;align-items:baseline;gap:8px;overflow:hidden;white-space:nowrap}
.vkg-name b{overflow:hidden;text-overflow:ellipsis;font-size:15px;font-weight:800}
.vkg-name span{flex:none;color:var(--fm-text-3,#667085);font-size:13px;font-weight:600;font-variant-numeric:tabular-nums}
.vkg-head>app-slot,.vkg-plain{flex:1 1 0;min-width:0;display:flex;align-items:center;justify-content:flex-end;gap:6px}
.vkg-body{flex:1;min-height:0;position:relative}
.vkg-find{position:relative;display:flex;align-items:center;width:240px;min-width:0;height:36px;border-radius:10px;background:var(--fm-hover,#f2f4f7);transition:width .24s cubic-bezier(.2,.8,.2,1),background .15s}
.vkg-find:focus-within{background:var(--fm-surface,#fff);box-shadow:0 0 0 1.5px var(--primary,#d93025)}
.vkg-find i{position:absolute;left:12px;color:var(--fm-text-3,#667085);font-size:13px;pointer-events:none}
.vkg-find input{flex:1;min-width:0;width:100%;height:100%;padding:0 10px 0 34px;border:0;outline:0;background:none;color:inherit;font:inherit;font-size:14px}
.vkg-find input::-webkit-search-cancel-button{cursor:pointer}
.vkg-tool{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:8px;width:36px;height:36px;padding:0;border:0;border-radius:9px;background:none;color:var(--fm-text-2,#475467);font:inherit;font-size:15px;cursor:pointer}
.vkg-tool:hover,.vkg-tool[aria-expanded=true]{background:var(--fm-hover,#f2f4f7);color:var(--fm-text,#101828)}
.vkg-tool.on{color:var(--primary-readable,var(--primary,#d93025))}
.vkg-tool.on::after{content:'';position:absolute;top:7px;right:7px;width:7px;height:7px;border-radius:50%;background:var(--primary,#d93025);box-shadow:0 0 0 2px var(--fm-surface,#fff)}
.vkg-look{display:inline-flex;align-items:center}
.vkg-top:empty{display:none}
.vkg.is-bare [data-slot-item=upload]{display:none}
.vkg-top{padding:2px 0 14px}
.vkp-top.is-filled~.fmvk-empty{display:none}
.vkg-file{position:absolute;inset:0;display:grid;place-items:center;align-content:center;gap:9px;padding:12px;background:var(--fm-hover,#f2f4f7);color:var(--fm-text-2,#475467);text-align:center}
.vkg-file i{font-size:clamp(20px,22cqw,40px);opacity:.75}
.vkg-file b{max-width:100%;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:12px;font-weight:600;overflow-wrap:anywhere}
.is-line .vkg-file{padding:0}.is-line .vkg-file b{display:none}.is-line .vkg-file i{font-size:17px}
.vkg-pick{display:grid;gap:12px}
.vkg-pick>div{display:flex;flex-wrap:wrap;gap:6px}
.vkg-chip{display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 12px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:999px;background:none;color:var(--fm-text-2,#344054);font:inherit;font-size:13px;cursor:pointer;transition:background .15s,border-color .15s}
.vkg-chip span{color:var(--fm-text-3,#667085);font-size:12px}
.vkg-chip:hover{background:var(--fm-hover,rgba(16,24,40,.05))}
.vkg-chip[aria-pressed=true]{border-color:var(--primary-readable,var(--primary,#d93025));background:var(--fm-brand-soft,rgba(217,48,37,.1));color:var(--primary-readable,var(--primary,#d93025));font-weight:600}
.vkg-chip[aria-pressed=true] span{color:inherit}
@container (max-width:${NARROW}px){
  .vkg-head{padding:7px 10px;min-height:50px;gap:8px}
  .vkg-find:not(.open){width:36px;background:none;cursor:pointer}
  .vkg-find:not(.open) input{opacity:0;cursor:pointer;padding:0}
  .vkg-find:not(.open) i{left:0;width:100%;text-align:center;font-size:15px}
  .vkg-find.open{position:absolute;left:10px;right:10px;top:7px;z-index:3;width:auto;background:var(--fm-elevated,#fff);box-shadow:0 0 0 1.5px var(--primary,#d93025);animation:vkgFind .22s cubic-bezier(.2,.8,.2,1)}
  .vkg-look .fmvk-size{display:none}
  /* One button that adds things: the host's own (New), which offers Upload too. */
  .vkg.has-main [data-slot-item=upload]{display:none!important}
}
@keyframes vkgFind{from{clip-path:inset(0 0 0 60%);opacity:.3}}
@media (pointer:coarse){.vkg-tool,.vkg-find{height:44px}.vkg-tool{width:44px}.vkg-find:not(.open){min-width:44px}.vkg-chip{height:38px}.vkg-find input{font-size:16px}}
@media (prefers-reduced-motion:reduce){.vkg *{transition:none!important;animation:none!important}}
`;

  // ---- A photo record as a row of the view -------------------------------------------------------------------------------
  const trashed = (photo) => { const meta = obj(photo.metadata); return !!(photo.trashed_at || photo.deleted_at || photo.in_trash || meta.trashed_at || meta.deleted_at || meta.in_trash); };
  const tagsOf = (photo) => [...new Set([...arr(photo.tags), ...arr(obj(photo.metadata).tags)].map((tag) => text(tag).replace(/^#+/, '').toLowerCase().replace(/\s+/g, '_')).filter(Boolean))];
  function kindOf(photo){
    const type = text(photo.content_type || photo.mime_type || obj(photo.metadata).mime_type).toLowerCase(), name = text(photo.file_name || photo.src).split(/[?#]/)[0];
    if (/^video\//.test(type) || photo.media_type === 'video' || /\.(mp4|mov|m4v|webm|ogv)$/i.test(name)) return 'video';
    if (/^audio\//.test(type)) return 'audio';
    return type && !/^image\//.test(type) ? 'document' : 'photo';
  }
  /** Pictures taken on this page keep showing their own file once they are uploaded: no grey while the server's arrives. */
  const local = new Map();
  window.addEventListener('fm:project-media-upload-resolved', (event) => { const { placeholderId, mediaId } = obj(event.detail), src = local.get(text(placeholderId)); if (src && mediaId) local.set(text(mediaId), src); });
  function rowOf(photo, project, facts, id){
    const meta = obj(photo.metadata), more = obj(facts.get(id)), kind = kindOf(photo), names = arr(photo.variants).length ? photo.variants : Object.keys(obj(photo.variants));
    if (photo.uploading && /^blob:/.test(text(photo.src)) && kind === 'photo') local.set(id, text(photo.src));
    const drawn = text(photo.markup_thumbnail?.revision) || (names.some((name) => /^thumb_\d+_markup$/.test(name)) ? text(photo.updated_at) || '1' : '') || (Object.keys(obj(more.variants)).concat(arr(more.variants)).some((name) => /^thumb_\d+_markup$/.test(name)) ? text(more.updated_at) || '1' : '');
    const added = text(photo.uploaded_at || meta.uploaded_at || photo.created_at || meta.created_at || photo.updated_at), size = Number(photo.width || more.width) ? { width: Number(photo.width || more.width), height: Number(photo.height || more.height) } : ['audio', 'document'].includes(kind) ? { width: 5, height: 6 } : {};
    return {
      id, media_id: photo.uploading ? '' : text(photo.media_id), at: (kind === 'photo' || kind === 'video') && text(photo.taken_at || meta.taken_at) || added, added, kind, title: text(photo.label || photo.title || photo.file_name || photo.alt), tags: tagsOf(photo),
      person_id: text(photo.uploaded_by_user_id || meta.uploaded_by_user_id || meta.actor_user_id), person_name: text(photo.uploaded_by_name || meta.uploaded_by_name || meta.actor_name), project_id: text(project?.id), project_title: text(project?.title || project?.address),
      ...size, content_type: text(photo.content_type || photo.mime_type), duration_ms: Number(meta.duration_ms) || 0, src: text(photo.thumb || photo.src), local: local.get(id) || '', sending: !!photo.uploading,
      ...(drawn ? { marked_up: true, revision: drawn } : {}), photo, project
    };
  }
  const receipt = (photo) => window.Portal?.PhotoFeed?.isReceiptMedia?.(photo) === true;

  // ---- The header: the slot photos.gallery.toolbar --------------------------------------------------------------------------
  const heads = new Map(); let seq = 0;
  const headOf = (ctx) => heads.get(text(ctx?.gallery?.key));
  function slots(){
    const S = window.AppSlots; if (!S?.has?.('photos.gallery.toolbar') || !window.FirstMatePhotosView) return null;
    if (slots.done) return S; slots.done = true;
    window.FirstMatePhotosView.tools((ctx, id) => headOf(ctx)?.parts[id]);
    S.handler('photos.gallery_upload', { state: (ctx) => ({ hidden: !headOf(ctx)?.upload() }), run: (ctx) => headOf(ctx)?.upload()?.() });
    S.handler('photos.gallery_toolbar_action', { state: (ctx, item) => { const tool = headOf(ctx)?.tool(item.id); return tool ? { pressed: !!tool.active } : { hidden: true }; }, run: (ctx, item, event) => headOf(ctx)?.tool(item.id)?.run(event?.target?.closest?.('button') || headOf(ctx).node) });
    S.source('photos.gallery.toolbar_actions', (ctx) => arr(ctx.gallery?.tools).map((tool, i) => ({ id: tool.id, kind: 'button', group: 'actions', priority: 400 + i, label: tool.label, icon: tool.icon, tooltip: tool.tooltip || tool.label, ...(tool.main ? { emphasis: 'primary' } : {}), action: { type: 'handler', id: 'photos.gallery_toolbar_action' } })));
    return S;
  }

  function mount(node, options = {}){
    if (!node) return null;
    node.__vkg?.destroy();
    V.addStyles('photo-gallery', STYLES);
    const o = { ...options }, orgId = text(o.orgId) || org(), key = `g${++seq}`, facts = new Map(), scope = obj(o.scope), projectId = text(scope.project_id);
    const idOf = (photo) => text(o.key?.(photo) || photo.media_id || photo.id || photo.src || photo.thumb);
    const layouts = arr(o.layouts).length ? o.layouts : ['mosaic'];
    let saved = 0; try { saved = Number(localStorage.getItem(SIZE_KEY)); } catch { /* a browser that keeps nothing */ }
    const view = { filter: { match: 'all', rules: [] }, layout: layouts.includes(o.look?.layout) ? o.look.layout : layouts[0], tiles: { size: o.look?.size || (V.TILE_WIDTH[saved] ? saved : 3) } };
    const root = el('<div class="vkg"><header class="vkg-head"><div class="vkg-name"><b></b><span></span></div></header><div class="vkg-body"></div></div>'), head = root.firstChild, body = root.lastChild, name = head.firstChild;
    const tags = new Set(projectId ? text(nav()?.read?.()?.mediaTags).split(',').filter(Boolean) : []), types = new Set();
    let raw = [], rows = [], query = '', seen = new Map(), api = null, dead = false, opened = false, handle = null, asking = 0;

    // ---- What there is, and which of it is shown ----------------------------------------------------------------------
    function build(){
      const from = arr(o.projects).length ? o.projects : [{ ...obj(o.project), photos: raw }], known = new Set();
      rows = from.flatMap((project) => arr(project.photos).filter((photo) => photo && trashed(photo) === !!o.trash && (o.receipts || !receipt(photo))).map((photo) => rowOf(photo, o.projects ? project : { id: projectId, title: text(o.project?.title), photos: raw }, facts, idOf(photo))))
        .filter((row) => row.id && !known.has(row.id) && known.add(row.id)).sort((a, b) => b.at.localeCompare(a.at));
      window.PlatformAPI?.media?.noteDirect?.(orgId, rows.map((row) => row.photo));
    }
    const words = (row) => [row.title, row.photo.alt, row.person_name, o.projects ? row.project_title : '', row.added ? V.dayLabel(V.dayKey(row.added)) : '', row.tags.map((tag) => `#${tag} ${tag.replace(/_/g, ' ')}`).join(' '), obj(facts.get(row.id)?.metadata).ai_description, arr(obj(facts.get(row.id)?.metadata).ai_keywords).join(' ')].join(' ').toLowerCase();
    function shown(){
      const needle = query.toLowerCase().replace(/^#/, '');
      return rows.filter((row) => (!types.size || types.has(row.kind)) && (!tags.size || row.tags.some((tag) => tags.has(tag))) && (!needle || seen.has(row.media_id) || words(row).includes(needle)));
    }
    /** A project's photos are also found by what is in them (docs/architecture/media-search.md). */
    function lookInside(){
      const asked = query, mine = ++asking; seen = new Map();
      if (!projectId || asked.length < 2 || !window.PlatformAPI?.search?.photos) return;
      setTimeout(async () => {
        if (mine !== asking || dead) return;
        const answer = await window.PlatformAPI.search.photos(orgId, { query: asked, projectId, limit: 100 }).catch(() => null);
        if (mine !== asking || dead || !answer?.available) return;
        seen = new Map(arr(answer.results).map((result) => [text(result.media_id), result.score])); if (seen.size) api?.set(shown());
      }, 350);
    }
    /** The records of a project's photos: their shapes, what a model saw in them; listing them asks for those still missing. */
    async function learn(){
      if (!projectId || o.trash) return;
      const answer = await window.PlatformAPI?.request?.(`/organizations/${encodeURIComponent(orgId)}/media?project_id=${encodeURIComponent(projectId)}`).catch(() => null);
      for (const media of arr(answer?.media)) facts.set(text(media.id || media.media_id), media);
    }
    const ask = () => { view.filter = { match: 'all', rules: [...[...tags].map((tag) => ({ field: 'tags', operator: 'equals', value: tag })), ...[...types].map((type) => ({ field: 'kind', operator: 'equals', value: type }))] }; handle?.update(); count(); };

    // ---- The header ---------------------------------------------------------------------------------------------------
    const find = el(`<label class="vkg-find"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" enterkeyhint="search" placeholder="${esc(L('photos_search', 'Search'))}" aria-label="${esc(L('photos_search', 'Search'))}"></label>`), input = find.lastChild;
    let typing = 0;
    input.addEventListener('focus', () => find.classList.add('open'));
    input.addEventListener('blur', () => { if (!input.value) find.classList.remove('open'); });
    input.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => { query = text(input.value); lookInside(); handle?.update(); count(); }, 120); });
    input.addEventListener('keydown', (event) => { if (event.key === 'Escape' && input.value) { event.stopPropagation(); input.value = ''; input.dispatchEvent(new Event('input')); } else if (event.key === 'Escape') input.blur(); });
    const keep = () => { if (o.onLook) o.onLook({ layout: view.layout, size: view.tiles.size }); else try { localStorage.setItem(SIZE_KEY, String(view.tiles.size)); } catch { /* as above */ } };
    const looks = el('<span class="vkg-look"></span>'), slider = V.sizeControl(view.tiles.size, { live: (size) => { V.setSize(view, size); handle?.update(); }, done: keep });
    looks.append(slider.node);
    const swap = layouts.length > 1 ? el('<button type="button" class="vkg-tool"><i class="fas" aria-hidden="true"></i></button>') : null;
    function drawLook(){
      slider.node.hidden = view.layout === 'list'; if (!swap) return;
      const label = view.layout === 'list' ? L('photos_as_tiles', 'Tiles') : L('photos_as_list', 'List'); swap.setAttribute('aria-label', label); swap.dataset.fmTooltip = label; swap.firstChild.className = `fas ${view.layout === 'list' ? 'fa-grip' : 'fa-list'}`;
    }
    if (swap) { looks.append(swap); swap.addEventListener('click', () => { view.layout = view.layout === 'list' ? layouts.find((layout) => layout !== 'list') : 'list'; drawLook(); handle.update(); keep(); }); }
    const tagged = el(`<button type="button" class="vkg-tool" aria-haspopup="dialog" aria-expanded="false" aria-label="${esc(L('photos_filter', 'Filter'))}" data-fm-tooltip="${esc(L('photos_filter', 'Filter'))}"><i class="fas ${o.types ? 'fa-filter' : 'fa-tag'}" aria-hidden="true"></i></button>`);
    const KINDS = [['photo', L('photos_kind_photo', 'Photos')], ['video', L('photos_kind_video', 'Videos')], ['audio', L('photos_kind_audio', 'Audio')], ['document', L('photos_kind_file', 'Files')]];
    function tally(of){ const found = new Map(); for (const row of rows) for (const value of of(row)) found.set(value, (found.get(value) || 0) + 1); return found; }
    tagged.addEventListener('click', () => V.popover(tagged, { label: L('photos_filter', 'Filter'), className: 'is-form', build(pop){
      const box = el('<div class="vkg-pick"></div>'), chip = (kind, value, label, n) => `<button type="button" class="vkg-chip" data-${kind}="${esc(value)}" aria-pressed="${(kind === 'tag' ? tags : types).has(value)}">${esc(label)}<span>${n}</span></button>`;
      const have = tally((row) => [row.kind]), named = tally((row) => row.tags); for (const tag of tags) if (!named.has(tag)) named.set(tag, 0);
      box.innerHTML = [o.types ? KINDS.filter(([id]) => have.has(id)).map(([id, label]) => chip('type', id, label, have.get(id))).join('') : '', [...named].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag, n]) => chip('tag', tag, tag.replace(/_/g, ' '), n)).join('')].filter(Boolean).map((html) => `<div>${html}</div>`).join('');
      box.addEventListener('click', (event) => {
        const one = event.target.closest('.vkg-chip'); if (!one) return; const set = one.dataset.tag !== undefined ? tags : types, value = one.dataset.tag ?? one.dataset.type;
        if (!set.delete(value)) set.add(value); one.setAttribute('aria-pressed', set.has(value)); ask(); route();
      });
      pop.append(box);
    } }));
    const route = () => { if (projectId && !nav()?.applying) nav()?.replace?.({ mediaTags: [...tags].sort().join(',') || null }, { source: 'project-media-tags', ownedKeys: ['mediaTags'] }); };
    const tools = () => arr(typeof o.tools === 'function' ? o.tools() : o.tools).filter(Boolean);
    const me = { node: head, parts: { search: find, density: looks, tags: tagged }, upload: () => typeof o.upload === 'function' && !o.trash ? o.upload : null, tool: (id) => tools().find((tool) => tool.id === id) };
    let slot = null, plain = null;
    const given = () => tools().map(({ id, label, icon, tooltip, main }) => ({ id, label, icon, tooltip, main: !!main }));
    let drawnTools = '';
    function drawHead(){
      root.classList.toggle('has-main', tools().some((tool) => tool.main));
      const some = rows.some((row) => row.tags.length) || tags.size > 0;
      tagged.hidden = !some && !(o.types && tally((row) => [row.kind]).size > 1); tagged.classList.toggle('on', tags.size + types.size > 0);
      find.hidden = !rows.length; looks.hidden = !rows.length;
      const now = JSON.stringify([given(), tools().map((tool) => !!tool.active), !!me.upload()]);
      if (slot) { if (now !== drawnTools) slot.update({ gallery: { key, tools: given() } }); }
      else if (plain && now !== drawnTools) {
        plain.replaceChildren(find, looks, tagged, ...tools().map((tool) => { const button = el(`<button type="button" class="vkg-tool" data-slot-item="${esc(tool.id)}" aria-label="${esc(tool.label)}" data-fm-tooltip="${esc(tool.tooltip || tool.label)}"><i class="fas ${esc(tool.icon)}" aria-hidden="true"></i></button>`); button.classList.toggle('on', !!tool.active); button.addEventListener('click', () => me.tool(tool.id)?.run(button)); return button; }));
        if (me.upload()) { const add = el(`<button type="button" class="vkg-tool" data-slot-item="upload" aria-label="${esc(L('photos_upload', 'Upload'))}" data-fm-tooltip="${esc(L('photos_upload', 'Upload'))}"><i class="fas fa-arrow-up-from-bracket" aria-hidden="true"></i></button>`); add.addEventListener('click', () => me.upload()?.()); plain.append(add); }
      }
      drawnTools = now;
    }
    const counted = (n) => o.counted ? o.counted(n) : n === 1 ? L('photos_one', '1 photo') : L('photos_many', '{count} photos', { count: n.toLocaleString() });
    function count(){
      const all = rows.length, now = tags.size || types.size || query ? shown().length : all;
      name.firstChild.textContent = text(o.title); name.firstChild.hidden = !text(o.title); name.lastChild.textContent = !all ? '' : now !== all ? `${now.toLocaleString()} / ${all.toLocaleString()}` : text(o.title) ? all.toLocaleString() : counted(all); drawHead();
    }

    // ---- The view ------------------------------------------------------------------------------------------------------
    const FILE = { audio: 'fa-headphones', document: 'fa-file-lines' };
    const file = (row) => `<span class="vkg-file"><i class="fas ${/pdf/.test(row.content_type) ? 'fa-file-pdf' : FILE[row.kind]}" aria-hidden="true"></i><b>${esc(row.title)}</b></span>`;
    const top = el('<div class="vkg-top"></div>');
    function drawTop(){ const html = o.top?.() || ''; if (top.html === html) return; top.html = html; top.innerHTML = html; filled(); api?.top_changed(); }
    /** Folders are something to see: no "nothing here" under them. */
    function filled(){ api?.top.classList.toggle('is-filled', !!top.querySelector('[data-fills]')); }
    const lose = (ids) => { const gone = new Set(ids); raw = raw.filter((photo) => !gone.has(idOf(photo))); rows = rows.filter((row) => !gone.has(row.id)); };
    const gallery = {
      pinned: o.pinned ? (row) => o.pinned(row.photo) : undefined, days: () => typeof o.days === 'function' ? o.days(view.layout) : o.days, quiet: o.quiet, over: o.over, keep: o.keep,
      thumb: (row) => o.thumb?.(row.photo) || (row.kind === 'audio' || row.kind === 'document' ? file(row) : ''), card: o.card ? (row) => o.card(row.photo) : undefined, line: o.line ? (row) => o.line(row.photo) : undefined, ratio: o.ratio,
      badge: o.badge ? (row) => o.badge(row.photo) : undefined, face: (row) => [o.badge?.(row.photo), o.face?.(row.photo), o.card && !o.face ? o.card(row.photo) : ''].join(''),
      select: o.select, trash: o.trash, basics: o.basics, download: o.download, remove: o.remove,
      actions: (items) => arr(o.actions?.(items.map((row) => row.photo))).map((action) => ({ ...action, run: (chosen, tell) => action.run(chosen.map((row) => row.photo), tell) })),
      project: () => o.projects ? undefined : { ...obj(o.project), id: projectId, photos: raw }, onList: (photos, project) => { if (!o.projects) raw = photos; o.onList?.(photos, project); },
      told(detail){
        const ids = arr(detail.ids).map(text);
        if (detail.action === 'tags') { for (const row of rows) if (ids.includes(row.id)) { row.tags = arr(detail.tags); row.photo.tags = row.tags; row.photo.metadata = { ...obj(row.photo.metadata), tags: row.tags }; } drawHead(); return; }
        if (detail.action === 'rename') { for (const row of rows) if (ids.includes(row.id)) row.title = row.photo.label = text(detail.title); return; }
        const away = detail.action === 'move' ? projectId && text(detail.project_id || detail.project?.id) !== projectId : ['trash', 'hard_delete', 'restore'].includes(detail.action);
        if (!away || !rows.some((row) => ids.includes(row.id))) return;
        lose(ids); if (detail.action === 'move') o.onList?.(raw, o.project); count();
      },
      saveTags: o.saveTags, addFiles: me.upload() && o.addFiles, tagged: (id, next) => { const row = rows.find((one) => one.id === id); if (row) o.onTags?.(row.photo, next); },
      open: o.open ? (row, order, tile) => o.open(row.photo, order.map((one) => one.photo), tile) : undefined, viewer: () => ({ viewer: typeof o.viewer === 'function' ? o.viewer() : o.viewer, project: o.project }),
      drag: o.drag ? (row, event, chosen) => o.drag(row.photo, event, chosen.map((one) => one.photo)) : undefined, add: me.upload() ? () => me.upload()?.() : undefined, empty: o.empty, bare: (is) => root.classList.toggle('is-bare', is),
      changed: () => o.changed?.(), ready(given){
        api = given; api.top.append(top); filled(); drawTop();
        if (o.openId && !opened) { const wanted = text(o.openId), row = rows.find((one) => [one.id, text(one.photo.id)].includes(wanted)); if (row) { opened = true; setTimeout(() => { if (!dead) api.open(row.id); }); } }
      }
    };
    raw = arr(o.photos); build();
    node.replaceChildren(root); drawLook();
    heads.set(key, me);
    const S = slots();
    if (S) { drawnTools = JSON.stringify([given(), tools().map((tool) => !!tool.active), !!me.upload()]); const spot = document.createElement('div'); spot.className = 'vkg-plain'; head.append(spot); slot = S.mount(spot, 'photos.gallery.toolbar', { context: { gallery: { key, tools: given() } } }); } else { plain = el('<div class="vkg-plain"></div>'); head.append(plain); }
    count();
    // Shapes first, so nothing moves when they come; not waited for longer than a person notices.
    const known = learn().then(() => { if (!dead) { build(); count(); } }); let first = true, late = false;
    void known.then(() => { if (late && !dead) api?.set(shown()); });
    handle = V.mount(body, { orgId, kind: 'photos', surface: projectId ? 'project' : scope.contact_id ? 'contact' : 'gallery', scope, definition: () => view, search: () => query, sizes: true, gallery,
      change: (mutate, how) => { mutate(view); if (how?.size) { slider.set(view.tiles.size); keep(); } }, open: { project: o.openProject }, clear: () => { tags.clear(); types.clear(); query = input.value = ''; find.classList.remove('open'); seen = new Map(); ask(); route(); },
      read: async () => { if (first) { first = false; if (projectId && rows.some((row) => !row.width && row.media_id)) { const quick = await Promise.race([known.then(() => true), new Promise((done) => setTimeout(done, 350, false))]); late = !quick; } } return { rows: shown(), next: '' }; } });
    const heard = (event) => { if (!event.detail?.ids) return; gallery.told(event.detail); };
    const sent = (event) => { const { placeholderId, mediaId } = obj(event.detail); if (rows.some((row) => row.id === text(placeholderId))) api?.rename(text(placeholderId), text(mediaId)); };
    window.addEventListener('fm:photos:changed', heard); window.addEventListener('fm:project-media-upload-resolved', sent);
    const self = {
      root, get api(){ return api; },
      /** The record's list as it is now; what differs is drawn, what is looked at, searched and selected stays. */
      set(photos, next = {}){ Object.assign(o, next); gallery.empty = o.empty; if (o.projects) o.projects = next.projects || o.projects; else raw = arr(photos); build(); count(); drawTop(); api?.set(shown()); },
      /** What the host draws on the tiles, above them or in the header changed, not which photos there are. */
      draw(){ drawTop(); drawHead(); api?.redraw(); },
      tools: drawHead,
      /** Tiles or a list, and the size, when the host's address says so. */
      look(next = {}){
        const size = Number(next.size) || view.tiles.size, layout = layouts.includes(next.layout) ? next.layout : view.layout;
        if (size === view.tiles.size && layout === view.layout) return;
        view.layout = layout; V.setSize(view, size); slider.set(size); drawLook(); handle.update();
      },
      /** Opens one: false when it is not here. */
      show(id){ const row = rows.find((one) => [one.id, text(one.photo.id)].includes(text(id))); if (!row) return false; api?.open(row.id); return true; },
      destroy(){ if (dead) return; dead = true; heads.delete(key); window.removeEventListener('fm:photos:changed', heard); window.removeEventListener('fm:project-media-upload-resolved', sent); slot?.destroy(); handle?.destroy(); root.remove(); if (node.__vkg === self) node.__vkg = null; }
    };
    return node.__vkg = self;
  }

  window.FirstMatePhotoGallery = { mount, of: (node) => node?.__vkg || null };
})();
