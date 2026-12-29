import test from 'node:test';
import assert from 'node:assert/strict';
import { called, day, openApp, panel, row, shoot, withBrowser } from './helpers/finance-app.mjs';
import { around, serve } from './helpers/finance-settings.mjs';

// Overview, Needs attention, the cash chart, Jobs and the branch chooser of Financials (libraries/apps/finance:
// overview.js, attention.js, chart.js, jobs.js, app.js).

const route = (page) => page.evaluate(() => Portal.navigation.read());
const waits = (page, id) => page.locator(`[data-item="${id}"]`);
const overview = (browser, options = {}) => openApp(browser, { route:{ financeView:'overview' }, ...options });
/** Stand-in parts: a record's own files belong to other tests. Each action writes what it was asked, and says so to the server. */
const parts = (page) => page.evaluate(() => { const core = window.FirstMateFinance; for (const type of ['invoice', 'scheduled', 'bill', 'receipt', 'dispute']) core.definePart(type, { actions:() => [], run:(id, detail, ctx) => ctx.perform(() => PaymentsAPI.request('/organizations/org/settle', { method:'POST', body:{ act:id, record:detail.record.id } })) }); });
const forms = (page) => page.evaluate(() => { for (const id of ['remind', 'invoice', 'receipt', 'invoice_many']) window.FirstMateFinance.defineForm(id, { icon:'fa-pen', title:() => id, mount:() => ({ submit:() => null }) }); });
const settles = (data) => { data.answers['POST payments:settle'] = ({ body }) => { data.attention = data.attention.filter((item) => item.record_id !== body.record); return { ok:true }; }; };
/** A browser whose pages have more on them before the app starts. */
const withScript = (browser, script, arg) => ({ newContext:async (options) => { const context = await browser.newContext(options); await context.addInitScript(script, arg); return context; } });
const fits = (page) => page.evaluate(() => [...document.querySelectorAll('.fmf-over *, .fmf-jobs-tools *, .fmf-chart *')].filter((node) => { const box = node.getBoundingClientRect(); return box.width && getComputedStyle(node).visibility !== 'hidden' && !node.closest('.fmf-chart-tip,.fmf-find,svg') && (box.right > innerWidth + 1 || box.left < -1); }).map((node) => node.className || node.tagName));

test('the figures open what they count, and a desktop does not scroll', () => withBrowser(async (browser) => {
  const { page, errors, close } = await overview(browser);
  await waits(page, 'overdue:invoice:inv_1042').waitFor();
  await page.locator('[data-point]').first().waitFor();
  assert.ok(await page.evaluate(() => { const at = document.querySelector('.fmf-over'); return at.scrollHeight <= at.clientHeight; }), 'one page');
  assert.equal(await page.locator('[data-finance-act="attention"]').count(), 0, 'the list is on the page: no button for it');
  for (const [id, view, list] of [['owed', 'in', 'open'], ['overdue', 'in', 'overdue'], ['to_pay', 'out', 'to_pay'], ['profit', 'jobs', undefined]]) {
    await page.locator(`[data-figure="${id}"]`).click();
    const now = await route(page);
    assert.deepEqual([now.financeView, now.financeList], [view, list]);
    await page.evaluate(() => Portal.navigation.open({ tab:'financials', financeView:'overview' }));
  }
  await page.locator('[data-figure="cash"]').click();
  await panel(page).getByText('City Landfill').waitFor();
  assert.deepEqual(errors, []);
  await close();
}));

test('needs attention: each line is settled where it stands, a kind at once, and the chart takes the room', () => withBrowser(async (browser) => {
  const { page, errors, data, close } = await overview(browser, { adjust:settles });
  await parts(page); await forms(page);
  const pay = waits(page, 'bill_due:bill:bill_1');
  await pay.locator('[data-do="pay"]').click();
  await called(data, 'POST payments:settle', { act:'pay', record:'bill:bill_1' });
  await page.locator('[data-item="bill_due:bill:bill_1"].leaving').waitFor();
  await pay.waitFor({ state:'detached' });
  assert.equal(await page.locator('[data-kind="bill_due"]').count(), 0, 'an empty kind goes with its last line');

  await waits(page, 'overdue:invoice:inv_1042').locator('[data-open]').click();
  assert.equal((await route(page)).financeRecord, 'invoice:inv_1042');
  await panel(page).locator('[data-sp-close]').click();
  await page.locator('aside[role="dialog"]').waitFor({ state:'detached' });
  await page.locator('[data-kind="overdue"] [data-all]').click();
  assert.equal((await route(page)).financeNew, 'remind');
  await page.evaluate(() => Portal.navigation.open({ tab:'financials', financeView:'overview' }));

  for (let left = await page.locator('[data-do]').count(); left; left = await page.locator('[data-item]:not(.leaving) [data-do]').count()) { const id = await page.locator('[data-item]:not(.leaving)').first().getAttribute('data-item'); await waits(page, id).locator('[data-do]').click(); await waits(page, id).waitFor({ state:'detached' }); }
  await page.getByText('All clear').waitFor();
  await page.locator('.fmf-over-body.clear').waitFor();
  await page.waitForTimeout(400);
  assert.ok(await page.evaluate(() => document.querySelector('[data-right]').clientWidth > innerWidth - 4), 'the chart has the page');
  await shoot(page, 'overview-clear');
  // Something new comes: its place comes back.
  data.attention = [{ id:'overdue:invoice:inv_1048', kind:'overdue', title:'Final payment', count:1, amount_cents:318000, record_id:'invoice:inv_1048', project:null, party:{ name:'Sam Whitfield' }, due_date:day(-1), act:'remind' }];
  await page.evaluate(() => window.dispatchEvent(new Event('fm:payments:updated')));
  await waits(page, 'overdue:invoice:inv_1048').waitFor();
  await page.locator('.fmf-over-body:not(.clear)').waitFor();
  assert.deepEqual(errors, []);
  await close();
}));

test('needs attention: what fails stays and says why; the header button has the same list; many fold; looking only has no buttons', () => withBrowser(async (browser) => {
  const many = (data) => { const one = data.attention.find((item) => item.kind === 'overdue'); data.attention.push(...Array.from({ length:200 }, (_, at) => ({ ...one, id:`overdue:x${at}` }))); };
  const { page, data, close } = await openApp(browser, { route:{ financeView:'in' }, adjust(next){ many(next); next.refuse['POST payments:settle'] = 'The card reader is off.'; } });
  await parts(page);
  await page.locator('[data-finance-act="attention"]').click();
  await panel(page).locator('[data-item]').first().waitFor();
  assert.equal(await panel(page).locator('h2').count(), 0, 'the panel names it');
  const more = panel(page).locator('[data-kind="overdue"] [data-more]');
  assert.match(await more.innerText(), /197 more/);
  await more.click();
  await panel(page).locator('.fms-folded.open').waitFor();
  await more.click();
  await panel(page).locator('.fms-folded:not(.open)').waitFor({ state:'attached' });
  await shoot(page, 'attention-panel');
  await panel(page).locator('[data-item="bill_due:bill:bill_1"] [data-do]').click();
  await page.waitForFunction(() => window.toasts.length);
  assert.match(JSON.stringify(await page.evaluate(() => window.toasts)), /card reader is off/);
  assert.equal(await panel(page).locator('[data-item="bill_due:bill:bill_1"]:not(.leaving)').count(), 1);
  data.attention = data.attention.slice(0, 1);
  await close();
  const viewer = await overview(browser, { who:'viewer' });
  await waits(viewer.page, 'overdue:invoice:inv_1042').waitFor();
  assert.equal(await viewer.page.locator('[data-do],[data-all]').count(), 0);
  await viewer.close();
}));

test('the cash chart: certain and expected, day, week and month, the keyboard, and the records behind a bar', () => withBrowser(async (browser) => {
  const { page, errors, close } = await overview(browser);
  await page.locator('[data-point]').first().waitFor();
  assert.equal(await page.locator('[data-point]').count(), 16);
  assert.equal(await page.locator('.fmf-chart-today').count(), 1);
  const today = page.locator('[data-point="6"]');
  assert.match(await today.getAttribute('aria-label'), /Expected in \$16,220\.00.*Out \u2212\$184\.50.*Expected out \u2212\$4,862\.00.*Balance \$/);
  await today.hover();
  await page.locator('[data-tip].on').waitFor();
  await shoot(page, 'chart-point');
  await today.click();
  await panel(page).getByText('City Landfill').waitFor();
  assert.equal(await panel(page).locator('[data-dg-row]').count(), 5, 'as many as the bar is made of');
  assert.match(await panel(page).innerText(), /Overdue/);
  await shoot(page, 'chart-records');
  // Another bar takes its place; the same one again puts it away.
  await page.locator('[data-point="7"]').click();
  await panel(page).getByText('Work start').waitFor();
  await page.locator('[data-point="7"]').click();
  await page.locator('aside[role="dialog"]').waitFor({ state:'detached' });
  await page.locator('[data-point="6"]').click();
  await row(page, 'invoice:inv_1042:0').click();
  assert.equal((await route(page)).financeRecord, 'invoice:inv_1042');
  await panel(page).locator('[data-sp-close]').click();

  for (const [name, count] of [['Day', 31], ['Month', 12]]) {
    await page.getByRole('radio', { name }).click();
    await page.waitForFunction((wanted) => document.querySelectorAll('[data-point]').length === wanted, count);
    await shoot(page, `chart-${name.toLowerCase()}`);
  }
  await page.getByRole('button', { name:'Later' }).click();
  await page.waitForFunction(() => !document.querySelector('.fmf-chart-body.old') && document.querySelector('.fmf-chart-days b')?.textContent !== 'Jul');
  await page.locator('[data-move="0"]').click();
  await page.waitForFunction(() => document.querySelector('.fmf-chart-today') && !document.querySelector('.fmf-chart-body.old'));
  await page.locator('[data-point][tabindex="0"]').focus();
  await page.keyboard.press('ArrowRight');
  await page.locator('[data-point="6"].on').waitFor();
  assert.deepEqual(errors, []);
  await close();
}));

test('before there is any money: what starts it, and no empty charts', () => withBrowser(async (browser) => {
  const nothing = (data) => { for (const key of Object.keys(data.company)) data.company[key] = null; Object.assign(data.used, { bills:false, receipts:false, payouts:false }); data.attention = []; data.cash = []; data.jobs = []; data.records = []; };
  const { page, errors, data, close } = await overview(browser, { adjust:nothing });
  await forms(page);
  await page.getByRole('button', { name:'Send an invoice' }).waitFor();
  assert.equal(await page.locator('[data-point],[data-figure],.fmf-chart').count(), 0);
  await shoot(page, 'overview-start');
  await page.getByRole('button', { name:'Send an invoice' }).click();
  assert.equal((await route(page)).financeNew, 'invoice');
  Object.assign(data.company, { owed_cents:100000 });
  await page.evaluate(() => window.dispatchEvent(new Event('fm:payments:updated')));
  await page.locator('[data-figure="owed"]').waitFor();
  assert.deepEqual(errors, []);
  await close();
  const viewer = await overview(browser, { who:'viewer', adjust:nothing });
  await viewer.page.getByText('No money yet').waitFor();
  await viewer.close();
}));

test('what cannot be read is said where it is, and read again', () => withBrowser(async (browser) => {
  const { page, data, close } = await overview(browser, { adjust(next){ for (const name of ['summary', 'attention', 'cash-flow', 'jobs']) next.refuse[`GET financials:${name}`] = `No ${name}.`; } });
  for (const name of ['summary', 'attention', 'cash-flow']) await page.getByText(`No ${name}.`).waitFor();
  await shoot(page, 'overview-failed');
  data.refuse = {};
  await page.locator('[data-again]').click();
  await page.locator('[data-left] [data-act="retry"]').click();
  await page.locator('[data-right] [data-act="retry"]').click();
  await waits(page, 'overdue:invoice:inv_1042').waitFor(); await page.locator('[data-point]').first().waitFor(); await page.locator('[data-figure="owed"]').waitFor();
  data.refuse['GET financials:jobs'] = 'No jobs.';
  await page.evaluate(() => Portal.navigation.open({ tab:'financials', financeView:'jobs' }));
  await page.getByText('No jobs.').waitFor();
  data.refuse = {};
  await page.locator('[data-act="retry"]').click();
  await row(page, 'prj_maple').waitFor();
  await close();
}));

test('a balance nobody knows is not drawn, one under zero is marked, and every kind has its words', () => withBrowser(async (browser) => {
  const wait = (kind, act, reason, more = {}) => ({ id:kind, kind, title:'', number:'', reason, count:1, amount_cents:125000, record_id:'payment:pay_1', project:null, party:{ name:'Sam Whitfield' }, due_date:'', act, ...more });
  const unknown = (data) => {
    serve(data); data.cashStart = null; data.company.cash_cents = null; data.company.cash_unknown = 'opening_balance';
    data.attention = [wait('payment_failed', 'view', 'Card declined'), wait('production_hold', 'record_payment', 'Waiting for the deposit'), wait('payment_unmatched', 'apply', '', { party:null }), wait('receipt_no_project', 'move', '', { record_id:'receipt:rct_2', title:'IMG_2041.jpg', party:null }), wait('payments_setup', 'setup', 'started', { record_id:'', party:null, amount_cents:null })];
  };
  const { page, data, errors, close } = await overview(browser, { icons:true, adjust:unknown });
  await page.locator('[data-point]').first().waitFor();
  // Nobody entered what is in the bank: the figure is where to.
  assert.match(await page.locator('[data-figure="cash"]').innerText(), /Set balance/);
  await around(page, data);
  await page.locator('[data-figure="cash"]').click();
  await page.locator('[data-set="cash.opening_balance_cents"]').waitFor();
  await page.waitForFunction(() => document.activeElement?.dataset.set === 'cash.opening_balance_cents');
  assert.ok(await page.evaluate(() => { const box = document.activeElement.getBoundingClientRect(); return box.top > 0 && box.bottom < innerHeight; }), 'the balance is on show');
  await shoot(page, 'overview-set-balance');
  Object.assign(data.company, { cash_cents:2500000, cash_unknown:'' });
  await page.keyboard.type('25000');
  await page.locator('[data-figure="cash"]').getByText('$25,000').waitFor();
  Object.assign(data.company, { cash_cents:null, cash_unknown:'opening_balance' });
  await page.keyboard.press('Escape');
  await page.locator('[data-section="cash"]').waitFor({ state:'detached' });
  assert.equal(await page.locator('.fmf-chart-svg,.fmf-chart-end,.fmf-legend .balance').count(), 0);
  assert.doesNotMatch(await page.locator('[data-point="6"]').getAttribute('aria-label'), /Balance/);
  const said = await page.locator('[data-list]').innerText();
  for (const words of ['Failed payments', 'Card declined', 'Waiting for the deposit', 'Add payment', 'Match', 'Setup not finished', 'Set up', 'Receipt\n']) assert.ok(said.includes(words), words);
  assert.doesNotMatch(said, /IMG_2041/);
  assert.match(await waits(page, 'payment_unmatched').innerText(), /^Payment\n/, 'a line always has a name');
  assert.equal(await waits(page, 'payment_failed').locator('[data-do]').count(), 0, 'only to look at');
  await shoot(page, 'overview-unknown');
  assert.deepEqual(errors, []);
  await close();
  // With one branch chosen there is no bank balance of its own.
  const part = await overview(browser, { adjust(data){ data.cashStart = null; data.company.cash_cents = null; data.company.cash_unknown = 'part'; } });
  await part.page.locator('[data-figure="owed"]').waitFor();
  await part.page.locator('[data-point]').first().waitFor();
  assert.equal(await part.page.locator('[data-figure="cash"]').count(), 0);
  await part.close();
  // Under zero for weeks and up again today: nothing is to be done about that. A low still to come is marked.
  const past = await overview(browser, { adjust(data){ data.cashStart -= 3000000; data.company.cash_cents -= 3000000; } });
  await past.page.locator('.fmf-chart-end').first().waitFor();
  assert.equal(await past.page.locator('.fmf-chart-low').count(), 0);
  await past.close();
  const under = await overview(browser, { icons:true, adjust(data){ data.cash.push({ ...data.cash.at(-1), id:'supplies', record_id:'', title:'Supplies', project:null, party:null, direction:'out', amount_cents:9000000, date:day(10), expected:true }, { ...data.cash.at(-1), id:'draw', record_id:'', title:'Draw', project:null, party:null, direction:'in', amount_cents:9000000, date:day(24), expected:true }); } });
  await under.page.locator('.fmf-chart-low').first().waitFor();
  await shoot(under.page, 'overview-under-zero');
  await under.close();
}));

test('the balance starts on the day it was given; pay opens Payroll, for who has it', () => withBrowser(async (browser) => {
  const given = (data) => {
    data.cashOn = day(-14); data.cashStart = 2000000;
    data.cash.push({ ...data.cash.find((one) => one.title === 'Payroll'), id:'pay:run_7', record_id:'', kind:'payroll', amount_cents:100000, date:day(0) });
  };
  const { page, errors, close } = await overview(browser, { adjust:given });
  await page.locator('[data-point]').first().waitFor();
  assert.doesNotMatch(await page.locator('[data-point="1"]').getAttribute('aria-label'), /Balance/, 'nobody said what was in the bank then');
  assert.match(await page.locator('[data-point="7"]').getAttribute('aria-label'), /Balance \$/);
  const starts = await page.locator('.fmf-chart-svg path').evaluateAll((all) => all.map((one) => Number(/^M([\d.]+) /.exec(one.getAttribute('d'))?.[1])).filter((x) => x >= 0));
  assert.ok(starts.length && starts.every((x) => x > 20), `the line starts part of the way: ${starts}`);
  await shoot(page, 'chart-given');
  await page.locator('[data-point="6"]').click();
  await row(page, 'pay:run_7').click();
  assert.equal((await route(page)).payrollRun, undefined, 'no Payroll here');
  await page.evaluate(() => { Portal.tabs = { list:() => [{ id:'payroll' }] }; });
  await row(page, 'pay:run_7').click();
  const now = await route(page);
  assert.deepEqual([now.tab, now.payrollRun], ['payroll', 'run_7']);
  assert.deepEqual(errors, []);
  await close();
}));

test('on a phone: a tap on a bar opens its records, a tap settles, a list still loading has its shape', () => withBrowser(async (browser) => {
  const structure = { multiple:true, branches:[{ id:'default', name:'Austin' }, { id:'dallas', name:'Dallas' }], access:{ restricted:false, see:'all', visible_branch_ids:['default', 'dallas'] } };
  const { page, errors, data, close } = await overview(withScript(browser, (value) => { window.PlatformAPI = { publication:{ read:async () => ({ status:'ready', value }) } }; }, structure), { size:'phone', icons:true, adjust(next){ settles(next); next.slow = 1500; } });
  await page.locator('.fmf-chart-wait').waitFor();
  await shoot(page, 'phone-loading');
  data.slow = 0;
  await page.locator('[data-point]').first().waitFor();
  await parts(page);
  await page.locator('[data-branch-menu]').waitFor();
  await waits(page, 'bill_due:bill:bill_1').locator('[data-do]').tap();
  await waits(page, 'bill_due:bill:bill_1').waitFor({ state:'detached' });
  await shoot(page, 'phone-branches');
  await page.locator('[data-point="6"]').tap();
  await panel(page).getByText('City Landfill').waitFor();
  await page.waitForTimeout(350);
  await shoot(page, 'phone-records');
  assert.deepEqual(errors, []);
  await close();
}));

test('jobs: sorted, searched and added up by the server; an unknown cost is said; a row opens the project', () => withBrowser(async (browser) => {
  const ids = (page) => page.locator('[data-dg-row]').evaluateAll((rows) => rows.map((one) => one.dataset.dgRow));
  const more = (data) => { for (let at = 0; at < 200; at += 1) data.jobs.push({ ...data.jobs[0], project:{ id:`prj_${at}`, title:`${at} Pine St`, address:'' }, profit_cents:-100 * at, state:at < 170 ? 'open' : 'closed' }); };
  const { page, errors, close } = await openApp(browser, { route:{ financeView:'jobs' }, adjust:more });
  await row(page, 'prj_maple').waitFor();
  assert.deepEqual((await ids(page)).slice(0, 2), ['prj_maple', 'prj_oak'], 'the most profit first');
  assert.equal((await ids(page)).length, 100);
  await page.locator('[data-rows]').evaluate((node) => { node.scrollTop = node.scrollHeight; });
  await page.waitForFunction(() => document.querySelectorAll('[data-dg-row]').length === 173);
  assert.match(await row(page, 'prj_elm').innerText(), /Not known/);
  assert.equal((await ids(page)).at(-1), 'prj_elm', 'what is not known is last');
  await page.locator('[data-dg-sort="profit"]').click();
  await page.waitForFunction(() => document.querySelector('[data-dg-row]')?.dataset.dgRow === 'prj_169');
  await page.locator('[data-find]').click(); await page.locator('[data-search]').fill('oak');
  await page.waitForFunction(() => document.querySelectorAll('[data-dg-row]').length === 1);
  await page.locator('[data-search]').press('Escape');
  await page.getByRole('radio', { name:'Finished' }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-dg-row]').length === 30);
  assert.equal((await route(page)).financeList, 'closed');
  await page.getByRole('radio', { name:'Losing money' }).click();
  await page.waitForFunction(() => document.querySelector('[data-dg-row]')?.dataset.dgRow === 'prj_199');
  await page.getByRole('radio', { name:'All' }).click();
  await page.locator('[data-period]').click(); await page.getByRole('menuitemradio', { name:'Last year' }).click();
  await page.getByText('Nothing found').waitFor();
  await page.locator('[data-period]').click(); await page.getByRole('menuitemradio', { name:'Any time' }).click();
  await row(page, 'prj_20').focus(); await page.keyboard.press('Enter');
  await page.waitForFunction(() => Portal.navigation.read().project === 'prj_20' && Portal.navigation.read().projectTab === 'money');
  assert.deepEqual(errors, []);
  await close();
}));

test('jobs: a cost with no price yet is said beside the profit, the total has its name, and an empty list says of what', () => withBrowser(async (browser) => {
  for (const size of ['desktop', 'phone']) {
    const { page, errors, close } = await openApp(browser, { size, icons:true, route:{ financeView:'jobs' }, adjust(data){ Object.assign(data.jobs[1], { unpriced:['Materials'], margin:null }); } });
    const oak = row(page, 'prj_oak');
    await oak.waitFor();
    assert.match(await oak.evaluate((node) => `${node.innerText} ${[...node.querySelectorAll('[aria-label]')].map((one) => one.getAttribute('aria-label')).join(' ')}`), /Materials not priced/);
    assert.doesNotMatch(await oak.innerText(), /\d%/, 'no margin that is only a guess');
    assert.match(await page.locator('.fmdg-total').innerText(), /^Total/);
    // No figure is cut off.
    assert.deepEqual(await page.locator('.fmdg-total *, .fmdg-row [data-col="contract"], .fmdg-row [data-col="profit"]').evaluateAll((all) => all.filter((one) => one.clientWidth && one.scrollWidth > one.clientWidth + 1).map((one) => one.innerText)), []);
    await shoot(page, `jobs-unpriced-${size}`);
    if (size === 'desktop') {
      await page.getByRole('radio', { name:'Losing money' }).click();
      await page.getByText('No jobs are losing money').waitFor();
      await page.getByRole('radio', { name:'Finished' }).click();
      await page.getByText('No finished', { exact:false }).waitFor();
    }
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('one place chooses the branch for every screen; a company with one branch has none', () => withBrowser(async (browser) => {
  const structure = (multiple) => ({ multiple, branches:[{ id:'default', name:'Austin' }, { id:'dallas', name:'Dallas' }], access:{ restricted:false, see:'all', visible_branch_ids:['default', 'dallas'] } });
  const script = (value) => { window.PlatformAPI = { publication:{ read:async () => ({ status:'ready', value }) } }; };
  const asked = [], watchAsks = (data) => { data.attention.forEach((item) => { item.branch = 'default'; }); data.answers['GET financials:attention'] = ({ query }) => { asked.push(query.branch_id || ''); const items = query.branch_id === 'dallas' ? data.attention.slice(0, 2) : data.attention; return { ok:true, total:items.length, counts:{}, items, unavailable:[] }; }; };
  const { page, errors, close } = await overview(withScript(browser, script, structure(true)), { adjust:watchAsks });
  const button = page.locator('[data-branch-menu]');
  await button.waitFor();
  assert.match(await button.innerText(), /All branches/);
  await button.click(); await page.getByRole('menuitemradio', { name:'Dallas' }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-item]').length === 2);
  assert.equal(asked.at(-1), 'dallas');
  await shoot(page, 'branch-chosen');
  await page.evaluate(() => Portal.navigation.open({ tab:'financials', financeView:'in' }));
  await page.locator('[data-finance-act="attention"] .fms-count').getByText('2').waitFor();
  assert.match(await button.innerText(), /Dallas/);
  assert.equal(await page.locator('[data-dg-row]').count(), 0, 'its lists are the branch\u2019s too');
  assert.deepEqual(errors, []);
  await close();
  const one = await overview(withScript(browser, script, structure(false)));
  await one.page.locator('[data-point]').first().waitFor();
  assert.equal(await one.page.locator('[data-branch-menu]').count(), 0);
  await one.close();
}));

for (const [name, dark] of [['light', false], ['dark', true]]) test(`it fits from 300 to 2000 px, ${name}`, () => withBrowser(async (browser) => {
  for (const width of [300, 390, 760, 1180, 1440, 2000]) {
    const { page, errors, close } = await overview(browser, { dark, icons:true, size:{ width, height:width < 500 ? 844 : 860 } });
    await page.locator('[data-point]').first().waitFor(); await waits(page, 'overdue:invoice:inv_1042').waitFor();
    assert.deepEqual(await fits(page), [], `overview ${width}`);
    await shoot(page, `overview-${width}${dark ? '-dark' : ''}`);
    if (width < 860) { await page.locator('.fmf-over').evaluate((node) => { node.scrollTop = node.scrollHeight; }); await shoot(page, `overview-${width}-end${dark ? '-dark' : ''}`); }
    await page.evaluate(() => Portal.navigation.open({ tab:'financials', financeView:'jobs' }));
    await row(page, 'prj_maple').waitFor();
    assert.deepEqual(await fits(page), [], `jobs ${width}`);
    await shoot(page, `jobs-${width}${dark ? '-dark' : ''}`);
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('as widgets: overview, needs attention, the chart and jobs each stand alone', () => withBrowser(async (browser) => {
  for (const [view, ready] of [['overview', '[data-point]'], ['attention', '[data-item]'], ['cash', '[data-point]'], ['jobs', '[data-dg-row]']]) {
    const { page, errors, close } = await openApp(browser, { app:{ view }, size:{ width:520, height:420 } });
    await page.locator(ready).first().waitFor();
    await shoot(page, `widget-${view}`);
    if (view === 'jobs') { await row(page, 'prj_oak').click(); await page.waitForFunction(() => Portal.navigation.read().project === 'prj_oak'); }
    if (view === 'overview') { await page.locator('[data-figure="overdue"]').click(); assert.equal((await route(page)).financeList, 'overdue'); }
    assert.deepEqual(errors, []);
    await close();
  }
}));
