// Where things in Financials are and how they hold together (libraries/apps/finance, side-panel): addresses that work
// however they are written, a week of the cash chart one can come back to, amounts that say what is open, buttons that
// fit, tiles too small for a panel, and nothing typed lost when its window closes.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openApp, panel, row, shoot } from './helpers/finance-app.mjs';
import { openMoneyIn } from './helpers/finance-in.mjs';

let browser;
before(async () => { browser = await chromium.launch({ headless:true, ...(process.env.CHROME_PATH ? { executablePath:process.env.CHROME_PATH } : { channel:'chrome' }) }); });
after(() => browser?.close());

const route = (page) => page.evaluate(() => Portal.navigation.read());
const go = (page, next) => page.evaluate((to) => Portal.navigation.open(to), next);
const run = (name, open, options, work) => test(name, async () => {
  const app = await open(browser, options);
  await work(app.page, app.data);
  assert.deepEqual(app.errors, []);
  await app.close();
});

run('a period in the address may be a name, a month or two days; a list alone opens its own tab', openApp, { route:{ financeView:'in', financePeriod:'this_month' } }, async (page) => {
  const chosen = page.locator('[data-period]');
  await chosen.waitFor();
  assert.match(await chosen.innerText(), /This month/);
  await go(page, { tab:'financials', financeView:'in', financePeriod:'2026-11' });
  await page.waitForFunction(() => /Nov 1 . Nov 30/.test(document.querySelector('[data-period]')?.innerText));
  await go(page, { tab:'financials', financeView:'in', financePeriod:'2026-11-03~2026-11-09' });
  await page.waitForFunction(() => /Nov 3 . Nov 9/.test(document.querySelector('[data-period]')?.innerText));
  await go(page, { tab:'financials', financeView:'jobs', financePeriod:'2026-11', financeFind:'oak' });
  await page.waitForFunction(() => /Nov 1 . Nov 30/.test(document.querySelector('.fmf-jobs-tools [data-period]')?.innerText));
  assert.equal(await page.locator('[data-search]').inputValue(), 'oak');
  await page.locator('[data-search]').press('Escape');
  await page.waitForFunction(() => document.activeElement?.matches('[data-find]'));
  assert.deepEqual([(await route(page)).financeFind, (await route(page)).financePeriod], [undefined, '2026-11-01..2026-11-30'], 'the address follows');
  await go(page, { tab:'financials', financeList:'receipts' });
  await page.locator('[data-finance-view="out"]:is([aria-selected="true"],[aria-current],.active,.on)').waitFor();
});

run('a week of the cash chart is marked while its records show, and Back from one of them comes back to it', openApp, { route:{ financeView:'overview' } }, async (page) => {
  const bar = page.locator('[data-point]:not(.still)').first();
  await bar.click();
  await panel(page).locator('[data-dg-row]').first().waitFor();
  const at = (await route(page)).financeRecord;
  assert.match(at, /^cash:\d{4}-\d\d-\d\d:\d{4}-\d\d-\d\d$/);
  assert.equal(await page.locator('[data-point].chosen').count(), 1);
  assert.equal(await bar.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.fmf-chart-tip.on').count(), 0, 'no other week speaks up under a mouse that has not moved');
  await panel(page).locator('[data-dg-row]:not(.fmf-still)').first().click();
  await page.waitForFunction((was) => { const now = Portal.navigation.read().financeRecord; return now && now !== was; }, at);
  await go(page, { tab:'financials', financeView:'overview', financeRecord:at });
  await panel(page).locator('.fmf-screen, [data-dg-row]').first().waitFor();
  await page.locator('[data-point].chosen').waitFor();
  await page.locator('[data-point].chosen').click();
  await page.locator('[data-point].chosen').waitFor({ state:'detached' });
  assert.equal((await route(page)).financeRecord, undefined);
});

run('what is open leads, in the panel and in what a row is called', openApp, { route:{ financeView:'in' } }, async (page) => {
  const partly = row(page, 'invoice:inv_1046');
  await partly.waitFor();
  assert.match(await partly.evaluate((node) => (node.getAttribute('aria-label') || node.querySelector('[aria-label]')?.getAttribute('aria-label') || '')), /6,600\.00/);
  await partly.click();
  await page.waitForFunction(() => document.querySelector('.fmf-sum>b')?.textContent === '$6,600.00');
});

for (const width of [320, 390]) run(`at ${width} the likely button keeps its words and what does not fit is in the menu`, openMoneyIn, { size:{ width, height:780 }, icons:true, route:{ financeView:'in', financeRecord:'invoice:inv_1042' } }, async (page) => {
  const foot = panel(page).locator('[data-foot]');
  await foot.locator('[data-run]').first().waitFor();
  await page.waitForTimeout(400);
  const main = foot.locator('[data-run].primary');
  assert.equal((await main.innerText()).trim(), 'Remind');
  assert.ok(await foot.evaluate((node) => { const box = node.getBoundingClientRect(); return [...node.querySelectorAll('button')].every((one) => { const at = one.getBoundingClientRect(); return at.left >= box.left - 1 && at.right <= box.right + 1; }); }), 'inside the panel');
  await foot.locator('[data-more]').click();
  assert.ok(await page.getByRole('menuitem').count() >= 2);
  await page.keyboard.press('Escape');
});

run('on a phone the preview opens in the form under a chosen project too', openMoneyIn, { size:'phone', route:{ financeNew:'invoice' } }, async (page) => {
  await panel(page).getByRole('option').first().click();
  await panel(page).getByRole('button', { name:'Preview' }).click();
  await panel(page).locator('.fms-folded.open [data-paper]').waitFor();
});

run('the old total is not the answer from the first tick on', openMoneyIn, { route:{ financeRecord:'scheduled:sch_maple_2', financeNew:'invoice' } }, async (page, data) => {
  const total = panel(page).locator('[data-total]');
  await page.waitForFunction(() => document.querySelector('[data-total]')?.textContent === '$8,420.00' && !document.querySelector('[data-total].wait'));
  data.slow = 500;
  await panel(page).locator('[data-add-line]').click();
  await panel(page).locator('.fmi-line [data-cents]').fill('1200');
  assert.ok(await total.evaluate((node) => node.classList.contains('wait')));
  await panel(page).locator('.fmi-line [data-words]').click();
  assert.equal(await panel(page).locator('.fmi-line [data-cents]').inputValue(), '1,200.00');
  await panel(page).locator('[data-total]:not(.wait)').waitFor();
});

run('a sheet pulled down a little comes back, pulled down far it goes', openApp, { size:'phone', route:{ financeView:'in', financeRecord:'invoice:inv_1042' } }, async (page) => {
  await panel(page).locator('[data-foot] [data-run]').first().waitFor();
  await page.waitForTimeout(400);
  const head = await panel(page).locator('.fmsp-grab').boundingBox(), x = head.x + head.width / 2, y = head.y + 3, top = () => panel(page).evaluate((node) => Math.round(node.getBoundingClientRect().top)), before_ = await top();
  const pull = async (far, steps) => { await page.mouse.move(x, y); await page.mouse.down(); for (let at = 1; at <= steps; at += 1) { await page.mouse.move(x, y + far * at / steps); await page.waitForTimeout(16); } await page.waitForTimeout(120); await page.mouse.up(); };
  await pull(40, 10);
  await page.waitForTimeout(420);
  assert.equal(await top(), before_);
  await pull(260, 14);
  await page.locator('aside[role="dialog"]').waitFor({ state:'detached' });
  assert.equal((await route(page)).financeRecord, undefined);
});

run('a project window that closes on something typed asks first', openMoneyIn, { app:'project', route:{ financeNew:'invoice' } }, async (page) => {
  const closes = () => page.evaluate(() => { window.gone = 0; return window.dispatchEvent(new CustomEvent('fm:project:closing', { cancelable:true, detail:{ goOn(){ window.gone += 1; } } })); });
  await panel(page).locator('[data-add-line]').click();
  await panel(page).locator('.fmi-line [data-words]').fill('Gutter guards');
  assert.equal(await closes(), false, 'it waits');
  await page.getByRole('button', { name:'Cancel' }).click();
  assert.equal(await panel(page).locator('.fmi-line [data-words]').inputValue(), 'Gutter guards');
  assert.equal(await closes(), false);
  await page.getByRole('button', { name:'Discard' }).click();
  await page.waitForFunction(() => window.gone === 1);
});
