/* public/libraries/apps/finance/settings.js
 *
 * The company's money settings (docs/architecture/financials-app.md): one home for each, in the window behind the gear
 * and in the main menu's Settings. A change saves itself and says so beside its section; one that was refused says why at
 * the field, and what was typed stays. Each section reads and saves its own part, so one that fails leaves the rest usable.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, obj, arr, num, esc, ui, money, dateLabel, tip, feature } = core;
  const api = () => window.FinancialsAPI, pay = () => window.PaymentsAPI;
  const orgPath = (orgId, path) => `organizations/${encodeURIComponent(orgId)}${path}`;
  const TYPING_MS = 700;

  // ---- What is read --------------------------------------------------------------------------------------------

  core.defineResource('set_company', async ({ orgId, args }) => (await api().settings(orgId, args)).settings);
  core.defineResource('set_reminders', async ({ orgId }) => (await pay().request(orgPath(orgId, '/reminders'))).reminders);
  core.defineResource('set_retainage', ({ orgId, args }) => pay().request(orgPath(orgId, `/projects/${encodeURIComponent(args.project_id)}/retainage`)));
  core.defineResource('set_online', async ({ orgId }) => {
    const [config, readiness, plans] = await Promise.all([pay().merchantConfig.get(orgId), pay().intake.readiness(orgId), pay().merchantBoarding.plans(orgId).catch(() => null)]);
    const forward = obj(obj(config.merchant_config).forward);
    return { status:clean(forward.boarding_status).toUpperCase(), started:!!clean(forward.application_id || forward.account_id), portal:forward.merchant_portal_hidden !== true, shown:obj(forward.display), bank:obj(forward.payout_bank), ready:obj(obj(readiness).readiness).ready === true, payouts:obj(obj(readiness).readiness).payouts_enabled !== false,
      fees:obj(obj(arr(obj(plans).processing_plans).find((plan) => clean(plan.id) === clean(forward.processing_plan_id))?.raw).fees) };
  });
  const PLACES = ['portal', 'documents', 'email'];
  /** A place needs its own app (platform/capability_defs.ts `requires`): without it the switch would not stay on, so it is not drawn. */
  const placeable = (place) => core.turnedOn(place === 'portal' ? 'platform.customer_portal' : 'platform.documents');
  core.defineResource('set_financing', async ({ orgId }) => { const { effective_by_key:on } = obj(await window.PlatformAPI.capabilities.load(orgId)); return Object.fromEntries(PLACES.map((place) => [place, obj(on)[`financing.${place}`] === true])); });
  async function quickbooks(orgId, path = '', method = 'GET'){
    const token = document.cookie.match(/(?:^|;\s*)[A-Za-z0-9_-]+_csrf=([^;]*)/)?.[1] || '';
    const response = await fetch(`/v1/integrations/organizations/${encodeURIComponent(orgId)}/quickbooks${path}`, { method, credentials:'same-origin', headers:{ Accept:'application/json', ...(method === 'GET' ? {} : { 'X-CSRF-Token':decodeURIComponent(token) }) } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(clean(body.message) || t('quickbooks_failed', 'QuickBooks could not be read.'));
    return body;
  }
  core.defineResource('set_quickbooks', async ({ orgId }) => {
    const { account } = await quickbooks(orgId);
    const waits = account ? await quickbooks(orgId, '/records?state=attention&limit=1').catch(() => null) : null;
    return account ? { status:clean(account.status), on:account.enabled === true, company:clean(account.companyName), at:clean(account.lastSyncAt), error:clean(account.lastError), failed:num(obj(waits).total) } : {};
  });

  /* FirstMate's own people only: the answers to card disputes every company sent, to be filed in the processor's portal, where it has no API. */
  core.defineResource('set_filing', async ({ orgId }) => {
    const { staff } = await pay().disputes.list(orgId);
    if (staff !== true) return { staff:false, waiting:[] };
    return { staff:true, waiting:arr((await pay().request('/staff/dispute-responses?status=submitted')).disputes) };
  });

  // ---- Parts of the page ---------------------------------------------------------------------------------------

  const field = (label, input, { wide = false, id = '' } = {}) => `<label class="fms-field${wide ? ' wide' : ''}"${id ? ` data-key="${esc(id)}"` : ''}><span>${esc(label)}</span>${input}</label>`;
  const unit = (input, after) => `<span class="fmf-unit">${input}<i>${esc(after)}</i></span>`;
  const toggle = (label, on, attrs, tooltip = '') => `<label class="fms-switch"><span${tip(tooltip)}>${esc(label)}</span><input type="checkbox" role="switch" ${attrs}${on ? ' checked' : ''}></label>`;
  const fact = (label, value) => (value ? `<div class="fmf-fact" data-key="${esc(label)}"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>` : '');
  const percentOf = (bps) => new Intl.NumberFormat(core.locale(), { style:'percent', maximumFractionDigits:2 }).format(num(bps) / 10000);
  const plain = (value) => (value === null || value === undefined ? '' : String(value));

  function mount(host, ctx){
    const data = ctx.data, orgId = ctx.orgId, project = clean(ctx.scope.project_id), branch = clean(ctx.scope.branch_id || window.__APP?.userBranchId);
    const companyName = core.queryName('set_company', { branch_id:branch });
    const names = { company:companyName, reminders:'set_reminders', online:'set_online', quickbooks:'set_quickbooks', financing:'set_financing', filing:'set_filing', retainage:core.queryName('set_retainage', { project_id:project }) };
    let dead = false, removed = null, undoTimer = 0;
    const read = (source) => data.get(names[source]);

    // ---- Saving ----
    /*
     * What was changed waits here, by section and key, until the server has it; a field always shows this before the
     * saved value, so a refresh or a refusal never takes back what someone typed. Each source saves one change at a time.
     */
    const waiting = new Map(), errors = new Map(), lines = new Map(), said = new Map();
    const at = (section, key) => `${section}.${key}`;
    const value = (section, key, saved) => (waiting.has(at(section, key)) ? waiting.get(at(section, key)).shown : saved);
    /** `shown` is what the field says, `next` what is saved; `next` undefined: not one that can be saved yet, `why` says so. */
    function change(section, key, shown, next, { soon = false, why = '' } = {}){
      const id = at(section, key);
      clearTimeout(waiting.get(id)?.timer);
      const entry = { section, key, shown, next, timer:0 };
      waiting.set(id, entry);
      if (next === undefined) { errors.set(id, why); draw(section); return; }
      if (errors.delete(id)) draw(section);
      if (soon) entry.timer = setTimeout(() => void flush(section), TYPING_MS); else void flush(section);
    }
    const SAVES = {
      // What is in the bank is in the figures and the chart behind this window.
      cash:(changes) => company({ cash:changes }).then(() => { window.dispatchEvent(new Event('fm:payments:updated')); }),
      reminders:(changes) => pay().request(orgPath(orgId, '/reminders'), { method:'PUT', body:changes }).then((answer) => data.put(names.reminders, () => answer.reminders)),
      retainage:async (changes) => {
        if ('project' in changes) await pay().request(orgPath(orgId, `/projects/${encodeURIComponent(project)}/retainage`), { method:'PUT', body:{ retainage_percent:changes.project } }).then((answer) => data.put(names.retainage, () => answer));
        if ('percent' in changes) await company({ retainage:{ percent:changes.percent } });
      },
      categories:(changes) => company({ categories:changes.list }), invoices:(changes) => company({ invoices:changes }), receipts:(changes) => company({ receipts:changes }),
      // The same switches as the Apps page: what else reads them is told.
      financing:async (changes) => {
        const { value:answer } = await core.operate('financing.settings.save', orgId, changes);
        data.put(names.financing, () => obj(answer.settings));
        await (window.Portal?.capabilities || window.PlatformAPI.capabilities).load(...(window.Portal?.capabilities ? [] : [orgId]), { refresh:true });
      },
      record:(changes) => company({ record_payment:{ required:changes } })
    };
    const company = (changes) => api().saveSettings(orgId, changes, { branch_id:branch }).then((answer) => data.put(names.company, () => answer.settings));
    function flush(section){
      const line = (lines.get(section) || Promise.resolve()).then(async () => {
        const mine = [...waiting.values()].filter((entry) => entry.section === section && entry.next !== undefined && !entry.sent);
        if (!mine.length) return;
        mine.forEach((entry) => { clearTimeout(entry.timer); entry.sent = true; });
        say(section, 'saving');
        try {
          await SAVES[section](Object.fromEntries(mine.map((entry) => [entry.key, entry.next])));
          // What was typed since stays; the rest is the server's now.
          for (const entry of mine) if (waiting.get(at(section, entry.key)) === entry) { waiting.delete(at(section, entry.key)); errors.delete(at(section, entry.key)); }
          say(section, 'saved');
        } catch (error) {
          for (const entry of mine) { entry.sent = false; if (waiting.get(at(section, entry.key)) === entry) errors.set(at(section, entry.key), clean(error?.message) || t('set_not_saved', 'Not saved')); }
          say(section, 'failed');
        }
        draw(section);
      });
      lines.set(section, line);
      return line;
    }
    const flushAll = () => { for (const section of new Set([...waiting.values()].filter((entry) => entry.next !== undefined).map((entry) => entry.section))) void flush(section); };
    function say(section, state){
      const mark = host.querySelector(`[data-said="${section}"]`);
      clearTimeout(said.get(section));
      if (dead || !mark) return;
      const words = { saving:['', t('saving', 'Saving')], saved:['fa-check', t('saved', 'Saved')], failed:['fa-triangle-exclamation', t('set_not_saved', 'Not saved')] }[state];
      mark.className = `fmf-said ${state} on`;
      mark.innerHTML = state === 'failed' ? `${ui.icon(words[0])}<span>${esc(words[1])}</span><button type="button" class="fmf-link" data-again="${section}">${esc(t('try_again', 'Try again'))}</button>` : `${ui.icon(words[0])}<span>${esc(words[1])}</span>`;
      if (state === 'saved') said.set(section, setTimeout(() => mark.classList.remove('on'), 1800));
    }

    // ---- Sections ----
    // Which refusals the section has said at the field itself; the rest are said under it.
    const told = new Set();
    const wrong = (section, key) => { told.add(at(section, key)); return errors.get(at(section, key)) || ''; };
    const untold = (section) => [...new Set([...errors].filter(([id]) => id.startsWith(`${section}.`) && !told.has(id)).map(([, why]) => why))].map((why) => `<em class="fmf-set-error" role="alert">${esc(why)}</em>`).join('');
    const control = (section, key, saved, { type = 'text', attrs = '', after = '', kind = 'text', wide = false, label, rows = 0, id = '' }) => {
      const now = esc(plain(value(section, key, saved))), data_ = `data-set="${section}.${key}" data-kind="${kind}" ${attrs}`, bad = wrong(section, key);
      const input = rows ? `<textarea class="fms-input" rows="${rows}" ${data_}>${now}</textarea>` : `<input class="fms-input" type="${type}" value="${now}" autocomplete="off" ${data_}${bad ? ' aria-invalid="true"' : ''}>`;
      return field(label, `${after ? unit(input, after) : input}${bad ? `<em role="alert">${esc(bad)}</em>` : ''}`, { wide, id }).replace('class="fms-field', `class="fms-field${bad ? ' bad' : ''}`);
    };
    const whole = 'inputmode="numeric"', decimal = 'inputmode="decimal"';

    const SECTIONS = {
      online:{ title:() => t('online_payments', 'Online payments'), source:'online', shown:() => feature('money.merchant_processing'), html(now){
        const on = now.ready, state = on ? ['ok', t('online_on', 'On')] : now.status === 'DECLINED' ? ['danger', t('online_declined', 'Declined')] : now.status === 'NEED_INFORMATION' ? ['warn', t('online_needs', 'More information needed')]
          : now.status === 'APPROVED' ? ['warn', t('online_paused', 'Paused')] : now.started && now.status && now.status !== 'DRAFT' ? ['info', t('online_review', 'In review')] : now.started ? ['warn', t('online_unfinished', 'Not finished')] : ['muted', t('online_off', 'Not set up')];
        const setUp = !on && !['DECLINED', 'APPROVED'].includes(now.status) && !(now.started && now.status && !['DRAFT', 'NEED_INFORMATION'].includes(now.status));
        const { card, bank } = now.fees, plus = (cents) => (num(cents) ? ` + ${money(cents)}` : '');
        const cardFee = !card ? '' : card.interchange_pass_through === true ? t('fee_interchange', 'Card network cost + {fee}', { fee:`${percentOf(card.markup_bps)}${plus(card.auth_fee_cents)}` }) : card.rate_bps !== undefined ? `${percentOf(card.rate_bps)}${plus(card.auth_fee_cents)}` : '';
        const bankFee = !bank || bank.rate_bps === undefined ? '' : `${percentOf(bank.rate_bps)}${num(bank.cap_cents) ? `, ${t('fee_at_most', 'at most {amount}', { amount:money(bank.cap_cents) })}` : ''}`;
        const last4 = clean(now.bank.last4) || clean(now.shown.bank_last4), account = [clean(now.bank.name) || clean(now.shown.bank_name), last4 ? `\u00b7\u00b7${last4}` : ''].filter(Boolean).join(' ');
        // Charges can be on with nowhere to pay the money out to.
        const gap = on ? { none:() => t('bank_missing', 'Link your bank account'), failed:() => t('bank_failed', 'Bank account not accepted'), information:() => t('bank_information', 'Bank needs more information') }[clean(now.bank.state)]?.() || '' : '';
        return `<div class="fmf-set-line">${ui.status({ tone:state[0], label:state[1] })}<span class="fms-gap"></span>${setUp ? ui.button({ label:now.started ? t('finish_setup', 'Finish setup') : t('set_up', 'Set up'), tone:'primary', attrs:'data-act="online"' }) : on && now.portal ? ui.button({ label:t('payment_account', 'Payment account'), icon:'fa-arrow-up-right-from-square', attrs:'data-act="account"' }) : ''}</div>
          ${on ? `<dl class="fmf-facts">${fact(t('method_card', 'Card'), cardFee)}${fact(t('method_ach', 'Bank transfer'), bankFee)}${num(now.fees.platform_fee_cents) ? fact(t('fee_monthly', 'Monthly'), money(now.fees.platform_fee_cents)) : ''}${gap ? '' : fact(t('paid_into', 'Paid into'), account)}</dl>` : ''}${gap ? `<div class="fmf-set-line">${ui.status({ tone:'warn', label:gap })}<span class="fms-gap"></span>${ui.button({ label:t('open_bank', 'Bank account'), icon:'fa-building-columns', tone:'primary', attrs:'data-act="online"' })}</div>` : ''}`;
      } },
      invoices:{ title:() => t('invoices', 'Invoices'), source:'company', html({ invoices:now }){
        const taxed = value('invoices', 'sales_tax_enabled', now.sales_tax_enabled);
        return `<div class="fms-row">${control('invoices', 'default_due_days', now.default_due_days, { label:t('due_after', 'Due after'), after:t('days', 'days'), kind:'days', attrs:whole })}
            ${control('invoices', 'number_prefix', now.number_prefix, { label:t('number_prefix', 'Number starts with'), attrs:'maxlength="12"' })}${control('invoices', 'next_number', now.next_number, { label:t('next_number', 'Next number'), kind:'next', attrs:`${whole} placeholder="${esc(t('automatic', 'Automatic'))}"` })}</div>
          <div class="fmf-set-pair">${toggle(t('sales_tax', 'Sales tax'), taxed, 'data-set="invoices.sales_tax_enabled" data-kind="switch"')}<div class="fms-folded${taxed ? ' open' : ''}"><div>${control('invoices', 'default_sales_tax_percent', now.default_sales_tax_percent, { label:t('tax_rate', 'Rate'), after:'%', kind:'percent', attrs:decimal })}</div></div></div>
          ${control('invoices', 'note', now.note, { label:t('invoice_note', 'Note on every invoice'), rows:2, wide:true, attrs:'maxlength="2000"' })}${control('invoices', 'refund_policy', now.refund_policy, { label:t('refund_policy', 'Terms shown when paying online'), rows:2, wide:true, attrs:'maxlength="2000"' })}`;
      } },
      reminders:{ title:() => t('reminders', 'Payment reminders'), source:'reminders', html(now){
        const on = value('reminders', 'enabled', now.enabled), steps = stepsNow(), bad = wrong('reminders', 'steps') || wrong('reminders', 'enabled');
        return `${toggle(t('reminders_on', 'Email customers automatically'), on, 'data-set="reminders.enabled" data-kind="switch"')}
          <div class="fms-folded${on ? ' open' : ''}" data-key="steps"><div><ul class="fmf-steps">${steps.map((step) => `<li data-key="${esc(step.id)}" data-step="${esc(step.id)}"><div class="fmf-step">
              <button type="button" class="fmf-step-open" data-step-open aria-expanded="${opened.has(step.id)}">${ui.icon('fa-chevron-right')}<span><b>${esc(whenWord(step.offset_days))}</b><small>${inWords(step.subject)}</small></span></button>${ui.iconButton({ label:t('remove', 'Remove'), icon:'fa-trash', attrs:'data-step-remove' })}</div>
              <div class="fms-folded${opened.has(step.id) ? ' open' : ''}"><div class="fmf-step-body"><div class="fms-row">${field(t('days', 'days').replace(/^./, (letter) => letter.toUpperCase()), `<input class="fms-input" value="${esc(step.typed ?? Math.abs(step.offset_days))}" data-step-days ${whole}>`)}${field(t('when', 'When'), ui.select({ value:step.offset_days < 0 ? 'before' : 'after', label:t('when', 'When'), attrs:'data-step-side', options:[{ value:'before', label:t('before_due', 'Before it is due') }, { value:'after', label:t('after_due', 'After it is due') }] }))}</div>
                <div data-mail="${esc(step.id)}" data-key="mail"></div></div></div></li>`).join('')}</ul>
            ${bad ? `<em class="fmf-set-error" role="alert">${esc(bad)}</em>` : ''}${steps.length < 12 ? ui.button({ label:t('add_reminder', 'Add reminder'), icon:'fa-plus', tone:'quiet', attrs:'data-step-add' }) : ''}</div></div>`;
      } },
      retainage:{ title:() => t('retainage', 'Retainage'), tooltip:() => t('retainage_tip', 'Held back on each invoice until the job is accepted'), source:'company', also:project ? 'retainage' : '', html({ retainage:now }){
        const own = project ? obj(read('retainage')) : null;
        return `<div class="fms-row">${control('retainage', 'percent', now.percent, { label:t('retainage_new', 'New projects'), after:'%', kind:'held', attrs:decimal })}${own && 'retainage_percent' in own ? control('retainage', 'project', own.retainage_percent, { label:t('retainage_project', 'This project'), after:'%', kind:'held', attrs:decimal }) : ''}</div>`;
      } },
      categories:{ title:() => t('expense_categories', 'Expense categories'), source:'company', html(){
        const bad = wrong('categories', 'list'), at_ = bad ? new Map(categoriesNow().map((one) => [one.id, categoryWrong(one)]).filter(([, why]) => why)) : new Map();
        return `<ul class="fmf-categories">${categoriesNow().map((one) => `<li data-key="${esc(one.id)}" data-category="${esc(one.id)}" class="${one.hidden ? 'hidden' : ''}"><input class="fms-input" value="${esc(one.label)}" maxlength="60" aria-label="${esc(t('category_name', 'Category name'))}" data-category-name>
            ${one.built_in ? ui.iconButton({ label:one.hidden ? t('show', 'Show') : t('hide', 'Hide'), icon:one.hidden ? 'fa-eye-slash' : 'fa-eye', attrs:'data-category-hide', pressed:!!one.hidden }) : ui.iconButton({ label:t('remove', 'Remove'), icon:'fa-trash', attrs:'data-category-remove' })}${at_.has(one.id) ? `<em class="fmf-set-error" data-key="wrong" role="alert">${esc(at_.get(one.id))}</em>` : ''}</li>`).join('')}</ul>
          ${bad && !at_.size ? `<em class="fmf-set-error" role="alert">${esc(bad)}</em>` : ''}<div class="fmf-set-line">${ui.button({ label:t('add_category', 'Add category'), icon:'fa-plus', tone:'quiet', attrs:'data-category-add' })}${removed ? `<span class="fmf-undo fms-enter" data-key="undo">${esc(t('removed_name', '{name} removed', { name:removed.one.label }))} <button type="button" class="fmf-link" data-undo>${esc(t('undo', 'Undo'))}</button></span>` : ''}</div>`;
      } },
      receipts:{ title:() => t('receipts', 'Receipts'), source:'company', html({ receipts:now }){
        const one = (key, label, tooltip = '') => toggle(label, value('receipts', key, now[key]), `data-set="receipts.${key}" data-kind="switch"`, tooltip);
        return `${one('require_date', t('receipt_date', 'Purchase date needed'))}${one('require_time', t('receipt_time', 'Purchase time needed'))}${one('auto_categorize', t('receipt_sort', 'Sort into categories automatically'))}`;
      } },
      record:{ title:() => t('payment_details', 'Payment details needed'), tooltip:() => t('payment_details_tip', 'What must be filled in when a payment is recorded'), source:'company', shown:() => !!intake(), html({ record_payment:now }){
        const { recordKinds:kinds, recordFields:fields } = intake();
        return `<ul class="fmf-needs">${kinds.map((kind) => { const list = arr(value('record', kind.id, obj(now.required)[kind.id])); return `<li data-key="${esc(kind.id)}"><span>${ui.icon(kind.icon)}${esc(kind.label)}</span><div role="group" aria-label="${esc(kind.label)}">${fields.filter((entry) => !entry.kinds || entry.kinds.includes(kind.id)).map((entry) => `<button type="button" class="fms-chip" data-need="${esc(kind.id)}|${esc(entry.id)}" aria-pressed="${list.includes(entry.id)}">${esc(entry.label)}</button>`).join('')}</div></li>`; }).join('')}</ul>`;
      } },
      cash:{ title:() => t('cash_ahead', 'Cash ahead'), source:'company', html({ cash:now }){
        const known = now.opening_balance_cents !== null && now.opening_balance_cents !== undefined;
        return `<div class="fms-row">${control('cash', 'opening_balance_cents', known ? (now.opening_balance_cents / 100).toLocaleString('en-US', { minimumFractionDigits:2, maximumFractionDigits:2 }) : '', { label:t('bank_balance', 'Bank balance'), kind:'money', attrs:`${decimal} placeholder="${esc(t('not_set', 'Not set'))}"` })}
          ${control('cash', 'opening_balance_on', now.opening_balance_on, { label:t('balance_as_of', 'On'), type:'date', kind:'date' })}
          ${control('cash', 'clearing_hours', num(now.clearing_hours) / 24, { label:t('clears_after', 'Payments clear after'), after:t('days', 'days'), kind:'clearing', attrs:decimal })}</div>`;
      } },
      financing:{ title:() => t('customer_financing', 'Customer financing'), tooltip:() => t('customer_financing_tip', 'Where customers see how to pay over time'), source:'financing', shown:() => core.turnedOn('financing.offers') && PLACES.some(placeable) && ctx.can('settings.financing'), html(now){
        const one = (key, label) => placeable(key) ? toggle(label, value('financing', key, now[key]), `data-set="financing.${key}" data-kind="switch"`) : '';
        return `${one('portal', t('financing_portal', 'Customer portal'))}${one('documents', t('financing_documents', 'Documents'))}${one('email', t('financing_email', 'Emails with a document'))}`;
      } },
      quickbooks:{ title:() => t('quickbooks', 'QuickBooks'), source:'quickbooks', shown:() => feature('integrations.quickbooks'), html(now){
        const connected = !!now.status && now.status !== 'authorizing', state = !connected ? ['muted', t('qb_off', 'Not connected')] : now.error || now.status === 'error' ? ['danger', t('qb_problem', 'Not syncing')] : now.on ? ['ok', t('qb_on', 'Syncing')] : ['warn', t('qb_unfinished', 'Not started')];
        return `<div class="fmf-set-line">${ui.status({ tone:state[0], label:state[1] })}<span class="fms-gap"></span>${connected && now.on ? ui.button({ label:t('sync_now', 'Sync now'), icon:'fa-rotate', attrs:'data-act="sync"' }) : ''}${ui.button({ label:connected ? t('open_settings', 'Settings') : t('connect', 'Connect'), attrs:'data-act="quickbooks"' })}</div>
          ${connected ? `<dl class="fmf-facts">${fact(t('company', 'Company'), now.company)}${fact(t('last_sync', 'Last sync'), now.at ? core.dateTimeLabel(now.at) : '')}${now.error ? fact(t('problem', 'Problem'), now.error) : ''}${now.failed ? `<div class="fmf-fact" data-key="failed"><dt>${esc(t('qb_not_sent', 'Not sent'))}</dt><dd><button type="button" class="fmf-link" data-act="failed">${esc(num(now.failed))}</button></dd></div>` : ''}</dl>` : ''}`;
      } }
    };
    SECTIONS.filing = { title:() => t('dispute_filing', 'Dispute answers to file'), tooltip:() => t('dispute_filing_tip', 'Only FirstMate staff see this'), source:'filing', shown:() => feature('money.merchant_processing'), only:(now) => now.staff === true, html({ waiting }){
      if (!waiting.length) return `<div class="fmf-set-line">${ui.status({ tone:'ok', label:t('nothing_to_file', 'Nothing to file') })}</div>`;
      return `<ul class="fmf-steps">${waiting.map((one) => {
        const answer = obj(one.response), id = `${clean(one.organization_id)}/${clean(one.id)}`, on = opened.has(id), said = [[t('customer_says', 'What the customer says'), clean(answer.category || one.reason).replace(/_/g, ' ')], [t('why_yours', 'Why the charge is right'), answer.summary], ...Object.entries(obj(answer.evidence)).map(([key, text]) => [key.replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase()), text])];
        return `<li data-key="${esc(id)}" data-filing="${esc(id)}"><div class="fmf-step"><button type="button" class="fmf-step-open" data-step-open aria-expanded="${on}">${ui.icon('fa-chevron-right')}<span><b>${esc(clean(one.organization_name))}</b><small>${esc([answer.decision === 'accept' ? t('accept_it', 'Accept it') : t('contest', 'Contest it'), money(one.amount_cents, one.currency), clean(one.due_date) ? t('answer_by', 'Answer by {date}', { date:dateLabel(clean(one.due_date).slice(0, 10)) }) : ''].filter(Boolean).join(' \u00b7 '))}</small></span></button></div>
          <div class="fms-folded${on ? ' open' : ''}"><div class="fmf-step-body"><dl class="fmf-facts">${fact(t('processor_id', 'Processor\u2019s number'), clean(one.provider_dispute_id || one.id))}${said.map(([label, text]) => fact(label, clean(text))).join('')}</dl>
            ${arr(answer.attachments).map((file) => `<a class="fmf-link" target="_blank" rel="noopener" href="${esc(pay().url(`/staff/organizations/${encodeURIComponent(one.organization_id)}/disputes/${encodeURIComponent(one.id)}/evidence/${encodeURIComponent(file.media_id)}`))}">${ui.icon('fa-paperclip')} ${esc(clean(file.label || file.file_name))}</a>`).join('')}
            <div class="fmf-set-line">${ui.button({ label:t('mark_filed', 'Mark filed'), icon:'fa-check', tone:'primary', attrs:'data-file="filed"' })}${ui.button({ label:t('send_back', 'Send back'), icon:'fa-reply', attrs:'data-file="return"' })}</div></div></div></li>`;
      }).join('')}</ul>`;
    } };
    async function file(id, action, button){
      const [company, dispute] = id.split('/'), send = (note = '') => pay().request(`/staff/organizations/${encodeURIComponent(company)}/disputes/${encodeURIComponent(dispute)}/response`, { method:'POST', body:{ action, ...(note ? { note } : {}) } });
      const done = action === 'filed' ? await ctx.perform(() => send(), { root:button.closest('li') })
        : await ui.form(button, { title:t('send_back_why', 'What do they need to change?'), submitLabel:t('send_back', 'Send back'), fields:[{ id:'note', label:t('memo', 'Note'), required:true }], submit:({ note }) => send(note) });
      if (done) void data.reload([names.filing]);
    }
    const intake = () => { const kit = window.FirstMatePaymentIntake; return arr(kit?.recordKinds).length && arr(kit?.recordFields).length ? kit : null; };
    const shown = Object.entries(SECTIONS).filter(([id, section]) => !arr(ctx.params.hide).includes(id) && (!section.shown || section.shown()));

    // ---- Reminder steps ----
    const opened = new Set();
    // What a reminder can say, and what it says for the example in the editor; the editor knows the company's name itself.
    const INSERTS = [['customer', () => t('insert_customer', 'Customer'), () => 'Alex Rivera'], ['invoice', () => t('insert_invoice', 'Invoice number'), () => 'INV-1042'], ['amount', () => t('insert_amount', 'Amount'), () => core.money(125000)], ['due_date', () => t('insert_due', 'Due date'), () => core.dateLabel(core.today())], ['days_past_due', () => t('insert_late', 'Days late'), () => '3'], ['company', () => t('insert_company', 'Your company'), null]];
    /** A subject as it is read: what is filled in by its name, not its code. */
    const inWords = (text) => esc(text).replace(/\{(\w+)\}/g, (code, word) => { const known = INSERTS.find(([id]) => id === word); return known ? `<i>${esc(known[1]())}</i>` : code; });
    /** The words are written in the one message editor (docs/architecture/message-editor.md), as the email arrives; it writes {{x}}, a reminder keeps {x}. */
    const mails = new Map(), toMail = (text) => clean(text).replace(/\{(\w+)\}/g, '{{$1}}'), fromMail = (text) => String(text ?? '').replace(/\{\{\s*(\w+)\s*\}\}/g, '{$1}');
    let mailKit = null;
    const messageEditor = () => (mailKit = mailKit || (async () => { if (!window.FirstMateMessageEditor) await window.FirstMateEmbeddableApps?.need?.('FirstMateMessageEditor'); if (!window.FirstMateMessageEditor) { await core.library('message-editor/message-format.js'); await core.library('message-editor/message-editor.js'); } return window.FirstMateMessageEditor; })().catch(() => { mailKit = null; return null; }));
    async function mountMails(){
      for (const [id, mail] of mails) if (!mail.place.isConnected) { mail.handle.destroy?.(); mails.delete(id); }
      const wanted = [...host.querySelectorAll('[data-mail]')].filter((place) => opened.has(place.dataset.mail) && !mails.has(place.dataset.mail));
      if (!wanted.length) return;
      const kit = await messageEditor();
      if (!kit || dead) return;
      for (const place of wanted) {
        const id = place.dataset.mail, step = stepsNow().find((one) => one.id === id);
        if (!step || mails.has(id) || !place.isConnected) continue;
        const handle = kit.mount(place, { key:`payment_reminder.${id}`, channels:['email'], rich:false, compact:false, label:whenWord(step.offset_days), max:{ subject:300, body:4000 }, value:{ subject:toMail(step.subject), body:toMail(step.message) },
          variables:INSERTS.map(([key, label, says]) => ({ key, label:label(), ...(says ? {} : { as:'company_name' }) })), samples:[{ id:'example', name:'Alex Rivera', values:Object.fromEntries(INSERTS.filter(([, , says]) => says).map(([key, , says]) => [key, says()])) }],
          onChange(next){ const now = obj(next); editStep(id, { subject:fromMail(now.subject), message:fromMail(now.body) }, { soon:true }); } });
        mails.set(id, { place, handle });
      }
    }
    const stepsNow = () => arr(value('reminders', 'steps', obj(read('reminders')).steps));
    const whenWord = (days) => (days === 0 ? t('on_due_day', 'On the due date') : days < 0 ? (days === -1 ? t('day_before', '1 day before') : t('days_before', '{count} days before', { count:-days })) : days === 1 ? t('day_after', '1 day after') : t('days_after', '{count} days after', { count:days }));
    function setSteps(steps, how){
      const empty = steps.find((step) => !clean(step.subject) || !clean(step.message)), odd = steps.find((step) => step.typed !== undefined), twice = new Set(steps.map((step) => step.offset_days)).size < steps.length;
      change('reminders', 'steps', steps, empty || odd || twice ? undefined : steps.map(({ id, offset_days, subject, message }) => ({ id, offset_days, subject:clean(subject), message:clean(message) })), { ...how, why:odd ? t('days_wrong', 'Days: a whole number up to 60') : twice ? t('step_twice', 'Two reminders on the same day') : t('step_empty', 'Fill in the subject and the message') });
    }
    const editStep = (id, next, how) => setSteps(stepsNow().map((step) => { if (step.id !== id) return step; const made = { ...step, ...next }; if (made.typed === undefined) delete made.typed; return made; }), how);

    // ---- Categories ----
    const categoriesNow = () => arr(value('categories', 'list', obj(read('company')).categories));
    /** A name can be said once: what was changed is what is wrong, not the one that had it. */
    function categoryWrong(one, list = categoriesNow()){
      const same = (label, other) => clean(label).toLowerCase() === clean(other).toLowerCase(), before = arr(obj(read('company')).categories).find((saved) => saved.id === one.id);
      if (!clean(one.label)) return t('category_empty', 'Give it a name');
      return !(before && same(before.label, one.label)) && list.some((other) => other.id !== one.id && same(other.label, one.label)) ? t('category_there', 'There is one with that name') : '';
    }
    function setCategories(list, how){
      const why = list.map((one) => categoryWrong(one, list)).find(Boolean);
      // Half a name is not a mistake yet.
      if (why && how?.soon) { clearTimeout(waiting.get('categories.list')?.timer); waiting.set('categories.list', { section:'categories', key:'list', shown:list, next:undefined }); return; }
      change('categories', 'list', list, why ? undefined : list.map(({ id, label, hidden }) => ({ id, label:clean(label), ...(hidden ? { hidden:true } : {}) })), { ...how, why });
    }
    function categoryId(label, list){
      const base = `custom_${clean(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'category'}`, taken = new Set(list.map((one) => one.id));
      let id = base; for (let index = 2; taken.has(id); index += 1) id = `${base}_${index}`;
      return id;
    }

    // ---- Drawing ----
    host.innerHTML = `<div class="fmf-settings">${shown.map(([id, section]) => `<section data-section="${id}"${section.only ? ' hidden' : ''}><header><h3${tip(section.tooltip?.())}>${esc(section.title())}</h3><span class="fmf-said" data-said="${id}" role="status"></span></header><div data-body></div></section>`).join('')}</div>`;
    const bodyOf = (id) => host.querySelector(`[data-section="${id}"]>[data-body]`);
    function draw(id){
      if (dead) return;
      const section = SECTIONS[id], body = bodyOf(id);
      if (!body) return;
      const now = read(section.source), error = data.error(names[section.source]);
      if (section.only) { body.closest('section').hidden = !now || !section.only(now); if (!now) return; }
      if (!now && error) { body.innerHTML = `<div class="fmf-set-line fmf-set-failed">${ui.icon('fa-triangle-exclamation')}<span>${esc(error)}</span>${ui.button({ label:t('try_again', 'Try again'), icon:'fa-rotate', attrs:`data-reload="${esc(section.source)}"` })}</div>`; return; }
      if (body.querySelector('.fmf-set-failed')) body.replaceChildren();
      told.clear();
      ui.patch(body, now ? `${section.html(now)}${untold(id)}` : '<div class="fmf-set-wait" aria-hidden="true"><i class="fms-wait"></i><i class="fms-wait"></i></div>', { keep:(node) => node.parentElement?.hasAttribute('data-mail') });
      if (id === 'reminders') void mountMails();
    }
    const drawAll = () => shown.forEach(([id]) => draw(id));
    const sources = [...new Set(shown.flatMap(([, section]) => [section.source, section.also]).filter(Boolean))];
    const watch = data.watch(sources.map((source) => names[source]), (changed) => { for (const [id, section] of shown) if ([section.source, section.also].some((source) => source && changed.includes(names[source]))) draw(id); land(); });
    // The section it was opened for stays at the top while those above it still load, until the person takes over.
    let landing = '';
    function land(){
      const at = landing && host.querySelector(`[data-section="${CSS.escape(landing)}"]`);
      if (!at) return;
      at.scrollIntoView({ block:'start' });
      if (sources.some((source) => data.loading(names[source]))) return;
      landing = '';
      if (matchMedia('(pointer:fine)').matches) at.querySelector('input:not([type=checkbox])')?.focus({ preventScroll:true });
    }
    const leave = () => { landing = ''; };

    // ---- What a field's words mean ----
    const wrongNumber = t('number_wrong', 'Enter a number'), numberOf = (text) => { const raw = clean(text).replace(/[%\s]/g, '').replace(',', '.'); return /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : NaN; };
    const between = (text, most, round) => { const number = numberOf(text); return Number.isFinite(number) && number <= most && (!round || Number.isInteger(number)) ? number : undefined; };
    const KINDS = {
      text:(text) => [clean(text)], date:(text) => [text],
      percent:(text) => { const next = between(clean(text) || '0', 99.99); return [next, t('percent_wrong', 'Between 0 and 99.99')]; },
      held:(text) => [between(clean(text) || '0', 99), t('held_wrong', 'Between 0 and 99')],
      days:(text) => [between(clean(text) || '0', 365, true), t('days_whole', 'Whole days, up to 365')],
      clearing:(text) => { const next = between(clean(text) || '0', 14); return [next === undefined ? undefined : Math.round(next * 24), t('clearing_wrong', 'Up to 14 days')]; },
      next:(text) => (clean(text) ? [between(text, 999999999, true) || undefined, wrongNumber] : [null]),
      money:(text) => { if (!clean(text)) return [null]; const cents = core.centsOf(text); return [cents === null ? undefined : /^\s*[(\-\u2212]/.test(text) ? -cents : cents, wrongNumber]; }
    };
    function typed(input, soon){
      const [section, key] = input.dataset.set.split('.'), [next, why] = KINDS[input.dataset.kind](input.value);
      // While someone is still typing, half a number is not a mistake yet.
      if (next === undefined && soon) { waiting.set(at(section, key), { section, key, shown:input.value, next:undefined }); return; }
      change(section, key, input.value, next, { soon, why });
    }

    function onInput(event){
      const input = event.target, step = input.closest('[data-step]')?.dataset.step, category = input.closest('[data-category]')?.dataset.category;
      if (input.matches('[data-set]:not([data-kind="switch"]):not([type="date"])')) typed(input, true);
      else if (input.matches('[data-category-name]')) setCategories(categoriesNow().map((one) => (one.id === category ? { ...one, label:input.value } : one)), { soon:true });
    }
    function onChange(event){
      const input = event.target, step = input.closest('[data-step]');
      if (input.matches('[data-kind="switch"]')) { const [section, key] = input.dataset.set.split('.'); change(section, key, input.checked, input.checked); draw(section); }
      else if (input.matches('[data-set]')) { const [section, key] = input.dataset.set.split('.'); if (waiting.has(at(section, key)) || input.type === 'date') typed(input, false); }
      else if (input.matches('[data-step-days],[data-step-side]')) {
        const text = step.querySelector('[data-step-days]').value, days = between(text, 60, true), side = step.querySelector('[data-step-side]').value === 'before' ? -1 : 1;
        editStep(step.dataset.step, days === undefined ? { typed:text } : { offset_days:days === 0 ? 0 : days * side, typed:undefined }, {});
        draw('reminders');
      } else if (input.matches('[data-category-name]')) { setCategories(categoriesNow()); void flush('categories'); }
    }
    async function onClick(event){
      const at_ = event.target, button = at_.closest('button');
      if (!button) return;
      const step = button.closest('[data-step]')?.dataset.step, category = button.closest('[data-category]')?.dataset.category, has = (name) => button.hasAttribute(`data-${name}`);
      if (has('reload')) { bodyOf(button.closest('[data-section]').dataset.section).replaceChildren(); void data.reload([names[button.dataset.reload]]); draw(button.closest('[data-section]')?.dataset.section); }
      else if (has('again')) void flush(button.dataset.again);
      else if (has('need')) { const [kind, id] = button.dataset.need.split('|'), now = arr(value('record', kind, obj(obj(obj(read('company')).record_payment).required)[kind])), next = now.includes(id) ? now.filter((one) => one !== id) : [...now, id]; change('record', kind, next, next); draw('record'); }
      else if (has('step-open')) { const id = step || button.closest('[data-filing]').dataset.filing; if (opened.has(id)) opened.delete(id); else opened.add(id); draw(step ? 'reminders' : 'filing'); }
      else if (has('file')) void file(button.closest('[data-filing]').dataset.filing, button.dataset.file, button);
      else if (has('step-remove')) { if (stepsNow().length === 1) { change('reminders', 'enabled', false, false); } setSteps(stepsNow().filter((one) => one.id !== step)); draw('reminders'); }
      else if (has('step-add')) {
        const list = stepsNow(), last = [...list].sort((a, b) => a.offset_days - b.offset_days).at(-1), id = `step_${Date.now().toString(36)}`;
        opened.add(id); setSteps([...list, { id, offset_days:last ? Math.min(60, Math.max(0, last.offset_days) + 7) : 3, subject:last?.subject || t('reminder_subject', 'Invoice {invoice} is due', { invoice:'{invoice}' }), message:last?.message || t('reminder_message', 'Hi {customer}, {amount} is due on {due_date}.', { customer:'{customer}', amount:'{amount}', due_date:'{due_date}' }) }]);
        draw('reminders'); host.querySelector(`[data-step="${id}"] [data-step-days]`)?.focus();
      }
      else if (has('category-hide')) { setCategories(categoriesNow().map((one) => (one.id === category ? { ...one, hidden:!one.hidden } : one))); draw('categories'); }
      else if (has('category-remove')) {
        const list = categoriesNow(), index = list.findIndex((one) => one.id === category);
        removed = { one:list[index], index }; clearTimeout(undoTimer); undoTimer = setTimeout(() => { removed = null; draw('categories'); }, 6000);
        setCategories(list.filter((one) => one.id !== category)); draw('categories');
      }
      else if (has('undo')) { const list = [...categoriesNow()]; list.splice(removed.index, 0, removed.one); removed = null; clearTimeout(undoTimer); setCategories(list); draw('categories'); }
      else if (has('category-add')) {
        const named = await ui.form(button, { title:t('add_category', 'Add category'), align:'start', submitLabel:t('add', 'Add'), fields:[{ id:'label', label:t('category_name', 'Category name'), required:true }] }), label = clean(obj(named).label).slice(0, 60), list = categoriesNow();
        if (!label || dead) return;
        if (list.some((one) => one.label.toLowerCase() === label.toLowerCase())) { errors.set('categories.list', t('category_there', 'There is one with that name')); draw('categories'); return; }
        setCategories([...list, { id:categoryId(label, list), label, hidden:false, built_in:false }]); draw('categories');
      }
      else if (button.dataset.act) void act(button.dataset.act, button);
    }

    // ---- What opens elsewhere ----
    /** The portal a project's window is in, where the main menu's Settings and payment setup are. */
    function portalWindow(){ let at_ = window; try { while (at_.parent !== at_ && at_.parent.Portal?.navigation) at_ = at_.parent; } catch (_) { /* another origin */ } return at_; }
    function openSettings(params){
      const portal = portalWindow();
      flushAll(); ctx.params.close?.();
      portal.Portal?.navigation?.navigate?.({ tab:'company_settings', settingsView:'', settingsEntity:'', ...params }, { source:'financials', ownedKeys:['tab', 'sub', 'settingsView', 'settingsEntity'] });
      // Settings opens behind this project's window: it makes room.
      const token = /^fm-project-window:(.+)$/.exec(clean(window.name))?.[1];
      try { if (token && portal.FirstMateProjectWindows?.accepts?.(token, window)) portal.FirstMateProjectWindows.close(token); } catch (_) { /* not in a project window */ }
    }
    async function act(id, button){
      if (id === 'quickbooks' || id === 'failed') openSettings({ sub:'connections' });
      else if (id === 'sync') { button.disabled = true; try { await quickbooks(orgId, '/sync', 'POST'); say('quickbooks', 'saved'); } catch (error) { core.toast(t('sync_failed', 'QuickBooks could not sync'), clean(error?.message), false); } finally { button.disabled = false; void data.reload([names.quickbooks]); } }
      else if (id === 'online') { const portal = portalWindow(); if (portal.FirstMatePaymentsSetup?.open) portal.FirstMatePaymentsSetup.open({ orgId }); else openSettings({ sub:'money', settingsView:'payments' }); }
      else if (id === 'account') {
        // Opened on the press itself: a browser stops a window that comes after an answer.
        const opened_ = window.open('', '_blank');
        try { const { url, login_url:login } = await pay().merchantPortal.loginUrl(orgId); if (opened_) opened_.location.href = clean(login || url); else window.location.assign(clean(login || url)); }
        catch (error) { opened_?.close(); core.toast(t('account_failed', 'The payment account could not be opened'), clean(error?.message), false); }
      }
    }
    const onSetup = () => void data.reload([names.online]);
    const EVENTS = [['wheel', leave], ['touchstart', leave], ['pointerdown', leave], ['input', onInput], ['change', onChange], ['click', onClick]];
    for (const [type, fn] of EVENTS) host.addEventListener(type, fn, { passive:type === 'wheel' || type === 'touchstart' });
    window.addEventListener('fm:payments-setup-updated', onSetup);
    drawAll();

    return {
      setActive(value_){ watch.pause(!value_); }, refresh:() => data.reload(),
      show(target){ landing = clean(target?.section); land(); },
      context:() => ({ settings:'financials' }),
      // What was typed last is saved, not lost, when the window closes on it.
      destroy(){ flushAll(); dead = true; mails.forEach((mail) => mail.handle.destroy?.()); clearTimeout(undoTimer); said.forEach(clearTimeout); watch.stop(); for (const [type, fn] of EVENTS) host.removeEventListener(type, fn); window.removeEventListener('fm:payments-setup-updated', onSetup); }
    };
  }

  core.defineView('settings', { mount });
})();
