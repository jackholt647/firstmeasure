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
      const html = V.byDay(pager.items).map((day) => `<section data-key="${esc(day.key)}"><h3 class="fmvk-day">${esc(V.dayLabel(day.key))}</h3>${list ? `<div class="vkp-list">${day.items.map(lineHtml).join('')}</div>`
        : V.justify(day.items, inner, V.ROW_HEIGHT[size], GAP).map((row, i) => `<div class="vkp-row" data-key="r${i}">${row.items.map((cell) => photoHtml(cell.item, cell.width, row.height)).join('')}</div>`).join('')}</section>`).join('');
      const patch = window.PlatformUI?.patchChildren;
      if (patch && days.childElementCount) patch(days, html, { key: (node) => node.dataset?.key ?? null }); else days.innerHTML = html;
      wait.hidden = pager.done || !!pager.error;
      if (!pager.items.length && !pager.loading) days.innerHTML = `<div class="fmvk-empty"><i class="fas ${pager.error ? 'fa-triangle-exclamation' : 'fa-images'}" aria-hidden="true"></i><span>${esc(pager.error ? L('load_failed', 'This could not be loaded.') : L('no_photos', 'No photos'))}</span></div>`;
      if (slider) slider.node.hidden = list;
    }
    const question = () => JSON.stringify([host.definition().filter || null, host.search(), host.scope]);
    async function load(){ asked = question(); wait.hidden = false; if (await pager.load() && !dead) { scroll.scrollTop = 0; draw(); near.again(); } }
    const near = V.whenNear(scroll, root.querySelector('[data-end]'), async () => { if ((await pager.more()).length && !dead) { draw(); near.again(); } });
    const resize = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { const now = scroll.clientWidth - parseFloat(getComputedStyle(scroll).paddingLeft) * 2; if (Math.abs(now - width) > 1) { width = now; if (pager.items.length) draw(); } }); });
    resize.observe(scroll);
    root.addEventListener('click', (event) => { const photo = event.target.closest('[data-photo]'); if (photo) openPhoto(photo.dataset.photo); });
    const openPhoto = (id) => window.FirstMatePhotoViewer.open({ orgId: host.orgId, id, items: pager.items, more: () => pager.more(), scope: host.scope, tile: (one) => days.querySelector(`[data-photo="${CSS.escape(one)}"]`), openProject: (project) => host.open.project?.(project.id, 'photos') });
    load();
    return {
      update(){ const next = V.sizeOf(host.definition()); size = next; slider?.set(next); if (question() !== asked) load(); else draw(); },
      async refresh(){ if (await pager.refresh()) draw(); },
      focus: () => scroll.focus({ preventScroll:true }),
      destroy(){ dead = true; near.stop(); resize.disconnect(); cancelAnimationFrame(frame); }
    };
  }
  /** A photo pressed where the host draws the rows. */
  const open = (row, host) => window.FirstMatePhotoViewer.open({ orgId: host.orgId, id: row.id, items: [row] });
  V.register('photos', { styles: STYLES, mount, open });
})();
