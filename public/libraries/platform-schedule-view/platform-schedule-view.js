/* libraries/platform-schedule-view/platform-schedule-view.js
 * Reusable scheduling calendar surfaces.
 *
 * renderDailyTeam(container, options) draws a Google-Calendar-like daily team grid.
 * It can be read-only, or placement-enabled by passing placementProject and onDraftChange.
 */
(function(){
  // Scheduled work reads in the company's time zone, not the device's (platform-scheduling/company-time.js).
  const Date = window.FirstMateCompanyTime?.Date || globalThis.Date;
  const root = window;
  const STYLE_ID = 'platform_schedule_view_css';
  const POINTER_DRAG_THRESHOLD = 8;
  const TIMED_HEADER_DURATION_MS = 60 * 60 * 1000;
  const TIMED_PLACED_RIGHT_GUTTER_PX = 20;
  const MONTH_ITEM_TOP_PX = 23;
  const MONTH_STEP_PX = 28;
  const MONTH_VISIBLE_ITEM_COUNT = 3;
  const MONTH_COLLAPSED_ITEMS_HEIGHT_PX = 105;
  const WEEK_ALL_DAY_ITEM_TOP_PX = 6;
  const WEEK_ALL_DAY_ITEM_STEP_PX = 28;
  const WEEK_ALL_DAY_ITEM_HEIGHT_PX = 24;
  const WEEK_ALL_DAY_VISIBLE_ITEM_COUNT = 3;
  const WEEK_ALL_DAY_COLLAPSED_HEIGHT_PX = 110;
  const travelCache = new Map();
  // A drag that ends where it started, within this travel, is still a click.
  const CLICK_WOBBLE_PX = 16;
  // Touch scroll momentum (FM-438): velocity is read from the last moves
  // (px per ms), and decays like a page fling until it is too slow to see.
  const TOUCH_GLIDE_SAMPLE_MS = 100;
  const TOUCH_GLIDE_MIN_VELOCITY = 0.12;
  const TOUCH_GLIDE_MAX_VELOCITY = 6;
  const TOUCH_GLIDE_STOP_VELOCITY = 0.02;
  const TOUCH_GLIDE_DECAY_MS = 325;
  // Swipe navigation (FM-472): a release past this share of the page, or a
  // flick at least this fast (px/ms), turns the page.
  const SWIPE_COMMIT_SHARE = 0.3;
  const SWIPE_FLICK_VELOCITY = 0.35;
  const SWIPE_FLICK_MIN_PX = 24;
  // A turned page's preview stays over the new render until that render has
  // painted, then fades out over this long (GP-41).
  const SWIPE_HANDOFF_FADE_MS = 120;
  const DRAG_AUTO_SCROLL_EDGE_PX = 44;
  const DRAG_AUTO_SCROLL_MAX_STEP_PX = 14;
  // Timed items lasting a day or more read as spans (all-day band / month
  // bars), not as full-height columns that squeeze real appointments.
  const TIMED_SPAN_BAND_MS = 24 * 60 * 60 * 1000;
  // Scroll memory keyed by host stateKey (or mount id) so a host re-render
  // that recreates the mount keeps the user's place.
  const scheduleViewports = new Map();
  // Phone calendar controls (FM-441, options.touchControls): hour rows start
  // further out than the desktop's and a two-finger pinch sets their height,
  // remembered on the device for every calendar.
  const TOUCH_SLOT_HEIGHT_DEFAULT_PX = 32;
  const TOUCH_SLOT_HEIGHT_MIN_PX = 18;
  const TOUCH_SLOT_HEIGHT_MAX_PX = 120;
  const TOUCH_SLOT_HEIGHT_KEY = 'fm:schedule:touch-slot-height';
  // A placed or selected event ends this far above the bottom event tray.
  const EVENT_TRAY_GAP_PX = 10;
  const EVENT_TRAY_SCROLL_MS = 280;
  const CHIP_INNER_CONTROL_SELECTOR = '[data-prs-assignee],[data-prs-view]';
  const containerKeyHandlers = new Map();
  let containerKeyDispatcherInstalled = false;

  function dispatchContainerKeydown(event){
    Array.from(containerKeyHandlers.entries()).forEach(([node, handler]) => {
      if (!node.isConnected) {
        containerKeyHandlers.delete(node);
        return;
      }
      try { handler(event); } catch (error) { console.warn('Schedule key handler failed.', error); }
    });
  }
  /* One document keydown listener serves every mounted renderer. Hosts often
   * recreate the mount on each render, so per-render document listeners
   * leaked; entries for detached mounts are pruned on every registration. */
  function setContainerKeyHandler(container, handler){
    containerKeyHandlers.forEach((_, node) => { if (!node.isConnected) containerKeyHandlers.delete(node); });
    if (typeof handler === 'function') containerKeyHandlers.set(container, handler);
    else containerKeyHandlers.delete(container);
    if (!containerKeyDispatcherInstalled && typeof document !== 'undefined') {
      document.addEventListener('keydown', dispatchContainerKeydown);
      containerKeyDispatcherInstalled = true;
    }
  }
  /* Container-level listeners are replaced, not stacked, when a host renders
   * into the same mount again. */
  /* Day open buttons: one pointer listener per container finds the day under the pointer (a timed view's columns
   * from their heads, a month's cells) and marks that head or cell, so its button fades in; a press on the
   * button never starts a drag or a new item. Layout is read once per frame and a class is written only when
   * the day changes. */
  function bindDayOpen(container, signal, open){
    let frame = 0, lastX = 0, lastY = 0, marked = null;
    const mark = (node) => {
      if (node === marked) return;
      marked?.classList.remove('prs-day-hover');
      marked = node || null;
      marked?.classList.add('prs-day-hover');
    };
    const find = () => {
      frame = 0;
      const surface = container.querySelector('.prs-surface');
      const box = surface?.getBoundingClientRect();
      if (!box || lastX < box.left || lastX >= box.right || lastY < box.top || lastY >= box.bottom) return mark(null);
      const heads = container.querySelectorAll('.prs-day-head[data-prs-head-date]');
      if (heads.length) {
        for (const head of heads) { const r = head.getBoundingClientRect(); if (lastX >= r.left && lastX < r.right) return mark(head); }
        return mark(null);
      }
      for (const cell of container.querySelectorAll('.prs-month-week > .prs-day[data-prs-date]')) {
        const r = cell.getBoundingClientRect();
        if (lastX >= r.left && lastX < r.right && lastY >= r.top && lastY < r.bottom) return mark(cell);
      }
      mark(null);
    };
    container.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'touch') return;
      lastX = event.clientX; lastY = event.clientY;
      if (!frame) frame = requestAnimationFrame(find);
    }, { passive:true, signal });
    container.addEventListener('pointerleave', () => { if (frame) cancelAnimationFrame(frame); frame = 0; mark(null); }, { signal });
    const button = (event) => event.target?.closest?.('[data-prs-day-open]');
    container.addEventListener('pointerdown', (event) => { if (button(event)) event.stopPropagation(); }, { capture:true, signal });
    container.addEventListener('mousedown', (event) => { if (button(event)) event.stopPropagation(); }, { capture:true, signal });
    container.addEventListener('click', (event) => {
      const node = button(event);
      if (!node) return;
      event.preventDefault();
      event.stopPropagation();
      open(node.dataset.prsDayOpen, node);
    }, { capture:true, signal });
  }
  function resetContainerListeners(container){
    try { container.__prsListenerAbort?.abort?.(); } catch {}
    // A Timeline drawn here before keeps its pointer handlers on the mount itself (GP-411: hosts keep mounts).
    if (container.__psvGanttPointerHandlers) {
      Object.entries(container.__psvGanttPointerHandlers).forEach(([type, handler]) => container.removeEventListener(type, handler));
      container.__psvGanttPointerHandlers = null;
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    container.__prsListenerAbort = controller;
    return controller ? controller.signal : undefined;
  }

  /* GP-411 (docs/architecture/incremental-refresh.md): a calendar drawn again in the same view (the same renderer,
   * mode and dates, with new data) is patched, not replaced. PlatformUI.patchChildren keeps every node whose markup is
   * unchanged and matches chips by event id (bars, slots and day cells by their date), so only a changed chip is new
   * and the surface keeps its scroll, focus and hover. The marks a renderer sets after drawing are cleared first, so a
   * node compares as its markup drew it; everything a renderer does after drawing (layout, selection, the now line)
   * then runs again as on a fresh draw. Each render binds its listeners with its own AbortSignal and the next render
   * aborts them, so a kept node is never bound twice and never answers with an earlier render's data
   * (bindOncePerRender). A view change, a first draw or a page without the helper sets innerHTML. */
  const SCHEDULE_DRAWN_MARKS = [
    'data-prs-viewport', 'data-prs-reveal-spacer', 'data-prs-drag-refused', 'data-prs-lane-hidden', 'data-prs-suppress-click',
    'data-prs-overlap-depth', 'data-prs-overlap-inset-left', 'data-prs-overlap-inset-right', 'data-prs-column-right-gutter',
    'data-prs-overlap-column', 'data-prs-overlap-columns', 'data-prs-month-tray-base-height', 'data-prs-local-draft',
    'data-prs-preview-original-rows', 'data-prs-preview-original-height', 'data-prs-preview-original-min-height-band',
    'data-prs-preview-original-margin', 'data-prs-preview-original-overflow'
  ];
  const SCHEDULE_DRAWN_MARK_SELECTOR = SCHEDULE_DRAWN_MARKS.map((name) => `[${name}]`).join(',');
  function scheduleNodeKey(node){
    const data = node.dataset;
    if (!data) return null;
    if (data.prsEventId) return `event:${data.prsEventId}`;
    if (node.classList.contains('psv-gantt-row')) {
      const lane = node.querySelector(':scope > [data-psv-gantt-lane]');
      return lane ? `gantt-row:${lane.dataset.psvGanttLane}` : null;
    }
    if (node.classList.contains('prs-month-bar') || node.classList.contains('prs-all-day-bar-top')) {
      const chip = node.querySelector(':scope > [data-prs-event-id]');
      return chip ? `bar:${data.prsDate || ''}:${chip.dataset.prsEventId}` : null;
    }
    if (data.prsDate && data.prsTime) return `slot:${data.prsDate}T${data.prsTime}`;
    return null;
  }
  /* An event placed, moved, undone, deleted or filtered glides, appears or fades in the calendar as it stands. Read
   * before the patch, played after everything the renderer lays out; one the person just dropped is already where it
   * belongs, so it stays put. Nothing moves with reduced motion. */
  const EVENT_MOTION = { duration:220, easing:'cubic-bezier(.4,0,.2,1)' };
  const EVENT_MOTION_MAX = 160;
  function visibleEventChips(container){
    const chips = [...container.querySelectorAll('.prs-work-chip[data-prs-event-id]:not(.live-preview,.preview,.drag-preview,.prs-month-day-peek-chip)')];
    if (chips.length > EVENT_MOTION_MAX) return null;
    const found = new Map();
    chips.forEach((node) => {
      if (node.closest('.lane-overflow,.live-preview')) return;
      const box = node.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const id = node.dataset.prsEventId;
      if (!found.has(id)) found.set(id, []);
      found.get(id).push({ node, box });
    });
    return found;
  }
  function moveEventChips(container){
    if (!container.isConnected || root.document?.hidden || typeof container.animate !== 'function' || root.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const before = visibleEventChips(container);
    if (!before) return;
    // Its picture is taken now: the patch may reuse or drop the node.
    const pictures = new Map([...before].map(([id, list]) => [id, list.map(({ node }) => node)]));
    queueMicrotask(() => {
      const after = container.isConnected ? visibleEventChips(container) : null;
      const surface = container.querySelector('.prs-surface');
      if (!after || !surface) return;
      const view = surface.getBoundingClientRect();
      const top = view.top + (parseFloat(container.style.getPropertyValue('--prs-timed-sticky-top')) || 0);
      const seen = (box) => box.bottom > view.top && box.top < view.bottom && box.right > view.left && box.left < view.right;
      const dropped = container.__prsDropped && performance.now() - container.__prsDropped.at < 1500 ? container.__prsDropped.id : '';
      const moves = [], ghosts = [];
      after.forEach((list, id) => list.forEach(({ node, box }, index) => {
        const old = before.get(id)?.[index]?.box;
        if (id === dropped) return;
        if (!old) { if (seen(box)) moves.push([node, [{ opacity:0, scale:.94 }, { opacity:1, scale:1 }]]); return; }
        const dx = old.left - box.left, dy = old.top - box.top;
        if ((Math.abs(dx) > 1 || Math.abs(dy) > 1) && (seen(old) || seen(box))) moves.push([node, [{ translate:`${dx}px ${dy}px` }, { translate:'0 0' }]]);
      }));
      before.forEach((list, id) => {
        if (after.has(id) || id === dropped) return;
        list.forEach(({ box }, index) => { if (seen(box) && (box.top >= top || pictures.get(id)[index].closest('.prs-all-day-bar-top'))) ghosts.push([pictures.get(id)[index], box]); });
      });
      moves.forEach(([node, frames]) => node.animate(frames, EVENT_MOTION));
      ghosts.forEach(([node, box]) => {
        const ghost = node.cloneNode(true);
        [ghost, ...ghost.querySelectorAll('*')].forEach((part) => [...part.attributes].forEach(({ name }) => { if (name === 'id' || name === 'tabindex' || name.startsWith('data-')) part.removeAttribute(name); }));
        ghost.className = `${ghost.className} prs-event-leaving`;
        ghost.setAttribute('aria-hidden', 'true');
        Object.assign(ghost.style, { position:'fixed', left:`${box.left}px`, top:`${box.top}px`, right:'auto', bottom:'auto', width:`${box.width}px`, height:`${box.height}px`, margin:'0', zIndex:'20', pointerEvents:'none' });
        container.append(ghost);
        const at = ghost.getBoundingClientRect(); // `fixed` counts from a moved ancestor (a project window)
        if (at.left !== box.left || at.top !== box.top) Object.assign(ghost.style, { left:`${2 * box.left - at.left}px`, top:`${2 * box.top - at.top}px` });
        const gone = () => ghost.remove();
        ghost.animate([{ opacity:1, scale:1 }, { opacity:0, scale:.94 }], { ...EVENT_MOTION, duration:160, fill:'forwards' }).finished.then(gone, gone);
      });
    });
  }
  function patchScheduleMount(container, html, signature){
    const drawn = container.__psvDrawn;
    const patch = root.PlatformUI?.patchChildren;
    const held = typeof patch === 'function' && !!drawn && drawn.signature === signature && drawn.node?.parentNode === container;
    if (held) {
      moveEventChips(container);
      container.querySelectorAll(SCHEDULE_DRAWN_MARK_SELECTOR).forEach((node) => SCHEDULE_DRAWN_MARKS.forEach((name) => node.removeAttribute(name)));
      patch(container, html, { key:scheduleNodeKey });
    } else container.innerHTML = html;
    container.__psvDrawn = { signature, node:container.firstElementChild };
    return held;
  }
  /* A node is bound once per render: true the first time `kind` is bound on it under `signal` (a render's listener
   * signal), so a binder run again in the same render is a no-op while a later render binds its kept nodes afresh. */
  function bindOncePerRender(node, kind, signal){
    if (!node) return false;
    const marks = node.__psvBound || (node.__psvBound = {});
    const owner = signal || true;
    if (marks[kind] === owner) return false;
    marks[kind] = owner;
    return true;
  }
  function capturePointer(element, pointerId){
    try { element?.setPointerCapture?.(pointerId); } catch {}
  }
  function releasePointer(element, pointerId){
    try { if (element?.hasPointerCapture?.(pointerId)) element.releasePointerCapture(pointerId); } catch {}
  }
  function timedRangeSpansDays(range = {}){
    const start = new Date(range.start);
    const end = new Date(range.end);
    return Number.isFinite(start.getTime()) && Number.isFinite(end.getTime()) && end.getTime() - start.getTime() >= TIMED_SPAN_BAND_MS;
  }
  /* Whole calendar days a timed range touches: [start day, day after end). */
  function dayBandRange(range = {}){
    const start = startOfDay(range.start);
    const endDay = startOfDay(range.end);
    const end = new Date(range.end).getTime() === endDay.getTime() ? endDay : addDays(endDay, 1);
    return { start, end: end > start ? end : addDays(start, 1) };
  }
  /* Scrolls a drag surface while the pointer rests near an edge. onScroll
   * re-runs the drag update so the preview follows the moving grid. */
  function createDragAutoScroller(scroller, { topInset = () => 0, leftInset = () => 0, onScroll = () => {} } = {}){
    let frame = 0;
    let pointer = null;
    // The pointer must rest in an edge zone briefly, so sweeping through one
    // (e.g. from the all-day band down into the grid) never scrolls.
    let zoneEnteredAt = 0;
    // Where the drag started. A drag that begins inside an edge zone (an
    // item at the very top of the view) only scrolls that way once the
    // pointer has moved further toward that edge, or left the zone and come
    // back: moving such an item sideways never scrolls.
    let origin = null;
    const START_ZONE_TRAVEL_PX = 14;
    const speed = (distance) => Math.max(2, Math.ceil(((DRAG_AUTO_SCROLL_EDGE_PX - Math.max(0, distance)) / DRAG_AUTO_SCROLL_EDGE_PX) * DRAG_AUTO_SCROLL_MAX_STEP_PX));
    const axisStep = (value, low, high, outerLow) => {
      if (value >= high - DRAG_AUTO_SCROLL_EDGE_PX) return speed(high - value);
      if (value < outerLow) return -DRAG_AUTO_SCROLL_MAX_STEP_PX;
      if (value >= low && value <= low + DRAG_AUTO_SCROLL_EDGE_PX) return -speed(value - low);
      return 0;
    };
    const armedStep = (step, axis, value, low, high) => {
      if (!step || !origin) return step;
      const key = `${axis}${step < 0 ? '-' : '+'}`;
      if (!origin.startedIn[key]) return step;
      // Still inside the zone it started in: only travel toward the edge
      // counts (half the way to the edge, at most START_ZONE_TRAVEL_PX).
      const travel = step < 0 ? origin[axis] - value : value - origin[axis];
      const room = step < 0 ? origin[axis] - low : high - origin[axis];
      if (travel < Math.max(3, Math.min(START_ZONE_TRAVEL_PX, room / 2))) return 0;
      // And only right at the edge: a small pull of something that ends near the bottom lands where it is let go.
      return room - travel <= 10 ? step : 0;
    };
    const zoneBounds = (rect) => ({
      top: rect.top + Math.max(0, Number(topInset()) || 0),
      left: rect.left + Math.max(0, Number(leftInset()) || 0),
    });
    const zoneSteps = (point, rect) => {
      const bounds = zoneBounds(rect);
      return {
        dy: axisStep(point.clientY, bounds.top, rect.bottom, rect.top),
        dx: axisStep(point.clientX, bounds.left, rect.right, rect.left),
      };
    };
    const tick = () => {
      frame = 0;
      if (!pointer || !scroller?.isConnected) return;
      const rect = scroller.getBoundingClientRect();
      const raw = zoneSteps(pointer, rect);
      if (origin) {
        // Leaving the zone a drag started in re-arms it normally. One that came from above the hours (the all-day
        // row) has to have been down in them first, however slowly it crosses the top of them.
        if (!raw.dy && !(origin.fromAbove && pointer.clientY <= zoneBounds(rect).top + DRAG_AUTO_SCROLL_EDGE_PX)) { delete origin.startedIn['y-']; delete origin.startedIn['y+']; }
        if (!raw.dx) { delete origin.startedIn['x-']; delete origin.startedIn['x+']; }
      }
      const bounds = zoneBounds(rect);
      const dy = armedStep(raw.dy, 'y', pointer.clientY, bounds.top, rect.bottom);
      const dx = armedStep(raw.dx, 'x', pointer.clientX, bounds.left, rect.right);
      const now = Date.now();
      if (!dx && !dy) zoneEnteredAt = 0;
      else if (!zoneEnteredAt) zoneEnteredAt = now;
      // It starts slowly and gathers speed, so an edge reached by a small pull moves the hours a little, not to the day's end.
      const waited = zoneEnteredAt ? now - zoneEnteredAt - 260 : -1, ready = waited >= 0, pace = Math.min(1, (waited / 2200) ** 2);
      const gently = (step) => Math.sign(step) * Math.max(1, Math.round(Math.abs(step) * pace));
      const beforeTop = scroller.scrollTop;
      const beforeLeft = scroller.scrollLeft;
      if (ready && dy) scroller.scrollTop = beforeTop + gently(dy);
      if (ready && dx) scroller.scrollLeft = beforeLeft + gently(dx);
      if (scroller.scrollTop !== beforeTop || scroller.scrollLeft !== beforeLeft) {
        try { onScroll(pointer); } catch (error) { console.warn('Schedule drag auto-scroll failed.', error); }
      }
      frame = requestAnimationFrame(tick);
    };
    return {
      update(event){
        pointer = { clientX:Number(event.clientX), clientY:Number(event.clientY), target:event.target, pointerId:event.pointerId, synthetic:true, preventDefault(){} };
        if (!origin && scroller?.isConnected) {
          const start = { clientX:Number(event.dragStartX ?? event.clientX), clientY:Number(event.dragStartY ?? event.clientY) };
          const rect = scroller.getBoundingClientRect(), steps = zoneSteps(start, rect);
          origin = { x:start.clientX, y:start.clientY, startedIn:{}, fromAbove:start.clientY < zoneBounds(rect).top };
          if (origin.fromAbove) origin.startedIn['y-'] = true;
          if (steps.dy) origin.startedIn[`y${steps.dy < 0 ? '-' : '+'}`] = true;
          if (steps.dx) origin.startedIn[`x${steps.dx < 0 ? '-' : '+'}`] = true;
        }
        if (!frame) frame = requestAnimationFrame(tick);
      },
      stop(){
        pointer = null;
        origin = null;
        zoneEnteredAt = 0;
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
      },
    };
  }
  // The short tick a phone gives when a drop or placement is taken (hosts
  // call PlatformScheduleView.haptic() for their own taps).
  function dropHaptic(){
    try { root.navigator?.vibrate?.(8); } catch (error) {}
  }
  /* Where a host's own drag would land: drafts (the item first, then what is
   * placed with it) are drawn as placement previews on a calendar rendered
   * by renderProjectRangeScheduler; an empty list clears them. */
  function previewPlacement(container, drafts = []){
    const host = container?.__prsPreviewPlacement ? container : container?.querySelector?.('.prs-wrap')?.parentElement;
    if (typeof host?.__prsPreviewPlacement === 'function') host.__prsPreviewPlacement(drafts);
  }
  /* Transient "why can't I move this" hint for hosts that do not toast. */
  function showRefusedDragHint(node, reason = 'locked', message = ''){
    if (!node?.getBoundingClientRect || typeof document === 'undefined') return;
    document.querySelectorAll('.prs-refused-hint').forEach((hint) => hint.remove());
    const rect = node.getBoundingClientRect();
    const hint = document.createElement('div');
    hint.className = 'prs-refused-hint';
    hint.setAttribute('role', 'status');
    const text = clean(message) || (reason === 'locked'
      ? (globalThis.PlatformLanguage?.text("platform-schedule-view","m_locked_drag_hint","Locked - unlock this item before moving it.") ?? "Locked - unlock this item before moving it.")
      : reason === 'lane'
        ? (globalThis.PlatformLanguage?.text("platform-schedule-view","m_lane_drop_hint","This item can't go in that row.") ?? "This item can't go in that row.")
        : reason === 'view-only'
          ? (globalThis.PlatformLanguage?.text("platform-schedule-view","m_viewonly_drag_hint","View only - you can't move items here.") ?? "View only - you can't move items here.")
          : (globalThis.PlatformLanguage?.text("platform-schedule-view","m_readonly_drag_hint","You can't move this item.") ?? "You can't move this item."));
    hint.innerHTML = `<i class="fas ${reason === 'locked' ? 'fa-lock' : reason === 'view-only' ? 'fa-eye' : 'fa-ban'}" aria-hidden="true"></i><span>${esc(text)}</span>`;
    hint.style.left = `${Math.max(8, Math.min(window.innerWidth - 260, rect.left))}px`;
    hint.style.top = `${Math.max(8, rect.top - 34)}px`;
    document.body.appendChild(hint);
    setTimeout(() => hint.remove(), 1800);
  }

  /* Calls onHold when a touch rests (moving less than the drag threshold)
   * for delayMs; lifting, cancelling or moving first abandons it. Used to
   * explain a view-only calendar's refusal on a touch-and-hold. */
  function armTouchHoldFeedback(event, onHold, delayMs = 480){
    if (event?.pointerType !== 'touch' || typeof onHold !== 'function') return () => {};
    const pointerId = event.pointerId;
    const startX = Number(event.clientX);
    const startY = Number(event.clientY);
    let timer = 0;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      timer = 0;
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerup', onEnd, true);
      document.removeEventListener('pointercancel', onEnd, true);
    };
    const onMove = (moveEvent) => {
      if (moveEvent.pointerId === pointerId && Math.hypot(Number(moveEvent.clientX) - startX, Number(moveEvent.clientY) - startY) > POINTER_DRAG_THRESHOLD) cleanup();
    };
    const onEnd = (endEvent) => { if (endEvent.pointerId === pointerId) cleanup(); };
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerup', onEnd, true);
    document.addEventListener('pointercancel', onEnd, true);
    timer = setTimeout(() => {
      cleanup();
      try { onHold(); } catch (error) { console.warn('Schedule touch-hold feedback failed.', error); }
    }, Math.max(250, Number(delayMs) || 480));
    return cleanup;
  }

  /* Swallow the one click the browser synthesizes after a touch gesture
   * that already did its job (it would open whatever ended up under the
   * finger). */
  function suppressFollowUpClick(ms = 700){
    const until = Date.now() + ms;
    const stop = () => document.removeEventListener('click', onClick, true);
    const onClick = (event) => {
      stop();
      if (Date.now() > until) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
    };
    document.addEventListener('click', onClick, true);
    setTimeout(stop, ms);
  }

  function monthWeekRowCount(value = new Date()){
    const anchor = new Date(value);
    if (!Number.isFinite(anchor.getTime())) return 5;
    const year = anchor.getFullYear();
    const month = anchor.getMonth();
    const firstWeekday = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    return Math.ceil((firstWeekday + daysInMonth) / 7);
  }

  /* Classic calendar column packing. Cluster events that transitively
   * overlap in time, then greedily assign each event (chronological order)
   * to the LEFTMOST lane whose previous occupant has already ended. Lane
   * widths divide the day column by the cluster's lane count — the peak
   * concurrency for that stretch of the day — so an event only moves right
   * when it genuinely cannot fit further left, and a later event happily
   * reuses lane 0 once it frees up. */
  function layoutTimedOverlapEntries(entries = []){
    const normalized = entries.map((entry, sourceIndex) => {
      const start = Number(new Date(entry?.start));
      const end = Number(new Date(entry?.end));
      return { ...entry, start, end, sourceIndex };
    }).filter((entry) => Number.isFinite(entry.start) && Number.isFinite(entry.end) && entry.end > entry.start)
      .sort((a, b) => a.start - b.start || a.end - b.end || a.sourceIndex - b.sourceIndex);
    const clusters = [];
    let current = null;
    let currentEnd = -Infinity;
    normalized.forEach((entry) => {
      // Sorted by start, so a cluster closes when the next event starts at or
      // after everything seen so far has ended.
      if (!current || entry.start >= currentEnd) {
        current = [];
        clusters.push(current);
        currentEnd = entry.end;
      } else {
        currentEnd = Math.max(currentEnd, entry.end);
      }
      current.push(entry);
    });
    const layouts = [];
    clusters.forEach((members) => {
      const laneEnds = [];
      members.forEach((entry) => {
        let lane = laneEnds.findIndex((laneEnd) => laneEnd <= entry.start);
        if (lane < 0) lane = laneEnds.length;
        laneEnds[lane] = entry.end;
        entry.columnIndex = lane;
      });
      members.forEach((entry) => {
        layouts.push({
          ...entry,
          stackDepth:laneEnds.length - 1,
          insetLeft:0,
          insetRight:0,
          stackOrder:entry.columnIndex,
          columnIndex:entry.columnIndex,
          columnCount:laneEnds.length,
        });
      });
    });
    return layouts.sort((a, b) => a.sourceIndex - b.sourceIndex);
  }

  function timedOverlapColumnGeometry(layout = {}, rightGutter = 0){
    const columnCount = Math.max(1, Number(layout.columnCount || 1));
    const columnIndex = Math.max(0, Math.min(columnCount - 1, Number(layout.columnIndex || 0)));
    const insetLeft = Math.max(0, Number(layout.insetLeft || 0));
    const insetRight = Math.max(0, Number(layout.insetRight || 0));
    const gutter = Math.max(0, Number(rightGutter || 0));
    const reservedWidth = insetLeft + insetRight + gutter;
    const leftFraction = columnIndex / columnCount;
    const rightFraction = 1 - ((columnIndex + 1) / columnCount);
    return {
      leftFraction,
      rightFraction,
      leftPixels:insetLeft - leftFraction * reservedWidth,
      rightPixels:insetRight + gutter - rightFraction * reservedWidth,
    };
  }

  function packPreviewLaneSegments(previewSegments = [], existingSegments = []){
    const overlaps = (left, right) => left.startCol < right.endCol && right.startCol < left.endCol;
    const assignments = { previews:[], existing:[] };
    const rowKeys = new Set([...previewSegments, ...existingSegments].map((entry) => String(entry.rowKey || '')));
    rowKeys.forEach((rowKey) => {
      const previewByLane = [];
      previewSegments.filter((entry) => String(entry.rowKey || '') === rowKey).forEach((entry) => {
        let lane = 0;
        while ((previewByLane[lane] || []).some((placed) => overlaps(entry, placed))) lane += 1;
        previewByLane[lane] = [...(previewByLane[lane] || []), entry];
        assignments.previews.push({ ...entry, lane });
      });
      const occupiedByLane = previewByLane.map((entries) => [...(entries || [])]);
      existingSegments.filter((entry) => String(entry.rowKey || '') === rowKey)
        .sort((left, right) => Number(left.originalLane || 0) - Number(right.originalLane || 0) || left.startCol - right.startCol)
        .forEach((entry) => {
          let lane = Math.max(0, Number(entry.originalLane || 0));
          while ((occupiedByLane[lane] || []).some((placed) => overlaps(entry, placed))) lane += 1;
          occupiedByLane[lane] = [...(occupiedByLane[lane] || []), entry];
          assignments.existing.push({ ...entry, lane });
        });
    });
    return assignments;
  }

  function prioritizePrimaryPlacementDraft(primary = {}, derivedDrafts = []){
    const drafts = (Array.isArray(derivedDrafts) && derivedDrafts.length ? derivedDrafts : [primary]).filter((draft) => draft?.start && draft?.end);
    const primaryId = String(primary.id || primary.event_id || '');
    const primaryIndex = drafts.findIndex((draft) => String(draft.id || draft.event_id || '') === primaryId);
    if (primaryIndex < 0 && primary?.start && primary?.end) drafts.unshift(primary);
    else if (primaryIndex > 0) drafts.unshift(...drafts.splice(primaryIndex, 1));
    return drafts;
  }

  function esc(value){
    return String(value ?? '').replace(/[&<>"']/g, (match) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[match]));
  }
  function clean(value){ return String(value ?? '').trim(); }
  function objectValue(value){ return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  function eventTypeId(event = {}){ return clean(event.event_type_default_id || event.type_id || event.event_type_id || event.type).toLowerCase(); }
  function eventKind(event = {}){
    const presentation = objectValue(event.schedule_presentation || event.presentation);
    return clean(event.kind || event.event_kind || event.category || event.schedule_category || presentation.kind || presentation.category).toLowerCase();
  }
  function isMaterialDeliveryEvent(event = {}){
    const typeId = eventTypeId(event).replace(/[\s-]+/g, '_');
    const kind = eventKind(event).replace(/[\s-]+/g, '_');
    const scheduleItemKind = clean(event.schedule_item_kind || event.scheduleItemKind).toLowerCase().replace(/[\s-]+/g, '_');
    const resourceType = clean(event.resource_type).toLowerCase().replace(/[\s-]+/g, '_');
    if (['labor', 'equipment'].includes(resourceType)
      || ['labor', 'equipment'].includes(scheduleItemKind)) return false;
    const source = objectValue(event.source_ref || event.source);
    const sourceType = clean(source.type || event.source_type).toLowerCase().replace(/[\s-]+/g, '_');
    return kind === 'material_delivery'
      || kind === 'materials_delivery'
      || scheduleItemKind === 'material_delivery'
      || scheduleItemKind === 'materials_delivery'
      || typeId === 'material_delivery'
      || typeId.startsWith('material_delivery_')
      || typeId.startsWith('materials_delivery_')
      || resourceType === 'material'
      || ['material_list', 'materials_list'].includes(sourceType);
  }
  /* Confirmation state for chip styling, or null when the feature is off for
   * this appointment or hidden from this viewer. Delegates to PlatformScheduling
   * so the visibility rule lives in exactly one place. */
  function confirmationStateFor(event = {}){
    const scheduling = root.PlatformScheduling;
    if (!scheduling || typeof scheduling.visibleConfirmationState !== 'function') return null;
    try {
      return scheduling.visibleConfirmationState(event);
    } catch {
      return null;
    }
  }

  function eventIsLocked(event = {}){
    const lock = event.schedule_lock ?? event.scheduling_lock ?? event.scheduleLock;
    if (typeof lock === 'boolean') return lock;
    if (lock && typeof lock === 'object' && !Array.isArray(lock)) {
      if (typeof lock.locked === 'boolean') return lock.locked;
      if (typeof lock.is_locked === 'boolean') return lock.is_locked;
      if (typeof lock.isLocked === 'boolean') return lock.isLocked;
      const state = clean(lock.status || lock.state).toLowerCase();
      if (['unlocked', 'open', 'movable'].includes(state)) return false;
      if (['locked', 'sealed', 'immutable'].includes(state)) return true;
      if (clean(lock.unlocked_at)) return false;
      if (clean(lock.locked_at)) return true;
    }
    return event.schedule_locked === true
      || event.scheduleLocked === true
      || event.is_schedule_locked === true
      || event.scheduling_locked === true
      || event.locked === true
      || ['locked', 'sealed', 'immutable'].includes(clean(event.schedule_lock_status || event.lock_state).toLowerCase());
  }
  function materialDeliveryIsOrdered(event = {}){
    if (event.ordered === true || event.is_ordered === true) return true;
    if (event.ordered === false || event.is_ordered === false) return false;
    const order = objectValue(event.material_order || event.order);
    const status = clean(event.material_order_status || event.order_status || order.status).toLowerCase();
    if (['draft', 'planned', 'planning', 'pending', 'not_ordered', 'unordered', 'cancelled', 'canceled', 'void'].includes(status)) return false;
    if (['ordered', 'submitted', 'confirmed', 'processing', 'scheduled', 'delivering', 'partially_delivered', 'delivered'].includes(status)) return true;
    return !!clean(event.material_order_id || event.order_id || order.id || event.ordered_at || order.ordered_at);
  }
  function safeCssColor(value){
    const color = clean(value);
    if (!color) return '';
    if (/^#[0-9a-f]{3,4}$/i.test(color) || /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(color)) return color;
    if (/^(?:rgb|hsl)a?\(\s*[-+0-9.%\s,/]+\)$/i.test(color)) return color;
    if (/^var\(--[a-z0-9_-]+(?:\s*,\s*#[0-9a-f]{3,8})?\)$/i.test(color)) return color;
    return '';
  }
  function safeIconClass(value, fallback = 'fa-truck'){
    const match = clean(value).match(/(?:^|\s)(fa-[a-z0-9-]+)(?:\s|$)/i);
    return match?.[1] || fallback;
  }
  function materialDeliveryPresentation(event = {}){
    const presentation = {
      ...objectValue(event.presentation),
      ...objectValue(event.material_presentation),
      ...objectValue(event.schedule_presentation),
    };
    const list = objectValue(event.material_list);
    const listColor = safeCssColor(
      event.material_list_color
      || event.list_color
      || event.group_color
      || event.accent_color
      || presentation.accent_color
      || presentation.list_color
      || list.color
    );
    const categoryColor = safeCssColor(
      event.material_delivery_color
      || event.delivery_color
      || event.category_color
      || event.event_category_color
      || presentation.main_color
      || presentation.category_color
      || presentation.color
      || event.color
    );
    const identityColor = listColor || categoryColor || '#64748b';
    return {
      // The material list is the event's visual identity. Category is conveyed
      // by the truck icon, not by introducing a competing calendar color.
      mainColor: identityColor,
      accentColor: identityColor,
      categoryColor,
      icon: safeIconClass(event.material_delivery_icon || presentation.icon || event.icon, 'fa-truck'),
      label: clean(event.material_list_title || event.material_list_name || event.group_label || presentation.label || list.title || list.name),
    };
  }
  function materialDeliveryTitle(event = {}){
    const presentation = materialDeliveryPresentation(event);
    const configuredTitle = clean(event.material_list_title || event.material_list_name || presentation.label || event.title || event.project_title);
    return configuredTitle.replace(/\s+delivery$/i, '').trim() || 'Materials';
  }
  function eventPassesEditPredicate(options = {}, event = {}){
    if (event.__draft === true || event.id === '__draft') return true;
    const predicate = typeof options.canEditEvent === 'function'
      ? options.canEditEvent
      : (typeof options.eventIsEditable === 'function' ? options.eventIsEditable : null);
    if (options.canEditEvent === false || options.eventIsEditable === false) return false;
    if (!predicate) return true;
    try {
      return predicate(event, { locked: eventIsLocked(event), materialDelivery: isMaterialDeliveryEvent(event) }) !== false;
    } catch (error) {
      console.warn('Schedule event edit predicate failed.', error);
      return false;
    }
  }
  function bindEventLockControl(chip, options = {}, resolveEvent = null, signal = undefined){
    const control = chip?.querySelector?.('[data-prs-lock-toggle]');
    if (!control || !bindOncePerRender(control, 'lock', signal)) return;
    const currentEvent = () => (typeof resolveEvent === 'function' ? resolveEvent() : null);
    // A view-only surface shows the lock state but offers no lock/unlock.
    const viewOnly = options.readOnly === true || options.allowEdit === false;
    const callback = !viewOnly && typeof options.onEventLockToggle === 'function' ? options.onEventLockToggle : null;
    const initial = currentEvent();
    if (!callback) {
      if (!eventIsLocked(initial || {})) {
        control.remove();
        chip.classList.remove('has-lock-control');
      } else {
        control.disabled = true;
        control.classList.add('passive');
        control.setAttribute('aria-disabled', 'true');
        control.setAttribute('tabindex', '-1');
        control.setAttribute('aria-label', 'Locked');
        control.removeAttribute('title');
        control.removeAttribute('data-fm-tooltip');
        control.removeAttribute('data-fm-native-title');
      }
      return;
    }
    control.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    }, { signal });
    control.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const item = currentEvent();
      if (!item) return;
      const locked = eventIsLocked(item);
      try {
        const result = callback(item, !locked, { element: control, locked, source: 'schedule_tile' });
        if (result && typeof result.catch === 'function') result.catch((error) => console.warn('Schedule lock toggle failed.', error));
      } catch (error) {
        console.warn('Schedule lock toggle failed.', error);
      }
    }, { signal });
  }
  function addressKey(value){
    return clean(value).toLowerCase().replace(/\s+/g, ' ').replace(/[^\w\s#-]/g, '').trim();
  }
  function travelKey(origin, destination){
    return `${addressKey(origin)}=>${addressKey(destination)}`;
  }
  function routableAddress(item = {}){
    const value = clean(item.project_address || item.address);
    if (!value || /^(?:no|missing|unknown)\b.*\baddress\b/i.test(value)) return '';
    return value;
  }
  function travelSegmentLayout(travelMinutes = 0, gapMinutes = 0, slotMinutes = 30, spanSlots = 1){
    const travel = Math.max(0, Number(travelMinutes) || 0);
    const gap = Math.max(0, Number(gapMinutes) || 0);
    const slot = Math.max(1, Number(slotMinutes) || 30);
    const capacity = Math.max(1, Number(spanSlots) || 1) * slot;
    const actualMinutes = travel > 0 ? Math.min(travel, gap) : Math.min(slot, gap);
    // Never draw shorter than 15 minutes of width: a 5-minute hop still needs
    // room for the clock icon and the number to stay legible.
    const displayedMinutes = Math.min(capacity, Math.max(actualMinutes, 15));
    return {
      bridge:travel > 0 && travel >= gap,
      insufficient:travel > gap,
      widthPercent:Math.min(100, Math.max(1, (displayedMinutes / capacity) * 100))
    };
  }
  function seedTravelCache(cache = {}){
    Object.entries(cache || {}).forEach(([key, value]) => {
      const minutes = Number(typeof value === 'object' && value ? value.minutes : value);
      if (!key || !Number.isFinite(minutes) || minutes <= 0) return;
      travelCache.set(key, Math.max(1, Math.ceil(minutes)));
    });
  }
  function localDate(date){
    const d = new Date(date);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }
  function minutes(time){
    const [h, m] = String(time || '09:00').split(':').map((part) => Number(part) || 0);
    return h * 60 + m;
  }
  function timeString(total){
    const value = Math.max(0, Math.min(23 * 60 + 59, Number(total) || 0));
    return `${String(Math.floor(value / 60)).padStart(2,'0')}:${String(value % 60).padStart(2,'0')}`;
  }
  function displayTime(time){
    const hasMinutes = Number(String(time || '').split(':')[1] || 0) !== 0;
    return new Date(`2026-01-01T${time}:00`).toLocaleTimeString([], hasMinutes ? { hour:'numeric', minute:'2-digit' } : { hour:'numeric' });
  }
  function sameSlot(a, b){
    return Math.abs(new Date(a).getTime() - new Date(b).getTime()) < 1000;
  }
  function projectContact(project = {}){
    const contacts = Array.isArray(project.contacts) ? project.contacts : [];
    return contacts.find((contact) => contact?.primary) || contacts[0] || {};
  }
  function looksLikeEventTypeTitle(value, event = {}){
    const text = clean(value).toLowerCase().replace(/[_-]+/g, ' ');
    if (!text) return false;
    const typeText = clean(event.title || event.mapped_type?.label || event.event_type_id || event.type_id).toLowerCase().replace(/[_-]+/g, ' ');
    return text === 'sales appointment' || (!!typeText && text === typeText);
  }
  function appointmentTitle(project = {}, event = {}){
    const contact = projectContact(project);
    const candidates = [
      project.title,
      project.name,
      contact.name,
      project.customer_name,
      project.customer?.name,
      project.primary_contact_name,
      event.customer_name,
      event.project_title,
      project.address,
      event.project_address,
    ];
    return clean(candidates.find((value) => clean(value) && !looksLikeEventTypeTitle(value, event))) || 'Appointment';
  }
  function eventStart(Scheduling, event){
    return Scheduling?.eventStart?.(event) || new Date(event.start_at || event.start || Date.now());
  }
  function eventEnd(Scheduling, event){
    return Scheduling?.eventEnd?.(event) || new Date(event.end_at || event.end || eventStart(Scheduling, event).getTime() + (Number(event.duration_minutes) || 60) * 60000);
  }
  function dailyEventSlotPlacement(startValue, windowStartMinute = 8 * 60, slotMinutes = 30){
    const start = new Date(startValue);
    const slot = Math.max(1, Number(slotMinutes) || 30);
    if (!Number.isFinite(start.getTime())) return { time:'', offset:0 };
    const eventMinute = (start.getHours() * 60) + start.getMinutes() + (start.getSeconds() / 60);
    const slotIndex = Math.floor((eventMinute - windowStartMinute) / slot);
    const anchorMinute = windowStartMinute + (slotIndex * slot);
    return {
      time:timeString(anchorMinute),
      offset:Math.max(0, Math.min(0.999, (eventMinute - anchorMinute) / slot))
    };
  }
  function eventsForDate(Scheduling, projects, dateValue, userId = null, sourceEvents = null){
    const events = Array.isArray(sourceEvents) ? sourceEvents : (Scheduling?.eventsFromProjects?.(projects) || []);
    return events.filter((event) => {
      const scheduled = Scheduling?.eventIsScheduled
        ? Scheduling.eventIsScheduled(event)
        : !['unscheduled', 'cancelled', 'canceled'].includes(clean(event.status).toLowerCase()) && !!clean(event.start_at || event.start);
      if (!scheduled) return false;
      if (localDate(eventStart(Scheduling, event)) !== dateValue) return false;
      if (!userId) return true;
      const ids = new Set([...(event.assigned_user_ids || []), ...(event.assigned_users || []).map((user) => user.id)].filter(Boolean));
      return ids.has(userId);
    });
  }
  function eventUserIds(event){
    return [...(event.assigned_user_ids || []), ...(event.assigned_users || []).map((user) => user.id)].filter(Boolean).map(String);
  }
  function unassignedPlacementRow(Scheduling, projects, dateValue){
    const unassignedEvents = eventsForDate(Scheduling, projects, dateValue).filter((event) => !eventUserIds(event).length);
    return {
      id: '',
      name: 'Unassigned',
      unassigned: true,
      laneIndex: 0,
      laneEvents: unassignedEvents,
      placementLane: true,
    };
  }
  function cssEscape(value){
    if (root.CSS?.escape) return root.CSS.escape(String(value));
    return String(value).replace(/["\\]/g, '\\$&');
  }

  /* The phone rules apply on a phone-wide window and, for a host that knows
   * its own width (Scheduling beside the docked assistant, GP-354), inside an
   * element with data-prs-phone. :where() adds no specificity, so both copies
   * cascade alike. The rules are flat (no nested blocks). */
  function phoneCss(rules){
    const split = (list) => {
      const selectors = []; let depth = 0, from = 0;
      for (let index = 0; index < list.length; index++) {
        const char = list[index];
        if (char === '(') depth++;
        else if (char === ')') depth--;
        else if (char === ',' && !depth) { selectors.push(list.slice(from, index)); from = index + 1; }
      }
      selectors.push(list.slice(from));
      return selectors.map((selector) => selector.trim()).filter(Boolean);
    };
    const scoped = String(rules).replace(/\/\*[\s\S]*?\*\//g, '').replace(/([^{}]+)\{([^{}]*)\}/g, (match, selectors, body) => `${split(selectors).map((selector) => `:where([data-prs-phone]) ${selector}`).join(',')}{${body}}`);
    return `@media(max-width:720px){${rules}}\n${scoped}`;
  }

  function injectCss(){
    const cssText = `
      .psv-wrap { height: 100%; display: flex; flex-direction: column; gap: 14px; min-height: 420px; }
      .psv-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      .psv-nav { display: flex; align-items: center; gap: 8px; }
      .psv-nav button { width: 36px; height: 36px; border-radius: 12px; border: 1px solid var(--fm-border,#e4e7ec); background: var(--fm-surface,#fff); color: var(--fm-text-2,#344054); cursor: pointer; font-weight: 600; }
      .psv-range { font-size: 13px; font-weight: 600; color: var(--fm-text,#101828); }
      .psv-toolbar-right { display: flex; align-items: center; gap: 10px; }
      .psv-pill { display: inline-flex; align-items: center; gap: 7px; border: 1px solid rgba(var(--primary-rgb,217,48,37),.2); background: rgba(var(--primary-rgb,217,48,37),.08); color: var(--primary-readable,var(--primary,#d93025)); border-radius: 999px; padding: 8px 11px; font-size: 11px; font-weight: 600; }
      .psv-travel-toggle, .psv-lock-toggle, .psv-smart-toggle { display: inline-flex; align-items: center; gap: 7px; border: 1px solid var(--fm-border,#e4e7ec); background: var(--fm-surface,#fff); border-radius: 999px; height: 34px; padding: 0 10px; font-size: 11px; font-weight: 600; color: var(--fm-text-2,#344054); cursor: pointer; }
      .psv-travel-toggle .dot, .psv-lock-toggle .dot, .psv-smart-toggle .dot { width: 22px; height: 12px; border-radius: 999px; background: var(--fm-border-strong,#d0d5dd); position: relative; transition: .16s ease; }
      .psv-travel-toggle .dot:after, .psv-lock-toggle .dot:after, .psv-smart-toggle .dot:after { content: ""; position: absolute; width: 8px; height: 8px; border-radius: 999px; left: 2px; top: 2px; background: var(--fm-surface,#fff); transition: .16s ease; }
      .psv-travel-toggle.active, .psv-lock-toggle.active, .psv-smart-toggle.active { border-color: rgba(var(--primary-rgb,217,48,37),.22); color: var(--primary-readable,var(--primary,#d93025)); background: rgba(var(--primary-rgb,217,48,37),.06); }
      .psv-travel-toggle.active .dot, .psv-lock-toggle.active .dot, .psv-smart-toggle.active .dot { background: var(--primary,#d93025); }
      .psv-travel-toggle.active .dot:after, .psv-lock-toggle.active .dot:after, .psv-smart-toggle.active .dot:after { left: 12px; }
      .psv-surface { flex: 1; min-height: 0; display: flex; border: 1px solid var(--fm-border,#e4e7ec); border-radius: 18px; background: var(--fm-surface-3,#f2f4f7); box-shadow: var(--fm-shadow-lg,0 18px 44px rgba(15,23,42,.16)); overflow: hidden; }
      .psv-scroll { flex: 1; min-width: 0; min-height: 0; overflow: auto; background: var(--fm-surface-3,#f2f4f7); }
      .psv-scroll.smart-scroll-active { scroll-behavior: auto; }
      .psv-grid { --psv-slot-width: 58px; display: grid; grid-template-columns: repeat(var(--slot-count,16),var(--psv-slot-width)); gap: 1px; width: max-content; min-width: 100%; min-height: 100%; isolation: isolate; align-content: start; position: relative; overflow: visible; background: var(--fm-surface-3,#f2f4f7); }
      .psv-grid.psv-resource-grid { grid-template-columns: 150px repeat(var(--slot-count,16),var(--psv-slot-width)); grid-template-rows: 38px var(--psv-row-template,repeat(var(--psv-resources,1),56px)); }
      .psv-grid.psv-resource-grid:before { content: ""; position: sticky; left: 0; grid-column: 1; grid-row: 1/-1; background: var(--fm-surface-2,#f8fafc); border-right: 1px solid var(--fm-border,#e4e7ec); z-index: 1; min-height: 100%; }
      .psv-person { min-height: var(--psv-row-height,56px); border: 0; background: var(--fm-surface-2,#f8fafc); padding: 8px 9px; font-size: 11px; font-weight: 600; color: var(--fm-text,#101828); box-shadow: none; overflow: hidden; }
      .psv-person-head { min-height: 38px; padding: 0 9px; }
      .psv-person small { display: block; margin-top: 3px; color: var(--fm-text-3,#667085); font-size: 11px; font-weight: 600; }
      .psv-grid.psv-resource-grid .psv-person { position: sticky; left: 0; z-index: 6; grid-column: 1; border-right: 1px solid var(--fm-border,#e4e7ec); box-sizing: border-box; display: flex; flex-direction: column; justify-content: center; }
      .psv-grid.psv-resource-grid .psv-person-head { top: 0; left: 0; z-index: 8; border-bottom: 1px solid var(--fm-border,#e4e7ec); }
      .psv-person.unassigned, .psv-slot.unassigned { box-shadow: 0 6px 0 var(--fm-border,#e4e7ec); }
      .psv-hour { min-height: 38px; border: 0; background: var(--fm-surface-2,#f8fafc); padding: 7px 5px; font-size: 11px; font-weight: 600; color: var(--fm-text-2,#344054); text-align: center; line-height: 1.05; }
      .psv-hour span, .psv-hour small { display: block; }
      .psv-hour small { margin-top: 2px; font-size: 11px; }
      .psv-grid.psv-resource-grid .psv-hour { position: sticky; top: 0; z-index: 7; border-right: 1px solid var(--fm-border,#e4e7ec); border-bottom: 1px solid var(--fm-border,#e4e7ec); box-sizing: border-box; }
      .psv-hour.overflow { background: var(--fm-surface-3,#f2f4f7); color: var(--fm-text-4,#98a2b3); }
      .psv-slot { --appt-height: 46px; --appt-gap: 6px; position: relative; min-height: var(--psv-row-height,56px); border: 0; background: var(--fm-surface,#fff); cursor: pointer; overflow: visible; }
      .psv-grid.psv-resource-grid .psv-slot { border-right: 1px solid var(--fm-border,#e4e7ec); border-bottom: 1px solid var(--fm-border,#e4e7ec); box-sizing: border-box; }
      .psv-slot:hover { background: rgba(var(--primary-rgb,217,48,37),.055); }
      .psv-slot.unavailable { cursor: not-allowed; }
      .psv-slot.locked-out { background: var(--fm-surface-3,#f2f4f7); cursor: not-allowed; }
      .psv-slot.locked-out:hover { background: var(--fm-surface-3,#f2f4f7); }
      .psv-slot.locked-out:before { content: ""; position: absolute; inset: 0; background: repeating-linear-gradient(135deg,var(--fm-hover,#f2f4f7) 0,var(--fm-hover,#f2f4f7) 6px,var(--fm-pressed,#e4e7ec) 6px,var(--fm-pressed,#e4e7ec) 12px); pointer-events: none; }
      .psv-slot.unassigned.unavailable, .psv-slot.unassigned.not-placeable { background: var(--fm-surface,#fff)!important; cursor: not-allowed; }
      .psv-slot.unassigned.unavailable:hover, .psv-slot.unassigned.not-placeable:hover { background: var(--fm-surface,#fff)!important; }
      .psv-slot.unassigned.overflow, .psv-slot.unassigned.overflow.unavailable, .psv-slot.unassigned.overflow.not-placeable { background: var(--fm-surface-3,#f2f4f7)!important; }
      .psv-slot.unassigned.overflow:hover, .psv-slot.unassigned.overflow.unavailable:hover, .psv-slot.unassigned.overflow.not-placeable:hover { background: var(--fm-surface-3,#f2f4f7)!important; }
      .psv-slot.unassigned.true-blocked { background: var(--fm-surface-3,#f2f4f7)!important; }
      .psv-slot.unassigned.true-blocked:hover { background: var(--fm-surface-3,#f2f4f7)!important; }
      .psv-slot.unassigned.true-blocked:before { content: ""; position: absolute; inset: 0; background: repeating-linear-gradient(135deg,var(--fm-hover,#f2f4f7) 0,var(--fm-hover,#f2f4f7) 7px,var(--fm-pressed,#e4e7ec) 7px,var(--fm-pressed,#e4e7ec) 14px); pointer-events: none; }
      .psv-slot.overflow { background: var(--fm-surface-3,#f2f4f7); cursor: not-allowed; }
      .psv-slot.overflow:hover { background: var(--fm-surface-3,#f2f4f7); }
      .psv-wrap.placement-active .psv-slot:hover { background: var(--fm-surface,#fff); }
      .psv-wrap.placement-active .psv-slot.true-blocked:hover { background: var(--fm-surface-3,#f2f4f7)!important; }
      .psv-wrap.placement-active .psv-slot.overflow:hover { background: var(--fm-surface-3,#f2f4f7); }
      .psv-wrap.placement-active .psv-slot:not(.unavailable):hover:after { content: ""; position: absolute; left: 5px; top: calc(5px + (var(--slot-stack-count,0) * (var(--appt-height) + var(--appt-gap)))); height: var(--appt-height); width: calc((var(--span,1) * 100%) - 10px); border-radius: 11px; background: rgba(var(--primary-rgb,217,48,37),.13); border: 1px dashed rgba(var(--primary-rgb,217,48,37),.42); z-index: 2; pointer-events: none; box-sizing: border-box; }
      .psv-wrap.placement-active .psv-slot.has-draft:hover:after { content: none; }
      .psv-appt { position: absolute; left: calc(5px + (var(--slot-offset,0) * 100%)); top: calc(5px + (var(--stack-index,0) * (var(--appt-height) + var(--appt-gap)))); width: calc((var(--span,1) * 100%) - 10px); height: var(--appt-height); border-radius: 12px; background: rgba(var(--primary-rgb,217,48,37),.30); border: 1px solid rgba(var(--primary-rgb,217,48,37),.42); color: var(--fm-text,#101828); padding: 7px 8px; font-size: 11px; font-weight: 600; line-height: 1.25; overflow: hidden; z-index: 20; box-sizing: border-box; box-shadow: var(--fm-shadow,0 8px 24px rgba(15,23,42,.1)); }
      .psv-appt:not(.draft) { cursor: pointer; }
      .psv-appt.open { overflow: visible; z-index: 50; }
      .psv-appt.draft, .psv-appt.moving { border-style: dashed; background: rgba(var(--primary-rgb,217,48,37),.10); border-color: rgba(var(--primary-rgb,217,48,37),.54); box-shadow: none; opacity: .78; }
      .psv-appt.draft { pointer-events: none; }
      .psv-appt.foreign { background: var(--fm-pressed,#e4e7ec); border-color: var(--fm-border-strong,#d0d5dd); color: var(--fm-text-2,#344054); box-shadow: none; }
      .psv-appt.foreign .psv-appt-address { color: var(--fm-text-3,#667085); }
      .psv-appt.has-confirm { padding-right: 38px; }
      .psv-draft-confirm { position: absolute; right: 7px; top: 50%; transform: translateY(-50%); width: 26px; height: 26px; border: 0; border-radius: 9px; background: var(--primary,#d93025); color: var(--on-primary,#fff); display: flex; align-items: center; justify-content: center; cursor: pointer; box-shadow: 0 8px 18px rgba(var(--primary-rgb,217,48,37),.22); }
      .psv-appt.draft .psv-draft-confirm { pointer-events: auto; }
      .psv-draft-confirm:hover { filter: brightness(.96); }
      .psv-draft-confirm:focus-visible { outline: 2px solid var(--primary,#d93025); outline-offset: 2px; }
      .psv-draft-confirm:active { transform: translateY(-50%) scale(.92); }
      .psv-draft-confirm.saving { cursor: wait; pointer-events: none; opacity: .72; }
      .psv-appt-title { display: block; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .psv-appt-address { margin-top: 3px; color: var(--fm-text-2,#344054); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .psv-travel { position: absolute; left: 5px; top: 5px; width: calc((var(--travel-span,1) * 100%) - 10px); height: calc(100% - 10px); border-radius: 10px; background: var(--fm-pressed,#e4e7ec); border: 1px dashed var(--fm-border-strong,#d0d5dd); display: flex; align-items: center; justify-content: center; color: var(--fm-text-3,#667085); font-size: 11px; font-weight: 600; z-index: 10; pointer-events: none; box-sizing: border-box; }
      .psv-travel.no-label { color: transparent; }
      .psv-event-menu { position: absolute; left: 0; top: calc(100% + 7px); min-width: 160px; background: var(--fm-surface,#fff); border: 1px solid var(--fm-border-strong,#d0d5dd); border-radius: 13px; box-shadow: var(--fm-shadow-lg,0 18px 44px rgba(15,23,42,.16)); padding: 6px; z-index: 60; color: var(--fm-text-2,#344054); }
      .psv-event-action { height: 34px; border-radius: 9px; display: flex; align-items: center; gap: 8px; padding: 0 9px; font-size: 12px; font-weight: 600; cursor: pointer; white-space: nowrap; }
      .psv-event-action:hover { background: var(--fm-surface-2,#f8fafc); }
      .psv-event-action.danger { color: var(--fm-danger,#b42318); }
      .psv-event-action i { width: 14px; text-align: center; }
      .psv-empty { border: 1px dashed var(--fm-border-strong,#d0d5dd); border-radius: 18px; background: var(--fm-surface,#fff); padding: 22px; text-align: center; color: var(--fm-text-3,#667085); font-weight: 600; }
      .prs-wrap { height: 100%; min-height: 420px; display: flex; flex-direction: column; gap: 12px; color: var(--fm-text,#101828); }
      .prs-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .prs-nav, .prs-view-switch { display: flex; align-items: center; gap: 7px; }
      .prs-icon-btn { width: 34px; height: 34px; border-radius: 10px; border: 1px solid var(--fm-border,#e4e7ec); background: var(--fm-surface,#fff); color: var(--fm-text-2,#344054); cursor: pointer; font-weight: 600; display: inline-flex; align-items: center; justify-content: center; }
      .prs-icon-btn[data-prs-today] { width: auto; min-width: 58px; padding: 0 11px; }
      .prs-icon-btn:hover, .prs-view-btn:hover { background: var(--fm-surface-2,#f8fafc); border-color: var(--fm-border-strong,#d0d5dd); }
      .prs-range { font-size: 13px; font-weight: 600; color: var(--fm-text,#101828); }
      .prs-view-switch { padding: 3px; border-radius: 12px; background: var(--fm-surface,#fff); border: 1px solid var(--fm-border,#e4e7ec); }
      .prs-view-btn { height: 28px; border: 0; border-radius: 9px; background: transparent; color: var(--fm-text-3,#667085); padding: 0 9px; font-size: 11px; font-weight: 600; cursor: pointer; }
      .prs-view-btn.active { background: rgba(var(--primary-rgb,217,48,37),.10); color: var(--primary-readable,var(--primary,#d93025)); }
      /* A grid is as wide as its room. Its least width (--prs-grid-min) counts only when the room is well under it, and then
         there is a real distance to scroll: a room a few pixels short squeezes the days instead of scrolling by a sliver. */
      .prs-time-grid, .prs-all-day-grid, .prs-month { --prs-fit: min(var(--prs-grid-min,482px),max(0px,(var(--prs-grid-min,482px)*.8 - 100%)*999)); }
      .prs-surface { position: relative; flex: 1; min-height: 0; overflow: auto; overflow-anchor: none; border: 1px solid var(--fm-border,#e4e7ec); border-radius: 18px; background: var(--fm-surface-3,#f2f4f7); box-shadow: var(--fm-shadow-lg,0 18px 44px rgba(15,23,42,.16)); touch-action: none; -webkit-user-select: none; user-select: none; }
      .prs-month { --prs-grid-min: 420px; min-width: var(--prs-fit); min-height: 100%; display: flex; flex-direction: column; overflow-anchor: none; }
      .prs-month-head-row { display: grid; grid-template-columns: repeat(7,minmax(0,1fr)); height: 34px; flex: 0 0 auto; position: sticky; top: 0; z-index: 14; }
      .prs-month-head.weekend { color: var(--fm-text-4,#98a2b3); }
      .prs-month-head { height: 34px; background: var(--fm-surface-2,#f8fafc); border-right: 1px solid var(--fm-border,#e4e7ec); border-bottom: 1px solid var(--fm-border,#e4e7ec); display: flex; align-items: center; justify-content: center; color: var(--fm-text-3,#667085); font-size: 11px; font-weight: 600; }
      .prs-month-week { position: relative; display: grid; grid-template-columns: repeat(7,minmax(0,1fr)); min-height: 124px; flex: 1 1 124px; overflow: hidden; overflow-anchor: none; transition: height .3s cubic-bezier(.25,.1,.25,1),min-height .3s cubic-bezier(.25,.1,.25,1),flex-basis .3s cubic-bezier(.25,.1,.25,1); }
      .prs-month-week.expanded { min-height: var(--prs-month-expanded-height,124px); flex-basis: var(--prs-month-expanded-height,124px); }
      .prs-day { position: relative; min-height: 104px; border-right: 1px solid var(--fm-border,#e4e7ec); border-bottom: 1px solid var(--fm-border,#e4e7ec); padding: 5px; background: var(--fm-surface,#fff); cursor: crosshair; overflow: hidden; }
      .prs-month-week .prs-day { grid-row: 1; min-height: 124px; padding: 3px 5px 5px; }
      .prs-wrap.readonly .prs-day { cursor: default; }
      .prs-day.weekend { background: var(--fm-surface-2,#f8fafc); }
      .prs-day.muted { background: var(--fm-surface-2,#f8fafc); color: var(--fm-text-4,#98a2b3); }
      .prs-day.past { background: var(--fm-surface-2,#f8fafc); color: var(--fm-text-3,#667085) }
      .prs-day.today { background: color-mix(in srgb,var(--primary,#d93025) 4%,var(--fm-surface,#fff)) }
      .prs-day.in-range { background: rgba(var(--primary-rgb,217,48,37),.06); }
      .prs-day.drag-over { box-shadow: inset 0 0 0 2px rgba(var(--primary-rgb,217,48,37),.32); }
      .prs-day-num { font-size: 11px; font-weight: 600; line-height: 18px; color: var(--fm-text-2,#344054); margin-bottom: 2px; }
      .prs-day.muted .prs-day-num { color: var(--fm-text-4,#98a2b3); }
      .prs-day-top { display: flex; align-items: center; gap: 0; height: 18px; margin-bottom: 2px; min-width: 0; }
      .prs-day-top .prs-day-num { margin-bottom: 0; }
      .prs-day-sky { display: inline-flex; align-items: center; min-width: 0; }
      .prs-day-top .prs-day-sky { margin-left: auto; }
      .prs-day-head .prs-day-sky { flex: 0 1 auto; margin-left: 4px; overflow: hidden; }
      .prs-day-head-desktop { flex: none; white-space: nowrap; }
      .prs-wrap.mobile-layout .prs-day-head .prs-day-sky { --fmf-glyph: 13px; position: absolute; left: calc(50% + 9px); bottom: 17px; margin: 0; overflow: visible; }
      .prs-day-open { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 18px; margin: 0 -24px 0 4px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--fm-text-muted,#667085); font-size: 11px; line-height: 1; opacity: 0; cursor: pointer; transition: opacity .16s ease,background .12s ease,color .12s ease; }
      /* It only fades in: anything that moved the weather beside it would push the rain out of sight and cancel its tooltip (GP-811). */
      .prs-day-hover .prs-day-open, .prs-day-open:focus-visible, .prs-day-open:hover { opacity: 1; }
      .prs-day-top .prs-day-open, .prs-wrap.mobile-layout .prs-day-open { margin-right: 0; }
      .prs-day-open:hover, .prs-day-open:focus-visible { background: var(--fm-pressed,#e4e7ec); color: var(--primary-readable,var(--primary,#d93025)); outline: none; }
      .prs-day-open:focus-visible { box-shadow: 0 0 0 2px var(--primary-readable,var(--primary,#d93025)); }
      @media (prefers-reduced-motion:reduce) {
        .prs-day-open { transition: none; }
      }
      .prs-day.today .prs-day-num { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; border-radius: 999px; background: var(--primary,#d93025); color: var(--on-primary,#fff); padding: 0 5px; }
      .prs-work-chip { --prs-c: var(--fm-text-3,#667085); position: relative; width: 100%; min-height: 30px; border: 1px solid transparent; border-left: 3px solid var(--prs-c); border-radius: 7px; background: color-mix(in srgb,var(--prs-c) 14%,var(--fm-surface,#fff)); background-clip: border-box; color: var(--fm-text,#101828); padding: 4px 8px 4px 8px; font-size: 11px; font-weight: 600; line-height: 1.25; overflow: hidden; text-align: left; cursor: grab; box-sizing: border-box; transition: background-color .15s cubic-bezier(.4,0,.2,1),box-shadow .15s cubic-bezier(.4,0,.2,1),opacity .15s cubic-bezier(.4,0,.2,1),filter .15s cubic-bezier(.4,0,.2,1); -webkit-user-select: none; user-select: none; touch-action: none }
      .prs-wrap.events-click-only .prs-work-chip:not(.draft):not(.live-preview) { cursor: pointer; }
      .prs-work-chip.material-delivery.material-unordered { border: 1px dashed color-mix(in srgb,var(--prs-c) 55%,transparent); background: color-mix(in srgb,var(--prs-c) 7%,var(--fm-surface,#fff)) }
      .prs-work-chip.unsaved { border-style: dashed }
      .prs-work-chip.unconfirmed { border: 1px dashed color-mix(in srgb,var(--prs-c) 60%,transparent); border-left: 3px dashed var(--prs-c); background: color-mix(in srgb,var(--prs-c) 7%,var(--fm-surface,#fff)) }
      .prs-work-chip.confirmation-declined { border: 1px dashed var(--fm-danger,#b42318); border-left: 3px solid var(--fm-danger,#b42318) }
      .prs-confirm-marker { display: inline-flex; align-items: center; margin-right: 4px; font-size: 10px; vertical-align: baseline; }
      .prs-confirm-marker.warn { color: var(--fm-warning,#b54708); }
      .prs-confirm-marker.bad { color: var(--fm-danger,#b42318); }
      .prs-requirement-warning { position: static; flex: 0 0 auto; display: inline-flex; align-items: center; margin-right: 1px; color: var(--fm-warning,#b54708); font-size: 11px; font-style: normal; cursor: help; }
      .prs-requirement-warning.block { color: var(--fm-danger,#b42318); }
      .prs-lock-badge { flex: 0 0 auto; font-size: 11px; color: var(--fm-text-3,#667085); font-style: normal; }
      .prs-continuation-mark { flex: 0 0 auto; color: var(--fm-text-3,#667085); font-weight: 600; font-style: normal; }
      .prs-work-chip.is-done { opacity: .62; }
      .prs-work-chip.awaiting-crew .prs-assignee { color: var(--fm-warning,#b54708); }
      .prs-work-chip.continues-before { border-top-left-radius: 0; border-top-right-radius: 0 }
      .prs-work-chip.continues-after { border-bottom-left-radius: 0; border-bottom-right-radius: 0 }
      .prs-month-item-viewport { position: absolute; inset: 0 0 auto; height: calc(100% - 22px); overflow: hidden; z-index: 5; pointer-events: none; transition: height .3s cubic-bezier(.25,.1,.25,1); }
      .prs-month-week:not(.expanded):not(.collapsing):not(.preview-expanded) .prs-month-item-viewport { max-height: calc(20px + var(--prs-month-lanes,3) * 28px); }
      .prs-month-week.expanded .prs-month-item-viewport, .prs-month-week.collapsing .prs-month-item-viewport { height: calc(100% - 22px); }
      .prs-month-week.preview-expanded .prs-month-item-viewport { height: calc(100% - 8px); }
      .prs-month-item-track { position: relative; display: grid; grid-template-columns: repeat(7,minmax(0,1fr)); height: var(--prs-month-track-height,105px); min-width: 100%; pointer-events: none; }
      .prs-month-bar { grid-row: 1; z-index: 5; align-self: start; margin: 23px 4px 0; min-width: 0; pointer-events: auto; }
      .prs-month-bar .prs-work-chip { height: 24px; min-height: 24px; border-radius: 6px; padding: 2px 6px; font-size: 11px }
      .prs-month-bar.continues-before .prs-work-chip { border-top-left-radius: 0; border-bottom-left-radius: 0; border-left-width: 1px; border-left-color: transparent }
      .prs-month-bar.continues-after .prs-work-chip { border-top-right-radius: 0; border-bottom-right-radius: 0 }
      .prs-month-bar.live-preview { z-index: 8; pointer-events: none; }
      .prs-month-day-peek { grid-row: 1; align-self: start; z-index: 6; height: calc(var(--prs-month-lanes,3) * 28px - 2px); margin-top: 23px; padding: 0 4px; box-sizing: border-box; overflow: hidden; opacity: 0; background: var(--fm-surface,#fff); pointer-events: none; transition: height .28s cubic-bezier(.2,.75,.25,1),opacity .14s ease; }
      .prs-month-day-peek { visibility: hidden; transition: height .28s cubic-bezier(.2,.75,.25,1),opacity .14s ease,visibility 0s linear .14s; }
      .prs-month-day-peek.active { visibility: visible; transition-delay: 0s; }
      .prs-month-week.expanded .prs-month-day-peek, .prs-month-week.collapsing .prs-month-day-peek { visibility: hidden; }
      .prs-month-day-peek.muted, .prs-month-day-peek.past { background: var(--fm-surface-2,#f8fafc); }
      .prs-month-day-peek.today { background: color-mix(in srgb,var(--primary,#d93025) 4%,var(--fm-surface,#fff)) }
      .prs-month-day-peek.active { opacity: 1; pointer-events: auto; }
      .prs-month-day-peek.active .prs-month-day-peek-chip { cursor: pointer; }
      .prs-month-day-peek-track { transform: translateY(var(--prs-month-day-scroll-y,0px)); transition: transform var(--prs-month-day-scroll-duration,220ms) cubic-bezier(.2,.75,.25,1); will-change: transform; }
      .prs-month-week.expanded .prs-month-day-peek, .prs-month-week.collapsing .prs-month-day-peek { opacity: 0; pointer-events: none; }
      .prs-month-day-peek-item { height: 24px; margin-bottom: 4px; }
      .prs-month-day-peek-item.is-gap { visibility: hidden; }
      .prs-month-day-peek-item .prs-work-chip { height: 24px; min-height: 24px; border-radius: 6px; padding: 2px 6px; font-size: 11px }
      .prs-month-day-peek-chip.continues-from-previous-day { border-top-left-radius: 3px; border-bottom-left-radius: 3px; border-left-width: 1px; }
      .prs-month-day-peek-chip.continues-into-next-day { border-top-right-radius: 3px; border-bottom-right-radius: 3px; }
      .prs-month-day-peek.active .prs-month-day-peek-item [data-prs-assignee] { pointer-events: auto; }
      .prs-month-overflow { grid-row: 1; align-self: end; justify-self: stretch; z-index: 9; width: calc(100% - 8px); height: 18px; margin: 0 4px 2px; padding: 0 5px; border: 0; border-radius: 6px; background: transparent; color: var(--fm-text-3,#667085); font: inherit; font-size: 11px; font-weight: 600; line-height: 18px; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; pointer-events: auto; transition: background-color .15s cubic-bezier(.4,0,.2,1),color .15s cubic-bezier(.4,0,.2,1),opacity .15s cubic-bezier(.4,0,.2,1); }
      .prs-month-overflow:hover, .prs-month-overflow:focus-visible { background: var(--fm-hover,#f2f4f7); color: var(--fm-text,#101828); outline: none }
      .prs-month-overflow-less, .prs-more-count { display: none; }
      .prs-month-overflow, .prs-week-all-day-overflow { container: prs-more / inline-size; }
      @container prs-more (max-width: 64px) { .prs-more-text { display: none; } .prs-more-count { display: inline; }
        /* No room for "Show less": an arrow up. */
        .prs-month-overflow-less { font-size: 0; }
        .prs-month-overflow-less:before { content: ""; display: inline-block; width: 6px; height: 6px; margin-top: 4px; border: solid currentColor; border-width: 2px 0 0 2px; rotate: 45deg; }
      }
      .prs-month-week.expanded .prs-month-overflow:not(.is-controller), .prs-month-week.collapsing .prs-month-overflow:not(.is-controller) { opacity: 0; pointer-events: none; }
      .prs-month-week.expanded .prs-month-overflow.is-controller .prs-month-overflow-more { display: none; }
      .prs-month-week.expanded .prs-month-overflow.is-controller .prs-month-overflow-less { display: inline; }
      .prs-month-week.expanded .prs-month-overflow.is-controller { font-size: 11px; color: var(--primary-readable,var(--primary,#d93025)); background: var(--fm-surface,#fff); box-shadow: var(--fm-shadow-sm,0 1px 2px rgba(15,23,42,.08)); }
      .prs-work-chip:hover { background: color-mix(in srgb,var(--prs-c) 24%,var(--fm-surface,#fff)) }
      .prs-work-chip.draft { border-style: dashed; color: var(--fm-text,#101828); opacity: .92; }
      .prs-work-chip.draft.suspended { opacity: .7 }
      .prs-work-chip.preview { border: 1.5px dashed var(--prs-c); opacity: .92; box-shadow: var(--fm-shadow,0 8px 24px rgba(15,23,42,.1)); pointer-events: none; isolation: isolate }
      .prs-work-chip.drag-preview { pointer-events: none; opacity: .96; border: 1.5px dashed var(--prs-c); box-shadow: var(--fm-shadow,0 8px 24px rgba(15,23,42,.1)); transform: none }
      .prs-work-chip.dragging { opacity: .35 }
      .prs-work-chip.schedule-locked { cursor: pointer }
      .prs-work-chip.has-confirm { padding-right: 54px; }
      .prs-work-chip.no-start-handle { padding-left: 8px; }
      .prs-work-chip.no-end-handle { padding-right: 8px; }
      .prs-month-bar .prs-work-chip.no-start-handle { padding-left: 6px; }
      .prs-month-bar .prs-work-chip.no-end-handle { padding-right: 6px; }
      .prs-work-chip.timed { padding: 4px 4px 4px 6px; min-height: 24px; box-shadow: 0 0 0 1px var(--fm-surface,#fff) }
      .prs-work-chip.timed.has-confirm { overflow: visible; }
      .prs-work-chip.timed.has-confirm .prs-confirm { top: 3px; right: -13px; bottom: auto; width: 20px; height: 20px; border: 2px solid var(--fm-surface,#fff); border-radius: 999px; font-size: 11px; box-sizing: border-box; box-shadow: var(--fm-shadow-sm,0 1px 2px rgba(15,23,42,.08)); transform: none; z-index: 2; }
      .prs-work-chip.timed.compact-confirm:not(.prs-short) { padding-top: 3px; padding-bottom: 1px; }
      .prs-work-chip.timed.compact-confirm:not(.prs-short) .prs-chip-bottom { margin-top: 1px; }
      /* An hour at the usual height holds its three lines whole. */
      .prs-work-chip.timed.compact-confirm:not(.prs-short) .prs-chip-head { line-height: 13px; }
      .prs-work-chip.timed.compact-confirm:not(.prs-short) .prs-assignee { margin-top: 0; padding-top: 0; padding-bottom: 0; line-height: 13px; }
      .prs-work-chip.timed.prs-short { display: flex; align-items: center; gap: 5px; padding: 0 5px; line-height: 1.1; border-radius: 6px; }
      .prs-work-chip.timed.prs-short .prs-chip-top { flex: 0 1 auto; min-width: 0; }
      .prs-work-chip.timed.prs-short .prs-chip-bottom { display: block; flex: 0 10 auto; min-width: 0; margin: 0; }
      .prs-work-chip.timed.prs-short .prs-assignee { display: none; }
      .prs-work-chip.timed.prs-short.has-confirm .prs-confirm { top: 50%; transform: translateY(-50%); }
      .prs-chip-top { display: grid; grid-template-columns: minmax(0,1fr) fit-content(46%); gap: 8px; align-items: center; min-width: 0; }
      .prs-work-chip.no-assignee .prs-chip-top { display: block; }
      .prs-work-chip .prs-title { display: flex; align-items: center; gap: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
      .prs-work-chip .prs-title .prs-title-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .prs-days-pill { flex: 0 0 auto; display: inline-flex; align-items: center; height: 16px; margin-left: 2px; padding: 0 6px; border: 0; border-radius: 5px; background: color-mix(in srgb,var(--prs-c) 16%,transparent); color: var(--fm-text-2,#344054); font: inherit; font-size: 11px; font-weight: 600; line-height: 1; white-space: nowrap; cursor: pointer; transition: background-color .15s cubic-bezier(.4,0,.2,1) }
      button.prs-days-pill:hover, button.prs-days-pill[aria-expanded="true"] { background: color-mix(in srgb,var(--prs-c) 30%,transparent); color: var(--fm-text,#101828) }
      button.prs-days-pill:focus-visible { outline: 2px solid var(--primary,#d93025); outline-offset: 1px; }
      .prs-days-pill.readonly { cursor: inherit; }
      .prs-work-chip.is-background { opacity: .42; filter: saturate(.5); box-shadow: none; }
      .prs-work-chip.is-background:hover { opacity: .78; filter: none; }
      /* Choosing where an item goes: everything already on the calendar fades
       * so the item being placed stands out. */
      .prs-wrap.placement-active .prs-work-chip:not(.draft,.preview,.drag-preview,.live-preview,.is-background):not(.live-preview *) { opacity: .42; filter: saturate(.55); transition: opacity .18s ease,filter .18s ease; }
      .prs-wrap.placement-active .prs-work-chip:not(.draft,.preview,.drag-preview,.live-preview,.is-background):not(.live-preview *):hover { opacity: .8; filter: none; }
      @media (prefers-reduced-motion: reduce) {
        .prs-wrap.placement-active .prs-work-chip { transition: none; }
      }
      .prs-days-menu { position: fixed; z-index: 2147483600; display: flex; flex-direction: column; gap: 1px; min-width: 92px; max-height: min(320px,70vh); overflow-y: auto; padding: 4px; border: 1px solid var(--fm-border-strong,#d0d5dd); border-radius: 10px; background: var(--fm-surface,#fff); box-shadow: var(--fm-shadow-lg,0 18px 44px rgba(15,23,42,.16)); }
      .prs-days-option { display: block; width: 100%; padding: 6px 10px; border: 0; border-radius: 7px; background: none; color: var(--fm-text-2,#344054); font: inherit; font-size: 12px; font-weight: 600; text-align: left; white-space: nowrap; cursor: pointer; }
      .prs-days-option:hover, .prs-days-option:focus-visible { background: var(--fm-surface-3,#f2f4f7); color: var(--fm-text,#101828); outline: none; }
      .prs-days-option.is-current { color: var(--primary,#d93025); font-weight: 600; }
      .prs-work-chip .prs-confirm-marker { flex: 0 0 auto; }
      .prs-work-chip.material-delivery .prs-title { display: flex; align-items: center; gap: 5px; }
      .prs-title-text { display: block; width: 100%; max-width: 100%; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .prs-material-marker { display: inline-flex; align-items: center; flex: 0 0 auto; color: var(--fm-text-2,#344054); font-style: normal; }
      .prs-material-marker i { font-size: 10px; line-height: 1; }
      .prs-assignee { display: inline-flex; align-items: center; justify-self: end; gap: 5px; max-width: 100%; min-width: 0; border: 0; background: transparent; color: var(--fm-text-2,#344054); font-family: inherit; font-size: 11px; font-weight: 600; white-space: nowrap; border-radius: 8px; padding: 2px 6px; cursor: pointer; user-select: none; box-sizing: border-box; }
      .prs-assignee:hover { background: color-mix(in srgb,var(--prs-c) 18%,transparent); color: var(--fm-text,#101828) }
      .prs-assignee span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
      .prs-assignee.readonly { cursor: inherit; pointer-events: none; }
      .prs-assignee.readonly:after { display: none; }
      .prs-assignee:after { content: ""; width: 0; height: 0; border-left: 4px solid transparent; border-right: 4px solid transparent; border-top: 5px solid currentColor; opacity: .7; flex: 0 0 auto; }
      .prs-all-day-bar-top { container: prs-bar / inline-size; }
      /* The name stands in the middle of its bar, with or without someone beside it. */
      .prs-work-chip:not(.timed) > .prs-chip-top { min-height: 18px; align-items: center; }
      .prs-wrap.mobile-layout .prs-month-bar .prs-work-chip > .prs-chip-top { min-height: 0; }
      .prs-work-chip.no-assignee:not(.timed) > .prs-chip-top { display: grid; }
      @container prs-bar (max-width: 190px) { .prs-days-pill, .prs-material-marker, .prs-roster:not(.prs-roster-warning) { display: none; } }
      @container prs-bar (max-width: 130px) { .prs-assignee { display: none; } }
      .prs-assignee-first { display: none; }
      .prs-work-chip.timed { container: prs-chip / inline-size; }
      .prs-assignee-tiny { display: none; }
      @container prs-chip (max-width: 112px) {
        .prs-assignee-full { display: none; }
        .prs-assignee-first { display: inline; }
        .prs-work-chip.timed.timed .prs-assignee { max-width: 100%; margin-top: 1px; padding: 0 9px 0 0; }
        .prs-assignee:after, .prs-roster-line { display: none; }
        .prs-work-chip.timed .prs-title .prs-title-text, .prs-work-chip.timed .prs-time, .prs-work-chip.timed .prs-project-title, .prs-assignee span { text-overflow: clip; }
        .prs-chip-top, .prs-chip-bottom, .prs-assignee { -webkit-mask-image: linear-gradient(to left,transparent 0,#000 9px); mask-image: linear-gradient(to left,transparent 0,#000 9px); }
        .prs-title :is(.prs-requirement-warning,.prs-roster) { order: 2; margin: 0 6px 0 0; }
        .prs-title :is(.prs-requirement-warning,.prs-roster) i { font-size: 9px; }
        .prs-title .prs-roster-warning { padding: 0; background: none; }
      }
      /* No room for words (a phone's week): who it is. */
      @container prs-chip (max-width: 44px) {
        .prs-work-chip.timed.timed .prs-chip-bottom, .prs-assignee-first, .prs-work-chip.timed.timed .prs-title > :not(.prs-requirement-warning.block,.prs-roster) { display: none; }
        .prs-work-chip.timed.timed .prs-chip-top { position: absolute; z-index: 1; top: 1px; right: 1px; width: auto; -webkit-mask-image: none; mask-image: none; }
        .prs-work-chip.timed.timed .prs-title :is(.prs-requirement-warning,.prs-roster) { margin: 0; }
        .prs-work-chip.timed.timed .prs-title .prs-roster-warning:not(.block), .prs-work-chip.timed.timed .prs-roster-warning-count { display: none; }
        .prs-assignee span.prs-assignee-tiny { display: block; overflow: visible; }
        .prs-work-chip.timed.timed .prs-assignee { display: block; width: calc(100% + 4px); max-width: none; margin: 0 -2px; padding: 0; font-size: 10px; letter-spacing: -.02em; text-align: center; -webkit-mask-image: none; mask-image: none; }
      }
      .prs-chip-bottom { display: grid; grid-template-columns: minmax(0,1fr) auto; align-items: center; gap: 3px; min-width: 0; margin-top: 2px; }
      .prs-work-chip .prs-time { display: block; min-width: 0; color: var(--fm-text-2,#344054); font-size: 11px; font-weight: 600; margin: 0; padding: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .prs-work-chip .prs-project-title { display: block; min-width: 0; color: var(--fm-text-2,#344054); font-size: 11px; font-weight: 600; margin: 0; padding: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .prs-work-chip.timed .prs-chip-top { display: block; }
      .prs-work-chip.timed .prs-title { padding-right: 0; }
      .prs-work-chip.timed .prs-time, .prs-work-chip.timed .prs-project-title { padding-right: 0; }
      .prs-work-chip.timed .prs-assignee { display: flex; justify-self: stretch; width: max-content; max-width: calc(100% - 24px); margin-top: 3px; padding-left: 0; }
      /* A tall item's title, time and who is on it follow the grid while its
       * top is scrolled under the sticky day header and all-day band, and stop
       * at the item's bottom (GP-548). Clip, not hidden: a hidden chip is a
       * scroll container and its header would stick to the chip. */
      .prs-work-chip.timed.sticky-head:not(.has-confirm) { overflow: hidden; overflow: clip; }
      .prs-chip-head { display: block; position: sticky; top: calc(var(--prs-timed-sticky-top,0px) + 4px); min-width: 0; }
      .prs-work-chip.timed.prs-short .prs-chip-head { display: contents; }
      .prs-event-lock { position: static; z-index: 26; width: 16px; height: 16px; border: 0; border-radius: 4px; background: transparent; color: var(--fm-text-3,#667085); display: flex; align-items: center; justify-content: center; justify-self: end; padding: 0; cursor: pointer; font-size: 10px; line-height: 1; transition: opacity .15s cubic-bezier(.4,0,.2,1),background-color .15s cubic-bezier(.4,0,.2,1) }
      /* An open lock is an offer, not news: it shows under the pointer. */
      .prs-event-lock.unlocked { opacity: 0; }
      .prs-work-chip:hover .prs-event-lock.unlocked, .prs-event-lock.unlocked:focus-visible { opacity: 1; }
      .prs-event-lock:hover { background: color-mix(in srgb,var(--prs-c) 18%,transparent); color: var(--fm-text,#101828) }
      .prs-event-lock.passive { pointer-events: none }
      .prs-chip-lock-only { position: absolute; right: 4px; top: 50%; display: flex; transform: translateY(-50%) }
      .prs-work-chip.has-lock-control.has-confirm { padding-right: 38px; }
      .prs-confirm { position: absolute; right: 25px; top: 50%; transform: translateY(-50%); width: 22px; height: 22px; border: 0; border-radius: 8px; background: var(--primary,#d93025); color: var(--on-primary,#fff); display: flex; align-items: center; justify-content: center; cursor: pointer; font-size: 11px; }
      .prs-work-chip.timed .prs-confirm { right: 7px; top: auto; bottom: 7px; transform: none; }
      .prs-month-bar .prs-work-chip.has-confirm, .prs-all-day-bar-top .prs-work-chip.has-confirm, .prs-resource-bar .prs-work-chip.has-confirm, .prs-resource-time-bar .prs-work-chip.has-confirm { padding-right: 17px; overflow: visible; }
      .prs-month-bar .prs-work-chip.has-confirm .prs-confirm, .prs-all-day-bar-top .prs-work-chip.has-confirm .prs-confirm, .prs-resource-bar .prs-work-chip.has-confirm .prs-confirm, .prs-resource-time-bar .prs-work-chip.has-confirm .prs-confirm { right: -4px; width: 20px; height: 20px; border: 2px solid var(--fm-surface,#fff); border-radius: 999px; font-size: 11px; box-sizing: border-box; box-shadow: var(--fm-shadow-sm,0 1px 2px rgba(15,23,42,.08)); z-index: 2; }
      .prs-month-bar .prs-work-chip.has-confirm .prs-assignee, .prs-all-day-grid.week-overflow .prs-work-chip.has-confirm .prs-assignee { display: none; }
      .prs-work-chip.awaiting-crew { border-left-style: dashed }
      .prs-time-grid { display: grid; grid-template-columns: 62px repeat(var(--prs-days,7),minmax(0,1fr)); min-width: var(--prs-fit); min-height: 100%; align-content: start; }
      .prs-time-head.prs-time-zone { color: var(--fm-text-3,#667085); font-size: 11px; font-weight: 600; }
      .prs-time-grid.prs-time-header-grid { min-height: 0; position: sticky; top: 0; z-index: 7; background: var(--fm-surface-2,#f8fafc); }
      .prs-time-head, .prs-day-head { height: 40px; background: var(--fm-surface-2,#f8fafc); border-right: 1px solid var(--fm-border,#e4e7ec); border-bottom: 1px solid var(--fm-border,#e4e7ec); display: flex; align-items: center; justify-content: center; color: var(--fm-text-2,#344054); font-size: 11px; font-weight: 600; position: sticky; top: 0; z-index: 7; }
      .prs-day-head-mobile, .prs-all-day-label-mobile { display: none; }
      /* "Sun, Dec 27" while it fits, else "Sun 27". */
      /* Clipped sideways: the "open day" button waits at the end of the name, and past the last day's edge it would let the whole calendar scroll a few pixels. */
      .prs-wrap:not(.mobile-layout) .prs-day-head { container: prs-head / inline-size; overflow-x: clip; }
      @container prs-head (max-width: 84px) {
        .prs-day-head-desktop { display: none; }
        .prs-day-head-mobile { display: inline-flex; gap: 4px; }
        .prs-day-head-mobile strong { font-weight: inherit; }
        .prs-day-head .prs-day-sky { --fmf-glyph: 13px; flex: none; width: 14px; margin-left: 3px; }
        .prs-day-sky > * { padding: 0; }
      }
      @container prs-head (max-width: 138px) {
        .prs-has-sky .prs-day-head-desktop { display: none; }
        .prs-has-sky .prs-day-head-mobile { display: inline-flex; gap: 4px; }
        .prs-has-sky .prs-day-head-mobile strong { font-weight: inherit; }
        .prs-has-sky .fmf-rain { display: none; }
      }
      /* No room beside the name (and its weather): the "open day" button stands in the corner above them. */
      @container prs-head (max-width: 128px) {
        .prs-day-open { position: absolute; top: 0; right: 1px; height: 15px; margin: 0; font-size: 10px; }
      }
      @container prs-head (max-width: 214px) {
        .prs-has-sky .prs-day-open { position: absolute; top: 0; right: 1px; height: 15px; margin: 0; font-size: 10px; }
      }
      .prs-all-day-grid { display: grid; grid-template-columns: 62px repeat(var(--prs-days,7),minmax(0,1fr)); min-width: var(--prs-fit); background: var(--fm-surface,#fff); border-bottom: 1px solid var(--fm-border,#e4e7ec); position: sticky; top: 40px; z-index: 6; min-height: 58px; }
      .prs-all-day-label-cell { grid-column: 1; grid-row: 1; background: var(--fm-surface-2,#f8fafc); border-right: 1px solid var(--fm-border,#e4e7ec); color: var(--fm-text-3,#667085); font-size: 11px; font-weight: 600; display: flex; align-items: center; justify-content: center; padding: 6px; box-sizing: border-box; }
      .prs-all-day-cell { min-height: 58px; border-right: 1px solid var(--fm-border,#e4e7ec); background: var(--fm-surface,#fff); box-sizing: border-box; }
      .prs-all-day-cell.today { background: linear-gradient(rgba(var(--primary-rgb,217,48,37),.022),rgba(var(--primary-rgb,217,48,37),.022)),var(--fm-surface,#fff); }
      .prs-all-day-bar-top { z-index: 7; align-self: start; margin: 4px 3px 0; min-width: 0; }
      .prs-all-day-bar-top .prs-work-chip { height: 42px; min-height: 42px; border-radius: 7px; padding-top: 4px; padding-bottom: 4px; }
      .prs-all-day-grid.week-overflow { overflow: hidden; overflow: clip; transition: height 300ms cubic-bezier(.22,.8,.24,1),min-height 300ms cubic-bezier(.22,.8,.24,1); }
      .prs-all-day-grid.week-overflow .prs-all-day-bar-top { transition: transform var(--prs-week-all-day-scroll-duration,180ms) cubic-bezier(.22,.8,.24,1); transform: translateY(var(--prs-week-all-day-scroll-y,0px)); }
      .prs-all-day-grid.week-overflow.expanded .prs-all-day-bar-top { transform: translateY(0); }
      .prs-all-day-grid.week-overflow .prs-all-day-bar-top .prs-work-chip { height: 24px; min-height: 24px; border-radius: 6px; padding: 2px 6px; font-size: 11px }
      .prs-all-day-grid.week-overflow .prs-all-day-bar-top .prs-chip-bottom { display: none; }
      .prs-all-day-grid.week-overflow .prs-all-day-bar-top.continues-before .prs-work-chip { border-top-left-radius: 0; border-bottom-left-radius: 0; border-left-width: 1px; border-left-color: transparent }
      .prs-all-day-grid.week-overflow .prs-all-day-bar-top.continues-after .prs-work-chip { border-top-right-radius: 0; border-bottom-right-radius: 0; }
      .prs-week-all-day-overflow { position: relative; grid-row: 1; align-self: end; justify-self: stretch; z-index: 10; height: 18px; margin: 0 1px 1px; padding: 0 5px; border: 0; border-radius: 6px; background: var(--fm-surface,#fff); box-shadow: none; color: var(--fm-text-2,#344054); font-family: inherit; font-size: 11px; font-weight: 600; line-height: 18px; cursor: pointer; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; transition: opacity .16s ease; }
      .prs-week-all-day-overflow .prs-week-all-day-overflow-more, .prs-week-all-day-overflow .prs-week-all-day-overflow-less { display: block; overflow: hidden; text-overflow: ellipsis; }
      .prs-week-all-day-overflow:hover, .prs-week-all-day-overflow:focus-visible { background: var(--fm-surface-2,#f8fafc); color: var(--primary-readable,var(--primary,#d93025)); outline: none; }
      .prs-week-all-day-overflow .prs-week-all-day-overflow-less { display: none; }
      .prs-all-day-grid.week-overflow.expanded .prs-week-all-day-overflow:not(.is-controller) { opacity: 0; pointer-events: none; visibility: hidden; }
      .prs-all-day-grid.week-overflow.expanded .prs-week-all-day-overflow.is-controller .prs-week-all-day-overflow-more { display: none; }
      .prs-all-day-grid.week-overflow.expanded .prs-week-all-day-overflow.is-controller .prs-week-all-day-overflow-less { display: block; }
      .prs-all-day-grid.week-overflow.expanded .prs-week-all-day-overflow.is-controller { color: var(--primary-readable,var(--primary,#d93025)); }
      .prs-all-day-grid.week-overflow:not(.expanded):not(.peeking) .prs-all-day-bar-top.lane-overflow { visibility: hidden; }
      .prs-day-head.past { background: var(--fm-surface-3,#f2f4f7); color: var(--fm-text-4,#98a2b3); }
      .prs-wrap.mode-day :is(.prs-day,.prs-slot,.prs-all-day-cell).today { background: var(--fm-surface,#fff); }
      .prs-day-head.today { background: linear-gradient(rgba(var(--primary-rgb,217,48,37),.045),rgba(var(--primary-rgb,217,48,37),.045)),var(--fm-surface-2,#f8fafc); color: var(--primary-readable,var(--primary,#d93025)); box-shadow: inset 0 -1px 0 rgba(var(--primary-rgb,217,48,37),.32); }
      .prs-time-label { height: 54px; border-right: 1px solid var(--fm-border,#e4e7ec); border-bottom: 1px solid var(--fm-border,#e4e7ec); background: var(--fm-surface-2,#f8fafc); color: var(--fm-text-3,#667085); font-size: 11px; font-weight: 600; display: flex; align-items: flex-start; justify-content: center; padding-top: 5px; box-sizing: border-box; }
      .prs-time-grid.prs-time-body { position: relative; isolation: isolate; }
      .prs-slot { position: relative; height: 54px; border-right: 1px solid var(--fm-border,#e4e7ec); border-bottom: 1px solid var(--fm-border,#e4e7ec); background: var(--fm-surface,#fff); cursor: crosshair; }
      .prs-now-line { position: absolute; height: 0; border-top: 2px solid var(--primary,#d93025); z-index: 60; pointer-events: none }
      .prs-now-line:before { content: ""; position: absolute; left: -4px; top: -5px; width: 8px; height: 8px; border-radius: 50%; background: var(--primary,#d93025) }
      .prs-slot.past { background: var(--fm-surface-2,#f8fafc); color: var(--fm-text-4,#98a2b3); }
      .prs-slot.today { background: linear-gradient(rgba(var(--primary-rgb,217,48,37),.022),rgba(var(--primary-rgb,217,48,37),.022)),var(--fm-surface,#fff); }
      .prs-wrap.readonly .prs-slot { cursor: default; }
      .prs-slot.in-range { background: rgba(var(--primary-rgb,217,48,37),.06); }
      .prs-slot.drag-over { box-shadow: inset 0 0 0 2px rgba(var(--primary-rgb,217,48,37),.32); }
      .prs-slot .prs-work-chip { position: absolute; left: 0; right: 20px; top: 3px; width: auto; z-index: 3; }
      .prs-resource-scroll { flex: 1; min-height: 0; overflow: auto; border: 1px solid var(--fm-border,#e4e7ec); border-radius: 18px; background: linear-gradient(to right,var(--fm-surface-2,#f8fafc) 0 150px,var(--fm-surface-3,#f2f4f7) 150px 100%); box-shadow: var(--fm-shadow-lg,0 18px 44px rgba(15,23,42,.16)); touch-action: none; -webkit-user-select: none; user-select: none; }
      .prs-resource-grid { display: grid; grid-template-columns: 150px repeat(var(--prs-days,56),minmax(var(--prs-resource-day,86px),1fr)); grid-template-rows: 38px repeat(var(--prs-resources,1),56px); min-width: calc(150px + var(--prs-days,56) * var(--prs-resource-day,86px)); min-height: 100%; position: relative; isolation: isolate; background: var(--fm-surface-3,#f2f4f7); }
      .prs-resource-grid:before, .prs-resource-time-grid:before { content: ""; position: sticky; left: 0; grid-column: 1; grid-row: 1/-1; background: var(--fm-surface-2,#f8fafc); border-right: 1px solid var(--fm-border,#e4e7ec); z-index: 1; min-height: 100%; }
      .prs-resource-corner, .prs-resource-day-head, .prs-resource-label, .prs-resource-cell { border-right: 1px solid var(--fm-border,#e4e7ec); border-bottom: 1px solid var(--fm-border,#e4e7ec); box-sizing: border-box; }
      .prs-resource-corner, .prs-resource-day-head { position: sticky; top: 0; z-index: 12; background: var(--fm-surface-2,#f8fafc); }
      .prs-resource-corner { left: 0; z-index: 13; display: flex; align-items: center; padding: 0 6px; font-size: 11px; font-weight: 600; color: var(--fm-text-2,#344054); }
      .prs-resource-day-head { height: 38px; display: flex; align-items: center; justify-content: center; flex-direction: column; font-size: 11px; font-weight: 600; color: var(--fm-text-2,#344054); }
      .prs-resource-day-head.weekend, .prs-resource-cell.weekend { background: var(--fm-surface-2,#f8fafc); }
      .prs-resource-day-head.past { background: var(--fm-surface-3,#f2f4f7); color: var(--fm-text-4,#98a2b3); }
      .prs-resource-day-head.today { background: linear-gradient(rgba(var(--primary-rgb,217,48,37),.09),rgba(var(--primary-rgb,217,48,37),.09)),var(--fm-surface,#fff); color: var(--primary-readable,var(--primary,#d93025)); box-shadow: inset 0 -2px 0 var(--primary,#d93025); }
      .prs-resource-day-head.today span:last-child:after { content: "Today"; display: inline-flex; margin-left: 5px; border-radius: 999px; background: var(--primary,#d93025); color: var(--on-primary,#fff); padding: 1px 5px; font-size: 10px; font-weight: 600; vertical-align: middle; }
      .prs-resource-label { position: sticky; left: 0; z-index: 10; background: var(--fm-surface-2,#f8fafc); padding: 5px 6px; display: flex; flex-direction: column; justify-content: center; font-size: 11px; font-weight: 600; color: var(--fm-text,#101828); overflow: hidden; border-bottom: 0; }
      .prs-resource-label small { font-size: 11px; font-weight: 600; color: var(--fm-text-3,#667085); margin-top: 3px; }
      .prs-resource-label.unassigned { background: var(--fm-surface-2,#f8fafc); color: var(--fm-text-2,#344054); }
      .prs-work-chip.unassigned-item { border-left-style: dashed; color: var(--fm-text-2,#344054) }
      .psv-resource-label-main { display: flex; align-items: center; justify-content: space-between; gap: 5px; min-width: 0; width: 100%; }
      .psv-resource-label-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .psv-resource-settings-btn { width: 20px; height: 20px; border: 0; border-radius: 6px; background: transparent; color: var(--fm-text-3,#667085); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex: 0 0 auto; font-size: 12px; padding: 0; }
      .psv-resource-settings-btn:hover, .psv-resource-settings-btn:focus-visible { background: rgba(var(--primary-rgb,217,48,37),.08); color: var(--primary-readable,var(--primary,#d93025)); outline: none; }
      .psv-resource-settings-btn:focus-visible { box-shadow: 0 0 0 2px rgba(var(--primary-rgb,217,48,37),.18); }
      .prs-resource-cell { background: var(--fm-surface,#fff); cursor: crosshair; }
      .prs-resource-cell { position: relative; }
      .prs-resource-cell.past { background: var(--fm-surface-2,#f8fafc); }
      .prs-resource-cell.today { background: linear-gradient(rgba(var(--primary-rgb,217,48,37),.035),rgba(var(--primary-rgb,217,48,37),.035)),var(--fm-surface,#fff); }
      .prs-resource-cell.in-range { background: rgba(var(--primary-rgb,217,48,37),.06); }
      .prs-resource-cell.weekend.in-range { background: rgba(var(--primary-rgb,217,48,37),.09); }
      .prs-resource-bar { z-index: 4; align-self: start; margin: var(--prs-bar-top,3px) 3px 0; min-width: 0; }
      .prs-resource-bar .prs-work-chip { height: 46px; min-height: 46px; border-radius: 12px; padding-top: 4px; padding-bottom: 4px; }
      .prs-resource-bar .prs-work-chip:not(.has-confirm) { overflow: clip; }
      .prs-resource-bar .prs-work-chip .prs-title { position: sticky; left: calc(var(--prs-resource-label-width,150px) + 8px); width: max-content; max-width: 100%; }
      .prs-resource-grid.mobile-resource-rows { --prs-resource-label-width: 0px; }
      .prs-resource-bar .prs-work-chip.compact-resource-item, .prs-resource-time-bar .prs-work-chip.compact-resource-item { height: 24px; min-height: 24px; border-radius: 7px; padding: 2px 6px; font-size: 11px; box-shadow: var(--fm-shadow,0 8px 24px rgba(15,23,42,.1)); }
      .prs-resource-bar.live-preview { z-index: 9; pointer-events: none; }
      .prs-resource-time-grid { display: grid; grid-template-columns: 150px repeat(var(--prs-slots,24),minmax(60px,1fr)); grid-template-rows: 40px repeat(var(--prs-resources,1),72px); min-width: calc(150px + var(--prs-slots,24) * 60px); min-height: 100%; position: relative; isolation: isolate; background: var(--fm-surface-3,#f2f4f7); }
      .prs-resource-time-head, .prs-resource-time-cell { border-right: 1px solid var(--fm-border,#e4e7ec); border-bottom: 1px solid var(--fm-border,#e4e7ec); box-sizing: border-box; }
      .prs-resource-time-head { position: sticky; top: 0; z-index: 12; background: var(--fm-surface-2,#f8fafc); display: flex; align-items: center; justify-content: center; color: var(--fm-text-3,#667085); font-size: 11px; font-weight: 600; }
      .prs-resource-time-cell { position: relative; background: var(--fm-surface,#fff); cursor: crosshair; }
      .prs-resource-time-grid.today .prs-resource-time-head { background: linear-gradient(rgba(var(--primary-rgb,217,48,37),.085),rgba(var(--primary-rgb,217,48,37),.085)),var(--fm-surface,#fff); color: var(--primary-readable,var(--primary,#d93025)); box-shadow: inset 0 -2px 0 var(--primary,#d93025); }
      .prs-resource-time-grid.past .prs-resource-time-head { background: var(--fm-surface-3,#f2f4f7); color: var(--fm-text-4,#98a2b3); }
      .prs-resource-time-grid.past .prs-resource-time-cell { background: var(--fm-surface-2,#f8fafc); }
      .prs-resource-time-grid.past .prs-resource-time-cell:after { content: ""; position: absolute; inset: 0; background: repeating-linear-gradient(135deg,var(--fm-hover,#f2f4f7) 0,var(--fm-hover,#f2f4f7) 1px,transparent 1px,transparent 9px); pointer-events: none; }
      .prs-resource-time-grid.today .prs-resource-time-cell { background: linear-gradient(rgba(var(--primary-rgb,217,48,37),.012),rgba(var(--primary-rgb,217,48,37),.012)),var(--fm-surface,#fff); }
      .prs-resource-time-cell.in-range { background: rgba(var(--primary-rgb,217,48,37),.06); }
      .prs-resource-all-day-bar { z-index: 3; align-self: start; margin: 5px 5px 0; min-width: 0; height: 24px; border: 1px solid var(--fm-border-strong,#d0d5dd); border-left: 4px solid var(--fm-text-4,#98a2b3); border-radius: 8px; background: var(--fm-surface-3,#f2f4f7); color: var(--fm-text-2,#344054); box-sizing: border-box; box-shadow: var(--fm-shadow,0 8px 24px rgba(15,23,42,.1)); pointer-events: auto; cursor: pointer; overflow: hidden; }
      .prs-resource-all-day-bar:hover { border-color: var(--fm-text-4,#98a2b3); box-shadow: var(--fm-shadow,0 8px 24px rgba(15,23,42,.1)); }
      .prs-resource-all-day-bar.material-delivery { --prs-material-main: var(--fm-text-3,#667085); border-color: color-mix(in srgb,var(--prs-material-main) 44%,transparent); border-left-width: 1px; background: color-mix(in srgb,var(--prs-material-main) 10%,white); }
      .prs-resource-all-day-bar.material-delivery.material-unordered { border-style: dotted; border-width: 2px; }
      .prs-resource-all-day-bar.material-delivery.material-ordered { border-style: solid; }
      .prs-resource-all-day-bar.schedule-locked { box-shadow: 0 5px 12px rgba(15,23,42,.05),inset 0 0 0 1px rgba(15,23,42,.06); }
      .prs-resource-all-day-label { z-index: 6; align-self: start; position: sticky; left: 150px; margin: 6px 0 0 8px; width: max-content; max-width: min(420px,calc(100vw - 270px)); height: 22px; pointer-events: none; color: var(--fm-text-2,#344054); }
      .prs-resource-all-day-label .prs-all-day-chip { pointer-events: auto; cursor: pointer; border-radius: 6px; }
      .prs-resource-all-day-label .prs-all-day-chip:focus-visible { outline: 2px solid var(--primary,#d93025); outline-offset: 1px; }
      .prs-all-day-chip { --prs-material-main: var(--fm-success,#067647); position: relative; width: max-content; max-width: 100%; height: 22px; display: flex; align-items: center; gap: 7px; min-width: 0; padding: 0 6px 0 10px; box-sizing: border-box; font-size: 11px; font-weight: 600; }
      .prs-all-day-chip strong { flex: 0 0 auto; font-size: 11px; color: var(--fm-text-3,#667085); }
      .prs-all-day-chip .prs-all-day-title { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .prs-all-day-chip.material-delivery { color: var(--fm-text,#101828); }
      .prs-all-day-chip.schedule-locked { font-style: italic; }
      .prs-all-day-chip.has-lock-control { padding-right: 30px; }
      .prs-all-day-chip .prs-all-day-material-marker { display: inline-flex; align-items: center; flex: 0 0 auto; color: var(--fm-text-2,#344054); font-style: normal; }
      .prs-all-day-chip .prs-all-day-material-marker i { font-size: 10px; line-height: 1; }
      .prs-all-day-chip .prs-event-lock { position: absolute; right: 2px; top: 2px; width: 18px; height: 18px; font-size: 11px; pointer-events: auto; }
      .prs-resource-time-bar { z-index: 4; align-self: start; margin: var(--prs-bar-top,3px) 3px 0; min-width: 0; }
      .prs-resource-time-bar.has-travel { margin-right: 0; }
      .prs-resource-time-bar.travel-destination { margin-left: 0; }
      .prs-resource-time-bar .prs-work-chip { height: 36px; min-height: 36px; border-radius: 9px; padding-top: 2px; padding-bottom: 2px; }
      .prs-resource-time-bar .prs-work-chip.travel-origin { border-top-right-radius: 0; border-bottom-right-radius: 0; }
      .prs-resource-time-bar .prs-work-chip.travel-destination { border-top-left-radius: 0; border-bottom-left-radius: 0; }
      .prs-resource-time-bar.live-preview { z-index: 9; pointer-events: none; }
      .psv-resource-label-actions { display: inline-flex; align-items: center; gap: 2px; flex: 0 0 auto; }
      .psv-availability-toggle.active { color: var(--fm-danger,#b42318); background: rgba(180,35,24,.08); }
      .prs-resource-label.unavailable-day { color: var(--fm-text-4,#98a2b3); }
      .prs-resource-label.unavailable-day .psv-resource-label-name { text-decoration: line-through; text-decoration-thickness: 1px; }
      .prs-resource-time-grid .prs-resource-time-cell.unavailable-day { background: var(--fm-surface-3,#f2f4f7); cursor: not-allowed; }
      .prs-resource-time-cell.unavailable-day:after { content: ""; position: absolute; inset: 0; background: repeating-linear-gradient(135deg,var(--fm-hover,#f2f4f7) 0,var(--fm-hover,#f2f4f7) 6px,transparent 6px,transparent 12px); pointer-events: none; }
      .prs-resource-label.unavailable-day small { display: block; margin-top: 2px; color: var(--fm-danger,#b42318); font-size: 11px; font-weight: 600; font-style: italic; }
      .prs-resource-time-bar .prs-work-chip.needs-reschedule { background: var(--fm-danger-soft,#fef3f2); border-color: var(--fm-danger-line,#fecdca); border-left-color: var(--fm-danger,#b42318); color: var(--fm-danger,#b42318); font-style: italic; }
      .prs-resource-time-bar .prs-work-chip.needs-reschedule .prs-project-title, .prs-resource-time-bar .prs-work-chip.needs-reschedule .prs-time { color: var(--fm-danger,#b42318); }
      .prs-empty { border: 1px dashed var(--fm-border-strong,#d0d5dd); border-radius: 16px; background: var(--fm-surface,#fff); padding: 22px; text-align: center; color: var(--fm-text-3,#667085); font-weight: 600; }
      .prs-list { flex: 1; min-height: 0; overflow: auto; display: grid; align-content: start; gap: 16px; padding: 2px; }
      .prs-list-section { display: grid; gap: 8px; }
      .prs-list-section-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 0 2px; }
      .prs-list-section-head strong { font-size: 12px; font-weight: 600; color: var(--fm-text-2,#344054); }
      .prs-list-section-head span { font-size: 11px; font-weight: 600; color: var(--fm-text-4,#98a2b3); }
      .prs-list-items { display: grid; gap: 8px; }
      .prs-list-item { --prs-list-color: var(--fm-text-3,#667085); width: 100%; display: grid; grid-template-columns: 62px minmax(0,1fr) auto; align-items: center; gap: 12px; border: 1px solid var(--fm-border,#e4e7ec); border-left: 4px solid var(--prs-list-color); border-radius: 14px; background: var(--fm-surface,#fff); color: var(--fm-text,#101828); padding: 11px 12px; text-align: left; cursor: pointer; box-shadow: var(--fm-shadow,0 8px 24px rgba(15,23,42,.1)); }
      .prs-list-item:hover { border-color: var(--fm-border-strong,#d0d5dd); transform: translateY(-1px); box-shadow: var(--fm-shadow-lg,0 18px 44px rgba(15,23,42,.16)); }
      .prs-list-date { display: grid; justify-items: center; gap: 1px; border-right: 1px solid var(--fm-border,#e4e7ec); padding-right: 10px; color: var(--fm-text-3,#667085); }
      .prs-list-date strong { font-size: 18px; line-height: 1; font-weight: 600; color: var(--fm-text,#101828); }
      .prs-list-date span { font-size: 11px; font-weight: 600; }
      .prs-list-copy { min-width: 0; }
      .prs-list-copy strong, .prs-list-copy span { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .prs-list-copy strong { font-size: 12px; font-weight: 600; }
      .prs-list-copy span { margin-top: 3px; color: var(--fm-text-3,#667085); font-size: 11px; font-weight: 600; }
      .prs-list-meta { text-align: right; color: var(--fm-text-2,#344054); font-size: 11px; font-weight: 600; white-space: nowrap; }
      .prs-list-meta span { display: block; }
      .prs-list-meta small { display: block; margin-top: 3px; color: var(--fm-text-4,#98a2b3); font-size: 11px; }
      .psv-wrap.no-toolbar, .prs-wrap.no-toolbar { gap: 0; min-height: 0; }
      .psv-wrap.no-toolbar .psv-surface, .prs-wrap.no-toolbar .prs-surface, .prs-wrap.no-toolbar .prs-resource-scroll { border: 0; border-radius: 0; box-shadow: none; }
      .prs-mobile-toolbar { display: none; }
      ${phoneCss(`
        .prs-mobile-toolbar { position: relative; z-index: 40; display: flex; align-items: center; gap: 2px; height: 50px; padding: 0 6px; background: var(--fm-surface,#fff); box-sizing: border-box; white-space: nowrap; }
        .prs-mobile-menu { position: relative; flex: 0 0 auto; }
        .prs-mobile-control { height: 34px; border: 0; border-radius: 8px; background: transparent; color: var(--fm-text-2,#344054); display: inline-flex; align-items: center; justify-content: center; gap: 5px; padding: 0 8px; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
        .prs-mobile-control:hover, .prs-mobile-control[aria-expanded="true"] { background: var(--fm-surface-3,#f2f4f7); }
        .prs-mobile-control.view { width: 34px; padding: 0; font-size: 13px; }
        .prs-mobile-control.view .fa-chevron-down { font-size: 11px; margin-left: 1px; }
        .prs-mobile-control.month { width: 112px; max-width: 112px; overflow: hidden; text-overflow: ellipsis; }
        .prs-mobile-control.month span { overflow: hidden; text-overflow: ellipsis; }
        .prs-mobile-control.month .tight { display: none; }
        .prs-mobile-control.today { width: 32px; padding: 0; margin-left: auto; color: var(--fm-text-2,#344054); }
        .prs-mobile-control.nav { position: relative; width: 28px; padding: 0; font-size: 11px; }
        .prs-mobile-control.nav:after { content: ""; position: absolute; inset: -5px 0; }
        .prs-mobile-today-date { width: 19px; height: 20px; border: 1.5px solid currentColor; border-radius: 3px; display: grid; place-items: center; padding-top: 5px; box-sizing: border-box; font-size: 11px; line-height: 1; font-weight: 600; position: relative; }
        .prs-mobile-today-date:before { content: ""; position: absolute; left: -1.5px; right: -1.5px; top: 4px; border-top: 1.5px solid currentColor; }
        .prs-mobile-popover { position: absolute; top: calc(100% + 6px); left: 0; width: 190px; max-height: min(420px,calc(100vh - 70px)); overflow: auto; padding: 6px; border: 1px solid var(--fm-border,#e4e7ec); border-radius: 12px; background: var(--fm-surface,#fff); box-shadow: var(--fm-shadow-lg,0 18px 44px rgba(15,23,42,.16)); box-sizing: border-box;; transition: opacity .16s cubic-bezier(.4,0,.2,1),translate .16s cubic-bezier(.4,0,.2,1),visibility 0s; }
        .prs-mobile-popover[inert] { opacity: 0; translate: 0 -6px; visibility: hidden; pointer-events: none; transition: opacity .16s cubic-bezier(.4,0,.2,1),translate .16s cubic-bezier(.4,0,.2,1),visibility 0s .16s; }
        @media (prefers-reduced-motion:reduce) { .prs-mobile-popover, .prs-mobile-popover[inert] { transition: none; } }
        .prs-mobile-popover.months { width: min(334px,calc(100vw - 16px)); padding: 10px; }
        .prs-mobile-month-picker { display: grid; grid-template-columns: 2.4fr 1fr; gap: 10px; max-height: 280px; }
        .prs-mobile-month-picker section:first-child { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 2px; border: 0; padding: 0; }
        .prs-mobile-month-picker section:first-child button { height: auto; min-height: 44px; justify-content: center; text-align: center; padding: 0; }
        .prs-mobile-month-picker section { min-width: 0; overflow: auto; border: 1px solid var(--fm-border,#e4e7ec); border-radius: 9px; padding: 3px; }
        .prs-mobile-month-picker button { height: 31px; font-size: 11px; }
        .prs-mobile-popover button { width: 100%; height: 36px; border: 0; border-radius: 8px; background: transparent; color: var(--fm-text-2,#344054); display: flex; align-items: center; gap: 10px; padding: 0 9px; font: inherit; font-size: 12px; font-weight: 600; text-align: left; cursor: pointer; }
        .prs-mobile-popover button:hover, .prs-mobile-popover button.active { background: rgba(var(--primary-rgb,217,48,37),.08); color: var(--primary-readable,var(--primary,#d93025)); }
        .prs-mobile-popover button i { width: 15px; text-align: center; }
        .prs-wrap.mobile-layout { min-height: 0; gap: 8px; }
        .prs-wrap.mobile-layout .prs-toolbar { display: grid; grid-template-columns: minmax(0,1fr); gap: 7px; padding: 0 2px; }
        .prs-wrap.mobile-layout .prs-nav { display: grid; grid-template-columns: 34px 58px 34px minmax(0,1fr); gap: 5px; }
        .prs-wrap.mobile-layout.list-mode .prs-nav { display: block; }
        .prs-wrap.mobile-layout .prs-range { min-width: 0; font-size: 12px; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; align-self: center; }
        .prs-wrap.mobile-layout .prs-view-switch { width: 100%; box-sizing: border-box; overflow-x: auto; overscroll-behavior-x: contain; }
        .prs-wrap.mobile-layout .prs-view-btn { flex: 1 0 auto; min-width: 54px; padding: 0 7px; font-size: 11px; }
        .prs-wrap.mobile-layout .prs-surface { border: 0; border-radius: 0; box-shadow: none; }
        .prs-wrap.mobile-layout .prs-month, .prs-wrap.mobile-layout .prs-month-head-row, .prs-wrap.mobile-layout .prs-month-week, .prs-wrap.mobile-layout .prs-month-item-track { min-width: 100%!important; grid-template-columns: repeat(7,minmax(0,1fr))!important; }
        .prs-wrap.mobile-layout .prs-month-head-row { height: 28px; }
        .prs-wrap.mobile-layout .prs-month-head { height: 28px; font-size: 11px; }
        .prs-wrap.mobile-layout .prs-month-week { min-height: max(84px,calc((100dvh - 220px) / 6)); flex-basis: max(84px,calc((100dvh - 220px) / 6)); }
        .prs-wrap.mobile-layout .prs-month-week .prs-day { min-height: 84px; padding: 2px; }
        .prs-wrap.mobile-layout .prs-day-num { font-size: 11px; line-height: 15px; margin-bottom: 0; }
        .prs-wrap.mobile-layout .prs-day-top { height: 15px; margin-bottom: 0; }
        .prs-wrap.mobile-layout .prs-month-item-viewport { height: calc(100% - 17px); }
        .prs-wrap.mobile-layout .prs-month-week:not(.expanded,.collapsing) .prs-month-item-viewport { height: min(calc(100% - 17px),calc(22px + var(--prs-month-lanes,3)*21px)); }
        .prs-wrap.mobile-layout .prs-month-bar { margin: 17px 1px 0; }
        .prs-wrap.mobile-layout .prs-month-bar .prs-work-chip, .prs-wrap.mobile-layout .prs-month-day-peek-item .prs-work-chip { height: 18px; min-height: 18px; border-left-width: 2px; border-radius: 4px; padding: 1px 2px; font-size: 11px; line-height: 1.1; box-shadow: none; }
        .prs-wrap.mobile-layout .prs-month-bar .prs-chip-bottom, .prs-wrap.mobile-layout .prs-month-bar .prs-assignee, .prs-wrap.mobile-layout .prs-month-bar .prs-work-chip:after { display: none; }
        .prs-wrap.mobile-layout .prs-surface { width: 100%; max-width: 100%; overflow-x: hidden!important; touch-action: none; overscroll-behavior: contain; }
        .prs-wrap.mobile-layout .prs-time-grid, .prs-wrap.mobile-layout .prs-all-day-grid { width: 100%!important; max-width: 100%!important; box-sizing: border-box; grid-template-columns: 40px repeat(var(--prs-days),minmax(0,1fr)); min-width: 100%!important; }
        .prs-wrap.mobile-layout .prs-time-head, .prs-wrap.mobile-layout .prs-day-head, .prs-wrap.mobile-layout .prs-all-day-cell { min-width: 0; overflow: hidden; }
        .prs-wrap.mobile-layout .prs-slot { min-width: 0; overflow: visible; }
        .prs-wrap.mobile-layout .prs-time-grid.prs-time-header-grid { height: 48px; }
        .prs-wrap.mobile-layout .prs-time-head, .prs-wrap.mobile-layout .prs-day-head { height: 48px; font-size: 11px; line-height: 1.1; }
        .prs-wrap.mobile-layout .prs-day-head { flex-direction: column; gap: 2px; }
        .prs-wrap.mobile-layout .prs-day-head-desktop { display: none; }
        .prs-wrap.mobile-layout .prs-day-head-mobile { display: flex; flex-direction: column; align-items: center; line-height: 1.05; }
        .prs-wrap.mobile-layout .prs-day-head-mobile strong { font-size: 12px; color: var(--fm-text,#101828); }
        .prs-wrap.mobile-layout .prs-all-day-grid { top: 48px; }
        .prs-wrap.mobile-layout .prs-all-day-label-cell { font-size: 11px; line-height: 1.05; text-align: center; padding: 3px; }
        .prs-wrap.mobile-layout .prs-all-day-label-desktop { display: none; }
        .prs-wrap.mobile-layout .prs-all-day-label-mobile { display: block; }
        .prs-wrap.mobile-layout .prs-time-label { font-size: 11px; }
        .prs-wrap.mobile-layout .prs-work-chip { font-size: 11px; }
        .prs-wrap.mobile-layout .prs-list { padding: 1px; }
        .prs-wrap.mobile-layout .prs-list-item { grid-template-columns: 48px minmax(0,1fr); gap: 9px; padding: 10px; }
        .prs-wrap.mobile-layout .prs-list-date { padding-right: 7px; }
        .prs-wrap.mobile-layout .prs-list-date strong { font-size: 15px; }
        .prs-wrap.mobile-layout .prs-list-meta { grid-column: 2; text-align: left; display: flex; gap: 6px; align-items: center; }
        .prs-wrap.mobile-layout .prs-list-meta span, .prs-wrap.mobile-layout .prs-list-meta small { display: inline; margin: 0; }
        .prs-wrap.mobile-layout .prs-slot .prs-work-chip[data-prs-mode="week"] { left: 1px; right: 1px; border-left-width: 2px; border-radius: 5px; font-size: 11px; line-height: 1.08; }
        .prs-wrap.mobile-layout .prs-slot .prs-work-chip[data-prs-mode="week"]:not(.has-confirm) { padding: 3px 2px; }
        .prs-wrap.mobile-layout .prs-week-all-day-overflow { padding: 0 2px; font-size: 11px; }
        .prs-wrap.mobile-layout .prs-slot .prs-work-chip.timed.has-confirm { padding: 3px 2px; }
        .prs-wrap.mobile-layout .prs-slot .prs-work-chip.timed.has-confirm .prs-confirm { right: auto; left: 50%; top: auto; bottom: -10px; width: 20px; height: 20px; transform: translateX(-50%); }
        .prs-wrap.mobile-layout .prs-work-chip[data-prs-mode="week"] .prs-title, .prs-wrap.mobile-layout .prs-work-chip[data-prs-mode="week"] .prs-title-text { white-space: normal; overflow-wrap: normal; word-break: normal; text-overflow: ellipsis; }
        .prs-wrap.mobile-layout .prs-work-chip[data-prs-mode="week"] .prs-title-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; }
        .prs-wrap.mobile-layout .prs-work-chip[data-prs-mode="week"] .prs-chip-bottom { margin-top: 1px; }
        .prs-wrap.mobile-layout .prs-work-chip[data-prs-mode="week"] .prs-project-title, .prs-wrap.mobile-layout .prs-work-chip[data-prs-mode="week"] .prs-time { font-size: 11px; line-height: 1.05; }
      `)}
      /* No room for the year or the weekday: the month, or the day, whole. */
      @media (max-width: 379px) { .prs-mobile-toolbar.prs-mobile-toolbar .prs-mobile-control.month span:not(.tight) { display: none; } .prs-mobile-toolbar.prs-mobile-toolbar .prs-mobile-control.month .tight { display: inline; } }
      .prs-resource-travel { position: relative; left: auto; top: auto; z-index: 3; align-self: start; justify-self: start; margin: var(--prs-bar-top,3px) 0 0; width: var(--prs-travel-width,100%); height: 36px; display: flex; align-items: center; justify-content: center; gap: 4px; border: 1px solid var(--fm-border-strong,#d0d5dd); border-left: 0; border-radius: 0 9px 9px 0; color: var(--fm-text-2,#344054); padding: 0 4px; font-size: 11px; font-weight: 600; background: var(--fm-border,#e4e7ec); pointer-events: none; box-sizing: border-box; overflow: hidden; white-space: nowrap; }
      .prs-resource-travel.bridge { border-radius: 0; border-right: 0; }
      .prs-resource-travel.insufficient { border-color: var(--fm-danger-line,#fecdca); color: var(--fm-danger,#b42318); background: var(--fm-danger-soft,#fef3f2); }
      .prs-resource-travel.pending { visibility: hidden; }
      .prs-work-chip:focus-visible { outline: 2px solid var(--primary,#d93025); outline-offset: 1px; }
      .prs-all-day-grid.week-overflow .prs-all-day-bar-top .prs-work-chip.has-confirm, .prs-resource-bar .prs-work-chip.compact-resource-item.has-confirm, .prs-resource-time-bar .prs-work-chip.compact-resource-item.has-confirm, .prs-wrap.mobile-layout .prs-month-bar .prs-work-chip.has-confirm { padding-right: 19px; }
      @media (pointer:coarse) {
        .prs-confirm:after, .psv-draft-confirm:after { content: ""; position: absolute; inset: -6px; border-radius: 999px; }
      }
      .prs-wrap:not(.events-click-only):not(.readonly) .prs-work-chip.timed:not(.no-end-handle):not(.drag-preview):not(.preview):not(.dragging):hover::after { content: ""; position: absolute; left: 50%; bottom: 2px; width: 18px; height: 3px; margin-left: -9px; border-radius: 2px; background: var(--fm-scrim,rgba(15,23,42,.42)); pointer-events: none; }
      .prs-wrap:not(.events-click-only):not(.readonly) .prs-work-chip:not(.timed):not(.no-end-handle):not(.drag-preview):not(.preview):not(.dragging):hover::after { content: ""; position: absolute; right: 2px; top: 50%; width: 3px; height: 12px; margin-top: -6px; border-radius: 2px; background: var(--fm-scrim,rgba(15,23,42,.42)); pointer-events: none; }
      .prs-wrap:not(.events-click-only):not(.readonly) .prs-work-chip:not(.timed):not(.no-start-handle):not(.drag-preview):not(.preview):not(.dragging):hover::before { content: ""; position: absolute; left: 2px; top: 50%; width: 3px; height: 12px; margin-top: -6px; border-radius: 2px; background: var(--fm-scrim,rgba(15,23,42,.42)); pointer-events: none; }
      .prs-wrap.prs-drag-move, .prs-wrap.prs-drag-move * { cursor: grabbing; }
      .prs-wrap.prs-drag-resize-y, .prs-wrap.prs-drag-resize-y * { cursor: ns-resize; }
      .prs-wrap.prs-drag-resize-x, .prs-wrap.prs-drag-resize-x * { cursor: ew-resize; }
      .prs-wrap.prs-drag-refused, .prs-wrap.prs-drag-refused * { cursor: not-allowed; }
      @keyframes prs-refuse-shake {
        0%, 100% { translate: 0 0; }
        25% { translate: -3px 0; }
        75% { translate: 3px 0; }
      }
      .prs-work-chip.lock-refused { animation: prs-refuse-shake .24s ease 2; }
      .prs-refused-hint { position: fixed; z-index: 2147483000; display: flex; align-items: center; gap: 7px; max-width: 260px; padding: 7px 11px; border-radius: 10px; background: var(--fm-text,#101828); color: #fff; font-size: 11px; font-weight: 600; box-shadow: var(--fm-shadow-lg,0 18px 44px rgba(15,23,42,.16)); pointer-events: none; }
      .prs-wrap.no-create .prs-day, .prs-wrap.no-create .prs-slot, .prs-wrap.no-create .prs-all-day-cell, .prs-wrap.no-create .prs-resource-cell, .prs-wrap.no-create .prs-resource-time-cell { cursor: default; }
      .prs-wrap.placement-active { position: relative; }
      .prs-wrap.placement-active .prs-day, .prs-wrap.placement-active .prs-slot, .prs-wrap.placement-active .prs-all-day-cell { cursor: copy; }
      .prs-placement-hint { position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 70; display: flex; align-items: center; gap: 7px; max-width: calc(100% - 32px); padding: 7px 13px; border-radius: 999px; background: var(--fm-text,#101828); color: #fff; font-size: 11px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; box-shadow: var(--fm-shadow-lg,0 18px 44px rgba(15,23,42,.16)); opacity: .94; pointer-events: none; }
      .prs-placement-hint kbd { font: inherit; font-size: 11px; border: 1px solid rgba(255,255,255,.35); border-radius: 5px; padding: 0 4px; }
      .psv-gantt-wrap { display: flex; flex-direction: column; gap: 10px; min-height: 0; height: 100%; --psv-gantt-left: 248px; }
      .psv-gantt-toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .psv-gantt-toolbar .psv-pill { margin-right: auto; }
      .psv-gantt-zoom { display: flex; align-items: center; gap: 4px; border: 1px solid var(--fm-border,#e4e7ec); border-radius: 10px; background: var(--fm-surface,#fff); padding: 3px; }
      .psv-gantt-zoom-btn { height: 28px; border: 0; border-radius: 7px; background: transparent; color: var(--fm-text-2,#344054); padding: 0 10px; font: inherit; font-size: 11px; font-weight: 600; cursor: pointer; }
      .psv-gantt-zoom-btn:hover { background: var(--fm-surface-3,#f2f4f7); }
      .psv-gantt-zoom-btn.active { background: rgba(var(--primary-rgb,217,48,37),.10); color: var(--primary-readable,var(--primary,#d93025)); }
      .psv-gantt-zoom-btn:focus-visible, .psv-gantt-today-btn:focus-visible { outline: 2px solid var(--primary,#d93025); outline-offset: 1px; }
      .psv-gantt-slider { width: 132px; accent-color: var(--primary,#d93025); }
      .psv-gantt-today-btn { height: 34px; border: 1px solid var(--fm-border,#e4e7ec); border-radius: 10px; background: var(--fm-surface,#fff); color: var(--fm-text-2,#344054); padding: 0 12px; font: inherit; font-size: 11px; font-weight: 600; cursor: pointer; }
      .psv-gantt-today-btn:hover { background: var(--fm-surface-3,#f2f4f7); }
      .psv-gantt-scroll { flex: 1; min-height: 0; overflow: auto; border: 1px solid var(--fm-border,#e4e7ec); border-radius: 14px; background: var(--fm-surface,#fff); position: relative; overscroll-behavior: contain; }
      /* surface:'flush' (GP-645): the timeline runs edge to edge under its host's header, square and unframed. */
      .psv-gantt-wrap.psv-gantt-flush { gap: 0; }
      .psv-gantt-flush>.psv-gantt-scroll { border: 0; border-radius: 0; }
      .psv-gantt-inner { position: relative; width: max-content; min-width: 100%; }
      .psv-gantt-head { position: sticky; top: 0; z-index: 20; display: flex; background: var(--fm-surface,#fff); border-bottom: 1px solid var(--fm-border,#e4e7ec); }
      .psv-gantt-corner { position: sticky; left: 0; z-index: 21; flex: 0 0 var(--psv-gantt-left); width: var(--psv-gantt-left); background: var(--fm-surface,#fff); border-right: 1px solid var(--fm-border,#e4e7ec); display: flex; align-items: end; padding: 0 10px 6px; box-sizing: border-box; font-size: 11px; font-weight: 600; color: var(--fm-text-4,#98a2b3); }
      .psv-gantt-ticks { position: relative; height: 46px; flex: 0 0 auto; }
      .psv-gantt-tick-major { position: absolute; top: 3px; height: 18px; font-size: 11px; font-weight: 600; color: var(--fm-text-2,#344054); white-space: nowrap; border-left: 1px solid var(--fm-border,#e4e7ec); box-sizing: border-box; overflow: clip; }
      .psv-gantt-tick-major>span { position: sticky; left: calc(var(--psv-gantt-left) + 6px); display: inline-block; padding: 0 6px; }
      .psv-gantt-tick-minor { position: absolute; bottom: 0; height: 24px; display: flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 600; color: var(--fm-text-4,#98a2b3); border-left: 1px solid var(--fm-border,#e4e7ec); box-sizing: border-box; overflow: hidden; }
      .psv-gantt-tick-minor.weekend { background: var(--fm-hover,#f2f4f7); }
      .psv-gantt-tick-minor.week { justify-content: flex-start; padding-left: 4px; }
      .psv-gantt-tick-minor.today { color: var(--primary-readable,var(--primary,#d93025)); font-weight: 600; }
      .psv-gantt-today-flag { position: absolute; bottom: 0; width: 8px; height: 4px; margin-left: -3px; border-radius: 3px 3px 0 0; background: rgba(217,48,37,.75); pointer-events: none; }
      .psv-gantt-body { position: relative; -webkit-user-select: none; user-select: none; }
      .psv-gantt-body.placing { cursor: copy; }
      .psv-gantt-placing { position: absolute; top: 0; bottom: 0; z-index: 14; display: flex; align-items: flex-start; padding: 6px 8px; border: 2px dashed var(--primary,#2563eb); border-radius: 8px; background: color-mix(in srgb,var(--primary,#2563eb) 14%,transparent); color: var(--primary-readable,var(--primary,#1d4ed8)); font-size: 11px; font-weight: 600; pointer-events: none; box-sizing: border-box; white-space: nowrap; overflow: hidden; }
      .psv-gantt-row { display: flex; height: 32px; border-bottom: 1px solid var(--fm-border,#e4e7ec); box-sizing: border-box; }
      .psv-gantt-row.section { height: 28px; background: var(--fm-surface-2,#f8fafc); }
      .psv-gantt-row.project-row { height: 36px; background: var(--fm-surface-2,#f8fafc); border-top: 1px solid var(--fm-border,#e4e7ec); }
      .psv-gantt-row.project-row .psv-gantt-label { background: var(--fm-surface-2,#f8fafc); box-shadow: 0 1px 0 var(--fm-border,#e4e7ec),0 -1px 0 var(--fm-border,#e4e7ec); }
      .psv-gantt-row.add-row { height: 30px; border: 0; background: var(--fm-surface,#fff); }
      .psv-gantt-row.add-row .psv-gantt-label { justify-content: flex-start; gap: 6px; padding-left: 22px; background: var(--fm-surface,#fff); border-right-color: var(--fm-border,#e4e7ec); }
      .psv-gantt-add { height: 22px; border: 1px dashed var(--fm-border-strong,#d0d5dd); border-radius: 999px; background: var(--fm-surface,#fff); color: var(--fm-text-3,#667085); display: inline-flex; align-items: center; gap: 5px; padding: 0 9px; font: inherit; font-size: 11px; font-weight: 600; cursor: pointer; white-space: nowrap; }
      .psv-gantt-add i { font-size: 10px; }
      .psv-gantt-add:hover, .psv-gantt-add:focus-visible { opacity: 1; border-color: var(--primary,#d93025); color: var(--primary,#d93025); outline: none; box-shadow: 0 0 0 3px rgba(var(--primary-rgb,217,48,37),.08); }
      .psv-gantt-label { position: sticky; left: 0; z-index: 12; flex: 0 0 var(--psv-gantt-left); width: var(--psv-gantt-left); display: flex; align-items: center; gap: 7px; padding: 0 10px; background: var(--fm-surface,#fff); border-right: 1px solid var(--fm-border,#e4e7ec); box-sizing: border-box; min-width: 0; box-shadow: 0 1px 0 var(--fm-border,#e4e7ec); }
      .psv-gantt-row.section .psv-gantt-label { background: var(--fm-surface-2,#f8fafc); font-size: 11px; font-weight: 600; color: var(--fm-text-3,#667085); }
      .psv-gantt-row.group-row .psv-gantt-label { font-weight: 600; }
      .psv-gantt-label .psv-gantt-caret { flex: 0 0 auto; width: 20px; height: 20px; border: 0; border-radius: 6px; background: transparent; color: var(--fm-text-3,#667085); display: grid; place-items: center; font-size: 11px; cursor: pointer; padding: 0; }
      .psv-gantt-label .psv-gantt-caret:hover { background: var(--fm-surface-3,#f2f4f7); }
      .psv-gantt-label .psv-gantt-caret:focus-visible, .psv-gantt-label-title:focus-visible { outline: 2px solid var(--primary,#d93025); outline-offset: 1px; }
      .psv-gantt-section-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .psv-gantt-label-count { margin-left: auto; font-size: 11px; font-weight: 600; color: var(--fm-text-4,#98a2b3); text-transform: none; }
      .psv-gantt-label .psv-gantt-dot { flex: 0 0 auto; width: 10px; height: 10px; border-radius: 4px; background: var(--psv-gantt-color,#64748b); display: grid; place-items: center; color: #fff; font-size: 11px; }
      .psv-gantt-label .psv-gantt-dot i { font-size: 10px; line-height: 1; }
      .psv-gantt-label-title { min-width: 0; font-size: 12px; font-weight: 600; color: var(--fm-text,#101828); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
      .psv-gantt-label-title:hover { text-decoration: underline; }
      .psv-gantt-label-meta { flex: 0 1 auto; margin-left: auto; font-size: 11px; font-weight: 600; color: var(--fm-text-4,#98a2b3); white-space: nowrap; max-width: 96px; overflow: hidden; text-overflow: ellipsis; }
      .psv-gantt-label-meta:empty { display: none; }
      .psv-gantt-label-meta.unscheduled { border: 1px dashed var(--fm-border-strong,#d0d5dd); border-radius: 999px; padding: 1px 6px; color: var(--fm-text-3,#667085); }
      .psv-gantt-label-meta.cancelled { color: var(--fm-danger,#b42318); text-decoration: line-through; }
      .psv-gantt-label-meta.empty-section { font-style: italic; font-weight: 600; }
      .psv-gantt-label .psv-gantt-caret-spacer { flex: 0 0 20px; width: 20px; height: 20px; }
      .psv-gantt-label-meta i { font-size: 10px; margin-right: 3px; }
      .psv-gantt-label.child { padding-left: 22px; }
      .psv-gantt-label.grandchild { padding-left: 38px; }
      .psv-gantt-lane { position: relative; flex: 0 0 auto; box-sizing: border-box; }
      .psv-gantt-lane.unscheduled-lane { cursor: copy; }
      .psv-gantt-lane.unscheduled-lane:hover:after { content: 'Click or drag to schedule'; position: sticky; left: calc(var(--psv-gantt-left) + 14px); display: inline-block; margin-top: 11px; font-size: 10px; font-weight: 600; color: var(--fm-text-4,#98a2b3); pointer-events: none; }
      .psv-gantt-bar { position: absolute; top: 5px; height: 22px; border-radius: 7px; display: flex; align-items: center; gap: 6px; padding: 0 8px; font-size: 11px; font-weight: 600; color: #fff; box-sizing: border-box; cursor: grab; overflow: visible; white-space: nowrap; box-shadow: var(--fm-shadow-sm,0 1px 2px rgba(15,23,42,.08)); background: var(--psv-gantt-color,#2563eb); touch-action: pan-x pan-y; -webkit-touch-callout: none; z-index: 8; }
      .psv-gantt-bar:focus-visible { outline: 2px solid var(--fm-text,#101828); outline-offset: 2px; }
      .psv-gantt-bar.read-only { cursor: pointer; }
      .psv-gantt-bar .psv-gantt-bar-inner { display: flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; }
      .psv-gantt-bar .psv-gantt-bar-inner i { flex: 0 0 auto; font-size: 10px; }
      .psv-gantt-bar .psv-gantt-bar-inner span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
      .psv-gantt-bar.compact { padding: 0; justify-content: center; }
      .psv-gantt-bar-outside { position: absolute; left: calc(100% + 18px); top: 50%; transform: translateY(-50%); max-width: 220px; overflow: hidden; text-overflow: ellipsis; color: var(--fm-text-2,#344054); font-size: 11px; font-weight: 600; pointer-events: none; }
      .psv-gantt-bar.group-bar .psv-gantt-bar-outside { display: none; }
      .psv-gantt-bar.dragging { opacity: .85; cursor: grabbing; z-index: 15; }
      .psv-gantt-bar.overlap { outline: 2px solid var(--fm-danger,#b42318); outline-offset: 1px; box-shadow: 0 4px 12px rgba(239,68,68,.4); }
      .psv-gantt-bar.draft { outline: 2px dashed var(--primary,#2563eb); outline-offset: 1px; box-shadow: var(--fm-shadow,0 8px 24px rgba(15,23,42,.1)); }
      .psv-gantt-bar.downtime { background-image: repeating-linear-gradient(45deg,rgba(255,255,255,.28) 0 6px,transparent 6px 12px); filter: saturate(.65); }
      .psv-gantt-bar.locked { cursor: not-allowed; filter: saturate(.55); }
      .psv-gantt-bar.locked:not(.group-bar):after { content: '\\f023'; font-family: 'Font Awesome 6 Free','Font Awesome 5 Free'; font-weight: 600; font-size: 10px; margin-left: 4px; }
      .psv-gantt-bar.cancelled { cursor: pointer; opacity: .5; filter: grayscale(1); box-shadow: none; background-image: repeating-linear-gradient(135deg,rgba(255,255,255,.35) 0 4px,transparent 4px 8px); }
      .psv-gantt-bar.cancelled .psv-gantt-bar-inner span, .psv-gantt-bar.cancelled .psv-gantt-bar-outside { text-decoration: line-through; }
      .psv-gantt-bar.ghost { opacity: .45; pointer-events: none; box-shadow: none; }
      .psv-gantt-bar.group-bar { top: 11px; height: 10px; border-radius: 3px; padding: 0; background: var(--psv-gantt-color,#334155); cursor: grab; box-shadow: none; }
      .psv-gantt-row.project-row .psv-gantt-bar.group-bar { top: 12px; height: 11px; }
      .psv-gantt-bar.group-bar.read-only { cursor: pointer; }
      .psv-gantt-bar.group-bar:before, .psv-gantt-bar.group-bar:after { content: ''; position: absolute; top: 0; width: 0; height: 0; border: 6px solid transparent; border-top-color: var(--psv-gantt-color,#334155); }
      .psv-gantt-bar.group-bar:before { left: 0; transform: translateY(11px); }
      .psv-gantt-bar.group-bar:after { right: 0; transform: translateY(11px); }
      .psv-gantt-bar.group-bar.narrow { border-radius: 5px; }
      .psv-gantt-bar.group-bar.narrow:before, .psv-gantt-bar.group-bar.narrow:after { display: none; }
      .psv-gantt-handle { position: absolute; top: 0; bottom: 0; width: 8px; cursor: ew-resize; z-index: 3; }
      .psv-gantt-handle.start { left: -2px; }
      .psv-gantt-handle.end { right: -2px; }
      .psv-gantt-link-handle { position: absolute; right: -16px; top: 50%; transform: translateY(-50%); width: 13px; height: 13px; border-radius: 50%; border: 2px solid var(--fm-surface,#fff); background: var(--primary,#d93025); box-shadow: 0 0 0 1px rgba(15,23,42,.12); opacity: 0; cursor: crosshair; z-index: 4; box-sizing: border-box; touch-action: none; }
      .psv-gantt-link-handle:before { content: ''; position: absolute; top: -4px; bottom: -4px; left: -2px; right: -3px; }
      .psv-gantt-bar:hover .psv-gantt-link-handle, .psv-gantt-bar:focus-visible .psv-gantt-link-handle { opacity: 1; }
      .psv-gantt-bar:hover .psv-gantt-bar-outside { opacity: 0; }
      .psv-gantt-bar.outside-clipped .psv-gantt-bar-outside { visibility: hidden; }
      .psv-gantt-links { position: absolute; z-index: 7; overflow: visible; pointer-events: none; }
      .psv-gantt-links path.psv-gantt-link { fill: none; stroke: var(--fm-text-4,#98a2b3); stroke-width: 1.6; pointer-events: stroke; cursor: pointer; }
      .psv-gantt-links path.psv-gantt-link:hover { stroke: var(--primary,#d93025); stroke-width: 2.2; }
      .psv-gantt-links path.psv-gantt-link.violated { stroke: var(--fm-danger,#b42318); stroke-dasharray: 4 3; }
      .psv-gantt-links.read-only path.psv-gantt-link { cursor: default; }
      .psv-gantt-links.read-only path.psv-gantt-link:hover { stroke: var(--fm-text-4,#98a2b3); stroke-width: 1.6; }
      .psv-gantt-links path.psv-gantt-link-temp { fill: none; stroke: var(--primary,#d93025); stroke-width: 1.8; stroke-dasharray: 4 3; pointer-events: none; }
      .psv-gantt-today { position: absolute; top: 0; bottom: 0; width: 0; border-left: 2px solid rgba(217,48,37,.55); z-index: 6; pointer-events: none; }
      .psv-gantt-empty-row { position: sticky; left: 0; box-sizing: border-box; padding: 40px 20px; text-align: center; color: var(--fm-text-3,#667085); font-weight: 600; font-size: 12px; }
      @media(max-width:720px) {
        .psv-gantt-wrap { --psv-gantt-left: 150px; }
        .psv-gantt-label-meta { display: none; }
        .psv-gantt-slider { width: 90px; }
      }
      .prs-roster { display: inline-flex; align-items: center; gap: 3px; flex: 0 0 auto; min-width: 0; }
      .prs-roster:empty { display: none; }
      .prs-work-chip:not(.timed) .prs-roster-part-faces { margin-left: auto; }
      .prs-roster-icon { display: none; }
      /* A one-line chip keeps its room for the title: the people are a count, the badge an icon. */
      .prs-work-chip:not(.timed) .prs-roster-face, .prs-work-chip:not(.timed) .prs-roster-warning-count { display: none; }
      .prs-work-chip:not(.timed) .prs-roster-icon { display: inline-block; font-size: 10px; opacity: .7; }
      .prs-work-chip:not(.timed) .prs-roster-warning { padding: 0; background: none; height: auto; }
      .prs-work-chip:not(.timed) .prs-roster-count { margin-left: 2px; }
      .prs-roster-line { display: flex; margin-top: 2px; min-width: 0; }
      .prs-roster-line:has(>.prs-roster:empty) { display: none; }
      .prs-roster-faces { display: inline-flex; align-items: center; flex: none; cursor: help; }
      .prs-roster-face { display: inline-grid; place-items: center; box-sizing: border-box; width: 18px; height: 18px; margin-left: -5px; border-radius: 50%; background: hsl(var(--prs-face-hue,210) 55% 46%); box-shadow: 0 0 0 1.5px var(--fm-surface,#fff); color: #fff; font-size: 10px; letter-spacing: -.03em; font-weight: 600; line-height: 1; font-style: normal; }
      .prs-work-chip.has-assignee .prs-roster-faces[data-one], .prs-roster-faces[data-one] .prs-roster-count { display: none; }
      .prs-roster-face:first-of-type { margin-left: 0; }
      .prs-roster-face.party { border-radius: 4px; background: var(--fm-text-3,#667085); }
      .prs-roster-count { margin-left: 3px; color: currentColor; opacity: .78; font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums; }
      .prs-roster-warning { display: inline-flex; align-items: center; gap: 2px; flex: none; padding: 0 3px; height: 14px; border-radius: 7px; background: var(--fm-warning-soft,#fffaeb); color: var(--fm-warning,#b54708); font-size: 11px; font-weight: 600; cursor: help; }
      /* A month chip has room for its name; only a double booking is said beside it. */
      .prs-work-chip.title-only :is(.prs-roster-warning:not(.block),.prs-roster-warning-count) { display: none; }
      .prs-roster-warning.block { background: var(--fm-danger-soft,#fef3f2); color: var(--fm-danger,#b42318); }
      .prs-roster-warning i { font-size: 10px; }
      .psv-gantt-bar-inner .prs-roster, .psv-gantt-bar-outside .prs-roster { margin-left: 4px; vertical-align: middle; }
      .psv-gantt-bar-outside .prs-roster { pointer-events: auto; }
      .psv-appt .prs-roster { position: absolute; top: 3px; right: 4px; }
      .prs-roster-preview { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; }
      .prs-roster-preview:empty { display: none; }
      .prs-roster-preview-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; color: var(--fm-warning,#b54708); }
      .prs-roster-preview.block .prs-roster-preview-text { color: var(--fm-danger,#b42318); }
      .prs-wrap.prs-touch-controls .prs-time-body :is(.prs-slot,.prs-time-label) { height: var(--prs-touch-slot-h,${TOUCH_SLOT_HEIGHT_DEFAULT_PX}px)!important; min-height: 0!important; box-sizing: border-box; }
      .prs-wrap.prs-touch-controls .prs-time-body .prs-time-label { overflow: hidden; padding-top: 2px!important; }
      .prs-wrap.prs-touch-controls.prs-pinching .prs-work-chip { transition: none; }
      .prs-work-chip.prs-touch-selected { box-shadow: 0 0 0 2px var(--primary,#d93025),0 10px 22px rgba(15,23,42,.22); z-index: 30!important; }
      .prs-work-chip.timed.prs-touch-selected { overflow: visible; }
      .prs-work-chip.prs-touch-selected .prs-confirm { display: none; }
      .prs-touch-handle { position: absolute; z-index: 6; display: block; box-sizing: border-box; touch-action: none; cursor: grab; }
      .prs-touch-handle:after { content: ""; position: absolute; border-radius: 999px; background: var(--primary,#d93025); opacity: .38; box-shadow: 0 0 0 1px rgba(255,255,255,.7); }
      .prs-work-chip.timed .prs-touch-handle { left: -2px; right: -2px; height: 22px; }
      .prs-work-chip.timed .prs-touch-handle.start { top: -17px; }
      .prs-work-chip.timed .prs-touch-handle.end { bottom: -17px; }
      .prs-work-chip.timed .prs-touch-handle:after { left: 18%; right: 18%; height: 7px; top: 7px; }
      .prs-work-chip:not(.timed) .prs-touch-handle { top: 0; bottom: 0; width: 14px; }
      .prs-work-chip:not(.timed) .prs-touch-handle.start { left: 0; }
      .prs-work-chip:not(.timed) .prs-touch-handle.end { right: 0; }
      .prs-work-chip:not(.timed) .prs-touch-handle:after { top: 2px; bottom: 2px; width: 5px; left: 4px; }
      .prs-touch-tray-space { flex: none; pointer-events: none; }
      .prs-event-tray.prs-event-tray { position: fixed!important; left: 0!important; right: 0!important; bottom: 0!important; top: auto!important; width: auto!important; max-width: none!important; height: auto!important; min-height: 0!important; max-height: calc(100dvh - 160px)!important; overflow: auto!important; overscroll-behavior: contain; touch-action: pan-y; box-sizing: border-box; margin: 0!important; border: 0!important; border-top: 1px solid var(--fm-border,#e4e7ec)!important; border-radius: 18px 18px 0 0!important; box-shadow: var(--fm-shadow-lg,0 18px 44px rgba(15,23,42,.16)); padding-top: 18px!important; padding-bottom: max(14px,env(safe-area-inset-bottom))!important; z-index: 2147483100!important; }
      .prs-event-tray.prs-event-tray:before { content: ""; position: absolute; top: 7px; left: 50%; width: 38px; height: 4px; margin-left: -19px; border-radius: 2px; background: var(--fm-pressed,#e4e7ec); }
      .prs-event-tray.prs-event-tray-enter { animation: prs-event-tray-up .26s cubic-bezier(.2,.8,.2,1); }
      @keyframes prs-event-tray-up {
        from { transform: translateY(100%); }
        to { transform: none; }
      }
      @media (prefers-reduced-motion:reduce) {
        .prs-event-tray.prs-event-tray-enter { animation: none; }
      }
      .prs-wrap.prs-swiping > .prs-surface :is(.prs-time-header-grid,.prs-time-body,.prs-all-day-grid > :not(.prs-all-day-label-cell)), .prs-wrap.prs-swiping > .prs-surface .prs-month > :not(.prs-month-head-row) { transform: translate3d(var(--prs-swipe-x,0px),0,0); }
      .prs-wrap.prs-swiping > .prs-surface :is(.prs-time-head,.prs-time-label) { transform: translate3d(calc(-1 * var(--prs-swipe-x,0px)),0,0); }
      .prs-wrap.prs-swiping > .prs-surface .prs-time-head { z-index: 9; }
      .prs-wrap.prs-swiping > .prs-surface .prs-all-day-label-cell { position: relative; z-index: 20; }
      .prs-wrap.prs-swiping > .prs-surface .prs-time-label { position: relative; z-index: 61; }
      .prs-swipe-peek { position: absolute; z-index: 30; overflow: hidden; pointer-events: none; }
      .prs-swipe-peek > .prs-wrap { height: 100%; min-height: 0; will-change: transform; }
    `;
    const existing = document.getElementById(STYLE_ID);
    if (existing) {
      // Rewriting identical rules would restart running animations (the
      // event tray's slide-in) on every render.
      if (existing.textContent !== cssText) existing.textContent = cssText;
      return;
    }
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = cssText;
    document.head.appendChild(style);
  }

  function apptHtml({ event, project, Scheduling, slotMinutes, draft = false, moving = false, selected = false, confirmable = false, menuHtml = '', stackIndex = 0, foreign = false, slotOffset = 0 }){
    const title = appointmentTitle(project, event);
    const address = event.project_address || project?.address || '';
    const span = Math.max(1, Math.ceil((Number(event.duration_minutes) || 60) / Math.max(1, Number(slotMinutes) || 30)));
    return `<div class="psv-appt ${draft ? 'draft' : ''} ${moving ? 'moving' : ''} ${selected ? 'open' : ''} ${confirmable ? 'has-confirm' : ''} ${foreign ? 'foreign' : ''}" style="--span:${span};--stack-index:${Math.max(0, Number(stackIndex) || 0)};--slot-offset:${Math.max(0, Math.min(0.999, Number(slotOffset) || 0))}" data-psv-event-id="${esc(event.id || '')}" data-psv-project-id="${esc(event.project_id || project?.id || '')}"><span class="psv-appt-title">${esc(title)}</span>${moving ? '' : rosterSlotHtml({ ...event, __roster_project_id:clean(event.project_id || project?.id || '') }, { draft })}<div class="psv-appt-address">${esc(address)}</div>${confirmable ? `<span class="psv-draft-confirm" data-psv-draft-confirm role="button" tabindex="0" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_e36c5a08a12e11","Confirm and save appointment") ?? "Confirm and save appointment")}"><i class="fas fa-check"></i></span>` : ''}${selected ? menuHtml : ''}</div>`;
  }

  function draftHtml({ draft, placementProject, Scheduling, slotMinutes, duration, confirmable = false, stackIndex = 0 }){
    if (!draft?.start) return '';
    return apptHtml({
      event: {
        start_at: new Date(draft.start).toISOString(),
        duration_minutes: duration,
        customer_name: placementProject?.customer_name,
        project_title: placementProject?.title,
        project_address: placementProject?.address,
      },
      project: placementProject,
      Scheduling,
      slotMinutes,
      draft: true,
      confirmable,
      stackIndex,
    });
  }

  function bindDraftConfirm(control, draft, onConfirm, signal = undefined){
    if (!control || typeof onConfirm !== 'function') return;
    const confirm = (event) => {
      if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      if (control.classList.contains('saving')) return;
      control.classList.add('saving');
      control.setAttribute('aria-busy', 'true');
      const icon = control.querySelector('i');
      if (icon) icon.className = 'fas fa-spinner fa-spin';
      let result;
      try {
        result = onConfirm(typeof draft === 'function' ? draft() : draft);
      } catch (error) {
        control.classList.remove('saving');
        control.removeAttribute('aria-busy');
        if (icon) icon.className = 'fas fa-check';
        throw error;
      }
      const reset = () => {
        if (!control.isConnected) return;
        control.classList.remove('saving');
        control.removeAttribute('aria-busy');
        if (icon) icon.className = 'fas fa-check';
      };
      Promise.resolve(result).then(reset, reset);
    };
    control.addEventListener('click', confirm, { signal });
    control.addEventListener('keydown', confirm, { signal });
  }

  function resourceLabelHtml({ className = '', rowIndex = 0, name = '', sublabel = '', style = '', actionAttr = '', actionLabel = 'Settings', actionIcon = 'fa-gear', actionsHtml = '' } = {}){
    const css = [`grid-row:${rowIndex + 2}`, 'grid-column:1', style].filter(Boolean).join(';');
    const action = actionAttr ? `<button type="button" class="psv-resource-settings-btn" ${actionAttr} aria-label="${esc(actionLabel)}" title="${esc(actionLabel)}"><i class="fas ${esc(actionIcon)}"></i></button>` : '';
    return `<div class="${className}" style="${css}"><div class="psv-resource-label-main"><span class="psv-resource-label-name">${esc(name)}</span><span class="psv-resource-label-actions">${actionsHtml}${action}</span></div>${sublabel ? `<small>${esc(sublabel)}</small>` : ''}</div>`;
  }
  const RESOURCE_ICONS_AFTER_FA_6_0 = { 'fa-building-user':'fa-building', 'fa-people-group':'fa-users', 'fa-person-digging':'fa-helmet-safety' };
  function resourceActionPresentation(resource = {}){
    const subjectType = clean(resource.subject_type || resource.resource_kind || resource.kind).toLowerCase();
    const groupKindId = clean(resource.group_kind_id || resource.kind_id).toLowerCase();
    const name = clean(resource.name || resource.label || resource.email || 'resource');
    if (subjectType === 'organization_user') {
      return { label:((v0) => globalThis.PlatformLanguage?.text("platform-schedule-view","m_19249f53fdf270",`Open user profile for ${v0}`,{v0}) ?? `Open user profile for ${v0}`)(name), icon:'fa-user' };
    }
    const configured = safeIconClass(
      resource.icon
      || resource.group_kind_icon
      || resource.kind_icon
      || resource.group_kind?.icon
      || resource.metadata?.icon
      || resource.attributes?.icon,
      ''
    );
    // GP-701: the portal loads Font Awesome 6.0.0; an icon added later draws nothing on a clickable button.
    const configuredIcon = RESOURCE_ICONS_AFTER_FA_6_0[configured] || configured;
    if (subjectType === 'resource_group') {
      const groupLabel = clean(resource.group_kind_name || resource.kind_name || resource.group_kind?.name || 'group').toLowerCase();
      return {
        label:((v0,v1) => globalThis.PlatformLanguage?.text("platform-schedule-view","m_a9216d3f703281",`Open ${v0} for ${v1}`,{v0,v1}) ?? `Open ${v0} for ${v1}`)(groupLabel,name),
        icon:configuredIcon || (groupKindId === 'crew' ? 'fa-helmet-safety' : 'fa-user-group')
      };
    }
    if (subjectType === 'organization_connection') {
      return { label:((v0) => globalThis.PlatformLanguage?.text("platform-schedule-view","m_365b236bd37982",`Open organization for ${v0}`,{v0}) ?? `Open organization for ${v0}`)(name), icon:configuredIcon || 'fa-building' };
    }
    return { label:((v0) => globalThis.PlatformLanguage?.text("platform-schedule-view","m_7f867384580d1f",`Open settings for ${v0}`,{v0}) ?? `Open settings for ${v0}`)(name), icon:configuredIcon || 'fa-gear' };
  }

  function resourceCornerHtml(className = '', label = ''){
    return `<div class="${className}" style="grid-row:1;grid-column:1">${label ? `<span class="psv-resource-label-name">${esc(label)}</span>` : ''}</div>`;
  }

  function resourceGridHtml({
    wrapClass = '',
    showToolbar = true,
    toolbarHtml = '',
    surfaceClass = '',
    scrollClass = '',
    gridClass = '',
    gridStyle = '',
    cornerClass = '',
    headersHtml = '',
    rowsHtml = '',
    overlaysHtml = '',
    cornerLabel = '',
    omitCorner = false
  } = {}){
    const grid = `<div class="${gridClass}" style="${gridStyle}">${omitCorner ? '' : resourceCornerHtml(cornerClass, cornerLabel)}${headersHtml}${rowsHtml}${overlaysHtml}</div>`;
    const scroll = `<div class="${scrollClass}">${grid}</div>`;
    const body = surfaceClass ? `<div class="${surfaceClass}">${scroll}</div>` : scroll;
    return `<div class="${wrapClass}">${showToolbar ? toolbarHtml : ''}${body}</div>`;
  }

  function roundedTravelSpanMinutes(rawMinutes, slotMinutes){
    const slot = Math.max(1, Number(slotMinutes) || 30);
    return Math.max(slot, Math.ceil(Math.max(0, Number(rawMinutes) || 0) / slot) * slot);
  }


  function rowBlockers({ events, slotMinutes, duration, currentAddress, Scheduling, liveTravel, bufferMinutes = 0 }){
    const slot = Math.max(1, Number(slotMinutes) || 30);
    const blockers = [];
    const sorted = (events || []).slice().sort((a, b) => eventStart(Scheduling, a) - eventStart(Scheduling, b));
    sorted.forEach((event, index) => {
      const prev = sorted[index - 1] || null;
      const start = eventStart(Scheduling, event);
      const end = eventEnd(Scheduling, event);
      const next = sorted[index + 1] || null;
      const prevEnd = prev ? eventEnd(Scheduling, prev) : null;
      const nextStart = next ? eventStart(Scheduling, next) : null;
      let afterEnd = null;
      if (currentAddress && event.project_address) {
        const afterKey = travelKey(event.project_address, currentAddress);
        const rawAfter = liveTravel ? travelCache.get(afterKey) : 0;
        const afterMinutes = roundedTravelSpanMinutes(rawAfter || bufferMinutes, slot);
        afterEnd = new Date(end.getTime() + afterMinutes * 60000);
        if (afterMinutes && (!nextStart || afterEnd.getTime() <= nextStart.getTime())) {
          blockers.push({ start: end, end: afterEnd, label: liveTravel && rawAfter ? `${rawAfter}` : '', key: liveTravel ? afterKey : '', origin: event.project_address, destination: currentAddress });
        }
        const beforeKey = travelKey(currentAddress, event.project_address);
        const rawBefore = liveTravel ? travelCache.get(beforeKey) : 0;
        const beforeMinutes = roundedTravelSpanMinutes(rawBefore || bufferMinutes, slot);
        const beforeStart = new Date(start.getTime() - beforeMinutes * 60000);
        if (beforeMinutes && (!prevEnd || beforeStart.getTime() >= prevEnd.getTime())) {
          blockers.push({ start: beforeStart, end: start, label: liveTravel && rawBefore ? `${rawBefore}` : '', key: liveTravel ? beforeKey : '', origin: currentAddress, destination: event.project_address });
        }
      }
      if (next) {
        const gapStart = end;
        const gapEnd = nextStart;
        const gapMs = gapEnd.getTime() - gapStart.getTime();
        const travelOverlapsNext = afterEnd && afterEnd.getTime() > gapEnd.getTime();
        if (gapMs > 0 && (gapMs < (Number(duration) || 60) * 60000 || travelOverlapsNext)) {
          blockers.push({ start: gapStart, end: gapEnd, label: '' });
        }
      }
    });
    return blockers;
  }

  function blockerAtSlot(blockers, start, slotMinutes){
    const slotMs = Math.max(1, Number(slotMinutes) || 30) * 60000;
    const slotStart = start.getTime();
    return (blockers || []).find((blocker) => {
      const blockStart = blocker.start.getTime();
      return slotStart >= blockStart && slotStart < blockStart + slotMs;
    }) || null;
  }

  function proposedOverlaps(start, duration, intervals){
    const s = start.getTime();
    const e = s + (Number(duration) || 60) * 60000;
    return (intervals || []).some((item) => s < item.end.getTime() && item.start.getTime() < e);
  }

  function overlapStackIndex({ events = [], Scheduling, start, duration, excludeEventId = '' } = {}){
    const s = new Date(start).getTime();
    const e = s + (Number(duration) || 60) * 60000;
    if (!Number.isFinite(s) || !Number.isFinite(e)) return 0;
    return (events || []).filter((event) => {
      if (excludeEventId && clean(event?.id || '') === clean(excludeEventId)) return false;
      const eventS = eventStart(Scheduling, event).getTime();
      const eventE = eventEnd(Scheduling, event).getTime();
      return Number.isFinite(eventS) && Number.isFinite(eventE) && s < eventE && eventS < e;
    }).length;
  }

  function maxConcurrentStack(events = [], Scheduling){
    if (!events.length) return 1;
    return Math.max(1, ...events.map((event) => overlapStackIndex({
      events,
      Scheduling,
      start: eventStart(Scheduling, event),
      duration: Math.max(15, (eventEnd(Scheduling, event) - eventStart(Scheduling, event)) / 60000),
      excludeEventId: event.id || ''
    }) + 1));
  }

  function blockerHtml(blocker, slotMinutes){
    if (!blocker) return '';
    const spanMinutes = Math.max(Number(slotMinutes) || 30, Math.ceil((blocker.end - blocker.start) / 60000));
    const spanSlots = Math.max(1, Math.ceil(spanMinutes / Math.max(1, Number(slotMinutes) || 30)));
    const label = blocker.label || '';
    return `<div class="psv-travel ${label ? '' : 'no-label'}" style="--travel-span:${spanSlots}" data-slot-minutes="${esc(slotMinutes)}" ${blocker.key ? `data-travel-key="${esc(blocker.key)}" data-origin="${esc(blocker.origin)}" data-destination="${esc(blocker.destination)}"` : ''}>${label ? `<i class="far fa-clock"></i>&nbsp;${esc(label)}` : ''}</div>`;
  }

  function installPointerSmartScroll({
    scroller,
    content = null,
    itemSelector = '',
    axis = 'x',
    deadZoneItems = 1,
    smoothing = 0.24,
    enabled = true
  } = {}){
    if (!scroller || !enabled) return () => {};
    const horizontal = axis !== 'y';
    const scrollProp = horizontal ? 'scrollLeft' : 'scrollTop';
    const sizeProp = horizontal ? 'clientWidth' : 'clientHeight';
    const scrollSizeProp = horizontal ? 'scrollWidth' : 'scrollHeight';
    const startProp = horizontal ? 'left' : 'top';
    const lengthProp = horizontal ? 'width' : 'height';
    const pointerCoord = horizontal ? 'clientX' : 'clientY';
    let target = scroller[scrollProp] || 0;
    let frame = 0;
    let active = false;
    let stopWhenSettled = false;

    const maxScroll = () => Math.max(0, Number(scroller[scrollSizeProp] || 0) - Number(scroller[sizeProp] || 0));
    const firstItemSize = () => {
      const rootEl = content || scroller;
      const item = itemSelector ? rootEl.querySelector?.(itemSelector) : null;
      const rect = item?.getBoundingClientRect?.();
      const size = Number(rect?.[lengthProp] || 0);
      return size > 0 ? size : Math.max(0, Number(scroller[sizeProp] || 0) * 0.12);
    };
    const stop = () => {
      active = false;
      stopWhenSettled = false;
      scroller.classList.remove('smart-scroll-active');
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    };
    const tick = () => {
      frame = 0;
      if (!active) return;
      const max = maxScroll();
      if (max <= 0) {
        stop();
        return;
      }
      const current = Number(scroller[scrollProp] || 0);
      const next = current + ((target - current) * smoothing);
      const settled = Math.abs(target - next) < 0.5;
      scroller[scrollProp] = settled ? target : next;
      if (settled && stopWhenSettled) {
        stop();
        return;
      }
      if (Math.abs(target - scroller[scrollProp]) >= 0.5) frame = requestAnimationFrame(tick);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };
    const updateTarget = (event) => {
      if (event.pointerType && event.pointerType !== 'mouse') return;
      const max = maxScroll();
      if (max <= 0) {
        stop();
        return;
      }
      const rect = scroller.getBoundingClientRect();
      const dead = Math.min(firstItemSize() * Math.max(0, Number(deadZoneItems) || 0), Math.max(0, rect[lengthProp] / 2));
      const start = rect[startProp] + dead;
      const end = rect[startProp] + rect[lengthProp] - dead;
      const travel = Math.max(1, end - start);
      const raw = Number(event[pointerCoord] || 0);
      const ratio = raw <= start ? 0 : (raw >= end ? 1 : (raw - start) / travel);
      target = ratio * max;
      active = true;
      stopWhenSettled = false;
      scroller.classList.add('smart-scroll-active');
      schedule();
    };
    const glideToExitEdge = (event) => {
      if (event.pointerType && event.pointerType !== 'mouse') {
        stop();
        return;
      }
      const max = maxScroll();
      if (max <= 0) {
        stop();
        return;
      }
      const rect = scroller.getBoundingClientRect();
      const raw = Number(event[pointerCoord] || 0);
      if (raw <= rect[startProp]) target = 0;
      else if (raw >= rect[startProp] + rect[lengthProp]) target = max;
      else {
        stop();
        return;
      }
      active = true;
      stopWhenSettled = true;
      scroller.classList.add('smart-scroll-active');
      schedule();
    };

    scroller.addEventListener('pointerenter', updateTarget, { passive: true });
    scroller.addEventListener('pointermove', updateTarget, { passive: true });
    scroller.addEventListener('pointerleave', glideToExitEdge, { passive: true });
    scroller.addEventListener('pointercancel', stop, { passive: true });
    return () => {
      stop();
      scroller.removeEventListener('pointerenter', updateTarget);
      scroller.removeEventListener('pointermove', updateTarget);
      scroller.removeEventListener('pointerleave', glideToExitEdge);
      scroller.removeEventListener('pointercancel', stop);
    };
  }

  function installWheelHorizontalScroll({ scroller, enabled = true, speed = 1 } = {}){
    if (!scroller || !enabled) return () => {};
    const onWheel = (event) => {
      const max = Math.max(0, Number(scroller.scrollWidth || 0) - Number(scroller.clientWidth || 0));
      if (max <= 0) return;
      const delta = Math.abs(Number(event.deltaX || 0)) > Math.abs(Number(event.deltaY || 0))
        ? Number(event.deltaX || 0)
        : Number(event.deltaY || 0);
      if (!delta) return;
      event.preventDefault();
      scroller.scrollLeft = Math.max(0, Math.min(max, Number(scroller.scrollLeft || 0) + (delta * Number(speed || 1))));
    };
    scroller.addEventListener('wheel', onWheel, { passive: false });
    return () => scroller.removeEventListener('wheel', onWheel);
  }

  function hydrateTravelLabels(container, enabled){
    if (!enabled || !root.google?.maps?.DistanceMatrixService || !container) return;
    const state = container.__psvOptions || {};
    const nodes = Array.from(container.querySelectorAll('.psv-travel[data-travel-key]'));
    const pending = nodes.filter((node) => !travelCache.has(node.dataset.travelKey));
    const service = new root.google.maps.DistanceMatrixService();
    pending.slice(0, 16).forEach((node) => {
      const key = node.dataset.travelKey;
      service.getDistanceMatrix({
        origins: [node.dataset.origin],
        destinations: [node.dataset.destination],
        travelMode: root.google.maps.TravelMode.DRIVING,
      }, (response, status) => {
        const seconds = response?.rows?.[0]?.elements?.[0]?.duration?.value;
        if (status === 'OK' && Number.isFinite(seconds)) {
          travelCache.set(key, Math.max(1, Math.ceil(seconds / 60)));
          state?.onTravelTimeResolved?.({
            key,
            origin: node.dataset.origin || '',
            destination: node.dataset.destination || '',
            minutes: travelCache.get(key),
          });
          rerenderWithScroll(container);
        }
      });
    });
  }

  function rerenderWithScroll(container){
    const state = container?.__psvOptions;
    if (!container || !state) return;
    if (container.__psvRerenderQueued) return;
    container.__psvRerenderQueued = true;
    requestAnimationFrame(() => {
      const scroll = container.querySelector('.psv-scroll,.prs-resource-scroll');
      const left = scroll?.scrollLeft || 0;
      const top = scroll?.scrollTop || 0;
      container.__psvRerenderQueued = false;
      (container.__psvRenderer || renderDailyTeam)(container, state);
      const next = container.querySelector('.psv-scroll,.prs-resource-scroll');
      if (next) {
        next.scrollLeft = left;
        next.scrollTop = top;
      }
    });
  }

  function renderDailyTeam(container, options = {}){
    injectCss();
    if (container.__psvOutsideHandler) {
      document.removeEventListener('click', container.__psvOutsideHandler);
      container.__psvOutsideHandler = null;
    }
    if (container.__psvSmartScrollCleanup) {
      container.__psvSmartScrollCleanup();
      container.__psvSmartScrollCleanup = null;
    }
    if (container.__psvWheelHorizontalCleanup) {
      container.__psvWheelHorizontalCleanup();
      container.__psvWheelHorizontalCleanup = null;
    }
    const Scheduling = options.Scheduling || root.PlatformScheduling;
    const showToolbar = options.showToolbar !== false;
    if (!container || !Scheduling) return;
    const config = options.config || {};
    seedTravelCache(options.travelTimeCache || options.travelTimes || {});
    const eventTypeId = options.eventTypeId || 'sales_appointment';
    const eventType = options.eventType || config.event_types?.[eventTypeId] || {};
    const roleIds = [...new Set([...(eventType.required_role_ids || []), ...(eventType.allowed_role_ids || []), ...(eventType.role_ids || []), 'sales_appointments'])];
    const availabilityUsers = (options.users || []).filter((user) => roleIds.some((roleId) => Scheduling.userHasRole(user, roleId)) && user.status !== 'disabled');
    const resources = Array.isArray(options.resources) && options.resources.length
      ? options.resources.filter((resource) => resource?.id && resource.status !== 'disabled')
      : availabilityUsers;
    const projects = options.projects || [];
    const date = new Date(options.date || Date.now());
    date.setHours(0,0,0,0);
    const dateValue = localDate(date);
    const duration = Number(eventType.duration_minutes || options.durationMinutes || 60);
    const slotMinutes = Number(eventType.slot_minutes || config?.availability?.sales_appointment_slot_minutes || options.slotMinutes || 30);
    const bufferMinutes = Number(eventType.buffer_minutes ?? config?.availability?.sales_appointment_buffer_minutes ?? options.bufferMinutes ?? 30);
    const span = Math.max(1, Math.ceil(duration / Math.max(1, slotMinutes)));
    const windowForDay = typeof options.windowForDate === 'function'
      ? options.windowForDate(dateValue)
      : { start: options.workdayStart || '08:00', end: options.workdayEnd || '18:00' };
    const times = [];
    const startMinute = minutes(windowForDay.start || '08:00');
    const endMinute = minutes(windowForDay.end || '18:00');
    const dayDisabled = !!windowForDay.disabled || endMinute <= startMinute;
    const placementActive = !!options.placementProject;
    if (!dayDisabled) {
      for (let m = startMinute; m < endMinute; m += slotMinutes) times.push({ time: timeString(m), overflow: false });
      for (let i = 0; i < Math.max(0, span - 1); i += 1) times.push({ time: timeString(endMinute + i * slotMinutes), overflow: true });
    }
    const apptHeight = 46;
    const apptGap = 6;
    const rowHeightForStack = (count) => 10 + (Math.max(1, count) * apptHeight) + (Math.max(0, count - 1) * apptGap);
    const eventSlotPlacement = (event) => dailyEventSlotPlacement(eventStart(Scheduling, event), startMinute, slotMinutes);
    const unassignedVisualCache = new Map();
    const canUnassignedAppointmentCoverSlot = (slotStart, lockedStart = null, lockActive = false) => {
      const slotMs = Math.max(1, slotMinutes) * 60000;
      const slotEnd = new Date(slotStart.getTime() + slotMs);
      const key = `${slotStart.toISOString()}::${lockActive ? lockedStart?.toISOString?.() || '' : 'free'}`;
      if (unassignedVisualCache.has(key)) return unassignedVisualCache.get(key);
      const result = times.some((candidateSlot) => {
        if (candidateSlot.overflow) return false;
        const candidateStart = new Date(`${dateValue}T${candidateSlot.time}:00`);
        const candidateEnd = new Date(candidateStart.getTime() + duration * 60000);
        if (candidateStart.getTime() >= slotEnd.getTime() || candidateEnd.getTime() <= slotStart.getTime()) return false;
        if (lockActive && !sameSlot(candidateStart, lockedStart)) return false;
        return Scheduling.availabilityForEventType({
          users:availabilityUsers,
          projects,
          eventType,
          eventTypeId,
          start: candidateStart,
          durationMinutes: duration,
          excludeEventId: options.assignmentEventId || ''
        }).hasAvailability;
      });
      unassignedVisualCache.set(key, result);
      return result;
    };
    const resourceIdForItem = typeof options.resourceIdForItem === 'function'
      ? options.resourceIdForItem
      : (event) => eventUserIds(event)[0] || '';
    const allDateEvents = eventsForDate(Scheduling, projects, dateValue, null, options.events);
    const resourceEventsForDate = (resourceId = '') => allDateEvents.filter((event) => String(resourceIdForItem(event) || '') === String(resourceId || ''));
    const unassignedRows = options.includeUnassigned === false ? [] : [{
      ...unassignedPlacementRow(Scheduling, projects, dateValue),
      laneEvents:allDateEvents.filter((event) => !String(resourceIdForItem(event) || ''))
    }];
    const rows = [...unassignedRows, ...resources];
    if (!resources.length) {
      container.innerHTML = `<div class="psv-empty"><i class="fas fa-user-slash"></i>${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_6a7fa493544c6c"," No eligible assignees are available.") ?? " No eligible assignees are available.")}</div>`;
      return;
    }
    container.__psvOptions = { ...options, Scheduling, config, users:availabilityUsers, resources, projects, eventType, eventTypeId, duration, slotMinutes };
    const toolbarHtml = `
      <div class="psv-toolbar">
        <div class="psv-nav">
          <button type="button" data-psv-nav="-1"><i class="fas fa-chevron-left"></i></button>
          <button type="button" data-psv-nav="1"><i class="fas fa-chevron-right"></i></button>
          <div class="psv-range">${String(esc(date.toLocaleDateString([], { weekday:'long', month:'long', day:'numeric' })))}</div>
        </div>
        <div class="psv-toolbar-right">
          ${String(typeof options.onLockTimeToggle === 'function' ? `<button type="button" class="psv-lock-toggle ${options.lockTime ? 'active' : ''}" data-psv-lock><span class="dot"></span>${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_6af109c4fd5ab7"," Lock appointment time") ?? " Lock appointment time")}</button>` : '')}
          ${String(typeof options.onSmartScrollToggle === 'function' ? `<button type="button" class="psv-smart-toggle ${options.smartScroll !== false ? 'active' : ''}" data-psv-smart-scroll><span class="dot"></span>${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_87d3f1a9ae9c3e"," Smart scroll") ?? " Smart scroll")}</button>` : '')}
          <button type="button" class="psv-travel-toggle ${String(options.liveTravel ? 'active' : '')}" data-psv-live><span class="dot"></span>${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_821a653a1f79f2"," Live travel time") ?? " Live travel time")}</button>
          <span class="psv-pill"><i class="fas fa-table-cells"></i>${String(esc(options.modeLabel || 'Daily team view'))}</span>
        </div>
      </div>
    `;
    if (dayDisabled) {
      container.innerHTML = `<div class="psv-wrap ${showToolbar ? '' : 'no-toolbar'}">${showToolbar ? toolbarHtml : ''}<div class="psv-empty"><i class="fas fa-calendar-xmark"></i> ${esc(windowForDay.message || 'No slots available for this day.')}</div></div>`;
      container.querySelectorAll('[data-psv-nav]').forEach((btn) => btn.addEventListener('click', () => options.onNavigate?.(Number(btn.dataset.psvNav || 0))));
      container.querySelector('[data-psv-lock]')?.addEventListener('click', () => options.onLockTimeToggle?.(!options.lockTime));
      container.querySelector('[data-psv-smart-scroll]')?.addEventListener('click', () => options.onSmartScrollToggle?.(options.smartScroll === false));
      container.querySelector('[data-psv-live]')?.addEventListener('click', () => options.onLiveTravelToggle?.(!options.liveTravel));
      return;
    }
    const rowViews = rows.map((user, rowIndex) => {
      const rowEvents = user.unassigned ? (user.laneEvents || []) : resourceEventsForDate(user.id);
      const maxStack = maxConcurrentStack(rowEvents, Scheduling);
      const rowDraft = placementActive && options.draft?.start && (
        (user.unassigned && !options.draft.user?.id) ||
        (!user.unassigned && clean(options.draft.user?.id || '') === clean(user.id || ''))
      );
      const rowDraftStack = rowDraft
        ? overlapStackIndex({ events: rowEvents, Scheduling, start: options.draft.start, duration, excludeEventId: options.assignmentEventId || '' }) + 1
        : 0;
      const unassignedPlacementCapacity = placementActive && user.unassigned && rowEvents.length && maxStack < resources.length
        ? maxStack + 1
        : maxStack;
      const rowStackCapacity = Math.max(unassignedPlacementCapacity, rowDraftStack);
      const rowHeight = rowHeightForStack(rowStackCapacity);
      const personHtml = resourceLabelHtml({
        className: `psv-person ${user.unassigned ? 'unassigned' : ''}`,
        rowIndex,
        name: user.name || user.email || '',
        sublabel: '',
        actionAttr: (!user.unassigned && typeof options.onResourceSettings === 'function') ? `data-psv-resource-settings="${esc(user.id || '')}"` : '',
        actionLabel: `Open profile for ${user.name || user.email || 'salesperson'}`,
        actionIcon: 'fa-user',
        style: `--psv-row-height:${rowHeight}px`
      });
      const slotsHtml = times.map((timeSlot, slotIndex) => {
              const { time } = timeSlot;
              const start = new Date(`${dateValue}T${time}:00`);
              const assignmentEventId = clean(options.assignmentEventId || '');
              const blockingRowEvents = assignmentEventId
                ? rowEvents.filter((event) => clean(event.id || '') !== assignmentEventId)
                : rowEvents;
              const blockers = !placementActive || user.unassigned ? [] : rowBlockers({ events: blockingRowEvents, slotMinutes, duration, currentAddress: options.placementProject?.address || '', Scheduling, liveTravel: options.liveTravel, bufferMinutes });
              const intervals = [
                ...blockingRowEvents.map((event) => ({ start: eventStart(Scheduling, event), end: eventEnd(Scheduling, event) })),
                ...blockers,
              ];
              const lockedStart = options.lockPlacementStart ? new Date(options.lockPlacementStart) : null;
              const lockedEnd = options.lockPlacementEnd ? new Date(options.lockPlacementEnd) : null;
              const lockActive = lockedStart && Number.isFinite(lockedStart.getTime());
              const lockEndValue = lockedEnd && Number.isFinite(lockedEnd.getTime())
                ? lockedEnd
                : (lockActive ? new Date(lockedStart.getTime() + duration * 60000) : null);
              const slotEnd = new Date(start.getTime() + slotMinutes * 60000);
              const overlapsLockedWindow = !lockActive || (slotEnd.getTime() > lockedStart.getTime() && start.getTime() < lockEndValue.getTime());
              const matchesLockedStart = !lockActive || sameSlot(start, lockedStart);
              const available = !placementActive ? !timeSlot.overflow : (!timeSlot.overflow && overlapsLockedWindow && matchesLockedStart && !(lockActive && user.unassigned) && (user.unassigned
                ? Scheduling.availabilityForEventType({ users:availabilityUsers, projects, eventType, eventTypeId, start, durationMinutes: duration, excludeEventId: options.assignmentEventId || '' }).hasAvailability
                : !proposedOverlaps(start, duration, intervals)));
              const slotEvents = user.unassigned ? [] : rowEvents.filter((event) => eventSlotPlacement(event).time === time);
              const unassignedDraftMatch = user.unassigned && options.draft?.start && !options.draft.user?.id && sameSlot(options.draft.start, start);
              const assignedDraftMatch = !user.unassigned && options.draft && sameSlot(options.draft.start, start) && clean(options.draft.user?.id || '') === clean(user.id || '');
              const draft = (unassignedDraftMatch || assignedDraftMatch)
                ? { start_at: start.toISOString(), duration_minutes: duration, customer_name: options.placementProject?.customer_name, project_title: options.placementProject?.title, project_address: options.placementProject?.address }
                : null;
              const disabled = options.readOnly || (placementActive && !available);
              const blocker = user.unassigned ? null : blockerAtSlot(blockers, start, slotMinutes);
              const travel = blockerHtml(blocker, slotMinutes);
              const unassignedSlotEvents = user.unassigned ? rowEvents.filter((event) => eventSlotPlacement(event).time === time) : [];
              const visibleSlotEvents = [...slotEvents, ...unassignedSlotEvents];
              const candidateStackIndex = placementActive && user.unassigned
                ? overlapStackIndex({ events: rowEvents, Scheduling, start, duration, excludeEventId: options.assignmentEventId || '' })
                : visibleSlotEvents.length;
              const draftStackIndex = draft ? candidateStackIndex : visibleSlotEvents.length;
              const hoverStackCount = draft ? draftStackIndex : candidateStackIndex;
              const unassignedTrueBlocked = placementActive
                && user.unassigned
                && !timeSlot.overflow
                && !canUnassignedAppointmentCoverSlot(start, lockedStart, lockActive);
              const showUnavailable = placementActive && !available;
              return `<button type="button" class="psv-slot ${user.unassigned ? 'unassigned' : ''} ${timeSlot.overflow ? 'overflow' : ''} ${lockActive && placementActive && !overlapsLockedWindow ? 'locked-out' : ''} ${showUnavailable ? 'unavailable' : ''} ${showUnavailable ? 'not-placeable' : ''} ${unassignedTrueBlocked ? 'true-blocked' : ''} ${draft ? 'has-draft' : ''}" style="grid-row:${rowIndex + 2};grid-column:${slotIndex + 2};--span:${span};--slot-stack-count:${hoverStackCount};--psv-row-height:${rowHeight}px" data-psv-start="${esc(start.toISOString())}" data-psv-user="${esc(user.id || '')}" data-psv-lane="${esc(user.laneIndex ?? '')}" ${disabled ? 'aria-disabled="true"' : ''}>${travel}${visibleSlotEvents.map((event, stackIndex) => {
                const project = projects.find((p) => p.id === event.project_id);
                const selected = !!options.selectedEventId && String(options.selectedEventId) === String(event.id || '');
                const moving = !!options.assignmentEventId && String(options.assignmentEventId) === String(event.id || '');
                const menuHtml = selected && typeof options.eventMenuHtml === 'function' ? options.eventMenuHtml({ event, project }) : '';
                const foreign = !!options.focusProjectId && String(event.project_id || '') !== String(options.focusProjectId);
                return apptHtml({ event, project, Scheduling, slotMinutes, selected, moving, menuHtml, stackIndex, foreign, slotOffset:eventSlotPlacement(event).offset });
              }).join('')}${draft ? apptHtml({ event: draft, project: options.placementProject, Scheduling, slotMinutes, draft: true, confirmable: typeof options.onDraftConfirm === 'function', stackIndex: draftStackIndex }) : ''}</button>`;
            }).join('');
      return { personHtml, slotsHtml, rowHeight };
    });
    const rowTemplate = rowViews.map((row) => `${row.rowHeight}px`).join(' ');
    container.innerHTML = resourceGridHtml({
      wrapClass: `psv-wrap ${placementActive ? 'placement-active' : ''} ${showToolbar ? '' : 'no-toolbar'}`,
      showToolbar,
      toolbarHtml,
      surfaceClass: 'psv-surface',
      scrollClass: 'psv-scroll',
      gridClass: 'psv-grid psv-resource-grid',
      gridStyle: `--slot-count:${times.length};--psv-resources:${rows.length};--psv-row-template:${esc(rowTemplate)}`,
      cornerClass: 'psv-person psv-person-head',
      cornerLabel: options.resourceHeader || 'Salesperson',
      headersHtml: times.map((slot, index) => { const [clock, meridiem] = displayTime(slot.time).split(/\s+/); return `<div class="psv-hour ${slot.overflow ? 'overflow' : ''}" style="grid-row:1;grid-column:${index + 2}"><span>${esc(clock)}</span>${meridiem ? `<small>${esc(meridiem)}</small>` : ''}</div>`; }).join(''),
      rowsHtml: `${rowViews.map((row) => row.personHtml).join('')}${rowViews.map((row) => row.slotsHtml).join('')}`
    });
    const rightScroller = container.querySelector('.psv-scroll');
    const grid = container.querySelector('.psv-grid');
    container.__psvSmartScrollCleanup = installPointerSmartScroll({
      scroller: rightScroller,
      content: grid,
      itemSelector: '.psv-hour',
      axis: 'x',
      deadZoneItems: options.smartScrollDeadZoneItems ?? 1,
      smoothing: options.smartScrollSmoothing ?? 0.24,
      enabled: options.smartScroll !== false
    });
    container.__psvWheelHorizontalCleanup = installWheelHorizontalScroll({
      scroller: rightScroller,
      enabled: placementActive && options.smartScroll === false
    });
    container.querySelectorAll('[data-psv-nav]').forEach((btn) => btn.addEventListener('click', () => options.onNavigate?.(Number(btn.dataset.psvNav || 0))));
    container.querySelector('[data-psv-lock]')?.addEventListener('click', () => options.onLockTimeToggle?.(!options.lockTime));
    container.querySelector('[data-psv-smart-scroll]')?.addEventListener('click', () => options.onSmartScrollToggle?.(options.smartScroll === false));
    container.querySelector('[data-psv-live]')?.addEventListener('click', () => options.onLiveTravelToggle?.(!options.liveTravel));
    container.querySelectorAll('[data-psv-resource-settings]').forEach((btn) => btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const user = resources.find((item) => String(item.id || '') === String(btn.dataset.psvResourceSettings || ''));
      if (user) options.onResourceSettings?.(user, { element: btn });
    }));
    container.querySelectorAll('.psv-appt[data-psv-event-id]').forEach((node) => node.addEventListener('click', (event) => {
      if (node.classList.contains('draft')) return;
      event.preventDefault();
      event.stopPropagation();
      const item = eventsForDate(Scheduling, projects, dateValue, null, options.events).find((entry) => String(entry.id || '') === String(node.dataset.psvEventId || ''));
      const project = projects.find((entry) => String(entry.id || '') === String(node.dataset.psvProjectId || '')) || null;
      const allowedIds = new Set((options.interactiveEventIds || []).map((id) => String(id)));
      if (allowedIds.size && !allowedIds.has(String(item?.id || ''))) return;
      options.onEventClick?.({ event: item, project, element: node });
    }));
    container.querySelectorAll('[data-psv-event-action]').forEach((node) => node.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const appt = node.closest('.psv-appt');
      const item = eventsForDate(Scheduling, projects, dateValue, null, options.events).find((entry) => String(entry.id || '') === String(appt?.dataset.psvEventId || ''));
      const project = projects.find((entry) => String(entry.id || '') === String(appt?.dataset.psvProjectId || '')) || null;
      options.onEventAction?.(node.dataset.psvEventAction || '', { event: item, project, element: appt });
    }));
    container.querySelectorAll('[data-psv-start]').forEach((btn) => btn.addEventListener('click', () => {
      if (btn.classList.contains('unavailable') || btn.getAttribute('aria-disabled') === 'true') return;
      const user = resources.find((item) => item.id === btn.dataset.psvUser) || null;
      const start = new Date(btn.dataset.psvStart);
      const laneIndex = btn.dataset.psvLane === '' ? null : Number(btn.dataset.psvLane);
      const sameDraft = options.draft?.start
        && sameSlot(options.draft.start, start)
        && clean(options.draft.user?.id || '') === clean(user?.id || '');
      options.onDraftChange?.(sameDraft ? null : { start, user, laneIndex });
    }));
    container.querySelectorAll('[data-psv-draft-confirm]').forEach((control) => {
      bindDraftConfirm(control, () => options.draft || null, options.onDraftConfirm);
    });
    container.__psvOutsideHandler = (event) => {
      if (!container.contains(event.target)) {
        const hadMenu = !!container.querySelector('.psv-event-menu,.psv-appt.open');
        container.querySelectorAll('.psv-event-menu').forEach((node) => node.remove());
        container.querySelectorAll('.psv-appt.open').forEach((node) => node.classList.remove('open'));
        if (hadMenu) options.onEventMenuClose?.();
        return;
      }
      if (event.target.closest('.psv-event-menu,.psv-appt')) return;
      const hadMenu = !!container.querySelector('.psv-event-menu,.psv-appt.open');
      container.querySelectorAll('.psv-event-menu').forEach((node) => node.remove());
      container.querySelectorAll('.psv-appt.open').forEach((node) => node.classList.remove('open'));
      if (hadMenu) options.onEventMenuClose?.();
    };
    document.addEventListener('click', container.__psvOutsideHandler);
    hydrateTravelLabels(container, !!options.liveTravel);
  }

  function updateDraft(container, draft){
    const state = container?.__psvOptions;
    if (!container || !state) return false;
    container.querySelectorAll('.psv-appt.draft').forEach((node) => node.remove());
    container.querySelectorAll('.psv-slot[data-psv-start]').forEach((slot) => {
      slot.classList.remove('has-draft');
      slot.style.setProperty('--slot-stack-count', String(slot.querySelectorAll('.psv-appt:not(.draft)').length));
    });
    if (!draft?.start) return true;
    const startIso = new Date(draft.start).toISOString();
    const userId = clean(draft.user?.id || '');
    const target = Array.from(container.querySelectorAll('.psv-slot[data-psv-start]')).find((slot) => {
      if (Math.abs(new Date(slot.dataset.psvStart).getTime() - new Date(startIso).getTime()) >= 1000) return false;
      if (clean(slot.dataset.psvUser || '') !== userId) return false;
      return true;
    });
    if (!target) return false;
    const dateValue = localDate(draft.start);
    const rowEvents = userId
      ? eventsForDate(state.Scheduling, state.projects || [], dateValue, userId, state.events)
      : eventsForDate(state.Scheduling, state.projects || [], dateValue, null, state.events).filter((event) => !eventUserIds(event).length);
    const stackIndex = overlapStackIndex({
      events: rowEvents,
      Scheduling: state.Scheduling,
      start: draft.start,
      duration: state.duration,
      excludeEventId: state.assignmentEventId || ''
    });
    target.style.setProperty('--slot-stack-count', String(stackIndex + 1));
    target.insertAdjacentHTML('beforeend', draftHtml({
      draft,
      placementProject: state.placementProject,
      Scheduling: state.Scheduling,
      slotMinutes: state.slotMinutes,
      duration: state.duration,
      confirmable: typeof state.onDraftConfirm === 'function',
      stackIndex,
    }));
    bindDraftConfirm(target.querySelector('[data-psv-draft-confirm]'), draft, state.onDraftConfirm);
    target.classList.add('has-draft');
    return true;
  }

  function addDays(date, days){
    const d = new Date(date);
    d.setDate(d.getDate() + Number(days || 0));
    return d;
  }

  function startOfWeek(date){
    const d = new Date(date);
    d.setHours(0,0,0,0);
    d.setDate(d.getDate() - d.getDay());
    return d;
  }

  function startOfDay(date){
    const d = new Date(date);
    d.setHours(0,0,0,0);
    return d;
  }

  /* An item's title without its project's name: "Roof replacement — Hughes"
   * reads "Roof replacement" on a page that is that project (the host names
   * it in __project_names). Only a trailing name of that project is
   * dropped; any other title, and other projects' items, read as written. */
  function titleWithoutProject(item = {}){
    const title = clean(item.title || item.event_title);
    const match = title.match(/^(.+?)\s+[—–-]\s+([^—–]+)$/);
    if (!match || !Array.isArray(item.__project_names)) return title;
    const names = item.__project_names.map((name) => clean(name).toLowerCase()).filter(Boolean);
    const words = new Set(names.flatMap((name) => [name, ...name.split(/[\s,—–-]+/).filter((word) => word.length > 1)]));
    return words.has(match[2].trim().toLowerCase()) ? match[1].trim() : title;
  }

  /* How many days a date-granular item runs (its whole range, not the part
   * a week row shows); 0 for a timed item. */
  function itemDayCount(item = {}, range = null){
    if (item.all_day === false || item.schedule_granularity === 'time') return 0;
    const start = eventStart(root.PlatformScheduling, item) || (range?.start ? new Date(range.start) : null);
    const end = eventEnd(root.PlatformScheduling, item) || (range?.end ? new Date(range.end) : null);
    if (!start || !end || !Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return 0;
    return Math.max(1, Math.round((startOfDay(end) - startOfDay(start)) / 86400000) || 1);
  }
  function dayCountLabel(count){
    return Number(count) === 1 ? (globalThis.PlatformLanguage?.text("platform-schedule-view","m_8441977801a24a","1 day") ?? "1 day") : ((v1) => globalThis.PlatformLanguage?.text("platform-schedule-view","m_fae5f7b0e82d12",`${v1} days`,{v1}) ?? `${v1} days`)(count);
  }

  /* The day-count pill's menu: pick how many days the item runs. One menu at
   * a time; it closes on a pick, Escape, a press outside or a scroll. */
  let openDaysMenuState = null;
  function closeDaysMenu(){
    const state = openDaysMenuState;
    openDaysMenuState = null;
    if (!state) return;
    state.abort.abort();
    state.anchor?.setAttribute?.('aria-expanded', 'false');
    // It leaves the way it came.
    state.menu.inert = true;
    const leaving = menuMotion(state.menu, true);
    if (leaving) leaving.onfinish = leaving.oncancel = () => state.menu.remove(); else state.menu.remove();
  }
  /* A small menu opens and closes with the same short movement; null when nothing should move. */
  function menuMotion(menu, leaving = false){
    if (typeof menu.animate !== 'function' || root.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return null;
    const frames = [{ opacity:0, transform:'translateY(-4px) scale(.98)' }, { opacity:1, transform:'none' }];
    return menu.animate(leaving ? frames.reverse() : frames, { duration:leaving ? 120 : 160, easing:'cubic-bezier(.2,.8,.2,1)', fill:leaving ? 'forwards' : 'none' });
  }
  function openDaysMenu(anchor, current, onPick){
    if (openDaysMenuState?.anchor === anchor) { closeDaysMenu(); return; }
    closeDaysMenu();
    const doc = anchor.ownerDocument || document;
    const menu = doc.createElement('div');
    menu.className = 'prs-days-menu';
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("platform-schedule-view","m_a7e16b714f986f","How many days") ?? "How many days"));
    const counts = Array.from(new Set([1, 2, 3, 4, 5, 6, 7, 10, 14, Number(current) || 1])).sort((a, b) => a - b);
    menu.innerHTML = counts.map((count) => `<button type="button" role="option" class="prs-days-option${count === Number(current) ? ' is-current' : ''}" data-prs-days-option="${count}" aria-selected="${count === Number(current) ? 'true' : 'false'}">${esc(dayCountLabel(count))}</button>`).join('');
    const view = doc.defaultView || window;
    // The menu lives on body, whose font is not the app's (GP-492): take the pill's own font.
    menu.style.fontFamily = view.getComputedStyle(anchor).fontFamily;
    doc.body.appendChild(menu);
    const box = anchor.getBoundingClientRect();
    const width = menu.offsetWidth, height = menu.offsetHeight;
    menu.style.left = `${Math.max(6, Math.min(box.left, view.innerWidth - width - 6))}px`;
    menu.style.top = `${box.bottom + 4 + height > view.innerHeight - 6 ? Math.max(6, box.top - height - 4) : box.bottom + 4}px`;
    anchor.setAttribute('aria-expanded', 'true');
    menuMotion(menu);
    const abort = new AbortController();
    openDaysMenuState = { menu, anchor, abort };
    menu.addEventListener('click', (event) => {
      const option = event.target.closest('[data-prs-days-option]');
      if (!option) return;
      event.preventDefault();
      event.stopPropagation();
      const count = Number(option.dataset.prsDaysOption);
      closeDaysMenu();
      if (count !== Number(current)) onPick(count);
    }, { signal:abort.signal });
    doc.addEventListener('pointerdown', (event) => {
      if (!menu.contains(event.target) && !anchor.contains(event.target)) closeDaysMenu();
    }, { capture:true, signal:abort.signal });
    doc.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeDaysMenu();
      anchor.focus?.();
    }, { capture:true, signal:abort.signal });
    doc.addEventListener('scroll', (event) => { if (!menu.contains(event.target)) closeDaysMenu(); }, { capture:true, signal:abort.signal });
    (menu.querySelector('.is-current') || menu.querySelector('button'))?.focus?.({ preventScroll:true });
  }

  function dateKey(date){
    const d = new Date(date);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }

  function dayTemporalClass(day){
    const key = dateKey(day);
    const today = dateKey(new Date());
    if (key === today) return 'today';
    return key < today ? 'past' : '';
  }

  function dateAt(dateValue, time = '00:00'){
    return new Date(`${dateValue}T${time}:00`);
  }

  function clampRange(start, end){
    const s = new Date(start);
    const e = new Date(end);
    if (!Number.isFinite(s.getTime())) return null;
    if (!Number.isFinite(e.getTime()) || e <= s) return { start: s, end: addDays(s, 1) };
    return { start: s, end: e };
  }


  function dayDiff(a, b){
    return Math.round((dateAt(dateKey(b), '00:00').getTime() - dateAt(dateKey(a), '00:00').getTime()) / 86400000);
  }

  function formatRange(start, end, allDay, { timeOnly = false } = {}){
    if (allDay) {
      const endDisplay = addDays(end, -1);
      if (dateKey(start) === dateKey(endDisplay)) return start.toLocaleDateString([], { month:'short', day:'numeric' });
      return `${start.toLocaleDateString([], { month:'short', day:'numeric' })} - ${endDisplay.toLocaleDateString([], { month:'short', day:'numeric' })}`;
    }
    const spansDays = dateKey(start) !== dateKey(new Date(end.getTime() - 1));
    if (spansDays) return `${start.toLocaleString([], { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' })} - ${end.toLocaleString([], { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' })}`;
    if (timeOnly) return `${start.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' })} - ${end.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' })}`;
    return `${start.toLocaleString([], { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' })} - ${end.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' })}`;
  }

  /* The first crew-role assignee in an item's resource_refs, or null. */
  function primaryAssignee(item = {}){
    const Scheduling = root.PlatformScheduling;
    if (typeof Scheduling?.eventPrimaryAssignee !== 'function') return null;
    try { return Scheduling.eventPrimaryAssignee(item) || null; } catch { return null; }
  }

  /* Display names of every crew / team / person on an item, primary first
   * (the host's own label leads when it names one of them). */
  function assigneeNames(item = {}, hostLabel = ''){
    let set = null;
    try { set = root.PlatformScheduling?.eventWorkAssignees?.(item) || null; } catch { set = null; }
    if (!set) return hostLabel ? [hostLabel] : [];
    const entries = [...(set.crews || []), ...(set.people || [])]
      .map((entry) => clean(entry?.name) || clean(entry?.id))
      .filter(Boolean)
      .filter((name, index, list) => list.indexOf(name) === index);
    if (entries.length <= 1) return hostLabel ? [hostLabel] : entries;
    const lead = entries.indexOf(hostLabel);
    if (lead > 0) entries.unshift(...entries.splice(lead, 1));
    return entries;
  }

  function chipTooltipText(item = {}, range = {}, allDay = false, { locked = false, continuation = false, assignees = [] } = {}){
    const start = new Date(item.__start || item.start_at || item.start || range.start);
    const end = new Date(item.__end || item.end_at || item.end || range.end);
    const fullStart = Number.isFinite(start.getTime()) ? start : new Date(range.start);
    const fullEnd = Number.isFinite(end.getTime()) && end > fullStart ? end : new Date(range.end);
    const title = clean(item.title || item.event_title) || (isMaterialDeliveryEvent(item) ? materialDeliveryTitle(item) : 'New Event');
    const lines = [title];
    if (Number.isFinite(fullStart.getTime()) && Number.isFinite(fullEnd.getTime()) && fullEnd > fullStart) {
      lines.push(allDay
        ? formatRange(fullStart, fullEnd, true)
        : (dateKey(fullStart) === dateKey(new Date(fullEnd.getTime() - 1))
          ? `${fullStart.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' })}, ${formatRange(fullStart, fullEnd, false, { timeOnly:true })}`
          : formatRange(fullStart, fullEnd, false)));
    }
    const projectTitle = clean(item.project_title || item.project_name || item.customer_name);
    if (projectTitle && projectTitle !== title) lines.push(projectTitle);
    if (assignees.length > 1) lines.push(`Assigned: ${assignees.join(', ')}`);
    if (continuation) lines.push('Continues from an earlier day');
    if (locked) lines.push('Locked');
    return lines.join('\n');
  }

  /* ---- Who is on an event, and what is wrong with it ----
   * docs/architecture/schedule-events.md ("Roster and warnings"). Read from the
   * published `schedule-roster.events` export, which resolves the assignee
   * roster and its check on the server. The answer is derived: it is kept here,
   * keyed by event, and never written onto the event, so nothing saves it.
   * Chips draw an empty slot and fill it when the answer arrives; warnings
   * never block anything. */
  const ROSTER_TTL_MS = 60000;
  const ROSTER_BATCH = 200;
  const rosterConfig = { orgId:'' };
  const rosterCache = new Map();
  const rosterPending = new Map();
  const rosterDraftTimers = new Map();
  const rosterListeners = new Set();
  let rosterTimer = null;
  const rosterText = (key, fallback, vars) => globalThis.PlatformLanguage?.text?.('platform-schedule-view', key, fallback, vars) ?? fallback.replace(/\{(\w+)\}/g, (_, name) => String(vars?.[name] ?? ''));
  function rosterOrgId(){
    const cfg = root.Portal?.cfg || root.__APP || {};
    return clean(rosterConfig.orgId || cfg.userOrgId || cfg.orgId);
  }
  function rosterProjectId(item = {}){
    if (item.__roster_project_id !== undefined) return clean(item.__roster_project_id);
    if (item.floating_event === true || item.__floating === true) return '';
    return clean(item.project_id || item.project?.id || '');
  }
  function rosterHasAssignees(item = {}){
    const refs = Array.isArray(item.resource_refs) ? item.resource_refs : [];
    const assignee = refs.some((ref) => ['organization_user', 'resource_group', 'organization_connection', 'user', 'crew', 'team', 'group', 'person', 'subcontractor', 'connection'].includes(clean(ref?.kind).toLowerCase()));
    return assignee || (Array.isArray(item.assigned_user_ids) && item.assigned_user_ids.length > 0) || !!clean(item.assigned_user_id)
      || (Array.isArray(item.staffing_requirements) && item.staffing_requirements.length > 0);
  }
  function rosterKey(item = {}, draft = false){
    const id = clean(item.id || item.event_id || (draft ? '__draft' : ''));
    return id ? `${draft ? 'draft' : 'event'}|${rosterProjectId(item)}|${id}` : '';
  }
  /* What the answer depends on, so a moved or reassigned event is read again. */
  function rosterSignature(item = {}, range = null, draft = false){
    const refs = (Array.isArray(item.resource_refs) ? item.resource_refs : []).map((ref) => [clean(ref?.kind), clean(ref?.id), clean(ref?.op), clean(ref?.unit_id)]);
    const { start, end } = draft ? rosterDraftRange(item, range) : { start:clean(item.start_at || item.start), end:clean(item.end_at || item.end) };
    return JSON.stringify([start, end, clean(item.status), item.all_day, refs, item.assigned_user_ids || [], clean(item.assigned_user_id), (item.staffing_requirements || []).length, item.event_revision || 0, clean(item.parent_event_id)]);
  }
  function rosterHue(seed){
    let hash = 0;
    for (const char of String(seed || '')) hash = (hash * 31 + char.charCodeAt(0)) % 360;
    return hash;
  }
  function rosterInitials(name){
    const words = clean(name).split(/\s+/).filter(Boolean);
    if (!words.length) return '?';
    return (words[0][0] + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase();
  }
  function rosterDayLabel(date){
    const day = new Date(`${date}T12:00:00`);
    return Number.isFinite(day.getTime()) ? day.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' }) : date;
  }
  /* The faces of the people on the event, with the count, like People's stacks. */
  function rosterFacesHtml(value){
    const roster = value?.roster;
    if (!roster) return '';
    const people = Array.isArray(roster.people) ? roster.people : [];
    const parties = Array.isArray(roster.parties) ? roster.parties : [];
    const count = people.length + parties.length;
    if (!count) return '';
    const names = new Map([...people, ...parties].map((entry) => [entry.id, clean(entry.name) || clean(entry.id)]));
    const lines = [rosterText('roster_on_event', 'On this event: {names}', { names:[...names.values()].join(', ') })];
    const days = Array.isArray(roster.days) ? roster.days : [];
    if (days.length > 1 && days.some((day) => (day.person_ids || []).length + (day.party_ids || []).length !== count)) {
      days.slice(0, 14).forEach((day) => lines.push(`${rosterDayLabel(day.date)}: ${[...(day.person_ids || []), ...(day.party_ids || [])].map((id) => names.get(id) || id).join(', ') || rosterText('roster_nobody', 'nobody')}`));
    }
    const label = lines.join('\n');
    const faces = [...people.slice(0, 3).map((person) => `<span class="prs-roster-face" style="--prs-face-hue:${rosterHue(person.id)}" aria-hidden="true">${esc(rosterInitials(person.name))}</span>`),
      ...parties.slice(0, Math.max(0, 3 - people.length)).map((party) => `<span class="prs-roster-face party" aria-hidden="true">${esc(rosterInitials(party.name))}</span>`)].join('');
    return `<span class="prs-roster-faces" title="${esc(label)}" aria-label="${esc(label)}" data-prs-roster-faces="${count}"${count === 1 ? ' data-one' : ''}><i class="fas fa-user prs-roster-icon" aria-hidden="true"></i>${faces}<span class="prs-roster-count">${count}</span></span>`;
  }
  function rosterOpenWarnings(value){
    return (Array.isArray(value?.warnings) ? value.warnings : []).filter((warning) => warning && warning.accepted !== true);
  }
  /* A small badge; its tooltip lists the unmet staffing requirements and the conflicts. */
  function rosterWarningHtml(value){
    const warnings = rosterOpenWarnings(value);
    if (!warnings.length) return '';
    // Red is somebody in two places at once, or what the company refuses, as in Team and the Timeline; amber is something missing.
    const block = warnings.some((warning) => warning.mode === 'block' || ['double_booked', 'assignee_overlap'].includes(warning.kind));
    const label = [rosterText('roster_warning_count', warnings.length === 1 ? '1 warning' : '{count} warnings', { count:warnings.length }), ...warnings.map((warning) => `• ${clean(warning.message)}`)].join('\n');
    return `<span class="prs-roster-warning ${block ? 'block' : ''}" title="${esc(label)}" aria-label="${esc(label)}" data-prs-roster-warnings="${warnings.length}"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${warnings.length > 1 ? `<span class="prs-roster-warning-count">${warnings.length}</span>` : ''}</span>`;
  }
  /* `part`: 'badge', 'faces' or both. A chip may draw the badge beside its title and the faces on a line of their own. */
  function rosterInnerHtml(value, part = ''){
    if (!value) return '';
    return `${part === 'faces' ? '' : rosterWarningHtml(value)}${part === 'badge' ? '' : rosterFacesHtml(value)}`;
  }
  function rosterPatch(key){
    if (typeof document === 'undefined') return;
    const entry = rosterCache.get(key);
    document.querySelectorAll('[data-prs-roster-key]').forEach((node) => {
      if (node.getAttribute('data-prs-roster-key') === key) node.innerHTML = rosterInnerHtml(entry?.value, node.getAttribute('data-prs-roster-part') || '');
    });
    document.querySelectorAll('[data-prs-roster-preview]').forEach((node) => {
      if (node.getAttribute('data-prs-roster-preview') === key) rosterFillPreview(node, entry?.value);
    });
    rosterListeners.forEach((listener) => { try { listener(key, entry?.value || null); } catch (error) { console.warn('Roster listener failed.', error); } });
  }
  function rosterFillPreview(node, value){
    const warnings = rosterOpenWarnings(value);
    node.classList.toggle('block', warnings.some((warning) => warning.mode === 'block'));
    const first = warnings[0] ? clean(warnings[0].message) : '';
    const more = warnings.length > 1 ? ` ${rosterText('roster_more', '(+{count} more)', { count:warnings.length - 1 })}` : '';
    node.innerHTML = value ? `${rosterWarningHtml(value)}${warnings.length ? `<span class="prs-roster-preview-text" title="${esc(warnings.map((warning) => clean(warning.message)).join('\n'))}">${esc(first + more)}</span>` : ''}${rosterFacesHtml(value)}` : '';
  }
  function rosterRead(orgId, args){
    const api = root.PlatformAPI?.publication;
    if (!orgId || typeof api?.read !== 'function') return Promise.resolve(null);
    return Promise.resolve(api.read(orgId, { provider:'schedule-roster', export:'events', target:{ scope:'organization', organizationId:orgId }, args }))
      .then((result) => (result?.status === 'ready' ? result.value : (result?.events ? result : null)))
      .catch(() => null);
  }
  async function rosterFlush(){
    rosterTimer = null;
    const orgId = rosterOrgId();
    const batch = [...rosterPending.entries()].slice(0, ROSTER_BATCH);
    batch.forEach(([key]) => rosterPending.delete(key));
    if (rosterPending.size) rosterTimer = setTimeout(rosterFlush, 0);
    if (!batch.length) return;
    const value = await rosterRead(orgId, { events:batch.map(([, entry]) => (entry.project_id ? { project_id:entry.project_id, event_id:entry.event_id } : { event_id:entry.event_id })), include_children:false });
    const found = new Map((value?.events || []).map((entry) => [`event|${clean(entry.project_id)}|${clean(entry.event_id)}`, entry]));
    batch.forEach(([key, entry]) => {
      rosterCache.set(key, { sig:entry.sig, at:Date.now(), value:found.get(key) || null });
      rosterPatch(key);
    });
  }
  function rosterRequest(key, entry){
    rosterPending.set(key, entry);
    if (!rosterTimer) rosterTimer = setTimeout(rosterFlush, 40);
  }
  /* The answer for a draft being placed: the event as it would be saved. */
  /* A draft's range is its `start` / `end` (what the view draws), not a stored start_at it was copied from. */
  function rosterDraftRange(item = {}, range = null){
    const toIso = (value) => { if (value === undefined || value === null || value === '') return ''; const date = value instanceof Date ? value : new Date(value); return Number.isFinite(date.getTime()) ? date.toISOString() : ''; };
    return {
      start:toIso(item.start) || toIso(item.__start) || toIso(range?.start) || toIso(item.start_at),
      end:toIso(item.end) || toIso(item.__end) || toIso(range?.end) || toIso(item.end_at)
    };
  }
  function rosterDraftPayload(item = {}, range = null){
    const { start, end } = rosterDraftRange(item, range);
    // A draft of a saved event names that event, so the stored copy is replaced and not counted as other work.
    const event = { id:clean(item.event_id || item.id) || '__draft', start_at:start, end_at:end, status:clean(item.status) === 'unscheduled' || clean(item.status) === 'draft' ? 'scheduled' : (clean(item.status) || 'scheduled') };
    ['all_day', 'duration_minutes', 'title', 'resource_refs', 'assigned_user_ids', 'assigned_user_id', 'parent_event_id', 'placement', 'staffing_requirements', 'scope_piece_id', 'accepted_roster_warnings'].forEach((field) => {
      if (item[field] !== undefined && item[field] !== null && item[field] !== '') event[field] = item[field];
    });
    return event;
  }
  function rosterPreviewDraft(item = {}, range = null, { projectId } = {}){
    const key = rosterKey({ ...item, ...(projectId !== undefined ? { __roster_project_id:projectId } : {}) }, true);
    if (!key) return Promise.resolve(null);
    const sig = rosterSignature(item, range, true);
    const cached = rosterCache.get(key);
    if (cached && cached.sig === sig && Date.now() - cached.at < ROSTER_TTL_MS) return Promise.resolve(cached.value);
    const project = projectId !== undefined ? clean(projectId) : rosterProjectId(item);
    // The same draft asked again while its answer is on the way waits for that answer.
    const pending = rosterDraftTimers.get(key);
    if (pending && pending.sig === sig) return pending.promise;
    if (pending) { clearTimeout(pending.timer); pending.resolve(null); }
    const slot = { sig, timer:null, resolve:null, promise:null };
    slot.promise = new Promise((resolve) => {
      slot.resolve = resolve;
      // Dragging changes the draft often; ask once it rests.
      slot.timer = setTimeout(async () => {
        const value = await rosterRead(rosterOrgId(), { draft:{ ...(project ? { project_id:project } : {}), event:rosterDraftPayload(item, range) } });
        const answer = (value?.events || [])[0] || null;
        if (rosterDraftTimers.get(key) === slot) rosterDraftTimers.delete(key);
        rosterCache.set(key, { sig, at:Date.now(), value:answer });
        rosterPatch(key);
        resolve(answer);
      }, 250);
    });
    rosterDraftTimers.set(key, slot);
    return slot.promise;
  }
  /* The slot a chip draws. It is filled from what is known now and again when the answer arrives. */
  function rosterSlotHtml(item = {}, { draft = false, range = null, part = '' } = {}){
    if (!rosterHasAssignees(item) || !rosterOrgId()) return '';
    const key = rosterKey(item, draft);
    if (!key) return '';
    const sig = rosterSignature(item, range, draft);
    const cached = rosterCache.get(key);
    const fresh = cached && cached.sig === sig && Date.now() - cached.at < ROSTER_TTL_MS;
    if (!fresh) {
      if (draft) rosterPreviewDraft(item, range);
      else if (!rosterPending.has(key)) rosterRequest(key, { project_id:rosterProjectId(item), event_id:clean(item.id || item.event_id), sig });
    }
    // A stale answer stays visible until the new one arrives, so chips do not flicker.
    return `<span class="prs-roster ${part ? `prs-roster-part-${esc(part)}` : ''}" data-prs-roster-key="${esc(key)}"${part ? ` data-prs-roster-part="${esc(part)}"` : ''}>${cached ? rosterInnerHtml(cached.value, part) : ''}</span>`;
  }
  /* A placement banner's line: the draft's warnings, filled when the preview arrives. */
  function rosterPreviewSlotHtml(item = {}, { range = null, projectId } = {}){
    if (!rosterHasAssignees(item) || !rosterOrgId()) return '';
    const key = rosterKey({ ...item, ...(projectId !== undefined ? { __roster_project_id:projectId } : {}) }, true);
    if (!key) return '';
    rosterPreviewDraft(item, range, { projectId });
    return `<span class="prs-roster-preview" data-prs-roster-preview="${esc(key)}"></span>`;
  }
  const roster = {
    configure(options = {}){ if (options.orgId !== undefined) rosterConfig.orgId = clean(options.orgId); },
    /* Forget every answer, e.g. after the schedule was reloaded or saved. Chips on screen are read again on the next render. */
    invalidate(){ rosterCache.forEach((entry) => { entry.at = 0; }); },
    /* Something was saved: who else is on what is now worth asking again, for every chip on screen, without a redraw. */
    refresh(){
      rosterCache.forEach((entry, key) => {
        entry.at = 0;
        const [kind, project_id, event_id] = key.split('|');
        if (kind === 'event' && !rosterPending.has(key) && document.querySelector(`[data-prs-roster-key="${window.CSS?.escape ? CSS.escape(key) : key}"]`)) rosterRequest(key, { project_id, event_id, sig:entry.sig });
      });
    },
    get(item = {}, { draft = false } = {}){ return rosterCache.get(rosterKey(item, draft))?.value || null; },
    slotHtml:rosterSlotHtml,
    previewSlotHtml:rosterPreviewSlotHtml,
    preview:rosterPreviewDraft,
    facesHtml:rosterFacesHtml,
    warningHtml:rosterWarningHtml,
    onChange(listener){ if (typeof listener === 'function') rosterListeners.add(listener); return () => rosterListeners.delete(listener); }
  };

  // The period that replaced another slides in from the side it comes from
  // (direction 1: from the right) while fading up. The hour gutter stays put.
  // translate and opacity only, so it runs off the main thread on a phone.
  const PERIOD_SLIDE_MS = 260;
  const PERIOD_SLIDE_PX = 36;
  function slideInPeriod(surface, mode, direction){
    if (typeof surface?.animate !== 'function') return;
    if (root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
    const dx = `${direction * PERIOD_SLIDE_PX}px`;
    const timing = { duration:PERIOD_SLIDE_MS, easing:'cubic-bezier(.2,.75,.25,1)' };
    const moving = mode === 'month'
      ? surface.querySelectorAll(':scope > .prs-month > :not(.prs-month-head-row)')
      : surface.querySelectorAll('.prs-time-header-grid,.prs-time-body,.prs-all-day-grid > :not(.prs-all-day-label-cell)');
    moving.forEach((node) => node.animate([{ translate:`${dx} 0`, opacity:.35 }, { translate:'0 0', opacity:1 }], timing));
    if (mode !== 'month') {
      surface.querySelectorAll('.prs-time-head,.prs-time-label').forEach((node) => node.animate([{ translate:`calc(-1 * ${dx}) 0` }, { translate:'0 0' }], timing));
    }
  }
  function workChipHtml(item, range, { draft = false, suspended = false, preview = false, dragPreview = false, confirmable = false, mode = 'month', day = '', showDetails = true, continuation = false, tabbable = true, showTime = true, showSecondary = true, showAssignee = true, showStartHandle = true, showEndHandle = true, chipStyle = '', chipClass = '', assigneeReadOnly = false, daysEditable = false, stickyHead = false, titleOnly = false } = {}){
    // A month cell is too small for more than the name (GP-549): titleOnly
    // draws just the title; who, how long and every warning are in the
    // event's popover and the chip's tooltip.
    if (titleOnly) {
      showSecondary = false;
      showAssignee = false;
    }
    // A drag preview draws like the item it previews (drag-preview), while a
    // placement preview keeps the dashed PREVIEW treatment.
    if (dragPreview) {
      preview = true;
      chipClass = `${chipClass || ''} drag-preview`;
    }
    const id = esc(item.id || (draft ? '__draft' : ''));
    const allDay = item.all_day !== false && item.schedule_granularity !== 'time';
    const rawProjectTitle = clean(item.project_title || item.project_name || item.project?.title || item.project?.name || item.customer_name || '');
    // A project-only item is titled after its project; don't repeat it
    // ("Marco Rossi / Marco Rossi") on the second line.
    const projectTitle = rawProjectTitle && rawProjectTitle.toLowerCase() === clean(item.title || item.event_title).toLowerCase() ? '' : rawProjectTitle;
    const materialDelivery = isMaterialDeliveryEvent(item);
    const hostCrewLabel = clean(item.__assignee_short_label || item.assignee_label || item.assigned_user_name || item.crew_label || primaryAssignee(item)?.name || '');
    const waitingForCrew = !materialDelivery && (item.awaiting_crew === true || item.__waiting_for_crew === true);
    // Several crews / people: the pill names the first ("Alpha Crew +1") and
    // the tooltip lists them all. Hosts may pass the names (__assignee_names)
    // and the pill text (__assignee_short_label); otherwise both come from
    // the item's assignee set.
    const hostAssigneeNames = Array.isArray(item.__assignee_names) ? item.__assignee_names.map(clean).filter(Boolean) : [];
    const assignees = materialDelivery || waitingForCrew || !hostCrewLabel ? [] : (hostAssigneeNames.length ? hostAssigneeNames : assigneeNames(item, hostCrewLabel));
    const crewLabelRaw = assignees.length > 1 && !clean(item.__assignee_short_label) ? `${assignees[0]} +${assignees.length - 1}` : hostCrewLabel;
    const crewLabel = waitingForCrew ? (crewLabelRaw || 'Unassigned') : crewLabelRaw;
    const timed = mode !== 'month';
    const timedMonth = String(chipClass || '').includes('timed-month');
    // secondary_label lets the caller pick the second line (e.g. the address
    // when the title already carries the customer/project name).
    const bottomLabel = showSecondary ? (clean(item.secondary_label) || projectTitle || (showTime ? formatRange(range.start, range.end, allDay, { timeOnly: timed || timedMonth }) : '')) : '';
    const assigneeAria = /^assign\b/i.test(crewLabel) ? esc(crewLabel) : ((v1) => globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_9e5fd4e73c5442",`Assign ${v1}`,{v1}) ?? `Assign ${v1}`)(esc(assignees.length > 1 ? assignees.join(', ') : crewLabel));
    // View-only calendars show who is assigned as plain text: no picker
    // arrow, no button semantics (a click opens the item like the rest of it).
    // A narrow visit has room for a first name only.
    const firstName = assignees.length === 1 && !waitingForCrew && !item.resource_refs?.some?.((ref) => ref?.kind && ref.kind !== 'organization_user') ? crewLabel.split(/\s+/)[0] : crewLabel;
    const crewText = `<span class="prs-assignee-full">${esc(crewLabel)}</span><span class="prs-assignee-first" aria-hidden="true">${esc(firstName)}</span><span class="prs-assignee-tiny" aria-hidden="true">${waitingForCrew || /^(unassigned|assign later)$/i.test(crewLabel) ? '?' : esc(rosterInitials(crewLabel))}</span>`;
    const assigneeHtml = !preview && !materialDelivery && showAssignee && showDetails && (!continuation || !timed) && crewLabel
      ? (assigneeReadOnly
        ? `<span class="prs-assignee readonly ${String(waitingForCrew ? 'waiting' : '')}">${crewText}</span>`
        // Not a separate Tab stop: the chip is (Enter opens it), so Tab
        // moves item to item.
        : `<button type="button" class="prs-assignee ${String(waitingForCrew ? 'waiting' : '')}" data-prs-assignee tabindex="-1" aria-label="${assigneeAria}">${crewText}</button>`)
      : '';
    const rawType = clean(item.event_type_default_id || item.type_id || item.event_type_id || item.type).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/_/g, '-');
    const typeClass = rawType ? `type-${rawType}` : 'untyped';
    const unsavedClass = draft || item.status === 'draft' ? 'unsaved' : '';
    // `__chip_title`: what a host shows in the little room a chip has; the item keeps its own title.
    const title = esc(clean(item.__chip_title) || titleWithoutProject(item) || (materialDelivery ? materialDeliveryTitle(item) : 'New Event'));
    // How many days it runs, as a pill beside the title ("2 days"): a menu
    // to change it where this calendar may resize the item.
    const dayCount = !titleOnly && !materialDelivery && !timed && showDetails && !(preview && !draft) ? itemDayCount(item, range) : 0;
    const daysPill = dayCount
      ? (daysEditable
        ? `<button type="button" class="prs-days-pill" data-prs-days="${dayCount}" tabindex="-1" aria-haspopup="listbox" aria-expanded="false" aria-label="${esc(((v1) => globalThis.PlatformLanguage?.text("platform-schedule-view","m_ff5b026d658a09",`Runs ${v1}. Change how many days`,{v1}) ?? `Runs ${v1}. Change how many days`)(dayCountLabel(dayCount)))}">${esc(dayCountLabel(dayCount))}</button>`
        : `<span class="prs-days-pill readonly">${esc(dayCountLabel(dayCount))}</span>`)
      : '';
    const ordered = materialDelivery && materialDeliveryIsOrdered(item);
    const locked = eventIsLocked(item);
    const presentation = materialDelivery ? materialDeliveryPresentation(item) : {};
    // One colour per item, the one Team and the Timeline draw it in: its own, its appointment type's or its department's.
    const itemColor = safeCssColor(item.__color) || safeCssColor(root.PlatformScheduling?.eventPresentation?.(item)?.color);
    const presentationStyle = itemColor ? `--prs-c:${itemColor}` : '';
    const mergedStyle = [presentationStyle, chipStyle].filter(Boolean).join(';');
    const styleAttr = mergedStyle ? ` style="${esc(mergedStyle)}"` : '';
    const rangeStart = new Date(range?.start);
    const rangeEnd = new Date(range?.end);
    const rangeAttrs = Number.isFinite(rangeStart.getTime()) && Number.isFinite(rangeEnd.getTime())
      ? ` data-prs-range-start="${esc(rangeStart.toISOString())}" data-prs-range-end="${esc(rangeEnd.toISOString())}"`
      : '';
    const markerLabel = presentation.label ? `Material delivery for ${presentation.label}` : 'Material delivery';
    const materialMarker = materialDelivery
      ? `<span class="prs-material-marker" title="${esc(markerLabel)}"><i class="fas ${esc(presentation.icon || 'fa-truck')}" aria-hidden="true"></i></span>`
      : '';
    // An appointment still waiting on the customer draws with a dashed border;
    // one they asked to reschedule is flagged harder. Returns null entirely
    // when this viewer isn't allowed to see confirmation state, so the chip
    // renders exactly as it did before the feature existed.
    const confirmation = confirmationStateFor(item);
    const confirmationClass = confirmation
      ? `confirmation-${confirmation.status} ${confirmation.awaiting ? 'unconfirmed' : ''} ${confirmation.declined ? 'confirmation-declined' : ''}`
      : '';
    const confirmationLabel = clean(confirmation?.label) || (confirmation?.declined ? 'Customer asked to reschedule' : 'Waiting for customer confirmation');
    const confirmationMarker = confirmation && !titleOnly && !preview && showDetails && !continuation && (confirmation.awaiting || confirmation.declined)
      ? `<span class="prs-confirm-marker ${confirmation.declined ? 'bad' : 'warn'}" title="${esc(confirmationLabel)}" aria-label="${esc(confirmationLabel)}"><i class="fas ${esc(confirmation.icon)}" aria-hidden="true"></i></span>`
      : '';
    const requirementWarnings = Array.isArray(item.requirement_warnings)
      ? item.requirement_warnings
      : (root.PlatformScheduling?.eventRequirementWarnings?.(item, { includeEquipment:false }) || []);
    const requirementLabel = requirementWarnings.map((warning) => clean(warning?.label || warning)).filter(Boolean).join('; ');
    // Inline in the title row so it never covers the first letters.
    // A double booking is said even by a chip with room for its title alone.
    const blocked = requirementWarnings.some((warning) => warning?.mode === 'block');
    const requirementMarker = requirementLabel && (!titleOnly || blocked) && !preview && showDetails && (!continuation || !timed)
      ? `<span class="prs-requirement-warning${blocked ? ' block' : ''}" title="${esc(requirementLabel)}" aria-label="${esc(requirementLabel)}"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i></span>`
      : '';
    const showLockControl = !titleOnly && !draft && !preview && materialDelivery && item.lock_toggle_visible !== false;
    const lockBadge = locked && !titleOnly && !showLockControl && !preview && showDetails
      ? `<i class="fas fa-lock prs-lock-badge" aria-label="Locked" title="Locked"></i>`
      : '';
    const continuationMark = continuation && !titleOnly ? '<span class="prs-continuation-mark" aria-hidden="true">&lsaquo;</span>' : '';
    // Who is on it and its warnings (faces, badge); details are in their tooltips.
    // The badge sits before the title like the other markers; the faces follow
    // the title on a one-line chip and take a line of their own on a timed one.
    // An item from elsewhere shown only for context (another project's work
    // on a project's calendar) is faded and has no roster read of its own.
    const background = item.__background === true;
    const showRoster = !titleOnly && !preview && showDetails && (!continuation || !timed) && !materialDelivery && !background;
    const rosterBadge = showRoster || (titleOnly && !preview && showDetails && !continuation && !materialDelivery && !background) ? rosterSlotHtml(item, { draft, range, part:'badge' }) : '';
    const rosterFaces = showRoster ? rosterSlotHtml(item, { draft, range, part:'faces' }) : '';
    const tooltip = preview ? '' : chipTooltipText(item, range, allDay, { locked, continuation, assignees:assignees.length > 1 ? assignees : [] });
    const lockLabel = locked ? 'Unlock schedule' : 'Lock schedule';
    const lockControl = showLockControl
      ? `<button type="button" class="prs-event-lock ${locked ? 'locked' : 'unlocked'}" data-prs-lock-toggle aria-label="${lockLabel}" title="${lockLabel}"><i class="fas ${locked ? 'fa-lock' : 'fa-lock-open'}" aria-hidden="true"></i></button>`
      : '';
    const renderStartHandle = showStartHandle && !locked;
    const renderEndHandle = showEndHandle && !locked;
    const headWrap = timed && stickyHead;
    return `<div class="prs-work-chip ${timed ? 'timed' : ''} ${headWrap ? 'sticky-head' : ''} ${typeClass} ${unsavedClass} ${chipClass ? esc(chipClass) : ''} ${materialDelivery ? `material-delivery ${ordered ? 'material-ordered' : 'material-unordered'}` : ''} ${locked ? 'schedule-locked' : ''} ${showLockControl ? 'has-lock-control' : ''} ${waitingForCrew || (!materialDelivery && !hostAssigneeNames.length && /^(unassigned|assign later)$/i.test(crewLabel)) ? 'awaiting-crew' : ''} ${/^(completed|complete|done)$/i.test(clean(item.status)) ? 'is-done' : ''} ${requirementLabel ? 'has-requirement-warning' : ''} ${draft ? 'draft' : ''} ${titleOnly ? 'title-only' : ''} ${suspended ? 'suspended' : ''} ${preview && !dragPreview ? 'preview' : ''} ${draft && confirmable ? 'has-confirm' : ''} ${confirmationClass} ${renderStartHandle ? '' : 'no-start-handle'} ${renderEndHandle ? '' : 'no-end-handle'} ${assigneeHtml ? 'has-assignee' : 'no-assignee'} ${daysPill ? 'has-days' : ''} ${background ? 'is-background' : ''} ${continuation ? 'continuation' : ''}" data-prs-event-id="${id}" data-prs-day="${esc(day)}" data-prs-mode="${esc(mode)}" data-prs-locked="${locked ? '1' : '0'}"${rangeAttrs}${styleAttr}${tooltip ? ` title="${esc(tooltip)}"` : ''}${preview ? '' : ` role="button" tabindex="${tabbable ? '0' : '-1'}"`}>
      ${headWrap ? '<span class="prs-chip-head">' : ''}<span class="prs-chip-top"><span class="prs-title">${showDetails ? `${continuationMark}${lockBadge}${requirementMarker}${rosterBadge}${titleOnly ? '' : materialMarker}${confirmationMarker}<span class="prs-title-text">${title}</span>${daysPill}${timed ? '' : rosterFaces}` : '&nbsp;'}</span>${timed ? '' : assigneeHtml}</span>
      ${showDetails && bottomLabel ? `<span class="prs-chip-bottom"><span class="${projectTitle ? 'prs-project-title' : 'prs-time'}">${esc(bottomLabel)}</span>${lockControl}</span>` : ''}
      ${timed ? assigneeHtml : ''}
      ${timed && rosterFaces ? `<span class="prs-roster-line">${rosterFaces}</span>` : ''}${headWrap ? '</span>' : ''}
      ${!bottomLabel && lockControl ? `<span class="prs-chip-lock-only">${lockControl}</span>` : ''}
      ${draft && confirmable ? `<button type="button" class="prs-confirm" data-prs-confirm aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_bab4540ec11ac4","Confirm New Event") ?? "Confirm New Event")}"><i class="fas fa-check"></i></button>` : ''}
    </div>`;
  }

  function normalizeRangeItem(item = {}){
    const start = eventStart(root.PlatformScheduling, item) || new Date(item.start_at || item.start || Date.now());
    const end = eventEnd(root.PlatformScheduling, item) || new Date(start.getTime() + Math.max(1, Number(item.duration_minutes || 480)) * 60000);
    return { item, range: clampRange(start, end) || { start, end } };
  }

  // Older events carry no all_day flag. One that starts off midnight and
  // lasts under a day is a timed appointment, not an all-day bar.
  function inferLegacyTimeGranularity(event){
    if (!event || typeof event !== 'object') return event;
    if (typeof event.all_day === 'boolean' || clean(event.schedule_granularity)) return event;
    const start = new Date(event.start_at || event.start || '');
    if (!clean(event.start_at || event.start) || Number.isNaN(start.getTime())) return event;
    const end = new Date(event.end_at || event.end || '');
    const minutes = Number.isNaN(end.getTime()) ? Number(event.duration_minutes || 0) : (end.getTime() - start.getTime()) / 60000;
    const offMidnight = start.getHours() !== 0 || start.getMinutes() !== 0;
    if (!offMidnight || !(minutes > 0 && minutes < 1440)) return event;
    return { ...event, all_day:false, schedule_granularity:'time' };
  }

  function rangeItemIsTimed(item = {}){
    return item.all_day === false || item.schedule_granularity === 'time';
  }

  function resourceDayLaneRange(range = {}){
    const start = dateAt(dateKey(range.start), '00:00');
    const endDay = dateAt(dateKey(range.end), '00:00');
    return { start, end:endDay > start ? endDay : addDays(start, 1) };
  }

  function packResourceLanes(entries = [], resourceIdForEntry = () => ''){
    const laneByItem = new Map();
    const laneCountByResource = new Map();
    const groups = new Map();
    entries.forEach((entry) => {
      if (!entry?.item || !entry?.range?.start || !entry?.range?.end) return;
      const resourceId = String(resourceIdForEntry(entry.item) || '');
      if (!groups.has(resourceId)) groups.set(resourceId, []);
      groups.get(resourceId).push(entry);
    });
    groups.forEach((items, resourceId) => {
      const laneEnds = [];
      items
        .sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end)
        .forEach(({ item, range }) => {
          let lane = laneEnds.findIndex((end) => end <= range.start);
          if (lane < 0) {
            lane = laneEnds.length;
            laneEnds.push(range.end);
          } else {
            laneEnds[lane] = range.end;
          }
          laneByItem.set(item, lane);
        });
      laneCountByResource.set(resourceId, Math.max(1, laneEnds.length));
    });
    return { laneByItem, laneCountByResource };
  }

  function resizeEdgeAtPointer(chip, event){
    if (!chip || chip.classList.contains('schedule-locked')) return 'move';
    const rect = chip.getBoundingClientRect();
    const timed = chip.classList.contains('timed');
    const position = timed ? event.clientY - rect.top : event.clientX - rect.left;
    const size = timed ? rect.height : rect.width;
    // Vertical (timed) chips keep their title row grabbable: a thin top band
    // and a slightly larger bottom band are the only resize zones.
    const startEdge = timed ? Math.min(6, Math.max(3, size / 6)) : Math.min(10, Math.max(5, size / 3));
    const endEdge = timed ? Math.min(8, Math.max(4, size / 5)) : Math.min(10, Math.max(5, size / 3));
    // A staged draft's ✓ covers a bar's right end: its end strip is the one
    // just left of the ✓, so the draft can still be stretched (GP-516).
    const confirm = !timed && chip.classList.contains('has-confirm') ? chip.querySelector('[data-prs-confirm]') : null;
    const confirmLeft = confirm ? confirm.getBoundingClientRect().left - rect.left : size;
    const end = confirmLeft > endEdge * 2 && confirmLeft < size ? confirmLeft : size;
    // The resize strips win over the assignee pill that overlaps them on a
    // short chip (a press that doesn't travel still clicks the pill); away
    // from the edges the pill grabs to move.
    if (position <= startEdge && !chip.classList.contains('no-start-handle')) return 'start';
    if (position >= end - endEdge && position <= end && !chip.classList.contains('no-end-handle')) return 'end';
    return 'move';
  }

  /* A press on a chip's own buttons is not a drag — except inside a resize
   * strip, where a short chip's assignee pill would otherwise block resizing
   * (a plain click there still reaches the pill). */
  function chipPressIgnoredForDrag(chip, event){
    return !!event.target.closest('[data-prs-confirm],[data-prs-lock-toggle],[data-prs-days]');
  }
  /* A press on a chip's assignee pill still becomes a drag once the pointer
   * travels, but pointer capture waits for that movement: capturing at
   * pointerdown retargets the click to the chip, so a plain click on the pill
   * would never open the assignee picker. */
  function captureChipPress(chip, event, activeDrag){
    if (activeDrag && event.target?.closest?.(CHIP_INNER_CONTROL_SELECTOR)) {
      activeDrag.captureDeferred = true;
      return;
    }
    capturePointer(chip, event.pointerId);
  }
  function captureDeferredDrag(activeDrag){
    if (!activeDrag?.captureDeferred) return;
    activeDrag.captureDeferred = false;
    capturePointer(activeDrag.captureNode, activeDrag.pointerId);
  }

  function bindEdgeResizeCursor(chip, canEdit, signal = undefined){
    if (!chip || !bindOncePerRender(chip, 'resize-cursor', signal)) return;
    chip.addEventListener('pointermove', (event) => {
      if (chip.classList.contains('dragging')) {
        chip.style.cursor = 'grabbing';
        return;
      }
      if (chip.closest('.prs-drag-move,.prs-drag-resize-x,.prs-drag-resize-y,.prs-drag-refused')) {
        chip.style.cursor = '';
        return;
      }
      if (!canEdit() || event.target.closest('[data-prs-confirm],[data-prs-lock-toggle]')) {
        chip.style.cursor = '';
        return;
      }
      // Locked items refuse drags: say so before the user tries.
      if (chip.dataset.prsDragRefused === '1') {
        chip.style.cursor = chip.dataset.prsLocked === '1' ? 'not-allowed' : 'pointer';
        return;
      }
      const edge = resizeEdgeAtPointer(chip, event);
      // The resize strips win over an assignee pill that overlaps them on a
      // short chip (the pill shows the resize cursor there); elsewhere the
      // pill keeps its own cursor.
      const control = event.target.closest(CHIP_INNER_CONTROL_SELECTOR);
      const cursor = edge === 'move' ? 'grab' : (chip.classList.contains('timed') ? 'ns-resize' : 'ew-resize');
      chip.querySelectorAll(CHIP_INNER_CONTROL_SELECTOR).forEach((node) => { node.style.cursor = node === control && edge !== 'move' ? cursor : ''; });
      if (edge === 'move' && control) {
        chip.style.cursor = '';
        return;
      }
      chip.style.cursor = cursor;
    }, { signal });
    chip.addEventListener('pointerleave', () => {
      chip.style.cursor = '';
      chip.querySelectorAll(CHIP_INNER_CONTROL_SELECTOR).forEach((node) => { node.style.cursor = ''; });
    }, { signal });
  }

  // Month bars cover every day a timed item touches (one day for most).
  function timedMonthRange(range){
    return dayBandRange(range);
  }

  // The current-time line's minute tick and resize observer (GP-515).
  function stopNowLine(container){
    try { container.__prsNowTimer?.stop?.(); } catch {}
    container.__prsNowTimer = null;
  }

  function renderProjectRangeScheduler(container, options = {}){
    if (!container) return;
    // A page turned by a swipe hands its preview to this render (GP-41); an
    // earlier one still on screen goes now.
    const swipeHandoff = container.__prsSwipeHandoff || null;
    container.__prsSwipeHandoff = null;
    container.__prsSwipeHeld?.();
    const listenerSignal = resetContainerListeners(container);
    setContainerKeyHandler(container, null);
    stopNowLine(container);
    injectCss();
    const Scheduling = options.Scheduling || root.PlatformScheduling;
    // The day's own window (options.onDayOpen): a small button after each day's title or number, shown while the
    // pointer is anywhere over that day's column or cell, and always reachable by keyboard.
    const dayOpenLabel = (day) => `${(globalThis.PlatformLanguage?.text("platform-schedule-view","m_open_day","Open day") ?? "Open day")}: ${day.toLocaleDateString([], { weekday:'long', month:'long', day:'numeric' })}`;
    // What the host knows of a day (its forecast), as markup of its own; '' for nothing.
    const daySky = (day, density) => { const html = typeof options.daySky === 'function' ? options.daySky(dateKey(day), density) : ''; return html ? `<span class="prs-day-sky">${html}</span>` : ''; };
    const dayOpenButton = (day) => typeof options.onDayOpen === 'function' && !['list', 'gantt'].includes(mode)
      ? `<button type="button" class="prs-day-open" data-prs-day-open="${esc(dateKey(day))}" aria-label="${esc(dayOpenLabel(day))}" title="${esc(dayOpenLabel(day))}"><i class="fas fa-table-cells-large" aria-hidden="true"></i></button>`
      : '';
    if (typeof options.onDayOpen === 'function') bindDayOpen(container, listenerSignal, (date, element) => options.onDayOpen(date, { element }));
    const mode = ['list','day','4day','week','month'].includes(options.mode) ? options.mode : 'month';
    const anchor = new Date(options.date || Date.now());
    // A month's rows show as many items as they have room for, three at least; the rest open under "+N more".
    // A phone's month has thinner rows, and as many of them as stand whole above "+2".
    const MONTH_ITEM_STEP_PX = options.mobileLayout === true ? 21 : MONTH_STEP_PX;
    const monthLanesFor = (height) => options.mobileLayout === true ? Math.min(MONTH_VISIBLE_ITEM_COUNT, Math.max(1, Math.floor((Math.max(84, (window.innerHeight - 220) / 6) - MONTH_ITEM_TOP_PX - 17) / MONTH_ITEM_STEP_PX)))
      : Math.max(MONTH_VISIBLE_ITEM_COUNT, Math.floor(((Number(height) - 34) / monthWeekRowCount(anchor) - MONTH_ITEM_TOP_PX - 16) / MONTH_ITEM_STEP_PX) || 0);
    const monthLanes = mode === 'month' ? monthLanesFor(container.clientHeight) : MONTH_VISIBLE_ITEM_COUNT;
    const workEvents = (options.events || []).map((event) => inferLegacyTimeGranularity(Scheduling?.normalizeEvent ? Scheduling.normalizeEvent(event, options.config || null, options.project || null) : event));
    const legacyReadOnly = options.readOnly === true;
    const allowCreate = options.allowCreate !== undefined ? options.allowCreate !== false : !legacyReadOnly;
    const allowEdit = options.allowEdit !== undefined ? options.allowEdit !== false : !legacyReadOnly;
    const allowEventDrag = allowEdit && options.allowEventDrag !== false;
    const clickPlacement = allowCreate && options.placementMode === 'click';
    // A draft carries a ✓ only where the host saves with it.
    const draftsConfirmable = typeof options.onDraftConfirm === 'function' && options.confirmDrafts !== false;
    const readOnly = !allowCreate && !allowEdit;
    const rawDrafts = Array.isArray(options.drafts) ? options.drafts : (options.draft ? [options.draft] : []);
    const requestedActiveDraftId = Object.prototype.hasOwnProperty.call(options, 'activeDraftId')
      ? options.activeDraftId
      : (options.draft?.id || rawDrafts[rawDrafts.length - 1]?.id || '');
    const activeDraftId = String(requestedActiveDraftId || '');
    const activeDraft = rawDrafts.find((entry) => String(entry?.id || '') === activeDraftId) || options.draft || null;
    // The draft as last placed or moved here (ahead of the host's re-render).
    let localActiveDraft = activeDraft;
    const showModeSwitch = options.showModeSwitch !== false;
    const showToolbar = options.showToolbar !== false;
    const modeChoices = (Array.isArray(options.modes) && options.modes.length ? options.modes : ['day','4day','week','month'])
      .filter((id) => ['list','day','4day','week','month'].includes(id));
    const modeLabels = objectValue(options.modeLabels);
    const modeLabel = (id) => clean(modeLabels[id]) || (id === '4day' ? '4 Day' : id[0].toUpperCase() + id.slice(1));
    const draftEvents = rawDrafts.filter((entry) => entry?.start).map((entry, index) => {
      const id = String(entry.id || `__draft_${index}`);
      return {
        ...entry,
        id,
        event_id: entry.event_id || '',
        __draft: true,
        __activeDraft: id === activeDraftId,
        title: entry.title || (globalThis.PlatformLanguage?.text("platform-schedule-view","m_2ac9ecd66d638b","New Event") ?? "New Event"),
        start_at: new Date(entry.start).toISOString(),
        end_at: new Date(entry.end || addDays(new Date(entry.start), 1)).toISOString(),
        start: entry.start,
        end: entry.end || addDays(new Date(entry.start), 1),
        all_day: entry.all_day !== false,
        schedule_granularity: entry.schedule_granularity || (entry.all_day === false ? 'time' : 'date'),
        status: entry.status || 'draft'
      };
    });
    const draftIds = new Set(draftEvents.map((entry) => String(entry.id || '')));
    const visibleItems = [
      ...workEvents.filter((event) => !draftIds.has(String(event.id || ''))),
      ...draftEvents
    ];
    const localItemOverrides = new Map();
    const eventByRenderedId = (id) => {
      const key = String(id || '');
      if (!key) return null;
      return (String(localActiveDraft?.id || '') === key ? localActiveDraft : null)
        || localItemOverrides.get(key)
        || visibleItems.find((entry) => String(entry.id || '') === key)
        || null;
    };
    const editableEventIds = Array.isArray(options.editableEventIds) ? new Set(options.editableEventIds.map((id) => String(id || '')).filter(Boolean)) : null;
    const itemIsEditable = (item = {}) => {
      if (item.__draft === true || item.id === '__draft') return true;
      const allowedById = !editableEventIds || editableEventIds.has(String(item.id || item.event_id || ''));
      return allowedById && eventPassesEditPredicate(options, item);
    };
    const itemCanAdjustRange = (item = {}) => itemIsEditable(item) && !eventIsLocked(item);
    // Assignee pills are pickers only when this calendar may edit.
    // The day-count pill is a menu where the item may be resized here.
    const chipHtml = (item, range, chipOptions = {}) => workChipHtml(item, range, { assigneeReadOnly: !allowEdit, daysEditable: allowEventDrag && !clickPlacement && !chipOptions.draft && !chipOptions.preview && itemCanAdjustRange(item), ...chipOptions });
    const shortRangeDayCount = Math.max(2, Math.min(4, Number(options.shortRangeDayCount || 4) || 4));
    // Compact 24px all-day lanes, capped at three with "+N more", in every
    // time-grid view (Week, 4 Day, Day) and on phones: an uncapped band of
    // tall bars would otherwise eat the grid.
    const compactAllDayBand = ['week', '4day', 'day'].includes(mode) || options.mobileLayout === true;
    const allDayBandTop = compactAllDayBand ? WEEK_ALL_DAY_ITEM_TOP_PX : 6;
    const allDayBandStep = compactAllDayBand ? WEEK_ALL_DAY_ITEM_STEP_PX : 48;
    const timedDayCount = mode === 'day' ? 1 : (mode === '4day' ? shortRangeDayCount : 7);
    const timedStartDay = mode === 'week' ? startOfWeek(anchor) : startOfDay(anchor);
    const viewLabel = mode === 'list'
      ? clean(options.listLabel || 'All assigned work')
      : mode === 'month'
      ? anchor.toLocaleDateString([], { month:'long', year:'numeric' })
      : timedDayCount > 1
        ? `${timedStartDay.toLocaleDateString([], { month:'short', day:'numeric' })} - ${addDays(timedStartDay, timedDayCount - 1).toLocaleDateString([], { month:'short', day:'numeric' })}`
        : anchor.toLocaleDateString([], { weekday:'long', month:'long', day:'numeric' });
    const navDayCount = mode === 'week' ? 7 : (mode === '4day' ? shortRangeDayCount : 1);
    const snapMinutes = Math.max(5, Number(options.slotMinutes || 15) || 15);
    const renderSlotMinutes = Math.max(snapMinutes, Number(options.renderSlotMinutes || 60) || 60);
    // Hosts may restyle rows (phones use 48px); the rendered height is
    // measured after mount and replaces this nominal value.
    let slotHeight = Math.max(24, Number(options.renderSlotHeight || 54) || 54);
    // Phones (touchControls): tap places, a tap selects, pinch zooms the
    // hour rows, and the host shows its editor as a bottom tray
    // (presentEventTray). The row height is the device's remembered zoom.
    const touchControls = options.touchControls === true && mode !== 'list';
    const touchZoom = touchControls && mode !== 'month';
    if (touchZoom) slotHeight = readTouchSlotHeight();
    // An all-day item dropped into the time grid becomes a timed item this long.
    const defaultTimedDurationMinutes = Math.max(snapMinutes, Number(options.defaultTimedDurationMinutes || 60) || 60);
    const workStart = Math.max(0, Number(options.workStartMinute ?? 0) || 0);
    const workEnd = Math.min(24 * 60, Number(options.workEndMinute ?? (24 * 60)) || (24 * 60));
    const rowStartMinute = (date) => {
      const minute = date.getHours() * 60 + date.getMinutes();
      return Math.max(workStart, Math.min(workEnd - renderSlotMinutes, workStart + Math.floor((minute - workStart) / renderSlotMinutes) * renderSlotMinutes));
    };
    const chipOffsetTop = (date) => {
      const minute = date.getHours() * 60 + date.getMinutes();
      const offsetMinutes = Math.max(0, Math.min(renderSlotMinutes - snapMinutes, minute - rowStartMinute(date)));
      return 4 + (offsetMinutes / renderSlotMinutes) * slotHeight;
    };
    const chipHeightForRange = (start, end) => {
      const pixels = ((end.getTime() - start.getTime()) / 60000 / renderSlotMinutes) * slotHeight;
      // Short items keep (close to) their true height instead of a 30px
      // block that covers the next quarter hour; they draw on one line.
      return pixels >= 38 ? pixels - 8 : Math.max(18, pixels - 2);
    };
    /* Top/height of a timed chip inside its hour row. A chip never runs past
     * the end of the grid (e.g. 11:30 PM items stay fully visible). */
    const timedChipGeometry = (start, end) => {
      const height = chipHeightForRange(start, end);
      // Short chips start at their exact time (no top inset) so they read
      // against the right quarter hour.
      let top = chipOffsetTop(start) - (height < 38 ? 3 : 0);
      const rowsBelow = Math.max(1, (workEnd - rowStartMinute(start)) / renderSlotMinutes);
      const maxBottom = rowsBelow * slotHeight - 2;
      if (top + height > maxBottom) top = Math.max(1, maxBottom - height);
      const classes = [height <= 64 ? 'compact-confirm' : '', height < 38 ? 'prs-short' : ''].filter(Boolean).join(' ');
      return { top, height, classes, style:`top:${top}px;height:${height}px;min-height:${height}px` };
    };
    const timedSegments = (item, range, visibleStart = null, visibleEnd = null) => {
      if (!range?.start || !range?.end || range.end <= range.start) return [];
      const segments = [];
      let cursor = startOfDay(range.start);
      const limit = startOfDay(range.end);
      while (cursor <= limit) {
        const dayStart = new Date(cursor);
        const dayEnd = addDays(dayStart, 1);
        const segmentStart = range.start > dayStart ? range.start : dayStart;
        const segmentEnd = range.end < dayEnd ? range.end : dayEnd;
        if (segmentStart < segmentEnd && (!visibleStart || segmentEnd > visibleStart) && (!visibleEnd || segmentStart < visibleEnd)) {
          segments.push({
            item,
            range,
            segmentRange: { start: segmentStart, end: segmentEnd },
            continuesBefore: range.start < segmentStart,
            continuesAfter: range.end > segmentEnd,
            beginsHere: Math.abs(range.start.getTime() - segmentStart.getTime()) < 1000,
          });
        }
        cursor = dayEnd;
      }
      return segments;
    };
    const toolbar = `
      <div class="prs-toolbar">
        ${mode === 'list' ? (options.showListLabel === false ? '' : `<div class="prs-nav"><div class="prs-range">${esc(viewLabel)}</div></div>`) : `<div class="prs-nav"><button type="button" class="prs-icon-btn" data-prs-nav="-1"><i class="fas fa-chevron-left"></i></button><button type="button" class="prs-icon-btn" data-prs-today>${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_23929ba4ba84dd","Today") ?? "Today")}</button><button type="button" class="prs-icon-btn" data-prs-nav="1"><i class="fas fa-chevron-right"></i></button><div class="prs-range">${String(esc(viewLabel))}</div></div>`}
        ${showModeSwitch && modeChoices.length > 1 ? `<div class="prs-view-switch">${modeChoices.map((id) => `<button type="button" class="prs-view-btn ${mode === id ? 'active' : ''}" data-prs-mode="${id}">${esc(modeLabel(id))}</button>`).join('')}</div>` : ''}
      </div>
    `;
    const renderList = () => {
      const today = startOfDay(new Date());
      const normalized = visibleItems.map(normalizeRangeItem).filter(({ range }) => range?.start && range?.end);
      const upcoming = normalized.filter(({ range }) => range.end > today).sort((left, right) => left.range.start - right.range.start);
      const past = normalized.filter(({ range }) => range.end <= today).sort((left, right) => right.range.start - left.range.start);
      const itemHtml = ({ item, range }) => {
        const title = clean(item.project_title || item.project_name || item.project?.title || item.title || item.customer_name || 'Project');
        const eventTitle = clean(item.title || item.event_title);
        const address = clean(item.project_address || item.address || item.project?.address);
        const timed = rangeItemIsTimed(item);
        const startLabel = range.start.toLocaleDateString([], { month:'short' });
        const detail = eventTitle && eventTitle !== title ? eventTitle : address;
        const rangeLabel = timed
          ? `${range.start.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' })} - ${range.end.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' })}`
          : (dateKey(range.start) === dateKey(addDays(range.end, -1)) || dateKey(range.start) === dateKey(range.end)
            ? range.start.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' })
            : `${range.start.toLocaleDateString([], { month:'short', day:'numeric' })} - ${addDays(range.end, -1).toLocaleDateString([], { month:'short', day:'numeric' })}`);
        const color = safeCssColor(item.scope_color || item.color || item.schedule_color || item.presentation?.color) || '#64748b';
        return `<button type="button" class="prs-list-item" data-prs-list-event-id="${esc(item.id || item.event_id || '')}" style="--prs-list-color:${esc(color)}"><span class="prs-list-date"><span>${esc(startLabel)}</span><strong>${esc(range.start.getDate())}</strong></span><span class="prs-list-copy"><strong>${esc(title)}</strong><span>${esc(detail || address || 'Assigned project')}</span></span><span class="prs-list-meta"><span>${esc(rangeLabel)}</span>${address && detail !== address ? `<small>${esc(address)}</small>` : ''}</span></button>`;
      };
      const section = (label, items) => items.length ? `<section class="prs-list-section"><div class="prs-list-section-head"><strong>${esc(label)}</strong><span>${items.length}</span></div><div class="prs-list-items">${items.map(itemHtml).join('')}</div></section>` : '';
      return upcoming.length || past.length
        ? `<div class="prs-list">${section('Today & upcoming', upcoming)}${section('Past', past)}</div>`
        : `<div class="prs-empty">${esc(options.emptyMessage || 'No assigned projects match this view.')}</div>`;
    };
    const expandedMonthDates = new Set((Array.isArray(options.expandedMonthDates) ? options.expandedMonthDates : []).map(String));
    const renderMonth = () => {
      const month = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
      const start = startOfWeek(month);
      const weekCount = monthWeekRowCount(month);
      const days = Array.from({ length: weekCount * 7 }, (_, i) => addDays(start, i));
      const weeks = Array.from({ length: weekCount }, (_, weekIndex) => days.slice(weekIndex * 7, weekIndex * 7 + 7));
      const normalized = visibleItems.map(normalizeRangeItem).map((entry) => ({
        ...entry,
        displayRange: rangeItemIsTimed(entry.item) ? timedMonthRange(entry.range) : entry.range
      }));
      const weekBars = (weekDays) => {
        const weekStart = weekDays[0];
        const weekEnd = addDays(weekStart, 7);
        // Each lane lists the [startCol, endCol) spans it already holds.
        const lanes = [];
        const dayItems = weekDays.map(() => []);
        const html = normalized
          .filter(({ displayRange }) => displayRange.start < weekEnd && displayRange.end > weekStart)
          .map((entry) => {
            const barRange = entry.displayRange || entry.range;
            const segmentStart = barRange.start > weekStart ? barRange.start : weekStart;
            const segmentEnd = barRange.end < weekEnd ? barRange.end : weekEnd;
            const startCol = Math.max(1, Math.min(7, dayDiff(weekStart, segmentStart) + 1));
            const endCol = Math.max(startCol + 1, Math.min(8, dayDiff(weekStart, segmentEnd) + 1));
            return { ...entry, barRange, segmentStart, segmentEnd, startCol, endCol, carriedIn: barRange.start < weekStart };
          })
          // Items that start this week claim the top lanes first (longest
          // first on a shared day); bars carried in from an earlier week fill
          // the gaps, so continuations never bury what begins this week.
          // Staged drafts always take the first lanes so they never hide
          // under "+N items".
          .sort((a, b) => Number(b.item.__draft === true) - Number(a.item.__draft === true)
            || Number(a.carriedIn) - Number(b.carriedIn)
            || a.startCol - b.startCol
            || Number(isMaterialDeliveryEvent(a.item)) - Number(isMaterialDeliveryEvent(b.item))
            || (b.endCol - b.startCol) - (a.endCol - a.startCol)
            || a.displayRange.start - b.displayRange.start
            || a.displayRange.end - b.displayRange.end)
          .map(({ item, range, barRange, segmentStart, segmentEnd, startCol, endCol }) => {
            const timedMonth = rangeItemIsTimed(item);
            const timedSpan = timedMonth && timedRangeSpansDays(range);
            let laneIndex = lanes.findIndex((spans) => spans.every(([spanStart, spanEnd]) => spanEnd <= startCol || spanStart >= endCol));
            if (laneIndex < 0) {
              laneIndex = lanes.length;
              lanes.push([]);
            }
            lanes[laneIndex].push([startCol, endCol]);
            const beginsHere = barRange.start >= weekStart && barRange.start < weekEnd;
            const continuesBefore = barRange.start < weekStart;
            const continuesAfter = barRange.end > weekEnd;
            const segmentRange = timedMonth ? range : { start: segmentStart, end: segmentEnd };
            for (let dayIndex = startCol - 1; dayIndex < endCol - 1; dayIndex += 1) {
              const itemDayStart = weekDays[dayIndex];
              const itemDayEnd = addDays(itemDayStart, 1);
              dayItems[dayIndex][laneIndex] = {
                item,
                range:timedMonth ? range : {
                  start:barRange.start > itemDayStart ? barRange.start : itemDayStart,
                  end:barRange.end < itemDayEnd ? barRange.end : itemDayEnd,
                },
                timedMonth,
                beginsHere:barRange.start >= itemDayStart && barRange.start < itemDayEnd,
                continuesBefore:barRange.start < itemDayStart,
                continuesAfter:barRange.end > itemDayEnd,
              };
            }
            return `<div class="prs-month-bar ${continuesBefore ? 'continues-before' : ''} ${continuesAfter ? 'continues-after' : ''}" style="grid-column:${startCol}/${endCol};margin-top:${MONTH_ITEM_TOP_PX + laneIndex * MONTH_ITEM_STEP_PX}px" data-prs-date="${esc(dateKey(segmentStart))}" data-prs-month-lane="${laneIndex}">
              ${chipHtml(item, segmentRange, {
                draft: item.__draft === true || item.id === '__draft',
                suspended: item.__draft === true && item.__activeDraft !== true,
                confirmable: item.__activeDraft === true && draftsConfirmable && !continuesAfter,
                mode,
                day: dateKey(segmentStart),
                chipClass: timedMonth ? 'timed-month' : '',
                showDetails: true,
                titleOnly: true,
                continuation: !beginsHere,
                tabbable: laneIndex < monthLanes,
                showTime: false,
                showSecondary: false,
                showStartHandle: timedMonth ? (timedSpan && !continuesBefore) : !continuesBefore,
                showEndHandle: timedMonth ? (timedSpan && !continuesAfter) : !continuesAfter
              })}
            </div>`;
          }).join('');
        const overflowByDay = dayItems.map((items, dayIndex) => {
          const count = items.slice(monthLanes).filter(Boolean).length;
          const dayTrackHeight = Math.max(monthLanes * MONTH_ITEM_STEP_PX - 2, items.length * MONTH_ITEM_STEP_PX - 4);
          const peekHtml = Array.from({ length:items.length }, (_, laneIndex) => items[laneIndex]).map((entry) => {
            if (!entry) return '<div class="prs-month-day-peek-item is-gap" aria-hidden="true"></div>';
            const { item, range, timedMonth, beginsHere, continuesBefore, continuesAfter } = entry;
            return `<div class="prs-month-day-peek-item">${chipHtml(item, range, {
            draft:item.__draft === true || item.id === '__draft',
            suspended:item.__draft === true && item.__activeDraft !== true,
            confirmable:false,
            mode:'month',
            day:dateKey(weekDays[dayIndex]),
            chipClass:`prs-month-day-peek-chip ${timedMonth ? 'timed-month' : ''} ${continuesBefore ? 'continues-from-previous-day' : ''} ${continuesAfter ? 'continues-into-next-day' : ''}`,
            showDetails:true,
            titleOnly:true,
            continuation:!beginsHere,
            tabbable:false,
            showTime:false,
            showSecondary:false,
            showStartHandle:false,
            showEndHandle:false,
          })}</div>`;
          }).join('');
          const scrollSteps = Math.max(0, items.length - monthLanes);
          return {
            count,
            scroll:scrollSteps * MONTH_ITEM_STEP_PX,
            scrollSteps,
            dayTrackHeight,
            expandedHeight:Math.max(124, MONTH_ITEM_TOP_PX + dayTrackHeight + 22),
            peekHtml,
          };
        });
        const trackHeight = Math.max(MONTH_COLLAPSED_ITEMS_HEIGHT_PX, MONTH_ITEM_TOP_PX + Math.max(0, lanes.length - 1) * MONTH_ITEM_STEP_PX + 24);
        const expandedHeight = Math.max(124, trackHeight + 22);
        overflowByDay.forEach((overflow) => { overflow.expandedHeight = expandedHeight; });
        return { html, laneCount:lanes.length, overflowByDay, trackHeight };
      };
      return `<div class="prs-surface"><div class="prs-month" style="--prs-month-lanes:${monthLanes}">
        <div class="prs-month-head-row">${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((day, index) => `<div class="prs-month-head ${index === 0 || index === 6 ? 'weekend' : ''}">${day}</div>`).join('')}</div>
        ${weeks.map((weekDays) => {
          const layout = weekBars(weekDays);
          const expandedDayIndex = layout.overflowByDay.findIndex((overflow, dayIndex) => overflow.count > 0 && expandedMonthDates.has(dateKey(weekDays[dayIndex])));
          const expandedOverflow = expandedDayIndex >= 0 ? layout.overflowByDay[expandedDayIndex] : null;
          return `<div class="prs-month-week ${expandedDayIndex >= 0 ? 'expanded' : ''}" style="--prs-month-expanded-height:${expandedOverflow ? expandedOverflow.expandedHeight : 124}px">
            ${weekDays.map((day, index) => `<div class="prs-day ${day.getMonth() === month.getMonth() ? '' : 'muted'} ${[0,6].includes(day.getDay()) ? 'weekend' : ''} ${dayTemporalClass(day)}" style="grid-column:${index + 1}" data-prs-date="${esc(dateKey(day))}">
              <div class="prs-day-top"><div class="prs-day-num">${day.getDate()}</div>${dayOpenButton(day)}${daySky(day, 'icon')}</div>
            </div>`).join('')}
            <div class="prs-month-item-viewport"><div class="prs-month-item-track" style="--prs-month-track-height:${layout.trackHeight}px">${layout.html}</div></div>
            ${layout.overflowByDay.map((overflow, dayIndex) => overflow.count > 0 ? `<div class="prs-month-day-peek ${weekDays[dayIndex].getMonth() === month.getMonth() ? '' : 'muted'} ${dayTemporalClass(weekDays[dayIndex])}" style="grid-column:${dayIndex + 1};--prs-month-day-track-height:${overflow.dayTrackHeight}px" data-prs-month-day-peek="${dayIndex}"><div class="prs-month-day-peek-track">${overflow.peekHtml}</div></div>` : '').join('')}
            ${layout.overflowByDay.map((overflow, dayIndex) => overflow.count > 0 ? `<button type="button" class="prs-month-overflow ${String(dayIndex === expandedDayIndex ? 'is-controller' : '')}" style="grid-column:${String(dayIndex + 1)}" data-prs-month-overflow data-prs-month-day="${String(dayIndex)}" data-prs-month-date="${String(esc(dateKey(weekDays[dayIndex])))}" data-prs-month-count="${String(overflow.count)}" data-prs-month-scroll="${String(overflow.scroll)}" data-prs-month-scroll-steps="${String(overflow.scrollSteps)}" data-prs-month-expanded-height="${String(overflow.expandedHeight)}" aria-expanded="${String(dayIndex === expandedDayIndex ? 'true' : 'false')}" aria-label="${String(dayIndex === expandedDayIndex ? 'Show fewer items' : `Show ${overflow.count} more ${overflow.count === 1 ? 'item' : 'items'}`)}"><span class="prs-month-overflow-more"><span class="prs-more-text">${((v7) => globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_ffbd4fa895be2c",`+ ${v7} more`,{v7}) ?? `+ ${v7} more`)(overflow.count)}</span><span class="prs-more-count" aria-hidden="true">+${String(overflow.count)}</span></span><span class="prs-month-overflow-less"><i class="fas fa-chevron-up prs-more-count" aria-hidden="true"></i><span class="prs-more-text">${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_b55d24ab7e316b","Show less") ?? "Show less")}</span></span></button>` : '').join('')}
          </div>`;
        }).join('')}
      </div></div>`;
    };
    const renderTimed = () => {
      const startDay = new Date(timedStartDay);
      startDay.setHours(0,0,0,0);
      const days = Array.from({ length: timedDayCount }, (_, i) => addDays(startDay, i));
      const slots = [];
      for (let m = workStart; m < workEnd; m += renderSlotMinutes) slots.push(m);
      const timeLabel = (m) => {
        const hour = Math.floor(m / 60) % 24;
        const displayHour = hour % 12 || 12;
        return `${displayHour} ${hour < 12 ? 'AM' : 'PM'}`;
      };
      const viewStart = days[0];
      const viewEnd = addDays(viewStart, days.length);
      const compactWeekAllDay = mode === 'week' || compactAllDayBand;
      const allDayLanes = [];
      // Timed items lasting a day or more join the all-day band as labelled
      // spanning bars instead of full-height grid columns.
      const allDayEntries = visibleItems.map(normalizeRangeItem)
        .map((entry) => (rangeItemIsTimed(entry.item) ? { ...entry, timedRange: entry.range, range: dayBandRange(entry.range) } : entry))
        .filter(({ item, range, timedRange }) => (!rangeItemIsTimed(item) || timedRangeSpansDays(timedRange)) && range.start < viewEnd && range.end > viewStart)
        // Staged drafts claim the first lanes so "+N more" never hides them;
        // equipment down/maintenance windows come next (they decide what can
        // be booked); section/group rollups, which only summarise items shown
        // anyway, go last; then day order with the longest span first.
        .sort((a, b) => Number(b.item.__draft === true) - Number(a.item.__draft === true)
          || Number(ganttIsDowntime(b.item)) - Number(ganttIsDowntime(a.item))
          || Number(allDayItemIsGroup(a.item)) - Number(allDayItemIsGroup(b.item))
          || a.range.start - b.range.start
          // Work before the deliveries of its day.
          || Number(isMaterialDeliveryEvent(a.item)) - Number(isMaterialDeliveryEvent(b.item))
          || (b.range.end - b.range.start) - (a.range.end - a.range.start))
        .map(({ item, range, timedRange }) => {
          const segmentStart = range.start > viewStart ? range.start : viewStart;
          const segmentEnd = range.end < viewEnd ? range.end : viewEnd;
          const startCol = Math.max(2, Math.min(days.length + 1, dayDiff(viewStart, segmentStart) + 2));
          const endCol = Math.max(startCol + 1, Math.min(days.length + 2, dayDiff(viewStart, segmentEnd) + 2));
          // Each lane lists the [startCol, endCol) spans it holds, so a bar
          // placed first (a staged draft late in the week) only claims its
          // own days and earlier bars still share its lane.
          let laneIndex = allDayLanes.findIndex((spans) => spans.every(([spanStart, spanEnd]) => spanEnd <= startCol || spanStart >= endCol));
          if (laneIndex < 0) {
            laneIndex = allDayLanes.length;
            allDayLanes.push([]);
          }
          allDayLanes[laneIndex].push([startCol, endCol]);
          const beginsHere = range.start >= viewStart && range.start < viewEnd;
          const continuesBefore = range.start < viewStart;
          const continuesAfter = range.end > viewEnd;
          return { item, range, timedRange, segmentStart, segmentEnd, startCol, endCol, laneIndex, beginsHere, continuesBefore, continuesAfter };
        });
      const allDayTop = compactWeekAllDay ? WEEK_ALL_DAY_ITEM_TOP_PX : 6;
      const allDayStep = compactWeekAllDay ? WEEK_ALL_DAY_ITEM_STEP_PX : 48;
      // Bars are positioned explicitly, so their markup can follow the days:
      // Tab walks the band day by day (top to bottom within a day), not in
      // lane-packing order. Items behind "+N more" are Tab stops only while
      // the band is expanded.
      const allDayBandExpanded = expandedMonthDates.has(`week-all-day:${dateKey(viewStart)}`);
      const allDayBars = allDayEntries.slice().sort((a, b) => a.startCol - b.startCol || a.laneIndex - b.laneIndex).map(({ item, timedRange, segmentStart, segmentEnd, startCol, endCol, laneIndex, beginsHere, continuesBefore, continuesAfter }) => (
          `<div class="prs-all-day-bar-top ${continuesBefore ? 'continues-before' : ''} ${continuesAfter ? 'continues-after' : ''} ${compactWeekAllDay && laneIndex >= WEEK_ALL_DAY_VISIBLE_ITEM_COUNT ? 'lane-overflow' : ''}" style="grid-column:${startCol}/${endCol};grid-row:1;margin-top:${allDayTop + laneIndex * allDayStep}px" data-prs-date="${esc(dateKey(segmentStart))}" data-prs-week-lane="${laneIndex}">
            ${chipHtml(item, timedRange || { start: segmentStart, end: segmentEnd }, {
              draft: item.__draft === true || item.id === '__draft',
              suspended: item.__draft === true && item.__activeDraft !== true,
              confirmable: item.__activeDraft === true && draftsConfirmable && !continuesAfter,
              mode: 'month',
              day: dateKey(segmentStart),
              chipClass: timedRange ? 'timed-month timed-span' : '',
              showDetails: true,
              continuation: !beginsHere,
              tabbable: !compactWeekAllDay || laneIndex < WEEK_ALL_DAY_VISIBLE_ITEM_COUNT || allDayBandExpanded,
              showTime: false,
              showSecondary: !compactWeekAllDay,
              showStartHandle: !continuesBefore,
              showEndHandle: !continuesAfter
            })}
          </div>`
        )).join('');
      const allDayRows = Math.max(1, allDayLanes.length);
      const hiddenAllDayByDay = compactWeekAllDay ? days.map((day, dayIndex) => {
        const gridColumn = dayIndex + 2;
        const hiddenEntries = allDayEntries.filter((entry) => entry.laneIndex >= WEEK_ALL_DAY_VISIBLE_ITEM_COUNT && entry.startCol <= gridColumn && entry.endCol > gridColumn);
        const maximumLane = hiddenEntries.length ? Math.max(...hiddenEntries.map((entry) => entry.laneIndex)) : WEEK_ALL_DAY_VISIBLE_ITEM_COUNT - 1;
        return {
          day,
          dayIndex,
          gridColumn,
          count:hiddenEntries.length,
          scroll:Math.max(0, (maximumLane - WEEK_ALL_DAY_VISIBLE_ITEM_COUNT + 1) * WEEK_ALL_DAY_ITEM_STEP_PX),
          scrollSteps:Math.max(0, maximumLane - WEEK_ALL_DAY_VISIBLE_ITEM_COUNT + 1),
        };
      }) : [];
      const hiddenAllDayCount = hiddenAllDayByDay.reduce((count, dayOverflow) => count + dayOverflow.count, 0);
      const allDayExpansionKey = `week-all-day:${dateKey(viewStart)}`;
      const allDayExpanded = hiddenAllDayCount > 0 && expandedMonthDates.has(allDayExpansionKey);
      const initialAllDayController = hiddenAllDayByDay.findIndex((dayOverflow) => dayOverflow.count > 0);
      const compactAllDayHeight = hiddenAllDayCount > 0
        ? (allDayExpanded ? WEEK_ALL_DAY_ITEM_TOP_PX + allDayRows * WEEK_ALL_DAY_ITEM_STEP_PX + 22 : WEEK_ALL_DAY_COLLAPSED_HEIGHT_PX)
        : Math.max(54, 12 + allDayRows * WEEK_ALL_DAY_ITEM_STEP_PX);
      const allDayGridHeight = compactWeekAllDay ? compactAllDayHeight : Math.max(54, 12 + allDayRows * 48);
      // Day columns shrink to fit the space available (a full week at
      // desktop/tablet widths shows Saturday); the grid only scrolls sideways
      // once columns would get narrower than this.
      const timedDayMinWidth = days.length >= 7 ? 60 : 120;
      const timedGridMinWidth = 62 + days.length * timedDayMinWidth;
      // Grid slots are written day by day (each placed explicitly in its
      // row/column), so Tab walks one day's items in time order before the
      // next day's.
      const timedEntries = visibleItems.map(normalizeRangeItem);
      const allDayOverflowButtons = hiddenAllDayByDay.map((dayOverflow) => dayOverflow.count > 0 ? `<button type="button" class="prs-week-all-day-overflow ${String(allDayExpanded && dayOverflow.dayIndex === initialAllDayController ? 'is-controller' : '')}" style="grid-column:${String(dayOverflow.gridColumn)}" data-prs-week-all-day-overflow data-prs-week-all-day-count="${String(dayOverflow.count)}" data-prs-week-all-day-scroll="${String(dayOverflow.scroll)}" data-prs-week-all-day-scroll-steps="${String(dayOverflow.scrollSteps)}" aria-expanded="${String(allDayExpanded && dayOverflow.dayIndex === initialAllDayController ? 'true' : 'false')}" aria-label="${String(allDayExpanded && dayOverflow.dayIndex === initialAllDayController ? 'Show fewer all-day items' : `Show ${dayOverflow.count} more all-day ${dayOverflow.count === 1 ? 'item' : 'items'} on ${dayOverflow.day.toLocaleDateString([], { weekday:'long', month:'short', day:'numeric' })}`)}"><span class="prs-week-all-day-overflow-more"><span class="prs-more-text">${((v7) => globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_ffbd4fa895be2c",`+ ${v7} more`,{v7}) ?? `+ ${v7} more`)(dayOverflow.count)}</span><span class="prs-more-count" aria-hidden="true">+${String(dayOverflow.count)}</span></span><span class="prs-week-all-day-overflow-less"><i class="fas fa-chevron-up prs-more-count" aria-hidden="true"></i><span class="prs-more-text">${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_b55d24ab7e316b","Show less") ?? "Show less")}</span></span></button>` : '').join('');
      return `<div class="prs-surface"><div class="prs-time-grid prs-time-header-grid${days.some((day) => daySky(day, 'chip')) ? ' prs-has-sky' : ''}" style="--prs-days:${String(days.length)};--prs-grid-min:${String(timedGridMinWidth)}px">
        <div class="prs-time-head prs-time-zone">${esc(window.FirstMateCompanyTime?.label?.(days[0]) || '')}</div>
        ${String(days.map((day) => { const sky = daySky(day, timedDayCount > 1 && options.mobileLayout === true ? 'icon' : 'chip'); return `<div class="prs-day-head ${dayTemporalClass(day)}${sky ? ' has-sky' : ''}" data-prs-head-date="${esc(dateKey(day))}"><span class="prs-day-head-desktop">${esc(day.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' }))}</span><span class="prs-day-head-mobile"><span>${esc(day.toLocaleDateString([], { weekday:'short' }))}</span><strong>${esc(day.toLocaleDateString([], { day:'numeric' }))}</strong></span>${sky}${dayOpenButton(day)}</div>`; }).join(''))}
      </div><div class="prs-all-day-grid ${String(compactWeekAllDay ? 'week-overflow' : '')} ${String(hiddenAllDayCount > 0 ? 'has-overflow' : '')} ${String(allDayExpanded ? 'expanded' : '')}" style="--prs-days:${String(days.length)};--prs-grid-min:${String(timedGridMinWidth)}px;height:${String(allDayGridHeight)}px;min-height:${String(allDayGridHeight)}px;grid-template-rows:${String(allDayGridHeight)}px" data-prs-week-all-day-key="${String(esc(allDayExpansionKey))}" data-prs-week-all-day-collapsed-height="${String(WEEK_ALL_DAY_COLLAPSED_HEIGHT_PX)}" data-prs-week-all-day-expanded-height="${String(WEEK_ALL_DAY_ITEM_TOP_PX + allDayRows * WEEK_ALL_DAY_ITEM_STEP_PX + 22)}">
        <div class="prs-all-day-label-cell"><span class="prs-all-day-label-desktop">${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_42b02bf1587e27","All day") ?? "All day")}</span><span class="prs-all-day-label-mobile">${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_61df468d92e238","All") ?? "All")}<br>${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_0cd216c9c0268f","day") ?? "day")}</span></div>
        ${String(days.map((day, index) => `<div class="prs-all-day-cell ${dayTemporalClass(day)}" style="grid-column:${index + 2};grid-row:1" data-prs-date="${esc(dateKey(day))}" data-prs-allday="1"></div>`).join(''))}
        ${String(allDayBars)}
        ${String(allDayOverflowButtons)}
      </div><div class="prs-time-grid prs-time-body" style="--prs-days:${String(days.length)};--prs-grid-min:${String(timedGridMinWidth)}px">
        ${String(slots.map((minute, rowIndex) => `<div class="prs-time-label" style="grid-row:${rowIndex + 1};grid-column:1">${esc(timeLabel(minute))}</div>`).join(''))}
        ${String(days.map((day, dayIndex) => slots.map((minute, rowIndex) => {
            const key = dateKey(day);
            const time = `${String(Math.floor(minute / 60)).padStart(2,'0')}:${String(minute % 60).padStart(2,'0')}`;
            const slotStart = dateAt(key, time);
            const slotEnd = new Date(slotStart.getTime() + renderSlotMinutes * 60000);
            const chips = timedEntries.flatMap(({ item, range }) => {
              if (!rangeItemIsTimed(item) || timedRangeSpansDays(range)) return [];
              return timedSegments(item, range, viewStart, viewEnd).filter(({ segmentRange }) => (
                segmentRange.start < slotEnd && segmentRange.end > slotStart && dateKey(segmentRange.start) === key && rowStartMinute(segmentRange.start) === minute
              ));
            });
            return `<div class="prs-slot ${dayTemporalClass(day)} ${chips.length ? 'has-chip' : ''}" style="grid-row:${rowIndex + 1};grid-column:${dayIndex + 2}" data-prs-date="${esc(key)}" data-prs-time="${esc(time)}">${chips.map(({ item, range, segmentRange, continuesBefore, continuesAfter, beginsHere }) => {
              const geometry = timedChipGeometry(segmentRange.start, segmentRange.end);
              return chipHtml({ ...item, all_day:false, schedule_granularity:'time' }, range, {
                draft: item.__draft === true || item.id === '__draft',
                suspended: item.__draft === true && item.__activeDraft !== true,
                confirmable: item.__activeDraft === true && draftsConfirmable,
                mode,
                day: key,
                chipClass: `${geometry.classes} ${continuesBefore ? 'continues-before' : ''} ${continuesAfter ? 'continues-after' : ''}`,
                chipStyle: geometry.style,
                showDetails: true,
                continuation: !beginsHere,
                stickyHead: true,
                showStartHandle: !continuesBefore,
                showEndHandle: !continuesAfter
              });
            }).join('')}</div>`;
          }).join('')).join(''))}
      </div></div>`;
    };
    // Scroll position survives re-renders: from the surface being replaced in
    // this mount, or — when the host recreates the mount — from memory keyed
    // by options.stateKey (or the mount id). Month rows only reuse their own
    // month's position; timed views keep the time of day across dates/modes.
    const viewportSignature = mode === 'month' ? `month:${anchor.getFullYear()}-${anchor.getMonth()}` : 'timed';
    const viewportStateBase = clean(options.stateKey) || (container.id ? `#${container.id}` : '');
    const viewportMemoryKey = mode !== 'list' && viewportStateBase ? `${viewportStateBase}|${viewportSignature}` : '';
    const previousSurface = container.querySelector('.prs-surface');
    const previousViewport = previousSurface && previousSurface.dataset.prsViewport === viewportSignature
      ? { top:Number(previousSurface.scrollTop || 0), left:Number(previousSurface.scrollLeft || 0), spacer:monthRevealSpacer(previousSurface) }
      : (viewportMemoryKey ? scheduleViewports.get(viewportMemoryKey) : null);
    const previousScrollTop = Number(previousViewport?.top || 0);
    const previousScrollLeft = Number(previousViewport?.left || 0);
    // Opt-in (placementHint: true or a string): hosts that show their own
    // placement banner leave it off so the hint is not duplicated.
    const placementHintText = clickPlacement && (options.placementHint === true || typeof options.placementHint === 'string')
      ? clean(options.placementHint === true ? '' : options.placementHint) || (mode === 'month'
        ? (globalThis.PlatformLanguage?.text("platform-schedule-view","m_place_hint_month","Click an empty spot on a day to place it") ?? "Click an empty spot on a day to place it")
        : (globalThis.PlatformLanguage?.text("platform-schedule-view","m_place_hint_timed","Click an empty time or day to place it") ?? "Click an empty time or day to place it"))
      : '';
    const placementHintHtml = placementHintText && mode !== 'list'
      ? `<div class="prs-placement-hint" role="status"><i class="fas fa-hand-pointer" aria-hidden="true"></i><span>${esc(placementHintText)}</span><kbd>Esc</kbd><span>${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_place_hint_cancel","cancels") ?? "cancels")}</span></div>`
      : '';
    const wrapHtml = `<div class="prs-wrap ${mode === 'day' ? 'mode-day' : ''} ${readOnly ? 'readonly' : ''} ${allowCreate ? '' : 'no-create'} ${allowEventDrag ? '' : 'events-click-only'} ${clickPlacement ? 'placement-active' : ''} ${showToolbar ? '' : 'no-toolbar'} ${options.mobileLayout === true ? 'mobile-layout' : ''} ${mode === 'list' ? 'list-mode' : ''} ${touchControls ? 'prs-touch-controls' : ''}"${touchZoom ? ` style="--prs-touch-slot-h:${slotHeight}px"` : ''}>${showToolbar ? toolbar : ''}${mode === 'list' ? renderList() : mode === 'month' ? renderMonth() : renderTimed()}${placementHintHtml}</div>`;
    /* Swiped to this page (GP-41): its preview, already painted, stays on top
     * while this render goes in underneath, and fades out once the render
     * has painted. Replacing it at once left the phone a blank frame while
     * the new page was drawn. A touch takes it away at once. */
    const drawnSignature = `range|${mode}|${dateKey(anchor)}|${timedDayCount}|${options.mobileLayout === true ? 'mobile' : ''}`;
    const adoptSwipePeek = !!swipeHandoff && swipeHandoff.host.parentNode === container && swipeHandoff.mode === mode && swipeHandoff.date === dateKey(anchor);
    if (adoptSwipePeek) {
      Array.from(container.childNodes).forEach((node) => { if (node !== swipeHandoff.host) node.remove(); });
      swipeHandoff.host.insertAdjacentHTML('beforebegin', wrapHtml);
      container.__psvDrawn = { signature:drawnSignature, node:swipeHandoff.host.previousElementSibling };
      let frame = 0;
      let timer = 0;
      const release = () => {
        window.cancelAnimationFrame(frame);
        clearTimeout(timer);
        container.removeEventListener('pointerdown', release, true);
        container.removeEventListener('wheel', release, true);
        if (container.__prsSwipeHeld === release) container.__prsSwipeHeld = null;
        swipeHandoff.dispose();
      };
      container.__prsSwipeHeld = release;
      container.addEventListener('pointerdown', release, true);
      container.addEventListener('wheel', release, { capture:true, passive:true });
      frame = window.requestAnimationFrame(() => {
        frame = window.requestAnimationFrame(() => {
          swipeHandoff.host.style.transition = `opacity ${SWIPE_HANDOFF_FADE_MS}ms linear`;
          swipeHandoff.host.style.opacity = '0';
          timer = setTimeout(release, SWIPE_HANDOFF_FADE_MS + 30);
        });
      });
    } else {
      // GP-411: the same view drawn again with new data is patched (patchScheduleMount); a view change redraws.
      patchScheduleMount(container, wrapHtml, drawnSignature);
      swipeHandoff?.dispose();
    }
    const surfaceNode = container.querySelector('.prs-surface');
    if (surfaceNode) surfaceNode.dataset.prsViewport = viewportSignature;
    // A timed item's sticky header stops under the day header and all-day
    // band (GP-548). Their heights come from the host's CSS and change when
    // the band expands, so they are measured when they resize, not on scroll.
    if (mode === 'month' && options.mobileLayout !== true && typeof ResizeObserver === 'function') {
      let settle = 0;
      const roomObserver = new ResizeObserver(() => {
        clearTimeout(settle);
        settle = setTimeout(() => {
          if (listenerSignal?.aborted || drag || !container.clientHeight || monthLanesFor(container.clientHeight) === monthLanes) return;
          renderProjectRangeScheduler(container, options);
        }, 160);
      });
      roomObserver.observe(container);
      listenerSignal?.addEventListener('abort', () => { clearTimeout(settle); roomObserver.disconnect(); }, { once:true });
    }
    if (surfaceNode && !['list','month'].includes(mode) && typeof ResizeObserver === 'function') {
      const bands = [...surfaceNode.querySelectorAll(':scope > .prs-time-header-grid, :scope > .prs-all-day-grid')];
      const syncStickyTop = () => {
        const top = `${Math.round(bands.reduce((sum, band) => sum + band.offsetHeight, 0))}px`;
        // On the mount, not the surface: a patched redraw compares the surface's attributes with its markup.
        if (container.style.getPropertyValue('--prs-timed-sticky-top') !== top) container.style.setProperty('--prs-timed-sticky-top', top);
      };
      const stickyObserver = new ResizeObserver(syncStickyTop);
      bands.forEach((band) => stickyObserver.observe(band));
      listenerSignal?.addEventListener('abort', () => stickyObserver.disconnect(), { once:true });
    }
    // Next, previous and Today slide the new period in from the side it
    // comes from (GP-549). A swipe has already moved it; a redraw of the
    // same period (new data) does not move.
    const drawnPeriod = { mode, key:mode === 'month' ? `${anchor.getFullYear()}-${String(anchor.getMonth() + 1).padStart(2, '0')}` : dateKey(timedStartDay), days:timedDayCount };
    const lastPeriod = container.__prsDrawnPeriod;
    container.__prsDrawnPeriod = drawnPeriod;
    if (!adoptSwipePeek && mode !== 'list' && surfaceNode && lastPeriod && lastPeriod.mode === mode && lastPeriod.days === drawnPeriod.days && lastPeriod.key !== drawnPeriod.key) {
      slideInPeriod(surfaceNode, mode, drawnPeriod.key > lastPeriod.key ? 1 : -1);
    } else if (surfaceNode && lastPeriod && (lastPeriod.mode !== mode || lastPeriod.days !== drawnPeriod.days) && !root.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      surfaceNode.animate?.([{ opacity:.2 }, { opacity:1 }], EVENT_MOTION);
    }
    // Use the row height the host's CSS actually produced (phones: 48px), so
    // chips line up with their hours and the initial scroll lands on the
    // requested hour.
    const relayoutTimedChips = () => {
      container.querySelectorAll('.prs-time-body .prs-work-chip.timed').forEach((chip) => {
        const rangeStart = new Date(chip.dataset.prsRangeStart || '');
        const rangeEnd = new Date(chip.dataset.prsRangeEnd || '');
        const day = clean(chip.dataset.prsDay);
        if (!day || !Number.isFinite(rangeStart.getTime()) || !Number.isFinite(rangeEnd.getTime())) return;
        const dayStart = dateAt(day, '00:00');
        const dayEnd = addDays(dayStart, 1);
        const segmentStart = rangeStart > dayStart ? rangeStart : dayStart;
        const segmentEnd = rangeEnd < dayEnd ? rangeEnd : dayEnd;
        if (segmentEnd <= segmentStart) return;
        const geometry = timedChipGeometry(segmentStart, segmentEnd);
        chip.style.top = `${geometry.top}px`;
        chip.style.height = `${geometry.height}px`;
        chip.style.minHeight = `${geometry.height}px`;
        chip.classList.toggle('compact-confirm', geometry.classes.includes('compact-confirm'));
        chip.classList.toggle('prs-short', geometry.classes.includes('prs-short'));
      });
    };
    if (!['list','month'].includes(mode)) {
      const firstRow = container.querySelector('.prs-time-body .prs-slot');
      const measuredRow = Number(firstRow?.getBoundingClientRect?.().height || firstRow?.offsetHeight || 0);
      if (measuredRow > 0 && Math.abs(measuredRow - slotHeight) > 0.5) {
        slotHeight = measuredRow;
        relayoutTimedChips();
      }
    }
    /* The selected event (FM-441, touchControls): its chips are marked and,
     * when it may be resized, carry translucent bars on the edges that can
     * move (above/below in the time grid, left/right on day bars). While the
     * tray is open the surface gets room below the last row so an event at
     * the end of the day can still scroll above the tray. */
    const applyTouchSelection = () => {
      if (!touchControls) return;
      const selection = container.__prsTouchSelection || null;
      const selectedId = String(selection?.eventId || '');
      container.querySelectorAll('.prs-work-chip.prs-touch-selected').forEach((chip) => {
        if (selectedId && String(chip.dataset.prsEventId || '') === selectedId) return;
        chip.classList.remove('prs-touch-selected');
        chip.querySelectorAll(':scope > .prs-touch-handle').forEach((handle) => handle.remove());
      });
      const surface = container.querySelector('.prs-surface');
      let spacer = surface?.querySelector(':scope > .prs-touch-tray-space') || null;
      const space = selectedId ? Math.max(0, Number(selection?.space || 0)) : 0;
      if (surface && space > 0) {
        if (!spacer) {
          spacer = document.createElement('div');
          spacer.className = 'prs-touch-tray-space';
          spacer.setAttribute('aria-hidden', 'true');
          surface.appendChild(spacer);
        }
        spacer.style.height = `${space}px`;
      } else spacer?.remove();
      if (!selectedId) return;
      const item = eventByRenderedId(selectedId);
      const resizable = !!item && allowEventDrag && !clickPlacement && itemCanAdjustRange(item);
      container.querySelectorAll(`.prs-work-chip[data-prs-event-id="${cssEscape(selectedId)}"]`).forEach((chip) => {
        if (chip.matches('.live-preview,.preview,.drag-preview,.prs-month-day-peek-chip')) return;
        chip.classList.add('prs-touch-selected');
        if (!resizable || chip.querySelector(':scope > .prs-touch-handle')) return;
        [['start', 'no-start-handle'], ['end', 'no-end-handle']].forEach(([edge, blocked]) => {
          if (chip.classList.contains(blocked)) return;
          const handle = document.createElement('span');
          handle.className = `prs-touch-handle ${edge}`;
          handle.dataset.prsTouchHandle = edge;
          handle.setAttribute('aria-hidden', 'true');
          chip.appendChild(handle);
        });
      });
    };
    container.__prsApplyTouchSelection = applyTouchSelection;
    applyTouchSelection();
    if (mode !== 'list' && (previousScrollTop > 0 || previousScrollLeft > 0)) {
      const scroll = surfaceNode;
      if (scroll) {
        // The month's reveal spacer comes back first, so a position that
        // needed it isn't clamped into a cut-off row.
        if (mode === 'month') setMonthRevealSpacer(scroll, previousViewport?.spacer);
        scroll.scrollTop = previousScrollTop;
        scroll.scrollLeft = previousScrollLeft;
      }
    } else if (!['list','month'].includes(mode) && Number.isFinite(Number(options.initialScrollMinute))) {
      const scroll = surfaceNode;
      const timeGrid = container.querySelector('.prs-time-grid:not(.prs-time-header-grid)');
      if (scroll && timeGrid) {
        // Land on the top of the row holding the requested minute, so that
        // hour (label and items starting in it) is fully visible.
        const requestedMinute = Math.max(workStart, Math.min(workEnd - renderSlotMinutes, Number(options.initialScrollMinute)));
        const initialMinute = workStart + Math.floor((requestedMinute - workStart) / renderSlotMinutes) * renderSlotMinutes;
        const rowOffset = ((initialMinute - workStart) / renderSlotMinutes) * slotHeight;
        // The day header and all-day band are sticky over the grid; land the
        // requested hour below them and clear of the drag auto-scroll zone
        // under them (a little of the hour before shows above it), so the
        // first items in view can be dragged without scrolling the grid.
        const stickyHeight = Number(container.querySelector('.prs-time-header-grid')?.offsetHeight || 0) + Number(container.querySelector('.prs-all-day-grid')?.offsetHeight || 0);
        const clearance = Math.min(DRAG_AUTO_SCROLL_EDGE_PX - 4, Math.max(6, Math.round(slotHeight * 0.75)));
        scroll.scrollTop = Math.max(0, timeGrid.offsetTop + rowOffset - stickyHeight - clearance);
      }
    }
    if (surfaceNode && viewportMemoryKey) {
      scheduleViewports.set(viewportMemoryKey, { top:surfaceNode.scrollTop, left:surfaceNode.scrollLeft, spacer:monthRevealSpacer(surfaceNode) });
      surfaceNode.addEventListener('scroll', () => {
        scheduleViewports.set(viewportMemoryKey, { top:surfaceNode.scrollTop, left:surfaceNode.scrollLeft, spacer:monthRevealSpacer(surfaceNode) });
      }, { passive:true, signal:listenerSignal });
    }
    // Current-time line across today's column in Day / 4 Day / Week. It is
    // drawn only while its slot has a size: a grid rendered unseen (a hidden
    // tab, the spare project frame, a minimized window) reads every offset as
    // 0, which left a lone red dot on the 12 AM row (GP-515). The grid's
    // resize observer draws it once the layout is real, and again when the
    // columns change width.
    const paintNowLine = () => {
      const grid = container.querySelector('.prs-time-body');
      if (!grid || !grid.isConnected) return false;
      const lines = [...grid.querySelectorAll('.prs-now-line')];
      const now = new Date();
      const nowMinute = now.getHours() * 60 + now.getMinutes();
      const rowMinute = workStart + Math.floor((nowMinute - workStart) / renderSlotMinutes) * renderSlotMinutes;
      const slot = nowMinute >= workStart && nowMinute < workEnd
        ? grid.querySelector(`.prs-slot[data-prs-date="${dateKey(now)}"][data-prs-time="${timeString(rowMinute)}"]`)
        : null;
      const width = slot ? slot.offsetWidth : 0;
      const height = slot ? slot.offsetHeight : 0;
      if (!width || !height) {
        lines.forEach((node) => node.remove());
        return true;
      }
      lines.slice(1).forEach((node) => node.remove());
      let line = lines[0];
      if (!line) {
        line = document.createElement('div');
        line.className = 'prs-now-line';
        line.setAttribute('aria-hidden', 'true');
        grid.appendChild(line);
      }
      const place = { left:`${slot.offsetLeft}px`, width:`${width}px`, top:`${slot.offsetTop + ((nowMinute - rowMinute) / renderSlotMinutes) * height - 1}px` };
      Object.entries(place).forEach(([key, value]) => { if (line.style[key] !== value) line.style[key] = value; });
      return true;
    };
    if (!['list','month'].includes(mode) && paintNowLine()) {
      const tick = () => { if (!paintNowLine()) stopNowLine(container); };
      const attention = root.PlatformAttention;
      const timer = attention?.every ? attention.every(60000, tick) : { stop:clearInterval.bind(null, setInterval(tick, 60000)) }; // PlatformAttention fallback
      const grid = container.querySelector('.prs-time-body');
      const observer = typeof ResizeObserver === 'function' && grid ? new ResizeObserver(() => paintNowLine()) : null;
      observer?.observe(grid);
      container.__prsNowTimer = { stop(){ timer.stop(); observer?.disconnect(); } };
    }
    container.querySelectorAll('[data-prs-nav]').forEach((btn) => btn.addEventListener('click', () => {
      const delta = Number(btn.dataset.prsNav || 0);
      const next = new Date(anchor);
      if (mode === 'month') next.setMonth(next.getMonth() + delta);
      else next.setDate(next.getDate() + delta * navDayCount);
      options.onNavigate?.(next, delta);
    }, { signal:listenerSignal }));
    container.querySelector('[data-prs-today]')?.addEventListener('click', () => options.onNavigate?.(new Date(), 0), { signal:listenerSignal });
    container.querySelectorAll('.prs-view-btn[data-prs-mode]').forEach((btn) => btn.addEventListener('click', () => options.onModeChange?.(btn.dataset.prsMode || 'month'), { signal:listenerSignal }));
    container.querySelectorAll('[data-prs-list-event-id]').forEach((button) => button.addEventListener('click', () => {
      const item = eventByRenderedId(button.dataset.prsListEventId || '');
      if (item) options.onEventClick?.(item, { element:button, action:'view' });
    }, { signal:listenerSignal }));
    const monthWeekRows = () => [...container.querySelectorAll('.prs-month-week')];
    // Items hidden below the third lane are not tab stops until their row
    // is expanded.
    function syncMonthLaneFocus(){
      monthWeekRows().forEach((week) => {
        const open = week.classList.contains('expanded');
        week.querySelectorAll('.prs-month-bar[data-prs-month-lane]').forEach((bar) => {
          const hidden = !open && Number(bar.dataset.prsMonthLane || 0) >= monthLanes;
          bar.querySelectorAll('.prs-work-chip').forEach((node) => node.setAttribute('tabindex', hidden ? '-1' : '0'));
          // Controls inside a chip hidden behind "+N" (lock, assignee) are
          // not invisible Tab stops either.
          bar.querySelectorAll('.prs-work-chip :is(button,a)').forEach((node) => {
            if (hidden && !node.hasAttribute('data-prs-lane-hidden')) {
              node.setAttribute('data-prs-lane-hidden', node.getAttribute('tabindex') ?? '');
              node.setAttribute('tabindex', '-1');
            } else if (hidden) node.setAttribute('tabindex', '-1'); else if (!hidden && node.hasAttribute('data-prs-lane-hidden')) {
              const previous = node.getAttribute('data-prs-lane-hidden');
              node.removeAttribute('data-prs-lane-hidden');
              if (previous) node.setAttribute('tabindex', previous); else node.removeAttribute('tabindex');
            }
          });
        });
      });
    }
    const collapseExpandedMonthRows = () => {
      const controller = container.querySelector('.prs-month-week.expanded [data-prs-month-overflow].is-controller');
      if (!controller) return false;
      controller.click();
      return true;
    };
    const setMonthWeekTrayHeight = (row, height) => {
      const pixels = `${Math.max(124, Number(height || 124))}px`;
      row.style.height = pixels;
      row.style.minHeight = pixels;
      row.style.flexBasis = pixels;
      row.style.flexGrow = '0';
      row.style.flexShrink = '0';
      if (row.__prsMonthTrayAnchorSurface) {
        void row.offsetHeight;
        row.__prsMonthTrayAnchorSurface.scrollTop = row.__prsMonthTrayAnchorScrollTop;
      }
    };
    const lockMonthWeekTrayRows = (activeWeek = null) => {
      const rows = monthWeekRows();
      const siblingHeights = rows.filter((row) => row !== activeWeek && !row.classList.contains('expanded'))
        .map((row) => row.getBoundingClientRect().height)
        .filter((height) => Number.isFinite(height) && height >= 124);
      const collapsedReference = siblingHeights.length ? Math.min(...siblingHeights) : 124;
      // Measure every row before pinning any: pinning one row (with its
      // height transition running) would hand its space to the rows measured
      // after it, leaving the month with uneven rows. The pin itself is
      // instant; only the expanding/collapsing row animates afterwards.
      const measured = rows.map((row) => row.getBoundingClientRect().height);
      rows.forEach((row, index) => {
        const measuredHeight = measured[index];
        if (!row.dataset.prsMonthTrayBaseHeight) {
          const baseHeight = row === activeWeek && row.classList.contains('expanded') ? collapsedReference : measuredHeight;
          row.dataset.prsMonthTrayBaseHeight = String(Math.max(124, baseHeight));
        }
        row.style.transition = 'none';
        setMonthWeekTrayHeight(row, measuredHeight);
      });
      void rows[0]?.offsetHeight;
      rows.forEach((row) => row.style.removeProperty('transition'));
    };
    const releaseMonthWeekTrayRows = () => {
      if (container.querySelector('.prs-month-week.expanded')) return;
      monthWeekRows().forEach((row) => {
        row.style.removeProperty('height');
        row.style.removeProperty('min-height');
        row.style.removeProperty('flex-basis');
        row.style.removeProperty('flex-grow');
        row.style.removeProperty('flex-shrink');
        delete row.dataset.prsMonthTrayBaseHeight;
      });
    };
    const holdMonthWeekTrayAnchor = (week, duration = 340) => {
      const surface = week.closest('.prs-surface');
      if (!surface) return;
      if (week.__prsMonthTrayAnchorFrame) cancelAnimationFrame(week.__prsMonthTrayAnchorFrame);
      const hoverAnchor = week.__prsMonthTrayHoverAnchor;
      const anchorTop = Number.isFinite(hoverAnchor?.top) ? hoverAnchor.top : week.getBoundingClientRect().top;
      const anchorScrollTop = Number.isFinite(hoverAnchor?.scrollTop) ? hoverAnchor.scrollTop : surface.scrollTop;
      surface.scrollTop = anchorScrollTop;
      const startedAt = Date.now();
      week.__prsMonthTrayAnchorSurface = surface;
      week.__prsMonthTrayAnchorScrollTop = anchorScrollTop;
      const hold = () => {
        const delta = week.getBoundingClientRect().top - anchorTop;
        if (Math.abs(delta) > 0.5) surface.scrollTop += delta;
        if (Date.now() - startedAt < duration) week.__prsMonthTrayAnchorFrame = requestAnimationFrame(hold);
        else {
          week.__prsMonthTrayAnchorFrame = null;
          week.__prsMonthTrayAnchorSurface = null;
          week.__prsMonthTrayAnchorScrollTop = null;
          week.__prsMonthTrayHoverAnchor = null;
        }
      };
      week.__prsMonthTrayAnchorFrame = requestAnimationFrame(hold);
    };
    container.querySelectorAll('[data-prs-month-overflow]').forEach((btn) => {
      const week = btn.closest('.prs-month-week');
      if (!week) return;
      const dayIndex = String(btn.dataset.prsMonthDay || '');
      const peek = week.querySelector(`[data-prs-month-day-peek="${dayIndex}"]`);
      const resetPeeks = () => {
        week.querySelectorAll('[data-prs-month-day-peek]').forEach((node) => {
          node.classList.remove('active','is-controller');
          node.style.setProperty('--prs-month-day-scroll-y', '0px');
        });
      };
      const peekAtOverflow = () => {
        if (week.classList.contains('expanded') || !peek) return;
        const surface = week.closest('.prs-surface');
        week.__prsMonthTrayHoverAnchor = {
          top:week.getBoundingClientRect().top,
          scrollTop:surface?.scrollTop || 0,
        };
        resetPeeks();
        const scroll = Math.max(0, Number(btn.dataset.prsMonthScroll || 0));
        const scrollSteps = Math.max(0, Number(btn.dataset.prsMonthScrollSteps || 0));
        const duration = scrollSteps <= 4 ? 180 : Math.min(1800, 280 + (scrollSteps - 4) * 180);
        peek.style.setProperty('--prs-month-day-scroll-duration', `${duration}ms`);
        peek.style.setProperty('--prs-month-day-scroll-y', '0px');
        peek.classList.add('active');
        void peek.offsetHeight;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (peek.classList.contains('active') && !week.classList.contains('expanded')) {
            peek.style.setProperty('--prs-month-day-scroll-y', `${-scroll}px`);
          }
        }));
      };
      const resetOverflowPeek = () => {
        if (!week.classList.contains('expanded')) resetPeeks();
      };
      btn.addEventListener('pointerdown', (event) => {
        event.stopPropagation();
        btn.setPointerCapture?.(event.pointerId);
      }, { signal:listenerSignal });
      // The peek stays open while the pointer moves from "+N" onto it, so
      // its items can be clicked (they open like any chip).
      let peekCloseTimer = 0;
      const cancelPeekClose = () => {
        if (peekCloseTimer) clearTimeout(peekCloseTimer);
        peekCloseTimer = 0;
      };
      const schedulePeekClose = () => {
        cancelPeekClose();
        peekCloseTimer = setTimeout(() => {
          peekCloseTimer = 0;
          resetOverflowPeek();
        }, 160);
      };
      btn.addEventListener('pointerenter', () => {
        cancelPeekClose();
        if (!peek?.classList.contains('active')) peekAtOverflow();
      }, { signal:listenerSignal });
      btn.addEventListener('pointerleave', schedulePeekClose, { signal:listenerSignal });
      btn.addEventListener('focus', peekAtOverflow, { signal:listenerSignal });
      btn.addEventListener('blur', resetOverflowPeek, { signal:listenerSignal });
      peek?.addEventListener('pointerenter', () => { if (peek.classList.contains('active')) cancelPeekClose(); }, { signal:listenerSignal });
      peek?.addEventListener('pointerleave', (event) => {
        if (event.relatedTarget && btn.contains(event.relatedTarget)) return;
        schedulePeekClose();
      }, { signal:listenerSignal });
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        btn.blur();
        const expanded = week.classList.contains('expanded') && btn.classList.contains('is-controller');
        lockMonthWeekTrayRows(week);
        holdMonthWeekTrayAnchor(week);
        if (week.__prsMonthTrayTimer) clearTimeout(week.__prsMonthTrayTimer);
        resetPeeks();
        week.querySelectorAll('[data-prs-month-overflow]').forEach((control) => {
          const count = Math.max(0, Number(control.dataset.prsMonthCount || 0));
          control.classList.remove('is-controller');
          control.setAttribute('aria-expanded', 'false');
          control.setAttribute('aria-label', ((v0,v1) => globalThis.PlatformLanguage?.text("platform-schedule-view","m_38fb2efd2cc400",`Show ${v0} more ${v1}`,{v0,v1}) ?? `Show ${v0} more ${v1}`)(count,count === 1 ? 'item' : 'items'));
        });
        if (!expanded) {
          const expandedHeight = Math.max(124, Number(btn.dataset.prsMonthExpandedHeight || 124));
          week.style.setProperty('--prs-month-expanded-height', `${expandedHeight}px`);
          week.classList.remove('collapsing');
          week.classList.add('expanded');
          btn.classList.add('is-controller');
          btn.setAttribute('aria-expanded', 'true');
          btn.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("platform-schedule-view","m_4c1e003542095e","Show fewer items") ?? "Show fewer items"));
          void week.offsetHeight;
          requestAnimationFrame(() => setMonthWeekTrayHeight(week, expandedHeight));
          // Once the row has grown (and the anchor hold ended), bring its
          // bottom into view, e.g. when the last row of the month expands.
          week.__prsMonthTrayRevealTimer = setTimeout(() => {
            week.__prsMonthTrayRevealTimer = null;
            const surface = week.closest('.prs-surface');
            if (!surface || !week.isConnected || !week.classList.contains('expanded')) return;
            const rowRect = week.getBoundingClientRect();
            const surfaceRect = surface.getBoundingClientRect();
            const headBottom = container.querySelector('.prs-month-head-row')?.getBoundingClientRect().bottom ?? surfaceRect.top;
            const hiddenBelow = rowRect.bottom - surfaceRect.bottom;
            if (hiddenBelow > 1) surface.scrollBy({ top:Math.max(0, Math.min(hiddenBelow + 4, rowRect.top - headBottom)), behavior:'smooth' });
          }, 380);
        } else {
          if (week.__prsMonthTrayRevealTimer) clearTimeout(week.__prsMonthTrayRevealTimer);
          week.__prsMonthTrayRevealTimer = null;
          const collapsedHeight = Math.max(124, Number(week.dataset.prsMonthTrayBaseHeight || 124));
          week.style.setProperty('--prs-month-expanded-height', '124px');
          week.classList.add('collapsing');
          week.classList.remove('expanded');
          void week.offsetHeight;
          requestAnimationFrame(() => setMonthWeekTrayHeight(week, collapsedHeight));
          week.__prsMonthTrayTimer = setTimeout(() => {
            week.classList.remove('collapsing');
            week.__prsMonthTrayTimer = null;
            releaseMonthWeekTrayRows();
          }, 320);
        }
        syncMonthLaneFocus();
        options.onMonthExpansionChange?.([...container.querySelectorAll('[data-prs-month-overflow].is-controller')].map((control) => control.dataset.prsMonthDate).filter(Boolean));
      }, { signal:listenerSignal });
    });
    syncMonthLaneFocus();
    container.querySelectorAll('[data-prs-week-all-day-overflow]').forEach((btn) => {
      const band = btn.closest('.prs-all-day-grid.week-overflow');
      if (!band) return;
      const resetPeek = () => {
        band.classList.remove('peeking');
        band.style.setProperty('--prs-week-all-day-scroll-y', '0px');
      };
      const previewOverflow = () => {
        if (band.classList.contains('expanded')) return;
        const scroll = Math.max(0, Number(btn.dataset.prsWeekAllDayScroll || 0));
        const steps = Math.max(0, Number(btn.dataset.prsWeekAllDayScrollSteps || 0));
        const duration = steps <= 4 ? 180 : Math.min(1800, 280 + (steps - 4) * 180);
        band.style.setProperty('--prs-week-all-day-scroll-duration', `${duration}ms`);
        resetPeek();
        band.classList.add('peeking');
        void band.offsetHeight;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (!band.classList.contains('expanded') && band.classList.contains('peeking')) band.style.setProperty('--prs-week-all-day-scroll-y', `${-scroll}px`);
        }));
      };
      btn.addEventListener('pointerdown', (event) => {
        event.stopPropagation();
        btn.setPointerCapture?.(event.pointerId);
      }, { signal:listenerSignal });
      btn.addEventListener('pointerenter', previewOverflow, { signal:listenerSignal });
      btn.addEventListener('pointerleave', resetPeek, { signal:listenerSignal });
      btn.addEventListener('focus', previewOverflow, { signal:listenerSignal });
      btn.addEventListener('blur', resetPeek, { signal:listenerSignal });
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        resetPeek();
        const expanded = !band.classList.contains('expanded') || !btn.classList.contains('is-controller');
        band.classList.toggle('expanded', expanded);
        band.querySelectorAll('[data-prs-week-all-day-overflow]').forEach((control) => {
          const count = Math.max(0, Number(control.dataset.prsWeekAllDayCount || 0));
          control.classList.remove('is-controller');
          control.setAttribute('aria-expanded', 'false');
          control.setAttribute('aria-label', ((v0,v1) => globalThis.PlatformLanguage?.text("platform-schedule-view","m_df608fef6e546a",`Show ${v0} more all-day ${v1}`,{v0,v1}) ?? `Show ${v0} more all-day ${v1}`)(count,count === 1 ? 'item' : 'items'));
        });
        if (expanded) {
          btn.classList.add('is-controller');
          btn.setAttribute('aria-expanded', 'true');
          btn.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("platform-schedule-view","m_3935fe13124b65","Show fewer all-day items") ?? "Show fewer all-day items"));
        }
        // Items revealed by "+N more" become Tab stops (and stop being ones
        // when it collapses).
        band.querySelectorAll('.prs-all-day-bar-top.lane-overflow .prs-work-chip').forEach((node) => node.setAttribute('tabindex', expanded ? '0' : '-1'));
        const height = Math.max(54, Number(expanded ? band.dataset.prsWeekAllDayExpandedHeight : band.dataset.prsWeekAllDayCollapsedHeight));
        band.style.height = `${height}px`;
        band.style.minHeight = `${height}px`;
        band.style.gridTemplateRows = `${height}px`;
        const weekKey = String(band.dataset.prsWeekAllDayKey || '');
        const nextExpanded = new Set((Array.isArray(options.expandedMonthDates) ? options.expandedMonthDates : []).map(String));
        if (expanded && weekKey) nextExpanded.add(weekKey);
        else nextExpanded.delete(weekKey);
        options.onMonthExpansionChange?.([...nextExpanded]);
      }, { signal:listenerSignal });
    });

    let drag = null;
    const touchHoldToPlace = options.touchHoldToPlace === true;
    const touchSwipeNavigation = mode !== 'list' && (options.touchSwipeNavigation === true || touchHoldToPlace);
    const touchHoldDelayMs = Math.max(250, Number(options.touchHoldDelayMs || 360) || 360);
    let pendingTouchHold = null;
    let suppressTouchClickUntil = 0;
    let suppressTouchGestureClickUntil = 0;
    let touchGesture = null;
    const touchGestureScroller = container.querySelector('.prs-surface');
    const cancelTouchHold = () => {
      if (!pendingTouchHold) return;
      window.clearTimeout(pendingTouchHold.timer);
      pendingTouchHold.release?.();
      pendingTouchHold = null;
    };
    const armTouchHold = (event, activate) => {
      if (!touchHoldToPlace || event.pointerType !== 'touch') return false;
      // A second finger (a pinch) never starts a hold.
      if (pinch) return true;
      cancelTouchHold();
      suppressTouchClickUntil = Date.now() + 700;
      const pending = {
        pointerId:event.pointerId,
        startX:event.clientX,
        startY:event.clientY,
        timer:null,
        release:null
      };
      // The finger can lift anywhere (or the browser can cancel the touch);
      // watch the whole document so the hold never fires after release.
      const onRelease = (releaseEvent) => {
        if (releaseEvent.pointerId === pending.pointerId && pendingTouchHold === pending) cancelTouchHold();
      };
      document.addEventListener('pointerup', onRelease, true);
      document.addEventListener('pointercancel', onRelease, true);
      pending.release = () => {
        document.removeEventListener('pointerup', onRelease, true);
        document.removeEventListener('pointercancel', onRelease, true);
      };
      pending.timer = window.setTimeout(() => {
        if (pendingTouchHold !== pending) return;
        pendingTouchHold = null;
        pending.release();
        if (!container.isConnected) return;
        // The release that ends a hold (placing, drawing or dragging) is not
        // a tap: the calendar re-renders under the finger, so the browser's
        // follow-up click would open whatever item now sits there (chips
        // included), not the new draft.
        const onHeldRelease = (releaseEvent) => {
          if (releaseEvent.pointerId !== pending.pointerId) return;
          document.removeEventListener('pointerup', onHeldRelease, true);
          document.removeEventListener('pointercancel', onHeldRelease, true);
          if (releaseEvent.type === 'pointerup') suppressFollowUpClick(700);
        };
        document.addEventListener('pointerup', onHeldRelease, true);
        document.addEventListener('pointercancel', onHeldRelease, true);
        activate();
      }, touchHoldDelayMs);
      pendingTouchHold = pending;
      return true;
    };
    const cancelTouchHoldForMovement = (event) => {
      if (!pendingTouchHold || pendingTouchHold.pointerId !== event.pointerId) return;
      const dx = Number(event.clientX) - pendingTouchHold.startX;
      const dy = Number(event.clientY) - pendingTouchHold.startY;
      if (Math.hypot(dx, dy) > POINTER_DRAG_THRESHOLD) cancelTouchHold();
    };
    // The surface is touch-action:none (so hold-to-drag and swipe navigation
    // own the finger), which means we scroll it by hand and the browser adds
    // no momentum. A flick keeps gliding after the finger lifts, slowing like
    // a page scroll, and the next touch stops it (that touch is not a tap).
    let touchGlide = null;
    const stopTouchGlide = () => {
      if (!touchGlide) return false;
      window.cancelAnimationFrame(touchGlide.frame);
      touchGlide = null;
      return true;
    };
    const touchVelocity = (gesture) => {
      const now = performance.now();
      const samples = gesture.samples.filter((sample) => now - sample.t <= TOUCH_GLIDE_SAMPLE_MS);
      if (samples.length < 2) return 0;
      const first = samples[0];
      const last = samples[samples.length - 1];
      // The finger stopped before lifting: no glide.
      if (now - last.t > TOUCH_GLIDE_SAMPLE_MS / 2) return 0;
      const elapsed = Math.max(1, last.t - first.t);
      return (first.y - last.y) / elapsed;
    };
    const startTouchGlide = (velocity) => {
      stopTouchGlide();
      const scroller = touchGestureScroller;
      if (!scroller || Math.abs(velocity) < TOUCH_GLIDE_MIN_VELOCITY) return;
      const glide = {
        frame:0,
        velocity:Math.max(-TOUCH_GLIDE_MAX_VELOCITY, Math.min(TOUCH_GLIDE_MAX_VELOCITY, velocity)),
        top:Number(scroller.scrollTop || 0),
        at:performance.now()
      };
      const step = (now) => {
        if (touchGlide !== glide) return;
        if (!scroller.isConnected || listenerSignal?.aborted) { touchGlide = null; return; }
        const elapsed = Math.max(0, Math.min(64, now - glide.at));
        glide.at = now;
        const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        glide.top = Math.max(0, Math.min(maxTop, glide.top + glide.velocity * elapsed));
        scroller.scrollTop = glide.top;
        // Tell scroll-position memory (the month view keeps where the person
        // scrolled to) that this movement is still the person's own.
        scroller.dispatchEvent(new CustomEvent('prs-touch-glide'));
        glide.velocity *= Math.exp(-elapsed / TOUCH_GLIDE_DECAY_MS);
        if (Math.abs(glide.velocity) < TOUCH_GLIDE_STOP_VELOCITY || glide.top <= 0 || glide.top >= maxTop) { touchGlide = null; return; }
        glide.frame = window.requestAnimationFrame(step);
      };
      touchGlide = glide;
      glide.frame = window.requestAnimationFrame(step);
    };
    /* Swipe navigation follows the finger (FM-472). The day columns (in
     * Month, the weeks) move with it while the hour gutter stays, and the
     * next or previous period, rendered for real into a peek layer, slides
     * in beside them. On release the page settles: it turns when the finger
     * went far enough or flicked, and springs back otherwise. */
    let swipeTrack = null;
    let swipeSettle = null;
    const swipeTargetDate = (delta) => {
      const next = new Date(anchor);
      if (mode === 'month') next.setMonth(next.getMonth() + delta);
      else next.setDate(next.getDate() + delta * navDayCount);
      return next;
    };
    const beginSwipeTrack = () => {
      const wrap = container.querySelector(':scope > .prs-wrap');
      const surface = touchGestureScroller;
      if (!wrap || !surface?.isConnected || !surface.clientWidth) return null;
      stopTouchGlide();
      const gutter = mode === 'month' ? 0 : Number(surface.querySelector('.prs-time-head')?.offsetWidth || 0);
      const top = mode === 'month' ? Number(surface.querySelector('.prs-month-head-row')?.offsetHeight || 0) : 0;
      wrap.classList.add('prs-swiping');
      // A host with something new to draw waits for the finger: 'prs-swipe-end' says when.
      container.__prsSwiping = true;
      return { wrap, surface, width:surface.clientWidth, gutter, top, pages:surface.clientWidth - gutter, x:0, peeks:new Map(), containerPosition:null };
    };
    const disposeSwipePeek = (peek) => {
      const host = peek?.host;
      if (!host) return;
      try { host.__prsListenerAbort?.abort?.(); } catch {}
      stopNowLine(host);
      setContainerKeyHandler(host, null);
      host.remove();
    };
    // The neighbouring period, rendered once per direction with the same
    // options (no callbacks: it is only looked at), over the surface.
    const swipePeek = (track, delta) => {
      if (track.peeks.has(delta)) return track.peeks.get(delta);
      let peek = null;
      try {
        if (track.containerPosition === null) {
          track.containerPosition = container.style.position;
          if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
        }
        const surfaceRect = track.surface.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        const host = document.createElement('div');
        host.className = 'prs-swipe-peek';
        host.setAttribute('aria-hidden', 'true');
        host.inert = true;
        host.style.left = `${surfaceRect.left - containerRect.left - container.clientLeft + container.scrollLeft}px`;
        host.style.top = `${surfaceRect.top - containerRect.top - container.clientTop + container.scrollTop}px`;
        host.style.width = `${surfaceRect.width}px`;
        host.style.height = `${surfaceRect.height}px`;
        container.appendChild(host);
        peek = { host, wrap:null };
        const peekOptions = { ...options, date:swipeTargetDate(delta), stateKey:'', showToolbar:false, placementHint:false, touchSwipeNavigation:false, touchHoldToPlace:false };
        Object.keys(peekOptions).forEach((key) => { if (/^on[A-Z]/.test(key)) delete peekOptions[key]; });
        renderProjectRangeScheduler(host, peekOptions);
        peek.wrap = host.querySelector(':scope > .prs-wrap');
        const peekSurface = host.querySelector('.prs-surface');
        // Timed views keep the time of day: line the hour rows up even when
        // the two periods' all-day bands differ in height.
        const ownBody = track.surface.querySelector('.prs-time-body');
        const peekBody = peekSurface?.querySelector('.prs-time-body');
        if (peekSurface && ownBody && peekBody) peekSurface.scrollTop = Math.max(0, track.surface.scrollTop + peekBody.offsetTop - ownBody.offsetTop);
      } catch (error) {
        console.warn('Schedule swipe preview failed', error);
        disposeSwipePeek(peek);
        peek = null;
      }
      track.peeks.set(delta, peek);
      return peek;
    };
    const paintSwipeTrack = (track, x) => {
      track.x = x;
      track.wrap.style.setProperty('--prs-swipe-x', `${x}px`);
      const delta = x < 0 ? 1 : -1;
      const peek = x ? swipePeek(track, delta) : null;
      track.peeks.forEach((entry, key) => { if (entry?.host) entry.host.style.visibility = entry === peek && key === delta ? '' : 'hidden'; });
      if (!peek?.wrap) return;
      const { width, gutter, pages, top } = track;
      peek.wrap.style.transform = `translate3d(${x + (delta > 0 ? pages : -pages)}px,0,0)`;
      peek.host.style.clipPath = delta > 0
        ? `inset(${top}px 0 0 ${Math.max(gutter, Math.min(width, gutter + pages + x))}px)`
        : `inset(${top}px ${Math.max(0, width - gutter - x)}px 0 ${gutter}px)`;
    };
    const endSwipeTrack = (track) => {
      if (!track) return;
      if (swipeTrack === track) swipeTrack = null;
      if (container.__prsSwiping) { container.__prsSwiping = false; queueMicrotask(() => container.dispatchEvent(new CustomEvent('prs-swipe-end'))); }
      track.wrap.classList.remove('prs-swiping');
      track.wrap.style.removeProperty('--prs-swipe-x');
      track.peeks.forEach(disposeSwipePeek);
      track.peeks.clear();
      if (track.containerPosition !== null) container.style.position = track.containerPosition;
    };
    // The page a settled swipe turned to, offered to the host's next render
    // into this mount (GP-41); the frame after navigating, a preview nobody
    // took is dropped.
    const offerSwipePeek = (track, delta) => {
      const peek = track.peeks.get(delta);
      if (!peek?.wrap || peek.host.parentNode !== container) return null;
      track.peeks.delete(delta);
      const position = track.containerPosition;
      track.containerPosition = null;
      let disposed = false;
      const handoff = {
        host:peek.host,
        mode,
        date:dateKey(swipeTargetDate(delta)),
        dispose(){
          if (disposed) return;
          disposed = true;
          disposeSwipePeek(peek);
          if (position !== null && !container.querySelector(':scope > .prs-swipe-peek')) container.style.position = position;
        }
      };
      container.__prsSwipeHandoff = handoff;
      return handoff;
    };
    // Ease out from the finger's speed to the resting place, then turn the
    // page (delta) or just tidy up (0).
    const settleSwipeTrack = (track, delta, velocity) => {
      const target = delta > 0 ? -track.pages : delta < 0 ? track.pages : 0;
      const from = track.x;
      const distance = target - from;
      const duration = Math.max(120, Math.min(300, 3 * Math.abs(distance) / Math.max(1.5, Math.abs(velocity))));
      const settle = { frame:0, startedAt:performance.now(), track };
      swipeSettle = settle;
      const finish = () => {
        if (swipeSettle === settle) swipeSettle = null;
        cancelTouchHold();
        if (!delta || listenerSignal?.aborted) {
          endSwipeTrack(track);
          return;
        }
        const handoff = offerSwipePeek(track, delta);
        container.__prsSwiping = false;
        options.onNavigate?.(swipeTargetDate(delta), delta, { source:'swipe', tracked:true });
        // Hosts re-render on navigate; one that did not keeps this page.
        window.requestAnimationFrame(() => {
          endSwipeTrack(track);
          if (handoff && container.__prsSwipeHandoff === handoff) {
            container.__prsSwipeHandoff = null;
            handoff.dispose();
          }
        });
      };
      const step = (now) => {
        if (swipeSettle !== settle) return;
        if (!track.wrap.isConnected) { swipeSettle = null; endSwipeTrack(track); return; }
        const progress = Math.min(1, (now - settle.startedAt) / duration);
        paintSwipeTrack(track, from + distance * (1 - Math.pow(1 - progress, 3)));
        if (progress < 1) settle.frame = window.requestAnimationFrame(step);
        else finish();
      };
      if (!distance) { finish(); return; }
      settle.frame = window.requestAnimationFrame(step);
    };
    const cancelSwipeTrack = () => {
      if (!swipeTrack) return;
      endSwipeTrack(swipeTrack);
    };
    // Replaced mid-swipe (a re-render): drop the peek renders with it.
    listenerSignal?.addEventListener('abort', () => {
      if (swipeSettle) {
        window.cancelAnimationFrame(swipeSettle.frame);
        const { track } = swipeSettle;
        swipeSettle = null;
        endSwipeTrack(track);
      }
      cancelSwipeTrack();
    }, { once:true });
    const swipeVelocity = (gesture) => {
      const now = performance.now();
      const samples = gesture.samples.filter((sample) => now - sample.t <= TOUCH_GLIDE_SAMPLE_MS && Number.isFinite(sample.x));
      if (samples.length < 2) return 0;
      const first = samples[0];
      const last = samples[samples.length - 1];
      if (now - last.t > TOUCH_GLIDE_SAMPLE_MS / 2) return 0;
      return (last.x - first.x) / Math.max(1, last.t - first.t);
    };
    const beginTouchGesture = (event) => {
      if (!touchSwipeNavigation || event.pointerType !== 'touch') return;
      const stoppedGlide = stopTouchGlide();
      touchGesture = {
        pointerId:event.pointerId,
        startX:event.clientX,
        startY:event.clientY,
        lastY:event.clientY,
        startedAt:Date.now(),
        startScrollTop:Number(touchGestureScroller?.scrollTop || 0),
        samples:[{ t:performance.now(), x:Number(event.clientX), y:Number(event.clientY) }],
        // A touch while a page is still settling only waits for it.
        stoppedGlide:stoppedGlide || !!swipeSettle,
        intent:swipeSettle ? 'settling' : ''
      };
    };
    const updateTouchGesture = (event) => {
      if (!touchGesture || touchGesture.pointerId !== event.pointerId) return;
      if (drag?.touchHeld) {
        if (touchGesture.intent === 'navigate') cancelSwipeTrack();
        touchGesture.intent = 'drag';
        event.preventDefault();
        return;
      }
      const dx = Number(event.clientX) - touchGesture.startX;
      const dy = Number(event.clientY) - touchGesture.startY;
      if (!touchGesture.intent && Math.hypot(dx, dy) > POINTER_DRAG_THRESHOLD) {
        touchGesture.intent = Math.abs(dx) > Math.abs(dy) * 1.15 ? 'navigate' : 'scroll';
        suppressTouchGestureClickUntil = Date.now() + 350;
        if (touchGesture.intent !== 'navigate') cancelTouchHold();
      }
      const now = performance.now();
      if (touchGesture.intent === 'scroll' || touchGesture.intent === 'navigate') {
        touchGesture.samples.push({ t:now, x:Number(event.clientX), y:Number(event.clientY) });
        while (touchGesture.samples.length > 2 && now - touchGesture.samples[0].t > TOUCH_GLIDE_SAMPLE_MS) touchGesture.samples.shift();
      }
      if (touchGesture.intent === 'scroll') {
        if (touchGestureScroller) touchGestureScroller.scrollTop = Math.max(0, touchGesture.startScrollTop - dy);
        touchGesture.lastY = event.clientY;
        event.preventDefault();
      } else if (touchGesture.intent === 'navigate') {
        cancelTouchHold();
        event.preventDefault();
        if (!swipeTrack) swipeTrack = beginSwipeTrack();
        if (swipeTrack) paintSwipeTrack(swipeTrack, dx);
      } else if (touchGesture.intent === 'settling') {
        event.preventDefault();
      }
    };
    const finishTouchGesture = (event) => {
      if (!touchGesture || touchGesture.pointerId !== event.pointerId) return false;
      const gesture = touchGesture;
      touchGesture = null;
      if (gesture.intent === 'scroll' && !drag) {
        startTouchGlide(touchVelocity(gesture));
        return false;
      }
      // A touch that only stopped a glide is not a tap on what lies under it.
      if (gesture.stoppedGlide && !gesture.intent && !drag) suppressTouchGestureClickUntil = Date.now() + 350;
      if (gesture.intent === 'settling') {
        suppressTouchGestureClickUntil = Date.now() + 350;
        return true;
      }
      if (gesture.intent !== 'navigate' || drag) {
        cancelSwipeTrack();
        return false;
      }
      const dx = Number(event.clientX) - gesture.startX;
      const dy = Number(event.clientY) - gesture.startY;
      const track = swipeTrack;
      swipeTrack = null;
      if (!track) {
        if (Date.now() - gesture.startedAt > 700 || Math.abs(dx) < 52 || Math.abs(dx) <= Math.abs(dy) * 1.15) return false;
        const delta = dx < 0 ? 1 : -1;
        options.onNavigate?.(swipeTargetDate(delta), delta, { source:'swipe' });
        return true;
      }
      paintSwipeTrack(track, dx);
      const velocity = swipeVelocity(gesture);
      let delta = 0;
      // A flick decides by its direction (back toward the start springs
      // back); a slow release by how far the page moved.
      if (Math.abs(velocity) >= SWIPE_FLICK_VELOCITY && Math.abs(dx) >= SWIPE_FLICK_MIN_PX) delta = Math.sign(velocity) === Math.sign(dx) ? (dx < 0 ? 1 : -1) : 0;
      else if (Math.abs(dx) >= track.pages * SWIPE_COMMIT_SHARE) delta = dx < 0 ? 1 : -1;
      suppressTouchGestureClickUntil = Date.now() + 350;
      settleSwipeTrack(track, delta, velocity);
      return true;
    };
    /* Two-finger pinch (touchControls, timed views): the hour rows follow
     * the fingers' spread and the time between the fingers stays under them,
     * so a pinch that also travels scrolls in the same motion. The height is
     * remembered on the device. */
    const touchPoints = new Map();
    let pinch = null;
    let touchTap = null;
    const pinchGeometry = () => {
      const [first, second] = [...touchPoints.values()].slice(-2);
      return { distance:Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)), midY:(first.y + second.y) / 2 };
    };
    const applyTouchSlotHeight = (height) => {
      slotHeight = height;
      container.querySelector('.prs-wrap')?.style.setProperty('--prs-touch-slot-h', `${height}px`);
      relayoutTimedChips();
      paintNowLine();
    };
    const beginPinch = () => {
      const grid = container.querySelector('.prs-time-body');
      if (!touchZoom || !grid || !touchGestureScroller || drag || touchPoints.size < 2) return false;
      cancelTouchHold();
      stopTouchGlide();
      cancelSwipeTrack();
      touchTap = null;
      touchGesture = null;
      const { distance, midY } = pinchGeometry();
      pinch = { distance, height:slotHeight, rows:(midY - grid.getBoundingClientRect().top) / Math.max(1, slotHeight), grid };
      container.querySelector('.prs-wrap')?.classList.add('prs-pinching');
      suppressTouchGestureClickUntil = Date.now() + 600;
      return true;
    };
    const updatePinch = () => {
      if (!pinch || touchPoints.size < 2) return;
      const { distance, midY } = pinchGeometry();
      const height = Math.max(TOUCH_SLOT_HEIGHT_MIN_PX, Math.min(TOUCH_SLOT_HEIGHT_MAX_PX, pinch.height * distance / pinch.distance));
      if (Math.abs(height - slotHeight) >= 0.25) applyTouchSlotHeight(height);
      const gridTop = pinch.grid.getBoundingClientRect().top;
      touchGestureScroller.scrollTop = Math.max(0, Number(touchGestureScroller.scrollTop || 0) + (gridTop + pinch.rows * slotHeight) - midY);
    };
    const endPinch = (event) => {
      if (!pinch) return;
      pinch = null;
      container.querySelector('.prs-wrap')?.classList.remove('prs-pinching');
      writeTouchSlotHeight(slotHeight);
      suppressTouchGestureClickUntil = Date.now() + 600;
      // The finger still down neither scrolls, taps nor holds.
      const [remaining] = [...touchPoints.keys()].filter((id) => id !== event.pointerId);
      touchGesture = remaining === undefined ? null : { pointerId:remaining, startX:0, startY:0, lastY:0, startedAt:Date.now(), startScrollTop:0, samples:[], stoppedGlide:false, intent:'pinch' };
    };
    /* A tap on an empty spot (touchControls) places a one-slot event there
     * (the whole day in Month or the all-day band); with a tray open the tap
     * only closes it. A tap on an item is the item's click (it selects it). */
    const placeTouchTap = (event, tap) => {
      if (tap.target?.closest?.('[role="button"],.prs-work-chip,.prs-toolbar,.prs-view-switch,[data-prs-month-overflow],[data-prs-week-all-day-overflow],.prs-month-day-peek,.prs-placement-hint,button,a,input,select,textarea')) return false;
      if (container.__prsTray) {
        dismissEventTray(container);
        suppressFollowUpClick(500);
        return true;
      }
      if (!allowCreate || clickPlacement || options.holdCreate?.() === true) return false;
      const range = rangeFromPointer(event) || pointRange(event.target, event);
      if (!range) return false;
      const allDay = mode === 'month' || range.allDay === true;
      const start = allDay ? range.start : dateAt(dateKey(range.start), timeString(rowStartMinute(range.start)));
      const end = allDay ? range.end : new Date(start.getTime() + renderSlotMinutes * 60000);
      const draft = publishDraft({ start, end, allDay, granularity:allDay ? 'date' : 'time' }, { resetExisting:true });
      if (!draft) return false;
      suppressFollowUpClick(500);
      const chip = container.querySelector(`.prs-work-chip[data-prs-event-id="${cssEscape(draft.id || '')}"]`);
      options.onDraftCreateComplete?.(draft, { element:chip, sourceEvent:event, touchTap:true });
      return true;
    };
    /* The selected event's translucent bars resize it at once (no hold). */
    const beginTouchHandleResize = (event) => {
      const handle = event.target.closest?.('[data-prs-touch-handle]');
      if (!handle || drag || event.button > 0) return false;
      const chip = handle.closest('.prs-work-chip');
      const item = eventByRenderedId(chip?.dataset.prsEventId || '');
      if (!chip || !item || !allowEventDrag || clickPlacement || !itemCanAdjustRange(item)) return false;
      event.preventDefault();
      event.stopPropagation();
      cancelTouchHold();
      touchTap = null;
      const kind = handle.dataset.prsTouchHandle === 'start' ? 'start' : 'end';
      const zone = mode === 'month' ? 'month' : (chip.closest('.prs-all-day-grid') ? 'band' : 'grid');
      const base = normalizeRangeItem(item).range;
      // Grabbed where the finger is; a bar above the visible grid reads as
      // the edge itself.
      const edge = kind === 'start' ? base.start : base.end;
      const grab = calendarPointAt(event, { gridOnly:zone === 'grid' })
        || (zone === 'grid' ? { zone:'grid', day:dateKey(kind === 'end' ? new Date(edge.getTime() - 1) : edge), minute:edge.getHours() * 60 + edge.getMinutes() + (kind === 'end' && edge.getHours() === 0 && edge.getMinutes() === 0 ? 24 * 60 : 0) } : null);
      drag = { kind, zone, grab, item, node:chip, base, anchor:pointRange(chip.closest('[data-prs-date]') || chip, event), startX:event.clientX, startY:event.clientY, moved:false, maxDistance:0, touchHeld:true, touchHandle:true, pointerId:event.pointerId, captureNode:chip };
      capturePointer(chip, event.pointerId);
      return true;
    };
    const pointRange = (target, pointerEvent = null) => {
      const cell = target.closest?.('.prs-day[data-prs-date],.prs-all-day-cell[data-prs-date],.prs-slot[data-prs-date]');
      if (!cell) return null;
      const day = cell.dataset.prsDate;
      if (mode === 'month' || cell.dataset.prsAllday === '1') return { start: dateAt(day, '00:00'), end: addDays(dateAt(day, '00:00'), 1), allDay: true, granularity: 'date' };
      const time = cell.dataset.prsTime || '08:00';
      const rowStart = dateAt(day, time);
      let snapOffsetMinutes = 0;
      if (pointerEvent) {
        const rect = cell.getBoundingClientRect();
        const y = Math.max(0, Math.min(rect.height, Number(pointerEvent.clientY || 0) - rect.top));
        const rawOffset = (y / Math.max(1, rect.height)) * renderSlotMinutes;
        snapOffsetMinutes = Math.min(renderSlotMinutes - snapMinutes, Math.max(0, Math.floor(rawOffset / snapMinutes) * snapMinutes));
      }
      const start = new Date(rowStart.getTime() + snapOffsetMinutes * 60000);
      return { start, end: new Date(start.getTime() + snapMinutes * 60000), allDay: false, granularity: 'time' };
    };
    const quickClickRange = (target, pointerEvent) => {
      const pointerSlot = pointerEvent ? Array.from(container.querySelectorAll('.prs-slot[data-prs-date][data-prs-time]')).find((node) => {
        const rect = node.getBoundingClientRect();
        const x = Number(pointerEvent.clientX);
        const y = Number(pointerEvent.clientY);
        return Number.isFinite(x) && Number.isFinite(y) && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      }) : null;
      // The all-day row stands over hours scrolled away beneath it: a press on it is on the day.
      if (target.closest?.('.prs-all-day-cell,.prs-all-day-grid')) return pointRange(target, null);
      const cell = target.closest?.('.prs-slot[data-prs-date][data-prs-time]') || pointerSlot;
      const base = cell ? pointRange(cell, null) : pointRange(target, null);
      if (!base || base.allDay) return base;
      if (!cell) return base;
      const rect = cell.getBoundingClientRect();
      const y = Math.max(0, Math.min(rect.height, Number(pointerEvent?.clientY || 0) - rect.top));
      const minute = base.start.getHours() * 60 + base.start.getMinutes() + (y >= rect.height / 2 ? 30 : 0);
      const start = dateAt(cell.dataset.prsDate, timeString(minute));
      return { start, end: new Date(start.getTime() + 60 * 60000), allDay: false, granularity: 'time' };
    };
    // Rows/slots scrolled out of view keep their geometry; only the visible
    // surface counts as "on the calendar".
    const pointOnSurface = (x, y) => {
      const surface = container.querySelector('.prs-surface');
      if (!surface) return false;
      const rect = surface.getBoundingClientRect();
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };
    // Bottom edge of the sticky header (+ all-day band): grid rows scrolled
    // beneath it are hidden and must not be hit.
    const stickyHeaderBottom = () => {
      const sticky = mode === 'month'
        ? container.querySelector('.prs-month-head-row')
        : (container.querySelector('.prs-all-day-grid') || container.querySelector('.prs-time-header-grid'));
      return sticky ? sticky.getBoundingClientRect().bottom : -Infinity;
    };
    const rangeFromMonthPointer = (event) => {
      const x = Number(event.clientX);
      const y = Number(event.clientY);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !pointOnSurface(x, y) || y < stickyHeaderBottom()) return null;
      const week = Array.from(container.querySelectorAll('.prs-month-week')).find((weekEl) => {
        const rect = weekEl.getBoundingClientRect();
        return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      });
      if (!week) return null;
      const firstDay = week.querySelector('.prs-day[data-prs-date]');
      if (!firstDay) return null;
      const rect = week.getBoundingClientRect();
      const col = Math.max(0, Math.min(6, Math.floor(((x - rect.left) / Math.max(1, rect.width)) * 7)));
      const day = dateKey(addDays(dateAt(firstDay.dataset.prsDate, '00:00'), col));
      return { start: dateAt(day, '00:00'), end: addDays(dateAt(day, '00:00'), 1), allDay: true, granularity: 'date' };
    };
    const rangeFromTimedPointer = (event) => {
      const x = Number(event.clientX);
      const y = Number(event.clientY);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !pointOnSurface(x, y)) return null;
      const allDayCell = Array.from(container.querySelectorAll('.prs-all-day-cell[data-prs-date]')).find((node) => {
        const rect = node.getBoundingClientRect();
        return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      });
      if (allDayCell) return pointRange(allDayCell, event);
      if (y < stickyHeaderBottom()) return null;
      const slot = Array.from(container.querySelectorAll('.prs-slot[data-prs-date][data-prs-time]')).find((node) => {
        const rect = node.getBoundingClientRect();
        return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      });
      return slot ? pointRange(slot, event) : null;
    };
    const rangeFromPointer = (event) => {
      const geometricRange = mode === 'month' ? rangeFromMonthPointer(event) : rangeFromTimedPointer(event);
      if (geometricRange) return geometricRange;
      const node = document.elementFromPoint?.(event.clientX, event.clientY);
      return node ? pointRange(node, event) : null;
    };
    /* Where the pointer is, in calendar terms: the day under it, which zone
     * (month cell, all-day band, or time grid) and — in the grid — the exact
     * (unsnapped) minute of day. Drags compare this against the same reading
     * taken at pointerdown, so an item keeps its offset under the cursor. */
    const pointInRect = (node, x, y) => {
      const rect = node.getBoundingClientRect();
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };
    const calendarPointAt = (event, { gridOnly = false } = {}) => {
      const x = Number(event?.clientX);
      const y = Number(event?.clientY);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !pointOnSurface(x, y)) return null;
      if (mode === 'month') {
        const range = rangeFromMonthPointer(event);
        return range ? { zone:'month', day:dateKey(range.start) } : null;
      }
      if (!gridOnly) {
        const allDayCell = Array.from(container.querySelectorAll('.prs-all-day-cell[data-prs-date]')).find((node) => pointInRect(node, x, y));
        if (allDayCell) return { zone:'band', day:allDayCell.dataset.prsDate };
      }
      if (y < stickyHeaderBottom()) return null;
      const slot = Array.from(container.querySelectorAll('.prs-slot[data-prs-date][data-prs-time]')).find((node) => pointInRect(node, x, y));
      if (!slot) return null;
      const rect = slot.getBoundingClientRect();
      const fraction = Math.max(0, Math.min(1, (y - rect.top) / Math.max(1, rect.height)));
      return { zone:'grid', day:slot.dataset.prsDate, minute:minutes(slot.dataset.prsTime) + fraction * renderSlotMinutes };
    };
    // Resizing a grid item only ever reads the grid (the sticky band above it
    // must not turn an edge drag into an all-day conversion).
    // Resizing a timed item by its top/bottom edge only reads the pointer's
    // height: sideways motion never changes its day (or collapses it).
    const rangeForDragTarget = (event, activeDrag = drag) => {
      const edgeResize = activeDrag?.zone === 'grid' && activeDrag?.kind !== 'move';
      if (!edgeResize) return calendarPointAt(event);
      const column = activeDrag.node?.closest?.('.prs-slot')?.getBoundingClientRect?.();
      const point = column && column.width > 0
        ? { clientX:column.left + column.width / 2, clientY:Number(event?.clientY) }
        : event;
      return calendarPointAt(point, { gridOnly:true });
    };
    const composeDraft = (range, extra = {}) => {
      if (!range) return;
      const defaultPayload = typeof options.defaultDraftPayload === 'function'
        ? (options.defaultDraftPayload(range) || {})
        : (options.defaultDraftPayload || {});
      const resetExisting = extra.resetExisting === true;
      const baseDraft = resetExisting ? {} : (localActiveDraft || activeDraft || {});
      const activeBase = resetExisting ? {} : (activeDraft || {});
      const durationMs = extra.useDefaultDuration === true ? Math.max(0, Number(defaultPayload.default_duration_ms || 0)) : 0;
      const resolvedEnd = durationMs > 0 ? new Date(new Date(range.start).getTime() + durationMs) : range.end;
      const nextDraft = {
        ...baseDraft,
        ...defaultPayload,
        ...extra,
        id: extra.id || defaultPayload.id || baseDraft.id || activeBase.id || activeDraftId || '__draft',
        title: extra.title || defaultPayload.title || baseDraft.title || activeBase.title || (globalThis.PlatformLanguage?.text("platform-schedule-view","m_2ac9ecd66d638b","New Event") ?? "New Event"),
        start: range.start,
        end: resolvedEnd,
        all_day: range.allDay,
        schedule_granularity: range.granularity,
      };
      delete nextDraft.resetExisting;
      delete nextDraft.useDefaultDuration;
      return nextDraft;
    };
    // meta.drawn: the person drew the range across more than one day or
    // slot, so a host that places items at their own length keeps the
    // drawn one instead.
    const publishDraft = (range, extra = {}, meta = {}) => {
      const nextDraft = composeDraft(range, extra);
      if (!nextDraft) return;
      const rendered = upsertDraft(nextDraft);
      options.onDraftChange?.(nextDraft, meta);
      return rendered || nextDraft;
    };
    const pointerDistance = (event, activeDrag = drag) => {
      if (!activeDrag) return 0;
      return Math.hypot(Number(event.clientX || 0) - Number(activeDrag.startX || 0), Number(event.clientY || 0) - Number(activeDrag.startY || 0));
    };
    const reflowTimedOverlaps = () => {
      if (mode === 'month') return;
      const compactMobileWeek = options.mobileLayout === true && mode === 'week';
      const placedLeftInset = compactMobileWeek ? 1 : 0;
      const placedRightGutter = compactMobileWeek ? 1 : TIMED_PLACED_RIGHT_GUTTER_PX;
      const chips = Array.from(container.querySelectorAll('.prs-time-grid:not(.prs-time-header-grid) .prs-work-chip.timed'));
      chips.forEach((chip) => {
        // The item being dragged stays a ghost at its original geometry.
        if (chip.classList.contains('dragging')) return;
        const preview = chip.classList.contains('live-preview');
        chip.style.left = preview ? '0px' : `${placedLeftInset}px`;
        chip.style.right = preview ? '0px' : `${placedRightGutter}px`;
        chip.style.width = 'auto';
        chip.style.zIndex = '3';
        delete chip.dataset.prsOverlapDepth;
        delete chip.dataset.prsOverlapInsetLeft;
        delete chip.dataset.prsOverlapInsetRight;
        delete chip.dataset.prsColumnRightGutter;
        delete chip.dataset.prsOverlapColumn;
        delete chip.dataset.prsOverlapColumns;
      });
      const entriesByDay = new Map();
      chips.filter((chip) => !chip.classList.contains('dragging')).forEach((chip, sourceIndex) => {
        const day = clean(chip.dataset.prsDay);
        const rangeStart = new Date(chip.dataset.prsRangeStart || '');
        const rangeEnd = new Date(chip.dataset.prsRangeEnd || '');
        if (!day || !Number.isFinite(rangeStart.getTime()) || !Number.isFinite(rangeEnd.getTime()) || rangeEnd <= rangeStart) return;
        const dayStart = dateAt(day, '00:00');
        const dayEnd = addDays(dayStart, 1);
        const segmentStart = rangeStart > dayStart ? rangeStart : dayStart;
        const segmentEnd = rangeEnd < dayEnd ? rangeEnd : dayEnd;
        if (segmentEnd <= segmentStart) return;
        const headerEnd = new Date(Math.min(rangeEnd.getTime(), rangeStart.getTime() + TIMED_HEADER_DURATION_MS));
        const headerVisible = rangeStart < dayEnd && headerEnd > dayStart;
        if (!entriesByDay.has(day)) entriesByDay.set(day, []);
        entriesByDay.get(day).push({
          chip,
          sourceIndex,
          start:segmentStart,
          end:segmentEnd,
          preview:chip.classList.contains('live-preview'),
          headerStart:headerVisible ? rangeStart : null,
          headerEnd:headerVisible ? headerEnd : null,
        });
      });
      const edgePosition = (fraction, pixels) => {
        const percent = Math.round(fraction * 1000000) / 10000;
        pixels = Math.round(pixels * 10000) / 10000;
        if (!percent) return `${pixels}px`;
        if (!pixels) return `${percent}%`;
        return `calc(${percent}% ${pixels < 0 ? '-' : '+'} ${Math.abs(pixels)}px)`;
      };
      entriesByDay.forEach((entries) => {
        layoutTimedOverlapEntries(entries).forEach((layout) => {
          const insetLeft = Number(layout.insetLeft || 0);
          const insetRight = Number(layout.insetRight || 0);
          const leftInset = layout.preview ? 0 : placedLeftInset;
          // Side-by-side items share the whole column (a lone item keeps the
          // click-to-create strip on its right).
          const rightGutter = layout.preview ? 0 : (Number(layout.columnCount || 1) > 1 ? Math.min(placedRightGutter, 3) : placedRightGutter);
          const geometry = timedOverlapColumnGeometry(layout, rightGutter);
          layout.chip.style.left = edgePosition(geometry.leftFraction, geometry.leftPixels + leftInset);
          layout.chip.style.right = edgePosition(geometry.rightFraction, geometry.rightPixels);
          layout.chip.style.zIndex = String(3 + layout.stackOrder);
          layout.chip.dataset.prsOverlapDepth = String(layout.stackDepth);
          layout.chip.dataset.prsOverlapInsetLeft = String(insetLeft);
          layout.chip.dataset.prsOverlapInsetRight = String(insetRight);
          layout.chip.dataset.prsColumnRightGutter = String(rightGutter);
          layout.chip.dataset.prsOverlapColumn = String(layout.columnIndex);
          layout.chip.dataset.prsOverlapColumns = String(layout.columnCount);
        });
      });
    };
    const restorePreviewLaneLayout = () => {
      container.querySelectorAll('[data-prs-preview-original-overflow]').forEach((node) => {
        node.classList.toggle('lane-overflow', node.getAttribute('data-prs-preview-original-overflow') === '1');
        node.removeAttribute('data-prs-preview-original-overflow');
      });
      container.querySelectorAll('[data-prs-preview-original-margin]').forEach((node) => {
        node.style.marginTop = node.getAttribute('data-prs-preview-original-margin') || '';
        node.removeAttribute('data-prs-preview-original-margin');
      });
      container.querySelectorAll('[data-prs-preview-original-min-height]').forEach((node) => {
        node.style.minHeight = node.getAttribute('data-prs-preview-original-min-height') || '';
        node.removeAttribute('data-prs-preview-original-min-height');
      });
      container.querySelectorAll('[data-prs-preview-original-rows]').forEach((node) => {
        node.style.gridTemplateRows = node.getAttribute('data-prs-preview-original-rows') || '';
        node.style.height = node.getAttribute('data-prs-preview-original-height') || '';
        node.style.minHeight = node.getAttribute('data-prs-preview-original-min-height-band') || '';
        node.removeAttribute('data-prs-preview-original-rows');
        node.removeAttribute('data-prs-preview-original-height');
        node.removeAttribute('data-prs-preview-original-min-height-band');
      });
      container.querySelectorAll('.prs-month-week.preview-expanded').forEach((node) => node.classList.remove('preview-expanded'));
    };
    const clearLivePreview = () => {
      container.querySelectorAll('.live-preview').forEach((node) => node.remove());
      restorePreviewLaneLayout();
      reflowTimedOverlaps();
    };
    const clearDragMarkers = () => {
      container.querySelectorAll('.in-range,.drag-over').forEach((node) => node.classList.remove('in-range','drag-over'));
      clearLivePreview();
    };
    // Read like the chips around it: without this project's name (GP-490).
    const previewTitle = (activeDrag = drag) => (activeDrag?.item?.title ? titleWithoutProject(activeDrag.item) : '') || (activeDraft?.title ? titleWithoutProject(activeDraft) : '') || (globalThis.PlatformLanguage?.text("platform-schedule-view","m_2ac9ecd66d638b","New Event") ?? "New Event");
    // Placement previews (rail items) keep the dashed PREVIEW look; moving,
    // resizing or drawing an item previews it in its own colours.
    const isPlacementPreview = (activeDrag) => Object.prototype.hasOwnProperty.call(objectValue(activeDrag?.item), '__previewPrimary');
    /* Lanes a band row (the all-day band, or a Month week) shows without
     * "+N more". */
    const bandLaneCapacity = (rowNode, { base, step, chipHeight, monthRow = false }) => {
      if (monthRow) return rowNode.classList.contains('expanded') ? Infinity : monthLanes;
      if (rowNode.classList.contains('has-overflow') && !rowNode.classList.contains('expanded')) return WEEK_ALL_DAY_VISIBLE_ITEM_COUNT;
      const height = Number.parseFloat(rowNode.style.height || '') || rowNode.offsetHeight || 0;
      return Math.max(1, Math.floor((height - base - chipHeight) / step) + 1);
    };
    /* First lane of a band row free across [startCol, endCol) within what the
     * row shows, ignoring the bars of excludeId (the item being dragged);
     * -1 when every shown lane is taken there. */
    const freeBandLane = (rowNode, wrapperSelector, startCol, endCol, { base, step, capacity, excludeId = '' }) => {
      const taken = Array.from(rowNode.querySelectorAll(wrapperSelector)).map((node) => {
        const chip = node.querySelector('.prs-work-chip');
        if (excludeId && String(chip?.dataset?.prsEventId || '') === excludeId) return null;
        const columns = String(node.style.gridColumn || '').split('/').map((value) => Number.parseInt(value, 10));
        if (!Number.isFinite(columns[0]) || !Number.isFinite(columns[1])) return null;
        return { lane:Math.max(0, Math.round(((Number.parseFloat(node.style.marginTop || '') || base) - base) / step)), startCol:columns[0], endCol:columns[1] };
      }).filter(Boolean);
      for (let lane = 0; lane < Math.min(capacity, 64); lane += 1) {
        if (!taken.some((entry) => entry.lane === lane && entry.startCol < endCol && startCol < entry.endCol)) return lane;
      }
      return -1;
    };
    const renderMonthPreview = (start, end, activeDrag = drag, clear = true, shape = null) => {
      if (clear) clearLivePreview();
      if (mode !== 'month' || !start || !end || end <= start) return;
      const timedMonth = shape ? shape.all_day === false : !!(activeDrag?.item && rangeItemIsTimed(activeDrag.item));
      const bandRange = timedMonth ? dayBandRange({ start, end }) : { start, end };
      const displayStart = bandRange.start;
      const displayEnd = bandRange.end;
      const placementPreview = isPlacementPreview(activeDrag);
      const previewItem = {
        ...objectValue(activeDrag?.item),
        id: '__preview',
        title: previewTitle(activeDrag),
        all_day: !timedMonth,
        schedule_granularity: timedMonth ? 'time' : 'date',
      };
      container.querySelectorAll('.prs-month-week').forEach((weekEl) => {
        const firstDay = weekEl.querySelector('.prs-day[data-prs-date]');
        if (!firstDay) return;
        const weekStart = dateAt(firstDay.dataset.prsDate, '00:00');
        const weekEnd = addDays(weekStart, 7);
        if (displayStart >= weekEnd || displayEnd <= weekStart) return;
        const segmentStart = displayStart > weekStart ? displayStart : weekStart;
        const segmentEnd = displayEnd < weekEnd ? displayEnd : weekEnd;
        const startCol = Math.max(1, Math.min(7, dayDiff(weekStart, segmentStart) + 1));
        const endCol = Math.max(startCol + 1, Math.min(8, dayDiff(weekStart, segmentEnd) + 1));
        const beginsHere = displayStart >= weekStart && displayStart < weekEnd;
        const continuesBefore = displayStart < weekStart;
        const continuesAfter = displayEnd > weekEnd;
        const node = document.createElement('div');
        node.className = `prs-month-bar live-preview ${continuesBefore ? 'continues-before' : ''} ${continuesAfter ? 'continues-after' : ''}`;
        node.style.zIndex = activeDrag?.item?.__previewPrimary === true ? '12' : '11';
        node.style.gridColumn = `${startCol}/${endCol}`;
        const rowKey = dateKey(weekStart);
        const previewLane = Number(activeDrag?.item?.__previewLaneByRow?.[rowKey]);
        // A dragged bar previews in a lane that is free on its new days, not
        // on top of another bar.
        const freeLane = Number.isFinite(previewLane) ? -1 : freeBandLane(weekEl, '.prs-month-bar', startCol, endCol, { base:MONTH_ITEM_TOP_PX, step:MONTH_ITEM_STEP_PX, capacity:bandLaneCapacity(weekEl, { monthRow:true }), excludeId:String(activeDrag?.item?.id || '') });
        node.style.marginTop = Number.isFinite(previewLane)
          ? `${MONTH_ITEM_TOP_PX + previewLane * MONTH_ITEM_STEP_PX}px`
          : (freeLane >= 0 ? `${MONTH_ITEM_TOP_PX + freeLane * MONTH_ITEM_STEP_PX}px` : (activeDrag?.wrapper?.style?.marginTop || activeDrag?.node?.closest?.('.prs-month-bar')?.style?.marginTop || `${MONTH_ITEM_TOP_PX}px`));
        node.dataset.prsDate = dateKey(segmentStart);
        node.innerHTML = chipHtml(previewItem, timedMonth ? { start, end } : { start: segmentStart, end: segmentEnd }, {
          draft: false,
          preview: placementPreview,
          dragPreview: !placementPreview,
          mode,
          day: dateKey(segmentStart),
          chipClass: timedMonth ? 'timed-month' : '',
          showDetails: true,
          titleOnly: true,
          continuation: !beginsHere,
          showTime: false,
          showSecondary: false,
          showStartHandle: false,
          showEndHandle: false
        });
        (weekEl.querySelector('.prs-month-item-track') || weekEl).appendChild(node);
      });
    };
    const renderTimedPreview = (start, end, activeDrag = drag, clear = true) => {
      if (clear) clearLivePreview();
      if (mode === 'month' || !start || !end || end <= start) return;
      const placementPreview = isPlacementPreview(activeDrag);
      const previewItem = {
        ...objectValue(activeDrag?.item),
        id: '__preview',
        title: previewTitle(activeDrag),
        all_day: false,
        schedule_granularity: 'time',
      };
      // A drag preview reads out the time it will land on.
      if (!placementPreview) previewItem.secondary_label = formatRange(start, end, false, { timeOnly:true });
      timedSegments(previewItem, { start, end }).forEach(({ segmentRange, continuesBefore, continuesAfter, beginsHere }) => {
        const day = dateKey(segmentRange.start);
        const time = timeString(rowStartMinute(segmentRange.start));
        const target = Array.from(container.querySelectorAll('.prs-slot[data-prs-date][data-prs-time]')).find((slot) => slot.dataset.prsDate === day && slot.dataset.prsTime === time);
        if (!target) return;
        const holder = document.createElement('div');
        holder.innerHTML = chipHtml(previewItem, { start, end }, {
          draft: false,
          preview: placementPreview,
          dragPreview: !placementPreview,
          mode,
          day,
          showDetails: true,
          continuation: !beginsHere,
          showTime: true,
          showStartHandle: false,
          showEndHandle: false,
          chipClass: `${timedChipGeometry(segmentRange.start, segmentRange.end).classes} ${continuesBefore ? 'continues-before' : ''} ${continuesAfter ? 'continues-after' : ''}`,
          chipStyle: timedChipGeometry(segmentRange.start, segmentRange.end).style
        });
        const chip = holder.firstElementChild;
        if (!chip) return;
        chip.classList.add('live-preview');
        target.appendChild(chip);
      });
      reflowTimedOverlaps();
    };
    const renderAllDayBandPreview = (start, end, activeDrag = drag, clear = true, shape = null) => {
      if (clear) clearLivePreview();
      if (mode === 'month' || !start || !end || end <= start) return;
      const band = container.querySelector('.prs-all-day-grid');
      const firstDay = band?.querySelector?.('.prs-all-day-cell[data-prs-date]');
      if (!band || !firstDay) return;
      // A timed item that spans days previews as a day-rounded bar.
      const timedSpan = shape ? shape.all_day === false : false;
      const bandRange = timedSpan ? dayBandRange({ start, end }) : { start, end };
      const dayCells = Array.from(band.querySelectorAll('.prs-all-day-cell[data-prs-date]'));
      const bandStart = dateAt(firstDay.dataset.prsDate, '00:00');
      const bandEnd = addDays(bandStart, dayCells.length || 1);
      const displayStart = bandRange.start > bandStart ? bandRange.start : bandStart;
      const displayEnd = bandRange.end < bandEnd ? bandRange.end : bandEnd;
      if (displayStart >= bandEnd || displayEnd <= bandStart) return;
      const startCol = Math.max(1, Math.min(dayCells.length || 1, dayDiff(bandStart, displayStart) + 1));
      const gridStartCol = startCol + 1;
      const endCol = Math.max(gridStartCol + 1, Math.min((dayCells.length || 1) + 2, dayDiff(bandStart, displayEnd) + 2));
      const continuesBefore = bandRange.start < bandStart;
      const continuesAfter = bandRange.end > bandEnd;
      const beginsHere = bandRange.start >= bandStart && bandRange.start < bandEnd;
      const placementPreview = isPlacementPreview(activeDrag);
      const previewItem = {
        ...objectValue(activeDrag?.item),
        id: '__preview',
        title: previewTitle(activeDrag),
        all_day: !timedSpan,
        schedule_granularity: timedSpan ? 'time' : 'date',
      };
      const node = document.createElement('div');
      node.className = `prs-all-day-bar-top live-preview ${continuesBefore ? 'continues-before' : ''} ${continuesAfter ? 'continues-after' : ''}`;
      node.style.zIndex = activeDrag?.item?.__previewPrimary === true ? '12' : '11';
      node.style.gridColumn = `${gridStartCol}/${endCol}`;
      node.style.gridRow = '1';
      const rowKey = dateKey(bandStart);
      const previewLane = Number(activeDrag?.item?.__previewLaneByRow?.[rowKey]);
      const previewTop = allDayBandTop;
      const previewStep = allDayBandStep;
      // A dragged bar previews in a lane that is free on its new days, not
      // on top of another bar.
      const bandCapacity = bandLaneCapacity(band, { base:previewTop, step:previewStep, chipHeight:compactAllDayBand ? WEEK_ALL_DAY_ITEM_HEIGHT_PX : 42 });
      let freeLane = Number.isFinite(previewLane) ? -1 : freeBandLane(band, '.prs-all-day-bar-top', gridStartCol, endCol, { base:previewTop, step:previewStep, capacity:bandCapacity, excludeId:String(activeDrag?.item?.id || '') });
      // Every lane the band shows is taken on those days: while dragging (not
      // a hover preview), open one more lane under them for the preview; the
      // band returns to its height when the preview clears.
      if (!Number.isFinite(previewLane) && freeLane < 0 && !placementPreview && Number.isFinite(bandCapacity)) {
        freeLane = bandCapacity;
        if (!band.hasAttribute('data-prs-preview-original-rows')) {
          band.setAttribute('data-prs-preview-original-rows', band.style.gridTemplateRows || '');
          band.setAttribute('data-prs-preview-original-height', band.style.height || '');
          band.setAttribute('data-prs-preview-original-min-height-band', band.style.minHeight || '');
        }
        const grownHeight = Math.max(band.offsetHeight || 0, previewTop + (freeLane + 1) * previewStep + (band.classList.contains('has-overflow') ? 22 : 6));
        band.style.gridTemplateRows = `${grownHeight}px`;
        band.style.height = `${grownHeight}px`;
        band.style.minHeight = `${grownHeight}px`;
      }
      node.style.marginTop = Number.isFinite(previewLane)
        ? `${previewTop + previewLane * previewStep}px`
        : (freeLane >= 0 ? `${previewTop + freeLane * previewStep}px` : (activeDrag?.wrapper?.style?.marginTop || activeDrag?.node?.closest?.('.prs-all-day-bar-top')?.style?.marginTop || `${previewTop}px`));
      node.dataset.prsDate = dateKey(displayStart);
      node.innerHTML = chipHtml(previewItem, timedSpan ? { start, end } : { start: displayStart, end: displayEnd }, {
        draft: false,
        preview: placementPreview,
        dragPreview: !placementPreview,
        mode: 'month',
        day: dateKey(displayStart),
        chipClass: timedSpan ? 'timed-month timed-span' : '',
        showDetails: true,
        continuation: !beginsHere,
        showTime: false,
        showStartHandle: false,
        showEndHandle: false
      });
      band.appendChild(node);
    };
    /* shape (optional) is the {all_day} of the range being previewed, so a
     * drag that converts an item between the band and the grid previews
     * where it will actually land. */
    const renderRangePreview = (start, end, activeDrag = drag, clear = true, shape = null) => {
      const allDay = shape ? shape.all_day !== false : (activeDrag?.anchor?.allDay === true || (activeDrag?.item && !rangeItemIsTimed(activeDrag.item)));
      if (mode === 'month') renderMonthPreview(start, end, activeDrag, clear, shape);
      else if (allDay) renderAllDayBandPreview(start, end, activeDrag, clear, { all_day:true });
      else if (timedRangeSpansDays({ start, end })) renderAllDayBandPreview(start, end, activeDrag, clear, { all_day:false });
      else renderTimedPreview(start, end, activeDrag, clear);
    };
    const placementDraftsForRange = (range) => {
      const primary = composeDraft(range, { resetExisting:true, useDefaultDuration:true });
      if (!primary) return [];
      const derived = typeof options.derivePlacementDrafts === 'function' ? options.derivePlacementDrafts(primary) : [primary];
      return prioritizePrimaryPlacementDraft(primary, derived);
    };
    const layoutClickPlacementPreviews = (drafts = []) => {
      const rows = mode === 'month'
        ? Array.from(container.querySelectorAll('.prs-month-week')).map((node) => {
            const firstDay = node.querySelector('.prs-day[data-prs-date]');
            const start = firstDay ? dateAt(firstDay.dataset.prsDate, '00:00') : null;
            return start ? { key:dateKey(start), node, start, end:addDays(start, 7), firstColumn:1, base:MONTH_ITEM_TOP_PX, step:MONTH_ITEM_STEP_PX, chipHeight:24, wrapperSelector:'.prs-month-bar:not(.live-preview)' } : null;
          }).filter(Boolean)
        : (() => {
            const node = container.querySelector('.prs-all-day-grid');
            const cells = Array.from(node?.querySelectorAll?.('.prs-all-day-cell[data-prs-date]') || []);
            const start = cells[0] ? dateAt(cells[0].dataset.prsDate, '00:00') : null;
            const compactAllDay = compactAllDayBand;
            return node && start ? [{ key:dateKey(start), node, start, end:addDays(start, cells.length || 1), firstColumn:2, base:compactAllDay ? WEEK_ALL_DAY_ITEM_TOP_PX : 6, step:compactAllDay ? WEEK_ALL_DAY_ITEM_STEP_PX : 48, chipHeight:compactAllDay ? WEEK_ALL_DAY_ITEM_HEIGHT_PX : 42, wrapperSelector:'.prs-all-day-bar-top:not(.live-preview)' }] : [];
          })();
      const previewSegments = [];
      drafts.forEach((draft, draftIndex) => {
        const start = new Date(draft.start);
        const end = new Date(draft.end);
        // Outside Month only all-day items and multi-day spans land in the
        // band; a timed preview in the grid must not grow or reshuffle it.
        if (mode !== 'month' && draft.all_day === false && !timedRangeSpansDays({ start, end })) return;
        rows.forEach((row) => {
          if (start >= row.end || end <= row.start) return;
          const segmentStart = start > row.start ? start : row.start;
          const segmentEnd = end < row.end ? end : row.end;
          previewSegments.push({
            id:`preview:${draftIndex}:${row.key}`,
            draftIndex,
            rowKey:row.key,
            startCol:Math.max(row.firstColumn, dayDiff(row.start, segmentStart) + row.firstColumn),
            endCol:Math.max(row.firstColumn + 1, dayDiff(row.start, segmentEnd) + row.firstColumn)
          });
        });
      });
      const existingSegments = [];
      rows.forEach((row) => {
        Array.from(row.node.querySelectorAll(row.wrapperSelector)).forEach((node, nodeIndex) => {
          const columns = String(node.style.gridColumn || '').split('/').map((value) => Number.parseInt(value, 10));
          if (!Number.isFinite(columns[0]) || !Number.isFinite(columns[1])) return;
          const margin = Number.parseFloat(node.style.marginTop || String(row.base));
          existingSegments.push({
            id:`existing:${row.key}:${nodeIndex}`,
            node,
            rowKey:row.key,
            startCol:columns[0],
            endCol:columns[1],
            originalLane:Math.max(0, Math.round((margin - row.base) / row.step))
          });
        });
      });
      if (mode !== 'month') {
        // The all-day band never grows, shrinks or reshuffles under a hover
        // preview: bars already there keep their lanes and each preview takes
        // the first lane free on its days (drawn over a bar only when every
        // lane the band shows is taken there).
        const bandLanes = drafts.map(() => ({}));
        const placed = [];
        const takenBy = (list, lane, entry) => list.some((other) => other.lane === lane && other.startCol < entry.endCol && entry.startCol < other.endCol);
        const existingLanes = existingSegments.map((entry) => ({ ...entry, lane:entry.originalLane }));
        previewSegments.forEach((entry) => {
          const row = rows.find((item) => item.key === entry.rowKey);
          if (!row) return;
          const capacity = bandLaneCapacity(row.node, row);
          let lane = -1;
          for (let candidate = 0; lane < 0 && candidate < capacity; candidate += 1) {
            if (!takenBy(existingLanes, candidate, entry) && !takenBy(placed, candidate, entry)) lane = candidate;
          }
          for (let candidate = 0; lane < 0 && candidate < capacity; candidate += 1) {
            if (!takenBy(placed, candidate, entry)) lane = candidate;
          }
          if (lane < 0) lane = 0;
          placed.push({ ...entry, lane });
          bandLanes[entry.draftIndex][entry.rowKey] = lane;
        });
        return bandLanes;
      }
      const packed = packPreviewLaneSegments(previewSegments, existingSegments);
      const laneByDraft = drafts.map(() => ({}));
      packed.previews.forEach((entry) => { laneByDraft[entry.draftIndex][entry.rowKey] = entry.lane; });
      packed.existing.forEach((entry) => {
        if (!entry.node.hasAttribute('data-prs-preview-original-margin')) entry.node.setAttribute('data-prs-preview-original-margin', entry.node.style.marginTop || '');
        const row = rows.find((item) => item.key === entry.rowKey);
        if (row) entry.node.style.marginTop = `${row.base + entry.lane * row.step}px`;
        if (mode !== 'month' && entry.node.hasAttribute('data-prs-week-lane')) {
          if (!entry.node.hasAttribute('data-prs-preview-original-overflow')) entry.node.setAttribute('data-prs-preview-original-overflow', entry.node.classList.contains('lane-overflow') ? '1' : '0');
          entry.node.classList.toggle('lane-overflow', compactAllDayBand && entry.lane >= WEEK_ALL_DAY_VISIBLE_ITEM_COUNT);
        }
      });
      rows.forEach((row) => {
        if (!packed.previews.some((entry) => entry.rowKey === row.key)) return;
        const rowLanes = [...packed.previews, ...packed.existing].filter((entry) => entry.rowKey === row.key).map((entry) => entry.lane);
        const previewLanes = packed.previews.filter((entry) => entry.rowKey === row.key).map((entry) => entry.lane);
        // A collapsed "+N more" band only needs room for the previews; the
        // existing bars it pushes down stay behind "+N more".
        const collapsedBand = row.node.classList.contains('has-overflow') && !row.node.classList.contains('expanded');
        const lanesForHeight = collapsedBand ? previewLanes : rowLanes;
        const maxLane = lanesForHeight.length ? Math.max(...lanesForHeight) : 0;
        if (mode === 'month') {
          // Month rows keep their height while hovering: the previews take the
          // top lanes (existing bars are pushed down under "+N"), so the row
          // under the pointer never grows or shifts the rows around it.
        } else {
          if (!row.node.hasAttribute('data-prs-preview-original-rows')) {
            row.node.setAttribute('data-prs-preview-original-rows', row.node.style.gridTemplateRows || '');
            row.node.setAttribute('data-prs-preview-original-height', row.node.style.height || '');
            row.node.setAttribute('data-prs-preview-original-min-height-band', row.node.style.minHeight || '');
          }
          const originalHeight = Number.parseFloat(row.node.getAttribute('data-prs-preview-original-height') || '') || row.node.offsetHeight || 0;
          // Grow only when the previews need more room: never shrink or
          // shift the grid under the pointer.
          const previewHeight = Math.max(54, originalHeight, 12 + (maxLane + 1) * row.step);
          row.node.style.gridTemplateRows = `${previewHeight}px`;
          row.node.style.height = `${previewHeight}px`;
          row.node.style.minHeight = `${previewHeight}px`;
        }
      });
      return laneByDraft;
    };
    const placementChromeTarget = (target) => target?.closest?.('.prs-toolbar,.prs-view-switch,[data-prs-month-overflow],[data-prs-week-all-day-overflow]');
    // Items already on the calendar are not placement targets: clicking one
    // opens it, so hovering one shows no placement preview either.
    const placedChipUnderPointer = (target) => target?.closest?.('.prs-work-chip:not(.live-preview):not(.preview):not(.drag-preview)');
    // A press-and-drag drawing the length of the item being placed (GP-516).
    let placementDraw = null;
    const renderClickPlacementPreview = (event) => {
      if (!clickPlacement || drag || placementDraw?.drawing || placementChromeTarget(event.target)) return;
      if (placedChipUnderPointer(event.target)) { clearLivePreview(); return; }
      const range = rangeFromPointer(event) || pointRange(event.target, event);
      renderPlacementPreviews(placementDraftsForRange(range));
    };
    // Placement previews of an item and everything placed with it (its
    // children at their own offsets), the first one primary. An empty list
    // clears them.
    const renderPlacementPreviews = (drafts = []) => {
      const list = (Array.isArray(drafts) ? drafts : []).filter((draft) => {
        const start = new Date(draft?.start || draft?.start_at || 0);
        const end = new Date(draft?.end || draft?.end_at || 0);
        return Number.isFinite(start.getTime()) && Number.isFinite(end.getTime()) && end > start;
      }).map((draft) => ({ ...draft, start:new Date(draft.start || draft.start_at), end:new Date(draft.end || draft.end_at) }));
      clearLivePreview();
      if (!list.length) return;
      const laneByDraft = layoutClickPlacementPreviews(list);
      list.forEach((draft, index) => renderRangePreview(draft.start, draft.end, {
        item:{ ...draft, __previewPrimary:index === 0, __previewLaneByRow:laneByDraft[index] || {} },
        anchor:{ allDay:draft.all_day !== false }
      }, false));
    };
    // A host's own drag (an item pulled in from outside the calendar) shows
    // where it would land with PlatformScheduleView.previewPlacement.
    container.__prsPreviewPlacement = (drafts) => {
      if (listenerSignal?.aborted || drag) return;
      renderPlacementPreviews(drafts);
    };
    /* While a placed item is dragged or resized, the items under it (its children,
     * placed by the server against the parent's new range) are shown where
     * they will land, beside the dragged item's own preview. A host can
     * answer with options.relatedDragPreview(item, range) -> drafts; by
     * default they come from PlatformScheduling. */
    const relatedDragDrafts = (item, next) => {
      const range = { start:next.start, end:next.end, all_day:next.all_day === true, schedule_granularity:next.all_day === true ? 'date' : 'time' };
      if (typeof options.relatedDragPreview === 'function') {
        try { return options.relatedDragPreview(item, range) || []; } catch (error) { return []; }
      }
      const itemId = clean(item?.id);
      const parentOf = (event) => clean(Scheduling?.eventParentId?.(event) || event?.parent_event_id);
      if (!itemId || typeof Scheduling?.relatedScheduleRescheduleImpact !== 'function' || !(options.events || []).some((event) => parentOf(event) === itemId)) return [];
      try {
        return Scheduling.relatedScheduleRescheduleImpact(item, options.events || [], range, options.project || {}, { config:options.config || null }).children || [];
      } catch (error) {
        return [];
      }
    };
    const renderRelatedDragPreviews = (activeDrag, next) => {
      if (!activeDrag?.item || ['create', 'refused'].includes(activeDrag.kind) || !next?.start || !next?.end) return;
      const key = `${new Date(next.start).getTime()}|${new Date(next.end).getTime()}|${next.all_day === true}`;
      if (activeDrag.relatedKey !== key) {
        activeDrag.relatedKey = key;
        activeDrag.relatedDrafts = relatedDragDrafts(activeDrag.item, next);
      }
      (activeDrag.relatedDrafts || []).forEach((child) => {
        const start = new Date(child.start || child.start_at || 0);
        const end = new Date(child.end || child.end_at || 0);
        if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) return;
        const allDay = child.all_day !== false && String(child.schedule_granularity || '').toLowerCase() !== 'time';
        renderRangePreview(start, end, { kind:'move', item:{ ...child, all_day:allDay }, anchor:{ allDay } }, false, { all_day:allDay });
      });
    };
    const removeRenderedDraft = (draftId = '') => {
      const id = String(draftId || localActiveDraft?.id || activeDraftId || '');
      if (!id) return;
      const affectedSlots = new Set();
      container.querySelectorAll(`.prs-work-chip[data-prs-event-id="${cssEscape(id)}"]`).forEach((chip) => {
        const monthBar = chip.closest('.prs-month-bar,.prs-all-day-bar-top');
        if (monthBar) monthBar.remove();
        else {
          const slot = chip.closest('.prs-slot');
          if (slot) affectedSlots.add(slot);
          chip.remove();
        }
      });
      affectedSlots.forEach((slot) => slot.classList.toggle('has-chip', !!slot.querySelector('.prs-work-chip')));
    };
    const attachLocalDraftConfirm = (rootNode) => {
      rootNode.querySelectorAll?.('[data-prs-confirm]')?.forEach((btn) => btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        options.onDraftConfirm?.(localActiveDraft || null);
      }, { signal:listenerSignal }));
    };
    const appendTimedItemSegments = (item, start, end, { draft = false, confirmable = false } = {}) => {
      let appended = false;
      timedSegments(item, { start, end }).forEach(({ segmentRange, continuesBefore, continuesAfter, beginsHere }) => {
        const day = dateKey(segmentRange.start);
        const time = timeString(rowStartMinute(segmentRange.start));
        const target = Array.from(container.querySelectorAll('.prs-slot[data-prs-date][data-prs-time]')).find((slot) => slot.dataset.prsDate === day && slot.dataset.prsTime === time);
        if (!target) return;
        const geometry = timedChipGeometry(segmentRange.start, segmentRange.end);
        const holder = document.createElement('div');
        holder.innerHTML = chipHtml({ ...item, all_day:false, schedule_granularity:'time' }, { start, end }, {
          draft,
          confirmable,
          mode,
          day,
          showDetails: true,
          continuation: !beginsHere,
          showTime: true,
          showStartHandle: !continuesBefore,
          showEndHandle: !continuesAfter,
          chipClass: `${geometry.classes} ${continuesBefore ? 'continues-before' : ''} ${continuesAfter ? 'continues-after' : ''}`,
          chipStyle: geometry.style
        });
        const chip = holder.firstElementChild;
        if (!chip) return;
        target.appendChild(chip);
        target.classList.add('has-chip');
        if (draft) attachLocalDraftConfirm(chip);
        bindProjectChip(chip);
        appended = true;
      });
      reflowTimedOverlaps();
      return appended;
    };
    /* Draws an item as month bars / all-day band bars: all-day items, every
     * item in Month, and timed items spanning a day or more. */
    const appendBandItemNodes = (next, start, end, allDay, { draft = false, marginTop = '' } = {}) => {
      const weekSelector = mode === 'month' ? '.prs-month-week' : '.prs-all-day-grid';
      const bandRange = allDay ? { start, end } : dayBandRange({ start, end });
      const timedSpan = !allDay && timedRangeSpansDays({ start, end });
      const displayStart = bandRange.start;
      const displayEnd = bandRange.end;
      container.querySelectorAll(weekSelector).forEach((weekEl) => {
        const firstDay = weekEl.querySelector(mode === 'month' ? '.prs-day[data-prs-date]' : '.prs-all-day-cell[data-prs-date]');
        if (!firstDay) return;
        const dayCountForBand = mode === 'month' ? 7 : (container.querySelectorAll('.prs-all-day-cell[data-prs-date]').length || 1);
        const weekStart = dateAt(firstDay.dataset.prsDate, '00:00');
        const weekEnd = addDays(weekStart, dayCountForBand);
        if (displayStart >= weekEnd || displayEnd <= weekStart) return;
        const segmentStart = displayStart > weekStart ? displayStart : weekStart;
        const segmentEnd = displayEnd < weekEnd ? displayEnd : weekEnd;
        const startCol = Math.max(1, Math.min(dayCountForBand, dayDiff(weekStart, segmentStart) + 1));
        const offset = mode === 'month' ? 0 : 1;
        const maxCol = dayCountForBand + 1 + offset;
        const gridStartCol = startCol + offset;
        const endCol = Math.max(gridStartCol + 1, Math.min(maxCol, dayDiff(weekStart, segmentEnd) + 1 + offset));
        const beginsHere = displayStart >= weekStart && displayStart < weekEnd;
        const continuesBefore = displayStart < weekStart;
        const continuesAfter = displayEnd > weekEnd;
        const node = document.createElement('div');
        node.className = `${mode === 'month' ? 'prs-month-bar' : 'prs-all-day-bar-top'} ${continuesBefore ? 'continues-before' : ''} ${continuesAfter ? 'continues-after' : ''}`;
        node.style.gridColumn = `${gridStartCol}/${endCol}`;
        node.style.gridRow = '1';
        node.style.marginTop = marginTop || (mode === 'month' ? `${MONTH_ITEM_TOP_PX}px` : `${allDayBandTop}px`);
        node.dataset.prsDate = dateKey(segmentStart);
        if (draft) node.dataset.prsLocalDraft = '1';
        node.innerHTML = chipHtml(next, allDay ? { start: segmentStart, end: segmentEnd } : { start, end }, {
          draft,
          confirmable: draft && draftsConfirmable && !continuesAfter,
          mode: 'month',
          day: dateKey(segmentStart),
          chipClass: allDay ? '' : `timed-month ${timedSpan ? 'timed-span' : ''}`,
          showDetails: true,
          titleOnly: mode === 'month',
          continuation: !beginsHere,
          showTime: mode === 'month' ? false : !allDay,
          showSecondary: mode !== 'month' && !compactAllDayBand,
          showStartHandle: (allDay || timedSpan) && !continuesBefore,
          showEndHandle: (allDay || timedSpan) && !continuesAfter
        });
        (mode === 'month' ? (weekEl.querySelector('.prs-month-item-track') || weekEl) : weekEl).appendChild(node);
        if (draft) attachLocalDraftConfirm(node);
        bindProjectChip(node.querySelector('.prs-work-chip'));
      });
    };
    const upsertDraft = (draft) => {
      if (!draft?.start || !draft?.end) return null;
      const id = String(draft.id || localActiveDraft?.id || activeDraftId || '__draft');
      const start = new Date(draft.start);
      const end = new Date(draft.end);
      if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) return null;
      const next = { ...draft, id, __draft: true, __activeDraft: true };
      localActiveDraft = next;
      removeRenderedDraft(id);
      const allDay = next.all_day !== false && next.schedule_granularity !== 'time';
      if (mode === 'month' || allDay || timedRangeSpansDays({ start, end })) {
        appendBandItemNodes(next, start, end, allDay, { draft: true, marginTop: draft.__monthMarginTop || '' });
        return next;
      }
      appendTimedItemSegments(next, start, end, { draft: true, confirmable: draftsConfirmable });
      return next;
    };
    const removeRenderedItem = (itemId = '') => {
      const id = String(itemId || '');
      if (!id) return;
      container.querySelectorAll(`.prs-work-chip[data-prs-event-id="${cssEscape(id)}"]`).forEach((chip) => {
        const monthBar = chip.closest('.prs-month-bar,.prs-all-day-bar-top');
        if (monthBar) monthBar.remove();
        else chip.remove();
      });
    };
    const upsertCalendarItem = (item, optionsForItem = {}) => {
      if (!item?.id || !item?.start || !item?.end) return null;
      const id = String(item.id || '');
      const start = new Date(item.start);
      const end = new Date(item.end);
      if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) return null;
      const next = {
        ...item,
        id,
        start_at: start.toISOString(),
        end_at: end.toISOString()
      };
      localItemOverrides.set(id, next);
      removeRenderedItem(id);
      const allDay = next.all_day !== false && next.schedule_granularity !== 'time';
      if (mode === 'month' || allDay || timedRangeSpansDays({ start, end })) {
        appendBandItemNodes(next, start, end, allDay, { draft: false, marginTop: optionsForItem.monthMarginTop || '' });
        return next;
      }
      appendTimedItemSegments(next, start, end, { draft: false });
      return next;
    };
    const markRange = (start, end) => {
      clearDragMarkers();
      renderRangePreview(start, end);
      container.querySelectorAll('[data-prs-date]').forEach((cell) => {
        const key = cell.dataset.prsDate;
        const time = cell.dataset.prsTime;
        const cellStart = time ? dateAt(key, time) : dateAt(key, '00:00');
        const cellEnd = time ? new Date(cellStart.getTime() + renderSlotMinutes * 60000) : addDays(cellStart, 1);
        if (start < cellEnd && end > cellStart) cell.classList.add('in-range');
      });
    };
    const minimumSpan = () => mode === 'month' ? 86400000 : snapMinutes * 60000;
    const addMinutesTo = (date, count) => new Date(new Date(date).getTime() + count * 60000);
    // Moves snap by whole steps of the pointer's travel since pointerdown;
    // three quarters of a step is needed before the item jumps, so a small
    // wobble while clicking never moves it.
    const snapMinuteDelta = (rawMinutes) => {
      const sign = rawMinutes < 0 ? -1 : 1;
      return sign * Math.floor((Math.abs(rawMinutes) + snapMinutes * 0.25) / snapMinutes) * snapMinutes;
    };
    const rangeResult = (start, end, allDay) => ({ start, end, all_day: allDay, schedule_granularity: allDay ? 'date' : 'time' });
    /* The range an item drag would produce with the pointer at `target`
     * (from calendarPointAt). Moves keep the grab offset: the item shifts by
     * the pointer's travel, not to where the pointer is. Crossing between the
     * all-day band and the time grid converts the item explicitly. */
    const dragRange = (activeDrag, target) => {
      if (!activeDrag || !target?.day) return null;
      const { base, kind, item, grab } = activeDrag;
      const timed = rangeItemIsTimed(item);
      const duration = base.end.getTime() - base.start.getTime();
      const dayDelta = grab?.day ? dayDiff(dateAt(grab.day), dateAt(target.day)) : 0;
      if (activeDrag.zone === 'grid' && target.zone === 'grid') {
        if (kind === 'start' || kind === 'end') {
          // The grabbed edge travels with the pointer (keeping the few pixels
          // between pointer and edge), lands on the nearest snap line and
          // stops one snap short of the opposite edge.
          const moved = addMinutesTo(addDays(kind === 'start' ? base.start : base.end, dayDelta), target.minute - Number(grab?.minute ?? target.minute));
          const movedMinute = moved.getHours() * 60 + moved.getMinutes() + moved.getSeconds() / 60;
          const edge = addMinutesTo(startOfDay(moved), Math.round(movedMinute / snapMinutes) * snapMinutes);
          if (kind === 'start') {
            const latest = new Date(base.end.getTime() - minimumSpan());
            return rangeResult(edge < latest ? edge : latest, base.end, false);
          }
          const earliest = new Date(base.start.getTime() + minimumSpan());
          return rangeResult(base.start, edge > earliest ? edge : earliest, false);
        }
        const nextStart = addMinutesTo(addDays(base.start, dayDelta), snapMinuteDelta(target.minute - Number(grab?.minute || 0)));
        return rangeResult(nextStart, new Date(nextStart.getTime() + duration), false);
      }
      if (activeDrag.zone === 'grid' && target.zone === 'band') {
        // A timed item dropped on the all-day band becomes all-day on that
        // day (covering as many days as it touched).
        if (kind !== 'move') return null;
        const start = dateAt(target.day);
        const span = Math.max(1, dayDiff(base.start, new Date(base.end.getTime() - 1)) + 1);
        return rangeResult(start, addDays(start, span), true);
      }
      if (activeDrag.zone === 'band' && target.zone === 'grid' && kind === 'move' && !timed && dayDiff(base.start, base.end) <= 1) {
        // A one-day all-day item dropped into the grid becomes a timed item
        // starting at the pointer.
        const startMinute = Math.max(0, Math.min(24 * 60 - snapMinutes, Math.floor(target.minute / snapMinutes) * snapMinutes));
        const start = addMinutesTo(dateAt(target.day), startMinute);
        return rangeResult(start, addMinutesTo(start, defaultTimedDurationMinutes), false);
      }
      // Day-granular: Month, the all-day band, and multi-day bars dragged
      // over the grid (they stay spans and move by whole days).
      if (kind === 'start') {
        const nextStart = addDays(base.start, dayDelta);
        const latest = timed ? new Date(base.end.getTime() - snapMinutes * 60000) : addDays(base.end, -1);
        return rangeResult(nextStart < latest ? nextStart : latest, base.end, !timed);
      }
      if (kind === 'end') {
        const nextEnd = addDays(base.end, dayDelta);
        const earliest = timed ? new Date(base.start.getTime() + snapMinutes * 60000) : addDays(base.start, 1);
        return rangeResult(base.start, nextEnd > earliest ? nextEnd : earliest, !timed);
      }
      return rangeResult(addDays(base.start, dayDelta), addDays(base.end, dayDelta), !timed);
    };
    const sameDragRange = (activeDrag, next) => !!next
      && Math.abs(next.start.getTime() - activeDrag.base.start.getTime()) < 1000
      && Math.abs(next.end.getTime() - activeDrag.base.end.getTime()) < 1000
      && next.all_day === !rangeItemIsTimed(activeDrag.item);
    const pointerOutsideSurface = (event) => {
      const surface = container.querySelector('.prs-surface');
      if (!surface) return true;
      return !pointInRect(surface, Number(event.clientX), Number(event.clientY));
    };
    const dragAutoScroller = createDragAutoScroller(container.querySelector('.prs-surface'), {
      topInset: () => (mode === 'month'
        ? Number(container.querySelector('.prs-month-head-row')?.offsetHeight || 0)
        : Number(container.querySelector('.prs-time-header-grid')?.offsetHeight || 0) + Number(container.querySelector('.prs-all-day-grid')?.offsetHeight || 0)),
      onScroll: (pointer) => {
        if (!drag) return;
        if (drag.kind === 'create') updateCreateDrag(pointer);
        else updateItemDrag(pointer);
      },
    });
    const pendingSuppressedClicks = new Set();
    // Swallow the click that follows a drag/cancel, released on the next
    // pointerup (the click always fires in the same task as that pointerup).
    const suppressClickUntilRelease = (node) => {
      if (!node) return;
      node.setAttribute('data-prs-suppress-click', '1');
      pendingSuppressedClicks.add(node);
    };
    const releaseSuppressedClicks = () => {
      if (!pendingSuppressedClicks.size) return;
      const nodes = Array.from(pendingSuppressedClicks);
      pendingSuppressedClicks.clear();
      setTimeout(() => nodes.forEach((node) => node.removeAttribute('data-prs-suppress-click')), 120);
    };
    const wrapNode = () => container.querySelector('.prs-wrap');
    const setDragCursorClass = (className = '') => {
      const wrap = wrapNode();
      if (!wrap) return;
      wrap.classList.remove('prs-drag-move', 'prs-drag-resize-x', 'prs-drag-resize-y', 'prs-drag-refused');
      if (className) wrap.classList.add(className);
    };
    const endDragVisuals = (activeDrag) => {
      dragAutoScroller.stop();
      setDragCursorClass('');
      container.querySelectorAll('.prs-work-chip.dragging,.prs-work-chip.lock-refused').forEach((node) => node.classList.remove('dragging', 'lock-refused'));
      if (activeDrag?.node) activeDrag.node.style.cursor = '';
    };
    // Escape (or leaving the grid) abandons the gesture: nothing is saved and
    // no editor opens.
    const cancelDrag = () => {
      const activeDrag = drag;
      if (!activeDrag) return;
      drag = null;
      endDragVisuals(activeDrag);
      clearDragMarkers();
      if (activeDrag.node) suppressClickUntilRelease(activeDrag.node);
      releasePointer(activeDrag.captureNode, activeDrag.pointerId);
    };
    const notifyRefusedDrag = (activeDrag) => {
      activeDrag.node?.classList.add('lock-refused');
      setDragCursorClass('prs-drag-refused');
      const viewOnly = activeDrag.reason === 'view-only';
      const detail = { element: activeDrag.node, reason: activeDrag.reason, locked: activeDrag.reason === 'locked', viewOnly };
      // A view-only calendar tells its host (e.g. to toast "View only").
      if (viewOnly && typeof options.onReadOnlyDragAttempt === 'function') {
        try { options.onReadOnlyDragAttempt(activeDrag.item || null, detail); } catch (error) { console.warn('Schedule read-only drag callback failed.', error); }
      } else if (viewOnly && !activeDrag.item) {
        showRefusedDragHint(activeDrag.node, 'readonly');
      } else if (typeof options.onLockedDragAttempt === 'function') {
        try { options.onLockedDragAttempt(activeDrag.item, detail); } catch (error) { console.warn('Schedule locked-drag callback failed.', error); }
      } else {
        showRefusedDragHint(activeDrag.node, activeDrag.reason);
      }
    };
    /* Drawing a range on empty days or slots. While the host places an item
     * (options.placementDragPreview), the range previews as that item, in the
     * placement look, and replaces the host's hover preview only once it
     * leaves the pressed day or slot: a plain click keeps showing the item
     * where it lands, and a drag never draws a second item beside it (GP-490). */
    const beginCreateDrag = (range, event, captureNode) => {
      // The host says this press only closes something (a menu, an editor with unsaved edits).
      if (options.holdCreate?.() === true) return;
      const placing = options.placementDragPreview === true;
      let item = null;
      if (placing) {
        const payload = typeof options.defaultDraftPayload === 'function' ? (options.defaultDraftPayload(range) || {}) : objectValue(options.defaultDraftPayload);
        item = { ...payload, all_day:range.allDay !== false, schedule_granularity:range.allDay !== false ? 'date' : 'time', __previewPrimary:true };
      }
      drag = { kind: 'create', anchor: range, current: range, startX: event.clientX, startY: event.clientY, moved: false, touchHeld:event.pointerType === 'touch', pointerId:event.pointerId, captureNode, ...(item ? { item } : {}) };
      capturePointer(captureNode, event.pointerId);
      if (!placing) markRange(range.start, range.end);
    };
    const updateCreateDrag = (event, preferredRange = null) => {
      if (!drag || drag.kind !== 'create') return;
      const range = preferredRange || rangeFromPointer(event);
      if (!range) return;
      if (pointerDistance(event) > POINTER_DRAG_THRESHOLD) drag.moved = true;
      const leftAnchor = Math.abs(drag.anchor.start.getTime() - range.start.getTime()) > 1000
        || Math.abs(drag.anchor.end.getTime() - range.end.getTime()) > 1000;
      if (leftAnchor) drag.moved = true;
      drag.current = range;
      if (options.placementDragPreview === true && !drag.drawing) {
        if (!leftAnchor) return;
        drag.drawing = true;
      }
      const start = drag.anchor.start < range.start ? drag.anchor.start : range.start;
      const end = drag.anchor.end > range.end ? drag.anchor.end : range.end;
      markRange(start, end);
    };
    const finishCreateDrag = (event) => {
      if (!drag || drag.kind !== 'create') return;
      // Releasing a drawn range outside the calendar abandons it.
      if (drag.moved && pointerOutsideSurface(event)) {
        cancelDrag();
        return;
      }
      dragAutoScroller.stop();
      let range = rangeFromPointer(event) || pointRange(event.target, event) || drag.current || drag.anchor;
      const hasDraggedRange = drag.current && (
        Math.abs(drag.anchor.start.getTime() - drag.current.start.getTime()) > 1000
        || Math.abs(drag.anchor.end.getTime() - drag.current.end.getTime()) > 1000
      );
      if (hasDraggedRange && Math.abs(drag.anchor.start.getTime() - range.start.getTime()) < 1000
        && Math.abs(drag.anchor.end.getTime() - range.end.getTime()) < 1000) {
        range = drag.current;
      }
      if (hasDraggedRange) drag.moved = true;
      if (!drag.moved) range = quickClickRange(event.target, event) || range;
      const allDay = mode === 'month' || range.allDay === true;
      const clickedSingleSlot = Math.abs(drag.anchor.start.getTime() - range.start.getTime()) < 1000
        && Math.abs(drag.anchor.end.getTime() - range.end.getTime()) < 1000;
      const canExtendDraft = clickedSingleSlot
        && !drag.moved
        && activeDraft?.start
        && !activeDraft?.event_id
        && (activeDraft.schedule_granularity || (activeDraft.all_day === false ? 'time' : 'date')) === (allDay ? 'date' : 'time');
      const anchorStart = canExtendDraft ? new Date(activeDraft.start) : drag.anchor.start;
      const anchorEnd = canExtendDraft ? new Date(activeDraft.end || activeDraft.start) : drag.anchor.end;
      const start = anchorStart < range.start ? anchorStart : range.start;
      const end = anchorEnd > range.end ? anchorEnd : range.end;
      drag = null;
      clearDragMarkers();
      const draft = publishDraft({ start, end, allDay, granularity: allDay ? 'date' : 'time' }, { resetExisting: !canExtendDraft }, { drawn: !clickedSingleSlot });
      if (draft) {
        const chip = container.querySelector(`.prs-work-chip[data-prs-event-id="${cssEscape(draft.id || '')}"]`);
        options.onDraftCreateComplete?.(draft, { element: chip, sourceEvent: event, drawn: !clickedSingleSlot });
      }
    };
    container.addEventListener('pointerdown', (event) => {
      if (!event.target.closest?.('.prs-surface')) return;
      if (touchControls && event.pointerType === 'touch') {
        touchPoints.set(event.pointerId, { x:Number(event.clientX), y:Number(event.clientY) });
        if (pinch || (touchPoints.size >= 2 && beginPinch())) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
      beginTouchGesture(event);
      if (!touchControls) return;
      if (beginTouchHandleResize(event)) return;
      touchTap = event.pointerType === 'touch' && touchPoints.size === 1
        ? { pointerId:event.pointerId, x:Number(event.clientX), y:Number(event.clientY), at:Date.now(), target:event.target, stoppedGlide:touchGesture?.stoppedGlide === true }
        : null;
    }, { capture:true, signal:listenerSignal });
    container.addEventListener('click', (event) => {
      if (Date.now() >= suppressTouchGestureClickUntil) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, { capture:true, signal:listenerSignal });
    if (allowCreate && !clickPlacement) container.querySelectorAll('.prs-day,.prs-all-day-cell,.prs-slot').forEach((cell) => {
      cell.addEventListener('pointerdown', (event) => {
        if (event.target.closest('.prs-work-chip,[data-prs-month-overflow]')) return;
        if (event.button > 0) return;
        const range = rangeFromPointer(event) || pointRange(event.target, event);
        if (!range) return;
        const startCreateDrag = () => beginCreateDrag(range, event, cell);
        if (armTouchHold(event, startCreateDrag)) return;
        event.preventDefault();
        startCreateDrag();
      }, { signal:listenerSignal });
      cell.addEventListener('pointerenter', (event) => {
        if (!drag || drag.kind !== 'create') return;
        updateCreateDrag(event, rangeFromPointer(event) || pointRange(event.target, event));
      }, { signal:listenerSignal });
      cell.addEventListener('pointermove', (event) => {
        if (!drag || drag.kind !== 'create') return;
        updateCreateDrag(event);
      }, { signal:listenerSignal });
      cell.addEventListener('pointerup', (event) => {
        finishCreateDrag(event);
      }, { signal:listenerSignal });
    });
    if (allowCreate && !clickPlacement) container.addEventListener('pointerdown', (event) => {
      if (drag || event.target.closest('.prs-work-chip,.prs-toolbar,.prs-view-switch,[data-prs-month-overflow],.prs-month-day-peek')) return;
      if (event.button > 0) return;
      const range = rangeFromPointer(event) || pointRange(event.target, event);
      if (!range) return;
      const startCreateDrag = () => beginCreateDrag(range, event, container);
      if (armTouchHold(event, startCreateDrag)) return;
      event.preventDefault();
      startCreateDrag();
    }, { signal:listenerSignal });
    // View-only: drawing on the grid creates nothing; hosts that pass
    // onReadOnlyDragAttempt can say why (a plain click does nothing).
    if (!allowCreate && !allowEdit && !clickPlacement && typeof options.onReadOnlyDragAttempt === 'function') container.addEventListener('pointerdown', (event) => {
      if (drag || event.button > 0) return;
      if (event.target.closest('.prs-work-chip,.prs-toolbar,.prs-view-switch,[data-prs-month-overflow],[data-prs-week-all-day-overflow],.prs-month-day-peek')) return;
      // Month days sit under the week's item track, so an empty-day press
      // lands on the track: the pointer's day decides.
      const cell = event.target.closest('.prs-day,.prs-slot,.prs-all-day-cell');
      if (!cell && !(mode === 'month' && event.target.closest('.prs-month-week') && rangeFromMonthPointer(event))) return;
      // Touch: a swipe scrolls; a touch-and-hold (the touch "create"
      // gesture) explains that this calendar is view only.
      if (event.pointerType === 'touch') {
        armTouchHoldFeedback(event, () => {
          notifyRefusedDrag({ kind:'refused', item:null, node:cell, reason:'view-only' });
          setDragCursorClass('');
        }, touchHoldDelayMs + 120);
        return;
      }
      drag = { kind:'refused', item:null, node:null, startX:event.clientX, startY:event.clientY, moved:false, reason:'view-only', pointerId:event.pointerId };
    }, { signal:listenerSignal });
    if (clickPlacement) {
      // A press that turns into a drag, or that lands on an item already on
      // the calendar, never places the selected item (a plain click on an
      // item opens it as usual).
      let placementPress = null;
      /* With options.placementDragPreview, a press on an empty day or slot
       * that travels to another draws the item over that range, previewed as
       * the item, and releasing places it there at the drawn length
       * (meta.drawn), as the project window's column does (GP-516). */
      const drawPlacement = options.placementDragPreview === true;
      const drawnPlacementRange = (anchor, current) => {
        const allDay = mode === 'month' || anchor.allDay === true;
        let start = anchor.start < current.start ? anchor.start : current.start;
        let end = anchor.end > current.end ? anchor.end : current.end;
        if (allDay) {
          start = startOfDay(start);
          end = addDays(startOfDay(new Date(end.getTime() - 1)), 1);
        }
        return { start, end, allDay, granularity:allDay ? 'date' : 'time' };
      };
      const drawnPlacementDrafts = (range) => {
        const primary = composeDraft(range, { resetExisting:true });
        if (!primary) return [];
        const derived = typeof options.derivePlacementDrafts === 'function' ? options.derivePlacementDrafts(primary, { drawn:true }) : [primary];
        return prioritizePrimaryPlacementDraft(primary, derived);
      };
      const updatePlacementDraw = (event) => {
        const draw = placementDraw;
        if (!draw || draw.cancelled || draw.pointerId !== event.pointerId) return;
        const range = rangeFromPointer(event);
        if (!range) return;
        const leftAnchor = Math.abs(draw.anchor.start.getTime() - range.start.getTime()) > 1000
          || Math.abs(draw.anchor.end.getTime() - range.end.getTime()) > 1000;
        if (!draw.drawing) {
          // A wobble while clicking never draws.
          if (!leftAnchor || Math.hypot(Number(event.clientX) - draw.x, Number(event.clientY) - draw.y) <= POINTER_DRAG_THRESHOLD) return;
          draw.drawing = true;
          if (placementPress) placementPress.moved = true;
          try { window.getSelection?.()?.removeAllRanges?.(); } catch (_) {}
          capturePointer(container, event.pointerId);
          wrapNode()?.classList.add('prs-placement-drawing');
        }
        dragAutoScroller.update(event);
        const next = drawnPlacementRange(draw.anchor, range);
        if (draw.range && draw.range.start.getTime() === next.start.getTime() && draw.range.end.getTime() === next.end.getTime()) return;
        draw.range = next;
        renderPlacementPreviews(drawnPlacementDrafts(next));
      };
      const endPlacementDraw = (pointerId = null) => {
        const draw = placementDraw;
        placementDraw = null;
        if (!draw) return null;
        dragAutoScroller.stop();
        wrapNode()?.classList.remove('prs-placement-drawing');
        if (draw.drawing) releasePointer(container, pointerId ?? draw.pointerId);
        return draw;
      };
      const commitPlacementDraw = (event) => {
        const draw = endPlacementDraw(event.pointerId);
        if (!draw?.drawing || !draw.range) return;
        // The click that follows the release places nothing more.
        placementPress = { moved:true };
        clearLivePreview();
        if (draw.cancelled || pointerOutsideSurface(event)) return;
        const draft = publishDraft(draw.range, { resetExisting:true }, { drawn:true });
        if (!draft) return;
        const drafts = drawnPlacementDrafts(draw.range);
        options.onDraftCreateComplete?.(draft, { element:null, sourceEvent:event, drafts, drawn:true });
        options.onDraftConfirm?.(draft, { sourceEvent:event, drafts, drawn:true });
      };
      if (drawPlacement) {
        container.addEventListener('pointerdown', (event) => {
          placementDraw = null;
          // A press on an item already there may start one too (a plain
          // click on it still goes to the host, which places on that day).
          if (event.button > 0 || event.pointerType === 'touch' || placementChromeTarget(event.target) || event.target.closest?.('[data-prs-confirm],[data-prs-lock-toggle],[data-prs-days],[data-prs-assignee]')) return;
          const anchor = rangeFromPointer(event) || pointRange(event.target, event);
          if (!anchor) return;
          // No text selection while the range is drawn.
          event.preventDefault();
          placementDraw = { pointerId:event.pointerId, x:Number(event.clientX), y:Number(event.clientY), anchor, drawing:false, range:null };
        }, { capture:true, signal:listenerSignal });
        container.addEventListener('pointermove', updatePlacementDraw, { signal:listenerSignal });
        container.addEventListener('pointerup', commitPlacementDraw, { signal:listenerSignal });
        container.addEventListener('pointercancel', (event) => { endPlacementDraw(event.pointerId); clearLivePreview(); }, { signal:listenerSignal });
      }
      const commitClickPlacement = (event, preferredRange = null) => {
        if (placementChromeTarget(event.target)) return;
        const press = placementPress;
        placementPress = null;
        if (press?.moved) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (placedChipUnderPointer(event.target) || press?.onChip) return;
        const range = preferredRange || rangeFromPointer(event) || pointRange(event.target, event);
        if (!range) return;
        event.preventDefault();
        event.stopPropagation();
        clearLivePreview();
        const draft = publishDraft(range, { resetExisting:true, useDefaultDuration:true });
        if (!draft) return;
        const drafts = typeof options.derivePlacementDrafts === 'function' ? options.derivePlacementDrafts(draft) : [draft];
        options.onDraftCreateComplete?.(draft, { element:null, sourceEvent:event, drafts });
        options.onDraftConfirm?.(draft, { sourceEvent:event, drafts });
      };
      container.addEventListener('pointerdown', (event) => {
        placementPress = { x:Number(event.clientX), y:Number(event.clientY), moved:false, onChip:!!placedChipUnderPointer(event.target) };
      }, { capture:true, signal:listenerSignal });
      container.addEventListener('pointermove', (event) => {
        if (placementPress && Math.hypot(Number(event.clientX) - placementPress.x, Number(event.clientY) - placementPress.y) > POINTER_DRAG_THRESHOLD) placementPress.moved = true;
      }, { signal:listenerSignal });
      if (touchHoldToPlace) container.addEventListener('pointerdown', (event) => {
        if (event.pointerType !== 'touch' || placementChromeTarget(event.target) || placedChipUnderPointer(event.target)) return;
        const range = rangeFromPointer(event) || pointRange(event.target, event);
        if (!range) return;
        armTouchHold(event, () => commitClickPlacement(event, range));
      }, { capture:true, signal:listenerSignal });
      container.addEventListener('click', (event) => {
        // Listeners from an earlier render of this mount go inert.
        if (listenerSignal?.aborted) return;
        // Phones with touchControls place with a tap too (a scroll's
        // release is no tap); otherwise touch places by holding.
        if (touchHoldToPlace && !touchControls && Date.now() < suppressTouchClickUntil) return;
        commitClickPlacement(event);
      }, { capture:true, signal:listenerSignal });
      container.addEventListener('pointerleave', () => clearLivePreview(), { signal:listenerSignal });
    }
    // Escape cancels an in-progress drag / drawn range / resize, else the
    // click-placement selection, else collapses an expanded month row.
    setContainerKeyHandler(container, (event) => {
      if (event.key !== 'Escape') return;
      if (drag) {
        event.preventDefault();
        event.stopImmediatePropagation();
        cancelDrag();
        return;
      }
      if (clickPlacement && placementDraw?.drawing) {
        event.preventDefault();
        event.stopImmediatePropagation();
        placementDraw.cancelled = true;
        clearLivePreview();
        return;
      }
      if (clickPlacement) {
        clearLivePreview();
        options.onPlacementCancel?.();
        return;
      }
      if (mode === 'month' && !event.defaultPrevented) {
        const active = document.activeElement;
        if ((!active || active === document.body || container.contains(active)) && collapseExpandedMonthRows()) event.preventDefault();
      }
    });
    /* The day-count pill's pick: the item keeps its first day and runs that
     * many days, saved like a resize. */
    function setItemDayCount(item, count){
      if (!itemCanAdjustRange(item)) return;
      const first = eventStart(root.PlatformScheduling, item) || item.__start || item.start;
      if (!first) return;
      const start = startOfDay(first), end = addDays(start, count);
      const payload = { start, end, all_day:true, schedule_granularity:'date' };
      const updatedItem = { ...item, ...payload, start_at:start.toISOString(), end_at:end.toISOString(), __start:start, __end:end };
      Object.assign(item, updatedItem);
      upsertCalendarItem(updatedItem, mode === 'month' ? {} : { monthMarginTop:`${allDayBandTop}px` });
      dropHaptic();
      options.onEventRangeChange?.(updatedItem, payload);
    }
    function bindProjectChip(chip){
      if (!bindOncePerRender(chip, 'chip', listenerSignal)) return;
      bindEdgeResizeCursor(chip, () => allowEventDrag, listenerSignal);
      bindEventLockControl(chip, options, () => eventByRenderedId(chip.dataset.prsEventId || ''), listenerSignal);
      const boundItem = eventByRenderedId(chip.dataset.prsEventId || '');
      if (allowEventDrag && boundItem && !itemCanAdjustRange(boundItem)) chip.dataset.prsDragRefused = '1';
      chip.addEventListener('keydown', (event) => {
        if (event.target !== chip || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        chip.click();
      }, { signal:listenerSignal });
      chip.addEventListener('click', (event) => {
        if (chip.dataset.prsSuppressClick === '1') return;
        if (event.target.closest('[data-prs-confirm],[data-prs-lock-toggle]')) return;
        const id = chip.dataset.prsEventId || '';
        const item = eventByRenderedId(id);
        if (!item) return;
        event.preventDefault();
        event.stopPropagation();
        const daysPill = event.target.closest('[data-prs-days]');
        if (daysPill) {
          openDaysMenu(daysPill, Number(daysPill.dataset.prsDays) || 1, (count) => setItemDayCount(item, count));
          return;
        }
        if (event.target.closest('[data-prs-view]')) {
          event.preventDefault();
          event.stopPropagation();
          options.onEventClick?.(item, { element: event.target.closest('[data-prs-view]'), action: 'view' });
          return;
        }
        const assignee = event.target.closest('[data-prs-assignee]');
        if (assignee) {
          event.preventDefault();
          event.stopPropagation();
          options.onEventClick?.(item, { element: assignee, action: 'assignee' });
          return;
        }
        if (item.__draft === true || id === '__draft') options.onDraftSelect?.(item, { element: chip });
        else options.onEventClick?.(item, { element: chip });
      }, { signal:listenerSignal });
      // View-only calendar: a drag attempt is tracked only to explain why
      // nothing moves; a plain click still opens the item.
      if (!allowEdit && !clickPlacement) chip.addEventListener('pointerdown', (event) => {
        if (event.button > 0 || drag || chipPressIgnoredForDrag(chip, event)) return;
        const item = eventByRenderedId(chip.dataset.prsEventId || '');
        if (!item || item.__draft === true) return;
        // Touch: a swipe scrolls and a tap opens; holding still (how a touch
        // drag starts) explains why nothing moves.
        if (event.pointerType === 'touch') {
          armTouchHoldFeedback(event, () => {
            chip.setAttribute('data-prs-suppress-click', '1');
            setTimeout(() => chip.removeAttribute('data-prs-suppress-click'), 700);
            notifyRefusedDrag({ kind:'refused', item, node:chip, reason:'view-only' });
            setTimeout(() => chip.classList.remove('lock-refused'), 600);
            setDragCursorClass('');
          }, touchHoldDelayMs + 120);
          return;
        }
        drag = { kind:'refused', item, node:chip, startX:event.clientX, startY:event.clientY, moved:false, reason:'view-only', pointerId:event.pointerId };
      }, { signal:listenerSignal });
      if (allowEventDrag) chip.addEventListener('pointerdown', (event) => {
        if (clickPlacement) return;
        if (chipPressIgnoredForDrag(chip, event)) return;
        if (event.button > 0 || drag) return;
        const id = chip.dataset.prsEventId || '';
        const item = eventByRenderedId(id);
        if (!item) return;
        if (!itemCanAdjustRange(item)) {
          // Track the refused gesture so a drag attempt gets feedback; a
          // plain click still opens the item.
          if (event.pointerType !== 'touch') drag = { kind:'refused', item, node:chip, startX:event.clientX, startY:event.clientY, moved:false, reason:eventIsLocked(item) ? 'locked' : 'readonly', pointerId:event.pointerId };
          return;
        }
        const startItemDrag = () => {
          const base = normalizeRangeItem(item).range;
          const handle = resizeEdgeAtPointer(chip, event);
          const zone = mode === 'month' ? 'month' : (chip.closest('.prs-all-day-grid') ? 'band' : 'grid');
          // Where on the item it was grabbed: moves keep this offset.
          const grab = calendarPointAt(event, { gridOnly: zone === 'grid' });
          drag = { kind: handle, zone, grab, item, node: chip, base, anchor: pointRange(chip.closest('[data-prs-date]'), event), startX: event.clientX, startY: event.clientY, moved: false, maxDistance:0, touchHeld:event.pointerType === 'touch', pointerId:event.pointerId, captureNode:chip };
          if (drag.touchHeld) capturePointer(chip, event.pointerId);
          else captureChipPress(chip, event, drag);
        };
        if (armTouchHold(event, startItemDrag)) return;
        startItemDrag();
      }, { signal:listenerSignal });
    }
    const updateItemDrag = (event) => {
      if (!drag || drag.kind === 'create') return;
      const distance = pointerDistance(event);
      drag.maxDistance = Math.max(Number(drag.maxDistance || 0), distance);
      if (drag.kind === 'refused') {
        if (!drag.moved && distance > POINTER_DRAG_THRESHOLD) {
          drag.moved = true;
          notifyRefusedDrag(drag);
        }
        return;
      }
      // A mouse press only becomes a drag past the click wobble, so what the
      // preview shows is exactly what a release commits (a press that moved
      // less is a click, whatever time it would have snapped to). A touch
      // drag was already confirmed by its long press.
      if (distance <= (drag.touchHeld ? POINTER_DRAG_THRESHOLD : CLICK_WOBBLE_PX) && !drag.moved) return;
      captureDeferredDrag(drag);
      if (!drag.moved) setDragCursorClass(drag.kind === 'move' ? 'prs-drag-move' : (drag.node?.classList.contains('timed') ? 'prs-drag-resize-y' : 'prs-drag-resize-x'));
      // Dragged out of a "+N" peek: close it so the drop preview shows.
      if (!drag.moved && drag.fromPeek) drag.fromPeek.classList.remove('active');
      drag.moved = true;
      drag.node?.classList.add('dragging');
      if (drag.node) drag.node.style.cursor = 'grabbing';
      event.preventDefault();
      if (!event.synthetic) dragAutoScroller.update({ clientX:event.clientX, clientY:event.clientY, target:event.target, pointerId:event.pointerId, dragStartX:drag.startX, dragStartY:drag.startY });
      const targetRange = rangeForDragTarget(event, drag);
      const next = dragRange(drag, targetRange);
      // Off the calendar: no preview, and releasing there cancels.
      if (!next) {
        clearLivePreview();
        return;
      }
      renderRangePreview(next.start, next.end, drag, true, next);
      renderRelatedDragPreviews(drag, next);
    };
    container.querySelectorAll('.prs-work-chip:not(.prs-month-day-peek-chip)').forEach(bindProjectChip);
    // A peek only previews items that have their own Tab stops elsewhere
    // (the expanded row): nothing inside it is a Tab stop.
    container.querySelectorAll('.prs-month-day-peek :is(button,a,[tabindex])').forEach((node) => node.setAttribute('tabindex', '-1'));
    container.querySelectorAll('.prs-month-day-peek-chip').forEach((chip) => {
      bindEventLockControl(chip, options, () => eventByRenderedId(chip.dataset.prsEventId || ''), listenerSignal);
      chip.addEventListener('pointerdown', (event) => {
        event.stopPropagation();
        // An item in the "+N" peek drags like the chip it stands for (the
        // peek gets out of the way once the drag starts); a press that
        // doesn't travel is still a click that opens it.
        if (!allowEventDrag || clickPlacement || drag || event.button > 0 || event.pointerType === 'touch' || chipPressIgnoredForDrag(chip, event)) return;
        const item = eventByRenderedId(chip.dataset.prsEventId || '');
        if (!item || !itemCanAdjustRange(item)) return;
        const peek = chip.closest('[data-prs-month-day-peek]');
        const dayCell = peek?.closest('.prs-month-week')?.querySelectorAll('.prs-day[data-prs-date]')[Number(peek.dataset.prsMonthDayPeek || 0)] || null;
        drag = { kind:'move', zone:'month', grab:calendarPointAt(event), item, node:chip, base:normalizeRangeItem(item).range, anchor:dayCell ? pointRange(dayCell, event) : null, startX:event.clientX, startY:event.clientY, moved:false, maxDistance:0, touchHeld:false, pointerId:event.pointerId, captureNode:chip, fromPeek:peek };
        captureChipPress(chip, event, drag);
      }, { signal:listenerSignal });
      chip.addEventListener('click', (event) => {
        if (chip.dataset.prsSuppressClick === '1') return;
        if (event.target.closest('[data-prs-assignee],[data-prs-lock-toggle]')) return;
        const item = eventByRenderedId(chip.dataset.prsEventId || '');
        if (!item) return;
        event.preventDefault();
        event.stopPropagation();
        if (item.__draft === true || item.id === '__draft') options.onDraftSelect?.(item, { element: chip });
        else options.onEventClick?.(item, { element: chip });
      }, { signal:listenerSignal });
    });
    container.querySelectorAll('.prs-month-day-peek-chip [data-prs-assignee]').forEach((assignee) => {
      assignee.addEventListener('pointerdown', (event) => event.stopPropagation(), { signal:listenerSignal });
      assignee.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const chip = assignee.closest('.prs-month-day-peek-chip');
        const item = eventByRenderedId(chip?.dataset.prsEventId || '');
        if (item) options.onEventClick?.(item, { element:assignee, action:'assignee' });
      }, { signal:listenerSignal });
    });
    reflowTimedOverlaps();
    container.addEventListener('pointermove', (event) => {
      if (touchPoints.has(event.pointerId)) touchPoints.set(event.pointerId, { x:Number(event.clientX), y:Number(event.clientY) });
      if (pinch) {
        event.preventDefault();
        updatePinch();
        return;
      }
      if (touchTap?.pointerId === event.pointerId && Math.hypot(Number(event.clientX) - touchTap.x, Number(event.clientY) - touchTap.y) > POINTER_DRAG_THRESHOLD) touchTap = null;
      updateTouchGesture(event);
      cancelTouchHoldForMovement(event);
      if (!drag) {
        renderClickPlacementPreview(event);
        return;
      }
      if (drag.kind === 'create') {
        dragAutoScroller.update(event);
        updateCreateDrag(event);
        return;
      }
      updateItemDrag(event);
    }, { signal:listenerSignal });
    container.addEventListener('pointerup', (event) => {
      releaseSuppressedClicks();
      const tap = touchTap?.pointerId === event.pointerId ? touchTap : null;
      touchTap = null;
      if (pinch) {
        endPinch(event);
        touchPoints.delete(event.pointerId);
        return;
      }
      touchPoints.delete(event.pointerId);
      if (pendingTouchHold?.pointerId === event.pointerId) cancelTouchHold();
      const tapIntent = touchGesture?.pointerId === event.pointerId ? touchGesture.intent : '';
      if (finishTouchGesture(event)) return;
      if (!drag && tap && !tapIntent && !tap.stoppedGlide && Date.now() - tap.at < 600 && placeTouchTap(event, tap)) return;
      if (!drag) return;
      if (drag.kind === 'create') {
        finishCreateDrag(event);
        return;
      }
      const activeDrag = drag;
      const targetRange = rangeForDragTarget(event, activeDrag);
      const { item } = activeDrag;
      drag = null;
      if (activeDrag.moved) container.__prsDropped = { id:String(item?.id || ''), at:performance.now() };
      endDragVisuals(activeDrag);
      clearLivePreview();
      if (activeDrag.kind === 'refused') {
        if (activeDrag.moved) {
          suppressClickUntilRelease(activeDrag.node);
          releaseSuppressedClicks();
        }
        return;
      }
      const travelled = Math.max(Number(activeDrag.maxDistance || 0), pointerDistance(event, activeDrag));
      // Never became a drag (less travel than the click wobble): a click.
      if (!activeDrag.moved) {
        if (activeDrag.touchHeld) {
          activeDrag.node?.setAttribute('data-prs-suppress-click', '1');
          setTimeout(() => activeDrag.node?.removeAttribute('data-prs-suppress-click'), 160);
        }
        return;
      }
      const next = itemCanAdjustRange(item) ? dragRange(activeDrag, targetRange) : null;
      if (!next || sameDragRange(activeDrag, next)) {
        // Released off the calendar, or where it started: nothing changes.
        // A small wobble is still a click and opens the item.
        if (!next || travelled > CLICK_WOBBLE_PX) {
          suppressClickUntilRelease(activeDrag.node);
          releaseSuppressedClicks();
        }
        return;
      }
      suppressClickUntilRelease(activeDrag.node);
      releaseSuppressedClicks();
      const { start: nextStart, end: nextEnd } = next;
      const allDay = next.all_day === true;
      const payload = { start: nextStart, end: nextEnd, all_day: allDay, schedule_granularity: allDay ? 'date' : 'time' };
      if (item.__draft === true || item.id === '__draft') {
        const nextDraft = { ...item, ...payload };
        const renderedDraft = upsertDraft(nextDraft) || nextDraft;
        applyTouchSelection();
        options.onDraftChange?.(renderedDraft);
      }
      else {
        const updatedItem = {
          ...item,
          ...payload,
          start: nextStart,
          end: nextEnd,
          start_at: nextStart.toISOString(),
          end_at: nextEnd.toISOString(),
          __start: nextStart,
          __end: nextEnd
        };
        Object.assign(item, updatedItem);
        const monthMarginTop = mode === 'month' ? '' : (activeDrag.node?.closest?.('.prs-month-bar,.prs-all-day-bar-top')?.style?.marginTop || `${allDayBandTop}px`);
        upsertCalendarItem(updatedItem, monthMarginTop ? { monthMarginTop } : {});
        applyTouchSelection();
        // Felt at the release, with the item already drawn where it landed;
        // the host saves behind it.
        dropHaptic();
        options.onEventRangeChange?.(updatedItem, payload);
      }
      // Resized by its bars: the event still clears the tray.
      if (activeDrag.touchHandle && container.isConnected) revealSelectionAboveTray(container, { animate:true });
    }, { signal:listenerSignal });
    container.addEventListener('pointercancel', (event) => {
      if (touchTap?.pointerId === event.pointerId) touchTap = null;
      if (pinch) endPinch(event);
      touchPoints.delete(event.pointerId);
      if (pendingTouchHold?.pointerId === event.pointerId) cancelTouchHold();
      if (touchGesture?.pointerId === event.pointerId) {
        // A page the finger was moving springs back.
        if (touchGesture.intent === 'navigate' && swipeTrack) {
          const track = swipeTrack;
          swipeTrack = null;
          settleSwipeTrack(track, 0, 0);
        }
        touchGesture = null;
      }
      if (drag && (drag.touchHeld || drag.pointerId === event.pointerId)) cancelDrag();
    }, { signal:listenerSignal });
    container.querySelectorAll('[data-prs-confirm]').forEach((btn) => btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      options.onDraftConfirm?.(localActiveDraft || activeDraft || null);
    }, { signal:listenerSignal }));
  }

  function normalizeResource(resource = {}, index = 0){
    const id = clean(resource.id || resource.crew_id || resource.user_id || (resource.unassigned ? '' : `resource_${index}`));
    return {
      ...resource,
      id,
      name: clean(resource.name || resource.label || resource.title || resource.email || (resource.unassigned ? 'Unassigned' : `Crew ${index + 1}`)),
      unassigned: resource.unassigned === true || !id
    };
  }

  function resourceIdForItem(item = {}){
    return clean(primaryAssignee(item)?.id);
  }

  /* What dropping an item in a lane changes on it: the lane's resource
   * becomes the primary assignee and every other resource stays. */
  function laneAssignmentPatch(item = {}, resource = null){
    const Scheduling = root.PlatformScheduling;
    if (typeof Scheduling?.setEventPrimaryAssignee !== 'function') return {};
    const ref = resource?.id
      ? { kind:resource.kind || resource.subject_type || resource.resource_kind || 'resource_group', id:resource.id, name:resource.name, unit_id:resource.unit_id }
      : null;
    return { resource_refs:Scheduling.setEventPrimaryAssignee(item, ref).resource_refs };
  }

  /* Refused lane drags (Routing): locked / not editable items tell the host
   * via onLockedDragAttempt, a view-only calendar via onReadOnlyDragAttempt;
   * otherwise a hint explains. */
  function refuseResourceDrag(container, options, activeDrag){
    activeDrag.node?.classList.add('lock-refused');
    container.querySelector('.prs-wrap')?.classList.add('prs-drag-refused');
    const viewOnly = activeDrag.reason === 'view-only';
    const detail = { element: activeDrag.node, reason: activeDrag.reason, locked: activeDrag.reason === 'locked', viewOnly };
    if (viewOnly && typeof options.onReadOnlyDragAttempt === 'function') {
      try { options.onReadOnlyDragAttempt(activeDrag.item || null, detail); } catch (error) { console.warn('Schedule read-only drag callback failed.', error); }
    } else if (!viewOnly && typeof options.onLockedDragAttempt === 'function') {
      try { options.onLockedDragAttempt(activeDrag.item, detail); } catch (error) { console.warn('Schedule locked-drag callback failed.', error); }
    } else {
      showRefusedDragHint(activeDrag.node, activeDrag.reason);
    }
  }
  /* A drop on a row the item can't go in (canPlaceItemInResource). Hosts
   * may explain it (onRefusedDrop) or give the words
   * (placementRefusalReason(item, resource) -> text); otherwise a hint says
   * the item can't go in that row. */
  function refuseResourceDrop(options, activeDrag, resource){
    let reason = '';
    try { reason = clean(typeof options.placementRefusalReason === 'function' ? options.placementRefusalReason(activeDrag.item || {}, resource || null) : ''); } catch { reason = ''; }
    if (typeof options.onRefusedDrop === 'function') {
      try { options.onRefusedDrop(activeDrag.item || null, { resource:resource || null, element:activeDrag.node || null, reason }); } catch (error) { console.warn('Schedule refused-drop callback failed.', error); }
      return;
    }
    showRefusedDragHint(activeDrag.node, 'lane', reason);
  }
  /* View-only lanes: a drag attempt on a chip is tracked only to explain
   * (onReadOnlyDragAttempt) why nothing moves; a click still opens it. On
   * touch, a swipe scrolls and a touch-and-hold explains. */
  function bindReadOnlyResourceChip(chip, options, getDrag, setDrag, eventByRenderedId){
    if (options.allowEdit !== false || typeof options.onReadOnlyDragAttempt !== 'function') return;
    chip.addEventListener('pointerdown', (event) => {
      if (event.button > 0 || getDrag() || chipPressIgnoredForDrag(chip, event)) return;
      const item = eventByRenderedId(chip.dataset.prsEventId || '');
      if (!item || item.__draft === true) return;
      if (event.pointerType === 'touch') {
        armTouchHoldFeedback(event, () => {
          chip.setAttribute('data-prs-suppress-click', '1');
          setTimeout(() => chip.removeAttribute('data-prs-suppress-click'), 700);
          try { options.onReadOnlyDragAttempt(item, { element:chip, reason:'view-only', locked:false, viewOnly:true }); } catch (error) { console.warn('Schedule read-only drag callback failed.', error); }
        });
        return;
      }
      setDrag({ kind:'refused', item, node:chip, startX:event.clientX, startY:event.clientY, moved:false, reason:'view-only', pointerId:event.pointerId });
    });
  }

  function renderResourceDayScheduler(container, options = {}){
    if (!container) return;
    const listenerSignal = resetContainerListeners(container);
    setContainerKeyHandler(container, null);
    injectCss();
    if (container.__prsSmartCleanup) {
      container.__prsSmartCleanup();
      container.__prsSmartCleanup = null;
    }
    const Scheduling = options.Scheduling || root.PlatformScheduling;
    const showToolbar = options.showToolbar !== false;
    const mobileResourceRows = options.mobileResourceRows === true;
    const mobileCompactResourceHeaders = options.mobileCompactResourceHeaders === true;
    const mode = options.mode === 'day' ? 'day' : 'week';
    const anchor = new Date(options.date || Date.now());
    anchor.setHours(0,0,0,0);
    const dayCount = mode === 'day' ? 1 : Math.max(21, Math.min(365, Number(options.dayCount || 70) || 70));
    const pastDays = mode === 'day' ? 0 : Math.max(0, Math.min(dayCount - 7, Number(options.pastDays ?? 14) || 0));
    const start = mode === 'day' ? new Date(anchor) : addDays(anchor, -pastDays);
    const days = Array.from({ length: dayCount }, (_, i) => addDays(start, i));
    const resources = (options.resources || []).map(normalizeResource);
    const rows = [normalizeResource({ id:'', name:options.unassignedLabel || 'Unassigned', unassigned:true }), ...resources.filter((item) => !item.unassigned)];
    const rawDrafts = Array.isArray(options.drafts) ? options.drafts : (options.draft ? [options.draft] : []);
    const activeDraftId = String(Object.prototype.hasOwnProperty.call(options, 'activeDraftId') ? (options.activeDraftId || '') : (rawDrafts[rawDrafts.length - 1]?.id || ''));
    const activeDraft = rawDrafts.find((entry) => String(entry?.id || '') === activeDraftId) || null;
    const draftEvents = rawDrafts.filter((entry) => entry?.start).map((entry, index) => {
      const id = String(entry.id || `__draft_${index}`);
      return {
        ...entry,
        id,
        event_id: entry.event_id || '',
        __draft: true,
        __activeDraft: id === activeDraftId,
        title: entry.title || (globalThis.PlatformLanguage?.text("platform-schedule-view","m_2ac9ecd66d638b","New Event") ?? "New Event"),
        start_at: new Date(entry.start).toISOString(),
        end_at: new Date(entry.end || addDays(new Date(entry.start), 1)).toISOString(),
        all_day: entry.all_day !== false,
        schedule_granularity: entry.schedule_granularity || (entry.all_day === false ? 'time' : 'date')
      };
    });
    const draftIds = new Set(draftEvents.map((entry) => String(entry.id || '')));
    const workEvents = (options.events || []).map((event) => inferLegacyTimeGranularity(Scheduling?.normalizeEvent ? Scheduling.normalizeEvent(event, options.config || null, options.project || null) : event));
    const visibleItems = [
      ...workEvents.filter((event) => !draftIds.has(String(event.id || ''))),
      ...draftEvents
    ];
    const normalized = visibleItems.map(normalizeRangeItem);
    const eventByRenderedId = (id) => {
      const key = String(id || '');
      if (!key) return null;
      if (localActiveDraft && String(localActiveDraft.id || '') === key) return localActiveDraft;
      return visibleItems.find((entry) => String(entry.id || '') === key) || null;
    };
    const editableEventIds = Array.isArray(options.editableEventIds) ? new Set(options.editableEventIds.map((id) => String(id || '')).filter(Boolean)) : null;
    const itemIsEditable = (item = {}) => {
      if (item.__draft === true || item.id === '__draft') return true;
      const allowedById = !editableEventIds || editableEventIds.has(String(item.id || item.event_id || ''));
      return allowedById && eventPassesEditPredicate(options, item);
    };
    const itemCanAdjustRange = (item = {}) => itemIsEditable(item) && !eventIsLocked(item);
    const itemResourceId = (item) => typeof options.resourceIdForItem === 'function' ? clean(options.resourceIdForItem(item)) : resourceIdForItem(item);
    const findResource = (id) => rows.find((row) => String(row.id || '') === String(id || '')) || rows[0];
    const compactResourceIds = new Set((options.compactResourceIds || []).map((id) => clean(id)).filter(Boolean));
    const resourceIsCompact = (resourceOrId) => compactResourceIds.has(clean(typeof resourceOrId === 'object' ? resourceOrId?.id : resourceOrId));
    const canPlaceItemInResource = (item, resource) => typeof options.canPlaceItemInResource !== 'function' || options.canPlaceItemInResource(item || {}, resource || rows[0]) !== false;
    const renderedResourceIdForItem = (item) => clean(findResource(itemResourceId(item))?.id);
    const resourcePayload = (resource, item = null) => typeof options.resourcePayload === 'function' ? (options.resourcePayload(resource, item) || {}) : laneAssignmentPatch(item || {}, resource);
    const viewEnd = addDays(start, dayCount);
    const viewLabel = mode === 'day'
      ? days[0].toLocaleDateString([], { weekday:'long', month:'long', day:'numeric' })
      : `${days[0].toLocaleDateString([], { month:'short', day:'numeric' })} - ${days[days.length - 1].toLocaleDateString([], { month:'short', day:'numeric' })}`;
    const rowForResource = (resourceId) => Math.max(0, rows.findIndex((row) => String(row.id || '') === String(resourceId || '')));
    const resourceMetrics = (resourceOrId) => resourceIsCompact(resourceOrId) ? { chipHeight:24, chipGap:4 } : { chipHeight:46, chipGap:6 };
    const laneEntries = normalized
      .filter(({ range }) => range.start < viewEnd && range.end > start)
      .map(({ item, range }) => ({ item, range:resourceDayLaneRange(range) }));
    const { laneByItem, laneCountByResource } = packResourceLanes(laneEntries, renderedResourceIdForItem);
    rows.forEach((row) => {
      const id = String(row.id || '');
      if (!laneCountByResource.has(id)) laneCountByResource.set(id, 1);
    });
    const rowHeightForResource = (resource) => {
      const laneCount = Math.max(1, laneCountByResource.get(String(resource.id || '')) || 1);
      const { chipHeight, chipGap } = resourceMetrics(resource);
      return `${10 + (laneCount * chipHeight) + (Math.max(0, laneCount - 1) * chipGap)}px`;
    };
    const gridRowForResource = (rowIndex) => mobileResourceRows ? rowIndex * 2 + 3 : rowIndex + 2;
    const gridColumnForDay = (dayIndex) => mobileResourceRows ? dayIndex + 1 : dayIndex + 2;
    const gridStartColumn = mobileResourceRows ? 1 : 2;
    const gridEndColumn = mobileResourceRows ? dayCount + 1 : dayCount + 2;
    const barTopForItem = (item) => {
      const { chipHeight, chipGap } = resourceMetrics(renderedResourceIdForItem(item));
      return `${5 + (Number(laneByItem.get(item) || 0) * (chipHeight + chipGap))}px`;
    };
    const chipForItem = (item, range, segmentStart, segmentEnd, rowIndex) => {
      const timed = rangeItemIsTimed(item);
      const beginsHere = range.start >= start && range.start <= segmentStart;
      const continuesBefore = range.start < segmentStart;
      const continuesAfter = range.end > segmentEnd;
      const startCol = Math.max(gridStartColumn, Math.min(gridEndColumn - 1, dayDiff(start, segmentStart) + gridStartColumn));
      const endCol = Math.max(startCol + 1, Math.min(gridEndColumn, dayDiff(start, segmentEnd) + gridStartColumn));
      return `<div class="prs-resource-bar ${continuesBefore ? 'continues-before' : ''} ${continuesAfter ? 'continues-after' : ''}" style="grid-row:${gridRowForResource(rowIndex)};grid-column:${startCol}/${endCol};--prs-bar-top:${barTopForItem(item)}" data-prs-date="${esc(dateKey(segmentStart))}" data-prs-lane="${Number(laneByItem.get(item) || 0)}">
        ${workChipHtml(item, { start: segmentStart, end: segmentEnd }, {
          draft: item.__draft === true || item.id === '__draft',
          suspended: item.__draft === true && item.__activeDraft !== true,
          confirmable: item.__activeDraft === true && typeof options.onDraftConfirm === 'function',
          mode: 'month',
          day: dateKey(segmentStart),
          chipClass: [timed ? 'timed-month' : '', resourceIsCompact(renderedResourceIdForItem(item)) ? 'compact-resource-item' : '', renderedResourceIdForItem(item) ? '' : 'unassigned-item'].filter(Boolean).join(' '),
          showDetails: true,
          continuation: !beginsHere,
          showTime: timed,
          showAssignee: false,
          showStartHandle: timed ? false : !continuesBefore,
          showEndHandle: timed ? false : !continuesAfter
        })}
      </div>`;
    };
    const bars = normalized
      .filter(({ range }) => range.start < viewEnd && range.end > start)
      .sort((a, b) => rowForResource(itemResourceId(a.item)) - rowForResource(itemResourceId(b.item)) || a.range.start - b.range.start)
      .map(({ item, range }) => {
        const segmentStart = range.start > start ? range.start : start;
        const segmentEnd = range.end < viewEnd ? range.end : viewEnd;
        return chipForItem(item, range, segmentStart, segmentEnd, rowForResource(itemResourceId(item)));
      }).join('');
    const toolbar = `
      <div class="prs-toolbar">
        <div class="prs-nav">
          <button type="button" class="prs-icon-btn" data-prs-nav="-1"><i class="fas fa-chevron-left"></i></button>
          <button type="button" class="prs-icon-btn" data-prs-today>${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_23929ba4ba84dd","Today") ?? "Today")}</button>
          <button type="button" class="prs-icon-btn" data-prs-nav="1"><i class="fas fa-chevron-right"></i></button>
          <div class="prs-range">${String(esc(viewLabel))}</div>
        </div>
        <span class="psv-pill"><i class="fas fa-helmet-safety"></i>${String(esc(options.modeLabel || 'Crew day view'))}</span>
    </div>
    `;
    container.innerHTML = resourceGridHtml({
      wrapClass: `prs-wrap ${options.readOnly ? 'readonly' : ''} ${options.allowCreate === false ? 'no-create' : ''} ${options.allowEdit === false ? 'events-click-only' : ''} ${showToolbar ? '' : 'no-toolbar'}`,
      showToolbar,
      toolbarHtml: toolbar,
      scrollClass: 'prs-resource-scroll',
      gridClass: `prs-resource-grid ${mobileResourceRows ? 'mobile-resource-rows' : ''}`,
      gridStyle: `--prs-days:${dayCount};--prs-resources:${rows.length};grid-template-columns:${mobileResourceRows ? `repeat(${dayCount},minmax(44px,1fr))` : ''};grid-template-rows:38px ${mobileResourceRows ? rows.flatMap((resource) => ['34px', rowHeightForResource(resource)]).join(' ') : rows.map(rowHeightForResource).join(' ')}`,
      cornerClass: 'prs-resource-corner',
      cornerLabel: options.resourceHeader || options.resourceLabel || 'Resource',
      omitCorner:mobileResourceRows,
      headersHtml: days.map((day, index) => `<div class="prs-resource-day-head ${[0,6].includes(day.getDay()) ? 'weekend' : ''} ${dayTemporalClass(day)}" style="grid-row:1;grid-column:${gridColumnForDay(index)}"><span>${esc(day.toLocaleDateString([], { weekday:'short' }))}</span><span>${esc(mobileCompactResourceHeaders ? String(day.getDate()) : day.toLocaleDateString([], { month:'short', day:'numeric' }))}</span></div>`).join(''),
      rowsHtml: rows.map((resource, rowIndex) => `
        ${resourceLabelHtml({ className: `prs-resource-label ${resource.unassigned ? 'unassigned' : ''}`, rowIndex:mobileResourceRows ? rowIndex * 2 : rowIndex, name: resource.name, sublabel: '', style:mobileResourceRows ? 'grid-column:1/-1' : '', actionAttr: (!resource.unassigned && resource.settings_disabled !== true && typeof options.onResourceSettings === 'function') ? `data-prs-resource-settings="${esc(resource.id || '')}"` : '', actionLabel: resourceActionPresentation(resource).label, actionIcon: resourceActionPresentation(resource).icon })}
        ${days.map((day, dayIndex) => `<div class="prs-resource-cell ${[0,6].includes(day.getDay()) ? 'weekend' : ''} ${dayTemporalClass(day)}" style="grid-row:${gridRowForResource(rowIndex)};grid-column:${gridColumnForDay(dayIndex)}" data-prs-date="${esc(dateKey(day))}" data-prs-resource="${esc(resource.id || '')}"></div>`).join('')}
      `).join(''),
      overlaysHtml: bars
    });
    const scroll = container.querySelector('.prs-resource-scroll');
    if (scroll) {
      const grid = container.querySelector('.prs-resource-grid');
      const firstCell = grid?.querySelector?.('.prs-resource-day-head');
      const cellWidth = firstCell?.getBoundingClientRect?.().width || 86;
      scroll.scrollLeft = Math.max(0, Math.round(cellWidth * pastDays));
    }
    container.querySelectorAll('[data-prs-nav]').forEach((btn) => btn.addEventListener('click', () => {
      const delta = Number(btn.dataset.prsNav || 0);
      options.onNavigate?.(addDays(anchor, delta * (mode === 'day' ? 1 : 28)), delta);
    }));
    container.querySelector('[data-prs-today]')?.addEventListener('click', () => options.onNavigate?.(new Date(), 0));
    container.querySelectorAll('[data-prs-resource-settings]').forEach((btn) => btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const resource = rows.find((item) => String(item.id || '') === String(btn.dataset.prsResourceSettings || ''));
      if (resource) options.onResourceSettings?.(resource, { element: btn });
    }));
    let horizonTimer = 0;
    if (options.autoNavigateOnScroll === true) {
      scroll?.addEventListener('scroll', () => {
        if (mode === 'day' || horizonTimer) return;
        const max = Math.max(0, Number(scroll.scrollWidth || 0) - Number(scroll.clientWidth || 0));
        if (max <= 0) return;
        if (scroll.scrollLeft > max - 260) {
          horizonTimer = window.setTimeout(() => { horizonTimer = 0; options.onNavigate?.(addDays(anchor, 28), 1); }, 180);
        } else if (scroll.scrollLeft < 260) {
          horizonTimer = window.setTimeout(() => { horizonTimer = 0; options.onNavigate?.(addDays(anchor, -28), -1); }, 180);
        }
      }, { passive:true });
    }
    if (scroll && options.smartScroll !== false && root.PlatformScheduleView?.installPointerSmartScroll) {
      container.__prsSmartCleanup = root.PlatformScheduleView.installPointerSmartScroll({
        scroller: scroll,
        content: container.querySelector('.prs-resource-grid'),
        itemSelector: '.prs-resource-day-head',
        axis: 'x',
        deadZoneItems: 1
      });
    }
    let drag = null;
    const clearLivePreview = () => container.querySelectorAll('.live-preview').forEach((node) => node.remove());
    const clearMarkers = () => {
      container.querySelectorAll('.in-range').forEach((node) => node.classList.remove('in-range'));
      clearLivePreview();
    };
    const pointRange = (event) => {
      const x = Number(event.clientX);
      const y = Number(event.clientY);
      // Cells scrolled out of view keep their geometry: only the visible grid counts.
      const scrollRect = scroll?.getBoundingClientRect?.();
      if (scrollRect && !(x >= scrollRect.left && x <= scrollRect.right && y >= scrollRect.top && y <= scrollRect.bottom)) return null;
      // …nor do cells hidden under the sticky day header / row labels.
      const headRect = container.querySelector('.prs-resource-day-head')?.getBoundingClientRect?.();
      const labelRect = mobileResourceRows ? null : container.querySelector('.prs-resource-label')?.getBoundingClientRect?.();
      if ((headRect && y <= headRect.bottom) || (labelRect?.width && x <= labelRect.right)) return null;
      const cell = Array.from(container.querySelectorAll('.prs-resource-cell[data-prs-date]')).find((node) => {
        const rect = node.getBoundingClientRect();
        return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      });
      if (!cell) return null;
      const day = dateAt(cell.dataset.prsDate, '00:00');
      const resource = findResource(cell.dataset.prsResource || '');
      return { start: day, end: addDays(day, 1), allDay: true, granularity: 'date', resource };
    };
    const appendPreview = (startDate, endDate, resource, previewItem = {}, primary = true) => {
      if (!startDate || !endDate || endDate <= startDate) return;
      const rowIndex = rowForResource(resource?.id || '');
      const segmentStart = startDate > start ? startDate : start;
      const segmentEnd = endDate < viewEnd ? endDate : viewEnd;
      if (segmentStart >= viewEnd || segmentEnd <= start) return;
      const startCol = Math.max(gridStartColumn, Math.min(gridEndColumn - 1, dayDiff(start, segmentStart) + gridStartColumn));
      const endCol = Math.max(startCol + 1, Math.min(gridEndColumn, dayDiff(start, segmentEnd) + gridStartColumn));
      const node = document.createElement('div');
      node.className = 'prs-resource-bar live-preview';
      // Below the sticky row labels and day header when scrolled.
      node.style.zIndex = primary ? '9' : '8';
      node.style.gridRow = String(gridRowForResource(rowIndex));
      node.style.gridColumn = `${startCol}/${endCol}`;
      // While dragging, the preview looks like the item; hover placement
      // previews keep the PREVIEW treatment.
      const dragging = !!drag;
      node.innerHTML = workChipHtml({
        ...previewItem,
        id: '__preview',
        title: previewItem?.title || activeDraft?.title || (globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_2ac9ecd66d638b","New Event") ?? "New Event"),
        all_day: true,
        schedule_granularity: 'date'
      }, { start: segmentStart, end: segmentEnd }, {
        preview: !dragging,
        dragPreview: dragging,
        mode: 'month',
        showTime: false,
        showAssignee: false,
        showStartHandle: false,
        showEndHandle: false
      });
      container.querySelector('.prs-resource-grid')?.appendChild(node);
    };
    const renderPreview = (startDate, endDate, resource, activeDrag = drag) => {
      clearLivePreview();
      appendPreview(startDate, endDate, resource, activeDrag?.item || activeDraft || {}, true);
    };
    const renderHoverPlacementPreview = (target) => {
      const base = localActiveDraft || activeDraft;
      if (!target || !base || base.start || !canPlaceItemInResource(base, target.resource)) {
        clearMarkers();
        return;
      }
      const durationDays = Math.max(1, base.start && base.end ? dayDiff(new Date(base.start), new Date(base.end)) : 1);
      const primary = {
        ...base,
        ...resourcePayload(target.resource, base),
        start:target.start,
        end:addDays(target.start, durationDays),
        all_day:true,
        schedule_granularity:'date'
      };
      const previews = typeof options.derivePlacementDrafts === 'function' ? options.derivePlacementDrafts(primary) : [primary];
      clearLivePreview();
      (Array.isArray(previews) && previews.length ? previews : [primary]).forEach((preview, index) => {
        const previewStart = new Date(preview.start || primary.start);
        const previewEnd = new Date(preview.end || addDays(previewStart, 1));
        const previewResource = findResource(itemResourceId(preview) || (index === 0 ? target.resource?.id : ''));
        appendPreview(previewStart, previewEnd, previewResource, preview, index === 0);
      });
    };
    let localActiveDraft = activeDraft;
    const reflowResourceLanes = () => {
      const grid = container.querySelector('.prs-resource-grid');
      if (!grid) return;
      const rendered = [];
      container.querySelectorAll('.prs-resource-bar:not(.live-preview)').forEach((wrapper) => {
        const chip = wrapper.querySelector('.prs-work-chip[data-prs-event-id]');
        const item = eventByRenderedId(chip?.dataset.prsEventId || '');
        if (!item) return;
        const range = normalizeRangeItem(item).range;
        if (range.start >= viewEnd || range.end <= start) return;
        rendered.push({ item, range:resourceDayLaneRange(range), wrapper });
      });
      const packed = packResourceLanes(rendered, renderedResourceIdForItem);
      rows.forEach((row) => {
        const id = String(row.id || '');
        if (!packed.laneCountByResource.has(id)) packed.laneCountByResource.set(id, 1);
      });
      grid.style.gridTemplateRows = `38px ${rows.map((row) => {
        const lanes = Math.max(1, packed.laneCountByResource.get(String(row.id || '')) || 1);
        const { chipHeight, chipGap } = resourceMetrics(row);
        return `${10 + (lanes * chipHeight) + (Math.max(0, lanes - 1) * chipGap)}px`;
      }).join(' ')}`;
      rendered.forEach(({ item, wrapper }) => {
        const lane = Number(packed.laneByItem.get(item) || 0);
        const { chipHeight, chipGap } = resourceMetrics(renderedResourceIdForItem(item));
        wrapper.dataset.prsLane = String(lane);
        wrapper.style.setProperty('--prs-bar-top', `${5 + (lane * (chipHeight + chipGap))}px`);
      });
    };
    const removeRenderedDraft = (draftId = '') => {
      const id = String(draftId || localActiveDraft?.id || activeDraftId || '');
      if (!id) return;
      container.querySelectorAll(`.prs-work-chip[data-prs-event-id="${cssEscape(id)}"]`).forEach((chip) => chip.closest('.prs-resource-bar')?.remove());
    };
    const upsertDraftBar = (draft) => {
      if (!draft?.start || !draft?.end) return;
      const id = String(draft.id || activeDraftId || '__draft');
      localActiveDraft = { ...draft, id, __draft: true, __activeDraft: true };
      removeRenderedDraft(id);
      const range = { start: new Date(draft.start), end: new Date(draft.end) };
      const resource = findResource(itemResourceId(draft));
      const segmentStart = range.start > start ? range.start : start;
      const segmentEnd = range.end < viewEnd ? range.end : viewEnd;
      if (segmentStart >= viewEnd || segmentEnd <= start) return;
      const item = {
        ...draft,
        id,
        __draft: true,
        __activeDraft: true,
        title: draft.title || localActiveDraft?.title || (globalThis.PlatformLanguage?.text("platform-schedule-view","m_2ac9ecd66d638b","New Event") ?? "New Event"),
        all_day: draft.all_day !== false,
        schedule_granularity: draft.schedule_granularity || (draft.all_day === false ? 'time' : 'date')
      };
      const wrapper = document.createElement('div');
      wrapper.innerHTML = chipForItem(item, range, segmentStart, segmentEnd, rowForResource(resource?.id || ''));
      const node = wrapper.firstElementChild;
      if (!node) return;
      node.dataset.prsLocalDraft = '1';
      container.querySelector('.prs-resource-grid')?.appendChild(node);
      node.querySelector('[data-prs-confirm]')?.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        options.onDraftConfirm?.(localActiveDraft || null);
      });
      bindResourceChip(node.querySelector('.prs-work-chip'));
      reflowResourceLanes();
    };
    const markRange = (startDate, endDate, resource) => {
      clearMarkers();
      renderPreview(startDate, endDate, resource);
      container.querySelectorAll(`.prs-resource-cell[data-prs-resource="${cssEscape(resource?.id || '')}"]`).forEach((cell) => {
        const cellStart = dateAt(cell.dataset.prsDate, '00:00');
        if (startDate < addDays(cellStart, 1) && endDate > cellStart) cell.classList.add('in-range');
      });
    };
    const pointerDistance = (event, activeDrag = drag) => activeDrag ? Math.hypot(Number(event.clientX || 0) - Number(activeDrag.startX || 0), Number(event.clientY || 0) - Number(activeDrag.startY || 0)) : 0;
    // Edge auto-scroll in both directions while dragging (the day header and
    // the resource label column are sticky, so the zones start past them).
    const dragAutoScroller = createDragAutoScroller(scroll, {
      topInset: () => Number(container.querySelector('.prs-resource-day-head')?.offsetHeight || 0),
      leftInset: () => (mobileResourceRows ? 0 : Number(container.querySelector('.prs-resource-label')?.offsetWidth || 150)),
      onScroll: (pointer) => updateResourceDrag(pointer),
    });
    /* Moves shift by the number of days the pointer travelled since it
     * grabbed the item (keeping the grab offset); edges shift the same way.
     * Only a move changes the row/resource. */
    const dragRange = (activeDrag, target) => {
      if (!activeDrag || !target) return null;
      const base = activeDrag.base;
      const timed = rangeItemIsTimed(activeDrag.item);
      const dayDelta = activeDrag.grab ? dayDiff(activeDrag.grab.start, target.start) : dayDiff(base.start, target.start);
      const ownResource = findResource(itemResourceId(activeDrag.item));
      let nextStart = base.start;
      let nextEnd = base.end;
      let resource = target.resource;
      if (activeDrag.kind === 'start') {
        nextStart = addDays(base.start, dayDelta);
        const latest = timed ? new Date(base.end.getTime() - 15 * 60000) : addDays(base.end, -1);
        if (nextStart > latest) nextStart = latest;
        resource = ownResource;
      } else if (activeDrag.kind === 'end') {
        nextEnd = addDays(base.end, dayDelta);
        const earliest = timed ? new Date(base.start.getTime() + 15 * 60000) : addDays(base.start, 1);
        if (nextEnd < earliest) nextEnd = earliest;
        resource = ownResource;
      } else {
        nextStart = addDays(base.start, dayDelta);
        nextEnd = addDays(base.end, dayDelta);
      }
      return { start: nextStart, end: nextEnd, resource, all_day: !timed, schedule_granularity: timed ? 'time' : 'date' };
    };
    const cancelDrag = () => {
      const activeDrag = drag;
      if (!activeDrag) return;
      drag = null;
      dragAutoScroller.stop();
      container.querySelectorAll('.prs-work-chip.dragging,.prs-work-chip.lock-refused').forEach((node) => node.classList.remove('dragging', 'lock-refused'));
      container.querySelector('.prs-wrap')?.classList.remove('prs-drag-refused');
      clearMarkers();
      if (activeDrag.node) {
        activeDrag.node.setAttribute('data-prs-suppress-click', '1');
        activeDrag.node.__prsSuppressPending = true;
      }
      releasePointer(activeDrag.captureNode, activeDrag.pointerId);
    };
    setContainerKeyHandler(container, (event) => {
      if (event.key !== 'Escape' || !drag) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelDrag();
    });
    const refuseDrag = (activeDrag) => refuseResourceDrag(container, options, activeDrag);
    function updateResourceDrag(event){
      if (!drag) return;
      if (drag.kind === 'refused') {
        if (!drag.moved && pointerDistance(event) > POINTER_DRAG_THRESHOLD) {
          drag.moved = true;
          refuseDrag(drag);
        }
        return;
      }
      if (!event.synthetic) dragAutoScroller.update(event);
      // Moving an item only starts past the click wobble (same as the
      // calendar): a press that moved less is a click and opens it.
      if (pointerDistance(event) > (drag.kind === 'create' ? POINTER_DRAG_THRESHOLD : CLICK_WOBBLE_PX)) {
        drag.moved = true;
        captureDeferredDrag(drag);
        if (drag.kind !== 'create') drag.node?.classList.add('dragging');
        event.preventDefault();
      }
      const target = pointRange(event);
      if (!target) {
        if (drag.kind !== 'create' && drag.moved) clearMarkers();
        return;
      }
      // A row this item can't go in: no preview there (the drop is refused).
      const placeable = canPlaceItemInResource(drag.item || localActiveDraft || activeDraft || {}, target.resource);
      container.querySelector('.prs-wrap')?.classList.toggle('prs-drag-refused', !placeable && drag.moved && drag.kind !== 'create');
      if (!placeable) {
        if (drag.kind !== 'create' && drag.moved) clearMarkers();
        return;
      }
      if (drag.kind === 'create') {
        drag.current = target;
        const startDate = drag.anchor.start < target.start ? drag.anchor.start : target.start;
        const endDate = drag.anchor.end > target.end ? drag.anchor.end : target.end;
        markRange(startDate, endDate, target.resource);
        return;
      }
      if (!drag.moved) return;
      const next = dragRange(drag, target);
      if (next) renderPreview(next.start, next.end, next.resource, drag);
    }
    const applyCommittedRange = (activeDrag, next) => {
      if (!activeDrag?.wrapper || !next?.start || !next?.end) return;
      if (activeDrag.item) {
        Object.assign(activeDrag.item, resourcePayload(next.resource, activeDrag.item));
        activeDrag.item.start_at = next.start.toISOString();
        activeDrag.item.start = next.start.toISOString();
        activeDrag.item.end_at = next.end.toISOString();
        activeDrag.item.end = next.end.toISOString();
        activeDrag.item.all_day = next.all_day !== false;
        activeDrag.item.schedule_granularity = next.schedule_granularity || (next.all_day === false ? 'time' : 'date');
      }
      const rowIndex = rowForResource(next.resource?.id || '');
      const segmentStart = next.start > start ? next.start : start;
      const segmentEnd = next.end < viewEnd ? next.end : viewEnd;
      if (segmentStart >= viewEnd || segmentEnd <= start) return;
      const startCol = Math.max(gridStartColumn, Math.min(gridEndColumn - 1, dayDiff(start, segmentStart) + gridStartColumn));
      const endCol = Math.max(startCol + 1, Math.min(gridEndColumn, dayDiff(start, segmentEnd) + gridStartColumn));
      activeDrag.wrapper.style.gridRow = String(gridRowForResource(rowIndex));
      activeDrag.wrapper.style.gridColumn = `${startCol}/${endCol}`;
    };
    if (options.allowCreate !== false) container.querySelectorAll('.prs-resource-cell').forEach((cell) => {
      cell.addEventListener('pointerdown', (event) => {
        if (event.target.closest('.prs-work-chip')) return;
        if (event.button > 0) return;
        const range = pointRange(event);
        if (!range) return;
        if (!canPlaceItemInResource(localActiveDraft || activeDraft || {}, range.resource)) return;
        event.preventDefault();
        drag = { kind:'create', anchor: range, current: range, startX:event.clientX, startY:event.clientY, moved:false, pointerId:event.pointerId, captureNode:cell };
        capturePointer(cell, event.pointerId);
        markRange(range.start, range.end, range.resource);
      });
    });
    container.addEventListener('pointermove', (event) => {
      if (!drag) {
        if (options.allowCreate !== false) renderHoverPlacementPreview(pointRange(event));
        return;
      }
      updateResourceDrag(event);
    }, { signal:listenerSignal });
    container.addEventListener('pointerleave', () => { if (!drag) clearMarkers(); }, { signal:listenerSignal });
    container.addEventListener('pointercancel', (event) => {
      if (drag && drag.pointerId === event.pointerId) cancelDrag();
    }, { signal:listenerSignal });
    container.addEventListener('pointerup', (event) => {
      container.querySelectorAll('.prs-work-chip').forEach((node) => {
        if (!node.__prsSuppressPending) return;
        node.__prsSuppressPending = false;
        setTimeout(() => node.removeAttribute('data-prs-suppress-click'), 120);
      });
      if (!drag) return;
      const activeDrag = drag;
      const pointerTarget = pointRange(event);
      drag = null;
      dragAutoScroller.stop();
      container.querySelectorAll('.prs-work-chip.dragging,.prs-work-chip.lock-refused').forEach((node) => node.classList.remove('dragging', 'lock-refused'));
      container.querySelector('.prs-wrap')?.classList.remove('prs-drag-refused');
      clearMarkers();
      const suppressFollowingClick = () => {
        activeDrag.node?.setAttribute('data-prs-suppress-click', '1');
        setTimeout(() => activeDrag.node?.removeAttribute('data-prs-suppress-click'), 120);
      };
      if (activeDrag.kind === 'refused') {
        if (activeDrag.moved) suppressFollowingClick();
        return;
      }
      // An item released outside the grid goes back where it was.
      if (activeDrag.kind !== 'create' && activeDrag.moved && !pointerTarget) {
        suppressFollowingClick();
        return;
      }
      const target = pointerTarget || activeDrag.current || activeDrag.anchor;
      if (!canPlaceItemInResource(activeDrag.item || localActiveDraft || activeDraft || {}, target.resource)) {
        // A refused drop leaves the item where it was, never opens it, and
        // says why.
        if (activeDrag.kind !== 'create' && (activeDrag.moved || pointerDistance(event, activeDrag) > CLICK_WOBBLE_PX)) {
          suppressFollowingClick();
          refuseResourceDrop(options, activeDrag, target.resource);
        }
        return;
      }
      if (activeDrag.kind === 'create') {
        const startDate = activeDrag.anchor.start < target.start ? activeDrag.anchor.start : target.start;
        const endDate = activeDrag.anchor.end > target.end ? activeDrag.anchor.end : target.end;
        const nextDraft = {
          ...(localActiveDraft || activeDraft || {}),
          ...resourcePayload(target.resource, localActiveDraft || activeDraft),
          id: localActiveDraft?.id || activeDraft?.id || '__draft',
          title: localActiveDraft?.title || activeDraft?.title || (globalThis.PlatformLanguage?.text("platform-schedule-view","m_2ac9ecd66d638b","New Event") ?? "New Event"),
          start: startDate,
          end: endDate,
          all_day: true,
          schedule_granularity: 'date'
        };
        upsertDraftBar(nextDraft);
        options.onDraftChange?.(nextDraft);
        return;
      }
      if (!activeDrag.moved && pointerDistance(event, activeDrag) <= CLICK_WOBBLE_PX) return;
      if (!itemCanAdjustRange(activeDrag.item)) return;
      const next = dragRange(activeDrag, target);
      if (!next) return;
      suppressFollowingClick();
      const unchanged = Math.abs(next.start - activeDrag.base.start) < 1000 && Math.abs(next.end - activeDrag.base.end) < 1000
        && String(next.resource?.id || '') === String(findResource(itemResourceId(activeDrag.item))?.id || '');
      if (unchanged) return;
      const payload = { ...resourcePayload(next.resource, activeDrag.item), start: next.start, end: next.end, all_day: next.all_day !== false, schedule_granularity: next.schedule_granularity || (next.all_day === false ? 'time' : 'date') };
      if (activeDrag.item.__draft === true || activeDrag.item.id === '__draft') {
        applyCommittedRange(activeDrag, next);
        localActiveDraft = { ...activeDrag.item, ...payload, __draft: true, __activeDraft: true };
        reflowResourceLanes();
        options.onDraftChange?.(localActiveDraft);
      } else {
        applyCommittedRange(activeDrag, next);
        reflowResourceLanes();
        options.onEventRangeChange?.(activeDrag.item, payload);
      }
    }, { signal:listenerSignal });
    function bindResourceChip(chip){
      if (!chip || chip.dataset.prsBound === '1') return;
      chip.dataset.prsBound = '1';
      bindEdgeResizeCursor(chip, () => options.allowEdit !== false);
      bindReadOnlyResourceChip(chip, options, () => drag, (next) => { drag = next; }, eventByRenderedId);
      bindEventLockControl(chip, options, () => eventByRenderedId(chip.dataset.prsEventId || ''));
      const boundItem = eventByRenderedId(chip.dataset.prsEventId || '');
      if (options.allowEdit !== false && boundItem && !itemCanAdjustRange(boundItem)) chip.dataset.prsDragRefused = '1';
      chip.addEventListener('keydown', (event) => {
        if (event.target !== chip || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        chip.click();
      });
      chip.addEventListener('click', (event) => {
        if (chip.dataset.prsSuppressClick === '1') return;
        if (event.target.closest('[data-prs-confirm],[data-prs-lock-toggle]')) return;
        const item = eventByRenderedId(chip.dataset.prsEventId || '');
        if (!item) return;
        if (event.target.closest('[data-prs-view]')) {
          event.preventDefault();
          event.stopPropagation();
          if (itemIsEditable(item)) options.onEventClick?.(item, { element: event.target.closest('[data-prs-view]'), action: 'view' });
          return;
        }
        const assignee = event.target.closest('[data-prs-assignee]');
        if (assignee) {
          event.preventDefault();
          event.stopPropagation();
          if (itemIsEditable(item)) options.onEventClick?.(item, { element: assignee, action: 'assignee' });
          return;
        }
        if (item.__draft === true || item.id === '__draft') options.onDraftSelect?.(item);
        else if (itemIsEditable(item)) options.onEventClick?.(item, { element: chip });
      });
      if (options.allowEdit !== false) chip.addEventListener('pointerdown', (event) => {
        if (chipPressIgnoredForDrag(chip, event)) return;
        if (event.button > 0 || drag) return;
        const item = eventByRenderedId(chip.dataset.prsEventId || '');
        if (!item) return;
        if (!itemCanAdjustRange(item)) {
          drag = { kind:'refused', item, node:chip, startX:event.clientX, startY:event.clientY, moved:false, reason:eventIsLocked(item) ? 'locked' : 'readonly', pointerId:event.pointerId };
          return;
        }
        const handle = resizeEdgeAtPointer(chip, event);
        // The day under the pointer when grabbed: moves keep this offset.
        drag = { kind: handle, item, node: chip, wrapper: chip.closest('.prs-resource-bar'), base: normalizeRangeItem(item).range, grab: pointRange(event), startX:event.clientX, startY:event.clientY, moved:false, pointerId:event.pointerId, captureNode:chip };
        captureChipPress(chip, event, drag);
      });
    }
    container.querySelectorAll('.prs-work-chip').forEach(bindResourceChip);
    container.querySelectorAll('[data-prs-confirm]').forEach((btn) => btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      options.onDraftConfirm?.(localActiveDraft || activeDraft || null);
    }));
  }

  function renderResourceTimeScheduler(container, options = {}){
    if (!container) return;
    const listenerSignal = resetContainerListeners(container);
    setContainerKeyHandler(container, null);
    injectCss();
    seedTravelCache(options.travelTimeCache);
    const Scheduling = options.Scheduling || root.PlatformScheduling;
    const showToolbar = options.showToolbar !== false;
    const anchor = new Date(options.date || Date.now());
    anchor.setHours(0,0,0,0);
    const dateValue = dateKey(anchor);
    const slotMinutes = Math.max(5, Number(options.slotMinutes || 30) || 30);
    const workStart = Number(options.workStartMinutes ?? 7 * 60);
    const workEnd = Number(options.workEndMinutes ?? 19 * 60);
    const slots = [];
    for (let minute = workStart; minute < workEnd; minute += slotMinutes) slots.push(minute);
    const resources = (options.resources || []).map(normalizeResource);
    const rows = [normalizeResource({ id:'', name:options.unassignedLabel || 'Unassigned', unassigned:true }), ...resources.filter((item) => !item.unassigned)];
    const rawDrafts = Array.isArray(options.drafts) ? options.drafts : (options.draft ? [options.draft] : []);
    const activeDraftId = String(Object.prototype.hasOwnProperty.call(options, 'activeDraftId') ? (options.activeDraftId || '') : (rawDrafts[rawDrafts.length - 1]?.id || ''));
    const activeDraft = rawDrafts.find((entry) => String(entry?.id || '') === activeDraftId) || null;
    const draftEvents = rawDrafts.filter((entry) => entry?.start).map((entry, index) => {
      const id = String(entry.id || `__draft_time_${index}`);
      return {
        ...entry,
        id,
        event_id: entry.event_id || '',
        __draft: true,
        __activeDraft: id === activeDraftId,
        title: entry.title || (globalThis.PlatformLanguage?.text("platform-schedule-view","m_2ac9ecd66d638b","New Event") ?? "New Event"),
        start_at: new Date(entry.start).toISOString(),
        end_at: new Date(entry.end || new Date(new Date(entry.start).getTime() + slotMinutes * 60000)).toISOString(),
        all_day: false,
        schedule_granularity: 'time'
      };
    });
    const draftIds = new Set(draftEvents.map((entry) => String(entry.id || '')));
    const events = (options.events || []).map((event) => inferLegacyTimeGranularity(Scheduling?.normalizeEvent ? Scheduling.normalizeEvent(event, options.config || null, options.project || null) : event));
    const visibleItems = [
      ...events.filter((event) => !draftIds.has(String(event.id || ''))),
      ...draftEvents
    ];
    const eventByRenderedId = (id) => {
      const key = String(id || '');
      if (!key) return null;
      if (localActiveDraft && String(localActiveDraft.id || '') === key) return localActiveDraft;
      return visibleItems.find((entry) => String(entry.id || '') === key) || null;
    };
    const editableEventIds = Array.isArray(options.editableEventIds) ? new Set(options.editableEventIds.map((id) => String(id || '')).filter(Boolean)) : null;
    const itemIsEditable = (item = {}) => {
      if (item.__draft === true || item.id === '__draft') return true;
      const allowedById = !editableEventIds || editableEventIds.has(String(item.id || item.event_id || ''));
      return allowedById && eventPassesEditPredicate(options, item);
    };
    const itemCanAdjustRange = (item = {}) => itemIsEditable(item) && !eventIsLocked(item);
    const itemResourceId = (item) => typeof options.resourceIdForItem === 'function' ? clean(options.resourceIdForItem(item)) : resourceIdForItem(item);
    const findResource = (id) => rows.find((row) => String(row.id || '') === String(id || '')) || rows[0];
    const compactResourceIds = new Set((options.compactResourceIds || []).map((id) => clean(id)).filter(Boolean));
    const resourceIsCompact = (resourceOrId) => compactResourceIds.has(clean(typeof resourceOrId === 'object' ? resourceOrId?.id : resourceOrId));
    const canPlaceItemInResource = (item, resource) => typeof options.canPlaceItemInResource !== 'function' || options.canPlaceItemInResource(item || {}, resource || rows[0]) !== false;
    const renderedResourceIdForItem = (item) => clean(findResource(itemResourceId(item))?.id);
    const rowForResource = (resourceId) => Math.max(0, rows.findIndex((row) => String(row.id || '') === String(resourceId || '')));
    const resourcePayload = (resource, item = null) => typeof options.resourcePayload === 'function' ? (options.resourcePayload(resource, item) || {}) : laneAssignmentPatch(item || {}, resource);
    const fixedDurationMinutes = Math.max(0, Number(options.fixedDurationMinutes || 0) || 0);
    const fixedEndFor = (startDate, fallbackEnd = null) => fixedDurationMinutes
      ? new Date(startDate.getTime() + fixedDurationMinutes * 60000)
      : (fallbackEnd || new Date(startDate.getTime() + slotMinutes * 60000));
    const slotStartDate = (minute) => dateAt(dateValue, timeString(minute));
    const slotRange = (minute) => {
      const start = slotStartDate(minute);
      return { start, end: new Date(start.getTime() + slotMinutes * 60000), allDay:false, granularity:'time' };
    };
    const timeLabel = (minute) => slotStartDate(minute).toLocaleTimeString([], { hour:'numeric', minute:'2-digit' });
    const minuteForDate = (date) => date.getHours() * 60 + date.getMinutes();
    const dayStart = dateAt(dateValue, '00:00');
    const dayEnd = addDays(dayStart, 1);
    const normalizedVisibleItems = visibleItems.map(normalizeRangeItem);
    // All-day items get their own strip at the top of their row (one lane
    // each), above the timed chips instead of underneath them.
    const allDayEntries = normalizedVisibleItems.filter(({ item, range }) => !rangeItemIsTimed(item) && range.start < dayEnd && range.end > dayStart);
    const allDayLaneByItem = new Map();
    const allDayCountByRow = new Map();
    allDayEntries.forEach(({ item }) => {
      const rowIndex = rowForResource(itemResourceId(item));
      const lane = allDayCountByRow.get(rowIndex) || 0;
      allDayLaneByItem.set(item, lane);
      allDayCountByRow.set(rowIndex, lane + 1);
    });
    const ALL_DAY_STRIP_STEP_PX = 27;
    const allDayStripHeight = (rowIndex) => {
      const count = allDayCountByRow.get(rowIndex) || 0;
      return count ? 4 + count * ALL_DAY_STRIP_STEP_PX : 0;
    };
    const allDayBars = allDayEntries
      .map(({ item }) => {
        const rowIndex = rowForResource(itemResourceId(item));
        const allDayTop = 4 + (allDayLaneByItem.get(item) || 0) * ALL_DAY_STRIP_STEP_PX;
        const materialDelivery = isMaterialDeliveryEvent(item);
        // The item's own title leads; its project/customer and address follow.
        const projectLabel = clean(item.project_title || item.project_name || item.customer_name);
        const title = materialDelivery ? materialDeliveryTitle(item) : (clean(item.title || item.event_title) || projectLabel || (globalThis.PlatformLanguage?.text("platform-schedule-view","m_2ac9ecd66d638b","New Event") ?? "New Event"));
        const address = clean(item.project_address || item.address || '');
        const label = [title, projectLabel && projectLabel.toLowerCase() !== clean(title).toLowerCase() ? projectLabel : '', address].filter(Boolean).join(' - ');
        const ordered = materialDelivery && materialDeliveryIsOrdered(item);
        const locked = eventIsLocked(item);
        const presentation = materialDeliveryPresentation(item);
        const stateClasses = [
          materialDelivery ? 'material-delivery' : '',
          materialDelivery ? (ordered ? 'material-ordered' : 'material-unordered') : '',
          locked ? 'schedule-locked' : '',
        ].filter(Boolean).join(' ');
        const presentationStyle = materialDelivery ? [
          presentation.mainColor ? `--prs-material-main:${presentation.mainColor}` : '',
        ].filter(Boolean).join(';') : '';
        const marker = materialDelivery
          ? `<span class="prs-all-day-material-marker" aria-label="${esc(presentation.label || 'Material delivery')}"><i class="fas ${esc(presentation.icon)}" aria-hidden="true"></i></span>`
          : '';
        const showLock = materialDelivery && item.lock_toggle_visible !== false;
        const lockControl = showLock
          ? `<button type="button" class="prs-event-lock" data-prs-lock-toggle aria-label="${esc(locked ? 'Unlock schedule item' : 'Lock schedule item')}" title="${esc(locked ? 'Unlock schedule item' : 'Lock schedule item')}"><i class="fas ${locked ? 'fa-lock' : 'fa-lock-open'}"></i></button>`
          : '';
        const itemId = String(esc(item.id || item.event_id || ''));
        return `<div class="prs-resource-all-day-bar ${String(stateClasses)}" style="grid-row:${String(rowIndex + 2)};grid-column:2/${String(slots.length + 2)};margin-top:${allDayTop}px;${String(esc(presentationStyle))}" data-prs-all-day-open="${itemId}" aria-hidden="true"></div>
          <div class="prs-resource-all-day-label" style="grid-row:${String(rowIndex + 2)};grid-column:2/${String(slots.length + 2)};margin-top:${allDayTop + 1}px">
            <div class="prs-all-day-chip ${String(stateClasses)} ${String(showLock ? 'has-lock-control' : '')}" data-prs-event-id="${itemId}" data-prs-all-day-open="${itemId}" role="button" tabindex="0" aria-label="${String(esc(`All day ${label}`))}" title="${String(esc(`All day: ${label}`))}" style="${String(esc(presentationStyle))}"><strong>${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_6566b47a5b176f","All Day") ?? "All Day")}</strong>${String(marker)}<span class="prs-all-day-title">${String(esc(label))}</span>${String(lockControl)}</div>
          </div>`;
      }).join('');
    const visibleForDay = normalizedVisibleItems.filter(({ item, range }) => rangeItemIsTimed(item) && dateKey(range.start) === dateValue);
    const laneUnitForResource = (resourceOrId) => resourceIsCompact(resourceOrId) ? 12 : 18;
    const { laneByItem, laneCountByResource } = packResourceLanes(visibleForDay, renderedResourceIdForItem);
    rows.forEach((row) => {
      const id = String(row.id || '');
      if (!laneCountByResource.has(id)) laneCountByResource.set(id, 1);
    });
    // Row = stacked chips (2 lane-units each) plus symmetric 6px top/bottom
    // padding — no phantom extra lane, so single-appointment rows stay short.
    const rowHeightForResource = (resource, rowIndex = rowForResource(resource.id)) => `${(laneCountByResource.get(String(resource.id || '')) || 1) * 2 * laneUnitForResource(resource) + 12 + allDayStripHeight(rowIndex)}px`;
    const barTopForItem = (item) => `${allDayStripHeight(rowForResource(itemResourceId(item))) + (resourceIsCompact(renderedResourceIdForItem(item)) ? 3 : 6) + (Number(laneByItem.get(item) || 0) * laneUnitForResource(renderedResourceIdForItem(item)) * 2)}px`;
    const travelConnections = options.liveTravel !== true ? [] : rows.flatMap((resource, rowIndex) => {
      if (!clean(resource.id)) return [];
      const rowEvents = visibleForDay
        // A moved stop is represented as a draft until the routing change is
        // confirmed. Keep it in the route so both adjacent travel segments are
        // rebuilt from its previewed time/resource instead of the old schedule.
        .filter(({ item }) => renderedResourceIdForItem(item) === String(resource.id || '') && routableAddress(item))
        .sort((a, b) => a.range.start - b.range.start);
      const connections = [];
      for (let index = 1; index < rowEvents.length; index += 1) {
        const prev = rowEvents[index - 1];
        const next = rowEvents[index];
        const origin = routableAddress(prev.item);
        const destination = routableAddress(next.item);
        if (!origin || !destination || addressKey(origin) === addressKey(destination)) continue;
        const startMinute = Math.max(workStart, minuteForDate(prev.range.end));
        const nextStartMinute = Math.min(workEnd, minuteForDate(next.range.start));
        if (nextStartMinute <= startMinute || startMinute >= workEnd) continue;
        const gapMinutes = nextStartMinute - startMinute;
        const key = travelKey(origin, destination);
        const cached = Number(travelCache.get(key)) || 0;
        const sourceStartMinute = Math.max(workStart, minuteForDate(prev.range.start));
        const sourceStartCol = Math.max(2, Math.min(slots.length + 1, Math.floor((sourceStartMinute - workStart) / slotMinutes) + 2));
        const sourceSpan = Math.max(1, Math.ceil((Math.max(sourceStartMinute + slotMinutes, startMinute) - sourceStartMinute) / slotMinutes));
        const startCol = Math.min(slots.length + 1, sourceStartCol + sourceSpan);
        const nextStartCol = Math.max(startCol + 1, Math.min(slots.length + 2, Math.floor((nextStartMinute - workStart) / slotMinutes) + 2));
        const spanSlots = Math.max(1, nextStartCol - startCol);
        const endCol = Math.min(slots.length + 2, startCol + spanSlots);
        if (endCol <= startCol) continue;
        const travelLayout = travelSegmentLayout(cached, gapMinutes, slotMinutes, endCol - startCol);
        connections.push({
          prev,
          next,
          rowIndex,
          origin,
          destination,
          key,
          cached,
          gapMinutes,
          bridge:travelLayout.bridge,
          insufficient:travelLayout.insufficient,
          startCol,
          endCol,
          widthPercent:travelLayout.widthPercent
        });
      }
      return connections;
    });
    const outgoingTravelByItem = new Map(travelConnections.filter((connection) => connection.cached > 0).map((connection) => [connection.prev.item, connection]));
    const incomingTravelByItem = new Map(travelConnections.filter((connection) => connection.cached > 0 && connection.bridge).map((connection) => [connection.next.item, connection]));
    const bars = visibleForDay.map(({ item, range }) => {
      const rowIndex = rowForResource(itemResourceId(item));
      const startMinute = Math.max(workStart, minuteForDate(range.start));
      const endMinute = Math.min(workEnd, minuteForDate(range.end));
      if (endMinute <= workStart || startMinute >= workEnd) return '';
      const startCol = Math.max(2, Math.min(slots.length + 1, Math.floor((startMinute - workStart) / slotMinutes) + 2));
      const span = Math.max(1, Math.ceil((Math.max(startMinute + slotMinutes, endMinute) - startMinute) / slotMinutes));
      const endCol = Math.min(slots.length + 2, startCol + span);
      const outgoingTravel = outgoingTravelByItem.get(item);
      const incomingTravel = incomingTravelByItem.get(item);
      // An appointment sitting on an unavailable member's row needs a human
      // to reschedule or reassign it — flag the chip itself.
      const rowResource = findResource(itemResourceId(item));
      const needsReschedule = !!rowResource && !rowResource.unassigned && rowResource.unavailable === true;
      return `<div class="prs-resource-time-bar ${outgoingTravel ? 'has-travel' : ''} ${incomingTravel ? 'travel-destination' : ''}" style="grid-row:${rowIndex + 2};grid-column:${startCol}/${endCol};--prs-bar-top:${barTopForItem(item)}" data-prs-date="${esc(dateValue)}">
        ${workChipHtml({ ...item, all_day:false, schedule_granularity:'time' }, range, {
          draft: item.__draft === true || item.id === '__draft',
          suspended: item.__draft === true && item.__activeDraft !== true,
          confirmable: item.__activeDraft === true && typeof options.onDraftConfirm === 'function',
          mode:'month',
          day: dateValue,
          chipClass:`timed-month${resourceIsCompact(renderedResourceIdForItem(item)) ? ' compact-resource-item' : ''}${renderedResourceIdForItem(item) ? '' : ' unassigned-item'}${outgoingTravel ? ' travel-origin' : ''}${incomingTravel ? ' travel-destination' : ''}${needsReschedule ? ' needs-reschedule' : ''}`,
          showTime:true,
          showAssignee:false,
          showStartHandle:true,
          showEndHandle:true
        })}
      </div>`;
    }).join('');
    // Assigned rows form an ordered route. Each resolved travel segment is
    // visually attached to the stop it departs from; pending nodes stay hidden
    // while still allowing the distance service to resolve and cache them.
    const travelBars = travelConnections.map((connection) => {
      const label = connection.cached > 0 ? `${connection.cached} minute travel time` : 'Calculating travel time';
      const stateClass = connection.cached > 0
        ? `${connection.bridge ? 'bridge' : ''} ${connection.insufficient ? 'insufficient' : ''}`
        : 'pending';
      return `<div class="psv-travel prs-resource-travel ${stateClass}" style="grid-row:${connection.rowIndex + 2};grid-column:${connection.startCol}/${connection.endCol};--prs-bar-top:${barTopForItem(connection.prev.item)};--prs-travel-width:${connection.widthPercent}%" data-slot-minutes="${esc(slotMinutes)}" data-travel-key="${esc(connection.key)}" data-origin="${esc(connection.origin)}" data-destination="${esc(connection.destination)}" title="${esc(connection.cached > 0 ? `${label}: ${connection.origin} to ${connection.destination}` : label)}" aria-label="${esc(label)}"><i class="far fa-clock"></i>${connection.cached > 0 ? `<span>${esc(connection.cached)}</span>` : ''}</div>`;
    }).join('');
    const toolbar = `
      <div class="prs-toolbar">
        <div class="prs-nav">
          <button type="button" class="prs-icon-btn" data-prs-nav="-1"><i class="fas fa-chevron-left"></i></button>
          <button type="button" class="prs-icon-btn" data-prs-today>${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_23929ba4ba84dd","Today") ?? "Today")}</button>
          <button type="button" class="prs-icon-btn" data-prs-nav="1"><i class="fas fa-chevron-right"></i></button>
          <div class="prs-range">${String(esc(anchor.toLocaleDateString([], { weekday:'long', month:'long', day:'numeric' })))}</div>
        </div>
        <div class="prs-nav">
          ${String(typeof options.onSmartScrollToggle === 'function' ? `<button type="button" class="psv-smart-toggle ${options.smartScroll ? 'active' : ''}" data-prs-smart><span class="dot"></span>${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_87d3f1a9ae9c3e"," Smart scroll") ?? " Smart scroll")}</button>` : '')}
          ${String(typeof options.onLiveTravelToggle === 'function' ? `<button type="button" class="psv-travel-toggle ${options.liveTravel ? 'active' : ''}" data-psv-live><span class="dot"></span>${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_821a653a1f79f2"," Live travel time") ?? " Live travel time")}</button>` : '')}
          <span class="psv-pill"><i class="fas fa-clock"></i>${String(esc(options.modeLabel || 'Crew daily view'))}</span>
        </div>
      </div>`;
    container.innerHTML = resourceGridHtml({
      wrapClass: `prs-wrap ${options.readOnly ? 'readonly' : ''} ${options.allowCreate === false ? 'no-create' : ''} ${options.allowEdit === false ? 'events-click-only' : ''} ${showToolbar ? '' : 'no-toolbar'}`,
      showToolbar,
      toolbarHtml: toolbar,
      scrollClass: 'prs-resource-scroll',
      gridClass: `prs-resource-time-grid ${dayTemporalClass(anchor)}`,
      gridStyle: `--prs-slots:${slots.length};--prs-resources:${rows.length};grid-template-rows:40px ${rows.map((resource, rowIndex) => rowHeightForResource(resource, rowIndex)).join(' ')}`,
      cornerClass: 'prs-resource-corner',
      cornerLabel: options.resourceHeader || options.resourceLabel || 'Resource',
      headersHtml: slots.map((minute, index) => `<div class="prs-resource-time-head" style="grid-row:1;grid-column:${index + 2}">${esc(timeLabel(minute))}</div>`).join(''),
      rowsHtml: rows.map((resource, rowIndex) => `
        ${resourceLabelHtml({
          className: `prs-resource-label ${resource.unassigned ? 'unassigned' : ''} ${resource.unavailable ? 'unavailable-day' : ''}`,
          rowIndex,
          name: resource.name,
          sublabel: resource.unavailable ? 'Team member unavailable' : '',
          actionAttr: (!resource.unassigned && resource.settings_disabled !== true && typeof options.onResourceSettings === 'function') ? `data-prs-resource-settings="${esc(resource.id || '')}"` : '',
          actionLabel: resourceActionPresentation(resource).label,
          actionIcon: resourceActionPresentation(resource).icon,
          // Availability belongs to people/crews, not the Materials lane,
          // vehicle lanes or other settings-less rows.
          actionsHtml: (!resource.unassigned && resource.settings_disabled !== true && resource.availability_disabled !== true
            && !['materials', 'vehicle_lane', 'vehicle', 'equipment'].includes(clean(resource.resource_kind || resource.kind).toLowerCase())
            && typeof options.onResourceAvailabilityToggle === 'function')
            ? `<button type="button" class="psv-resource-settings-btn psv-availability-toggle ${resource.unavailable ? 'active' : ''}" data-prs-availability="${esc(resource.id || '')}" aria-pressed="${resource.unavailable ? 'true' : 'false'}" aria-label="${resource.unavailable ? 'Mark available for this day' : 'Mark unavailable for this day'}" title="${resource.unavailable ? 'Mark available for this day' : 'Mark unavailable for this day'}"><i class="fas ${resource.unavailable ? 'fa-user-slash' : 'fa-user-check'}"></i></button>`
            : ''
        })}
        ${slots.map((minute, slotIndex) => `<div class="prs-resource-time-cell ${resource.unavailable ? 'unavailable-day' : ''}" style="grid-row:${rowIndex + 2};grid-column:${slotIndex + 2}" data-prs-minute="${minute}" data-prs-resource="${esc(resource.id || '')}"></div>`).join('')}
      `).join(''),
      overlaysHtml: `${allDayBars}${travelBars}${bars}`
    });
    container.__psvOptions = options;
    container.__psvRenderer = renderResourceTimeScheduler;
    hydrateTravelLabels(container, options.liveTravel === true);
    container.querySelectorAll('[data-prs-nav]').forEach((btn) => btn.addEventListener('click', () => {
      const delta = Number(btn.dataset.prsNav || 0);
      options.onNavigate?.(addDays(anchor, delta), delta);
    }));
    container.querySelector('[data-prs-today]')?.addEventListener('click', () => options.onNavigate?.(new Date(), 0));
    container.querySelector('[data-prs-smart]')?.addEventListener('click', () => options.onSmartScrollToggle?.(!options.smartScroll));
    container.querySelector('[data-psv-live]')?.addEventListener('click', () => options.onLiveTravelToggle?.(!options.liveTravel));
    container.querySelectorAll('[data-prs-resource-settings]').forEach((btn) => btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const resource = rows.find((item) => String(item.id || '') === String(btn.dataset.prsResourceSettings || ''));
      if (resource) options.onResourceSettings?.(resource, { element: btn });
    }));
    container.querySelectorAll('[data-prs-availability]').forEach((btn) => btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const resource = rows.find((item) => String(item.id || '') === String(btn.dataset.prsAvailability || ''));
      if (resource) options.onResourceAvailabilityToggle?.(resource, { date: dateValue, element: btn });
    }));
    const scroll = container.querySelector('.prs-resource-scroll');
    if (scroll && options.smartScroll && root.PlatformScheduleView?.installPointerSmartScroll) {
      container.__prsSmartCleanup?.();
      container.__prsSmartCleanup = root.PlatformScheduleView.installPointerSmartScroll({
        scroller: scroll,
        content: container.querySelector('.prs-resource-time-grid'),
        itemSelector: '.prs-resource-time-head',
        axis: 'x',
        deadZoneItems: 1
      });
    }
    let drag = null;
    const clearPreview = () => {
      container.querySelectorAll('.prs-resource-time-bar.live-preview').forEach((node) => node.remove());
      container.querySelectorAll('.in-range').forEach((node) => node.classList.remove('in-range'));
    };
    const rangeFromPointer = (event) => {
      const x = Number(event.clientX), y = Number(event.clientY);
      // Cells scrolled out of view keep their geometry: only the visible grid counts.
      const scrollRect = scroll?.getBoundingClientRect?.();
      if (scrollRect && !(x >= scrollRect.left && x <= scrollRect.right && y >= scrollRect.top && y <= scrollRect.bottom)) return null;
      // …nor do cells hidden under the sticky time header / row labels.
      const headRect = container.querySelector('.prs-resource-time-head')?.getBoundingClientRect?.();
      const labelRect = container.querySelector('.prs-resource-label')?.getBoundingClientRect?.();
      if ((headRect && y <= headRect.bottom) || (labelRect?.width && x <= labelRect.right)) return null;
      const cell = Array.from(container.querySelectorAll('.prs-resource-time-cell')).find((node) => {
        const rect = node.getBoundingClientRect();
        return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      });
      if (!cell) return null;
      const minute = Number(cell.dataset.prsMinute || workStart);
      const rect = cell.getBoundingClientRect();
      // Exact (unsnapped) minute under the pointer, for grab-offset moves.
      const exactMinute = minute + Math.max(0, Math.min(1, (x - rect.left) / Math.max(1, rect.width))) * slotMinutes;
      return { ...slotRange(minute), minute:exactMinute, resource: findResource(cell.dataset.prsResource || '') };
    };
    const pointerDistance = (event, activeDrag = drag) => activeDrag ? Math.hypot(Number(event.clientX || 0) - Number(activeDrag.startX || 0), Number(event.clientY || 0) - Number(activeDrag.startY || 0)) : 0;
    /* Moves shift by the pointer's travel since the grab (whole slots, three
     * quarters of a slot before it jumps); edges snap to the nearest slot
     * line. Only moves change the row. */
    const dragRange = (activeDrag, target) => {
      if (!activeDrag || !target) return null;
      const base = activeDrag.base;
      const ownResource = findResource(itemResourceId(activeDrag.item));
      let nextStart = base.start;
      let nextEnd = base.end;
      // A grabbed edge travels with the pointer and lands on the nearest slot line.
      const pointerTravel = Number(target.minute ?? minuteForDate(target.start)) - Number(activeDrag.grab?.minute ?? target.minute ?? minuteForDate(target.start));
      const edgeAt = () => {
        const moved = (activeDrag.kind === 'start' ? base.start : base.end).getTime() + pointerTravel * 60000;
        return new Date(dayStart.getTime() + Math.round((moved - dayStart.getTime()) / 60000 / slotMinutes) * slotMinutes * 60000);
      };
      if (activeDrag.kind === 'start') {
        const edge = edgeAt();
        nextStart = edge < new Date(base.end.getTime() - slotMinutes * 60000) ? edge : new Date(base.end.getTime() - slotMinutes * 60000);
        return { start: nextStart, end: nextEnd, resource: ownResource };
      }
      if (activeDrag.kind === 'end') {
        const edge = edgeAt();
        nextEnd = edge > new Date(base.start.getTime() + slotMinutes * 60000) ? edge : new Date(base.start.getTime() + slotMinutes * 60000);
        return { start: nextStart, end: nextEnd, resource: ownResource };
      }
      const duration = base.end.getTime() - base.start.getTime();
      const raw = Number(target.minute ?? minuteForDate(target.start)) - Number(activeDrag.grab?.minute ?? minuteForDate(base.start));
      const delta = (raw < 0 ? -1 : 1) * Math.floor((Math.abs(raw) + slotMinutes * 0.25) / slotMinutes) * slotMinutes;
      nextStart = new Date(base.start.getTime() + delta * 60000);
      nextEnd = new Date(nextStart.getTime() + duration);
      return { start: nextStart, end: nextEnd, resource: target.resource };
    };
    const dragAutoScroller = createDragAutoScroller(scroll, {
      topInset: () => Number(container.querySelector('.prs-resource-time-head')?.offsetHeight || 0),
      leftInset: () => Number(container.querySelector('.prs-resource-label')?.offsetWidth || 150),
      onScroll: (pointer) => updateTimeDrag(pointer),
    });
    const refuseDrag = (activeDrag) => refuseResourceDrag(container, options, activeDrag);
    const endTimeDragVisuals = () => {
      dragAutoScroller.stop();
      container.querySelectorAll('.prs-work-chip.dragging,.prs-work-chip.lock-refused').forEach((node) => node.classList.remove('dragging', 'lock-refused'));
      container.querySelector('.prs-wrap')?.classList.remove('prs-drag-refused');
    };
    const cancelDrag = () => {
      const activeDrag = drag;
      if (!activeDrag) return;
      drag = null;
      endTimeDragVisuals();
      clearPreview();
      if (activeDrag.node) {
        activeDrag.node.setAttribute('data-prs-suppress-click', '1');
        activeDrag.node.__prsSuppressPending = true;
      }
      releasePointer(activeDrag.captureNode, activeDrag.pointerId);
    };
    setContainerKeyHandler(container, (event) => {
      if (event.key !== 'Escape' || !drag) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelDrag();
    });
    const applyCommittedRange = (activeDrag, next) => {
      if (!activeDrag?.wrapper || !next?.start || !next?.end) return;
      const rowIndex = rowForResource(next.resource?.id || '');
      const startMinute = Math.max(workStart, minuteForDate(next.start));
      const endMinute = Math.min(workEnd, minuteForDate(next.end));
      const startCol = Math.max(2, Math.min(slots.length + 1, Math.floor((startMinute - workStart) / slotMinutes) + 2));
      const span = Math.max(1, Math.ceil((Math.max(startMinute + slotMinutes, endMinute) - startMinute) / slotMinutes));
      activeDrag.wrapper.style.gridRow = String(rowIndex + 2);
      activeDrag.wrapper.style.gridColumn = `${startCol}/${Math.min(slots.length + 2, startCol + span)}`;
      activeDrag.node?.classList.remove('dragging');
      const timeLabelNode = activeDrag.node?.querySelector?.('.prs-time');
      if (timeLabelNode) timeLabelNode.textContent = formatRange(next.start, next.end, false, { timeOnly: true });
      if (activeDrag.item) {
        activeDrag.item.start_at = next.start.toISOString();
        activeDrag.item.start = next.start.toISOString();
        activeDrag.item.end_at = next.end.toISOString();
        activeDrag.item.end = next.end.toISOString();
        activeDrag.item.duration_minutes = Math.max(1, Math.round((next.end.getTime() - next.start.getTime()) / 60000));
        activeDrag.item.all_day = false;
        activeDrag.item.schedule_granularity = 'time';
      }
    };
    const renderPreview = (startDate, endDate, resource, activeDrag = drag) => {
      clearPreview();
      if (!startDate || !endDate || endDate <= startDate) return;
      const rowIndex = rowForResource(resource?.id || '');
      const startMinute = Math.max(workStart, minuteForDate(startDate));
      const endMinute = Math.min(workEnd, minuteForDate(endDate));
      const startCol = Math.max(2, Math.min(slots.length + 1, Math.floor((startMinute - workStart) / slotMinutes) + 2));
      const span = Math.max(1, Math.ceil((Math.max(startMinute + slotMinutes, endMinute) - startMinute) / slotMinutes));
      const node = document.createElement('div');
      node.className = 'prs-resource-time-bar live-preview';
      node.style.gridRow = String(rowIndex + 2);
      node.style.gridColumn = `${startCol}/${Math.min(slots.length + 2, startCol + span)}`;
      // While dragging, the preview looks like the item being moved.
      const dragging = !!drag;
      node.innerHTML = workChipHtml({ ...(dragging ? objectValue(activeDrag?.item) : {}), id:'__preview', title: activeDrag?.item?.title || activeDraft?.title || (globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_2ac9ecd66d638b","New Event") ?? "New Event"), all_day:false, schedule_granularity:'time' }, { start:startDate, end:endDate }, {
        preview:!dragging,
        dragPreview:dragging,
        mode:'month',
        chipClass:'timed-month',
        showTime:true,
        showAssignee:false,
        showStartHandle:false,
        showEndHandle:false
      });
      container.querySelector('.prs-resource-time-grid')?.appendChild(node);
    };
    let localActiveDraft = activeDraft;
    const removeRenderedDraft = (draftId = '') => {
      const id = String(draftId || localActiveDraft?.id || activeDraftId || '');
      if (!id) return;
      container.querySelectorAll(`.prs-work-chip[data-prs-event-id="${cssEscape(id)}"]`).forEach((chip) => chip.closest('.prs-resource-time-bar')?.remove());
    };
    const upsertDraftBar = (draft) => {
      if (!draft?.start || !draft?.end) return;
      const id = String(draft.id || activeDraftId || '__draft');
      localActiveDraft = { ...draft, id, __draft: true, __activeDraft: true };
      removeRenderedDraft(id);
      const startDate = new Date(draft.start);
      const endDate = new Date(draft.end);
      if (dateKey(startDate) !== dateValue || endDate <= startDate) return;
      const resource = findResource(itemResourceId(draft));
      const rowIndex = rowForResource(resource?.id || '');
      const startMinute = Math.max(workStart, minuteForDate(startDate));
      const endMinute = Math.min(workEnd, minuteForDate(endDate));
      if (endMinute <= workStart || startMinute >= workEnd) return;
      const startCol = Math.max(2, Math.min(slots.length + 1, Math.floor((startMinute - workStart) / slotMinutes) + 2));
      const span = Math.max(1, Math.ceil((Math.max(startMinute + slotMinutes, endMinute) - startMinute) / slotMinutes));
      const node = document.createElement('div');
      node.className = 'prs-resource-time-bar';
      node.dataset.prsLocalDraft = '1';
      node.style.gridRow = String(rowIndex + 2);
      node.style.gridColumn = `${startCol}/${Math.min(slots.length + 2, startCol + span)}`;
      node.innerHTML = workChipHtml({ ...draft, id, __draft: true, __activeDraft: true, all_day:false, schedule_granularity:'time' }, { start:startDate, end:endDate }, {
        draft: true,
        confirmable: typeof options.onDraftConfirm === 'function',
        mode:'month',
        day: dateValue,
        chipClass:'timed-month',
        showTime:true,
        showAssignee:false,
        showStartHandle:true,
        showEndHandle:true
      });
      container.querySelector('.prs-resource-time-grid')?.appendChild(node);
      node.querySelector('[data-prs-confirm]')?.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        options.onDraftConfirm?.(localActiveDraft || null);
      });
      bindResourceTimeChip(node.querySelector('.prs-work-chip'));
    };
    if (options.allowCreate !== false) container.querySelectorAll('.prs-resource-time-cell').forEach((cell) => {
      cell.addEventListener('pointerdown', (event) => {
        if (event.target.closest('.prs-work-chip')) return;
        if (event.button > 0) return;
        const range = rangeFromPointer(event);
        if (!range) return;
        if (!canPlaceItemInResource(localActiveDraft || activeDraft || {}, range.resource)) return;
        event.preventDefault();
        drag = { kind:'create', anchor:range, current:range, startX:event.clientX, startY:event.clientY, moved:false, pointerId:event.pointerId, captureNode:cell };
        capturePointer(cell, event.pointerId);
        renderPreview(range.start, range.end, range.resource);
      });
    });
    function updateTimeDrag(event){
      if (!drag) return;
      if (drag.kind === 'refused') {
        if (!drag.moved && pointerDistance(event) > POINTER_DRAG_THRESHOLD) {
          drag.moved = true;
          refuseDrag(drag);
        }
        return;
      }
      if (!event.synthetic) dragAutoScroller.update(event);
      // Moving an item only starts past the click wobble (same as the
      // calendar): a press that moved less is a click and opens it.
      if (pointerDistance(event) > (drag.kind === 'create' ? POINTER_DRAG_THRESHOLD : CLICK_WOBBLE_PX)) {
        drag.moved = true;
        captureDeferredDrag(drag);
        if (drag.kind !== 'create') drag.node?.classList.add('dragging');
        event.preventDefault();
      }
      const target = rangeFromPointer(event);
      if (!target) {
        if (drag.kind !== 'create' && drag.moved) clearPreview();
        return;
      }
      // A row this item can't go in: no preview there (the drop is refused).
      const placeable = canPlaceItemInResource(drag.item || localActiveDraft || activeDraft || {}, target.resource);
      container.querySelector('.prs-wrap')?.classList.toggle('prs-drag-refused', !placeable && drag.moved && drag.kind !== 'create');
      if (!placeable) {
        if (drag.kind !== 'create' && drag.moved) clearPreview();
        return;
      }
      if (drag.kind === 'create') {
        drag.current = target;
        const startDate = drag.anchor.start < target.start ? drag.anchor.start : target.start;
        const draggedEnd = drag.anchor.end > target.end ? drag.anchor.end : target.end;
        const endDate = fixedEndFor(startDate, draggedEnd);
        renderPreview(startDate, endDate, target.resource);
        return;
      }
      if (!drag.moved) return;
      const next = dragRange(drag, target);
      if (next) renderPreview(next.start, next.end, next.resource, drag);
    }
    container.addEventListener('pointermove', (event) => {
      if (!drag) {
        const target = rangeFromPointer(event);
        const base = localActiveDraft || activeDraft;
        if (options.allowCreate !== false && target && base && !base.start && canPlaceItemInResource(base, target.resource)) {
          const endDate = fixedEndFor(target.start, target.end);
          renderPreview(target.start, endDate, target.resource, { item:base });
        } else {
          clearPreview();
        }
        return;
      }
      updateTimeDrag(event);
    }, { signal:listenerSignal });
    container.addEventListener('pointerleave', () => { if (!drag) clearPreview(); }, { signal:listenerSignal });
    container.addEventListener('pointercancel', (event) => {
      if (drag && drag.pointerId === event.pointerId) cancelDrag();
    }, { signal:listenerSignal });
    container.addEventListener('pointerup', (event) => {
      container.querySelectorAll('.prs-work-chip').forEach((node) => {
        if (!node.__prsSuppressPending) return;
        node.__prsSuppressPending = false;
        setTimeout(() => node.removeAttribute('data-prs-suppress-click'), 120);
      });
      if (!drag) return;
      const activeDrag = drag;
      const pointerTarget = rangeFromPointer(event);
      drag = null;
      clearPreview();
      endTimeDragVisuals();
      const suppressFollowingClick = () => {
        activeDrag.node?.setAttribute('data-prs-suppress-click', '1');
        setTimeout(() => activeDrag.node?.removeAttribute('data-prs-suppress-click'), 120);
      };
      if (activeDrag.kind === 'refused') {
        if (activeDrag.moved) suppressFollowingClick();
        return;
      }
      // An item released outside the grid goes back where it was.
      if (activeDrag.kind !== 'create' && activeDrag.moved && !pointerTarget) {
        suppressFollowingClick();
        return;
      }
      const target = pointerTarget || activeDrag.current || activeDrag.anchor;
      if (!canPlaceItemInResource(activeDrag.item || localActiveDraft || activeDraft || {}, target.resource)) {
        // A refused drop leaves the item where it was, never opens it, and
        // says why.
        if (activeDrag.kind !== 'create' && (activeDrag.moved || pointerDistance(event, activeDrag) > CLICK_WOBBLE_PX)) {
          suppressFollowingClick();
          refuseResourceDrop(options, activeDrag, target.resource);
        }
        return;
      }
      const payloadBase = { ...resourcePayload(target.resource, activeDrag.item || localActiveDraft || activeDraft), all_day:false, schedule_granularity:'time' };
      if (activeDrag.kind === 'create') {
        const startDate = activeDrag.anchor.start < target.start ? activeDrag.anchor.start : target.start;
        const draggedEnd = activeDrag.anchor.end > target.end ? activeDrag.anchor.end : target.end;
        const endDate = fixedEndFor(startDate, draggedEnd);
        const nextDraft = { ...(localActiveDraft || activeDraft || {}), ...payloadBase, id: localActiveDraft?.id || activeDraft?.id || '__draft', title: localActiveDraft?.title || activeDraft?.title || (globalThis.PlatformLanguage?.text("platform-schedule-view","m_2ac9ecd66d638b","New Event") ?? "New Event"), start:startDate, end:endDate };
        upsertDraftBar(nextDraft);
        options.onDraftChange?.(nextDraft);
        return;
      }
      if (!activeDrag.moved && pointerDistance(event, activeDrag) <= CLICK_WOBBLE_PX) return;
      if (!itemCanAdjustRange(activeDrag.item)) return;
      const next = dragRange(activeDrag, target);
      if (!next) return;
      suppressFollowingClick();
      const unchanged = Math.abs(next.start - activeDrag.base.start) < 1000 && Math.abs(next.end - activeDrag.base.end) < 1000
        && String(next.resource?.id || '') === String(findResource(itemResourceId(activeDrag.item))?.id || '');
      if (unchanged) return;
      const payload = { ...payloadBase, ...resourcePayload(next.resource, activeDrag.item), start: next.start, end: next.end };
      if (activeDrag.item.__draft === true || activeDrag.item.id === '__draft') {
        applyCommittedRange(activeDrag, next);
        localActiveDraft = { ...activeDrag.item, ...payload, __draft: true, __activeDraft: true };
        options.onDraftChange?.(localActiveDraft);
      } else {
        applyCommittedRange(activeDrag, next);
        options.onEventRangeChange?.(activeDrag.item, payload);
      }
    }, { signal:listenerSignal });
    function bindResourceTimeChip(chip){
      if (!chip || chip.dataset.prsBound === '1') return;
      chip.dataset.prsBound = '1';
      bindEdgeResizeCursor(chip, () => options.allowEdit !== false);
      bindReadOnlyResourceChip(chip, options, () => drag, (next) => { drag = next; }, eventByRenderedId);
      bindEventLockControl(chip, options, () => eventByRenderedId(chip.dataset.prsEventId || ''));
      const boundItem = eventByRenderedId(chip.dataset.prsEventId || '');
      if (options.allowEdit !== false && boundItem && !itemCanAdjustRange(boundItem)) chip.dataset.prsDragRefused = '1';
      chip.addEventListener('keydown', (event) => {
        if (event.target !== chip || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        chip.click();
      });
      chip.addEventListener('click', (event) => {
        if (chip.dataset.prsSuppressClick === '1') return;
        if (event.target.closest('[data-prs-confirm],[data-prs-lock-toggle]')) return;
        const item = eventByRenderedId(chip.dataset.prsEventId || '');
        if (!item) return;
        if (event.target.closest('[data-prs-view]')) {
          event.preventDefault();
          event.stopPropagation();
          if (itemIsEditable(item)) options.onEventClick?.(item, { element: event.target.closest('[data-prs-view]'), action: 'view' });
          return;
        }
        const assignee = event.target.closest('[data-prs-assignee]');
        if (assignee) {
          event.preventDefault();
          event.stopPropagation();
          if (itemIsEditable(item)) options.onEventClick?.(item, { element: assignee, action: 'assignee' });
          return;
        }
        if (item.__draft === true || item.id === '__draft') options.onDraftSelect?.(item);
        else if (itemIsEditable(item)) options.onEventClick?.(item, { element: chip });
      });
      if (options.allowEdit !== false) chip.addEventListener('pointerdown', (event) => {
        if (chipPressIgnoredForDrag(chip, event)) return;
        if (event.button > 0 || drag) return;
        const item = eventByRenderedId(chip.dataset.prsEventId || '');
        if (!item) return;
        if (!itemCanAdjustRange(item)) {
          drag = { kind:'refused', item, node:chip, startX:event.clientX, startY:event.clientY, moved:false, reason:eventIsLocked(item) ? 'locked' : 'readonly', pointerId:event.pointerId };
          return;
        }
        const handle = resizeEdgeAtPointer(chip, event);
        // Where in time the item was grabbed: moves keep this offset.
        drag = { kind: handle, item, node: chip, wrapper: chip.closest('.prs-resource-time-bar'), base: normalizeRangeItem(item).range, grab: rangeFromPointer(event), startX:event.clientX, startY:event.clientY, moved:false, pointerId:event.pointerId, captureNode:chip };
        captureChipPress(chip, event, drag);
      });
    }
    container.querySelectorAll('.prs-work-chip').forEach(bindResourceTimeChip);
    container.querySelectorAll('.prs-all-day-chip[data-prs-event-id]').forEach((chip) => {
      bindEventLockControl(chip, options, () => eventByRenderedId(chip.dataset.prsEventId || ''));
    });
    // All-day strips open their item like any chip (Routing lists them for
    // context; moving them happens in the editor or the Daily view).
    container.querySelectorAll('[data-prs-all-day-open]').forEach((node) => {
      const open = (event) => {
        if (event.target.closest?.('[data-prs-lock-toggle]')) return;
        const item = eventByRenderedId(node.dataset.prsAllDayOpen || '');
        if (!item) return;
        event.preventDefault();
        event.stopPropagation();
        options.onEventClick?.(item, { element: node.closest('.prs-all-day-chip') || node, readOnly: !itemIsEditable(item) });
      };
      node.addEventListener('pointerdown', (event) => event.stopPropagation());
      node.addEventListener('click', open);
      node.addEventListener('keydown', (event) => {
        if (event.target === node && (event.key === 'Enter' || event.key === ' ')) open(event);
      });
    });
    container.querySelectorAll('[data-prs-confirm]').forEach((btn) => btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      options.onDraftConfirm?.(localActiveDraft || activeDraft || null);
    }));
  }

  const GANTT_ZOOM_PRESETS = { hour:1440, day:240, week:60, month:16 };
  const GANTT_ZOOM_MIN = 4;
  const GANTT_ZOOM_MAX = 2400;
  const GANTT_ROW_H = 32;
  const GANTT_SECTION_H = 28;
  const GANTT_PROJECT_H = 36;
  const GANTT_ADD_H = 30;

  function ganttZoomFromSlider(value){
    const ratio = Math.max(0, Math.min(100, Number(value) || 0)) / 100;
    return GANTT_ZOOM_MIN * Math.pow(GANTT_ZOOM_MAX / GANTT_ZOOM_MIN, ratio);
  }

  function ganttSliderFromZoom(pxPerDay){
    const clamped = Math.max(GANTT_ZOOM_MIN, Math.min(GANTT_ZOOM_MAX, Number(pxPerDay) || GANTT_ZOOM_PRESETS.week));
    return Math.round(100 * Math.log(clamped / GANTT_ZOOM_MIN) / Math.log(GANTT_ZOOM_MAX / GANTT_ZOOM_MIN));
  }

  // Viewport memory keyed by the host's stateKey, so a host re-render (save,
  // filter, reload) that rebuilds the container keeps the user's place.
  const ganttViewports = new Map();
  const GANTT_DAY_MS = 86400000;

  // Local wall-clock milliseconds: bars and ticks share one day grid across
  // daylight-saving changes.
  function ganttWallTime(time){
    return time - new Date(time).getTimezoneOffset() * 60000;
  }

  function ganttLocalDay(time, mode = 'round'){
    const date = new Date(time);
    const midnight = new Date(date);
    midnight.setHours(0, 0, 0, 0);
    if (mode === 'round' && date.getTime() - midnight.getTime() >= GANTT_DAY_MS / 2) midnight.setDate(midnight.getDate() + 1);
    return midnight.getTime();
  }

  function ganttPresentation(Scheduling, event){
    if (Scheduling?.eventPresentation) return Scheduling.eventPresentation(event);
    return { kind:eventKind(event), color:clean(event.color), icon:clean(event.icon), locked:eventIsLocked(event) };
  }

  function ganttDefaultColor(kind){
    if (kind === 'material_delivery') return '#f97316';
    if (kind === 'equipment') return '#0f766e';
    if (kind === 'sales_appointment') return '#2563eb';
    if (kind === 'project_work') return '#16a34a';
    return '#64748b';
  }

  /* A section (group row) is always drawn in the section colour, whether it
   * holds items or not and whatever work type it was created with; only an
   * explicit colour on the section overrides it. */
  function ganttRowColor(row = {}, event = {}, presentation = {}, kind = ''){
    if (row.group && !row.projectRollup) return safeCssColor(event.color) || ganttDefaultColor('schedule_group');
    return safeCssColor(presentation.color) || ganttDefaultColor(kind);
  }

  function ganttDefaultIcon(kind){
    if (kind === 'material_delivery') return 'fa-truck-ramp-box';
    if (kind === 'equipment') return 'fa-truck-pickup';
    if (kind === 'sales_appointment') return 'fa-handshake';
    return '';
  }

  function ganttEventIsCancelled(event = {}){
    return ['cancelled', 'canceled'].includes(clean(event.status).toLowerCase());
  }

  function ganttSeriesId(event = {}){
    return clean(event.recurrence_series_id);
  }

  function ganttIsDowntime(event = {}){
    const kind = eventKind(event);
    return kind === 'equipment_downtime' || kind === 'equipment_maintenance' || eventTypeId(event) === 'equipment_maintenance';
  }

  function allDayItemIsGroup(event = {}){
    const Scheduling = root.PlatformScheduling;
    return typeof Scheduling?.eventIsSpan === 'function' ? Scheduling.eventIsSpan(event) === true : eventKind(event) === 'schedule_group';
  }

  function ganttLagLabel(minutes){
    const lag = Number(minutes) || 0;
    if (!lag) return '';
    if (lag % 1440 === 0) return ` (+${lag / 1440} day${Math.abs(lag) === 1440 ? '' : 's'} lag)`;
    return ` (+${Math.round(lag / 60)}h lag)`;
  }

  // Full-project Gantt: spans with their children, dependency links,
  // continuous hour→month zoom, drag move/resize, drag-to-link.  Separate
  // surface from the routing schedulers; same option/callback conventions.
  function renderGanttScheduler(container, options = {}){
    if (!container) return;
    injectCss();
    const Scheduling = options.Scheduling || root.PlatformScheduling;
    container.__psvGanttOptions = options;
    const stateKey = clean(options.stateKey);
    const previousScroll = container.querySelector(':scope > .psv-gantt-wrap > .psv-gantt-scroll');
    if (previousScroll && container.__psvGanttApi?.viewport && !container.__psvGanttFitting) {
      container.__psvGanttViewport = container.__psvGanttApi.viewport();
      if (stateKey) ganttViewports.set(stateKey, container.__psvGanttViewport);
    }
    const readOnly = options.readOnly === true || options.allowEdit === false;
    const collapsed = container.__psvGanttCollapsed instanceof Set
      ? container.__psvGanttCollapsed
      : new Set((options.collapsedGroupIds || []).map((id) => String(id || '')));
    container.__psvGanttCollapsed = collapsed;

    // Legacy items without an all_day flag get the calendar views' inference:
    // an off-midnight start lasting under a day is a timed appointment.
    const events = (options.events || [])
      .map((event) => inferLegacyTimeGranularity(Scheduling?.normalizeEvent ? Scheduling.normalizeEvent(event, options.config || null, options.project || null) : event));
    const eventById = new Map(events.map((event) => [String(event.id || ''), event]));
    const evStart = (event) => eventStart(Scheduling, event);
    const evEnd = (event) => eventEnd(Scheduling, event);
    const isScheduled = (event) => Scheduling?.eventIsScheduled ? Scheduling.eventIsScheduled(event) : !!evStart(event);
    const parentIdOf = (event) => Scheduling?.eventParentId ? Scheduling.eventParentId(event) : clean(event.parent_event_id);
    const isGroup = (event) => allDayItemIsGroup(event);
    const dependenciesOf = (event) => Scheduling?.eventDependencies ? Scheduling.eventDependencies(event) : [];
    const isTimed = (event) => rangeItemIsTimed(event || {});
    const isCancelled = (event) => ganttEventIsCancelled(event);
    // Cancelled items keep a muted bar where they were; they are never
    // offered for scheduling.
    const hasPlacement = (event) => isScheduled(event) || (isCancelled(event) && !!clean(event.start_at || event.start));
    const canEditItem = (event) => !readOnly && !isCancelled(event) && (typeof options.canEditEvent !== 'function' || options.canEditEvent(event) !== false);
    const canLinkItem = (event) => event.__project_rollup === true || (!!clean(event.project_id) && event.floating_event !== true);
    // Narrow hosts (phones) get a slimmer label column; an inline width would
    // otherwise override the stylesheet's mobile rule.
    const leftWidth = Math.max(120, Number(options.leftWidth) || ((container.clientWidth || 1024) < 640 ? 150 : 248));
    // "Fit" sizes the scale so every scheduled item fits the visible width.
    // A recurring series counts once (its first occurrence) so far-future
    // repeats do not squeeze everything else.
    const workSpan = () => {
      const scheduled = events.filter((event) => !isGroup(event) && isScheduled(event));
      const firstBySeries = new Map();
      scheduled.forEach((event) => {
        const seriesId = ganttSeriesId(event);
        if (!seriesId) return;
        const current = firstBySeries.get(seriesId);
        if (!current || evStart(event) < evStart(current)) firstBySeries.set(seriesId, event);
      });
      const spans = scheduled
        .filter((event) => !ganttSeriesId(event) || firstBySeries.get(ganttSeriesId(event)) === event)
        .map((event) => [evStart(event).getTime(), (evEnd(event) || evStart(event)).getTime()]);
      if (!spans.length) return null;
      return { start:Math.min(...spans.map((span) => span[0])), end:Math.max(...spans.map((span) => span[1])) };
    };
    const fitPxPerDay = () => {
      const span = workSpan();
      const width = (container.clientWidth || 0) - leftWidth - 16;
      if (!span || width <= 0) return 0;
      const days = Math.max(1, (span.end - span.start) / GANTT_DAY_MS) + 2;
      return Math.max(GANTT_ZOOM_MIN, Math.min(GANTT_ZOOM_PRESETS.day, width / days));
    };
    const initialFit = !container.__psvGanttPxPerDay && !Number(options.pxPerDay) && clean(options.zoom).toLowerCase() === 'fit' ? fitPxPerDay() : 0;
    if (initialFit && !container.__psvGanttViewport) {
      const span = workSpan();
      if (span) container.__psvGanttViewport = { centerTime:(span.start + span.end) / 2, top:0 };
    }
    if (initialFit) container.__psvGanttFitActive = true;
    const pxPerDay = Math.max(GANTT_ZOOM_MIN, Math.min(GANTT_ZOOM_MAX, Number(container.__psvGanttPxPerDay || options.pxPerDay || initialFit || GANTT_ZOOM_PRESETS[clean(options.zoom).toLowerCase()] || GANTT_ZOOM_PRESETS.week)));
    container.__psvGanttPxPerDay = pxPerDay;
    // Report the fitted scale so host re-renders keep it (and the viewport).
    if (initialFit) options.onZoomChange?.(pxPerDay);

    // Build display rows: optional per-project sections, then groups with
    // children, then ungrouped items. Occurrences of one recurring series
    // share a single row with one bar per occurrence.
    const now = Date.now();
    const foldSeries = (list) => {
      const entries = [];
      const bySeries = new Map();
      list.forEach((event) => {
        const seriesId = ganttSeriesId(event);
        if (!seriesId) { entries.push({ event }); return; }
        let entry = bySeries.get(seriesId);
        if (!entry) {
          entry = { event, series:[] };
          bySeries.set(seriesId, entry);
          entries.push(entry);
        }
        entry.series.push(event);
      });
      entries.forEach((entry) => {
        if (!entry.series) return;
        if (entry.series.length < 2) { delete entry.series; return; }
        entry.series.sort((a, b) => evStart(a).getTime() - evStart(b).getTime());
        // The row opens the next upcoming occurrence.
        entry.event = entry.series.find((event) => isScheduled(event) && evEnd(event).getTime() >= now) || entry.series[entry.series.length - 1];
      });
      return entries;
    };
    const projects = Array.isArray(options.projects) && options.projects.length ? options.projects : null;
    const otherEventsLabel = clean(options.otherEventsLabel);
    const rows = [];
    const pushEventRows = (list, projectChildren = false) => {
      const groups = list.filter((event) => isGroup(event));
      const childrenOf = (groupId) => list.filter((event) => parentIdOf(event) === String(groupId || '') && !isGroup(event));
      const grouped = new Set();
      groups.forEach((group) => {
        const children = childrenOf(group.id);
        children.forEach((child) => grouped.add(String(child.id || '')));
        const isCollapsed = collapsed.has(String(group.id || ''));
        rows.push({ type:'event', event:group, group:true, child:projectChildren, hasChildren:children.length > 0, collapsed:isCollapsed });
        if (!isCollapsed) foldSeries(children).forEach((entry) => rows.push({ type:'event', ...entry, child:true, grandchild:projectChildren }));
      });
      foldSeries(list.filter((event) => !isGroup(event) && !grouped.has(String(event.id || '')))).forEach((entry) => {
        rows.push({ type:'event', ...entry, child:projectChildren });
      });
    };
    const pushCollapsibleSection = (collapseId, label, list, arrange, extra = {}) => {
      const isCollapsed = collapsed.has(collapseId);
      rows.push({ type:'section', label, collapseId, collapsed:isCollapsed, count:list.length, ...extra });
      if (!isCollapsed) arrange(list);
    };
    // groupBy:'resource' — one section per resource (crew, person, or
    // equipment unit); child rows are that resource's events, an Unassigned
    // section closes the board, and bars that overlap on one lane are flagged.
    const groupByResource = clean(options.groupBy).toLowerCase() === 'resource';
    if (groupByResource) {
      const refKey = (kind, id) => `${clean(kind).toLowerCase()}:${clean(id).toLowerCase()}`;
      const eventResourceKeys = (event) => {
        const keys = [];
        (Array.isArray(event.assigned_user_ids) ? event.assigned_user_ids : []).forEach((id) => {
          if (clean(id)) keys.push(refKey('organization_user', id));
        });
        (Array.isArray(event.resource_refs) ? event.resource_refs : []).forEach((ref) => {
          if (ref && clean(ref.id)) keys.push(refKey(ref.kind || 'resource_group', ref.id));
        });
        return [...new Set(keys)];
      };
      const suppliedResources = (Array.isArray(options.resources) ? options.resources : [])
        .map((resource) => ({
          key: refKey(resource.kind || resource.subject_type || resource.resource_kind || 'resource_group', resource.id),
          kind: clean(resource.kind || resource.subject_type || resource.resource_kind) || 'resource_group',
          id: clean(resource.id),
          name: clean(resource.name) || clean(resource.id),
          icon: clean(resource.icon)
        }))
        .filter((resource) => resource.id);
      const derivedResources = [];
      if (!suppliedResources.length) {
        const seenKeys = new Set();
        events.filter((event) => !isGroup(event)).forEach((event) => {
          (Array.isArray(event.resource_refs) ? event.resource_refs : []).forEach((ref) => {
            if (!ref || !clean(ref.id)) return;
            const key = refKey(ref.kind || 'resource_group', ref.id);
            if (seenKeys.has(key)) return;
            seenKeys.add(key);
            derivedResources.push({ key, kind:clean(ref.kind) || 'resource_group', id:clean(ref.id), name:clean(ref.name) || clean(ref.id), icon:clean(ref.kind) === 'equipment_unit' ? 'fa-truck-pickup' : '' });
          });
        });
      }
      const laneResources = suppliedResources.length ? suppliedResources : derivedResources;
      const laneEvents = events.filter((event) => !isGroup(event));
      const flagOverlaps = (list) => {
        const scheduled = list.filter((event) => isScheduled(event) && evStart(event));
        const overlapping = new Set();
        for (let a = 0; a < scheduled.length; a += 1) {
          for (let b = a + 1; b < scheduled.length; b += 1) {
            const aStart = evStart(scheduled[a]); const aEnd = evEnd(scheduled[a]) || aStart;
            const bStart = evStart(scheduled[b]); const bEnd = evEnd(scheduled[b]) || bStart;
            if (aStart < bEnd && bStart < aEnd) {
              overlapping.add(String(scheduled[a].id || ''));
              overlapping.add(String(scheduled[b].id || ''));
            }
          }
        }
        return overlapping;
      };
      // Lanes read left to right: earliest work first, unscheduled last, with
      // title/id tie-breaks so re-renders never shuffle rows.
      const byStart = (a, b) => {
        const aTime = hasPlacement(a) ? evStart(a).getTime() : Number.MAX_SAFE_INTEGER;
        const bTime = hasPlacement(b) ? evStart(b).getTime() : Number.MAX_SAFE_INTEGER;
        return (aTime - bTime) || String(a.title || '').localeCompare(String(b.title || '')) || String(a.id || '').localeCompare(String(b.id || ''));
      };
      const arrangeLane = (list) => {
        const overlapping = flagOverlaps(list);
        foldSeries([...list].sort(byStart)).forEach((entry) => rows.push({ type:'event', ...entry, child:true, overlapIds:overlapping }));
      };
      const laneAssigned = new Set();
      laneResources.forEach((resource) => {
        const resourceEvents = laneEvents.filter((event) => eventResourceKeys(event).includes(resource.key));
        if (!resourceEvents.length && options.showEmptyResources !== true) return;
        resourceEvents.forEach((event) => laneAssigned.add(String(event.id || '')));
        pushCollapsibleSection(`__resource__${resource.key}`, resource.name, resourceEvents, arrangeLane, { resource });
      });
      const unassigned = laneEvents.filter((event) => !laneAssigned.has(String(event.id || '')));
      const otherUnassigned = otherEventsLabel ? unassigned.filter((event) => event.floating_event === true) : [];
      const unassignedWork = unassigned.filter((event) => !otherUnassigned.includes(event));
      if (unassignedWork.length) pushCollapsibleSection('__resource__unassigned', clean(options.unassignedLabel) || 'Unassigned', unassignedWork, arrangeLane);
      if (otherUnassigned.length) pushCollapsibleSection('__other__', otherEventsLabel, otherUnassigned, arrangeLane);
    } else if (projects) {
      const projectIds = new Set();
      projects.forEach((project) => {
        projectIds.add(String(project.id || ''));
        const projectEvents = events.filter((event) => String(event.project_id || '') === String(project.id || ''));
        if (!projectEvents.length) return;
        const scheduledChildren = projectEvents.filter((event) => !isGroup(event) && isScheduled(event) && evStart(event));
        const childStarts = scheduledChildren.map(evStart).filter(Boolean);
        const childEnds = scheduledChildren.map((event) => evEnd(event) || evStart(event)).filter(Boolean);
        const rollupId = `__project__${project.id}`;
        const projectCollapsed = collapsed.has(rollupId);
        const rollup = {
          id:rollupId,
          project_id:String(project.id || ''),
          title:clean(project.display_name || project.name || project.title || project.address || 'Project'),
          start_at:childStarts.length ? new Date(Math.min(...childStarts.map((date) => date.getTime()))).toISOString() : '',
          end_at:childEnds.length ? new Date(Math.max(...childEnds.map((date) => date.getTime()))).toISOString() : '',
          status:childStarts.length ? 'scheduled' : 'unscheduled',
          all_day:true,
          schedule_granularity:'date',
          kind:'schedule_group',
          __project_rollup:true,
          __project_child_ids:projectEvents.map((event) => String(event.id || '')).filter(Boolean),
        };
        eventById.set(rollupId, rollup);
        rows.push({ type:'event', event:rollup, group:true, projectRollup:true, hasChildren:projectEvents.length > 0, collapsed:projectCollapsed, project });
        if (!projectCollapsed) pushEventRows(projectEvents, true);
        if (!projectCollapsed && !readOnly && (typeof options.onProjectAddItem === 'function' || typeof options.onProjectAddGroup === 'function')) rows.push({ type:'add', project, rollup });
      });
      // Items outside every listed project (company events, equipment
      // downtime) close the board in their own section when the host names it.
      const others = otherEventsLabel ? events.filter((event) => !isGroup(event) && !projectIds.has(String(event.project_id || ''))) : [];
      if (others.length) pushCollapsibleSection('__other__', otherEventsLabel, others, (list) => {
        foldSeries(list).forEach((entry) => rows.push({ type:'event', ...entry, child:true }));
      });
    } else {
      pushEventRows(events);
    }

    const showTodayButton = options.showTodayButton !== false;
    const emptyLabel = options.emptyLabel || 'Nothing to schedule yet. Scheduled items from the scope will appear here.';

    // Time range: min start → max end across placed events, padded, and
    // always wide enough to page around today.
    const scheduledEvents = events.filter((event) => hasPlacement(event));
    const starts = scheduledEvents.map(evStart).filter(Boolean).map((d) => d.getTime());
    const ends = scheduledEvents.map(evEnd).filter(Boolean).map((d) => d.getTime());
    const anchor = new Date(options.date || Date.now());
    anchor.setHours(0, 0, 0, 0);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const padDays = pxPerDay >= 960 ? 1 : pxPerDay >= 90 ? 7 : 28;
    // A scale change (or re-render) keeps the dates being viewed within
    // reach, even out in another scale's padding.
    const viewedTimes = [container.__psvGanttZoomFocus?.time, container.__psvGanttViewport?.centerTime]
      .map(Number).filter((time) => Number.isFinite(time) && time > 0);
    const minTime = starts.reduce((min, time) => Math.min(min, time), Math.min(anchor.getTime(), today.getTime(), ...viewedTimes));
    const maxTime = ends.reduce((max, time) => Math.max(max, time), Math.max(anchor.getTime(), today.getTime(), ...viewedTimes));
    let rangeStart = new Date(minTime);
    rangeStart.setHours(0, 0, 0, 0);
    rangeStart = addDays(rangeStart, -padDays);
    let rangeEnd = new Date(maxTime);
    rangeEnd.setHours(0, 0, 0, 0);
    rangeEnd = addDays(rangeEnd, padDays + 1);
    const totalDays = Math.max(7, dayDiff(rangeStart, rangeEnd));
    rangeEnd = addDays(rangeStart, totalDays);
    const totalWidth = Math.round(totalDays * pxPerDay);
    const rangeWallStart = ganttWallTime(rangeStart.getTime());
    const xForTime = (time) => ((ganttWallTime(time) - rangeWallStart) / GANTT_DAY_MS) * pxPerDay;
    const timeForX = (x) => {
      const wall = rangeWallStart + (x / pxPerDay) * GANTT_DAY_MS;
      const guess = wall + new Date(wall).getTimezoneOffset() * 60000;
      return wall + new Date(guess).getTimezoneOffset() * 60000;
    };

    // Header ticks adapt to zoom.
    const minorTicks = [];
    const majorTicks = [];
    if (pxPerDay >= 480) {
      const hourStep = pxPerDay >= 1900 ? 1 : pxPerDay >= 960 ? 3 : 6;
      for (let day = 0; day < totalDays; day += 1) {
        const dayDate = addDays(rangeStart, day);
        majorTicks.push({ x:day * pxPerDay, width:pxPerDay, label:dayDate.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' }) });
        for (let hour = 0; hour < 24; hour += hourStep) {
          const tickDate = new Date(dayDate); tickDate.setHours(hour);
          minorTicks.push({ x:(day + hour / 24) * pxPerDay, width:(hourStep / 24) * pxPerDay, label:tickDate.toLocaleTimeString([], { hour:'numeric' }), weekend:[0,6].includes(dayDate.getDay()) });
        }
      }
    } else if (pxPerDay >= 24) {
      let monthStart = 0;
      for (let day = 0; day < totalDays; day += 1) {
        const dayDate = addDays(rangeStart, day);
        const dayLabel = pxPerDay >= 60
          ? `${dayDate.toLocaleDateString([], { weekday:'short' })} ${dayDate.getDate()}`
          : String(dayDate.getDate());
        minorTicks.push({ x:day * pxPerDay, width:pxPerDay, label:dayLabel, weekend:[0,6].includes(dayDate.getDay()), today:dayDate.getTime() === today.getTime() });
        const next = addDays(dayDate, 1);
        if (next.getMonth() !== dayDate.getMonth() || day === totalDays - 1) {
          majorTicks.push({ x:monthStart * pxPerDay, width:(day + 1 - monthStart) * pxPerDay, label:dayDate.toLocaleDateString([], { month:'long', year:'numeric' }) });
          monthStart = day + 1;
        }
      }
    } else {
      // Week ticks label the week's first day at its left edge.
      let monthStart = 0;
      const weekAnchor = startOfWeek(rangeStart);
      for (let time = weekAnchor.getTime(); time < rangeEnd.getTime(); time = addDays(new Date(time), 7).getTime()) {
        const weekDate = new Date(time);
        const x = xForTime(time);
        const clippedX = Math.max(0, x);
        minorTicks.push({ x:clippedX, width:7 * pxPerDay - (clippedX - x), label:x < 0 ? '' : weekDate.toLocaleDateString([], { month:'short', day:'numeric' }), weekend:false, week:true });
      }
      for (let day = 0; day < totalDays; day += 1) {
        const dayDate = addDays(rangeStart, day);
        const next = addDays(dayDate, 1);
        if (next.getMonth() !== dayDate.getMonth() || day === totalDays - 1) {
          majorTicks.push({ x:monthStart * pxPerDay, width:(day + 1 - monthStart) * pxPerDay, label:dayDate.toLocaleDateString([], { month:'short', year:'numeric' }) });
          monthStart = day + 1;
        }
      }
    }

    const rowOffsets = [];
    let bodyHeight = 0;
    rows.forEach((row) => {
      rowOffsets.push(bodyHeight);
      bodyHeight += row.type === 'section' ? GANTT_SECTION_H : row.type === 'add' ? GANTT_ADD_H : row.projectRollup ? GANTT_PROJECT_H : GANTT_ROW_H;
    });
    const rowIndexByEventId = new Map();
    rows.forEach((row, index) => {
      if (row.type === 'event') (row.series || [row.event]).forEach((event) => rowIndexByEventId.set(String(event.id || ''), index));
    });

    const laneBackground = (() => {
      if (pxPerDay >= 24) {
        // One tile per day for grid lines, one per week for the Saturday +
        // Sunday band, offset to the first Saturday on or after rangeStart.
        const saturdayOffset = ((6 - rangeStart.getDay() + 7) % 7) * pxPerDay;
        return `background-image:linear-gradient(90deg,rgba(15,23,42,.06) 0 1px,transparent 1px),linear-gradient(90deg,rgba(15,23,42,.035) 0 ${2 * pxPerDay}px,transparent ${2 * pxPerDay}px);background-size:${pxPerDay}px 100%,${7 * pxPerDay}px 100%;background-position:0 0,${saturdayOffset}px 0;`;
      }
      const weekOffset = -((rangeStart.getTime() - startOfWeek(rangeStart).getTime()) / 86400000) * pxPerDay;
      return `background-image:repeating-linear-gradient(90deg,rgba(15,23,42,.05) 0 1px,transparent 1px ${7 * pxPerDay}px);background-position:${weekOffset}px 0;`;
    })();

    const linkHandleHtml = "<span class=\"psv-gantt-link-handle\" data-psv-gantt-link title=\"" + (globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_02f3d713657baf","Drag to another item to make it follow this one") ?? "Drag to another item to make it follow this one") + "\"></span>";
    const barFor = (row, event, showOutsideLabel = true) => {
      if (!hasPlacement(event)) return '';
      const cancelled = isCancelled(event);
      const start = evStart(event);
      if (!start) return '';
      const end = evEnd(event) || new Date(start.getTime() + GANTT_DAY_MS);
      const timed = isTimed(event);
      const left = xForTime(start.getTime());
      const width = Math.max(row.group ? 6 : 10, xForTime(end.getTime()) - left);
      const presentation = ganttPresentation(Scheduling, event);
      const kind = presentation.kind || eventKind(event);
      const color = ganttRowColor(row, event, presentation, kind);
      const icon = safeIconClass(presentation.icon || ganttDefaultIcon(kind), '');
      const locked = presentation.locked === true;
      const editable = canEditItem(event) && !locked;
      // A project row spans its items and only moves. Bars too small for two
      // edge handles plus a grab area only move (zoom in to resize them).
      const resizable = editable && !row.projectRollup && width >= 24;
      const linkable = !readOnly && !cancelled && (!row.group || row.projectRollup) && !groupByResource && typeof options.onDependencyCreate === 'function' && canLinkItem(event);
      const title = clean(event.title) || (globalThis.PlatformLanguage?.text("platform-schedule-view","m_05017f54f07448","Untitled") ?? "Untitled");
      // A title that would be cut to a letter or two reads beside the bar.
      const showLabel = !row.group && width >= Math.max(56, Math.min(150, title.length * 5.8 + (icon ? 30 : 18)));
      const outsideLabel = !row.group && !showLabel && showOutsideLabel;
      const status = cancelled ? ' · Cancelled' : locked ? ' · Locked' : '';
      const tooltip = `${title} · ${formatRange(start, end, !timed)}${status}`;
      const classes = [
        'psv-gantt-bar',
        row.group ? 'group-bar' : '',
        row.group && width < 24 ? 'narrow' : '',
        locked ? 'locked' : '',
        cancelled ? 'cancelled' : '',
        row.overlapIds?.has(String(event.id || '')) ? 'overlap' : '',
        ganttIsDowntime(event) ? 'downtime' : '',
        // A host's staged, unsaved placement (options.placement) reads as a draft.
        event.__draft === true ? 'draft' : '',
        !row.group && width < 28 ? 'compact' : '',
        editable ? '' : 'read-only'
      ].filter(Boolean).join(' ');
      return `<div class="${classes}" style="left:${left}px;width:${width}px;--psv-gantt-color:${color}" data-psv-gantt-bar="${esc(event.id || '')}"${editable ? ' data-psv-gantt-editable="1"' : ''} tabindex="0" role="button" aria-label="${esc(tooltip)}" title="${esc(tooltip)}">
        ${resizable ? '<span class="psv-gantt-handle start" data-psv-gantt-handle="start"></span><span class="psv-gantt-handle end" data-psv-gantt-handle="end"></span>' : ''}
        ${row.group ? '' : `<span class="psv-gantt-bar-inner">${icon && (showLabel || width >= 22) ? `<i class="fas ${icon}"></i>` : ''}${showLabel ? `<span>${esc(title)}</span>` : ''}${showLabel && !cancelled ? rosterSlotHtml(event) : ''}</span>`}
        ${outsideLabel ? `<span class="psv-gantt-bar-outside"><span aria-hidden="true">${esc(title)}</span>${cancelled ? '' : rosterSlotHtml(event)}</span>` : ''}
        ${linkable ? linkHandleHtml : ''}
      </div>`;
    };
    const barHtml = (row) => (row.series || [row.event]).map((event, index) => barFor(row, event, index === 0)).join('');

    const labelHtml = (row) => {
      if (row.type === 'section') {
        const caret = row.collapseId
          ? `<button type="button" class="psv-gantt-caret" data-psv-gantt-toggle="${esc(row.collapseId)}" aria-expanded="${row.collapsed ? 'false' : 'true'}" aria-label="${esc(`${row.collapsed ? 'Expand' : 'Collapse'} ${row.label}`)}"><i class="fas fa-chevron-${row.collapsed ? 'right' : 'down'}"></i></button>`
          : '';
        return `<div class="psv-gantt-label">${caret}<span class="psv-gantt-section-title" title="${esc(row.label)}">${esc(row.label)}</span>${row.collapseId ? `<span class="psv-gantt-label-count">${esc(row.count)}</span>` : ''}</div>`;
      }
      if (row.type === 'add') return `<div class="psv-gantt-label">${typeof options.onProjectAddItem === 'function' ? `<button type="button" class="psv-gantt-add" data-psv-gantt-add="${String(esc(row.project?.id || ''))}" aria-label="${((v1) => globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_1371f530e8450b",`Add work item to ${v1}`,{v1}) ?? `Add work item to ${v1}`)(esc(row.rollup?.title || 'project'))}"><i class="fas fa-plus"></i><span>${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_5615a483a3982f","Add work item") ?? "Add work item")}</span></button>` : ''}${typeof options.onProjectAddGroup === 'function' ? `<button type="button" class="psv-gantt-add" data-psv-gantt-add-group="${String(esc(row.project?.id || ''))}" aria-label="${((v1) => globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_cb322b4f3abe82",`Add section to ${v1}`,{v1}) ?? `Add section to ${v1}`)(esc(row.rollup?.title || 'project'))}"><i class="fas fa-layer-group"></i><span>${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_29c41c89d5fb81","Add section") ?? "Add section")}</span></button>` : ''}</div>`;
      const event = row.event;
      const presentation = ganttPresentation(Scheduling, event);
      const kind = presentation.kind || eventKind(event);
      const color = ganttRowColor(row, event, presentation, kind);
      const icon = safeIconClass(presentation.icon || ganttDefaultIcon(kind), '');
      const assignee = clean(primaryAssignee(event)?.name || event.assigned_user_name || (event.assigned_users || [])[0]?.name);
      const caret = row.group && row.hasChildren
        ? ("<button type=\"button\" class=\"psv-gantt-caret\" data-psv-gantt-toggle=\"" + String(esc(event.id || '')) + "\" aria-expanded=\"" + (row.collapsed ? 'false' : 'true') + "\" aria-label=\"" + ((v1) => globalThis.PlatformLanguage?.text("platform-schedule-view","m_bc0ff2f99b0574",`${v1} group`,{v1}) ?? `${v1} group`)(row.collapsed ? 'Expand' : 'Collapse') + "\"><i class=\"fas fa-chevron-" + String(row.collapsed ? 'right' : 'down') + "\"></i></button>")
        // An empty section keeps the caret's place so it lines up (and reads)
        // as a section, not as a work item.
        : (row.group && !row.projectRollup ? '<span class="psv-gantt-caret-spacer" aria-hidden="true"></span>' : (row.child ? '' : '<span style="width:0"></span>'));
      let metaClass = '';
      let metaHtml = '';
      let metaTitle = '';
      if (isCancelled(event)) {
        metaClass = 'cancelled';
        metaHtml = esc('Cancelled');
      } else if (row.group && !row.projectRollup && !row.hasChildren) {
        metaClass = 'empty-section';
        metaHtml = esc(globalThis.PlatformLanguage?.text("platform-schedule-view","m_empty_section","No items") ?? "No items");
        metaTitle = globalThis.PlatformLanguage?.text("platform-schedule-view","m_empty_section_hint","This section has no work items yet.") ?? "This section has no work items yet.";
      } else if (!isScheduled(event)) {
        if (!row.projectRollup) {
          metaClass = 'unscheduled';
          metaHtml = esc('Unscheduled');
        }
      } else if (row.series) {
        metaHtml = `<i class="fas fa-repeat" aria-hidden="true"></i>${esc(row.series.length)}${assignee ? ` · ${esc(assignee)}` : ''}`;
        metaTitle = `Repeats · ${row.series.length} occurrences${assignee ? ` · ${assignee}` : ''}`;
      } else {
        metaHtml = esc(assignee);
        metaTitle = assignee;
      }
      const titleText = event.title || (globalThis.PlatformLanguage?.text("platform-schedule-view","m_05017f54f07448","Untitled") ?? "Untitled");
      return `<div class="psv-gantt-label ${row.child ? 'child' : ''} ${row.grandchild ? 'grandchild' : ''}">
        ${caret}
        <span class="psv-gantt-dot" style="--psv-gantt-color:${color}">${icon && !row.group ? `<i class="fas ${icon}"></i>` : ''}</span>
        <span class="psv-gantt-label-title" data-psv-gantt-open="${esc(event.id || '')}" tabindex="0" role="button" title="${esc(event.title || '')}">${esc(titleText)}</span>
        <span class="psv-gantt-label-meta ${metaClass}" title="${esc(metaTitle)}">${metaHtml}</span>
      </div>`;
    };

    // groupBy:'resource': every row under a resource's section belongs to that resource, so a placement click on it
    // can hand the host the row's assignee (options.placement.onPlace(day, { resource })).
    const rowResources = [];
    const resourceByKey = new Map();
    if (groupByResource) {
      let current = null;
      rows.forEach((row, index) => {
        if (row.type === 'section') current = row.resource || null;
        if (current) resourceByKey.set(current.key, current);
        rowResources[index] = current;
      });
    }
    const rowResourceAttr = (index) => (rowResources[index] ? ` data-psv-gantt-resource="${esc(rowResources[index].key)}"` : '');
    const rowsHtml = rows.length ? rows.map((row, rowIndex) => {
      if (row.type === 'section') return `<div class="psv-gantt-row section"${rowResourceAttr(rowIndex)}>${labelHtml(row)}<div class="psv-gantt-lane" style="width:${totalWidth}px;${laneBackground}"></div></div>`;
      if (row.type === 'add') return `<div class="psv-gantt-row add-row"${rowResourceAttr(rowIndex)}>${labelHtml(row)}<div class="psv-gantt-lane" style="width:${totalWidth}px"></div></div>`;
      const event = row.event;
      // Only real, unplaced, editable items offer click/drag-to-schedule.
      const schedulable = !row.group && !row.projectRollup && !row.series && !isScheduled(event) && canEditItem(event);
      const laneClasses = ['psv-gantt-lane', schedulable ? 'unscheduled-lane' : ''].filter(Boolean).join(' ');
      return `<div class="psv-gantt-row ${row.group ? 'group-row' : ''} ${row.projectRollup ? 'project-row' : ''}"${rowResourceAttr(rowIndex)}>${labelHtml(row)}<div class="${laneClasses}" style="width:${totalWidth}px;${laneBackground}" data-psv-gantt-lane="${esc(event.id || '')}">${barHtml(row)}</div></div>`;
    }).join('') : `<div class="psv-gantt-empty-row" style="width:${Math.max(280, (container.clientWidth || 640) - 2)}px">${esc(emptyLabel)}</div>`;

    // Dependency connectors (drawn only between visible scheduled rows). A
    // link whose successor starts before the predecessor allows is flagged.
    const linksRemovable = !readOnly && typeof options.onDependencyRemove === 'function';
    const linkPaths = [];
    rows.forEach((row) => {
      // Resource lanes may repeat one event on several rows; connectors would mislead.
      if (groupByResource) return;
      if (row.type !== 'event') return;
      (row.series || [row.event]).forEach((target) => {
        dependenciesOf(target).forEach((dep) => {
          const from = eventById.get(dep.event_id);
          const toIndex = rowIndexByEventId.get(String(target.id || ''));
          const fromIndex = rowIndexByEventId.get(dep.event_id);
          if (!from || fromIndex === undefined || toIndex === undefined) return;
          if (!isScheduled(from) || !isScheduled(target)) return;
          const fromAnchor = dep.type === 'start_to_start' ? evStart(from) : evEnd(from);
          const toStart = evStart(target);
          const toAnchor = dep.type === 'finish_to_finish' ? evEnd(target) : toStart;
          if (!fromAnchor || !toStart || !toAnchor) return;
          let required = fromAnchor.getTime() + (Number(dep.lag_minutes) || 0) * 60000;
          if (!isTimed(target)) required = ganttLocalDay(required, 'floor');
          const violated = toAnchor.getTime() < required - 60000;
          const x1 = xForTime(fromAnchor.getTime());
          const x2 = xForTime(toStart.getTime());
          const y1 = rowOffsets[fromIndex] + (rows[fromIndex].projectRollup ? GANTT_PROJECT_H / 2 : GANTT_ROW_H / 2);
          const y2 = rowOffsets[toIndex] + (rows[toIndex].projectRollup ? GANTT_PROJECT_H / 2 : GANTT_ROW_H / 2);
          const d = x2 >= x1 + 18
            ? `M${x1},${y1} L${x1 + 8},${y1} L${x1 + 8},${y2} L${x2 - 4},${y2}`
            : `M${x1},${y1} L${x1 + 8},${y1} L${x1 + 8},${y1 + (y2 > y1 ? GANTT_ROW_H / 2 : -GANTT_ROW_H / 2)} L${x2 - 12},${y1 + (y2 > y1 ? GANTT_ROW_H / 2 : -GANTT_ROW_H / 2)} L${x2 - 12},${y2} L${x2 - 4},${y2}`;
          const linkTitle = `${from.title || (globalThis.PlatformLanguage?.text("platform-schedule-view","m_5be12a31e41de3","Item") ?? "Item")} drives ${target.title || (globalThis.PlatformLanguage?.text("platform-schedule-view","m_2960d6240e6f28","item") ?? "item")}${ganttLagLabel(dep.lag_minutes)}${violated ? ' — conflict: starts before its predecessor allows' : ''}${linksRemovable ? ' — click to unlink' : ''}`;
          linkPaths.push(`<path class="psv-gantt-link${violated ? ' violated' : ''}" d="${d}" marker-end="url(#psvGanttArrow)" data-psv-gantt-dep="${esc(`${target.id}::${dep.id}`)}"><title>${esc(linkTitle)}</title></path>`);
        });
      });
    });

    const todayX = xForTime(Date.now());
    const todayHtml = (globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_23929ba4ba84dd","Today") ?? "Today");
    const zoomButtons = Object.entries(GANTT_ZOOM_PRESETS).map(([key, value]) => (
      `<button type="button" class="psv-gantt-zoom-btn" data-psv-gantt-zoom="${value}">${key[0].toUpperCase()}${key.slice(1)}</button>`
    )).join('') + `<button type="button" class="psv-gantt-zoom-btn" data-psv-gantt-fit title="Fit all scheduled work">Fit</button>`;
    // The toolbar is kept across internal re-renders (zoom, collapse) so the
    // zoom slider can be dragged continuously; only the scroll surface swaps.
    const toolbarHtml = options.showToolbar === false ? '' : `<div class="psv-gantt-toolbar">
        ${String(options.toolbarLeadingHtml || '')}
        ${showTodayButton ? `<button type="button" class="psv-gantt-today-btn" data-psv-gantt-today>${todayHtml}</button>` : ''}
        <div class="psv-gantt-zoom">${String(zoomButtons)}<input type="range" class="psv-gantt-slider" min="0" max="100" step="1" value="${String(ganttSliderFromZoom(pxPerDay))}" data-psv-gantt-slider aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_2e8f0246df6a69","Timeline zoom") ?? "Timeline zoom")}"></div>
      </div>`;
    const scrollInnerHtml = `
        <div class="psv-gantt-inner" style="--psv-gantt-left:${leftWidth}px">
          <div class="psv-gantt-head">
            <div class="psv-gantt-corner">${esc(options.resourceHeader || 'Work Item')}</div>
            <div class="psv-gantt-ticks" style="width:${totalWidth}px">
              ${majorTicks.map((tick) => `<div class="psv-gantt-tick-major" style="left:${tick.x}px;width:${tick.width}px"><span>${esc(tick.label)}</span></div>`).join('')}
              ${minorTicks.map((tick) => `<div class="psv-gantt-tick-minor ${tick.weekend ? 'weekend' : ''} ${tick.today ? 'today' : ''} ${tick.week ? 'week' : ''}" style="left:${tick.x}px;width:${tick.width}px">${esc(tick.label)}</div>`).join('')}
              ${todayX >= 0 && todayX <= totalWidth ? `<div class="psv-gantt-today-flag" style="left:${todayX}px"></div>` : ''}
            </div>
          </div>
          <div class="psv-gantt-body">
            ${rowsHtml}
            <svg class="psv-gantt-links${linksRemovable ? '' : ' read-only'}" style="left:var(--psv-gantt-left);top:0;width:${totalWidth}px;height:${bodyHeight}px" viewBox="0 0 ${totalWidth} ${Math.max(1, bodyHeight)}" preserveAspectRatio="none">
              <defs><marker id="psvGanttArrow" markerWidth="7" markerHeight="7" refX="5" refY="3.5" orient="auto"><path d="M0,0 L7,3.5 L0,7 Z" fill="#94a3b8"></path></marker></defs>
              ${linkPaths.join('')}
            </svg>
            ${rows.length && todayX >= 0 && todayX <= totalWidth ? `<div class="psv-gantt-today" style="left:calc(var(--psv-gantt-left) + ${todayX}px)"></div>` : ''}
          </div>
        </div>
      `;
    const scrollHtml = `<div class="psv-gantt-scroll">${scrollInnerHtml}</div>`;
    const flushSurface = options.surface === 'flush';
    const toolbarKey = `${showTodayButton ? 1 : 0}|${flushSurface ? 'flush' : 'framed'}|${toolbarHtml ? String(options.toolbarLeadingHtml || '') : '__none__'}`;
    const existingWrap = container.querySelector(':scope > .psv-gantt-wrap');
    const existingScroll = existingWrap?.querySelector(':scope > .psv-gantt-scroll');
    const reuseToolbar = !!existingScroll && container.__psvGanttToolbarKey === toolbarKey;
    // GP-411: the same scale and dates drawn again with new data patch the scroll surface in place
    // (patchScheduleMount); a zoom, a new date range or a new toolbar draws it again.
    const scrollSignature = `gantt|${pxPerDay}|${rangeStart.getTime()}|${totalWidth}|${leftWidth}|${groupByResource ? 'resource' : 'item'}`;
    if (reuseToolbar && existingScroll.__psvDrawn?.signature === scrollSignature) patchScheduleMount(existingScroll, scrollInnerHtml, scrollSignature);
    else {
      if (reuseToolbar) existingScroll.outerHTML = scrollHtml;
      else container.innerHTML = `<div class="psv-gantt-wrap${flushSurface ? ' psv-gantt-flush' : ''}">${toolbarHtml}${scrollHtml}</div>`;
      const drawnScroll = container.querySelector(':scope > .psv-gantt-wrap > .psv-gantt-scroll');
      if (drawnScroll) drawnScroll.__psvDrawn = { signature:scrollSignature, node:drawnScroll.firstElementChild };
    }
    container.__psvGanttToolbarKey = toolbarKey;
    // Listeners on the scroll surface belong to this render; the next one aborts them (its patch may keep the nodes).
    try { container.__psvGanttAbort?.abort?.(); } catch {}
    container.__psvGanttAbort = typeof AbortController === 'function' ? new AbortController() : null;
    const ganttSignal = container.__psvGanttAbort?.signal;

    const scroll = container.querySelector(':scope > .psv-gantt-wrap > .psv-gantt-scroll');
    const body = scroll?.querySelector('.psv-gantt-body');
    const svg = scroll?.querySelector('.psv-gantt-links');
    const viewportWidth = () => Math.max(0, (scroll?.clientWidth || 0) - leftWidth);
    // Placing a whole piece of work (options.placement = { title, days, onPlace }): a ghost of its length follows the
    // pointer, on the day under it; a click hands that day to the host, which saves it and draws the Timeline again.
    // With groupBy:'resource' the host also gets the row's resource ({ resource:{ kind, id, name } } or null).
    // placement.lockItems: while placing, presses on bars and unscheduled lanes do not drag or schedule them (the
    // click places instead), so one press never both moves an item and places the waiting one.
    const placingLocksItems = !!options.placement && !readOnly && options.placement.lockItems === true;
    if (options.placement && body && !readOnly) {
      const placement = options.placement, days = Math.max(1, Math.ceil(Number(placement.days) || 1));
      const ghost = document.createElement('div');
      ghost.className = 'psv-gantt-placing'; ghost.hidden = true;
      ghost.innerHTML = `<span>${esc(placement.title || 'Placing')}</span>`;
      body.classList.add('placing');
      body.appendChild(ghost);
      const dayAt = (clientX) => {
        const x = clientX - body.getBoundingClientRect().left - leftWidth;
        if (x < 0) return null;
        const day = new Date(timeForX(x));
        day.setHours(0, 0, 0, 0);
        return day;
      };
      body.addEventListener('pointermove', (event) => {
        const day = dayAt(event.clientX);
        if (!day) { ghost.hidden = true; return; }
        ghost.hidden = false;
        ghost.style.left = `calc(var(--psv-gantt-left) + ${xForTime(day.getTime())}px)`;
        ghost.style.width = `${Math.max(12, days * pxPerDay)}px`;
      }, { signal:ganttSignal });
      body.addEventListener('pointerleave', () => { ghost.hidden = true; }, { signal:ganttSignal });
      body.addEventListener('click', (event) => {
        const day = dayAt(event.clientX);
        if (!day) return;
        event.preventDefault(); event.stopPropagation();
        const resourceKey = event.target?.closest?.('[data-psv-gantt-resource]')?.dataset?.psvGanttResource || '';
        const resource = resourceKey ? resourceByKey.get(resourceKey) : null;
        placement.onPlace?.(day, { resource:resource ? { kind:resource.kind, id:resource.id, name:resource.name } : null, element:event.target || null });
      }, { capture:true, signal:ganttSignal });
    }
    const scrollToTime = (time, align = 0.25, behavior = 'auto') => {
      if (!scroll || !viewportWidth()) return;
      scroll.scrollTo({ left:Math.max(0, xForTime(time) - viewportWidth() * align), behavior });
    };
    const visibleRange = () => (scroll && viewportWidth()
      ? { start:new Date(timeForX(scroll.scrollLeft)), end:new Date(timeForX(scroll.scrollLeft + viewportWidth())) }
      : null);
    const rerender = () => renderGanttScheduler(container, container.__psvGanttOptions || options);
    const api = {
      viewport(){
        if (!scroll || !viewportWidth()) return container.__psvGanttViewport || null;
        return { centerTime:timeForX(scroll.scrollLeft + viewportWidth() / 2), top:scroll.scrollTop };
      },
      visibleRange,
      scrollToTime,
      // Whether the scale is the one Fit chose (a host drawing its own zoom control shows Fit pressed).
      fitActive(){ return container.__psvGanttFitActive === true; },
      today(){
        // Where the today line lands: the focus a later zoom keeps in place
        // (until the view is moved).
        const width = viewportWidth();
        if (scroll && width) {
          const left = Math.max(0, Math.min(scroll.scrollWidth - scroll.clientWidth, xForTime(Date.now()) - width * 0.25));
          container.__psvGanttTodayOffset = xForTime(Date.now()) - left;
        }
        scrollToTime(Date.now(), 0.25, 'smooth');
      },
      page(direction = 1){
        if (!scroll) return;
        scroll.scrollBy({ left:(Number(direction) < 0 ? -1 : 1) * viewportWidth() * 0.8, behavior:'smooth' });
      },
      fit(){
        const next = fitPxPerDay();
        const span = workSpan();
        if (!next || !span) return;
        container.__psvGanttViewport = { centerTime:(span.start + span.end) / 2, top:scroll?.scrollTop || 0 };
        if (stateKey) ganttViewports.set(stateKey, container.__psvGanttViewport);
        container.__psvGanttPxPerDay = next;
        container.__psvGanttFitActive = true;
        container.__psvGanttTodayOffset = null;
        (container.__psvGanttOptions || options).onZoomChange?.(next);
        container.__psvGanttFitting = true;
        try { renderGanttScheduler(container, container.__psvGanttOptions || options); }
        finally { container.__psvGanttFitting = false; }
      },
      setZoom(next){
        // Zoom around the today line when it is the focus (Today or the
        // first screen put it where it still is, or it sits in the middle
        // half of the view), otherwise around the middle of the view, so the
        // dates being looked at stay on screen at the new scale.
        const width = viewportWidth();
        if (scroll && width) {
          const todayOffset = xForTime(Date.now()) - scroll.scrollLeft;
          const focusOffset = container.__psvGanttTodayOffset;
          const todayFocused = todayOffset >= 0 && todayOffset <= width && (
            (Number.isFinite(focusOffset) && Math.abs(todayOffset - focusOffset) <= 4)
            || (todayOffset >= width / 4 && todayOffset <= width * 3 / 4));
          const offset = todayFocused ? todayOffset : width / 2;
          container.__psvGanttZoomFocus = { time:timeForX(scroll.scrollLeft + offset), offset, top:scroll.scrollTop, today:todayFocused };
        }
        container.__psvGanttPxPerDay = Math.max(GANTT_ZOOM_MIN, Math.min(GANTT_ZOOM_MAX, Number(next) || GANTT_ZOOM_PRESETS.week));
        container.__psvGanttFitActive = false;
        (container.__psvGanttOptions || options).onZoomChange?.(container.__psvGanttPxPerDay);
        rerender();
      },
      rerender
    };
    container.__psvGanttApi = api;
    container.__psvGanttRangeStart = rangeStart.getTime();

    // Place the viewport: keep the user's spot across re-renders, otherwise
    // open with today a quarter of the way in so upcoming work is visible.
    const savedViewport = container.__psvGanttViewport || (stateKey ? ganttViewports.get(stateKey) : null);
    const zoomFocus = container.__psvGanttZoomFocus;
    if (scroll && viewportWidth()) {
      if (zoomFocus?.time) {
        // A scale change keeps its focus date at the same place on screen.
        container.__psvGanttZoomFocus = null;
        scroll.scrollLeft = Math.max(0, xForTime(zoomFocus.time) - zoomFocus.offset);
        scroll.scrollTop = zoomFocus.top || 0;
        container.__psvGanttTodayOffset = zoomFocus.today ? xForTime(Date.now()) - scroll.scrollLeft : null;
      } else if (savedViewport?.centerTime) {
        scroll.scrollLeft = Math.max(0, xForTime(savedViewport.centerTime) - viewportWidth() / 2);
        scroll.scrollTop = savedViewport.top || 0;
      } else {
        // Open around today, unless nothing scheduled is in view there; then
        // open on the nearest work so the first screen is never empty.
        const spanMs = (viewportWidth() / pxPerDay) * GANTT_DAY_MS;
        const windowStart = now - spanMs * 0.25;
        const windowEnd = now + spanMs * 0.75;
        const spans = scheduledEvents.filter((event) => !isGroup(event) && isScheduled(event)).map((event) => {
          const start = evStart(event)?.getTime();
          return start ? [start, evEnd(event)?.getTime() || start] : null;
        }).filter(Boolean);
        const visibleNearToday = !spans.length || spans.some(([start, end]) => start < windowEnd && end > windowStart);
        container.__psvGanttTodayOffset = null;
        if (visibleNearToday) {
          scrollToTime(now, 0.25);
          container.__psvGanttTodayOffset = xForTime(now) - scroll.scrollLeft;
        } else {
          const upcoming = spans.filter(([start]) => start >= now).sort((a, b) => a[0] - b[0])[0];
          const recent = spans.sort((a, b) => b[1] - a[1])[0];
          scrollToTime(upcoming ? upcoming[0] : recent[1], upcoming ? 0.1 : 0.9);
        }
      }
      container.__psvGanttViewport = api.viewport();
      if (stateKey) ganttViewports.set(stateKey, container.__psvGanttViewport);
    }
    // A bar scrolled under the sticky label column would leave a cut-off
    // fragment of its outside label beside the column; hide such labels.
    const syncOutsideLabels = () => {
      if (!scroll) return;
      const visibleFrom = scroll.scrollLeft;
      scroll.querySelectorAll('.psv-gantt-bar-outside').forEach((label) => {
        const bar = label.parentElement;
        const barEnd = (parseFloat(bar.style.left) || 0) + (parseFloat(bar.style.width) || bar.offsetWidth || 0);
        const labelStart = barEnd + 18;
        // Hidden when its bar is under the column (a label with no bar
        // beside it reads as belonging to nothing) or it would be cut off.
        bar.classList.toggle('outside-clipped', barEnd < visibleFrom + 6 || labelStart < visibleFrom + 2);
      });
    };
    syncOutsideLabels();
    let viewportFrame = 0;
    scroll?.addEventListener('scroll', () => {
      if (viewportFrame) return;
      viewportFrame = requestAnimationFrame(() => {
        viewportFrame = 0;
        syncOutsideLabels();
        const viewport = api.viewport();
        if (!viewport) return;
        container.__psvGanttViewport = viewport;
        if (stateKey) ganttViewports.set(stateKey, viewport);
        (container.__psvGanttOptions || options).onViewportChange?.(visibleRange());
      });
    }, { signal:ganttSignal, passive:true });
    (container.__psvGanttOptions || options).onViewportChange?.(visibleRange());

    const toolbar = container.querySelector(':scope > .psv-gantt-wrap > .psv-gantt-toolbar');
    const slider = toolbar?.querySelector('[data-psv-gantt-slider]');
    const fitActive = container.__psvGanttFitActive === true;
    toolbar?.querySelectorAll('[data-psv-gantt-zoom]').forEach((btn) => {
      const active = !fitActive && Math.abs(ganttSliderFromZoom(Number(btn.dataset.psvGanttZoom)) - ganttSliderFromZoom(pxPerDay)) <= 4;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const fitButton = toolbar?.querySelector('[data-psv-gantt-fit]');
    fitButton?.classList.toggle('active', fitActive);
    fitButton?.setAttribute('aria-pressed', fitActive ? 'true' : 'false');
    if (slider && document.activeElement !== slider) slider.value = String(ganttSliderFromZoom(pxPerDay));
    if (toolbar && !reuseToolbar) {
      toolbar.querySelector('[data-psv-gantt-today]')?.addEventListener('click', () => container.__psvGanttApi?.today());
      toolbar.querySelectorAll('[data-psv-gantt-zoom]').forEach((btn) => btn.addEventListener('click', () => {
        container.__psvGanttApi?.setZoom(Number(btn.dataset.psvGanttZoom));
      }));
      toolbar.querySelector('[data-psv-gantt-fit]')?.addEventListener('click', () => container.__psvGanttApi?.fit());
      let sliderFrame = 0;
      slider?.addEventListener('input', () => {
        if (sliderFrame) cancelAnimationFrame(sliderFrame);
        sliderFrame = requestAnimationFrame(() => {
          sliderFrame = 0;
          container.__psvGanttApi?.setZoom(ganttZoomFromSlider(slider.value));
        });
      });
    }
    const activateOnKey = (node, action) => node.addEventListener('keydown', (keyEvent) => {
      if (keyEvent.target !== node || (keyEvent.key !== 'Enter' && keyEvent.key !== ' ')) return;
      keyEvent.preventDefault();
      action();
    }, { signal:ganttSignal });
    scroll?.querySelectorAll('[data-psv-gantt-toggle]').forEach((btn) => btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const id = String(btn.dataset.psvGanttToggle || '');
      // Keyboard toggles keep focus on the (re-rendered) caret.
      const keepFocus = document.activeElement === btn;
      if (collapsed.has(id)) collapsed.delete(id); else collapsed.add(id);
      options.onGroupToggle?.(id, collapsed.has(id));
      rerender();
      if (keepFocus) container.querySelector(`[data-psv-gantt-toggle="${cssEscape(id)}"]`)?.focus({ preventScroll:true });
    }, { signal:ganttSignal }));
    scroll?.querySelectorAll('[data-psv-gantt-open]').forEach((node) => {
      const open = () => {
        const item = eventById.get(String(node.dataset.psvGanttOpen || ''));
        if (item) options.onEventClick?.(item, { element:node, action:'open' });
      };
      node.addEventListener('click', open, { signal:ganttSignal });
      activateOnKey(node, open);
    });
    scroll?.querySelectorAll('[data-psv-gantt-add]').forEach((node) => node.addEventListener('click', () => {
      const project = projects?.find((item) => String(item.id || '') === String(node.dataset.psvGanttAdd || ''));
      if (project) options.onProjectAddItem?.(project, { element:node });
    }, { signal:ganttSignal }));
    scroll?.querySelectorAll('[data-psv-gantt-add-group]').forEach((node) => node.addEventListener('click', () => {
      const project = projects?.find((item) => String(item.id || '') === String(node.dataset.psvGanttAddGroup || ''));
      if (project) options.onProjectAddGroup?.(project, { element:node });
    }, { signal:ganttSignal }));
    if (linksRemovable) {
      scroll?.querySelectorAll('[data-psv-gantt-dep]').forEach((path) => path.addEventListener('click', () => {
        const [eventId, depId] = String(path.dataset.psvGanttDep || '').split('::');
        const item = eventById.get(eventId);
        const dep = item ? dependenciesOf(item).find((entry) => entry.id === depId) : null;
        if (item && dep) options.onDependencyRemove(item, dep);
      }, { signal:ganttSignal }));
    }
    // Bars open their item on click or Enter/Space, for every viewer. A
    // press that travelled (drag, vertical wiggle) is not a click.
    container.querySelectorAll('[data-psv-gantt-bar]').forEach((bar) => {
      const open = () => {
        const item = eventById.get(String(bar.dataset.psvGanttBar || ''));
        if (item) options.onEventClick?.(item, { element:bar, action:'open' });
      };
      bar.__psvGanttDownAt = null;
      bar.__psvGanttLinkPress = false;
      bar.__psvGanttDragged = false;
      bar.addEventListener('pointerdown', (pointerEvent) => {
        bar.__psvGanttDownAt = { x:pointerEvent.clientX, y:pointerEvent.clientY };
        bar.__psvGanttLinkPress = !!pointerEvent.target.closest?.('[data-psv-gantt-link]');
      }, { signal:ganttSignal });
      bar.addEventListener('click', (clickEvent) => {
        const down = bar.__psvGanttDownAt;
        bar.__psvGanttDownAt = null;
        const travelled = down ? Math.hypot(clickEvent.clientX - down.x, clickEvent.clientY - down.y) : 0;
        const linkPress = bar.__psvGanttLinkPress === true;
        bar.__psvGanttLinkPress = false;
        const heldForDrag = Number(bar.__psvGanttSuppressClickUntil || 0) > Date.now();
        // Less than the click wobble is a click (as on the calendar).
        if (linkPress || heldForDrag || bar.__psvGanttDragged || travelled > Math.min(CLICK_WOBBLE_PX, Math.max(4, pxPerDay / 2)) || clickEvent.target.closest('[data-psv-gantt-handle],[data-psv-gantt-link]')) {
          bar.__psvGanttDragged = false;
          return;
        }
        open();
      }, { signal:ganttSignal });
      activateOnKey(bar, open);
    });

    // Container-level pointer listeners are replaced, not stacked, on each
    // render; stale closures would otherwise pin old rows and DOM in memory.
    if (container.__psvGanttPointerHandlers) {
      Object.entries(container.__psvGanttPointerHandlers).forEach(([type, handler]) => container.removeEventListener(type, handler));
      container.__psvGanttPointerHandlers = null;
    }

    // View-only timeline: bars open on click; a drag attempt (or a touch-and-
    // hold) only explains why nothing moves (onReadOnlyDragAttempt).
    if (readOnly) {
      if (typeof options.onReadOnlyDragAttempt !== 'function') return;
      let refused = null;
      const notifyReadOnly = (bar, item) => {
        try { options.onReadOnlyDragAttempt(item || null, { element:bar, reason:'view-only', locked:false, viewOnly:true }); } catch (error) { console.warn('Schedule read-only drag callback failed.', error); }
      };
      container.querySelectorAll('[data-psv-gantt-bar]').forEach((bar) => {
        bar.addEventListener('pointerdown', (pointerEvent) => {
          if (pointerEvent.button !== 0) return;
          const item = eventById.get(String(bar.dataset.psvGanttBar || ''));
          if (!item) return;
          if (pointerEvent.pointerType === 'touch') {
            armTouchHoldFeedback(pointerEvent, () => {
              bar.__psvGanttSuppressClickUntil = Date.now() + 700;
              notifyReadOnly(bar, item);
            });
            return;
          }
          refused = { bar, item, startX:pointerEvent.clientX, startY:pointerEvent.clientY, notified:false };
        }, { signal:ganttSignal });
      });
      const onReadOnlyMove = (pointerEvent) => {
        if (!refused || refused.notified) return;
        if (Math.hypot(pointerEvent.clientX - refused.startX, pointerEvent.clientY - refused.startY) <= POINTER_DRAG_THRESHOLD) return;
        refused.notified = true;
        refused.bar.__psvGanttDragged = true;
        notifyReadOnly(refused.bar, refused.item);
      };
      const onReadOnlyEnd = () => { refused = null; };
      container.__psvGanttPointerHandlers = { pointermove:onReadOnlyMove, pointerup:onReadOnlyEnd, pointercancel:onReadOnlyEnd };
      Object.entries(container.__psvGanttPointerHandlers).forEach(([type, handler]) => container.addEventListener(type, handler));
      return;
    }

    // Timed items snap to 15 min / 1 h when zoomed in; at coarser zooms every
    // item moves in whole days, and timed items keep their time of day.
    const snapMsFor = (event) => {
      if (!isTimed(event)) return GANTT_DAY_MS;
      if (pxPerDay >= 960) return 15 * 60000;
      if (pxPerDay >= 240) return 60 * 60000;
      return GANTT_DAY_MS;
    };
    // Sub-day snaps round within the local day so half-hour-offset zones stay
    // on the grid; whole-day steps use calendar days (DST-safe).
    const snapTime = (time, snapMs) => {
      const dayStart = ganttLocalDay(time, 'floor');
      return dayStart + Math.round((time - dayStart) / snapMs) * snapMs;
    };
    const shiftBy = (activeDrag, base, deltaMs) => {
      if (activeDrag.snapMs < GANTT_DAY_MS) return snapTime(base + deltaMs, activeDrag.snapMs);
      const shifted = addDays(new Date(base), Math.round(deltaMs / GANTT_DAY_MS)).getTime();
      return activeDrag.timed || activeDrag.mode === 'project' ? shifted : ganttLocalDay(shifted, 'round');
    };
    const ceilDay = (time) => {
      const floor = ganttLocalDay(time, 'floor');
      return floor === time ? time : addDays(new Date(floor), 1).getTime();
    };
    const rangePayload = (event, startMs, endMs) => {
      const timed = isTimed(event);
      return { start:new Date(startMs), end:new Date(endMs), all_day:!timed, schedule_granularity:timed ? 'time' : 'date' };
    };
    let drag = null;
    const laneX = (clientX) => {
      const rect = body.getBoundingClientRect();
      return clientX - rect.left - leftWidth;
    };
    const clearGhosts = () => container.querySelectorAll('.psv-gantt-bar.ghost, .psv-gantt-link-temp').forEach((node) => node.remove());
    // What a move implies for the item's children and depends_on neighbours.
    const relatedImpact = (item, payload) => {
      if (typeof Scheduling?.relatedScheduleRescheduleImpact === 'function') {
        return Scheduling.relatedScheduleRescheduleImpact(item, events, payload, options.project || {}, { config:options.config || null });
      }
      const dependents = Scheduling?.cascadeDependentDrafts ? Scheduling.cascadeDependentDrafts(events, item.id, payload) : [];
      return { drafts:dependents, blocked:[], children:[], dependents };
    };
    const ghostForCascade = (drafts) => {
      clearGhosts();
      drafts.forEach((draft) => {
        const index = rowIndexByEventId.get(String(draft.id || ''));
        if (index === undefined) return;
        const lane = container.querySelector(`[data-psv-gantt-lane="${cssEscape(String(rows[index]?.event?.id || draft.id || ''))}"]`);
        const start = new Date(draft.start_at || draft.start);
        const end = new Date(draft.end_at || draft.end);
        if (!lane || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return;
        const ghost = document.createElement('div');
        ghost.className = 'psv-gantt-bar ghost';
        ghost.style.left = `${xForTime(start.getTime())}px`;
        ghost.style.width = `${Math.max(6, xForTime(end.getTime()) - xForTime(start.getTime()))}px`;
        lane.appendChild(ghost);
      });
    };

    container.querySelectorAll('[data-psv-gantt-bar]').forEach((bar) => {
      bar.addEventListener('pointerdown', (pointerEvent) => {
        if (pointerEvent.button !== 0 || placingLocksItems) return;
        const item = eventById.get(String(bar.dataset.psvGanttBar || ''));
        if (!item) return;
        // Linking only needs the predecessor to exist, so locked items can
        // still drive others.
        const linkHandle = pointerEvent.target.closest('[data-psv-gantt-link]');
        if (linkHandle) {
          pointerEvent.preventDefault();
          drag = { kind:'link', from:item, fromBar:bar, startX:pointerEvent.clientX, startY:pointerEvent.clientY };
          bar.__psvGanttDragged = false;
          // Capture on the dot itself (capturing on the bar retargets the
          // click to the bar, which opened the editor) and remember the
          // press so the click that follows is never an "open".
          bar.__psvGanttLinkPress = true;
          try { linkHandle.setPointerCapture?.(pointerEvent.pointerId); } catch {}
          return;
        }
        if (bar.dataset.psvGanttEditable !== '1') return;
        const handle = pointerEvent.target.closest('[data-psv-gantt-handle]')?.dataset.psvGanttHandle || 'move';
        const start = evStart(item); const end = evEnd(item);
        if (!start || !end) return;
        // Touch: a swipe over a bar pans the timeline and a tap opens it; a
        // bar only drags after a touch-and-hold.
        if (pointerEvent.pointerType === 'touch' && !drag) {
          armTouchHoldFeedback(pointerEvent, () => {
            if (drag || !bar.isConnected) return;
            bar.__psvGanttSuppressClickUntil = Date.now() + 700;
            beginBarDrag(bar, item, handle, start, end, pointerEvent, true);
            bar.classList.add('dragging');
            try { navigator.vibrate?.(8); } catch {}
          }, 420);
          return;
        }
        pointerEvent.preventDefault();
        try { window.getSelection?.()?.removeAllRanges?.(); } catch {}
        beginBarDrag(bar, item, handle, start, end, pointerEvent, false);
      }, { signal:ganttSignal });
    });
    function beginBarDrag(bar, item, handle, start, end, pointerEvent, touch){
      bar.__psvGanttDragged = false;
      const rollup = item.__project_rollup === true;
      const timed = isTimed(item);
      // Move modes: project rollups shift by whole days exactly; section
      // bars step whole local days (floor start / ceil end, the span their
      // items cover); timed items keep their time of day; all-day items
      // stay on local midnight.
      const mode = rollup ? 'project' : isGroup(item) && !timed ? 'group' : timed ? 'timed' : 'day';
      drag = {
        kind:rollup ? 'move' : handle, item, bar, barStyle:bar.style.cssText,
        startX:pointerEvent.clientX, startY:pointerEvent.clientY,
        baseStart:start.getTime(), baseEnd:end.getTime(),
        timed, mode,
        snapMs:mode === 'timed' ? snapMsFor(item) : GANTT_DAY_MS, moved:false,
        touch,
      };
      try { bar.setPointerCapture?.(pointerEvent.pointerId); } catch {}
    }

    container.querySelectorAll('.psv-gantt-lane.unscheduled-lane').forEach((lane) => {
      lane.addEventListener('pointerdown', (pointerEvent) => {
        if (pointerEvent.button !== 0 || placingLocksItems || pointerEvent.target.closest('.psv-gantt-bar')) return;
        const item = eventById.get(String(lane.dataset.psvGanttLane || ''));
        if (!item) return;
        const touch = pointerEvent.pointerType === 'touch';
        const beginLaneCreate = () => {
          const anchorDay = ganttLocalDay(timeForX(laneX(pointerEvent.clientX)), 'floor');
          drag = { kind:'create', item, lane, anchorDay, startMs:anchorDay, endMs:addDays(new Date(anchorDay), 1).getTime(), snapMs:GANTT_DAY_MS, moved:false, startX:pointerEvent.clientX, startY:pointerEvent.clientY, pointerId:pointerEvent.pointerId, touch };
          try { lane.setPointerCapture?.(pointerEvent.pointerId); } catch {}
          const ghost = document.createElement('div');
          ghost.className = 'psv-gantt-bar ghost';
          ghost.dataset.psvGanttCreateGhost = '1';
          lane.appendChild(ghost);
          drag.ghost = ghost;
          ghost.style.left = `${xForTime(anchorDay)}px`;
          ghost.style.width = `${Math.max(6, xForTime(drag.endMs) - xForTime(anchorDay))}px`;
        };
        // Touch: a tap or swipe on an unscheduled lane only pans; scheduling
        // it takes a touch-and-hold, like moving a bar.
        if (touch) {
          armTouchHoldFeedback(pointerEvent, () => {
            if (drag || !lane.isConnected) return;
            beginLaneCreate();
            try { navigator.vibrate?.(8); } catch {}
          }, 420);
          return;
        }
        pointerEvent.preventDefault();
        beginLaneCreate();
      }, { signal:ganttSignal });
    });

    const onPointerMove = (pointerEvent) => {
      if (!drag) return;
      pointerEvent.preventDefault();
      const dx = pointerEvent.clientX - drag.startX;
      const dy = pointerEvent.clientY - (drag.startY ?? pointerEvent.clientY);
      // A mouse press moves a bar (or spans lane days) only past the click
      // wobble, so a small wiggle still opens / schedules like a click. Link
      // drags and held touch drags follow the finger at once.
      const moveThreshold = drag.kind === 'link' || drag.touch ? 3 : Math.min(CLICK_WOBBLE_PX, Math.max(4, pxPerDay / 2));
      if (Math.hypot(dx, dy) > moveThreshold) drag.moved = true;
      if (drag.moved && drag.bar) drag.bar.__psvGanttDragged = true;
      // A link drag ends over another bar; its click must not open the source.
      if (drag.moved && drag.fromBar) drag.fromBar.__psvGanttDragged = true;
      if (drag.kind === 'link') {
        const fromRect = drag.fromBar.getBoundingClientRect();
        const bodyRect = body.getBoundingClientRect();
        const x1 = fromRect.right - bodyRect.left - leftWidth;
        const y1 = fromRect.top + fromRect.height / 2 - bodyRect.top;
        const x2 = pointerEvent.clientX - bodyRect.left - leftWidth;
        const y2 = pointerEvent.clientY - bodyRect.top;
        let temp = svg.querySelector('.psv-gantt-link-temp');
        if (!temp) {
          temp = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          temp.setAttribute('class', 'psv-gantt-link-temp');
          svg.appendChild(temp);
        }
        temp.setAttribute('d', `M${x1},${y1} L${x2},${y2}`);
        return;
      }
      if (drag.kind === 'create') {
        if (!drag.moved) return;
        const currentDay = ganttLocalDay(timeForX(laneX(pointerEvent.clientX)), 'floor');
        drag.startMs = Math.min(drag.anchorDay, currentDay);
        drag.endMs = addDays(new Date(Math.max(drag.anchorDay, currentDay)), 1).getTime();
        drag.ghost.style.left = `${xForTime(drag.startMs)}px`;
        drag.ghost.style.width = `${Math.max(6, xForTime(drag.endMs) - xForTime(drag.startMs))}px`;
        return;
      }
      if (!drag.moved) return;
      const deltaMs = (dx / pxPerDay) * GANTT_DAY_MS;
      const minSpan = drag.timed ? (drag.snapMs < GANTT_DAY_MS ? drag.snapMs : 30 * 60000) : GANTT_DAY_MS;
      let nextStart = drag.baseStart;
      let nextEnd = drag.baseEnd;
      if (drag.kind === 'move') {
        const days = Math.round(deltaMs / GANTT_DAY_MS);
        if (drag.mode === 'group') {
          nextStart = addDays(new Date(ganttLocalDay(drag.baseStart, 'floor')), days).getTime();
          nextEnd = addDays(new Date(ceilDay(drag.baseEnd)), days).getTime();
        } else if (drag.mode === 'day') {
          nextStart = shiftBy(drag, drag.baseStart, deltaMs);
          nextEnd = addDays(new Date(nextStart), Math.max(1, Math.round((drag.baseEnd - drag.baseStart) / GANTT_DAY_MS))).getTime();
        } else {
          nextStart = shiftBy(drag, drag.baseStart, deltaMs);
          nextEnd = drag.snapMs < GANTT_DAY_MS ? nextStart + (drag.baseEnd - drag.baseStart) : shiftBy(drag, drag.baseEnd, deltaMs);
        }
      } else if (drag.kind === 'start') {
        nextStart = Math.min(shiftBy(drag, drag.baseStart, deltaMs), drag.baseEnd - minSpan);
      } else {
        nextEnd = Math.max(shiftBy(drag, drag.baseEnd, deltaMs), drag.baseStart + minSpan);
      }
      drag.dayDelta = Math.round(deltaMs / GANTT_DAY_MS);
      drag.nextStart = nextStart;
      drag.nextEnd = nextEnd;
      drag.bar.classList.add('dragging');
      drag.bar.style.left = `${xForTime(nextStart)}px`;
      drag.bar.style.width = `${Math.max(6, xForTime(nextEnd) - xForTime(nextStart))}px`;
      if (drag.mode !== 'project') ghostForCascade(relatedImpact(drag.item, rangePayload(drag.item, nextStart, nextEnd)).drafts);
    };

    const onPointerUp = (pointerEvent) => {
      if (!drag) return;
      const activeDrag = drag;
      drag = null;
      clearGhosts();
      activeDrag.bar?.classList.remove('dragging');
      if (activeDrag.kind === 'link') {
        const target = document.elementsFromPoint(pointerEvent.clientX, pointerEvent.clientY)
          .map((node) => node.closest?.('[data-psv-gantt-bar]')).find(Boolean);
        const toItem = target ? eventById.get(String(target.dataset.psvGanttBar || '')) : null;
        if (toItem && String(toItem.id) !== String(activeDrag.from.id) && canLinkItem(toItem)) options.onDependencyCreate?.(activeDrag.from, toItem);
        return;
      }
      if (activeDrag.kind === 'create') {
        activeDrag.ghost?.remove();
        // The click that follows a touch release would land on the new bar
        // (or the Undo toast) and open the full-screen editor.
        if (activeDrag.touch) suppressFollowUpClick(700);
        // A plain click schedules one day; a drag in either direction spans
        // the days covered. A timed item placed on one day starts at the
        // start of the work day and keeps its duration.
        const item = activeDrag.item;
        const days = Math.round((activeDrag.endMs - activeDrag.startMs) / GANTT_DAY_MS);
        let payload;
        if (isTimed(item) && days <= 1) {
          const startHour = Number.isFinite(Number(options.workdayStartHour)) ? Number(options.workdayStartHour) : 8;
          const start = new Date(activeDrag.startMs);
          start.setHours(startHour, 0, 0, 0);
          const minutes = Math.max(15, Number(item.duration_minutes) || 60);
          payload = { start, end:new Date(start.getTime() + minutes * 60000), all_day:false, schedule_granularity:'time' };
        } else {
          payload = { start:new Date(activeDrag.startMs), end:new Date(activeDrag.endMs), all_day:true, schedule_granularity:'date' };
        }
        const scheduleMeta = {
          action:'schedule',
          source:activeDrag.moved ? 'lane-drag' : 'lane-click',
          element:activeDrag.lane,
          clientX:pointerEvent.clientX,
          clientY:pointerEvent.clientY,
          past:payload.start.getTime() < ganttLocalDay(Date.now(), 'floor'),
        };
        // Hosts may stage a draft or confirm first (e.g. a past day) instead
        // of the immediate save.
        if (typeof options.onUnscheduledLaneSchedule === 'function') {
          options.onUnscheduledLaneSchedule(item, { ...payload, status:'scheduled' }, scheduleMeta);
          return;
        }
        (options.onEventSchedule || options.onEventRangeChange)?.(item, { ...payload, status:'scheduled' }, scheduleMeta);
        return;
      }
      if (!activeDrag.moved || activeDrag.nextStart === undefined) return;
      const unchanged = activeDrag.kind === 'move' && activeDrag.mode !== 'timed'
        ? !activeDrag.dayDelta
        : activeDrag.nextStart === activeDrag.baseStart && activeDrag.nextEnd === activeDrag.baseEnd;
      if (unchanged) {
        if (activeDrag.bar) activeDrag.bar.style.cssText = activeDrag.barStyle;
        return;
      }
      const payload = rangePayload(activeDrag.item, activeDrag.nextStart, activeDrag.nextEnd);
      const impact = activeDrag.mode !== 'project' ? relatedImpact(activeDrag.item, payload) : { blocked:[], children:[], dependents:[] };
      options.onEventRangeChange?.(activeDrag.item, payload, { cascade:impact.dependents, children:impact.children, blocked:impact.blocked, action:activeDrag.kind, dayDelta:activeDrag.dayDelta || 0 });
    };
    // A cancelled gesture (touch scroll, lost capture) abandons the drag
    // instead of committing it on some later pointerup.
    const onPointerCancel = () => {
      if (!drag) return;
      drag.ghost?.remove();
      drag.bar?.classList.remove('dragging');
      if (drag.bar) drag.bar.style.cssText = drag.barStyle || drag.bar.style.cssText;
      drag = null;
      clearGhosts();
    };
    // Once a touch-and-hold has started a bar drag, the finger moves the bar
    // instead of panning the timeline.
    const onTouchMove = (touchEvent) => { if (drag?.touch && touchEvent.cancelable) touchEvent.preventDefault(); };
    const onContextMenu = (menuEvent) => { if (drag?.touch || menuEvent.target?.closest?.('[data-psv-gantt-bar]')?.__psvGanttSuppressClickUntil > Date.now()) menuEvent.preventDefault(); };
    container.__psvGanttPointerHandlers = { pointermove:onPointerMove, pointerup:onPointerUp, pointercancel:onPointerCancel, lostpointercapture:onPointerCancel, touchmove:onTouchMove, contextmenu:onContextMenu };
    Object.entries(container.__psvGanttPointerHandlers).forEach(([type, handler]) => container.addEventListener(type, handler));
  }

  function mobileCalendarToolbarHtml(options = {}){
    // The toolbar may be the first thing drawn here (Team or the Timeline opened straight away).
    injectCss();
    const date = new Date(options.date || Date.now());
    const viewChoices = Array.isArray(options.viewChoices) && options.viewChoices.length
      ? options.viewChoices
      : [['day','Day','fa-calendar-day'],['4day','3 Day','fa-calendar-week'],['week','Week','fa-table-columns'],['month','Month','fa-calendar-days']];
    const view = clean(options.view) || 'month';
    const active = viewChoices.find(([id]) => id === view) || viewChoices[0];
    const pickerMonth = Number.isInteger(options.pickerMonth) ? options.pickerMonth : date.getMonth();
    const pickerYear = Number.isFinite(Number(options.pickerYear)) ? Number(options.pickerYear) : date.getFullYear();
    const years = Array.isArray(options.years) && options.years.length ? options.years : Array.from({ length:11 }, (_, index) => date.getFullYear() - 5 + index);
    const months = Array.from({ length:12 }, (_, month) => new Date(2000, month, 1).toLocaleDateString([], { month:'short' }));
    const attrs = {
      viewMenu:'data-prs-mobile-view-menu',
      view:'data-prs-mobile-view',
      monthMenu:'data-prs-mobile-month-menu',
      month:'data-prs-mobile-month',
      year:'data-prs-mobile-year',
      today:'data-prs-mobile-today',
      nav:'data-prs-mobile-nav',
      ...(options.attributes || {})
    };
    return `<div class="prs-mobile-toolbar"${attrs.root ? ` ${attrs.root}` : ''} aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_4a6c30daa4c9b8","Schedule controls") ?? "Schedule controls")}">
      <span class="prs-mobile-menu"><button type="button" class="prs-mobile-control view" ${String(attrs.viewMenu)} aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_8fb1111b363b9a","Choose calendar view") ?? "Choose calendar view")}" aria-expanded="${String(options.viewMenuOpen ? 'true' : 'false')}"><i class="fas ${String(esc(active[2]))}"></i><i class="fas fa-chevron-down"></i></button><div class="prs-mobile-popover" role="menu"${options.viewMenuOpen ? '' : ' inert'}>${viewChoices.map(([id, label, icon]) => `<button type="button" class="${view === id ? 'active' : ''}" ${attrs.view}="${esc(id)}" role="menuitem"><i class="fas ${esc(icon)}"></i>${esc(label)}</button>`).join('')}</div></span>
      <span class="prs-mobile-menu"><button type="button" class="prs-mobile-control month" ${String(attrs.monthMenu)} aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_048b624b01eed1","Choose month") ?? "Choose month")}" aria-expanded="${String(options.monthMenuOpen ? 'true' : 'false')}"><span>${String(esc(date.toLocaleDateString([], options.dayView ? { weekday:'short', month:'short', day:'numeric' } : { month:'short', year:'numeric' })))}</span><span class="tight" aria-hidden="true">${String(esc(date.toLocaleDateString([], options.dayView ? { month:'short', day:'numeric' } : { month:'short' })))}</span><i class="fas fa-chevron-down"></i></button><div class="prs-mobile-popover months" role="dialog"${options.monthMenuOpen ? '' : ' inert'} aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_c59e80991af608","Choose month and year") ?? "Choose month and year")}"><div class="prs-mobile-month-picker"><section aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_f9835510940421","Month") ?? "Month")}">${months.map((label, month) => `<button type="button" class="${month === pickerMonth ? 'active' : ''}" ${attrs.month}="${month}">${esc(label)}</button>`).join('')}</section><section aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_844068116c424b","Year") ?? "Year")}">${years.map((year) => `<button type="button" class="${year === pickerYear ? 'active' : ''}" ${attrs.year}="${year}">${esc(year)}</button>`).join('')}</section></div></div></span>
      <button type="button" class="prs-mobile-control today" ${String(attrs.today)} aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_c7c9d0d1ba2803","Go to today") ?? "Go to today")}"><span class="prs-mobile-today-date">${String(new Date().getDate())}</span></button>
      <button type="button" class="prs-mobile-control nav" ${String(attrs.nav)}="-1" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_bb31fd73cbfe3b","Previous") ?? "Previous")}"><i class="fas fa-chevron-left"></i></button><button type="button" class="prs-mobile-control nav" ${String(attrs.nav)}="1" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-schedule-view","m_5e03a7c216f500","Next") ?? "Next")}"><i class="fas fa-chevron-right"></i></button>${String(options.trailingHtml || '')}
    </div>`;
  }

  /* Month view: space left below the last week row so a row boundary exists
   * that shows a late row whole (see revealMonthDate). It is kept when the
   * same month re-renders and dropped once a reveal no longer needs it. */
  function monthRevealSpacer(surface){
    return Math.max(0, Number(surface?.querySelector?.('.prs-month')?.dataset.prsRevealSpacer || 0) || 0);
  }
  function setMonthRevealSpacer(surface, px){
    const month = surface?.querySelector?.('.prs-month');
    if (!month) return;
    const value = Math.max(0, Math.ceil(Number(px) || 0));
    if (value === monthRevealSpacer(surface)) return;
    month.style.paddingBottom = value ? `${value}px` : '';
    if (value) month.dataset.prsRevealSpacer = String(value);
    else delete month.dataset.prsRevealSpacer;
  }

  /* Month view: bring the whole week row holding `date` into view. The
   * scroll always lands on a row boundary just under the sticky weekday
   * header (never mid-row with the header over a row's date numbers): the
   * nearest boundary that shows the entire row (its dates, items and "+N
   * more"), or that row at the top when it is taller than the view. Near the
   * end of the month in a short view (no such boundary within the scroll
   * room) a spacer below the last row makes the nearest one reachable, so
   * the row is never cut off at the bottom. Nothing moves when the row
   * already shows entirely. Hosts often reveal before the pane has its
   * final size, so it settles again as the pane resizes, until the user
   * scrolls.
   * -> true when it scrolled. */
  function revealMonthDate(container, date = new Date()){
    const moved = revealMonthDateNow(container, date);
    settleMonthReveal(container, date);
    return moved;
  }
  function revealMonthDateNow(container, date){
    const surface = container?.querySelector?.('.prs-surface');
    if (!surface) return false;
    const key = typeof date === 'string' ? date.slice(0, 10) : dateKey(date);
    const cell = surface.querySelector(`.prs-day[data-prs-date="${cssEscape(key)}"]`);
    const week = cell?.closest?.('.prs-month-week');
    if (!week) return false;
    const surfaceRect = surface.getBoundingClientRect();
    const headBottom = surface.querySelector('.prs-month-head-row')?.getBoundingClientRect().bottom ?? surfaceRect.top;
    const visibleBottom = surfaceRect.top + surface.clientHeight;
    const rowRect = week.getBoundingClientRect();
    const fits = rowRect.height <= visibleBottom - headBottom + 1;
    const fullyShown = rowRect.top >= headBottom - 1 && (fits ? rowRect.bottom <= visibleBottom + 1 : rowRect.top <= headBottom + 1);
    const before = surface.scrollTop;
    const maxScroll = Math.max(0, surface.scrollHeight - surface.clientHeight);
    // The scroll room the rows alone give (without the spacer).
    const rowsMaxScroll = Math.max(0, maxScroll - monthRevealSpacer(surface));
    // scrollTop that puts each row's top right under the header.
    const rowTops = [0, ...Array.from(surface.querySelectorAll('.prs-month-week')).map((row) => Math.round(before + row.getBoundingClientRect().top - headBottom))]
      .filter((value) => value >= 0);
    // A pane that grew after an earlier reveal can leave the view mid-row
    // (the scroll clamps): that is settled again below.
    if (fullyShown && rowTops.some((value) => value <= maxScroll + 1 && Math.abs(value - before) <= 1)) return false;
    // The row's top right under the header.
    const wanted = Math.max(0, Math.round(before + rowRect.top - headBottom));
    let target = wanted;
    if (fits) {
      // The boundary nearest to where the view is that shows the row from
      // top to bottom; when none is within the rows' scroll room, the
      // lowest one (the least spacer).
      const needed = Math.ceil(before + rowRect.bottom - visibleBottom);
      const showing = rowTops.filter((value) => value >= needed - 1 && value <= wanted + 1);
      const reachable = showing.filter((value) => value <= rowsMaxScroll + 1)
        .sort((a, b) => Math.abs(a - before) - Math.abs(b - before));
      target = reachable.length ? reachable[0] : Math.min(wanted, ...showing);
    }
    setMonthRevealSpacer(surface, target - rowsMaxScroll);
    surface.scrollTop = target;
    return Math.abs(surface.scrollTop - before) > 0.5;
  }
  // Re-run the reveal on the next frames and whenever the pane resizes
  // shortly after (a docked/floating window or toolbar settling), until the
  // user touches the calendar.
  function settleMonthReveal(container, date){
    const surface = container?.querySelector?.('.prs-surface');
    if (!surface) return;
    surface.__prsMonthRevealSettle?.();
    let frame = 0;
    let timer = 0;
    let observer = null;
    const userInput = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    const stop = () => {
      if (surface.__prsMonthRevealSettle !== stop) return;
      surface.__prsMonthRevealSettle = null;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      observer?.disconnect();
      userInput.forEach((type) => surface.removeEventListener(type, stop, true));
    };
    const again = () => {
      if (surface.__prsMonthRevealSettle !== stop) return;
      if (!surface.isConnected) { stop(); return; }
      revealMonthDateNow(container, date);
    };
    surface.__prsMonthRevealSettle = stop;
    userInput.forEach((type) => surface.addEventListener(type, stop, { capture:true, passive:true }));
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(again); });
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(again);
      observer.observe(surface);
    }
    timer = setTimeout(stop, 1500);
  }

  /* ---- Phone event tray (FM-441) ----------------------------------------
   * On a calendar rendered with touchControls, the host's own event editor
   * or details panel is shown as a tray from the bottom of the screen
   * instead of a popover or a full-screen page. presentEventTray(panel, {
   * anchor, eventId, onClose }) turns the panel (already in the page) into
   * the tray, selects the event in the calendar (its resize bars show) and
   * scrolls the calendar, animated, so the event's bottom edge ends
   * EVENT_TRAY_GAP_PX above the tray. It returns false (and changes nothing)
   * when the event is not on a touch-controls calendar: hosts keep their
   * usual popover then. Removing the panel ends the selection; a host that
   * re-renders its panel in place presents the new one straight away (no
   * second slide-in). A tap on an empty spot of the calendar while a tray is
   * open calls onClose (or removes the panel). */
  function touchCalendarChip(anchor, eventId, doc){
    const inTouchCalendar = (node) => !!node?.closest?.('.prs-wrap.prs-touch-controls');
    const fromAnchor = anchor?.closest?.('.prs-work-chip[data-prs-event-id]');
    if (fromAnchor?.isConnected && inTouchCalendar(fromAnchor) && (!eventId || String(fromAnchor.dataset.prsEventId || '') === String(eventId))) return fromAnchor;
    // The anchor was replaced by a re-render (or is not a chip): find the
    // event's chip on the page.
    const id = clean(eventId || fromAnchor?.dataset?.prsEventId);
    if (!id || !doc?.querySelectorAll) return null;
    return [...doc.querySelectorAll(`.prs-wrap.prs-touch-controls .prs-work-chip[data-prs-event-id="${cssEscape(id)}"]`)]
      .find((chip) => !chip.matches('.live-preview,.preview,.drag-preview,.prs-month-day-peek-chip')) || null;
  }
  function touchCalendarContainer(node){
    return node?.closest?.('.prs-wrap.prs-touch-controls')?.parentElement || null;
  }
  function animateScrollTop(scroller, top, durationMs = EVENT_TRAY_SCROLL_MS){
    if (!scroller) return;
    if (scroller.__prsTrayScroll) cancelAnimationFrame(scroller.__prsTrayScroll);
    scroller.__prsTrayScroll = 0;
    const from = Number(scroller.scrollTop || 0);
    const to = Math.max(0, Math.min(Number(top) || 0, scroller.scrollHeight - scroller.clientHeight));
    const reduced = root.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    if (Math.abs(to - from) < 1 || reduced || durationMs <= 0) { scroller.scrollTop = to; return; }
    const startedAt = performance.now();
    // Any touch on the calendar takes the scroll back.
    const stop = () => {
      if (scroller.__prsTrayScroll) cancelAnimationFrame(scroller.__prsTrayScroll);
      scroller.__prsTrayScroll = 0;
      scroller.removeEventListener('pointerdown', stop, true);
    };
    scroller.addEventListener('pointerdown', stop, true);
    const step = (now) => {
      if (!scroller.isConnected) { stop(); return; }
      const t = Math.min(1, (now - startedAt) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      scroller.scrollTop = from + (to - from) * eased;
      if (t < 1) scroller.__prsTrayScroll = requestAnimationFrame(step);
      else stop();
    };
    scroller.__prsTrayScroll = requestAnimationFrame(step);
  }
  /* Scroll the calendar so the selected event clears the tray: its bottom
   * edge EVENT_TRAY_GAP_PX above the tray's top, without hiding its top
   * under the sticky day header (a tall event keeps its top in view). */
  // Top of the calendar's visible grid: below its sticky day header/band.
  function calendarVisibleTop(container){
    const surface = container?.querySelector('.prs-surface');
    if (!surface) return 0;
    const sticky = container.querySelector('.prs-all-day-grid') || container.querySelector('.prs-time-header-grid') || container.querySelector('.prs-month-head-row');
    return Math.max(surface.getBoundingClientRect().top, sticky ? sticky.getBoundingClientRect().bottom : -Infinity) + 4;
  }
  function revealSelectionAboveTray(container, { animate = true } = {}){
    const selection = container?.__prsTouchSelection;
    const tray = container?.__prsTray?.panel;
    const surface = container?.querySelector('.prs-surface');
    if (!selection?.eventId || !surface || !tray?.isConnected) return;
    const chips = [...container.querySelectorAll(`.prs-work-chip.prs-touch-selected[data-prs-event-id="${cssEscape(selection.eventId)}"]`)]
      .filter((chip) => !chip.closest('.prs-all-day-grid,.prs-time-header-grid,.prs-month-head-row'));
    if (!chips.length) return;
    const rect = chips.map((chip) => chip.getBoundingClientRect()).reduce((box, next) => ({ top:Math.min(box.top, next.top), bottom:Math.max(box.bottom, next.bottom) }));
    const trayTop = Number(container.__prsTray.top ?? tray.getBoundingClientRect().top);
    const visibleTop = calendarVisibleTop(container);
    let delta = rect.bottom - (trayTop - EVENT_TRAY_GAP_PX);
    if (delta > 0) delta = Math.min(delta, rect.top - visibleTop);
    else if (rect.top < visibleTop) delta = rect.top - visibleTop;
    else return;
    if (Math.abs(delta) < 1) return;
    const target = Number(surface.scrollTop || 0) + delta;
    if (animate) animateScrollTop(surface, target);
    else surface.scrollTop = Math.max(0, target);
  }
  function clearTouchSelection(container){
    if (!container) return;
    container.__prsTouchSelection = null;
    container.__prsTray = null;
    container.__prsApplyTouchSelection?.();
  }
  function watchEventTray(container, panel){
    // The whole document: the panel may also go with an ancestor (a closed
    // project window). Only while this tray is open.
    const scope = panel.ownerDocument?.body || panel.parentNode;
    if (!scope || panel.__prsTrayObserver || typeof MutationObserver !== 'function') return;
    const observer = new MutationObserver(() => {
      if (panel.isConnected) return;
      observer.disconnect();
      const tray = container.__prsTray;
      if (tray?.panel !== panel) return;
      tray.goneAt = Date.now();
      // A host that re-renders its panel presents the new one right away;
      // only a tray that stays gone ends the selection.
      setTimeout(() => { if (container.__prsTray === tray) clearTouchSelection(container); }, 60);
    });
    panel.__prsTrayObserver = observer;
    observer.observe(scope, { childList:true, subtree:true });
  }
  function presentEventTray(panel, { anchor = null, eventId = '', onClose = null } = {}){
    if (!panel?.isConnected) return false;
    const doc = panel.ownerDocument || document;
    const chip = touchCalendarChip(anchor, clean(eventId), doc);
    const container = touchCalendarContainer(chip);
    if (!chip || !container) return false;
    injectCss();
    const previous = container.__prsTray;
    // Re-rendered in place (same moment, or the previous one still shows).
    const reopened = !!previous && (previous.panel?.isConnected || !previous.goneAt || Date.now() - previous.goneAt < 600);
    if (previous?.panel && previous.panel !== panel && previous.panel.isConnected) previous.panel.remove();
    panel.classList.add('prs-event-tray');
    // Pulled down far enough by a finger (schedule-header.js, followFinger).
    panel.__prsTrayClose = () => dismissEventTray(container);
    // The tray is as tall as its panel, up to the room the event needs below
    // the sticky day header (its height, up to two rows, and the gap), so a
    // phone with the room shows the whole editor without scrolling (GP-145);
    // on a short screen it is shorter and scrolls inside.
    const view = doc.defaultView || root;
    const chipHeight = Math.min(96, Math.max(24, chip.getBoundingClientRect().height));
    const roomForTray = Math.floor(Number(view.innerHeight || 0) - calendarVisibleTop(container) - chipHeight - EVENT_TRAY_GAP_PX - 6);
    if (roomForTray > 0) panel.style.setProperty('max-height', `${Math.max(180, roomForTray)}px`, 'important');
    // Measured before the slide-in starts (a transform would move it).
    const trayTop = panel.getBoundingClientRect().top;
    const surface = container.querySelector('.prs-surface');
    const space = surface ? Math.max(0, Math.ceil(surface.getBoundingClientRect().bottom - trayTop + EVENT_TRAY_GAP_PX)) : 0;
    if (!reopened) {
      panel.classList.add('prs-event-tray-enter');
      const settle = () => panel.classList.remove('prs-event-tray-enter');
      panel.addEventListener('animationend', settle, { once:true });
      setTimeout(settle, 450);
    }
    container.__prsTray = { panel, onClose:typeof onClose === 'function' ? onClose : null, goneAt:0, top:trayTop };
    container.__prsTouchSelection = { eventId:String(chip.dataset.prsEventId || eventId || ''), space };
    container.__prsApplyTouchSelection?.();
    revealSelectionAboveTray(container, { animate:true });
    watchEventTray(container, panel);
    return true;
  }
  function dismissEventTray(container){
    const tray = container?.__prsTray;
    if (!tray) return false;
    if (tray.onClose) {
      try { tray.onClose(); } catch (error) { console.warn('Schedule tray close failed.', error); }
    } else tray.panel?.remove?.();
    if (container.__prsTray === tray && !tray.panel?.isConnected) clearTouchSelection(container);
    return true;
  }
  function readTouchSlotHeight(){
    try {
      const stored = Number(root.localStorage?.getItem(TOUCH_SLOT_HEIGHT_KEY));
      if (Number.isFinite(stored) && stored > 0) return Math.max(TOUCH_SLOT_HEIGHT_MIN_PX, Math.min(TOUCH_SLOT_HEIGHT_MAX_PX, stored));
    } catch (error) {}
    return TOUCH_SLOT_HEIGHT_DEFAULT_PX;
  }
  function writeTouchSlotHeight(value){
    try { root.localStorage?.setItem(TOUCH_SLOT_HEIGHT_KEY, String(Math.round(value * 10) / 10)); } catch (error) {}
  }

  /* Rows leaving and arriving (GP-645): a host about to redraw with fewer or more rows (Sales or Production turned off
   * or on) calls animateRowChange(getContainer, redraw, { units }). Units are matched by key across the redraw: the
   * ones that stay slide from where they were (and a grown one unrolls to its new height), ones that went fade and fold
   * away where they were, new ones fade in. Only transform, opacity and clip-path animate, for a third of a second,
   * and nothing moves with reduced motion. By default the units are a Timeline's rows (one per lane); a host passes
   * units(container) => { content, units:[{ key, node }] } for its own blocks (Scheduling's Routing panes). */
  const ROW_MOTION_MS = 320;
  const ROW_MOTION_EASE = 'cubic-bezier(.2,.8,.2,1)';
  function ganttMotionUnits(container){
    const body = container?.querySelector('.psv-gantt-body');
    if (!body) return null;
    let previous = '';
    const seen = new Map();
    const units = [...body.children].filter((node) => node.classList.contains('psv-gantt-row')).map((row) => {
      const lane = row.querySelector(':scope > [data-psv-gantt-lane]')?.dataset.psvGanttLane || '';
      // Unkeyed rows (a project's Add row) belong to the keyed row before them.
      let key = lane || `${previous}::${row.className.trim().replace(/\s+/g, '.')}`;
      const count = seen.get(key) || 0;
      seen.set(key, count + 1);
      if (count) key = `${key}#${count}`;
      if (lane) previous = lane;
      return { key, node:row };
    });
    return { content:body, units };
  }
  function measureMotionUnits(found){
    if (!found?.content) return null;
    const origin = found.content.getBoundingClientRect();
    const units = new Map();
    (found.units || []).forEach(({ key, node }) => {
      if (!key || !node || units.has(key)) return;
      const rect = node.getBoundingClientRect();
      if (!rect.width && !rect.height) return;
      units.set(key, { node, left:rect.left - origin.left + found.content.scrollLeft, top:rect.top - origin.top + found.content.scrollTop, width:rect.width, height:rect.height, background:getComputedStyle(node).backgroundColor });
    });
    return { content:found.content, units };
  }
  function animateRowChange(getContainer, redraw, options = {}){
    const container = () => (typeof getContainer === 'function' ? getContainer() : getContainer);
    const collect = typeof options.units === 'function' ? options.units : ganttMotionUnits;
    const reduced = root.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    const canAnimate = !reduced && typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';
    const before = canAnimate ? measureMotionUnits(collect(container())) : null;
    redraw?.();
    if (!before) return;
    const after = measureMotionUnits(collect(container()));
    if (!after) return;
    const timing = (delay = 0) => ({ duration:ROW_MOTION_MS, delay, easing:ROW_MOTION_EASE, fill:'backwards' });
    after.units.forEach((unit, key) => {
      const old = before.units.get(key);
      if (!old) {
        // New: fades in once the others have started to make room.
        unit.node.animate([{ opacity:0, transform:'translateY(-6px)' }, { opacity:1, transform:'none' }], timing(90));
        return;
      }
      // Stays: slides from where it was; grown taller, it unrolls from its old height.
      const dx = Math.round(old.left - unit.left), dy = Math.round(old.top - unit.top);
      const grown = Math.round(unit.height - old.height);
      if (!dx && !dy && grown < 2) return;
      const from = { transform:dx || dy ? `translate(${dx}px,${dy}px)` : 'none' };
      const to = { transform:'none' };
      if (grown >= 2) { from.clipPath = `inset(0 0 ${grown}px 0)`; to.clipPath = 'inset(0 0 0 0)'; }
      unit.node.animate([from, to], timing());
    });
    // Gone: its last picture fades and folds where it was, over the redrawn view, then is removed.
    const ghosts = [];
    const host = after.content;
    const restorePosition = getComputedStyle(host).position === 'static' ? host.style.position : null;
    before.units.forEach((unit, key) => {
      if (after.units.has(key)) return;
      const ghost = unit.node.cloneNode(true);
      ghost.removeAttribute('id');
      ghost.querySelectorAll('[id]').forEach((child) => child.removeAttribute('id'));
      ghost.classList.add('psv-motion-ghost');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.setAttribute('inert', '');
      // Opaque, so the units sliding up into its place pass under it rather than through it.
      const fill = unit.background && !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(unit.background) ? unit.background : 'var(--fm-surface,#fff)';
      Object.assign(ghost.style, { position:'absolute', left:`${unit.left}px`, top:`${unit.top}px`, width:`${unit.width}px`, height:`${unit.height}px`, margin:'0', zIndex:'4', pointerEvents:'none', boxSizing:'border-box', background:fill });
      ghosts.push(ghost);
    });
    // The Timeline's link lines are drawn for the new rows: they come back once the rows have arrived.
    host.querySelectorAll(':scope > .psv-gantt-links').forEach((svg) => svg.animate([{ opacity:0 }, { opacity:1 }], { duration:160, delay:ROW_MOTION_MS, fill:'backwards' }));
    if (!ghosts.length) return;
    if (restorePosition !== null) host.style.position = 'relative';
    ghosts.forEach((ghost) => {
      host.appendChild(ghost);
      // Folds up from its bottom edge at the pace the units below slide up, fading as it goes.
      ghost.animate([{ opacity:1, clipPath:'inset(0 0 0 0)' }, { opacity:.2, clipPath:'inset(0 0 100% 0)' }], { duration:ROW_MOTION_MS, easing:ROW_MOTION_EASE, fill:'forwards' });
    });
    setTimeout(() => {
      ghosts.forEach((ghost) => ghost.remove());
      if (restorePosition !== null && host.isConnected) host.style.position = restorePosition;
    }, ROW_MOTION_MS);
  }

  root.PlatformScheduleView = {
    titleWithoutProject,
    itemDayCount,
    openDayCountMenu: openDaysMenu,
    // Phone event tray (see presentEventTray above).
    presentEventTray,
    dismissEventTray,
    previewPlacement,
    haptic: dropHaptic,
    mobileCalendarToolbarHtml,
    revealMonthDate,
    travelSegmentLayout,
    renderDailyTeam,
    renderProjectRangeScheduler,
    renderResourceDayScheduler,
    renderResourceTimeScheduler,
    renderGanttScheduler,
    // Host navigation for a rendered timeline: today(), page(±1),
    // scrollToTime(ms), visibleRange(), setZoom(pxPerDay), fit(), fitActive().
    ganttControls(container){ return container?.__psvGanttApi || null; },
    // A host that draws the zoom slider in its own header (showToolbar:false, GP-645) maps it with these (0..100).
    ganttZoomFromSlider,
    ganttSliderFromZoom,
    animateRowChange,
    monthWeekRowCount,
    layoutTimedOverlapEntries,
    timedOverlapColumnGeometry,
    dailyEventSlotPlacement,
    packPreviewLaneSegments,
    prioritizePrimaryPlacementDraft,
    isMaterialDeliveryEvent,
    eventIsLocked,
    materialDeliveryIsOrdered,
    installPointerSmartScroll,
    installWheelHorizontalScroll,
    updateDraft,
    clearTravelCache(){ travelCache.clear(); },
    // Who is on each event and its warnings, from the assignee roster (see roster above).
    roster,
  };
})();
