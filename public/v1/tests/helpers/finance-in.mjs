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

/** What the invoice draft route answers: what can be billed, and the invoice as its customer would see it. */
function invoiceDraft(own, { params = {}, start = false } = {}){
  const now = start ? { issue_date:day(0), due_date:day(30), sales_tax_available:true, tax_enabled:false, tax_percent:8.25, bill:'', line_items:[], notes:'', ...params } : params;
  const open = own.filter((one) => one.amount_cents > one.allocated_cents), ids = String(now.bill || '').split(',');
  const billed = now.bill === 'balance' ? open : open.filter((one) => ids.includes(one.id)), charges = (now.line_items || []).map((line) => ({ label:line.name, amount_cents:Math.round(line.quantity * line.unit_price * 100) }));
  const tax = now.tax_enabled ? Math.round(charges.reduce((sum, line) => sum + line.amount_cents, 0) * now.tax_percent / 100) : 0;
  const lines = [...billed.map((one) => ({ label:one.label, amount_cents:one.amount_cents - one.allocated_cents })), ...charges, ...(tax ? [{ label:`Sales tax (${now.tax_percent}%)`, amount_cents:tax }] : [])], sum = lines.reduce((all, line) => all + line.amount_cents, 0);
  const text = (id, y, words, size = 12) => ({ id, type:'text', visible:true, frame:{ x:60, y, w:480, h:size * 2, z:1, layout:'absolute' }, props:{ valign:'top', blocks:[{ id:`${id}_b`, type:'paragraph', runs:[{ text:words, size_pt:size }] }] } });
  return { params:now, resolved:{ resolved_definition:{ schema_version:1, settings:{ paper:{ size:'letter' } }, pages:[{ id:'p1', children:[text('title', 60, 'Invoice', 28), ...lines.map((line, at) => text(`l${at}`, 150 + at * 30, `${line.label}   $${(line.amount_cents / 100).toFixed(2)}`)), text('total', 180 + lines.length * 30, `Total   $${(sum / 100).toFixed(2)}`, 16)] }] }, widget_data:{}, theme:null, theme_vars:{}, scope:{ params:{ ...now, billing:{ lines, total_cents:sum }, account:{ schedule:own.map((one) => ({ id:one.id, label:one.label, amount_cents:one.amount_cents, paid_cents:one.allocated_cents, balance_cents:one.amount_cents - one.allocated_cents, retained:false, due_at:one.due_at, due_text:one.due_at ? '' : 'On completion' })), bill_options:[...open.map((one) => ({ value:one.id, label:one.label, description:one.due_at ? `Due ${new Date(`${one.due_at}T12:00:00Z`).toLocaleDateString('en-US', { month:'long', day:'numeric' })}` : 'On completion', price_cents:one.amount_cents - one.allocated_cents })), { value:'balance', label:'Remaining balance', description:'', price_cents:open.reduce((all, one) => all + one.amount_cents - one.allocated_cents, 0) }] } } } } };
}

/** Gives the stand-in server the payments API's answers. Use as openApp's `adjust`, or inside one. */
export function moneyIn(data, { ready = true, saved = [savedCard], surcharge = false } = {}){
  const byId = (type, key) => data.records.find((record) => record.id === `${type}:${decodeURIComponent(key.split('/')[1].split('?')[0])}`);
  const invoiceOf = (record) => { const id = record.id.slice(8); return { id, invoice_number:record.number, project_id:record.project.id, status:record.state, total_cents:record.amount_cents, balance_due_cents:record.open_cents, issue_date:record.date, due_date:record.due_date, notes:record.memo || '', tax_enabled:false, tax_percent:0, customer:{ name:record.party.name, email:emails[record.project.id] }, obligation_ids:billed[id] || [], line_items:[{ type:billed[id]?.length ? 'payment' : 'manual', ...(billed[id]?.length ? { obligation_id:billed[id][0] } : {}), description:record.title, amount_cents:record.amount_cents }], production_hold:{ enabled:record.on_hold === true, note:record.on_hold ? 'Waiting for the insurance check' : '' } }; };
  data.obligations = obligations.map((one) => ({ ...one }));
  data.autopay = { prj_maple:null };
  Object.assign(data.answers, {
    'GET payments:invoices/':({ key }) => key.includes('/wording') ? { ok:true, subject:'Invoice', message:'Your usual words.' } : ({ ok:true, invoice:invoiceOf(byId('invoice', key)) }),
    'GET payments:payouts/':{ ok:true, payout:{ id:'po_1', amount_cents:582600, fee_cents:17400, arrived_at:`${day(-18)}T14:00:00Z`, status:'paid' }, transactions:[] },
    'GET payments:disputes/':({ data:now }) => ({ ok:true, can_respond:true, dispute:{ id:'dsp_1', amount_cents:600000, reason:'not_as_described', reason_code:'13.3', card_last4:'4242', respond_by:day(5), status:'new', response:now.response || {} } }),
    'GET payments:payment-intake-config':ready ? { ok:true, ready:true, provider:'mock', tokenization:{ mode:'mock' }, surcharge:{ enabled:surcharge, mode:'card_only' }, rails:{ card:true, bank:true }, saved_methods:saved, refund_policy:'Refunds follow the terms of your agreement.' } : { ok:true, ready:false, not_ready_reason:'no_merchant_account', message:'Online payments are not set up yet.', provider:null, tokenization:null, surcharge:null, rails:{ card:false, bank:false }, saved_methods:[], refund_policy:'' },
    'GET payments:surcharge-quote':({ query }) => ({ ok:true, quote:{ surcharge_cents:surcharge ? Math.round(query.amount_cents * 0.03) : 0, total_cents:surcharge ? Math.round(query.amount_cents * 1.03) : Number(query.amount_cents) } }),
    'GET payments:payments-readiness':{ ok:true, readiness:{ ready, rails:{ card:ready, bank:ready } } },
    'POST payments:payment-checkouts':({ body }) => ({ ok:true, checkout:{ id:`chk_${body.method}_${body.amount_cents}`, client_secret:'secret', amount_cents:body.amount_cents } }),
    'POST payments:payment-method-intents':{ ok:true, payment_method_id:'pm_new', payment_method:{ id:'pm_new', brand:'Visa', last4:'1111' } },
    // What was paid, billed or given back is in the records afterwards, as on the server.
    'POST payments:payments/pay':({ key, body, data:now }) => {
      const id = key.split('/')[1], of = now.records.find((one) => one.id === `payment:${id}`);
      if (key.endsWith('/refunds')) { of.state = body.amount_cents >= of.amount_cents ? 'refunded' : 'part_refunded'; return { ok:true, refund:{ id:'ref_new', amount_cents:body.amount_cents } }; }
      return { ok:true, payment:{ id } };
    },
    'POST payments:payments':({ body, data:now }) => {
      const id = body.checkout_id ? `pay_${body.checkout_id}` : body.id || 'pay_new', project = now.records.find((one) => one.project?.id === body.project_id).project;
      if (!now.records.some((one) => one.id === `payment:${id}`)) now.records.push({ id:`payment:${id}`, type:'payment', direction:'in', title:'', number:body.method.check_number || '', party:{ name:'Teresa Nguyen' }, project, branch_id:'default', date:(body.received_at || day(0)).slice(0, 10), due_date:'', days_late:0, state:body.checkout_id ? 'pending' : 'received', amount_cents:body.amount_cents, open_cents:0, currency:'USD', method:body.method.type.replace('saved_', ''), category:'', memo:body.notes || '', files:0, quickbooks:null, can:['refund'] });
      return { ok:true, payment:{ id, amount_cents:body.amount_cents }, allocations:[] };
    },
    'GET payments:payments/':({ key, data:now }) => { const id = key.split('/')[1], of = now.records.find((one) => one.id === `payment:${id}`); return { ok:true, payment:{ id, amount_cents:of.amount_cents, refunded_cents:0, project_id:of.project.id, ...(of.method === 'card' ? { provider:'forward', method:{ type:'card', label:'Visa ending in 4242' } } : { method:{ type:of.method } }) } }; },
    'POST payments:invoices/remind':({ body, data:now }) => ({ ok:true, results:body.invoice_ids.map((id) => { const to = emails[now.records.find((one) => one.id === `invoice:${id}`)?.project?.id] || ''; return { invoice_id:id, invoice_number:'', sent:!!to, recipient:to, reason:to ? '' : 'no_email', message:to ? '' : 'This customer has no email address.' }; }) }),
    'POST payments:invoices/':({ key, body, data:now }) => { const record = byId('invoice', key); if (key.endsWith('/email') && record.state === 'draft') Object.assign(record, { state:'due', open_cents:record.amount_cents }); return { ok:true, invoice:invoiceOf(record), delivery:{ recipient:body?.recipient || '' }, data:now.nothing }; },
    'PATCH payments:invoices/':({ key, body }) => { const record = byId('invoice', key); if (body.due_date) record.due_date = body.due_date; if (body.notes !== undefined) record.memo = body.notes; return { ok:true, invoice:invoiceOf(record) }; },
    'GET payments:invoice-batch/candidates':() => ({ ok:true, online_payments:ready, projects:Object.entries(emails).map(([project_id, email]) => ({ project_id, customer:{ email } })), branches:[] }),
    'POST payments:invoice-batches/':({ body }) => ({ ok:true, item:{ project_id:body.project_id, invoice_id:'inv_batch', created:true, sent:true, recipient:body.recipient } }),
    'GET payments:projects/':({ key, data:now }) => {
      const [, project, what] = key.split(' ')[1].split('/');
      if (what === 'obligations') return { ok:true, obligations:now.obligations.filter((one) => one.project_id === project) };
      if (what === 'autopay') return { ok:true, autopay:now.autopay[project] || null };
      if (what === 'invoices') return { ok:true, invoices:now.records.filter((one) => one.type === 'invoice' && one.project.id === project).map(invoiceOf) };
      return { ok:true };
    },
    'POST payments:projects/':({ key, body, data:now }) => {
      const [, project, what, draft] = key.split(' ')[1].split('/'), own = now.obligations.filter((one) => one.project_id === project);
      if (what === 'invoices' && draft === 'draft') return { ok:true, ...invoiceDraft(own, body) };
      if (what === 'invoices' && draft === 'preview') {
        const { resolved } = invoiceDraft(own, { params:{ bill:body.obligation_ids.join(','), line_items:body.line_items.filter((line) => !line.obligation_id).map((line) => ({ name:line.description || 'Item', quantity:1, unit_price:line.amount_cents / 100 })), tax_enabled:body.tax_enabled, tax_percent:body.tax_percent } }), total = resolved.scope.params.billing.total_cents, held = Math.round(total * (now.retainage || 0) / 100);
        return { ok:true, resolved, wording:{ subject:'Invoice 1051', message:'Your invoice 1051 is attached.' }, invoice:{ invoice_number:'1051', total_cents:total, due_cents:total - held, ...(held ? { retained_cents:held, retainage_percent:now.retainage } : {}) } };
      }
      if (what === 'invoices') {
        const source = now.records.find((one) => one.project?.id === project), made = { ...source, id:'invoice:inv_new', type:'invoice', direction:'in', title:body.line_items.map((line) => line.description || own.find((one) => one.id === line.obligation_id)?.label).join(', '), number:'1051', method:'', date:body.issue_date || day(0), due_date:body.due_date, days_late:0, state:'draft', amount_cents:invoiceDraft(own, { params:{ bill:body.obligation_ids.join(','), line_items:body.line_items.filter((line) => !line.obligation_id).map((line) => ({ name:line.description, quantity:1, unit_price:line.amount_cents / 100 })), tax_enabled:body.tax_enabled, tax_percent:body.tax_percent } }).resolved.scope.params.billing.total_cents, open_cents:0, quickbooks:null, can:['send', 'edit', 'void', 'download'] };
        now.records = [...now.records.filter((one) => one.id !== made.id), made];
        return { ok:true, invoice:invoiceOf(made) };
      }
      return { ok:true };
    },
    'PUT payments:projects/':({ key, body, data:now }) => { const project = key.split('/')[1]; if (key.endsWith('/schedule')) return { ok:true, payments:[], agreed_cents:0 }; now.autopay[project] = { ...now.autopay[project], status:'active', method_label:savedCard.label, ...body }; return { ok:true, autopay:now.autopay[project] }; },
    'DELETE payments:projects/':({ key, data:now }) => { now.autopay[key.split('/')[1]] = null; return { ok:true, autopay:null }; },
    'PATCH payments:obligations/':({ key, body, data:now }) => { const one = now.obligations.find((row) => row.id === key.split('/')[1]); Object.assign(one, { ...(body.label ? { label:body.label } : {}), ...(body.due_date ? { due_at:body.due_date } : {}) }); return { ok:true, obligation:one }; },
    'POST payments:credits':({ body }) => ({ ok:true, credit:{ id:'cr_new', ...body } }),
    'POST payments:statements/email':({ body }) => ({ ok:true, sent:true, recipient:body.recipient }),
    'GET payments:statements':({ query }) => ({ ok:true, statement:{ customer:{ name:'Teresa Nguyen', email:emails.prj_maple }, from:query.from || '', through:query.through || day(0), opening_balance_cents:0, lines:[{ date:day(-70), type:'invoice', id:'inv_1031', label:'Invoice 1031', detail:'Inspection and repair', charge_cents:250000, credit_cents:0, balance_cents:250000 }, { date:day(-40), type:'payment', id:'pay_2', label:'Payment', detail:'Check 2218', charge_cents:0, credit_cents:250000, balance_cents:0 }, { date:day(-41), type:'invoice', id:'inv_1042', label:'Invoice 1042', detail:'Deposit', charge_cents:842000, credit_cents:0, balance_cents:842000 }], totals:{ charged_cents:1092000, credited_cents:250000 }, closing_balance_cents:842000, aging:{ current:0, days_1_30:842000, days_31_60:0, days_61_90:0, days_over_90:0 }, retained_cents:0, unapplied_cents:0, open_items:[] } }),
    'PUT payments:disputes/':({ body, data:now }) => { now.response = { ...now.response, ...body, status:{ save:'draft', submit:'submitted', reopen:'draft' }[body.action] }; return { ok:true, dispute:{ id:'dsp_1', response:now.response } }; },
    'POST payments:disputes/':({ body }) => ({ ok:true, file:{ media_id:`med_${body.file_name}`, file_name:body.file_name } })
  });
  return data;
}

/** openApp with these answers and the portal's project and search reads; the record or form is opened once those are there. */
export async function openMoneyIn(browser, { route = {}, money = {}, adjust = null, ...options } = {}){
  const { financeRecord, financeNew, ...place } = route;
  const opened = await openApp(browser, { ...options, route:place, adjust:(data) => { moneyIn(data, money); adjust?.(data); } });
  const people = { prj_maple:'Teresa Nguyen', prj_oak:'Oak Ridge HOA', prj_elm:'Sam Whitfield' }, titles = { prj_maple:'14 Maple St', prj_oak:'22 Oak Rd', prj_elm:'9 Elm Ave' };
  await opened.page.evaluate(({ people, titles, emails }) => {
    const projects = Object.keys(titles).map((id) => ({ id, title:titles[id], subtitle:people[id], type:'project' })), contacts = Object.keys(people).map((id) => ({ id:`ct_${id}`, title:people[id], subtitle:emails[id], type:'contact' }));
    window.PlatformAPI = { ...window.PlatformAPI,
      projects:{ get:async (_org, id) => ({ document:{ data:{ id, title:titles[id], branch_id:'default', contacts:[{ id:`ct_${id}`, primary:true, name:people[id], email:emails[id] }] } } }) },
      search:{ projectsAndContacts:async (_org, { query = '', types = '' }) => ({ results:[...(types.includes('contacts') ? contacts : []), ...(types.includes('projects') ? projects : [])].filter((one) => `${one.title} ${one.subtitle}`.toLowerCase().includes(query.toLowerCase())) }) } };
  }, { people, titles, emails });
  if (financeRecord || financeNew) await opened.page.evaluate((next) => window.Portal.navigation.open({ ...window.Portal.navigation.read(), ...next }), { ...(financeRecord ? { financeRecord } : {}), ...(financeNew ? { financeNew } : {}) });
  return opened;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  // Several pictures in one run, `+` between them: they share the browser.
  const sets = process.argv.slice(2).join('\u0000').split('\u0000+\u0000').map((one) => one.split('\u0000'));
  await withBrowser(async (browser) => {
    const take = async ([size = 'desktop', ...rest]) => {
      const given = Object.fromEntries(rest.filter((word) => word.includes('=')).map((word) => [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)])), project = rest.includes('project'), width = Number(size);
      const { page, errors, close } = await openMoneyIn(browser, { app:project ? 'project' : 'company', size:width ? { width, height:860 } : size, route:{ ...(project ? {} : { financeView:'in' }), ...(given.list ? { financeList:given.list } : {}), ...(given.record ? { financeRecord:given.record } : {}), ...(given.new ? { financeNew:given.new } : {}) }, who:given.who || 'owner', dark:rest.includes('dark'), icons:true, money:{ ready:!rest.includes('not-ready'), surcharge:rest.includes('surcharge'), ...(rest.includes('no-card') ? { saved:[] } : {}) } });
      await page.waitForTimeout(1600);
      try { for (const step of (given.press || '').split(';').filter(Boolean)) { const [where, words] = step.split('<-'); if (words !== undefined) await page.locator(where).first().fill(words); else await page.locator(where).first().click({ timeout:3000 }); await page.waitForTimeout(500); } } catch (error) { errors.push(error.message.split('\n')[0]); }
      const name = given.as || ['money-in', size, ...rest.map((word) => word.replace(/\W+/g, '-').slice(0, 40))].join('-');
      const line = `${await shoot(page, name)}${errors.length ? `\n${errors.join('\n')}` : ''}`;
      await close();
      return line;
    };
    for (let at = 0; at < sets.length; at += 4) console.log((await Promise.all(sets.slice(at, at + 4).map(take))).join('\n'));
  });
}
