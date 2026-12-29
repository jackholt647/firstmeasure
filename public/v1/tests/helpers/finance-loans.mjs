// Customers' loans on the Financials stand-in (docs/architecture/financing.md, "Funding"): the records, what waits, and
// the published actions the screens call, answered like the server. For the browser tests, and for looking at a screen:
//   node public/v1/tests/helpers/finance-loans.mjs <list|record|check|attention|project|settings|tile> <desktop|beside|tablet|phone> [dark]
import { pathToFileURL } from 'node:url';
import { day, openApp, shoot, withBrowser } from './finance-app.mjs';
import { moneyIn, openMoneyIn } from './finance-in.mjs';
import { around, serve } from './finance-settings.mjs';

export const LOAN = 'financing:financing_maple', OAK = 'financing:financing_oak', ELM = 'financing:financing_elm';
export const ON = { 'financing.offers':true, 'financing.portal':true, 'financing.documents':true, 'financing.email':false, 'platform.documents':true, 'platform.customer_portal':true };
const CAN = { opened:['funded', 'close'], submitted:['funded', 'close'], check:['funded', 'close'], void:['reopen'], paid:[] };
const NEXT = { [LOAN]:'invoice:inv_1042', [OAK]:'invoice:inv_1050' }, OWED = { [LOAN]:2434000, [OAK]:1140000, [ELM]:636000 };
/** What a loan is in each state, as financials/financing.ts and detail.ts say it. */
function stand(data, id, state, by = 'lender'){
  const record = data.records.find((one) => one.id === id), next = NEXT[id] || '', at = { opened:day(-9), submitted:day(-8), funded:day(-1), paid:day(0) }, order = ['opened', 'submitted', 'funded', 'paid'];
  const reached = state === 'check' ? 2 : state === 'void' ? 1 : order.indexOf(state);
  Object.assign(record, { state, date:at[order[Math.min(reached, 2)]], can:state === 'funded' ? [next.startsWith('invoice') ? 'send' : 'invoice', 'close'] : CAN[state] });
  record.next = record.can.find((one) => ['send', 'invoice', 'funded'].includes(one)) || '';
  delete record.next_id;
  if (state === 'funded' && next) record.next_id = next;
  const said = { lender:'Upstart', homeowner:record.party.name, company:'Ana Lopez' }[by];
  data.details[id] = {
    record, lines:[], allocations:state === 'paid' ? [{ record_id:'payment:pay_1', title:'', number:'', date:day(0), amount_cents:600000, state:'cleared', method:'card' }] : [], links:state === 'funded' && next ? [data.records.find((one) => one.id === next)] : [], files:[],
    financing:{ offer_id:'upstart_personal_loan', product:'Personal loan', provider:'Upstart', at:Object.fromEntries(order.map((step, index) => [step, index <= reached ? at[step] : ''])), funded_by:reached >= 2 ? by : '', name:reached >= 2 ? said : '', owed_cents:state === 'paid' ? 0 : OWED[id], agreed_on:day(-9) },
    history:[['loan_opened', -9, record.party.name], ['loan_applied', -8, 'Upstart'], ['loan_funded', -1, said]].slice(0, reached + 1).concat(state === 'check' ? [['loan_reversed', 0, 'Upstart']] : state === 'void' ? [['loan_closed', 0, 'Ana Lopez']] : []).map(([kind, offset, who]) => ({ at:`${day(offset)}T16:20:00Z`, kind, by:who, note:'', amount_cents:null }))
  };
  const kind = { funded:'financing_funded', check:'financing_check' }[state], asked = data.records.find((one) => one.id === next);
  data.attention = data.attention.filter((item) => !(item.record_id === id && item.kind.startsWith('financing')));
  if (kind) data.attention.push({ id:`${kind}:${id}`, kind, title:'Personal loan', number:state === 'funded' && asked ? asked.number : '', reason:'', count:1, amount_cents:state === 'funded' && asked ? asked.open_cents || asked.amount_cents : null, record_id:id, project:record.project, party:record.party, due_date:state === 'funded' && asked ? asked.due_date : '', act:state === 'funded' ? record.can[0] : 'funded' });
  // The invoice a loan is to pay is asked for under the loan, once.
  if (state === 'funded') data.attention = data.attention.filter((item) => item.record_id !== next);
  if (id === LOAN) data.loan = state === 'void' ? null : { id, title:'Personal loan', state, date:record.date };
}
export function withLoans(data, state = 'funded'){
  const make = (id, project) => ({ ...structuredClone(data.records.find((one) => one.project?.id === project && one.type === 'invoice')), id, type:'financing', title:'Personal loan', number:'', due_date:'', days_late:0, amount_cents:null, open_cents:0, kind:'personal_loan', files:0, quickbooks:null, method:'' });
  data.records.push(make(LOAN, 'prj_maple'), make(OAK, 'prj_oak'), make(ELM, 'prj_elm'));
  data.used.financing = true;
  data.views.push({ id:'finance.in.financing', data:{ title:'Financing', collection:'finance.in', filters:{ direction:'in', types:'financing' }, columns:[{ id:'name', priority:0 }, { id:'project', priority:1 }, { id:'date', priority:2 }, { id:'state', priority:0 }], sort:{ id:'date', dir:'desc' }, order:45, used:'financing', group:'', action:'' } });
  stand(data, LOAN, state); stand(data, OAK, state === 'funded' ? 'check' : 'funded'); stand(data, ELM, 'submitted');
  data.answers['GET financials:summary'] = ({ query }) => ({ ok:true, figures:query.project_id ? data.projectFigures : data.company, used:data.used, currency:data.currency, settings:data.settings, ...(query.project_id && data.loan ? { financing:[data.loan] } : {}) });
}
/** The published actions, and the flags the settings read. Every call is in `data.calls` under 'ACTION <id>'. */
export async function operations(page, data, flags){
  await page.exposeFunction('runAction', (action, input) => {
    data.calls.push({ key:`ACTION ${action}`, query:{}, body:input });
    if (data.refuse[`ACTION ${action}`]) return { error:data.refuse[`ACTION ${action}`] };
    if (action === 'financing.settings.save') { for (const [key, on] of Object.entries(input)) flags[`financing.${key}`] = on; return { value:{ settings:Object.fromEntries(['portal', 'documents', 'email'].map((key) => [key, flags[`financing.${key}`]])) } }; }
    stand(data, `financing:${input.financing_id}`, { 'financing.record.funded':'funded', 'financing.record.close':'void', 'financing.record.reopen':'submitted' }[action], 'company');
    return { value:{ financing:{ id:input.financing_id } } };
  });
  await page.evaluate((flags_) => {
    window.PlatformAPI = { ...window.PlatformAPI, publication:{ ...window.PlatformAPI?.publication, invoke:async (_org, action, _target, input) => { const answer = await window.runAction(action, input); if (answer.error) throw new Error(answer.error); return answer; } }, capabilities:{ load:async () => ({ effective_by_key:flags_ }) } };
    window.Portal.capabilities.load = async () => ({ effective_by_key:flags_ });
  }, flags);
}
export async function openLoans(browser, { state = 'funded', used = true, flags = {}, settings = false, ...options } = {}){
  const on = { ...ON, ...flags }, adjust = (data) => { if (used) withLoans(data, state); if (settings) serve(data); options.adjust?.(data); };
  const app = settings ? await openApp(browser, { ...options, flags:on, adjust:(data) => { moneyIn(data); adjust(data); } }) : await openMoneyIn(browser, { ...options, flags:on, adjust });
  if (settings) await around(app.page, app.data);
  await operations(app.page, app.data, on);
  return app;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [place = 'list', size = 'desktop', ...rest] = process.argv.slice(2), tablet = { width:834, height:1112 }, dark = rest.includes('dark');
  await withBrowser(async (browser) => {
    const route = { list:{ financeView:'in', financeList:'financing' }, record:{ financeView:'in', financeList:'financing', financeRecord:LOAN }, check:{ financeView:'in', financeList:'financing', financeRecord:LOAN }, attention:{}, project:{}, projectrecord:{ financeRecord:LOAN }, settings:{} }[place];
    const { page, errors } = await openLoans(browser, { size:size === 'tablet' ? tablet : size, route, dark, icons:true, state:place === 'check' ? 'check' : 'funded', settings:place === 'settings', ...(place.startsWith('project') || place === 'settings' ? { app:'project' } : {}) });
    await page.waitForTimeout(1500);
    if (place === 'settings') { await page.evaluate(() => handle.openSettings()); await page.waitForTimeout(900); await page.locator('[data-section="financing"]').scrollIntoViewIfNeeded(); }
    if (place === 'project' && size !== 'desktop') { const bar = page.locator('.fmf-profit-bar'); if (await bar.isVisible()) await bar.click(); }
    console.log(await shoot(page, ['loan', place, size, ...rest].join('-')), errors.length ? `\n${errors.join('\n')}` : '');
  });
}
