// What Financials' settings and reports read and write, answered like the server: for their browser tests.
export const settings = () => ({ invoices:{ sales_tax_enabled:true, default_sales_tax_percent:8.25, default_due_days:14, refund_policy:'', note:'Thank you for your business.', number_prefix:'', next_number:1048 }, retainage:{ percent:0 },
  categories:[{ id:'labor', label:'Labor', hidden:false, built_in:true }, { id:'material_order', label:'Materials', hidden:false, built_in:true }, { id:'custom_dump_fees', label:'Dump fees', hidden:false, built_in:false }, { id:'reimbursement', label:'Reimbursement', hidden:true, built_in:true }, { id:'other', label:'Other', hidden:false, built_in:true }],
  receipts:{ require_date:false, require_time:false, auto_categorize:true }, record_payment:{ required:{ check:['check_number'] } } });
export const reminders = () => ({ enabled:false, send_hour:9, steps:[{ id:'before', offset_days:-3, subject:'Invoice {invoice} is due {due_date}', message:'Hi {customer},\n\n{amount} is due on {due_date}.\n\n{company}' }, { id:'late', offset_days:7, subject:'Invoice {invoice} is overdue', message:'Hi {customer},\n\n{amount} was due on {due_date}.\n\n{company}' }] });
/** What Settings reads and writes, answered like the server: changes are kept. */
export function serve(d, { on = true, remindersOn = false, qb = true } = {}){
  const state = { settings:settings(), reminders:{ ...reminders(), enabled:remindersOn }, cash:{ opening_balance_cents:2451900, opening_balance_on:'2026-12-01', clearing_hours:48 }, retainage:{ ok:true, project_id:'prj_maple', retainage_percent:10, items:[], held_cents:0, released_cents:0 } };
  d.state = state;
  Object.assign(d.answers, {
    'GET financials:company-settings':() => ({ ok:true, settings:state.settings }),
    'PATCH financials:company-settings':({ body }) => { for (const [key, part] of Object.entries(body)) state.settings[key] = key === 'categories' ? part.map((one) => ({ hidden:false, built_in:!one.id.startsWith('custom_'), ...one })) : key === 'record_payment' ? { required:{ ...state.settings.record_payment.required, ...part.required } } : { ...state.settings[key], ...part }; return { ok:true, settings:state.settings }; },
    'GET financials:settings':() => ({ ok:true, settings:state.cash }), 'PATCH financials:settings':({ body }) => ({ ok:true, settings:Object.assign(state.cash, body) }),
    'GET payments:reminders':() => ({ ok:true, reminders:state.reminders }), 'PUT payments:reminders':({ body }) => ({ ok:true, reminders:Object.assign(state.reminders, body) }),
    'GET payments:projects/prj_maple/retainage':() => state.retainage, 'PUT payments:projects/prj_maple/retainage':({ body }) => Object.assign(state.retainage, body),
    'GET payments:merchant-config':{ ok:true, merchant_config:{ provider:'forward', forward:on ? { application_id:'app_1', account_id:'acc_1', boarding_status:'APPROVED', processing_enabled:true, processing_plan_id:'plan_1', display:{ bank_name:'Chase', bank_last4:'4821' } } : {} } },
    'GET payments:payments-readiness':{ ok:true, readiness:{ ready:on, reason:on ? '' : 'no_merchant_account', payouts_enabled:on } },
    'GET payments:merchant-boarding/processing-plans':{ ok:true, processing_plans:[{ id:'plan_1', name:'Standard', raw:{ fees:{ card:{ rate_bps:290, auth_fee_cents:10 }, bank:{ rate_bps:80, cap_cents:1000 } } } }] }
  });
  d.quickbooks = qb ? { status:'active', enabled:true, companyName:'Nguyen Roofing', lastSyncAt:'2026-12-16T14:42:00Z', lastError:'' } : null;
}

/** QuickBooks and the payment kinds are not on the finance stand-in's paths. */
export async function around(page, d){
  await page.route('**/v1/integrations/organizations/org/quickbooks**', (route) => { const url = new URL(route.request().url()), method = route.request().method(); if (method !== 'GET') d.calls.push({ key:`${method} quickbooks${url.pathname.split('quickbooks')[1]}`, query:{}, body:null }); return route.fulfill({ json:url.pathname.endsWith('/records') ? { records:[], total:2 } : url.pathname.endsWith('/sync') ? { ok:true } : { configured:{ oauth:true }, account:d.quickbooks } }); });
  await page.evaluate(() => { const icon = { check:'fa-money-check', cash:'fa-money-bill-wave', card:'fa-credit-card', ach:'fa-building-columns', other:'fa-ellipsis' }; window.FirstMatePaymentIntake = { recordKinds:[['check', 'Check'], ['cash', 'Cash'], ['card', 'Card'], ['ach', 'Bank transfer'], ['other', 'Other']].map(([id, label]) => ({ id, label, icon:icon[id] })), recordFields:[{ id:'received_at', label:'Date received' }, { id:'check_number', label:'Check number', kinds:['check'] }, { id:'payer', label:'Paid by' }, { id:'description', label:'Description' }, { id:'attachment', label:'Receipt or invoice' }] }; });
}
