/* public/libraries/apps/finance/forms-out.js
 *
 * The forms of money going out (docs/architecture/financials-app.md): receipts, a bill, an expense, paying a bill
 * (GP-761). The least that makes a correct record; a picture fills in what it says. What they call and what a cost is
 * filed under is core.out (records-out.js), their fields are core.fields (fields.js).
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, obj, arr, num, esc, ui, money, dateNear, queryName } = core;
  const coarse = () => !!window.matchMedia?.('(pointer: coarse)')?.matches;
  /** What the server's refusals are about, by its codes. */
  const PLACES = { vendor:/vendor/, amount:/amount|exceeds/, costs:/category|expense_target/, project:/project/, date:/date/, files:/attachment|file/ };

  /** A form about a record that has to be read first: its shape shows until then, and what went wrong if it can't be. */
  function whenRead(body, controls, read, build){
    let inner = null, gone = false;
    function start(){
      body.innerHTML = ui.skeleton(5, { lead:false }); controls.submit({ on:false });
      read().then((value) => { if (gone) return; body.replaceChildren(); controls.submit(); inner = build(value); }, (error) => { if (gone) return; body.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:clean(error?.message), retry:true }); body.querySelector('[data-act="retry"]').addEventListener('click', start); });
    }
    start();
    return { submit:() => (inner ? inner.submit() : false), dirty:() => !!inner?.dirty(), destroy(){ gone = true; inner?.destroy(); } };
  }

  // ---- A bill and an expense -------------------------------------------------------------------------------
  /*
   * One form with two shapes: what is owed has a due date, what was spent has how. `saved` is what is being edited:
   * { vendor, amount_cents, category, project, … } as the panel has it.
   */
  function costForm(kind, body, ctx, params, controls, saved){
    const F = core.fields, O = core.out, bill = kind === 'bill', record = obj(params.record), id = saved ? O.stored(params.record_id) : '';
    const paid = bill && num(obj(saved).paid_cents) > 0, lock = paid ? t('paid_locked', 'Take the payment back to change this') : '';
    const project = saved ? { id:clean(saved.project_id), name:clean(obj(record.project).title) } : F.projectValue(params.project);
    const projectId = () => (sheet.field('project') ? clean(sheet.get('project').id) : clean(ctx.projectId) || project.id);
    const keysOf = (one) => [...arr(one.expense_target_keys), ...(clean(one.category) && !arr(one.expense_target_keys).length ? [`${O.CATEGORY}${one.category}`] : [])];
    const send = F.requestId(), attached = new Set(), read = [];
    let made = id, reading = '', wasRead = false, refiled = false, gone = false;

    const fold = bill ? F.folded(t('more', 'More'), '<div data-f="date"></div><div data-f="memo"></div>', !!clean(obj(saved).memo)) : F.folded(t('memo', 'Note'), '<div data-f="memo"></div>', !!clean(obj(saved).memo));
    const sheet = F.sheet(body, {
      html:`<div><div data-f="amount"></div>${O.TWINS}</div><div data-f="vendor"></div>${bill ? '<div class="fms-row"><div data-f="due"></div><div data-f="number"></div></div>' : ''}${ctx.projectId ? '' : '<div data-f="project"></div>'}<div data-f="costs"></div>${bill ? '' : '<div class="fms-row"><div data-f="date"></div></div><div data-f="method"></div>'}${saved ? '' : '<div data-f="files"></div>'}${fold}`,
      fields:{
        amount:F.amount({ cents:saved ? num(saved.amount_cents) : num(params.amount_cents) || null, locked:lock }),
        vendor:F.vendor(ctx, { value:saved ? saved.vendor : params.vendor, locked:lock }),
        due:F.date({ label:t('col_due', 'Due'), value:clean(obj(saved).due_date) }),
        number:F.text({ label:t('col_number', 'Number'), value:clean(obj(saved).bill_number), max:80 }),
        project:F.project(ctx, { value:project, none:bill || !saved || !project.id ? '' : t('no_project', 'No project') }),
        costs:O.costs(ctx, { keys:saved ? keysOf(saved) : [], said:saved ? '' : clean(params.category), project:clean(ctx.projectId) || project.id, cents:saved ? num(saved.amount_cents) : null }),
        date:F.date({ label:bill ? t('bill_date', 'Bill date') : t('col_date', 'Date'), value:clean(saved ? saved.bill_date || saved.expense_date || record.date : bill ? '' : core.today()), past:!bill }),
        method:F.method({ value:clean(saved ? saved.method : 'card').toLowerCase() }),
        memo:F.note({ value:clean(obj(saved).memo) }),
        files:F.files({ label:'', add:bill ? t('add_bill_file', 'Add the bill') : t('add_receipt_file', 'Add the receipt'), area:controls.panel.el })
      },
      onChange:changed
    });
    // A bill usually is a picture first: that is where it starts.
    if (bill && !saved) body.prepend(body.querySelector('[data-f="files"]'));
    const before = saved ? values() : null;
    const twin = O.twins(body.querySelector('[data-twins]'), ctx, { skip:(one) => one === `${kind}:${made}` || read.some((receipt) => `receipt:${receipt}` === one), leave:async (anchor) => !sheet.dirty() || await ui.discard(anchor) });

    function values(){
      const all = sheet.values(), vendor = all.vendor, filed = O.filedUnder(ctx, projectId(), all.costs);
      return {
        vendor:clean(vendor.id) ? { id:vendor.id, name:vendor.name } : { name:clean(vendor.name) }, amount_cents:all.amount, category:filed.category, memo:all.memo, project_id:projectId(), expense_target_keys:filed.expense_target_keys,
        ...(bill ? { bill_number:all.number, bill_date:all.date, due_date:all.due } : { expense_date:all.date, method:all.method })
      };
    }
    function changed(name, value){
      if (name === 'project' || name === 'costs') refiled = true;
      if (name === 'project') sheet.field('costs').about({ project:clean(value.id) });
      if (name === 'amount') sheet.field('costs').about({ cents:value });
      if (name === 'amount' || name === 'vendor') twin.look(clean(sheet.get('vendor').name), sheet.get('amount'));
      if (name === 'files' && bill) void readBill(value);
    }
    /** The first picture says what the bill is: what is still empty is filled in from it. */
    async function readBill(files){
      const file = files[0];
      if (!file || wasRead || reading) return;
      reading = file.key; sheet.field('files').mark(file.key, 'reading');
      try {
        const receipt = await O.calls.upload(ctx, file.file, F.requestId());
        read.push(receipt.id);
        if (gone) { void O.calls.discardReceipt(ctx, receipt.id).catch(() => {}); return; }
        wasRead = true;
        const said = O.receiptOf(receipt), about = obj(receipt.extraction);
        const put = (name, value) => { const now = sheet.get(name), empty = name === 'vendor' ? !clean(now.name) : now === null || now === ''; if (!empty || !value || (name === 'vendor' && !value.name)) return; sheet.set(name, value); const slot = body.querySelector(`[data-f="${name}"]`); slot.classList.add('fmo-filled'); setTimeout(() => slot.classList.remove('fmo-filled'), 1400); };
        put('amount', said.cents); put('vendor', { id:'', name:said.vendor }); put('due', clean(about.due_date).slice(0, 10)); put('date', said.date); put('number', clean(about.document_number));
        sheet.field('costs').about({ cents:sheet.get('amount') });
        twin.look(clean(sheet.get('vendor').name), sheet.get('amount'));
        if (!said.cents && !said.vendor) sheet.error('files', t('not_read', 'Nothing could be read from it'));
      } catch (error) { if (!gone) sheet.error('files', clean(error?.message) || t('not_read', 'Nothing could be read from it')); }
      finally { reading = ''; if (!gone) sheet.field('files').mark(file.key, ''); }
    }
    /** The reading was only for the form: what it made is not a receipt to review. */
    const forget = () => { while (read.length) void O.calls.discardReceipt(ctx, read.pop()).catch(() => {}); };

    if (!saved && arr(params.files).length) sheet.field('files').add(params.files);
    // The panel takes the focus once this has been put in it.
    if (!saved && !coarse()) setTimeout(() => { if (!gone && !body.contains(document.activeElement)) sheet.focus('amount'); });
    return {
      async submit(){
        if (!sheet.check({ amount:t('need_amount', 'Enter the amount'), vendor:t('need_vendor', 'Enter who it is from'), ...(bill ? {} : { date:t('need_date', 'Enter the date') }) })) return false;
        const now = values();
        try {
          if (made && saved) {
            const next = Object.fromEntries(Object.entries(now).filter(([key, value]) => (['category', 'expense_target_keys'].includes(key) ? refiled : JSON.stringify(value) !== JSON.stringify(before[key]))));
            if (Object.keys(next).length) await O.calls.update(ctx, kind, made, next);
          } else if (made) await O.calls.update(ctx, kind, made, now);
          else made = clean(obj(await O.calls.create(ctx, kind, { ...Object.fromEntries(Object.entries(now).filter(([, value]) => (Array.isArray(value) ? value.length : value !== ''))), request_id:send })).id);
          // It is saved: a file that did not go is tried again by the same button, and only that one.
          for (const one of arr(sheet.field('files')?.get())) if (!attached.has(one.key)) { await O.calls.attach(ctx, kind, made, one.file); attached.add(one.key); }
        } catch (error) { sheet.fail(error, PLACES); return false; }
        forget();
        return { open:`${kind}:${made}` };
      },
      dirty:sheet.dirty,
      destroy(){ gone = true; twin.stop(); forget(); sheet.destroy(); }
    };
  }

  /** What is edited, and its line in the list, which has its project's name. */
  const editing = (kind, body, ctx, params, controls) => whenRead(body, controls, () => Promise.all([ctx.data.once(queryName(kind, { id:core.out.stored(params.record_id) })), params.record || ctx.data.once(queryName('record', { id:params.record_id })).then((detail) => detail.record)]), ([saved, record]) => costForm(kind, body, ctx, { ...params, record }, controls, saved));
  core.defineForm('bill', {
    icon:'fa-file-lines', title:(params) => (clean(params.record_id) ? t('edit_bill', 'Edit bill') : t('new_bill', 'Bill')), submitLabel:(params) => (clean(params.record_id) ? t('save', 'Save') : t('add_bill', 'Add bill')),
    mount:(body, ctx, params, controls) => (clean(params.record_id) ? editing('bill', body, ctx, params, controls) : costForm('bill', body, ctx, params, controls, null))
  });
  core.defineForm('expense', {
    icon:'fa-arrow-up', title:(params) => (clean(params.record_id) ? t('edit_expense', 'Edit expense') : t('new_expense', 'Expense')), submitLabel:(params) => (clean(params.record_id) ? t('save', 'Save') : t('add_expense', 'Add expense')),
    mount:(body, ctx, params, controls) => (clean(params.record_id) ? editing('expense', body, ctx, params, controls) : costForm('expense', body, ctx, params, controls, null))
  });

  // ---- Paying a bill ---------------------------------------------------------------------------------------

  core.defineForm('pay_bill', {
    icon:'fa-money-check-dollar', title:() => t('record_payment', 'Record payment'), submitLabel:() => t('record_payment', 'Record payment'),
    mount:(body, ctx, params, controls) => whenRead(body, controls, () => (num(obj(params.record).open_cents) ? Promise.resolve(params.record) : ctx.data.once(queryName('record', { id:params.record_id })).then((detail) => detail.record)), (record) => {
      const F = core.fields, owed = num(record.open_cents), { currency } = record, send = F.requestId();
      controls.title(t('record_payment', 'Record payment'));
      const say = () => controls.submit({ label:sheet.get('amount') ? t('record_amount', 'Record {amount}', { amount:money(sheet.get('amount'), currency) }) : t('record_payment', 'Record payment') });
      const reference = () => { const label = body.querySelector('[data-f="reference"]>span'); label.textContent = sheet.get('method') === 'check' ? t('check_number', 'Check number') : t('reference', 'Reference'); };
      const sheet = F.sheet(body, {
        html:`<div class="fmi-about">${ui.mark('fa-file-lines')}<span><b>${esc(core.partyName(record) || core.recordTitle(record))}</b><small>${esc([core.recordTitle(record), clean(obj(record.project).title)].filter(Boolean).join(' \u00b7 '))}</small></span><b class="fms-num">${esc(money(owed, currency))}</b></div><div data-f="amount"></div><div data-f="method"></div><div class="fms-row"><div data-f="date"></div><div data-f="reference"></div></div>`,
        fields:{ amount:F.amount({ cents:owed, currency }), method:F.method({ value:'check' }), date:F.date({ value:core.today(), past:true }), reference:F.text({ label:t('reference', 'Reference'), max:120 }) },
        onChange(name){ if (name === 'amount') say(); if (name === 'method') reference(); }
      });
      say(); reference();
      if (!coarse()) sheet.focus('amount');
      return {
        async submit(){
          const cents = sheet.get('amount');
          if (!sheet.check({ amount:t('need_amount', 'Enter the amount'), date:t('need_date', 'Enter the date') })) return false;
          if (cents > owed) { sheet.error('amount', t('more_than_owed', 'Only {amount} is owed', { amount:money(owed, currency) })); sheet.focus('amount'); return false; }
          try { await core.out.calls.pay(ctx, core.out.stored(record), { amount_cents:cents, method:sheet.get('method'), paid_date:sheet.get('date'), ...(sheet.get('reference') ? { reference:sheet.get('reference') } : {}), request_id:send }); }
          catch (error) { sheet.fail(error, PLACES); return false; }
          core.toast(t('paid_amount', 'Paid {amount}', { amount:money(cents, currency) }), core.recordName(record));
          return true;
        },
        dirty:sheet.dirty, destroy:sheet.destroy
      };
    })
  });

  // ---- Receipts --------------------------------------------------------------------------------------------
  /*
   * Pictures go up as they are added, a few at a time, and are read there. One alone opens its review when it was read;
   * several are a list to tick and accept at once, and what some of them lack is asked once for all. `waiting`: the
   * list starts with the receipts that wait already.
   */
  const AT_ONCE = 3;
  function receiptsForm(body, ctx, params, controls, waiting){
    const F = core.fields, O = core.out, projects = new Map();
    let items = [], gone = false, camera = false, made = 0, loading = waiting, trouble = '';
    const phone = coarse();
    body.innerHTML = `<div class="fmr-drop" data-drop${waiting ? ' hidden' : ''}><i class="fas fa-receipt" aria-hidden="true"></i><div>${phone ? ui.button({ label:t('take_picture', 'Take a picture'), icon:'fa-camera', tone:'primary', attrs:'data-camera' }) : ''}${ui.button({ label:t('choose_files', 'Choose files'), icon:'fa-arrow-up-from-bracket', attrs:'data-choose' })}</div></div>
      <ul class="fmr-list" data-list></ul><div class="fms-folded fmr-together" data-together><div><div class="fms-form" data-shared></div></div></div>`;
    const drop = body.querySelector('[data-drop]'), list = body.querySelector('[data-list]'), togetherHost = body.querySelector('[data-together]');
    const shared = F.sheet(body.querySelector('[data-shared]'), {
      html:`${ctx.projectId ? '' : '<div data-f="project"></div>'}<div data-f="costs"></div>`,
      fields:{ project:F.project(ctx, { label:t('missing_project', 'Missing project'), none:t('no_project', 'No project') }), costs:O.costs(ctx, { label:t('missing_category', 'Missing category'), project:clean(ctx.projectId), many:true }) },
      onChange(name, value){ if (name === 'project') { if (value.id) projects.set(value.id, value.name); shared.field('costs').about({ project:value.id }); } draw(); }
    });

    const common = () => ({ project:shared.field('project') ? clean(shared.get('project').id) : clean(ctx.projectId), none:!!shared.field('project') && !!shared.get('project').nothing, keys:shared.get('costs') });
    /** What one would be accepted with. `lacks`: its own gaps, before what is asked once for all. */
    function about(item){
      const said = O.receiptOf(item.receipt), all = common(), own = { ...said, project:said.project || clean(ctx.projectId) };
      return { own, lacks:O.missing(ctx, own), values:{ ...own, project:own.project || all.project, none:all.none, keys:own.keys.length ? own.keys : all.keys } };
    }
    /** Only the person can say these: open it. */
    const alone = (item) => { const { lacks } = about(item); return O.stopped(item.receipt) || lacks.total && t('no_total', 'No total') || lacks.date && t('no_date', 'No date') || lacks.time && t('no_time', 'No time') || ''; };
    const ticked = () => items.filter((item) => item.state === 'ready' && item.on && !alone(item));

    function underOf(item){
      if (item.state === 'sending') return `<small>${esc(t('state_reading', 'Reading'))}</small>`;
      if (item.state === 'failed' || item.trouble) return `<small class="fms-neg">${esc(item.trouble)}</small>`;
      const { own, lacks } = about(item), why = alone(item), twin = clean(item.receipt.duplicate_of_receipt_id), there = item.there;
      const names = own.keys.map((key) => O.costOptions(ctx, own.project).find((one) => one.key === key)?.label).filter(Boolean);
      const flags = [why, twin ? t('twin', 'Same picture twice') : there ? O.twinWords(there) : '', lacks.project ? t('no_project', 'No project') : ''].filter(Boolean);
      return `<small>${flags.map((text) => `<em>${esc(text)}</em>`).join('')}${esc([own.date ? dateNear(own.date) : '', ctx.projectId ? '' : projects.get(own.project) || '', ...names].filter(Boolean).join(' \u00b7 '))}</small>`;
    }
    function draw(){
      if (gone) return;
      follow();
      const ready = items.filter((item) => item.state === 'ready'), chosen = ticked(), many = waiting || items.length > 1;
      drop.classList.toggle('small', items.length > 0); drop.querySelector('[data-camera]')?.classList.toggle('primary', !items.length);
      ui.patch(list, loading ? `<li data-key="wait">${ui.skeleton(4)}</li>` : trouble ? `<li data-key="trouble">${ui.state({ icon:'fa-triangle-exclamation', title:trouble, retry:true })}</li>` : waiting && !items.length ? `<li data-key="none">${ui.state({ icon:'fa-check', title:t('nothing_here', 'Nothing here') })}</li>` : items.map((item) => {
        const said = item.receipt ? O.receiptOf(item.receipt) : null, name = item.receipt ? O.receiptName(item.receipt) : item.name;
        return `<li class="fmr-item ${item.state}${item.leaving ? ' leaving' : ''}" data-key="${esc(item.key)}"><div>${many ? `<input type="checkbox" class="fmo-check" data-on="${esc(item.key)}" aria-label="${esc(name)}"${item.on && item.state === 'ready' && !alone(item) ? ' checked' : ''}${item.state !== 'ready' || alone(item) ? ' disabled' : ''}>` : ''}
          <button type="button" class="fmr-open" data-look="${esc(item.key)}"${item.state === 'ready' ? '' : ' disabled'}><span class="fmo-tile">${item.url ? `<img src="${esc(item.url)}" alt="" loading="lazy">` : ui.icon(/pdf/i.test(item.type) ? 'fa-file-pdf' : 'fa-receipt')}${item.state === 'sending' ? '<i class="fmo-wait" aria-hidden="true"></i>' : ''}</span><span><b>${esc(name)}</b>${underOf(item)}</span>${said?.cents ? `<b class="fms-num">${esc(money(said.cents, said.currency))}</b>` : ''}</button>
          ${item.state === 'failed' ? ui.iconButton({ label:t('try_again', 'Try again'), icon:'fa-rotate', attrs:`data-again="${esc(item.key)}"` }) : ''}${item.state === 'sending' ? '' : ui.iconButton({ label:item.receipt ? t('void_it', 'Void') : t('remove', 'Remove'), icon:'fa-xmark', attrs:`data-remove="${esc(item.key)}"` })}</div></li>`;
      }).join(''));
      const gaps = chosen.map((item) => about(item).lacks), wantProject = !ctx.projectId && gaps.some((one) => one.project), wantCosts = gaps.some((one) => one.costs);
      const side = (name, on) => { const slot = body.querySelector(`[data-f="${name}"]`); slot?.classList.toggle('fmo-away', !on); };
      side('project', wantProject); side('costs', wantCosts);
      togetherHost.classList.toggle('open', many && (wantProject || wantCosts));
      controls.submit({ label:chosen.length > 1 ? t('accept_many', 'Accept {count}', { count:chosen.length }) : t('accept', 'Accept'), on:chosen.length > 0, hidden:!many || !ready.length });
    }

    // ---- Sending ----
    let sending = 0;
    function pump(){
      while (sending < AT_ONCE) {
        const item = items.find((one) => one.state === 'sending' && !one.going);
        if (!item) return;
        item.going = true; sending += 1;
        O.calls.upload(ctx, item.file, item.id, clean(ctx.projectId)).then(async (receipt) => {
          // Another picture of a cost that is entered already is said, and not ticked.
          const said = O.receiptOf(receipt);
          item.there = said.vendor && said.cents && !clean(receipt.duplicate_of_receipt_id) ? await O.twinOf(ctx, said.vendor, said.cents, (id) => id === `receipt:${receipt.id}`) : null;
          item.receipt = receipt; item.state = 'ready'; item.on = !clean(receipt.duplicate_of_receipt_id) && !item.there && !O.stopped(receipt);
        }, (error) => { item.state = 'failed'; item.trouble = clean(error?.message); })
          .finally(() => { item.going = false; sending -= 1; draw(); pump(); alright(); });
      }
    }
    function add(files){
      for (const file of files) items.push({ key:`r${made += 1}`, id:F.requestId(), file, name:file.name || t('type_receipt', 'Receipt'), type:file.type, url:/^image\/(?!hei)/.test(file.type) ? URL.createObjectURL(file) : '', state:'sending', trouble:'', receipt:null, on:false });
      draw(); pump();
    }
    /** One picture, read: straight to it. */
    function alright(){
      if (gone || waiting || camera || items.length !== 1 || items[0].state !== 'ready') return;
      look(items[0], true);
    }
    function look(item, instead = false){
      const id = `receipt:${item.receipt.id}`;
      if (ctx.routed) ctx.go({ form:'', record:id }, { replace:instead }); else ctx.openRecord(id);
    }
    async function openCamera(){
      if (camera) return;
      camera = true;
      try {
        if (!window.FirstMateCamera) await core.library('camera-capture/camera-capture.js');
        if (gone) return;
        await window.FirstMateCamera.open({ orgId:ctx.orgId, modes:['photo'], title:t('new_receipt', 'Receipt'), onCapture:(entry) => { if (entry.file) add([entry.file]); }, onFile:(file) => add([file]) });
      } catch (_) { core.toast(t('no_camera', 'The camera could not be opened'), '', false); }
      camera = false;
      alright();
    }

    const find = (event, name) => { const at = event.target.closest(`[data-${name}]`); return at ? { at, item:items.find((one) => one.key === at.dataset[name]) } : null; };
    async function onClick(event){
      if (event.target.closest('[data-camera]')) { void openCamera(); return; }
      if (event.target.closest('[data-choose]')) { void F.choose().then((files) => { if (files.length && !gone) add(files); }); return; }
      const open = find(event, 'look'); if (open?.item?.receipt) { look(open.item); return; }
      const again = find(event, 'again'); if (again?.item) { Object.assign(again.item, { state:'sending', trouble:'' }); draw(); pump(); return; }
      const off = find(event, 'remove');
      if (off?.item) {
        if (off.item.receipt) { if (!(await ui.confirm(off.at, { title:t('void_receipt', 'Void this receipt?'), confirmLabel:t('void_it', 'Void'), tone:'danger' }))) return; try { await O.calls.discardReceipt(ctx, off.item.receipt.id); } catch (error) { off.item.trouble = clean(error?.message); draw(); return; } }
        leave([off.item]); return;
      }
      if (event.target.closest('[data-act="retry"]')) void readWaiting();
    }
    function onTick(event){ const item = items.find((one) => one.key === event.target.dataset?.on); if (item) { item.on = event.target.checked; draw(); } }
    /** They fold away, then are gone. */
    function leave(done){
      done.forEach((item) => { item.leaving = true; }); draw();
      setTimeout(() => { done.forEach((item) => { if (item.file && item.url) URL.revokeObjectURL(item.url); }); items = items.filter((item) => !done.includes(item)); draw(); }, 260);
    }
    async function readWaiting(){
      loading = true; trouble = ''; draw();
      try {
        const api = window.PaymentsAPI.receipts, answer = await (ctx.projectId ? api.list(ctx.orgId, ctx.projectId) : api.listFor(ctx.orgId, { kind:'organization', id:ctx.orgId }));
        // Their projects' names are in the list this was opened from.
        const known = await ctx.data.once(queryName('records', { types:'receipt', states:'review', sort:'date', dir:'desc', project_id:ctx.projectId })).catch(() => null);
        for (const one of arr(obj(known).records)) if (one.project) projects.set(one.project.id, one.project.title);
        items = arr(answer.receipts).filter((one) => ['needs_review', 'ready'].includes(one.status)).map((one) => ({ key:`r${made += 1}`, id:'', file:null, name:clean(one.title), type:clean(obj(one.file).content_type), url:/^image\/(?!hei)/.test(clean(obj(one.file).content_type)) ? api.fileUrl(ctx.orgId, one.id, { inline:true }) : '', state:'ready', trouble:'', receipt:one, on:!clean(one.duplicate_of_receipt_id) && !O.stopped(one) }));
      } catch (error) { trouble = clean(error?.message); }
      loading = false; draw();
    }

    body.addEventListener('click', onClick); body.addEventListener('change', onTick);
    const stop = F.receive(controls.panel.el, add), watch = ctx.data.watch([O.settingsName], draw);
    let named = '';
    /** Each project's own lists, so what a receipt is filed under can be said by its name. */
    function follow(){ const wanted = [...new Set(items.map((item) => clean(obj(item.receipt).project_id)).filter(Boolean))].sort(); if (wanted.join() === named) return; named = wanted.join(); watch.use([O.settingsName, ...wanted.map((id) => queryName('costs', { id }))]); }
    draw();
    if (waiting) void readWaiting();
    if (arr(params.files).length) add(params.files);
    // On a phone a receipt is a picture not taken yet: the tap that asked for the form opens the camera.
    else if (!waiting && phone && params.pressed) void openCamera();

    return {
      async submit(){
        const chosen = ticked();
        if (!chosen.length) return false;
        const gaps = chosen.map((item) => about(item)), given = common();
        const lack = { ...(gaps.some((one) => one.lacks.project) && !given.project && !given.none ? { project:t('need_project_or_none', 'Choose the project, or No project') } : {}), ...(gaps.some((one) => one.lacks.costs) && !given.keys.length ? { costs:t('need_category', 'Choose what it was for') } : {}) };
        if (Object.keys(lack).length) { for (const [name, text] of Object.entries(lack)) shared.error(name, text); shared.focus(Object.keys(lack)[0]); return false; }
        const queue = chosen.slice(), done = [];
        const one = async () => {
          for (let item = queue.shift(); item; item = queue.shift()) {
            const { values } = about(item), { receipt } = item;
            try {
              if (clean(receipt.project_id) !== values.project) item.receipt = await O.calls.place(ctx, receipt.id, values.project);
              const suggested = arr(item.receipt.suggested_target_keys);
              await O.calls.accept(ctx, receipt.id, { target_keys:values.keys, accepted_suggestion:values.keys.length === suggested.length && values.keys.every((key) => suggested.includes(key)) });
              item.trouble = ''; done.push(item);
            } catch (error) { item.trouble = clean(error?.message) || t('not_accepted', 'It could not be accepted'); }
          }
        };
        await Promise.all(Array.from({ length:AT_ONCE }, one));
        if (done.length) core.toast(done.length > 1 ? t('accepted_many', 'Accepted {count}', { count:done.length }) : t('accepted', 'Accepted'));
        if (done.length === chosen.length) return true;
        leave(done);
        return false;
      },
      // What was sent is kept as a receipt to review: only a picture that did not go would be lost.
      dirty:() => items.some((item) => item.state === 'failed'),
      destroy(){ gone = true; stop(); watch.stop(); shared.destroy(); body.removeEventListener('click', onClick); body.removeEventListener('change', onTick); items.forEach((item) => { if (item.file && item.url) URL.revokeObjectURL(item.url); }); }
    };
  }
  core.defineForm('receipt', { icon:'fa-receipt', title:() => t('new_receipt', 'Receipt'), submitLabel:() => t('accept', 'Accept'), mount:(body, ctx, params, controls) => receiptsForm(body, ctx, params, controls, false) });
  core.defineForm('receipt_many', { icon:'fa-receipt', title:() => t('receipts', 'Receipts'), submitLabel:() => t('accept', 'Accept'), mount:(body, ctx, params, controls) => receiptsForm(body, ctx, params, controls, true) });
})();
