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
  /** The one thing most likely done next with what is due, in this order. */
  const NEXT = [
    ['invoice', 'fa-file-invoice-dollar', () => t('invoice', 'Invoice')], ['send', 'fa-paper-plane', () => t('send', 'Send')], ['remind', 'fa-bell', () => t('remind', 'Remind')],
    ['record_payment', 'fa-arrow-down', () => t('record_payment', 'Record payment')]
  ];
  const COSTS = {
    material:{ icon:'fa-boxes-stacked', to:'operations' }, materials:{ icon:'fa-boxes-stacked', to:'operations' }, equipment:{ icon:'fa-truck-pickup', to:'operations' }, labor:{ icon:'fa-helmet-safety', to:'operations' },
    commission:{ icon:'fa-user-tag', to:'out' }, other:{ icon:'fa-receipt', to:'out' }
  };

  function mount(host, ctx){
    const project = clean(ctx.scope.project_id), data = ctx.data, summaryName = core.queryName('summary', { project_id:project });
    let side = 'expected', open = false, dead = false, drags = 0;
    host.innerHTML = '<div data-profit></div><div class="fmf-drop" data-drop aria-hidden="true"></div>';
    const main = host.querySelector('[data-profit]'), drop = host.querySelector('[data-drop]');
    main.className = 'fmf-profit';

    const summary = () => obj(data.get(summaryName)), figures = () => obj(summary().figures);
    const nextId = () => clean(obj(figures().next_due).record_id), nextName = () => (nextId() ? core.queryName('record', { id:nextId() }) : '');
    const nextRecord = () => (nextName() ? obj(data.get(nextName())).record || null : null);
    const watch = data.watch([summaryName], () => { watch.use([summaryName, nextName()].filter(Boolean)); draw(); });
    if (nextName()) watch.use([summaryName, nextName()]);

    const less = (text, cents) => (num(cents) < 0 ? `\u2212${text}` : text);
    const word = (cents, currency, short = false) => (known(cents) ? less((short ? moneyShort : money)(Math.abs(num(cents)), currency), cents) : t('not_known', 'Not known'));
    const go = (to) => `data-to="${to}"`;

    /** Where the customer's loan stands: what may pay for it, so it is beside what is owed and in none of the figures. */
    const loanRows = () => arr(summary().financing).map((loan) => { const record = { ...loan, type:'financing' }; return `<li data-key="${esc(loan.id)}"><button type="button" class="fmf-profit-row fmf-loan-row" data-loan="${esc(loan.id)}">${ui.icon(core.TYPES.financing.icon)}<span>${esc(core.recordTitle(record))}</span><span class="fmf-loan-state"${tip(loan.date ? dateNear(loan.date) : '')}>${core.stateMark(record)}</span></button></li>`; }).join('');

    /** The contract as one bar: what came in, what is owed, what is still to invoice. */
    function contractPart(now, currency){
      const contract = num(now.contract_cents), late = num(now.overdue_cents), owed = num(now.owed_cents);
      if (!contract && !num(now.invoiced_cents) && !num(now.collected_cents)) return `<div class="fmf-profit-row" data-key="none"><span>${esc(t('contract', 'Contract'))}</span><b>${esc(t('none_yet', 'None yet'))}</b></div>${loanRows() ? `<ul class="fmf-profit-list" data-key="loans">${loanRows()}</ul>` : ''}`;
      const pieces = [
        ['ok', num(now.collected_cents), t('collected', 'Collected')], ['danger', late, t('state_overdue', 'Overdue')], ['info', owed - late, t('owed', 'Owed')], ['rest', num(now.to_invoice_cents), t('to_invoice', 'To invoice')], ['held', num(now.retained_cents), t('retained', 'Retained')]
      ].filter(([, cents]) => cents > 0);
      const row = (tone, label, cents, note = '') => `<li data-key="${tone}"><button type="button" class="fmf-profit-row" ${go('in')}><i class="fmf-key ${tone}" aria-hidden="true"></i><span>${esc(label)}${note ? ` ${note}` : ''}</span><b class="fms-num">${esc(word(cents, currency))}</b></button></li>`;
      return `<div class="fmf-profit-head"><h3>${esc(t('contract', 'Contract'))}</h3><b class="fms-num">${esc(word(now.contract_cents, currency))}</b></div>
        ${pieces.length ? `<div class="fmf-stack" aria-hidden="true">${pieces.map(([tone, cents, label]) => `<i class="fmf-key ${tone}" data-key="${tone}" style="flex-grow:${cents}"${tip(tone === 'info' && late ? t('owed_not_late', 'Owed, not late') : `${label} ${money(cents, currency)}`)}></i>`).join('')}</div>` : ''}
        <ul class="fmf-profit-list">${row('ok', t('collected', 'Collected'), now.collected_cents)}
          ${row(late ? 'danger' : 'info', t('owed', 'Owed'), now.owed_cents, late ? `<em class="fms-neg">${esc(late === owed ? t('state_overdue', 'Overdue') : t('overdue_amount', '{amount} overdue', { amount:moneyShort(late, currency) }))}</em>` : '')}
          ${loanRows()}
          ${row('rest', t('to_invoice', 'To invoice'), now.to_invoice_cents)}
          ${num(now.credited_cents) ? row('none', t('credited', 'Credited'), now.credited_cents) : ''}
          ${num(now.retained_cents) ? `<li data-key="held" class="fmf-with-act"><button type="button" class="fmf-profit-row" ${go('in')}><i class="fmf-key held" aria-hidden="true"></i><span>${esc(t('retained', 'Retained'))}</span><b class="fms-num">${esc(word(now.retained_cents, currency))}</b></button>${ctx.can('retainage.release') ? ui.button({ label:t('release', 'Release'), attrs:'data-release', tooltip:t('release_tip', 'Make an invoice for it') }) : ''}</li>` : ''}</ul>`;
    }

    function nextPart(now, currency){
      const next = now.next_due;
      if (!next) return '';
      const record = nextRecord(), action = record ? NEXT.find(([id]) => ctx.canDo(id, record)) : null, day = clean(next.due_date || next.date);
      const late = record?.state === 'overdue';
      return `<div class="fmf-next"><button type="button" class="fmf-next-what" data-next><span>${esc(t('due_next', 'Due next'))}</span><b>${esc(clean(next.title))}</b><small class="${late ? 'fms-neg' : ''}"><span class="fms-num">${esc(word(next.amount_cents, currency))}</span>${day ? ` \u00b7 ${esc(late ? core.stateOf(record).label : dateNear(day))}` : ''}</small></button>
        ${action ? ui.button({ label:action[2](), icon:action[1], attrs:`data-next-act="${action[0]}"` }) : ''}</div>`;
    }

    function costsPart(now, currency){
      const rows = arr(now.costs).filter((cost) => num(cost.planned_cents) || num(cost.actual_cents)), total = now[SIDES[side].cost];
      return `<div class="fmf-profit-head"><h3>${esc(side === 'expected' ? t('costs_expected', 'Expected costs') : t('costs_to_date', 'Costs to date'))}</h3><b class="fms-num">${esc(!known(total) && !rows.length ? t('none_yet', 'None yet') : word(total, currency))}</b></div>
        ${rows.length ? `<ul class="fmf-costs">${rows.map((cost) => {
          const planned = num(cost.planned_cents), actual = num(cost.actual_cents), over = known(cost.actual_cents) && planned > 0 && actual > planned, spent = known(cost.actual_cents) ? money(actual, currency) : t('not_known', 'Not known');
          const says = planned ? t('cost_of_planned', '{actual} of {planned} planned', { actual:spent, planned:money(planned, currency) }) : t('cost_not_planned', '{actual}, not planned', { actual:spent });
          const place = COSTS[cost.key] || COSTS.other;
          return `<li data-key="${esc(cost.key)}"><button type="button" class="fmf-cost" ${go(place.to)} aria-label="${esc(`${clean(cost.label)}: ${says}`)}"${tip(over ? t('cost_over', 'More than planned') : '')}>${ui.icon(place.icon)}<span>${esc(clean(cost.label))}</span><b class="fms-num">${esc(known(cost.actual_cents) ? moneyShort(actual, currency) : spent)}${planned ? `<small> / ${esc(moneyShort(planned, currency))}</small>` : ''}</b>
            <i class="fmf-meter${over ? ' over' : ''}"><i style="inline-size:${planned ? Math.min(100, Math.round(actual / planned * 100)) : actual ? 100 : 0}%"></i></i></button></li>`;
        }).join('')}</ul>` : ''}`;
    }

    function draw(){
      if (dead) return;
      const answer = data.get(summaryName), error = data.error(summaryName), now = figures(), currency = clean(summary().currency) || 'USD', one = SIDES[side];
      if (!answer && error) { main.innerHTML = `<div class="fmf-profit-failed">${ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true })}</div>`; return; }
      if (main.querySelector('.fmf-profit-failed')) main.replaceChildren();
      const wait = !answer, profit = now[one.profit], loss = side === 'expected' && num(profit) < 0;
      const brief = (label, cents, key, tone = '') => `<span class="fms-figure ${tone}"><span>${esc(label)}</span>${wait ? '<i class="fms-wait"></i>' : `<b class="fms-enter" data-key="${key}">${esc(word(cents, currency, true))}</b>`}</span>`;
      ui.patch(main, `<button type="button" class="fmf-profit-bar" data-key="bar" data-open aria-expanded="${open}">${brief(one.label(), profit, side, loss ? 'danger' : '')}${brief(t('collected', 'Collected'), now.collected_cents, 'collected')}${brief(t('owed', 'Owed'), now.owed_cents, 'owed', num(now.overdue_cents) ? 'danger' : '')}<i class="fas fa-chevron-down" aria-hidden="true"></i></button>
        <div class="fmf-profit-fold${open ? ' open' : ''}" data-key="fold"><div class="fmf-profit-body">${wait ? ui.skeleton(6, { lead:false }) : `
          <section data-key="profit">${ui.segments(Object.entries(SIDES).map(([id, entry]) => ({ id, label:entry.label() })), side, { attr:'data-side', label:t('profit', 'Profit') })}
            <div class="fmf-profit-sum"><b class="fms-num fms-enter${loss ? ' fms-neg' : ''}${known(profit) ? '' : ' unknown'}" data-key="${side}"${tip(known(profit) ? one.tooltip() : t('profit_unknown_tip', 'No costs planned or recorded'))}>${esc(known(profit) ? word(profit, currency) : t('profit_unknown', 'No costs yet'))}</b>
            ${side === 'expected' && known(now.margin) ? `<span class="fmf-margin" data-key="margin">${esc(t('margin_of', '{percent} margin', { percent:core.percent(now.margin) }))}</span>` : ''}</div></section>
          ${now.next_due ? `<section data-key="next">${nextPart(now, currency)}</section>` : ''}
          <section data-key="contract">${contractPart(now, currency)}</section>
          <section data-key="costs">${costsPart(now, currency)}</section>`}</div></div>`);
    }

    /** The records behind a figure: in this project's list, or the project's own tab when there is no list beside it. */
    function openFigure(to){
      if (to === 'operations') { window.Portal?.navigation?.navigate?.({ project, projectTab:'materials' }, { source:'financials' }); return; }
      if (!ctx.routed) { window.Portal?.navigation?.navigate?.({ project, projectTab:'money', financeList:to }, { source:'financials' }); return; }
      ctx.go({ list:to });
      // Over the list, the rail makes room for what was asked for.
      if (open) { open = false; draw(); }
    }
    async function release(button){
      if (!await ui.confirm(button, { title:t('release_question', 'Invoice the retained {amount}?', { amount:money(figures().retained_cents, clean(summary().currency)) }), confirmLabel:t('release', 'Release') })) return;
      const made = await ctx.perform(() => window.PaymentsAPI.request(`organizations/${encodeURIComponent(ctx.orgId)}/projects/${encodeURIComponent(project)}/retainage/release`, { method:'POST', body:{} }), { done:t('released', 'Retainage released') });
      const invoice = clean(obj(obj(made).invoice).id);
      if (made) core.changed();
      if (invoice) ctx.openRecord(`invoice:${invoice}`);
    }
    function onClick(event){
      const at = event.target;
      if (at.closest('[data-open]')) { open = !open; draw(); return; }
      const chosen = at.closest('[data-side]');
      if (chosen) { side = chosen.dataset.side; draw(); ctx.changed(); return; }
      const act = at.closest('[data-next-act]');
      if (act) { const record = nextRecord(); if (record) void ctx.act(act.dataset.nextAct, record, act, data.get(nextName())); return; }
      if (at.closest('[data-next]')) { ctx.openRecord(nextId(), { record:nextRecord() }); return; }
      const loan = at.closest('[data-loan]');
      if (loan) { ctx.openRecord(loan.dataset.loan); return; }
      const letGo = at.closest('[data-release]');
      if (letGo) { void release(letGo); return; }
      const to = at.closest('[data-to]');
      if (to) { openFigure(to.dataset.to); return; }
      if (at.closest('[data-act="retry"]')) { main.replaceChildren(); void data.reload([summaryName]); draw(); }
    }
    // A choice of two is one stop for Tab; the arrows change it.
    function onKey(event){
      if (event.key === 'Escape' && open && main.querySelector('.fmf-profit-bar')?.offsetParent) { event.stopPropagation(); open = false; draw(); main.querySelector('[data-open]').focus(); return; }
      if (!event.target.matches?.('[data-side]') || !/^Arrow/.test(event.key)) return;
      event.preventDefault(); side = side === 'expected' ? 'to_date' : 'expected'; draw(); main.querySelector(`[data-side="${side}"]`).focus(); ctx.changed();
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
      serialize:() => ({ side }),
      context:() => ({ profit_shown:side }),
      destroy(){ dead = true; watch.stop(); for (const [type, fn] of EVENTS) host.removeEventListener(type, fn); }
    };
  }

  core.defineView('profit', { mount });
})();
