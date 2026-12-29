/* public/libraries/apps/finance/list.js
 *
 * The one list of money (docs/architecture/financials-app.md): what came in, what went out, or one project's both. Its
 * choices are data (config library kind collection_view, finance.<in|out|project>.<id>): each has a question for the
 * server, its columns, its order, and, when all of it can be settled at once, one button. The columns are declared here.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, obj, arr, num, esc, ui, money, dateNear, monthLabel, dayKey, addDays } = core;

  /** The days a period means, today's words for them. */
  const PERIODS = [
    ['', () => t('period_any', 'Any time')],
    ['month', () => t('period_month', 'This month')],
    ['last_month', () => t('period_last_month', 'Last month')],
    ['quarter', () => t('period_quarter', 'This quarter')],
    ['year', () => t('period_year', 'This year')],
    ['last_year', () => t('period_last_year', 'Last year')]
  ];
  const DATES = /^(\d{4}-\d\d-\d\d)?\.\.(\d{4}-\d\d-\d\d)?$/;
  /** A period as an address may say it: its id, a month (2026-11), or one or two days however they are joined. '' for anything else. */
  function periodId(value){
    const said = clean(value).toLowerCase().replace(/^this_/, '');
    if (!said || PERIODS.some(([id]) => id === said) || DATES.test(said)) return said === '..' ? '' : said;
    const days = said.match(/\d{4}-\d\d-\d\d/g), month = /^(\d{4})-(\d\d)$/.exec(said);
    if (month) return `${said}-01..${dayKey(new Date(Number(month[1]), Number(month[2]), 0))}`;
    return days ? `${days[0]}..${days.at(-1)}` : '';
  }
  /** What a period is called: its name, or the days chosen. */
  const periodWord = (id) => { const own = DATES.exec(clean(id)); return own ? [own[1] ? dateNear(own[1]) : '', own[2] ? dateNear(own[2]) : ''].join(' \u2013 ').trim() : (PERIODS.find(([one]) => one === id) || PERIODS[0])[1](); };
  /** Asks for the first and the last day; answers `from..through`, or null. */
  async function askDates(anchor, now = ''){
    const own = DATES.exec(clean(now)) || [], days = own.length ? { from:own[1], through:own[2] } : periodDays(now);
    const said = await ui.form(anchor, { align:'end', title:t('period_dates', 'Dates'), submitLabel:t('show', 'Show'), fields:[{ id:'from', label:t('from', 'From'), type:'date', value:clean(days.from) }, { id:'through', label:t('through', 'To'), type:'date', value:clean(days.through) }], submit:async () => true });
    if (!said) return null;
    const [from, through] = [clean(said.from), clean(said.through)].sort((a, b) => (a && b ? a.localeCompare(b) : 0));
    return from || through ? `${from}..${through}` : '';
  }
  function periodDays(id){
    const own = DATES.exec(clean(id));
    if (own) return { ...(own[1] ? { from:own[1] } : {}), ...(own[2] ? { through:own[2] } : {}) };
    const now = new Date(), year = now.getFullYear(), month = now.getMonth();
    const span = (from, until) => ({ from:dayKey(from), through:addDays(dayKey(until), -1) });
    if (id === 'month') return span(new Date(year, month, 1), new Date(year, month + 1, 1));
    if (id === 'last_month') return span(new Date(year, month - 1, 1), new Date(year, month, 1));
    if (id === 'quarter') { const start = month - month % 3; return span(new Date(year, start, 1), new Date(year, start + 3, 1)); }
    if (id === 'year') return span(new Date(year, 0, 1), new Date(year + 1, 0, 1));
    if (id === 'last_year') return span(new Date(year - 1, 0, 1), new Date(year, 0, 1));
    return {};
  }

  /** What an outgoing amount looks like where both directions are listed: with a minus, never in red. */
  const signed = (record, cents) => (record.direction === 'out' && cents ? core.minus(cents, record.currency) : money(cents, record.currency));
  const QUICK_WORDS = {
    remind:['fa-bell', () => t('remind', 'Remind')], invoice:['fa-file-invoice-dollar', () => t('invoice', 'Invoice')], review:['fa-check', () => t('review', 'Review')], pay:['fa-money-check-dollar', () => t('record_payment', 'Record payment')], record_payment:['fa-credit-card', () => t('take_payment', 'Take payment')],
    apply:['fa-arrow-right-arrow-left', () => t('apply', 'Apply')], respond:['fa-reply', () => t('respond', 'Respond')], quickbooks_retry:['fa-rotate', () => t('send_again', 'Send again')], send:['fa-paper-plane', (record) => (core.typeOf(record) === 'invoice' ? t('send', 'Send') : t('send_invoice', 'Send invoice'))], funded:['fa-check', () => t('mark_funded', 'Mark funded')]
  };

  const left = new Map();
  function mount(host, ctx){
    const project = clean(ctx.scope.project_id);
    const collection = `finance.${project ? 'project' : ctx.params.direction === 'out' ? 'out' : 'in'}`;
    // Where it was left, until the page is loaded again; what the address names comes first.
    const keptAt = `${collection}|${project}`, before = ctx.params.widget ? {} : obj(left.get(keptAt)), asks = ['list', 'q', 'period', 'sort'].some((key) => clean(ctx.params[key])), from = asks ? ctx.params : before;
    const sortFrom = (value) => { const [id, dir] = clean(value).split('.'); return id && ['asc', 'desc'].includes(dir) ? { id, dir } : null; };
    const place = { list:clean(from.list), q:clean(from.q), period:periodId(from.period), sort:sortFrom(from.sort), pages:1 };
    const findNow = () => ({ q:place.q, period:place.period, sort:place.sort ? `${place.sort.id}.${place.sort.dir}` : '' });
    /** The address and the memory say what is looked for. */
    function keep(replace = true){
      if (ctx.params.widget) return;
      left.set(keptAt, { list:place.list, ...findNow() });
      if (ctx.routed) ctx.go({ list:place.list, ...(project ? {} : { find:findNow() }) }, { replace, quiet:true });
    }
    // `end` lets the app put its own buttons at the end of the one row of tools (a project has no header of its own).
    host.innerHTML = '<div class="fms-tools fmf-list-tools"><div class="fmf-tools-main" data-tools></div><div class="fmf-tools-end" data-tools-end></div></div><div class="fms-scroll" data-rows></div>';
    ctx.params.end?.(host.querySelector('[data-tools-end]'));
    const tools = host.querySelector('[data-tools]'), rowsHost = host.querySelector('[data-rows]');
    let grid = null, kept = null, keptFor = '', searching = !!place.q, typing = 0, selected = '', dead = false;

    const data = ctx.data;
    const summaryName = core.queryName('summary', { project_id:project });
    const used = () => obj(obj(data.get(summaryName)).used);
    const choices = () => core.choicesOf(data.get('views'), collection, used());
    const choice = () => { const all = choices(); return all.find((view) => view.id === place.list) || only() || all[0] || null; };
    /** A tile is one list: before there is anything in it, it is that list, empty. */
    const only = () => { const key = `${collection}.${place.list}`, view = ctx.params.tile && obj(data.get('views'))[key]; return view ? { id:place.list, key, ...view } : null; };
    const sortNow = () => place.sort || obj(choice()).sort || { id:'date', dir:'desc' };
    function question(){
      const view = choice();
      if (!view) return '';
      const sort = sortNow();
      return core.queryName('records', { ...obj(view.filters), ...periodDays(place.period), q:place.q, sort:sort.id, dir:sort.dir, counts_for:choices().map((one) => one.key), pages:place.pages > 1 ? place.pages : '' });
    }
    const watch = data.watch(['views', summaryName], draw);
    let asked = '';
    function ask(){ const next = question(); if (next === asked) return; asked = next; watch.use(['views', summaryName, ...(next ? [next] : [])]); }

    /** The columns, in the words of the collection. Which ones show, and in what order, is the view's. */
    function columns(){
      const company = !project, both = collection === 'finance.project';
      const shown = (record, cents) => (core.TYPES[core.typeOf(record)]?.unpriced ? '' : both ? signed(record, cents) : money(cents, record.currency));
      const totals = obj(obj(kept).totals), currency = clean(obj(data.get(summaryName)).currency) || 'USD', one = arr(kept?.records).length > 1;
      // In a list of what is owed the figure an item keeps is what is still open; everywhere else it is the amount.
      const owing = arr(obj(choice()).columns).some((column) => column.id === 'open') && !arr(obj(choice()).columns).some((column) => column.id === 'amount');
      const priced = arr(obj(choice()).columns).some((column) => ['open', 'amount'].includes(column.id));
      // On one project the customer is the same person in every row, so what came in is named by what it is.
      const typed = (record) => [core.typeWord(core.typeOf(record)), clean(record.number)].filter(Boolean).join(' ');
      const mine = (record) => both && record.direction !== 'out';
      const named = (record) => (mine(record) ? core.recordTitle(record) : core.recordName(record));
      // A list of payments does not say on every row that it is a payment.
      const only = String(arr(obj(obj(choice()).filters).types).join() || clean(obj(obj(choice()).filters).types)).split(',')[0];
      const plain = (record) => { const said = core.recordUnder(record); return only === core.typeOf(record) && said === core.typeWord(only) ? '' : said; };
      const under = (record, card) => (!mine(record) ? plain(record) : core.recordTitle(record) !== typed(record) ? typed(record) : card && record.method ? core.methodWord(record.method) : '');
      // An item has no columns to say it: when it is due while something is open on it, else the day it was.
      const dayOf = (record) => (record.due_date && (num(record.open_cents) || !record.date) ? t('due_on', 'Due {date}', { date:dateNear(record.due_date) }) : record.date ? dateNear(record.date) : '');
      // As wide as the longest of its buttons is: words are never cut, nor drawn past the edge.
      const actWidth = Math.max(110, ...arr(kept?.records).map(quickOf).filter(Boolean).map((id) => Math.ceil(QUICK_WORDS[id][1]({ type:'scheduled' }).length * 7.6) + 56));
      const cardState = (record) => `<small class="fmf-card-state">${core.stateMark(record)}</small>`;
      return [
        { id:'name', lead:true, sortable:true, min:both ? 236 : 190, label:collection === 'finance.out' ? t('col_who_out', 'Vendor') : both || !arr(obj(choice()).columns).some((column) => column.id === 'project') ? t('col_what', 'What') : t('col_who', 'Customer'), value:named,
          render:(record, { card }) => ui.name(named(record), esc([card ? dayOf(record) : '', under(record, card), card && company ? clean(obj(record.project).title) : ''].filter(Boolean).join(' \u00b7 ')), core.recordMark(record)) },
        ...(company ? [{ id:'project', label:t('col_project', 'Project'), hideEmpty:true, min:176, value:(record) => clean(obj(record.project).title) }] : []),
        { id:'date', label:t('col_date', 'Date'), sortable:true, min:84, width:'92px', value:(record) => clean(record.date), render:(record) => esc(record.date ? dateNear(record.date) : '') },
        { id:'due', label:t('col_due', 'Due'), sortable:true, hideEmpty:true, min:84, width:'92px', value:(record) => clean(record.due_date), render:(record) => (record.due_date ? `<span class="${record.state === 'overdue' ? 'fms-neg' : ''}">${esc(dateNear(record.due_date))}</span>` : '') },
        { id:'method', label:t('col_method', 'Method'), hideEmpty:true, min:104, width:'118px', value:(record) => clean(record.method), render:(record) => esc(record.method ? core.methodWord(record.method) : '') },
        { id:'category', label:t('col_category', 'Category'), hideEmpty:true, min:110, width:'136px', value:(record) => clean(record.category) },
        { id:'state', label:t('col_state', 'Status'), min:120, width:'132px', inCard:!priced && !!arr(obj(choice()).columns).length, value:(record) => clean(record.state), render:(record) => core.stateMark(record) },
        { id:'files', label:'', hideEmpty:true, min:40, width:'40px', cls:'fmf-c-mark', value:(record) => num(record.files), render:(record) => (num(record.files) ? `<i class="fas fa-paperclip fmf-dim" aria-hidden="true"${core.tip(t('files_count', 'Files: {count}', { count:record.files }))}></i>` : '') },
        { id:'quickbooks', label:'', hideEmpty:true, min:44, width:'44px', cls:'fmf-c-mark', value:(record) => clean(obj(record.quickbooks).state), render:(record) => quickbooksMark(record) },
        { id:'open', label:t('col_open', 'Open'), type:'money', sortable:true, hideEmpty:true, main:owing, value:(record) => num(record.open_cents), render:(record, { card }) => `${num(record.open_cents) ? esc(money(record.open_cents, record.currency)) : ''}${card ? cardState(record) : ''}`, ...(one && totals.open_cents ? { total:() => esc(money(totals.open_cents, currency)) } : {}) },
        { id:'amount', label:t('col_amount', 'Amount'), type:'money', sortable:true, main:!owing, value:(record) => num(record.amount_cents), render:(record, { card }) => `${esc(shown(record, record.amount_cents))}${card ? cardState(record) : ''}`, ...(one && !both && obj(choice()).id !== 'all' && totals.amount_cents ? { total:() => esc(money(totals.amount_cents, currency)) } : {}) },
        { id:'act', label:'', min:actWidth, width:`${actWidth}px`, cls:'fmf-c-act', priority:3, align:'end', hideEmpty:true, value:quickOf, render:(record) => { const id = quickOf(record); return id ? ui.button({ label:QUICK_WORDS[id][1](record), tone:'quiet', attrs:`data-row-act="${id}"` }) : ''; } }
      ];
    }
    /** The one thing a record waits for, as the server says it, when this person may do it. */
    const quickOf = (record) => (QUICK_WORDS[record.next] && ctx.canDo(record.next, record) ? record.next : '');
    function quickbooksMark(record){
      const sync = record.quickbooks;
      if (!sync) return '';
      const word = sync.state === 'failed' ? clean(sync.message) || t('qb_failed', 'QuickBooks did not take it') : sync.state === 'waiting' ? t('qb_waiting', 'Waiting for QuickBooks') : t('qb_sent', 'In QuickBooks');
      return `<span class="fmf-qb ${esc(sync.state)}"${core.tip(word)} role="img" aria-label="${esc(word)}">qb</span>`;
    }

    function drawTools(){
      const all = choices(), now = choice(), counts = obj(obj(kept).view_counts), bulk = obj(BULK[obj(now).action]);
      tools.classList.toggle('tight', searching || !!place.period);
      const strip = core.choiceStrip(all, now, (view) => (view.id === 'all' ? 0 : num(counts[view.key])));
      ui.patch(tools, `${strip}<span class="fms-gap"></span>
        ${bulk.action && ctx.can(bulk.action) && num(kept?.count) ? ui.button({ label:bulk.label(), icon:bulk.icon, attrs:'data-bulk' }) : ''}
        <div class="fmf-find${searching ? ' open' : ''}">${ui.search({ value:place.q, label:t('search', 'Search') })}${ui.iconButton({ label:t('search', 'Search'), icon:'fa-magnifying-glass', attrs:'data-find' })}</div>
        ${place.period ? ui.button({ label:periodWord(place.period), icon:'fa-calendar', attrs:'data-period data-chosen aria-haspopup="menu"' }) : ui.iconButton({ label:t('period', 'Period'), icon:'fa-calendar', attrs:'data-period aria-haspopup="menu"' })}`);
    }
    const BULK = {
      remind_all:{ action:'remind.all', icon:'fa-bell', label:() => t('remind_all', 'Remind all'), form:'remind' },
      invoice_all:{ action:'invoice.all', icon:'fa-file-invoice-dollar', label:() => t('invoice_all', 'Invoice all'), form:'invoice_many' },
      accept_all:{ action:'accept.all', icon:'fa-check-double', label:() => t('accept_all', 'Accept all'), form:'receipt_many' }
    };

    function draw(){
      if (dead) return;
      ask();
      const view = choice(), answer = asked ? data.get(asked) : null, error = (asked && data.error(asked)) || (data.error('views') && t('views_failed', 'The lists could not be loaded.'));
      if (error && !answer) { grid?.destroy(); grid = null; rowsHost.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true }); return; }
      // Rows stay until the next ones are here: going down the list or typing never blanks it.
      const same = keptFor === `${place.list}|${place.period}`;
      if (answer) { kept = answer; keptFor = `${place.list}|${place.period}`; }
      const loading = !answer && !(kept && same);
      if (view) drawTools();
      if (rowsHost.querySelector(':scope > .fms-state')) rowsHost.replaceChildren();
      const rows = loading ? [] : arr(kept?.records), byMonth = obj(view).group === 'month' && sortNow().id === 'date';
      const next = {
        label:clean(obj(view).title) || t('records', 'Records'), rows, loading, rowId:(record) => record.id, rowLabel:(record) => `${[core.recordName(record), core.amount(record, arr(obj(view).columns).some((column) => column.id === 'open') ? core.leads(record) : record.amount_cents), core.stateOf(record).label].filter(Boolean).join(', ')}`,
        columns:[...core.columnsFor(columns(), view), ...(arr(obj(view).columns).length ? columns().filter((column) => column.id === 'act') : [])],
        sort:sortNow(), presorted:true, onSort(sort){ place.sort = sort; place.pages = 1; keep(); draw(); }, selected, onOpen:(record) => ctx.openRecord(record.id, { record }),
        rowClass:(record) => (['void', 'refunded', 'lost'].includes(record.state) ? 'fmf-gone' : ''), cardWidth:560,
        groups:byMonth ? [...new Set(rows.map((record) => clean(record.date).slice(0, 7)))].map((month) => ({ id:month, label:month ? monthLabel(`${month}-15`) : t('no_date', 'No date') })) : null, groupOf:byMonth ? (record) => clean(record.date).slice(0, 7) : null,
        totalLabel:t('total', 'Total'),
        empty:{ icon:place.q || place.period ? 'fa-magnifying-glass' : 'fa-check', title:place.q || place.period ? t('nothing_found', 'Nothing found') : t('nothing_here', 'Nothing here'), action:place.q || place.period ? '' : startHtml() }
      };
      if (grid) grid.update(next); else grid = window.FirstMateDataGrid.create(rowsHost, next);
      ctx.changed();
    }

    /** What puts the first record on a list that has none. */
    function startHtml(){
      const id = collection === 'finance.out' ? 'receipt' : 'invoice';
      return ctx.can(`new.${id}`) ? ui.button({ label:id === 'receipt' ? t('start_receipt', 'Add a receipt') : t('start_invoice', 'Send an invoice'), icon:id === 'receipt' ? 'fa-receipt' : 'fa-file-invoice-dollar', attrs:`data-start-with="${id}"` }) : '';
    }
    function choose(id){ if (id === obj(choice()).id) return; Object.assign(place, { list:id, sort:null, pages:1 }); keep(false); draw(); rowsHost.scrollTop = 0; }
    function onClick(event){
      const at = event.target;
      const seg = at.closest('[data-choice]');
      if (seg) { choose(seg.dataset.choice); return; }
      const menu = at.closest('[data-choice-menu]');
      if (menu) { const counts = obj(obj(kept).view_counts); ui.menu(menu, { align:'start', items:choices().map((view) => ({ label:clean(view.title), chosen:view.id === obj(choice()).id, hint:view.id !== 'all' && num(counts[view.key]) ? String(counts[view.key]) : '', onSelect:() => choose(view.id) })) }); return; }
      const period = at.closest('[data-period]');
      if (period) {
        const choosePeriod = (id) => { place.period = id; place.pages = 1; keep(); draw(); };
        ui.menu(period, { align:'end', items:[...PERIODS.map(([id, word]) => ({ label:word(), chosen:id === place.period, onSelect:() => choosePeriod(id) })), { label:t('period_dates', 'Dates'), chosen:DATES.test(place.period), onSelect:() => void askDates(period, place.period).then((id) => { if (id !== null && !dead) choosePeriod(id); }) }] });
        return;
      }
      if (at.closest('[data-find]')) { searching = true; drawTools(); tools.querySelector('[data-search]').focus(); return; }
      if (at.closest('[data-bulk]')) { ctx.openNew(BULK[choice().action].form, { filters:obj(choice().filters) }); return; }
      const first = at.closest('[data-start-with]');
      if (first) { ctx.openNew(first.dataset.startWith); return; }
      const quick = at.closest('[data-row-act]');
      if (quick) { const record = arr(kept?.records).find((one) => one.id === quick.closest('[data-dg-row]')?.dataset.dgRow); if (record) void ctx.act(quick.dataset.rowAct, record, quick); return; }
      if (at.closest('[data-act="retry"]')) { rowsHost.replaceChildren(); void data.reload(['views', summaryName, ...(asked ? [asked] : [])]); }
    }
    function onInput(event){
      if (!event.target.matches('[data-search]')) return;
      clearTimeout(typing);
      typing = setTimeout(() => { place.q = clean(event.target.value); place.pages = 1; keep(); draw(); }, 220);
    }
    function onFocusOut(event){ if (event.target.matches?.('[data-search]') && !clean(event.target.value)) { searching = false; drawTools(); } }
    function onKey(event){ if (event.key === 'Escape' && event.target.matches?.('[data-search]')) { event.preventDefault(); event.stopPropagation(); event.target.value = ''; clearTimeout(typing); place.q = ''; event.target.blur(); keep(); draw(); tools.querySelector('[data-find]')?.focus({ preventScroll:true }); } }
    // Near the end the next page is read: one step at a time, and only while there is one.
    function onScroll(){
      if (!kept?.next_cursor || !asked || data.loading(asked)) return;
      if (rowsHost.scrollHeight - rowsHost.scrollTop - rowsHost.clientHeight < 600) { place.pages += 1; draw(); }
    }
    host.addEventListener('click', onClick); host.addEventListener('input', onInput); host.addEventListener('focusout', onFocusOut); host.addEventListener('keydown', onKey);
    rowsHost.addEventListener('scroll', onScroll, { passive:true });
    draw();
    // Taken up where it was left: the address says so too.
    if (!asks && (place.list || place.q || place.period || place.sort)) keep();
    let shown = false;

    return {
      show(target){
        const list = clean(target?.list);
        if (target && 'record' in target && clean(target.record) !== selected) { selected = clean(target.record); grid?.update({ selected }); }
        const find = { ...obj(target?.find), period:periodId(obj(target?.find).period) }, now = findNow(), other = target?.find && ['q', 'period', 'sort'].some((key) => clean(find[key]) !== now[key]);
        // First shown at an address that names nothing: it stays as it was left.
        const bare = !shown && !list && !['q', 'period', 'sort'].some((key) => clean(find[key]));
        if (target && 'list' in target && !bare && (list !== place.list || other)) { Object.assign(place, { list, sort:null, pages:1, ...(target.find ? { q:clean(find.q), period:find.period, sort:sortFrom(find.sort) } : {}) }); searching = !!place.q; draw(); }
        shown = true;
      },
      setActive(value){ watch.pause(!value); },
      refresh:() => data.reload(),
      serialize:() => ({ list:place.list, period:place.period, q:place.q }),
      context(){
        const view = choice();
        return { view:collection.slice(8), list:obj(view).id || '', list_title:clean(obj(view).title), count:num(kept?.count), totals:obj(kept).totals || {}, search:place.q, period:place.period, record:selected || undefined, suggest:kept && !num(kept.count) && !place.q ? 'empty' : obj(view).id || '' };
      },
      /** The question on screen, for Export. */
      question:() => ({ ...obj(obj(choice()).filters), ...periodDays(place.period), q:place.q, sort:sortNow().id, dir:sortNow().dir }),
      destroy(){ dead = true; clearTimeout(typing); watch.stop(); grid?.destroy(); host.removeEventListener('click', onClick); host.removeEventListener('input', onInput); host.removeEventListener('focusout', onFocusOut); host.removeEventListener('keydown', onKey); }
    };
  }

  core.periods = PERIODS; Object.assign(core, { periodId, periodDays, periodWord, askDates });
  core.defineView('list', { mount });
})();
