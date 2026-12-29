import test from 'node:test';
import assert from 'node:assert/strict';
import { openApp, panel, row, shoot, withBrowser } from './helpers/finance-app.mjs';

// Export (libraries/apps/finance/export.js): the list on screen as a file, and the reports.

const columns = (...list) => list.map(([id, label, type]) => ({ id, label, type }));
const REPORTS = {
  profit:{ figures:[{ id:'c', label:'Contracts', type:'money', value:6800000 }, { id:'p', label:'Profit', type:'money', value:1945000 }, { id:'m', label:'Margin', type:'percent', value:.29 }], bars:[],
    columns:columns(['project', 'Project', 'text'], ['cost', 'Costs', 'money'], ['margin', 'Margin', 'percent'], ['profit', 'Profit', 'money']),
    rows:[{ id:'a', project_id:'prj_maple', project:'14 Maple St', cost:1648000, profit:1036000, margin:.386 }, { id:'c', project_id:'prj_elm', project:'9 Elm Ave', cost:null, profit:null, margin:null }], total:{ cost:4219000, profit:1945000 } },
  invoices:{ figures:[{ id:'o', label:'Open', type:'money', value:1820000 }], bars:[{ id:'0', label:'Not due', amount_cents:318000 }, { id:'1', label:'1 to 30 days', amount_cents:842000, tone:'warn' }, { id:'4', label:'Over 90 days', amount_cents:0 }],
    columns:columns(['customer', 'Customer', 'text'], ['number', 'Invoice', 'text'], ['state', 'Status', 'state'], ['open', 'Open', 'money']), rows:[{ id:'a', record_id:'invoice:inv_1042', customer:'Teresa Nguyen', number:'1042', state:'overdue', open:842000 }], total:{ open:1820000 } },
  statement:{ figures:[{ id:'c', label:'Closing balance', type:'money', value:842000 }], bars:[], columns:columns(['date', 'Date', 'date'], ['what', 'What', 'text'], ['balance', 'Balance', 'money']), rows:[{ id:'a', date:'2026-11-05', what:'Invoice 1042', balance:842000 }], total:null }
};
/** Every report asked for, with its question. */
const asked = [];
const reports = (data) => { asked.length = 0; for (const kind of ['profit', 'invoices', 'payments', 'costs', 'tax', 'statement']) data.answers[`GET financials:reports/${kind}`] = ({ query }) => { asked.push({ kind, ...query }); return { ok:true, report:{ kind, currency:'USD', count:1, ...(REPORTS[kind] || { figures:[], bars:[], columns:columns(['name', 'Name', 'text'], ['amount', 'Amount', 'money']), rows:[], total:null }) } }; }; };
// On a phone the header keeps it in its menu of what else there is, which the portal draws.
const open = async (page) => { await page.locator('[data-finance-act="export"]').dispatchEvent('click'); await panel(page).locator('[data-report]').first().waitFor(); await page.waitForTimeout(320); };
const choose = async (page, kind) => { await panel(page).locator(`[data-report="${kind}"]`).click(); await panel(page).locator('.fmf-report').waitFor(); };
const link = async (page, name) => { const url = new URL(await panel(page).locator(`[data-file="${name}"]`).getAttribute('href'), 'https://finance.test'); return { path:url.pathname, ...Object.fromEntries(url.searchParams) }; };

test('the list on screen, as it is asked for', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, { route:{ financeView:'in', financeList:'overdue' }, adjust:reports });
  await row(page, 'invoice:inv_1042').waitFor();
  await page.locator('[data-find]').click();
  await page.locator('[data-search]').fill('oak');
  await row(page, 'invoice:inv_1042').waitFor({ state:'detached' });
  await open(page);
  const file = await link(page, 'list');
  assert.match(file.path, /\/records$/);
  assert.deepEqual([file.format, file.states, file.types, file.direction, file.q, file.sort, file.dir], ['csv', 'overdue', 'invoice', 'in', 'oak', 'due', 'asc']);
  assert.equal('limit' in file, false, 'all of it, not a page');
  assert.match(await panel(page).locator('[data-file="list"]').innerText(), /Overdue\s*Rows: 1/);
  assert.equal(await panel(page).locator('[data-report="tax"]').count(), 0, 'no sales tax: no report of it');
  await shoot(page, 'export-first');
  assert.deepEqual(errors, []);
  await close();
}));

test('a report: its period, its figures, its files, a row, and back', () => withBrowser(async (browser) => {
  for (const size of ['desktop', 'phone']) {
    const { page, errors, close } = await openApp(browser, { size, route:{ financeView:'in' }, adjust:reports });
    await open(page);
    await choose(page, 'profit');
    await panel(page).getByText('14 Maple St').waitFor();
    assert.deepEqual([asked.at(-1).kind, asked.at(-1).from], ['profit', '2026-01-01']);
    assert.match(await panel(page).locator('[data-dg-row="c"]').innerText(), /9 Elm Ave[\s\S]*Not known/);
    assert.doesNotMatch(await panel(page).locator('[data-dg-row="c"]').innerText(), /\$0/);

    await panel(page).locator('[data-period]').click();
    await page.getByRole('menuitemradio', { name:'Last month' }).click();
    await page.waitForFunction(() => /2026-11-01/.test(document.querySelector('[data-file="pdf"]').href));
    const pdf = await link(page, 'pdf'), csv = await link(page, 'csv');
    assert.match(pdf.path, /\/reports\/profit$/);
    assert.deepEqual([pdf.format, pdf.from, pdf.through], ['pdf', '2026-11-01', '2026-11-30']);
    assert.deepEqual({ ...pdf, format:'csv' }, csv, 'both files answer the question on the page');
    assert.equal(asked.at(-1).through, '2026-11-30');
    await shoot(page, `export-report-${size}`);

    // Escape goes back a page, then closes.
    await panel(page).locator('[data-period]').focus();
    await page.keyboard.press('Escape');
    await panel(page).locator('.fmf-report').waitFor({ state:'detached' });
    await choose(page, 'invoices');
    const over90 = panel(page).locator('.fmf-bars li').last();
    assert.equal(await over90.locator('i>i').evaluate((bar) => bar.getBoundingClientRect().width), 0);
    await panel(page).locator('[data-dg-row="a"]').click();
    await panel(page).getByText('Teresa Nguyen').first().waitFor();
    assert.equal(await page.evaluate(() => routes.at(-1).financeRecord), 'invoice:inv_1042');
    // A report is a place: Back from the record is the report again, and Back from that the list of reports.
    const at = (record) => page.evaluate((financeRecord) => Portal.navigation.open({ ...routes.at(-1), financeRecord }), record);
    await at('export:invoices');
    await panel(page).locator('.fmf-report').waitFor();
    await at('export');
    await panel(page).locator('.fmf-report').waitFor({ state:'detached' });
    await panel(page).getByText('Invoices and aging').waitFor();
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('one project\'s profit is of all of it: no period to choose', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, { app:'project', adjust:reports });
  await open(page);
  await choose(page, 'profit');
  await panel(page).getByText('9 Elm Ave').waitFor();
  assert.equal(await panel(page).locator('[data-period]').count(), 0);
  assert.deepEqual(await link(page, 'pdf'), { path:'/v1/financials/organizations/org/reports/profit', project_id:'prj_maple', format:'pdf' });
  assert.equal('from' in asked.at(-1), false);
  assert.deepEqual(errors, []);
  await close();
}));

test('a report is of the branch that is chosen', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, { app:{ view:'export', scope:'' }, adjust:reports });
  await page.evaluate(() => { handle.destroy(); const core = FirstMateFinance; window.handle = core.mountView('export', document.querySelector('main'), { orgId:'org', permissions:Portal.currentUser.permissions }, { scope:{ branch_id:'north' }, params:{} }); });
  await page.locator('[data-report="costs"]').click();
  await page.waitForFunction(() => /branch_id=north/.test(document.querySelector('[data-file="csv"]')?.href));
  assert.equal(asked.at(-1).branch_id, 'north');
  assert.deepEqual(errors, []);
  await close();
}));

test('dates of one\'s own, and what was chosen is still chosen', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, { app:'project', adjust:reports });
  await open(page);
  await choose(page, 'costs');
  await panel(page).getByText('Nothing in this period').waitFor();
  assert.equal(asked.at(-1).project_id, 'prj_maple');
  await panel(page).locator('[data-period]').click();
  await page.getByRole('menuitemradio', { name:'Dates' }).click();
  const from = panel(page).locator('[data-from]'), through = panel(page).locator('[data-through]');
  assert.deepEqual([await from.inputValue(), await through.inputValue()], ['2026-12-01', '2026-12-31'], 'from the period it was');
  await from.fill('2026-10-05');
  await page.waitForFunction(() => /from=2026-10-05/.test(document.querySelector('[data-file="csv"]').href));
  const count = asked.length;
  await through.fill('2026-09-01');
  await panel(page).locator('.fms-field.bad').waitFor();
  assert.equal(asked.length, count, 'an end before the start is not asked');
  assert.equal(await panel(page).locator('[data-foot]').isVisible(), false);
  await through.fill('2026-10-31');
  await page.waitForFunction(() => /through=2026-10-31/.test(document.querySelector('[data-file="csv"]').href));
  await panel(page).locator('[data-back]').click();
  await panel(page).locator('.fmf-report').waitFor({ state:'detached' });
  await choose(page, 'costs');
  assert.equal(await panel(page).locator('[data-from]').inputValue(), '2026-10-05');
  assert.deepEqual(errors, []);
  await close();
}));

test('a statement is about one customer, and can be sent', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, { route:{ financeView:'in' }, adjust:reports });
  await open(page);
  await choose(page, 'statement');
  await panel(page).locator('[data-contact]').first().waitFor();
  assert.equal(await panel(page).locator('[data-foot]').isVisible(), false);
  assert.equal(asked.length, 0);
  await panel(page).locator('[data-search]').fill('teresa');
  await page.waitForFunction(() => document.querySelectorAll('[data-contact]').length === 1);
  await panel(page).locator('[data-contact]').click();
  await panel(page).getByText('$8,420.00').filter({ visible:true }).first().waitFor();
  assert.equal(asked.at(-1).contact_id, 'ct_prj_maple');
  assert.equal((await link(page, 'pdf')).contact_id, 'ct_prj_maple');
  await shoot(page, 'export-statement');
  assert.deepEqual(errors, []);
  // The form it opens has its own test.
  await panel(page).locator('[data-send]').click();
  await page.waitForFunction(() => routes.at(-1)?.financeNew === 'statement');
  await close();
}));

test('a report that could not be made says so and is tried again', () => withBrowser(async (browser) => {
  const { page, data, close } = await openApp(browser, { app:'project', adjust(d){ reports(d); d.refuse['GET financials:reports'] = 'That report could not be made.'; } });
  await open(page);
  await choose(page, 'profit');
  await panel(page).getByText('That report could not be made.').waitFor();
  assert.equal(await panel(page).locator('[data-foot]').isVisible(), false);
  data.refuse = {};
  await panel(page).locator('[data-act="retry"]').click();
  await panel(page).getByText('9 Elm Ave').waitFor();
  assert.equal(await panel(page).locator('[data-foot]').isVisible(), true);
  await close();
}));
