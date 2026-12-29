/* public/libraries/apps/finance/profit.js
 *
 * What one job makes (docs/architecture/financials-app.md): the column beside a project's list, a widget, and beside the
 * assistant. Every figure is the server's (summary of the project). Over a narrow list it is one row that opens
 * downwards; which of the two it is, is the stylesheet's to say.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, obj, arr, num, esc, ui, money, moneyShort, dateNear, tip } = core;
  const known = (value) => value !== null && value !== undefined && value !== '';

  /* Expected profit and profit to date are two figures with two names: one is shown, its choice says which. */
  const SIDES = {
    expected:{ label:() => t('profit_expected', 'Expected profit'), tooltip:() => t('profit_expected_tip', 'The contract less every planned and actual cost'), profit:'profit_cents', cost:'cost_cents' },
    to_date:{ label:() => t('profit_to_date', 'Profit to date'), tooltip:() => t('profit_to_date_tip', 'What was collected less what was spent'), profit:'profit_to_date_cents', cost:'cost_to_date_cents' }
  };
  /** What a record waits for (its `next`), as the list's own button says it. */
  const NEXT = { invoice:['fa-file-invoice-dollar', () => t('invoice', 'Invoice')], send:['fa-paper-plane', () => t('send', 'Send')], remind:['fa-bell', () => t('remind', 'Remind')], record_payment:['fa-arrow-down', () => t('record_payment', 'Record payment')] };
  /** `to`: where a cost with no bill, receipt or expense of its own comes from. */
  const COSTS = {
    material:{ icon:'fa-boxes-stacked', to:'operations' }, equipment:{ icon:'fa-truck-pickup', to:'operations' }, labor:{ icon:'fa-helmet-safety', to:'operations' },
    commission:{ icon:'fa-user-tag', to:'payroll' }, other:{ icon:'fa-receipt', to:'' }
  };
  /*
   * The records a figure is made of, as the question that finds them. `open`: it adds up what is still open of each (`left`: what is on nothing yet), not
   * its amount; `holds` leaves out what the figure does not count.
   */
  const BEHIND = {
    collected:{ label:() => t('collected', 'Collected'), icon:'fa-arrow-down', ask:{ direction:'in', types:'payment,refund,dispute', states:'received,cleared,part_refunded,refunded,done,pending,lost' }, holds:(one) => one.kind !== 'unmatched' && !(one.state === 'pending' && core.typeOf(one) === 'payment') },
    owed:{ label:() => t('owed', 'Owed'), icon:'fa-file-invoice-dollar', open:true, ask:{ direction:'in', types:'invoice,scheduled', states:'due,partial,overdue', sort:'due', dir:'asc' } },
    to_invoice:{ label:() => t('to_invoice', 'To invoice'), icon:'fa-calendar-day', open:true, ask:{ direction:'in', types:'scheduled', sort:'due', dir:'asc' }, holds:(one) => one.kind !== 'retainage' && num(one.open_cents) > 0 },
    retained:{ label:() => t('retained', 'Retained'), icon:'fa-hand-holding-dollar', open:true, ask:{ direction:'in', types:'scheduled' }, holds:(one) => one.kind === 'retainage' },
    unapplied:{ label:() => t('not_applied', 'Not applied'), icon:'fa-arrow-right-arrow-left', left:true, ask:{ direction:'in', types:'payment,credit' }, holds:(one) => num(one.unapplied_cents) > 0 },
    credited:{ label:() => t('credited', 'Credited'), icon:'fa-tag', ask:{ direction:'in', types:'credit', states:'open,applied' } }
  };
  const SPENT = { direction:'out', states:'due,partial,overdue,paid,planned,applied,review,reading' };

  function mount(host, ctx){
    const project = clean(ctx.scope.project_id), data = ctx.data, summaryName = core.queryName('summary', { project_id:project });
    // Which profit was chosen here; until one is, a finished job says what it made and an open one what it is to make.
    let picked = '', open = false, dead = false, drags = 0;
    host.innerHTML = '<div data-profit></div><div class="fmf-drop" data-drop aria-hidden="true"></div>';
    const main = host.querySelector('[data-profit]'), drop = host.querySelector('[data-drop]');
    main.className = 'fmf-profit';

    const summary = () => obj(data.get(summaryName)), figures = () => obj(summary().figures);
    const sideNow = () => picked || (figures().finished === true ? 'to_date' : 'expected');
    const nextId = () => clean(obj(figures().next_due).record_id), nextName = () => (nextId() ? core.queryName('record', { id:nextId() }) : '');
    const nextRecord = () => (nextName() ? obj(data.get(nextName())).record || null : null);
    const watch = data.watch([summaryName], () => { watch.use([summaryName, nextName()].filter(Boolean)); draw(); });
    if (nextName()) watch.use([summaryName, nextName()]);

    const less = (text, cents) => (num(cents) < 0 ? `\u2212${text}` : text);
    const word = (cents, currency, short = false) => (known(cents) ? less((short ? moneyShort : money)(Math.abs(num(cents)), currency), cents) : t('not_known', 'Not known'));

    /** Where the customer's loan stands: what may pay for it, so it is beside what is owed and in none of the figures. */
    const loanRows = () => arr(summary().financing).map((loan) => { const record = { ...loan, type:'financing' }; return `<li data-key="${esc(loan.id)}"><button type="button" class="fmf-profit-row fmf-loan-row" data-loan="${esc(loan.id)}">${ui.icon(core.TYPES.financing.icon)}<span>${esc(core.recordTitle(record))}</span><span class="fmf-loan-state"${tip(loan.date ? dateNear(loan.date) : '')}>${core.stateMark(record)}</span></button></li>`; }).join('');

    /** The contract as one bar: what came in, what is owed, what is still to invoice. */
    function contractPart(now, currency){
      const contract = num(now.contract_cents), late = num(now.overdue_cents), owed = num(now.owed_cents);
      if (!contract && !num(now.invoiced_cents) && !num(now.collected_cents)) return `<div class="fmf-profit-row" data-key="none"><span>${esc(t('contract', 'Contract'))}</span><b>${esc(t('none_yet', 'None yet'))}</b></div>${loanRows() ? `<ul class="fmf-profit-list" data-key="loans">${loanRows()}</ul>` : ''}`;
      const pieces = [
        ['ok', num(now.collected_cents), t('collected', 'Collected')], ['danger', late, t('state_overdue', 'Overdue')], ['info', owed - late, t('owed', 'Owed')], ['rest', num(now.to_invoice_cents), t('to_invoice', 'To invoice')], ['held', num(now.retained_cents), t('retained', 'Retained')]
      ].filter(([, cents]) => cents > 0);
      const row = (tone, behind, cents, note = '') => `<li data-key="${tone}"><button type="button" class="fmf-profit-row" data-behind="${behind}"><i class="fmf-key ${tone}" aria-hidden="true"></i><span>${esc(BEHIND[behind].label())}${note ? ` ${note}` : ''}</span><b class="fms-num">${esc(word(cents, currency))}</b></button></li>`;
      return `<div class="fmf-profit-head"><h3>${esc(t('contract', 'Contract'))}</h3><b class="fms-num">${esc(word(now.contract_cents, currency))}</b></div>
        ${pieces.length ? `<div class="fmf-stack" aria-hidden="true">${pieces.map(([tone, cents, label]) => `<i class="fmf-key ${tone}" data-key="${tone}" style="flex-grow:${cents}"${tip(tone === 'info' && late ? t('owed_not_late', 'Owed, not late') : `${label} ${money(cents, currency)}`)}></i>`).join('')}</div>` : ''}
        <ul class="fmf-profit-list">${row('ok', 'collected', now.collected_cents)}
          ${row(late ? 'danger' : 'info', 'owed', now.owed_cents, late ? `<em class="fms-neg">${esc(late === owed ? t('state_overdue', 'Overdue') : t('overdue_amount', '{amount} overdue', { amount:moneyShort(late, currency) }))}</em>` : '')}
          ${loanRows()}
          ${row('rest', 'to_invoice', now.to_invoice_cents)}
          ${num(now.unapplied_cents) ? row('loose', 'unapplied', now.unapplied_cents) : ''}
          ${num(now.credited_cents) ? row('none', 'credited', now.credited_cents) : ''}
          ${num(now.retained_cents) ? `<li data-key="held" class="fmf-with-act"><button type="button" class="fmf-profit-row" data-behind="retained"><i class="fmf-key held" aria-hidden="true"></i><span>${esc(t('retained', 'Retained'))}</span><b class="fms-num">${esc(word(now.retained_cents, currency))}</b></button>${ctx.can('retainage.release') ? ui.button({ label:t('release', 'Release'), attrs:'data-release', tooltip:t('release_tip', 'Make an invoice for it') }) : ''}</li>` : ''}</ul>`;
    }

    function nextPart(now, currency){
      const next = now.next_due;
      if (!next) return '';
      const record = nextRecord(), does = record && [clean(record.next), 'record_payment'].find((id) => NEXT[id] && ctx.canDo(id, record)), action = does ? NEXT[does] : null, day = clean(next.due_date || next.date);
      const late = record?.state === 'overdue';
      return `<div class="fmf-next"><button type="button" class="fmf-next-what" data-next><span>${esc(t('due_next', 'Due next'))}</span><b>${esc(clean(next.title))}</b><small class="${late ? 'fms-neg' : ''}"><span class="fms-num">${esc(word(next.amount_cents, currency))}</span>${day ? ` \u00b7 ${esc(late ? core.stateOf(record).label : dateNear(day))}` : ''}</small></button>
        ${action ? ui.button({ label:action[1](), icon:action[0], attrs:`data-next-act="${does}"` }) : ''}</div>`;
    }

    function costsPart(now, currency){
      const side = sideNow(), rows = arr(now.costs).filter((cost) => num(cost.planned_cents) || num(cost.actual_cents)), total = now[SIDES[side].cost], unpriced = arr(now.unpriced);
      return `<div class="fmf-profit-head"><h3>${esc(side === 'expected' ? t('costs_expected', 'Expected costs') : t('costs_to_date', 'Costs to date'))}</h3><b class="fms-num">${esc(!known(total) && !rows.length && !unpriced.length ? t('none_yet', 'None yet') : word(total, currency))}</b></div>
        ${rows.length || unpriced.length ? `<ul class="fmf-costs">${rows.map((cost) => {
          const planned = num(cost.planned_cents), actual = num(cost.actual_cents), over = known(cost.actual_cents) && planned > 0 && actual > planned, spent = known(cost.actual_cents) ? money(actual, currency) : t('none_yet', 'None yet');
          const says = planned ? t('cost_of_planned', '{actual} of {planned} planned', { actual:spent, planned:money(planned, currency) }) : t('cost_not_planned', '{actual}, not planned', { actual:spent });
          const place = COSTS[cost.key] || COSTS.other, opens = num(cost.records) || canGo(place.to);
          return `<li data-key="${esc(cost.key)}"><button type="button" class="fmf-cost" ${opens ? `data-cost="${esc(cost.key)}"` : 'disabled'} aria-label="${esc(`${clean(cost.label)}: ${says}`)}"${tip(over ? t('cost_over', 'More than planned') : '')}>${ui.icon(place.icon)}<span>${esc(clean(cost.label))}</span><b class="fms-num">${esc(spent)}${planned ? `<small> / ${esc(money(planned, currency))}</small>` : ''}</b>
            <i class="fmf-meter${over ? ' over' : ''}"><i style="inline-size:${planned ? Math.min(100, Math.round(actual / planned * 100)) : actual ? 100 : 0}%"></i></i></button></li>`;
        }).join('')}${unpriced.map((cost) => `<li data-key="unpriced-${esc(cost.key)}"><button type="button" class="fmf-cost" ${canGo((COSTS[cost.key] || COSTS.other).to) ? `data-cost="${esc(cost.key)}"` : 'disabled'}>${ui.icon((COSTS[cost.key] || COSTS.other).icon)}<span>${esc(clean(cost.label))}</span><b class="fms-muted">${esc(t('not_priced_short', 'Not priced'))}</b></button></li>`).join('')}</ul>` : ''}`;
    }

    /** Nothing sold, billed, paid or bought on it yet: what starts it, instead of a page of zeros. */
    const untouched = (now) => !['contract_cents', 'collected_cents', 'invoiced_cents', 'draft_cents', 'to_invoice_cents', 'to_pay_cents'].some((key) => num(now[key])) && !arr(now.costs).length && !arr(now.unpriced).length;
    function startPart(){
      const one = (id, icon, label) => `<button type="button" class="fmf-start-one" data-start-with="${id}">${ui.mark(icon)}<b>${esc(label)}</b><i class="fas fa-chevron-right" aria-hidden="true"></i></button>`;
      return `${ctx.can('new.invoice') ? one('invoice', 'fa-file-invoice-dollar', t('start_invoice', 'Send an invoice')) : ''}${ctx.can('new.receipt') ? one('receipt', 'fa-receipt', t('start_receipt', 'Add a receipt')) : ''}` || ui.state({ icon:'fa-chart-line', title:t('no_money_yet', 'No money yet') });
    }

    function draw(){
      if (dead) return;
      const side = sideNow(), answer = data.get(summaryName), error = data.error(summaryName), now = figures(), currency = clean(summary().currency) || 'USD', one = SIDES[side];
      if (!answer && error) { main.innerHTML = `<div class="fmf-profit-failed">${ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true })}</div>`; return; }
      if (main.querySelector('.fmf-profit-failed')) main.replaceChildren();
      const wait = !answer, profit = now[one.profit], unpriced = arr(now.unpriced).map((cost) => clean(cost.label)).join(', '), missing = side !== 'expected' ? '' : unpriced ? t('not_priced', '{cost} not priced', { cost:unpriced }) : now.so_far ? t('costs_so_far', 'Only costs so far') : '';
      // Costs it does have (a commission) are listed under it: then what is missing is the rest, not all of it.
      const some = arr(now.costs).some((cost) => num(cost.actual_cents) || (side === 'expected' && num(cost.planned_cents))), loss = side === 'expected' && num(profit) < 0;
      const brief = (label, cents, key, tone = '') => `<span class="fms-figure ${tone}"><span>${esc(label)}</span>${wait ? '<i class="fms-wait"></i>' : `<b class="fms-enter" data-key="${key}">${esc(word(cents, currency, true))}</b>`}</span>`;
      // Over a list, the list itself says what comes first: no row of zeros above it.
      const starts = !wait && untouched(now);
      host.closest('.fmf-rail')?.classList.toggle('starting', starts);
      ui.patch(main, `${starts ? '' : `<button type="button" class="fmf-profit-bar" data-key="bar" data-open aria-expanded="${open}">${brief(one.label(), profit, side, loss ? 'danger' : '')}${brief(t('collected', 'Collected'), now.collected_cents, 'collected')}${brief(t('owed', 'Owed'), now.owed_cents, 'owed', num(now.overdue_cents) ? 'danger' : '')}<i class="fas fa-chevron-down" aria-hidden="true"></i></button>`}
        <div class="fmf-profit-fold${open ? ' open' : ''}" data-key="fold"><div class="fmf-profit-body">${wait ? ui.skeleton(6, { lead:false }) : starts ? `<section data-key="start" class="fmf-profit-start">${startPart()}</section>` : `
          <section data-key="profit">${ui.segments(Object.entries(SIDES).map(([id, entry]) => ({ id, label:entry.label() })), side, { attr:'data-side', label:t('profit', 'Profit') })}
            <div class="fmf-profit-sum"><b class="fms-num fms-enter${loss ? ' fms-neg' : ''}${known(profit) ? '' : ' unknown'}" data-key="${side}"${tip(known(profit) ? one.tooltip() : some ? t('profit_part_tip', 'No materials or labor recorded yet') : t('profit_unknown_tip', 'No costs planned or recorded'))}>${esc(known(profit) ? word(profit, currency) : some ? t('not_known', 'Not known') : t('profit_unknown', 'No costs yet'))}</b>
            ${side === 'expected' && known(now.margin) ? `<span class="fmf-margin" data-key="margin">${esc(t('margin_of', '{percent} margin', { percent:core.percent(now.margin) }))}</span>` : known(profit) && missing ? `<span class="fmf-margin" data-key="unpriced">${esc(missing)}</span>` : ''}</div></section>
          ${now.next_due ? `<section data-key="next">${nextPart(now, currency)}</section>` : ''}
          <section data-key="contract">${contractPart(now, currency)}</section>
          <section data-key="costs">${costsPart(now, currency)}</section>`}</div></div>`);
    }

    const navigate = (target) => window.Portal?.navigation?.navigate?.(target, { source:'financials' });
    const canGo = (to) => to === 'operations' || (to === 'payroll' && arr(window.Portal?.tabs?.list?.()).some((tab) => tab.id === 'payroll'));
    /** The records behind a figure, in the panel. */
    async function openBehind(id, { label, icon, params }){
      await core.load('record.js');
      core.record.openScreen(ctx, 'figure_items', { key:`figure:${id}`, label, icon, params });
    }
    /** A cost opens the bill, receipt or expense it is; several as a list; one with none, where it is planned or earned. */
    function openCost(key){
      const cost = arr(figures().costs).find((one) => one.key === key) || {}, { icon, to } = COSTS[key] || COSTS.other;
      if (clean(cost.record_id)) ctx.openRecord(cost.record_id);
      else if (num(cost.records)) void openBehind(key, { label:clean(cost.label), icon, params:{ category:key } });
      else if (to === 'operations') navigate({ project, projectTab:'materials' });
      else if (to === 'payroll') navigate({ tab:'payroll' });
    }
    async function release(button){
      if (!await ui.confirm(button, { title:t('release_send_question', 'Send the customer an invoice for the retained {amount}?', { amount:money(figures().retained_cents, clean(summary().currency)) }), confirmLabel:t('release', 'Release') })) return;
      const made = await ctx.perform(() => window.PaymentsAPI.request(`organizations/${encodeURIComponent(ctx.orgId)}/projects/${encodeURIComponent(project)}/retainage/release`, { method:'POST', body:{} }), { done:t('released', 'Retainage released') });
      const invoice = clean(obj(obj(made).invoice).id);
      if (made) core.changed();
      if (invoice) ctx.openRecord(`invoice:${invoice}`);
    }
    function onClick(event){
      const at = event.target;
      if (at.closest('[data-open]')) { open = !open; draw(); return; }
      const chosen = at.closest('[data-side]');
      if (chosen) { picked = chosen.dataset.side; draw(); ctx.changed(); return; }
      const act = at.closest('[data-next-act]');
      if (act) { const record = nextRecord(); if (record) void ctx.act(act.dataset.nextAct, record, act, data.get(nextName())); return; }
      if (at.closest('[data-next]')) { ctx.openRecord(nextId(), { record:nextRecord() }); return; }
      const loan = at.closest('[data-loan]');
      if (loan) { ctx.openRecord(loan.dataset.loan); return; }
      const letGo = at.closest('[data-release]');
      if (letGo) { void release(letGo); return; }
      const cost = at.closest('[data-cost]'), behind = at.closest('[data-behind]'), first = at.closest('[data-start-with]');
      if (cost) { openCost(cost.dataset.cost); return; }
      // One payment that is on nothing yet is where it can be applied.
      if (behind?.dataset.behind === 'unapplied' && clean(figures().unapplied_id)) { ctx.openRecord(figures().unapplied_id); return; }
      if (behind) { const { label, icon } = BEHIND[behind.dataset.behind]; void openBehind(behind.dataset.behind, { label:label(), icon, params:{ figure:behind.dataset.behind } }); return; }
      if (first) { ctx.openNew(first.dataset.startWith); return; }
      if (at.closest('[data-act="retry"]')) { main.replaceChildren(); void data.reload([summaryName]); draw(); }
    }
    // A choice of two is one stop for Tab; the arrows change it.
    function onKey(event){
      if (event.key === 'Escape' && open && main.querySelector('.fmf-profit-bar')?.offsetParent) { event.stopPropagation(); open = false; draw(); main.querySelector('[data-open]').focus(); return; }
      if (!event.target.matches?.('[data-side]') || !/^Arrow/.test(event.key)) return;
      event.preventDefault(); picked = sideNow() === 'expected' ? 'to_date' : 'expected'; draw(); main.querySelector(`[data-side="${picked}"]`).focus(); ctx.changed();
    }

    // ---- Receipts dropped on the job ----
    const carries = (event) => ctx.can('new.receipt') && arr([...(event.dataTransfer?.types || [])]).includes('Files');
    const over = (on) => { host.classList.toggle('dropping', on); if (on && !drop.firstChild) drop.innerHTML = `${ui.icon('fa-receipt')}<strong>${esc(t('drop_receipts', 'Add receipts'))}</strong>`; };
    function onEnter(event){ if (!carries(event)) return; event.preventDefault(); drags += 1; over(true); }
    function onOver(event){ if (!carries(event)) return; event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }
    function onLeave(event){ if (!carries(event)) return; drags = Math.max(0, drags - 1); if (!drags) over(false); }
    function onDrop(event){
      if (!carries(event)) return;
      event.preventDefault(); drags = 0; over(false);
      const files = [...event.dataTransfer.files].filter((file) => /^image\/|pdf$/i.test(file.type) || /\.(pdf|heic|heif)$/i.test(file.name));
      if (files.length) ctx.openNew('receipt', { files }); else core.toast(t('not_a_receipt', 'Only pictures and PDFs'), '', false);
    }
    const EVENTS = [['click', onClick], ['keydown', onKey], ['dragenter', onEnter], ['dragover', onOver], ['dragleave', onLeave], ['drop', onDrop]];
    for (const [type, fn] of EVENTS) host.addEventListener(type, fn);
    draw();
    return {
      setActive(value){ watch.pause(!value); },
      refresh:() => data.reload([summaryName, nextName()].filter(Boolean)),
      serialize:() => ({ side:sideNow() }),
      context:() => ({ profit_shown:sideNow() }),
      destroy(){ dead = true; watch.stop(); for (const [type, fn] of EVENTS) host.removeEventListener(type, fn); }
    };
  }

  // ---- The records behind a figure ---------------------------------------------------------------------------

  function mountItems(host, ctx){
    const data = ctx.data, of = BEHIND[ctx.params.figure], name = core.queryName('records', { sort:'date', dir:'desc', ...(of ? of.ask : { ...SPENT, category:ctx.params.category }), pages:5 });
    host.innerHTML = '<div class="fms-scroll" data-rows></div>';
    const rowsHost = host.querySelector('[data-rows]');
    let grid = null;
    const watch = data.watch([name], draw);
    /** What it adds to the figure: a refund, a lost dispute and a credit take away from it. */
    const adds = (record) => (of?.open ? num(record.open_cents) : of?.left ? num(record.unapplied_cents) : core.typeOf(record) === 'dispute' ? -num(record.amount_cents) : num(record.amount_cents));
    const said = (cents, currency) => (cents < 0 ? core.minus(-cents, currency) : money(cents, currency));
    function draw(){
      const answer = data.get(name), error = data.error(name);
      if (error && !answer) { grid?.destroy(); grid = null; rowsHost.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true }); return; }
      if (rowsHost.querySelector(':scope > .fms-state')) rowsHost.replaceChildren();
      const rows = arr(answer?.records).filter((record) => !of?.holds || of.holds(record)), total = rows.reduce((sum, record) => sum + adds(record), 0);
      const next = {
        label:of ? of.label() : t('costs', 'Costs'), rows, loading:!answer, rowId:(record) => record.id, presorted:true, cardWidth:2000, rowLabel:(record) => `${core.recordName(record)}, ${said(adds(record), record.currency)}, ${core.stateOf(record).label}`,
        columns:[
          // On one project the customer is every row's, so money in is named by what it is.
          { id:'name', lead:true, label:t('col_what', 'What'), value:core.recordName, render:(record) => { const title = record.direction === 'out' ? core.recordName(record) : core.recordTitle(record), day = record.date || record.due_date; return ui.name(title, esc([record.direction === 'out' ? core.recordUnder(record) : record.method ? core.methodWord(record.method) : '', day ? dateNear(day) : ''].filter(Boolean).join(' \u00b7 ')), core.recordMark(record)); } },
          // One purchase can have a bill and its receipt here, so costs are not added up.
          { id:'amount', main:true, type:'money', label:t('col_amount', 'Amount'), value:adds, render:(record) => `${esc(said(adds(record), record.currency))}<small class="fmf-card-state">${core.stateMark(record)}</small>`, ...(of && rows.length > 1 ? { total:() => esc(said(total, rows[0].currency)) } : {}) }
        ],
        totalLabel:t('total', 'Total'), onOpen:(record) => ctx.openRecord(record.id, { record }), empty:{ icon:'fa-check', title:t('nothing_here', 'Nothing here') }
      };
      if (grid) grid.update(next); else grid = window.FirstMateDataGrid.create(rowsHost, next);
    }
    const onClick = (event) => { if (event.target.closest('[data-act="retry"]')) { rowsHost.replaceChildren(); void data.reload([name]); } };
    host.addEventListener('click', onClick);
    draw();
    return { setActive:(value) => watch.pause(!value), refresh:() => data.reload([name]), destroy(){ watch.stop(); grid?.destroy(); host.removeEventListener('click', onClick); } };
  }

  core.defineView('profit', { mount });
  core.defineView('figure_items', { mount:mountItems });
})();
