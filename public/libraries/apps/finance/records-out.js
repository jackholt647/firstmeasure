/* public/libraries/apps/finance/records-out.js
 *
 * The parts of money going out (docs/architecture/financials-app.md): bill, expense and receipt (GP-761), and what
 * their forms share (core.out): every call they make, what a cost can be filed under, what a receipt still needs.
 * A receipt's panel is its own whole: the picture large, what was read beside it, corrected in place and accepted; the
 * next one that waits slides in.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, obj, arr, num, esc, ui, money, dateNear, dateLabel, queryName } = core;
  const api = () => window.PaymentsAPI;
  const enc = encodeURIComponent;
  /** 'bill:pay_1' is pay_1 to the payments API. */
  const stored = (record) => clean(typeof record === 'string' ? record : obj(record).id).replace(/^[a-z]+:/, '');
  const org = (ctx, path) => `/organizations/${enc(ctx.orgId || ctx)}${path}`;
  const send = (ctx, path, body = {}, method = 'POST') => api().request(org(ctx, path), { method, body });

  // ---- What the payments API is asked ----------------------------------------------------------------------

  core.defineResource('bill', ({ orgId, args }) => api().request(org(orgId, `/bills/${enc(args.id)}`)).then((answer) => answer.bill));
  core.defineResource('expense', ({ orgId, args }) => api().request(org(orgId, `/expenses/${enc(args.id)}`)).then((answer) => answer.expense));
  core.defineResource('receipt', ({ orgId, args }) => api().receipts.get(orgId, args.id).then((answer) => answer.receipt));
  core.defineResource('costs', ({ orgId, args }) => api().projects.expenses(orgId, args.id).then((answer) => obj(answer.expense_summary)));

  core.defineResource('cost_settings', ({ orgId }) => api().request(org(orgId, '/cost-settings')));

  const readFile = (file) => new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(clean(reader.result)); reader.onerror = () => reject(new Error(t('file_unreadable', 'This file could not be read'))); reader.readAsDataURL(file); });
  /** `kind` is bill or expense: the two are kept the same way. */
  const calls = {
    create:(ctx, kind, body) => send(ctx, `/${kind}s`, body).then((answer) => answer[kind]),
    update:(ctx, kind, id, body) => send(ctx, `/${kind}s/${enc(id)}`, body, 'PATCH').then((answer) => answer[kind]),
    discard:(ctx, kind, id) => send(ctx, `/${kind}s/${enc(id)}/void`),
    async attach(ctx, kind, id, file){ return send(ctx, `/${kind}s/${enc(id)}/attachments`, { file_name:file.name || 'file', content_type:file.type || (/\.pdf$/i.test(file.name) ? 'application/pdf' : 'image/jpeg'), data_base64:await readFile(file) }); },
    detach:(ctx, kind, id, file) => send(ctx, `/${kind}s/${enc(id)}/attachments/${enc(file)}`, {}, 'DELETE'),
    pay:(ctx, id, body) => send(ctx, `/bills/${enc(id)}/payments`, body),
    takeBack:(ctx, id, payment) => send(ctx, `/bills/${enc(id)}/payments/${enc(payment)}/void`),
    upload:(ctx, file, key, project = '') => (project ? api().receipts.upload(ctx.orgId, project, file, { idempotency_key:key }) : api().receipts.uploadFor(ctx.orgId, file, { idempotency_key:key })).then((answer) => answer.receipt),
    correct:(ctx, id, body) => api().receipts.update(ctx.orgId, id, body).then((answer) => answer.receipt),
    place:(ctx, id, project) => api().receipts.assign(ctx.orgId, id, project).then((answer) => answer.receipt),
    accept:(ctx, id, body) => api().receipts.apply(ctx.orgId, id, body).then((answer) => answer.receipt),
    readAgain:(ctx, id) => api().receipts.extract(ctx.orgId, id).then((answer) => answer.receipt),
    discardReceipt:(ctx, id) => api().receipts.remove(ctx.orgId, id),
    reimburse:(ctx, id, body) => api().reimbursements.action(ctx.orgId, id, body),
    quickbooks:(ctx, record) => api().request(new URL(`/v1/integrations/organizations/${enc(ctx.orgId)}/quickbooks/records/${enc(core.typeOf(record))}/${enc(stored(record))}/retry`, location.href).href, { method:'POST', body:{} })
  };

  // ---- What a cost is filed under --------------------------------------------------------------------------
  /*
   * One field, everywhere: the project's own lists first (a material order, a crew's work order), with what each should
   * cost, then the company's categories. Filing a bill or a receipt under the list it pays for is what keeps that cost
   * from counting twice, so a list that costs exactly this is offered as the answer.
   */
  const CATEGORY = 'expense_category:', CATEGORY_OF = { material:'material_order', labor:'labor' };
  const settingsName = queryName('cost_settings');
  const settingsOf = (ctx) => obj(ctx.data.get(settingsName));
  const categoriesOf = (ctx) => arr(settingsOf(ctx).categories).filter((one) => !one.hidden && one.id !== 'reimbursement').map((one) => ({ key:`${CATEGORY}${one.id}`, label:clean(one.label), cents:0, type:'' }));
  const costsName = (project) => (project ? queryName('costs', { id:project }) : '');
  function costOptions(ctx, project){
    const summary = obj(project && ctx.data.get(costsName(project)));
    // What the project works out by itself (pay, commissions) takes no paper; an expense is only for the receipt that is its own.
    const lists = arr(summary.targets).filter((one) => one.receipt_attribution_enabled !== false && one.actual_override_enabled !== false).map((one) => { const expense = clean(one.source_type) === 'supplemental_expense'; return { key:clean(one.target_key), label:clean(one.title), cents:expense ? num(one.actual_override_cents) || num(one.projected_cents) : num(one.projected_cents), type:clean(one.resource_type), list:true, expense }; });
    const own = arr(summary.category_targets).filter((one) => !obj(one.metadata).hidden && !one.hidden && clean(one.target_key) !== `${CATEGORY}reimbursement`).map((one) => ({ key:clean(one.target_key), label:clean(one.title), cents:0, type:clean(one.resource_type) }));
    return [...lists, ...(own.length ? own : categoriesOf(ctx))].filter((one) => one.key && one.label);
  }
  /** The keys as a bill or an expense keeps them: one category, and the lists it pays for. */
  function filedUnder(ctx, project, keys){
    const category = keys.find((key) => key.startsWith(CATEGORY)), list = costOptions(ctx, project).find((one) => one.list && keys.includes(one.key));
    return { category:category ? category.slice(CATEGORY.length) : list ? CATEGORY_OF[list.type] || 'other' : '', expense_target_keys:keys.filter((key) => !key.startsWith(CATEGORY)) };
  }
  const SHOWN = 5;
  /*
   * costs(ctx, { label, keys, project, cents, suggested, many }): the field. `many`: a receipt can be for several
   * things; a bill has one category or the lists it pays for. `about()` says what it is for has changed.
   */
  const costs = (ctx, { label = t('col_category', 'Category'), keys = [], project = '', cents = null, suggested = [], said = '', many = false } = {}) => (slot, tell) => {
    let about = { project, cents, suggested }, chosen = arr(keys), own = chosen.length > 0, extra = [], painted = '';
    const id = `fmo-c${Math.random().toString(36).slice(2, 8)}`;
    slot.innerHTML = `<span id="${id}">${esc(label)}</span><div class="fmo-chips" role="group" aria-labelledby="${id}"></div>`;
    const host = slot.querySelector('.fmo-chips');
    const names = () => [settingsName, ...(about.project ? [costsName(about.project)] : [])];
    const options = () => costOptions(ctx, about.project).filter((one) => !one.expense || chosen.includes(one.key) || (many && one.cents > 0 && one.cents === about.cents));
    const same = (one) => one.list && one.cents > 0 && one.cents === about.cents;
    const waiting = () => !!about.project && ctx.data.loading(costsName(about.project));
    /** The likely answer, until someone gives theirs. */
    function guess(all){
      if (own) return;
      // The assistant's own word for it: an id or a name.
      const named = said && all.find((one) => [one.key, one.label].some((word) => [clean(said), `${CATEGORY}${clean(said)}`].some((given) => clean(word).toLowerCase() === given.toLowerCase())));
      if (named) { chosen = [named.key]; return; }
      const known = arr(about.suggested).filter((key) => all.some((one) => one.key === key)), exact = all.filter(same);
      chosen = known.length ? known : exact.length === 1 ? [exact[0].key] : [];
    }
    function paint(){
      const all = options();
      guess(all);
      // What was chosen for another project is not on this one.
      if (!waiting() && all.length) chosen = chosen.filter((key) => all.some((one) => one.key === key));
      const first = [...all.filter(same), ...all.filter((one) => !same(one) && arr(about.suggested).includes(one.key))];
      const front = [...new Set([...first, ...all])].slice(0, all.length === SHOWN + 1 ? SHOWN + 1 : SHOWN), rest = all.filter((one) => !front.includes(one));
      const shown = [...front, ...rest.filter((one) => chosen.includes(one.key) || extra.includes(one.key))];
      const html = !all.length ? (waiting() ? '<i class="fms-wait" aria-hidden="true"></i>' : '') : `${shown.map((one) => `<button type="button" class="fms-chip" data-key="${esc(one.key)}" data-cost="${esc(one.key)}" aria-pressed="${chosen.includes(one.key)}"${same(one) ? core.tip(t('same_amount', 'Costs exactly this')) : ''}>${same(one) ? ui.icon('fa-link') : one.list ? ui.icon('fa-list-ul') : ''}<span>${esc(one.label)}</span>${one.list && one.cents ? `<small class="fms-num">${esc(money(one.cents))}</small>` : ''}</button>`).join('')}${shown.length < all.length ? `<button type="button" class="fms-chip fmo-more-chip" data-key="more" data-more-costs aria-haspopup="menu" aria-label="${esc(t('more', 'More'))}">${ui.icon('fa-ellipsis')}</button>` : ''}`;
      slot.hidden = !html;
      if (html !== painted) { painted = html; ui.patch(host, html); }
    }
    function toggle(key){
      const all = options(), one = all.find((entry) => entry.key === key), on = !chosen.includes(key);
      if (!one) return;
      own = true;
      const beside = many ? chosen : chosen.filter((other) => one.list && !other.startsWith(CATEGORY));
      chosen = on ? [...beside, key] : chosen.filter((other) => other !== key);
      paint(); tell();
    }
    slot.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-cost]');
      if (chip) { toggle(chip.dataset.cost); return; }
      const more = event.target.closest('[data-more-costs]');
      if (!more) return;
      // What is a chip already is not said twice. One is chosen, unless a receipt can be for several things.
      const all = options().filter((one) => ![...slot.querySelectorAll('[data-cost]')].some((chip) => chip.dataset.cost === one.key)), lists = all.filter((one) => one.list), rest = all.filter((one) => !one.list);
      const item = (one) => ({ id:one.key, label:one.label, ...(one.list ? { icon:'fa-list-ul' } : {}), hint:one.list && one.cents ? money(one.cents) : '', ...(many ? { checked:false } : {}) });
      ui.menu(more, { align:'start', label, ...(all.length > 9 ? { search:t('search', 'Search') } : {}), items:[...lists.map(item), ...(lists.length && rest.length ? [{ separator:true }] : []), ...rest.map(item)],
        onSelect(one, { setChecked }){ extra = [...extra, one.id]; toggle(one.id); all.forEach((entry) => setChecked(entry.key, chosen.includes(entry.key))); } });
    });
    const watch = ctx.data.watch(names(), paint);
    paint();
    return {
      get:() => [...chosen], set(next){ chosen = arr(next); own = true; paint(); },
      /** What it is for: { project, cents, suggested }, whichever changed. */
      about(next){ const moved = next.project !== undefined && next.project !== about.project; about = { ...about, ...next }; if (moved) { extra = []; if (chosen.some((key) => !key.startsWith(CATEGORY))) own = false; watch.use(names()); } paint(); },
      any:() => options().length > 0,
      focus:() => host.querySelector('button')?.focus(), destroy:() => watch.stop()
    };
  };

  // ---- What a receipt says and still needs -----------------------------------------------------------------

  const receiptOf = (receipt) => {
    const read = obj(receipt.extraction), said = obj(receipt.user_overrides);
    return { vendor:clean(said.vendor_name ?? read.vendor_name), cents:num(receipt.total_cents) || null, currency:clean(receipt.currency) || 'USD', date:clean(receipt.purchase_date).slice(0, 10), time:clean(receipt.purchase_time).slice(0, 5), project:clean(receipt.project_id), keys:arr(receipt.attributed_target_keys).length ? arr(receipt.attributed_target_keys) : arr(receipt.suggested_target_keys) };
  };
  const receiptName = (receipt) => receiptOf(receipt).vendor || clean(receipt.title) || clean(obj(receipt.file).file_name);
  /** What stops it being accepted, by field: empty when nothing does. `none`: it is for no project, on purpose. */
  function missing(ctx, values){
    const rules = obj(settingsOf(ctx).receipts);
    return {
      ...(values.cents ? {} : { total:t('need_total', 'Enter the total') }),
      ...(values.date || !rules.require_date ? {} : { date:t('need_date', 'Enter the date') }),
      ...(values.time || !rules.require_time ? {} : { time:t('need_time', 'Enter the time') }),
      ...(values.project || values.none ? {} : { project:t('need_project_or_none', 'Choose the project, or No project') }),
      ...(arr(values.keys).length ? {} : { costs:t('need_category', 'Choose what it was for') })
    };
  }
  /** What no correction here can fix. */
  const stopped = (receipt) => (clean(obj(receipt.extraction).amount_direction).toLowerCase() === 'credit' ? t('receipt_credit', 'A credit, not a cost') : receiptOf(receipt).currency.toUpperCase() !== 'USD' ? t('receipt_currency', 'Not in US dollars: {currency}', { currency:receiptOf(receipt).currency }) : '');

  /*
   * The same cost already entered: a record of money out with this vendor and this amount. Said once both are there;
   * pressing it opens that one.
   */
  const TWINS = '<div class="fms-folded fmo-twins" data-twins><div></div></div>';
  /** A cost with this vendor and this amount that is entered already, or null. */
  async function twinOf(ctx, vendor, cents, skip){
    const answer = await window.FinancialsAPI.records(ctx.orgId, { direction:'out', q:vendor, limit:50 }).catch(() => null);
    return arr(obj(answer).records).find((one) => num(one.amount_cents) === cents && one.state !== 'void' && !skip(one.id) && core.partyName(one).toLowerCase() === vendor.toLowerCase()) || null;
  }
  const twinWords = (found) => t('already_entered', 'Already entered: {what}, {date}', { what:[core.typeWord(core.typeOf(found)), clean(found.number)].filter(Boolean).join(' '), date:dateNear(found.date || found.due_date) });
  function twins(host, ctx, { skip, leave = () => true }){
    let timer = 0, asked = 0, found = null;
    host.addEventListener('click', async (event) => { const button = event.target.closest('[data-twin]'); if (button && found && await leave(button)) ctx.openRecord(found.id, { record:found }); });
    return {
      look(vendor, cents){
        clearTimeout(timer); const turn = asked += 1;
        if (!vendor || !cents) { host.classList.remove('open'); return; }
        timer = setTimeout(async () => {
          const same = await twinOf(ctx, vendor, cents, skip);
          if (turn !== asked) return;
          found = same;
          if (found) host.firstElementChild.innerHTML = `<button type="button" class="fmo-twin" data-twin>${ui.icon('fa-clone')}<span>${esc(t('already_entered', 'Already entered: {what}, {date}', { what:[core.typeWord(core.typeOf(found)), clean(found.number)].filter(Boolean).join(' '), date:dateNear(found.date || found.due_date) }))}</span></button>`;
          host.classList.toggle('open', !!found);
        }, 350);
      },
      stop(){ clearTimeout(timer); asked += 1; }
    };
  }

  // ---- What the three share --------------------------------------------------------------------------------

  const write = (ctx, work, done) => ctx.perform(async () => { await work(); return true; }, { ...core.record?.pressed(ctx), done });
  async function ask(ctx, anchor, title, confirmLabel, work, done){ return await ui.confirm(anchor, { title, confirmLabel, tone:'danger' }) ? write(ctx, work, done) : null; }
  const voidAction = { id:'void', label:t('void_it', 'Void'), icon:'fa-ban', tone:'danger' };
  /** The project a cost belongs to, chosen at the button. */
  async function move(ctx, anchor, record, none = ''){
    const project = await core.fields.pick(anchor, { label:t('col_project', 'Project'), search:core.fields.otherProject(ctx, record), none });
    if (!project || (!project.id && !project.nothing) || project.id === clean(obj(record.project).id)) return null;
    const type = core.typeOf(record), id = stored(record);
    return write(ctx, () => (type === 'receipt' ? calls.place(ctx, id, project.id) : calls.update(ctx, type, id, { project_id:project.id })), project.id ? t('moved_to', 'Moved to {project}', { project:project.name }) : t('moved', 'Moved'));
  }

  /** A paid bill still takes its paper. Pay runs, reimbursements and payments out keep theirs where they were made. */
  const takesFiles = (ctx, record) => ctx.can('record.edit') && record.state !== 'void' && !record.kind;
  /** The files on a bill or an expense: each opens, more are added or dropped here, one is taken off. */
  function filesHtml(detail, ctx){
    const list = arr(detail.files), can = takesFiles(ctx, detail.record);
    if (!list.length && !can) return '';
    return `<div class="fmf-files">${list.map((file) => `<span class="fmo-tile" data-key="${esc(file.id)}"><a href="${esc(file.url)}" target="_blank" rel="noopener" data-file="${esc(file.id)}" aria-label="${esc(file.name)}"${core.tip(file.name)}>${/^image\//.test(clean(file.content_type)) ? `<img src="${esc(file.url)}" alt="" loading="lazy">` : ui.icon('fa-file-pdf')}</a>${can ? `<button type="button" data-file-off="${esc(file.id)}" aria-label="${esc(t('remove_named', 'Remove {name}', { name:file.name }))}">${ui.icon('fa-xmark')}</button>` : ''}</span>`).join('')}${can ? `<button type="button" class="fmo-tile fmo-add" data-key="add" data-file-add aria-label="${esc(t('add_file', 'Add file'))}"${list.length ? core.tip(t('add_file', 'Add file')) : ''}>${ui.icon('fa-paperclip')}${list.length ? '' : `<span>${esc(t('add_file', 'Add file'))}</span>`}</button>` : ''}</div>`;
  }
  /** Keeps those files, and a bill's own payments, working while the panel is open. */
  function follow(root, detail, ctx, redraw){
    const type = core.typeOf(detail.record), id = stored(detail.record);
    let now = detail;
    const add = (files) => { if (files.length) void ctx.perform(async () => { for (const file of files) await calls.attach(ctx, type, id, file); return true; }, { root, done:t('file_added', 'File added') }); };
    const onClick = (event) => {
      if (event.target.closest('[data-file-add]')) { void core.fields.choose().then(add); return; }
      const off = event.target.closest('[data-file-off]');
      if (off) { void ask(ctx, off, t('remove_file', 'Remove this file?'), t('remove', 'Remove'), () => calls.detach(ctx, type, id, off.dataset.fileOff)); return; }
      const back = event.target.closest('[data-take-back]');
      if (back) void ask(ctx, back, t('take_back_ask', 'Take this payment back?'), t('take_back', 'Take back'), () => calls.takeBack(ctx, id, back.dataset.takeBack), t('taken_back', 'Taken back'));
    };
    root.addEventListener('click', onClick);
    const stop = core.fields.receive(root.closest('.fmsp') || root, (files) => { if (takesFiles(ctx, now.record)) add(files); });
    const watch = type === 'bill' ? ctx.data.watch([queryName('bill', { id })], redraw) : null;
    return { update(next){ now = next; }, destroy(){ stop(); watch?.stop(); root.removeEventListener('click', onClick); } };
  }

  // ---- Bill ------------------------------------------------------------------------------------------------

  core.definePart('bill', {
    icon:'fa-file-lines', hides:['files', 'allocations'], mount:follow,
    actions:() => [
      { id:'pay', label:t('record_payment', 'Record payment'), icon:'fa-money-check-dollar', primary:true },
      { id:'edit', label:t('edit', 'Edit'), icon:'fa-pen' },
      { id:'quickbooks_retry', label:t('send_again', 'Send again'), icon:'fa-rotate' },
      voidAction
    ],
    body(detail, ctx, markup){
      const { record } = detail, id = stored(record), saved = obj(ctx.data.get(queryName('bill', { id }))), payments = arr(saved.payments), back = ctx.can('record.take_back') && !saved.made_by;
      const rows = payments.map((one) => `<li class="${one.voided ? 'fmo-off' : ''}" data-key="${esc(one.id)}"><span><b>${esc(dateNear(one.paid_date))}</b><small>${esc([one.voided ? t('taken_back', 'Taken back') : '', one.method ? core.methodWord(one.method) : '', clean(one.reference)].filter(Boolean).join(' \u00b7 '))}</small></span><b class="fms-num">${esc(money(one.amount_cents, record.currency))}</b>${!one.voided && back ? ui.iconButton({ label:t('take_back', 'Take back'), icon:'fa-rotate-left', attrs:`data-take-back="${esc(one.id)}"` }) : ''}</li>`);
      return `${markup.section('payments', t('allocations', 'Payments'), rows.length ? `<ul class="fmf-lines">${rows.join('')}</ul>` : '')}${markup.section('files', t('files', 'Files'), filesHtml(detail, ctx))}`;
    },
    run(id, detail, ctx, anchor){
      const { record } = detail;
      if (id === 'pay') return ctx.openNew('pay_bill', { record_id:record.id, record });
      if (id === 'edit') return ctx.openNew('bill', { record_id:record.id, record });
      if (id === 'void') return ask(ctx, anchor, t('void_bill', 'Void this bill?'), t('void_it', 'Void'), () => calls.discard(ctx, 'bill', stored(record)), t('bill_voided', 'Bill voided'));
      if (id === 'quickbooks_retry') return write(ctx, () => calls.quickbooks(ctx, record), t('sent_again', 'Sent again'));
      return null;
    }
  });

  // ---- Expense ---------------------------------------------------------------------------------------------

  core.definePart('expense', {
    icon:'fa-arrow-up', hides:['files'], mount:follow,
    actions:(record) => [
      { id:'edit', label:t('edit', 'Edit'), icon:'fa-pen' },
      { id:'move', label:record.project ? t('move', 'Move') : t('choose_project', 'Choose project'), icon:'fa-folder-open' },
      { id:'quickbooks_retry', label:t('send_again', 'Send again'), icon:'fa-rotate' },
      voidAction
    ],
    body:(detail, ctx, markup) => markup.section('files', t('files', 'Files'), filesHtml(detail, ctx)),
    run(id, detail, ctx, anchor){
      const { record } = detail;
      if (id === 'edit') return ctx.openNew('expense', { record_id:record.id, record });
      if (id === 'move') return move(ctx, anchor, record, record.project ? t('no_project', 'No project') : '');
      if (id === 'void') return ask(ctx, anchor, t('void_expense', 'Void this expense?'), t('void_it', 'Void'), () => calls.discard(ctx, 'expense', stored(record)), t('expense_voided', 'Expense voided'));
      if (id === 'quickbooks_retry') return write(ctx, () => calls.quickbooks(ctx, record), t('sent_again', 'Sent again'));
      return null;
    }
  });

  // ---- Receipt ---------------------------------------------------------------------------------------------

  /** What was chosen on a receipt and is not on the server until it is accepted: kept while going from one to the next. */
  const kept = new Map();
  /** The panels that are open, so the button in the panel's foot accepts and the one in a row opens. */
  const live = new Map();
  /** Which side the next receipt comes in from: 1 from the right, -1 from the left. */
  let arriving = 0;
  const still = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const waitingName = (ctx) => queryName('records', { types:'receipt', states:'review', sort:'date', dir:'desc', project_id:ctx.projectId });
  const PAY_BACK = {
    submitted:['warn', () => t('back_asked', 'Asked for')], needs_clarification:['info', () => t('back_question', 'Waiting for an answer')], rejected:['muted', () => t('back_declined', 'Declined')],
    approved:['info', () => t('back_approved', 'Approved')], paid:['ok', () => t('state_paid', 'Paid')]
  };

  function mountReceipt(root, detail, ctx, redraw){
    const { record:first } = detail, id = stored(first), name = queryName('receipt', { id }), waiting = waitingName(ctx), panel = root.closest('.fmsp');
    const main = root.querySelector('[data-body]');
    main.innerHTML = `<div class="fmr"><div class="fmr-pic" data-pic></div><div class="fmr-side"><div data-top></div><div data-fields></div><div data-more></div></div></div>`;
    const at = (part) => main.querySelector(`[data-${part}]`), body = panel?.querySelector('.fmsp-body');
    let now = detail, sheet = null, view = null, gone = false, trouble = '', saving = Promise.resolve(), ahead = '', twin = null;
    const unsaved = new Map(); // field -> what was typed and is not on the server yet
    let timer = 0;
    const receipt = () => ctx.data.get(name);
    const can = (word) => ctx.canDo(word, now.record);
    const kept_ = () => { if (!kept.has(id)) kept.set(id, {}); return kept.get(id); };

    // The picture stays in sight beside the fields: as tall as the panel is.
    const observer = new ResizeObserver(() => root.style.setProperty('--fmr-h', `${(body || root).clientHeight - (root.querySelector('[data-foot]')?.offsetHeight || 0)}px`));
    observer.observe(body || root);

    // ---- The fields, saved as they are left ----
    const SAVED = { total:'total_cents', vendor:'vendor_name', date:'purchase_date', time:'purchase_time' };
    function save(){
      clearTimeout(timer); timer = 0;
      const sent = new Map([...unsaved].filter(([field]) => SAVED[field]));
      if (!sent.size) return saving;
      saving = saving.then(async () => {
        try {
          const next = await calls.correct(ctx, id, Object.fromEntries([...sent].map(([field, value]) => [SAVED[field], field === 'total' ? num(value) : value])));
          for (const [field, value] of sent) if (unsaved.get(field) === value) unsaved.delete(field);
          ctx.data.put(name, () => next); core.changed();
          return true;
        } catch (error) { for (const field of sent.keys()) sheet?.error(field, clean(error?.message)); return false; }
      });
      return saving;
    }
    async function place(project){
      kept_().none = !!project.nothing;
      if (!project.id && !project.nothing) { sheet.set('project', projectNow()); return; }
      saving = saving.then(async () => {
        try { const next = await calls.place(ctx, id, project.id); unsaved.delete('project'); ctx.data.put(name, () => next); costField().about({ project:clean(project.id), suggested:arr(next.suggested_target_keys) }); if (accepted()) core.toast(t('saved', 'Saved')); core.changed(); return true; }
        catch (error) { sheet?.error('project', clean(error?.message)); return false; }
      });
    }
    const costField = () => sheet.field('costs');
    const accepted = () => now.record.state !== 'review';
    /** What an accepted receipt is for changes as its other fields do: when it is chosen. */
    function refile(){
      saving = saving.then(async () => {
        const keys = arr(sheet?.get('costs')), payee = sheet?.field('payee') ? sheet.get('payee') : null;
        if (!keys.length) return false;
        try { const next = await calls.accept(ctx, id, { target_keys:keys, accepted_suggestion:false, ...(clean(payee?.name) ? { reimbursement:{ payee_ref:payeeRef(payee) } } : {}) }); kept.delete(id); ctx.data.put(name, () => next); core.toast(t('saved', 'Saved')); core.changed(); return true; }
        catch (error) { sheet?.error('costs', clean(error?.message)); return false; }
      });
      return saving;
    }
    const none = t('no_project', 'No project');
    const projectNow = () => { const own = clean(obj(receipt()).project_id); return now.record.project && clean(now.record.project.id) === own ? core.fields.projectValue(now.record.project) : own ? { id:own, name:'' } : kept_().none || now.record.state === 'applied' ? { id:'', name:none, nothing:true } : { id:'', name:'' }; };
    function changed(field, value){
      trouble = '';
      if (field === 'vendor') value = clean(value.name);
      if (field === 'costs') { kept_().keys = value; if (accepted() && arr(value).length) void refile(); return; }
      if (field === 'payee') { kept_().payee = value; if (accepted() && clean(value?.name)) void refile(); return; }
      unsaved.set(field, value);
      if (field === 'project') { costField().about({ project:value.id }); void place(value); return; }
      if (field === 'total') costField().about({ cents:value });
      clearTimeout(timer); timer = setTimeout(save, field === 'date' ? 0 : 900);
    }
    const onLeave = (event) => { if (timer && !event.target.closest?.('[data-f="project"]')) void save(); };
    function drawFields(one){
      const said = receiptOf(one), host = at('fields'), F = core.fields;
      if (!can('review')) { sheet?.destroy(); sheet = null; host.replaceChildren(); return; }
      if (sheet) {
        // What someone is typing, and what did not save, stays theirs.
        const next = { total:said.cents, vendor:said.vendor, date:said.date, time:said.time };
        for (const [field, value] of Object.entries(next)) if (!unsaved.has(field) && !host.querySelector(`[data-f="${field}"]`)?.contains(document.activeElement) && clean(field === 'vendor' ? sheet.get(field).name : sheet.get(field)) !== clean(value)) sheet.set(field, value);
        const project = projectNow();
        if (!unsaved.has('project') && project.name && (sheet.get('project').id !== project.id || !sheet.get('project').name)) sheet.set('project', project);
        costField().about({ project:clean(sheet.get('project').id), cents:sheet.get('total'), suggested:arr(one.suggested_target_keys) });
        twin.look(clean(sheet.get('vendor').name), sheet.get('total'));
        return;
      }
      const payBack = !clean(obj(one.reimbursement_request).id);
      sheet = F.sheet(host, {
        html:`<div><div data-f="total"></div>${TWINS}</div><div data-f="vendor"></div><div class="fms-row"><div data-f="date"></div><div data-f="time"></div></div><div data-f="project"></div><div data-f="costs"></div>${payBack ? F.folded(t('pay_back', 'Pay back'), '<div data-f="payee"></div>', !!kept_().payee?.name) : ''}`,
        fields:{
          total:F.amount({ label:t('total', 'Total'), cents:said.cents, currency:said.currency }),
          vendor:F.vendor(ctx, { value:{ name:said.vendor } }),
          date:F.date({ value:said.date }), time:F.text({ label:t('time', 'Time'), type:'time', value:said.time }),
          project:F.project(ctx, { value:projectNow(), none }),
          costs:costs(ctx, { keys:arr(kept_().keys || one.attributed_target_keys), project:said.project, cents:said.cents, suggested:arr(one.suggested_target_keys), many:true }),
          payee:F.person(ctx, { label:t('person', 'Person'), value:kept_().payee, free:true })
        },
        onChange:changed
      });
      host.classList.add('fms-form');
      twin = twins(host.querySelector('[data-twins]'), ctx, { skip:(other) => other === first.id || other === `receipt:${clean(obj(receipt()).duplicate_of_receipt_id)}` });
      // The place it names, when only one project is called that: offered, never assumed.
      if (!said.project && clean(obj(one.extraction).project_reference)) void F.SEARCHES.project(ctx)(clean(one.extraction.project_reference)).then((found) => {
        if (gone || !sheet || found.length !== 1 || sheet.get('project').id) return;
        const offer = document.createElement('button');
        offer.type = 'button'; offer.className = 'fms-chip fms-enter fmr-offer'; offer.innerHTML = `${ui.icon('fa-location-dot')}<span>${esc(found[0].name)}</span>`;
        offer.addEventListener('click', () => { offer.remove(); sheet.set('project', found[0]); changed('project', found[0]); });
        host.querySelector('[data-f="project"]')?.appendChild(offer);
      }).catch(() => {});
      twin.look(said.vendor, said.cents);
    }

    // ---- Everything around them ----
    const payNow = (request) => request.status === 'approved' && request.payment_timing === 'off_cycle' && ctx.can('record.reimburse_paid');
    function payBackHtml(one, markup){
      const request = obj(one.reimbursement_request), [tone, word] = PAY_BACK[request.status] || [];
      if (!request.id || !word) return '';
      const when = request.status === 'approved' ? (request.payment_timing === 'off_cycle' ? t('back_now', 'Now') : t('back_next_run', 'Next pay run')) : '';
      const buttons = [can('reimburse_approve') ? ui.button({ label:t('approve', 'Approve'), icon:'fa-check', attrs:'data-run="reimburse_approve" aria-haspopup="menu"' }) : '', can('reimburse_ask') ? ui.button({ label:t('ask', 'Ask'), icon:'fa-reply', tone:'quiet', attrs:'data-run="reimburse_ask"' }) : '', can('reimburse_decline') ? ui.button({ label:t('decline', 'Decline'), tone:'quiet', attrs:'data-run="reimburse_decline"' }) : '', payNow(request) ? ui.button({ label:t('mark_paid', 'Mark paid'), icon:'fa-check', attrs:'data-run="reimburse_paid"' }) : ''].join('');
      return `<section class="fmf-part fmr-back" data-key="back"><div class="fmr-back-head"><h3>${esc(t('pay_back', 'Pay back'))}</h3>${ui.status({ tone, label:word() })}</div>${markup.facts([markup.fact(t('person', 'Person'), clean(obj(request.requested_by).name)), markup.fact(t('col_amount', 'Amount'), num(request.amount_cents) ? money(request.amount_cents, request.currency) : ''), markup.fact(t('when', 'When'), when), markup.fact(t('memo', 'Note'), clean(request.note)), markup.fact(t('your_note', 'Your note'), clean(request.review_note))])}${buttons ? `<div class="fmr-back-do">${buttons}</div>` : ''}</section>`;
    }
    const warn = (text, attrs = '') => `<div class="fmf-warn" data-key="${esc(text)}">${ui.icon('fa-triangle-exclamation')}${attrs ? `<button type="button" class="fmf-link" ${attrs}>${esc(text)}</button>` : `<span>${esc(text)}</span>`}</div>`;
    function drawAround(one){
      const { markup } = core.record, { record } = now, review = can('review'), said = receiptOf(one), read = obj(one.extraction), twin = clean(one.duplicate_of_receipt_id);
      const filed = arr(obj(one.attribution).target_keys).map((key) => costOptions(ctx, said.project).find((option) => option.key === key)?.label).filter(Boolean);
      ui.patch(at('top'), `${trouble ? warn(trouble) : ''}${stopped(one) && review ? warn(stopped(one)) : ''}${twin && review ? warn(t('receipt_twin', 'The same picture is already here'), `data-open-record="receipt:${esc(twin)}"`) : ''}${review && record.state !== 'review' ? `<div data-key="state">${core.stateMark(record)}</div>` : ''}${review ? '' : `<div class="fmf-top" data-key="top"><div class="fmf-sum"><b class="fms-num">${esc(said.cents ? money(said.cents, said.currency) : t('no_total', 'No total'))}</b>${core.stateMark(record)}</div>
        ${record.state === 'reading' ? ui.skeleton(3, { lead:false }) : markup.facts([markup.fact(t('col_date', 'Date'), said.date ? dateLabel(said.date) : ''), markup.fact(t('time', 'Time'), said.time), record.project && !ctx.projectId ? markup.fact(t('col_project', 'Project'), record.project.title, `data-open-project="${esc(record.project.id)}"`) : '', markup.fact(t('col_category', 'Category'), filed.join(', '))])}</div>`}`);
      const openNow = (part) => at('more').querySelector(`[data-fold="${part}"]`)?.getAttribute('aria-expanded') === 'true';
      const lines = arr(read.line_items).map((line, index) => ({ id:index, label:clean(line.description || line.label), quantity:num(line.quantity) || 1, unit_cents:num(line.unit_price_cents), amount_cents:num(line.total_cents ?? line.amount_cents) })).filter((line) => line.label);
      const facts = markup.facts([markup.fact(t('col_number', 'Number'), clean(read.document_number)), markup.fact(t('col_method', 'Method'), [read.payment_method ? core.methodWord(read.payment_method) : '', clean(read.payment_last_four)].filter(Boolean).join(' \u00b7 ')), markup.fact(t('added_by', 'Added by'), [clean(obj(one.uploaded_by).name), one.uploaded_at ? dateNear(one.uploaded_at) : ''].filter(Boolean).join(' \u00b7 '))]);
      const checks = arr(read.warnings).map((text) => clean(typeof text === 'string' ? text : obj(text).message)).filter(Boolean);
      ui.patch(at('more'), `${payBackHtml(one, markup)}${markup.section('lines', t('lines', 'Items'), markup.lines(lines, said.currency), { folded:!openNow('lines') })}${markup.section('read', t('details', 'Details'), `${checks.length ? `<ul class="fmr-checks">${checks.map((text) => `<li>${esc(text)}</li>`).join('')}</ul>` : ''}${facts}`, { folded:!openNow('read') })}${markup.section('history', t('history', 'History'), markup.history(now.history), { folded:!openNow('history') })}`);
    }
    function drawQueue(){
      const answer = ctx.data.get(waiting), list = arr(obj(answer).records), index = list.findIndex((one) => one.id === first.id), host = panel?.querySelector('[data-sp-actions]');
      if (!host) return;
      const html = index >= 0 && num(answer.count) > 1 ? `<div class="fmr-queue"><button type="button" class="fms-icon-btn" data-step="-1" aria-label="${esc(t('previous', 'Previous'))}"${index ? '' : ' disabled'}>${ui.icon('fa-chevron-left')}</button><span class="fms-num">${esc(t('one_of', '{at} of {count}', { at:index + 1, count:answer.count }))}</span><button type="button" class="fms-icon-btn" data-step="1" aria-label="${esc(t('next', 'Next'))}"${index < list.length - 1 ? '' : ' disabled'}>${ui.icon('fa-chevron-right')}</button></div>` : '';
      ui.patch(host, html);
      // The next one is read before it is asked for, its picture too.
      const next = list[index + 1];
      if (index >= 0 && next && ahead !== next.id) { ahead = next.id; const key = stored(next); void ctx.data.once(queryName('receipt', { id:key })).then((one) => { if (/^image\//.test(clean(obj(one.file).content_type))) new Image().src = api().receipts.fileUrl(ctx.orgId, key, { inline:true }); }).catch(() => {}); void ctx.data.once(queryName('record', { id:next.id })).catch(() => {}); }
    }
    function draw(){
      if (gone) return;
      const one = receipt(), error = ctx.data.error(name);
      main.firstElementChild.classList.toggle('bare', !one && !!error);
      if (!one && error) { at('top').innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true }); at('fields').replaceChildren(); return; }
      if (!one) { if (!at('top').childElementCount) at('top').innerHTML = ui.skeleton(5, { lead:false }); return; }
      if (!view) {
        const file = obj(one.file), has = !!clean(one.file_url || file.media_id);
        main.firstElementChild.classList.toggle('bare', !has);
        view = has ? core.picture(at('pic'), { url:api().receipts.fileUrl(ctx.orgId, id, { inline:true }), name:clean(file.file_name), type:clean(file.content_type) }) : { destroy(){} };
      }
      drawFields(one); drawAround(one); drawQueue();
    }

    // ---- Going to another ----
    async function go(next, step){
      await save();
      if (!still() && main.animate) await main.animate([{}, { transform:`translateX(${-40 * step}px)`, opacity:0 }], { duration:150, easing:'ease-in', fill:'forwards' }).finished.catch(() => {});
      if (gone) return;
      arriving = step;
      if (next) { if (ctx.routed) ctx.go({ record:next.id, params:{ record:next } }, { replace:true }); else ctx.openRecord(next.id, { record:next }); }
      else if (ctx.routed) ctx.go({ record:'' }, { replace:true });
      else window.FirstMateSidePanel.of(ctx.area())?.close('close');
    }
    const others = () => { const list = arr(obj(ctx.data.get(waiting)).records), index = list.findIndex((one) => one.id === first.id); return { list, index }; };
    function step(by){ const { list, index } = others(), next = index < 0 ? null : list[index + by]; if (next) void go(next, by); }
    /** Settled: the one after it, or the one before the last. */
    function onward(){ const { list, index } = others(); kept.delete(id); void go(list[index + 1] || list.filter((one) => one.id !== first.id).at(-1) || null, 1); }

    async function accept(anchor){
      const one = receipt();
      if (!sheet || !one) return;
      const values = { cents:sheet.get('total'), date:sheet.get('date'), time:sheet.get('time'), project:clean(sheet.get('project').id), none:!!sheet.get('project').nothing, keys:sheet.get('costs') };
      const needed = missing(ctx, values);
      for (const field of ['total', 'date', 'time', 'project', 'costs']) sheet.error(field, needed[field] || '');
      if (Object.keys(needed).length) { sheet.focus(Object.keys(needed)[0]); return; }
      if (unsaved.has('project')) void place(sheet.get('project'));
      if (await save() === false || unsaved.size) return;
      if (stopped(one)) { trouble = ''; draw(); return; }
      if (clean(one.duplicate_of_receipt_id) && !(await ui.confirm(anchor, { title:t('accept_twin', 'Accept the same picture twice?'), confirmLabel:t('accept', 'Accept') }))) return;
      const payee = sheet.field('payee') ? sheet.get('payee') : null, suggested = arr(one.suggested_target_keys);
      const done = await ctx.perform(async () => {
        try {
          await calls.accept(ctx, id, { target_keys:values.keys, accepted_suggestion:values.keys.length === suggested.length && values.keys.every((key) => suggested.includes(key)), ...(clean(payee?.name) ? { reimbursement:{ payee_ref:payeeRef(payee) } } : {}) });
          return 'yes';
        } catch (error) { trouble = clean(error?.message) || t('not_accepted', 'It could not be accepted'); return 'no'; }
      }, { root });
      if (done !== 'yes') { draw(); body?.scrollTo?.({ top:main.querySelector('[data-top]').offsetTop - 12, behavior:'smooth' }); return; }
      const fresh = now.record.state === 'review';
      core.toast(fresh ? t('accepted', 'Accepted') : t('saved', 'Saved'), receiptName(one)); core.changed();
      if (fresh) onward(); else kept.delete(id);
    }

    const onClick = (event) => { const button = event.target.closest('[data-step]'); if (button) step(num(button.dataset.step)); };
    const onKey = (event) => { if ((event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.target.closest('input,textarea,select,[role="radiogroup"]')) return; event.preventDefault(); step(event.key === 'ArrowRight' ? 1 : -1); };
    panel?.addEventListener('click', onClick); panel?.addEventListener('keydown', onKey); main.addEventListener('focusout', onLeave);
    main.addEventListener('click', (event) => { if (event.target.closest('[data-act="retry"]')) { event.stopPropagation(); at('top').replaceChildren(); void ctx.data.reload([name]); draw(); } });
    const watch = ctx.data.watch([name, waiting, settingsName], draw);
    live.set(id, { accept, onward });
    if (arriving && !still()) main.animate?.([{ transform:`translateX(${40 * arriving}px)`, opacity:0 }, {}], { duration:240, easing:'cubic-bezier(.22,.8,.24,1)' });
    arriving = 0;
    return {
      update(next){ now = next; draw(); },
      destroy(){ void save(); gone = true; watch.stop(); observer.disconnect(); sheet?.destroy(); twin?.stop(); view?.destroy(); live.delete(id); panel?.removeEventListener('click', onClick); panel?.removeEventListener('keydown', onKey); }
    };
  }
  /** Someone in the company by their id; anyone else by their name. */
  const payeeRef = (person) => (clean(person.id) ? { kind:'organization_user', id:person.id, name:person.name } : { kind:'manual_payee', id:clean(person.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'payee', name:clean(person.name) });

  core.definePart('receipt', {
    icon:'fa-receipt', whole:true, mount:mountReceipt,
    actions:(record, ctx) => [
      record.state === 'review' && { id:'review', label:t('accept', 'Accept'), icon:'fa-check', primary:true },
      { id:'download', label:t('download', 'Download'), icon:'fa-arrow-down', more:ctx.canDo('review', record) },
      { id:'read_again', needs:'review', label:t('read_again', 'Read again'), icon:'fa-rotate', more:true },
      { id:'quickbooks_retry', label:t('send_again', 'Send again'), icon:'fa-rotate' },
      { ...voidAction, more:true }
    ],
    async run(id, detail, ctx, anchor){
      const { record } = detail, key = stored(record), panel = live.get(key);
      if (id === 'review') return panel ? panel.accept(anchor) : ctx.openRecord(record.id, { record });
      if (id === 'download') { const link = document.createElement('a'); link.href = api().receipts.fileUrl(ctx.orgId, key); link.download = clean(obj(detail.files?.[0]).name); link.click(); return true; }
      if (id === 'read_again') return ctx.perform(async () => { await calls.readAgain(ctx, key); return true; }, { root:anchor.closest('.fms-in-panel'), done:t('read_done', 'Read again') });
      if (id === 'void') { const done = await ask(ctx, anchor, t('void_receipt', 'Void this receipt?'), t('void_it', 'Void'), () => calls.discardReceipt(ctx, key), t('receipt_voided', 'Receipt voided')); if (done && record.state === 'review') panel?.onward(); return done; }
      if (id === 'move') return move(ctx, anchor, record, t('no_project', 'No project'));
      if (id === 'quickbooks_retry') return write(ctx, () => calls.quickbooks(ctx, record), t('sent_again', 'Sent again'));
      const act = (body, done) => write(ctx, () => calls.reimburse(ctx, key, body), done);
      if (id === 'reimburse_approve') return ui.menu(anchor, { align:'start', items:[
        { label:t('back_with_run', 'With the next pay run'), icon:'fa-calendar-check', onSelect:() => act({ action:'approve', payment_timing:'next_payroll' }, t('back_approved', 'Approved')) },
        { label:t('back_now', 'Now'), icon:'fa-bolt', onSelect:() => act({ action:'approve', payment_timing:'off_cycle' }, t('back_approved', 'Approved')) }] });
      if (id === 'reimburse_paid') return act({ action:'mark_paid' }, t('state_paid', 'Paid'));
      const asks = id === 'reimburse_ask';
      if (asks || id === 'reimburse_decline') return ui.form(anchor, {
        align:'start', title:asks ? t('ask_title', 'What is missing?') : t('decline_title', 'Why not?'), submitLabel:asks ? t('ask', 'Ask') : t('decline', 'Decline'), fields:[{ id:'note', label:asks ? t('question', 'Question') : t('reason', 'Reason'), required:true }],
        submit:async ({ note }) => { await calls.reimburse(ctx, key, { action:asks ? 'needs_clarification' : 'reject', note }); core.toast(asks ? t('asked', 'Asked') : t('back_declined', 'Declined')); core.changed(); return true; }
      });
      return null;
    }
  });

  core.out = { stored, calls, costs, costOptions, filedUnder, settingsOf, settingsName, receiptOf, receiptName, missing, stopped, payeeRef, twins, twinOf, twinWords, TWINS, CATEGORY };
})();
