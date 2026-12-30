/* FirstMate agent navigator (docs/architecture/agent-navigation.md)
 *
 * window.PlatformNavigator drives the portal from where the person is to a target state, visibly: every click it
 * makes is shown as a highlight on the element first, then the real action fires. It keeps what it can: a project
 * window in the way of another app is minimized (with its own animation), never closed; within the same project it
 * only switches the tab or tray.
 *
 *   where()                 the current state: { app, project, minimized_projects, modals }
 *   go(target, opts)        plays a path; resolves { arrived, steps, reason? } and never throws for "can't get there".
 *                           target.settings { section, view? } opens Settings and clicks its category and sub-tab (GP-627)
 *                           target.place { <route key>: value } goes on to a place inside the app (appPlaces)
 *   route(steps, opts)      plays several places in order (GP-558): every click at least 1 s after the one before
 *                           (walk; opts.pace 'jump' only for callers that ask), a step's wait_ms holds there before the
 *                           next; resolves one result per step played
 *   press(element, opts)    the highlight, then the action (opts.hint 'covers' | 'inline')
 *   spotlight(target, opts) points at a place without clicking (a slot item, a selector or an element)
 *   context()               a bounded snapshot sent with assistant turns (ui_context.navigation), with the labelled
 *                           controls on screen to point at (`points`)
 *
 * It lives in the portal's top window and reaches into project windows (same-origin frames). It owns no history:
 * every move is the portal's own control (a left-column link, a project row, a window's minimize button, a tab), or
 * Portal.navigation / FirstMateProjectWindows when no control is on screen.
 */
(function(root){
  'use strict';
  if (root.PlatformNavigator) return;
  // A project window's document uses the portal's navigator (top window), which drives every window from above.
  try {
    if (root.top !== root && root.top.document) {
      const top = root.top;
      const forward = (name) => (...args) => top.PlatformNavigator ? top.PlatformNavigator[name](...args) : Promise.resolve({ arrived: false, steps: [], reason: 'navigation_failed' });
      root.PlatformNavigator = Object.freeze(Object.fromEntries(['where', 'go', 'route', 'press', 'spotlight', 'clearSpotlight', 'context', 'playRenders', 'describe'].map((name) => [name, forward(name)])));
      return;
    }
  } catch (_) {}

  const doc = root.document;
  const clean = (value) => String(value ?? '').trim();
  const lower = (value) => clean(value).toLowerCase();
  const sleep = (ms) => new Promise((resolve) => root.setTimeout(resolve, Math.max(0, ms)));
  const frame = () => new Promise((resolve) => root.requestAnimationFrame(() => resolve()));
  const reducedMotion = () => { try { return root.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; } };
  const phone = () => { try { return root.matchMedia('(max-width: 760px)').matches; } catch (_) { return false; } };
  const cssEscape = (value) => (root.CSS?.escape ? root.CSS.escape(String(value)) : String(value).replace(/["\\]/g, '\\$&'));

  // Timings (ms). A press shows its ring, presses, then acts; 'inline' acts early because the result leaves the
  // clicked control in view (a tab that switches beside it).
  const TIMING = {
    appear: 190, press: 130, actCovers: 330, actInline: 150, fade: 240,
    reduced: { actCovers: 220, actInline: 0, fade: 120 },
    settle: 90, spotlight: 6500,
    // A route that walks (GP-558): at least this long from one click to the next, so the person can watch. Every route
    // the assistant plays walks, one place or many (GP-627). Not motion, so reduced motion keeps it. A step's own wait is
    // capped like the server's.
    walkGap: 1000, maxWait: 60000
  };

  // While a walking route plays, every press and spotlight waits until walkGap has passed since the last one acted.
  let paceGap = 0, lastActAt = 0;
  async function paced(){
    if (paceGap && lastActAt) await sleep(lastActAt + paceGap - performance.now());
  }

  // ── Geometry across frames ────────────────────────────────────────────────

  /** The element's box in the top window's viewport, through any project window frames it sits in. */
  function topRect(element){
    if (!element?.getBoundingClientRect) return null;
    let rect = element.getBoundingClientRect();
    let left = rect.left, top = rect.top;
    let view = element.ownerDocument?.defaultView;
    try {
      while (view && view !== root && view.frameElement) {
        const outer = view.frameElement.getBoundingClientRect();
        left += outer.left + (view.frameElement.clientLeft || 0);
        top += outer.top + (view.frameElement.clientTop || 0);
        view = view.parent;
      }
    } catch (_) {}
    return { left, top, width: rect.width, height: rect.height, right: left + rect.width, bottom: top + rect.height };
  }

  function visible(element){
    if (!element?.isConnected) return false;
    const view = element.ownerDocument?.defaultView || root;
    let node = element;
    while (node && node.nodeType === 1) {
      if (node.hidden || node.inert) return false;
      const style = view.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      node = node.parentElement;
    }
    const rect = topRect(element);
    return !!rect && rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < root.innerHeight && rect.left < root.innerWidth;
  }

  /** Drawn on the page, though maybe scrolled out of view (a long column): press() scrolls it in first. */
  function drawn(element){
    if (!element?.isConnected) return false;
    const view = element.ownerDocument?.defaultView || root;
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      if (node.hidden || node.inert) return false;
      const style = view.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  async function bringIntoView(element){
    const rect = topRect(element);
    if (!rect) return;
    const inView = rect.top >= 0 && rect.left >= 0 && rect.bottom <= root.innerHeight && rect.right <= root.innerWidth;
    if (inView) return;
    try { element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' }); } catch (_) {}
    await sleep(reducedMotion() ? 30 : 260);
  }

  // ── The overlay layer ─────────────────────────────────────────────────────

  let layer = null;
  function accent(){
    try {
      const style = root.getComputedStyle(doc.documentElement);
      return clean(style.getPropertyValue('--primary')) || '#2563eb';
    } catch (_) { return '#2563eb'; }
  }
  function ensureLayer(){
    if (layer?.isConnected) return layer;
    if (!doc.getElementById('fmNavigatorStyles')) {
      const style = doc.createElement('style');
      style.id = 'fmNavigatorStyles';
      style.textContent = `
.fmnav-layer{position:fixed;inset:0;pointer-events:none;z-index:2147483600;contain:layout style}
.fmnav-ring{position:fixed;box-sizing:border-box;border:2px solid var(--fmnav-accent);border-radius:var(--fmnav-radius,8px);background:color-mix(in srgb,var(--fmnav-accent) 13%,transparent);box-shadow:0 0 0 4px color-mix(in srgb,var(--fmnav-accent) 22%,transparent),0 6px 22px color-mix(in srgb,var(--fmnav-accent) 28%,transparent);opacity:0;will-change:transform,opacity;overflow:hidden}
.fmnav-ripple{position:absolute;left:50%;top:50%;width:var(--fmnav-size,80px);height:var(--fmnav-size,80px);margin:calc(var(--fmnav-size,80px) / -2) 0 0 calc(var(--fmnav-size,80px) / -2);border-radius:50%;background:var(--fmnav-accent);opacity:0;transform:scale(0)}
.fmnav-spot{position:fixed;box-sizing:border-box;border:2px solid var(--fmnav-accent);border-radius:var(--fmnav-radius,8px);box-shadow:0 0 0 4px color-mix(in srgb,var(--fmnav-accent) 26%,transparent);opacity:0}
.fmnav-halo{position:fixed;box-sizing:border-box;border:2px solid var(--fmnav-accent);border-radius:var(--fmnav-radius,8px);opacity:0}
.fmnav-label{position:fixed;max-width:min(280px,calc(100vw - 24px));padding:7px 11px;border-radius:9px;background:#101828;color:#fff;font:500 13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 10px 30px rgba(16,24,40,.28);opacity:0;white-space:normal}
.fmnav-label::before{content:"";position:absolute;left:var(--fmnav-arrow,24px);width:10px;height:10px;background:#101828;transform:rotate(45deg);margin-left:-5px}
.fmnav-label[data-side=below]::before{top:-4px}.fmnav-label[data-side=above]::before{bottom:-4px}
`;
      doc.head.append(style);
    }
    layer = doc.createElement('div');
    layer.className = 'fmnav-layer';
    layer.setAttribute('aria-hidden', 'true');
    layer.dataset.fmrIgnore = '';
    doc.body.append(layer);
    return layer;
  }

  function radiusOf(element){
    try {
      const value = parseFloat((element.ownerDocument.defaultView || root).getComputedStyle(element).borderTopLeftRadius);
      return Math.max(6, Math.min(20, (Number.isFinite(value) ? value : 6) + 3));
    } catch (_) { return 8; }
  }

  /**
   * Keeps `node` over `element` while it moves (a window animating, a list scrolling); stop() ends it. `element` may be
   * a function returning the current element (a slot redraws its buttons as new elements).
   */
  function track(node, element, pad){
    let running = true;
    const current = typeof element === 'function' ? element : () => element;
    const place = () => {
      if (!running) return;
      const target = current();
      const rect = target?.isConnected ? topRect(target) : null;
      if (rect) {
        node.style.left = `${rect.left - pad}px`; node.style.top = `${rect.top - pad}px`;
        node.style.width = `${rect.width + pad * 2}px`; node.style.height = `${rect.height + pad * 2}px`;
      }
      root.requestAnimationFrame(place);
    };
    place();
    return { stop(){ running = false; } };
  }

  const animate = (node, keyframes, options) => {
    try { return node.animate(keyframes, { fill: 'forwards', ...options }); }
    catch (_) { return { finished: Promise.resolve(), cancel(){} }; }
  };

  // ── press(): highlight, then act ──────────────────────────────────────────

  let pressSequence = 0;
  function emit(name, detail){ try { root.dispatchEvent(new CustomEvent(`fm:navigator:${name}`, { detail })); } catch (_) {} }

  /**
   * Shows the highlight on `element`, then performs the action (opts.action, else a click). opts.hint:
   * 'covers' (default) waits for the whole highlight because the result may cover the element (a window opening);
   * 'inline' acts early because the element stays in view (a tab switching beside it). Resolves once acted:
   * { pressed, id, highlightAt, actedAt }.
   */
  async function press(element, opts = {}){
    if (!element?.isConnected) return { pressed: false, reason: 'not_on_screen' };
    const id = ++pressSequence;
    const reduce = reducedMotion();
    const hint = opts.hint === 'inline' ? 'inline' : 'covers';
    await paced();
    await bringIntoView(element);
    const host = ensureLayer();
    host.style.setProperty('--fmnav-accent', accent());
    const pad = Number.isFinite(opts.pad) ? opts.pad : 3;
    const ring = doc.createElement('div');
    ring.className = 'fmnav-ring';
    ring.dataset.navPress = String(id);
    ring.style.setProperty('--fmnav-radius', `${radiusOf(element)}px`);
    const rect = topRect(element);
    ring.style.setProperty('--fmnav-size', `${Math.ceil(Math.hypot(rect.width, rect.height)) + 12}px`);
    const ripple = doc.createElement('div');
    ripple.className = 'fmnav-ripple';
    ring.append(ripple);
    host.append(ring);
    const tracker = track(ring, element, pad);
    const highlightAt = performance.now();
    emit('press', { id, phase: 'highlight', element, hint, at: highlightAt, reducedMotion: reduce });
    if (reduce) {
      animate(ring, [{ opacity: 0 }, { opacity: 1 }], { duration: 90, easing: 'linear' });
      await sleep(hint === 'inline' ? TIMING.reduced.actInline : TIMING.reduced.actCovers);
    } else {
      animate(ring, [
        { opacity: 0, transform: 'scale(1.16)' },
        { opacity: 1, transform: 'scale(.985)', offset: .72 },
        { opacity: 1, transform: 'scale(1)' }
      ], { duration: TIMING.appear, easing: 'cubic-bezier(.2,.9,.25,1)' });
      // The press: a brief squeeze and a ripple from the middle, as a finger would.
      root.setTimeout(() => {
        animate(ring, [{ transform: 'scale(1)' }, { transform: 'scale(.955)' }, { transform: 'scale(1)' }], { duration: TIMING.press + 70, easing: 'ease-in-out' });
        animate(ripple, [{ opacity: .32, transform: 'scale(0)' }, { opacity: 0, transform: 'scale(1)' }], { duration: 380, easing: 'cubic-bezier(.2,.7,.3,1)' });
      }, TIMING.appear - 20);
      await sleep(hint === 'inline' ? TIMING.actInline : TIMING.actCovers);
    }
    const actedAt = performance.now();
    lastActAt = actedAt;
    emit('press', { id, phase: 'act', element, hint, at: actedAt });
    let error = null;
    try {
      if (typeof opts.action === 'function') await opts.action(element);
      else element.click();
    } catch (failure) { error = failure; }
    // The ring fades where the element is now (it may be moving away with a minimizing window).
    const fade = reduce ? TIMING.reduced.fade : TIMING.fade;
    const out = animate(ring, [{ opacity: 1 }, { opacity: 0 }], { duration: fade, delay: hint === 'inline' && !reduce ? 120 : 0, easing: 'ease-out' });
    Promise.resolve(out.finished).catch(() => {}).finally(() => { tracker.stop(); ring.remove(); });
    if (error) return { pressed: false, id, highlightAt, actedAt, reason: clean(error.message) || 'action_failed' };
    return { pressed: true, id, highlightAt, actedAt };
  }

  // ── spotlight(): point without clicking ───────────────────────────────────

  let activeSpot = null;
  function clearSpotlight(){
    const spot = activeSpot; activeSpot = null;
    if (!spot) return;
    spot.dispose();
  }

  function slotElements(){
    const docs = [doc];
    for (const win of projectWindows()) { const child = frameDocument(win); if (child) docs.push(child); }
    return docs;
  }

  /** The element a spotlight or focus target names, searching the portal and every project window. */
  function resolveFocus(target){
    if (!target) return { element: null, reason: 'no_target' };
    if (target.nodeType === 1) return { element: target };
    const slot = clean(target.slot), item = clean(target.item_id || target.item);
    if (slot) {
      for (const scope of slotElements()) {
        const slots = [...scope.querySelectorAll(`app-slot[data-slot="${cssEscape(slot)}"]`)].filter(visible);
        for (const host of slots) {
          if (!item) return { element: host };
          const node = host.querySelector(`[data-slot-item="${cssEscape(item)}"]`);
          if (node && visible(node)) return { element: node };
          // An item that did not fit is in the slot's More menu: point at that.
          const overflowed = host.__appSlot?.overflowed?.some?.((entry) => clean(entry.item?.id || entry.id) === item);
          const more = host.querySelector('[data-slot-more]');
          if (more && visible(more) && (overflowed || !node)) return { element: more, inMore: true };
        }
      }
      return { element: null, reason: item ? 'slot_item_not_on_screen' : 'slot_not_on_screen' };
    }
    const selector = clean(target.selector);
    if (selector) {
      for (const scope of slotElements()) {
        let found = null;
        try { found = [...scope.querySelectorAll(selector)].find(visible) || null; } catch (_) { return { element: null, reason: 'bad_selector' }; }
        if (found) return { element: found };
      }
      return { element: null, reason: 'not_on_screen' };
    }
    return { element: null, reason: 'no_target' };
  }

  /** A slot item's own label: from the slot library of the document it is drawn in, else the button's name. */
  function slotItemLabel(target, element){
    const slot = clean(target?.slot), item = clean(target?.item_id || target?.item);
    if (!slot || !item) return '';
    const view = element?.ownerDocument?.defaultView || root;
    try {
      const slots = view.AppSlots || root.AppSlots;
      const entry = slots?.items?.(slot)?.find?.((value) => clean(value.id) === item);
      const label = entry?.label;
      const words = clean(typeof label === 'string' ? label : slots?.text?.(label));
      if (words) return words;
    } catch (_) {}
    const own = element?.matches?.('[data-slot-more]') ? null : element;
    return clean(own?.getAttribute?.('aria-label') || own?.getAttribute?.('title') || own?.querySelector?.('.fm-slot-label')?.textContent || own?.textContent).slice(0, 60);
  }

  /**
   * Outlines a place and shows a short label beside it, without clicking. target: { slot, item_id? }, { selector } or an
   * element; opts.label (else the slot item's own label), opts.duration (ms; 0 keeps it until clicked or replaced).
   * Resolves { shown, reason?, in_more? } once it is on screen.
   */
  async function spotlight(target, opts = {}){
    clearSpotlight();
    const found = resolveFocus(target);
    if (!found.element) return { shown: false, reason: found.reason };
    let element = found.element;
    await paced();
    // The element now: a slot that redraws (a reload, a context change) puts a new button in the old one's place.
    const live = () => {
      if (element?.isConnected) return element;
      const again = target && target.nodeType !== 1 ? resolveFocus(target).element : null;
      if (again) element = again;
      return element?.isConnected ? element : null;
    };
    await bringIntoView(element);
    const reduce = reducedMotion();
    const host = ensureLayer();
    host.style.setProperty('--fmnav-accent', accent());
    const radius = `${radiusOf(element)}px`;
    const ring = doc.createElement('div'); ring.className = 'fmnav-spot'; ring.style.setProperty('--fmnav-radius', radius);
    const halo = doc.createElement('div'); halo.className = 'fmnav-halo'; halo.style.setProperty('--fmnav-radius', radius);
    const words = clean(opts.label) || (found.inMore ? (globalThis.PlatformLanguage?.text("navigation","in_more","{item} is in More",{item:slotItemLabel(target, element) || 'It'}) ?? `${slotItemLabel(target, element) || 'It'} is in More`) : slotItemLabel(target, element));
    const label = words ? doc.createElement('div') : null;
    if (label) { label.className = 'fmnav-label'; label.textContent = words; label.setAttribute('role', 'status'); }
    host.append(halo, ring, ...(label ? [label] : []));
    const pad = 4;
    const ringTrack = track(ring, live, pad), haloTrack = track(halo, live, pad);
    let placeLabel = null;
    if (label) {
      placeLabel = () => {
        if (!label.isConnected) return;
        const now = live();
        const rect = now ? topRect(now) : null;
        if (rect) {
          const width = label.offsetWidth, height = label.offsetHeight;
          const below = rect.bottom + 12 + height <= root.innerHeight - 8;
          const left = Math.max(12, Math.min(rect.left + rect.width / 2 - 26, root.innerWidth - width - 12));
          label.dataset.side = below ? 'below' : 'above';
          label.style.left = `${left}px`;
          label.style.top = `${below ? rect.bottom + 12 : rect.top - 12 - height}px`;
          label.style.setProperty('--fmnav-arrow', `${Math.max(14, Math.min(width - 14, rect.left + rect.width / 2 - left))}px`);
        }
        root.requestAnimationFrame(placeLabel);
      };
      placeLabel();
    }
    const animations = [];
    if (reduce) {
      animations.push(animate(ring, [{ opacity: 0 }, { opacity: 1 }], { duration: 120 }));
      if (label) animations.push(animate(label, [{ opacity: 0 }, { opacity: 1 }], { duration: 120 }));
    } else {
      animations.push(animate(ring, [{ opacity: 0, transform: 'scale(1.22)' }, { opacity: 1, transform: 'scale(.98)', offset: .7 }, { opacity: 1, transform: 'scale(1)' }], { duration: 340, easing: 'cubic-bezier(.2,.9,.25,1)' }));
      // Two soft beats outward, then still.
      animations.push(animate(halo, [{ opacity: .55, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.35)' }], { duration: 900, delay: 300, iterations: 2, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'none' }));
      if (label) animations.push(animate(label, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: 180, easing: 'cubic-bezier(.2,.9,.25,1)' }));
    }
    let timer = 0;
    const dismissOn = (event) => { if (event.type === 'keydown' && event.key !== 'Escape') return; clearSpotlight(); };
    const spot = {
      element,
      dispose(){
        root.clearTimeout(timer);
        doc.removeEventListener('pointerdown', dismissOn, true); doc.removeEventListener('keydown', dismissOn, true);
        const nodes = [ring, halo, label].filter(Boolean);
        nodes.forEach((node) => { const out = animate(node, [{ opacity: Number(getComputedStyle(node).opacity) || 1 }, { opacity: 0 }], { duration: reduce ? 100 : 220 }); Promise.resolve(out.finished).catch(() => {}).finally(() => node.remove()); });
        root.setTimeout(() => { ringTrack.stop(); haloTrack.stop(); }, 260);
        emit('spotlight', { phase: 'end', element });
      }
    };
    activeSpot = spot;
    // A click anywhere (including on the spotlighted button) or Escape puts it away.
    root.setTimeout(() => { if (activeSpot === spot) { doc.addEventListener('pointerdown', dismissOn, true); doc.addEventListener('keydown', dismissOn, true); } }, 50);
    const duration = opts.duration === 0 ? 0 : Number(opts.duration) || TIMING.spotlight;
    if (duration) timer = root.setTimeout(() => { if (activeSpot === spot) clearSpotlight(); }, duration);
    lastActAt = performance.now();
    emit('spotlight', { phase: 'start', element, label: words, reducedMotion: reduce });
    return { shown: true, ...(found.inMore ? { in_more: true } : {}), ...(words ? { label: words } : {}) };
  }

  // ── Reading the portal ────────────────────────────────────────────────────

  function projectWindows(){
    try { return root.FirstMateProjectWindows?.list?.() || []; } catch (_) { return []; }
  }
  function frameDocument(win){
    try { return win?.frame?.contentDocument || null; } catch (_) { return null; }
  }
  function portalTabs(){
    try {
      const list = root.Portal?.tabs?.list?.();
      if (Array.isArray(list)) return list;
    } catch (_) {}
    return [...doc.querySelectorAll('.fm-link[data-tab]')].map((node) => ({ id: node.dataset.tab, app_id: '', title: clean(node.querySelector('.tx')?.textContent || node.textContent), placement: 'sidebar', active: node.classList.contains('active') }));
  }
  function activeApp(){
    try { const id = clean(root.Portal?.tabs?.activeId); if (id) return id; } catch (_) {}
    return clean(doc.querySelector('.fm-link.active[data-tab]')?.dataset.tab || doc.querySelector('.fm-tabpanel.active')?.id?.replace(/^tab_/, ''));
  }
  function projectTabButtons(win){
    const child = frameDocument(win);
    return child ? [...child.querySelectorAll('#rProjectViewerTabs [data-tab]')] : [];
  }
  function projectTabId(button){ return clean(button?.dataset.tab).replace(/^project:/, ''); }
  function selected(button){ return button?.getAttribute('aria-selected') === 'true' || button?.getAttribute('aria-current') === 'page' || button?.classList.contains('active'); }
  function projectTab(win){
    const active = projectTabButtons(win).find(selected);
    if (active) return projectTabId(active);
    try { return clean(win.frame.contentWindow.Portal.navigation.read().projectTab); } catch (_) { return ''; }
  }
  function trayButtons(win){
    const child = frameDocument(win);
    return child ? [...child.querySelectorAll('.fm-project-tray-tabs [data-tray]')] : [];
  }
  function projectTray(win){ return clean(trayButtons(win).find(selected)?.dataset.tray); }
  function openProject(){ return projectWindows().find((win) => win.mode !== 'minimized' && win.active) || projectWindows().find((win) => win.mode !== 'minimized') || null; }

  function where(){
    const wins = projectWindows();
    // The project in front; a minimized one is only listed as minimized.
    const current = openProject();
    const modals = [...doc.querySelectorAll('[data-fm-modal-top]')]
      .filter((node) => !node.matches('.fm-project-window-layer') && visible(node))
      .map((node) => clean(node.getAttribute('aria-label') || node.id) || 'dialog').slice(0, 6);
    const app = activeApp() || null;
    const settings = app === SETTINGS_APP ? settingsWhere() : null;
    return {
      app,
      ...(settings ? { settings } : {}),
      project: current ? { id: current.projectId, tab: projectTab(current) || null, tray: projectTray(current) || null, minimized: current.mode === 'minimized' } : null,
      minimized_projects: wins.filter((win) => win.mode === 'minimized').map((win) => win.projectId).filter(Boolean),
      modals
    };
  }

  // ── Points: what is on screen to point at (GP-326) ───────────────────────
  // Every turn tells the assistant which labelled controls are on screen, so it can point at one when it talks about it
  // ("the gear", "where do I pick the period?") with platform_navigate { focus: { selector } }. Each has a selector that
  // finds it again after a redraw (an id, a short data-* value or its aria-label, unique in its document), its name and
  // its icon. The assistant's own conversation, the navigator's layer and guide overlays are left out.
  const POINTABLE = 'button,[role=button],a[href],select,input:not([type=hidden]),textarea,[role=tab],[role=menuitem],summary';
  const SKIP_DATA = /^data-(fm-tooltip|fmr-|gx|fma-|testid|message-id|v$)/;
  const MAX_POINTS = 40;
  function pointSelector(element){
    const scope = element.ownerDocument;
    const unique = (selector) => { try { return scope.querySelectorAll(selector).length === 1 ? selector : ''; } catch (_) { return ''; } };
    if (element.id && !/\d{5,}/.test(element.id)) { const found = unique(`#${cssEscape(element.id)}`); if (found) return found; }
    for (const attribute of element.attributes) {
      const name = attribute.name, value = attribute.value;
      if (!name.startsWith('data-') || SKIP_DATA.test(name) || !value || value.length > 60 || /["\\]/.test(value)) continue;
      const found = unique(`[${name}="${value}"]`);
      if (found) return found;
    }
    const aria = clean(element.getAttribute('aria-label'));
    if (aria && aria.length <= 80 && !/["\\]/.test(aria)) return unique(`${element.localName}[aria-label="${aria}"]`);
    return '';
  }
  function pointLabel(element){
    const words = clean(element.getAttribute('aria-label') || element.getAttribute('title') || element.getAttribute('data-fm-tooltip')
      || (element.localName === 'select' ? element.selectedOptions?.[0]?.textContent : element.textContent) || element.getAttribute('placeholder'));
    return words.replace(/\s+/g, ' ').slice(0, 60);
  }
  function points(){
    const out = [], seen = new Set();
    for (const scope of slotElements()) {
      let list = [];
      try { list = [...scope.querySelectorAll(POINTABLE)]; } catch (_) { continue; }
      for (const element of list) {
        if (out.length >= MAX_POINTS) return out;
        if (element.closest('.fma-drawer,.fma-ws-chat,[data-gx-overlay],.fmnav-layer,[data-fmnav-layer]')) continue;
        const box = element.getBoundingClientRect();
        if (!box.width || !box.height || !visible(element)) continue;
        const label = pointLabel(element), selector = label ? pointSelector(element) : '';
        if (!selector || seen.has(selector)) continue;
        seen.add(selector);
        const icon = clean([...(element.querySelector('i[class*="fa-"]')?.classList || [])].find((name) => /^fa-(?!solid$|regular$|fw$|lg$)/.test(name))).replace(/^fa-/, '');
        out.push({ selector, label, ...(icon ? { icon } : {}) });
      }
    }
    return out;
  }

  let lastResult = null;
  /** What assistant turns carry (ui_context.navigation): bounded, untrusted UI metadata. */
  function context(){
    const state = where();
    const current = openProject();
    return {
      where: state,
      apps: portalTabs().slice(0, 48).map((tab) => ({ id: tab.id, ...(tab.app_id ? { app_id: tab.app_id } : {}), title: clean(tab.title).slice(0, 60), ...(appPlaces(tab.app_id).length ? { places: appPlaces(tab.app_id) } : {}) })),
      project_tabs: current ? projectTabButtons(current).slice(0, 24).map((button) => ({ id: projectTabId(button), title: clean(button.getAttribute('aria-label') || button.textContent).slice(0, 60) })) : [],
      trays: current ? trayButtons(current).slice(0, 16).map((button) => clean(button.dataset.tray)) : [],
      // Settings' categories and sub-tabs, with what each is for (GP-627), when this person has Settings.
      ...(findApp(SETTINGS_APP) ? { settings: settingsMap().slice(0, 48).map((section) => ({ id: section.id, title: clean(section.title).slice(0, 60), ...(clean(section.about) ? { about: clean(section.about).slice(0, 140) } : {}), ...(section.parent ? { parent: section.parent } : {}), ...(section.views?.length ? { views: section.views.slice(0, 16).map((view) => ({ id: view.id, title: clean(view.title).slice(0, 60) })) } : {}) })) } : {}),
      points: points(),
      ...(lastResult ? { last: lastResult } : {})
    };
  }

  // ── Waiting for a destination ─────────────────────────────────────────────

  async function until(test, timeout = 6000, interval = 60){
    const end = performance.now() + timeout;
    while (performance.now() < end) {
      try { const value = test(); if (value) return value; } catch (_) {}
      await sleep(interval);
    }
    try { return test(); } catch (_) { return null; }
  }
  async function animationsDone(element, timeout = 900){
    if (!element) return;
    const running = () => { try { return element.getAnimations({ subtree: false }); } catch (_) { return []; } };
    await frame();
    const list = running();
    if (list.length) await Promise.race([Promise.allSettled(list.map((animation) => animation.finished)), sleep(timeout)]);
    await sleep(TIMING.settle);
  }

  // ── Targets ───────────────────────────────────────────────────────────────

  function findApp(value){
    const wanted = lower(value);
    if (!wanted) return null;
    const tabs = portalTabs();
    const bare = wanted.replace(/^portal\./, '');
    return tabs.find((tab) => lower(tab.id) === wanted || lower(tab.app_id) === wanted || lower(tab.id) === bare)
      || tabs.find((tab) => lower(tab.title) === wanted)
      || null;
  }

  /** Fills in where a slot lives when the target only names the slot (its declaration's app). */
  function normalize(target = {}){
    const out = {
      app: clean(target.app), project_id: clean(target.project_id || target.projectId), tab: clean(target.tab).replace(/^project[.:]/, ''), tray: clean(target.tray),
      focus: target.focus && typeof target.focus === 'object' ? target.focus : null,
      settings: settingsTarget(target.settings),
      place: placeTarget(target.place)
    };
    const slot = clean(out.focus?.slot);
    if (slot && !out.app && !out.tab) {
      const app = clean(root.AppSlots?.declaration?.(slot)?.app);
      if (app.startsWith('project.')) out.tab = app.slice(8);
      else if (app) out.app = app;
    }
    // An app id of a project view ("project.materials") is a project tab.
    if (out.app.startsWith('project.')) { out.tab ||= out.app.slice(8); out.app = ''; }
    return out;
  }

  /** Every document's slots answer, fetched again (the portal's and each project window's). */
  async function reloadSlots(){
    const views = [root, ...projectWindows().map((win) => { try { return win.frame.contentWindow; } catch (_) { return null; } })].filter(Boolean);
    await Promise.all(views.map((view) => { try { return Promise.resolve(view.AppSlots?.reload?.()).catch(() => false); } catch (_) { return false; } }));
    await frame();
  }

  // ── Steps ─────────────────────────────────────────────────────────────────

  function windowButton(win, action){
    const scopes = [frameDocument(win), win.element].filter(Boolean);
    for (const scope of scopes) {
      const buttons = [...scope.querySelectorAll(`[data-window-action="${action}"]`)];
      const mine = buttons.find((button) => visible(button) && (scope !== frameDocument(win) || button.closest('#rOverlay, .r-overlay, .r-window-bar, .fm-shell-header')));
      if (mine) return mine;
    }
    return null;
  }

  /**
   * Gets a project window out of the way, keeping it: minimized, with its animation. A phone has no minimized project
   * windows (the window manager keeps them full screen), so there it is closed with its own close control; going
   * to the project again reopens it. Resolves false when it is still in the way.
   */
  async function minimize(win, steps){
    const button = windowButton(win, 'minimize');
    if (button) await press(button, { hint: 'covers' });
    else win.minimize();
    const done = await until(() => win.mode === 'minimized', 900, 30);
    await animationsDone(win.element);
    if (done) { steps.push({ step: 'minimize_project', project_id: win.projectId, via: button ? 'button' : 'window', ok: true }); return true; }
    const gone = () => !projectWindows().some((entry) => entry.token === win.token);
    const tab = projectTab(win);
    if (tab) closedTabs.set(win.projectId, tab);
    const close = windowButton(win, 'close') || [...(frameDocument(win)?.querySelectorAll('.r-window-bar-actions [aria-label*="Close" i], .r-modal-close') || [])].find(visible);
    if (close) { await press(close, { hint: 'covers' }); await until(gone, 2500, 40); }
    const closed = gone();
    steps.push({ step: 'close_project', project_id: win.projectId, why: 'no_minimized_windows_here', ok: closed });
    return closed;
  }
  // The tab a project closed on (phones), so going back to it opens it there.
  const closedTabs = new Map();
  async function clearProjects(steps){
    for (const win of projectWindows()) if (win.mode !== 'minimized' && !(await minimize(win, steps))) return false;
    return true;
  }

  async function restore(win, steps){
    const bar = win.element?.querySelector('.fm-project-minimized-bar:not([hidden]) .fm-project-minimized-title');
    if (bar && visible(bar)) await press(bar, { hint: 'covers' });
    else win.restore();
    const done = await until(() => win.mode !== 'minimized', 1500, 30);
    await animationsDone(win.element);
    steps.push({ step: 'restore_project', project_id: win.projectId, via: bar ? 'bar' : 'window', ok: !!done });
    return !!done;
  }

  /** A visible row or card for the project on the current page (My Projects, the map list, search results). */
  function projectRow(projectId){
    const id = cssEscape(projectId);
    const panel = doc.querySelector('.fm-tabpanel.active') || doc;
    const candidates = [...panel.querySelectorAll(`[data-project-id="${id}"], [data-id="${id}"], [data-platform-project-id="${id}"]`)].filter(visible);
    return candidates.find((node) => node.matches('button, a, [role=button], [role=row], tr, li, .v-card, .v-row, [tabindex]')) || candidates[0] || null;
  }

  async function openProjectWindow(target, steps){
    const existing = () => projectWindows().find((win) => win.projectId === target.project_id);
    let win = existing();
    if (win && win.mode === 'minimized') { await restore(win, steps); }
    else if (win && !win.active) { win.restore(); steps.push({ step: 'focus_project', project_id: win.projectId, ok: true }); }
    if (!win) {
      // Another project window in front: minimize it first, so it is kept, then open this one.
      if (!(await clearProjects(steps))) return { ok: false, reason: 'project_in_the_way' };
      const row = projectRow(target.project_id);
      const reopenTab = target.tab || closedTabs.get(target.project_id) || '';
      const options = reopenTab ? { tab: reopenTab } : {};
      const openIt = () => {
        const request = root.Portal?.modules?.request;
        if (request?.openProject) return void request.openProject({ id: target.project_id }, options);
        if (root.FirstMateProjectWindows?.open) return void root.FirstMateProjectWindows.open({ id: target.project_id }, options);
        throw new Error('Projects cannot be opened here.');
      };
      // The row's own click opens it, as the person's would; the window's API covers a row that does something else.
      let via = 'route';
      if (row) { await press(row, { hint: 'covers' }); via = 'row'; win = await until(existing, 1500, 40); }
      if (!win) { openIt(); win = await until(existing, 4000); }
      steps.push({ step: 'open_project', project_id: target.project_id, via });
      if (!win) return { ok: false, reason: 'project_did_not_open' };
    }
    try { await Promise.race([Promise.resolve(win.ready), sleep(20000).then(() => { throw new Error('timeout'); })]); }
    catch (error) { return { ok: false, reason: error?.code === 'project_not_found' ? 'project_not_found' : clean(error?.message) === 'timeout' ? 'project_still_loading' : 'project_did_not_load' }; }
    // The shell shows once the project has opened.
    await until(() => projectTabButtons(win).length || trayButtons(win).length, 5000);
    await animationsDone(win.element);
    return { ok: true, win };
  }

  async function switchProjectTab(win, tab, steps){
    if (projectTab(win) === tab) return { ok: true };
    const button = projectTabButtons(win).find((node) => projectTabId(node) === tab && visible(node));
    if (button) await press(button, { hint: 'inline' });
    else {
      // Not drawn as a tab (it does not fit, or the window shows it another way): open it through the window.
      const request = root.Portal?.modules?.request;
      if (!projectTabButtons(win).some((node) => projectTabId(node) === tab)) {
        // A tab the window does not list is not one this person has here.
        return { ok: false, reason: 'tab_unavailable' };
      }
      if (request?.openProject) await request.openProject({ id: win.projectId }, { tab });
      else root.FirstMateProjectWindows?.open?.({ id: win.projectId }, { tab });
    }
    const ok = await until(() => projectTab(win) === tab, 4000);
    steps.push({ step: 'project_tab', tab, via: button ? 'tab' : 'window', ok: !!ok });
    return ok ? { ok: true } : { ok: false, reason: 'tab_did_not_open' };
  }

  async function switchTray(win, tray, steps){
    if (projectTray(win) === tray) return { ok: true };
    const button = trayButtons(win).find((node) => clean(node.dataset.tray) === tray);
    if (!button) return { ok: false, reason: 'tray_unavailable' };
    await press(button, { hint: 'inline' });
    const ok = await until(() => projectTray(win) === tray, 3000);
    steps.push({ step: 'project_tray', tray, ok: !!ok });
    return ok ? { ok: true } : { ok: false, reason: 'tray_did_not_open' };
  }

  async function openApp(tab, steps){
    if (activeApp() === tab.id) return { ok: true };
    // A left-column link, or a launcher of the left column's icon row (Settings' gear).
    const id = cssEscape(tab.id);
    let link = [...doc.querySelectorAll(`#sidebarMainLinks .fm-link[data-tab="${id}"], .fm-link[data-tab="${id}"], .sidebar-launcher-icon[data-tab="${id}"], #mainSidebar button[data-tab="${id}"]`)].find((node) => node.isConnected && visible(node))
      || [...doc.querySelectorAll(`.fm-link[data-tab="${id}"], .sidebar-launcher-icon[data-tab="${id}"]`)].find((node) => node.isConnected) || null;
    // On a phone the left column is a drawer: open it first.
    if (link && !visible(link) && phone()) {
      const menu = doc.getElementById('mobMenuBtn');
      if (menu && visible(menu)) {
        await press(menu, { hint: 'covers' });
        await until(() => visible(link), 900, 30);
        await sleep(reducedMotion() ? 20 : 160);
      }
    }
    if (link && visible(link)) {
      await press(link, { hint: 'covers' });
      steps.push({ step: 'open_app', app: tab.id, via: 'left_column' });
      try { if (doc.getElementById('mainSidebar')?.classList.contains('mob-open')) root.__mobileSidebar?.close?.(); } catch (_) {}
    } else {
      // In the apps menu or settings rather than the left column: the portal's own route.
      if (root.Portal?.navigation?.navigate) root.Portal.navigation.navigate({ tab: tab.id }, { source: 'agent-navigator', ownedKeys: ['tab'] });
      else root.Portal?.tabs?.activateTab?.(tab.id, false, { history: 'push', source: 'agent-navigator' });
      steps.push({ step: 'open_app', app: tab.id, via: 'route' });
      link = null;
    }
    const ok = await until(() => activeApp() === tab.id, 4000);
    if (!ok) return { ok: false, reason: 'app_did_not_open' };
    // The app is mounted when its loading placeholder is gone.
    await until(() => !doc.querySelector(`#tab_${cssEscape(tab.id)} > .fm-tab-loading`), 6000, 80);
    await sleep(TIMING.settle);
    return { ok: true };
  }

  // ── Places inside an app ──────────────────────────────────────────────────
  // The route keys an app declares in the manifest with `about` (what the key opens, in plain words). The app's own
  // route handler opens the place, as it does for a link; nothing here knows any one app.

  function appPlaces(appId){
    const params = (root.FirstMateAppsManifest?.apps || []).find((app) => app.id === clean(appId))?.route?.params || {};
    return Object.entries(params).filter(([, schema]) => clean(schema?.about)).slice(0, 12)
      .map(([key, schema]) => ({ key, about: clean(schema.about).slice(0, 200), ...(Array.isArray(schema.values) ? { values: schema.values.map(clean).slice(0, 24) } : {}), ...(schema.who ? { who: clean(schema.who) } : {}) }));
  }
  function placeTarget(value){
    const entries = Object.entries(value && typeof value === 'object' ? value : {}).map(([key, item]) => [clean(key), clean(item)]).filter(([key, item]) => key && item);
    return entries.length ? Object.fromEntries(entries) : null;
  }
  /** Goes to `place` in the app that is open. The app's own tab is pressed where it shows one; the rest is its route. */
  async function openPlace(tab, place, steps){
    const known = appPlaces(tab.app_id), navigation = root.Portal?.navigation;
    if (!navigation?.navigate || !Object.keys(place).every((key) => known.some((entry) => entry.key === key))) return { ok: false, reason: 'place_unavailable' };
    // A place is the whole of where to be: what else the app had open (another pay run) is not kept.
    const wanted = Object.fromEntries(known.map(({ key }) => [key, place[key] || null]));
    const there = (keys) => { const now = navigation.read(); return keys.every((key) => clean(now[key]) === clean(wanted[key])); };
    if (there(Object.keys(wanted))) return { ok: true };
    const header = doc.querySelector(`#tab_${cssEscape(tab.id)} [data-app-header]`);
    for (const { key, values } of known) {
      if (!values || !wanted[key] || there([key])) continue;
      const button = [...(header?.querySelectorAll('button,[role=tab]') || [])].find((node) => navValues(node).includes(wanted[key]) && visible(node));
      // The route the tab sets is applied first: one that comes while another is applied changes the address and nothing else.
      if (button) { await press(button, { hint: 'inline' }); await until(() => !navigation.applying, 4000); }
    }
    if (!there(Object.keys(wanted))) {
      navigation.navigate({ tab: tab.id, ...wanted }, { source: 'agent-navigator', ownedKeys: Object.keys(wanted) });
      await until(() => !navigation.applying, 4000);
    }
    steps.push({ step: 'app_place', app: tab.id, place });
    await sleep(TIMING.settle);
    return { ok: true };
  }

  // ── Settings (GP-627) ─────────────────────────────────────────────────────
  // Settings is one app (tab company_settings) with categories in its own left column ([data-settings-section]), the
  // pages of the open one listed under it (in the same [data-settings-subtabs-slot]). The map of both, with what each is
  // for, is the settings search index (FirstMateSettingsSearch.sections()); the assistant names a place from it.

  const SETTINGS_APP = 'company_settings';
  const NAV_ATTRIBUTE = /^data-(?:[\w-]+-)?(?:view|subtab|subtab-value|tab|section)$/;
  function settingsMap(){
    try { const list = root.FirstMateSettingsSearch?.sections?.(); return Array.isArray(list) ? list : []; } catch (_) { return []; }
  }
  function settingsTarget(value){
    if (!value) return null;
    const raw = typeof value === 'string' ? { section: value } : (typeof value === 'object' ? value : {});
    const section = clean(raw.section || raw.id), view = clean(raw.view);
    return section ? { section, ...(view ? { view } : {}) } : null;
  }
  function settingsPanel(){ return doc.getElementById(`tab_${SETTINGS_APP}`) || doc.querySelector('.cs-wrap')?.closest('.fm-tabpanel') || null; }
  function activeSettingsSection(){ return clean(settingsPanel()?.querySelector('[data-settings-pane].active')?.dataset.settingsPane); }
  /** A category of the map by id or by the name the person sees. */
  function findSettingsSection(value){
    const wanted = lower(value);
    const map = settingsMap();
    return map.find((section) => lower(section.id) === wanted) || map.find((section) => lower(section.title) === wanted) || null;
  }
  function navValues(button){ return [...(button?.attributes || [])].filter((attribute) => NAV_ATTRIBUTE.test(attribute.name)).map((attribute) => attribute.value); }
  /** The pages of the open category on screen: those listed under it on the left, else the category's own tabs. */
  function settingsSubtabs(){
    const panel = settingsPanel();
    if (!panel) return [];
    const slot = panel.querySelector('[data-settings-subtabs-slot]:not([hidden])');
    const pane = panel.querySelector('[data-settings-pane].active');
    const rows = [...(slot ? slot.querySelectorAll('button:not([data-settings-section]),[role=tab]') : []), ...(pane ? pane.querySelectorAll('button,[role=tab]') : [])];
    return rows.filter((button) => navValues(button).length && drawn(button));
  }
  function settingsSubtab(view, title){
    const buttons = settingsSubtabs();
    const wanted = lower(view), words = lower(title);
    return buttons.find((button) => navValues(button).some((value) => lower(value) === wanted))
      || buttons.find((button) => [lower(button.getAttribute('aria-label')), lower(button.textContent)].some((text) => text && (text === wanted || (words && text === words))))
      || null;
  }
  function settingsRouteView(){ try { return clean(root.Portal?.navigation?.read?.().settingsView); } catch (_) { return ''; } }
  function settingsWhere(){
    const section = activeSettingsSection();
    if (!section) return null;
    const view = settingsRouteView() || clean(settingsSubtabs().find(selected)?.getAttribute('data-configuration-view') || '');
    return { section, ...(view ? { view } : {}) };
  }
  function settingsViewOpen(view, title){
    if (lower(settingsRouteView()) === lower(view)) return true;
    const button = settingsSubtab(view, title);
    return !!button && selected(button);
  }

  /** Clicks Settings' category, then its sub-tab. Settings itself is already open. */
  async function openSettings(target, steps, stopped){
    // Settings draws itself when it opens.
    await until(() => settingsPanel()?.querySelector('[data-settings-section], [data-settings-pane]'), 6000, 80);
    const entry = findSettingsSection(target.section);
    const sectionId = clean(entry?.id || target.section);
    const view = entry?.views?.find((item) => lower(item.id) === lower(target.view) || lower(item.title) === lower(target.view)) || null;
    const viewId = clean(view?.id || target.view), viewTitle = clean(view?.title);
    const panel = settingsPanel();
    if (!panel) return { ok: false, reason: 'settings_did_not_open' };
    const categoryButton = (id) => [...panel.querySelectorAll(`[data-settings-section="${cssEscape(id)}"]`)].find((node) => node.isConnected) || null;
    if (activeSettingsSection() !== sectionId) {
      // The category column draws as Settings opens; a category below its fold is scrolled to, then pressed.
      const own = await until(() => { const button = categoryButton(sectionId); return button && drawn(button) ? button : null; }, 2500, 60) || categoryButton(sectionId);
      // A category drawn inside another (Project Scopes in Configuration): its parent's button, then its own sub-tab.
      const parentId = clean(entry?.parent);
      const parent = !own && parentId ? categoryButton(parentId) : null;
      if (!own && !parent && !panel.querySelector(`[data-settings-pane="${cssEscape(sectionId)}"]`)) return { ok: false, reason: 'settings_unavailable' };
      if (parent && activeSettingsSection() !== parentId) {
        const shown = !!(await until(() => drawn(parent), 2500, 60));
        if (shown) await press(parent, { hint: 'inline' });
        else routeSettings({ sub: parentId });
        await until(() => activeSettingsSection() === parentId, 3000);
        steps.push({ step: 'settings_section', section: parentId, via: shown ? 'category' : 'route' });
        if (stopped()) return { ok: false, reason: 'interrupted' };
      }
      const button = own || await until(() => settingsSubtab(sectionId, entry?.title), 2000, 60);
      const pressable = button && drawn(button);
      if (pressable) await press(button, { hint: 'inline' });
      else routeSettings({ sub: sectionId });
      const ok = await until(() => activeSettingsSection() === sectionId, 4000);
      steps.push({ step: 'settings_section', section: sectionId, via: pressable ? (own ? 'category' : 'subtab') : 'route', ok: !!ok });
      if (!ok) return { ok: false, reason: 'settings_did_not_open' };
      await sleep(TIMING.settle);
    }
    if (!viewId || stopped()) return stopped() ? { ok: false, reason: 'interrupted' } : { ok: true };
    if (settingsViewOpen(viewId, viewTitle)) return { ok: true };
    // A category's sub-tabs can draw a moment after it opens.
    const button = await until(() => settingsSubtab(viewId, viewTitle), 3000, 80);
    if (button) await press(button, { hint: 'inline' });
    else routeSettings({ sub: sectionId, settingsView: viewId });
    const ok = await until(() => settingsViewOpen(viewId, viewTitle), 4000);
    steps.push({ step: 'settings_view', section: sectionId, view: viewId, via: button ? 'subtab' : 'route', ok: !!ok });
    // A sub-tab pressed that keeps no route of its own still arrived: the press was the person's own control.
    return ok || button ? { ok: true } : { ok: false, reason: 'settings_did_not_open' };
  }
  function routeSettings(params){
    const next = { tab: SETTINGS_APP, sub: params.sub, settingsView: params.settingsView || '', settingsEntity: '' };
    try { root.Portal?.navigation?.navigate?.(next, { source: 'agent-navigator', ownedKeys: ['tab', 'sub', 'settingsView', 'settingsEntity'] }); } catch (_) {}
  }

  // ── go() ─────────────────────────────────────────────────────────────────

  let queue = Promise.resolve();
  let interrupted = false;
  const assistantSurface = (node) => !!node?.closest?.('.fma-drawer, [data-fma], .fm-agent-bar, .fmnav-layer');
  doc.addEventListener('pointerdown', (event) => { if (event.isTrusted && (running || routing) && !assistantSurface(event.target)) interrupted = true; }, true);
  let running = false, routing = false;

  /**
   * Plays the path from where the person is to `target` = { app?, project_id?, tab?, tray?, focus? }. Resolves
   * { arrived, steps, reason?, where }. opts.label is the spotlight label for focus.
   */
  function go(target = {}, opts = {}){
    const run = queue.then(() => play(target, opts));
    queue = run.catch(() => {});
    return run;
  }

  async function play(rawTarget, opts){
    const target = normalize(rawTarget);
    const steps = [];
    const finish = (arrived, reason, extra = {}) => {
      const result = { arrived, steps, ...(reason ? { reason } : {}), ...extra, where: where() };
      lastResult = { target: Object.fromEntries(Object.entries(target).filter(([, value]) => value)), arrived, ...(reason ? { reason } : {}), ...(extra.focus ? { focus: extra.focus } : {}), steps: steps.length, ...(opts.route ? { route: opts.route } : {}), at: new Date().toISOString() };
      emit('done', result);
      return result;
    };
    if (!target.app && !target.project_id && !target.tab && !target.tray && !target.focus && !target.settings) return finish(false, 'no_target');
    clearSpotlight();
    running = true;
    // A route's later steps keep a take-over that happened between steps.
    if (!opts.route || opts.route.step === 1) interrupted = false;
    const stopped = () => interrupted;
    // Tours and onboarding that the arrival would trigger wait (guided-experiences.md): they would cover the way and
    // what is pointed at. Released quietly on arrival, so the tab arrived on keeps quiet until the person moves on.
    let guides = null;
    try { guides = root.FirstMateGuides?.defer?.() || null; } catch (_) { guides = null; }
    let arrivedHere = false;
    try {
      // Let the person watch: a full-screen assistant steps aside to its dock.
      try { if ((root.PlatformAssistant?.isCovering?.() ?? root.PlatformAssistant?.isFull?.()) && lower(target.app) !== 'assistant') { root.PlatformAssistant.dockIfFull(); steps.push({ step: 'dock_assistant' }); await sleep(reducedMotion() ? 20 : 260); } } catch (_) {}

      const wantsProject = !!(target.project_id || target.tab || target.tray);
      if (wantsProject) {
        if (!target.project_id) {
          const current = openProject() || projectWindows().find((win) => win.active);
          if (!current) return finish(false, 'no_project_open');
          target.project_id = current.projectId;
        }
        // A project lives over whichever app is showing; an app asked for too opens first, behind it.
        if (target.app) {
          const tab = findApp(target.app);
          if (!tab) return finish(false, 'app_unavailable');
          if (!(await clearProjects(steps))) return finish(false, 'project_in_the_way');
          const app = await openApp(tab, steps);
          if (!app.ok) return finish(false, app.reason);
        }
        if (stopped()) return finish(false, 'interrupted');
        const opened = await openProjectWindow(target, steps);
        if (!opened.ok) return finish(false, opened.reason);
        if (stopped()) return finish(false, 'interrupted');
        if (target.tab) {
          const switched = await switchProjectTab(opened.win, target.tab, steps);
          if (!switched.ok) return finish(false, switched.reason);
        }
        if (stopped()) return finish(false, 'interrupted');
        if (target.tray) {
          const tray = await switchTray(opened.win, target.tray, steps);
          if (!tray.ok) return finish(false, tray.reason);
        }
      } else if (target.settings) {
        // Settings, then its category, then its sub-tab: each pressed as the person would (GP-627).
        const tab = findApp(SETTINGS_APP);
        if (!tab) return finish(false, 'app_unavailable');
        if (!(await clearProjects(steps))) return finish(false, 'project_in_the_way');
        if (stopped()) return finish(false, 'interrupted');
        const app = await openApp(tab, steps);
        if (!app.ok) return finish(false, app.reason);
        if (stopped()) return finish(false, 'interrupted');
        const opened = await openSettings(target.settings, steps, stopped);
        if (!opened.ok) return finish(false, opened.reason);
      } else if (target.app) {
        const tab = findApp(target.app);
        if (!tab) return finish(false, 'app_unavailable');
        // Keep every project window: minimize the ones in the way, with their animation, before the app opens.
        if (!(await clearProjects(steps))) return finish(false, 'project_in_the_way');
        if (stopped()) return finish(false, 'interrupted');
        const app = await openApp(tab, steps);
        if (!app.ok) return finish(false, app.reason);
        if (target.place) {
          if (stopped()) return finish(false, 'interrupted');
          const opened = await openPlace(tab, target.place, steps);
          if (!opened.ok) return finish(false, opened.reason);
        }
      }
      if (stopped()) return finish(false, 'interrupted');
      if (target.focus) {
        // A slot can draw a moment after its app opens.
        let found = await until(() => resolveFocus(target.focus).element, 2500, 80);
        // A button just drafted (the person's own test mode) is not announced to open pages: fetch the slots again.
        if (!found && clean(target.focus.item_id)) {
          await reloadSlots();
          found = await until(() => resolveFocus(target.focus).element, 5000, 100);
        }
        const shown = await spotlight(target.focus, { label: opts.label || target.focus.label });
        steps.push({ step: 'spotlight', ...(target.focus.slot ? { slot: target.focus.slot } : {}), ok: shown.shown });
        if (!shown.shown) return finish(false, shown.reason, { focus: shown });
        arrivedHere = true;
        return finish(true, '', { focus: shown });
      }
      arrivedHere = true;
      return finish(true);
    } catch (error) {
      console.warn('[navigator] could not finish', error);
      return finish(false, 'navigation_failed');
    } finally {
      running = false;
      try { guides?.release({ quiet: arrivedHere || !interrupted }); } catch (_) {}
    }
  }

  // ── route(): several places in order (GP-558) ────────────────────────────

  /**
   * Plays `steps` = [{ target, label?, wait_ms? }] in order, queued like go(). opts.pace: 'walk' (the default) keeps at
   * least TIMING.walkGap between clicks; 'jump' goes straight there. A step's wait_ms holds there
   * before the next step. Stops at the first step that does not arrive, or when the person takes over (a press
   * outside the assistant, during a step or a wait). Resolves one go() result per step played.
   */
  function route(steps = [], opts = {}){
    const run = queue.then(() => playRoute(steps, opts));
    queue = run.catch(() => {});
    return run;
  }

  async function playRoute(steps, opts){
    const list = (Array.isArray(steps) ? steps : []).filter((step) => step && typeof step.target === 'object');
    const results = [];
    // Every click at least walkGap after the one before, one place or many (GP-627); 'jump' only when a caller asks.
    const walk = opts.pace !== 'jump';
    paceGap = walk ? TIMING.walkGap : 0; lastActAt = 0;
    routing = true; interrupted = false;
    try {
      for (const [index, step] of list.entries()) {
        const at = { step: index + 1, of: list.length };
        if (index && interrupted) { results.push(stoppedBetween(step.target, at)); break; }
        const result = await play(step.target, { label: step.label, route: at });
        results.push(result);
        if (!result.arrived || index === list.length - 1) break;
        const hold = Math.min(Math.max(0, Number(step.wait_ms) || 0), TIMING.maxWait);
        const until = performance.now() + hold;
        while (!interrupted && performance.now() < until) await sleep(Math.min(100, until - performance.now()));
      }
    } finally {
      routing = false; paceGap = 0;
    }
    return results;
  }

  /** The person took over between two steps: the route ends there, said like any stop. */
  function stoppedBetween(target, at){
    const result = { arrived: false, steps: [], reason: 'interrupted', where: where() };
    lastResult = { target: Object.fromEntries(Object.entries(normalize(target)).filter(([, value]) => value)), arrived: false, reason: 'interrupted', steps: 0, route: at, at: new Date().toISOString() };
    emit('done', result);
    return result;
  }

  // ── The assistant's channel ───────────────────────────────────────────────

  /**
   * Plays the `platform_navigate` renders of an assistant reply as one route: a render's `steps` (GP-558), or its
   * `target` (replies from before routes), in order, at the render's `pace`. Resolves one result per step played.
   */
  async function playRenders(renders = []){
    const list = (Array.isArray(renders) ? renders : []).filter((render) => render?.type === 'platform_navigate');
    const steps = list.flatMap((render) => Array.isArray(render.steps) && render.steps.length ? render.steps : (render.target ? [{ target: render.target, label: render.label }] : []));
    if (!steps.length) return [];
    // The assistant's routes always walk, so the person sees every click and learns the way (GP-627).
    return route(steps, { pace: 'walk' });
  }

  // Why a go() did not arrive, in the person's words (shown under the assistant's reply).
  const REASONS = {
    no_target: () => globalThis.PlatformLanguage?.text("navigation","reason_no_target","There was nowhere to go.") ?? "There was nowhere to go.",
    app_unavailable: () => globalThis.PlatformLanguage?.text("navigation","reason_app_unavailable","That app is not one you have here.") ?? "That app is not one you have here.",
    no_project_open: () => globalThis.PlatformLanguage?.text("navigation","reason_no_project_open","No project is open.") ?? "No project is open.",
    project_not_found: () => globalThis.PlatformLanguage?.text("navigation","reason_project_not_found","That project could not be found.") ?? "That project could not be found.",
    project_did_not_open: () => globalThis.PlatformLanguage?.text("navigation","reason_project_did_not_open","The project did not open.") ?? "The project did not open.",
    project_did_not_load: () => globalThis.PlatformLanguage?.text("navigation","reason_project_did_not_load","The project could not load.") ?? "The project could not load.",
    project_still_loading: () => globalThis.PlatformLanguage?.text("navigation","reason_project_still_loading","The project is still loading.") ?? "The project is still loading.",
    tab_unavailable: () => globalThis.PlatformLanguage?.text("navigation","reason_tab_unavailable","That tab is not in this project window.") ?? "That tab is not in this project window.",
    tab_did_not_open: () => globalThis.PlatformLanguage?.text("navigation","reason_tab_did_not_open","That tab did not open.") ?? "That tab did not open.",
    tray_unavailable: () => globalThis.PlatformLanguage?.text("navigation","reason_tray_unavailable","That tray is not in this project window.") ?? "That tray is not in this project window.",
    tray_did_not_open: () => globalThis.PlatformLanguage?.text("navigation","reason_tray_did_not_open","That tray did not open.") ?? "That tray did not open.",
    place_unavailable: () => globalThis.PlatformLanguage?.text("navigation","reason_place_unavailable","That app has no such place.") ?? "That app has no such place.",
    settings_unavailable: () => globalThis.PlatformLanguage?.text("navigation","reason_settings_unavailable","That part of Settings is not one you have.") ?? "That part of Settings is not one you have.",
    settings_did_not_open: () => globalThis.PlatformLanguage?.text("navigation","reason_settings_did_not_open","That part of Settings did not open.") ?? "That part of Settings did not open.",
    project_in_the_way: () => globalThis.PlatformLanguage?.text("navigation","reason_project_in_the_way","The open project could not be put away.") ?? "The open project could not be put away.",
    app_did_not_open: () => globalThis.PlatformLanguage?.text("navigation","reason_app_did_not_open","The app did not open.") ?? "The app did not open.",
    slot_not_on_screen: () => globalThis.PlatformLanguage?.text("navigation","reason_slot_not_on_screen","That place is not on screen.") ?? "That place is not on screen.",
    slot_item_not_on_screen: () => globalThis.PlatformLanguage?.text("navigation","reason_slot_item_not_on_screen","That button is not on screen.") ?? "That button is not on screen.",
    not_on_screen: () => globalThis.PlatformLanguage?.text("navigation","reason_not_on_screen","That is not on screen.") ?? "That is not on screen.",
    bad_selector: () => globalThis.PlatformLanguage?.text("navigation","reason_bad_selector","That is not on screen.") ?? "That is not on screen.",
    interrupted: () => globalThis.PlatformLanguage?.text("navigation","reason_interrupted","Stopped, because you took over.") ?? "Stopped, because you took over.",
    navigation_failed: () => globalThis.PlatformLanguage?.text("navigation","reason_navigation_failed","Something went wrong on the way.") ?? "Something went wrong on the way.",
  };
  const describe = (reason) => REASONS[reason]?.() || (globalThis.PlatformLanguage?.text("navigation","reason_unknown","I could not get there.") ?? "I could not get there.");

  root.PlatformNavigator = Object.freeze({ where, go, route, press, spotlight, clearSpotlight, context, playRenders, describe, timing: TIMING });
  emit('ready', {});
})(window);
