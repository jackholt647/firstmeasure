/**
 * Photos (docs/architecture/feed-views.md, "Photos"): every photo and video, newest first, by day. The one drawing of
 * photos: the Photos view, the Photos app, a widget, and, through photo-gallery.js, a project's Photos, a contact's media,
 * Docs and a channel's files.
 *
 * Where each photo goes is worked out from its shape (`plan`), so only the tiles near the window exist, a day out of sight
 * costs one empty box, and a change of size, a new photo or a deleted one moves the tiles that stay. Nothing is drawn
 * again for a selection, a hover or a page of older photos.
 *
 * host.gallery (photo-gallery.js) adds what one record's own photos have: pinned ones first, badges, the record's own
 * actions, thumbnails drawn by the host. Everything in it is optional.
 */
(function(){
  'use strict';
  const V = window.FirstMateViewKinds; if (!V || V.has('photos')) return;
  const { esc, text, arr, el, L } = V;
  const GAP = 6, HEAD = 40, AFTER = 14, LINE = 60, DAY = 190, BESIDE = 22, EASE = 'cubic-bezier(.2,.8,.2,1)';
  const STYLES = `
.fmvk-photos{position:relative}
.fmvk-photos .fmvk-scroll{touch-action:pan-y;overflow-anchor:none;outline:none;padding-top:0}
.fmvk-photos.is-dragging{user-select:none}
.fmvk-photos>.fmc-bar{color:#fff;font-weight:700}
.fmc-host>.fmc-bar{transition:transform .24s ${EASE},opacity .18s,filter .15s}
.fmc-host.vkp-hides-camera>.fmc-bar{transform:translateY(calc(100% + 20px));opacity:0;pointer-events:none}
.fmc-host:not(.fmc-host-desktop) .fmvk-photos .fmvk-scroll,.fmvk-photos.fmc-host:not(.fmc-host-desktop) .fmvk-scroll{padding-bottom:calc(84px + env(safe-area-inset-bottom,0px))}
.vkp-days{position:relative}
.vkp-day{position:absolute;contain:size layout style}
.vkp-day>.fmvk-day{position:relative;display:flex;align-items:center;gap:8px;height:${HEAD}px;margin:0 -4px;padding:0 4px;white-space:nowrap;overflow:hidden}
.vkp-day.is-top>.fmvk-day{position:sticky}
.vkp-day>.fmvk-day b{font-weight:800;flex:none;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.vkp-day .vkp-n{flex:none;color:var(--vk-muted);font-weight:600}
.vkp-day .vkp-where{display:flex;gap:2px;min-width:0;margin-left:4px;overflow:hidden}
.vkp-where button,.vkp-where span{min-width:0;max-width:240px;padding:3px 7px;border:0;border-radius:6px;background:none;color:var(--vk-muted);font:inherit;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vkp-where button{cursor:pointer}.vkp-where button:hover{background:var(--vk-hover);color:var(--vk-text)}
.vkp-tiles{position:relative}
.vkp-photo{position:absolute;border-radius:8px;transform-origin:0 0;contain:size layout style}
.vkp-photo.leaving{opacity:0;scale:.8;transition:opacity .18s ease-in,scale .18s ease-in;transform-origin:center;pointer-events:none}
.vkp-open{position:absolute;inset:0;width:100%;height:100%;padding:0;border:0;border-radius:inherit;overflow:hidden;background:var(--fm-surface-3,#e4e7ec);color:var(--vk-muted);font:inherit;cursor:pointer;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;transition:transform .18s ${EASE},border-radius .18s}
.vkp-open:focus-visible{outline:3px solid var(--primary,#d93025);outline-offset:2px}
.vkp-photo img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block;opacity:0;-webkit-user-drag:none;user-select:none}
.vkp-photo.is-on img{opacity:1}
.vkp-photo.is-late img{transition:opacity .2s ease-out}
.vkp-photo.is-off .vkp-open::before{content:'\\f03e';font:900 20px/1 'Font Awesome 6 Free';opacity:.45}
.vkp-photo.is-off[data-kind=video] .vkp-open::before{content:'\\f03d'}
.vkp-video{position:absolute;right:7px;bottom:7px;display:flex;align-items:center;gap:5px;height:20px;padding:0 7px;border-radius:999px;background:rgba(16,24,40,.62);color:#fff;font-size:11px;font-weight:600;pointer-events:none;transition:opacity .15s}
.vkp-video i{font-size:8px}
.vkp-tick{position:absolute;left:0;top:0;width:38px;height:38px;display:none;place-items:center;opacity:0;cursor:pointer;transition:opacity .15s,display .15s allow-discrete}
.vkp-tick::before{content:'\\f00c';display:grid;place-items:center;width:22px;height:22px;box-sizing:border-box;border:2px solid #fff;border-radius:50%;background:rgba(16,24,40,.28);box-shadow:0 0 0 .5px rgba(16,24,40,.25);color:transparent;font:900 10px/1 'Font Awesome 6 Free';transition:background .15s,color .15s,transform .18s ${EASE}}
.is-picking .vkp-tick,.vkp-photo.is-picked .vkp-tick{display:grid;opacity:1}
.vkp-photo.is-picked .vkp-tick::before{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff);transform:scale(1.04)}
.vkp-photo.is-picked .vkp-open{transform:scale(.9);border-radius:10px}
.vkp-over{position:absolute;inset:0;border-radius:inherit;overflow:hidden;pointer-events:none;animation:vkpIn .16s ease-out}
.vkp-over.leaving{opacity:0;transition:opacity .16s ease-in}
.vkp-over::before{content:'';position:absolute;inset:auto 0 0;height:76px;max-height:60%;background:linear-gradient(to top,rgba(10,14,20,.72),rgba(10,14,20,0))}
.vkp-over::after{content:'';position:absolute;inset:0 0 auto;height:54px;max-height:40%;background:linear-gradient(to bottom,rgba(10,14,20,.36),rgba(10,14,20,0));z-index:-1}
.vkp-info{position:absolute;left:11px;right:11px;bottom:8px;display:grid;color:#fff;font-size:12px;line-height:1.4;text-align:left}
.vkp-info>*{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vkp-info b{font-size:13px;font-weight:700}
.vkp-photo:has(>.vkp-over:not(.leaving))>.vkp-video{opacity:0}
.vkp-more{position:absolute;right:5px;top:5px;width:28px;height:28px;border:0;border-radius:8px;background:none;color:#fff;font-size:14px;cursor:pointer;pointer-events:auto;filter:drop-shadow(0 0 2px rgba(0,0,0,.55))}
.vkp-more:hover,.vkp-more[aria-expanded=true]{background:rgba(16,24,40,.5)}
.vkp-more:focus-visible{outline:2px solid #fff;outline-offset:-2px}
.vkp-badge{position:absolute;right:6px;top:6px;max-width:calc(100% - 44px);pointer-events:none;transition:opacity .15s}
.vkp-photo:has(>.vkp-over:not(.leaving))>.vkp-badge{opacity:0}
.vkp-wait{position:absolute;left:7px;bottom:7px}
.vkp-photo.is-sending .vkp-open::after{content:'';position:absolute;right:9px;top:9px;width:15px;height:15px;box-sizing:border-box;border:2px solid rgba(255,255,255,.95);border-right-color:transparent;border-radius:50%;filter:drop-shadow(0 0 2px rgba(0,0,0,.6));animation:vkpTurn .8s linear infinite}
.vkp-photo.is-sending img{filter:brightness(.82)}
@media (hover:hover){.vkp-photo:hover .vkp-tick{display:grid;opacity:1}}
@starting-style{.is-picking .vkp-tick,.vkp-photo.is-picked .vkp-tick{opacity:0}}
@media (hover:hover){@starting-style{.vkp-photo:hover .vkp-tick{opacity:0}}}
.vkp-photo.is-line{border-radius:10px;transition:background .12s}
.vkp-photo.is-line:hover{background:var(--vk-hover)}
.is-line .vkp-open{display:grid;grid-template-columns:64px minmax(0,1.4fr) minmax(0,1fr) auto;align-items:center;gap:14px;padding:6px 14px 6px 6px;background:none!important;color:var(--vk-text);font-size:14px;text-align:left;transform:none!important}
.is-line .vkp-open::before{display:none!important}
.is-line .vkp-thumb{position:relative;width:64px;height:48px;border-radius:7px;overflow:hidden;background:var(--fm-surface-3,#e4e7ec)}
.is-line .vkp-open b,.is-line .vkp-open>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.is-line .vkp-open>span:not(.vkp-thumb){color:var(--vk-muted)}
.is-line .vkp-tick{left:6px;top:6px}
.is-line.is-picked{background:var(--fm-brand-soft,color-mix(in srgb,var(--primary,#d93025) 9%,transparent))}
.is-line .vkp-video{right:auto;left:44px;bottom:10px;padding:0 6px;width:20px}.is-line .vkp-video span{display:none}
.is-line .vkp-badge{right:84px;top:50%;translate:0 -50%}
.is-card .vkp-open{border:1px solid var(--vk-line);background:var(--vk-surface);text-align:left;color:var(--vk-text)}
.is-card .vkp-open:hover{border-color:var(--fm-border-strong,#d0d5dd)}
.is-card .vkp-face{position:absolute;inset:0 0 58px;overflow:hidden;background:var(--fm-surface-2,#f8fafc)}
.is-card .vkp-foot{position:absolute;inset:auto 0 0;height:58px;display:grid;align-content:center;gap:2px;padding:0 12px;border-top:1px solid var(--vk-line);font-size:12px;color:var(--vk-muted)}
.vkp-foot>*{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vkp-foot b{font-size:13px;font-weight:650;color:var(--vk-text)}
.vkp-loose{display:flex;align-items:center;gap:6px;min-width:0;padding:8px 0 2px}
.vkp-loose.is-inline{padding:0;flex:none;flex-direction:row;height:auto;container-type:normal}
.vkp-chip{display:inline-flex;align-items:center;gap:7px;min-width:0;height:30px;padding:0 11px;border:1px solid var(--vk-line);border-radius:999px;background:var(--vk-surface);color:var(--fm-text-2,#344054);font:inherit;font-size:13px;font-weight:600;cursor:pointer;transition:background .15s,border-color .15s}
.vkp-chip span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vkp-chip i{font-size:11px;color:var(--vk-muted)}
.vkp-chip:hover{background:var(--vk-hover)}
.vkp-chip:focus-visible,.vkp-where button:focus-visible,.vkp-fresh:focus-visible,.vkp-act:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.vkp-chip[aria-pressed=true]{border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025));background:var(--fm-brand-soft,color-mix(in srgb,var(--primary,#d93025) 9%,transparent))}
.vkp-chip[aria-pressed=true] i{color:inherit}
.vkp-fresh{position:absolute;left:50%;top:10px;z-index:4;display:flex;align-items:center;gap:7px;height:32px;padding:0 13px;border:0;border-radius:999px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:inherit;font-size:13px;font-weight:700;box-shadow:0 6px 20px rgba(16,24,40,.22);cursor:pointer;transform:translate(-50%,0);transition:transform .24s ${EASE},opacity .18s}
.vkp-fresh.off{transform:translate(-50%,-52px);opacity:0;pointer-events:none}
.vkp-bar{position:absolute;left:50%;bottom:calc(14px + env(safe-area-inset-bottom,0px));z-index:5;display:flex;align-items:center;gap:4px;max-width:calc(100% - 20px);height:50px;padding:0 7px;box-sizing:border-box;border:1px solid var(--vk-line);border-radius:14px;background:var(--fm-elevated,#fff);color:var(--vk-text);box-shadow:var(--fm-shadow-lg,0 18px 50px rgba(16,24,40,.18));transform:translate(-50%,0);transition:transform .24s ${EASE},opacity .18s}
.vkp-bar.off{transform:translate(-50%,calc(100% + 24px));opacity:0;pointer-events:none}
.vkp-bar app-slot{min-width:0;gap:2px}
.vkp-count{display:flex;align-items:center;gap:4px;padding-right:8px;font-size:14px;font-weight:700;white-space:nowrap}
.vkp-bar .fm-slot-item,.vkp-act{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-width:36px;min-height:36px;height:36px;padding:0 10px;border:0;border-radius:9px;background:none;color:var(--vk-text);font:inherit;font-size:13px;font-weight:600;white-space:nowrap;cursor:pointer}
.vkp-bar .fm-slot-item:hover,.vkp-act:hover,.vkp-act[aria-expanded=true]{background:var(--vk-hover);color:var(--vk-text)}
.vkp-bar .fm-slot-item[data-emphasis=danger],.vkp-act.danger{background:none;color:var(--fm-danger,#b42318)}
.vkp-bar .fm-slot-item[data-emphasis=danger]:hover,.vkp-act.danger:hover{background:var(--fm-danger-soft,rgba(180,35,24,.08))}
.vkp-bar .fm-slot-item[aria-disabled=true]{opacity:.5}
.fmvk-photos.drop::after{content:'\\f093';position:absolute;inset:8px;z-index:6;display:grid;place-items:center;border:2px dashed var(--primary,#d93025);border-radius:14px;background:color-mix(in srgb,var(--vk-surface) 82%,transparent);color:var(--primary-readable,var(--primary,#d93025));font:900 30px/1 'Font Awesome 6 Free';pointer-events:none}
.fmvk-empty .vkp-go{height:38px;padding:0 16px;border:0;border-radius:10px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:inherit;font-weight:700;cursor:pointer}
.vkp-tool{display:inline-grid;place-items:center;width:36px;height:36px;border:0;border-radius:9px;background:none;color:var(--fm-text-2,#475467);font-size:15px;cursor:pointer}
.vkp-tool:hover{background:var(--fm-hover,#f2f4f7);color:var(--fm-text,#101828)}
@keyframes vkpIn{from{opacity:0}}@keyframes vkpTurn{to{transform:rotate(360deg)}}
@container vk (max-width:560px){.vkp-day .vkp-where{display:none}.is-line .vkp-open{grid-template-columns:64px minmax(0,1fr) auto}.is-line .vkp-who{display:none}}
@media (pointer:coarse){.vkp-tick{width:44px;height:44px}.vkp-tick::before{width:25px;height:25px}.vkp-chip{height:38px}.vkp-bar{height:58px}.vkp-bar .fm-slot-item,.vkp-act,.vkp-tool{min-width:44px;height:44px}}
@media (prefers-reduced-motion:reduce){.vkp-bar,.vkp-fresh,.vkp-photo.leaving,.vkp-over{transition:none!important;animation:none!important}}
`;
  /** The picture's address at the size it is drawn: the signed one its page brought, else the file route (media-direct.md). */
  function pictureUrl(orgId, item, px, plain){
    if (item.local || !item.media_id) return item.local || text(item.src);
    const need = px * Math.min(2, window.devicePixelRatio || 1);
    // Drawn on: the picture with what is on it.
    if (item.marked_up && item.kind !== 'video' && !plain) return window.PlatformAPI.media.markupThumbnailUrl(orgId, item.media_id, need <= 340 ? 320 : 640, item.revision);
    return window.PlatformAPI.media.imageUrl(orgId, item.media_id, need <= 340 ? 'thumb_320' : need <= 1000 ? 'thumb_640' : 'display');
  }
  const nameOf = (item) => text(item.title) || text(item.project_title) || (item.kind === 'video' ? L('photos_video', 'Video') : L('photo', 'Photo'));
  const long = (ms) => { const s = Math.round(Number(ms) / 1000); return s > 0 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : ''; };
  const actions = () => V.library('photo-actions');

  /**
   * The rows of a box that shows no more than fits (a dashboard tile, `host.fill`; GP-800): whole pictures in full rows that
   * together are exactly `width` by `height`, so none is cut off. Rows near the asked height are tried and the set that
   * needs the least stretching wins; what is left is cropped off the pictures' edges. Without a height (a chat message) it
   * is as tall as its rows, three at most. Pure.
   */
  function fillRows(items, width, height, target){
    if (!items.length || width < 1) return [];
    const full = (row) => { const room = width - GAP * (row.items.length - 1), used = row.items.reduce((sum, cell) => sum + cell.width, 0); let left = room;
      return { height: row.height * room / used, items: row.items.map((cell, i) => { const w = i === row.items.length - 1 ? left : Math.round(cell.width * room / used); left -= w; return { item: cell.item, width: w }; }) }; };
    if (!height) {
      const rows = V.justify(items, width, Math.min(target, width * .6), GAP), short = rows.length > 1 && rows.length <= 3 && rows.at(-1).height * 1.6 > full(rows.at(-1)).height;
      return rows.length > 3 ? rows.slice(0, 3) : short ? [...rows.slice(0, -1), { ...full(rows.at(-1)), height: Math.round(full(rows.at(-1)).height) }] : rows;
    }
    let best = null;
    for (let at = .5; at <= 2.01; at += .05) {
      const rows = V.justify(items, width, Math.min(height, target * at), GAP).map(full);
      let used = 0;
      for (let n = 1; n <= rows.length; n++) {
        used += rows[n - 1].height; const stretch = (height - GAP * (n - 1)) / used; if (stretch <= 0) break;
        const cost = Math.abs(Math.log(stretch)) + .3 * Math.abs(Math.log(at));
        if (!best || cost < best.cost) best = { cost, stretch, rows: rows.slice(0, n) };
      }
    }
    let left = height - GAP * (best.rows.length - 1);
    return best.rows.map((row, i) => { const h = i === best.rows.length - 1 ? left : Math.round(row.height * best.stretch); left -= h; return { ...row, height: Math.max(1, h) }; });
  }

  // ---- The bar of what can be done with the selected photos: the slot photos.gallery.dock ----------------------------
  const bars = new Map(); let barSeq = 0;
  const barOf = (ctx) => bars.get(text(ctx?.gallery?.key));
  function slots(){
    const S = window.AppSlots;
    if (!S?.has?.('photos.gallery.dock')) return null;
    if (slots.done) return S;
    slots.done = true;
    const does = (id) => ({ state: (ctx) => barOf(ctx)?.state(id) || { hidden: true }, run: (ctx, item, event) => barOf(ctx)?.run(id, event?.target?.closest?.('button') || barOf(ctx).node) });
    S.handler('photos.gallery_restore', does('restore'));
    S.handler('photos.gallery_delete', does('delete'));
    S.handler('photos.gallery_delete_forever', does('delete_forever'));
    S.handler('photos.gallery_selection_action', { state: (ctx, item) => barOf(ctx)?.state(item.id) || {}, run: (ctx, item, event) => barOf(ctx)?.run(item.id, event?.target?.closest?.('button') || barOf(ctx).node) });
    S.source('photos.gallery.selection_actions', (ctx) => arr(ctx.gallery?.actions).map((action, i) => ({ id: action.id, kind: 'button', group: 'host', priority: 100 + i, label: action.label, icon: action.icon, action: { type: 'handler', id: 'photos.gallery_selection_action' }, ...(action.last ? { overflow_priority: 0 } : {}) })));
    return S;
  }
  /** The parts of the gallery's rows that are not plain buttons; a gallery's toolbar gives its own (photo-gallery.js). */
  const parts = { bar: (ctx, id) => barOf(ctx)?.part(id), tools: null };
  function part(ctx, item){ const none = document.createElement('span'); none.hidden = true; return parts.bar(ctx, item.id) || parts.tools?.(ctx, item.id) || none; }
  function registerParts(){ if (registerParts.done || !window.AppSlots?.control) return; registerParts.done = true; window.AppSlots.control('photos.gallery_part', { render: part, update(){} }); }

  function mount(root, host){
    const G = host.gallery || {}, mine = [], key = `p${++barSeq}`;
    const pager = V.pager(host, { limit: (cursor) => cursor ? 120 : 60, arrived: (items) => window.PlatformAPI?.media?.noteDirect?.(host.orgId, items) });
    root.innerHTML = '<div class="fmvk-scroll" tabindex="-1"><div class="vkp-top" data-top></div><div class="vkp-days" data-days></div><div class="fmvk-wait" data-wait><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i></div><div class="fmvk-end" data-end></div></div>';
    const scroll = root.querySelector('.fmvk-scroll'), top = root.querySelector('[data-top]'), days = root.querySelector('[data-days]'), wait = root.querySelector('[data-wait]');
    let size = V.sizeOf(host.definition()), width = 0, tall = 0, topped = 0, asked = '', dead = false, loaded = false, frame = 0, groups = [], total = 0, order = [], place = new Map(), filled = -1e9, over = null, fast = 0, lastTop = 0;
    const tiles = new Map(), parked = new Map(), boxes = new Map(), picked = new Map();
    const scoped = () => !!(host.scope?.project_id || host.scope?.contact_id);
    const look = () => { const layout = host.definition().layout; return layout === 'list' ? 'line' : layout === 'cards' ? 'card' : 'tile'; };
    let shape = look();

    // ---- Where everything goes ------------------------------------------------------------------------------------
    /** The photos in order: what was just added here first, until the server's own page has it. */
    function rows(){
      if (!mine.length) return pager.items;
      const known = new Set(pager.items.map((item) => item.id));
      return [...mine.filter((item) => !known.has(item.id)), ...pager.items];
    }
    function cellsOf(items){
      if (shape === 'line') return { cells: items.map((item, i) => ({ item, x: 0, y: i * (LINE + 2), w: width, h: LINE })), height: items.length * (LINE + 2) };
      if (shape === 'card') {
        const gap = 12, columns = Math.max(1, Math.floor((width + gap) / (V.TILE_WIDTH[size] * (width < 560 ? .85 : 1) + gap))), w = (width - gap * (columns - 1)) / columns, h = G.ratio ? Math.round(w * G.ratio) : Math.round(w * .92) + 58;
        return { cells: items.map((item, i) => ({ item, x: Math.round((i % columns) * (w + gap)), y: Math.floor(i / columns) * (h + gap), w: Math.floor(w), h })), height: Math.ceil(items.length / columns) * (h + gap) };
      }
      const cells = []; let y = 0;
      // A phone's rows follow its width: the picture of a small screen is not a wide one's cut down.
      for (const row of V.justify(items, width, V.ROW_HEIGHT[size] * (width < 560 ? .74 : 1), GAP)) { let x = 0; for (const { item, width: w } of row.items) { cells.push({ item, x, y, w, h: row.height }); x += w + GAP; } y += row.height + GAP; }
      return { cells, height: y };
    }
    function plan(){
      if (host.fill) {
        let y = 0; order = []; place = new Map(); const cells = [], group = { key: 'fill', label: '', head: 0, left: 0, wide: width, top: 0, items: [], cells, last: true };
        for (const row of fillRows(rows(), width, host.fill === 'content' ? 0 : tall, V.ROW_HEIGHT[size])) { let x = 0; for (const { item, width: w } of row.items) { const cell = { item, x, y, w, h: row.height, top: y, left: x }; cells.push(cell); place.set(item.id, cell); order.push(item); x += w + GAP; } y += row.height + GAP; }
        total = group.height = Math.max(0, y - GAP); groups = cells.length ? [group] : []; return;
      }
      const all = rows(), stamps = G.pinned ? new Map(all.map((item) => [item.id, G.pinned(item)]).filter(([, at]) => at)) : new Map();
      const pinned = all.filter((item) => stamps.has(item.id)).sort((a, b) => stamps.get(b.id).localeCompare(stamps.get(a.id))), rest = pinned.length ? all.filter((item) => !stamps.has(item.id)) : all;
      const list = [...(pinned.length ? [{ key: 'pinned', items: pinned, label: L('photos_pinned', 'Pinned'), icon: 'fa-thumbtack' }] : []), ...(G.days?.() === false ? (rest.length ? [{ key: 'all', items: rest, label: '' }] : []) : V.byDay(rest).map((day) => ({ key: day.key || 'none', items: day.items, label: !day.key && day.items.every((item) => item.satellite || /^satellite/.test(text(item.id))) ? L('photos_satellite', 'Satellite') : V.dayLabel(day.key), day: true })))];
      let y = 0, shelf = []; order = []; place = new Map(); groups = [];
      const put = (group, cells, height, left, wide) => {
        const head = group.label ? HEAD : 0, full = { ...group, cells, head, left, wide, top: y, height: head + height + AFTER, last: group === list.at(-1) };
        for (const cell of cells) { cell.top = y + head + cell.y; cell.left = left + cell.x; place.set(cell.item.id, cell); order.push(cell.item); }
        groups.push(full); return full.height;
      };
      // Days of a few photos stand beside each other while there is room; a full shelf grows to the edge.
      const sum = (rows, of) => rows.reduce((n, row) => n + of(row), 0), H = V.ROW_HEIGHT[size];
      const close = (full) => {
        if (!shelf.length) return;
        const room = width - BESIDE * (shelf.length - 1) - GAP * sum(shelf, (day) => day.items.length - 1), h = Math.round(full ? Math.max(H, Math.min(H * 1.6, room / sum(shelf, (day) => day.ratio))) : H);
        let x = 0, tall = 0;
        for (const day of shelf) { let at = 0; const cells = day.items.map((item) => { const w = Math.floor(V.shapeOf(item) * h), cell = { item, x: at, y: 0, w, h }; at += w + GAP; return cell; }), wide = Math.min(width, Math.max(DAY, at - GAP)); tall = Math.max(tall, put(day, cells, h + GAP, x, wide)); x += wide + BESIDE; }
        y += tall; shelf = [];
      };
      for (const group of list) {
        const ratio = group.day && shape === 'tile' && width >= 560 ? sum(group.items.slice(0, 40), V.shapeOf) : Infinity, wide = Math.max(DAY, ratio * H + GAP * (group.items.length - 1));
        if (wide > width) { close(false); const { cells, height } = cellsOf(group.items); y += put(group, cells, height, 0, width); continue; }
        if (shelf.length && shelf.used + BESIDE + wide > width) close(true);
        shelf.used = (shelf.length ? shelf.used + BESIDE : 0) + wide; shelf.push(Object.assign(group, { ratio }));
      }
      close(false); total = y;
    }

    // ---- Tiles ----------------------------------------------------------------------------------------------------
    const words = (item) => [text(item.person_name), V.clock(item.at)].filter(Boolean).join(' · ');
    function inner(item){
      if (shape === 'line' && G.line) return G.line(item);
      if (shape === 'card' && G.card) return G.card(item);
      if (shape === 'line') return `<span class="vkp-thumb">${G.thumb?.(item) || '<img alt="" decoding="async" draggable="false">'}</span><b>${esc((!scoped() && text(item.project_title)) || nameOf(item))}</b><span class="vkp-who">${esc(item.person_name || '')}</span><span>${esc(G.days?.() === false ? new Date(item.at).toLocaleDateString(globalThis.PlatformLanguage?.locale?.() || undefined, { month: 'short', day: 'numeric' }) : V.clock(item.at))}</span>`;
      if (shape === 'card') return `<span class="vkp-face">${G.thumb?.(item) || '<img alt="" decoding="async" draggable="false">'}</span><span class="vkp-foot">${G.meta?.(item) || `<b>${esc(nameOf(item))}</b><span>${esc(words(item))}</span>`}</span>`;
      return G.thumb?.(item) || '<img alt="" decoding="async" draggable="false">';
    }
    /** The photo keeps its tile, and its picture, when it gets its own id. */
    function rename(was, is){ const tile = tiles.get(was); if (!tile || tiles.has(is)) return; tiles.delete(was); tile.node.dataset.photo = tile.node.dataset.key = is; tiles.set(is, tile); if (picked.has(was)) { picked.set(is, picked.get(was)); picked.delete(was); } }
    const waiting = (item) => !!item.media_id && window.PlatformOffline?.isPending?.(item.media_id) === true;
    /** All that a tile shows of its photo: drawn again only when this differs. */
    const faceOf = (item) => JSON.stringify([shape, item.title, item.project_title, item.person_name, item.at, item.kind, item.duration_ms, item.local || '', waiting(item), G.face?.(item) || '']);
    function dress(tile, item){
      const node = tile.node, face = faceOf(item); node.classList.toggle('is-sending', !!item.sending);
      if (tile.face === face) return; tile.face = face;
      node.className = `vkp-photo${shape === 'tile' ? '' : ` is-${shape}`}${item.sending ? ' is-sending' : ''}${picked.has(item.id) ? ' is-picked' : ''}${G.className ? ` ${G.className(item)}` : ''}`;
      node.dataset.kind = item.kind || 'photo';
      if (G.drag) node.draggable = true;
      const badge = G.badge?.(item) || '';
      node.innerHTML = `<button type="button" class="vkp-open" aria-label="${esc([nameOf(item), words(item)].filter(Boolean).join(', '))}">${inner(item)}</button>${G.select === false ? '' : '<span class="vkp-tick" aria-hidden="true"></span>'}${item.kind === 'video' ? `<span class="vkp-video"><i class="fas fa-play" aria-hidden="true"></i>${long(item.duration_ms) ? `<span>${long(item.duration_ms)}</span>` : ''}</span>` : ''}${badge ? `<span class="vkp-badge">${badge}</span>` : ''}`;
      tile.img = G.thumb?.(item) || shape === 'line' && G.line || shape === 'card' && G.card ? null : node.querySelector('img'); tile.src = '';
      if (!tile.img) node.classList.add('is-on');
      if (waiting(item)) { const mark = window.PlatformOfflineUI?.waitingBadge?.({ record: item.media_id }); if (mark) { const spot = el('<span class="vkp-wait"></span>'); spot.append(mark); node.append(spot); } }
      G.drawn?.(node, item);
    }
    function picture(tile, item, cell){
      if (!tile.img) return;
      const px = shape === 'line' ? 64 : Math.max(cell.w, cell.h), src = pictureUrl(host.orgId, item, px, tile.plain);
      if (!src || src === tile.src) return;
      // A bigger tile asks for a bigger picture; a smaller one keeps the one it has.
      if (tile.src && tile.px >= Math.max(cell.w, cell.h) && !item.local) return;
      tile.src = src; tile.px = Math.max(cell.w, cell.h);
      const img = tile.img, node = tile.node;
      img.onload = () => node.classList.add('is-on');
      img.onerror = () => {
        if (item.marked_up && !tile.plain) { tile.plain = true; tile.src = ''; picture(tile, item, tile.cell); return; }
        node.classList.add('is-off');
        // A video whose first frame nobody has kept yet: taken here once, and sent for everyone.
        if (item.kind === 'video' && !tile.asked) { tile.asked = true; void window.Portal?.PhotoFeed?.saveVideoPoster?.(item.media_id, window.PlatformAPI.media.fileUrl(host.orgId, item.media_id, 'original')).then((poster) => { if (poster && tile.img === img) { node.classList.remove('is-off'); img.src = poster; } }); }
      };
      img.src = src;
      if (img.complete && img.naturalWidth) node.classList.add('is-on'); else if (!node.classList.contains('is-on')) node.classList.add('is-late');
    }
    function put(cell, box){
      const { item } = cell; let tile = tiles.get(item.id);
      if (!tile && parked.has(item.id)) { tile = parked.get(item.id); parked.delete(item.id); tiles.set(item.id, tile); }
      if (!tile) { tile = { node: document.createElement('div') }; tile.node.dataset.photo = tile.node.dataset.key = item.id; tiles.set(item.id, tile); }
      if (tile.node.parentNode !== box.tiles) box.tiles.append(tile.node);
      if (tile.cell !== cell) { const s = tile.node.style, c = tile.cell; if (!c || c.x !== cell.x) s.left = `${cell.x}px`; if (!c || c.y !== cell.y) s.top = `${cell.y}px`; if (!c || c.w !== cell.w) s.width = `${cell.w}px`; if (!c || c.h !== cell.h) s.height = `${cell.h}px`; tile.cell = cell; }
      if (tile.item !== item || tile.shape !== shape) { tile.item = item; tile.shape = shape; dress(tile, item); }
      if (fast < 3) picture(tile, item, cell); else tile.owed = true;
    }
    /** The heading of a day: how many, once the whole of it is here, and quietly whose. */
    function headHtml(group){
      const whole = group.icon || !group.last || pager.done, by = scoped() ? 'person_name' : 'project_title', where = new Map();
      if (group.day && !G.quiet) for (const item of group.items) { const name = text(item[by]); if (name && !where.has(name)) where.set(name, text(item.project_id)); }
      const names = [...where].slice(0, 3), more = where.size - names.length;
      return `${group.icon ? `<i class="fas ${group.icon}" aria-hidden="true"></i>` : ''}<b>${esc(group.label)}</b>${whole ? `<span class="vkp-n">${group.items.length}</span>` : ''}${names.length ? `<span class="vkp-where">${names.map(([name, id]) => by === 'project_title' && host.open?.project ? `<button type="button" data-project="${esc(id)}">${esc(name)}</button>` : `<span>${esc(name)}</span>`).join('')}${more > 0 ? `<span>+${more}</span>` : ''}</span>` : ''}`;
    }
    /** Puts the day boxes in order and at their height, then the tiles near the window into them. */
    function frameDays(){
      const keep = new Set(groups.map((group) => group.key));
      for (const [id, box] of boxes) if (!keep.has(id)) { box.node.remove(); boxes.delete(id); }
      let before = null;
      for (const group of groups) {
        let box = boxes.get(group.key);
        if (!box) { const node = el(`<section class="vkp-day">${group.label ? '<h3 class="fmvk-day"></h3>' : ''}<div class="vkp-tiles"></div></section>`); node.dataset.key = group.key; box = { node, head: node.querySelector('h3'), tiles: node.querySelector('.vkp-tiles') }; boxes.set(group.key, box); }
        const next = before ? before.nextSibling : days.firstChild; if (next !== box.node) days.insertBefore(box.node, next); before = box.node;
        const at = `left:${group.left}px;top:${group.top}px;width:${group.wide}px;height:${group.height}px`; if (box.at !== at) box.node.style.cssText = box.at = at;
        if (box.head) { const html = headHtml(group); if (box.html !== html) box.head.innerHTML = box.html = html; }
      }
      if (days.tall !== total) days.style.height = `${days.tall = total}px`;
      stick();
    }
    /** Only a day at the top edge, or about to reach it, has a heading that stays there: each one that does is a layer of its own. */
    function stick(){
      const at = scroll.scrollTop - topped;
      for (const group of groups) { const box = boxes.get(group.key), is = group.top < at + 240 && group.top + group.height > at - 40; if (box && box.top !== is) { box.top = is; box.node.classList.toggle('is-top', is); } }
    }
    /** G.keep: what a host drew on a tile (a document's cover) is not drawn again when it scrolls past or a search brings it back. */
    function fill(force){
      if (!width) return;
      const at = scroll.scrollTop - topped, room = loaded === 'first' ? 120 : Math.max(500, tall * .9);
      if (!force && Math.abs(at - filled) < room / 3) return;
      filled = at;
      const from = at - room, to = at + tall + room, near = new Set();
      for (const group of groups) {
        if (group.top > to || group.top + group.height < from) continue;
        const box = boxes.get(group.key); if (!box) continue;
        for (const cell of group.cells) if (cell.top + cell.h >= from && cell.top <= to) { near.add(cell.item.id); put(cell, box); }
      }
      for (const [id, tile] of tiles) if (!near.has(id) && !(place.has(id) && (G.keep || tile.node.contains(document.activeElement)))) { tile.node.remove(); tiles.delete(id); if (G.keep) parked.set(id, tile); }
    }
    function redraw(){ plan(); frameDays(); fill(true); furniture(); }

    /** Keeps one photo where it is on the screen while `change` moves everything: the one at `spot` (from the top of the window). */
    function hold(change, spot = 0, middle = false, kept = null){
      const line = scroll.scrollTop - topped + spot; let best = Infinity;
      if (!kept) for (const item of order) { const cell = place.get(item.id), off = middle ? Math.abs(cell.top + cell.h / 2 - line) : cell.top + cell.h > line ? cell.top : Infinity; if (off < best) { best = off; kept = { id: item.id, off: middle ? cell.top + cell.h / 2 - line : cell.top - line, i: order.indexOf(item) }; } if (!middle && kept) break; }
      const was = order;
      change();
      if (!kept) return null;
      // Its neighbour when it is the one that went.
      let cell = place.get(kept.id); for (let i = kept.i; !cell && i < was.length; i++) cell = place.get(was[i].id);
      if (cell) scroll.scrollTop = Math.max(0, (middle ? cell.top + cell.h / 2 : cell.top) - kept.off - spot + topped);
      return kept;
    }
    /** Runs `change`, then lets the tiles that stay slide from where they were and the new ones fade in. */
    function glide(change, ms = 280){
      if (V.reduced() || !tiles.size) { change(); return; }
      const bounds = scroll.getBoundingClientRect(), seen = (box) => box.bottom > bounds.top - 40 && box.top < bounds.bottom + 40, was = new Map();
      for (const [id, tile] of tiles) { const box = tile.node.getBoundingClientRect(); was.set(id, box); }
      change();
      const now = [...tiles].map(([id, tile]) => [id, tile, tile.node.getBoundingClientRect()]);
      for (const [id, tile, box] of now) {
        const old = was.get(id); tile.motion?.cancel();
        if (!seen(box) && !(old && seen(old))) continue;
        if (!old) { tile.motion = tile.node.animate([{ opacity: 0, scale: .92 }, { opacity: 1, scale: 1 }], { duration: ms, easing: EASE }); continue; }
        const dx = old.left - box.left, dy = old.top - box.top, sx = old.width / box.width, sy = old.height / box.height;
        if (Math.abs(dx) + Math.abs(dy) < 1 && Math.abs(sx - 1) + Math.abs(sy - 1) < .01) continue;
        tile.motion = tile.node.animate([{ transform: `translate(${dx}px,${dy}px) scale(${sx},${sy})` }, { transform: 'none' }], { duration: ms, easing: EASE });
      }
    }
    let eye = null;
    /** `from`: how far down the window the person is looking (a pinch's middle), else its middle. */
    function resizeTo(next, from){
      if (next === size || shape === 'line') { size = next; return; }
      // One photo stays put through a whole slide or pinch, not a new one at each step.
      const spot = from ?? tall / 2, same = eye && eye.spot === spot && performance.now() - eye.at < 1500 && Math.abs(scroll.scrollTop - eye.top) < 2 && place.has(eye.kept.id) ? eye.kept : null;
      glide(() => { const kept = hold(() => { size = next; plan(); frameDays(); }, spot, true, same); fill(true); eye = kept && { kept, spot, at: performance.now(), top: scroll.scrollTop }; });
    }

    // ---- Around the photos ------------------------------------------------------------------------------------------
    const filteredBy = () => text(host.search?.()) || arr(host.definition().filter?.rules).some((rule) => !(rule?.field === 'satellite' && !rule.rules));
    function furniture(){
      wait.hidden = pager.done || !!pager.error || !!host.fill;
      const none = !order.length && !pager.loading && loaded, old = root.querySelector('.fmvk-empty');
      G.bare?.(none && !pager.error && !filteredBy() && canAdd());
      if (!none) old?.remove();
      else {
        const state = pager.error ? ['fa-triangle-exclamation', L('load_failed', 'This could not be loaded.'), L('photos_again', 'Try again'), 'again']
          : filteredBy() ? ['fa-magnifying-glass', G.empty?.none || L('photos_none_found', 'No photos found'), host.clear ? L('photos_show_all', 'Show all') : '', 'clear']
          : [G.empty?.icon || 'fa-images', G.empty?.title || L('photos_none', 'No photos yet'), canAdd() ? L('photos_upload', 'Upload') : '', 'add'];
        const html = `<i class="fas ${state[0]}" aria-hidden="true"></i><span>${esc(state[1])}</span>${state[2] ? `<button type="button" class="vkp-go" data-do="${state[3]}">${esc(state[2])}</button>` : ''}`;
        if (!old) days.after(el(`<div class="fmvk-empty">${html}</div>`)); else if (old.innerHTML !== html) old.innerHTML = html;
      }
      if (slider) slider.node.hidden = shape === 'line';
      loose(); G.changed?.({ total: order.length, done: pager.done, loading: pager.loading });
    }
    const readTop = () => { const now = days.offsetTop; if (now !== topped) { topped = now; filled = -1e9; } };

    // Photos on no project: one quiet chip that shows only them, and the nearest project for the ones just taken.
    let nearby = null, nearAsked = false;
    const alone = () => V.ruleOf(host.definition(), 'on_project')?.value === false;
    const hers = () => text(window.__APP?.userId || window.__APP?.user?.id);
    const recent = () => order.filter((item) => !item.project_id && item.media_id && !item.sending && (!item.person_id || !hers() || item.person_id === hers()) && Date.now() - Date.parse(item.at) < 12 * 3600e3);
    let strip = null;
    const chipsMoved = () => { if (host.chips?.node) host.chips.changed(); readTop(); };
    function loose(){
      if (scoped() || host.gallery || host.surface === 'widget') return;
      const on = alone(), some = on || order.some((item) => !item.project_id), place = host.chips?.node || top, old = strip;
      if (!some || host.canChange === false) { if (old) { old.remove(); strip = null; chipsMoved(); } return; }
      const fresh = window.Portal?.util?.hasPerm?.('manage_projects') === false ? [] : recent();
      if (fresh.length && !nearAsked) { nearAsked = true; void actions().then((A) => A.near(host.orgId)).then((list) => { nearby = list[0] || null; if (nearby && !dead) loose(); }).catch(() => {}); }
      const html = `<button type="button" class="vkp-chip" data-do="alone" aria-pressed="${on}"><i class="fas ${on ? 'fa-xmark' : 'fa-inbox'}" aria-hidden="true"></i><span>${esc(L('photos_no_project', 'On no project'))}</span></button>${nearby && fresh.length ? `<button type="button" class="vkp-chip" data-do="near"><i class="fas fa-location-dot" aria-hidden="true"></i><span>${esc(L('photos_add_near', 'Add {photos} to {project}', { photos: fresh.length, project: nearby.title }))}</span></button>` : ''}`;
      if (!old) { strip = el('<div class="vkp-loose"></div>'); if (place !== top) { strip.classList.add('fmvk', 'is-inline'); strip.addEventListener('click', pressed); } }
      if (strip.innerHTML !== html) strip.innerHTML = html;
      if (!old) { place.append(strip); chipsMoved(); }
    }
    let freshCount = 0;
    const fresh = el('<button type="button" class="vkp-fresh off" data-do="top"></button>');
    function news(count){
      if (count) { freshCount += count; if (!fresh.isConnected) { root.append(fresh); void fresh.offsetWidth; } fresh.innerHTML = `<i class="fas fa-arrow-up" aria-hidden="true"></i><span>${esc(freshCount === 1 ? L('photos_new_one', '1 new photo') : L('photos_new', '{count} new photos', { count: freshCount }))}</span>`; fresh.classList.remove('off'); }
      else if (freshCount) { freshCount = 0; fresh.classList.add('off'); }
    }

    // ---- Reading ------------------------------------------------------------------------------------------------------
    const question = () => JSON.stringify([host.definition().filter || null, host.search(), host.scope]);
    async function load(){
      asked = question(); const first = !loaded;
      if (!first) { days.style.transition = 'opacity .12s'; days.style.opacity = '.55'; }
      const read = await pager.load(); if (!read || dead) return;
      days.style.opacity = ''; shape = look(); if (!first) { scroll.scrollTop = 0; for (const id of [...picked.keys()]) if (!pager.items.some((item) => item.id === id)) picked.delete(id); }
      loaded = 'first'; readTop(); redraw(); marks();
      // What is on the screen first; the rest around it once that is asked for.
      requestAnimationFrame(() => setTimeout(() => { if (dead) return; loaded = true; fill(true); if (!host.fill) near.again(); if (first) { reopen(); void queued(); } }));
    }
    const near = V.whenNear(scroll, root.querySelector('[data-end]'), async () => { if (host.fill || !loaded) return; if ((await further()).length && !dead) near.again(); }, 2400);
    async function further(){ const added = await pager.more(); if (!dead && (added.length || pager.done || pager.error)) redraw(); return added; }
    /** Newer photos come in above; what the person looks at stays where it is, or they slide in when the top is what is looked at. */
    function settle(change, added = 0){
      const atTop = scroll.scrollTop < 8;
      if (atTop) glide(() => { change(); redraw(); }); else { hold(() => { change(); plan(); frameDays(); }); fill(true); furniture(); if (added) news(added); }
      marks();
    }
    async function refresh(){
      const before = new Set(rows().map((item) => item.id)), done = await pager.refresh(); if (!done || dead) return;
      for (let i = mine.length; i--;) if (pager.items.some((item) => item.id === mine[i].id)) { const now = pager.items.find((item) => item.id === mine[i].id); now.local = mine[i].local; mine.splice(i, 1); }
      settle(() => {}, done.added.filter((item) => !before.has(item.id)).length);
    }
    const leaving = new Set();
    /** Photos that went: they shrink away and the rest close up. Returns what puts them back. */
    async function gone(ids){
      const going = ids.filter((id) => place.has(id) && !leaving.has(id)); if (!going.length) return () => {};
      const before = pager.items, held = mine.slice();
      for (const id of going) { leaving.add(id); picked.delete(id); tiles.get(id)?.node.classList.add('leaving'); }
      marks();
      if (!V.reduced()) await new Promise((done) => setTimeout(done, 170));
      going.forEach((id) => leaving.delete(id));
      if (dead) return () => {};
      pager.drop(going); for (let i = mine.length; i--;) if (going.includes(mine[i].id)) mine.splice(i, 1);
      glide(() => hold(() => { plan(); frameDays(); fill(true); })); furniture();
      if (!pager.done) near.again();
      return () => { if (dead) return; pager.items = before; mine.splice(0, mine.length, ...held); for (const id of going) tiles.get(id)?.node.classList.remove('leaving'); glide(redraw); };
    }
    function change(id, what){ const row = rows().find((item) => item.id === id); if (!row) return; const next = { ...row, ...what }; pager.items = pager.items.map((item) => item.id === id ? next : item); const i = mine.findIndex((item) => item.id === id); if (i >= 0) mine[i] = next; if (picked.has(id)) picked.set(id, next); }
    /** What another place did to photos shown here, and what was done here. */
    function told(detail){
      if (detail?.action === 'restore' && !host.gallery) { void refresh(); return; }
      const ids = arr(detail?.ids).map(text).filter((id) => place.has(id)); if (!ids.length) return;
      if (['trash', 'hard_delete'].includes(detail.action) && !G.trash) void gone(ids);
      else if (detail.action === 'move') { const to = text(detail.project_id || detail.project?.id); if ((host.scope?.project_id && to !== host.scope.project_id) || alone()) void gone(ids); else { ids.forEach((id) => change(id, { project_id: to, project_title: text(detail.project?.title) || (nearby?.id === to ? nearby.title : text(rows().find((item) => item.project_id === to)?.project_title)) , on_project: true })); redraw(); } }
      else if (detail.action === 'tags') ids.forEach((id) => change(id, { tags: arr(detail.tags) }));
      else if (detail.action === 'rename') { ids.forEach((id) => change(id, { title: text(detail.title) })); redraw(); }
    }
    const heard = (event) => told(event.detail);
    const drawn = (event) => { const { mediaId, hasMarkup, revision, updatedAt } = event.detail || {}, row = rows().find((item) => item.media_id === text(mediaId)); if (!row) return; const tile = tiles.get(row.id); if (tile) { tile.plain = false; tile.src = ''; } change(row.id, { marked_up: hasMarkup !== false, revision: text(revision || updatedAt || Date.now()) }); redraw(); };
    window.addEventListener('fm:media-markup-saved', drawn);
    window.addEventListener('fm:photos:changed', heard);

    // ---- One photo ----------------------------------------------------------------------------------------------------
    const viewing = (id) => ({ orgId: host.orgId, id, items: order, more: async () => pager.done ? [] : further(), scope: host.scope, changed: (detail) => { told(detail); if (detail.action === 'tags') detail.ids.forEach((one) => G.tagged?.(one, detail.tags)); G.told?.(detail); }, saveTags: G.saveTags, trash: G.onList ? { project: G.project?.([place.get(id)?.item].filter(Boolean)), onList: G.onList } : undefined,
      tile: (one) => { const cell = place.get(one); if (cell && (cell.top + topped < scroll.scrollTop || cell.top + cell.h + topped > scroll.scrollTop + tall)) { scroll.scrollTop = Math.max(0, cell.top + topped + cell.h / 2 - tall / 2); fill(true); } return tiles.get(one)?.node.querySelector('.vkp-open'); },
      openProject: host.open?.project ? (project) => host.open.project(project.id, 'photos') : undefined, ...(G.viewer?.() || {}) });
    function openPhoto(id){
      const item = place.get(id)?.item; if (!item || item.sending && !host.gallery) return;
      if (G.open) { const opened = G.open(item, order, tiles.get(id)?.node); if (opened !== false) return opened; }
      if (host.open?.photo) return host.open.photo(id, rows(), async () => pager.done ? [] : further());
      return window.FirstMatePhotoViewer.open(viewing(id));
    }
    /** The photo in the address: on a page opened on it, and when Forward comes back to it. */
    const reopen = () => { if (!dead && !G.open && host.surface !== 'widget' && root.offsetParent) void window.FirstMatePhotoViewer.restore?.(viewing('')); };
    const unroute = G.open || host.surface === 'widget' ? null : window.Portal?.navigation?.registerHandler?.(`photos-${key}`, { priority: 40, apply: (route) => { if (text(route?.photo) && loaded && root.isConnected) setTimeout(reopen); } });

    // ---- Selecting ------------------------------------------------------------------------------------------------------
    let anchor = '', bar = null, preview = null;
    const chosen = () => order.filter((item) => picked.has(item.id));
    function marks(){
      const now = preview || picked;
      root.classList.toggle('is-picking', now.size > 0 || !!G.trash);
      for (const [id, tile] of tiles) { const on = now.has(id); if (tile.on !== on) { tile.on = on; tile.node.classList.toggle('is-picked', on); tile.node.firstChild?.setAttribute('aria-pressed', on); } }
      drawBar();
    }
    const clear = () => { picked.clear(); anchor = ''; marks(); };
    const between = (a, b) => { const ids = order.map((item) => item.id), i = ids.indexOf(a), j = ids.indexOf(b); return i < 0 || j < 0 ? [] : order.slice(Math.min(i, j), Math.max(i, j) + 1); };
    function toggle(id, shift){
      if (G.select === false) return;
      const item = place.get(id)?.item; if (!item) return;
      if (shift && anchor && place.has(anchor)) between(anchor, id).forEach((one) => picked.set(one.id, one));
      else { if (picked.has(id)) picked.delete(id); else picked.set(id, item); anchor = id; }
      marks();
    }
    /** The choices of the bar and of a photo's own menu, in order. */
    function choices(items, A){
      if (G.trash) return [{ id: 'restore', icon: 'fa-rotate-left', label: L('photos_restore', 'Restore') }, { id: 'delete_forever', icon: 'fa-trash', label: L('photos_delete_forever', 'Delete forever'), danger: true }];
      const files = items.filter((item) => item.media_id), out = arr(G.actions?.(items));
      if (G.basics !== false && A && files.length) {
        out.unshift({ id: 'share', icon: 'fa-share-nodes', label: L('photos_share', 'Share') });
        if (files.some(A.canMove)) out.splice(1, 0, { id: 'move', icon: 'fa-folder-open', label: L('photos_move', 'Move to a project') });
        if (A.canTag()) out.splice(files.some(A.canMove) ? 2 : 1, 0, { id: 'tag', icon: 'fa-tag', label: L('photos_tag', 'Tag') });
      }
      if (G.download !== false && files.length) out.push({ id: 'download', icon: 'fa-download', label: L('photos_download', 'Download') });
      if (G.remove !== false && A && items.some(A.canTrash)) out.push({ id: 'delete', icon: 'fa-trash', label: L('photos_delete', 'Delete'), danger: true });
      return out;
    }
    async function perform(id, items, from){
      if (id === 'select_all') { order.forEach((item) => picked.set(item.id, item)); marks(); return; }
      const A = await actions(), given = arr(G.actions?.(items)).find((action) => action.id === id);
      if (given) { await given.run(items, { clear, redraw }); return; }
      const files = items.filter((item) => item.media_id);
      if (id === 'share') await A.share(host.orgId, files);
      else if (id === 'download') await A.downloadFrom(host.orgId, files.map((item) => item.photo ? { ...item.photo, __project: item.project } : item), from);
      else if (id === 'tag') { const done = await A.tag(host.orgId, files, from, { known: [...new Set(rows().flatMap((item) => arr(item.tags)))] }); if (done.count) { for (const [one, tags] of Object.entries(done.tags)) G.tagged?.(one, tags); clear(); } }
      else if (id === 'move') { const done = await A.move(host.orgId, files.filter(A.canMove), from); if (done.count) { told({ action: 'move', ids: done.ids, project: done.project }); G.told?.({ action: 'move', ids: done.ids, project: done.project }); clear(); } }
      else {
        const action = id === 'restore' ? 'restore' : id === 'delete' ? 'trash' : 'hard_delete', on = action === 'trash' ? items.filter(A.canTrash) : items;
        if (action !== 'restore' && !await window.Portal.PhotoFeed.confirmPhotoMutation(action, on.length)) return;
        const back = await gone(on.map((item) => item.id));
        try { await (action === 'trash' ? A.trash : action === 'restore' ? A.restore : A.remove)(host.orgId, on, { confirm: false, project: G.project?.(on), onList: G.onList }); G.told?.({ action, ids: on.map((item) => item.id) }); }
        catch (error) { back(); window.Portal?.ui?.showToast?.(L('photos_not_saved', 'Not saved'), error?.message || '', false); }
      }
    }
    let toolset = null; const withActions = () => { if (toolset) return toolset; void actions().then((A) => { toolset = A; drawBar(); }, () => {}); return null; };
    function drawBar(){
      const items = [...picked.values()], open = items.length > 0;
      root.closest('.fmc-host')?.classList.toggle('vkp-hides-camera', open);
      if (!open) { if (bar && !bar.node.classList.contains('off')) { bar.node.classList.add('off'); bar.node.inert = true; root.dispatchEvent(new CustomEvent('photos:selecting', { bubbles: true, detail: { count: 0 } })); } return; }
      const A = withActions(), list = choices(items, A), S = slots(); registerParts();
      // All of a record's own photos are here; the Photos view may have thousands still to come.
      if (host.gallery && items.length < order.length) list.push({ id: 'select_all', icon: 'fa-check-double', label: L('photos_select_all', 'Select all'), last: true });
      const label = items.length === 1 ? L('photos_selected_one', '1 selected') : L('photos_selected', '{count} selected', { count: items.length });
      if (!bar) {
        const node = el(`<div class="vkp-bar off" role="toolbar" aria-label="${esc(L('photos_selected_actions', 'Selected photos'))}"></div>`), count = el(`<span class="vkp-count"><button type="button" class="vkp-act" aria-label="${esc(L('photos_clear', 'Clear selection'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button><span></span></span>`);
        count.querySelector('button').addEventListener('click', clear);
        const get = el(`<button type="button" class="vkp-act" aria-label="${esc(L('photos_download', 'Download'))}" data-fm-tooltip="${esc(L('photos_download', 'Download'))}"><i class="fas fa-download" aria-hidden="true"></i></button>`);
        get.addEventListener('click', () => bar.run('download', get));
        bar = { node, count, get, list: [], busy: '',
          part: (id) => id === 'selection' ? count : id === 'download' ? get : null,
          state: (id) => { const at = bar.list.find((action) => action.id === id); return at ? { label: at.label, busy: bar.busy === id && !['tag', 'move'].includes(id) } : { hidden: true }; },
          // Tag and Move open at their button, so it is not drawn again under them.
          run: async (id, from) => { if (bar.busy) return; bar.busy = id; if (!['tag', 'move'].includes(id)) bar.slot?.refresh(); try { await perform(id, [...picked.values()], from); } finally { bar.busy = ''; if (!dead) bar.slot?.refresh(); } } };
        bars.set(key, bar); root.append(node);
        if (S) bar.slot = S.mount(node, 'photos.gallery.dock', { context: { gallery: { key, actions: [] } } }); else { node.append(count, bar.rest = document.createElement('span')); bar.rest.addEventListener('click', (event) => { const id = event.target.closest('[data-id]')?.dataset.id; if (id) bar.run(id, event.target.closest('[data-id]')); }); }
        void node.offsetWidth;
      }
      bar.list = list; bar.count.lastChild.textContent = label; bar.get.hidden = !list.some((action) => action.id === 'download');
      const others = list.filter((action) => !['download', 'delete', 'restore', 'delete_forever'].includes(action.id)).map(({ id, label: name, icon, last }) => ({ id, label: name, icon, last: !!last })), sign = JSON.stringify([others, list.map((action) => action.id)]);
      if (bar.sign !== sign) { bar.sign = sign; if (bar.slot) bar.slot.update({ gallery: { key, actions: others } }); else bar.rest.innerHTML = list.map((action) => `<button type="button" class="vkp-act${action.danger ? ' danger' : ''}" data-id="${esc(action.id)}" aria-label="${esc(action.label)}" data-fm-tooltip="${esc(action.label)}"><i class="fas ${esc(action.icon)}" aria-hidden="true"></i></button>`).join(''); }
      if (bar.node.classList.contains('off')) { bar.node.inert = false; bar.node.classList.remove('off'); root.dispatchEvent(new CustomEvent('photos:selecting', { bubbles: true, detail: { count: items.length } })); }
    }
    function menuOf(id, from){
      const item = place.get(id)?.item; if (!item) return;
      void actions().then((A) => V.menu(from, [
        ...(G.select === false ? [] : [{ icon: 'fa-check', label: L('photos_select', 'Select'), run: () => toggle(id) }]),
        ...(!scoped() && item.project_id && host.open?.project ? [{ icon: 'fa-house', label: L('photos_open_project', 'Open the project'), run: () => host.open.project(item.project_id, 'photos') }] : []),
        // A menu that follows (tags, projects, markup) stands at the same button.
        ...choices([item], A).map((action) => ({ ...action, run: () => perform(action.id, [item], from.isConnected ? from : tiles.get(id)?.node || root) }))
      ], { label: nameOf(item) }));
    }

    // ---- The pointer over a photo ----------------------------------------------------------------------------------------
    function leave(){ if (!over) return; const { node } = over; over = null; node.classList.add('leaving'); setTimeout(() => node.remove(), V.reduced() ? 0 : 160); }
    function enter(id){
      if (over?.id === id) return; leave();
      const tile = tiles.get(id), cell = tile?.cell; if (!tile || shape !== 'tile' || tile.item.sending || G.over === false) return;
      const item = tile.item, project = scoped() || host.gallery && !item.project_title ? '' : text(item.project_title) || L('photos_no_project', 'On no project');
      const node = el(`<div class="vkp-over">${cell.w >= 110 && cell.h >= 84 ? `<span class="vkp-info">${project ? `<b>${esc(project)}</b>` : ''}<span>${esc(words(item))}</span></span>` : ''}<button type="button" class="vkp-more" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(L('photos_more', 'More'))}"><i class="fas fa-ellipsis" aria-hidden="true"></i></button></div>`);
      tile.node.append(node); over = { id, node };
    }
    const tileOf = (node) => node?.closest?.('.vkp-photo')?.dataset.photo || '';
    root.addEventListener('pointerover', (event) => { if (event.pointerType !== 'mouse' || press) return; const id = tileOf(event.target); if (id) enter(id); else if (!over?.node.contains(document.activeElement)) leave(); });
    root.addEventListener('pointerleave', () => leave());
    root.addEventListener('focusin', (event) => { const id = tileOf(event.target); if (id && event.target.matches(':focus-visible') && window.matchMedia('(hover:hover)').matches) enter(id); });

    // ---- Click, drag, shift, long press -----------------------------------------------------------------------------------
    let press = null, quiet = -1000, edge = 0;
    const under = (x, y) => tileOf(document.elementFromPoint(x, y));
    /** The range from where the drag began to `id`, on top of what was selected before it. */
    function reach(id){
      if (!id || press.at === id) return; press.at = id;
      preview = new Map(press.before); for (const item of between(press.id, id)) if (press.off) preview.delete(item.id); else preview.set(item.id, item);
      marks();
    }
    function along(x, y){
      press.x2 = x; press.y2 = y; reach(under(x, y));
      const box = scroll.getBoundingClientRect(), pull = y < box.top + 50 ? y - box.top - 50 : y > box.bottom - 50 ? y - box.bottom + 50 : 0;
      cancelAnimationFrame(edge); if (pull) edge = requestAnimationFrame(() => { if (!press?.on) return; scroll.scrollTop += pull / 3; along(press.x2, press.y2); });
    }
    function begin(){ press.on = true; press.before = new Map(picked); press.off = picked.has(press.id); root.classList.add('is-dragging'); leave(); reach(press.id); }
    function end(){
      cancelAnimationFrame(edge); clearTimeout(press?.timer); if (!press) return;
      if (press.on) { if (preview) { picked.clear(); preview.forEach((item, id) => picked.set(id, item)); } anchor = press.at || press.id; quiet = performance.now(); }
      preview = null; press = null; root.classList.remove('is-dragging'); marks();
    }
    const dragOut = !!G.drag;
    scroll.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'mouse' || event.button || G.select === false || dragOut) return;
      const id = tileOf(event.target); if (id && !event.target.closest('.vkp-more')) press = { id, x: event.clientX, y: event.clientY };
    });
    const pointed = (event) => { if (!press || event.pointerType !== 'mouse') return; if (!press.on) { if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 7) return; begin(); } event.preventDefault(); along(event.clientX, event.clientY); };
    const lifted = (event) => { if (press && event.pointerType === 'mouse') end(); };
    window.addEventListener('pointermove', pointed); window.addEventListener('pointerup', lifted); window.addEventListener('pointercancel', lifted);
    if (dragOut) scroll.addEventListener('dragstart', (event) => { const id = tileOf(event.target), item = place.get(id)?.item; if (item) G.drag(item, event, chosen()); else event.preventDefault(); });
    // Fingers: two change the size, one held selects and then draws the selection along; else the page scrolls.
    let pinch = null;
    const spread = (event) => Math.hypot(event.touches[0].clientX - event.touches[1].clientX, event.touches[0].clientY - event.touches[1].clientY);
    scroll.addEventListener('touchstart', (event) => {
      if (event.touches.length === 2) { clearTimeout(press?.timer); press = null; pinch = { from: spread(event), y: (event.touches[0].clientY + event.touches[1].clientY) / 2 - scroll.getBoundingClientRect().top }; return; }
      const id = tileOf(event.target); if (!id || event.touches.length > 1 || G.select === false) return;
      const { clientX: x, clientY: y } = event.touches[0];
      press = { id, x, y, touch: true, timer: setTimeout(() => { if (!press) return; navigator.vibrate?.(12); begin(); }, 420) };
    }, { passive: true });
    scroll.addEventListener('touchmove', (event) => {
      if (pinch && event.touches.length === 2) {
        event.preventDefault(); const ratio = spread(event) / pinch.from, step = ratio > 1.28 ? 1 : ratio < .78 ? -1 : 0;
        if (step && shape !== 'line') { const next = Math.min(5, Math.max(1, size + step)); pinch.from = spread(event); if (next !== size) { resizeTo(next, pinch.y); slider?.set(next); pinch.changed = true; } }
        return;
      }
      if (!press?.touch) return;
      const { clientX: x, clientY: y } = event.touches[0];
      if (press.on) { event.preventDefault(); along(x, y); } else if (Math.hypot(x - press.x, y - press.y) > 9) { clearTimeout(press.timer); press = null; }
    }, { passive: false });
    const untouched = () => { if (pinch) { if (pinch.changed) keepSize(size); quiet = performance.now(); pinch = null; } if (press?.touch) { if (press.on) end(); else { clearTimeout(press.timer); press = null; } } };
    scroll.addEventListener('touchend', untouched); scroll.addEventListener('touchcancel', untouched);
    scroll.addEventListener('contextmenu', (event) => { if (tileOf(event.target) && window.matchMedia('(pointer:coarse)').matches) event.preventDefault(); });

    root.addEventListener('click', pressed);
    function pressed(event){
      if (performance.now() - quiet < 350) { event.preventDefault(); return; }
      const does = event.target.closest('[data-do]')?.dataset.do;
      if (does === 'top') { scroll.scrollTo({ top: 0, behavior: V.reduced() ? 'auto' : 'smooth' }); return; }
      if (does === 'again') { void load(); return; }
      if (does === 'clear') { host.clear?.(); return; }
      if (does === 'add') { add(); return; }
      if (does === 'alone') { host.change((definition) => V.setRule(definition, 'on_project', alone() ? null : { operator: 'equals', value: false })); if (question() !== asked) void load(); return; }
      if (does === 'near') { const list = recent(), to = nearby; void actions().then((A) => A.sendTo(host.orgId, list, to)).then((done) => { if (done.count) told({ action: 'move', ids: done.ids, project: to }); }); return; }
      const project = event.target.closest('[data-project]'); if (project) { host.open.project(project.dataset.project, 'photos'); return; }
      const id = tileOf(event.target); if (!id || event.target.closest('a')) return;
      if (event.target.closest('.vkp-more')) { menuOf(id, event.target.closest('.vkp-more')); return; }
      if (event.target.closest('.vkp-tick') || picked.size || G.trash || event.shiftKey && G.select !== false || event.metaKey || event.ctrlKey) { toggle(id, event.shiftKey); return; }
      openPhoto(id);
    }
    root.addEventListener('keydown', (event) => {
      // An open photo has the keys.
      if (window.FirstMatePhotoViewer?.current) return;
      if (event.key === 'Escape' && picked.size) { event.preventDefault(); event.stopPropagation(); clear(); return; }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a' && G.select !== false && order.length && !event.target.matches('input,textarea')) { event.preventDefault(); order.forEach((item) => picked.set(item.id, item)); marks(); return; }
      const id = tileOf(event.target); if (!id || !event.target.matches('.vkp-open')) return;
      if (event.key === ' ' && G.select !== false && (picked.size || event.shiftKey)) { event.preventDefault(); toggle(id, false); return; }
      if (['Delete', 'Backspace'].includes(event.key) && picked.size) { event.preventDefault(); void actions().then((A) => { if (choices(chosen(), A).some((action) => action.id === 'delete')) void perform('delete', chosen(), bar?.node); }); return; }
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 2, ArrowUp: -2 }[event.key]; if (!step) return;
      const at = place.get(id), i = order.findIndex((item) => item.id === id); let next = null;
      if (Math.abs(step) === 1) next = order[i + step];
      else { // The photo above or below: the nearest across, in the next row there is.
        let row = null; for (let j = i + Math.sign(step); order[j]; j += Math.sign(step)) { const cell = place.get(order[j].id); if (cell.top === at.top) continue; if (row === null) row = cell.top; if (cell.top !== row) break; if (!next || Math.abs(cell.left + cell.w / 2 - at.left - at.w / 2) < Math.abs(place.get(next.id).left + place.get(next.id).w / 2 - at.left - at.w / 2)) next = order[j]; }
      }
      if (!next) return; event.preventDefault();
      const cell = place.get(next.id), y = cell.top + topped; if (y - HEAD < scroll.scrollTop) scroll.scrollTop = y - HEAD - 6; else if (y + cell.h > scroll.scrollTop + tall) scroll.scrollTop = y + cell.h - tall + 12;
      fill(true); tiles.get(next.id)?.node.querySelector('.vkp-open')?.focus({ preventScroll: true }); if (event.shiftKey) toggle(next.id, true);
    });

    // ---- Adding: upload, the camera on a phone, files dropped here -----------------------------------------------------------
    // The view adds to the company's own photos; a record's gallery adds to the record (G.add).
    const own = !host.gallery && !scoped() && host.surface !== 'widget' && window.Portal?.util?.hasPerm?.('view_feed') !== false;
    const canAdd = () => G.add ? true : own;
    const adder = () => V.library('photo-add');
    const into = { orgId: host.orgId, tags: () => [...new Set(rows().flatMap((item) => arr(item.tags)))],
      added: (list) => settle(() => mine.unshift(...list)),
      /** The photo has its own id now, waits for a connection, or did not make it. */
      settled: (was, row) => { const i = mine.findIndex((item) => item.id === was); if (i < 0) return; if (!row) { void gone([was]); return; } mine[i] = row; rename(was, row.id); redraw(); },
      moved: (ids, project) => told({ action: 'move', ids, project }) };
    function add(){ if (G.add) G.add(); else void adder().then((A) => A.pick(into)); }
    async function queued(){ if (!own || !window.PlatformOffline?.pending) return; const list = await adder().then((A) => A.waiting(host.orgId)).catch(() => []); const known = new Set(rows().map((item) => item.id)), more = list.filter((item) => !known.has(item.id)); if (more.length && !dead) settle(() => mine.unshift(...more)); }
    let camera = null;
    if (own || G.addFiles) {
      let deep = 0; const files = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
      root.addEventListener('dragenter', (event) => { if (files(event)) { deep++; root.classList.add('drop'); } });
      root.addEventListener('dragleave', (event) => { if (files(event) && --deep <= 0) { deep = 0; root.classList.remove('drop'); } });
      root.addEventListener('dragover', (event) => { if (files(event)) event.preventDefault(); });
      root.addEventListener('drop', (event) => { if (!files(event)) return; event.preventDefault(); event.stopPropagation(); deep = 0; root.classList.remove('drop'); const list = [...event.dataTransfer.files]; if (G.addFiles) G.addFiles(list); else void adder().then((A) => A.upload(into, list)); });
    }
    if (own) {
      if (host.tools) { const button = el(`<button type="button" class="vkp-tool" aria-label="${esc(L('photos_upload', 'Upload'))}" data-fm-tooltip="${esc(L('photos_upload', 'Upload'))}"><i class="fas fa-arrow-up-from-bracket" aria-hidden="true"></i></button>`); button.addEventListener('click', add); host.tools.append(button); }
      if (window.matchMedia('(pointer:coarse)').matches && window.FirstMateCamera) void adder().then((A) => { if (!dead) { camera = A.camera(root, into); } });
    }

    // ---- Size, scroll, width --------------------------------------------------------------------------------------------------
    const keepSize = (next) => { host.change((definition) => V.setSize(definition, next), { size: true }); };
    // Views has the slider in its own header (host.sizes); a widget has none.
    const slider = host.tools && host.sizes !== true && !['view', 'widget'].includes(host.surface) ? V.sizeControl(size, { live: (next) => resizeTo(next), done: keepSize }) : null;
    if (slider) host.tools.prepend(slider.node);
    let settled = 0;
    scroll.addEventListener('scroll', () => {
      if (frame) return;
      frame = requestAnimationFrame((now) => {
        frame = 0; const at = scroll.scrollTop; fast = Math.abs(at - lastTop) / Math.max(1, tall) * 16 / Math.max(8, now - (scroll.at || now - 16)) * 4; scroll.at = now; lastTop = at;
        stick(); fill(); if (at < 8) news(0);
        clearTimeout(settled); settled = setTimeout(() => { if (dead) return; fast = 0; for (const tile of tiles.values()) if (tile.owed) { tile.owed = false; if (tile.cell) picture(tile, tile.item, tile.cell); } fill(true); }, 90);
      });
    }, { passive: true });
    const measure = () => { const style = getComputedStyle(scroll), next = Math.floor(scroll.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)), high = scroll.clientHeight; if (next < 1) return false; const same = Math.abs(next - width) <= 1 && high === tall; tall = high; if (same) return false; const wider = Math.abs(next - width) > 1; width = next; return wider ? 'wide' : 'tall'; };
    const resized = new ResizeObserver(() => { requestAnimationFrame(() => { if (dead) return; readTop(); const how = measure(); if (!how || !loaded) return; if (how === 'wide' || host.fill) hold(() => { plan(); frameDays(); }); fill(true); }); });
    resized.observe(scroll); resized.observe(top);
    measure();

    const api = {
      items: () => order, all: () => rows(), selected: () => chosen(), clear, rename, redraw: () => { for (const tile of tiles.values()) tile.item = null; settle(() => {}); }, open: openPhoto, scroller: scroll, top, tile: (id) => tiles.get(id)?.node || null,
      top_changed: () => { readTop(); fill(true); },
      /** The gallery's own list changed: what differs is drawn, what is looked at stays. */
      set: (next) => { settle(() => { pager.items = next; pager.done = true; for (const id of [...picked.keys()]) { const now = next.find((item) => item.id === id); if (now) picked.set(id, now); else picked.delete(id); } }); },
      size: (next) => resizeTo(next)
    };
    G.ready?.(api);
    load();
    // Photos added elsewhere come in by themselves, one edited or renamed at once, wherever the view is (a gallery's host reads its own).
    const again = () => { if (!dead && root.getClientRects().length) void refresh(); }, CHANGES = ['fm:media-photo-edited', 'fm:media-video-saved', 'fm:media-renamed', 'fm:media-markup-saved'];
    const watch = host.gallery ? null : window.PlatformAttention?.every?.(45_000, again) || null;
    if (!host.gallery) CHANGES.forEach((name) => window.addEventListener(name, again));
    return {
      update(){
        const next = V.sizeOf(host.definition()), now = look(); slider?.set(next);
        if (question() !== asked) { size = next; void load(); return; }
        if (now !== shape) { hold(() => { shape = now; size = next; plan(); frameDays(); }); fill(true); furniture(); marks(); if (!V.reduced()) days.animate([{ opacity: .2 }, { opacity: 1 }], { duration: 200 }); return; }
        if (next !== size && loaded) resizeTo(next); else size = next;
      },
      refresh,
      focus: () => scroll.focus({ preventScroll: true }),
      destroy(){ dead = true; watch?.stop(); CHANGES.forEach((name) => window.removeEventListener(name, again)); strip?.remove(); if (host.chips?.node) host.chips.changed(); near.stop(); resized.disconnect(); cancelAnimationFrame(frame); clearTimeout(settled); bars.delete(key); bar?.slot?.destroy(); camera?.destroy?.(); unroute?.(); window.removeEventListener('fm:photos:changed', heard); window.removeEventListener('fm:media-markup-saved', drawn); window.removeEventListener('pointermove', pointed); window.removeEventListener('pointerup', lifted); window.removeEventListener('pointercancel', lifted); }
    };
  }
  /** A photo pressed where the host draws the rows. */
  const open = (row, host) => window.FirstMatePhotoViewer.open({ orgId: host.orgId, id: row.id, items: [row] });
  V.register('photos', { styles: STYLES, mount, open });
  /** For the gallery's toolbar (photo-gallery.js): its parts, by the same control as the bar's. */
  window.FirstMatePhotosView = { tools: (find) => { parts.tools = find; registerParts(); } };
})();
