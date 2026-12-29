// Financials outside its tab: what the assistant shows in a conversation and what a dashboard keeps
// (platform-widgets/finance-widgets.js, apps/finance/one.js, apps/finance/dashboard.js). Each is a screen of the app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { called, row, shoot, withBrowser } from './helpers/finance-app.mjs';
import { openMoneyIn } from './helpers/finance-in.mjs';
import { moneyOut } from './helpers/finance-money-out.mjs';

async function open(browser, scripts, options = {}){
  const app = await openMoneyIn(browser, { size:{ width:560, height:640 }, icons:true, ...options });
  await app.page.evaluate(() => { window.handle.destroy(); document.querySelector('main').innerHTML = '<div id="place" style="height:100%;display:flex;flex-direction:column;min-height:0"></div>'; });
  for (const script of scripts) await app.page.addScriptTag({ url:`https://finance.test/libraries/${script}` });
  return app;
}
const widget = (page, id, config = {}, target = {}) => page.evaluate(async ({ id, config, target }) => {
  await window.FirstMateWidgets.ready;
  window.shown?.destroy();
  window.shown = window.FirstMateWidgets.mount(document.querySelector('#place'), { id, version:'1', target:{ scope:'organization', organizationId:'org', ...target }, config }, { surface:'assistant' });
  await window.shown.ready;
}, { id, config, target });
const WIDGETS = ['platform-widgets/runtime.js', 'platform-widgets/finance-widgets.js'];

test('the assistant shows a list, the jobs, a project, what waits, and nothing twice', () => withBrowser(async (browser) => {
  const { page, errors, close } = await open(browser, WIDGETS);
  for (const [id, config, ready, target] of [
    ['financials.overview', {}, '[data-figure="owed"]'], ['financials.list', { direction:'in', list:'overdue' }, '[data-dg-row="invoice:inv_1042"]'],
    ['financials.list', { direction:'out', list:'to_pay' }, '[data-dg-row="bill:bill_1"]'], ['financials.jobs', {}, '[data-dg-row="prj_oak"]'], ['financials.attention', {}, '[data-item]']
  ]) {
    await widget(page, id, config, target);
    await page.locator(ready).first().waitFor();
    assert.equal(await page.locator('#place .fmf-app header h1, #place [data-app-header]').count(), 0, `${id} has no second header`);
    await shoot(page, `assistant-${id.split('.')[1]}-${config.list || 'all'}`);
  }
  assert.deepEqual(errors, []);
  await close();
}));

test('one record fills its place, does what the tab does, and stays when it is put away', () => withBrowser(async (browser) => {
  const { page, errors, data, close } = await open(browser, WIDGETS);
  await widget(page, 'financials.record', { record_id:'invoice:inv_1042' });
  await page.getByText('$8,420.00').first().waitFor();
  const [place, shown] = await page.evaluate(() => [document.querySelector('#place'), document.querySelector('#place .fmsp')].map((node) => Math.round(node.getBoundingClientRect().width)));
  assert.equal(shown, place, 'the panel is the whole place');
  await shoot(page, 'assistant-record');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.getByText('$8,420.00').first().waitFor();
  assert.equal(data.calls.length, 0, 'looking writes nothing');
  assert.deepEqual(errors, []);
  await close();
}));

test('a form the assistant filled in is checked and sent by the person', () => withBrowser(async (browser) => {
  const { page, errors, data, close } = await open(browser, WIDGETS);
  await widget(page, 'financials.form', { form:'payment', values:{ project_id:'prj_maple', method:'check', number:'2207', amount_cents:500000, note:'Paid at the house' } });
  await page.locator('#place [role="form"]').waitFor();
  await shoot(page, 'assistant-form');
  assert.match(await page.locator('#place [role="form"]').evaluate((form) => [...form.querySelectorAll('input')].map((input) => input.value).join(' ')), /5,?000/);
  assert.equal(data.calls.length, 0, 'nothing is sent before the person sends it');
  await page.locator('#place').getByRole('button', { name:/Record|Save|Receive/ }).last().click();
  const { body } = await called(data, 'POST payments:payments');
  assert.equal(body.amount_cents, 500000);
  assert.deepEqual([body.method.type, body.method.check_number], ['check', '2207']);
  assert.deepEqual(errors, []);
  await close();
}));

test('an expense and a bill payment arrive filled in as well', () => withBrowser(async (browser) => {
  const { page, errors, data, close } = await open(browser, WIDGETS, { adjust:moneyOut });
  const said = () => page.locator('#place [role="form"]').evaluate((form) => Object.fromEntries([...form.querySelectorAll('[data-f]')].map((slot) => [slot.dataset.f, slot.querySelector('input,textarea,select')?.value || ''])));
  await widget(page, 'financials.form', { form:'expense', values:{ project_id:'prj_maple', amount_cents:6420, vendor:'City Landfill', date:'2026-12-02', category:'disposal', memo:'Two loads' } });
  await page.locator('#place [data-f="vendor"] input').waitFor();
  const expense = await said();
  assert.deepEqual([expense.vendor, expense.date, expense.memo], ['City Landfill', '2026-12-02', 'Two loads']);
  assert.match(expense.amount, /64\.20/);
  await page.locator('#place [data-f="costs"] [aria-pressed="true"]', { hasText:'Disposal' }).waitFor();
  await shoot(page, 'assistant-expense');
  assert.equal(data.calls.length, 0);
  await close();
  const bill = await open(browser, WIDGETS);
  await widget(bill.page, 'financials.form', { form:'pay_bill', record_id:'bill:bill_1', values:{ amount_cents:100000, method:'check', reference:'1180' } });
  await bill.page.locator('#place [data-f="reference"] input').waitFor();
  assert.equal(await bill.page.locator('#place [data-f="reference"] input').inputValue(), '1180');
  assert.match(await bill.page.locator('#place [data-f="amount"] input').inputValue(), /1,?000/);
  assert.deepEqual([...errors, ...bill.errors], []);
  await bill.close();
}));

test('without a record or a form the widget says what it needs; without access it shows nothing', () => withBrowser(async (browser) => {
  const { page, close } = await open(browser, WIDGETS);
  await page.evaluate(() => { window.FirstMateWidgets.ready.then(() => { window.shown = window.FirstMateWidgets.mount(document.querySelector('#place'), { id:'financials.record', version:'1', target:{ scope:'organization', organizationId:'org' }, config:{} }, { surface:'assistant' }); }); });
  await page.getByText(/record_id/).first().waitFor();
  await close();
  const denied = await open(browser, WIDGETS, { who:'nobody' });
  await widget(denied.page, 'financials.list', { direction:'in' }).catch(() => {});
  await denied.page.locator('#place .fms-state .fa-lock').waitFor({ state:'attached' });
  assert.equal(await denied.page.locator('[data-dg-row]').count(), 0);
  await denied.close();
}));

test('every dashboard tile is a screen that fits its tile', () => withBrowser(async (browser) => {
  const { page, errors, close } = await open(browser, ['platform-dashboard/dashboard.js', 'apps/finance/dashboard.js'], { size:{ width:1280, height:900 } });
  const tiles = { finance_owed:'[data-dg-row="invoice:inv_1042"]', finance_to_pay:'[data-dg-row="bill:bill_1"]', finance_attention:'[data-item]', finance_cash:'[data-point]', finance_jobs:'[data-dg-row="prj_oak"]' };
  await page.evaluate((kinds) => {
    const place = document.querySelector('#place');
    place.style.cssText = 'display:grid;grid-template-columns:repeat(3,1fr);gap:16px;padding:16px';
    window.tiles = Object.fromEntries(kinds.map((kind) => {
      const host = Object.assign(document.createElement('div'), { id:kind });
      host.style.cssText = 'height:260px;display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden';
      place.append(host);
      const has = window.FirstMateDashboard.pool.get(kind);
      return [kind, has.mount(host, { scope:{ organization:'org' } })];
    }));
  }, Object.keys(tiles));
  for (const [kind, ready] of Object.entries(tiles)) {
    await page.locator(`#${kind} ${ready}`).first().waitFor();
    assert.ok(await page.locator(`#${kind}`).evaluate((host) => host.scrollWidth <= host.clientWidth + 1), `${kind} fits`);
  }
  await shoot(page, 'dashboard-tiles');
  // No room for a panel in a tile: what is pressed there opens in Financials.
  await row(page, 'invoice:inv_1042').first().click();
  await page.waitForFunction(() => window.Portal.navigation.read().financeRecord === 'invoice:inv_1042');
  assert.deepEqual(await page.evaluate(() => { const { tab, financeView } = window.Portal.navigation.read(); return [tab, financeView]; }), ['financials', 'in']);
  assert.equal(await page.locator('#place aside[role="dialog"]').count(), 0);
  await page.evaluate(() => Object.values(window.tiles).forEach((tile) => tile.destroy()));
  assert.equal(await page.locator('#place .fmf-tile').count(), 0);
  assert.deepEqual(errors, []);
  await close();
}));
