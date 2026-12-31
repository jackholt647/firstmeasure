/* public/libraries/apps/presentation-activity/core.js
 *
 * What presentations did while they were shown (GP-807): what every screen here stands on, over app-screens.js. The
 * screens are the company's page (overview.js), one presentation with its slides (one.js), a project's visits (visits.js)
 * and the tiles of a dashboard (dashboard.js). Every figure is the server's (documents/modules/presentation-activity-*.ts);
 * nothing here adds up or guesses. Loaded when one of them is first opened. docs/architecture/presentation-visuals.md,
 * "What is recorded".
 *
 *   FirstMatePresentationActivity.open(host, { orgId, module, back, onPlace })   the page, at a presentation when one is named
 *   FirstMatePresentationActivity.mountView('visits', host, { orgId }, { scope:{ project } })
 *   FirstMatePresentationActivity.setting(host, orgId)                           the company's switch, for both settings pages
 */
(function(root){
  'use strict';
  if (root.FirstMatePresentationActivity) return;
  const S = root.FirstMateScreens;
  if (!S) return;
  const { clean, obj, arr, num, esc, ui, tip, dayKey, addDays, dateNear, monthLabel } = S;
  const REV = '20261231-gp807a';
  const SRC = String(document.currentScript?.src || '');

  // ---- The server ------------------------------------------------------------------------------------------

  const query = (values) => { const entries = Object.entries(obj(values)).map(([key, value]) => [key, clean(value)]).filter(([, value]) => value).sort(); return entries.length ? `?${new URLSearchParams(entries)}` : ''; };
  const address = (orgId, path, values) => `${new URL(root.PlatformAPI.baseUrl().replace(/\/platform\/?$/, '/document-modules'), location.href).href.replace(/\/$/, '')}/organizations/${encodeURIComponent(orgId)}${path}${query(values)}`;
  const request = (orgId, path, values, options) => root.PlatformAPI.request(address(orgId, path, values), options);
  const at = (id) => `/presentation-activity/presentations/${encodeURIComponent(id)}`;

  const core = S.create({
    id:'presentation-activity', src:SRC, rev:REV, css:'activity.css', updated:'fm:presentation-activity:refresh',
    files:{ overview:'overview.js', one:'one.js', visits:'visits.js' },
    actions:{
      'view':{ all:['view_projects'], operation:['presentation-activity.summary', 'presentation-activity.presentation', 'presentation-activity.visits'] },
      'settings':{ all:['manage_company_settings'], operation:'presentation-activity.settings.save' }
    },
    // The slides are as they were published: read once.
    steady:['slides'],
    resources:{
      summary:({ orgId, args }) => request(orgId, '/presentation-activity', args),
      one:({ orgId, args:{ id, ...args } }) => request(orgId, at(id), args),
      slides:({ orgId, args }) => request(orgId, `${at(args.id)}/slides`),
      visits:({ orgId, scope }) => request(orgId, `/projects/${encodeURIComponent(scope.project)}/presentation-activity`),
      settings:({ orgId }) => request(orgId, '/presentation-activity/settings').then((answer) => ({ ...obj(answer.settings), events_days:answer.events_days }))
    }
  });
  const { t } = core;
  const name = (resource, values) => `${resource}${query(values)}`;

  // ---- Words -----------------------------------------------------------------------------------------------

  const formats = new Map();
  const unit = (value, of) => { const key = `${of}|${S.locale() || ''}`; if (!formats.has(key)) formats.set(key, new Intl.NumberFormat(S.locale(), { style:'unit', unit:of, unitDisplay:'narrow', maximumFractionDigits:0 })); return formats.get(key).format(value); };
  const number = (value) => { const key = `n|${S.locale() || ''}`; if (!formats.has(key)) formats.set(key, new Intl.NumberFormat(S.locale())); return formats.get(key).format(num(value)); };
  /** "1 time", "12 times": `text` for one and `more` for others; the catalogs hold the one ICU text a language needs. */
  const counted = (key, one, more, count, values) => t(key, num(count) === 1 ? one : more, { ...values, count:num(count) === 1 || !root.PlatformLanguage?.text ? number(count) : num(count) });
  const times = (count) => counted('times', '{count} time', '{count} times', count), seen = (count) => counted('saw_it_n', 'Seen {count} time', 'Seen {count} times', count);
  const known = (value) => value !== null && value !== undefined;
  /** 42s, 3m 20s, 14m, 1h 20m. */
  function lasted(ms){
    const seconds = Math.max(0, Math.round(num(ms) / 1000)), minutes = Math.round(seconds / 60);
    if (seconds < 60) return unit(seconds, 'second');
    if (seconds < 600) return [unit(Math.floor(seconds / 60), 'minute'), seconds % 60 ? unit(seconds % 60, 'second') : ''].filter(Boolean).join(' ');
    if (minutes < 60) return unit(minutes, 'minute');
    return [unit(Math.floor(minutes / 60), 'hour'), minutes % 60 && minutes < 600 ? unit(minutes % 60, 'minute') : ''].filter(Boolean).join(' ');
  }
  /** 0:42, as a video says it: on a slide's picture and beside a bar. */
  function clock(ms){ const seconds = Math.max(0, Math.round(num(ms) / 1000)), hours = Math.floor(seconds / 3600); return `${hours ? `${hours}:${String(Math.floor(seconds % 3600 / 60)).padStart(2, '0')}` : Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`; }
  /** The server gives a share of a hundred. */
  const share = (value) => S.percent(num(value) / 100);
  const outOf = (part, whole) => t('part_of', '{part} of {whole}', { part:number(part), whole:number(whole) });
  const HOW = { in_person:['fa-user-group', () => t('in_person', 'In person')], link:['fa-link', () => t('by_link', 'By link')] };
  const OUTCOME = { signed:() => t('signed', 'Signed'), not_signed:() => t('not_signed', 'Not signed') };

  // ---- Which sittings: one question for the page and the presentation opened from it ------------------------

  const DAYS = { 7:() => t('last_7', 'Last 7 days'), 30:() => t('last_30', 'Last 30 days'), 90:() => t('last_90', 'Last 90 days'), 365:() => t('last_365', 'Last 12 months') };
  function filters(){
    const place = { days:'30', from:'', to:'', person:'', how:'', outcome:'', branch:'' };
    const dates = () => { const to = dayKey(); return place.days ? { from:addDays(to, 1 - num(place.days)), to } : { from:place.from, to:place.to }; };
    return {
      place, question:() => { const { days, ...rest } = place; return { ...rest, ...dates() }; },
      dates:() => (place.days ? DAYS[place.days]() : [dateNear(place.from), dateNear(place.to)].join(' \u2013 '))
    };
  }
  /** The row over a screen: the way back, what it is, and what it is about. `more`: { versions, files:[[of, label]], file(of) }. */
  function tools(host, ctx, find, draw, more = {}){
    const { place } = find, el = document.createElement('div'), chips = document.createElement('div');
    el.className = 'fms-tools fmpa-tools'; chips.className = 'fmpa-chips'; chips.hidden = true;
    host.append(el, chips);
    let options = {};
    const groups = () => [
      ['how', t('how', 'How'), Object.entries(HOW).map(([id, [icon, word]]) => ({ id, name:word(), icon }))],
      ['outcome', t('outcome', 'Outcome'), Object.entries(OUTCOME).map(([id, word]) => ({ id, name:word() }))],
      ['person', t('presented_by', 'Presented by'), arr(options.people).length > 1 || place.person ? arr(options.people) : []],
      ['branch', t('branch', 'Branch'), arr(options.branches).length > 1 || place.branch ? arr(options.branches) : []],
      ['version', t('version', 'Version'), arr(options.versions).length > 1 || place.version ? arr(options.versions).map((row) => ({ id:row.version, name:t('version_since', '{version}, from {day}', { version:row.version, day:dateNear(row.first_day) }) })) : []]
    ].filter(([, , rows]) => rows.length);
    const set = (values) => { Object.assign(place, values); paint(); draw(); };
    function paint(){
      ui.patch(el, `${more.back ? ui.iconButton({ label:t('back', 'Back'), icon:'fa-arrow-left', attrs:'data-back data-key="back"' }) : ''}<h2 data-key="title">${esc(more.title())}</h2><span class="fms-gap" data-key="gap"></span>
        ${ui.button({ label:find.dates(), icon:'fa-calendar', collapse:true, attrs:'data-dates data-key="dates" aria-haspopup="menu"' })}
        ${ui.iconButton({ label:t('filters', 'Filters'), icon:'fa-sliders', attrs:'data-filters data-key="filters" aria-haspopup="menu"' })}
        ${ui.iconButton({ label:t('download', 'Download'), icon:'fa-download', attrs:'data-files data-key="files" aria-haspopup="menu"' })}`);
      const on = groups().flatMap(([key, label, rows]) => (place[key] ? [[key, label, rows.find((row) => row.id === place[key])?.name || place[key]]] : []));
      chips.hidden = !on.length;
      ui.patch(chips, on.map(([key, label, word]) => `<button type="button" class="fms-chip" aria-pressed="true" data-off="${key}" data-key="${key}" aria-label="${esc(t('remove_filter', 'Remove {name}', { name:`${label}: ${word}` }))}">${esc(word)}<i class="fas fa-xmark" aria-hidden="true"></i></button>`).join(''));
    }
    async function chosenDates(anchor){
      const now = find.question(), said = await ui.form(anchor, { align:'end', title:t('dates', 'Dates'), submitLabel:t('show', 'Show'), fields:[{ id:'from', label:t('from', 'From'), type:'date', value:now.from, required:true }, { id:'to', label:t('to', 'To'), type:'date', value:now.to, required:true }] });
      if (said?.from && said.to) set({ days:'', ...(said.from <= said.to ? { from:said.from, to:said.to } : { from:said.to, to:said.from }) });
    }
    host.addEventListener('click', (event) => {
      const hit = (selector) => event.target.closest?.(selector), dates = hit('[data-dates]'), filter = hit('[data-filters]'), files = hit('[data-files]'), off = hit('[data-off]');
      if (hit('[data-back]')) more.back();
      else if (off) set({ [off.dataset.off]:'' });
      else if (dates) ui.menu(dates, { align:'end', label:t('dates', 'Dates'), items:[...Object.entries(DAYS).map(([id, word]) => ({ label:word(), chosen:place.days === id, onSelect(){ set({ days:id, from:'', to:'' }); } })), { separator:true }, { label:t('other_dates', 'Other dates'), chosen:!place.days, onSelect(){ setTimeout(() => void chosenDates(dates), 0); } }] });
      else if (filter) ui.menu(filter, { align:'end', label:t('filters', 'Filters'), items:groups().flatMap(([key, label, rows], index) => [index ? { separator:true } : null, { heading:label }, ...rows.map((row) => ({ label:row.name, chosen:place[key] === row.id, onSelect(){ set({ [key]:place[key] === row.id ? '' : row.id }); } }))].filter(Boolean)) });
      else if (files) ui.menu(files, { align:'end', label:t('download', 'Download'), title:t('download_csv', 'Download as CSV'), items:more.files().map(([label, path, of]) => ({ label, icon:'fa-file-csv', onSelect:() => save(address(ctx.orgId, path, { ...find.question(), of })) })) });
    });
    paint();
    return { offer(next){ options = obj(next); paint(); }, set, paint };
  }
  function save(href){ const link = document.createElement('a'); link.href = href; link.download = ''; link.rel = 'noopener'; document.body.appendChild(link); link.click(); link.remove(); }

  // ---- What more than one screen draws ----------------------------------------------------------------------

  /** A figure, its name, and what it rests on. */
  const figure = ({ key, label, value, under = '', tooltip = '' }) => `<div class="fmpa-figure" data-key="${key}"${tip(tooltip)}><span>${esc(label)}</span><b>${esc(value)}</b><small>${esc(under)}</small></div>`;
  function figures(now, before, needs){
    if (!num(before?.sittings)) before = null; // nothing was recorded yet to set it beside
    const customers = num(now.customers), few = (from) => t('needs', 'Needs {n}', { n:number(from) });
    return [
      figure({ key:'shown', label:t('shown', 'Shown'), value:number(now.sittings), under:before ? t('before', '{n} before', { n:number(before.sittings) }) : '', tooltip:before ? t('before_tip', 'The same number of days just before: {n}', { n:number(before.sittings) }) : '' }),
      figure({ key:'typical', label:t('typical', 'Typical time'), value:known(now.typical_ms) ? lasted(now.typical_ms) : '\u2013', under:known(now.typical_ms) ? (known(before?.typical_ms) ? t('before', '{n} before', { n:lasted(before.typical_ms) }) : '') : few(needs.typical_from), tooltip:t('typical_tip', 'Half took less, half took more') }),
      figure({ key:'customers', label:t('customers', 'Customers'), value:number(customers), under:before ? t('before', '{n} before', { n:number(before.customers) }) : '' }),
      figure({ key:'signed', label:t('signed', 'Signed'), value:known(now.signed_share) ? share(now.signed_share) : number(now.signed), under:outOf(now.signed, customers) }),
      figure({ key:'value', label:t('signed_value', 'Signed value'), value:S.moneyShort(now.signed_cents), under:'' })
    ].join('');
  }
  /** One amount as a line's length, with what it is written beside it. */
  const bar = (part, words, { cls = '', label = '' } = {}) => `<span class="fmpa-bar ${cls}${words ? ' said' : ''}"${label ? ` role="img" aria-label="${esc(label)}"${tip(label)}` : ''}><i style="--part:${Math.max(0, Math.min(1, Math.round(num(part) * 1000) / 1000))}"></i>${words ? `<b>${esc(words)}</b>` : ''}</span>`;

  /** How often it was shown, day by day; a long stretch by week or month. In person stands on the line, by link on top of it. */
  function daysChart(host, answer){
    const { from, to } = answer.range, count = num(answer.range.days), step = count <= 31 ? 'day' : count <= 190 ? 'week' : 'month', columns = new Map();
    const keyOf = (day) => (step === 'day' ? day : step === 'month' ? day.slice(0, 7) : addDays(from, Math.floor(Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000) / 7) * 7));
    for (let day = from; day <= to; day = addDays(day, 1)) { const key = keyOf(day); if (!columns.has(key)) columns.set(key, { from:day, to:day, in_person:0, link:0 }); columns.get(key).to = day; }
    for (const row of arr(answer.days)) { const column = columns.get(keyOf(row.day)); if (column) { column.in_person += num(row.in_person); column.link += num(row.link); } }
    const list = [...columns.values()], most = Math.max(1, ...list.map((row) => row.in_person + row.link)), top = [1, 2, 4, 5, 10, 20, 40, 50, 100, 200, 400, 500, 1000, 2000, 5000, 10000, 50000].find((value) => value >= most) || most;
    const label = (row) => (step === 'month' ? monthLabel(`${row.from.slice(0, 7)}-01`) : row.from === row.to ? dateNear(row.from, { weekday:true }) : `${dateNear(row.from)} \u2013 ${dateNear(row.to)}`), both = list.some((row) => row.in_person) && list.some((row) => row.link);
    const say = (row) => `${label(row)}: ${[['in_person', row.in_person], ['link', row.link]].filter(([, n]) => n).map(([id, n]) => `${number(n)} ${HOW[id][1]().toLocaleLowerCase()}`).join(', ') || t('none', 'none')}`;
    const every = Math.max(1, Math.ceil(list.length / 6)), high = (value) => `${value / top * 100}%`;
    ui.patch(host, `${both ? `<div class="fmpa-legend" data-key="legend">${Object.entries(HOW).map(([id, [, word]]) => `<span class="${id}"><i></i>${esc(word())}</span>`).join('')}</div>` : ''}
      <div class="fmpa-days" data-key="days"><div class="fmpa-days-plot" role="img" aria-label="${esc(`${t('shown', 'Shown')}: ${list.filter((row) => row.in_person + row.link).map(say).join('; ')}`)}">
        ${[top, ...(top >= 2 ? [top / 2] : [])].map((value) => `<span class="fmpa-days-line" style="bottom:${high(value)}"><b>${esc(number(value))}</b></span>`).join('')}
        <div class="fmpa-days-cols">${list.map((row) => `<span class="fmpa-day" data-fm-tooltip="${esc(say(row))}">${row.link ? `<i class="link" style="height:${high(row.link)}"></i>` : ''}${row.in_person ? `<i class="in_person" style="height:${high(row.in_person)}"></i>` : ''}</span>`).join('')}</div></div>
        <div class="fmpa-days-names" aria-hidden="true">${list.map((row, index) => `<span>${index % every ? '' : `<b class="${index / every % 2 ? 'odd' : ''}${index > list.length * .86 ? ' end' : ''}">${esc(step === 'month' ? monthLabel(`${row.from.slice(0, 7)}-01`).replace(/\s?\d{4}\s?/, '') : dateNear(row.from))}</b>`}</span>`).join('')}</div></div>`);
  }
  /** Nothing to show, and why: nothing recorded, or nothing in these dates. */
  function nothing(ctx, answer){
    if (answer.on === false) return ui.state({ icon:'fa-circle-pause', title:t('off', 'Presentation activity is off'), action:ctx.can('settings') ? ui.button({ label:t('turn_on', 'Turn on'), tone:'primary', attrs:'data-turn-on' }) : '' });
    return ui.state({ icon:'fa-chalkboard-user', title:t('nothing_shown', 'Nothing was presented in these dates') });
  }
  const turnOn = (ctx, on = true) => ctx.perform(() => request(ctx.orgId, '/presentation-activity/settings', null, { method:'PUT', body:{ on } }));

  // ---- The slides as pictures --------------------------------------------------------------------------------

  /**
   * Draws slides in the `fmpa-picture` elements given, each when it comes into view: the layout as published, in the
   * company's look. The element is one of its own, so a redraw of the page around it leaves the picture alone.
   * `answer` is `slides?id=…`. Returns { ratio, draw(elements), destroy }.
   */
  function pictures(answer){
    const M = root.FMDocModel, company = obj(answer.company), scope = { org:company.org, params:{ org:company.org }, outputs:{}, computed:{}, customer:company.customer, project:{} };
    const layout = M ? M.resolveBindings(M.deepClone(answer.layout), scope) : answer.layout, paper = M ? M.paperDimensions(layout) : {}, W = num(paper.w_pt) || 960, H = num(paper.h_pt) || 540;
    const width = W * 96 / 72, height = H * 96 / 72, drawn = new Map(), waiting = [];
    let busy = false, dead = false;
    const fit = new ResizeObserver((entries) => { for (const { target, contentRect } of entries) if (contentRect.width && target.firstChild) target.firstChild.style.transform = `scale(${contentRect.width / width})`; });
    const near = new IntersectionObserver((entries) => { for (const { target, isIntersecting } of entries) if (isIntersecting) { near.unobserve(target); waiting.push(target); next(); } }, { rootMargin:'240px' });
    // One at a time: a slide costs a phone some milliseconds, and nothing else should wait for twenty of them.
    function next(){
      if (busy || dead || !waiting.length) return;
      busy = true;
      requestAnimationFrame(() => setTimeout(() => { const el = waiting.shift(); if (el?.isConnected && !dead) paint(el); busy = false; next(); }, 0));
    }
    // What only stands there once somebody taps an option ("See more") is not part of how the slide looks.
    const asShown = (node) => ({ ...node, children:arr(node.children).filter((child) => obj(obj(child.props).part).role !== 'detail').map(asShown) });
    function paint(el){
      const slide = arr(layout.pages).find((one) => one.id === el.dataset.slide), page = slide && asShown(slide);
      if (!page || !root.FMDocRenderer) return;
      const stage = document.createElement('span');
      stage.className = 'fmpa-stage'; stage.inert = true;
      Object.assign(stage.style, { width:`${width}px`, height:`${height}px`, transform:`scale(${el.clientWidth / width})` });
      el.replaceChildren(stage);
      try {
        const handle = root.FMDocRenderer.render(stage, { document:{ ...layout, pages:[page] }, theme:company.theme || null, themeContext:{ overrides:obj(company.theme_vars) }, mode:'static', readonly:true, widgetData:{}, widgetContext:{ preview:true }, scale:1 });
        drawn.set(el, handle); fit.observe(el);
        Promise.resolve(handle?.ready?.()).catch(() => {}).then(() => stage.classList.add('shown'));
      } catch (error) { console.warn('[presentation-activity] a slide could not be drawn', error); el.replaceChildren(); }
    }
    const drop = (el) => { fit.unobserve(el); try { drawn.get(el)?.destroy?.(); } catch (_) {} drawn.delete(el); };
    return {
      ratio:`${W} / ${H}`,
      draw(elements){ for (const el of [...drawn.keys()]) if (!el.isConnected) drop(el); for (const el of elements) if (!drawn.has(el) && !waiting.includes(el)) near.observe(el); },
      destroy(){ dead = true; near.disconnect(); for (const el of [...drawn.keys()]) drop(el); fit.disconnect(); }
    };
  }

  // ---- The page: the company's, and a presentation over it ---------------------------------------------------

  /**
   * options: { orgId, module (a presentation to open at), back() (the way out), onPlace(module) (what is open now, for the address) }
   * -> { show(module), destroy() }
   */
  function open(host, { orgId, module = '', back = null, onPlace } = {}){
    core.ensureStyles();
    host.classList.add('fms', 'fmpa-page');
    const find = filters(), pages = ui.slides(host), context = { orgId }, first = pages.first;
    let now = '', over = null;
    const overview = core.mountView('overview', first, context, { params:{ find, back, open:(id) => go(id) } });
    function go(id, quiet = false){
      const next = clean(id);
      if (next === now) return;
      if (now) { pages.back(); over = null; }
      now = next;
      if (next) pages.push((el) => {
        const view = over = core.mountView('one', el, context, { params:{ id:next, find, back:() => go('') } });
        return () => view.destroy();
      });
      overview.setActive(!next);
      if (!quiet) onPlace?.(next);
    }
    host.addEventListener('keydown', (event) => { if (event.key === 'Escape' && now && !event.defaultPrevented) { event.stopPropagation(); go(''); } });
    if (module) go(module, true);
    return { show:(id) => go(id, true), refresh:() => (over || overview).refresh(), destroy(){ overview.destroy(); pages.destroy(); host.classList.remove('fms', 'fmpa-page'); } };
  }

  // ---- The company's switch ----------------------------------------------------------------------------------

  /** One row, the same in Templates' settings and Settings › Documents; it saves itself. */
  function setting(host, orgId){
    core.ensureStyles();
    const data = core.store(orgId), may = core.allows('settings');
    const label = t('setting', 'Presentation activity');
    const note = (days) => t('setting_tip', 'Records which slides are looked at and for how long, what is opened and what is chosen. Never what somebody types or whose device it is. Kept for {days} days, then only the totals.', { days:number(days) });
    function draw(){
      const now = data.get('settings');
      if (data.error('settings') && !now) { host.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:data.error('settings'), retry:true }); return; }
      ui.patch(host, `<label class="fms-switch fmpa-setting" data-key="row"><span>${esc(label)} <i class="fas fa-circle-info" tabindex="0" role="img" aria-label="${esc(note(now?.events_days))}"${tip(note(now?.events_days))} ${now ? '' : 'hidden'}></i></span><input type="checkbox" role="switch" ${now?.on !== false ? 'checked' : ''} ${now && may ? '' : 'disabled'}></label>`);
      const input = host.querySelector('input');
      if (now) input.checked = now.on !== false;
    }
    host.classList.add('fms', 'fmpa-setting-host');
    host.addEventListener('change', async (event) => {
      const input = event.target.closest('input'), on = input.checked;
      data.put('settings', (now) => ({ ...now, on }));
      if (await core.perform(() => request(orgId, '/presentation-activity/settings', null, { method:'PUT', body:{ on } }), { data }) === null) void data.reload(['settings']);
    });
    host.addEventListener('click', (event) => { if (event.target.closest('[data-act="retry"]')) void data.reload(['settings']); });
    const watch = data.watch(['settings'], draw);
    draw();
    return { destroy(){ watch.stop(); } };
  }

  root.FirstMatePresentationActivity = Object.assign(core, { S, ui, name, address, request, number, counted, times, seen, known, lasted, clock, share, outOf, HOW, OUTCOME, filters, tools, figure, figures, bar, daysChart, nothing, turnOn, pictures, open, setting });
})(window);
