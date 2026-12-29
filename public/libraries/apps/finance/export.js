/* public/libraries/apps/finance/export.js
 *
 * What leaves Financials as a file (docs/architecture/financials-app.md): the list on screen, and the reports. A report
 * is one read of the server over a period; the file is the same question asked with a format, so the page and the paper
 * never disagree. Works for the company and for one project.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, obj, arr, num, esc, ui, money, moneyShort, dateLabel } = core;
  const api = () => window.FinancialsAPI;

  core.defineResource('report', ({ orgId, args:{ kind, ...rest } }) => api().report(orgId, kind, rest));
  /** Customers there is money with, by name: who a statement can be about. */
  core.defineResource('customers', async ({ orgId, args }) => {
    const found = new Map(), answer = await api().records(orgId, { ...args, direction:'in', types:'invoice,scheduled,payment', sort:'name', dir:'asc', limit:100 });
    for (const record of arr(answer.records)) { const { contact_id:id, name } = obj(record.party); if (id && !found.has(id)) found.set(id, { id, name:clean(name), project:clean(obj(record.project).title) }); }
    return [...found.values()].slice(0, 30);
  });

  /* `used` is the summary's word for something not every company has; `project` false is a report of the company only, and
     `whole` one that is of all of a project whenever it was: no period to choose there. */
  const REPORTS = [
    { id:'profit', icon:'fa-chart-line', title:() => t('report_profit', 'Profit'), period:'year', whole:true },
    { id:'invoices', icon:'fa-file-invoice-dollar', title:() => t('report_invoices', 'Invoices and aging'), period:'' },
    { id:'payments', icon:'fa-arrow-down', title:() => t('report_payments', 'Payments'), period:'month' },
    { id:'costs', icon:'fa-arrow-up', title:() => t('report_costs', 'Costs'), period:'month' },
    { id:'tax', icon:'fa-percent', title:() => t('report_tax', 'Sales tax'), period:'last_month', used:'tax', project:false },
    { id:'statement', icon:'fa-envelope-open-text', title:() => t('report_statement', 'Customer statement'), period:'' }
  ];
  const CUSTOM = 'custom';
  const file = (href, name, text, tooltip) => `<a class="fms-btn" href="${esc(href)}" download data-file="${name}" data-key="${name}" aria-label="${esc(tooltip)}"${core.tip(tooltip)}>${ui.icon('fa-download')}<span>${text}</span></a>`;
  /* What was chosen for a report last, on this page: opening one of its records and coming back does not start over. */
  const chosen = new Map();

  function mount(host, ctx){
    const project = clean(ctx.scope.project_id), branch = clean(ctx.scope.branch_id), where = { project_id:project, branch_id:project ? '' : branch }, of = ctx.params.of, data = ctx.data, summaryName = core.queryName('summary', { project_id:project });
    let dead = false, stopPage = null;
    host.innerHTML = '<div class="fmf-export" data-pages></div>';
    const pages = ui.slides(host.querySelector('[data-pages]')), first = pages.first;

    // ---- What can be had ----
    function listLink(){
      const screen = obj(of).screen, question = screen?.question?.();
      if (!question || !['list', 'jobs'].includes(screen.id)) return '';
      const says = screen.context(), direction = { in:t('money_in', 'Money in'), out:t('money_out', 'Money out') }[says.view];
      const title = screen.id === 'jobs' ? t('jobs', 'Jobs') : [direction, clean(says.list_title)].filter(Boolean).join(' \u00b7 ');
      const href = api().csvUrl(ctx.orgId, screen.id === 'jobs' ? 'jobs' : 'records', { ...obj(of.scope), ...question });
      return `<a class="fmf-export-row" data-key="list" href="${esc(href)}" download data-file="list">${ui.mark('fa-table-list')}<span><b>${esc(title || t('this_list', 'This list'))}</b><small>${esc(says.count === undefined ? t('this_list', 'This list') : t('rows_count', 'Rows: {count}', { count:num(says.count) }))}</small></span><em>CSV</em><i class="fas fa-download" aria-hidden="true"></i></a>`;
    }
    const reports = () => { const used = obj(obj(data.get(summaryName)).used); return REPORTS.filter((report) => !(project && report.project === false) && !(report.used && used[report.used] === false)); };
    function drawFirst(){
      if (dead) return;
      ui.patch(first, `${listLink()}<h3 data-key="head">${esc(t('reports', 'Reports'))}</h3>${reports().map((report) => `<button type="button" class="fmf-export-row" data-key="${report.id}" data-report="${report.id}">${ui.mark(report.icon)}<span><b>${esc(report.title())}</b></span><i class="fas fa-chevron-right" aria-hidden="true"></i></button>`).join('')}`);
    }

    // ---- One report ----
    function openReport(report){
      const placeName = [ctx.orgId, project, report.id].join('|'), place = chosen.get(placeName) || { period:report.period, from:'', through:'', contact:null, q:'', open:false };
      chosen.set(placeName, place);
      const needsWho = report.id === 'statement' && !project, dated = !(project && report.whole);
      pages.push((el) => {
        let grid = null, name = '', kept = null, typing = 0;
        el.innerHTML = '<div class="fmf-report"><div class="fmf-report-tools" data-tools></div><div class="fmf-report-body" data-body></div><div class="fms-panel-foot" data-foot hidden></div></div>';
        const tools = el.querySelector('[data-tools]'), body = el.querySelector('[data-body]'), foot = el.querySelector('[data-foot]');
        const watch = data.watch([], draw);
        const days = () => (!dated ? {} : place.period === CUSTOM ? { from:place.from, through:place.through } : core.periodDays(place.period));
        const question = () => ({ ...days(), ...(place.contact ? { contact_id:place.contact.id } : {}), ...(place.open ? { open:'1' } : {}) });
        const ready = () => (!needsWho || !!place.contact) && !(place.period === CUSTOM && place.from && place.through && place.from > place.through);
        function ask(){
          const next = !ready() ? (needsWho && !place.contact ? core.queryName('customers', { ...where, q:place.q }) : '') : core.queryName('report', { kind:report.id, ...where, ...question() });
          if (next !== name) { name = next; watch.use(name ? [name] : []); }
        }
        function drawTools(){
          const period = core.periods.find(([id]) => id === place.period), custom = place.period === CUSTOM;
          const left = `<div class="fmf-head fmf-report-head fms-enter" data-key="${report.id}">${ui.iconButton({ label:t('back', 'Back'), icon:'fa-arrow-left', attrs:'data-back' })}<span><strong>${esc(report.title())}</strong></span></div>`;
          const right = `${report.id === 'invoices' ? ui.button({ label:t('open_only', 'Open only'), icon:place.open ? 'fa-check' : 'fa-filter', attrs:`data-open-only data-key="open" aria-pressed="${place.open}"` }) : ''}${place.contact ? ui.button({ label:place.contact.name, icon:'fa-user', attrs:'data-who data-key="who"', tooltip:t('change_customer', 'Another customer') }) : ''}${!dated || (needsWho && !place.contact) ? '' : `<button type="button" class="fms-btn" data-period data-key="period" aria-haspopup="menu"><span>${esc(custom ? t('period_custom', 'Dates') : period[1]())}</span><i class="fas fa-chevron-down" aria-hidden="true"></i></button>`}`;
          if (frame) { frame.header(left, report.title()); frame.actions(right); }
          ui.patch(tools, `${frame ? '' : `${left}${right}`}<div class="fms-folded fmf-dates${custom ? ' open' : ''}" data-key="dates"><div><div class="fms-row"><label class="fms-field"><span>${esc(t('from', 'From'))}</span><input class="fms-input" type="date" data-from></label><label class="fms-field${place.from && place.through && place.from > place.through ? ' bad' : ''}"><span>${esc(t('through', 'To'))}</span><input class="fms-input" type="date" data-through></label></div></div></div>`);
        }
        const say = (type, value, currency, brief = false) => {
          if (value === null || value === undefined || value === '') return type === 'text' || type === 'date' || type === 'state' ? '' : t('not_known', 'Not known');
          if (type === 'money') return num(value) < 0 ? `\u2212${(brief ? moneyShort : money)(-num(value), currency)}` : (brief ? moneyShort : money)(value, currency);
          return type === 'percent' ? core.percent(value) : type === 'date' ? dateLabel(value) : type === 'state' ? core.stateOf({ state:value }).label : String(value);
        };
        function columns(answer){
          const { currency } = answer, list = arr(answer.columns), lead = list[0]?.id, main = [...list].reverse().find((column) => column.type === 'money')?.id;
          return list.map((column, at) => {
            const figure = ['money', 'percent', 'number'].includes(column.type), total = answer.total && column.id in answer.total ? answer.total[column.id] : undefined;
            return { id:column.id, label:clean(column.label), type:column.type === 'money' ? 'money' : figure ? 'number' : 'text', lead:column.id === lead, main:column.id === main, priority:column.id === main ? 0 : at, hideEmpty:column.type === 'text' && column.id !== lead, ...(column.id === lead ? { min:128 } : ['number', 'invoice', 'check'].includes(column.id) ? { min:152, width:'152px' } : {}),
              value:(row) => (figure ? (row[column.id] ?? 'x') : clean(row[column.id])),
              render:(row) => (column.id === lead ? ui.name(say(column.type, row[column.id], currency)) : column.type === 'state' ? (row[column.id] ? core.stateMark({ ...row, state:row[column.id] }) : '') : `<span class="${row[column.id] === null || row[column.id] === undefined ? 'fms-muted' : ''}">${esc(say(column.type, row[column.id], currency))}</span>`),
              ...(total !== undefined && column.id !== lead ? { total:() => esc(say(column.type, total, currency)) } : {}) };
          });
        }
        function bars(answer){
          const list = arr(answer.bars), most = Math.max(0, ...list.map((bar) => Math.abs(num(bar.amount_cents))));
          if (!most) return '';
          return `<ul class="fmf-bars">${list.map((bar) => `<li data-key="${esc(bar.id)}"><span>${esc(bar.label)}</span><i class="fmf-bar ${esc(bar.tone || '')}" aria-hidden="true"><i style="inline-size:${Math.abs(num(bar.amount_cents)) / most * 100}%"></i></i><b class="fms-num">${esc(say('money', bar.amount_cents, answer.currency, true))}</b></li>`).join('')}</ul>`;
        }
        function drawWho(){
          const found = data.get(name), error = data.error(name);
          if (!body.querySelector('[data-who-list]')) { grid?.destroy(); grid = null; body.innerHTML = `<div class="fmf-who">${ui.search({ value:place.q, label:t('customer', 'Customer') })}<div data-who-list></div></div>`; }
          const list = body.querySelector('[data-who-list]');
          if (error && !found) list.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true });
          else if (found) ui.patch(list, found.length ? found.map((one) => `<button type="button" class="fmf-export-row" data-key="${esc(one.id)}" data-contact="${esc(one.id)}">${ui.mark('fa-user')}<span><b>${esc(one.name)}</b>${one.project ? `<small>${esc(one.project)}</small>` : ''}</span></button>`).join('') : ui.state({ icon:'fa-magnifying-glass', title:t('nothing_found', 'Nothing found') }));
          else if (!list.childElementCount) list.innerHTML = ui.skeleton(5);
        }
        function draw(){
          if (dead) return;
          ask(); drawTools();
          foot.hidden = !ready();
          if (ready()) ui.patch(foot, `${report.id === 'statement' && ctx.can('new.statement') ? `${ui.button({ label:t('send', 'Send'), icon:'fa-paper-plane', attrs:'data-send data-key="send"' })}` : ''}<span class="fms-gap"></span>${file(api().reportUrl(ctx.orgId, report.id, 'csv', { ...where, ...question() }), 'csv', 'CSV', t('download_csv', 'Download as CSV'))}${file(api().reportUrl(ctx.orgId, report.id, 'pdf', { ...where, ...question() }), 'pdf', 'PDF', t('download_pdf', 'Download as PDF'))}`);
          if (!name) return;
          if (needsWho && !place.contact) { drawWho(); return; }
          const answer = obj(data.get(name)).report, error = data.error(name);
          if (!answer && error) { grid?.destroy(); grid = null; kept = null; foot.hidden = true; body.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true }); return; }
          if (answer) kept = answer;
          // The last answer stays, dimmed, until the next one is here: another period never blanks the page.
          body.classList.toggle('fmf-waits', !answer && !!kept);
          if (!body.querySelector('[data-top]')) { grid?.destroy(); grid = null; body.innerHTML = '<div class="fmf-report-top" data-top></div><div data-table></div>'; }
          const now = kept || {}, shown = arr(now.columns), rows = arr(now.rows).map((row, at) => ({ id:String(at), ...row }));
          ui.patch(body.querySelector('[data-top]'), kept ? `${arr(now.figures).length ? `<div class="fmf-report-figures" data-key="figures">${now.figures.map((figure) => ui.figure({ label:clean(figure.label), value:say(figure.type, figure.value, now.currency, true), tone:clean(figure.tone), tooltip:clean(figure.tooltip) })).join('')}</div>` : ''}${bars(now)}` : `<div class="fmf-report-figures" data-key="figures">${[1, 2, 3].map(() => ui.figure({ label:' ', value:'', wait:true })).join('')}</div>`);
          const next = {
            label:report.title(), rows, loading:!kept, columns:kept ? columns(now) : [{ id:'name', lead:true, label:'' }, { id:'amount', type:'money', main:true, label:'' }],
            rowId:(row) => row.id, rowLabel:(row) => shown.map((column) => say(column.type, row[column.id], now.currency)).filter(Boolean).join(', '), cardWidth:420, totalLabel:t('total', 'Total'),
            detail:(row) => shown.filter((column, at) => at && column.type !== 'money' && column.type !== 'state').map((column) => say(column.type, row[column.id], now.currency)).filter(Boolean).join(' \u00b7 '),
            onOpen(row){ if (row.record_id) ctx.openRecord(row.record_id); else if (row.project_id && row.project_id !== project) void core.load('record.js').then(() => core.openProject(row.project_id)); },
            rowClass:(row) => (row.record_id || (row.project_id && row.project_id !== project) ? '' : 'fmf-still'), empty:{ icon:'fa-check', title:t('nothing_in_period', 'Nothing in this period') }
          };
          if (grid) grid.update(next); else grid = window.FirstMateDataGrid.create(body.querySelector('[data-table]'), next);
        }
        const choosePeriod = (id) => { if (id === CUSTOM && place.period !== CUSTOM) Object.assign(place, { from:'', through:'' }, core.periodDays(place.period)); place.period = id; draw(); if (id === CUSTOM) { fillDates(); tools.querySelector('[data-from]').focus(); } };
        const fillDates = () => { tools.querySelector('[data-from]').value = place.from; tools.querySelector('[data-through]').value = place.through; };
        const press = (event) => {
          const at = event.target, period = at.closest('[data-period]'), who = at.closest('[data-contact]');
          if (at.closest('[data-back]')) back();
          else if (at.closest('[data-open-only]')) { place.open = !place.open; draw(); }
          else if (period) ui.menu(period, { align:'end', items:[...core.periods.map(([id, word]) => ({ label:word(), chosen:id === place.period, onSelect:() => choosePeriod(id) })), { separator:true }, { label:t('period_custom', 'Dates'), chosen:place.period === CUSTOM, onSelect:() => choosePeriod(CUSTOM) }] });
          else if (who) { place.contact = arr(data.get(name)).find((one) => one.id === who.dataset.contact); body.replaceChildren(); kept = null; draw(); }
          else if (at.closest('[data-who]')) { place.contact = null; kept = null; draw(); body.querySelector('[data-search]')?.focus(); }
          else if (at.closest('[data-send]')) ctx.openNew('statement', { ...question(), ...(place.contact ? { contact:place.contact } : {}) });
          else if (at.closest('[data-act="retry"]')) { body.replaceChildren(); void data.reload([name]); draw(); }
        };
        const pressed = frame?.el || el; // the page is inside the panel: one of them hears a press, not both
        pressed.addEventListener('click', press);
        el.addEventListener('input', (event) => {
          if (!event.target.matches('[data-search]')) return;
          clearTimeout(typing); typing = setTimeout(() => { place.q = clean(event.target.value); draw(); }, 220);
        });
        el.addEventListener('change', (event) => { if (event.target.matches('[data-from],[data-through]')) { place.from = tools.querySelector('[data-from]').value; place.through = tools.querySelector('[data-through]').value; draw(); } });
        draw(); fillDates();
        const stop = () => { clearTimeout(typing); watch.stop(); grid?.destroy(); grid = null; pressed.removeEventListener('click', press); if (stopPage === stop) stopPage = null; };
        // Sliding out it no longer answers for the panel.
        stop.leave = () => { pressed.removeEventListener('click', press); watch.stop(); if (stopPage === stop) stopPage = null; };
        stop.report = () => ({ report:report.id, ...question() }); stop.refresh = () => (name ? data.reload([name]) : null);
        stopPage = stop;
        return stop;
      });
      ctx.changed();
    }

    /** In the panel a report's name, Back and period are the panel's own header: one row, not two. */
    const frame = ctx.params.panel ? window.FirstMateSidePanel.of(ctx.area()) : null, frameHead = frame?.el.querySelector('[data-sp-header]').innerHTML || '';
    function leave(){ if (!pages.back()) return; stopPage?.leave(); frame?.header(frameHead, t('export', 'Export')); frame?.actions(''); }
    // Where the panel has an address, each report has one too: Back goes from a report to the list of them.
    const host_ = obj(of), named = !!ctx.params.panel && host_.routed;
    const back = () => (named ? host_.go({ record:'export' }, { replace:true }) : leave());

    // Escape goes back one page before it closes the panel.
    const onKey = (event) => { if (event.key === 'Escape' && !event.defaultPrevented && pages.depth()) { event.preventDefault(); event.stopPropagation(); back(); } };
    const onClick = (event) => { const at = event.target.closest('[data-report]'); if (!at || !first.contains(at)) return; if (named) host_.go({ record:`export:${at.dataset.report}` }); else void open(at.dataset.report); };
    // The periods and their words are the list's.
    const words = core.periods ? null : core.load('list.js');
    const open = async (id) => { await words; const report = REPORTS.find((one) => one.id === id); if (report && !dead && !pages.depth()) openReport(report); };
    const keys = frame?.el || host; // the panel's header is the report's too
    keys.addEventListener('keydown', onKey); host.addEventListener('click', onClick);
    const watch = data.watch([summaryName], drawFirst);
    first.classList.add('fmf-export-first');
    drawFirst();
    if (clean(ctx.params.place).slice(7)) void open(clean(ctx.params.place).slice(7));
    return {
      show(target){ const report = clean(target?.report) || clean(target?.place).slice(7); if (!report) leave(); else if (stopPage?.report().report !== report) { leave(); void open(report); } },
      refresh:() => stopPage?.refresh(), context:() => ({ export:true, ...(stopPage ? stopPage.report() : {}) }),
      destroy(){ dead = true; watch.stop(); pages.destroy(); keys.removeEventListener('keydown', onKey); host.removeEventListener('click', onClick); }
    };
  }

  core.defineView('export', { mount });
})();
