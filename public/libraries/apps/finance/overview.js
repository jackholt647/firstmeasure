/* public/libraries/apps/finance/overview.js
 *
 * The company's first screen (docs/architecture/financials-app.md): five figures that open what they count, what needs
 * a person, and the cash chart. On a desktop it is one page without scrolling. When nothing needs anyone the chart has
 * the room; before there is any money it is only what starts it.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, obj, arr, num, esc, ui, money, moneyShort, dateNear, dayKey, addDays } = core;
  // How long "All clear" is read before the chart takes its place.
  const CLEAR_MS = 1400;

  function mount(host, ctx){
    const data = ctx.data, waits = core.queryName('attention', { project_id:ctx.projectId });
    host.innerHTML = `<div class="fmf-over" data-page><div class="fmf-figures" data-figures></div><div class="fmf-over-body" data-body><section class="fmf-over-left" data-left aria-label="${esc(t('needs_attention', 'Needs attention'))}"><div data-attention></div></section><section class="fmf-over-right" data-right aria-label="${esc(t('cash', 'Cash'))}"></section></div><div class="fmf-start" data-start hidden></div></div>`;
    const el = (name) => host.querySelector(`[data-${name}]`);
    const body = el('body'), start = el('start'), figures = el('figures');
    let attention = null, chart = null, active = true, clear = null, timer = 0, dead = false;
    const watch = data.watch(['summary', waits], draw);

    const summary = () => data.get('summary');
    const known = (value) => value !== null && value !== undefined;
    /** Nothing was ever sold, billed, paid or bought here. */
    function untouched(){
      const now = obj(summary()), of = obj(now.figures), used = obj(now.used);
      return !!summary() && ['owed_cents', 'to_pay_cents', 'collected_cents', 'spent_cents', 'open_jobs_profit_cents'].every((key) => !num(of[key])) && !used.bills && !used.receipts && !used.payouts && !arr(data.get(waits)?.items).some((item) => item.kind !== 'payments_setup');
    }

    /** The bank's balance is the whole company's: with a branch chosen there is none. Until it is entered, the figure is where to enter it. */
    function cashHtml(one, of, currency){
      const why = clean(of.cash_unknown), unset = !!summary() && !known(of.cash_cents) && why === 'opening_balance', label = t('cash_now', 'Cash now');
      if (why === 'part' || (unset && !canSet())) return '';
      if (unset) return `<span data-key="cash">${ui.figure({ label, value:t('set_balance', 'Set balance'), attrs:'data-figure="cash" data-unset' })}</span>`;
      const ahead = known(of.cash_projected_cents) && of.cash_projected_on ? t('cash_expected_on', 'Expected on {date}: {amount}', { date:dateNear(of.cash_projected_on), amount:money(of.cash_projected_cents, currency) }) : '';
      return one('cash', label, 'cash_cents', { tone:num(of.cash_cents) < 0 ? 'danger' : '', tooltip:ahead || (why === 'payroll' ? t('cash_needs_payroll', 'Includes payroll you can\u2019t see') : '') });
    }
    const canSet = () => !!core.openSettings && ctx.can('settings');

    function figuresHtml(){
      const now = obj(summary()), of = obj(now.figures), wait = !summary(), currency = clean(now.currency) || 'USD', used = obj(now.used);
      const short = (cents) => (cents >= 100000000 ? money(cents, currency, { notation:'compact', maximumFractionDigits:2, minimumFractionDigits:0 }) : moneyShort(cents, currency));
      const say = (key) => (known(of[key]) ? `${num(of[key]) < 0 ? '\u2212' : ''}${short(Math.abs(num(of[key])))}` : t('not_known', 'Not known'));
      const one = (id, label, key, more = {}) => `<span data-key="${id}">${ui.figure({ label, value:say(key), wait, attrs:`data-figure="${id}"`, ...more })}</span>`;
      const late = num(of.to_pay_overdue_cents), missing = num(of.open_jobs_without_costs), unpriced = num(of.open_jobs_unpriced), soFar = num(of.open_jobs_so_far);
      return [
        one('owed', t('owed_to_us', 'Owed to us'), 'owed_cents'),
        one('overdue', t('state_overdue', 'Overdue'), 'overdue_cents', { tone:num(of.overdue_cents) ? 'danger' : '' }),
        used.bills === false ? '' : one('to_pay', t('to_pay', 'To pay'), 'to_pay_cents', { tooltip:late ? t('to_pay_late', 'Overdue: {amount}', { amount:money(late, currency) }) : '' }),
        cashHtml(one, of, currency),
        // A company that keeps no costs has no figure to miss here.
        summary() && !known(of.open_jobs_profit_cents) ? '' : one('profit', t('open_jobs_profit', 'Profit on open jobs'), 'open_jobs_profit_cents', { tone:num(of.open_jobs_profit_cents) < 0 ? 'danger' : '', mark:known(of.open_jobs_profit_cents) && (missing || unpriced || soFar) > 0, tooltip:[missing ? t('jobs_without_costs', 'Jobs with no costs yet: {count}', { count:missing }) : '', unpriced ? t('jobs_not_priced', 'Jobs not fully priced: {count}', { count:unpriced }) : '', soFar ? t('jobs_so_far', 'Jobs with only costs so far: {count}', { count:soFar }) : ''].filter(Boolean).join(' \u00b7 ') })
      ].join('');
    }
    const go = (view, list) => core.goList(ctx, view, list);
    /** What the bank has, typed where it is missing: the figures and the chart go on from it. */
    async function setBalance(button){
      await ui.form(button, { title:t('bank_balance', 'Bank balance'), align:'end', submitLabel:t('save', 'Save'), fields:[{ id:'balance', label:t('col_amount', 'Amount'), required:true }, { id:'on', type:'date', label:t('balance_as_of', 'On'), value:core.today(), required:true }],
        async submit({ balance, on }){
          const read = core.centsOf(balance), cents = read !== null && /^\s*[(\-\u2212]/.test(balance) ? -Math.abs(read) : read;
          if (cents === null) throw new Error(t('number_wrong', 'Enter a number'));
          await window.FinancialsAPI.saveSettings(ctx.orgId, { cash:{ opening_balance_cents:cents, opening_balance_on:on } });
          core.changed();
        } });
    }
    const OPENS = {
      owed:() => go('in', 'open'), overdue:() => go('in', 'overdue'), to_pay:() => go('out', 'to_pay'), profit:() => go('jobs'),
      // Cash is on no one list: what moved it is, in both directions.
      cash:(button) => { if (figures.querySelector('[data-unset]')) { void setBalance(button); return; } const today = dayKey(); void core.load('chart.js').then(() => core.openCash(ctx, { from:addDays(today, -30), through:today })); }
    };

    /** The one or two things that start it: an invoice, and taking payments online or a first receipt. */
    function startHtml(){
      const setup = arr(data.get(waits)?.items).some((item) => item.kind === 'payments_setup' && !clean(item.reason).startsWith('bank_')) && ctx.can('settings');
      const one = (id, icon, label) => `<button type="button" class="fmf-start-one" data-start-with="${id}">${ui.mark(icon)}<b>${esc(label)}</b><i class="fas fa-chevron-right" aria-hidden="true"></i></button>`;
      const list = [ctx.can('new.invoice') ? one('invoice', 'fa-file-invoice-dollar', t('start_invoice', 'Send an invoice')) : '', setup ? one('payments_setup', 'fa-credit-card', t('start_payments', 'Take payments online')) : ctx.can('new.receipt') ? one('receipt', 'fa-receipt', t('start_receipt', 'Add a receipt')) : ''].join('');
      return list || ui.state({ icon:'fa-chart-line', title:t('no_money_yet', 'No money yet') });
    }

    /** Whether what needs a person has its place. The first answer decides at once; after it, a change is seen to happen. */
    function settleSides(){
      const answer = data.get(waits), none = !!answer && !num(answer.total) && !arr(answer.unavailable).length;
      if (data.loading(waits)) return;
      if (clear === null) { clear = none; body.classList.add('at-once'); body.classList.toggle('clear', none); void body.offsetWidth; body.classList.remove('at-once'); el('left').inert = none; return; }
      clearTimeout(timer);
      if (none === clear) return;
      const turn = () => { clear = none; body.classList.toggle('clear', none); el('left').inert = none; };
      if (none) timer = setTimeout(turn, CLEAR_MS); else turn();
    }
    function draw(){
      if (dead) return;
      const error = data.error('summary');
      if (untouched()) {
        attention?.destroy(); chart?.destroy(); attention = chart = null;
        body.hidden = figures.hidden = true; start.hidden = false; ui.patch(figures, '');
        ui.patch(start, startHtml());
        ctx.changed(); return;
      }
      const began = !start.hidden;
      start.hidden = true; body.hidden = figures.hidden = false;
      if (began) { body.classList.add('fms-enter'); figures.classList.add('fms-enter'); }
      if (!attention) attention = ctx.child('attention', el('attention'));
      if (!chart) chart = ctx.child('cash', el('right'));
      if (!active) { attention.setActive(false); chart.setActive(false); }
      ui.patch(figures, error && !summary() ? `<div class="fmf-figures-failed">${ui.icon('fa-triangle-exclamation')}<span>${esc(error)}</span>${ui.button({ label:t('try_again_short', 'Try again'), tone:'quiet', attrs:'data-again' })}</div>` : figuresHtml());
      settleSides();
      ctx.changed();
    }
    function onClick(event){
      const figure = event.target.closest('[data-figure]'), first = event.target.closest('[data-start-with]');
      if (figure && !event.target.closest('.fms-view-cash')) OPENS[figure.dataset.figure](figure);
      else if (event.target.closest('[data-again]')) void data.reload(['summary']);
      else if (first) { if (first.dataset.startWith !== 'payments_setup') ctx.openNew(first.dataset.startWith); else void core.view('attention').then(() => core.openPaymentsSetup(ctx.orgId)); }
    }
    host.addEventListener('click', onClick);
    draw();
    return {
      setActive(value){ active = !!value; watch.pause(!active); attention?.setActive(active); chart?.setActive(active); },
      refresh:() => data.reload(),
      context(){ const of = obj(obj(summary()).figures); return { view:'overview', figures:of, ...attention?.context(), ...chart?.context(), suggest:!summary() ? '' : untouched() ? 'empty' : num(of.overdue_cents) ? 'overdue' : num(data.get(waits)?.total) ? 'attention' : 'clear' }; },
      destroy(){ dead = true; clearTimeout(timer); watch.stop(); attention?.destroy(); chart?.destroy(); host.removeEventListener('click', onClick); }
    };
  }

  core.defineView('overview', { mount });
})();
