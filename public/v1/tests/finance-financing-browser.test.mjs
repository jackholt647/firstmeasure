import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { called, panel, row, shoot, withBrowser } from './helpers/finance-app.mjs';
import { ELM, LOAN, OAK, openLoans } from './helpers/finance-loans.mjs';

// A customer's loan in Financials (docs/architecture/financials-app.md, "A customer's loan"): what it says, the one press
// that settles it, where it stands on the project, the settings, and that a company without it sees nothing of it. The
// stand-in server (helpers/finance-loans.mjs) keeps every call.

let browser = null, done = null, closed = null;
before(() => new Promise((resolve, reject) => { closed = withBrowser((opened) => { browser = opened; resolve(); return new Promise((end) => { done = end; }); }); closed.catch(reject); }));
after(async () => { done?.(); await closed; });
const run = (name, options, work) => test(name, async () => {
  const app = await openLoans(browser, options);
  await work(app.page, app.data, app);
  assert.deepEqual(app.errors, []);
  await app.close();
});
/** The library has the list, and this company no loans. */
const unused = (data) => { data.views.push({ id:'finance.in.financing', data:{ title:'Financing', collection:'finance.in', filters:{ types:'financing' }, columns:[{ id:'name', priority:0 }], order:45, used:'financing', group:'', action:'' } }); };
const LIST = { financeView:'in', financeList:'financing' };
const buttons = (page) => panel(page).locator('[data-foot] [data-run]').evaluateAll((all) => all.map((one) => one.dataset.run).reverse());
const route = (page) => page.evaluate(() => window.Portal.navigation.read());
const steps = (page) => panel(page).locator('.fmf-loan>li').evaluateAll((all) => all.map((one) => [one.dataset.key, one.className, one.querySelector('small').textContent]));

run('the list says how far each loan got, shows no amount, and each row has its next step', { route:LIST }, async (page) => {
  await row(page, LOAN).waitFor();
  const words = async (id) => (await row(page, id).innerText()).replace(/\s+/g, ' ');
  assert.match(await words(LOAN), /Teresa Nguyen Personal loan 14 Maple St .*Funded Send invoice/);
  assert.match(await words(OAK), /To check Mark funded/);
  assert.match(await words(ELM), /Applied Mark funded/);
  assert.equal((await page.locator('.fmdg').innerText()).includes('$'), false, 'nobody knows what was lent');
  assert.equal(await page.locator('[aria-label*="Teresa Nguyen, Funded"]').count() > 0, true, 'read out without an amount');
  await shoot(page, 'loans-list');
});

run('a loan opens to the lender, who said it, its steps and what is still owed', { route:{ ...LIST, financeRecord:LOAN } }, async (page) => {
  await panel(page).locator('.fmf-loan').waitFor();
  const words = (await panel(page).innerText()).replace(/\s+/g, ' ');
  assert.match(words, /Lender Upstart Reported by Upstart Still owed \$24,340\.00/);
  assert.doesNotMatch(words, /\$0\.00/);
  assert.deepEqual((await steps(page)).map(([id, on, at]) => [id, on, !!at]), [['opened', 'on', true], ['submitted', 'on', true], ['funded', 'on', true], ['paid', '', false]]);
  assert.deepEqual(await buttons(page), ['send', 'close']);
  await panel(page).locator('[data-fold="history"]').click();
  assert.match((await panel(page).locator('.fmf-history').innerText()).replace(/\s+/g, ' '), /Opened · Teresa Nguyen .*Applied · Upstart .*Funded · Upstart/);
  await panel(page).locator('[data-open-record="invoice:inv_1042"]').click();
  await page.waitForFunction(() => window.Portal.navigation.read().financeRecord === 'invoice:inv_1042');
});

run('Send invoice opens the invoice the server named, ready to send', { route:{ ...LIST, financeRecord:LOAN } }, async (page) => {
  await panel(page).locator('[data-run="send"]').click();
  await panel(page).locator('[data-f="to"]').waitFor();
  assert.deepEqual([(await route(page)).financeNew, (await route(page)).financeRecord], ['send', 'invoice:inv_1042']);
});

run('with nothing to send yet, Invoice starts one for that project', { route:LIST, adjust(data){ const loan = data.records.find((one) => one.id === OAK); Object.assign(loan, { state:'funded', can:['invoice', 'close'], next:'invoice' }); delete loan.next_id; data.details[OAK].record = loan; } }, async (page) => {
  await row(page, OAK).locator('[data-row-act="invoice"]').click();
  await panel(page).getByText('Invoice').first().waitFor();
  await page.waitForFunction(() => /Oak Ridge HOA|22 Oak Rd|Phase 2/.test(document.querySelector('aside[role="dialog"]:not([inert])').innerText));
  assert.equal((await route(page)).financeNew, 'invoice');
});

run('Mark funded asks first, says so, and the next step is getting paid', { route:{ ...LIST, financeRecord:ELM } }, async (page, data) => {
  await panel(page).locator('[data-run="funded"]').click();
  await page.getByText('Did the customer say the money came?').waitFor();
  assert.equal(data.calls.length, 0);
  await page.locator('.pp-confirm [data-confirm="yes"]').click();
  assert.deepEqual((await called(data, 'ACTION financing.record.funded')).body, { financing_id:'financing_elm' });
  await panel(page).locator('[data-run="invoice"]').waitFor();
  assert.match((await panel(page).innerText()).replace(/\s+/g, ' '), /Reported by Ana Lopez/);
});

run('one put away is reopened, and nothing is asked for either', { route:{ ...LIST, financeRecord:ELM } }, async (page, data) => {
  await panel(page).locator('[data-run="close"]').click();
  await called(data, 'ACTION financing.record.close');
  await panel(page).locator('[data-run="reopen"]').waitFor();
  assert.deepEqual(await buttons(page), ['reopen']);
  assert.equal(await panel(page).locator('.fms-status').first().innerText(), 'Put away');
  await panel(page).locator('[data-run="reopen"]').click();
  await called(data, 'ACTION financing.record.reopen');
  await panel(page).locator('[data-run="funded"]').waitFor();
});

run('Needs attention settles each in one press', { route:{ financeView:'overview' } }, async (page, data) => {
  const item = (id) => page.locator(`[data-item="${id}"]`);
  await item(`financing_funded:${LOAN}`).waitFor();
  assert.match((await page.locator('[data-kind="financing_funded"]').innerText()).replace(/\s+/g, ' '), /Loans that came through 1 Teresa Nguyen .*\$8,420\.00 Send invoice/);
  // The lender took it back: whoever presses this asked the customer.
  await item(`financing_check:${OAK}`).locator('[data-do="funded"]').click();
  assert.deepEqual((await called(data, 'ACTION financing.record.funded')).body, { financing_id:'financing_oak' });
  await item(`financing_check:${OAK}`).waitFor({ state:'detached' });
  await item(`financing_funded:${OAK}`).waitFor();
  await item(`financing_funded:${LOAN}`).locator('[data-do="send"]').click();
  await panel(page).locator('[data-f="to"]').waitFor();
  assert.equal((await route(page)).financeRecord, 'invoice:inv_1042');
});

run('what could not be saved says so and changes nothing', { route:{ ...LIST, financeRecord:ELM } }, async (page, data) => {
  data.refuse['ACTION financing.record.close'] = 'This loan was changed a moment ago.';
  await panel(page).locator('[data-run="close"]').click();
  await page.waitForFunction(() => window.toasts.some((parts) => parts.join(' ').includes('changed a moment ago')));
  assert.deepEqual(await buttons(page), ['funded', 'close']);
});

run('someone who may only look is offered nothing to press', { who:'viewer', route:{ ...LIST, financeRecord:LOAN } }, async (page) => {
  await panel(page).locator('.fmf-loan').waitFor();
  assert.deepEqual(await buttons(page), []);
  assert.equal(await page.locator('[data-row-act]').count(), 0);
});

run('on the project it stands beside what is owed, and opens', { app:'project' }, async (page) => {
  const line = page.locator(`[data-loan="${LOAN}"]`);
  await line.waitFor();
  assert.match((await line.innerText()).replace(/\s+/g, ' '), /Personal loan Funded/);
  const keys = await page.locator('.fmf-profit-list>li').evaluateAll((all) => all.map((one) => one.dataset.key));
  assert.equal(keys[keys.indexOf('danger') + 1], LOAN, 'right after Owed');
  await line.click();
  await panel(page).locator('.fmf-loan').waitFor();
});

for (const app of ['company', 'project']) run(`a company that does not use it sees nothing of it (${app})`, { app, used:false, flags:{ 'financing.offers':false }, settings:app === 'project', route:app === 'company' ? { financeView:'in' } : {},
  adjust(data){ unused(data); } }, async (page) => {
  await row(page, 'invoice:inv_1042').waitFor();
  if (app === 'project') { await page.evaluate(() => handle.openSettings()); await page.locator('[data-set="invoices.default_due_days"]').waitFor(); }
  assert.doesNotMatch(await page.locator('body').innerText(), /financing|loan/i);
});

run('the list is not offered before it is known that the company uses it', { route:{ financeView:'in' }, adjust(data){ const say = data.answers['GET financials:summary']; data.answers['GET financials:summary'] = (asked) => { const answer = say(asked); return { ...answer, used:{ ...answer.used, financing:undefined } }; }; } }, async (page) => {
  await row(page, 'invoice:inv_1042').waitFor();
  assert.equal(await page.locator('[data-choice="financing"]').count(), 0);
});

run('settings: where customers see it, each switch saved by itself', { app:'project', settings:true }, async (page, data) => {
  await page.evaluate(() => handle.openSettings({ section:'financing' }));
  const section = page.locator('[data-section="financing"]'), on = (key) => page.locator(`[data-set="financing.${key}"]`);
  await on('portal').waitFor({ state:'attached' });
  assert.deepEqual([await on('portal').isChecked(), await on('documents').isChecked(), await on('email').isChecked()], [true, true, false]);
  await section.locator('.fms-switch', { hasText:'Emails with a document' }).click();
  assert.deepEqual((await called(data, 'ACTION financing.settings.save')).body, { email:true });
  await section.locator('.fmf-said.on').getByText('Saved', { exact:true }).waitFor();
  assert.equal(await on('email').isChecked(), true);
  data.refuse['ACTION financing.settings.save'] = 'You cannot change this.';
  await section.locator('.fms-switch', { hasText:'Documents' }).click();
  await section.getByText('You cannot change this.').waitFor();
});

run('settings: a place whose app the company does not have has no switch', { app:'project', settings:true, flags:{ 'platform.documents':false } }, async (page) => {
  await page.evaluate(() => handle.openSettings({ section:'financing' }));
  await page.locator('[data-set="financing.portal"]').waitFor({ state:'attached' });
  assert.equal(await page.locator('[data-set^="financing."]').count(), 1);
});

run('a dashboard tile is the list alone, offered only where financing is on, and empty is empty', { used:false, adjust:unused, icons:true, size:{ width:560, height:640 } }, async (page) => {
  await page.evaluate(() => { window.handle.destroy(); document.querySelector('main').innerHTML = '<div id="tile" style="height:300px;display:flex;flex-direction:column;min-height:0;overflow:hidden"></div>'; });
  for (const script of ['platform-dashboard/dashboard.js', 'apps/finance/dashboard.js']) await page.addScriptTag({ url:`https://finance.test/libraries/${script}` });
  const offered = () => page.evaluate(() => window.FirstMateDashboard.pool.get('finance_financing').available());
  assert.equal(await offered(), true);
  await page.evaluate(() => { window.tile = window.FirstMateDashboard.pool.get('finance_financing').mount(document.querySelector('#tile'), { scope:{ organization:'org' } }); });
  await page.getByText('Open', { exact:true }).first().waitFor({ timeout:800 }).then(() => assert.fail('another list in its place'), () => {});
  assert.equal(await page.locator('#tile [data-dg-row]').count(), 0);
  await page.evaluate(() => { const now = window.Portal.capabilities.current(); window.Portal.capabilities.current = () => ({ ...now, effective_by_key:{ ...now.effective_by_key, 'financing.offers':false } }); });
  assert.equal(await offered(), false);
});

for (const [size, box] of [['desktop', 'desktop'], ['beside', 'beside'], ['tablet', { width:834, height:1112 }], ['phone', 'phone'], ['narrow', { width:320, height:700 }]]) test(`it fits ${size}`, async () => {
  for (const [name, options] of [['list', { route:LIST }], ['record', { route:{ ...LIST, financeRecord:LOAN } }], ['overview', { route:{ financeView:'overview' } }], ['project', { app:'project' }]]) {
    const { page, errors, close } = await openLoans(browser, { size:box, icons:true, ...options });
    await (name === 'record' ? panel(page).locator('.fmf-loan') : name === 'list' ? row(page, LOAN) : name === 'overview' ? page.locator('[data-kind="financing_funded"]') : page.locator(`[data-loan="${LOAN}"]`)).first().waitFor({ state:name === 'project' ? 'attached' : 'visible' });
    await shoot(page, `loans-${name}-${size}`);
    const cut = await page.locator('.fmf-att-row>.fms-btn:visible,.fmf-loan b:visible,[data-row-act]:visible').evaluateAll((all) => all.filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.textContent.trim()));
    assert.deepEqual(cut, [], `${name}: words that are cut off`);
    assert.deepEqual(errors, []);
    await close();
  }
});
