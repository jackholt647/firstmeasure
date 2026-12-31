/* public/libraries/product-requests/staff.js
 *
 * Requests: every company's ideas, problems and questions, counted and merged (GP-779,
 * docs/architecture/product-requests.md, "The staff page"). For FirstMate platform administrators; the server decides.
 *
 *   const page = FirstMateStaffRequests.mount(host, {
 *     basePath,            the staff API ('/v1/internal/product-requests')
 *     route,               what to open: '<topic id>?q=qr&type=idea&sort=latest'; both halves are optional
 *     onRoute(route, how)  where the page is now; how is 'push' (something opened), 'close' (it closed) or 'replace'
 *   });
 *   page.show(route), page.refresh(), page.destroy()
 *
 * `host` needs a height. The page stands on app-screens, data-grid, side-panel and the People kit's menus and loads what
 * the page around it does not have. Staff only, so its words are plain English here, not language keys.
 */
(function(root){
  'use strict';
  if (root.FirstMateStaffRequests) return;

  const document = root.document;
  const SRC = String(document.currentScript?.src || '');
  const REV = '20261230-gp779a';
  const BASE = '/v1/internal/product-requests';
  const PAGE = 50, READ_MOST = 200;

  const clean = (value) => String(value ?? '').trim();
  const arr = (value) => Array.isArray(value) ? value : [];
  const plural = (count, one, many) => `${Number(count || 0).toLocaleString()} ${Number(count) === 1 ? one : many}`;
  const calm = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const file = (path) => new URL(`../${path}?v=${REV}`, SRC || new URL('/libraries/product-requests/', root.location.href)).href;

  // ---- What the page stands on ------------------------------------------------------------------------------

  const loads = new Map();
  function once(key, make){ if (!loads.has(key)) loads.set(key, make().catch((error) => { loads.delete(key); throw error; })); return loads.get(key); }
  const element = (tag, attributes) => new Promise((resolve, reject) => {
    const node = Object.assign(document.createElement(tag), attributes);
    node.onload = () => resolve(); node.onerror = () => { node.remove(); reject(new Error('This page could not be loaded.')); };
    document.head.appendChild(node);
  });
  const script = (path) => once(path, () => element('script', { src:file(path) }));
  const style = (path, id) => once(path, () => document.getElementById(id) ? Promise.resolve() : element('link', { id, rel:'stylesheet', href:file(path) }));
  async function shared(){
    if (!root.PlatformUI) {
      // platform-ui.js puts its own dialogs, which answer later, in place of confirm(), alert() and prompt(). A page that
      // did not load it asks `if (confirm(…))` and would take the promise for a yes: its own are put back at once.
      const own = { alert:root.alert, confirm:root.confirm, prompt:root.prompt };
      await once('platform-ui', async () => {
        const node = document.createElement('script');
        const done = new Promise((resolve, reject) => { node.onload = resolve; node.onerror = () => { node.remove(); reject(new Error('This page could not be loaded.')); }; });
        node.addEventListener('load', () => Object.assign(root, own));
        node.src = file('platform-ui/platform-ui.js');
        document.head.appendChild(node);
        await done;
      });
    }
    await Promise.all([
      style('app-screens/app-screens.css', 'fms-styles'), style('product-requests/staff.css', 'fmr-styles'),
      root.FirstMateScreens ? null : script('app-screens/app-screens.js'),
      root.FirstMateDataGrid ? null : script('data-grid/data-grid.js'),
      root.FirstMateSidePanel ? null : script('side-panel/side-panel.js'),
      root.FirstMatePeople?.kit ? null : script('apps/people/people-kit.js')
    ]);
    root.FirstMateDataGrid.ensureStyles(); root.FirstMateSidePanel.ensureStyles(); root.FirstMatePeople.kit.ensureStyles();
  }

  // ---- The address ------------------------------------------------------------------------------------------

  /** What can be chosen. `list` ones hold several ids; Date holds a number of days or two days. */
  const LISTS = ['type', 'status', 'source', 'organization_id'];
  const DAYS = [[7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days'], [365, 'Last year']];
  const SORTS = { organizations:'Most asked for', latest:'Latest', oldest:'Oldest' };
  const noFilters = () => ({ q:'', type:[], status:[], source:[], organization_id:[], days:'', from:'', to:'' });
  function readRoute(route){
    const [topic, query = ''] = clean(route).replace(/^\//, '').split('?');
    const said = new URLSearchParams(query), filters = noFilters();
    for (const key of LISTS) filters[key] = clean(said.get(key)).split(',').filter(Boolean);
    for (const key of ['q', 'from', 'to']) filters[key] = clean(said.get(key));
    filters.days = /^\d{1,4}$/.test(clean(said.get('days'))) ? clean(said.get('days')) : '';
    for (const key of ['from', 'to']) if (!/^\d{4}-\d\d-\d\d$/.test(filters[key])) filters[key] = '';
    const sort = clean(said.get('sort'));
    return { topic:/^[\w-]{1,80}$/.test(topic) ? topic : '', filters, sort:Object.hasOwn(SORTS, sort) ? sort : 'organizations' };
  }
  function writeRoute({ topic, filters, sort }){
    const said = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value.length) said.set(key, Array.isArray(value) ? value.join(',') : value);
    if (sort !== 'organizations') said.set('sort', sort);
    const query = said.toString().replace(/%2C/g, ',');
    return `${topic}${query ? `?${query}` : ''}`;
  }
  /** Days are the reader's own: from the first minute of one to the last of the other. */
  function question({ filters, sort }){
    const said = new URLSearchParams({ sort });
    if (filters.q) said.set('q', filters.q.slice(0, 200));
    for (const key of LISTS) if (filters[key].length) said.set(key, filters[key].join(','));
    if (filters.days) said.set('days', filters.days);
    if (filters.from) said.set('from', new Date(`${filters.from}T00:00:00`).toISOString());
    if (filters.to) { const end = new Date(`${filters.to}T00:00:00`); end.setDate(end.getDate() + 1); said.set('to', end.toISOString()); }
    return said;
  }

  // ---- The page ---------------------------------------------------------------------------------------------

  function mount(host, options = {}){
    const base = clean(options.basePath || BASE).replace(/\/+$/, '');
    const el = document.createElement('div');
    el.className = 'fms fmr';
    host.appendChild(el);
    const page = { ...readRoute(options.route), options:null, view:null, rows:null, totals:null, next:null, error:null, more:'' };
    let S, ui, kit, esc, grid = null, dead = false, asked = 0, readAt = 0, typing = 0, panel = null, watcher = null;
    const picked = new Set();
    let lastPicked = '';

    async function api(path, { method = 'GET', body } = {}){
      const response = await fetch(`${base}${path}`, { method, credentials:'include', cache:'no-store', headers:{ Accept:'application/json', ...(body ? { 'Content-Type':'application/json' } : {}) }, ...(body ? { body:JSON.stringify(body) } : {}) })
        .catch(() => { throw new Error('No connection. Try again.'); });
      const answer = await response.json().catch(() => ({}));
      if (response.ok) return answer;
      throw Object.assign(new Error(clean(answer.message) || 'That did not work. Try again.'), { status:response.status, code:clean(answer.error) });
    }
    const topicPath = (id, more = '') => `/topics/${encodeURIComponent(id)}${more}`;
    const say = (title, detail = '', ok = true) => root.PlatformUI.showToast(title, detail, ok);
    /** A notice with one thing to do about it. */
    function offer(title, label, act){
      say(title, '', { tone:'success', duration:9000 });
      const holder = document.getElementById('fmToastT2');
      if (!holder) return;
      const button = Object.assign(document.createElement('button'), { type:'button', className:'fmr-toast-act', textContent:label });
      button.addEventListener('click', () => { root.PlatformUI.hideToast(); act(); }, { once:true });
      holder.appendChild(button);
    }
    const moved = (how) => options.onRoute?.(writeRoute(page), how);

    // ---- Words that are data --------------------------------------------------------------------------------

    const TONES = { info:'info', progress:'warn', success:'ok', muted:'muted', neutral:'' };
    // Where a request came from is the server's list; these are only the words for it.
    const SOURCES = { settings:['Settings', 'fa-gear'], help:['Help', 'fa-circle-question'], assistant:['Assistant', 'fa-comment-dots'], api:['Outside program', 'fa-plug'], app:['Custom app', 'fa-puzzle-piece'] };
    const typeOf = (id) => arr(page.options?.types).find((type) => type.id === id) || { id, label:id, icon:'fa-circle' };
    const statusOf = (id) => arr(page.options?.statuses).find((status) => status.id === id) || { id, label:id, tone:'neutral' };
    const sourceOf = (id) => ({ id, label:SOURCES[id]?.[0] || id, icon:SOURCES[id]?.[1] || 'fa-circle' });
    const companyOf = (id) => arr(page.options?.organizations).find((company) => company.id === id)?.name || id;
    const canWrite = () => page.options?.me?.can_write === true;
    const openStatuses = () => arr(page.options?.statuses).filter((status) => !status.closed).map((status) => status.id);
    const sameSet = (a, b) => a.length === b.length && a.every((id) => b.includes(id));
    const statusHtml = (id) => ui.status({ label:statusOf(id).label, tone:TONES[statusOf(id).tone] || '' });
    const iconOf = (type) => `<i class="${esc(/\bfa-(solid|regular|brands)\b/.test(type.icon) ? type.icon : `fas ${type.icon}`)}" aria-hidden="true"></i>`;

    // ---- Reading --------------------------------------------------------------------------------------------

    /** The first page, or with `keep` everything already on screen, read again and changed only where it differs. */
    async function load({ keep = false, moving = false } = {}){
      const turn = ++asked;
      page.more = '';
      // What was found stays until the next answer is there, a little fainter when that takes a moment.
      if (!keep) { page.next = null; page.error = null; el.classList.add('reading'); draw(); }
      const wanted = keep ? Math.max(PAGE, arr(page.rows).length) : PAGE;
      try {
        const rows = [];
        let answer, offset = 0;
        do {
          const said = question(page);
          said.set('limit', Math.min(READ_MOST, wanted - rows.length)); said.set('offset', offset);
          answer = await api(`/topics?${said}`);
          if (dead || turn !== asked) return;
          rows.push(...answer.topics); offset = answer.next_offset;
        } while (offset !== undefined && rows.length < wanted);
        readAt = Date.now(); page.error = null;
        if (!keep) el.querySelector('[data-list]').scrollTop = 0;
        Object.assign(page, { rows, totals:answer.totals, next:offset ?? null });
        const here = new Set(rows.map((row) => row.id));
        for (const id of [...picked]) if (!here.has(id)) picked.delete(id);
      } catch (error) {
        if (dead || turn !== asked) return;
        // What is on screen stays when reading it again failed.
        if (keep && page.rows && !page.error) return;
        page.error = error;
      }
      el.classList.remove('reading');
      draw({ moving });
    }
    async function loadMore(){
      if (page.next === null || page.more === 'busy' || !page.rows) return;
      const turn = asked, said = question(page);
      page.more = 'busy'; drawMore();
      said.set('limit', PAGE); said.set('offset', page.next);
      try {
        const answer = await api(`/topics?${said}`);
        if (dead || turn !== asked) return;
        const known = new Set(page.rows.map((row) => row.id));
        page.rows = [...page.rows, ...answer.topics.filter((row) => !known.has(row.id))];
        page.next = answer.next_offset ?? null; page.totals = answer.totals; page.more = '';
        draw();
      } catch (_) {
        if (dead || turn !== asked) return;
        page.more = 'failed'; drawMore();
      }
    }
    /** Someone may have sent or merged something while this was not looked at. */
    function look(){
      if (dead || document.hidden || !el.offsetParent || Date.now() - readAt < 20000 || !page.rows) return;
      readAt = Date.now();
      load({ keep:true }); panel?.topic && readTopic();
    }

    // ---- The list -------------------------------------------------------------------------------------------

    const day = (value) => S.dateNear(value);
    const COLUMNS = [
      { id:'companies', label:'Companies', type:'number', main:true, width:'104px', min:104, priority:0, value:(row) => row.organizations,
        render:(row, { card }) => `<span class="fmr-count" data-count="${esc(row.id)}" aria-label="${esc(plural(row.organizations, 'company', 'companies'))}"${S.tip(plural(row.requests, 'request', 'requests'))}><b>${Number(row.organizations).toLocaleString()}</b>${card ? ui.icon('fa-building') : ''}</span>` },
      { id:'title', label:'Request', lead:true, min:200, width:'minmax(200px,4fr)', value:(row) => row.title,
        render:(row) => { const type = typeOf(row.type); return `<span class="fms-name">${canWrite()
          ? `<button type="button" class="fmr-pick" role="checkbox" aria-checked="${picked.has(row.id)}" data-pick="${esc(row.id)}" aria-label="${esc(`Select ${row.title}`)}"${S.tip(type.label)}><span class="fms-mark">${iconOf(type)}</span><i class="fas fa-check" aria-hidden="true"></i></button>`
          : `<span class="fms-mark"${S.tip(type.label)}>${iconOf(type)}</span>`}<span><b>${esc(row.title)}</b></span></span>`; } },
      { id:'status', label:'Status', min:112, width:'minmax(112px,1fr)', priority:1, value:(row) => row.status, render:(row) => statusHtml(row.status) },
      { id:'people', label:'People', type:'number', min:76, width:'84px', priority:3, value:(row) => row.people, render:(row) => Number(row.people).toLocaleString() },
      { id:'latest', label:'Last asked', align:'end', min:96, width:'100px', priority:2, value:(row) => row.latest_at, render:(row) => `<span class="fms-muted"${S.tip(S.dateTimeLabel(row.latest_at))}>${esc(day(row.latest_at))}</span>` }
    ];
    /** Which columns, in what order, is data: collection_view `product_requests.topics`. */
    function columns(){
      const wanted = arr(page.view?.columns), known = new Map(COLUMNS.map((column) => [column.id, column]));
      const chosen = wanted.filter((entry) => known.has(entry.id)).map((entry) => ({ ...known.get(entry.id), ...(entry.priority !== undefined ? { priority:entry.priority } : {}) }));
      return chosen.length ? chosen : COLUMNS;
    }
    const filtered = () => !!(page.filters.q || page.filters.days || page.filters.from || page.filters.to || LISTS.some((key) => page.filters[key].length));

    const FILTERS = {
      type:{ label:'Type', icon:'fa-shapes', items:() => arr(page.options.types).map((type) => ({ id:type.id, label:type.label, icon:type.icon })) },
      status:{ label:'Status', icon:'fa-circle-half-stroke', items:() => arr(page.options.statuses).map((status) => ({ id:status.id, label:status.label })) },
      source:{ label:'Source', icon:'fa-arrow-right-to-bracket', items:() => arr(page.options.sources).map((id) => sourceOf(id)) },
      organization_id:{ label:'Company', icon:'fa-building', items:() => arr(page.options.organizations).map((company) => ({ id:company.id, label:company.name || company.id, hint:String(company.requests) })) }
    };
    function chosenWords(key){
      if (key === 'status' && page.filters.status.length > 1 && sameSet(page.filters.status, openStatuses())) return 'Open';
      const words = page.filters[key].map((id) => key === 'organization_id' ? companyOf(id) : FILTERS[key].items().find((item) => item.id === id)?.label || id);
      return words.length > 2 ? `${words.slice(0, 2).join(', ')} +${words.length - 2}` : words.join(', ');
    }
    function dateWords(){
      const { days, from, to } = page.filters;
      if (days) return DAYS.find(([count]) => String(count) === days)?.[1] || `Last ${plural(days, 'day', 'days')}`;
      if (from && to) return from === to ? S.dateLabel(from) : `${S.dateLabel(from)} – ${S.dateLabel(to)}`;
      return from ? `From ${S.dateLabel(from)}` : to ? `Until ${S.dateLabel(to)}` : '';
    }
    function chipsHtml(){
      const chip = (key, icon, label, words) => `<span class="fmr-chip" data-key="chip-${key}"><button type="button" data-filter="${key}" aria-label="${esc(`${label}: ${words}`)}"${S.tip(label)}>${ui.icon(icon)}<span>${esc(words)}</span></button><button type="button" data-clear="${key}" aria-label="${esc(`Remove ${label.toLowerCase()} filter`)}">${ui.icon('fa-xmark')}</button></span>`;
      return LISTS.filter((key) => page.filters[key].length).map((key) => chip(key, FILTERS[key].icon, FILTERS[key].label, chosenWords(key))).join('') + (dateWords() ? chip('date', 'fa-calendar', 'Date', dateWords()) : '');
    }
    function lineHtml(){
      const totals = page.totals;
      const said = totals ? [[totals.topics, 'topic', 'topics'], [totals.requests, 'request', 'requests'], [totals.people, 'person', 'people'], [totals.organizations, 'company', 'companies']].map((part) => plural(...part)).join(', ') : '';
      return `${chipsHtml()}<span class="fmr-totals" data-key="totals" role="status">${esc(said)}</span><button type="button" class="fmr-sort" data-key="sort" data-act="sort" aria-haspopup="menu" aria-label="${esc(`Sort: ${SORTS[page.sort]}`)}">${esc(SORTS[page.sort])}${ui.icon('fa-chevron-down')}</button>`;
    }

    /** Chips come and go in place: one that leaves folds up first. */
    function drawLine(){
      const line = el.querySelector('[data-line]'), next = document.createElement('template');
      next.innerHTML = lineHtml();
      const stays = new Set([...next.content.children].map((node) => node.dataset.key));
      for (const chip of line.querySelectorAll('.fmr-chip')) if (!stays.has(chip.dataset.key) && !chip.classList.contains('going')) {
        chip.classList.add('going'); chip.inert = true;
        const width = chip.offsetWidth;
        if (calm()) chip.remove(); else chip.animate([{ width:`${width}px`, opacity:1 }, { width:'0px', marginRight:'-8px', opacity:0 }], { duration:180, easing:'ease' }).finished.finally(() => chip.remove());
      }
      root.PlatformUI.patchChildren(line, lineHtml(), { key:(node) => node.classList?.contains('going') ? null : node.getAttribute?.('data-key') || null, keep:(node) => node.classList?.contains('going') });
    }
    function drawMore(){
      const foot = el.querySelector('[data-more]');
      ui.patch(foot, page.more === 'failed' ? ui.button({ label:'Try again', icon:'fa-rotate', attrs:'data-act="more"' }) : page.next !== null && page.rows ? '<span class="fmr-turning" role="status" aria-label="Loading more"></span>' : '');
      foot.hidden = !foot.firstChild;
    }
    function drawBar(){
      const bar = el.querySelector('[data-bar]'), count = picked.size;
      bar.classList.toggle('in', count > 0); bar.inert = !count; bar.toggleAttribute('data-fm-toast-above', count > 0);
      // Leaving, it keeps what it said.
      if (count) ui.patch(bar, `<b role="status">${count.toLocaleString()} selected</b>${ui.button({ label:'Merge', icon:'fa-code-merge', attrs:'data-act="merge" aria-haspopup="menu"', disabled:count < 2, tooltip:count < 2 ? 'Select two or more' : '' })}${ui.button({ label:'Status', icon:'fa-circle-half-stroke', attrs:'data-act="bar-status" aria-haspopup="menu"' })}${ui.iconButton({ label:'Clear selection', icon:'fa-xmark', attrs:'data-act="unpick"' })}`);
    }
    function draw({ moving = false } = {}){
      if (dead || !grid) return;
      const list = el.querySelector('[data-list]'), said = el.querySelector('[data-said]');
      const denied = page.error?.status === 401 || page.error?.status === 403;
      el.classList.toggle('denied', denied);
      said.hidden = !page.error; list.hidden = !!page.error;
      if (page.error) ui.patch(said, denied ? ui.state({ icon:'fa-lock', title:'Only FirstMate administrators can open this.' }) : ui.state({ icon:'fa-triangle-exclamation', title:page.error.message, retry:true }));
      if (denied) { root.FirstMateSidePanel.of(el)?.close('host'); return; }
      const before = moving && !calm() ? placesNow() : null;
      grid.update({ columns:columns(), rows:arr(page.rows), loading:!page.rows && !page.error, selected:page.topic,
        empty:filtered() ? { icon:'fa-magnifying-glass', title:'Nothing found', action:ui.button({ label:'Clear', attrs:'data-act="clear"' }) } : { icon:'fa-inbox', title:'No requests yet' } });
      if (before) glide(before);
      drawLine(); drawMore(); drawBar();
    }

    // ---- Rows that move -------------------------------------------------------------------------------------

    const rowEls = () => [...el.querySelectorAll('[data-dg-row]')];
    const rowEl = (id) => rowEls().find((row) => row.dataset.dgRow === id);
    function placesNow(){
      const view = el.querySelector('[data-list]').getBoundingClientRect(), places = new Map();
      for (const row of rowEls()) { const at = row.getBoundingClientRect(); if (at.bottom > view.top && at.top < view.bottom) places.set(row.dataset.dgRow, { top:at.top, count:Number(row.querySelector('[data-count] b')?.textContent.replace(/\D/g, '')) || 0 }); }
      return places;
    }
    /** After a merge or its undo: rows slide to where they are now, and a figure that changed counts to its new value. */
    function glide(before){
      const changed = [];
      const now = rowEls().filter((row) => before.has(row.dataset.dgRow)).map((row) => ({ row, top:row.getBoundingClientRect().top, was:before.get(row.dataset.dgRow) }));
      for (const { row, top, was } of now) {
        if (Math.abs(was.top - top) > 1) row.animate([{ transform:`translateY(${was.top - top}px)` }, { transform:'none' }], { duration:320, easing:'cubic-bezier(.22,.8,.24,1)' });
        const figure = row.querySelector('[data-count]'), next = Number(figure?.textContent.replace(/\D/g, '')) || 0;
        if (figure && next !== was.count) changed.push({ row, figure, from:was.count, next });
      }
      for (const { row, figure, from, next } of changed) {
        const digits = figure.querySelector('b'), start = root.performance.now();
        const step = (time) => {
          const part = Math.min(1, Math.max(0, (time - start) / 420));
          if (!digits.isConnected) return;
          digits.textContent = (part === 1 ? next : Math.round(from + (next - from) * part)).toLocaleString();
          if (part < 1) root.requestAnimationFrame(step);
        };
        digits.textContent = from.toLocaleString(); root.requestAnimationFrame(step);
        figure.animate([{ transform:'none' }, { transform:'scale(1.3)', offset:.6 }, { transform:'none' }], { duration:620, easing:'ease' });
        row.classList.add('fmr-grew'); setTimeout(() => row.classList.remove('fmr-grew'), 1500);
      }
    }
    /** The rows that were merged fold away before the list is drawn without them. */
    const fold = (ids) => calm() ? Promise.resolve() : Promise.all(ids.map(rowEl).filter(Boolean).map((row) => {
      row.style.overflow = 'hidden';
      return row.animate([{ height:`${row.offsetHeight}px`, minHeight:0, opacity:1 }, { height:0, minHeight:0, paddingBlock:0, opacity:0 }], { duration:200, easing:'ease', fill:'forwards' }).finished.catch(() => {});
    }));

    // ---- Choosing rows --------------------------------------------------------------------------------------

    function pick(id, range){
      const ids = arr(page.rows).map((row) => row.id), from = ids.indexOf(lastPicked), to = ids.indexOf(id);
      if (range && from >= 0 && to >= 0) for (const one of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) picked.add(one);
      else if (picked.has(id)) picked.delete(id);
      else picked.add(id);
      lastPicked = id;
      drawPicked();
    }
    function drawPicked(){ el.classList.toggle('picking', picked.size > 0); grid.update({}); drawBar(); }
    function unpick(){ picked.clear(); lastPicked = ''; drawPicked(); }
    const pickedRows = () => arr(page.rows).filter((row) => picked.has(row.id));

    // ---- Merging --------------------------------------------------------------------------------------------

    const most = (rows) => [...rows].sort((a, b) => b.organizations - a.organizations || b.requests - a.requests);
    let working = false;
    async function write(work, button){
      if (working) return null;
      working = true; button?.classList.add('fms-working');
      try { return await work(); }
      catch (error) { say(error.status === 409 || error.status === 404 ? 'Changed by someone else' : 'That did not work', error.message, false); if (error.status === 409 || error.status === 404) { load({ keep:true }); if (panel?.topic) readTopic(); } return null; }
      finally { working = false; button?.classList.remove('fms-working'); }
    }
    async function merge(into, others){
      const from = others.filter((id) => id !== into);
      if (!from.length) return;
      const answer = await write(() => api(topicPath(into, '/merge'), { method:'POST', body:{ from } }), el.querySelector('[data-act="merge"]'));
      if (!answer || dead) return;
      picked.clear(); lastPicked = ''; el.classList.remove('picking');
      await fold(from);
      if (page.topic === into || from.includes(page.topic)) { page.topic = into; moved('replace'); if (panel?.topic) panel.topic.take(answer); }
      await load({ keep:true, moving:true });
      offer(`Merged ${from.length + 1} into ${plural(answer.topic.organizations, 'company', 'companies')}`, 'Undo', () => unmerge(into, from));
    }
    async function unmerge(id, merged){
      const answer = await write(async () => { let last = null; for (const one of merged) last = await api(topicPath(id, '/unmerge'), { method:'POST', body:{ topic_id:one } }); return last; });
      if (dead) return;
      if (answer && page.topic === id) panel?.topic?.take(answer);
      await load({ keep:true, moving:true });
      if (answer) say('Put back');
    }
    function askMerge(anchor){
      const rows = most(pickedRows());
      ui.menu(anchor, { title:'Title that stays', items:rows.map((row) => ({ id:row.id, label:row.title, hint:row.organizations.toLocaleString(), icon:'fa-building', tooltip:row.title })), onSelect:(item) => { merge(item.id, rows.map((row) => row.id)); } });
    }
    function askStatus(anchor){
      const rows = pickedRows(), now = new Set(rows.map((row) => row.status));
      ui.menu(anchor, { label:'Status', items:statusItems(now.size === 1 ? [...now][0] : ''), onSelect:(item) => { setStatus(rows, item.id, anchor); } });
    }
    const statusItems = (now) => page.options.statuses.map((status) => ({ id:status.id, label:status.label, chosen:status.id === now }));
    const typeItems = (now) => page.options.types.map((type) => ({ id:type.id, label:type.label, chosen:type.id === now }));
    async function setStatus(rows, status, button){
      const answers = await write(() => Promise.all(rows.map((row) => api(topicPath(row.id), { method:'PATCH', body:{ status, expected_revision:row.revision } }).catch((error) => ({ error })))), button);
      if (!answers || dead) return;
      const failed = answers.filter((answer) => answer.error);
      if (failed.length) say(failed.every(({ error }) => error.status === 409) ? `${plural(failed.length, 'request was', 'requests were')} changed by someone else` : `${plural(failed.length, 'request', 'requests')} not changed`, failed[0].error.message, false);
      // What did not change stays selected, as it is now.
      answers.forEach((answer, index) => { if (!answer.error) picked.delete(rows[index].id); });
      el.classList.toggle('picking', picked.size > 0);
      await load({ keep:true });
      if (panel?.topic && rows.some((row) => row.id === page.topic)) readTopic();
    }

    /* One row dragged onto another with a mouse merges it into that one; a selected row brings the whole selection. */
    let drag = null;
    function onDown(event){
      const row = event.target.closest?.('[data-dg-row]');
      if (event.shiftKey && row) event.preventDefault();
      if (event.pointerType !== 'mouse' || event.button !== 0 || event.shiftKey || !row || !canWrite() || event.target.closest('[data-pick]')) return;
      drag = { id:row.dataset.dgRow, x:event.clientX, y:event.clientY, ghost:null, over:null, scroll:0 };
      root.addEventListener('pointermove', onDrag); root.addEventListener('pointerup', onDrop); root.addEventListener('pointercancel', endDrag); root.addEventListener('keydown', onDragKey, true);
    }
    const dragged = () => picked.has(drag.id) ? [...picked] : [drag.id];
    function onDrag(event){
      if (!drag.ghost) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 7) return;
        const ids = dragged(), row = page.rows.find((one) => one.id === drag.id);
        drag.ghost = Object.assign(document.createElement('div'), { className:'fmr-ghost', innerHTML:`${ui.icon('fa-code-merge')}<span>${esc(ids.length > 1 ? plural(ids.length, 'request', 'requests') : row?.title || '')}</span>` });
        el.appendChild(drag.ghost); el.classList.add('dragging');
        for (const id of ids) rowEl(id)?.classList.add('fmr-lifted');
        root.getSelection?.()?.removeAllRanges();
      }
      event.preventDefault();
      const area = el.getBoundingClientRect(), list = el.querySelector('[data-list]'), view = list.getBoundingClientRect();
      drag.ghost.style.translate = `${event.clientX - area.left + 12}px ${event.clientY - area.top + 10}px`;
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest?.('[data-dg-row]');
      const over = target && el.contains(target) && !dragged().includes(target.dataset.dgRow) ? target : null;
      if (over !== drag.over) { drag.over?.classList.remove('fmr-over'); over?.classList.add('fmr-over'); drag.over = over; }
      drag.scroll = event.clientY < view.top + 44 ? -9 : event.clientY > view.bottom - 44 ? 9 : 0;
      if (drag.scroll && !drag.rolling) { const held = drag; held.rolling = true; const roll = () => { if (drag !== held || !held.scroll) { held.rolling = false; return; } list.scrollTop += held.scroll; root.requestAnimationFrame(roll); }; roll(); }
    }
    const onDragKey = (event) => { if (event.key === 'Escape' && drag?.ghost) { event.preventDefault(); event.stopPropagation(); root.addEventListener('pointerup', swallow, { once:true }); endDrag(); } };
    /** The click that ends a drag does not open the row under it. */
    function swallow(){ const stop = (event) => { event.preventDefault(); event.stopPropagation(); }; root.addEventListener('click', stop, { capture:true, once:true }); setTimeout(() => root.removeEventListener('click', stop, true), 60); }
    function onDrop(){
      const into = drag.over?.dataset.dgRow, ids = dragged(), was = !!drag.ghost;
      if (was) swallow();
      endDrag();
      if (into) merge(into, ids);
    }
    function endDrag(){
      root.removeEventListener('pointermove', onDrag); root.removeEventListener('pointerup', onDrop); root.removeEventListener('pointercancel', endDrag); root.removeEventListener('keydown', onDragKey, true);
      if (!drag) return;
      const { ghost, over } = drag;
      drag = null;
      over?.classList.remove('fmr-over'); el.classList.remove('dragging');
      el.querySelectorAll('.fmr-lifted').forEach((row) => row.classList.remove('fmr-lifted'));
      if (!ghost) return;
      if (calm()) ghost.remove(); else ghost.animate([{ opacity:1 }, { opacity:0, scale:.94 }], { duration:140 }).finished.finally(() => ghost.remove());
    }

    // ---- Filters --------------------------------------------------------------------------------------------

    function filtersChanged(how = 'replace'){ moved(how); drawLine(); load(); }
    function chooseFilter(anchor){
      const count = (key) => page.filters[key].length ? String(page.filters[key].length) : '';
      ui.menu(anchor, { label:'Filters', align:'end', items:[...LISTS.map((key) => ({ id:key, label:FILTERS[key].label, icon:FILTERS[key].icon, hint:count(key) })), { id:'date', label:'Date', icon:'fa-calendar', hint:dateWords() ? '1' : '' }], onSelect:(item) => { openFilter(item.id, anchor); } });
    }
    function openFilter(key, anchor){
      const align = anchor.dataset.act === 'filters' ? 'end' : 'start';
      if (key === 'date') {
        const { days, from, to } = page.filters;
        const items = [{ id:'', label:'Any time', chosen:!dateWords() }, ...DAYS.map(([count, label]) => ({ id:String(count), label, chosen:days === String(count) })), { id:'own', label:'Between two days', chosen:!!(from || to) }];
        ui.menu(anchor, { title:'Date', align, items, onSelect:(item) => {
          if (item.id === 'own') { askDates(anchor, align); return; }
          Object.assign(page.filters, { days:item.id, from:'', to:'' }); filtersChanged();
        } });
        return;
      }
      const items = FILTERS[key].items().map((item) => ({ ...item, checked:page.filters[key].includes(item.id) }));
      const open = key === 'status' ? openStatuses() : [];
      ui.menu(anchor, { title:FILTERS[key].label, align, search:items.length > 8 ? 'Search' : '',
        items:[...(open.length && open.length < items.length ? [{ id:'*open', label:'All open' }, { separator:true }] : []), ...items],
        onSelect:(item, controls) => {
          if (item.id === '*open') { page.filters.status = open; filtersChanged(); return true; }
          const on = page.filters[key].includes(item.id);
          page.filters[key] = on ? page.filters[key].filter((id) => id !== item.id) : [...page.filters[key], item.id];
          controls.setChecked(item.id, !on); filtersChanged();
          return false;
        } });
    }
    async function askDates(anchor, align){
      const said = await ui.form(anchor, { align, title:'Date', submitLabel:'Show', fields:[{ id:'from', label:'From', type:'date', value:page.filters.from }, { id:'to', label:'To', type:'date', value:page.filters.to }] });
      if (said === null || dead) return;
      const [from, to] = [clean(said.from), clean(said.to)];
      Object.assign(page.filters, { days:'', from:from && to && from > to ? to : from, to:from && to && from > to ? from : to }); filtersChanged();
    }
    function clearFilter(key){
      if (key === 'date') Object.assign(page.filters, { days:'', from:'', to:'' }); else page.filters[key] = [];
      filtersChanged();
    }

    // ---- One topic ------------------------------------------------------------------------------------------

    function openTopic(id, how = 'push'){
      page.topic = id;
      if (how) moved(how);
      grid.update({ selected:id });
      const row = arr(page.rows).find((one) => one.id === id);
      const mine = {};
      const shown = { id, data:null, error:null, draft:{}, clash:{}, history:false };
      panel = root.FirstMateSidePanel.open(el, {
        id:'topic', label:row?.title || 'Request', width:500, header:titleHtml(row?.title || '', shown),
        mount(body, handle){
          mine.panel = handle;
          body.innerHTML = `<div class="fms-in-panel fmr-topic">${ui.skeleton(4)}</div>`;
          bindTopic(handle, shown);
          return {};
        },
        onClose(reason){
          if (panel === mine.panel) panel = null;
          if (!['close', 'escape', 'swipe'].includes(reason)) return;
          page.topic = ''; grid.update({ selected:'' }); moved('close');
        }
      });
      panel.topic = {
        shown,
        take(answer){ if (shown.id !== answer.topic.id) { shown.id = answer.topic.id; page.topic = shown.id; grid.update({ selected:shown.id }); moved('replace'); } shown.data = answer; shown.error = null; drawTopic(mine.panel, shown); }
      };
      return readTopic();
    }
    async function readTopic(){
      const topic = panel?.topic;
      if (!topic) return;
      try { const answer = await api(topicPath(topic.shown.id)); if (panel?.topic === topic) topic.take(answer); }
      catch (error) { if (panel?.topic !== topic || topic.shown.data) return; topic.shown.error = error; drawTopic(panel, topic.shown); }
    }

    function titleHtml(title, shown){
      if (!canWrite()) return `<h2 class="fmr-title-said">${esc(title)}</h2>`;
      return `<textarea class="fmr-title" rows="1" maxlength="160" data-field="title" aria-label="Title" spellcheck="true">${esc(shown.draft.title ?? title)}</textarea>${clashHtml(shown, 'title')}`;
    }
    /** Someone else saved first: what it says now, beside what was typed. Pressing it takes theirs. */
    const clashHtml = (shown, field) => shown.clash[field] ? `<div class="fmr-clash fms-enter"><button type="button" data-take="${field}"${S.tip(`${shown.data.topic.updated_by} changed it to this. Press to use it.`)}>${ui.icon('fa-user-pen')}<span>${esc(shown.data.topic[field] || 'Empty')}</span></button>${ui.button({ label:'Keep mine', attrs:`data-mine="${field}"` })}</div>` : '';

    const SIZE = (bytes) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
    const fileUrl = (request, media) => `${base}/requests/${encodeURIComponent(request.id)}/attachments/${encodeURIComponent(media.media_id)}`;
    function fileHtml(request, media){
      const url = esc(fileUrl(request, media)), name = esc(media.file_name || 'File');
      if (/^image\/(png|jpe?g|webp|gif)$/.test(media.content_type)) return `<button type="button" class="fmr-picture" data-picture="${url}" aria-label="${name}"${S.tip(media.file_name)}><img src="${url}" alt="" loading="lazy" decoding="async"></button>`;
      if (/^video\/(mp4|quicktime|webm)$/.test(media.content_type)) return `<video class="fmr-video" src="${url}" controls playsinline preload="metadata" aria-label="${name}"></video>`;
      return `<a class="fmr-file" href="${url}" download="${name}">${ui.icon(media.content_type === 'application/pdf' ? 'fa-file-pdf' : 'fa-file-arrow-down')}<span>${name}</span><small>${SIZE(media.size_bytes)}</small></a>`;
    }
    function emailMark(request){
      const stuck = request.email_state === 'sending' && Date.now() - new Date(request.sent_at) > 600000;
      const why = request.email_state === 'no_reply_address' ? 'Not emailed to support: no address to reply to' : request.email_state === 'failed' || stuck ? 'The email to support was not sent' : '';
      return why ? `<span class="fmr-unsent" role="img" aria-label="${esc(why)}"${S.tip(why)}>${ui.icon('fa-envelope')}</span>` : '';
    }
    function requestHtml(request, alone){
      const source = sourceOf(request.source), at = request.context || {}, named = clean(at.screen || at.tab || at.app), screen = named === source.label ? '' : named;
      const about = [at.app && at.app !== named ? at.app : '', at.path, at.device, at.app_version].map(clean).filter(Boolean).join('\n');
      const person = { id:request.person.id, name:request.person.name || request.person.email };
      const name = request.person.email ? `<a href="mailto:${esc(encodeURIComponent(request.person.email).replace(/%40/g, '@'))}"${S.tip(request.person.email)}>${esc(person.name)}</a>` : `<b>${esc(person.name)}</b>`;
      const pictures = request.attachments.map((media) => fileHtml(request, media)).join('');
      return `<article class="fmr-request" data-key="${esc(request.id)}" data-request="${esc(request.id)}">
        <header>${kit.avatar(person, { size:30 })}<span class="fmr-who">${name}<small>${esc(request.organization.name || request.organization.id)}</small></span>${emailMark(request)}<time datetime="${esc(request.sent_at)}"${S.tip(S.dateTimeLabel(request.sent_at))}>${esc(day(request.sent_at))}</time>${canWrite() && !alone ? ui.iconButton({ label:'Take out', icon:'fa-arrow-up-right-from-square', attrs:`data-split="${esc(request.id)}"` }) : ''}</header>
        <p>${esc(request.text)}</p>
        ${pictures ? `<div class="fmr-files">${pictures}</div>` : ''}
        <footer><span>${ui.icon(source.icon)}${esc(source.label)}</span>${screen ? `<span${S.tip(about)}>${ui.icon('fa-display')}${esc(screen)}</span>` : ''}</footer>
      </article>`;
    }
    function companiesOf(requests){
      const companies = new Map();
      for (const { organization } of requests) { const known = companies.get(organization.id) || { id:organization.id, name:organization.name || organization.id, count:0 }; known.count += 1; companies.set(organization.id, known); }
      return [...companies.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    }
    function historyHtml(shown){
      const events = shown.data.events, later = new Set();
      const words = {
        title:(detail) => `renamed it from “${detail.from}”`, status:(detail) => `set it to ${statusOf(detail.to).label}`, type:(detail) => `made it ${typeOf(detail.to).label.toLowerCase()}`, note:() => 'changed the note',
        merge:(detail) => `merged “${detail.title}”`, unmerge:(detail) => `put back “${detail.title}”`, split:() => 'took a request out', split_from:() => 'took this out of another'
      };
      // Newest first: a merge can be undone until something later was done with the same topic.
      return events.map((event) => {
        const merged = clean(event.detail.topic_id), undo = event.action === 'merge' && canWrite() && !later.has(merged);
        if (['merge', 'unmerge'].includes(event.action)) later.add(merged);
        return `<li data-key="${esc(event.id)}"><span><b>${esc(event.actor)}</b> ${esc(words[event.action]?.(event.detail) || event.action)}</span><time${S.tip(S.dateTimeLabel(event.at))}>${esc(day(event.at))}</time>${undo ? ui.iconButton({ label:'Undo this merge', icon:'fa-rotate-left', attrs:`data-unmerge="${esc(merged)}"` }) : ''}</li>`;
      }).join('');
    }
    /** A field is as tall as its words, also where the browser cannot do that by itself. */
    function fitFields(area){ if (root.CSS?.supports?.('field-sizing', 'content')) return; for (const field of area.querySelectorAll('textarea')) { field.style.height = 'auto'; field.style.height = `${field.scrollHeight + 2}px`; } }
    function drawTopic(handle, shown){
      if (!handle?.isOpen()) return;
      const area = handle.body.firstElementChild;
      if (shown.error) { ui.patch(area, ui.state({ icon:'fa-inbox', title:shown.error.status === 404 ? 'This request is not here.' : shown.error.message, retry:shown.error.status !== 404 })); return; }
      const { topic, requests, events } = shown.data, type = typeOf(topic.type), companies = companiesOf(requests), write = canWrite();
      handle.header(titleHtml(topic.title, shown), topic.title);
      const status = statusHtml(topic.status);
      ui.patch(area, `<div class="fmr-facts" data-key="facts">
          ${write ? `<button type="button" class="fms-btn" data-act="topic-status" aria-haspopup="menu" aria-label="${esc(`Status: ${statusOf(topic.status).label}`)}">${status}${ui.icon('fa-chevron-down')}</button><button type="button" class="fms-btn" data-act="topic-type" aria-haspopup="menu" aria-label="${esc(`Type: ${type.label}`)}">${iconOf(type)}<span>${esc(type.label)}</span>${ui.icon('fa-chevron-down')}</button>` : `${status}<span class="fms-status">${iconOf(type)}${esc(type.label)}</span>`}
          <span class="fmr-asked"${S.tip(`${plural(topic.people, 'person', 'people')}, ${plural(topic.requests, 'request', 'requests')}`)}><b>${topic.organizations.toLocaleString()}</b> ${topic.organizations === 1 ? 'company' : 'companies'}</span>
        </div>
        <div class="fmr-note" data-key="note">${write ? `<textarea class="fms-input" rows="1" maxlength="2000" data-field="note" placeholder="Note" aria-label="Note">${esc(shown.draft.note ?? topic.note)}</textarea>${clashHtml(shown, 'note')}` : topic.note ? `<p>${esc(topic.note)}</p>` : ''}</div>
        ${companies.length > 1 ? `<div class="fmr-companies" data-key="companies" role="list" aria-label="Companies">${companies.map((company) => `<span role="listitem" data-key="${esc(company.id)}">${esc(company.name)}${company.count > 1 ? `<b class="fms-count">${company.count}</b>` : ''}</span>`).join('')}</div>` : ''}
        <div class="fmr-requests" data-key="requests">${requests.map((request) => requestHtml(request, topic.requests < 2)).join('')}</div>
        ${events.length ? `<div class="fmr-history" data-key="history"><button type="button" class="fms-fold" data-act="history" aria-expanded="${shown.history}">${ui.icon('fa-chevron-right')}History</button><div class="fms-folded${shown.history ? ' open' : ''}"><ul>${historyHtml(shown)}</ul></div></div>` : ''}`,
      { added(node){ if (node.matches?.('.fmr-request')) node.classList.add('fms-enter'); } });
      fitFields(handle.el);
    }

    function bindTopic(handle, shown){
      const field = (name) => handle.el.querySelector(`[data-field="${name}"]`);
      async function save(name, value, button = null){
        if (!shown.data) return;
        const now = shown.data.topic;
        if (value === now[name]) { delete shown.draft[name]; delete shown.clash[name]; return; }
        if (name === 'title' && !value) { delete shown.draft.title; field('title').value = now.title; return; }
        shown.saving = (shown.saving || Promise.resolve()).then(async () => {
          button?.classList.add('fms-working');
          try {
            const answer = await api(topicPath(shown.id), { method:'PATCH', body:{ [name]:value, expected_revision:shown.data.topic.revision } });
            // Typed on while it was saved: that stays, and is saved when it is left.
            if (clean(shown.draft[name]) === value) delete shown.draft[name];
            delete shown.clash[name];
            shown.data = answer; drawTopic(handle, shown);
            load({ keep:true });
          } catch (error) {
            const typed = name === 'title' || name === 'note';
            if (error.status === 409) {
              const fresh = await api(topicPath(shown.id)).catch(() => null);
              if (fresh) shown.data = fresh;
              // Their change was to something else: this one is still what the person wants to change.
              if (fresh && fresh.topic[name] === now[name]) { delete shown.clash[name]; drawTopic(handle, shown); return 'again'; }
              if (typed && fresh) { shown.draft[name] = value; shown.clash[name] = true; }
              say('Changed by someone else', fresh ? `${fresh.topic.updated_by} changed this just now.` : error.message, false);
            } else { if (typed) shown.draft[name] = value; say('Not saved', error.message, false); }
            drawTopic(handle, shown); load({ keep:true });
          } finally { button?.classList.remove('fms-working'); }
        });
        if (await shown.saving === 'again') await save(name, value, button);
      }
      const on = handle.el;
      on.addEventListener('input', (event) => { const name = event.target.dataset?.field; if (name) { shown.draft[name] = event.target.value; fitFields(on); } });
      on.addEventListener('keydown', (event) => {
        const name = event.target.dataset?.field;
        if (!name) return;
        if (event.key === 'Enter' && (name === 'title' || event.metaKey || event.ctrlKey)) { event.preventDefault(); const typed = clean(event.target.value); if (shown.clash[name]) save(name, typed); else event.target.blur(); }
        else if (event.key === 'Escape' && shown.draft[name] !== undefined && clean(shown.draft[name]) !== shown.data?.topic[name]) {
          event.preventDefault(); event.stopPropagation();
          delete shown.draft[name]; delete shown.clash[name]; event.target.value = shown.data.topic[name]; event.target.blur(); drawTopic(handle, shown);
        }
      });
      on.addEventListener('focusout', (event) => {
        const name = event.target.dataset?.field;
        // After a clash nothing is written over theirs by only leaving the field.
        if (name && shown.draft[name] !== undefined && !shown.clash[name]) save(name, clean(event.target.value));
      });
      on.addEventListener('click', async (event) => {
        const at = (selector) => event.target.closest(selector);
        const take = at('[data-take]'), mine = at('[data-mine]'), split = at('[data-split]'), undo = at('[data-unmerge]'), picture = at('[data-picture]'), act = at('[data-act]')?.dataset.act;
        if (take) { const name = take.dataset.take; delete shown.draft[name]; delete shown.clash[name]; field(name).value = shown.data.topic[name]; drawTopic(handle, shown); }
        else if (mine) save(mine.dataset.mine, clean(field(mine.dataset.mine).value), mine);
        else if (picture) view(picture);
        else if (split) {
          const id = split.dataset.split;
          const answer = await write(() => api(`/requests/${encodeURIComponent(id)}/split`, { method:'POST', body:{} }), split);
          if (!answer || dead) return;
          const row = handle.el.querySelector(`[data-request="${CSS.escape(id)}"]`);
          if (row && !calm()) { row.style.overflow = 'hidden'; await row.animate([{ height:`${row.offsetHeight}px`, opacity:1 }, { height:0, paddingBlock:0, opacity:0 }], { duration:200, easing:'ease', fill:'forwards' }).finished.catch(() => {}); }
          await Promise.all([readTopic(), load({ keep:true, moving:true })]);
          offer('On its own now', 'Open', () => openTopic(answer.topic.id));
        }
        else if (undo) { undo.classList.add('fms-working'); await unmerge(shown.id, [undo.dataset.unmerge]); undo.classList.remove('fms-working'); }
        else if (act === 'topic-status' || act === 'topic-type') {
          const name = act === 'topic-status' ? 'status' : 'type', button = at('[data-act]');
          ui.menu(button, { label:name === 'status' ? 'Status' : 'Type', items:(name === 'status' ? statusItems : typeItems)(shown.data.topic[name]), onSelect:(item) => { save(name, item.id, button); } });
        }
        else if (act === 'history') { shown.history = !shown.history; const button = at('[data-act]'); button.setAttribute('aria-expanded', String(shown.history)); button.nextElementSibling.classList.toggle('open', shown.history); }
        else if (act === 'retry') { shown.error = null; readTopic(); }
      });
    }

    /** A picture, as large as there is room for. */
    async function view(from){
      const over = document.createElement('dialog');
      over.className = 'fmr-view'; over.setAttribute('aria-modal', 'true'); over.setAttribute('aria-label', from.getAttribute('aria-label') || 'Picture');
      over.innerHTML = `<div class="fmr-view-body"></div><button type="button" class="fmr-view-x" aria-label="Close">${ui.icon('fa-xmark')}</button>`;
      el.appendChild(over);
      const leave = () => { over.classList.remove('in'); const gone = () => { viewer?.destroy(); over.close(); over.remove(); from.focus?.({ preventScroll:true }); }; if (calm()) gone(); else setTimeout(gone, 200); };
      let viewer = null;
      over.addEventListener('cancel', (event) => { event.preventDefault(); leave(); });
      over.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); leave(); } });
      over.querySelector('.fmr-view-x').addEventListener('click', leave);
      over.showModal(); void over.offsetWidth; over.classList.add('in');
      try { viewer = (await import(file('image-viewer/image-viewer.js'))).mount(over.firstElementChild, { url:from.dataset.picture, alt:from.getAttribute('aria-label') || 'Picture' }); }
      catch (_) { leave(); say('The picture could not be opened', '', false); }
    }

    // ---- Keys for agents ------------------------------------------------------------------------------------

    function openKeys(){
      const mine = {}, shown = { keys:null, made:null, error:'', scope:'read', name:'', days:'90' };
      if (page.topic) { page.topic = ''; grid.update({ selected:'' }); moved('close'); }
      panel = root.FirstMateSidePanel.open(el, {
        id:'keys', label:'Keys for agents', width:420, header:'<h2 class="fmr-title-said">Keys for agents</h2>',
        mount(body){ body.innerHTML = '<div class="fms-in-panel fmr-keys"></div>'; return {}; },
        onClose(){ if (panel === mine.panel) panel = null; }
      });
      mine.panel = panel;
      const area = panel.body.firstElementChild;
      const when = (value) => S.dateNear(new Date(value).toISOString());
      const keyHtml = (key) => `<li data-key="${esc(key.id)}"><span class="fmr-key"><b>${esc(key.name)}</b><small>${esc(`${key.scope === 'write' ? 'Read and write' : 'Read'}, until ${when(key.expires_at)}`)}</small></span><small${S.tip(`${key.prefix}… made by ${key.created_by}, ${when(key.created_at)}`)}>${esc(key.last_used_at ? `Used ${when(key.last_used_at)}` : 'Not used yet')}</small>${ui.iconButton({ label:'Revoke', icon:'fa-trash', attrs:`data-revoke="${esc(key.id)}"` })}</li>`;
      const drawKeys = () => {
        const keys = arr(shown.keys).filter((key) => key.active);
        ui.patch(area, `${shown.made ? `<div class="fmr-made fms-enter" data-key="made-${esc(shown.made.id)}"><span>Shown only once</span><div><code>${esc(shown.made.key)}</code>${ui.button({ label:'Copy', icon:'fa-copy', attrs:'data-act="copy"' })}</div></div>` : ''}
          <form class="fmr-make" data-key="make"><input class="fms-input" name="name" maxlength="120" value="${esc(shown.name)}" placeholder="Name" aria-label="Name" autocomplete="off" required><div>${ui.segments([{ id:'read', label:'Read' }, { id:'write', label:'Read and write' }], shown.scope, { attr:'data-scope', label:'What it may do' })}${ui.select({ name:'days', value:shown.days, label:'How long it works', options:[[7, '7 days'], [30, '30 days'], [90, '90 days'], [365, '1 year']].map(([value, label]) => ({ value, label })) })}<button type="submit" class="fms-btn primary" data-submit><span>Make key</span></button></div></form>
          ${shown.error ? ui.state({ icon:'fa-triangle-exclamation', title:shown.error, retry:true }) : shown.keys ? keys.length ? `<ul class="fmr-key-list" data-key="list">${keys.map(keyHtml).join('')}</ul>` : ui.state({ icon:'fa-key', title:'No keys' }) : ui.skeleton(3, { lead:false })}`);
      };
      const read = async () => { try { shown.keys = (await api('/keys')).keys; shown.error = ''; } catch (error) { if (!shown.keys) shown.error = error.message; } if (mine.panel.isOpen()) drawKeys(); };
      area.addEventListener('input', ({ target }) => { if (target.name === 'name' || target.name === 'days') shown[target.name] = target.value; });
      area.addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = event.target, name = clean(form.elements.name.value);
        if (!name) { form.elements.name.focus(); return; }
        const made = await write(() => api('/keys', { method:'POST', body:{ name, scope:shown.scope, days:Number(form.elements.days.value) } }), form.querySelector('[data-submit]'));
        if (!made) return;
        shown.made = made; shown.name = ''; form.elements.name.value = '';
        await read(); area.querySelector('[data-act="copy"]')?.focus();
      });
      area.addEventListener('click', async (event) => {
        const at = (selector) => event.target.closest(selector), scope = at('[data-scope]'), revoke = at('[data-revoke]'), act = at('[data-act]')?.dataset.act;
        if (scope) { shown.scope = scope.dataset.scope; area.querySelectorAll('[data-scope]').forEach((one) => one.setAttribute('aria-checked', String(one === scope))); }
        else if (act === 'copy') {
          const button = at('[data-act]');
          try { await root.navigator.clipboard.writeText(shown.made.key); button.innerHTML = `${ui.icon('fa-check')}<span>Copied</span>`; setTimeout(() => { button.innerHTML = `${ui.icon('fa-copy')}<span>Copy</span>`; }, 1600); }
          catch (_) { const range = document.createRange(); range.selectNodeContents(area.querySelector('code')); const selection = root.getSelection(); selection.removeAllRanges(); selection.addRange(range); }
        }
        else if (act === 'retry') { shown.error = ''; drawKeys(); read(); }
        else if (revoke) {
          if (!(await ui.confirm(revoke, { title:'Revoke this key?', confirmLabel:'Revoke', tone:'danger' }))) return;
          const id = revoke.dataset.revoke;
          if (!(await write(() => api(`/keys/${encodeURIComponent(id)}`, { method:'DELETE' }), revoke))) { read(); return; }
          if (shown.made?.id === id) shown.made = null;
          read();
        }
      });
      drawKeys(); read();
    }

    // ---- Starting and leaving -------------------------------------------------------------------------------

    function onClick(event){
      const at = (selector) => event.target.closest(selector);
      if (at('.fmsp')) return;
      const box = at('[data-pick]'), filter = at('[data-filter]'), clear = at('[data-clear]'), button = at('[data-act]');
      if (box) { pick(box.dataset.pick, event.shiftKey); return; }
      if (filter) { openFilter(filter.dataset.filter, filter); return; }
      if (clear) { clearFilter(clear.dataset.clear); return; }
      switch (button?.dataset.act) {
        case 'filters': chooseFilter(button); break;
        case 'keys': if (panel?.id === 'keys') panel.close(); else openKeys(); break;
        case 'sort': ui.menu(button, { label:'Sort', align:'end', items:Object.entries(SORTS).map(([id, label]) => ({ id, label, chosen:id === page.sort })), onSelect:(item) => { if (item.id !== page.sort) { page.sort = item.id; filtersChanged(); } } }); break;
        case 'merge': askMerge(button); break;
        case 'bar-status': askStatus(button); break;
        case 'unpick': unpick(); break;
        case 'more': loadMore(); break;
        case 'clear': page.filters = noFilters(); el.querySelector('[data-search]').value = ''; filtersChanged(); break;
        case 'retry': page.options ? load() : start(); break;
      }
    }
    function onSearch(event){
      if (!event.target.matches('[data-search]')) return;
      clearTimeout(typing);
      typing = setTimeout(() => { const q = clean(event.target.value); if (q === page.filters.q) return; page.filters.q = q; filtersChanged(); }, 260);
    }
    function onKey(event){
      if (event.key === 'Escape' && event.target.matches?.('[data-search]') && event.target.value) { event.preventDefault(); event.stopPropagation(); event.target.value = ''; onSearch(event); }
      else if (event.key === 'Escape' && picked.size && !panel && !event.defaultPrevented) { event.preventDefault(); unpick(); }
    }

    async function start(){
      const slow = setTimeout(() => { if (!el.firstChild) el.innerHTML = '<span class="fmr-turning" role="status" aria-label="Loading"></span>'; }, 200);
      try {
        await shared();
        if (dead) return;
        S = root.FirstMateScreens; ui = S.ui; kit = root.FirstMatePeople.kit; esc = S.esc;
      } catch (error) {
        clearTimeout(slow);
        if (dead) return;
        el.textContent = error.message; return;
      }
      clearTimeout(slow);
      if (!grid) {
        el.innerHTML = `<header class="fmr-head"><div class="fmr-name">${ui.icon('fa-inbox')}<h1>Requests</h1></div>${ui.search({ value:page.filters.q })}<div class="fmr-tools">${ui.iconButton({ label:'Filters', icon:'fa-filter', attrs:'data-act="filters" aria-haspopup="menu"' })}${ui.iconButton({ label:'Keys for agents', icon:'fa-key', attrs:'data-act="keys"' })}</div></header>
          <div class="fmr-line" data-line></div>
          <div class="fms-scroll" data-list><div data-grid></div><div class="fmr-more" data-more hidden></div></div>
          <div class="fmr-said" data-said hidden></div>
          <div class="fmr-bar" data-bar role="toolbar" aria-label="Selected requests" inert></div>`;
        grid = root.FirstMateDataGrid.create(el.querySelector('[data-grid]'), { label:'Requests', columns:COLUMNS, rows:[], rowId:(row) => row.id, rowLabel:(row) => `${row.title}, ${plural(row.organizations, 'company', 'companies')}`, loading:true, skeleton:8, cls:'fmr-grid', cardWidth:640,
          rowClass:(row) => picked.has(row.id) ? 'fmr-picked' : '', detail:(row) => [statusOf(row.status).label, plural(row.people, 'person', 'people'), day(row.latest_at)].join(', '), onOpen:(row) => { if (page.topic !== row.id || !panel) openTopic(row.id); } });
        const list = el.querySelector('[data-list]');
        list.addEventListener('pointerdown', onDown);
        watcher = new root.IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting) && page.more !== 'failed') loadMore(); }, { root:list, rootMargin:'400px' });
        watcher.observe(el.querySelector('[data-more]'));
        el.addEventListener('click', onClick); el.addEventListener('input', onSearch); el.addEventListener('keydown', onKey);
        root.addEventListener('focus', look); document.addEventListener('visibilitychange', look);
      }
      page.error = null;
      // The view is only a preference: without it every column shows.
      const views = fetch(`${base.replace(/\/internal\/product-requests$/, '')}/config-library/read/collection_view`).then((response) => response.ok ? response.json() : null).catch(() => null);
      try { const [options, answer] = await Promise.all([api('/options'), views]); page.options = options; page.view = arr(answer?.entries).find((entry) => entry.id === 'product_requests.topics')?.data || null; }
      catch (error) { if (dead) return; page.error = error; draw(); return; }
      if (dead) return;
      const list = load();
      if (page.topic) openTopic(page.topic, '');
      await list;
    }

    const started = start();
    return {
      ready:started,
      /** Somewhere else in this page: Back, Forward or a link. */
      show(route){
        const next = readRoute(route), same = writeRoute({ ...next, topic:'' }) === writeRoute({ ...page, topic:'' });
        const topic = next.topic !== page.topic;
        Object.assign(page, next);
        if (!page.options) return;
        const box = el.querySelector('[data-search]');
        if (document.activeElement !== box) box.value = page.filters.q;
        if (!same) load();
        if (!topic) return;
        if (page.topic) openTopic(page.topic, ''); else { grid.update({ selected:'' }); if (panel?.topic) panel.close('back'); }
      },
      refresh:() => page.options ? load({ keep:true }) : undefined,
      destroy(){
        dead = true; clearTimeout(typing); endDrag();
        root.removeEventListener('focus', look); document.removeEventListener('visibilitychange', look);
        watcher?.disconnect(); root.FirstMateSidePanel?.of(el)?.close('host'); grid?.destroy(); el.remove();
      }
    };
  }

  root.FirstMateStaffRequests = { mount };
})(window);
