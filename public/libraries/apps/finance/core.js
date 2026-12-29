/* public/libraries/apps/finance/core.js
 *
 * What every Financials screen stands on (GP-750): the words and colours of a record, what each control needs, the data
 * all of them share, and the parts and forms the record types bring. The plumbing is app-screens.js. The contract every
 * file here follows is docs/architecture/financials-app.md. The company app and a project's tab are the same screens:
 * the project's have a project in their scope.
 */
(function(){
  'use strict';
  if (window.FirstMateFinance) return;
  const S = window.FirstMateScreens;
  if (!S) return;
  const { clean, obj, arr, num, esc, ui, perm, feature } = S;
  const REV = '20261229-gp750m';
  const SRC = String(document.currentScript?.src || '');
  const api = () => window.FinancialsAPI;

  // ---- What each control needs -----------------------------------------------------------------------------
  /*
   * Every control is here with what it needs and the published operation (or one per kind of record) that does the same for
   * the assistant; one without is a person's alone. The
   * server asks for the same permission. A record's own `can` says what its state allows; both must hold.
   */
  const READ = 'view_financials', WRITE = 'manage_project_billing', GIVE_BACK = 'refund_payments', COMPANY = 'manage_company_settings';
  const PROCESSING = 'flag:money.merchant_processing', QUICKBOOKS = 'flag:integrations.quickbooks';
  const ACTIONS = {
    'view':{ all:[READ], operation:'financials.records' },
    'view.jobs':{ all:[READ], operation:'financials.jobs' },
    'export':{ all:[READ], operation:'financials.export' },
    'settings':{ all:[COMPANY], operation:'financials.settings' },
    // New
    'new.invoice':{ all:[WRITE], operation:'payments.invoice.create' },
    'new.payment':{ all:[WRITE], operation:'payments.payment.record' },
    'new.bill':{ all:[WRITE], operation:'payments.bill.create' },
    'new.expense':{ all:[WRITE], operation:'payments.expense.create' },
    'new.receipt':{ all:[WRITE], operation:'receipts.file' },
    'new.statement':{ all:[WRITE], operation:'payments.statement.email' },
    'retainage.release':{ all:[WRITE], operation:'payments.retainage.release' },
    // On a record
    'record.edit':{ all:[WRITE], operation:['payments.invoice.update', 'payments.bill.update', 'payments.expense.update', 'payments.scheduled.update', 'payments.payment.update'] },
    'record.send':{ all:[WRITE], operation:'payments.invoice.send' },
    'record.remind':{ all:[WRITE], operation:'payments.invoices.remind' },
    'record.invoice':{ all:[WRITE], operation:'payments.invoice.create' },
    'record.record_payment':{ all:[WRITE], operation:'payments.payment.record' },
    'record.charge':{ all:[WRITE, PROCESSING] },
    'record.clear':{ all:[WRITE], operation:'payments.payment.clear' },
    'record.apply':{ all:[WRITE], operation:'payments.payment.reallocate' },
    'record.pay':{ all:[WRITE], operation:'payments.bill.pay' },
    'record.review':{ all:[WRITE], operation:['receipts.receipt.update', 'receipts.receipt.categorize'] },
    'record.take_back':{ all:[WRITE], operation:'payments.bill.payment.undo' },
    'record.move':{ all:[WRITE], operation:['receipts.receipt.assignProject', 'payments.expense.update', 'payments.bill.update', 'payments.payment.move'] },
    // Paying someone back is decided by a person: the assistant shows the receipt and has no action for it.
    'record.reimburse_approve':{ all:[WRITE] },
    'record.reimburse_ask':{ all:[WRITE] },
    'record.reimburse_decline':{ all:[WRITE] },
    'record.reimburse_paid':{ all:[WRITE] },
    'record.refund':{ all:[GIVE_BACK], operation:'payments.payment.refund' },
    'record.credit':{ all:[GIVE_BACK], operation:'payments.credit.create' },
    'record.void':{ all:[WRITE], operation:['payments.invoice.void', 'payments.bill.void', 'payments.expense.void', 'payments.payment.void', 'payments.credit.void'] },
    'record.respond':{ all:[COMPANY, PROCESSING], operation:'payments.dispute.respond' },
    'record.hold':{ all:[WRITE], operation:'payments.invoice.hold' },
    'record.unhold':{ all:[WRITE], operation:'payments.invoice.hold' },
    'record.unclear':{ all:[WRITE], operation:'payments.payment.unclear' },
    // What the customer says about their loan (docs/architecture/financing.md). It is never money received.
    'record.funded':{ all:[WRITE], operation:'financing.record.funded' },
    'record.close':{ all:[WRITE], operation:'financing.record.close' },
    'record.reopen':{ all:[WRITE], operation:'financing.record.reopen' },
    'settings.financing':{ all:[COMPANY], operation:'financing.settings.save' },
    'record.quickbooks_retry':{ all:[COMPANY, QUICKBOOKS], operation:'quickbooks.records.retry' },
    'record.download':{ all:[READ] },
    'remind.all':{ all:[WRITE], operation:'payments.invoices.remind' },
    'invoice.all':{ all:[WRITE], operation:'payments.invoices.batch.send' },
    'accept.all':{ all:[WRITE], operation:'receipts.receipt.categorize' }
  };
  const flagHolds = Object.fromEntries([PROCESSING, QUICKBOOKS].map((key) => [key, () => feature(key.slice(5))]));

  // ---- Data ------------------------------------------------------------------------------------------------

  const PAGE = 100;
  /** The parts of a question the server knows; what is empty is left out, so one question has one name. */
  const queryName = (resource, query = {}) => {
    const entries = Object.entries(obj(query)).map(([key, value]) => [key, Array.isArray(value) ? value.join(',') : clean(value)]).filter(([, value]) => value).sort();
    return entries.length ? `${resource}?${new URLSearchParams(entries)}` : resource;
  };
  const wide = ({ pages, ...rest }) => rest;
  const RESOURCES = {
    /** `pages` is how far down the list someone has gone: that many pages as one answer. */
    records:async ({ orgId, args }) => {
      const pages = Math.max(1, num(args.pages)), found = new Map();
      let answer = null, cursor = '';
      for (let at = 0; at < pages; at += 1) {
        const page = await api().records(orgId, { limit:PAGE, ...wide(args), cursor });
        arr(page.records).forEach((record) => found.set(record.id, record));
        answer = answer || page; cursor = clean(page.next_cursor);
        if (!cursor) break;
      }
      return { ...answer, records:[...found.values()], next_cursor:cursor || null };
    },
    record:({ orgId, args }) => api().record(orgId, args.id),
    summary:({ orgId, args }) => api().summary(orgId, args),
    attention:({ orgId, args }) => api().attention(orgId, args),
    jobs:async ({ orgId, args }) => {
      const pages = Math.max(1, num(args.pages)), items = [];
      let answer = null, cursor = '';
      for (let at = 0; at < pages; at += 1) {
        const page = await api().jobs(orgId, { limit:PAGE, ...wide(args), cursor });
        items.push(...arr(page.items)); answer = answer || page; cursor = clean(page.next_cursor);
        if (!cursor) break;
      }
      return { ...answer, items, next_cursor:cursor || null };
    },
    cashflow:({ orgId, args }) => api().cashFlow(orgId, args),
    /** The branches this person may see (docs/architecture/branches.md); nothing for a company with one. */
    branches:async ({ orgId }) => { const result = await window.PlatformAPI?.publication?.read?.(orgId, { provider:'organization-branches', export:'structure', target:{ scope:'organization', organizationId:orgId } }); return result?.status === 'ready' ? obj(result.value) : {}; },
    /** How each list is shown (config library kind collection_view), by id. */
    views:() => fetch(new URL('/v1/config-library/read/collection_view', location.href)).then((response) => (response.ok ? response.json() : { entries:[] })).then((body) => Object.fromEntries(arr(body?.entries).filter((entry) => /^finance\./.test(clean(entry.id))).map((entry) => [entry.id, entry.data])))
  };

  // ---- Words and colours -----------------------------------------------------------------------------------

  let core = null;
  const t = (key, fallback, values) => core.t(key, fallback, values);

  /** Each kind of record: its icon, its direction and its word. */
  const TYPES = {
    invoice:{ icon:'fa-file-invoice-dollar', file:'in', word:() => t('type_invoice', 'Invoice') },
    scheduled:{ icon:'fa-calendar-day', file:'in', word:() => t('type_scheduled', 'Scheduled payment') },
    payment:{ icon:'fa-arrow-down', file:'in', word:() => t('type_payment', 'Payment') },
    refund:{ icon:'fa-rotate-left', file:'in', word:() => t('type_refund', 'Refund') },
    credit:{ icon:'fa-tag', file:'in', word:() => t('type_credit', 'Credit') },
    payout:{ icon:'fa-building-columns', file:'in', word:() => t('type_payout', 'Payout') },
    dispute:{ icon:'fa-scale-balanced', file:'in', word:() => t('type_dispute', 'Dispute') },
    // A customer's loan: what they borrow is theirs, so nobody is shown an amount. Its own words where the shared ones say something else.
    financing:{ icon:'fa-hand-holding-dollar', file:'in', unpriced:true, word:() => t('type_financing', 'Financing'), states:{ opened:['muted', () => t('state_opened', 'Opened')], void:['muted', () => t('state_put_away', 'Put away')] } },
    bill:{ icon:'fa-file-lines', file:'out', word:() => t('type_bill', 'Bill') },
    expense:{ icon:'fa-arrow-up', file:'out', word:() => t('type_expense', 'Expense') },
    // Beside its fields the picture is as large as there is room for (record.js).
    receipt:{ icon:'fa-receipt', file:'out', wide:860, word:() => t('type_receipt', 'Receipt') }
  };
  const typeOf = (record) => clean(obj(record).type) || clean(typeof record === 'string' ? record : obj(record).id).split(':')[0];
  /** 'invoice:inv_1' is inv_1 to the payments API. */
  const storedId = (record) => clean(typeof record === 'string' ? record : obj(record).id).replace(/^[a-z]+:/, '');
  const typeWord = (type) => TYPES[type]?.word() || '';

  /* A state's word and colour. Colour means one thing: green is settled, amber needs doing soon, red is wrong or late,
     blue is on its way, grey is neither. Red is never for ordinary money going out. */
  const STATES = {
    draft:['muted', () => t('state_draft', 'Draft')], upcoming:['muted', () => t('state_upcoming', 'Upcoming')], ready:['warn', () => t('state_ready', 'Ready to invoice')],
    due:['info', () => t('state_due', 'Due')], partial:['info', () => t('state_partial', 'Part paid')], overdue:['danger', () => t('state_overdue', 'Overdue')], paid:['ok', () => t('state_paid', 'Paid')], void:['muted', () => t('state_void', 'Void')],
    pending:['info', () => t('state_pending', 'Pending')], received:['ok', () => t('state_received', 'Received')], cleared:['ok', () => t('state_cleared', 'Cleared')],
    refunded:['muted', () => t('state_refunded', 'Refunded')], part_refunded:['muted', () => t('state_part_refunded', 'Part refunded')], failed:['danger', () => t('state_failed', 'Failed')],
    done:['ok', () => t('state_done', 'Done')], applied:['ok', () => t('state_applied', 'Applied')], open:['info', () => t('state_open', 'Open')],
    on_the_way:['info', () => t('state_on_the_way', 'On the way')], arrived:['ok', () => t('state_arrived', 'In the bank')],
    needs_response:['danger', () => t('state_needs_response', 'Needs a response')], won:['ok', () => t('state_won', 'Won')], lost:['muted', () => t('state_lost', 'Lost')],
    planned:['muted', () => t('state_planned', 'Planned')], reading:['info', () => t('state_reading', 'Reading')], review:['warn', () => t('state_review', 'To review')],
    submitted:['info', () => t('state_submitted', 'Applied')], funded:['info', () => t('state_funded', 'Funded')], check:['warn', () => t('state_check', 'To check')]
  };
  function stateOf(record){
    const [tone, word] = TYPES[typeOf(record)]?.states?.[obj(record).state] || STATES[obj(record).state] || ['neutral', () => clean(obj(record).state)];
    const late = num(obj(record).days_late);
    if (obj(record).state === 'overdue' && late) return { tone, label:late === 1 ? t('late_one', '1 day late') : t('late_days', '{count} days late', { count:late }) };
    return { tone, label:word() };
  }
  /** The state, and a bell on what the customer was reminded of: its words say when. */
  /** Whether it is in QuickBooks. `open` makes the mark lead to it there. */
  function quickbooksMark(record, { open = false } = {}){
    const sync = record.quickbooks;
    if (!sync) return '';
    const word = sync.state === 'failed' ? clean(sync.message) || t('qb_failed', 'QuickBooks did not take it') : sync.state === 'waiting' ? t('qb_waiting', 'Waiting for QuickBooks') : t('qb_sent', 'In QuickBooks'), url = open && /^https:\/\//.test(clean(sync.url)) ? clean(sync.url) : '';
    return `<${url ? `a href="${esc(url)}" target="_blank" rel="noopener"` : 'span role="img"'} class="fmf-qb ${esc(sync.state)}"${S.tip(word)} aria-label="${esc(word)}">qb</${url ? 'a' : 'span'}>`;
  }
  const stateMark = (record) => { const on = clean(record.reminded_on), state = ui.status(stateOf(record)); return !on ? state : `<span class="fmf-state">${state}<i class="fas fa-bell fmf-reminded${on === today() ? ' now' : ''}"${S.tip(on === today() ? t('reminded_today', 'Reminded today') : t('reminded_on', 'Reminded {date}', { date:S.dateNear(on) }))}></i></span>`; };
  const METHODS = {
    card:() => t('method_card', 'Card'), ach:() => t('method_ach', 'Bank transfer'), bank:() => t('method_ach', 'Bank transfer'), check:() => t('method_check', 'Check'), cash:() => t('method_cash', 'Cash'),
    financing:() => t('method_financing', 'Financing'), wire:() => t('method_wire', 'Wire'), other:() => t('method_other', 'Other')
  };
  const methodWord = (method) => METHODS[clean(method).toLowerCase()]?.() || clean(method).replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase());

  /** What a record is called: who it is with, and what it is. */
  const partyName = (record) => clean(obj(obj(record).party).name);
  const recordTitle = (record) => clean(record.title) || [typeWord(typeOf(record)), clean(record.number)].filter(Boolean).join(' ');
  const recordName = (record) => partyName(record) || recordTitle(record);
  /** The line under the name: what it is, when the name says who it is with. */
  const recordUnder = (record) => { const party = partyName(record), title = recordTitle(record); return !party ? '' : title === party ? [typeWord(typeOf(record)), clean(record.number)].filter(Boolean).join(' ') : title; };
  const amount = (record, cents = record.amount_cents) => (TYPES[typeOf(record)]?.unpriced ? '' : S.money(cents, record.currency));
  /** What a record comes to: what is still open of an invoice, a scheduled payment or a bill, the whole of everything else. */
  const LEADS = new Set(['invoice', 'scheduled', 'bill']);
  const leads = (record) => (LEADS.has(typeOf(record)) && num(record.open_cents) ? num(record.open_cents) : num(record.amount_cents));
  /** A record's mark in a list: its icon, on its state's colour only when the state asks for something. */
  const recordMark = (record) => { const { tone } = stateOf(record); return ui.mark(TYPES[typeOf(record)]?.icon || 'fa-circle', ['danger', 'warn'].includes(tone) ? tone : 'neutral'); };

  // ---- Parts and forms -------------------------------------------------------------------------------------
  /*
   * A record type's part (records-in.js, records-out.js): what its panel says and what can be done with it.
   *   { icon, title(record), actions(record, ctx): [{ id, label, icon, tone, primary }], body(detail, ctx, markup): html,
   *     facts?(detail, ctx, markup): [markup.fact(…)], more label-and-value lines beside the date and method,
   *     run(actionId, detail, ctx, anchor), mount?(host, detail, ctx, redraw): { update?(detail), destroy } }
   *   An action's `needs` is the word in the record's `can` when it is not its id. `hides`: ['files'] leaves a shared
   *   section out; an action with `more` is always under ⋯; `whole` leaves them all out: the part draws the panel itself and keeps it with `update`.
   * A form (forms-in.js, forms-out.js):
   *   { title(params), icon, action, submitLabel(params), width, mount(body, ctx, params, panel): { submit(): result|null, dirty(), destroy() } }
   */
  const parts = new Map(), forms = new Map();
  const definePart = (type, part) => parts.set(type, part);
  const defineForm = (id, form) => forms.set(id, form);
  /** A read only some parts and forms need: `read({ orgId, args })`, watched and asked by name like the others. */
  const defineResource = (name, read) => { RESOURCES[name] = read; };
  /** A shared library one form needs, loaded when it is first opened: core.library('payment-intake/payment-intake.js'). */
  const library = (path) => core.loadFile(new URL(`../../${path}`, SRC).href);
  const FORM_FILES = { invoice:'forms-in.js', payment:'forms-in.js', payment_edit:'forms-in.js', schedule:'forms-in.js', credit:'forms-in.js', refund:'forms-in.js', statement:'forms-in.js', send:'forms-in.js', apply:'forms-in.js', respond:'forms-in.js', remind:'forms-in.js', invoice_many:'forms-in.js', bill:'forms-out.js', expense:'forms-out.js', receipt:'forms-out.js', receipt_many:'forms-out.js', pay_bill:'forms-out.js' };
  /* What a file stands on, asked for with it: they meet when something is mounted, so the order they arrive in is free. */
  const WITH = { 'records-out.js':['fields.js', 'picture.js'], 'forms-in.js':['fields.js'], 'forms-out.js':['fields.js', 'picture.js', 'records-out.js'] };
  const loadWith = (file) => Promise.all([...(WITH[file] || []), file].map((one) => core.load(one)));
  async function partOf(type){ if (!parts.has(type)) await loadWith(TYPES[type]?.file === 'out' ? 'records-out.js' : 'records-in.js'); return parts.get(type) || null; }
  async function formOf(id){ if (!forms.has(id) && FORM_FILES[id]) await loadWith(FORM_FILES[id]); return forms.get(id) || null; }

  /** The choices a collection has, in order, without those the company does not use. What few companies use waits until it is known that this one does. */
  const RARE = new Set(['financing']);
  function choicesOf(views, collection, used){
    return Object.entries(obj(views)).filter(([id, view]) => id.startsWith(`${collection}.`) && view && (!view.used || (RARE.has(view.used) ? obj(used)[view.used] === true : obj(used)[view.used] !== false)))
      .map(([id, view]) => ({ id:id.slice(collection.length + 1), key:id, ...view })).sort((a, b) => num(a.order) - num(b.order));
  }

  /** The choices as one strip, and as one button with a menu where they do not fit (finance.css). `few`: short enough for a phone's width and a half. */
  function choiceStrip(all, now, count = () => 0, { few = false } = {}){
    if (all.length < 2) return '';
    return `<div class="fmf-choices${few ? ' few' : ''}">${ui.segments(all.map((view) => ({ id:view.id, label:clean(view.title), count:count(view) })), now.id, { attr:'data-choice', label:t('views', 'Views') })}</div>
        <button type="button" class="fms-btn fmf-choice-menu${few ? ' few' : ''}" data-choice-menu aria-haspopup="menu"><span>${esc(clean(now.title))}</span>${count(now) ? `<b class="fms-count">${esc(count(now))}</b>` : ''}<i class="fas fa-chevron-down" aria-hidden="true"></i></button>`;
  }

  /** On, and known to be: `feature` says yes until the flags are read, which is wrong for what most companies do not have. */
  const turnedOn = (key) => obj(obj((window.Portal?.capabilities || window.PlatformAPI?.capabilities)?.current?.()).effective_by_key)[key] === true;
  /* A dashboard tile with no room for a panel: what is pressed there opens in Financials, or in its project. */
  const small = (ctx) => !!ctx.params.tile && (ctx.area().clientWidth < 420 || ctx.area().clientHeight < 340) && !!window.Portal?.navigation?.navigate;
  function elsewhere(ctx, { record = '', form = '' }){
    const project = clean(ctx.scope.project_id), out = record ? TYPES[typeOf(record)]?.file === 'out' : FORM_FILES[form] === 'forms-out.js';
    window.Portal.navigation.navigate({ ...(project ? { project, projectTab:'money' } : { tab:'financials', financeView:out ? 'out' : 'in' }), financeList:null, financeRecord:record || null, financeNew:form || null }, { source:'financials' });
  }
  /** Whether this person may do it, and the record's state allows it. */
  const canDo = (ctx, id, record) => !!ACTIONS[`record.${id}`] && ctx.can(`record.${id}`) && arr(record?.can).includes(id);

  core = S.create({
    id:'finance', src:SRC, rev:REV, css:'finance.css',
    files:{ list:'list.js', one:'one.js', overview:'overview.js', jobs:'jobs.js', profit:'profit.js', attention:'attention.js', cash:'chart.js', cash_items:'chart.js', export:'export.js', settings:'settings.js' },
    actions:ACTIONS, holds:flagHolds, resources:RESOURCES, steady:['views', 'branches'],
    updated:'fm:payments:updated', realtime:['published.financials'],
    /*
     * What every screen can open. In the app and in a project's tab it goes through the route, so Back, a link and the
     * assistant open the same thing; in a widget or beside the assistant it opens in the screen itself.
     */
    context:(ctx) => ({
      get projectId(){ return clean(ctx.scope.project_id); },
      openRecord(id, params = {}){ if (ctx.routed) ctx.go({ record:id, params }); else if (small(ctx)) elsewhere(ctx, { record:id }); else void showRecord(ctx, id, params); },
      // `pressed`: someone asked for it just now, not a page that was opened again. The receipt form's camera opens on that.
      openNew(id, given = {}){ const params = { ...given, pressed:true }; if (ctx.routed) ctx.go({ form:id, params }); else if (small(ctx)) elsewhere(ctx, { form:id, record:clean(given.record_id || obj(given.record).id) }); else void showForm(ctx, id, params); },
      /** Runs one of a record's actions from a row or the panel. `detail` is optional: a row has only the record. */
      async act(id, record, anchor, detail = null){
        const part = await partOf(typeOf(record));
        if (!part) return null;
        return part.run(id, detail || { record }, ctx, anchor);
      },
      canDo:(id, record) => canDo(ctx, id, record)
    })
  });

  async function showRecord(ctx, id, params){ await core.load('record.js'); return window.FirstMateFinance.record.open(ctx, id, params); }
  /*
   * What went wrong with the whole of a form, over its button, where it is seen whatever the form is scrolled to.
   * Answers false when that form shows no button (the caller says it in the form instead). '' takes it away.
   */
  function sayInForm(host, text = ''){
    const foot = host.closest('.fmf-form')?.querySelector('[data-foot]');
    if (!foot) return false;
    let line = foot.querySelector('[data-problem]');
    if (foot.hidden) { line?.remove(); return false; }
    if (!text) { line?.remove(); return true; }
    if (!line) { line = document.createElement('div'); line.className = 'fmi-problem'; line.dataset.problem = ''; line.setAttribute('role', 'alert'); foot.prepend(line); }
    line.textContent = text;
    return true;
  }
  async function showForm(ctx, id, params){ await core.load('record.js'); return window.FirstMateFinance.record.openForm(ctx, id, params); }

  /** Runs a published action of the company: the same one the assistant has. Resolves with { value }. */
  const operate = (action, orgId, input = {}) => window.PlatformAPI.publication.invoke(orgId, action, { scope:'organization', organizationId:orgId }, input, { idempotencyKey:`${action}:${Date.now().toString(36)}${Math.random().toString(36).slice(2)}` });

  /** Tells every screen, here and in the project windows, that money changed: the same event a payment sends. */
  const changed = () => window.dispatchEvent(new Event('fm:payments:updated'));

  /** Goes to one of the lists; on a dashboard or beside the assistant it is in the app. */
  const goList = (ctx, view, list = '') => (ctx.routed ? ctx.go({ view, list }) : window.Portal?.navigation?.navigate?.({ tab:'financials', financeView:view, financeList:list || null }, { source:'financials' }));

  /** Today where the company works, YYYY-MM-DD (the server's last word on it). */
  const today = () => window.FinancialsAPI?.today?.() || S.dayKey();

  Object.assign(core, S, { choicesOf, choiceStrip,
    t:core.t, store:core.store, perform:core.perform, REV,
    ACTIONS, TYPES, STATES, queryName, typeOf, storedId, typeWord, stateOf, stateMark, quickbooksMark, methodWord, turnedOn, partyName, recordTitle, recordUnder, recordName, recordMark, amount, leads, canDo,
    definePart, defineForm, defineResource, library, partOf, formOf, showRecord, showForm, sayInForm, operate, changed, goList, today, create:undefined
  });
  window.FirstMateFinance = core;
})();
