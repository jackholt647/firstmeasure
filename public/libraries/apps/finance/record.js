/* public/libraries/apps/finance/record.js
 *
 * The panel a row opens, and the panel a form is in (docs/architecture/financials-app.md). One panel per app: a form
 * opened from a record takes its place and gives it back. What a type of record says and can do is its part
 * (records-in.js, records-out.js); what every record has (its figures, lines, what paid it, files, history, links) is
 * drawn here once.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, obj, arr, num, esc, ui, money, dateLabel, dateNear, dateTimeLabel } = core;

  /* What an area shows: { key, panel, quiet }. `quiet` closes it without telling the route, which already knows. */
  const open = new WeakMap();
  /* The form an area is about to show, while its file loads: { key, made }. One press can ask twice (the press and the route it wrote). */
  const coming = new WeakMap();

  // ---- What every record has -------------------------------------------------------------------------------

  const section = (id, title, html, { folded = null } = {}) => (!html ? '' : folded === null
    ? `<section class="fmf-part" data-key="${id}"><h3>${esc(title)}</h3>${html}</section>`
    : `<section class="fmf-part" data-key="${id}"><button type="button" class="fms-fold" data-fold="${id}" aria-expanded="${!folded}"><i class="fas fa-chevron-right" aria-hidden="true"></i><span>${esc(title)}</span></button><div class="fms-folded${folded ? '' : ' open'}"><div>${html}</div></div></section>`);
  const fact = (label, value, attrs = '') => (value ? `<div class="fmf-fact" data-key="${esc(label)}"><dt>${esc(label)}</dt><dd>${attrs ? `<button type="button" class="fmf-link" ${attrs}>${esc(value)}</button>` : esc(value)}</dd></div>` : '');

  const markup = {
    section, fact,
    facts:(list) => (list.join('') ? `<dl class="fmf-facts">${list.join('')}</dl>` : ''),
    /** Lines with their amounts; the last ones are tax, discount and total. */
    lines(list, currency){
      return arr(list).length ? `<ul class="fmf-lines">${arr(list).map((line, at) => `<li class="${esc(line.kind || 'item')}" data-key="${esc(line.id || at)}"><span><b>${esc(line.label)}</b>${line.note || num(line.quantity) > 1 ? `<small>${esc([num(line.quantity) > 1 && line.unit_cents ? `${line.quantity} \u00d7 ${money(line.unit_cents, currency)}` : '', clean(line.note)].filter(Boolean).join(' \u00b7 '))}</small>` : ''}</span><b class="fms-num">${esc(num(line.amount_cents) < 0 ? core.minus(line.amount_cents, currency) : money(line.amount_cents, currency))}</b></li>`).join('')}</ul>` : '';
    },
    /** Other records this one is made of, was paid by or belongs with: each opens. */
    records(list, currency){
      return arr(list).length ? `<ul class="fmf-links">${arr(list).map((one) => { const id = clean(one.record_id || one.id), known = core.TYPES[core.typeOf(id)]; const inner = `${ui.mark(known?.icon || 'fa-link')}<span><b>${esc(clean(one.title) || core.recordTitle({ ...one, id }))}</b><small>${esc([one.date ? dateNear(one.date) : '', one.state ? core.stateOf(one).label : ''].filter(Boolean).join(' \u00b7 '))}</small></span><b class="fms-num">${esc(core.amount({ currency, ...one, id }))}</b>`; return `<li data-key="${esc(id)}">${id ? `<button type="button" data-open-record="${esc(id)}">${inner}</button>` : `<div>${inner}</div>`}</li>`; }).join('')}</ul>` : '';
    },
    files:(list) => (arr(list).length ? `<div class="fmf-files">${arr(list).map((file) => `<a href="${esc(file.url)}" target="_blank" rel="noopener" data-key="${esc(file.id)}" data-file="${esc(file.id)}"${core.tip(file.name)}>${/^image\//.test(clean(file.content_type)) ? `<img src="${esc(file.url)}" alt="${esc(file.name)}" loading="lazy">` : ui.icon('fa-file-pdf')}</a>`).join('')}</div>` : ''),
    history:(list, currency) => (arr(list).length ? `<ol class="fmf-history">${arr(list).map((entry, at) => `<li data-key="${esc(`${entry.at}|${entry.kind}|${at}`)}"><i aria-hidden="true"></i><span><b>${esc(historyWord(entry, currency))}</b>${entry.note ? `<small>${esc(entry.note)}</small>` : ''}</span><time datetime="${esc(entry.at)}"${core.tip(dateTimeLabel(entry.at))}>${esc(dateNear(entry.at))}</time></li>`).join('')}</ol>` : '')
  };
  const HISTORY = {
    created:() => t('did_created', 'Created'), sent:() => t('did_sent', 'Sent'), viewed:() => t('did_viewed', 'Opened by the customer'), reminded:() => t('did_reminded', 'Reminder sent'),
    payment:() => t('did_payment', 'Payment'), cleared:() => t('did_cleared', 'Cleared'), refunded:() => t('did_refunded', 'Refunded'), voided:() => t('did_voided', 'Voided'), edited:() => t('did_edited', 'Changed'),
    quickbooks:() => t('did_quickbooks', 'QuickBooks'), credited:() => t('did_credited', 'Credited'), applied:() => t('did_applied', 'Applied'), uncleared:() => t('payment_uncleared', 'Marked not cleared'), bounced:() => t('did_bounced', 'Returned by the bank'), moved:() => t('moved', 'Moved'), payment_moved:() => t('did_payment_moved', 'Payment moved'), payment_voided:() => t('payment_voided', 'Payment voided'), paid:() => t('did_paid', 'Paid'), failed:() => t('did_failed', 'Failed'),
    loan_opened:() => t('state_opened', 'Opened'), loan_applied:() => t('state_submitted', 'Applied'), loan_funded:() => t('state_funded', 'Funded'), loan_reversed:() => t('did_loan_reversed', 'Taken back'), loan_closed:() => t('state_put_away', 'Put away'), reopened:() => t('did_reopened', 'Reopened')
  };
  /* An event about money says how much; the record's own is said over it. */
  const WITH_AMOUNT = new Set(['payment', 'paid', 'refunded', 'credited', 'payment_voided', 'bounced', 'payment_moved']);
  const historyWord = (entry, currency) => [HISTORY[entry.kind]?.() || clean(entry.kind).replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase()), WITH_AMOUNT.has(entry.kind) && num(entry.amount_cents) ? money(entry.amount_cents, currency) : '', clean(entry.by)].filter(Boolean).join(' \u00b7 ');

  // ---- The frame ---------------------------------------------------------------------------------------------

  function openPanel(ctx, key, options){
    const area = ctx.area(), entry = { key, quiet:false, panel:null };
    entry.panel = ctx.panel({ ...options, onClose(reason){ options.onClose?.(reason, entry); if (open.get(area) === entry) open.delete(area); area.dispatchEvent(new CustomEvent('fmf:panel-closed', { detail:{ reason } })); } });
    open.set(area, entry);
    area.dispatchEvent(new CustomEvent('fmf:panel-opened', { detail:{ key } }));
    return entry;
  }
  /*
   * Something typed and not saved is asked about before anything takes its place: another row, tab or form, Back, or the
   * page itself. `guard(area, goOn, stay)` is true while it asks; nothing else is done then until the answer is `goOn`
   * (or `stay`, for a route that has moved already).
   */
  const forms = new Set();
  window.addEventListener('beforeunload', (event) => { if ([...forms].some((entry) => entry.panel?.isOpen?.() && entry.unsaved())) event.preventDefault(); });
  function guard(area, goOn, stay = null){ return asks(open.get(area), goOn, stay); }
  function asks(now, goOn, stay = null, at = null){
    if (!now?.unsaved || !now.panel?.isOpen()) return false;
    if (now.asking || now.busy()) { stay?.(); return true; }
    if (!now.unsaved()) return false;
    now.asking = true;
    void ui.discard(at || now.panel.el.querySelector('[data-sp-close]')).then((yes) => { now.asking = false; if (yes) { now.letGo(); goOn(); } else stay?.(); });
    return true;
  }
  // The project window a form is in is closed: it waits for the same answer, asked at the window's own X (project-request/app.js).
  window.addEventListener('fm:project:closing', (event) => {
    const entry = [...forms].find((one) => one.project && one.panel?.isOpen?.());
    if (entry && asks(entry, () => { entry.quiet = true; event.detail.goOn(); }, null, [...document.querySelectorAll('[data-window-action="close"]')].find((button) => button.getClientRects().length))) event.preventDefault();
  });
  /** What is a place in the address as a record is, and a screen in the panel: some days of the cash chart, Needs attention, Export and each report of it (core.places, app.js). */
  const PLACE = /^(cash:\d{4}-\d\d-\d\d:\d{4}-\d\d-\d\d|attention|export(:[a-z]+)?)$/;
  const keyOf = ({ record = '', form = '' }) => (form ? `form:${form}:${record}` : PLACE.test(record) ? `screen:${record.replace(/^export:.*/, 'export')}` : record ? `record:${record}` : '');

  /** Closed by the person: the route says so too, or, without one, the record a form came from is shown again. */
  function left(ctx, reason, entry, { form = '', record = '' }){
    if (entry.quiet || reason === 'replaced' || reason === 'host') return;
    if (ctx.routed) ctx.go(form ? { form:'' } : { record:'' }, { replace:true });
    else if (form && record) setTimeout(() => void openRecord(ctx, record));
  }

  function headHtml(record, part){
    const title = part?.title?.(record) || core.recordName(record), under = [title === core.recordName(record) ? core.recordUnder(record) : core.recordName(record), clean(obj(record.project).title)].filter(Boolean).join(' \u00b7 ');
    return `<div class="fmf-head">${ui.mark(part?.icon || core.TYPES[core.typeOf(record)]?.icon)}<span><strong>${esc(title)}</strong>${under ? `<small>${esc(under)}</small>` : ''}</span></div>`;
  }

  async function openRecord(ctx, id, params = {}){
    const key = `record:${id}`, area = ctx.area(), now = open.get(area);
    coming.delete(area);
    if (now?.key === key && now.panel?.isOpen()) return now.panel;
    if (guard(area, () => void openRecord(ctx, id, params))) return null;
    const name = core.queryName('record', { id }), type = core.typeOf(id);
    let record = obj(params.record).id === id ? params.record : null, part = null, extra = null, watch = null, folded = { history:true }, gone = false;
    // A part that draws all of its panel (a receipt's picture beside its fields) has a wider one where the list keeps room.
    const width = area.clientWidth >= 1240 && num(core.TYPES[type]?.wide) || 480;
    const entry = openPanel(ctx, key, {
      id:'finance-record', label:record ? core.recordTitle(record) : core.typeWord(type), width, header:record ? headHtml(record) : `<div class="fmf-head">${ui.mark(core.TYPES[type]?.icon)}<span><strong>${esc(core.typeWord(type))}</strong></span></div>`,
      onClose:(reason, mine) => left(ctx, reason, mine, { record:id }),
      mount(body, panel){
        body.innerHTML = '<div class="fms fms-finance fms-in-panel fmf-record"><div data-body></div><div class="fms-panel-foot" data-foot data-fm-toast-above hidden></div></div>';
        const root = body.firstElementChild, main = root.querySelector('[data-body]'), foot = root.querySelector('[data-foot]');
        const detail = () => ctx.data.get(name);
        const actions = () => (record && part ? arr(part.actions?.(record, ctx)).filter((action) => action && ctx.canDo(action.needs || action.id, record)) : []);
        function draw(){
          if (gone) return;
          const full = detail(), error = ctx.data.error(name);
          if (full?.record) record = full.record;
          if (!full && error && !extra) { main.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true }); foot.hidden = true; return; }
          if (record) panel.header(headHtml(record, part), core.recordTitle(record));
          if (!record || (!part && core.TYPES[type]?.wide)) { main.innerHTML = ui.skeleton(6, { lead:false }); return; }
          if (part?.whole) {
            if (!extra) main.innerHTML = '';
            extra = extra || part.mount(root, full || { record }, ctx, draw);
            extra.update(full || { record }); drawFoot(); return;
          }
          // What is still open comes first; the whole of it is said below. Paid, void or untouched, the two are one.
          const { currency } = record, cents = core.leads(record), shows = (id) => !arr(part?.hides).includes(id);
          const top = `<div class="fmf-top" data-key="top"><div class="fmf-sum">${core.TYPES[type]?.unpriced ? '' : `<b class="fms-num">${esc(core.amount(record, cents))}</b>`}<span class="fmf-state">${core.stateMark(record)}${core.quickbooksMark(record, { open:true })}</span></div>
            ${markup.facts([cents !== num(record.amount_cents) ? fact(t('total', 'Total'), money(record.amount_cents, currency)) : '', fact(t('col_date', 'Date'), record.date && shows('date') ? dateLabel(record.date) : ''), fact(t('col_due', 'Due'), record.due_date ? dateLabel(record.due_date) : ''), fact(t('col_method', 'Method'), record.method ? core.methodWord(record.method) : ''), fact(t('col_category', 'Category'), record.category), fact(t('memo', 'Note'), record.memo),
              record.project && !ctx.projectId ? fact(t('col_project', 'Project'), record.project.title, `data-open-project="${esc(record.project.id)}"`) : '', ...(full && part?.facts ? arr(part.facts(full, ctx, markup)) : [])])}
            ${record.quickbooks?.state === 'failed' ? `<div class="fmf-warn">${ui.icon('fa-triangle-exclamation')}<span>${esc(clean(record.quickbooks.message) || t('qb_failed', 'QuickBooks did not take it'))}</span></div>` : ''}</div>`;
          const own = full && part?.body ? part.body(full, ctx, markup) : '';
          const rest = full ? `${part?.lines === false ? '' : section('lines', t('lines', 'Items'), markup.lines(full.lines, currency))}${!shows('allocations') ? '' : section('allocations', part?.allocationsTitle?.(record) || (arr(full.allocations).some((one) => core.typeOf(clean(one.record_id || one.id)) === 'credit') ? t('payments_and_credits', 'Payments and credits') : t('allocations', 'Payments')), markup.records(full.allocations, currency))}${section('links', t('links', 'Related'), markup.records(full.links, currency))}${shows('files') ? section('files', t('files', 'Files'), markup.files(full.files)) : ''}${section('history', t('history', 'History'), markup.history(full.history, currency), { folded:folded.history })}` : `<div data-key="wait">${ui.skeleton(4, { lead:false })}</div>`;
          ui.patch(main, `${top}${own ? `<div data-key="own" class="fmf-own">${own}</div>` : ''}${rest}`);
          drawFoot();
          if (full && part?.mount && !extra) extra = part.mount(root, full, ctx, draw) || {};
          else if (full) extra?.update?.(full);
        }
        /* The likely actions with their words, as many as there is room for, at most three; the others are under ⋯. */
        let room = 3, fitted = '';
        const parted = () => { const list = actions(), all = [...list.filter((action) => action.primary), ...list.filter((action) => !action.primary)], first = all.filter((action) => !action.more).slice(0, room); return { first, more:all.filter((action) => !first.includes(action)) }; };
        function drawFoot(){
          paintFoot();
          const key = `${foot.clientWidth}|${actions().map((action) => action.label).join('|')}`;
          if (key === fitted || !foot.clientWidth) return;
          fitted = key; room = 3; paintFoot();
          while (room > 1 && foot.firstElementChild.getBoundingClientRect().left < foot.getBoundingClientRect().left + 8) { room -= 1; paintFoot(); }
        }
        function paintFoot(){
          const { first, more } = parted();
          foot.hidden = !first.length && !more.length;
          ui.patch(foot, `${more.length ? ui.iconButton({ label:t('more', 'More'), icon:'fa-ellipsis', attrs:'data-more aria-haspopup="menu"' }) : ''}<span class="fms-gap"></span>${first.slice().reverse().map((action, at) => ui.button({ label:action.label, icon:action.icon, tone:at === first.length - 1 && action.primary ? 'primary' : clean(action.tone), attrs:`data-run="${esc(action.id)}"` })).join('')}`);
        }
        const run = (id_, anchor) => { entry.button = anchor.closest('button'); const full = detail() || { record }; return part.run(id_, full, ctx, anchor); };
        root.addEventListener('click', (event) => {
          const at = event.target;
          const fold = at.closest('[data-fold]');
          // A form's fields inside the record fold themselves (fields.js).
          if (fold && event.fmoFolded) return;
          if (fold) { const next = fold.getAttribute('aria-expanded') !== 'true'; folded[fold.dataset.fold] = !next; fold.setAttribute('aria-expanded', String(next)); fold.nextElementSibling.classList.toggle('open', next); return; }
          const other = at.closest('[data-open-record]');
          if (other) { ctx.openRecord(other.dataset.openRecord); return; }
          const project = at.closest('[data-open-project]');
          if (project) { core.openProject(project.dataset.openProject); return; }
          const act = at.closest('[data-run]');
          if (act) { void run(act.dataset.run, act); return; }
          const more = at.closest('[data-more]');
          if (more) { ui.menu(more, { align:'start', items:parted().more.map((action) => ({ label:action.label, icon:action.icon, tone:action.tone === 'danger' ? 'danger' : '', onSelect:() => run(action.id, more) })) }); return; }
          if (at.closest('[data-act="retry"]')) void ctx.data.reload([name]);
        });
        draw();
        void core.partOf(type).then((loaded) => { part = loaded; draw(); }, () => core.toast(t('part_failed', 'Some of this could not be loaded'), t('part_failed_note', 'Reload the page to try again.'), false));
        watch = ctx.data.watch([name], draw);
        const sized = new ResizeObserver(() => { if (!gone && !foot.hidden && !fitted.startsWith(`${foot.clientWidth}|`)) drawFoot(); });
        sized.observe(root);
        return { refresh:draw, destroy(){ gone = true; sized.disconnect(); watch?.stop(); extra?.destroy?.(); } };
      }
    });
    return entry.panel;
  }

  /** A form's header: what it is, and who or which job it is about, unless the form says that itself (`about:false`). */
  function formHead(form, given, title, record = null){
    const says = typeof form.about === 'function' ? form.about(given) : form.about !== false, names = record && says ? [...new Set([core.recordName(record), clean(obj(record.project).title)])].filter(Boolean).join(' \u00b7 ') : '';
    return `<div class="fmf-head">${ui.mark(form.icon)}<span><strong>${esc(title)}</strong>${names ? `<small>${esc(names)}</small>` : ''}</span></div>`;
  }
  function openForm(ctx, id, params = {}){
    const record = clean(params.record_id || obj(params.record).id), key = `form:${id}:${record}`, area = ctx.area(), now = open.get(area);
    if (now?.key === key && now.panel?.isOpen()) return Promise.resolve(now.panel);
    if (coming.get(area)?.key === key) return coming.get(area).made;
    if (guard(area, () => void openForm(ctx, id, params))) return Promise.resolve(null);
    const wait = { key, made:null };
    coming.set(area, wait);
    wait.made = makeForm(ctx, id, params, { record, key, area, wanted:() => coming.get(area) === wait }).finally(() => { if (coming.get(area) === wait) coming.delete(area); });
    return wait.made;
  }
  async function makeForm(ctx, id, params, { record, key, area, wanted }){
    const form = await core.formOf(id);
    if (!wanted()) return null; // Something else was opened, or this was closed, before its file came.
    if (!form) { console.warn('[finance] no form', id); return null; }
    let handle = null, sending = false, done = false, title = clean(form.title(params)), about = obj(params.record).id ? params.record : null;
    const given = { ...params, ...(ctx.projectId ? { project_id:ctx.projectId } : {}), ...(record ? { record_id:record } : {}) };
    const entry = openPanel(ctx, key, {
      id:`finance-${id}`, label:clean(form.title(given)), width:num(typeof form.width === 'function' ? form.width(given, area) : form.width) || 480, header:formHead(form, given, title, about),
      canClose(_reason, panel){ if (done) return true; if (sending || handle?.busy?.()) return false; if (!handle?.dirty?.()) return true; void ui.discard(panel.el.querySelector('[data-sp-close]')).then((yes) => { if (yes) { done = true; panel.close('close'); } }); return false; },
      onClose:(reason, mine) => { forms.delete(mine); left(ctx, reason, mine, { form:id, record }); },
      mount(body, panel){
        // Not a <form>: Forward's own payment form sits inside one of these, and a form cannot be in a form.
        body.innerHTML = `<div role="form" aria-label="${esc(form.title(given))}" class="fms fms-finance fms-in-panel fmf-form"><div class="fms-form" data-form></div><div class="fms-panel-foot" data-fm-toast-above data-foot>${ui.button({ label:clean(form.submitLabel?.(given)) || t('save', 'Save'), tone:'primary', attrs:'data-submit' })}</div></div>`;
        const root = body.firstElementChild, submit = root.querySelector('[data-submit]');
        const { amount_cents:cents, record:_record, record_id:_id, project_id:_project, ...rest } = given;
        root.fmfGiven = { ...rest, ...(cents === undefined ? {} : { amount:cents }) }; // read by fields.js, `sheet`
        const controls = {
          panel,
          /** The button's words follow what is typed ("Pay $240.00"); `on` false while it cannot be sent. */
          submit({ label, on = true, hidden = false } = {}){ if (label) { submit.querySelector('span').textContent = label; submit.setAttribute('aria-label', label); } submit.disabled = !on; root.querySelector('[data-foot]').hidden = hidden; },
          title(text){ title = clean(text); panel.header(formHead(form, given, title, about), title); },
          close(){ done = true; panel.close('close'); },
          /** What `submit` answers, for something that finished without the button (a card charged in Forward's own form). */
          finish
        };
        function finish(result){
          done = true;
          core.changed();
          const next = clean(obj(result).open);
          if (next && ctx.routed) ctx.go({ form:'', record:next }, { replace:true });
          else { panel.close('close'); if (next) void openRecord(ctx, next); }
        }
        async function send(){
          if (sending || submit.disabled) return;
          sending = true;
          // The form checks itself and answers false when something is missing; what it writes goes through ctx.perform.
          const result = await ctx.perform(() => handle.submit(), { root });
          sending = false;
          if (result) finish(result);
        }
        submit.addEventListener('click', () => void send());
        root.addEventListener('keydown', (event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); } });
        handle = form.mount(root.querySelector('[data-form]'), ctx, given, controls) || {};
        // Opened at its address there is only the record's id: its name comes with the record.
        if (record && !about) void ctx.data.once(core.queryName('record', { id:record })).then((detail) => { if (panel.isOpen() && detail?.record) { about = detail.record; controls.title(title); } }, () => {});
        return { destroy:() => handle?.destroy?.() };
      }
    });
    Object.assign(entry, { project:ctx.projectId, unsaved:() => !done && !!handle?.dirty?.(), busy:() => !done && (sending || !!handle?.busy?.()), letGo(){ done = true; } });
    forms.add(entry);
    return entry.panel;
  }

  /** A whole screen in the panel: Needs attention, Export. Pressing its button again closes it. `key` tells two of one screen apart. */
  function openScreen(ctx, id, { key:own = id, label, icon = '', width = 480, params = {}, record = '' } = {}){
    const key = `screen:${own}`, now = open.get(ctx.area()), more = { key:own, label, icon, width, params, record };
    if (guard(ctx.area(), () => openScreen(ctx, id, more))) return null;
    coming.delete(ctx.area());
    if (now?.key === key) { now.panel.close('close'); return null; }
    if (ctx.routed && now && !record) ctx.go({ record:'', form:'' }, { replace:true, quiet:true });
    let handle = null;
    const entry = openPanel(ctx, key, {
      id:`finance-${id}`, label, width, header:`<div class="fmf-head">${ui.mark(icon)}<span><strong>${esc(label)}</strong></span></div>`,
      onClose:(reason, mine) => { if (record && ctx.routed) left(ctx, reason, mine, { record }); },
      mount(body){ body.classList.add('fmf-screen'); handle = ctx.child(id, body, { ...params, panel:true }); return { refresh:() => handle.refresh(), destroy:() => handle.destroy() }; }
    });
    Object.assign(entry, { named:!!record && ctx.routed, show:(next) => handle?.show?.({ place:next }) });
    return entry.panel;
  }

  /** Makes the panel say what the route says: a form over the record it is about, a record, or nothing. */
  function sync(ctx, { record = '', form = '', params = {} } = {}){
    const now = open.get(ctx.area()), key = keyOf({ record, form });
    if (coming.has(ctx.area()) && coming.get(ctx.area()).key !== key) coming.delete(ctx.area());
    if (now && now.key === key) { now.show?.(record); return; }
    // Something the route does not name is closed by whoever opened it, or replaced.
    if ((now?.key || '') === key || (!key && now.key.startsWith('screen:') && !now.named)) return;
    if (!key) { now.quiet = true; now.panel.close('close'); return; }
    if (!form && PLACE.test(record)) void core.places[record.split(':')[0]](ctx, record);
    else if (form) void openForm(ctx, form, { ...params, record_id:record }); else void openRecord(ctx, record, params);
  }

  /** The project a record belongs to, at its money. */
  core.openProject = (id) => window.Portal?.navigation?.navigate?.({ project:id, projectTab:'money' }, { source:'financials' });
  /** What a record's write says is busy: its panel, and the button that was pressed there. Nothing for one done from a list. */
  const pressed = (ctx) => { const now = open.get(ctx.area()), root = now?.key.startsWith('record:') ? now.panel?.el?.querySelector('.fmf-record') : null; return { root:root || null, button:root ? now.button : null }; };
  /** What stands in the way of going to `target` ({ record, form }): true while the person is asked. `moved`: more changes than the panel. */
  const holds = (area, target, goOn, { moved = false, stay = null } = {}) => { const now = open.get(area); return !!now && (moved || now.key !== keyOf(target)) && guard(area, goOn, stay); };
  core.record = { holds, pressed, open:openRecord, openForm, openScreen, sync, markup, shown:(ctx) => open.get(ctx.area())?.key || '' };
})();
