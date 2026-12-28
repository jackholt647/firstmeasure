/* public/libraries/apps/payroll/people.js
 *
 * Payroll's people (GP-743): what everyone paid here is owed, when they are next paid, what they can expect and what is
 * wrong. A row opens that person (person.js).
 *
 * What someone is owed comes from the server (`owed` on the dashboard read), the same figure their own page shows: this
 * list never adds it up. The pay dates only say when they are next paid. Projected pay asks every pay rule, so it is read on its own
 * and fills in when it is there.
 */
(function(){
  'use strict';

  const core = window.FirstMatePayrollCore;
  if (!core) return;
  const { clean, arr, obj, num, sum, t, esc, tip, ui, money, minus, dateNear, payeeKey, payeeName, paidAs } = core;

  core.defineView('people', {
    mount(host, ctx){
      const { params } = ctx;
      const projecting = ctx.can('earnings.projected');
      let search = clean(params.search), sort = null, panel = null, shownPerson = '', dead = false;
      host.innerHTML = '<div class="fmp-tools"></div><div class="fmp-scroll"></div>';
      const [tools, body] = host.children;

      // -- Rows --
      function rows(){
        const directory = obj(ctx.data.get('directory')), today = core.dayKey(), people = new Map();
        const known = new Map([['organization_user', directory.users], ['resource_group', directory.resource_groups], ['organization_connection', directory.connections]].flatMap(([type, list]) => arr(list).map((entry) => [`${type}:${clean(entry.id)}`, entry])));
        const row = (payee) => {
          const id = payeeKey(payee);
          if (!people.has(id)) {
            const entry = obj(known.get(id));
            people.set(id, { id, payee:{ ...payee, name:clean(payee.name) || clean(entry.name || entry.display_name), worker_type:clean(payee.worker_type) || clean(entry.worker_classification) }, owed:0, dates:[], currency:'USD', problems:[], projected:null, unresolved:0, expected:'' });
          }
          return people.get(id);
        };
        const paidOn = (payee, cents, date, currency) => { const found = row(payee); if (num(cents) > 0) found.dates.push(clean(date)); if (clean(currency)) found.currency = clean(currency); };
        for (const run of arr(ctx.data.get('dashboard')?.upcoming).filter((entry) => !entry.batch)) for (const line of core.runLines({ occurrence:run })) paidOn(line.payee, line.net, run.pay_date, run.currency);
        for (const batch of arr(ctx.data.get('batches')).filter((entry) => !['paid', 'void'].includes(clean(entry.status)))) for (const item of arr(batch.items).filter((entry) => clean(entry.status) !== 'paid')) paidOn(item.payee, item.net_cents, batch.pay_date, batch.currency);
        for (const entry of arr(ctx.data.get('dashboard')?.owed)) { const found = row(entry.payee); found.owed = num(entry.owed_cents); found.currency = clean(entry.currency) || found.currency; }
        for (const item of arr(ctx.data.get('attention')?.items).filter((entry) => entry.payee)) row(item.payee).problems.push(item);
        for (const entry of arr(ctx.data.get('projected')?.payees)) {
          const found = row({ ...entry.payee, name:entry.payee_name });
          found.projected = num(entry.count) || num(entry.total_cents) ? num(entry.total_cents) : null;
          found.unresolved = num(entry.unresolved_count);
          found.expected = clean(entry.next_expected_on);
        }
        for (const found of people.values()) { found.dates.sort(); found.next = found.dates.find((day) => day >= today) || found.dates.at(-1) || ''; }
        return [...people.values()];
      }
      /** Those owed nothing now are only known once projected pay is read: until then nobody is counted or "not found". */
      const waiting = () => projecting && !ctx.data.get('projected') && ctx.data.loading('projected');
      const matching = (list) => { const asked = search.toLowerCase(); return asked ? list.filter((row) => `${payeeName(row.payee)} ${paidAs(row.payee)} ${row.problems.map((item) => core.problem(item).label).join(' ')}`.toLowerCase().includes(asked)) : list; };

      // -- Columns --
      const none = '<span class="fmp-muted">\u2013</span>';
      const amount = (cents, currency) => (num(cents) < 0 ? `<span class="fmp-neg">${esc(minus(cents, currency))}</span>` : num(cents) ? esc(money(cents, currency)) : none);
      const flags = (row) => {
        const kinds = [...new Map(row.problems.map((item) => [core.problem(item).label, item])).values()];
        const flag = (item) => { const what = core.problem(item); return ui.flag({ label:what.label, tone:what.tone, icon:what.icon, tooltip:what.tooltip, attrs:`data-flag="${esc(item.id)}"` }); };
        return kinds.length ? `<span class="fmp-people-flags">${kinds.slice(0, 2).map(flag).join('')}${kinds.length > 2 ? `<span class="fmp-muted"${tip(kinds.slice(2).map((item) => core.problem(item).label).join(', '))}>+${kinds.length - 2}</span>` : ''}</span>` : '';
      };
      /** What the columns that are not there say, under the name. */
      const more = (row) => [row.next ? t('next_pay_short', 'Next pay {date}', { date:dateNear(row.next) }) : '', row.projected ? t('projected_amount', '{amount} projected', { amount:money(row.projected, row.currency) }) : ''].filter(Boolean).join(' \u00b7 ');
      const projectedCell = (row) => {
        if (!ctx.data.get('projected') && ctx.data.loading('projected')) return '<span class="fmp-p-wait" aria-hidden="true"></span>';
        // It could not be read: said once, in the totals, and never as if there were none.
        if (!ctx.data.get('projected') && ctx.data.error('projected')) return '';
        const reason = t('projected_missing', '{count} could not be worked out', { count:row.unresolved });
        if (row.projected === null) return row.unresolved ? `<span class="fmp-people-unknown"${tip(reason)}>${esc(t('not_worked_out_short', 'Not worked out'))}</span>` : none;
        return `${row.unresolved ? `<i class="fas fa-triangle-exclamation fmp-people-part" role="img" aria-label="${esc(reason)}"${tip(reason)}></i>` : ''}${amount(row.projected, row.currency)}`;
      };
      const currencyOf = (list) => (new Set(list.map((row) => row.currency)).size === 1 ? list[0].currency : '');
      const totalOf = (list, value, note = '') => (currencyOf(list) ? `<span${tip(note)}>${esc(money(sum(list, value), currencyOf(list)))}</span>` : '');
      function columns(list){
        const kinds = new Set(list.map((row) => paidAs(row.payee)));
        const hidden = num(ctx.data.get('projected')?.hidden_payee_count), partial = ctx.data.get('projected')?.truncated || hidden;
        return core.columnsFor('people', [
          { id:'person', label:t('person', 'Person'), lead:true, sortable:true, min:230, value:(row) => payeeName(row.payee), render:(row, { card }) => `<span class="fmp-people-who">${ui.person(row.payee, { sub:card ? more(row) : '' })}${flags(row)}</span>`, total:(all) => (waiting() ? '' : esc(core.howMany(all.map((row) => row.payee)))) },
          ...(kinds.size > 1 ? [{ id:'paid_as', label:t('paid_as', 'Paid as'), sortable:true, priority:4, min:110, value:(row) => paidAs(row.payee), render:(row) => esc(paidAs(row.payee)) }] : []),
          { id:'next_pay', label:t('next_pay_date', 'Next pay date'), sortable:true, priority:2, min:130, value:(row) => row.next || '9999', render:(row) => (row.next ? esc(dateNear(row.next, { weekday:true })) : none) },
          ...(projecting ? [{ id:'projected', label:t('projected', 'Projected'), tooltip:t('projected_tip', 'What their pay rules say they can expect from work not done yet. Never paid until earned.'), type:'money', sortable:true, priority:3, min:130, value:(row) => (row.projected === null ? -1 : row.projected), render:projectedCell, total:(all) => (!ctx.data.get('projected') && ctx.data.error('projected') ? `<i class="fas fa-triangle-exclamation fmp-people-part" role="img" aria-label="${esc(ctx.data.error('projected'))}"${tip(ctx.data.error('projected'))}></i>` : all.some((row) => row.projected !== null) ? totalOf(all, (row) => num(row.projected), partial ? t('projected_partial', 'Not everyone is counted yet.') : '') : '') }] : []),
          { id:'owed', label:t('owed', 'Owed'), tooltip:t('owed_tip', 'Earned and not paid yet, after anything paid outside a pay run.'), type:'money', main:true, sortable:true, priority:0, min:120, value:(row) => row.owed, render:(row) => amount(row.owed, row.currency), total:(all) => totalOf(all, (row) => row.owed) }
        ], ctx.data.get('views'));
      }

      // -- Drawing --
      const grid = window.FirstMateDataGrid.create(body, {
        label:t('people', 'People'), columns:[], rows:[], loading:true, cardWidth:560, rowId:(row) => row.id, rowLabel:(row) => `${payeeName(row.payee)}, ${money(row.owed, row.currency)}`,
        onOpen:(row) => ctx.openPerson(row.payee), onSort(next){ sort = next; }
      });
      function drawTools(){
        const options = core.branchOptions(ctx.data.get('structure'));
        const branches = options.length ? ui.select({ name:'branch', value:ctx.branch, options, label:core.branchWords().Branch }) : '';
        ui.patch(tools, `${ui.search({ value:search, label:t('find_person', 'Find a person') })}${branches ? `<span class="fmp-people-branch" data-key="branch" data-branch>${branches}</span>` : ''}<span class="fmp-gap"></span>${ctx.can('offcycle.record') ? ui.button({ label:t('record_payment_short', 'Record a payment'), icon:'fa-money-bill-wave', collapse:true, attrs:'data-record', tooltip:t('record_payment_tip', 'You paid someone outside the normal pay run. Record it here and their next pay run takes it off, so nobody is paid twice.') }) : ''}`);
      }
      function draw(){
        if (dead) return;
        drawTools();
        const error = ctx.data.error('dashboard') || ctx.data.error('batches');
        const all = rows(), list = matching(all), view = core.viewOf('people', ctx.data.get('views'));
        const start = arr(view.sort)[0] || view.sort;
        grid.update({
          columns:columns(all), rows:error ? [] : list, loading:!error && (['dashboard', 'batches', 'directory'].some((name) => ctx.data.loading(name)) || !list.length && waiting()), selected:shownPerson,
          ...(sort ? {} : { sort:clean(start?.id) ? { id:clean(start.id), dir:clean(start.dir) || 'asc' } : { id:'owed', dir:'desc' } }),
          empty:error ? { icon:'fa-triangle-exclamation', title:error, action:ui.button({ label:t('try_again_short', 'Try again'), icon:'fa-rotate', attrs:'data-act="retry"' }) } : { icon:'fa-user', title:search ? t('nothing_found', 'Nothing found') : t('nobody_paid_yet', 'Nobody has earned anything yet') }
        });
      }

      // -- One person beside the list --
      async function showPerson(id, tab){
        if (id === shownPerson && panel?.isOpen()) { if (tab) panel.show(tab); return; }
        if (!id) { shownPerson = ''; const open = panel; panel = null; open?.close('host'); draw(); return; }
        shownPerson = id;
        draw();
        const [type, ...rest] = id.split(':');
        const payee = rows().find((row) => row.id === id)?.payee || { type, id:rest.join(':') };
        const opened = await ctx.openPersonHere(payee, { tab, onClose(reason){
          if (reason === 'replaced' || reason === 'host' || shownPerson !== id) return;
          shownPerson = ''; panel = null; draw();
          if (ctx.routed) ctx.openPerson(null, { replace:true });
        } });
        if (shownPerson === id) panel = opened; else opened?.close('host');
      }

      // -- Doing --
      const onInput = (event) => { if (event.target.matches('[data-search]')) { search = clean(event.target.value); draw(); } };
      const onChange = (event) => { if (event.target.closest('[data-branch]')) ctx.setBranch(event.target.value); };
      function onClick(event){
        const record = event.target.closest('[data-record]'), flag = event.target.closest('[data-flag]');
        if (record && tools.contains(record)) { core.recordPayment(ctx, record, {}); return; }
        if (body.contains(event.target) && event.target.closest('[data-act="retry"]')) { ctx.data.reload(); return; }
        if (!flag || !body.contains(flag)) return;
        const item = arr(ctx.data.get('attention')?.items).find((entry) => entry.id === flag.dataset.flag);
        // A decision is made at the flag; anything else opens the person, where all of it is.
        if (['held', 'back_pay'].includes(item?.kind)) core.resolveProblem(ctx, item, flag);
        else if (item) ctx.openPerson(item.payee);
      }
      host.addEventListener('input', onInput);
      host.addEventListener('change', onChange);
      host.addEventListener('click', onClick);
      const watch = ctx.data.watch(['dashboard', 'batches', 'directory', 'attention', 'structure', 'vocabulary', 'views', ...(projecting ? ['projected'] : [])], draw);
      draw();
      return {
        show(target){ if (target?.person !== undefined) showPerson(clean(target.person), clean(target.personTab)); },
        setActive:(on) => watch.pause(!on),
        serialize:() => ({ search }),
        context(){
          const list = matching(rows());
          return panel?.isOpen() ? { suggest:'person', ...panel.context() } : { suggest:'list', people:list.length, owed:currencyOf(list) ? money(sum(list, (row) => row.owed), currencyOf(list)) : '', with_problems:list.filter((row) => row.problems.length).length, ...(search ? { search } : {}) };
        },
        destroy(){ dead = true; watch.stop(); grid.destroy(); panel?.close('host'); host.removeEventListener('input', onInput); host.removeEventListener('change', onChange); host.removeEventListener('click', onClick); }
      };
    }
  });
})();
