// Money going out on finance-app.mjs's page: the receipts, bills, expenses, vendors and cost lists the payments API
// answers with, kept as a small server would keep them, so what a screen writes is what it reads next. For
// finance-money-out-browser.test.mjs, and for looking at a screen while it is made:
//   node public/v1/tests/helpers/finance-money-out.mjs desktop record=receipt:rct_1 dark   -> output/finance-ui/<name>.png
import { pathToFileURL } from 'node:url';
import { day, openApp, shoot, SIZES, withBrowser } from './finance-app.mjs';

const copy = (value) => JSON.parse(JSON.stringify(value));
const maple = { id:'prj_maple', title:'14 Maple St', address:'14 Maple St, Austin TX' }, oak = { id:'prj_oak', title:'22 Oak Rd', address:'22 Oak Rd, Austin TX' }, elm = { id:'prj_elm', title:'9 Elm Ave', address:'9 Elm Ave, Round Rock TX' };
const PROJECTS = [maple, oak, elm];
export const CATEGORIES = [['material_order', 'Materials'], ['labor', 'Labor'], ['equipment', 'Equipment'], ['disposal', 'Disposal'], ['permits', 'Permits'], ['fuel', 'Fuel'], ['reimbursement', 'Reimbursement'], ['other', 'Other']].map(([id, label]) => ({ id, label, hidden:false, built_in:false }));

/** A receipt as the payments API has it, and its line in the list. */
export function receipt(id, { project = null, vendor = '', cents = 0, date = day(0), suggested = [], status = 'needs_review', type = 'image/svg+xml', name = `${id}.svg`, items = [], ...more } = {}){
  return { id, revision:1, project_id:project?.id || '', branch_id:'default', status, title:vendor || name, total_cents:cents, currency:'USD', purchase_date:date, purchase_time:'', file:{ media_id:`media_${id}`, file_name:name, content_type:type }, file_url:`/v1/payments/organizations/org/receipts/${id}/file`,
    extraction:{ vendor_name:vendor, document_number:'', payment_method:'', project_reference:'', line_items:items, warnings:[], amount_direction:'charge', ...more.extraction }, user_overrides:{}, suggested_target_keys:suggested, attributed_target_keys:[], attribution:{ target_keys:[] }, reimbursement_request:{}, duplicate_of_receipt_id:'', uploaded_by:{ name:'Luis Ortega' }, uploaded_at:`${day(0)}T14:10:00Z`, ...Object.fromEntries(Object.entries(more).filter(([key]) => key !== 'extraction')) };
}
const asRecord = (one) => ({ id:`receipt:${one.id}`, type:'receipt', direction:'out', title:one.user_overrides.vendor_name || one.title, number:'', party:one.extraction.vendor_name || one.user_overrides.vendor_name ? { name:one.user_overrides.vendor_name || one.extraction.vendor_name } : null, project:copy(PROJECTS.find((project) => project.id === one.project_id) || null), branch_id:'default', date:one.purchase_date, due_date:'', days_late:0,
  state:{ needs_review:'review', ready:'review', processing:'reading', applied:'applied', void:'void' }[one.status], amount_cents:one.total_cents, open_cents:0, currency:'USD', method:'', category:'', memo:'', files:1, quickbooks:null,
  can:['needs_review', 'ready'].includes(one.status) ? ['review', 'move', 'void', ...(one.reimbursement_request.status === 'submitted' ? ['reimburse_approve', 'reimburse_ask', 'reimburse_decline'] : [])] : one.status === 'applied' ? ['review', 'move', 'void'] : [] });

const lines = [['Ridge vent, 4 ft', 6, 1898], ['Roofing nails, 5 lb', 2, 2149], ['Drip edge, 10 ft', 5, 859], ['Sealant', 3, 1050]].map(([description, quantity, unit], at) => ({ id:`l${at}`, description, quantity, unit_price_cents:unit, total_cents:quantity * unit }));
const MATERIALS = 'scope_resource_list:ml_shingles', CREW = 'scope_resource_list:ll_crew';

export function moneyOut(data){
  data.costSettings = { ok:true, categories:CATEGORIES, receipts:{ require_date:false, require_time:false } };
  data.views.find((view) => view.id === 'finance.out.receipts').data.action = 'accept_all';
  data.receipts = [
    receipt('rct_1', { project:maple, vendor:'The Home Depot', cents:23180, suggested:['expense_category:material_order'], items:lines, extraction:{ document_number:'4417-00021', payment_method:'card', payment_last_four:'7712' } }),
    receipt('rct_2', { vendor:'Shell', cents:4120, date:day(-1), extraction:{ project_reference:'9 Elm Ave' } }),
    receipt('rct_3', { project:oak, vendor:'Lowe\u2019s', cents:8765, date:day(-2), suggested:['expense_category:material_order'], reimbursement_request:{ id:'rr_3', status:'submitted', amount_cents:8765, currency:'USD', note:'Paid with my own card', requested_by:{ user_id:'usr_luis', name:'Luis Ortega' } } }),
    receipt('rct_4', { project:maple, vendor:'ABC Supply', cents:486200, date:day(-3), suggested:[MATERIALS], type:'application/pdf', name:'SO-88214.pdf' })
  ];
  data.bills = {
    bill_1:{ id:'bill_1', project_id:'prj_maple', vendor:{ id:'v_abc', name:'ABC Supply' }, bill_number:'SO-88214', bill_date:day(-24), due_date:day(-2), category:'material_order', memo:'', amount_cents:486200, paid_cents:0, open_cents:486200, expense_target_keys:[MATERIALS], attachments:[], payments:[] },
    bill_2:{ id:'bill_2', project_id:'prj_oak', vendor:{ id:'v_crane', name:'Lone Star Crane' }, bill_number:'7781', bill_date:day(-5), due_date:day(9), category:'equipment', memo:'', amount_cents:212000, paid_cents:0, open_cents:212000, expense_target_keys:[], attachments:[], payments:[] }
  };
  data.expenses = { exp_1:{ id:'exp_1', project_id:'prj_maple', vendor:{ id:'v_dump', name:'City Landfill' }, category:'disposal', memo:'', amount_cents:18450, expense_date:day(-3), method:'card', expense_target_keys:[] } };
  const sync = () => { data.records = [...data.records.filter((one) => one.type !== 'receipt'), ...data.receipts.map(asRecord)]; };
  sync();
  const find = (id) => data.receipts.find((one) => one.id === id), record = (id) => data.records.find((one) => one.id === id);
  const last = (key) => key.split('/').at(-1), at = (key, index) => key.slice(key.indexOf(':') + 1).split('/')[index];
  const saveBill = (bill, body) => { Object.assign(bill, body); const line = record(`bill:${bill.id}`); Object.assign(line, { party:{ name:bill.vendor.name }, amount_cents:bill.amount_cents, open_cents:bill.amount_cents - bill.paid_cents, number:bill.bill_number || '', due_date:bill.due_date || '', project:copy(PROJECTS.find((one) => one.id === bill.project_id) || null), files:bill.attachments.length, state:bill.paid_cents >= bill.amount_cents ? 'paid' : bill.paid_cents ? 'partial' : line.state, can:bill.paid_cents ? [...(bill.paid_cents < bill.amount_cents ? ['pay'] : []), 'edit'] : ['pay', 'edit', 'void'] }); data.details[line.id] = { files:bill.attachments.map((file) => ({ id:file.media_id, name:file.file_name, url:`/v1/files/${file.media_id}`, content_type:file.content_type })) }; return { ok:true, bill:copy(bill) }; };
  data.uploads = 0; data.reads = [{ vendor:'Sherwin-Williams', cents:12995 }];
  data.answers = {
    'GET payments:cost-settings':() => data.costSettings,
    'GET payments:vendors':({ query }) => ({ ok:true, vendors:[{ id:'v_abc', name:'ABC Supply', email:'orders@abc.example' }, { id:'v_crane', name:'Lone Star Crane', email:'' }, { id:'v_dump', name:'City Landfill', email:'' }].filter((one) => one.name.toLowerCase().includes(String(query.q || '').toLowerCase())) }),
    'GET payments:projects/':({ key }) => { const id = at(key, 1); if (key.endsWith('/receipts')) return { ok:true, receipts:data.receipts.filter((one) => one.project_id === id) }; return { ok:true, expense_summary:{ targets:id === 'prj_maple' ? [{ target_key:MATERIALS, title:'Shingles order', resource_type:'material', projected_cents:486200 }, { target_key:CREW, title:'Roof crew', resource_type:'labor', projected_cents:640000 }] : [], category_targets:CATEGORIES.map((one) => ({ target_key:`expense_category:${one.id}`, title:one.label, resource_type:'other' })) } }; },
    // The company's receipts only when the company is asked about; else one's own, as the server does.
    'GET payments:receipts':({ key, query }) => (last(key) === 'payments:receipts' || key === 'GET payments:receipts' ? { ok:true, receipts:query.association_kind === 'organization' ? data.receipts : [] } : { ok:true, receipt:find(at(key, 1)) }),
    'PATCH payments:receipts/':({ key, body }) => { const one = find(at(key, 1)); Object.assign(one.user_overrides, body); for (const name of ['total_cents', 'purchase_date', 'purchase_time']) if (name in body) one[name] = body[name]; one.revision += 1; sync(); return { ok:true, receipt:one }; },
    'POST payments:receipts/':({ key, body }) => { const one = find(at(key, 1)), act = at(key, 2); if (act === 'project') { one.project_id = body.project_id; one.suggested_target_keys = ['expense_category:material_order']; } if (act === 'apply') { one.status = 'applied'; one.attributed_target_keys = body.target_keys; one.attribution = { target_keys:body.target_keys }; } sync(); return { ok:true, receipt:one }; },
    'DELETE payments:receipts/':({ key }) => { const one = find(at(key, 1)); one.status = 'void'; sync(); return { ok:true }; },
    'POST payments:receipts':() => { const read = data.reads[data.uploads % data.reads.length], one = receipt(`up_${data.uploads += 1}`, { ...read, ...(read.cents ? { cents:read.cents + (data.uploads - 1) * 100 } : {}), name:'photo.svg' }); data.receipts.unshift(one); sync(); return { ok:true, receipt:one }; },
    'POST payments:projects/':() => { const read = data.reads[data.uploads % data.reads.length], one = receipt(`up_${data.uploads += 1}`, { ...read, ...(read.cents ? { cents:read.cents + (data.uploads - 1) * 100 } : {}), project:maple, name:'photo.svg' }); data.receipts.unshift(one); sync(); return { ok:true, receipt:one }; },
    'POST payments:reimbursements/':({ key, body }) => { const one = find(at(key, 1)); Object.assign(one.reimbursement_request, { status:{ approve:'approved', reject:'rejected', needs_clarification:'needs_clarification', mark_paid:'paid' }[body.action], payment_timing:body.payment_timing, review_note:body.note || '' }); sync(); return { ok:true, receipt:one }; },
    'GET payments:bills/':({ key }) => ({ ok:true, bill:data.bills[at(key, 1)] }),
    'GET payments:expenses/':({ key }) => ({ ok:true, expense:data.expenses[at(key, 1)] }),
    'PATCH payments:bills/':({ key, body }) => saveBill(data.bills[at(key, 1)], body),
    'POST payments:bills/':({ key, body }) => { const bill = data.bills[at(key, 1)], act = at(key, 2); if (act === 'payments' && at(key, 4) === 'void') { const one = bill.payments.find((entry) => entry.id === at(key, 3)); one.voided = true; return saveBill(bill, { paid_cents:bill.paid_cents - one.amount_cents }); } if (act === 'payments') { bill.payments.push({ id:`pd_${bill.payments.length + 1}`, paid_date:body.paid_date, amount_cents:body.amount_cents, method:body.method, reference:body.reference || '', voided:false }); return saveBill(bill, { paid_cents:bill.paid_cents + body.amount_cents }); } if (act === 'attachments') { bill.attachments.push({ media_id:`m_${bill.attachments.length + 1}`, file_name:body.file_name, content_type:body.content_type }); return saveBill(bill, {}); } if (act === 'void') { record(`bill:${bill.id}`).state = 'void'; record(`bill:${bill.id}`).can = []; } return { ok:true, bill }; },
    'POST payments:bills':({ body }) => { const bill = data.bills.bill_9 = { id:'bill_9', bill_number:'', due_date:'', memo:'', expense_target_keys:[], ...body, paid_cents:0, attachments:[], payments:[] }; if (!record('bill:bill_9')) data.records.push({ ...record('bill:bill_2'), id:'bill:bill_9', title:'', number:'', state:'open', quickbooks:null }); return saveBill(bill, {}); },
    'POST payments:expenses/':() => ({ ok:true }), 'PATCH payments:expenses/':({ key, body }) => { const one = data.expenses[at(key, 1)]; if (body.project_id !== undefined) record(`expense:${one.id}`).project = copy(PROJECTS.find((project) => project.id === body.project_id) || null); return { ok:true, expense:Object.assign(one, body) }; },
    'POST payments:expenses':({ body }) => { const one = data.expenses.exp_9 = { id:'exp_9', ...body }; data.records.push({ ...record('expense:exp_1'), id:'expense:exp_9', title:'', party:{ name:body.vendor.name }, amount_cents:body.amount_cents, project:copy(PROJECTS.find((project) => project.id === body.project_id) || null) }); return { ok:true, expense:one }; }
  };
}

/** A receipt as it was photographed. */
export const picture = (name = 'THE HOME DEPOT', total = '231.80') => `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1500" viewBox="0 0 900 1500"><rect width="900" height="1500" fill="#6f665c"/><g transform="rotate(-2 450 750)"><path d="M150 60H750V1430l-30-22-30 22-30-22-30 22-30-22-30 22-30-22-30 22-30-22-30 22-30-22-30 22-30-22-30 22-30-22-30 22-30-22-30 22-30-22Z" fill="#faf8f2"/><g font-family="monospace" fill="#222"><text x="450" y="160" text-anchor="middle" font-size="44" font-weight="700">${name}</text><text x="450" y="210" text-anchor="middle" font-size="24">2001 S LAMAR BLVD, AUSTIN TX</text>${['RIDGE VENT 4FT  6@18.98', 'NAILS 5LB       2@21.49', 'DRIP EDGE 10FT  5@8.59', 'SEALANT         3@10.50'].map((line, at) => `<text x="200" y="${340 + at * 62}" font-size="30">${line}</text>`).join('')}<path d="M200 620H700" stroke="#222" stroke-dasharray="8 8" stroke-width="3"/><text x="200" y="700" font-size="42" font-weight="700">TOTAL</text><text x="700" y="700" text-anchor="end" font-size="42" font-weight="700">$${total}</text><text x="200" y="770" font-size="28">VISA ****7712</text></g></g></svg>`;

/** The page's own stand-ins for what other libraries bring: search, people, the camera, the PDF viewer. */
function others(projects){
  const found = (options) => projects.filter((one) => `${one.title} ${one.address}`.toLowerCase().includes(String(options.query || '').toLowerCase()));
  window.PlatformAPI = { search:{ projectsAndContacts:async (_org, options) => ({ results:found(options).map((one) => ({ id:one.id, title:one.title, subtitle:one.address })) }) }, users:{ list:async () => ({ users:[{ id:'usr_ana', name:'Ana Lopez', email:'ana@example.com' }, { id:'usr_luis', name:'Luis Ortega', email:'luis@example.com' }] }) } };
  window.cameras = 0;
  window.FirstMateCamera = { open:async (options) => { window.cameras += 1; for (const name of window.shots || []) await options.onCapture({ file:new File(['<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'], name, { type:'image/svg+xml' }) }); return []; } };
  window.FirstMatePdf = { mount:(host) => { host.innerHTML = '<div style="height:100%;display:grid;place-items:center;font:600 15px sans-serif;color:#667085">PDF</div>'; return { destroy(){}, resize(){} }; } };
}

/** The app with money out in it; `route` is opened once the stand-ins are there. `adjust(data)` comes after moneyOut. */
export async function openOut(browser, { route = {}, adjust = null, ...options } = {}){
  const opened = await openApp(browser, { ...options, route:options.app === 'project' ? {} : { financeView:'out' }, adjust(data){ moneyOut(data); adjust?.(data); } });
  await opened.page.route('**/receipts/*/file*', (request) => request.fulfill({ contentType:'image/svg+xml', body:picture() }));
  await opened.page.route('**/v1/files/**', (request) => request.fulfill({ contentType:'image/svg+xml', body:picture() }));
  await opened.page.evaluate(others, PROJECTS);
  const go = (next) => opened.page.evaluate((to) => window.Portal.navigation.open({ ...window.Portal.navigation.read(), ...to }), next);
  if (Object.keys(route).length) await go(route);
  return { ...opened, go };
}
export { SIZES, withBrowser };

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [size = 'desktop', ...rest] = process.argv.slice(2), given = Object.fromEntries(rest.filter((word) => word.includes('=')).map((word) => [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)]));
  await withBrowser(async (browser) => {
    const width = Number(size), { page, errors } = await openOut(browser, { app:given.app || 'company', size:width ? { width, height:900 } : size, dark:rest.includes('dark'), icons:true, who:given.who || 'owner', route:{ ...(given.list ? { financeList:given.list } : {}), ...(given.record ? { financeRecord:given.record } : {}), ...(given.new ? { financeNew:given.new } : {}) } });
    await page.waitForTimeout(1700);
    console.log(await shoot(page, ['out', size, ...rest.map((word) => word.replace(/\W+/g, '-'))].join('-')), errors.length ? `\n${errors.join('\n')}` : '');
  });
}
