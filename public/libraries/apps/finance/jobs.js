/* public/libraries/apps/finance/jobs.js
 *
 * What each project makes (docs/architecture/financials-app.md): contract, collected, owed, cost, profit and margin, in
 * the shared grid. Sorting, searching and adding up are the server's. Which columns show, and in what order, is the
 * config library entry finance.jobs (kind collection_view). A row opens the project at its Financials.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, obj, arr, num, esc, ui, money, minus, dateNear } = core;
  const periodOf = (value) => (core.periodId ? core.periodId(value) : clean(value));
  /** Without entries the screen still has its two lists. */
  const PLAIN = [{ id:'open', get title(){ return t('jobs_open', 'Open'); }, filters:{ state:'open' } }, { id:'all', get title(){ return t('jobs_all', 'All'); }, filters:{} }];

  function mount(host, ctx){
    const place = { list:clean(ctx.params.list), q:clean(ctx.params.q), period:periodOf(ctx.params.period), sort:null, pages:1 };
    host.innerHTML = '<div class="fms-tools fmf-jobs-tools" data-tools></div><div class="fms-scroll" data-rows></div>';
    const tools = host.querySelector('[data-tools]'), rowsHost = host.querySelector('[data-rows]'), data = ctx.data;
    /** The address says what is looked for, as Money in's does. */
    const sortFrom = (value) => { const [id, dir] = clean(value).split('.'); return id && ['asc', 'desc'].includes(dir) ? { id, dir } : null; };
    const findNow = () => ({ q:place.q, period:place.period, sort:place.sort ? `${place.sort.id}.${place.sort.dir}` : '' });
    const keep = (replace = true) => { if (ctx.routed && !ctx.params.widget) ctx.go({ list:place.list, find:findNow() }, { replace, quiet:true }); };
    place.sort = sortFrom(ctx.params.sort);
    let grid = null, kept = null, keptFor = '', searching = !!place.q, typing = 0, asked = '', dead = false;
    const watch = data.watch(['views'], draw);
    /** The lists are config library entries, `finance.jobs.<id>`: which jobs, in what order. */
    const choices = () => { const found = core.choicesOf(data.get('views'), 'finance.jobs', {}); return found.length ? found : PLAIN; };
    const view = () => { const all = choices(); return all.find((one) => one.id === place.list) || all[0]; };
    const sortNow = () => place.sort || (obj(view().sort).id ? view().sort : { id:'profit', dir:'desc' });
    const filters = () => { const sort = sortNow(); return { ...obj(view().filters), q:place.q, ...core.periodDays?.(place.period), sort:sort.id, dir:sort.dir }; };
    function ask(){
      const next = core.queryName('jobs', { ...filters(), pages:place.pages > 1 ? place.pages : '' });
      if (next !== asked) { asked = next; watch.use(['views', asked]); }
    }

    const known = (value) => value !== null && value !== undefined;
    /** A cost with work listed and no price yet: the profit beside it is high by what it comes to. */
    const unpriced = (job) => arr(job.unpriced).map(clean).filter(Boolean);
    const notPriced = (job) => (unpriced(job).length ? t('not_priced', '{cost} not priced', { cost:unpriced(job).join(', ') }) : job.so_far ? t('costs_so_far', 'Only costs so far') : '');
    function columns(){
      const totals = obj(kept?.totals), code = (job) => clean(obj(job).currency || kept?.currency) || 'USD', many = arr(kept?.items).length > 1;
      const said = (cents, currency) => (num(cents) < 0 ? minus(cents, currency) : money(cents, currency));
      const unknown = `<span class="fmf-unknown"${core.tip(t('cost_unknown_tip', 'No costs yet'))}>${esc(t('not_known', 'Not known'))}</span>`;
      const total = (key) => (many && known(totals[key]) ? { total:() => esc(said(totals[key], code())) } : {});
      const missing = [num(totals.cost_unknown) ? t('jobs_without_costs', 'Jobs with no costs yet: {count}', { count:num(totals.cost_unknown) }) : '', num(totals.unpriced) ? t('jobs_not_priced', 'Jobs not fully priced: {count}', { count:num(totals.unpriced) }) : '', num(totals.so_far) ? t('jobs_so_far', 'Jobs with only costs so far: {count}', { count:num(totals.so_far) }) : ''].filter(Boolean).join(' \u00b7 ');
      const figure = (id, key, label, more = {}) => ({ id, label, type:'money', sortable:true, value:(job) => num(job[key]), render:(job) => esc(num(job[key]) ? said(job[key], code(job)) : '\u2013'), ...total(key), ...more });
      const margin = (job) => (known(job.margin) ? core.percent(job.margin) : '');
      return [
        { id:'name', lead:true, sortable:true, min:180, label:t('col_project', 'Project'), value:(job) => clean(obj(job.project).title),
          render(job, { card }){ const { title, address } = obj(job.project), under = card ? [t('of_contract', '{collected} of {contract}', { collected:core.moneyShort(job.collected_cents, code(job)), contract:core.moneyShort(job.contract_cents, code(job)) })] : [clean(address).startsWith(clean(title)) ? clean(address).slice(clean(title).length).replace(/^[\s,]+/, '') : clean(address)]; return `${ui.name(title, esc(under.filter(Boolean).join(' \u00b7 ')))}${card ? track(job) : ''}`; } },
        { id:'start', label:t('col_schedule', 'Schedule'), sortable:true, min:132, value:(job) => clean(obj(job.window).start), render:(job) => { const { start, end } = obj(job.window); return start ? esc([dateNear(start), end && end !== start ? dateNear(end) : ''].filter(Boolean).join(' \u2013 ')) : `<span class="fms-muted">${esc(t('not_scheduled', 'Not scheduled'))}</span>`; } },
        ...(!obj(view().filters).state ? [{ id:'state', label:t('col_state', 'Status'), min:100, value:(job) => clean(job.state), render:(job) => ui.status(job.state === 'open' ? { tone:'info', label:t('jobs_open', 'Open') } : { tone:'ok', label:t('jobs_finished', 'Finished') }) }] : []),
        figure('contract', 'contract_cents', t('col_contract', 'Contract')),
        figure('collected', 'collected_cents', t('col_collected', 'Collected'), { min:124, render:(job) => `<span class="fmf-collected">${esc(num(job.collected_cents) ? said(job.collected_cents, code(job)) : '\u2013')}${track(job)}</span>` }),
        figure('owed', 'owed_cents', t('col_owed', 'Owed')),
        figure('cost', 'cost_cents', t('col_cost', 'Cost'), { render:(job) => (known(job.cost_cents) ? esc(said(job.cost_cents, code(job))) : unknown) }),
        figure('profit', 'profit_cents', t('profit', 'Profit'), { main:true,
          render:(job, { card }) => (known(job.profit_cents) ? `<span class="${num(job.profit_cents) < 0 ? 'fms-neg' : ''}">${notPriced(job) && !card ? `<i class="fas fa-circle-info fmf-dim" role="img" aria-label="${esc(notPriced(job))}"${core.tip(notPriced(job))}></i> ` : ''}${esc(said(job.profit_cents, code(job)))}</span>${card && (margin(job) || notPriced(job)) ? `<small class="fmf-card-state fms-muted">${esc(margin(job) || notPriced(job))}</small>` : ''}` : card ? unknown : '<span class="fms-muted">\u2013</span>'),
          ...(many && known(totals.profit_cents) ? { total:() => `${missing ? `<i class="fas fa-circle-info fmf-dim" tabindex="0" role="img" aria-label="${esc(missing)}"${core.tip(missing)}></i> ` : ''}${esc(said(totals.profit_cents, code()))}` } : {}) }),
        { id:'margin', label:t('col_margin', 'Margin'), type:'number', sortable:true, min:76, width:'86px', value:(job) => num(job.margin), render:(job) => (known(job.margin) ? `<span class="${num(job.margin) < 0 ? 'fms-neg' : ''}">${esc(margin(job))}</span>` : notPriced(job) ? `<small class="fms-muted"${core.tip(notPriced(job))}>${esc(unpriced(job).length ? t('not_priced_short', 'Not priced') : t('so_far_short', 'So far'))}</small>` : '<span class="fms-muted">\u2013</span>') }
      ].map((column) => ({ priority:{ start:7, state:6, margin:5, owed:4, collected:3, contract:2, cost:1 }[column.id] ?? 0, ...column }));
    }
    /** Collected as a part of the contract. */
    function track(job){
      const part = num(job.contract_cents) > 0 ? Math.max(0, Math.min(1, num(job.collected_cents) / num(job.contract_cents))) : 0;
      return num(job.contract_cents) > 0 ? `<span class="fmf-track" role="img" aria-label="${esc(t('collected_part', 'Collected: {part}', { part:core.percent(part) }))}"${core.tip(t('collected_part', 'Collected: {part}', { part:core.percent(part) }))}><i style="width:${Math.round(part * 1000) / 10}%"></i></span>` : '';
    }

    function drawTools(){
      tools.classList.toggle('searching', searching);
      ui.patch(tools, `${data.loading('views') ? '' : core.choiceStrip(choices(), view(), () => 0, { few:true })}<span class="fms-gap"></span>
        <div class="fmf-find${searching ? ' open' : ''}">${ui.search({ value:place.q, label:t('search', 'Search') })}${ui.iconButton({ label:t('search', 'Search'), icon:'fa-magnifying-glass', attrs:'data-find' })}</div>
        ${place.period && core.periodWord ? ui.button({ label:core.periodWord(place.period), icon:'fa-calendar', attrs:'data-period data-chosen aria-haspopup="menu"' }) : ui.iconButton({ label:t('period', 'Period'), icon:'fa-calendar', attrs:'data-period aria-haspopup="menu"' })}`);
    }
    function draw(){
      if (dead) return;
      drawTools();
      // The entry says how it is sorted: nothing is asked before it is known.
      if (data.loading('views') || (place.period && !core.periodDays)) { show([], true); return; }
      ask();
      const answer = data.get(asked), error = data.error(asked);
      if (error && !answer) { grid?.destroy(); grid = null; rowsHost.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true }); return; }
      const same = keptFor === `${view().id}|${place.period}`;
      if (answer) { kept = answer; keptFor = `${view().id}|${place.period}`; }
      show(answer || same ? arr(kept?.items) : [], !answer && !(kept && same));
      ctx.changed();
    }
    function show(rows, loading){
      if (rowsHost.querySelector(':scope > .fms-state')) rowsHost.replaceChildren();
      const narrowed = !!(place.q || place.period), of = obj(view().filters);
      const next = {
        label:t('jobs', 'Jobs'), rows, loading, presorted:true, cardWidth:560, columns:core.columnsFor(columns(), view()), rowId:(job) => clean(obj(job.project).id), rowLabel:(job) => clean(obj(job.project).title), totalLabel:t('total', 'Total'),
        sort:sortNow(), onSort(sort){ place.sort = sort; place.pages = 1; keep(); draw(); }, onOpen:(job) => void core.load('record.js').then(() => core.openProject(job.project.id)),
        empty:{ icon:narrowed ? 'fa-magnifying-glass' : 'fa-house-chimney', title:narrowed ? t('nothing_found', 'Nothing found') : of.result === 'loss' ? t('no_losing_jobs', 'No jobs are losing money') : of.state === 'closed' ? t('no_finished_jobs', 'No finished jobs') : t('no_jobs', 'No jobs yet') }
      };
      if (grid) grid.update(next); else grid = window.FirstMateDataGrid.create(rowsHost, next);
    }

    function choose(id){ if (id === view().id) return; place.list = id === choices()[0].id ? '' : id; place.sort = null; place.pages = 1; keep(false); draw(); rowsHost.scrollTop = 0; }
    const periods = () => core.load('list.js');
    function onClick(event){
      const at = event.target, status = at.closest('[data-choice]'), period = at.closest('[data-period]');
      const menu = at.closest('[data-choice-menu]');
      if (menu) { ui.menu(menu, { items:choices().map((one) => ({ label:clean(one.title), icon:clean(one.icon), chosen:one.id === view().id, onSelect:() => choose(one.id) })) }); return; }
      if (status) { choose(status.dataset.choice); return; }
      if (period) { void periods().then(() => { if (!dead) ui.menu(period, { align:'end', items:core.periods.map(([id, word]) => ({ label:word(), chosen:id === place.period, onSelect(){ place.period = id; place.pages = 1; keep(); draw(); } })) }); }); return; }
      if (at.closest('[data-find]')) { searching = true; drawTools(); tools.querySelector('[data-search]').focus(); return; }
      if (at.closest('[data-act="retry"]')) { rowsHost.replaceChildren(); void data.reload(['views', asked]); }
    }
    function onInput(event){
      if (!event.target.matches('[data-search]')) return;
      clearTimeout(typing);
      typing = setTimeout(() => { place.q = clean(event.target.value); place.pages = 1; keep(); draw(); }, 220);
    }
    function onFocusOut(event){ if (event.target.matches?.('[data-search]') && !clean(event.target.value)) { searching = false; drawTools(); } }
    function onKey(event){
      const next = event.target.closest?.('[data-choice]') && { ArrowRight:1, ArrowLeft:-1 }[event.key];
      if (next) { event.preventDefault(); const all = choices(), at = all.findIndex((one) => one.id === view().id); choose(all[(at + next + all.length) % all.length].id); tools.querySelector(`[data-choice="${view().id}"]`)?.focus(); return; }
      if (event.key === 'Escape' && event.target.matches?.('[data-search]')) { event.preventDefault(); event.stopPropagation(); event.target.value = ''; clearTimeout(typing); place.q = ''; event.target.blur(); keep(); draw(); tools.querySelector('[data-find]')?.focus({ preventScroll:true }); }
    }
    // Near the end the next page is read, one at a time.
    function onScroll(){ if (kept?.next_cursor && asked && !data.loading(asked) && rowsHost.scrollHeight - rowsHost.scrollTop - rowsHost.clientHeight < 600) { place.pages += 1; draw(); } }
    host.addEventListener('click', onClick); host.addEventListener('input', onInput); host.addEventListener('focusout', onFocusOut); host.addEventListener('keydown', onKey);
    rowsHost.addEventListener('scroll', onScroll, { passive:true });
    const readPeriod = () => { if (place.period && !core.periodDays) void periods().then(() => { place.period = core.periodId(place.period); draw(); }); };
    readPeriod();
    draw();
    return {
      show(target){
        const find = target?.find, next = { list:target && 'list' in target ? clean(target.list) : place.list, ...(find ? { q:clean(find.q), period:periodOf(find.period), sort:sortFrom(find.sort) } : {}) };
        if (next.list === place.list && (!find || ['q', 'period', 'sort'].every((key) => clean(obj({ ...find, period:next.period })[key]) === findNow()[key]))) return;
        Object.assign(place, { pages:1, ...(next.list === place.list ? {} : { sort:null }) }, next); searching = !!place.q; draw(); readPeriod();
      },
      setActive:(value) => watch.pause(!value),
      refresh:() => data.reload(),
      serialize:() => ({ list:place.list, q:place.q, period:place.period }),
      context:() => ({ view:'jobs', list:view().id, count:num(kept?.count), totals:obj(kept?.totals), search:place.q, period:place.period, sort:sortNow(), suggest:kept && !num(kept.count) && !place.q ? 'empty' : 'jobs' }),
      /** The question on screen, for Export. */
      question:filters,
      destroy(){ dead = true; clearTimeout(typing); watch.stop(); grid?.destroy(); host.removeEventListener('click', onClick); host.removeEventListener('input', onInput); host.removeEventListener('focusout', onFocusOut); host.removeEventListener('keydown', onKey); }
    };
  }

  core.defineView('jobs', { mount });
})();
