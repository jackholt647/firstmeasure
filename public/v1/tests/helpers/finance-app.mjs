// The Financials app (libraries/apps/finance) on a page of its own: the real scripts, with a small stand-in for the
// server that answers the reads of docs/architecture/financials-app.md from the records below. For its browser tests,
// and for looking at a screen while it is made:
//   node public/v1/tests/helpers/finance-app.mjs in desktop list=overdue      -> output/finance-ui/<name>.png
//   node public/v1/tests/helpers/finance-app.mjs project phone record=invoice:inv_1042 dark
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const publicDir = new URL('../../../', import.meta.url);
const shots = new URL('../../../../output/finance-ui/', import.meta.url);
const NOW = '2026-12-16T10:00:00-06:00', ZONE = 'America/Chicago';
/** A day so many days from today. */
export const day = (offset) => new Date(Date.UTC(2026, 11, 16 + offset)).toISOString().slice(0, 10);
const copy = (value) => JSON.parse(JSON.stringify(value));

const maple = { id:'prj_maple', title:'14 Maple St', address:'14 Maple St, Austin TX' }, oak = { id:'prj_oak', title:'22 Oak Rd', address:'22 Oak Rd, Austin TX' }, elm = { id:'prj_elm', title:'9 Elm Ave', address:'9 Elm Ave, Round Rock TX' };
const who = { [maple.id]:'Teresa Nguyen', [oak.id]:'Oak Ridge HOA', [elm.id]:'Sam Whitfield' };

export function fixtures(){
  const make = (id, direction, project, cents, more = {}) => ({ id, type:id.split(':')[0], direction, title:'', number:'', party:direction === 'in' && project ? { name:who[project.id], contact_id:`ct_${project.id}` } : null, project:project ? copy(project) : null, branch_id:'default', date:day(0), due_date:'', days_late:0, state:'', amount_cents:cents, open_cents:0, currency:'USD', method:'', category:'', memo:'', files:0, quickbooks:{ state:'sent', message:'', url:'' }, can:[], ...more });
  const vendor = (name) => ({ name, vendor_id:name.toLowerCase().replace(/\W+/g, '_') });
  const records = [
    make('invoice:inv_1042', 'in', maple, 842000, { title:'Deposit', number:'1042', date:day(-41), due_date:day(-11), days_late:11, state:'overdue', open_cents:842000, can:['remind', 'record_payment', 'charge', 'edit', 'credit', 'void', 'download'] }),
    make('invoice:inv_1046', 'in', oak, 1260000, { title:'Phase 1', number:'1046', date:day(-33), due_date:day(-3), days_late:3, state:'overdue', open_cents:660000, can:['remind', 'record_payment', 'charge', 'credit', 'void', 'download'] }),
    make('invoice:inv_1048', 'in', elm, 318000, { title:'Final payment', number:'1048', date:day(-6), due_date:day(24), state:'due', open_cents:318000, can:['remind', 'record_payment', 'charge', 'edit', 'credit', 'void', 'download'] }),
    make('invoice:inv_1031', 'in', maple, 250000, { title:'Inspection and repair', number:'1031', date:day(-70), due_date:day(-40), state:'paid', can:['download'] }),
    make('invoice:inv_1050', 'in', oak, 480000, { title:'Phase 2', number:'1050', date:day(0), due_date:day(30), state:'draft', quickbooks:null, can:['send', 'edit', 'void', 'download'] }),
    make('scheduled:sch_maple_2', 'in', maple, 842000, { open_cents:842000, title:'Work start', due_date:day(4), state:'ready', date:'', quickbooks:null, can:['invoice', 'charge', 'record_payment', 'edit'] }),
    make('scheduled:sch_elm_2', 'in', elm, 318000, { open_cents:318000, title:'Completion', due_date:day(38), state:'upcoming', date:'', quickbooks:null, can:['invoice', 'edit'] }),
    make('payment:pay_1', 'in', oak, 600000, { date:day(-20), state:'cleared', method:'card', method_detail:'Visa ending in 1111', payout_id:'payout:po_1', invoice_ids:['invoice:inv_1046'], can:['apply', 'refund', 'download', 'move'] }),
    make('payment:pay_2', 'in', maple, 250000, { date:day(-40), state:'cleared', method:'check', method_detail:'#2218', can:['apply', 'refund', 'unclear', 'move', 'bounce', 'void', 'download'] }),
    make('payment:pay_3', 'in', elm, 120000, { date:day(-1), state:'pending', method:'ach', can:['clear', 'void'], quickbooks:{ state:'waiting', message:'', url:'' } }),
    make('refund:ref_1', 'out', oak, 30000, { date:day(-12), state:'done', method:'card', party:{ name:who[oak.id] }, parent_id:'payment:pay_1' }),
    make('credit:cr_1', 'in', elm, 15000, { date:day(-8), state:'applied', title:'Goodwill', can:['void'] }),
    make('payout:po_1', 'in', null, 582600, { title:'Payout', date:day(-18), state:'arrived', party:{ name:'Forward' }, quickbooks:{ state:'sent', message:'', url:'' } }),
    make('dispute:dsp_1', 'in', oak, 600000, { title:'Card dispute', date:day(-2), due_date:day(5), state:'needs_response', method:'card', quickbooks:null, can:['respond'] }),
    make('bill:bill_1', 'out', maple, 486200, { title:'Shingles and underlayment', number:'SO-88214', party:vendor('ABC Supply'), date:day(-24), due_date:day(-2), days_late:2, state:'overdue', open_cents:486200, category:'Materials', files:1, quickbooks:{ state:'failed', message:'QuickBooks has no vendor named ABC Supply.', url:'' }, can:['pay', 'edit', 'void', 'quickbooks_retry'] }),
    make('bill:bill_2', 'out', oak, 212000, { title:'Crane, two days', number:'7781', party:vendor('Lone Star Crane'), date:day(-5), due_date:day(9), state:'open', open_cents:212000, category:'Equipment', can:['pay', 'edit', 'void'] }),
    make('expense:exp_1', 'out', maple, 18450, { title:'Dump fee', party:vendor('City Landfill'), date:day(-3), state:'paid', category:'Disposal', method:'card', files:1, can:['edit', 'move', 'void'] }),
    make('expense:exp_2', 'out', elm, 6240, { title:'Permit', party:vendor('Round Rock Permits'), date:day(-9), state:'paid', category:'Permits', method:'card', can:['edit', 'move', 'void'] }),
    make('receipt:rct_1', 'out', maple, 23180, { title:'The Home Depot', party:vendor('The Home Depot'), date:day(0), state:'review', files:1, quickbooks:null, can:['review', 'move', 'void'] }),
    make('receipt:rct_2', 'out', null, 4120, { title:'Shell', party:vendor('Shell'), date:day(-1), state:'review', files:1, quickbooks:null, can:['review', 'move', 'void'] })
  ];
  const column = (id, priority) => ({ id, priority }), all = (more = []) => [column('name', 0), column('project', 2), ...more, column('state', 1), column('files', 8), column('quickbooks', 7), column('amount', 0)];
  const view = (collection, id, title, order, filters, columns, more = {}) => ({ id:`${collection}.${id}`, data:{ title, collection, filters, columns, sort:{ id:'date', dir:'desc' }, order, used:'', group:'', action:'', ...more } });
  const open = { columns:[column('name', 0), column('project', 2), column('due', 1), column('state', 1), column('quickbooks', 7), column('open', 0)] };
  const jobColumns = [column('name', 0), column('start', 7), column('state', 6), column('contract', 2), column('collected', 3), column('owed', 4), column('cost', 1), column('profit', 0), column('margin', 5)];
  const views = [
    view('finance.in', 'open', 'Open', 10, { direction:'in', types:'invoice', states:'due,partial,overdue' }, open.columns, { sort:{ id:'due', dir:'asc' } }),
    view('finance.in', 'overdue', 'Overdue', 20, { direction:'in', types:'invoice', states:'overdue' }, open.columns, { sort:{ id:'due', dir:'asc' }, action:'remind_all' }),
    view('finance.in', 'to_invoice', 'To invoice', 30, { direction:'in', stage:'to_invoice' }, [column('name', 0), column('project', 2), column('due', 1), column('state', 1), column('amount', 0)], { sort:{ id:'due', dir:'asc' }, action:'invoice_all' }),
    view('finance.in', 'payments', 'Payments', 40, { types:'payment,refund' }, [column('name', 0), column('project', 2), column('date', 1), column('method', 4), column('state', 2), column('quickbooks', 7), column('amount', 0)], { group:'month' }),
    view('finance.in', 'payouts', 'Payouts', 50, { types:'payout' }, [column('name', 0), column('date', 1), column('state', 1), column('amount', 0)], { used:'payouts' }),
    view('finance.in', 'disputes', 'Disputes', 60, { types:'dispute' }, [column('name', 0), column('project', 2), column('due', 1), column('state', 1), column('amount', 0)], { used:'disputes' }),
    view('finance.in', 'all', 'All', 90, { direction:'in' }, all([column('date', 3)]), { group:'month' }),
    view('finance.out', 'to_pay', 'To pay', 10, { types:'bill', states:'open,partial,overdue' }, [column('name', 0), column('project', 2), column('due', 1), column('category', 5), column('state', 1), column('files', 8), column('quickbooks', 7), column('open', 0)], { used:'bills', sort:{ id:'due', dir:'asc' } }),
    view('finance.out', 'receipts', 'Receipts', 20, { types:'receipt', states:'reading,review' }, all([column('date', 3)]), { used:'receipts' }),
    view('finance.out', 'expenses', 'Expenses', 30, { types:'expense' }, all([column('date', 3), column('category', 5)]), { group:'month' }),
    view('finance.out', 'all', 'All', 90, { direction:'out' }, all([column('date', 3), column('category', 5)]), { group:'month' }),
    view('finance.jobs', 'open', 'Open', 10, { state:'open' }, jobColumns, { sort:{ id:'profit', dir:'desc' } }),
    view('finance.jobs', 'closed', 'Finished', 20, { state:'closed' }, jobColumns, { sort:{ id:'profit', dir:'desc' } }),
    view('finance.jobs', 'loss', 'Losing money', 30, { result:'loss' }, jobColumns, { sort:{ id:'profit', dir:'asc' } }),
    view('finance.jobs', 'all', 'All', 90, {}, jobColumns, { sort:{ id:'start', dir:'desc' } }),
    view('finance.project', 'all', 'All', 10, {}, all([column('date', 3)])),
    view('finance.project', 'in', 'In', 20, { direction:'in' }, all([column('date', 3), column('due', 4)])),
    view('finance.project', 'out', 'Out', 30, { direction:'out' }, all([column('date', 3), column('category', 4)]))
  ];
  const company = { owed_cents:1820000, overdue_cents:1502000, to_pay_cents:698200, to_pay_overdue_cents:486200, cash_cents:2451900, cash_projected_cents:3870000, cash_projected_on:day(30), open_jobs_profit_cents:1945000, open_jobs_without_costs:1, collected_cents:970000, spent_cents:722890 };
  const projectFigures = { contract_cents:2684000, collected_cents:250000, owed_cents:842000, overdue_cents:842000, invoiced_cents:1092000, to_invoice_cents:1592000, retained_cents:0, credited_cents:0, cost_cents:1648000, cost_to_date_cents:504650, profit_cents:1036000, profit_to_date_cents:-254650, margin:0.386, next_due:{ record_id:'scheduled:sch_maple_2', title:'Work start', due_date:day(4), amount_cents:842000 },
    costs:[{ key:'material', label:'Materials', planned_cents:912000, actual_cents:486200, records:2, record_id:'' }, { key:'labor', label:'Labor', planned_cents:640000, actual_cents:0, records:0, record_id:'' }, { key:'commission', label:'Commission', planned_cents:78000, actual_cents:0, records:0, record_id:'' }, { key:'other', label:'Other', planned_cents:18000, actual_cents:18450, records:1, record_id:'expense:exp_1' }] };
  const used = { payouts:true, disputes:true, bills:true, receipts:true, recurring:false, retainage:false, credits:true, quickbooks:true, autopay:true, tax:false, payments_ready:true };
  const waits = (kind, record_id, title, amount_cents, more = {}) => ({ id:`${kind}:${record_id}`, kind, title, count:1, amount_cents, record_id, project:records.find((one) => one.id === record_id)?.project || null, party:records.find((one) => one.id === record_id)?.party || null, due_date:records.find((one) => one.id === record_id)?.due_date || '', act:'', ...more });
  const attention = [
    waits('dispute', 'dispute:dsp_1', 'Card dispute', 600000, { act:'respond' }), waits('overdue', 'invoice:inv_1042', 'Deposit', 842000, { act:'remind' }), waits('overdue', 'invoice:inv_1046', 'Phase 1', 660000, { act:'remind' }),
    waits('bill_due', 'bill:bill_1', 'Shingles and underlayment', 486200, { act:'pay' }), waits('quickbooks', 'bill:bill_1', 'Shingles and underlayment', 486200, { reason:'QuickBooks has no vendor named ABC Supply.', act:'quickbooks_retry' }),
    waits('ready_to_invoice', 'scheduled:sch_maple_2', 'Work start', 842000, { act:'invoice' }), waits('receipt_review', 'receipt:rct_1', 'The Home Depot', 23180, { act:'review' }), waits('receipt_no_project', 'receipt:rct_2', 'Shell', 4120, { act:'move' })
  ];
  const job = (project, state, contract, collected, owed, cost) => ({ project:copy(project), state, id:project.id, window:{ start:day(-40), end:day(20), scheduled:true }, contract_cents:contract, collected_cents:collected, owed_cents:owed, cost_cents:cost, cost_known:cost !== null, profit_cents:cost === null ? null : contract - cost, margin:cost === null ? null : (contract - cost) / contract });
  const jobs = [job(maple, 'open', 2684000, 250000, 842000, 1648000), job(oak, 'open', 3480000, 570000, 660000, 2571000), job(elm, 'open', 636000, 105000, 318000, null)];
  const moves = (record_id, direction, amount_cents, offset, title, more = {}) => ({ id:`${record_id || title}:${offset}`, record_id, direction, title, party:records.find((one) => one.id === record_id)?.party || null, project:records.find((one) => one.id === record_id)?.project || null, date:day(offset), amount_cents, expected:offset >= 0, late:false, ...more });
  const cash = [
    ...[-160, -128, -97, -66].flatMap((offset, at) => [moves('', 'in', 540000 + at * 90000, offset, 'Payment'), moves('', 'out', 410000 + at * 35000, offset + 9, 'Payroll')]),
    moves('payment:pay_2', 'in', 250000, -40, 'Inspection and repair'), moves('', 'out', 186000, -33, 'Payroll'), moves('payment:pay_1', 'in', 600000, -20, 'Phase 1'), moves('', 'out', 194000, -19, 'Payroll'), moves('refund:ref_1', 'out', 30000, -12, 'Refund'), moves('expense:exp_2', 'out', 6240, -9, 'Permit'), moves('', 'out', 201000, -5, 'Payroll'), moves('expense:exp_1', 'out', 18450, -3, 'Dump fee'),
    moves('invoice:inv_1042', 'in', 842000, 0, 'Deposit', { late:true }), moves('invoice:inv_1046', 'in', 660000, 0, 'Phase 1', { late:true }), moves('bill:bill_1', 'out', 486200, 0, 'Shingles and underlayment', { late:true }), moves('payment:pay_3', 'in', 120000, 1, 'Payment'), moves('scheduled:sch_maple_2', 'in', 842000, 4, 'Work start'), moves('bill:bill_2', 'out', 212000, 9, 'Crane, two days'), moves('', 'out', 205000, 9, 'Payroll'), moves('', 'out', 640000, 23, 'Payroll'), moves('invoice:inv_1048', 'in', 318000, 24, 'Final payment'), moves('scheduled:sch_elm_2', 'in', 318000, 38, 'Completion'), moves('', 'out', 205000, 51, 'Payroll')
  ];
  // The bank has today what the company's figures say.
  const cashStart = company.cash_cents - cash.filter((one) => !one.expected).reduce((total, one) => total + (one.direction === 'in' ? 1 : -1) * one.amount_cents, 0);
  // What each one waits for, as the server says it (financials/records.ts).
  for (const one of records) one.next ??= { draft:'send', overdue:'remind', ready:'invoice', review:'review', needs_response:'respond' }[one.state] || (one.type === 'bill' && one.open_cents ? 'pay' : one.kind === 'unmatched' ? 'apply' : one.can.includes('quickbooks_retry') ? 'quickbooks_retry' : '');
  return { cash, cashStart, cashOn:'', records, views, company, projectFigures, used, attention, jobs, settings:{ opening_balance_cents:2451900 }, currency:'USD', details:{}, calls:[], answers:{}, refuse:{}, slow:0 };
}

/* What moved the bank balance, a day at a time: before today it cleared, from today on it is expected. */
function cashFlow(data, { from, through, today, grain, items }){
  const days = Math.round((Date.parse(through) - Date.parse(from)) / 86400000) + 1, plus = (date, count) => new Date(Date.parse(date) + count * 86400000).toISOString().slice(0, 10), nextMonth = (date) => new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 1)).toISOString().slice(0, 10);
  const moved = data.cash.filter((one) => one.date <= through), sum = (list, side, expected) => list.filter((one) => one.direction === side && one.expected === expected).reduce((total, one) => total + one.amount_cents, 0);
  const balance = (until, only = () => true) => data.cashStart + moved.filter((one) => one.date <= until && only(one)).reduce((total, one) => total + (one.direction === 'in' ? 1 : -1) * one.amount_cents, 0), points = [];
  for (let at = from; at <= through;) { const next = grain === 'month' ? nextMonth(at) : plus(at, grain === 'week' ? 7 : 1), last = plus(next, -1), own = moved.filter((one) => one.date >= at && one.date < next); points.push({ from:at, through:last, in_cents:sum(own, 'in', false), in_expected_cents:sum(own, 'in', true), out_cents:sum(own, 'out', false), out_expected_cents:sum(own, 'out', true), balance_cents:data.cashStart === null || last < data.cashOn ? null : balance(last) }); at = next; }
  const eve = plus(from, -1), on = data.cashStart === null ? '' : data.cashOn > eve ? data.cashOn : eve;
  return { ok:true, currency:data.currency, today, days, opening_on:on > through ? '' : on, opening_cents:on && on <= through ? balance(on) : null, balance_today_cents:data.cashStart === null ? null : balance(today, (one) => !one.expected), points, ...(items ? { items:moved.filter((one) => one.date >= from) } : {}) };
}

/** What the server says to a read, from the records above. */
export function answerRead(data, path, query){
  const list = (value) => String(value || '').split(',').filter(Boolean);
  const inScope = (record) => (!query.project_id || record.project?.id === query.project_id) && (!query.branch_id || record.branch_id === query.branch_id);
  const toInvoice = (record) => (record.type === 'scheduled' ? ['ready', 'upcoming', 'overdue'].includes(record.state) : record.type === 'invoice' && record.state === 'draft');
  const matches = (record, by) => (by.stage !== 'to_invoice' || toInvoice(record)) && (!by.direction || record.direction === by.direction) && (!list(by.types).length || list(by.types).includes(record.type)) && (!list(by.states).length || list(by.states).includes(record.state));
  if (path === 'records') {
    const words = String(query.q || '').toLowerCase(), key = { date:'date', due:'due_date', amount:'amount_cents', open:'open_cents' }[query.sort] || 'date';
    const base = data.records.filter((record) => inScope(record) && (!words || JSON.stringify([record.title, record.number, record.party?.name, record.project?.title]).toLowerCase().includes(words)) && (!query.from || (record.date || record.due_date) >= query.from) && (!query.through || (record.date || record.due_date) <= query.through));
    const found = base.filter((record) => matches(record, query)).sort((a, b) => { const left = query.sort === 'name' ? a.party?.name || a.title : a[key] || a.due_date || '', right = query.sort === 'name' ? b.party?.name || b.title : b[key] || b.due_date || ''; return (left < right ? -1 : left > right ? 1 : 0) * (query.dir === 'asc' ? 1 : -1); });
    const from = Number(query.cursor || 0), limit = Number(query.limit || 100), counts = {}, sum = (field) => found.reduce((total, record) => total + record[field], 0);
    for (const record of base) for (const word of [record.type, record.state]) counts[word] = (counts[word] || 0) + 1;
    return { ok:true, records:found.slice(from, from + limit), next_cursor:from + limit < found.length ? String(from + limit) : null, count:found.length, totals:{ amount_cents:sum('amount_cents'), open_cents:sum('open_cents') }, counts, view_counts:Object.fromEntries(list(query.counts_for).map((id) => [id, base.filter((record) => matches(record, data.views.find((view) => view.id === id)?.data.filters || {})).length])) };
  }
  if (path.startsWith('records/')) {
    const id = decodeURIComponent(path.slice(8)), record = data.records.find((one) => one.id === id);
    if (!record) return null;
    const own = data.records.filter((one) => one.parent_id === id || one.invoice_ids?.includes(id) || one.payout_id === id || record.invoice_ids?.includes(one.id));
    return { ok:true, record, lines:record.type === 'invoice' ? [{ id:'l1', label:record.title, note:'', quantity:1, unit_cents:record.amount_cents, amount_cents:record.amount_cents, kind:'item' }, { id:'total', label:'Total', note:'', quantity:1, unit_cents:0, amount_cents:record.amount_cents, kind:'total' }] : [], allocations:own.map((one) => ({ record_id:one.id, title:'', date:one.date, amount_cents:one.amount_cents, state:one.state })),
      history:[{ at:`${record.date || day(-1)}T15:20:00Z`, kind:'created', by:'Ana Lopez', note:'' }, ...(record.type === 'invoice' ? [{ at:`${record.date}T15:24:00Z`, kind:'sent', by:'Ana Lopez', note:'teresa@example.com' }] : [])], files:Array.from({ length:record.files }, (_, at) => ({ id:`f${at}`, name:'receipt.pdf', url:'/v1/files/receipt.pdf', content_type:'application/pdf' })), links:[], ...data.details[id] };
  }
  if (path === 'summary') return { ok:true, figures:query.project_id ? data.projectFigures : data.company, used:data.used, currency:data.currency, settings:data.settings };
  if (path === 'attention') { const items = data.attention.filter((item) => !query.project_id || item.project?.id === query.project_id), counts = {}; for (const item of items) counts[item.kind] = (counts[item.kind] || 0) + 1; return { ok:true, total:items.length, counts, items, unavailable:[] }; }
  if (path === 'jobs') {
    const words = String(query.q || '').toLowerCase(), of = (job) => (query.sort === 'name' ? job.project.title : query.sort === 'margin' ? job.margin : query.sort === 'start' ? job.window.start : job[`${query.sort || 'profit'}_cents`]);
    const found = data.jobs.filter((job) => (!query.state || job.state === query.state) && (query.result !== 'loss' || (job.profit_cents !== null && job.profit_cents < 0)) && (!words || JSON.stringify(job.project).toLowerCase().includes(words)) && (!query.from || job.window.end >= query.from) && (!query.through || job.window.start <= query.through));
    // What is not known is last, whichever way it is sorted.
    found.sort((a, b) => { const left = of(a), right = of(b); if (left === null || right === null) return (left === null) - (right === null); return (left < right ? -1 : left > right ? 1 : 0) * (query.dir === 'asc' ? 1 : -1); });
    const at = Number(query.cursor || 0), limit = Number(query.limit || 100), sum = (key) => found.reduce((total, job) => total + (job[key] || 0), 0);
    return { ok:true, items:found.slice(at, at + limit), next_cursor:at + limit < found.length ? String(at + limit) : null, count:found.length, currency:data.currency, totals:{ ...Object.fromEntries(['contract_cents', 'collected_cents', 'owed_cents', 'cost_cents', 'profit_cents'].map((key) => [key, sum(key)])), cost_unknown:found.filter((job) => job.cost_cents === null).length } };
  }
  if (path === 'cash-flow') return cashFlow(data, query);
  return null;
}

const permissions = (...keys) => Object.fromEntries(keys.map((key) => [key, true]));
export const people = {
  owner:permissions('view_financials', 'manage_project_billing', 'refund_payments', 'manage_company_settings'),
  office:permissions('view_financials', 'manage_project_billing'),
  viewer:permissions('view_financials'),
  nobody:{}
};
export const FLAGS = { 'platform.money':true, 'money.merchant_processing':true, 'money.invoices':true, 'integrations.quickbooks':true };

/* The page's own stand-ins: who is signed in, the route, words that are not translated. */
function standIn({ permissions, flags, route }){
  window.toasts = []; window.routes = [];
  window.__APP = { userOrgId:'org', orgId:'org', userBranchId:'default' };
  const handlers = [];
  let now = { ...route };
  const navigation = {
    read:() => ({ ...now }), registerHandler(id, handler){ handlers.push(handler); return () => handlers.splice(handlers.indexOf(handler), 1); },
    navigate(next){ now = Object.fromEntries(Object.entries({ ...now, ...next }).filter(([, value]) => value !== null && value !== '')); window.routes.push({ ...now }); }, replace(next){ navigation.navigate(next); },
    /** A link, Back or the assistant. */
    open(next){ now = { ...next }; handlers.forEach((handler) => handler.apply({ ...now })); }
  };
  const capabilities = { current:() => ({ definitions_by_key:Object.fromEntries(Object.keys(flags).map((key) => [key, {}])), effective_by_key:flags }) };
  const contexts = {};
  window.Portal = { navigation, capabilities, currentUser:{ permissions }, util:{ hasPerm:(key) => permissions[key] === true }, ui:{ showToast:(...parts) => window.toasts.push(parts) }, appFlags:{ current:() => ({}), has:(scope, key) => flags[`${scope}.${key}`] === true }, assistantContext:{ set(id, read){ contexts[id] = read; return () => { delete contexts[id]; }; }, read:() => Object.fromEntries(Object.entries(contexts).map(([id, read]) => [id, read()])) } };
}

export const SIZES = { desktop:{ width:1440, height:900 }, laptop:{ width:1180, height:740 }, beside:{ width:760, height:900 }, phone:{ width:390, height:844 } };

/** The app as `who` (people) has it: app 'company', 'project' (14 Maple St) or a widget ({ view, ...params }). `adjust(data)` changes the records first. */
export async function openApp(browser, { who = 'owner', size = 'desktop', app = 'company', route = {}, adjust = null, flags = {}, dark = false, icons = false } = {}){
  const context = await browser.newContext({ viewport:SIZES[size] || size, timezoneId:ZONE, locale:'en-US', hasTouch:size === 'phone', isMobile:size === 'phone' }), page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [], data = fixtures();
  adjust?.(data);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (/^\[(finance|app-screens)\]/.test(message.text())) errors.push(message.text()); });
  page.on('dialog', (dialog) => { errors.push(`dialog: ${dialog.message()}`); dialog.dismiss(); });
  await page.addInitScript((offset) => { const Real = Date; window.Date = class extends Real { constructor(...parts){ if (parts.length) super(...parts); else super(Real.now() + offset); } static now(){ return Real.now() + offset; } }; }, Date.parse(NOW) - Date.now());
  await page.route('**/*', async (request) => {
    const asked = request.request(), url = new URL(asked.url()), method = asked.method();
    if (url.host !== 'finance.test') return icons && /fontawesome|font-awesome|cdnjs/.test(url.href) ? request.continue() : request.abort();
    if (url.pathname === '/v1/config-library/read/collection_view') return request.fulfill({ json:{ entries:data.views } });
    const path = url.pathname.replace(/^\/v1\/(financials|payments)\/organizations\/org\//, '$1:'), key = `${method} ${path}`;
    if (path !== url.pathname) {
      if (data.slow) await new Promise((resolve) => setTimeout(resolve, data.slow));
      const query = Object.fromEntries(url.searchParams);
      let body = null;
      try { body = asked.postDataJSON(); } catch { body = asked.postData(); }
      if (method !== 'GET') data.calls.push({ key, query, body });
      const refused = Object.entries(data.refuse).find(([start]) => key.startsWith(start));
      if (refused) return request.fulfill({ status:422, json:{ ok:false, message:refused[1] } });
      // `answers` ('POST payments:invoices') are a test's own: a value, or a function of { body, query, data }.
      const own = Object.entries(data.answers).find(([start]) => key.startsWith(start));
      if (own) return request.fulfill({ json:copy(typeof own[1] === 'function' ? own[1]({ body, query, data, key }) : own[1]) });
      const read = method === 'GET' && path.startsWith('financials:') ? answerRead(data, path.slice(11), query) : method === 'GET' ? null : { ok:true };
      return read ? request.fulfill({ json:read }) : request.fulfill({ status:404, json:{ ok:false, message:`${key} is not known here.` } });
    }
    if (url.pathname.startsWith('/v1/')) return request.fulfill({ body:'ok' });
    if (url.pathname.startsWith('/libraries/') || url.pathname.startsWith('/portal/')) return readFile(new URL(url.pathname.slice(1), publicDir)).then((body) => request.fulfill({ contentType:url.pathname.endsWith('.css') ? 'text/css' : 'application/javascript; charset=utf-8', body }), () => request.fulfill({ status:404, body:'' }));
    return request.fulfill({ contentType:'text/html', body:`<!doctype html><html${dark ? ' data-fm-theme="dark"' : ''}><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/portal/theme.css">${icons ? '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">' : ''}<style>body{margin:0;font:14px Montserrat,Arial,sans-serif;background:var(--fm-bg,#fff);color:var(--fm-text,#101828)}main{height:100dvh}</style><main></main>` });
  });
  await page.goto('https://finance.test/');
  const project = app === 'project';
  await page.evaluate(standIn, { permissions:people[who], flags:{ ...FLAGS, ...flags }, route:{ ...(project ? { project:maple.id, projectTab:'money' } : { tab:'financials' }), ...route } });
  for (const script of ['app-runtime/firstmate-embeddable-apps.js', 'app-runtime/app-chrome.js', 'app-runtime/app-slots.js', 'platform-ui/platform-ui.js', 'payments-api/payments-api.js', 'financials-api/financials-api.js', 'app-screens/app-screens.js', 'apps/finance/core.js', 'apps/finance/app.js']) await page.addScriptTag({ url:`https://finance.test/libraries/${script}` });
  await page.evaluate(async ({ app, project, permissions }) => {
    const main = document.querySelector('main');
    if (typeof app === 'object') { window.handle = window.FirstMateFinanceApp.mountView({ root:main, orgId:'org', permissions, params:app }); return; }
    window.handle = await window.FirstMateEmbeddableApps.mount(main, project ? 'project.money' : 'portal.financials', { surface:project ? 'project_modal' : 'portal_tab', orgId:'org', permissions, ...(project ? { project:{ id:'prj_maple', title:'14 Maple St' }, projectId:'prj_maple', active:true } : {}) });
  }, { app, project, permissions:people[who] });
  return { page, errors, data, close:() => context.close() };
}

export async function withBrowser(work){
  await mkdir(shots, { recursive:true });
  const browser = await chromium.launch({ headless:true, ...(process.env.CHROME_PATH ? { executablePath:process.env.CHROME_PATH } : { channel:'chrome' }) });
  try { return await work(browser); } finally { await browser.close(); }
}
/** The panel that is open, once it has come in. */
export const panel = (page) => page.locator('aside[role="dialog"]:not([inert])');
export const row = (page, id) => page.locator(`[data-dg-row="${id}"]`);
/** The write the page made, once it has been made: `key` starts 'POST payments:invoices'. */
export async function called(data, key, body = {}){
  for (let at = 0; at < 50; at += 1) {
    const found = data.calls.find((call) => call.key.startsWith(key) && Object.entries(body).every(([name, value]) => JSON.stringify(call.body?.[name]) === JSON.stringify(value)));
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return assert.fail(`${key} ${JSON.stringify(body)} was not called; ${JSON.stringify(data.calls)}`);
}
/** A picture for people, and nothing scrolls sideways. */
export async function shoot(page, name){
  await page.waitForTimeout(360); // panels and menus move in
  const path = new URL(`${name}.png`, shots).pathname;
  await page.screenshot({ path });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name} scrolls sideways`);
  return path;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [place = 'overview', size = 'desktop', ...rest] = process.argv.slice(2), given = Object.fromEntries(rest.filter((word) => word.includes('=')).map((word) => [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)]));
  await withBrowser(async (browser) => {
    const route = { ...(place === 'project' ? {} : { financeView:place }), ...(given.list ? { financeList:given.list } : {}), ...(given.record ? { financeRecord:given.record } : {}), ...(given.new ? { financeNew:given.new } : {}) };
    const { page, errors } = await openApp(browser, { app:place === 'project' ? 'project' : 'company', size, route, who:given.who || 'owner', dark:rest.includes('dark'), icons:true });
    await page.waitForTimeout(1800);
    console.log(await shoot(page, [place, size, ...rest.map((word) => word.replace(/\W+/g, '-'))].join('-')), errors.length ? `\n${errors.join('\n')}` : '');
  });
}
