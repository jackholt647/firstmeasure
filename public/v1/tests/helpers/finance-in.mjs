// What the payments API answers to the money-in panels and forms (libraries/apps/finance/records-in.js, forms-in.js), for
// their browser test and for looking at them: the stand-in page is finance-app.mjs's.
//   node public/v1/tests/helpers/finance-in.mjs desktop new=payment record=invoice:inv_1042 dark   -> output/finance-ui/<name>.png
import { pathToFileURL } from 'node:url';
import { day, openApp, shoot, withBrowser } from './finance-app.mjs';

const emails = { prj_maple:'teresa@example.com', prj_oak:'office@oakridgehoa.example', prj_elm:'' };
const obligations = [
  { id:'obl_maple_1', project_id:'prj_maple', label:'Deposit', amount_cents:842000, allocated_cents:0, due_at:day(-11), status:'overdue' },
  { id:'sch_maple_2', project_id:'prj_maple', label:'Work start', amount_cents:842000, allocated_cents:0, due_at:day(4), status:'scheduled' },
  { id:'sch_maple_3', project_id:'prj_maple', label:'Completion', amount_cents:750000, allocated_cents:0, due_at:'', due_rule:'project_completion', status:'scheduled' },
  { id:'obl_oak_1', project_id:'prj_oak', label:'Phase 1', amount_cents:1260000, allocated_cents:600000, due_at:day(-3), status:'partially_paid' },
  { id:'obl_oak_2', project_id:'prj_oak', label:'Phase 2', amount_cents:480000, allocated_cents:0, due_at:day(30), status:'scheduled' },
  { id:'obl_elm_1', project_id:'prj_elm', label:'Final payment', amount_cents:318000, allocated_cents:0, due_at:day(24), status:'scheduled' },
  { id:'sch_elm_2', project_id:'prj_elm', label:'Completion', amount_cents:318000, allocated_cents:0, due_at:day(38), status:'scheduled' }
];
const billed = { inv_1042:['obl_maple_1'], inv_1046:['obl_oak_1'], inv_1048:['obl_elm_1'], inv_1050:['obl_oak_2'], inv_1031:[] };
export const savedCard = { id:'pm_visa', type:'card', label:'Visa ending in 4242', brand:'Visa', last4:'4242' };

/** Gives the stand-in server the payments API's answers. Use as openApp's `adjust`, or inside one. */
export function moneyIn(data, { ready = true, saved = [savedCard], surcharge = false } = {}){
  const byId = (type, key) => data.records.find((record) => record.id === `${type}:${decodeURIComponent(key.split('/')[1].split('?')[0])}`);
  const invoiceOf = (record) => { const id = record.id.slice(8); return { id, invoice_number:record.number, project_id:record.project.id, status:record.state, total_cents:record.amount_cents, balance_due_cents:record.open_cents, issue_date:record.date, due_date:record.due_date, notes:record.memo || '', tax_enabled:false, tax_percent:0, customer:{ name:record.party.name, email:emails[record.project.id] }, obligation_ids:billed[id] || [], line_items:[{ type:billed[id]?.length ? 'payment' : 'manual', ...(billed[id]?.length ? { obligation_id:billed[id][0] } : {}), description:record.title, amount_cents:record.amount_cents }], production_hold:{ enabled:record.on_hold === true, note:record.on_hold ? 'Waiting for the insurance check' : '' } }; };
  data.obligations = obligations.map((one) => ({ ...one }));
  data.autopay = { prj_maple:null };
  Object.assign(data.answers, {
    'GET payments:invoices/':({ key }) => ({ ok:true, invoice:invoiceOf(byId('invoice', key)) }),
    'GET payments:payouts/':{ ok:true, payout:{ id:'po_1', amount_cents:582600, fee_cents:17400, arrived_at:`${day(-18)}T14:00:00Z`, status:'paid' }, transactions:[] },
    'GET payments:disputes/':({ data:now }) => ({ ok:true, can_respond:true, dispute:{ id:'dsp_1', amount_cents:600000, reason:'not_as_described', reason_code:'13.3', card_last4:'4242', respond_by:day(5), status:'new', response:now.response || {} } }),
    'GET payments:payment-intake-config':ready ? { ok:true, ready:true, provider:'mock', tokenization:{ mode:'mock' }, surcharge:{ enabled:surcharge, mode:'card_only' }, rails:{ card:true, bank:true }, saved_methods:saved, refund_policy:'Refunds follow the terms of your agreement.' } : { ok:true, ready:false, not_ready_reason:'no_merchant_account', message:'Online payments are not set up yet.', provider:null, tokenization:null, surcharge:null, rails:{ card:false, bank:false }, saved_methods:[], refund_policy:'' },
    'POST payments:payment-surcharge':({ body }) => ({ ok:true, quote:{ surcharge_cents:Math.round(body.amount_cents * 0.03), total_cents:Math.round(body.amount_cents * 1.03) } })
  });
  return data;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [size = 'desktop', ...rest] = process.argv.slice(2), given = Object.fromEntries(rest.filter((word) => word.includes('=')).map((word) => [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)]));
  await withBrowser(async (browser) => {
    const project = rest.includes('project'), width = Number(size);
    const { page, errors } = await openApp(browser, { app:project ? 'project' : 'company', size:width ? { width, height:860 } : size, route:{ ...(project ? {} : { financeView:'in' }), ...(given.list ? { financeList:given.list } : {}), ...(given.record ? { financeRecord:given.record } : {}), ...(given.new ? { financeNew:given.new } : {}) }, who:given.who || 'owner', dark:rest.includes('dark'), icons:true, adjust:(data) => moneyIn(data, { ready:!rest.includes('not-ready'), surcharge:rest.includes('surcharge') }) });
    await page.waitForTimeout(1800);
    for (const step of (given.press || '').split(';').filter(Boolean)) { await page.locator(step).first().click(); await page.waitForTimeout(600); }
    console.log(await shoot(page, ['money-in', size, ...rest.map((word) => word.replace(/\W+/g, '-').slice(0, 40))].join('-')), errors.length ? `\n${errors.join('\n')}` : '');
  });
}
