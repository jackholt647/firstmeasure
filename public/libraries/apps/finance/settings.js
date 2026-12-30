/* public/libraries/apps/finance/settings.js
 *
 * The company's money settings (docs/architecture/financials-app.md): one set of pages on the settings kit
 * (docs/architecture/settings.md), the same behind the gear in Financials, in a project and in Settings › Financials.
 * A page is one or more sections below. A change saves itself and the page's header says so; one that was refused says why
 * at the field, and what was typed stays. Each section reads and saves its own part, so one that fails leaves the rest usable.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance, K = window.FirstMateSettingsKit;
  if (!core || !K) return;
  const { t, clean, obj, arr, num, esc, ui, money, dateLabel, tip, feature } = core;
  const api = () => window.FinancialsAPI, pay = () => window.PaymentsAPI;
  const orgPath = (orgId, path) => `organizations/${encodeURIComponent(orgId)}${path}`;
  const TYPING_MS = 700;

  // ---- What is read --------------------------------------------------------------------------------------------

  core.defineResource('set_company', async ({ orgId, args }) => (await api().settings(orgId, args)).settings);
  core.defineResource('set_reminders', async ({ orgId }) => (await pay().request(orgPath(orgId, '/reminders'))).reminders);
  core.defineResource('set_retainage', ({ orgId, args }) => pay().request(orgPath(orgId, `/projects/${encodeURIComponent(args.project_id)}/retainage`)));
  core.defineResource('set_online', async ({ orgId }) => {
    const [first, readiness, plans] = await Promise.all([pay().merchantConfig.get(orgId), pay().intake.readiness(orgId), pay().merchantBoarding.plans(orgId).catch(() => null)]);
    let config = obj(first.merchant_config), asked = [];
    const status = (from) => clean(obj(from.forward).boarding_status).toUpperCase(), waiting = !!clean(obj(config.forward).application_id) && !['', 'APPROVED'].includes(status(config));
    // Reading an application that is with the processor brings its status up to date.
    if (waiting) { const answer = obj(await pay().merchantBoarding.getApplication?.(orgId, clean(config.forward.application_id)).catch(() => null)); if (answer.merchant_config) config = answer.merchant_config; asked = arr(obj(answer.application).documents_requested); }
    const forward = obj(config.forward), rails = obj(forward.enabled_rails);
    return { status:status(config), started:!!clean(forward.application_id || forward.account_id), application:clean(forward.application_id), asked, simulated:clean(config.provider) === 'mock', portal:forward.merchant_portal_hidden !== true, shown:obj(forward.display), bank:obj(forward.payout_bank), ready:obj(obj(readiness).readiness).ready === true,
      // Card and bank are on until someone changes one: the server's readiness uses the same default.
      rails:forward.enabled_rails_set === true ? rails : { ...rails, card:true, bank:true },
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

  const wrongLine = (why) => (why ? `<em class="fmst-wrong" role="alert">${esc(why)}</em>` : '');
  const row = (label, control, { icon = '', note = '', why = '', id = '', tooltip = '', tag = 'div' } = {}) => `<${tag} class="fmst-row"${id ? ` data-key="${esc(id)}"` : ''}>${icon ? `<span class="fmst-row-icon">${K.fa(icon)}</span>` : ''}<span class="fmst-row-text"><b${tip(tooltip)}>${esc(label)}</b>${note ? `<small>${esc(note)}</small>` : ''}${wrongLine(why)}</span>${control}</${tag}>`;
  const toggle = (label, on, attrs, { tooltip = '', icon = '' } = {}) => row(label, `<span class="fmst-switch"><input type="checkbox" role="switch" ${attrs}${on ? ' checked' : ''}><span></span></span>`, { tag:'label', tooltip, icon });
  const fold = (open, inner, key = '') => `<div class="fmst-fold${open ? ' open' : ''}"${key ? ` data-key="${key}"` : ''}${open ? '' : ' inert'}><div>${inner}</div></div>`;
  const fact = (label, value, icon = '') => (value ? row(label, `<span class="fmst-value">${esc(value)}</span>`, { id:label, icon }) : '');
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
    const waiting = new Map(), errors = new Map(), lines = new Map();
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
      ways:(changes) => pay().merchantConfig.patch(orgId, { forward:{ enabled_rails:changes } }).then(() => data.reload([names.online])),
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
    /** The page's header says it, on another page too; "Try again" there sends the same change once more. */
    const say = (section, state) => { ctx.params.told?.({ error:state === 'failed', flush:() => flush(section) }, state, state === 'failed' ? t('set_not_saved', 'Not saved') : ''); };

    // ---- Sections ----
    // Which refusals the section has said at the field itself; the rest are said under it.
    const told = new Set();
    const wrong = (section, key) => { told.add(at(section, key)); return errors.get(at(section, key)) || ''; };
    const untold = (section) => [...new Set([...errors].filter(([id]) => id.startsWith(`${section}.`) && !told.has(id)).map(([, why]) => why))].map((why) => `<div class="fmst-block" data-key="wrong">${wrongLine(why)}</div>`).join('');
    const control = (section, key, saved, { type = 'text', attrs = '', after = '', kind = 'text', label, rows = 0, width = '', tooltip = '' }) => {
      const now = esc(plain(value(section, key, saved))), data_ = `data-set="${section}.${key}" data-kind="${kind}" ${attrs}`, bad = wrong(section, key);
      if (rows) return `<label class="fmst-block"><span class="fmst-label">${esc(label)}</span><textarea class="fmst-words" rows="${rows}" ${data_}>${now}</textarea>${wrongLine(bad)}</label>`;
      return row(label, `<span class="fmst-input${bad ? ' bad' : ''}" style="width:${width || (after ? '104px' : '150px')}"><input type="${type}" value="${now}" autocomplete="off" ${data_}${bad ? ' aria-invalid="true"' : ''}>${after ? `<i>${esc(after)}</i>` : ''}</span>`, { tag:'label', why:bad, tooltip });
    };
    const whole = 'inputmode="numeric"', decimal = 'inputmode="decimal"';

    const SECTIONS = {
      online:{ title:() => '', source:'online', shown:() => feature('money.merchant_processing'), html(now){
        const on = now.ready, state = on ? ['ok', t('online_on', 'On')] : now.status === 'DECLINED' ? ['bad', t('online_declined', 'Declined')] : now.status === 'NEED_INFORMATION' ? ['warn', t('online_needs', 'More information needed')]
          : now.status === 'APPROVED' ? ['warn', t('online_paused', 'Paused')] : now.started && now.status && now.status !== 'DRAFT' ? ['', t('online_review', 'In review')] : now.started ? ['warn', t('online_unfinished', 'Not finished')] : ['', t('online_off', 'Not set up')];
        const setUp = !on && !['DECLINED', 'APPROVED', 'NEED_INFORMATION'].includes(now.status) && !(now.started && now.status && now.status !== 'DRAFT');
        const { card, bank } = now.fees, plus = (cents) => (num(cents) ? ` + ${money(cents)}` : '');
        const cardFee = !card ? '' : card.interchange_pass_through === true ? t('fee_interchange', 'Card network cost + {fee}', { fee:`${percentOf(card.markup_bps)}${plus(card.auth_fee_cents)}` }) : card.rate_bps !== undefined ? `${percentOf(card.rate_bps)}${plus(card.auth_fee_cents)}` : '';
        const bankFee = !bank || bank.rate_bps === undefined ? '' : `${percentOf(bank.rate_bps)}${num(bank.cap_cents) ? `, ${t('fee_at_most', 'at most {amount}', { amount:money(bank.cap_cents) })}` : ''}`;
        const last4 = clean(now.bank.last4) || clean(now.shown.bank_last4), account = [clean(now.bank.name) || clean(now.shown.bank_name), last4 ? `\u00b7\u00b7${last4}` : ''].filter(Boolean).join(' ');
        // Charges can be on with nowhere to pay the money out to.
        const gap = on ? { none:() => t('bank_missing', 'Link your bank account'), failed:() => t('bank_failed', 'Bank account not accepted'), information:() => t('bank_information', 'Bank needs more information') }[clean(now.bank.state)]?.() || '' : '';
        const waits = now.status === 'NEED_INFORMATION' && !on;
        return `${row(t('online_payments', 'Online payments'), `<span class="fmst-meta">${K.chip(state[1], state[0])}${setUp ? K.button(now.started ? t('finish_setup', 'Finish setup') : t('set_up', 'Set up'), 'data-act="online"', { tone:'primary' }) : ''}</span>`, { icon:'fa-bolt', id:'state' })}
          ${waits ? `<div class="fmst-block" data-key="asked">${now.asked.map((one) => `<span class="fmst-inline">${K.fa('fa-file-lines')}<span>${esc([clean(one.type).replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase()), clean(one.description)].filter(Boolean).join(': '))}</span></span>`).join('')}<textarea class="fmst-words" rows="3" data-answer aria-label="${esc(t('online_answer', 'Your answer'))}" placeholder="${esc(t('online_answer', 'Your answer'))}"></textarea>${K.button(t('online_send', 'Send and add documents'), 'data-act="answer"', { tone:'primary' })}</div>` : ''}
          ${on ? `${gap ? row(t('open_bank', 'Bank account'), `<span class="fmst-meta">${K.chip(gap, 'warn')}${K.button(t('link_bank', 'Link'), 'data-act="online"', { tone:'primary' })}</span>`, { icon:'fa-building-columns', id:'bank' }) : fact(t('paid_into', 'Paid into'), account, 'fa-building-columns')}
            ${fact(t('method_card', 'Card'), cardFee, 'fa-credit-card')}${fact(t('method_ach', 'Bank transfer'), bankFee, 'fa-money-bill-transfer')}${num(now.fees.platform_fee_cents) ? fact(t('fee_monthly', 'Monthly'), money(now.fees.platform_fee_cents), 'fa-calendar') : ''}
            ${now.portal ? `<button type="button" class="fmst-row" data-act="account" data-key="account"><span class="fmst-row-icon">${K.fa('fa-landmark')}</span><span class="fmst-row-text"><b>${esc(t('payment_account', 'Payment account'))}</b></span>${K.fa('fa-chevron-right fmst-go')}</button>` : ''}` : ''}`;
      } },
      ways:{ title:() => t('ways_online', 'Ways to pay online'), source:'online', shown:() => feature('money.merchant_processing'), only:(now) => now.ready || now.status === 'APPROVED', html(now){
        const one = (key, label, icon) => toggle(label, value('ways', key, now.rails[key] === true), `data-set="ways.${key}" data-kind="switch"`, { icon });
        return `${one('card', t('method_card', 'Card'), 'fa-credit-card')}${one('bank', t('method_ach', 'Bank transfer'), 'fa-building-columns')}${one('wallets', t('method_wallets', 'Apple Pay and Google Pay'), 'fa-wallet')}${one('terminals', t('method_terminals', 'Card reader'), 'fa-cash-register')}`;
      } },
      /* The simulator (payments.md): what the processor would do, on development data only. */
      simulator:{ title:() => t('simulator', 'Simulator'), source:'online', shown:() => feature('money.merchant_processing'), only:(now) => now.simulated, html(now){
        const act = (id, label) => K.button(label, `data-act="simulate" data-op="${id}"`);
        return `<div class="fmst-block fmst-inline wrap">${now.started && now.status !== 'APPROVED' ? act('APPROVED', t('sim_approve', 'Approve')) + act('NEED_INFORMATION', t('sim_ask', 'Ask for information')) + act('DECLINED', t('sim_decline', 'Decline')) : ''}${now.status === 'APPROVED' ? act('settle', t('sim_settle', 'Pay out')) + act('dispute', t('sim_dispute', 'Dispute a payment')) : ''}</div>`;
      } },
      invoices:{ title:() => '', source:'company', html({ invoices:now }){
        const taxed = value('invoices', 'sales_tax_enabled', now.sales_tax_enabled);
        return `${control('invoices', 'default_due_days', now.default_due_days, { label:t('due_after', 'Due after'), after:t('days', 'days'), kind:'days', attrs:whole })}
          ${control('invoices', 'number_prefix', now.number_prefix, { label:t('number_prefix', 'Number starts with'), attrs:'maxlength="12"' })}${control('invoices', 'next_number', now.next_number, { label:t('next_number', 'Next number'), kind:'next', attrs:`${whole} placeholder="${esc(t('automatic', 'Automatic'))}"` })}
          ${toggle(t('sales_tax', 'Sales tax'), taxed, 'data-set="invoices.sales_tax_enabled" data-kind="switch"')}${fold(taxed, control('invoices', 'default_sales_tax_percent', now.default_sales_tax_percent, { label:t('tax_rate', 'Rate'), after:'%', kind:'percent', attrs:decimal }), 'tax')}
          ${control('invoices', 'note', now.note, { label:t('invoice_note', 'Note on every invoice'), rows:2, attrs:'maxlength="2000"' })}${control('invoices', 'refund_policy', now.refund_policy, { label:t('refund_policy', 'Terms shown when paying online'), rows:2, attrs:'maxlength="2000"' })}`;
      } },
      reminders:{ title:() => '', source:'reminders', html(now){
        const on = value('reminders', 'enabled', now.enabled), steps = stepsNow(), bad = wrong('reminders', 'steps') || wrong('reminders', 'enabled');
        const side = (step) => `<span class="fmst-seg" role="radiogroup" aria-label="${esc(t('when', 'When'))}">${[['before', t('before_due', 'Before it is due')], ['after', t('after_due', 'After it is due')]].map(([id, label]) => `<button type="button" role="radio" data-step-side="${id}" aria-checked="${(step.offset_days < 0) === (id === 'before')}">${esc(label)}</button>`).join('')}</span>`;
        return `${toggle(t('reminders_on', 'Email customers automatically'), on, 'data-set="reminders.enabled" data-kind="switch"', { icon:'fa-envelope' })}
          ${fold(on, `${steps.map((step) => `<div data-key="${esc(step.id)}" data-step="${esc(step.id)}"><div class="fmst-row fmf-step"><button type="button" class="fmf-step-open" data-step-open aria-expanded="${opened.has(step.id)}">${K.fa('fa-chevron-right')}<span class="fmst-row-text"><b>${esc(whenWord(step.offset_days))}</b><small>${inWords(step.subject)}</small></span></button><button type="button" class="fmst-x" data-step-remove aria-label="${esc(t('remove', 'Remove'))}">${K.fa('fa-trash')}</button></div>
              ${fold(opened.has(step.id), `<div class="fmst-block fmf-step-body"><span class="fmst-inline wrap"><span class="fmst-input" style="width:104px"><input value="${esc(step.typed ?? Math.abs(step.offset_days))}" data-step-days aria-label="${esc(t('days', 'days'))}" ${whole}><i>${esc(t('days', 'days'))}</i></span>${side(step)}</span><div data-mail="${esc(step.id)}" data-key="mail"></div></div>`)}</div>`).join('')}
            ${bad ? `<div class="fmst-block" data-key="bad">${wrongLine(bad)}</div>` : ''}${steps.length < 12 ? `<div class="fmst-block" data-key="add">${K.button(t('add_reminder', 'Add reminder'), 'data-step-add', { icon:'fa-plus', tone:'quiet' })}</div>` : ''}`, 'steps')}`;
      } },
      retainage:{ title:() => t('retainage', 'Retainage'), tooltip:() => t('retainage_tip', 'Held back on each invoice until the job is accepted'), source:'company', also:project ? 'retainage' : '', html({ retainage:now }){
        const own = project ? obj(read('retainage')) : null;
        return `${control('retainage', 'percent', now.percent, { label:t('retainage_new', 'New projects'), after:'%', kind:'held', attrs:decimal })}${own && 'retainage_percent' in own ? control('retainage', 'project', own.retainage_percent, { label:t('retainage_project', 'This project'), after:'%', kind:'held', attrs:decimal }) : ''}`;
      } },
      categories:{ title:() => t('expense_categories', 'Expense categories'), source:'company', html(){
        const bad = wrong('categories', 'list'), at_ = bad ? new Map(categoriesNow().map((one) => [one.id, categoryWrong(one)]).filter(([, why]) => why)) : new Map();
        return `${categoriesNow().map((one) => `<div data-key="${esc(one.id)}" data-category="${esc(one.id)}" class="fmst-row fmf-category${one.hidden ? ' hidden' : ''}"><span class="fmf-category-name"><input value="${esc(one.label)}" maxlength="60" aria-label="${esc(t('category_name', 'Category name'))}" data-category-name>${wrongLine(at_.get(one.id))}</span>
            ${one.built_in ? `<button type="button" class="fmst-x" data-category-hide aria-pressed="${!!one.hidden}" aria-label="${esc(one.hidden ? t('show', 'Show') : t('hide', 'Hide'))}">${K.fa(one.hidden ? 'fa-eye-slash' : 'fa-eye')}</button>` : `<button type="button" class="fmst-x" data-category-remove aria-label="${esc(t('remove', 'Remove'))}">${K.fa('fa-trash')}</button>`}</div>`).join('')}
          <div class="fmst-block" data-key="add">${bad && !at_.size ? wrongLine(bad) : ''}<span class="fmst-inline wrap">${K.button(t('add_category', 'Add category'), 'data-category-add', { icon:'fa-plus', tone:'quiet' })}${removed ? `<span class="fmst-note fms-enter" data-key="undo">${esc(t('removed_name', '{name} removed', { name:removed.one.label }))} ${K.button(t('undo', 'Undo'), 'data-undo', { tone:'quiet' })}</span>` : ''}</span></div>`;
      } },
      receipts:{ title:() => t('receipts', 'Receipts'), source:'company', html({ receipts:now }){
        const one = (key, label) => toggle(label, value('receipts', key, now[key]), `data-set="receipts.${key}" data-kind="switch"`);
        return `${one('require_date', t('receipt_date', 'Purchase date needed'))}${one('require_time', t('receipt_time', 'Purchase time needed'))}${one('auto_categorize', t('receipt_sort', 'Sort into categories automatically'))}`;
      } },
      record:{ title:() => t('payment_details', 'Payment details needed'), tooltip:() => t('payment_details_tip', 'What must be filled in when a payment is recorded'), source:'company', shown:() => !!intake(), html({ record_payment:now }){
        const { recordKinds:kinds, recordFields:fields } = intake();
        return kinds.map((kind) => { const list = arr(value('record', kind.id, obj(now.required)[kind.id])); return `<div class="fmst-row fmf-need" data-key="${esc(kind.id)}"><span class="fmst-row-icon">${K.fa(kind.icon)}</span><span class="fmst-row-text"><b>${esc(kind.label)}</b></span><div class="fmf-need-of" role="group" aria-label="${esc(kind.label)}">${fields.filter((entry) => !entry.kinds || entry.kinds.includes(kind.id)).map((entry) => `<button type="button" class="fmst-choice" data-need="${esc(kind.id)}|${esc(entry.id)}" aria-pressed="${list.includes(entry.id)}">${esc(entry.label)}</button>`).join('')}</div></div>`; }).join('');
      } },
      cash:{ title:() => t('cash_ahead', 'Cash ahead'), source:'company', html({ cash:now }){
        const known = now.opening_balance_cents !== null && now.opening_balance_cents !== undefined;
        return `${control('cash', 'opening_balance_cents', known ? (now.opening_balance_cents / 100).toLocaleString('en-US', { minimumFractionDigits:2, maximumFractionDigits:2 }) : '', { label:t('bank_balance', 'Bank balance'), kind:'money', attrs:`${decimal} placeholder="${esc(t('not_set', 'Not set'))}"` })}
          ${control('cash', 'opening_balance_on', now.opening_balance_on, { label:t('balance_as_of', 'On'), type:'date', kind:'date' })}
          ${control('cash', 'clearing_hours', num(now.clearing_hours) / 24, { label:t('clears_after', 'Payments clear after'), after:t('days', 'days'), kind:'clearing', attrs:decimal })}`;
      } },
      financing:{ title:() => t('customer_financing', 'Customer financing'), tooltip:() => t('customer_financing_tip', 'Where customers see how to pay over time'), source:'financing', shown:() => core.turnedOn('financing.offers') && PLACES.some(placeable) && ctx.can('settings.financing'), html(now){
        const one = (key, label) => placeable(key) ? toggle(label, value('financing', key, now[key]), `data-set="financing.${key}" data-kind="switch"`) : '';
        return `${one('portal', t('financing_portal', 'Customer portal'))}${one('documents', t('financing_documents', 'Documents'))}${one('email', t('financing_email', 'Emails with a document'))}`;
      } },
      quickbooks:{ title:() => t('quickbooks', 'QuickBooks'), source:'quickbooks', shown:() => feature('integrations.quickbooks'), html(now){
        const connected = !!now.status && now.status !== 'authorizing', state = !connected ? ['', t('qb_off', 'Not connected')] : now.error || now.status === 'error' ? ['bad', t('qb_problem', 'Not syncing')] : now.on ? ['ok', t('qb_on', 'Syncing')] : ['warn', t('qb_unfinished', 'Not started')];
        return `${row(connected && now.company ? now.company : t('quickbooks', 'QuickBooks'), `<span class="fmst-meta">${K.chip(state[1], state[0])}${K.button(connected ? t('open_settings', 'Settings') : t('connect', 'Connect'), 'data-act="quickbooks"', { tone:connected ? '' : 'primary' })}</span>`, { icon:'fa-book', id:'state', why:now.error })}
          ${connected ? `${now.on ? row(t('last_sync', 'Last sync'), `<span class="fmst-meta"><em>${esc(now.at ? core.dateTimeLabel(now.at) : '')}</em>${K.button(t('sync_now', 'Sync now'), 'data-act="sync"', { icon:'fa-rotate' })}</span>`, { id:'sync', icon:'fa-rotate' }) : ''}${now.failed ? row(t('qb_not_sent', 'Not sent'), K.button(String(num(now.failed)), 'data-act="failed"', { tone:'quiet' }), { id:'failed', icon:'fa-triangle-exclamation' }) : ''}` : ''}`;
      } }
    };
    SECTIONS.filing = { title:() => t('dispute_filing', 'Dispute answers to file'), tooltip:() => t('dispute_filing_tip', 'Only FirstMate staff see this'), source:'filing', shown:() => feature('money.merchant_processing'), only:(now) => now.staff === true, html({ waiting }){
      if (!waiting.length) return row(t('nothing_to_file', 'Nothing to file'), '', { icon:'fa-check' });
      return waiting.map((one) => {
        const answer = obj(one.response), id = `${clean(one.organization_id)}/${clean(one.id)}`, on = opened.has(id), said = [[t('customer_says', 'What the customer says'), clean(answer.category || one.reason).replace(/_/g, ' ')], [t('why_yours', 'Why the charge is right'), answer.summary], ...Object.entries(obj(answer.evidence)).map(([key, text]) => [key.replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase()), text])];
        const line = (label, text) => (text ? `<div class="fmf-fact"><dt>${esc(label)}</dt><dd>${esc(text)}</dd></div>` : '');
        return `<div data-key="${esc(id)}" data-filing="${esc(id)}"><div class="fmst-row fmf-step"><button type="button" class="fmf-step-open" data-step-open aria-expanded="${on}">${K.fa('fa-chevron-right')}<span class="fmst-row-text"><b>${esc(clean(one.organization_name))}</b><small>${esc([answer.decision === 'accept' ? t('accept_it', 'Accept it') : t('contest', 'Contest it'), money(one.amount_cents, one.currency), clean(one.due_date) ? t('answer_by', 'Answer by {date}', { date:dateLabel(clean(one.due_date).slice(0, 10)) }) : ''].filter(Boolean).join(' \u00b7 '))}</small></span></button></div>
          ${fold(on, `<div class="fmst-block fmf-step-body"><dl class="fmf-facts">${line(t('processor_id', 'Processor\u2019s number'), clean(one.provider_dispute_id || one.id))}${said.map(([label, text]) => line(label, clean(text))).join('')}</dl>
            ${arr(answer.attachments).map((file) => `<a class="fmf-link" target="_blank" rel="noopener" href="${esc(pay().url(`/staff/organizations/${encodeURIComponent(one.organization_id)}/disputes/${encodeURIComponent(one.id)}/evidence/${encodeURIComponent(file.media_id)}`))}">${ui.icon('fa-paperclip')} ${esc(clean(file.label || file.file_name))}</a>`).join('')}
            <span class="fmst-inline">${K.button(t('mark_filed', 'Mark filed'), 'data-file="filed"', { icon:'fa-check', tone:'primary' })}${K.button(t('send_back', 'Send back'), 'data-file="return"', { icon:'fa-reply' })}</span></div>`)}</div>`;
      }).join('');
    } };
    async function file(id, action, button){
      const [company, dispute] = id.split('/'), send = (note = '') => pay().request(`/staff/organizations/${encodeURIComponent(company)}/disputes/${encodeURIComponent(dispute)}/response`, { method:'POST', body:{ action, ...(note ? { note } : {}) } });
      const done = action === 'filed' ? await ctx.perform(() => send(), { root:button.closest('[data-filing]') })
        : await ui.form(button, { title:t('send_back_why', 'What do they need to change?'), submitLabel:t('send_back', 'Send back'), fields:[{ id:'note', label:t('memo', 'Note'), required:true }], submit:({ note }) => send(note) });
      if (done) void data.reload([names.filing]);
    }
    const intake = () => { const kit = window.FirstMatePaymentIntake; return arr(kit?.recordKinds).length && arr(kit?.recordFields).length ? kit : null; };
    const wanted = arr(ctx.params.sections), shown = Object.entries(SECTIONS).filter(([id, section]) => (!wanted.length || wanted.includes(id)) && (!section.shown || section.shown())).sort(([a], [b]) => wanted.indexOf(a) - wanted.indexOf(b));

    // ---- Reminder steps ----
    const opened = new Set();
    // What a reminder can say, by name; what each says for the example in the editor is the message editor's own (places.reminder).
    const INSERTS = [['customer', () => t('insert_customer', 'Customer')], ['invoice', () => t('insert_invoice', 'Invoice number')], ['amount', () => t('insert_amount', 'Amount')], ['due_date', () => t('insert_due', 'Due date')], ['days_past_due', () => t('insert_late', 'Days late')], ['company', () => t('insert_company', 'Your company')]];
    /** A subject as it is read: what is filled in by its name, not its code. */
    const inWords = (text) => esc(text).replace(/\{(\w+)\}/g, (code, word) => { const known = INSERTS.find(([id]) => id === word); return known ? `<i>${esc(known[1]())}</i>` : code; });
    /** The words are written in the one message editor (docs/architecture/message-editor.md), as the email arrives; it writes {{x}}, a reminder keeps {x}. */
    const mails = new Map();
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
        const { read:toMail, write:fromMail, ...about } = kit.places.reminder(id);
        const handle = kit.mount(place, { ...about, channels:['email'], compact:false, label:whenWord(step.offset_days), value:{ subject:toMail(step.subject), body:toMail(step.message) },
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
    host.innerHTML = `<div class="fmf-settings">${shown.map(([id, section]) => `<section class="fmst-group" data-section="${id}"${section.only ? ' hidden' : ''}>${section.title() ? `<header><h3${tip(section.tooltip?.())}>${esc(section.title())}</h3></header>` : ''}<div class="fmst-card" data-body></div></section>`).join('')}</div>`;
    const bodyOf = (id) => host.querySelector(`[data-section="${id}"]>[data-body]`);
    function draw(id){
      if (dead) return;
      const section = SECTIONS[id], body = bodyOf(id);
      if (!body) return;
      const now = read(section.source), error = data.error(names[section.source]);
      if (section.only) { body.closest('section').hidden = !now || !section.only(now); if (!now) return; }
      if (!now && error) { body.innerHTML = `<div class="fmf-set-failed">${row(error, K.button(t('try_again', 'Try again'), `data-reload="${esc(section.source)}"`), { icon:'fa-triangle-exclamation' })}</div>`; return; }
      if (body.querySelector('.fmf-set-failed')) body.replaceChildren();
      told.clear();
      ui.patch(body, now ? `${section.html(now)}${untold(id)}` : '<div class="fmst-block" aria-hidden="true"><i class="fms-wait"></i><i class="fms-wait"></i></div>', { keep:(node) => node.parentElement?.hasAttribute('data-mail') });
      if (id === 'reminders') void mountMails();
      if (id === 'online') watchReview(now);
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
      else if (input.matches('[data-step-days]')) {
        const text = step.querySelector('[data-step-days]').value, days = between(text, 60, true), side = step.querySelector('[data-step-side="before"]').getAttribute('aria-checked') === 'true' ? -1 : 1;
        editStep(step.dataset.step, days === undefined ? { typed:text } : { offset_days:days === 0 ? 0 : days * side, typed:undefined }, {});
        draw('reminders');
      } else if (input.matches('[data-category-name]')) { setCategories(categoriesNow()); void flush('categories'); }
    }
    async function onClick(event){
      const at_ = event.target, button = at_.closest('button');
      if (!button) return;
      const step = button.closest('[data-step]')?.dataset.step, category = button.closest('[data-category]')?.dataset.category, has = (name) => button.hasAttribute(`data-${name}`);
      if (has('reload')) { bodyOf(button.closest('[data-section]').dataset.section).replaceChildren(); void data.reload([names[button.dataset.reload]]); draw(button.closest('[data-section]')?.dataset.section); }
      else if (has('step-side')) { const days = Math.abs(stepsNow().find((one) => one.id === step)?.offset_days || 0); editStep(step, { offset_days:button.dataset.stepSide === 'before' ? -(days || 1) : days, typed:undefined }, {}); draw('reminders'); }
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
    /** The one application, in its window over the page (payments-setup.js); the simulator's has only a page of its own. */
    async function setUp(){
      const portal = portalWindow();
      if (obj(read('online')).simulated) { const { link } = await pay().merchantBoarding.hostedSignup(orgId, {}); if (obj(link).url) window.open(link.url, '_blank', 'noopener'); void data.reload([names.online]); return; }
      if (portal.FirstMatePaymentsSetup?.open) portal.FirstMatePaymentsSetup.open({ orgId });
    }
    async function act(id, button){
      if (id === 'quickbooks' || id === 'failed') openSettings({ sub:'connections' });
      else if (id === 'sync') { button.disabled = true; try { await quickbooks(orgId, '/sync', 'POST'); say('quickbooks', 'saved'); } catch (error) { core.toast(t('sync_failed', 'QuickBooks could not sync'), clean(error?.message), false); } finally { button.disabled = false; void data.reload([names.quickbooks]); } }
      else if (id === 'online') await setUp();
      else if (id === 'answer') {
        const said = clean(host.querySelector('[data-answer]')?.value);
        if (!said) { host.querySelector('[data-answer]')?.focus(); return; }
        button.disabled = true;
        // The documents themselves are added in the application, which opens on what was entered before.
        try { await pay().merchantBoarding.updateApplication(orgId, read('online').application, { user_fields:{ information_response:said, information_responded_at:new Date().toISOString() } }); await setUp(); } catch (error) { core.toast(t('online_failed', 'Could not be sent'), clean(error?.message), false); } finally { button.disabled = false; }
      }
      else if (id === 'simulate') {
        const op = button.dataset.op; button.disabled = true;
        try {
          if (op === 'dispute') {
            const { uncleared, cleared } = await pay().payments.reconciliation(orgId), last = [...arr(uncleared), ...arr(cleared)].filter((one) => clean(one.direction) === 'inbound').at(-1);
            if (!last) throw new Error(t('sim_no_payment', 'Take a payment first.'));
            await pay().merchantMock.advance(orgId, { op, payment_id:clean(obj(last.processor).provider_payment_id) || clean(last.id) });
          } else await pay().merchantMock.advance(orgId, op === 'settle' ? { op } : { to:op });
          say('online', 'saved');
        } catch (error) { core.toast(button.textContent, clean(error?.message), false); } finally { button.disabled = false; void data.reload([names.online]); }
      }
      else if (id === 'account') ctx.params.go?.('online', 'account');
    }
    // While the processor has the application its answer comes by itself; nothing is asked while the page is not seen.
    let stopReview = null;
    function watchReview(now){
      const waits = !!now && !now.ready && now.started && !['APPROVED', 'DECLINED', 'CANCELLED'].includes(now.status);
      if (waits && !stopReview) stopReview = window.PlatformAttention?.every?.(20000, () => void data.reload([names.online])) || null;
      else if (!waits && stopReview) { stopReview(); stopReview = null; }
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
      destroy(){ flushAll(); dead = true; stopReview?.(); mails.forEach((mail) => mail.handle.destroy?.()); clearTimeout(undoTimer); watch.stop(); for (const [type, fn] of EVENTS) host.removeEventListener(type, fn); window.removeEventListener('fm:payments-setup-updated', onSetup); }
    };
  }

  core.defineView('settings', { mount });

  // ---- The payment account: the processor's own portal, in the company's colour (payments.md) -------------------

  /** Signs out what was signed in, in with a link that works once, and shows the portal when it has settled. */
  function mountAccount(host, orgId){
    host.innerHTML = `<div class="fmf-portal"><iframe title="${esc(t('payment_account', 'Payment account'))}" allow="clipboard-write; storage-access" hidden></iframe><div class="fmst-wait" role="status">${K.fa('fa-circle-notch fa-spin')}</div></div>`;
    const box = host.firstElementChild, frame = box.firstElementChild, wait = box.lastElementChild;
    let gone = false, timer = 0, detach = null;
    (async () => {
      try {
        if (!window.FirstMateBrandColorize) await core.library('brand-colorize/brand-colorize.js').catch(() => null);
        const { url, login_url:login } = await pay().merchantPortal.loginUrl(orgId), signIn = new URL(clean(login || url));
        if (gone) return;
        if (signIn.protocol !== 'https:') throw new Error(t('account_failed', 'The payment account could not be opened'));
        detach = window.FirstMateBrandColorize?.attach?.(frame) || null;
        frame.hidden = false; frame.style.visibility = 'hidden';
        // Part of signing in happens in the processor's page after it has loaded, so the last step waits for it.
        const steps = [[`${signIn.origin}/auth/logout`, 0], [signIn.href, 5000], [`${signIn.origin}/`, 0]];
        const next = () => {
          const [address, pause] = steps.shift();
          frame.onload = () => { if (gone) return; frame.onload = null; if (steps.length) timer = setTimeout(next, pause); else { frame.style.visibility = ''; wait.remove(); } };
          frame.src = address;
        };
        next();
      } catch (error) { if (!gone) host.innerHTML = K.empty('fa-triangle-exclamation', clean(error?.message) || t('account_failed', 'The payment account could not be opened')); }
    })();
    return () => { gone = true; clearTimeout(timer); detach?.(); frame.src = 'about:blank'; };
  }

  // ---- The pages (settings-kit) ---------------------------------------------------------------------------------

  const can = (ctx, sections) => sections.some((id) => ({ online:() => feature('money.merchant_processing'), financing:() => core.turnedOn('financing.offers'), quickbooks:() => feature('integrations.quickbooks') }[id] || (() => true))());
  const S = window.FirstMateFinanceSettings = K.create({ id:'financials', title:() => t('app_title', 'Financials'), icon:'fa-chart-line',
    // Where a figure or an older link names one part of a page.
    old:{ payments:'online', accounts:'online', manage:'online', financing:'online', filing:'online', ways:'online', retainage:'invoices', record:'invoices', categories:'costs', receipts:'costs', quickbooks:'accounting', cash:'accounting' } });
  const page = (id, icon, title, sections) => S.define({ id, icon, title, allowed:(ctx) => can(ctx, sections), draw(ctx, sub){
    if (id === 'online' && sub === 'account') return { wide:true, title:t('payment_account', 'Payment account'), ready:(view) => mountAccount(view, ctx.org) };
    return { ready(view){
      const { context = {}, scope = {}, focus = '' } = ctx.options, screen = core.mountView('settings', view, { ...context, orgId:ctx.org }, { scope, params:{ sections, told:ctx.told, go:ctx.go, close:ctx.close } });
      if (focus && sections.includes(focus)) { ctx.options.focus = ''; screen.show({ section:focus }); }
      return () => screen.destroy();
    } };
  } });
  page('online', 'fa-credit-card', () => t('online_payments', 'Online payments'), ['online', 'ways', 'financing', 'simulator', 'filing']);
  page('invoices', 'fa-file-invoice-dollar', () => t('invoices', 'Invoices'), ['invoices', 'retainage', 'record']);
  page('reminders', 'fa-bell', () => t('reminders', 'Payment reminders'), ['reminders']);
  page('costs', 'fa-receipt', () => t('costs', 'Costs'), ['categories', 'receipts']);
  page('accounting', 'fa-book', () => t('accounting', 'Accounting'), ['quickbooks', 'cash']);
})();
