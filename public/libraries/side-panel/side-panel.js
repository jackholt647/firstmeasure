/* public/libraries/side-panel/side-panel.js
 *
 * A panel inside an app (GP-743): what a row opens, beside the list it came from. It belongs to the app's own area, so
 * the docked assistant and the app's header stay where they are and stay usable. In a wide area it slides in from the
 * right; in a narrow one (a phone, a dashboard tile, the app beside an open assistant) it slides up over the area.
 * Opening, closing and swapping its content are animated both ways.
 *
 *   const panel = FirstMateSidePanel.open(host, {
 *     id, label,
 *     header,                    HTML of the header's left side (title, avatar); escape what it says
 *     actions,                   HTML of the header's right side, before the close button
 *     width (default 460),       px in a wide area
 *     mount(body, panel)         draws the content; may return { destroy, refresh }
 *     canClose(reason)           asked for 'close', 'escape' and 'swipe'; false keeps it open (something typed is not saved)
 *     onClose(reason)            'close' | 'escape' | 'swipe' | 'replaced' | 'host'
 *   });
 *   panel.width(px), panel.header(html), panel.actions(html), panel.refresh(), panel.close(reason), panel.body, panel.id, panel.isOpen()
 *   FirstMateSidePanel.of(host)   the open panel of an area
 *
 * One panel per area: opening another in the same area swaps it in place. `host` must not scroll itself (it holds the
 * scrolling list). An element of the area that should make room can use what the host carries while one is open: the
 * class `fmsp-open`, `fmsp-wide` for one too wide to stand beside a list, and the width, `--fmsp-w`.
 */
(function(root){
  'use strict';
  if (root.FirstMateSidePanel) return;
  const SCRIPT_SRC = String(root.document?.currentScript?.src || '');
  const STYLE_REV = '20261229-gp750m';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const L = (key, fallback) => root.PlatformLanguage?.text?.('side-panel', key, fallback) ?? fallback;
  const open = new WeakMap();
  const NARROW = 720;
  const reduced = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

  function ensureStyles(doc = root.document){
    if (doc.getElementById('fmsp-styles')) return;
    const link = doc.createElement('link');
    link.id = 'fmsp-styles'; link.rel = 'stylesheet';
    link.href = SCRIPT_SRC ? `${SCRIPT_SRC.replace(/side-panel\.js(\?.*)?$/, 'side-panel.css')}?v=${STYLE_REV}` : `../libraries/side-panel/side-panel.css?v=${STYLE_REV}`;
    doc.head.appendChild(link);
  }

  function openPanel(host, options = {}){
    const doc = host.ownerDocument;
    ensureStyles(doc);
    const previous = open.get(host);
    // What opened it takes the focus back; when that is gone (a column that left to make room), the row it was in does.
    const from = doc.activeElement;
    // In the place of another panel: the row pressed for this one, unless the press was in the panel itself.
    const focusBack = previous && (!from || from === doc.body || previous.el.contains(from)) ? previous.focusBack : { el:from, row:from?.parentElement?.closest('[tabindex]') };
    if (previous) previous.close('replaced');
    host.classList.add('fmsp-host', 'fmsp-open');
    const el = doc.createElement('aside');
    // In the place of another it is there at once: only what it shows comes in.
    el.className = `fmsp${previous ? ' swap in' : ''}`;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', options.label || '');
    el.tabIndex = -1;
    if (options.id) el.dataset.panel = options.id;
    const setWidth = (value) => { const width = Number(value) || 460; host.style.setProperty('--fmsp-w', `${width}px`); host.classList.toggle('fmsp-wide', width > 640); };
    setWidth(options.width);
    el.innerHTML = `<div class="fmsp-grab" aria-hidden="true"></div><header class="fmsp-head"><div class="fmsp-title" data-sp-header>${options.header || ''}</div><div class="fmsp-actions" data-sp-actions>${options.actions || ''}</div><button type="button" class="fmsp-x" data-sp-close aria-label="${esc(L('close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></header><div class="fmsp-body" data-sp-body></div>`;
    // Known before it is in the page: which side it comes in from.
    const narrow = () => host.clientWidth < NARROW;
    el.classList.toggle('narrow', narrow());
    host.appendChild(el);
    const body = el.querySelector('[data-sp-body]');
    const Observer = doc.defaultView?.ResizeObserver;
    const observer = Observer ? new Observer(() => el.classList.toggle('narrow', narrow())) : null;
    observer?.observe(host);

    let closed = false, handle = null;
    const ask = (reason) => { if (options.canClose?.(reason, panel) !== false) close(reason); };
    function close(reason = 'close'){
      if (closed) return;
      closed = true;
      host.removeEventListener('keydown', onKey); doc.removeEventListener('keydown', onPageKey, true); view.removeEventListener('keydown', claim, true);
      observer?.disconnect();
      if (open.get(host) === panel) open.delete(host);
      if (reason !== 'replaced') host.classList.remove('fmsp-open');
      el.inert = true;
      el.classList.add(reason === 'replaced' ? 'replaced' : 'closing');
      el.classList.remove('in');
      const done = () => { try { handle?.destroy?.(); } catch (error) { console.warn('[side-panel] destroy failed', error); } el.remove(); };
      if (reduced() || reason === 'host' || reason === 'replaced') done();
      else { let gone = false; const once = () => { if (!gone) { gone = true; done(); } }; el.addEventListener('transitionend', (event) => { if (event.target === el) once(); }); setTimeout(once, 420); }
      if (reason !== 'replaced' && reason !== 'host') [focusBack.el, focusBack.row].find((known) => known?.isConnected)?.focus({ preventScroll:true });
      options.onClose?.(reason);
    }
    /** Whether this press is the panel's: nothing over it is open and the focus is in its area, or nowhere. */
    function mine(event){
      if (event.key !== 'Escape' || event.defaultPrevented) return false;
      // A menu, form or window opened over the panel takes Escape first; so does whatever holds the focus elsewhere.
      // (The page also keeps closed menus marked as dialogs: only one that is drawn counts.)
      if ([...doc.querySelectorAll('.pp-layer, .r-overlay.open, [aria-modal="true"]')].some((over) => !over.contains(el) && over.getClientRects().length && doc.defaultView.getComputedStyle(over).visibility !== 'hidden')) return false;
      if (doc.activeElement && doc.activeElement !== doc.body && !host.contains(doc.activeElement)) return false;
      return true;
    }
    function onKey(event){
      if (!mine(event)) return;
      // This press is spent: what is open beside the area (the assistant) stays.
      event.preventDefault(); event.stopPropagation(); ask('escape');
    }
    // With nothing focused the key goes to the page, whose own listeners would act first.
    const onPageKey = (event) => { if (event.target === doc.body) onKey(event); };
    host.addEventListener('keydown', onKey); doc.addEventListener('keydown', onPageKey, true);
    // The window the area is in closes on Escape too, and hears it first: it leaves this one to the panel (Portal.modals).
    const claim = (event) => { if (mine(event)) event.fmEscapeTaken = true; };
    const view = doc.defaultView; view.addEventListener('keydown', claim, true);
    el.querySelector('[data-sp-close]').addEventListener('click', () => ask('close'));

    // Narrow: dragging the header down puts the panel away, from where the finger left it; one that stays open glides back.
    const head = el.querySelector('.fmsp-head');
    let drag = null;
    head.addEventListener('pointerdown', (event) => { if (!el.classList.contains('narrow') || event.target.closest('button,a,input')) return; drag = { y:event.clientY, at:event.timeStamp, dy:0 }; head.setPointerCapture?.(event.pointerId); el.classList.add('dragging'); });
    head.addEventListener('pointermove', (event) => { if (!drag) return; drag.dy = Math.max(0, event.clientY - drag.y); el.style.translate = `0 ${drag.dy}px`; });
    const drop = (event) => { if (!drag) return; const { dy, at } = drag; drag = null; el.classList.remove('dragging'); if (dy > 110 || (dy > 30 && dy / Math.max(1, event.timeStamp - at) > .6)) ask('swipe'); if (!closed) el.style.translate = ''; };
    head.addEventListener('pointerup', drop); head.addEventListener('pointercancel', drop);

    const panel = {
      id:options.id || '', el, body, focusBack, close,
      /** Draws the header again; `label` too when what the panel is about got its name. */
      header(html, label){ const slot = el.querySelector('[data-sp-header]'); if (label) el.setAttribute('aria-label', label); if (root.PlatformUI?.patchChildren) root.PlatformUI.patchChildren(slot, html); else slot.innerHTML = html; },
      actions(html){ const slot = el.querySelector('[data-sp-actions]'); if (root.PlatformUI?.patchChildren) root.PlatformUI.patchChildren(slot, html); else slot.innerHTML = html; },
      refresh:() => handle?.refresh?.(),
      width:setWidth,
      isOpen:() => !closed
    };
    open.set(host, panel);
    handle = options.mount?.(body, panel) || null;
    if (!previous) { void el.offsetWidth; el.classList.add('in'); }
    el.focus({ preventScroll:true });
    return panel;
  }

  root.FirstMateSidePanel = { open:openPanel, of:(host) => open.get(host) || null, ensureStyles };
})(window);
