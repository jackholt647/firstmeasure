/* public/libraries/apps/payroll/ledger.js
 *
 * The earnings ledger as a list (GP-743): every earning, what is left of it to pay and when it can be paid. The widgets
 * payroll.ledger and payroll.commissions are this screen; `params.kind` keeps one kind of pay, `from`, `through` and
 * `include_projected` narrow it as the published `records` do. Without a first day it starts 90 days back and "Show
 * earlier" goes further. Opening a row opens the person's pay, which says why.
 */
(function(){
  'use strict';

  const core = window.FirstMatePayrollCore;
  if (!core) return;
  const { clean, arr, num, obj, t, esc, ui, money, minus, dateNear:dateLabel, dayKey, addDays, kindLabel } = core;
  const PAGE = 100, DAYS = 90;

  /* Where an earning is: [words, tone]. */
  function stateOf(entry){
    if (entry.state === 'void') return [t('void', 'Void'), 'muted'];
    if (entry.state === 'projected') return obj(entry.metadata).review_required ? [t('held', 'Held for review'), 'warn'] : [t('projected', 'Projected'), 'neutral'];
    if (num(entry.remaining_cents) === 0) return [t('in_a_run', 'In a pay run'), 'ok'];
    return num(entry.applied_cents) ? [t('partly_in_run', 'Partly in a pay run'), 'info'] : [t('waiting_run', 'Waiting for a pay run'), 'info'];
  }
  const amount = (cents, currency) => (num(cents) < 0 ? `<span class="fmp-neg">${esc(minus(cents, currency))}</span>` : esc(money(cents, currency)));
  // Nothing is left of what was voided.
  const leftOf = (entry) => (entry.state === 'void' ? 0 : num(entry.remaining_cents));
  const words = (entry) => [entry.payee?.name, entry.project_title, kindLabel(entry.kind), entry.description, stateOf(entry)[0]].map(clean).join(' ').toLowerCase();

  core.defineView('ledger', {
    mount(host, ctx){
      const { params } = ctx;
      const sourceFrom = (from) => `records?${new URLSearchParams(Object.entries({ kind:params.kind, from, through:params.through, include_projected:params.include_projected === false ? 'false' : '' }).filter(([, value]) => clean(value)))}`;
      const open = !clean(params.from);
      let from = clean(params.from) || addDays(clean(params.through) || dayKey(), -DAYS), source = sourceFrom(from);
      let search = clean(params.search), limit = PAGE;
      host.innerHTML = `<div class="fmp-tools fmp-ledger-tools" hidden>${ui.search({ value:search })}</div><div class="fmp-scroll" data-ledger></div>`;
      const tools = host.querySelector('.fmp-ledger-tools'), body = host.querySelector('[data-ledger]');
      let grid = null, failed = '', sort = { id:'date', dir:'desc' }, previous = null;
      const all = () => arr(ctx.data.get(source) || previous);
      const found = () => { const asked = search.toLowerCase(); return asked ? all().filter((entry) => words(entry).includes(asked)) : all(); };
      const columns = [
        { id:'person', label:t('person', 'Person'), lead:true, sortable:true, min:180, value:(entry) => core.payeeName(entry.payee), render:(entry, { card }) => ui.person(entry.payee, { sub:card ? [entry.project_title, params.kind ? '' : kindLabel(entry.kind), ['void', 'projected'].includes(entry.state) ? '' : dateLabel(entry.eligible_at), params.kind || ['void', 'projected'].includes(entry.state) ? stateOf(entry)[0] : ''].map(clean).filter(Boolean).join(' \u00b7 ') : '' }) },
        { id:'project', label:t('project', 'Project'), hideEmpty:true, sortable:true, priority:2, value:(entry) => clean(entry.project_title), render:(entry) => esc(clean(entry.project_title)) },
        ...(params.kind ? [] : [{ id:'kind', label:t('kind', 'Kind'), sortable:true, priority:3, min:124, value:(entry) => kindLabel(entry.kind), render:(entry) => esc(kindLabel(entry.kind)) }]),
        { id:'state', label:t('state', 'State'), sortable:true, priority:1, min:160, value:(entry) => stateOf(entry)[0], render:(entry) => { const [label, tone] = stateOf(entry); return ui.status({ label, tone }); } },
        { id:'date', label:t('payable_from', 'Can be paid'), sortable:true, priority:5, value:(entry) => clean(entry.eligible_at), render:(entry) => esc(dateLabel(entry.eligible_at)) },
        { id:'left', label:t('left_to_pay', 'Left to pay'), type:'money', sortable:true, priority:4, value:(entry) => leftOf(entry), render:(entry) => (leftOf(entry) ? amount(leftOf(entry), entry.currency) : '<span class="fmp-muted">\u2013</span>') },
        { id:'amount', label:t('amount', 'Amount'), type:'money', main:true, sortable:true, priority:0, value:(entry) => num(entry.amount_cents), render:(entry) => amount(entry.amount_cents, entry.currency) }
      ];
      // Sorted before it is cut to a page: the grid only ever sees the rows it draws.
      function sorted(list){
        const value = columns.find((column) => column.id === sort.id)?.value;
        if (!value) return list;
        const order = sort.dir === 'desc' ? -1 : 1;
        return [...list].sort((a, b) => { const x = value(a), y = value(b); return order * (typeof x === 'number' ? x - y : String(x).localeCompare(String(y))); });
      }
      function draw(){
        // What could not be read is said, and nothing read before stays on screen as if it still were so.
        const error = ctx.data.error(source);
        if (error) {
          if (error === failed) return;
          failed = error; grid?.destroy(); grid = null; tools.hidden = true;
          body.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true });
          return;
        }
        if (failed) { failed = ''; body.replaceChildren(); }
        const rows = sorted(found()), loading = ctx.data.loading(source);
        tools.hidden = !search && all().length < 8;
        const next = {
          label:params.kind ? kindLabel(params.kind) : t('earnings_ledger', 'Earnings ledger'), columns, loading,
          rows:rows.slice(0, limit), empty:{ icon:'fa-receipt', title:search ? t('nothing_found', 'Nothing found') : t('no_earnings_yet', 'No earnings yet') }
        };
        if (!grid) {
          grid = window.FirstMateDataGrid.create(body, {
            ...next, rowId:(entry) => entry.id, sort, cardWidth:480, onSort(next){ sort = next; limit = PAGE; draw(); },
            rowLabel:(entry) => `${core.payeeName(entry.payee)}, ${money(entry.amount_cents, entry.currency)}`,
            ...(ctx.can('earnings.why') ? { onOpen:(entry) => ctx.openPerson(entry.payee) } : {})
          });
        } else grid.update(next);
        const left = rows.length - limit, more = body.querySelector('[data-act="more"]');
        if (!loading && left > 0) {
          const label = t('show_more_n', 'Show {n} more', { n:Math.min(left, PAGE) });
          if (more) more.querySelector('span').textContent = label;
          else body.insertAdjacentHTML('beforeend', `<div class="fmp-ledger-more">${ui.button({ label, tone:'quiet', attrs:'data-act="more"' })}</div>`);
        } else more?.parentElement.remove();
        drawEarlier(loading || left > 0);
      }
      // What lies before the first day read, once everything after it is on screen.
      function drawEarlier(waiting){
        const shown = body.querySelector('[data-act="earlier"]');
        if (!open || waiting) { shown?.parentElement.remove(); return; }
        const label = t('show_before', 'Show before {date}', { date:dateLabel(from) });
        if (shown) shown.querySelector('span').textContent = label;
        else body.insertAdjacentHTML('beforeend', `<div class="fmp-ledger-more">${ui.button({ label, tone:'quiet', attrs:'data-act="earlier"' })}</div>`);
      }
      function earlier(){
        const kept = all();
        from = addDays(from, -DAYS);
        const next = sourceFrom(from);
        watch.stop();
        source = next; previous = kept;
        watch = ctx.data.watch([source], draw);
        draw();
      }
      const onInput = (event) => { if (event.target.matches('[data-search]')) { search = clean(event.target.value); limit = PAGE; draw(); } };
      const onClick = (event) => {
        const act = event.target.closest('[data-act]')?.dataset.act;
        if (act === 'more') { limit += PAGE; draw(); }
        else if (act === 'earlier') earlier();
        else if (act === 'retry') ctx.data.reload([source]);
      };
      host.addEventListener('input', onInput);
      host.addEventListener('click', onClick);
      let watch = ctx.data.watch([source], draw);
      draw();
      return {
        setActive:(on) => watch.pause(!on),
        refresh:() => ctx.data.reload([source]),
        serialize:() => ({ search }),
        context:() => ({ suggest:'list', rows:found().length, ...(params.kind ? { kind:params.kind } : {}), ...(search ? { search } : {}) }),
        destroy(){ watch.stop(); grid?.destroy(); host.removeEventListener('input', onInput); host.removeEventListener('click', onClick); }
      };
    }
  });
})();
