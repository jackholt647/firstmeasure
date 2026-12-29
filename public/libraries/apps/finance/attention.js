/* public/libraries/apps/finance/attention.js
 *
 * What needs a person (docs/architecture/financials-app.md): one list by kind, on Overview, behind the header's button
 * and as a widget. Each line has the one button that settles it, the rest of it opens the record. What is settled folds
 * away once the server says so; a kind that can be settled at once has one button for all of it.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, obj, arr, num, esc, ui, money, dateNear } = core;
  const LEAVE_MS = 260, SHOWN = 5;

  /* What each `act` is called, and where a kind's items all are when they can be settled together. */
  const ACTS = {
    remind:() => t('remind', 'Remind'), send:() => t('send_invoice', 'Send invoice'), pay:() => t('record_payment', 'Record payment'), invoice:() => t('invoice', 'Invoice'), review:() => t('review', 'Review'), move:() => t('assign', 'Assign'),
    respond:() => t('respond', 'Respond'), apply:() => t('match', 'Match'), record_payment:() => t('add_payment', 'Add payment'), reimburse_approve:() => t('approve', 'Approve'), quickbooks_retry:() => t('send_again', 'Send again'), funded:() => t('mark_funded', 'Mark funded')
  };
  const KINDS = {
    dispute:{ icon:'fa-scale-balanced', tone:'danger', title:() => t('attention_dispute', 'Disputes') },
    payment_failed:{ icon:'fa-circle-exclamation', tone:'danger', title:() => t('attention_payment_failed', 'Failed payments') },
    overdue:{ icon:'fa-file-invoice-dollar', tone:'danger', title:() => t('state_overdue', 'Overdue'), all:{ needs:'remind.all', label:() => t('remind_all', 'Remind all'), form:'remind', filters:{ direction:'in', types:'invoice', states:'overdue' } } },
    financing_funded:{ icon:'fa-hand-holding-dollar', tone:'warn', title:() => t('attention_financing_funded', 'Loans that came through') },
    financing_check:{ icon:'fa-hand-holding-dollar', tone:'warn', title:() => t('attention_financing_check', 'Loans to check') },
    bill_due:{ icon:'fa-file-lines', tone:'warn', title:() => t('attention_bill_due', 'Bills to pay') },
    ready_to_invoice:{ icon:'fa-calendar-day', tone:'warn', title:() => t('state_ready', 'Ready to invoice'), all:{ needs:'invoice.all', label:() => t('invoice_all', 'Invoice all'), form:'invoice_many', filters:{ direction:'in', types:'scheduled', states:'ready,overdue' } } },
    invoice_draft:{ icon:'fa-file-pen', tone:'warn', title:() => t('attention_invoice_draft', 'Drafts to send') },
    receipt_review:{ icon:'fa-receipt', tone:'warn', title:() => t('attention_receipt_review', 'Receipts to review') },
    receipt_no_project:{ icon:'fa-receipt', tone:'warn', title:() => t('attention_receipt_no_project', 'Receipts with no project') },
    reimbursement:{ icon:'fa-hand-holding-dollar', tone:'warn', title:() => t('attention_reimbursement', 'To pay back') },
    payment_unmatched:{ icon:'fa-link-slash', tone:'warn', title:() => t('attention_payment_unmatched', 'Payments with no project') },
    production_hold:{ icon:'fa-circle-pause', tone:'warn', title:() => t('attention_production_hold', 'Work held for payment') },
    quickbooks:{ icon:'fa-rotate', tone:'danger', title:() => t('attention_quickbooks', 'Not in QuickBooks'), all:{ needs:'record.quickbooks_retry', label:() => t('send_all_again', 'Send all again'), each:'quickbooks_retry' } },
    payments_setup:{ icon:'fa-credit-card', tone:'warn', title:() => t('attention_payments_setup', 'Online payments') }
  };
  // Where the setup of online payments stands, as the server says it.
  const SETUP = { not_started:() => t('start_payments', 'Take payments online'), started:() => t('payments_unfinished', 'Setup not finished'), declined:() => t('payments_declined', 'Application declined'),
    bank_missing:() => t('bank_missing', 'Link your bank account'), bank_failed:() => t('bank_failed', 'Bank account not accepted'), bank_information:() => t('bank_information', 'Bank needs more information') };
  const ORDER = Object.keys(KINDS);
  const kindOf = (kind) => KINDS[kind] || { icon:'fa-circle-exclamation', tone:'warn', title:() => clean(kind).replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase()) };

  /** A receipt nobody has read yet is called after its file, which says nothing. */
  const named = (title) => (/\.(jpe?g|png|heic|webp|pdf)$/i.test(clean(title)) ? '' : clean(title));

  /** Payment setup is a window over the whole page: a project's tab is a frame in it. */
  function openPaymentsSetup(orgId){
    let page = window;
    try { if (window.parent !== window && window.parent.FirstMatePaymentsSetup) page = window.parent; } catch (_) {}
    return page.Portal?.appSetup?.has?.('platform.money') ? page.Portal.appSetup.run('platform.money') : page.FirstMatePaymentsSetup?.open?.({ orgId });
  }

  function mount(host, ctx){
    const name = core.queryName('attention', { project_id:ctx.projectId }), data = ctx.data, embedded = !!(ctx.params.panel || ctx.params.widget);
    host.innerHTML = `${embedded ? '' : '<div class="fmf-att-head" data-head></div>'}<div class="fms-scroll fmf-att" data-list></div>`;
    const head = host.querySelector('[data-head]'), list = host.querySelector('[data-list]');
    const open = new Set();
    let folding = 0, timer = 0, dead = false, acting = false;
    const read = () => obj(data.get(name)), items = () => arr(read().items);
    const watch = data.watch([name], draw);
    const may = (act) => !!ACTS[act] && ctx.can(`record.${act}`);

    function row(item){
      const kind = kindOf(item.kind), who = clean(obj(item.party).name), act = clean(item.act), setup = item.kind === 'payments_setup';
      const title = setup ? (SETUP[item.reason] || SETUP.not_started)() : named(item.title) || clean(item.number), reason = setup ? '' : clean(item.reason);
      // What QuickBooks said is the whole point of its line.
      const under = item.kind === 'quickbooks' && reason ? reason : [who && title !== who ? title : '', reason, ...(item.kind === 'quickbooks' ? [] : [ctx.projectId ? '' : clean(obj(item.project).title), item.due_date ? dateNear(item.due_date) : ''])].filter(Boolean).join(' \u00b7 ');
      const cents = item.amount_cents, inner = `${ui.name(who || title || core.typeWord(core.typeOf(clean(item.record_id))), esc(under), ui.mark(kind.icon, kind.tone))}${cents === null || cents === undefined || !num(cents) ? '' : `<b class="fms-num">${esc(money(cents, clean(item.currency || read().currency) || 'USD'))}</b>`}`;
      const opens = clean(item.record_id) || obj(item.project).id;
      return `<div class="fmf-att-item" role="listitem" data-key="${esc(item.id)}" data-item="${esc(item.id)}"><div><div class="fmf-att-row">
        ${opens ? `<button type="button" class="fmf-att-open" data-open>${inner}</button>` : `<div class="fmf-att-open">${inner}</div>`}
        ${setup ? (ctx.can('settings') ? ui.button({ label:t('set_up', 'Set up'), attrs:'data-setup' }) : '') : may(act) && clean(item.record_id) ? ui.button({ label:ACTS[act](), attrs:`data-do="${esc(act)}"` }) : ''}
      </div></div></div>`;
    }
    function group(id, mine){
      const kind = kindOf(id), all = kind.all, rest = mine.slice(SHOWN), many = mine.length > SHOWN + 1, shown = many ? mine.slice(0, SHOWN) : mine;
      return `<section class="fmf-att-group" data-key="kind-${esc(id)}" data-kind="${esc(id)}"><header><h3>${esc(kind.title())}</h3><small>${esc(num(obj(read().counts)[id]) || mine.length)}</small><span class="fms-gap"></span>${all && mine.length > 1 && ctx.can(all.needs) ? ui.button({ label:all.label(), tone:'quiet', attrs:'data-all' }) : ''}</header>
        <div role="list">${shown.map(row).join('')}</div>
        ${many ? `<div class="fms-folded${open.has(id) ? ' open' : ''}" data-key="rest"><div role="list">${rest.map(row).join('')}</div></div><button type="button" class="fms-fold" data-more aria-expanded="${open.has(id)}" data-key="more"><i class="fas fa-chevron-right" aria-hidden="true"></i><span>${esc(open.has(id) ? t('show_fewer', 'Show fewer') : t('show_more', 'Show {count} more', { count:rest.length }))}</span></button>` : ''}</section>`;
    }
    function html(all){
      const missing = arr(read().unavailable).length ? `<div class="fmf-att-missing" data-key="missing">${ui.icon('fa-triangle-exclamation')}<span>${esc(t('attention_unavailable', 'Not everything could be checked'))}</span>${ui.button({ label:t('try_again_short', 'Try again'), tone:'quiet', attrs:'data-act="retry"' })}</div>` : '';
      if (!all.length) return missing || `<div class="fms-state fmf-att-clear" data-key="clear" role="status">${ui.icon('fa-circle-check')}<strong>${esc(t('all_clear', 'All clear'))}</strong></div>`;
      return [...new Set([...ORDER, ...all.map((item) => item.kind)])].map((id) => { const mine = all.filter((item) => item.kind === id); return mine.length ? group(id, mine) : ''; }).join('') + missing;
    }
    function draw(){
      if (dead) return;
      const all = items(), total = num(read().total), error = data.error(name);
      if (head) ui.patch(head, `<h2>${esc(t('needs_attention', 'Needs attention'))}</h2>${total ? `<b class="fms-count">${esc(total)}</b>` : ''}`);
      if (data.loading(name)) { list.innerHTML = ui.skeleton(6); return; }
      if (error && !data.get(name)) { list.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true }); return; }
      // What the server no longer names folds away before the list is drawn without it.
      const keep = new Set(all.map((item) => item.id)), going = [...list.querySelectorAll('[data-item]:not(.leaving)')].filter((node) => !keep.has(node.dataset.item));
      for (const node of list.querySelectorAll('[data-item].leaving')) if (keep.has(node.dataset.item)) node.classList.remove('leaving');
      for (const node of going) node.classList.add('leaving');
      for (const one of list.querySelectorAll('.fmf-att-group')) one.classList.toggle('leaving', !one.querySelector('[data-item]:not(.leaving)'));
      if (going.length) {
        // The next line takes the focus of one that goes: the keyboard stays in the list.
        const held = going.find((node) => node.contains(document.activeElement));
        if (held) { const nodes = [...list.querySelectorAll('[data-item]')], next = nodes.slice(nodes.indexOf(held)).concat(nodes.slice(0, nodes.indexOf(held)).reverse()).find((node) => !node.classList.contains('leaving')); next?.querySelector('button')?.focus({ preventScroll:true }); }
        folding = Date.now() + LEAVE_MS; clearTimeout(timer); timer = setTimeout(draw, LEAVE_MS);
        return;
      }
      if (Date.now() < folding - 8) return;
      ui.patch(list, html(all), { added:(node) => node.classList.add('fms-enter') });
      ctx.changed();
    }

    /** The record as the server has it now, then its own button: the part needs more of it than a line here says. */
    async function settle(item, act, anchor){
      const id = clean(item.record_id), detail = await data.once(core.queryName('record', { id }));
      if (dead || !detail?.record) return null;
      return ctx.act(act, detail.record, anchor, detail);
    }
    async function run(anchor, work){
      if (acting) return;
      acting = true; anchor.setAttribute('aria-busy', 'true');
      try { await work(); } catch (error) { core.toast(t('not_done', 'That did not work'), clean(error?.message), false); }
      acting = false; anchor.removeAttribute('aria-busy');
    }
    function onClick(event){
      const at = event.target;
      if (at.closest('[data-act="retry"]')) { void data.reload([name]); return; }
      const section = at.closest('[data-kind]'), kind = section?.dataset.kind;
      if (at.closest('[data-more]')) { if (!open.delete(kind)) open.add(kind); ui.patch(list, html(items())); return; }
      const all = at.closest('[data-all]');
      if (all) {
        const how = kindOf(kind).all;
        if (how.form) ctx.openNew(how.form, { filters:how.filters });
        else void run(all, async () => { for (const item of items().filter((one) => one.kind === kind)) await settle(item, how.each, all); });
        return;
      }
      const item = items().find((one) => one.id === at.closest('[data-item]')?.dataset.item);
      if (!item) return;
      const act = at.closest('[data-do]');
      if (act) { void run(act, () => settle(item, act.dataset.do, act)); return; }
      if (at.closest('[data-setup]')) { openPaymentsSetup(ctx.orgId); return; }
      if (!at.closest('[data-open]')) return;
      if (clean(item.record_id)) ctx.openRecord(item.record_id);
      else void core.load('record.js').then(() => core.openProject(item.project.id));
    }
    host.addEventListener('click', onClick);
    draw();
    return {
      setActive:(value) => watch.pause(!value),
      refresh:() => data.reload([name]),
      context:() => ({ attention:{ total:num(read().total), counts:obj(read().counts) }, suggest:num(read().total) ? 'attention' : '' }),
      destroy(){ dead = true; clearTimeout(timer); watch.stop(); host.removeEventListener('click', onClick); }
    };
  }

  core.openPaymentsSetup = openPaymentsSetup;
  core.defineView('attention', { mount });
})();
