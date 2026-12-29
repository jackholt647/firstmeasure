/* public/libraries/apps/finance/forms-in.js
 *
 * The forms of money coming in (docs/architecture/financials-app.md): payment, invoice, send, remind, invoice_many,
 * refund, credit, apply, statement, schedule and respond. Each is one sheet of fields (fields.js) in the panel
 * (record.js). What goes wrong is said in the form, which stays as it was; a second press sends the same request again,
 * under the same id, so nothing is charged, made or sent twice.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, obj, arr, num, esc, ui, money, dateLabel, dayKey, addDays, storedId:stored } = core;
  const pay = () => window.PaymentsAPI, fin = () => window.FinancialsAPI, fields = () => core.fields;
  const today = () => dayKey(new Date());
  const OWED = 'due,partial,overdue', TO_BILL = 'ready,upcoming,overdue';
  /** What is still to be paid on an invoice or a scheduled payment. */
  const dueOf = (record) => num(record.open_cents) || num(record.amount_cents);

  // ---- What the forms share --------------------------------------------------------------------------------

  /** A form that reads something first: its waiting lines, or what went wrong and Try again, until `draw(answer)` has put its fields there. */
  function reading(host, controls, read, draw){
    let inner = null, gone = false;
    async function start(){
      controls.submit({ hidden:true });
      host.innerHTML = ui.skeleton(5, { lead:false });
      try {
        const answer = await read();
        if (gone) return;
        host.innerHTML = '';
        controls.submit({});
        inner = draw(answer) || {};
      } catch (error) {
        if (!gone) host.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:clean(error?.message) || t('form_failed', 'This could not be opened'), retry:true });
      }
    }
    const again = (event) => { if (!inner && event.target.closest('[data-act="retry"]')) void start(); };
    host.addEventListener('click', again);
    void start();
    return { submit:() => (inner?.submit ? inner.submit() : false), dirty:() => !!inner?.dirty?.(), busy:() => !!inner?.busy?.(), destroy(){ gone = true; host.removeEventListener('click', again); inner?.destroy?.(); } };
  }

  /** Where a form says what went wrong with the whole of it. */
  const PROBLEM = '<div class="fmi-problem" data-problem role="alert" hidden></div>';
  function say(host, text = ''){
    const line = host.querySelector('[data-problem]');
    line.hidden = !text; line.textContent = text;
    if (text) line.scrollIntoView({ block:'nearest' });
  }
  /** A write whose failure is said in the form; the form stays (`submit` answers false). */
  async function attempt(host, work){
    say(host);
    try { return await work(); }
    catch (error) { if (host.isConnected) say(host, clean(error?.message) || t('not_done_form', 'That did not work. Try again.')); return false; }
  }

  /** The record a form is about, also when the page was opened at the form's address. */
  const recordOf = async (ctx, params) => (clean(obj(params.record).id) ? params.record : params.record_id ? obj((await fin().record(ctx.orgId, params.record_id)).record) : null);
  /** Every record a question finds. */
  async function allRecords(ctx, query){
    const found = [];
    let cursor = '';
    do {
      const page = await fin().records(ctx.orgId, { ...query, ...(ctx.projectId ? { project_id:ctx.projectId } : {}), limit:100, ...(cursor ? { cursor } : {}) });
      found.push(...arr(page.records)); cursor = clean(page.next_cursor);
    } while (cursor && found.length < 1000);
    return found;
  }

  /** Who a project's money comes from: { ref, name, email }. */
  async function customerOf(ctx, projectId){
    const project = obj(obj((await window.PlatformAPI.projects.get(ctx.orgId, projectId)).document).data), contacts = arr(project.contacts);
    const ref = contacts.find((one) => one?.primary === true) || contacts.find((one) => ['primary', 'customer'].includes(clean(one?.role).toLowerCase())) || contacts.find((one) => clean(one?.name) || clean(one?.email)) || {};
    return { ref, project, name:clean(ref.name), email:[ref.email, obj(project.customer).email, project.customer_email, contacts.find((one) => clean(one?.email))?.email].map(clean).find(Boolean) || '' };
  }
  const emailLooksRight = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean(value));
  /** Says it under the field when an address is missing or is not one. */
  function goodEmail(sheet, name = 'to'){
    if (!sheet.check({ [name]:t('email_needed', 'Enter an email address') })) return false;
    if (emailLooksRight(sheet.get(name))) return true;
    sheet.error(name, t('email_wrong', 'Check the email address')); sheet.focus(name);
    return false;
  }
  const messageField = () => fields().note({ label:t('message', 'Message'), lines:3 });

  /** A project first, those that owe before the rest; then `next(project)` draws what is about it. */
  function forProject(host, ctx, controls, { projectId = '', owes = '', next }){
    if (projectId) { host.innerHTML = '<div class="fmi-rest" data-rest></div>'; return next(projectId, host.firstElementChild); }
    let inner = null, sheet = null;
    host.innerHTML = '<div data-f="project"></div><div class="fmi-rest" data-rest></div>';
    controls.submit({ hidden:true });
    const everywhere = fields().SEARCHES.project(ctx);
    const search = async (words) => {
      if (words || !owes) return everywhere(words);
      const seen = new Map();
      for (const record of arr((await fin().records(ctx.orgId, { types:owes === TO_BILL ? 'scheduled' : 'invoice', states:owes, sort:'due', dir:'asc', limit:100 })).records)) if (record.project && !seen.has(record.project.id)) seen.set(record.project.id, { id:record.project.id, name:clean(record.project.title), under:[core.partyName(record), core.stateOf(record).label].filter(Boolean).join(' \u00b7 ') });
      return seen.size ? [...seen.values()].slice(0, 8) : everywhere('');
    };
    sheet = fields().sheet(host, { fields:{ project:fields().project(ctx, { search }) }, onChange(_name, value){
      inner?.destroy?.(); inner = null;
      const rest = host.querySelector('[data-rest]');
      rest.innerHTML = '';
      controls.submit({ hidden:true });
      if (value.id) inner = next(value.id, rest);
    } });
    sheet.focus('project'); void sheet.field('project').ask();
    return { submit:() => (inner ? inner.submit() : (sheet.check({ project:t('project_needed', 'Choose a project') }), false)), dirty:() => !!inner?.dirty?.(), busy:() => !!inner?.busy?.(), destroy(){ sheet.destroy(); inner?.destroy?.(); } };
  }

  /** The organization's payment setup, for someone who can do it. The portal has it, also from a project's window. */
  function setUpPayments(){
    let portal = window.Portal;
    try { portal = window.top.Portal || portal; } catch (_) { /* another site's page around this one */ }
    if (portal?.appSetup?.has?.('platform.money')) void portal.appSetup.run('platform.money');
    else portal?.navigation?.navigate?.({ tab:'company_settings', sub:'money', settingsView:'payments', settingsEntity:'' }, { source:'financials' });
  }

  /** Rows with what became of each: `results` is id to { ok, text }. */
  const resultMark = (result) => (result ? ui.status({ label:result.text, tone:result.wait ? 'info' : result.ok ? 'ok' : 'danger' }) : '');

  // ---- Payment ---------------------------------------------------------------------------------------------

  const RAIL = { card:'card', ach:'bank' };
  core.defineForm('payment', {
    title:() => t('receive_payment', 'Receive payment'), icon:'fa-arrow-down', action:'new.payment',
    submitLabel:() => t('record', 'Record'),
    mount(host, ctx, params, controls){
      let given = null;
      return reading(host, controls, async () => { given = await recordOf(ctx, params); return clean(params.project_id) || clean(obj(obj(given).project).id); },
        (projectId) => forProject(host, ctx, controls, { projectId, owes:OWED, next:(id, rest) => reading(rest, controls, () => readPayer(ctx, id, given), (answer) => drawPayment(rest, ctx, controls, answer)) }));
    }
  });

  async function readPayer(ctx, projectId, given){
    const customer = await customerOf(ctx, projectId), ref = clean(customer.ref.id) || clean(customer.ref.contact_id) || clean(customer.ref.email);
    const [found, summary, config] = await Promise.all([
      fin().records(ctx.orgId, { project_id:projectId, types:'invoice,scheduled', states:`${OWED},ready,upcoming`, sort:'due', dir:'asc', limit:100 }),
      fin().summary(ctx.orgId, { project_id:projectId }),
      // Only someone who may charge is asked for ways to: not knowing them leaves the recorded ways.
      ctx.can('record.charge') ? pay().intake.config(ctx.orgId, { contact_ref:ref, branch_id:clean(customer.project.branch_id) }).catch(() => null) : null
    ]);
    const targets = arr(found.records);
    if (given && !targets.some((one) => one.id === given.id)) targets.unshift(given);
    return { projectId, customer, targets, given, config:obj(config).ready === true ? config : null, notReady:ctx.can('record.charge') && obj(config).ready === false && ['online_processing_off', 'no_merchant_account'].includes(clean(config.not_ready_reason)), owed:num(obj(summary.figures).owed_cents) };
  }

  function drawPayment(host, ctx, controls, { projectId, customer, targets, given, config, notReady, owed }){
    const F = fields(), branch = clean(customer.project.branch_id) || clean(targets[0]?.branch_id), currency = clean(targets[0]?.currency) || 'USD';
    const saved = config ? arr(config.saved_methods) : [], rails = obj(obj(config).rails);
    const open = targets.filter((one) => core.typeOf(one) === 'invoice');
    const start = given ? given.id : open.length > 1 && owed ? 'all' : clean(targets[0]?.id);
    const targetOf = (id) => targets.find((one) => one.id === id) || null;
    const due = (id) => (id === 'all' ? owed : targetOf(id) ? dueOf(targetOf(id)) : null);
    // The same payment however often the button is pressed; and one checkout for the same card, amount and invoice.
    const paymentId = `payment_${F.requestId().replace(/-/g, '')}`, checkouts = new Map(), linkBatch = F.requestId();
    let how = '', way = null, intake = null, charging = false, turn = 0, timer = 0, recorded = null;

    host.innerHTML = `${targets.length ? '<div data-f="target"></div>' : ''}<div data-f="amount"></div>
      <div data-how></div>${notReady && ctx.can('settings') ? `<div>${ui.button({ label:t('set_up_card_payments', 'Set up card payments'), icon:'fa-credit-card', attrs:'data-set-up' })}</div>` : ''}
      <div class="fmi-way" data-way></div>${PROBLEM}`;
    const sheet = F.sheet(host, {
      fields:{
        target:F.select({ label:t('pay_for', 'For'), value:start, options:[
          ...(open.length > 1 && owed ? [{ value:'all', label:`${t('everything_owed', 'Everything owed')} \u00b7 ${money(owed, currency)}` }] : []),
          ...targets.map((one) => ({ value:one.id, label:[core.recordTitle(one), money(dueOf(one), one.currency), core.stateOf(one).label].join(' \u00b7 ') }))] }),
        amount:F.amount({ cents:due(start), currency })
      },
      onChange(name, value){
        if (name === 'target') { sheet.set('amount', due(value)); drawHow(); drawWay(); return; }
        words();
        // Forward's form is for one amount: it is asked for again once the typing stops.
        clearTimeout(timer); timer = setTimeout(() => { if (['card', 'ach'].includes(how) || how.startsWith('saved:')) drawWay(); }, 700);
      }
    });
    const target = () => clean(sheet.get('target')) || 'all', cents = () => sheet.get('amount') || 0;
    const savedOne = () => saved.find((one) => `saved:${one.id}` === how) || null;
    const savedKind = (one) => (['ach', 'bank'].includes(clean(one.type)) ? 'ach' : 'card');

    // -- How --
    function ways(){
      return [
        ...saved.map((one) => ({ value:`saved:${one.id}`, label:clean(one.label) || [clean(one.brand), clean(one.last4)].join(' '), icon:savedKind(one) === 'ach' ? 'fa-building-columns' : 'fa-credit-card' })),
        ...(config && rails.card !== false ? [{ value:'card', label:saved.length ? t('another_card', 'Another card') : t('method_card', 'Card'), icon:'fa-credit-card' }] : []),
        ...(config && rails.bank !== false ? [{ value:'ach', label:t('bank_account', 'Bank account'), icon:'fa-building-columns' }] : []),
        // A link is an invoice in the customer's email, so there is one thing it asks for.
        ...(config && targetOf(target()) && ctx.can('record.send') ? [{ value:'link', label:t('payment_link', 'Payment link'), icon:'fa-link' }] : []),
        { value:'check', label:t('method_check', 'Check'), icon:'fa-money-check' }, { value:'cash', label:t('method_cash', 'Cash'), icon:'fa-money-bill' }, { value:'other', label:t('method_other', 'Other'), icon:'fa-ellipsis' }
      ];
    }
    let choice = null;
    function drawHow(){
      const list = ways(), box = document.createElement('div');
      if (!list.some((one) => one.value === how)) how = saved.length ? list[0].value : config ? '' : 'check';
      box.className = 'fms-field';
      host.querySelector('[data-how]').replaceChildren(box);
      choice = F.choice({ label:t('pay_how', 'How'), value:how, options:list })(box, () => { how = choice.get(); drawWay(); });
    }

    // -- What the way chosen needs --
    const words = () => {
      const amount = cents() ? money(cents(), currency) : '';
      const own = ['card', 'ach'].includes(how);
      const label = how.startsWith('saved:') ? (amount ? t('charge_amount', 'Charge {amount}', { amount:way?.total ? money(way.total, currency) : amount }) : t('charge', 'Charge')) : how === 'link' ? t('send_link', 'Send link') : amount ? t('record_amount', 'Record {amount}', { amount }) : t('record', 'Record');
      controls.submit({ label, hidden:own || !how, on:!charging });
    };
    function clearWay(){ turn += 1; intake?.close?.(); intake = null; way?.sheet?.destroy(); way = null; }
    function drawWay(){
      const place = host.querySelector('[data-way]');
      clearWay(); say(host);
      const amountField = sheet.field('amount').input, asked = how === 'link';
      amountField.disabled = asked;
      if (asked) sheet.set('amount', due(target()));
      place.classList.remove('in'); void place.offsetWidth; place.classList.add('in');
      if (!how) place.innerHTML = '';
      else if (how.startsWith('saved:')) { way = {}; place.innerHTML = '<div data-fee></div>'; void quote(savedKind(savedOne()), place); }
      else if (how === 'card' || how === 'ach') void enter(how, place);
      else if (how === 'link') way = { sheet:F.sheet(place, { html:'<div data-f="to"></div><div data-f="message"></div>', fields:{ to:F.email({ label:t('to', 'To'), value:customer.email }), message:messageField() } }) };
      else way = { sheet:F.sheet(place, {
        html:`<div class="fms-row">${how === 'check' ? '<div data-f="number"></div>' : how === 'other' ? '<div data-f="kind"></div>' : ''}<div data-f="date"></div></div><div data-f="note"></div><div data-f="files"></div>`,
        fields:{ number:F.text({ label:t('check_number', 'Check number'), max:60 }), kind:F.select({ label:t('col_method', 'Method'), value:'ach', options:[{ value:'ach', label:t('method_ach', 'Bank transfer') }, { value:'card', label:t('card_elsewhere', 'Card, charged elsewhere') }, { value:'other', label:t('method_other', 'Other') }] }), date:F.date({ label:t('received_on', 'Received'), value:today() }), note:F.note({ lines:1 }), files:F.files({ area:controls.panel.el, max:1 }) }
      }) };
      words();
    }
    /** What a card costs on top, where the organization passes that on: the server's figure. */
    async function quote(kind, place){
      const mine = turn, amount = cents();
      if (obj(obj(config).surcharge).enabled !== true || !amount) return null;
      const answer = obj((await pay().intake.surchargeQuote(ctx.orgId, { amount_cents:amount, method:kind, branch_id:branch }).catch(() => ({}))).quote);
      if (mine !== turn || !num(answer.surcharge_cents)) return null;
      if (way) way.total = num(answer.total_cents);
      const row = place.querySelector('[data-fee]');
      if (row) row.innerHTML = `<dl class="fmf-facts fmi-fee"><div class="fmf-fact"><dt>${esc(t('card_fee', 'Card fee'))}</dt><dd class="fms-num">${esc(money(answer.surcharge_cents, currency))}</dd></div><div class="fmf-fact"><dt>${esc(t('total', 'Total'))}</dt><dd class="fms-num">${esc(money(answer.total_cents, currency))}</dd></div></dl>`;
      words();
      return answer;
    }
    const invoiceId = () => (target().startsWith('invoice:') ? stored(target()) : '');
    function checkout(kind){
      const key = [kind, cents(), target()].join('|');
      if (!checkouts.has(key)) checkouts.set(key, pay().intake.checkout(ctx.orgId, { amount_cents:cents(), method:kind, project_id:projectId, branch_id:branch, contact_ref:customer.ref, ...(invoiceId() ? { invoice_id:invoiceId() } : {}), apply_surcharge:obj(obj(config).surcharge).enabled === true }).then((answer) => answer.checkout, (error) => { checkouts.delete(key); throw error; }));
      return checkouts.get(key);
    }
    /** What a payment pays: one scheduled payment, one invoice's, or whatever is owed, oldest first. */
    async function applied(){
      const id = target(), type = core.typeOf(id);
      if (type === 'scheduled') return { obligation_id:stored(id) };
      if (type !== 'invoice') return {};
      const ids = arr(obj((await pay().invoices.get(ctx.orgId, stored(id))).invoice).obligation_ids);
      return { ...(ids.length ? { allocation_obligation_ids:ids } : {}), metadata:{ invoice_id:stored(id) } };
    }
    const base = async () => { const on = await applied(); return { project_id:projectId, branch_id:branch, amount_cents:cents(), currency, kind:'customer_payment', direction:'inbound', status:'settled', allocate:true, contact_ref:customer.ref, ...on, metadata:{ ...obj(on.metadata), source:'financials' } }; };
    const paid = (answer) => {
      if (answer?.needs_review) core.toast(t('payment_in_review', 'The payment is being checked'));
      const id = clean(obj(answer?.payment).id);
      return id ? { open:`payment:${id}` } : true;
    };

    /** A new card or bank account: Forward's own fields, in PaymentIntake. This page never sees a number. */
    async function enter(kind, place){
      const mine = turn, amount = cents();
      way = {};
      if (!amount) { place.innerHTML = ''; return; }
      place.innerHTML = `<div data-fee></div><div class="fmi-intake" data-intake>${ui.skeleton(3, { lead:false })}</div>`;
      try {
        const [extra] = await Promise.all([quote(kind, place), window.FirstMatePaymentIntake ? null : core.library('payment-intake/payment-intake.js')]);
        if (mine !== turn) return;
        const colour = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim(), total = num(obj(extra).total_cents) || amount;
        const spot = place.querySelector('[data-intake]');
        spot.innerHTML = '';
        intake = window.FirstMatePaymentIntake.mount(spot, {
          detailsOnly:true, methods:[kind], amountCents:amount, contact:customer.ref, savedMethods:[], primaryColor:colour, secondaryColor:colour,
          refundPolicy:clean(config.refund_policy), allowSavePaymentMethod:!!clean(customer.ref.id || customer.ref.contact_id || customer.ref.email),
          submitLabel:t('charge_amount', 'Charge {amount}', { amount:money(total, currency) }), successTitle:t('payment_done', 'Paid'),
          tokenization:{ mode:clean(obj(config.tokenization).mode) || 'mock', sdkUrl:clean(obj(config.tokenization).sdk_url), publicKey:clean(obj(config.tokenization).public_key), prepare:({ method }) => checkout(method), createPaymentMethod:(request) => pay().intake.createPaymentMethodIntent(ctx.orgId, request) },
          onSubmit:async (entered) => {
            const checkoutId = clean(entered.checkout_id) || clean((await checkout(RAIL[kind])).id), label = kind === 'ach' ? t('bank_account', 'Bank account') : [clean(entered.brand) || t('method_card', 'Card'), clean(entered.last4)].filter(Boolean).join(' ');
            return pay().payments.create(ctx.orgId, { ...await base(), method:{ type:kind, label, ...(entered.brand ? { brand:entered.brand } : {}), ...(entered.last4 ? { last4:entered.last4 } : {}) }, method_label:label, payment_method_id:clean(entered.payment_method_id), checkout_id:checkoutId, save_payment_method:entered.save_method === true });
          },
          onSuccess:(answer) => controls.finish(paid(answer))
        });
        intake.setMethod(kind);
      } catch (error) { if (mine === turn) { place.innerHTML = ''; say(host, clean(error?.message) || t('entry_failed', 'The card form could not be opened')); } }
    }

    async function submit(){
      if (!sheet.check({ amount:t('amount_needed', 'Enter the amount') })) return false;
      if (how === 'link') {
        if (!goodEmail(way.sheet)) return false;
        const recipient = way.sheet.get('to'), message = way.sheet.get('message'), one = targetOf(target());
        return attempt(host, async () => {
          if (core.typeOf(one) === 'invoice') await emailInvoice(ctx, one, { recipient, message, link:true });
          else { const { item } = await pay().invoices.batchItem(ctx.orgId, linkBatch, { project_id:projectId, obligation_ids:[stored(one)], send:true, recipient, include_portal_link:true, message }); if (obj(item).email_error) throw new Error(item.email_error.message); }
          core.toast(t('link_sent', 'Link sent'), recipient);
          return { open:one.id };
        });
      }
      if (how.startsWith('saved:')) {
        const one = savedOne(), kind = savedKind(one), label = clean(one.label);
        charging = true; words();
        const answer = await attempt(host, async () => { const { id } = await checkout(RAIL[kind]); return paid(await pay().payments.create(ctx.orgId, { ...await base(), method:{ type:`saved_${kind}`, label }, method_label:label, saved_method_id:one.id, checkout_id:id })); });
        charging = false;
        if (!answer) words();
        return answer;
      }
      const { number = '', kind = how, date, note, files } = way.sheet.values();
      if (!way.sheet.check({ date:t('date_needed', 'Enter the date') })) return false;
      return attempt(host, async () => {
        // English, as every stored method label is.
        const name = { check:'Check', cash:'Cash', ach:'Bank transfer', card:'Card', other:'Other' }[kind], by = how === 'check' ? clean(number) : '';
        recorded = recorded || clean(obj((await pay().payments.create(ctx.orgId, { ...await base(), id:paymentId, received_at:date, notes:note, method:{ type:kind === 'other' ? 'manual' : kind, label:by ? `${name} #${by}` : name, recorded:true, ...(by ? { check_number:by } : {}) } })).payment).id) || paymentId;
        for (const one of files) await pay().payments.attachFile(ctx.orgId, recorded, one.file).catch((error) => core.toast(t('file_not_kept', 'The payment was recorded, but the file was not added'), clean(error?.message), false));
        return { open:`payment:${recorded}` };
      });
    }
    const onSetUp = (event) => { if (event.target.closest('[data-set-up]')) setUpPayments(); };
    host.addEventListener('click', onSetUp);
    drawHow(); drawWay();
    return { submit, dirty:() => sheet.dirty() || !!way?.sheet?.dirty(), busy:() => charging || !!host.querySelector('.fmpi-locked,.fmpi-busy'), destroy(){ clearTimeout(timer); host.removeEventListener('click', onSetUp); clearWay(); sheet.destroy(); } };
  }

  // ---- Emailing an invoice ---------------------------------------------------------------------------------

  /** A draft that goes out is due when it says, not today: that is said before the email, which would say today. */
  async function emailInvoice(ctx, record, { recipient, message, link }){
    const id = stored(record);
    if (record.state === 'draft' && record.due_date) await pay().invoices.markDue(ctx.orgId, id, { due_at:record.due_date });
    return pay().invoices.email(ctx.orgId, id, { recipient, include_portal_link:link === true, ...(clean(message) ? { message:clean(message) } : {}) });
  }
  const canPayOnline = (ctx) => pay().intake.readiness(ctx.orgId).then((answer) => obj(answer.readiness).ready === true, () => false);

  /** Send and Remind for one invoice: who it goes to, and a few words with it. */
  function emailForm(host, ctx, params, controls, { label, send }){
    return reading(host, controls, async () => {
      const record = await recordOf(ctx, params), [answer, online] = await Promise.all([pay().invoices.get(ctx.orgId, stored(record)), canPayOnline(ctx)]);
      return { record, online, email:clean(obj(obj(answer.invoice).customer).email) };
    }, ({ record, online, email }) => {
      host.innerHTML = `<div class="fmi-about">${ui.mark('fa-file-invoice-dollar')}<span><b>${esc(core.recordTitle(record))}</b><small>${esc([core.partyName(record), record.due_date ? t('due_on', 'Due {date}', { date:dateLabel(record.due_date) }) : ''].filter(Boolean).join(' \u00b7 '))}</small></span><b class="fms-num">${esc(money(dueOf(record), record.currency))}</b></div>
        <div data-f="to"></div><div data-f="message"></div>${PROBLEM}`;
      const sheet = fields().sheet(host, { fields:{ to:fields().email({ label:t('to', 'To'), value:email }), message:messageField() } });
      controls.submit({ label });
      sheet.focus(email ? 'message' : 'to');
      const request = fields().requestId();
      return {
        submit:() => (goodEmail(sheet) ? attempt(host, async () => { const recipient = clean(sheet.get('to')).toLowerCase(); await send({ record, recipient, own:recipient === email.toLowerCase(), message:sheet.get('message'), link:online, request }); core.toast(t('email_sent', 'Sent'), recipient); return { open:record.id }; }) : false),
        dirty:() => sheet.dirty(), destroy:() => sheet.destroy()
      };
    });
  }
  core.defineForm('send', {
    title:() => t('send_invoice', 'Send invoice'), icon:'fa-paper-plane', action:'record.send', submitLabel:() => t('send', 'Send'),
    mount:(host, ctx, params, controls) => emailForm(host, ctx, params, controls, { label:t('send', 'Send'), send:({ record, ...with_ }) => emailInvoice(ctx, record, with_) })
  });

  // ---- Many at once ----------------------------------------------------------------------------------------

  /**
   * Rows, all ticked, one button with how many and how much, then what became of each. `run(rows, tell)` sends the ticked
   * ones and tells the result of a row as it is known; what failed stays ticked for another try.
   */
  function many(host, ctx, controls, { rows, empty, icon, label, extra = null, run }){
    if (!rows.length) { host.innerHTML = ui.state({ icon, title:empty }); controls.submit({ hidden:true }); return {}; }
    const results = new Map(), on = new Set(rows.filter((row) => !row.off).map((row) => row.id));
    let sending = false, touched = false;
    host.innerHTML = `<label class="fmo-tick fmi-all"><input type="checkbox" data-all><span><b data-count></b></span><b class="fms-num" data-sum></b></label><div class="fmo-ticks fmi-many" data-rows></div>${extra ? '<div data-f="extra"></div>' : ''}${PROBLEM}`;
    const sheet = extra ? fields().sheet(host, { fields:{ extra } }) : null, list = host.querySelector('[data-rows]'), all = host.querySelector('[data-all]');
    const open = () => rows.filter((row) => !results.get(row.id)?.ok), chosen = () => open().filter((row) => on.has(row.id) && !row.off);
    function draw(){
      const picked = chosen(), left = open().filter((row) => !row.off);
      // The one sum made here: the ticked rows', which no read can know. Each amount is the server's.
      const sum = money(picked.reduce((total, row) => total + num(row.cents), 0), rows[0].currency);
      ui.patch(list, rows.map((row) => { const result = results.get(row.id); return `<label class="fmo-tick" data-key="${esc(row.id)}"${core.tip(row.off)}><input type="checkbox" data-row="${esc(row.id)}"${on.has(row.id) && !row.off ? ' checked' : ''}${row.off || sending || result?.ok ? ' disabled' : ''}><span><b>${esc(row.title)}</b><small>${esc(row.under)}</small>${result ? resultMark(result) : row.off ? ui.status({ label:row.off, tone:'warn' }) : ''}</span><b class="fms-num">${esc(money(row.cents, row.currency))}</b></label>`; }).join(''));
      host.querySelector('[data-count]').textContent = t('chosen_of', '{count} of {all}', { count:picked.length, all:left.length });
      host.querySelector('[data-sum]').textContent = sum;
      all.checked = picked.length > 0 && picked.length === left.length; all.indeterminate = picked.length > 0 && picked.length < left.length; all.disabled = sending || !left.length;
      const finished = !left.length || (results.size > 0 && !picked.length);
      host.classList.toggle('fmi-finished', finished);
      controls.submit({ label:finished ? t('done', 'Done') : label(picked.length, sum), on:!sending && (finished || picked.length > 0) });
    }
    host.addEventListener('change', (event) => {
      const at = event.target;
      if (at === all) open().forEach((row) => (all.checked ? on.add(row.id) : on.delete(row.id)));
      else if (at.dataset.row) at.checked ? on.add(at.dataset.row) : on.delete(at.dataset.row);
      else return;
      touched = true; draw();
    });
    draw();
    return {
      async submit(){
        const picked = chosen();
        if (!picked.length) return true;
        sending = true; say(host);
        picked.forEach((row) => results.set(row.id, { wait:true, text:t('sending', 'Sending') })); draw();
        let drawing = 0;
        // Many are known at once: they are drawn together.
        const tell = (id, ok, text) => { results.set(id, { ok, text }); if (ok) on.delete(id); drawing = drawing || requestAnimationFrame(() => { drawing = 0; if (host.isConnected) draw(); }); };
        try { await run(picked, tell, sheet ? sheet.get('extra') : ''); }
        catch (error) { if (host.isConnected) say(host, clean(error?.message)); }
        picked.forEach((row) => { if (results.get(row.id)?.wait) results.delete(row.id); });
        sending = false; touched = false;
        core.changed();
        if (host.isConnected) draw();
        return false;
      },
      dirty:() => touched || !!sheet?.dirty(), busy:() => sending, destroy:() => sheet?.destroy()
    };
  }
  const rowOf = (record, off = '') => ({ id:record.id, record, title:core.recordName(record), under:[core.recordUnder(record), clean(obj(record.project).title), core.stateOf(record).label].filter(Boolean).join(' \u00b7 '), cents:dueOf(record), currency:record.currency, off });

  core.defineForm('remind', {
    title:(params) => (params.record_id ? t('remind_customer', 'Remind') : t('remind_all', 'Remind all')), icon:'fa-bell', action:'record.remind', submitLabel:() => t('remind', 'Remind'),
    mount(host, ctx, params, controls){
      if (params.record_id) return emailForm(host, ctx, params, controls, {
        label:t('send_reminder', 'Send reminder'),
        async send({ record, recipient, own, message, link, request }){
          // Another address than the customer's is an email of the invoice: a reminder goes to who owes it.
          if (!own) return emailInvoice(ctx, record, { recipient, message, link });
          const result = arr((await pay().invoices.remind(ctx.orgId, { invoice_ids:[stored(record)], ...(message ? { message } : {}), request_id:request })).results)[0];
          if (result && !result.sent && result.reason !== 'already_sent') throw new Error(clean(result.message) || t('not_sent', 'Not sent'));
          return result;
        }
      });
      const request = fields().requestId();
      return reading(host, controls, () => allRecords(ctx, { ...(params.filters || { types:'invoice', states:'overdue' }), sort:'due', dir:'asc' }), (records) => many(host, ctx, controls, {
        rows:records.map((record) => rowOf(record, arr(record.can).includes('remind') ? '' : t('cannot_remind', 'Cannot be reminded'))), empty:t('nothing_overdue', 'Nothing to remind about'), icon:'fa-circle-check', extra:messageField(),
        label:(count, sum) => t('remind_count', 'Remind {count} \u00b7 {sum}', { count, sum }),
        async run(rows, tell, message){
          // The server takes fifty at a time and never sends the same reminder twice under one id.
          for (let at = 0; at < rows.length; at += 50) {
            const part = rows.slice(at, at + 50), results = arr((await pay().invoices.remind(ctx.orgId, { invoice_ids:part.map((row) => stored(row.id)), ...(message ? { message } : {}), request_id:request })).results);
            for (const row of part) { const result = obj(results.find((one) => one.invoice_id === stored(row.id))), sent = result.sent === true || result.reason === 'already_sent'; tell(row.id, sent, sent ? [t('email_sent', 'Sent'), clean(result.recipient)].filter(Boolean).join(' \u00b7 ') : clean(result.message) || t('not_sent', 'Not sent')); }
          }
        }
      }));
    }
  });

  core.defineForm('invoice_many', {
    title:() => t('invoice_all', 'Invoice all'), icon:'fa-file-invoice-dollar', action:'invoice.all', submitLabel:() => t('send', 'Send'),
    mount(host, ctx, params, controls){
      const batch = fields().requestId();
      return reading(host, controls, async () => {
        const [records, candidates] = await Promise.all([allRecords(ctx, { ...(params.filters || { types:'scheduled', states:TO_BILL }), sort:'due', dir:'asc' }), pay().invoices.batchCandidates(ctx.orgId)]);
        return { records, online:candidates.online_payments === true, email:new Map(arr(candidates.projects).map((one) => [clean(one.project_id), clean(obj(one.customer).email)])) };
      }, ({ records, email, online }) => many(host, ctx, controls, {
        rows:records.map((record) => { const row = rowOf(record), to = email.get(clean(obj(record.project).id)) || ''; return { ...row, to, off:to ? '' : t('no_email', 'No email address') }; }),
        empty:t('nothing_to_invoice', 'Nothing to invoice'), icon:'fa-circle-check', extra:messageField(),
        label:(count, sum) => t('invoice_count', 'Send {count} \u00b7 {sum}', { count, sum }),
        async run(rows, tell, message){
          // One invoice for each project, whatever of it is ticked.
          const projects = new Map();
          for (const row of rows) { const id = clean(obj(row.record.project).id); projects.set(id, [...(projects.get(id) || []), row]); }
          for (const [project, own] of projects) {
            try {
              // The batch names what is billed too, so ticking something else later is another invoice, and a retry the same one.
              const { item } = await pay().invoices.batchItem(ctx.orgId, batchId(batch, own), { project_id:project, obligation_ids:own.map((row) => stored(row.id)), send:true, recipient:own[0].to, include_portal_link:online, message });
              const failed = obj(obj(item).email_error).message;
              own.forEach((row) => tell(row.id, !failed, failed ? clean(failed) : [t('invoice_sent', 'Invoice sent'), own[0].to].join(' \u00b7 ')));
            } catch (error) { own.forEach((row) => tell(row.id, false, clean(error?.message) || t('not_sent', 'Not sent'))); }
          }
        }
      }));
    }
  });
  /** Letters a batch id may have, from the form's own id and what is ticked of one project. */
  function batchId(id, rows){
    let hash = 0;
    for (const letter of rows.map((row) => row.id).sort().join('|')) hash = (Math.imul(hash, 31) + letter.charCodeAt(0)) >>> 0;
    return `${id.replace(/-/g, '')}_${hash.toString(36)}`;
  }

  // ---- Invoice ---------------------------------------------------------------------------------------------

  /** A draft is all of it, with what the customer sees beside it; one that was sent has only its due date and its note. */
  const isSent = (record) => core.typeOf(record) === 'invoice' && !!clean(obj(record).state) && record.state !== 'draft';
  core.defineForm('invoice', {
    title:(params) => (core.typeOf(params.record || clean(params.record_id)) === 'invoice' ? t('edit_invoice', 'Edit invoice') : t('new_invoice', 'New invoice')), icon:'fa-file-invoice-dollar', action:'new.invoice',
    width:(params, area) => (!isSent(params.record) && area.clientWidth >= 1000 ? 900 : 480), submitLabel:() => t('send', 'Send'),
    mount(host, ctx, params, controls){
      return reading(host, controls, async () => {
        const record = await recordOf(ctx, params), invoice = core.typeOf(record || {}) === 'invoice' ? obj((await pay().invoices.get(ctx.orgId, stored(record))).invoice) : null;
        return { record, invoice, projectId:clean(params.project_id) || clean(obj(obj(record).project).id) || clean(obj(invoice).project_id) };
      }, ({ record, invoice, projectId }) => (invoice && isSent(record) ? drawSentInvoice(host, ctx, controls, record, invoice)
        : forProject(host, ctx, controls, { projectId, owes:TO_BILL, next:(id, rest) => reading(rest, controls, async () => {
          const [draft, customer, online, found] = await Promise.all([pay().projects.invoiceDraft(ctx.orgId, id, { start:true }), customerOf(ctx, id), canPayOnline(ctx), pay().invoices.list(ctx.orgId, id)]);
          // What another invoice bills already can be billed again, but it says so.
          return { draft, customer, online, billedBy:new Map(arr(found.invoices).filter((one) => clean(one.status) !== 'void' && clean(one.id) !== clean(obj(invoice).id)).flatMap((one) => arr(one.obligation_ids).map((bill) => [clean(bill), clean(one.invoice_number)]))) };
        }, (answer) => drawInvoice(rest, ctx, controls, { ...answer, projectId:id, record, invoice })) })));
    }
  });

  function drawSentInvoice(host, ctx, controls, record, invoice){
    host.innerHTML = `<div data-f="due_date"></div><div data-f="notes"></div>${PROBLEM}`;
    const sheet = fields().sheet(host, { fields:{ due_date:fields().date({ label:t('col_due', 'Due'), value:invoice.due_date }), notes:fields().note({ value:invoice.notes, lines:4 }) } });
    controls.submit({ label:t('save', 'Save') });
    return { submit:() => (sheet.check({ due_date:t('date_needed', 'Enter the date') }) ? attempt(host, async () => { await pay().invoices.update(ctx.orgId, stored(record), sheet.values()); return { open:record.id }; }) : false), dirty:() => sheet.dirty(), destroy:() => sheet.destroy() };
  }

  function drawInvoice(host, ctx, controls, { projectId, draft, customer, online, billedBy, record, invoice }){
    const F = fields(), start = obj(draft.params), account = (answer) => obj(obj(obj(obj(answer.resolved).scope).params).account);
    const bills = arr(account(draft).bill_options).filter((one) => one.value !== 'balance'), billed = invoice ? arr(invoice.obligation_ids).map(clean) : [], own = invoice ? arr(invoice.line_items).filter((line) => !clean(line.obligation_id)) : [];
    const first = record && !invoice ? stored(record) : clean(start.bill) || (invoice ? '' : clean(bills.find((one) => !billedBy.has(clean(one.value)))?.value)), currency = 'USD';
    const request = F.requestId();
    let made = invoice ? { id:stored(record), number:record.number } : null, saved = false, lines = 0, turn = 0, timer = 0, picture = null, resolved = null, gone = false, touched = false;
    host.innerHTML = `<div class="fmi-invoice"><div class="fmi-invoice-form">
        ${bills.length ? '<div data-f="bill"></div>' : ''}
        <div class="fms-field"><span>${esc(t('own_lines', 'Other items'))}</span><div class="fmi-lines" data-lines></div><div>${ui.button({ label:t('add_item', 'Add item'), icon:'fa-plus', attrs:'data-add-line' })}</div></div>
        ${start.sales_tax_available === false ? '' : `<div class="fmi-tax"><label class="fms-switch"><span>${esc(t('sales_tax', 'Sales tax'))}</span><span class="fmi-percent" data-tax-rate><input class="fms-input" type="text" inputmode="decimal" maxlength="6" aria-label="${esc(t('sales_tax_percent', 'Sales tax, percent'))}" data-percent><i aria-hidden="true">%</i></span><input type="checkbox" role="switch" data-tax></label></div>`}
        <div class="fmi-total"><span>${esc(t('total', 'Total'))}</span><b class="fms-num" data-total></b></div>
        <div class="fms-row"><div data-f="issue_date"></div><div data-f="due_date"></div></div><div data-f="notes"></div>
        <label class="fms-switch"><span>${esc(t('send_now', 'Send now'))}</span><input type="checkbox" role="switch" data-send${ctx.can('record.send') ? ' checked' : ' disabled'}></label>
        <div class="fms-folded" data-mail><div><div class="fmo-more"><div data-f="to"></div><div data-f="message"></div></div></div></div>
        ${PROBLEM}
      </div><div class="fmi-paper" data-paper aria-label="${esc(t('what_customer_sees', 'What the customer sees'))}" role="img"></div></div>`;
    const list = host.querySelector('[data-lines]'), tax = host.querySelector('[data-tax]'), percent = host.querySelector('[data-percent]'), send = host.querySelector('[data-send]'), total = host.querySelector('[data-total]'), paper = host.querySelector('[data-paper]');
    const sheet = F.sheet(host, { fields:{
      bill:F.ticks({ label:t('payment_schedule', 'Payment schedule'), rows:bills.map((one) => ({ id:one.value, title:one.label, under:[billedBy.has(clean(one.value)) ? t('on_invoice', 'On invoice {number}', { number:billedBy.get(clean(one.value)) }) : '', clean(one.description)].filter(Boolean).join(' \u00b7 '), amount:money(one.price_cents, currency), on:billed.includes(clean(one.value)) || one.value === first })) }),
      issue_date:F.date({ value:obj(invoice).issue_date || start.issue_date }), due_date:F.date({ label:t('col_due', 'Due'), value:obj(invoice).due_date || start.due_date }), notes:F.note({ value:obj(invoice).notes || start.notes }),
      to:F.email({ label:t('to', 'To'), value:customer.email }), message:messageField()
    }, onChange(name){ if (!['to', 'message'].includes(name)) later(); } });
    if (tax) { tax.checked = invoice ? invoice.tax_enabled === true : start.tax_enabled === true; percent.value = String(num(obj(invoice).tax_percent) || num(start.tax_percent) || ''); }

    function addLine(line = {}, focus = false){
      const row = document.createElement('div');
      row.className = 'fmi-line';
      row.innerHTML = `<input class="fms-input" type="text" maxlength="300" placeholder="${esc(t('description', 'Description'))}" aria-label="${esc(t('description', 'Description'))}" data-words><input class="fms-input fms-num" type="text" inputmode="decimal" placeholder="0.00" aria-label="${esc(t('col_amount', 'Amount'))}" data-cents>${ui.iconButton({ label:t('remove', 'Remove'), icon:'fa-xmark', attrs:'data-off-line' })}`;
      row.querySelector('[data-words]').value = clean(line.description);
      if (num(line.amount_cents)) row.querySelector('[data-cents]').value = (num(line.amount_cents) / 100).toFixed(2);
      list.appendChild(row); lines += 1;
      if (focus) row.querySelector('input').focus();
    }
    own.forEach((line) => addLine(line));
    if (!bills.length && !own.length) addLine();
    const rows = () => [...list.children].map((row) => ({ row, description:clean(row.querySelector('[data-words]').value), amount_cents:core.centsOf(row.querySelector('[data-cents]').value) }));
    const real = () => rows().filter((line) => line.amount_cents > 0);
    const taxOn = () => !!tax?.checked, rate = () => Math.min(100, Math.max(0, Number(clean(percent?.value).replace(',', '.')) || 0));

    // -- What the customer sees, and the total: both the server's --
    const wide = () => paper.clientWidth > 0;
    async function ask(){
      const mine = turn += 1, chosen = sheet.get('bill') || [];
      if (!chosen.length && !real().length) { total.textContent = ''; words(); clearPaper(); return; }
      total.classList.add('wait');
      try {
        const answer = await pay().projects.invoiceDraft(ctx.orgId, projectId, { params:{ ...start, bill:chosen.join(','), line_items:real().map((line) => ({ name:line.description || t('item', 'Item'), quantity:1, unit_price:line.amount_cents / 100 })), tax_enabled:taxOn(), tax_percent:rate(), issue_date:sheet.get('issue_date'), due_date:sheet.get('due_date'), notes:sheet.get('notes') } });
        if (gone || mine !== turn) return;
        resolved = answer.resolved;
        total.textContent = money(num(obj(obj(obj(resolved.scope).params).billing).total_cents), currency);
        void drawPaper();
      } catch (_) { if (!gone && mine === turn) total.textContent = t('total_unknown', 'Not worked out'); }
      finally { if (mine === turn) total.classList.remove('wait'); words(); }
    }
    const later = () => { touched = true; clearTimeout(timer); timer = setTimeout(ask, 350); };
    function clearPaper(){ picture?.destroy?.(); picture = null; paper.innerHTML = ''; resolved = null; }
    async function drawPaper(){
      if (!wide() || !resolved) return;
      try {
        if (!window.FMDocRenderer) { await core.library('doc-model/firstmate-doc-model.js'); await core.library('doc-renderer/firstmate-doc-renderer.js'); }
      } catch (_) { return; }
      if (gone || !resolved || !wide()) return;
      const definition = obj(resolved.resolved_definition), sheetOf = document.createElement('div'), old = picture, width = num(window.FMDocModel?.paperDimensions?.(definition)?.w_pt) || 612;
      sheetOf.className = 'fmi-sheet';
      const next = window.FMDocRenderer.render(sheetOf, { document:definition, theme:resolved.theme || null, themeContext:{ overrides:obj(resolved.theme_vars) }, mode:'static', widgetData:obj(resolved.widget_data), mediaUrl:(media, variant) => (clean(obj(media).media_id) ? window.PlatformAPI?.media?.fileUrl?.(ctx.orgId, obj(media).media_id, variant) || '' : ''), scale:(paper.clientWidth - 40) / (width * 4 / 3) });
      picture = next; paper.replaceChildren(sheetOf); old?.destroy?.();
    }
    const resize = new ResizeObserver(() => { clearTimeout(resize.timer); resize.timer = setTimeout(() => { if (wide()) void drawPaper(); }, 120); });
    resize.observe(paper);

    function words(){
      host.querySelector('[data-mail]').classList.toggle('open', send.checked);
      percent?.closest('[data-tax-rate]').classList.toggle('on', taxOn());
      controls.submit({ label:send.checked ? t('send', 'Send') : t('save_draft', 'Save draft') });
    }
    const onInput = (event) => { if (event.target.closest('[data-lines]')) { event.target.closest('.fmi-line').classList.remove('bad'); say(host); later(); } else if (event.target === percent) later(); };
    const onChange = (event) => { if (event.target === tax) later(); if (event.target === tax || event.target === send) words(); };
    const onClick = (event) => {
      if (event.target.closest('[data-add-line]')) addLine({}, true);
      const off = event.target.closest('[data-off-line]');
      if (off) { off.closest('.fmi-line').remove(); lines -= 1; later(); }
    };
    host.addEventListener('input', onInput); host.addEventListener('change', onChange); host.addEventListener('click', onClick);
    words(); void ask();

    async function submit(){
      const chosen = sheet.get('bill') || [], bad = rows().filter((line) => !(line.amount_cents > 0) && (line.description || line.amount_cents !== null));
      bad.forEach((line) => line.row.classList.add('bad'));
      if (bad.length) { say(host, t('item_amount_needed', 'Enter an amount for each item')); bad[0].row.querySelector('[data-cents]').focus(); return false; }
      if (!chosen.length && !real().length) { say(host, t('invoice_empty', 'Choose a payment or add an item')); return false; }
      if (!sheet.check({ due_date:t('date_needed', 'Enter the date') })) return false;
      if (send.checked && !goodEmail(sheet)) return false;
      return attempt(host, async () => {
        const body = { obligation_ids:chosen, line_items:[...chosen.map((id) => ({ type:'payment', obligation_id:id })), ...real().map((line) => ({ type:'manual', description:line.description, amount_cents:line.amount_cents }))], tax_enabled:taxOn(), tax_percent:rate(), tax_base:'charges', issue_date:sheet.get('issue_date'), due_date:sheet.get('due_date'), notes:sheet.get('notes') };
        // Made once: when only its email failed, pressing again changes that same invoice and sends it.
        if (!made) { const answer = obj((await pay().invoices.create(ctx.orgId, projectId, { ...body, request_id:request })).invoice); made = { id:clean(answer.id), number:clean(answer.invoice_number) }; saved = true; core.changed(); }
        else if (!saved || touched) await pay().invoices.update(ctx.orgId, made.id, body);
        touched = false; saved = true;
        if (send.checked) {
          const recipient = clean(sheet.get('to'));
          try { await emailInvoice(ctx, { id:made.id, state:'draft', due_date:body.due_date }, { recipient, message:sheet.get('message'), link:online }); }
          catch (error) { throw new Error(t('saved_not_sent', 'Saved as a draft, not sent: {why}', { why:clean(error?.message) })); }
          core.toast(t('invoice_sent', 'Invoice sent'), recipient);
        }
        return { open:`invoice:${made.id}` };
      });
    }
    return { submit, dirty:() => touched || sheet.dirty(), destroy(){ gone = true; clearTimeout(timer); clearTimeout(resize.timer); resize.disconnect(); host.removeEventListener('input', onInput); host.removeEventListener('change', onChange); host.removeEventListener('click', onClick); clearPaper(); sheet.destroy(); } };
  }

  // ---- Refund, credit, apply -------------------------------------------------------------------------------

  core.defineForm('refund', {
    title:() => t('refund', 'Refund'), icon:'fa-rotate-left', action:'record.refund', submitLabel:() => t('refund', 'Refund'),
    mount(host, ctx, params, controls){
      return reading(host, controls, async () => { const record = await recordOf(ctx, params); return { record, payment:obj((await pay().payments.get(ctx.orgId, stored(record))).payment) }; }, ({ record, payment }) => {
        const F = fields(), { currency } = record, left = num(payment.amount_cents) - num(payment.refunded_cents), method = obj(payment.method);
        // What was charged goes back the way it came; what was recorded by hand is given back by hand.
        const charged = !!(clean(payment.provider) || clean(obj(payment.processor).provider));
        host.innerHTML = `<div data-f="amount"></div>${charged ? `<dl class="fmf-facts"><div class="fmf-fact"><dt>${esc(t('goes_back_to', 'Goes back to'))}</dt><dd>${esc(clean(method.label) || core.methodWord(record.method))}</dd></div></dl>` : '<div data-f="method"></div>'}<div data-f="reason"></div>${PROBLEM}`;
        const sheet = F.sheet(host, { fields:{ amount:F.amount({ cents:left, currency }), method:F.choice({ label:t('given_back_by', 'Given back by'), value:'check', options:[{ value:'check', label:t('method_check', 'Check'), icon:'fa-money-check' }, { value:'cash', label:t('method_cash', 'Cash'), icon:'fa-money-bill' }, { value:'other', label:t('method_other', 'Other'), icon:'fa-ellipsis' }] }), reason:F.note({ label:t('reason', 'Reason') }) }, onChange:words }), request = F.requestId();
        function words(){ const cents = sheet.get('amount'); controls.submit({ label:cents ? t('refund_amount', 'Refund {amount}', { amount:money(cents, currency) }) : t('refund', 'Refund') }); }
        words();
        return {
          async submit(){
            const { amount, method:by, reason } = sheet.values();
            if (!sheet.check({ amount:t('amount_needed', 'Enter the amount') })) return false;
            if (amount > left) { sheet.error('amount', t('at_most', 'At most {amount}', { amount:money(left, currency) })); return false; }
            return attempt(host, async () => { await pay().payments.refund(ctx.orgId, stored(record), { id:`refund_${request.replace(/-/g, '')}`, amount_cents:amount, reason, ...(charged ? {} : { method:{ type:by === 'other' ? 'manual' : by } }) }); core.toast(t('refunded_toast', 'Refunded'), money(amount, currency)); return { open:record.id }; });
          },
          dirty:() => sheet.dirty(), destroy:() => sheet.destroy()
        };
      });
    }
  });

  core.defineForm('credit', {
    title:() => t('credit_or_write_off', 'Credit or write off'), icon:'fa-tag', action:'record.credit', submitLabel:() => t('credit', 'Credit'),
    mount(host, ctx, params, controls){
      return reading(host, controls, () => recordOf(ctx, params), (record) => {
        const F = fields(), { currency } = record, open = num(record.open_cents), request = F.requestId();
        host.innerHTML = `<div data-f="kind"></div><div data-f="amount"></div><div data-f="reason"></div>${PROBLEM}`;
        const sheet = F.sheet(host, { fields:{
          kind:F.choice({ value:'credit', options:[{ value:'credit', label:t('credit', 'Credit'), icon:'fa-tag' }, { value:'writeoff', label:t('write_off', 'Write off'), icon:'fa-eraser' }] }),
          amount:F.amount({ cents:open, currency }), reason:F.note({ label:t('reason', 'Reason') })
        }, onChange:words });
        const kinds = host.querySelectorAll('[data-f="kind"] [data-value]');
        kinds[0].dataset.fmTooltip = t('credit_tip', 'Lowers what the customer owes: a discount, a mistake, goodwill.'); kinds[1].dataset.fmTooltip = t('write_off_tip', 'Money you no longer expect to be paid.');
        function words(){ const { kind, amount } = sheet.values(), values = { amount:amount ? money(amount, currency) : '' }; controls.submit({ label:clean(kind === 'credit' ? t('credit_amount', 'Credit {amount}', values) : t('write_off_amount', 'Write off {amount}', values)) }); }
        words(); sheet.focus('amount');
        return {
          async submit(){
            const { kind, amount, reason } = sheet.values();
            if (!sheet.check({ amount:t('amount_needed', 'Enter the amount') })) return false;
            if (amount > open) { sheet.error('amount', t('at_most', 'At most {amount}', { amount:money(open, currency) })); return false; }
            return attempt(host, async () => { await pay().credits.create(ctx.orgId, { kind, invoice_id:stored(record), amount_cents:amount, ...(reason ? { reason } : {}), request_id:request }); core.toast(kind === 'credit' ? t('credited', 'Credited') : t('written_off', 'Written off'), money(amount, currency)); return { open:record.id }; });
          },
          dirty:() => sheet.dirty(), destroy:() => sheet.destroy()
        };
      });
    }
  });

  core.defineForm('apply', {
    title:() => t('apply_to', 'Apply to'), icon:'fa-arrow-right-arrow-left', action:'record.apply', submitLabel:() => t('apply', 'Apply'),
    mount(host, ctx, params, controls){
      return reading(host, controls, async () => {
        const detail = await fin().record(ctx.orgId, params.record_id || params.record.id), { record } = detail, credit = core.typeOf(record) === 'credit', project = clean(obj(record.project).id);
        const [found, invoices, obligations] = await Promise.all([fin().records(ctx.orgId, { project_id:project, types:credit ? 'invoice' : 'invoice,scheduled', states:credit ? OWED : `${OWED},ready,upcoming`, sort:'due', dir:'asc', limit:100 }), credit ? {} : pay().invoices.list(ctx.orgId, project), credit ? {} : pay().projects.obligations(ctx.orgId, project)]);
        const rows = arr(found.records), now = new Map(arr(detail.allocations).map((one) => [clean(one.record_id), num(one.amount_cents)]));
        // What it pays already is listed too, although that may be paid by now.
        for (const id of now.keys()) if (['invoice', 'scheduled'].includes(core.typeOf(id)) && !rows.some((row) => row.id === id)) rows.push(obj((await fin().record(ctx.orgId, id)).record));
        return { record, credit, rows, now:credit ? new Map() : now, billed:new Map(arr(invoices.invoices).map((one) => [`invoice:${one.id}`, arr(one.obligation_ids).map(clean)])), obligations:arr(obligations.obligations) };
      }, ({ record, credit, rows, now, billed, obligations }) => {
        const { currency } = record, whole = credit ? num(record.open_cents) || num(record.amount_cents) : num(record.amount_cents);
        if (!rows.length) { host.innerHTML = ui.state({ icon:'fa-circle-check', title:t('nothing_open', 'Nothing is open') }); controls.submit({ hidden:true }); return {}; }
        host.innerHTML = `<div class="fmi-share" role="group">${rows.map((row) => `<label data-share="${esc(row.id)}"><span><b>${esc(core.recordTitle(row))}</b><small>${esc([t('open_amount', '{amount} open', { amount:money(num(row.open_cents) || (row.state === 'paid' ? 0 : num(row.amount_cents)), row.currency) }), row.due_date ? dateLabel(row.due_date) : ''].filter(Boolean).join(' \u00b7 '))}</small></span><input class="fms-input fms-num" type="text" inputmode="decimal" placeholder="0.00" value="${now.has(row.id) ? (now.get(row.id) / 100).toFixed(2) : ''}" aria-label="${esc(core.recordTitle(row))}"></label>`).join('')}</div>
          <div class="fmi-total"><span>${esc(t('left_to_apply', 'Left'))}</span><b class="fms-num" data-left></b></div>${PROBLEM}`;
        const inputs = new Map([...host.querySelectorAll('[data-share]')].map((label) => [label.dataset.share, label.querySelector('input')]));
        const room = (row) => (row.state === 'paid' ? 0 : dueOf(row)) + (now.get(row.id) || 0), shares = () => rows.map((row) => ({ row, cents:core.centsOf(inputs.get(row.id).value) || 0 }));
        let touched = false;
        const left = () => whole - shares().reduce((sum, one) => sum + one.cents, 0);
        // What is left to place is of what is typed here, so it is worked out here.
        const show = () => { const rest = left(); host.querySelector('[data-left]').textContent = rest < 0 ? core.minus(rest, currency) : money(rest, currency); host.querySelector('.fmi-total').classList.toggle('bad', rest < 0); };
        const onInput = () => { touched = true; say(host); show(); };
        // An empty row takes what is left when it is gone to; it is selected, so another number replaces it.
        const onFocus = ({ target }) => { const row = rows.find((one) => inputs.get(one.id) === target); if (row && !target.value && left() > 0) { target.value = (Math.min(left(), room(row)) / 100).toFixed(2); touched = true; show(); } requestAnimationFrame(() => document.activeElement === target && target.select()); };
        host.addEventListener('input', onInput); host.addEventListener('focusin', onFocus);
        show(); controls.submit({ label:t('apply', 'Apply') });
        return {
          async submit(){
            const used = shares().filter((one) => one.cents > 0), over = used.find((one) => one.cents > room(one.row));
            if (over) { say(host, t('more_than_open', '{title} has {amount} open', { title:core.recordTitle(over.row), amount:money(room(over.row), currency) })); inputs.get(over.row.id).focus(); return false; }
            if (left() < 0) { say(host, t('more_than_paid', 'That is more than {amount}', { amount:money(whole, currency) })); return false; }
            if (credit && !used.length) { say(host, t('amount_needed', 'Enter the amount')); return false; }
            return attempt(host, async () => {
              if (credit) for (const one of used) { await pay().credits.apply(ctx.orgId, stored(record), { invoice_id:stored(one.row), amount_cents:one.cents }); inputs.get(one.row.id).value = ''; }
              else await pay().payments.reallocate(ctx.orgId, stored(record), { allocations:used.flatMap(({ row, cents }) => spread(cents, core.typeOf(row) === 'invoice' ? billed.get(row.id) || [] : [stored(row)], obligations)) });
              core.toast(t('applied_toast', 'Applied'));
              return { open:record.id };
            });
          },
          dirty:() => touched, destroy(){ host.removeEventListener('input', onInput); host.removeEventListener('focusin', onFocus); }
        };
      });
    }
  });
  /** An invoice's share over the scheduled payments it bills: what is open on each first, then what this payment had paid before. */
  function spread(cents, ids, obligations){
    const parts = new Map();
    let left = cents;
    const own = obligations.filter((one) => ids.includes(clean(one.id)));
    for (const roomOf of [(one) => num(one.amount_cents) - num(one.allocated_cents), (one) => num(one.allocated_cents)]) for (const one of own) {
      const take = Math.min(left, Math.max(0, roomOf(one)));
      if (take) { parts.set(one.id, (parts.get(one.id) || 0) + take); left -= take; }
    }
    if (left > 0) throw new Error(t('cannot_apply', 'This invoice cannot take that amount'));
    return [...parts].map(([obligation_id, amount_cents]) => ({ obligation_id, amount_cents }));
  }

  // ---- Statement -------------------------------------------------------------------------------------------

  const PERIODS = {
    month:() => t('period_month', 'This month'), quarter:() => t('last_three_months', 'Last 3 months'), year:() => t('period_year', 'This year'), all:() => t('period_all', 'Everything'), dates:() => t('period_dates', 'Dates')
  };
  const periodOf = (id) => { const day = today(); return { month:{ from:`${day.slice(0, 7)}-01`, through:day }, quarter:{ from:addDays(day, -90), through:day }, year:{ from:`${day.slice(0, 4)}-01-01`, through:day }, all:{ from:'', through:day } }[id] || null; };
  core.defineForm('statement', {
    title:() => t('statement', 'Statement'), icon:'fa-file-lines', action:'new.statement', submitLabel:() => t('send', 'Send'),
    mount(host, ctx, params, controls){
      const F = fields(), given = clean(params.project_id || obj(obj(params.record).project).id), request = F.requestId();
      let turn = 0, timer = 0, gone = false, typedTo = false;
      const both = async (words) => arr(obj(await window.PlatformAPI.search.projectsAndContacts(ctx.orgId, { ...(words ? { query:words } : {}), types:'contacts,projects', limit:10 })).results).map((one) => ({ id:`${/contact/.test(clean(one.type)) ? 'contact' : 'project'}:${clean(one.id)}`, name:clean(one.title), under:clean(one.subtitle) }));
      host.innerHTML = `${given ? '' : '<div data-f="who"></div>'}<div data-f="period"></div><div class="fms-folded" data-dates><div><div class="fms-row fmi-pad"><div data-f="from"></div><div data-f="through"></div></div></div></div><div data-statement></div>
        <div class="fms-folded" data-mail><div><div class="fmo-more"><div data-f="to"></div><div data-f="message"></div></div></div></div>${PROBLEM}`;
      const sheet = F.sheet(host, { fields:{
        who:F.picker({ label:t('customer_or_project', 'Customer or project'), icon:'fa-user', search:both }), period:F.choice({ label:t('period', 'Period'), value:'quarter', options:Object.entries(PERIODS).map(([value, word]) => ({ value, label:word() })) }),
        from:F.date({ label:t('from', 'From'), value:periodOf('quarter').from }), through:F.date({ label:t('through', 'To'), value:today() }), to:F.email({ label:t('to', 'To') }), message:messageField()
      }, onChange(name, value){
        if (name === 'to') typedTo = true;
        if (['to', 'message'].includes(name)) return;
        if (name === 'period') { const days = periodOf(value); if (days) { sheet.set('from', days.from); sheet.set('through', days.through); } host.querySelector('[data-dates]').classList.toggle('open', !days); }
        clearTimeout(timer); timer = setTimeout(show, 120);
      } });
      const query = () => { const [type, id] = given ? ['project', given] : clean(obj(sheet.get('who')).id).split(':'); return id ? { [`${type}_id`]:id, from:sheet.get('from'), through:sheet.get('through') } : null; };
      async function show(){
        const mine = turn += 1, place = host.querySelector('[data-statement]'), asked = query(), mail = host.querySelector('[data-mail]');
        if (!asked) { place.innerHTML = ''; mail.classList.remove('open'); controls.submit({ hidden:true }); return; }
        if (!place.firstChild) place.innerHTML = ui.skeleton(4, { lead:false });
        try {
          const statement = obj((await pay().statements.get(ctx.orgId, asked)).statement);
          if (gone || mine !== turn) return;
          const lines = arr(statement.lines), opening = num(statement.opening_balance_cents);
          ui.patch(place, `<div class="fmi-statement"><div class="fmi-total"><span>${esc(t('balance_on', 'Balance {date}', { date:dateLabel(statement.through || asked.through) }))}</span><b class="fms-num">${esc(money(statement.closing_balance_cents))}</b>${ui.iconButton({ label:t('open_pdf', 'Open PDF'), icon:'fa-file-pdf', attrs:'data-pdf' })}</div>
            ${opening ? `<div class="fmi-row dim"><time></time><span><b>${esc(t('balance_before', 'Balance before'))}</b></span><b class="fms-num">${esc(money(opening))}</b></div>` : ''}
            ${lines.map((line, at) => `<div class="fmi-row" data-key="${esc(`${line.id}|${at}`)}"><time datetime="${esc(line.date)}">${esc(core.dateNear(line.date))}</time><span><b>${esc(line.label)}</b>${line.detail ? `<small>${esc(line.detail)}</small>` : ''}</span><b class="fms-num">${esc(num(line.credit_cents) ? core.minus(line.credit_cents) : money(line.charge_cents))}</b></div>`).join('')}
            ${lines.length || opening ? '' : `<div class="fmi-none">${esc(t('nothing_in_period', 'Nothing in this period'))}</div>`}</div>`);
          if (!typedTo) sheet.set('to', clean(obj(statement.customer).email));
          mail.classList.add('open'); controls.submit({ label:t('send', 'Send') });
        } catch (error) {
          if (gone || mine !== turn) return;
          place.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:clean(error?.message) || t('form_failed', 'This could not be opened'), retry:true }); mail.classList.remove('open'); controls.submit({ hidden:true });
        }
      }
      const onClick = (event) => { if (event.target.closest('[data-pdf]')) window.open(pay().statements.pdfUrl(ctx.orgId, query()), '_blank', 'noopener'); else if (event.target.closest('[data-act="retry"]')) void show(); };
      host.addEventListener('click', onClick);
      void show();
      // The panel takes the focus once this has been put in it.
      if (!given) setTimeout(() => { if (!gone) { sheet.focus('who'); void sheet.field('who').ask(); } });
      return {
        submit:() => (query() && goodEmail(sheet) ? attempt(host, async () => { const recipient = sheet.get('to'), message = sheet.get('message'); await pay().statements.email(ctx.orgId, { ...query(), recipient, ...(message ? { message } : {}), request_id:request }); core.toast(t('statement_sent', 'Statement sent'), recipient); return true; }) : false),
        dirty:() => typedTo || !!sheet.get('message'), destroy(){ gone = true; clearTimeout(timer); host.removeEventListener('click', onClick); sheet.destroy(); }
      };
    }
  });

  // ---- Payment schedule and autopay ------------------------------------------------------------------------

  core.defineForm('schedule', {
    title:() => t('payment_schedule', 'Payment schedule'), icon:'fa-calendar-days', action:'record.edit', submitLabel:() => t('save', 'Save'),
    mount(host, ctx, params, controls){
      return reading(host, controls, async () => {
        const record = await recordOf(ctx, params), projectId = clean(params.project_id) || clean(obj(obj(record).project).id), customer = await customerOf(ctx, projectId), ref = clean(customer.ref.id) || clean(customer.ref.contact_id) || clean(customer.ref.email);
        const [found, invoices, autopay, config] = await Promise.all([pay().projects.obligations(ctx.orgId, projectId), pay().invoices.list(ctx.orgId, projectId), pay().autopay.get(ctx.orgId, projectId).catch(() => ({})), ctx.can('record.charge') ? pay().intake.config(ctx.orgId, { contact_ref:ref, branch_id:clean(customer.project.branch_id) }).catch(() => null) : null]);
        const billed = new Set(arr(invoices.invoices).filter((one) => clean(one.status) !== 'void').flatMap((one) => arr(one.obligation_ids).map(clean)));
        return { record, projectId, customer, rows:arr(found.obligations).filter((one) => clean(one.status) !== 'void'), billed, autopay:autopay.autopay || null, saved:obj(config).ready === true ? arr(config.saved_methods) : [] };
      }, ({ record, projectId, customer, rows, billed, autopay, saved }) => {
        const F = fields(), was = new Map(rows.map((row) => [clean(row.id), { label:clean(row.label), due:clean(row.due_at).slice(0, 10) }])), change = (row) => !billed.has(clean(row.id)) && num(row.allocated_cents) === 0;
        const ruled = { on_signature:t('due_on_signature', 'On signing'), project_start:t('due_on_start', 'When work starts'), project_completion:t('due_on_completion', 'When work is done'), manual:t('due_later', 'No date yet') };
        const pays = autopay || saved.length;
        host.innerHTML = `<div class="fmi-schedule">${rows.map((row) => { const id = clean(row.id), paid = num(row.allocated_cents) >= num(row.amount_cents) && num(row.amount_cents) > 0; return `<div class="fmi-due" data-row="${esc(id)}">
              ${change(row) ? `<input class="fms-input" type="text" maxlength="200" value="${esc(row.label)}" aria-label="${esc(t('name', 'Name'))}" data-label>` : `<b>${esc(row.label)}</b>`}<b class="fms-num">${esc(money(row.amount_cents))}</b>
              ${change(row) ? `<input class="fms-input" type="date" value="${esc(clean(row.due_at).slice(0, 10))}" aria-label="${esc(t('col_due', 'Due'))}" data-due>` : `<small>${esc(row.due_at ? dateLabel(row.due_at) : '')}</small>`}
              ${ui.status(paid ? { label:t('state_paid', 'Paid'), tone:'ok' } : billed.has(id) ? { label:t('invoiced', 'Invoiced'), tone:'info' } : num(row.allocated_cents) ? { label:t('state_partial', 'Part paid'), tone:'info' } : { label:row.due_at ? t('state_scheduled', 'Scheduled') : ruled[clean(row.due_rule)] || ruled.manual, tone:'muted' })}</div>`; }).join('') || ui.state({ icon:'fa-calendar', title:t('no_schedule', 'No payment schedule') })}</div>
          ${pays ? `<section class="fmi-autopay"><label class="fms-switch"><span>${esc(t('autopay', 'Autopay'))}</span><input type="checkbox" role="switch" data-auto${autopay && autopay.status !== 'paused' ? ' checked' : ''}></label>${clean(obj(autopay).paused_reason) ? `<div class="fmf-warn">${ui.icon('fa-triangle-exclamation')}<span>${esc(autopay.paused_reason)}</span></div>` : ''}
            <div class="fms-folded" data-auto-more><div><div class="fmo-more"><div data-f="card"></div><div data-f="max"></div><label class="fmo-tick fmi-consent"><input type="checkbox" data-consent${clean(obj(obj(autopay).authorization).at) ? ' checked' : ''}><span><b>${esc(t('customer_agreed', 'The customer agreed to be charged automatically'))}</b></span></label></div></div></div></section>` : ''}${PROBLEM}`;
        const sheet = F.sheet(host, { fields:{
          card:F.select({ label:t('charged_to', 'Charged to'), value:clean(obj(autopay).saved_method_id) || clean(saved[0]?.id), options:[...saved.map((one) => ({ value:one.id, label:one.label })), ...(autopay && !saved.some((one) => one.id === autopay.saved_method_id) ? [{ value:autopay.saved_method_id, label:clean(autopay.method_label) || t('saved_method', 'Saved card') }] : [])] }),
          max:F.amount({ label:t('at_most_each', 'At most, each payment'), cents:obj(autopay).max_amount_cents ?? null, big:false })
        } });
        const auto = host.querySelector('[data-auto]'), consent = host.querySelector('[data-consent]');
        let touched = false, autoTouched = false;
        const show = () => host.querySelector('[data-auto-more]')?.classList.toggle('open', auto.checked), touch = (event) => { touched = true; if (event.target.closest('.fmi-autopay')) autoTouched = true; say(host); show(); };
        host.addEventListener('change', touch); host.addEventListener('input', touch); show();
        if (record) host.querySelector(`[data-row="${CSS.escape(stored(record))}"]`)?.scrollIntoView({ block:'nearest' });
        controls.submit({ label:t('save', 'Save'), hidden:!rows.some(change) && !pays });
        return {
          async submit(){
            const changed = rows.filter(change).map((row) => { const at = host.querySelector(`[data-row="${CSS.escape(clean(row.id))}"]`); return { id:clean(row.id), label:clean(at.querySelector('[data-label]').value), due:at.querySelector('[data-due]').value }; }).filter((row) => row.label !== was.get(row.id).label || row.due !== was.get(row.id).due);
            if (changed.some((row) => !row.label)) { say(host, t('name_needed', 'Enter a name for each payment')); return false; }
            if (auto?.checked && !consent.checked) { say(host, t('agreement_needed', 'The customer has to agree first')); consent.focus(); return false; }
            return attempt(host, async () => {
              for (const row of changed) { await pay().obligations.update(ctx.orgId, row.id, { ...(row.label !== was.get(row.id).label ? { label:row.label } : {}), ...(row.due !== was.get(row.id).due ? { due_date:row.due } : {}) }); was.set(row.id, { label:row.label, due:row.due }); }
              // Off keeps the card and the consent, so turning it on again is one press.
              if (autoTouched && (auto.checked || autopay)) await pay().autopay.update(ctx.orgId, projectId, !auto.checked ? { status:'paused' } : { saved_method_id:sheet.get('card'), contact_ref:customer.ref, max_amount_cents:sheet.get('max') || null, status:'active', customer_authorized:true });
              core.toast(t('saved', 'Saved'));
              return record ? { open:record.id } : true;
            });
          },
          dirty:() => touched, destroy(){ host.removeEventListener('change', touch); host.removeEventListener('input', touch); sheet.destroy(); }
        };
      });
    }
  });

  // ---- Answering a dispute ---------------------------------------------------------------------------------

  core.defineForm('respond', {
    title:() => t('answer_dispute', 'Answer the dispute'), icon:'fa-scale-balanced', action:'record.respond', submitLabel:() => t('submit', 'Submit'),
    mount(host, ctx, params, controls){
      return reading(host, controls, async () => {
        const record = await recordOf(ctx, params), [answer] = await Promise.all([pay().disputes.get(ctx.orgId, stored(record)), window.FirstMatePaymentsWidgets?.evidence ? null : core.library('payments-widgets/payments-widgets.js')]);
        return { record, dispute:obj(answer.dispute), widgets:window.FirstMatePaymentsWidgets };
      }, ({ record, dispute, widgets }) => {
        const F = fields(), { categories, common, docs } = widgets.evidence, before = obj(dispute.response), typed = { ...obj(before.evidence) };
        let files = arr(before.attachments).map((one) => ({ ...one })), evidence = null, reopened = false;
        host.innerHTML = `<div class="fmi-about">${ui.mark('fa-scale-balanced')}<span><b>${esc(clean(dispute.reason).replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase()) || core.recordTitle(record))}</b><small>${esc(record.due_date ? t('answer_by', 'Answer by {date}', { date:dateLabel(record.due_date) }) : '')}</small></span><b class="fms-num">${esc(money(record.amount_cents, record.currency))}</b></div>
          ${clean(before.staff_note) ? `<div class="fmf-warn">${ui.icon('fa-reply')}<span>${esc(before.staff_note)}</span></div>` : ''}
          <div data-f="decision"></div><div class="fms-folded" data-contest><div><div class="fmo-more"><div data-f="category"></div><div data-f="summary"></div><div class="fmi-rest" data-evidence></div><div class="fmi-kept" data-kept></div><div data-f="files"></div></div></div></div>${PROBLEM}`;
        const foot = host.closest('.fmf-form').querySelector('[data-foot]');
        foot.insertAdjacentHTML('afterbegin', ui.button({ label:t('save_draft', 'Save draft'), attrs:'data-save' }));
        const sheet = F.sheet(host, { fields:{
          decision:F.choice({ value:clean(before.decision) || 'contest', options:[{ value:'contest', label:t('contest', 'Contest it'), icon:'fa-gavel' }, { value:'accept', label:t('accept_it', 'Accept it'), icon:'fa-hand-holding-dollar' }] }),
          category:F.select({ label:t('customer_says', 'What the customer says'), value:clean(before.category) || widgets.categoryFor(dispute), options:categories.map((one) => ({ value:one.id, label:one.label() })) }),
          summary:F.note({ label:t('why_yours', 'Why the charge is right'), value:before.summary, lines:4 }), files:F.files({ area:controls.panel.el })
        }, onChange(name){ if (name === 'category') drawEvidence(); show(); } });
        const chosen = () => categories.find((one) => one.id === sheet.get('category')) || categories.at(-1);
        const keep = () => { if (evidence) Object.assign(typed, evidence.values()); };
        function drawEvidence(){
          keep(); evidence?.destroy();
          const slot = (one) => `<div data-f="${esc(one.key)}"></div>`, place = host.querySelector('[data-evidence]'), asks = [...chosen().fields, ...common];
          evidence = F.sheet(place, { html:`${chosen().fields.map(slot).join('')}${F.folded(t('more_evidence', 'More evidence'), common.map(slot).join(''), common.some((one) => clean(typed[one.key])))}`, fields:Object.fromEntries(asks.map((one) => [one.key, one.type === 'date' ? F.date({ label:one.label(), value:typed[one.key] }) : F.note({ label:one.label(), value:typed[one.key] })])), onChange:show });
          asks.forEach((one) => { place.querySelector(`[data-f="${one.key}"]`).dataset.fmTooltip = one.tip(); });
          host.querySelector('[data-f="files"] [data-add]')?.setAttribute('data-fm-tooltip', chosen().docs.map((id) => docs[id]?.()).filter(Boolean).join(', '));
        }
        const drawKept = () => { ui.patch(host.querySelector('[data-kept]'), files.map((one) => `<span data-key="${esc(one.media_id)}"><a href="${esc(pay().disputes.evidenceUrl(ctx.orgId, stored(record), one.media_id))}" target="_blank" rel="noopener">${ui.icon('fa-paperclip')}<span>${esc(clean(one.file_name) || clean(one.label))}</span></a>${ui.iconButton({ label:t('remove', 'Remove'), icon:'fa-xmark', attrs:`data-off-file="${esc(one.media_id)}"` })}</span>`).join('')); };
        function show(){
          const contest = sheet.get('decision') === 'contest';
          host.querySelector('[data-contest]').classList.toggle('open', contest);
          controls.submit({ label:contest ? t('submit_answer', 'Submit answer') : t('accept_dispute', 'Accept the dispute') });
        }
        /** What is typed, with its files uploaded: each once, also when the save after it fails. */
        async function write(action){
          keep();
          const id = stored(record);
          if (['submitted', 'filed'].includes(clean(before.status)) && !reopened) { await pay().disputes.respond(ctx.orgId, id, { action:'reopen' }); reopened = true; }
          for (const one of sheet.get('files').filter((file) => !file.sent)) {
            const { file } = await pay().disputes.attachFile(ctx.orgId, id, one.file);
            one.sent = true; files.push({ media_id:clean(file.media_id), file_name:one.file.name, label:one.file.name });
          }
          const asks = [...chosen().fields, ...common].map((one) => one.key);
          return pay().disputes.respond(ctx.orgId, id, { action, decision:sheet.get('decision'), category:chosen().id, summary:sheet.get('summary'), evidence:Object.fromEntries(asks.map((key) => [key, clean(typed[key])]).filter(([, value]) => value)), attachments:files.map((one) => ({ media_id:one.media_id, label:clean(one.label) || clean(one.file_name) })) });
        }
        const onClick = (event) => {
          const off = event.target.closest('[data-off-file]');
          if (off) { files = files.filter((one) => one.media_id !== off.dataset.offFile); drawKept(); }
        }, onSave = () => {
          void ctx.perform(() => attempt(host, async () => { await write('save'); core.toast(t('draft_saved', 'Draft saved')); controls.finish({ open:record.id }); return true; }), { root:host.closest('.fmf-form') });
        };
        // Its folds are its own sheet's: the one around it would close them again.
        host.querySelector('[data-evidence]').addEventListener('click', (event) => event.stopPropagation());
        host.addEventListener('click', onClick); foot.querySelector('[data-save]').addEventListener('click', onSave);
        drawEvidence(); drawKept(); show();
        return {
          async submit(){
            if (sheet.get('decision') === 'contest') {
              if (clean(sheet.get('summary')).length < 20) { sheet.error('summary', t('summary_needed', 'Say in a sentence or two why the charge is right')); sheet.focus('summary'); return false; }
            } else if (!(await ui.confirm(host.closest('.fmf-form').querySelector('[data-submit]'), { title:t('accept_dispute_ask', 'Accept it? The customer keeps {amount}.', { amount:money(record.amount_cents, record.currency) }), confirmLabel:t('accept_it_short', 'Accept'), tone:'danger' }))) return false;
            return attempt(host, async () => { await write('submit'); core.toast(t('answer_sent', 'Answer sent')); return { open:record.id }; });
          },
          dirty:() => sheet.dirty() || !!evidence?.dirty(), destroy(){ host.removeEventListener('click', onClick); evidence?.destroy(); sheet.destroy(); }
        };
      });
    }
  });
})();
