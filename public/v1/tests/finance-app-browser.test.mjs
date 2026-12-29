import test from 'node:test';
import assert from 'node:assert/strict';
import { openApp, panel, row, shoot, withBrowser } from './helpers/finance-app.mjs';

// The Financials app's frame (libraries/apps/finance: app.js, list.js, record.js) at both sizes: places, lists, the
// panel and the routes between them. Each kind of record and form has its own test (finance-*-browser.test.mjs).

const ids = (page) => page.locator('[data-dg-row]').evaluateAll((rows) => rows.map((one) => one.dataset.dgRow));

test('the company list: its choices, search, sort, a record and back', () => withBrowser(async (browser) => {
  for (const size of ['desktop', 'phone']) {
    const { page, errors, close } = await openApp(browser, { size, route:{ financeView:'in' } });
    await row(page, 'invoice:inv_1042').waitFor();
    assert.deepEqual(await ids(page), ['invoice:inv_1042', 'invoice:inv_1046', 'invoice:inv_1048'], 'open invoices, the longest due first');
    assert.match(await page.locator('.fmdg-total').innerText(), /\$18,200\.00/, 'the server adds up, over every page');
    if (size === 'phone') { await page.locator('[data-choice-menu]').click(); await page.getByRole('menuitemradio', { name:/Overdue/ }).click(); } else await page.getByRole('radio', { name:/Overdue/ }).click();
    await row(page, 'invoice:inv_1048').waitFor({ state:'detached' });
    assert.equal(await page.evaluate(() => routes.at(-1).financeList), 'overdue');

    await page.locator('[data-find]').click();
    await page.locator('[data-search]').fill('oak');
    await row(page, 'invoice:inv_1042').waitFor({ state:'detached' });
    assert.deepEqual(await ids(page), ['invoice:inv_1046']);

    await row(page, 'invoice:inv_1046').click();
    await panel(page).getByText('$12,600.00').first().waitFor();
    assert.match(await panel(page).innerText(), /Oak Ridge HOA[\s\S]*\$6,600\.00[\s\S]*3 days late[\s\S]*\$12,600\.00/);
    assert.equal(await page.evaluate(() => routes.at(-1).financeRecord), 'invoice:inv_1046');
    await shoot(page, `frame-record-${size}`);
    await panel(page).locator('[data-sp-close]').click();
    await page.locator('aside[role="dialog"]').waitFor({ state:'detached' });
    assert.equal(await page.evaluate(() => routes.at(-1).financeRecord), undefined);
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('links made before GP-750 open the same thing, and the address says the new words', () => withBrowser(async (browser) => {
  const { page, close } = await openApp(browser, { route:{ financialView:'invoices', invoice:'inv_1048' } });
  await panel(page).getByText('Sam Whitfield').first().waitFor();
  const route = await page.evaluate(() => Portal.navigation.read());
  assert.deepEqual([route.financeView, route.financeRecord, route.financialView, route.invoice], ['in', 'invoice:inv_1048', undefined, undefined]);
  await close();
}));

test('someone who may only look has no buttons that write', () => withBrowser(async (browser) => {
  const { page, close } = await openApp(browser, { who:'viewer', route:{ financeView:'in' } });
  await row(page, 'invoice:inv_1042').waitFor();
  assert.equal(await page.locator('[data-row-act],[data-finance-act="new"],[data-finance-act="settings"]').count(), 0);
  await close();
  const none = await openApp(browser, { who:'nobody', route:{ financeView:'in' } });
  await none.page.getByText('Financials is not available to you.').waitFor();
  assert.equal(none.errors.length, 0);
  await none.close();
}));

test('a form asked for twice at once is one form, and nothing opens after the person went elsewhere', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, { size:'phone', route:{ financeView:'out' } });
  await page.locator('[data-dg-row]').first().waitFor();
  const made = await page.evaluate(async () => {
    const forms = new Set(), seen = new MutationObserver(() => document.querySelectorAll('.fmf-form').forEach((form) => forms.add(form)));
    seen.observe(document.body, { childList:true, subtree:true });
    // A press and the route it wrote, both before the form's file is there.
    const asked = { ...Portal.navigation.read(), financeNew:'expense' };
    Portal.navigation.open(asked); Portal.navigation.open(asked);
    await new Promise((done) => setTimeout(done, 1200));
    return forms.size;
  });
  assert.equal(await page.locator('.fmf-form').count(), 1);
  assert.equal(made, 1);
  await page.evaluate(async () => {
    const { financeNew, ...plain } = Portal.navigation.read();
    Portal.navigation.open(plain); await new Promise((done) => setTimeout(done, 600));
    Portal.navigation.open({ ...plain, financeNew:'credit' }); Portal.navigation.open(plain);
    await new Promise((done) => setTimeout(done, 1200));
  });
  assert.equal(await page.locator('.fmf-form').count(), 0);
  assert.deepEqual(errors, []);
  await close();
}));
