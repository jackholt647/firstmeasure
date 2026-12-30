/** Photos (docs/architecture/feed-views.md, "Photos"): every photo and video, newest first, by day. */
(function(){
  'use strict';
  const V = window.FirstMateViewKinds; if (!V || V.has('photos')) return;
  const { esc, text, L } = V;
  const GAP = 6;
  const STYLES = `
.fmvk-photos .vkp-row{display:flex;gap:${GAP}px;margin-bottom:${GAP}px}
.vkp-photo{position:relative;flex:none;padding:0;border:0;border-radius:8px;overflow:hidden;background:var(--fm-surface-3,#e4e7ec);cursor:pointer}
.vkp-photo img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block;transition:transform .25s ease}
.vkp-photo:hover img{transform:scale(1.025)}
.vkp-photo:focus-visible{outline:3px solid var(--primary,#d93025);outline-offset:2px}
.vkp-photo .vkp-play{position:absolute;right:8px;top:8px;color:#fff;font-size:13px;filter:drop-shadow(0 1px 3px rgba(0,0,0,.6))}
.vkp-list{display:grid;gap:2px}
.vkp-line{display:grid;grid-template-columns:64px minmax(0,1.4fr) minmax(0,1fr) auto;align-items:center;gap:14px;width:100%;padding:6px 10px 6px 6px;border:0;border-radius:10px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.vkp-line:hover{background:var(--vk-hover)}
.vkp-line .vkp-thumb{position:relative;width:64px;height:48px;border-radius:7px;overflow:hidden;background:var(--fm-surface-3,#e4e7ec)}
.vkp-line img{width:100%;height:100%;object-fit:cover;display:block}
.vkp-line b,.vkp-line span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vkp-line span{color:var(--vk-muted)}
@container vk (max-width:560px){.vkp-line{grid-template-columns:64px minmax(0,1fr) auto}.vkp-line .vkp-who{display:none}}
`;
  /** The picture's address at the size it is drawn: the signed one its page brought, else the file route (media-direct.md). */
  const pictureUrl = (orgId, item, px) => window.PlatformAPI.media.imageUrl(orgId, item.media_id, px * Math.min(2, window.devicePixelRatio || 1) <= 340 ? 'thumb_320' : 'thumb_640');
  const nameOf = (item) => text(item.title) || text(item.project_title) || L('photo', 'Photo');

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

  function mount(root, host){
    const pager = V.pager(host, { limit: 60, arrived: (items) => window.PlatformAPI?.media?.noteDirect?.(host.orgId, items) });
    root.innerHTML = `<div class="fmvk-scroll" tabindex="-1"><div data-days></div><div class="fmvk-wait" data-wait><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i></div><div class="fmvk-end" data-end></div></div>`;
    const scroll = root.querySelector('.fmvk-scroll'), days = root.querySelector('[data-days]'), wait = root.querySelector('[data-wait]');
    let size = V.sizeOf(host.definition()), width = 0, asked = '', dead = false, frame = 0;
    const layout = () => host.definition().layout === 'list' ? 'list' : 'mosaic';
    // In the Views app the header's slider is the app's (crm/kinds.js); elsewhere it is drawn here.
    const slider = host.tools && host.surface !== 'view' ? V.sizeControl(size, { live: (n) => { size = n; draw(); }, done: (n) => host.change((d) => V.setSize(d, n)) }) : null;
    if (slider) host.tools.replaceChildren(slider.node);

    const photoHtml = (item, w, h) => `<button type="button" class="vkp-photo" data-key="${esc(item.id)}" data-photo="${esc(item.id)}" style="width:${w}px;height:${h}px" aria-label="${esc(nameOf(item))}"><img src="${esc(pictureUrl(host.orgId, item, Math.max(w, h)))}" alt="" loading="lazy" decoding="async">${item.kind === 'video' ? '<i class="fas fa-play vkp-play" aria-hidden="true"></i>' : ''}</button>`;
    const lineHtml = (item) => `<button type="button" class="vkp-line" data-key="${esc(item.id)}" data-photo="${esc(item.id)}"><span class="vkp-thumb"><img src="${esc(pictureUrl(host.orgId, item, 64))}" alt="" loading="lazy" decoding="async"></span><b>${esc(text(item.project_title) || nameOf(item))}</b><span class="vkp-who">${esc(item.person_name || '')}</span><span>${esc(V.clock(item.at))}</span></button>`;
    function draw(){
      if (dead) return;
      const inner = width || scroll.clientWidth - parseFloat(getComputedStyle(scroll).paddingLeft) * 2, list = layout() === 'list';
      width = inner;
      const rowHtml = (row, i) => `<div class="vkp-row" data-key="r${i}">${row.items.map((cell) => photoHtml(cell.item, cell.width, row.height)).join('')}</div>`;
      const html = host.fill ? fillRows(pager.items, inner, host.fill === 'box' ? scroll.clientHeight : 0, V.ROW_HEIGHT[size]).map(rowHtml).join('') : V.byDay(pager.items).map((day) => `<section data-key="${esc(day.key)}"><h3 class="fmvk-day">${esc(V.dayLabel(day.key))}</h3>${list ? `<div class="vkp-list">${day.items.map(lineHtml).join('')}</div>`
        : V.justify(day.items, inner, V.ROW_HEIGHT[size], GAP).map(rowHtml).join('')}</section>`).join('');
      const patch = window.PlatformUI?.patchChildren;
      if (patch && days.childElementCount) patch(days, html, { key: (node) => node.dataset?.key ?? null }); else days.innerHTML = html;
      wait.hidden = !!host.fill || pager.done || !!pager.error;
      if (!pager.items.length && !pager.loading) days.innerHTML = `<div class="fmvk-empty"><i class="fas ${pager.error ? 'fa-triangle-exclamation' : 'fa-images'}" aria-hidden="true"></i><span>${esc(pager.error ? L('load_failed', 'This could not be loaded.') : L('no_photos', 'No photos'))}</span></div>`;
      if (slider) slider.node.hidden = list;
    }
    const question = () => JSON.stringify([host.definition().filter || null, host.search(), host.scope]);
    async function load(){ asked = question(); wait.hidden = false; if (await pager.load() && !dead) { scroll.scrollTop = 0; draw(); near.again(); } }
    const near = V.whenNear(scroll, root.querySelector('[data-end]'), async () => { if (!host.fill && (await pager.more()).length && !dead) { draw(); near.again(); } });
    const resize = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { const now = scroll.clientWidth - parseFloat(getComputedStyle(scroll).paddingLeft) * 2; if (Math.abs(now - width) > 1) { width = now; if (pager.items.length) draw(); } }); });
    resize.observe(scroll);
    root.addEventListener('click', (event) => { const photo = event.target.closest('[data-photo]'); if (!photo) return; const id = photo.dataset.photo; if (host.open?.photo) host.open.photo(id, pager.items); else window.FirstMatePhotoViewer?.open?.({ orgId: host.orgId, id, items: pager.items, scope: host.scope }); });
    load();
    return {
      update(){ const next = V.sizeOf(host.definition()); size = next; slider?.set(next); if (question() !== asked) load(); else draw(); },
      async refresh(){ if (await pager.refresh()) draw(); },
      focus: () => scroll.focus({ preventScroll:true }),
      destroy(){ dead = true; near.stop(); resize.disconnect(); cancelAnimationFrame(frame); }
    };
  }
  /** A photo pressed where the host draws the rows. */
  const open = (row, host) => host.open?.photo?.(row.id, [row]);
  V.register('photos', { styles: STYLES, mount, open });
})();
