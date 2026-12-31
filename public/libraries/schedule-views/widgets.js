/* public/libraries/schedule-views/widgets.js
 * The schedule as widgets (docs/architecture/schedule-views.md "Widgets"): the schedule itself as a calendar, a row per person
 * or a row per job; one person's next visits; and what waits to be scheduled. They draw with the schedule views and read and
 * save through source.js, so they need none of the Scheduling app and do what it does. platform-widgets/schedule-widgets.js
 * loads this file and gives each its place in a dashboard, a chat or a project.
 *
 *   FirstMateScheduleWidgets.view(root, { orgId, config, state, context })  -> { refresh, setVisible, state, destroy }
 */
(function(){
  'use strict';
  const Views = window.FirstMateScheduleViews;
  if (!Views?.source || window.FirstMateScheduleWidgets) return;
  const { T, esc, clean, days, motion } = Views;
  const Header = () => window.PlatformScheduleHeader;
  const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
  // The names a widget's `layout` has, and the view each one is.
  const LAYOUTS = {
    calendar:{ view:'calendar', icon:'fa-calendar-days', label:() => T('layout_calendar', 'Calendar') },
    team:{ view:'team', icon:'fa-user-group', label:() => T('layout_team', 'Team') },
    timeline:{ view:'jobs', icon:'fa-chart-gantt', label:() => T('layout_timeline', 'Timeline') }
  };
  // Below this width the header keeps the title, ‹ Today › and one menu.
  const FOLD = 640;
  const icon = (name, more = '') => `<i class="fas ${esc(name)}${more}" aria-hidden="true"></i>`;
  const queryOf = (config, names) => Object.fromEntries(names.filter((name) => (Array.isArray(config[name]) ? config[name].length : clean(config[name]))).map((name) => [name, config[name]]));
  const note = (root, glyph, words) => { const next = `<div class="fsw-note">${icon(glyph)}<span>${esc(words)}</span></div>`; if (root.innerHTML !== next) root.innerHTML = next; };
  /* What a widget says while it has nothing to draw: reading, could not be read, or `empty`. */
  function said(root, source, empty, range){
    const { loading, error } = source.status(range);
    if (loading) note(root, 'fa-spinner fa-spin', T('loading', 'Loading…'));
    else if (error) note(root, 'fa-triangle-exclamation', clean(error.message) || T('source_failed', 'The schedule could not be loaded'));
    else note(root, empty.icon, empty.text);
  }

  /* The schedule views on the page, for what is dragged or picked in another widget. */
  const shown = new Set();
  const inView = (node) => { const box = node.getBoundingClientRect(); return box.width > 0 && box.bottom > 0 && box.top < window.innerHeight; };

  /* ---- The schedule ---- */
  /* `own` is a host that chooses the layout and gives the source (a saved view, view-kind.js): { source, changed({ range, state }) }. */
  function view(root, { orgId, config, state = {}, context = {}, own = null }){
    root.innerHTML = '<div class="fsw fsw-view"><div class="fsw-head"></div><div class="fsw-body"></div></div>';
    // A conversation gives a widget no height of its own.
    root.toggleAttribute('data-fsw-tall', context.surface === 'assistant');
    root.closest('.fm-widget-presentation')?.toggleAttribute('data-whole', true);
    const box = root.firstElementChild, head = box.firstElementChild, body = box.lastElementChild, id = `fsw${Math.random().toString(36).slice(2, 8)}`;
    // What a person chose here wins until the widget's own settings change.
    let layout = LAYOUTS[state.layout] ? state.layout : LAYOUTS[config.layout] ? config.layout : 'calendar';
    const kept = Object.fromEntries(Object.keys(LAYOUTS).map((name) => [name, { ...(state.views?.[name] || {}) }]));
    let date = DAY_KEY.test(config.date || '') ? days.fromKey(config.date) : days.startOfDay();
    let asked = JSON.stringify(config), source = null, handle = null, alive = true, turn = 0, markup = '', narrow = box.clientWidth < FOLD, off = null;
    // A host that has its own day (the day window) moves it itself.
    const hosted = () => !!context.day;
    // A week of days needs room to be read: a narrow calendar opens on three of them.
    const rangeOf = (name) => kept[name].range || (hosted() ? 'day' : clean(config.range)) || (name === 'calendar' && root.clientWidth > 0 && root.clientWidth < 480 ? '3day' : undefined);

    function drawHead(){
      if (!handle || !Header()) return;
      const { actions = [], options = [] } = handle.header(), ranges = hosted() ? [] : handle.ranges();
      const layouts = Object.entries(LAYOUTS).map(([name, entry]) => ({ id:name, label:entry.label(), icon:entry.icon, active:name === layout, on:name === layout, attrs:`data-fsw-layout="${name}"` }));
      const spans = ranges.map((range) => ({ ...range, on:range.active, attrs:`data-fsw-range="${range.id}"` }));
      const sections = [
        ...(narrow ? [...(own ? [] : [{ radio:true, items:layouts }]), ...(spans.length > 1 ? [{ radio:true, items:spans.map(({ label, on, attrs }) => ({ label, on, attrs })) }] : [])] : []),
        ...(narrow && actions.length ? [{ items:actions.map((action) => ({ label:action.label, icon:action.icon, on:!!action.on, attrs:`data-fsw-action="${esc(action.id)}"${action.disabled || action.busy ? ' disabled' : ''}` })) }] : []),
        ...options.map((section, at) => ({ ...section, items:section.items.map((item, position) => ({ ...item, attrs:`data-fsw-option="${at}:${position}"` })) }))
      ].filter((section) => section.items.length);
      const menu = sections.length ? Header().menuHtml({ key:`${id}-view`, icon:'fa-sliders', label:T('view_options', 'View options'), summary:T('view_options_short', 'View'), body:sections.map((section, at) => `${at && !section.title ? '<hr>' : ''}${Header().menuSectionHtml(section)}`).join('') }) : '';
      const buttons = narrow ? '' : actions.map((action) => `<button type="button" class="${action.primary ? 'psh-new' : 'psh-btn labelled'}" data-fsw-action="${esc(action.id)}" aria-label="${esc(action.title || action.label)}" title="${esc(action.title || action.label)}"${action.busy || action.disabled ? ' disabled' : ''}${action.on === undefined ? '' : ` aria-pressed="${!!action.on}"`}>${icon(action.busy ? 'fa-spinner fa-spin' : action.icon || 'fa-bolt')}<span class="${action.primary ? 'psh-new-label' : 'psh-label'}">${esc(action.label)}</span></button>`).join('');
      const next = Header().html({
        icon:false, title:hosted() ? '' : handle.title(), extraHtml:`${menu}${buttons}`,
        ...(hosted() ? {} : { nav:{ prev:'data-fsw-step="-1"', today:'data-fsw-step="0"', next:'data-fsw-step="1"' } }),
        ...(narrow ? {} : { views:spans.length > 1 ? spans : [], surfaces:own ? [] : layouts })
      });
      if (next === markup) return;
      markup = next;
      // The button just used keeps the keyboard.
      const active = head.contains(document.activeElement) ? [...document.activeElement.attributes].find((entry) => entry.name.startsWith('data-fsw-')) : null;
      head.innerHTML = next;
      if (active) head.querySelector(`[${active.name}="${CSS.escape(active.value)}"]`)?.focus({ preventScroll:true });
    }
    async function open(){
      const mine = ++turn, definition = LAYOUTS[layout].view;
      try { await Views.load(definition); }
      catch (error) { if (alive && mine === turn) note(body, 'fa-triangle-exclamation', clean(error.message)); return; }
      if (!alive || mine !== turn) return;
      handle?.destroy();
      const host = document.createElement('div');
      host.className = 'fsw-host';
      body.replaceChildren(host);
      handle = Views.mount(definition, host, {
        source, date, range:rangeOf(layout), state:kept[layout].state || {},
        onChange(patch){
          if (patch.date) date = days.startOfDay(patch.date);
          if (patch.range) kept[layout].range = patch.range;
          if (patch.state) kept[layout].state = { ...kept[layout].state, ...patch.state };
          if (patch.range || patch.state) tellHost();
          drawHead();
          if (source) covered();
        },
        onHeader(){ drawHead(); covered(); }
      });
      drawHead();
      covered();
      void motion.enter(host);
    }
    /* Over the view while its days are not here yet, or could not be read. Days that come at once are not announced. */
    let cover = null, slow = 0;
    const range = () => { const { from, until } = handle?.period() || {}; return { from, until }; };
    function covered(late = false){
      const { loading, error } = source.status(range());
      if (!loading && !error) { clearTimeout(slow); slow = 0; if (cover) { const old = cover; cover = null; void motion.leave(old); } return; }
      if (loading && !cover && !late && !source.status().loading) { slow ||= setTimeout(() => { slow = 0; if (alive) covered(true); }, 350); return; }
      if (!cover) { cover = document.createElement('div'); cover.className = 'fsw-cover'; body.append(cover); }
      else if (!cover.isConnected) body.append(cover);
      said(cover, source, { icon:'fa-calendar-days', text:'' }, range());
    }
    function connect(){
      off?.();
      if (own) { source = own.source; off = source.subscribe(() => { drawHead(); covered(); }); return; }
      // The day window opens an item its own way: it closes, with the editor on the schedule behind it.
      const host = context.day, open = host?.openItem && host.items ? (item) => { const own = host.items(days.dayKey(date)).find((entry) => String(entry.id) === item.id); if (own) host.openItem(own); return !!own; } : null;
      source = Views.source({ orgId, query:queryOf(config, ['who', 'kinds', 'type_ids', 'department_ids', 'project_id', 'text']), open });
      off = source.subscribe(() => { drawHead(); covered(); });
    }
    const tellHost = () => own?.changed?.({ range:kept[layout].range, state:kept[layout].state, layout });
    const size = () => context.onSize?.({ preferred:layout === 'calendar' ? 640 : 520, min:300 });
    function choose(name){ if (name === layout || !LAYOUTS[name]) return; layout = name; size(); void open(); }

    head.addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (!button || !handle) return;
      const { fswStep, fswRange, fswLayout, fswAction, fswOption } = button.dataset;
      if (fswStep !== undefined) {
        const delta = Number(fswStep), next = delta ? handle.step(delta) : days.startOfDay();
        const direction = delta || Math.sign(next - date);
        date = days.startOfDay(next);
        handle.set({ date }, { direction });
      } else if (fswRange) { kept[layout].range = fswRange; handle.set({ range:fswRange }); tellHost(); }
      else if (fswLayout) return choose(fswLayout);
      else if (fswAction) handle.header().actions?.find((action) => action.id === fswAction)?.run?.();
      else if (fswOption) { const [at, position] = fswOption.split(':').map(Number); handle.header().options?.[at]?.items?.[position]?.run?.(); }
      drawHead();
      covered();
    });
    const resize = new ResizeObserver(() => { const now = box.clientWidth < FOLD; if (box.clientWidth && now !== narrow) { narrow = now; drawHead(); } });
    resize.observe(box);
    connect();
    size();
    void open();

    const entry = { box, get source(){ return source; }, get handle(){ return handle; } };
    shown.add(entry);
    return {
      refresh(next = config, nextContext = context){
        context = nextContext;
        const now = JSON.stringify(next);
        if (now === asked) { size(); return own ? null : source.actions.reload(); }
        const before = JSON.parse(asked);
        asked = now; config = { ...next };
        const other = JSON.stringify({ ...before, layout:0, range:0, date:0 }) !== JSON.stringify({ ...config, layout:0, range:0, date:0 });
        if (before.date !== config.date) date = DAY_KEY.test(config.date || '') ? days.fromKey(config.date) : days.startOfDay();
        if (before.range !== config.range) Object.values(kept).forEach((one) => { delete one.range; });
        if (other) connect();
        if (before.layout !== config.layout && LAYOUTS[config.layout]) layout = config.layout;
        size();
        if (other || LAYOUTS[layout].view !== handle?.id) return open();
        handle.set({ date, range:rangeOf(layout) || handle.range }, { direction:Math.sign(date - handle.date) });
        covered();
        return drawHead();
      },
      setVisible(){},
      /** What a dashboard or a conversation keeps: how it was arranged here, never the date. */
      state:() => ({ layout, views:Object.fromEntries(Object.entries(kept).filter(([, one]) => one.range || one.state).map(([name, one]) => [name, { ...one }])) }),
      destroy(){ alive = false; turn += 1; clearTimeout(slow); shown.delete(entry); resize.disconnect(); off?.(); handle?.destroy(); root.replaceChildren(); }
    };
  }

  /* ---- A list that patches itself: rows by key, redrawn only where their markup changed ---- */
  function patchRows(list, rows){
    const known = new Map([...list.children].map((node) => [node.dataset.key, node]));
    const change = () => {
      let at = list.firstElementChild;
      for (const { key, html } of rows) {
        let node = known.get(key);
        if (!node || node.fswHtml !== html) {
          const made = document.createElement('div');
          made.innerHTML = html;
          const fresh = made.firstElementChild;
          fresh.dataset.key = key;
          fresh.fswHtml = html;
          if (node) { if (at === node) at = fresh; node.replaceWith(fresh); }
          node = fresh;
          if (!fresh.isConnected || fresh !== at) list.insertBefore(fresh, at);
        } else if (node !== at) list.insertBefore(node, at);
        known.delete(key);
        at = node.nextElementSibling;
      }
      known.forEach((node) => node.remove());
    };
    if (list.childElementCount) motion.flip(list, change); else change();
  }

  /* ---- One person's next visits ---- */
  const DAYS_AHEAD = 14, MOST = 30;
  function dayName(day){
    const away = days.between(days.startOfDay(), day);
    return away === 0 ? T('today', 'Today') : away === 1 ? T('tomorrow', 'Tomorrow') : days.format(day, { weekday:'long', month:'short', day:'numeric' });
  }
  const directions = (item) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(item.address || `${item.place.lat},${item.place.lng}`)}`;
  function today(root, { orgId, config, context = {} }){
    root.innerHTML = '<div class="fsw fsw-list"><div class="fsw-rows"></div></div>';
    const list = root.querySelector('.fsw-rows');
    let source = null, off = null, asked = JSON.stringify(config), items = [], size = '';
    const say = document.createElement('div');
    say.className = 'fsw-said';
    function draw(){
      const now = days.date(), from = days.startOfDay(now), until = days.addDays(from, DAYS_AHEAD);
      const all = source.items({ from, until }).filter((item) => !item.cancelled && !item.done && (item.end || item.start) > now);
      items = all.slice(0, MOST);
      const rows = [];
      let day = '';
      for (const item of items) {
        const start = item.start < from ? from : item.start, key = days.dayKey(start), on = item.start <= now && !item.all_day;
        if (key !== day) { day = key; rows.push({ key:`day:${key}`, html:`<div class="fsw-day">${esc(dayName(start))}</div>` }); }
        const name = item.project_title || item.title, about = [item.title !== name ? item.title : '', item.address !== name ? item.address : ''].filter(Boolean).join(' · ');
        const when = item.all_day ? T('all_day', 'All day') : days.time(item.start);
        rows.push({ key:item.id, html:`<div class="fsw-row"><button type="button" class="fsw-open" data-open="${esc(item.id)}" title="${esc([name, about].filter(Boolean).join('\n'))}"><span class="fsw-when${on ? ' is-now' : ''}">${esc(on ? T('now', 'Now') : when)}</span><i class="fsw-bar" style="--c:${esc(item.color || 'var(--primary,#d93025)')}" aria-hidden="true"></i><span class="fsw-text"><strong>${esc(name)}</strong>${about ? `<small>${esc(about)}</small>` : ''}</span></button>${item.address || item.place ? `<a class="fsw-go" href="${esc(directions(item))}" target="_blank" rel="noopener" aria-label="${esc(T('directions', 'Directions'))}" title="${esc(T('directions', 'Directions'))}">${icon('fa-diamond-turn-right')}</a>` : ''}</div>` });
      }
      patchRows(list, rows);
      if (!rows.length) { if (!say.isConnected) list.after(say); said(say, source, { icon:'fa-mug-hot', text:T('nothing_next', 'Nothing coming up') }); } else say.remove();
      const next = rows.length ? list.scrollHeight : 120;
      if (String(next) !== size) { size = String(next); context.onSize?.({ preferred:next, min:Math.min(next, 160) }); }
    }
    function connect(){
      off?.();
      source = Views.source({ orgId, query:{ who:config.who?.length ? config.who : ['me'] } });
      off = source.subscribe(draw);
      draw();
    }
    root.addEventListener('click', (event) => { const button = event.target.closest('[data-open]'); if (button) source.actions.open(button.dataset.open, button); });
    connect();
    // What is over leaves, and "Now" comes, with the clock.
    const stop = window.PlatformAttention?.every?.(60000, draw);
    return {
      refresh(next = config, nextContext = context){ context = nextContext; size = ''; const now = JSON.stringify(next); config = { ...next }; if (now !== asked) { asked = now; connect(); return null; } draw(); return source.actions.reload(); },
      setVisible(){}, state:() => ({}),
      destroy(){ off?.(); if (typeof stop === 'function') stop(); root.replaceChildren(); }
    };
  }

  /* ---- Waiting to be scheduled ---- */
  const SEARCH_FROM = 10;
  const KIND_ICONS = { visit:'fa-calendar-check', job:'fa-hammer', delivery:'fa-truck', equipment:'fa-truck-pickup', other:'fa-calendar' };
  const lasts = (row) => (row.days > 0 ? T('days_short', '{count}d', { count:row.days }) : row.minutes ? (row.minutes % 60 ? T('minutes_short', '{count}m', { count:row.minutes }) : T('hours_short', '{count}h', { count:row.minutes / 60 })) : '');
  function waiting(root, { orgId, config, context = {} }){
    root.innerHTML = `<div class="fsw fsw-list"><label class="fsw-search" hidden>${icon('fa-magnifying-glass')}<input type="search" placeholder="${esc(T('search', 'Search'))}" aria-label="${esc(T('search', 'Search'))}"></label><div class="fsw-rows is-waiting"></div></div>`;
    const list = root.querySelector('.fsw-rows'), search = root.querySelector('.fsw-search'), field = search.querySelector('input');
    const say = document.createElement('div');
    say.className = 'fsw-said';
    let source = null, off = null, asked = JSON.stringify(config), size = '', picked = '';
    const views = () => [...shown].filter((entry) => entry.handle && entry.source.canEdit() && inView(entry.box));
    const rowOf = (id) => source.waiting()?.find((row) => row.id === id) || null;
    const placeable = (row) => ({ ...row, label:row.project_title || row.title });
    function draw(){
      const all = source.waiting(), words = clean(field.value).toLowerCase().split(/\s+/).filter(Boolean);
      search.hidden = !(all?.length >= SEARCH_FROM);
      const rows = (all || []).filter((row) => { const hay = `${row.project_title} ${row.title} ${row.address} ${row.children.map((child) => child.title).join(' ')}`.toLowerCase(); return words.every((word) => hay.includes(word)); });
      if (picked && !views().some((entry) => entry.source.placing()?.id === picked)) picked = '';
      patchRows(list, rows.map((row) => {
        const name = row.project_title || row.title, about = [row.title !== name ? row.title : '', row.address !== name ? row.address : ''].filter(Boolean).join(' · '), more = row.children.length, person = row.needs === 'person';
        const tag = person ? [days.format(row.start, { month:'short', day:'numeric' }), T('nobody', 'Nobody')].join(' · ') : lasts(row);
        return { key:row.id, html:`<button type="button" class="fsw-wait${picked === row.id ? ' is-picked' : ''}" data-wait="${esc(row.id)}" aria-pressed="${picked === row.id}" title="${esc([name, about, ...row.children.map((child) => `+ ${child.title}`)].filter(Boolean).join('\n'))}">${icon(KIND_ICONS[row.kind] || KIND_ICONS.other)}<span class="fsw-text"><strong>${esc(name)}</strong>${about ? `<small>${esc(about)}</small>` : ''}</span>${more ? `<span class="fsw-more">+${more}</span>` : ''}${tag ? `<span class="fsw-tag${person ? ' warn' : ''}">${esc(tag)}</span>` : ''}</button>` };
      }));
      if (!rows.length) {
        if (!say.isConnected) list.after(say);
        if (!all) note(say, 'fa-spinner fa-spin', T('loading', 'Loading…'));
        else if (source.waitingError?.()) note(say, 'fa-triangle-exclamation', clean(source.waitingError().message));
        else note(say, words.length ? 'fa-magnifying-glass' : 'fa-circle-check', words.length ? T('no_match', 'No match') : T('nothing_waiting', 'Nothing to schedule'));
      } else say.remove();
      const next = rows.length || all?.length ? (all || []).length * 50 + (search.hidden ? 0 : 42) + 4 : 120;
      if (String(next) !== size) { size = String(next); context.onSize?.({ preferred:next, min:Math.min(next, 200) }); }
    }
    function connect(){
      off?.();
      source = Views.source({ orgId, query:queryOf(config, ['kinds', 'department_ids', 'project_id', 'text']) });
      off = source.subscribe(draw);
      draw();
    }
    /* Picked here, placed by a click on a schedule on the page; with none there, it opens. */
    function pick(row){
      const open = views();
      if (open.length) {
        const again = picked === row.id;
        picked = again ? '' : row.id;
        open.forEach((entry) => (again ? entry.source.actions.cancelPlacing() : entry.source.actions.pick(placeable(row))));
        return draw();
      }
      return source.actions.openWaiting(row);
    }
    function onDown(event){
      const button = event.target.closest('[data-wait]'), row = button && rowOf(button.dataset.wait);
      if (!row || !views().length) return;
      let over = null, spot = null;
      const at = (point) => views().find((entry) => { const box = entry.box.getBoundingClientRect(); return point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom; }) || null;
      Views.drag(event, {
        ghost(){ const made = document.createElement('div'); made.textContent = row.project_title || row.title; return made; },
        start(){ button.classList.add('is-lifted'); },
        move(point){ const next = at(point); if (over && over !== next) over.handle?.clearTarget(); over = next; spot = over?.handle?.target(point, placeable(row)) || null; },
        drop(point){
          button.classList.remove('is-lifted');
          if (over) { spot = over.handle?.target(point, placeable(row), false) || null; over.handle?.clearTarget(); }
          if (over && spot?.start) void over.source.actions.place(spot, placeable(row));
        },
        cancel(){ button.classList.remove('is-lifted'); over?.handle?.clearTarget(); }
      });
    }
    field.addEventListener('input', draw);
    list.addEventListener('pointerdown', onDown);
    list.addEventListener('click', (event) => { const row = rowOf(event.target.closest('[data-wait]')?.dataset.wait); if (row) void pick(row); });
    const heard = () => queueMicrotask(draw);
    window.addEventListener('fm:schedule:placing', heard);
    connect();
    return {
      refresh(next = config, nextContext = context){ context = nextContext; size = ''; const now = JSON.stringify(next); config = { ...next }; if (now !== asked) { asked = now; connect(); return null; } draw(); return source.actions.reload(); },
      setVisible(){}, state:() => ({}),
      destroy(){ off?.(); window.removeEventListener('fm:schedule:placing', heard); if (picked) views().forEach((entry) => entry.source.actions.cancelPlacing()); root.replaceChildren(); }
    };
  }

  window.FirstMateScheduleWidgets = { view, today, waiting, LAYOUTS:Object.keys(LAYOUTS) };
})();
