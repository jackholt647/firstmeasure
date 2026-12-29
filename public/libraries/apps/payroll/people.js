/* public/libraries/apps/payroll/people.js
 *
 * Payroll's people (GP-743): what everyone earned and was paid in the period it shows (this month, unless another is chosen),
 * what they are owed now, when they are next paid and what is wrong. A row opens that person (person.js).
 *
 * Every figure comes from the server: the period's from `people_pay`, what someone is owed from `owed` on the dashboard
 * read, the same figure their own page shows. Only what is owed is about today, and its column says so. The pay dates
 * only say when they are next paid.
 */
(function(){
  'use strict';

  const core = window.FirstMatePayrollCore;
  if (!core) return;
  const { clean, arr, obj, num, sum, t, esc, tip, ui, money, moneyShort, minus, dateNear, spanOf, spanLabel, payeeKey, payeeName, paidAs } = core;

  core.defineView('people', {
    mount(host, ctx){
      const { params } = ctx;
      let span = spanOf(clean(params.period) || (clean(params.from) && clean(params.through) ? `${clean(params.from)}~${clean(params.through)}` : ''));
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
            people.set(id, { id, payee:{ ...payee, name:clean(payee.name) || clean(entry.name || entry.display_name), worker_type:clean(payee.worker_type) || clean(entry.worker_classification) }, owed:0, earned:0, paid:0, dates:[], currency:'USD', problems:[] });
          }
          return people.get(id);
        };
        const paidOn = (payee, cents, date, currency) => { const found = row(payee); if (num(cents) > 0) found.dates.push(clean(date)); if (clean(currency)) found.currency = clean(currency); };
        for (const run of arr(ctx.data.get('dashboard')?.upcoming).filter((entry) => !entry.batch)) for (const line of core.runLines({ occurrence:run })) paidOn(line.payee, line.net, run.pay_date, run.currency);
        for (const batch of arr(ctx.data.get('batches')).filter((entry) => !['paid', 'void'].includes(clean(entry.status)))) for (const item of arr(batch.items).filter((entry) => clean(entry.status) !== 'paid')) paidOn(item.payee, item.net_cents, batch.pay_date, batch.currency);
        for (const entry of arr(ctx.data.get('dashboard')?.owed)) { const found = row(entry.payee); found.owed = num(entry.owed_cents); found.currency = clean(entry.currency) || found.currency; }
        for (const item of arr(ctx.data.get('attention')?.items).filter((entry) => entry.payee)) row(item.payee).problems.push(item);
        for (const entry of arr((pay() || before)?.people)) { const found = row(entry.payee); found.earned = num(entry.earned_cents); found.paid = num(entry.paid_cents); found.currency = found.owed ? found.currency : clean(entry.currency) || found.currency; }
        for (const found of people.values()) { found.dates.sort(); found.next = found.dates.find((day) => day >= today) || found.dates.at(-1) || ''; }
        return [...people.values()];
      }
      /** What was earned and paid in the period. While another one is read, whoever the last had stays, without figures. */
      const payOf = () => `peoplePay?from=${span.from}&through=${span.through}`;
      const pay = () => ctx.data.get(payOf());
      let before = null;
      const waiting = () => !pay() && ctx.data.loading(payOf());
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
      const more = (row) => (!pay() ? '' : [row.earned ? t('earned_amount', 'Earned {amount}', { amount:moneyShort(row.earned, row.currency) }) : '', row.paid ? t('paid_amount', 'Paid {amount}', { amount:moneyShort(row.paid, row.currency) }) : ''].filter(Boolean).join(' \u00b7 '));
      // The figures of a period being read are waited for; one that could not be read is said once, in the totals, never as if there were none.
      const inPeriod = (key) => (row) => (waiting() ? '<span class="fmp-p-wait" aria-hidden="true"></span>' : pay() ? amount(row[key], row.currency) : '');
      const inTotal = (key) => (all) => (waiting() ? '' : pay() ? totalOf(all, (row) => row[key]) : `<i class="fas fa-triangle-exclamation fmp-people-part" role="img" aria-label="${esc(ctx.data.error(payOf()))}"${tip(ctx.data.error(payOf()))}></i>`);
      const currencyOf = (list) => (new Set(list.map((row) => row.currency)).size === 1 ? list[0].currency : '');
      const totalOf = (list, value) => { const cents = sum(list, value), currency = currencyOf(list); return currency ? esc(cents < 0 ? minus(cents, currency) : money(cents, currency)) : ''; };
      function columns(list){
        const kinds = new Set(list.map((row) => paidAs(row.payee)));
        // The period is in the columns' names, so a figure never leaves it to the reader to know which days it is about.
        const period = spanLabel(span, { short:true }), named = ['month', 'year'].includes(span.unit);
        return core.columnsFor('people', [
          { id:'person', label:t('person', 'Person'), lead:true, sortable:true, min:230, value:(row) => payeeName(row.payee), render:(row, { card }) => `<span class="fmp-people-who">${ui.person(row.payee, { sub:card ? more(row) : '' })}${flags(row)}</span>`, total:(all) => (waiting() ? '' : esc(core.howMany(all.map((row) => row.payee))) + (grid.isCard() && currencyOf(all) ? `<small>${esc(more({ earned:sum(all, (row) => row.earned), paid:sum(all, (row) => row.paid), currency:currencyOf(all) }))}</small>` : '')) },
          ...(kinds.size > 1 ? [{ id:'paid_as', label:t('paid_as', 'Paid as'), sortable:true, priority:4, min:110, value:(row) => paidAs(row.payee), render:(row) => esc(paidAs(row.payee)) }] : []),
          { id:'next_pay', label:t('next_pay_date', 'Next pay date'), sortable:true, priority:3, min:130, value:(row) => row.next || '9999', render:(row) => (row.next ? esc(dateNear(row.next, { weekday:true })) : none) },
          { id:'earned', label:named ? t('earned_in', 'Earned in {period}', { period }) : t('earned_during', 'Earned {period}', { period }), tooltip:t('earned_in_tip', 'What they earned for work done then, paid or not.'), type:'money', sortable:true, priority:1, min:150, value:(row) => row.earned, render:inPeriod('earned'), total:inTotal('earned') },
          { id:'paid', label:named ? t('paid_in', 'Paid in {period}', { period }) : t('paid_during', 'Paid {period}', { period }), tooltip:t('paid_in_tip', 'What they were paid on pay dates then, and outside pay runs.'), type:'money', sortable:true, priority:1, min:140, value:(row) => row.paid, render:inPeriod('paid'), total:inTotal('paid') },
          { id:'owed', label:t('owed_now', 'Owed now'), tooltip:t('owed_now_tip', 'Earned and not paid yet as of today, whichever period is shown.'), type:'money', main:true, sortable:true, priority:0, min:120, value:(row) => row.owed, render:(row) => amount(row.owed, row.currency), total:(all) => totalOf(all, (row) => row.owed) }
        ], ctx.data.get('views'));
      }

      // -- Drawing --
      const grid = window.FirstMateDataGrid.create(body, {
        label:t('people', 'People'), columns:[], rows:[], loading:true, cardWidth:560, rowId:(row) => row.id, rowLabel:(row) => `${payeeName(row.payee)}, ${t('owed_now', 'Owed now')} ${money(row.owed, row.currency)}`,
        onOpen:(row) => ctx.openPerson(row.payee), onSort(next){ sort = next; },
        onDraw(el, { card }){ if (card && el.querySelector('[data-dg-row]')) el.dataset.figure = t('owed_now', 'Owed now'); else delete el.dataset.figure; }
      });
      function drawTools(){
        const options = core.branchOptions(ctx.data.get('structure'));
        const branches = options.length ? ui.select({ name:'branch', value:ctx.branch, options, label:core.branchWords().Branch }) : '';
        ui.patch(tools, `${ui.span(span)}<span class="fmp-gap"></span>${ui.search({ value:search, label:t('find_person', 'Find a person') })}${branches ? `<span class="fmp-people-branch" data-key="branch" data-branch>${branches}</span>` : ''}${ctx.can('offcycle.record') ? ui.button({ label:t('record_payment_short', 'Record a payment'), icon:'fa-money-bill-wave', collapse:true, attrs:'data-record', tooltip:t('record_payment_tip', 'You paid someone outside the normal pay run. Record it here and their next pay run takes it off, so nobody is paid twice.') }) : ''}`);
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
          empty:error ? { icon:'fa-triangle-exclamation', title:error, action:ui.button({ label:t('try_again_short', 'Try again'), icon:'fa-rotate', attrs:'data-act="retry"' }) } : { icon:'fa-user', title:search ? t('nothing_found', 'Nothing found') : t('nobody_earned_in', 'Nobody earned anything or is owed: {period}', { period:spanLabel(span) }) }
        });
      }

      // -- The period --
      function showSpan(next){
        if (!next || next.id === span.id) return;
        before = pay() || before;
        span = next;
        // Another branch draws this screen again: the period stays.
        params.period = next.id;
        payWatch.stop();
        payWatch = ctx.data.watch([payOf()], draw);
        draw();
        ctx.changed();
      }
      /** This month is what the page opens on, so its route does not say it. */
      const askSpan = (next) => { if (ctx.routed) ctx.go({ period:next.id === spanOf('').id ? '' : next.id }, { replace:true }); else showSpan(next); };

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
        const step = event.target.closest('[data-span]');
        if (step && tools.contains(step)) { ui.spanPressed(step, span, askSpan); return; }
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
      const watch = ctx.data.watch(['dashboard', 'batches', 'directory', 'attention', 'structure', 'vocabulary', 'views'], draw);
      let payWatch = ctx.data.watch([payOf()], draw);
      draw();
      return {
        show(target){ if (target?.period !== undefined) showSpan(spanOf(target.period)); if (target?.person !== undefined) showPerson(clean(target.person), clean(target.personTab)); },
        setActive:(on) => { watch.pause(!on); payWatch.pause(!on); },
        serialize:() => ({ search, period:span.id }),
        context(){
          const list = matching(rows());
          return panel?.isOpen() ? { suggest:'person', ...panel.context() } : { suggest:'list', people:list.length, period:{ from:span.from, through:span.through }, ...(pay() && currencyOf(list) ? { earned_in_period:money(sum(list, (row) => row.earned), currencyOf(list)), paid_in_period:money(sum(list, (row) => row.paid), currencyOf(list)) } : {}), owed_now:currencyOf(list) ? money(sum(list, (row) => row.owed), currencyOf(list)) : '', with_problems:list.filter((row) => row.problems.length).length, ...(search ? { search } : {}) };
        },
        destroy(){ dead = true; watch.stop(); payWatch.stop(); grid.destroy(); panel?.close('host'); host.removeEventListener('input', onInput); host.removeEventListener('change', onChange); host.removeEventListener('click', onClick); }
      };
    }
  });
})();
