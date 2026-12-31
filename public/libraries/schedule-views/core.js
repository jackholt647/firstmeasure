/* public/libraries/schedule-views/core.js
 * Views of a schedule that any app can mount: Team (a row per person or crew) and Jobs (a row per job).
 * docs/architecture/schedule-views.md is the contract; this file is the registry and what every view shares.
 *
 *   FirstMateScheduleViews.define('team', { ranges, defaultRange, mount(el, ctx), ... })   a view, in its own file
 *   FirstMateScheduleViews.load('team')  -> Promise<definition>                            its file, once
 *   FirstMateScheduleViews.mount('team', el, { source, state, date, ... }) -> handle       in an app, a widget, a chat
 *
 * A view never reads or writes schedule data itself: it asks its `source` (the Scheduling tab, or the network source in
 * source.js for widgets), so what a move means, who may do it and how it is undone are the same everywhere.
 */
(function(){
  'use strict';
  if (window.FirstMateScheduleViews) return;
  const BASE = '/libraries/schedule-views/';
  const VERSION = '20261231-gp775e';
  // Each view's own files. A view loads when it is first shown.
  const FILES = {
    team:['team.css', 'team.js'],
    jobs:['jobs.css', 'jobs.js'],
    calendar:['calendar.css', 'calendar.js']
  };
  // What a view draws with that the portal has at start. A page of its own (a pop-out) loads it with the view.
  const NEEDS = {
    calendar:[
      ['../platform-scheduling/platform-scheduling.js', () => window.PlatformScheduling],
      ['../platform-schedule-view/platform-schedule-view.js', () => window.PlatformScheduleView]
    ]
  };
  const NS = 'schedule-views';
  const views = new Map();
  const loads = new Map();

  const T = (key, fallback, vars) => {
    const text = globalThis.PlatformLanguage?.text?.(NS, key, fallback, vars) ?? fallback;
    return vars ? String(text).replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? '') : text;
  };
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  const clean = (value) => String(value ?? '').trim();

  /* ---- Files ---- */
  function file(name){
    if (loads.has(name)) return loads.get(name);
    const url = `${BASE}${name}?v=${VERSION}`;
    const promise = new Promise((resolve, reject) => {
      const css = name.endsWith('.css');
      const node = document.createElement(css ? 'link' : 'script');
      if (css) { node.rel = 'stylesheet'; node.href = url; } else node.src = url;
      node.onload = () => resolve();
      node.onerror = () => { loads.delete(name); node.remove(); reject(new Error(`Could not load ${name}`)); };
      document.head.append(node);
    });
    loads.set(name, promise);
    return promise;
  }
  function define(id, definition){ views.set(id, { id, ranges:[], ...definition }); }
  const get = (id) => views.get(id) || null;
  async function load(id){
    if (!FILES[id]) throw new Error(`Unknown schedule view: ${id}`);
    for (const [name, ready] of NEEDS[id] || []) if (!ready()) await file(name);
    await Promise.all([file('core.css'), ...FILES[id].map(file)]);
    return views.get(id);
  }

  /* ---- Days, in the company's time zone (platform-scheduling/company-time.js) ---- */
  const CompanyDate = () => window.FirstMateCompanyTime?.Date || globalThis.Date;
  const date = (value) => { const D = CompanyDate(); const made = value === undefined ? new D() : new D(value); return Number.isNaN(made.getTime()) ? null : made; };
  const startOfDay = (value) => { const day = date(value); day?.setHours(0, 0, 0, 0); return day; };
  const addDays = (value, days) => { const day = date(value); day.setDate(day.getDate() + days); return day; };
  const weekStart = (value) => { const day = startOfDay(value); day.setDate(day.getDate() - day.getDay()); return day; };
  const pad = (number) => String(number).padStart(2, '0');
  const dayKey = (value) => { const day = date(value); return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`; };
  const fromKey = (key) => { const [y, m, d] = String(key).split('-').map(Number); const D = CompanyDate(); return new D(y, (m || 1) - 1, d || 1); };
  // Whole days from a to b; a day the clocks change still counts as one.
  const daysBetween = (a, b) => Math.round((startOfDay(b) - startOfDay(a)) / 86400000);
  const sameDay = (a, b) => dayKey(a) === dayKey(b);
  const locale = () => globalThis.PlatformLanguage?.formatLocale?.() || undefined;
  const format = (value, options) => date(value).toLocaleDateString(locale(), options);
  const time = (value) => date(value).toLocaleTimeString(locale(), { hour:'numeric', minute:'2-digit' });

  /* The colour of an item that has none of its own, the same in every view (PlatformScheduling.eventPresentation's). */
  const KIND_COLOR = { visit:'#16a34a', job:'#2563eb', equipment:'#2563eb', delivery:'#0f766e', other:'#64748b' };
  const colorOf = (item) => (/^#[0-9a-f]{3,8}$/i.test(item.color || '') ? item.color : KIND_COLOR[item.kind] || KIND_COLOR.other);

  /* A range is how much time a view shows. `days` from its first day, which is the day looked at, or the start of its
   * week. A view names the ranges it offers; the same ids mean the same span in every view. */
  const RANGES = {
    day:{ days:1, label:() => T('range_day', 'Day'), short:() => T('range_day_short', 'D') },
    '3day':{ days:3, label:() => T('range_3day', '3 Day'), short:() => T('range_3day_short', '3D') },
    '4day':{ days:4, label:() => T('range_4day', '4 Day'), short:() => T('range_4day_short', '4D') },
    week:{ days:7, week:true, label:() => T('range_week', 'Week'), short:() => T('range_week_short', 'W') },
    '2week':{ days:14, week:true, label:() => T('range_2week', '2 Weeks'), short:() => T('range_2week_short', '2W') },
    '6week':{ days:42, week:true, label:() => T('range_6week', '6 Weeks'), short:() => T('range_6week_short', '6W') },
    month:{ days:42, week:true, label:() => T('range_month', 'Month'), short:() => T('range_month_short', 'M') },
    quarter:{ days:91, week:true, label:() => T('range_quarter', '3 Months'), short:() => T('range_quarter_short', '3M') }
  };
  function period(range, value){
    const spec = RANGES[range] || RANGES.week;
    const from = spec.week ? weekStart(value) : startOfDay(value);
    return { from, until:addDays(from, spec.days), days:spec.days };
  }
  const step = (range, value, delta) => addDays(value, delta * (RANGES[range] || RANGES.week).days);
  function periodTitle(range, value){
    const { from, until, days } = period(range, value);
    if (days === 1) return format(from, { weekday:'short', month:'short', day:'numeric', year:'numeric' });
    return `${format(from, { month:'short', day:'numeric' })} - ${format(addDays(until, -1), { month:'short', day:'numeric', year:'numeric' })}`;
  }

  /* ---- Motion: one set of timings, the same coming and going. Every helper is a no-op for reduced motion. ---- */
  const EASE = 'cubic-bezier(.4,0,.2,1)';
  const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const run = (node, frames, options = {}) => {
    if (!node?.animate || still()) return Promise.resolve();
    return node.animate(frames, { duration:200, easing:EASE, ...options }).finished.catch(() => {});
  };
  const KINDS = {
    fade:[{ opacity:0 }, { opacity:1 }],
    pop:[{ opacity:0, transform:'translateY(-4px) scale(.98)' }, { opacity:1, transform:'none' }],
    chip:[{ opacity:0, transform:'scale(.92)' }, { opacity:1, transform:'none' }]
  };
  const motion = {
    ease:EASE,
    still,
    run,
    enter:(node, kind = 'fade') => run(node, KINDS[kind]),
    /** Plays the entrance backwards, then removes the node. */
    leave:async (node, kind = 'fade') => { if (!node?.isConnected) return; node.style.pointerEvents = 'none'; await run(node, [...KINDS[kind]].reverse(), { duration:160, fill:'forwards' }); node.remove(); },
    /** Opens or closes a block by its height; `shown` is the state to reach. */
    async height(node, shown){
      if (!node) return;
      if (shown) node.hidden = false;
      const full = `${node.scrollHeight}px`;
      const frames = [{ height:'0px', opacity:0 }, { height:full, opacity:1 }];
      node.style.overflow = 'hidden';
      await run(node, shown ? frames : frames.reverse(), { duration:220 });
      node.style.overflow = '';
      if (!shown) node.hidden = true;
    },
    /** Runs `change` and glides every `[data-key]` under root from where it was to where it is; new ones fade in. A
     * removed one fades out over its old place. Rows and chips move together because each moves by its own offset. */
    flip(root, change, { selector = '[data-key]' } = {}){
      if (!root || still()) { change(); return; }
      const rects = (list) => new Map(list.map((node) => [node.dataset.key, { node, box:node.getBoundingClientRect() }]));
      const before = rects([...root.querySelectorAll(selector)]);
      change();
      const after = rects([...root.querySelectorAll(selector)]);
      const view = root.getBoundingClientRect();
      const seen = (box) => box.bottom > view.top && box.top < view.bottom && box.right > view.left && box.left < view.right;
      const moves = [];
      after.forEach(({ node, box }, key) => {
        const old = before.get(key)?.box;
        if (!old) { if (seen(box)) moves.push([node, KINDS.fade]); return; }
        const dx = old.left - box.left, dy = old.top - box.top;
        if ((Math.abs(dx) < 1 && Math.abs(dy) < 1) || !(seen(old) || seen(box))) return;
        moves.push([node, [{ translate:`${dx}px ${dy}px` }, { translate:'0 0' }], key]);
      });
      // A moved node inside a moved node would travel twice: its parent's offset is taken off.
      const offsets = new Map(moves.filter((move) => move[2]).map(([node, frames]) => [node, frames[0].translate.split(' ').map(parseFloat)]));
      moves.forEach(([node, frames]) => {
        let parent = node.parentElement?.closest(selector);
        while (parent && parent !== root && !offsets.has(parent)) parent = parent.parentElement?.closest(selector);
        const own = offsets.get(node), above = parent && offsets.get(parent);
        if (own && above) {
          const dx = own[0] - above[0], dy = own[1] - above[1];
          if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
          run(node, [{ translate:`${dx}px ${dy}px` }, { translate:'0 0' }], { duration:240 });
        } else run(node, frames, { duration:240 });
      });
    }
  };

  /* ---- Dragging: one gesture for every view. Mouse and pen drag at once; a finger holds first, so it can scroll. ----
   * drag(event, { ghost, start(), move(point), drop(point), cancel(), scroller }) starts from a pointerdown. */
  function drag(down, options = {}){
    if (down.button) return;
    const touch = down.pointerType === 'touch';
    const origin = { x:down.clientX, y:down.clientY };
    let point = { ...origin }, active = false, ghost = null, hold = 0, frame = 0;
    const begin = () => {
      active = true;
      document.documentElement.classList.add('fsv-dragging');
      if (options.ghost) {
        ghost = typeof options.ghost === 'function' ? options.ghost() : options.ghost;
        ghost.classList.add('fsv-ghost');
        ghost.classList.toggle('is-touch', touch);
        ghost.setAttribute('aria-hidden', 'true');
        document.body.append(ghost);
      }
      if (touch) { try { navigator.vibrate?.(8); } catch (_) {} }
      options.start?.(point);
      follow();
      frame = requestAnimationFrame(scroll);
    };
    const follow = () => { if (ghost) ghost.style.translate = `${Math.round(point.x)}px ${Math.round(point.y)}px`; };
    // Near an edge the view scrolls on under the pointer, once it has moved that way: a thing picked up beside an edge stays put.
    const scroll = () => {
      if (!active) return;
      const area = options.scroller;
      if (area) {
        const box = area.getBoundingClientRect(), EDGE = 44;
        const pull = (at, low, high) => (at < low + EDGE ? at - low - EDGE : at > high - EDGE ? at - high + EDGE : 0) / 4;
        const toward = (by, moved) => (by * moved > 0 && Math.abs(moved) > 4 ? by : 0);
        const dx = toward(pull(point.x, box.left, box.right), point.x - origin.x), dy = toward(pull(point.y, box.top, box.bottom), point.y - origin.y);
        const inside = point.x > box.left && point.x < box.right && point.y > box.top && point.y < box.bottom;
        if (inside && (dx || dy)) { area.scrollBy(dx, dy); options.move?.(point); }
      }
      frame = requestAnimationFrame(scroll);
    };
    const move = (event) => {
      if (event.pointerId !== down.pointerId) return;
      point = { x:event.clientX, y:event.clientY };
      const far = Math.hypot(point.x - origin.x, point.y - origin.y);
      if (!active) {
        if (touch) { if (far > 10) end(null); return; }
        if (far < 5) return;
        begin();
      }
      follow();
      options.move?.(point);
    };
    const end = (event) => {
      if (event && event.type !== 'keydown' && event.pointerId !== down.pointerId) return;
      if (event?.type === 'keydown') { if (event.key !== 'Escape') return; if (active) { event.preventDefault(); event.stopPropagation(); } }
      clearTimeout(hold);
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', end, true);
      window.removeEventListener('pointercancel', end, true);
      window.removeEventListener('keydown', end, true);
      document.removeEventListener('touchmove', holdStill, { capture:true });
      if (!active) return;
      active = false;
      document.documentElement.classList.remove('fsv-dragging');
      // The click that ends a drag opens nothing.
      const swallow = (click) => { click.preventDefault(); click.stopImmediatePropagation(); };
      window.addEventListener('click', swallow, { capture:true, once:true });
      setTimeout(() => window.removeEventListener('click', swallow, { capture:true }), 60);
      if (event?.type === 'pointerup') { ghost?.remove(); options.drop?.(point); }
      else { if (ghost) motion.leave(ghost, 'chip'); options.cancel?.(); }
    };
    const holdStill = (event) => { if (active) event.preventDefault(); };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', end, true);
    window.addEventListener('pointercancel', end, true);
    window.addEventListener('keydown', end, true);
    if (touch) {
      document.addEventListener('touchmove', holdStill, { capture:true, passive:false });
      hold = setTimeout(begin, 320);
    }
  }

  /* Two of one assignee's things at the same time: a Set of item ids. What is over or finished is in nobody's way. */
  function doubleBooked(items = []){
    const ids = new Set(), byLane = new Map();
    items.forEach((item) => { if (item.start && !item.done && item.finished !== true) item.assignees.forEach(({ key }) => { if (!byLane.has(key)) byLane.set(key, []); byLane.get(key).push(item); }); });
    // An item never overlaps its own parent or the items under it.
    const family = (a, b) => a.parent_id === b.id || b.parent_id === a.id || (!!a.parent_id && a.parent_id === b.parent_id && a.all_day !== b.all_day);
    byLane.forEach((list) => {
      list.sort((a, b) => a.start - b.start);
      list.forEach((item, index) => {
        for (let at = index + 1; at < list.length && list[at].start < item.end; at += 1) if (!family(item, list[at])) { ids.add(item.id); ids.add(list[at].id); }
      });
    });
    return ids;
  }

  /* ---- A lane's colour: its own when it has one, else one of these, all dark enough for white numbers. Both sources give
   * their lanes through this, so a crew is one colour in every view. A colour is used twice only when all are taken. ---- */
  const TONES = [
    ['#b43368', '#ba3728', '#9e5806', '#846807', '#63750b', '#00823a', '#0a7d6e', '#087988', '#0c73a9', '#4760cd', '#7d4dbe', '#9f3e99'],
    ['#772934', '#762f06', '#614004', '#4f4a05', '#2b5409', '#05553c', '#075353', '#045066', '#164781', '#433c80', '#5d3270', '#6f2b55']
  ];
  function colored(lanes){
    const used = new Map(), found = new Map(), size = TONES[0].length;
    const own = (lane) => /^#[0-9a-f]{6}$/i.test(lane.color || ''), idle = (lane) => (lane.works?.sales || lane.works?.production ? 0 : 1);
    // Whoever takes work first, then by key: the same company gives the same colours whatever order it was read in.
    lanes.filter((lane) => !own(lane) && lane.kind !== 'equipment').sort((a, b) => idle(a) - idle(b) || (a.key < b.key ? -1 : 1)).forEach((lane) => {
      let at = 0;
      for (const char of String(lane.key)) at = (at * 31 + char.charCodeAt(0)) % size;
      const ring = TONES.flatMap((tones) => tones.map((_, step) => tones[(at + step * 5) % size]));
      const color = ring.reduce((best, tone) => ((used.get(tone) || 0) < (used.get(best) || 0) ? tone : best));
      used.set(color, (used.get(color) || 0) + 1);
      found.set(lane.key, color);
    });
    return lanes.map((lane) => (found.has(lane.key) ? { ...lane, color:found.get(lane.key) } : lane));
  }

  /* ---- The forecast (forecast.js): nothing is loaded or asked for a company without the switch `weather.forecast`. ---- */
  function sky({ orgId, changed }){
    let reader = null, loading = null;
    const on = () => { const has = window.Portal?.appFlags?.has || window.PlatformAPI?.appFlags?.has; return typeof has === 'function' && has('weather', 'forecast') === true; };
    const get = () => {
      if (!on()) return null;
      if (!reader) loading ||= file('forecast.js').then(() => { reader = window.FirstMateScheduleViews.skyReader({ orgId, changed }); changed?.(); }).catch(() => {});
      return reader;
    };
    return {
      on,
      /** Changes when there is something else to ask or draw: a view that skips what did not change compares it. */
      get version(){ return reader ? 1 + reader.version : 0; },
      at:(item, day) => get()?.at(item, day) || null,
      day:(items, day) => get()?.day(items, day) || null,
      html:(value, density, options) => (value && reader ? reader.html(value, density, options) : ''),
      stops:(item) => get()?.stops(item) || [],
      warning:(value) => (value && get()?.warning(value)) || '',
      destroy(){ reader?.destroy(); reader = null; }
    };
  }

  /* ---- Mounting ---- */
  /* options: { source, date, range, state, onChange(patch), onHeader() }. The host keeps date, range and state (the
   * view's own settings, plain data a saved view can hold) and draws the header from the handle's `header()`. */
  function mount(id, host, options = {}){
    const definition = views.get(id);
    if (!definition) throw new Error(`Schedule view ${id} is not loaded`);
    const ranges = definition.ranges;
    const shown = {
      date:startOfDay(options.date) || startOfDay(),
      range:ranges.includes(options.range) ? options.range : definition.defaultRange || ranges[0] || 'week',
      state:{ ...(definition.defaults || {}), ...(options.state || {}) }
    };
    // The view draws in an element of its own: a host that patches its markup finds its own element as it left it.
    const el = document.createElement('div');
    el.className = `fsv fsv-${id}`;
    host.style.height ||= '100%';
    host.style.minHeight ||= '0';
    host.replaceChildren(el);
    let view = null, alive = true, narrow = 0;
    const ctx = {
      id,
      source:options.source,
      T, esc,
      date:() => shown.date,
      range:() => shown.range,
      state:() => shown.state,
      period:() => (definition.period ? definition.period(shown) : period(shown.range, shown.date)),
      /** Changes what is shown; the host remembers it (and puts the date in the link). `how.quiet`: a scroll moved it,
       * so Back does not have to walk through every stop. */
      set(patch = {}, how = {}){ handle.set(patch); options.onChange?.(patch, how); },
      /** The view's header buttons changed (something to apply, a count). */
      headerChanged:() => options.onHeader?.(),
      phone:() => (options.phone ? options.phone() : el.clientWidth < 600)
    };
    const handle = {
      id,
      element:el,
      get date(){ return shown.date; },
      get range(){ return shown.range; },
      get state(){ return shown.state; },
      /** The days shown: { from, until, days }. */
      period:() => ctx.period(),
      set(patch = {}, how = {}){
        const before = `${dayKey(shown.date)}|${shown.range}`;
        if (patch.date) shown.date = startOfDay(patch.date);
        if (patch.range && ranges.includes(patch.range)) shown.range = patch.range;
        if (patch.state) shown.state = { ...shown.state, ...patch.state };
        if (alive) view?.update?.({ reason:'set', moved:before !== `${dayKey(shown.date)}|${shown.range}`, direction:how.direction || 0 });
      },
      /** New data in the source: patch what differs, keep scroll, focus and open menus. */
      update:(reason = 'data') => { if (alive) view?.update?.({ reason }); },
      step:(delta) => (definition.step ? definition.step(shown, delta) : step(shown.range, shown.date, delta)),
      title:() => view?.title?.() || definition.title?.(shown) || periodTitle(shown.range, shown.date),
      /** { actions:[{ id, label, icon, on, primary, busy, title, run }], options:[{ title, radio, items:[{ label, icon, on, run }] }] } */
      header:() => view?.header?.() || { actions:[], options:[] },
      // `offered`: the ranges that fit this width; the one shown is always among them.
      ranges:() => ranges.filter((name) => name === shown.range || !definition.offered || definition.offered(name, ctx.phone())).map((name) => ({ id:name, label:RANGES[name].label(), short:RANGES[name].short(), active:name === shown.range })),
      /** Where a thing dragged over the page would land: { start, all_day, assignee } or null. `show` draws the target. */
      target:(point, item, show = true) => (alive ? view?.target?.(point, item, show) || null : null),
      clearTarget:() => view?.clearTarget?.(),
      element_for:(itemId) => el.querySelector(`[data-item="${window.CSS?.escape ? CSS.escape(itemId) : itemId}"]`),
      reveal:(itemId) => view?.reveal?.(itemId),
      destroy(){ if (!alive) return; alive = false; resize?.disconnect(); unsubscribe?.(); view?.destroy?.(); el.remove(); }
    };
    view = definition.mount(el, ctx);
    narrow = Math.round(el.clientWidth);
    const unsubscribe = options.source?.subscribe?.(() => handle.update());
    // Layout follows the view's own width (a widget, a docked assistant), never the window's.
    const resize = window.ResizeObserver ? new ResizeObserver(() => {
      const width = Math.round(el.clientWidth);
      if (!width || width === narrow) return;
      narrow = width;
      requestAnimationFrame(() => { if (alive) view?.resize?.(width); });
    }) : null;
    resize?.observe(el);
    return handle;
  }

  window.FirstMateScheduleViews = {
    define, get, load, mount, file, has:(id) => !!FILES[id], ids:() => Object.keys(FILES),
    T, esc, clean, motion, drag, doubleBooked, colored, sky, colorOf, RANGES, period, periodTitle, step,
    days:{ date, startOfDay, addDays, weekStart, dayKey, fromKey, between:daysBetween, same:sameDay, format, time }
  };
})();
