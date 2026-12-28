/* public/libraries/apps/finance/picture.js
 *
 * A receipt or a bill as it was photographed, large (GP-761): core.picture(host, { url, name, type }). It fits its host;
 * wheel, pinch, double press and the buttons zoom, dragging moves it, one button turns it. A PDF is the portal's own
 * viewer (libraries/pdf-viewer), which has its pages.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, esc, ui } = core;
  const MOST = 8;

  function picture(host, { url, name = '', type = '' }){
    const pdf = /pdf/i.test(type) || /\.pdf$/i.test(name);
    host.innerHTML = `<div class="fmp-view" ${pdf ? '' : `tabindex="0" role="img" aria-label="${esc(name)}"`}></div>
      <div class="fmp-tools">${pdf ? '' : `${ui.iconButton({ label:t('zoom_out', 'Zoom out'), icon:'fa-minus', attrs:'data-p="out"' })}${ui.iconButton({ label:t('zoom_in', 'Zoom in'), icon:'fa-plus', attrs:'data-p="in"' })}${ui.iconButton({ label:t('rotate', 'Rotate'), icon:'fa-rotate-right', attrs:'data-p="turn"' })}`}${ui.iconButton({ label:t('larger', 'Larger'), icon:'fa-up-right-and-down-left-from-center', attrs:'data-p="tall" aria-pressed="false"' })}<a class="fms-icon-btn" href="${esc(url)}" target="_blank" rel="noopener" aria-label="${esc(t('open_original', 'Open the original'))}"${core.tip(t('open_original', 'Open the original'))}>${ui.icon('fa-arrow-up-right-from-square')}</a></div>`;
    const view = host.querySelector('.fmp-view');
    let gone = false, shown = null;
    const unreadable = () => { if (!gone) view.innerHTML = ui.state({ icon:'fa-image', title:t('no_picture', 'This file cannot be shown here') }); };

    // ---- A PDF ----
    if (pdf) {
      view.innerHTML = '<i class="fmo-wait" aria-hidden="true"></i>';
      const src = new URL(core.app.src, location.href), viewer = new URL('../../pdf-viewer/firstmate-pdf-viewer.js', src); viewer.search = `?v=${core.REV}`;
      void Promise.resolve(window.FirstMatePdf ? null : core.loadFile(viewer.href)).then(() => { if (gone) return; view.replaceChildren(); shown = window.FirstMatePdf.mount(view, { url, fileName:name, title:name, zoom:'fit-width', thumbnails:false, markup:false, onError:unreadable }); }).catch(unreadable);
    }

    // ---- A picture ----
    let img = null, zoom = 1, turn = 0, x = 0, y = 0;
    const box = () => ({ w:view.clientWidth || 1, h:view.clientHeight || 1 });
    /** How large it is when all of it shows, turned as it is. */
    function fitted(){ const { w, h } = box(), side = turn % 180 !== 0, iw = (side ? img.naturalHeight : img.naturalWidth) || 1, ih = (side ? img.naturalWidth : img.naturalHeight) || 1, scale = Math.min(w / iw, h / ih); return { scale, w:iw * scale, h:ih * scale }; }
    function place(still = false){
      if (!img?.naturalWidth) return;
      const { w, h } = box(), fit = fitted(), roomX = Math.max(0, (fit.w * zoom - w) / 2), roomY = Math.max(0, (fit.h * zoom - h) / 2);
      x = Math.min(roomX, Math.max(-roomX, x)); y = Math.min(roomY, Math.max(-roomY, y));
      img.classList.toggle('still', still);
      img.style.transform = `translate(-50%,-50%) translate(${x}px,${y}px) rotate(${turn}deg) scale(${fit.scale * zoom})`;
      view.classList.toggle('zoomed', zoom > 1);
    }
    /** Zooms on a point of the view, which stays where it is. */
    function zoomTo(next, px = 0, py = 0, still = false){
      const to = Math.min(MOST, Math.max(1, next)), by = to / zoom;
      x = px - (px - x) * by; y = py - (py - y) * by; zoom = to; place(still);
    }
    const from = (event) => { const rect = view.getBoundingClientRect(); return [event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2]; };
    const fingers = new Map();
    let pinch = 0, moved = false;
    const spread = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); };
    if (!pdf) {
      img = new Image();
      img.alt = name; img.draggable = false; img.decoding = 'async';
      img.addEventListener('load', () => { if (!gone) { place(true); img.classList.add('in'); } });
      img.addEventListener('error', unreadable);
      view.appendChild(img);
      img.src = url;
      view.addEventListener('wheel', (event) => { if (!event.ctrlKey && !event.metaKey && zoom === 1) return; event.preventDefault(); if (event.ctrlKey || event.metaKey) zoomTo(zoom * Math.exp(-event.deltaY / 220), ...from(event), true); else { x -= event.deltaX; y -= event.deltaY; place(true); } }, { passive:false });
      view.addEventListener('pointerdown', (event) => { fingers.set(event.pointerId, event); moved = false; if (fingers.size === 2) pinch = spread(); if (zoom > 1 || fingers.size === 2) view.setPointerCapture?.(event.pointerId); });
      view.addEventListener('pointermove', (event) => {
        const last = fingers.get(event.pointerId);
        if (!last) return;
        fingers.set(event.pointerId, event);
        if (fingers.size === 2) { const now = spread(), [a, b] = [...fingers.values()]; zoomTo(zoom * now / (pinch || now), ...from({ clientX:(a.clientX + b.clientX) / 2, clientY:(a.clientY + b.clientY) / 2 }), true); pinch = now; moved = true; }
        else if (zoom > 1) { x += event.clientX - last.clientX; y += event.clientY - last.clientY; moved = moved || Math.hypot(event.movementX, event.movementY) > 1; place(true); }
      });
      const up = (event) => { fingers.delete(event.pointerId); };
      view.addEventListener('pointerup', up); view.addEventListener('pointercancel', up); view.addEventListener('lostpointercapture', up);
      view.addEventListener('dblclick', (event) => { if (!moved) zoomTo(zoom > 1 ? 1 : 2.5, ...from(event)); });
      view.addEventListener('keydown', (event) => {
        if (event.key === '+' || event.key === '=') zoomTo(zoom * 1.4); else if (event.key === '-') zoomTo(zoom / 1.4); else if (event.key.toLowerCase() === 'r') spin();
        else if (zoom > 1 && /^Arrow/.test(event.key)) { x += { ArrowLeft:60, ArrowRight:-60 }[event.key] || 0; y += { ArrowUp:60, ArrowDown:-60 }[event.key] || 0; place(); }
        else return;
        event.preventDefault(); event.stopPropagation();
      });
    }
    function spin(){ turn += 90; zoom = 1; x = 0; y = 0; place(); }
    host.querySelector('.fmp-tools').addEventListener('click', (event) => {
      const act = clean(event.target.closest('[data-p]')?.dataset.p);
      if (act === 'in') zoomTo(zoom * 1.6); else if (act === 'out') zoomTo(zoom / 1.6); else if (act === 'turn') spin();
      else if (act === 'tall') { const on = host.classList.toggle('tall'); const button = event.target.closest('[data-p]'); button.setAttribute('aria-pressed', String(on)); }
    });
    // As its host grows and shrinks it stays whole.
    const observer = new ResizeObserver(() => { place(true); shown?.resize?.(); });
    observer.observe(view);
    return { destroy(){ gone = true; observer.disconnect(); shown?.destroy?.(); host.replaceChildren(); } };
  }

  core.picture = picture;
})();
