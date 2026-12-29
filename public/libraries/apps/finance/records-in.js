/* public/libraries/apps/finance/records-in.js
 *
 * The parts of money coming in (docs/architecture/financials-app.md): invoice, scheduled, payment, refund, credit,
 * payout, dispute and a customer's loan. A part says what can be done with its record, the likely next thing first, and only what the
 * panel (record.js) does not already say. Something to fill in is a form (forms-in.js); something small is settled at
 * its button.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, obj, arr, num, esc, ui, money, dateLabel, storedId:stored } = core;
  const api = () => window.PaymentsAPI;

  // What the payments API knows about a record beyond what every record has. Read again with the rest after a write.
  core.defineResource('invoice', ({ orgId, args }) => api().invoices.get(orgId, args.id));
  core.defineResource('payout', ({ orgId, args }) => api().payouts.get(orgId, args.id));
  core.defineResource('dispute', ({ orgId, args }) => api().disputes.get(orgId, args.id));
  const sourceName = (record) => core.queryName(core.typeOf(record), { id:stored(record) });
  /** Keeps a part's own read fresh while its panel is open. */
  const follow = (_root, detail, ctx, redraw) => { const watch = ctx.data.watch([sourceName(detail.record)], redraw); return { destroy:() => watch.stop() }; };

  const need = (ctx, record, list) => list.filter((action) => action && ctx.canDo(action.needs || action.id, record));
  /** One write at the button it was pressed on. */
  const write = (ctx, work, done) => ctx.perform(async () => { await work(); return true; }, { ...core.record?.pressed(ctx), done });
  async function ask(ctx, anchor, title, confirmLabel, work, done){
    if (await ui.confirm(anchor, { title, confirmLabel, tone:'danger' })) await write(ctx, work, done);
  }

  /** The document a record is: a press opens it, the arrow saves it. */
  const documentRow = (label, { icon = 'fa-file-pdf', open = 'document', href = '' } = {}) => `<div class="fmf-doc" data-key="document">
    ${href ? `<a href="${esc(href)}" target="_blank" rel="noopener">${ui.icon(icon)}<span>${esc(label)}</span></a>` : `<button type="button" data-run="${open}">${ui.icon(icon)}<span>${esc(label)}</span></button>`}
    ${href ? '' : ui.iconButton({ label:t('download', 'Download'), icon:'fa-download', attrs:'data-run="download"' })}</div>`;
  const notice = (icon, title, note = '', tone = 'warn') => `<div class="fmf-notice ${tone}" data-key="notice">${ui.icon(icon)}<span><b>${esc(title)}</b>${note ? `<small>${esc(note)}</small>` : ''}</span></div>`;

  /** Saves a file at the button it was asked for at, which turns while the file is made. */
  async function save(button, href, name){
    const icon = button?.querySelector('i'), look = icon?.className;
    if (button?.disabled) return;
    if (button) button.disabled = true;
    if (icon) icon.className = 'fas fa-circle-notch fa-spin';
    try {
      const response = await fetch(href, { credentials:'same-origin' });
      if (!response.ok) throw new Error(clean((await response.json().catch(() => ({}))).message));
      const link = document.createElement('a'), file = URL.createObjectURL(await response.blob());
      link.href = file; link.download = name;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(file), 60000);
    } catch (error) { core.toast(t('download_failed', 'The file could not be made'), clean(error?.message), false); }
    if (icon) icon.className = look;
    if (button) button.disabled = false;
  }
  const saveInvoice = (ctx, record, button) => save(button, api().invoices.pdfUrl(ctx.orgId, stored(record)), `${clean(record.number) || 'invoice'}.pdf`);

  /** The invoice as its customer reads it. Where the viewer cannot open, its PDF does. */
  async function openDocument(ctx, record){
    const id = stored(record), pdf = api().invoices.pdfUrl(ctx.orgId, id);
    try { if (!window.FMDocViewer) await core.library('doc-viewer/firstmate-doc-viewer.js'); } catch (_) { /* the PDF below */ }
    if (!window.FMDocViewer?.open) { window.open(pdf, '_blank', 'noopener'); return; }
    const state = core.stateOf(record);
    const viewer = window.FMDocViewer.open({
      orgId:ctx.orgId, title:core.recordTitle(record), subtitle:core.partyName(record), icon:'fa-file-invoice-dollar', status:{ key:record.state, label:state.label },
      // Written from the invoice, so it is changed there and not here.
      documentActions:{ edit:false, send:false, pdf:false, project:false, void:false },
      // Not `pdf`: that is the viewer's own button, which is off here.
      actions:[{ id:'download', label:t('download', 'Download'), icon:'fa-download', run:(_viewer, button) => saveInvoice(ctx, record, button) }],
      load:async () => ({ document:obj((await api().invoices.document(ctx.orgId, id)).document) })
    });
    return viewer;
  }

  /** Taking money is one button, whichever ways this person and this record allow; the form shows those. */
  const takePayment = (ctx, record, primary) => (ctx.canDo('charge', record) ? { id:'charge', label:t('take_payment', 'Take payment'), icon:'fa-credit-card', primary }
    : { id:'record_payment', label:t('record_payment', 'Record payment'), icon:'fa-money-check-dollar', primary });

  // ---- Invoice ---------------------------------------------------------------------------------------------

  core.definePart('invoice', {
    icon:'fa-file-invoice-dollar',
    actions(record, ctx){
      const late = record.state === 'overdue';
      return need(ctx, record, [
        { id:'send', label:t('send', 'Send'), icon:'fa-paper-plane', primary:record.state === 'draft' },
        { id:'remind', label:t('remind', 'Remind'), icon:'fa-bell', primary:late },
        takePayment(ctx, record, !late && record.state !== 'draft'),
        { id:'edit', label:t('edit', 'Edit'), icon:'fa-pen' },
        { id:'credit', label:t('credit_or_write_off', 'Credit or write off'), icon:'fa-tag' },
        { id:'hold', label:t('hold_production', 'Hold production'), icon:'fa-hand' },
        { id:'unhold', label:t('release_production', 'Release production'), icon:'fa-play' },
        { id:'void', label:t('void', 'Void'), icon:'fa-ban', tone:'danger' }
      ]);
    },
    body(detail, ctx){
      const { record } = detail, hold = obj(obj(obj(ctx.data.get(sourceName(record))).invoice).production_hold);
      return `${hold.enabled === true && !['paid', 'void'].includes(record.state) ? notice('fa-hand', t('on_hold', 'Production is on hold'), hold.note) : ''}${ctx.canDo('download', record) ? documentRow([t('type_invoice', 'Invoice'), clean(record.number)].filter(Boolean).join(' ')) : ''}`;
    },
    mount:follow,
    async run(action, { record }, ctx, anchor){
      const id = stored(record);
      if (action === 'document') return openDocument(ctx, record);
      if (action === 'download') return saveInvoice(ctx, record, anchor);
      if (action === 'void') return ask(ctx, anchor, t('void_invoice_ask', 'Void this invoice?'), t('void', 'Void'), () => api().invoices.voidInvoice(ctx.orgId, id, {}), t('invoice_voided', 'Invoice voided'));
      if (action === 'unhold') return write(ctx, () => api().invoices.setProductionHold(ctx.orgId, id, { enabled:false }), t('production_released', 'Production released'));
      if (action === 'hold') {
        const held = await ui.form(anchor, { title:t('hold_production_until_paid', 'Hold production until it is paid'), submitLabel:t('hold', 'Hold'), fields:[{ id:'note', label:t('memo', 'Note') }],
          submit:(values) => api().invoices.setProductionHold(ctx.orgId, id, { enabled:true, ...(values.note ? { note:values.note } : {}) }) });
        if (held) core.changed();
        return;
      }
      const form = { edit:'invoice', charge:'payment', record_payment:'payment' }[action] || action;
      ctx.openNew(form, { record_id:record.id, record });
    }
  });

  // ---- Scheduled payment -----------------------------------------------------------------------------------

  core.definePart('scheduled', {
    icon:'fa-calendar-day',
    actions:(record, ctx) => need(ctx, record, [
      { id:'invoice', label:t('invoice_it', 'Invoice'), icon:'fa-file-invoice-dollar', primary:true },
      takePayment(ctx, record, !ctx.canDo('invoice', record)),
      { id:'edit', label:t('payment_schedule', 'Payment schedule'), icon:'fa-calendar-days' }
    ]),
    run(action, { record }, ctx){
      ctx.openNew({ edit:'schedule', charge:'payment', record_payment:'payment' }[action] || action, { record_id:record.id, record });
    }
  });

  // ---- Payment, refund, credit -----------------------------------------------------------------------------

  /** What tells it from others paid the same way: the check's number, which card. */
  const paidWith = ({ record }, markup) => markup.fact(record.method === 'check' ? t('check_number', 'Check number') : record.method === 'card' ? t('method_card', 'Card') : t('reference', 'Reference'), clean(record.method_detail).replace(/^#/, ''));
  /** Money that pays nothing yet. */
  const leftOver = ({ record }, markup) => (num(record.unapplied_cents) > 0 ? markup.fact(t('not_applied', 'Not applied'), money(record.unapplied_cents, record.currency)) : '');
  /** What it is called when the bank sent it back. */
  const bounced = (record) => (record.method === 'check' ? t('check_bounced', 'Check bounced') : t('transfer_returned', 'Transfer returned'));
  /** The project a payment was for, chosen at the button. */
  async function move(ctx, anchor, record){
    await core.load('fields.js');
    const project = await core.fields.pick(anchor, { label:t('col_project', 'Project'), search:core.fields.otherProject(ctx, record) });
    if (!project || project.id === clean(obj(record.project).id)) return;
    await write(ctx, () => window.FinancialsAPI.movePayment(ctx.orgId, stored(record), project.id), t('moved_to', 'Moved to {project}', { project:project.name }));
  }

  // Undoing a payment or a credit is for whoever may give money back.
  core.definePart('payment', {
    icon:'fa-arrow-down',
    allocationsTitle:() => t('applied_to', 'Applied to'),
    actions:(record, ctx) => need(ctx, record, [
      // It came back, so the money is asked for again.
      record.state === 'failed' && takePayment(ctx, record, true),
      { id:'clear', label:t('mark_cleared', 'Mark cleared'), icon:'fa-check' },
      { id:'refund', label:t('refund', 'Refund'), icon:'fa-rotate-left' },
      { id:'apply', label:t('apply', 'Apply'), icon:'fa-arrow-right-arrow-left', primary:num(record.unapplied_cents) > 0 },
      { id:'edit', label:t('edit', 'Edit'), icon:'fa-pen' },
      { id:'move', label:t('move', 'Move'), icon:'fa-folder-open' },
      { id:'unclear', label:t('mark_not_cleared', 'Mark not cleared'), icon:'fa-xmark' },
      ctx.can('record.refund') && arr(record.can).includes('bounce') && { id:'bounce', needs:'void', label:bounced(record), icon:'fa-building-columns', tone:'danger' },
      ctx.can('record.refund') && { id:'void', label:t('void', 'Void'), icon:'fa-ban', tone:'danger' }
    ]),
    facts:(detail, _ctx, markup) => [paidWith(detail, markup), markup.fact(t('paid_by', 'Paid by'), clean(detail.record.payer) === core.partyName(detail.record) ? '' : clean(detail.record.payer)), leftOver(detail, markup)],
    body:({ record }, ctx) => (['failed', 'void'].includes(record.state) ? '' : documentRow(t('type_receipt', 'Receipt'), { icon:'fa-receipt', href:api().payments.receiptPdfUrl(ctx.orgId, stored(record)) })),
    async run(action, { record }, ctx, anchor){
      const id = stored(record);
      if (action === 'charge' || action === 'record_payment') { const [invoice] = arr(record.invoice_ids); return ctx.openNew('payment', invoice ? { record_id:invoice } : { project_id:clean(obj(record.project).id) }); }
      if (action === 'clear') return write(ctx, () => api().payments.clear(ctx.orgId, id, {}), t('payment_cleared', 'Marked cleared'));
      if (action === 'unclear') return write(ctx, () => api().payments.unclear(ctx.orgId, id), t('payment_uncleared', 'Marked not cleared'));
      if (action === 'move') return move(ctx, anchor, record);
      if (action === 'bounce') return ask(ctx, anchor, t('bounced_ask', 'Did the bank send it back? What it paid is owed again.'), bounced(record), () => api().payments.voidPayment(ctx.orgId, id, { reason:'returned' }), t('payment_returned', 'Marked as returned'));
      if (action === 'void') return ask(ctx, anchor, t('void_payment_ask', 'Void this payment? What it paid is owed again.'), t('void', 'Void'), () => api().payments.voidPayment(ctx.orgId, id), t('payment_voided', 'Payment voided'));
      ctx.openNew(action === 'edit' ? 'payment_edit' : action, { record_id:record.id, record });
    }
  });

  core.definePart('refund', { icon:'fa-rotate-left', allocationsTitle:() => t('refund_of', 'Refund of'), facts:(detail, _ctx, markup) => [paidWith(detail, markup)], actions:() => [], run(){} });

  core.definePart('credit', {
    icon:'fa-tag',
    allocationsTitle:() => t('applied_to', 'Applied to'),
    facts:(detail, _ctx, markup) => [leftOver(detail, markup)],
    actions:(record, ctx) => need(ctx, record, [
      { id:'apply', label:t('apply', 'Apply'), icon:'fa-arrow-right-arrow-left', primary:record.state === 'open' },
      ctx.can('record.refund') && { id:'void', label:t('void', 'Void'), icon:'fa-ban', tone:'danger' }
    ]),
    run(action, { record }, ctx, anchor){
      if (action === 'void') return ask(ctx, anchor, t('void_credit_ask', 'Void this credit? The invoice owes it again.'), t('void', 'Void'), () => api().credits.voidCredit(ctx.orgId, stored(record)), t('credit_voided', 'Credit voided'));
      ctx.openNew(action, { record_id:record.id, record });
    }
  });

  // ---- Payout ----------------------------------------------------------------------------------------------

  const payoutOf = (detail, ctx) => ({ ...obj(obj(ctx.data.get(sourceName(detail.record))).payout), ...obj(detail.payout) });
  core.definePart('payout', {
    icon:'fa-building-columns',
    lines:false,
    title:(record) => clean(record.title) || t('type_payout', 'Payout'),
    allocationsTitle:() => t('payments_in_it', 'Payments in it'),
    actions:() => [],
    facts(detail, ctx, markup){
      const own = payoutOf(detail, ctx), { currency } = detail.record, expected = clean(own.expected_on || own.expected_arrival_at).slice(0, 10);
      return [
        own.gross_cents !== undefined ? markup.fact(t('payments_total', 'Payments'), money(own.gross_cents, currency)) : '',
        clean(own.fee_cents) ? markup.fact(t('fees', 'Fees'), num(own.fee_cents) ? core.minus(own.fee_cents, currency) : money(0, currency)) : '',
        markup.fact(t('bank', 'Bank'), clean(own.bank)),
        detail.record.state === 'on_the_way' && expected ? markup.fact(t('expected', 'Expected'), dateLabel(expected)) : ''
      ];
    },
    /** Whether the bank got what its payments come to, when the server has checked. */
    body(detail, ctx){
      const own = payoutOf(detail, ctx);
      if (own.matches === true) return ui.status({ label:t('payout_matches', 'Matches its payments'), tone:'ok' });
      return own.matches === false ? notice('fa-triangle-exclamation', num(own.difference_cents) ? t('payout_off', 'Off by {amount}', { amount:money(Math.abs(num(own.difference_cents)), detail.record.currency) }) : t('payout_not_matched', 'Does not match its payments')) : '';
    },
    mount:follow,
    run(){}
  });

  // ---- Dispute ---------------------------------------------------------------------------------------------

  const ANSWER = {
    draft:() => ({ label:t('answer_draft', 'Not sent'), tone:'warn' }), submitted:() => ({ label:t('answer_with_firstmate', 'With FirstMate'), tone:'info', tooltip:t('answer_with_firstmate_tip', "FirstMate files it with the bank by hand. You can change it until then, and you'll be told when it's filed.") }),
    returned:() => ({ label:t('answer_returned', 'Sent back'), tone:'danger', tooltip:t('answer_returned_tip', 'Nothing has gone to the bank. Change your answer and submit it again.') }), filed:() => ({ label:t('answer_filed', 'Filed with the bank'), tone:'ok' })
  };
  const disputeOf = (detail, ctx) => ({ ...obj(obj(ctx.data.get(sourceName(detail.record))).dispute), ...obj(detail.dispute) });
  core.definePart('dispute', {
    icon:'fa-scale-balanced',
    lines:false,
    title:(record) => clean(record.title) || t('type_dispute', 'Dispute'),
    allocationsTitle:() => t('disputed_payment', 'Disputed payment'),
    actions:(record, ctx) => need(ctx, record, [{ id:'respond', label:record.state === 'needs_response' ? t('respond', 'Respond') : t('change_answer', 'Change answer'), icon:'fa-reply', primary:record.state === 'needs_response' }]),
    facts(detail, ctx, markup){
      const own = disputeOf(detail, ctx);
      return [
        markup.fact(t('reason', 'Reason'), clean(own.reason).replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase())),
        markup.fact(t('method_card', 'Card'), clean(own.card_last4) ? `\u2022\u2022\u2022\u2022 ${own.card_last4}` : '')
      ];
    },
    body(detail, ctx, markup){
      const { record } = detail, response = obj(disputeOf(detail, ctx).response), state = ANSWER[clean(response.status)]?.();
      if (!state) return '';
      const files = arr(response.attachments).map((file) => ({ id:file.media_id, name:clean(file.file_name) || clean(file.label), content_type:'', url:api().disputes.evidenceUrl(ctx.orgId, stored(record), file.media_id) }));
      return markup.section('answer', t('your_answer', 'Your answer'), `<div class="fmf-answer">${ui.status(state)}
        ${clean(response.staff_note) ? `<p class="note">${esc(response.staff_note)}</p>` : ''}
        <p>${esc(response.decision === 'accept' ? t('accepted_it', 'Accepted') : clean(response.summary) || t('contested_it', 'Contested'))}</p>${markup.files(files)}</div>`);
    },
    mount:follow,
    run(action, { record }, ctx){ ctx.openNew('respond', { record_id:record.id, record }); }
  });

  // ---- A customer's loan -----------------------------------------------------------------------------------

  const LOAN_STEPS = [['opened', () => t('state_opened', 'Opened')], ['submitted', () => t('state_submitted', 'Applied')], ['funded', () => t('state_funded', 'Funded')], ['paid', () => t('state_paid', 'Paid')]];
  /** How far it got, with the day of each step. A step the lender never mentioned is behind it all the same. */
  function loanTrack(record, loan){
    const at = obj(loan.at), reached = record.state === 'void' ? LOAN_STEPS.findLastIndex(([id]) => at[id]) : LOAN_STEPS.findIndex(([id]) => id === (record.state === 'check' ? 'funded' : record.state));
    return `<ol class="fmf-loan${record.state === 'void' ? ' away' : ''}" data-key="track">${LOAN_STEPS.map(([id, word], index) => `<li class="${index > reached ? '' : index === reached && record.state === 'check' ? 'on check' : 'on'}" data-key="${id}"${index === reached ? ' aria-current="step"' : ''}><i aria-hidden="true"></i><b>${esc(word())}</b><small>${esc(at[id] && index <= reached ? core.dateNear(at[id]) : '')}</small></li>`).join('')}</ol>`;
  }
  core.definePart('financing', {
    icon:'fa-hand-holding-dollar',
    lines:false, hides:['date', 'files'],
    allocationsTitle:() => t('payments_since', 'Payments since'),
    actions:(record, ctx) => need(ctx, record, [
      { id:'send', label:t('send_invoice', 'Send invoice'), icon:'fa-paper-plane', primary:true },
      { id:'invoice', label:t('invoice_it', 'Invoice'), icon:'fa-file-invoice-dollar', primary:true },
      { id:'funded', label:t('mark_funded', 'Mark funded'), icon:'fa-check', primary:true },
      { id:'reopen', label:t('reopen', 'Reopen'), icon:'fa-rotate-left', primary:true },
      { id:'close', label:t('put_away', 'Put away'), icon:'fa-box-archive' }
    ]),
    facts({ record, financing }, _ctx, markup){
      const loan = obj(financing), who = { lender:clean(loan.provider), homeowner:t('the_customer', 'The customer') }[loan.funded_by] || clean(loan.name);
      return [
        markup.fact(t('lender', 'Lender'), clean(loan.provider)),
        markup.fact(t('funded_said_by', 'Reported by'), ['funded', 'check', 'paid'].includes(record.state) ? who : ''),
        markup.fact(t('still_owed', 'Still owed'), num(loan.owed_cents) && record.state !== 'void' ? money(loan.owed_cents, record.currency) : '')
      ];
    },
    body:({ record, financing }) => `${loanTrack(record, obj(financing))}${record.state === 'check' ? notice('fa-circle-question', t('loan_check', 'The lender took it back'), t('loan_check_note', 'Ask the customer if the money came.')) : ''}`,
    async run(action, { record }, ctx, anchor){
      const id = stored(record), change = (name, done) => write(ctx, () => core.operate(`financing.record.${name}`, ctx.orgId, { financing_id:id }), done);
      // Asked for on the invoice or the scheduled payment the server names; without one it is a new invoice for the project.
      if (action === 'send' || action === 'invoice') return ctx.openNew(action, clean(record.next_id) ? { record_id:record.next_id } : { project_id:clean(obj(record.project).id) });
      if (action === 'close') return change('close', t('loan_put_away', 'Put away'));
      if (action === 'reopen') return change('reopen', t('loan_reopened', 'Reopened'));
      // Somebody asked the customer already when it is to be checked; anywhere else this is their word alone.
      if (record.state !== 'check' && !await ui.confirm(anchor, { title:t('funded_ask', 'Did the customer say the money came?'), confirmLabel:t('mark_funded', 'Mark funded') })) return null;
      return change('funded', t('loan_funded', 'Marked funded'));
    }
  });
})();
