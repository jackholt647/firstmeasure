import test from 'node:test';
import assert from 'node:assert/strict';
import { SIZES, called, callsOf, openApp, shoot, show, submit, tabs, withBrowser } from './helpers/payroll-app.mjs';

// Who sees what of Payroll: someone with only their own pay, and someone asked to approve who does not manage payroll.
// The stand-in refuses what the server refuses them. The page and its data are helpers/payroll-app.mjs. Screenshots:
// output/payroll-ui/.

test('payroll app: someone with self-service earnings sees their own pay and nothing of anyone else', () => withBrowser(async (browser) => {
  for (const [suffix, viewport] of SIZES) {
    const { page, errors, close } = await openApp(browser, 'crew', viewport);
    assert.deepEqual(await tabs(page), ['Timesheets', 'My pay']);
    await show(page, 'mine');
    const mine = page.locator('[data-my-pay]');
    await mine.locator('[data-section="projected"]').getByText('31 Cedar Way').waitFor();
    const text = await mine.innerText();
    assert.match(text, /Earned, not paid yet\s+\$1,045\.00/); assert.match(text, /Next pay date\s+Fri, Dec 18/); assert.match(text, /Projected\s+\$960\.00/);
    assert.match(await mine.locator('[data-section="owed"]').innerText(), /37\.5 hours at \$32\.00[\s\S]*Already paid[\s\S]*\u2212\$200\.00/, 'why, and what they already got');
    assert.match(await mine.locator('[data-section="payments"]').innerText(), /Paid outside a pay run[\s\S]*\$200\.00[\s\S]*Dec 11/);
    assert.match(await mine.locator('[data-section="timesheets"]').innerText(), /Needs approval[\s\S]*Approved/);
    await shoot(page, `my-pay-${suffix}`);
    assert.equal(await page.locator('[data-payroll-act="attention"], [data-payroll-act="export"], [data-payroll-act="settings"], [data-run], [data-do], [data-record]').count(), 0, 'no manager controls');
    // A link to somewhere they do not have opens what they do, and asks for nothing.
    for (const payrollView of ['upcoming', 'payees', 'exports', 'settings']) await page.evaluate((view) => window.Portal.navigation.navigate({ tab:'payroll', payrollView:view }), payrollView);
    await page.waitForTimeout(300);
    assert.deepEqual(await tabs(page), ['Timesheets', 'My pay']);
    assert.equal(await page.locator('[data-run], [data-dg-row^="organization_user:"], [data-settings-modal]').count(), 0);
    assert.doesNotMatch(await page.locator('main').innerText(), /Ben Carter|Carla Diaz|Summit Roofing/);
    assert.deepEqual([...new Set(await page.evaluate(() => calls.map((call) => call.action)))].sort(), ['payroll.earnings.me', 'payroll.projectedEarnings.me', 'payroll.timesheets.me'], 'never asks for everyone\u2019s data');
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('payroll app: a manager has My pay too', () => withBrowser(async (browser) => {
  for (const [suffix, viewport] of SIZES) {
    const { page, errors, close } = await openApp(browser, 'manager', viewport);
    await show(page, 'mine');
    await page.locator('[data-my-pay] [data-section="projected"]').waitFor();
    await shoot(page, `my-pay-manager-${suffix}`);
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('payroll app: a named approver without payroll management sees only what waits for them, and decides', () => withBrowser(async (browser) => {
  for (const [suffix, viewport] of SIZES) {
    const { page, errors, close } = await openApp(browser, 'approver', viewport), phone = suffix === 'phone';
    await page.waitForFunction(() => document.querySelectorAll('[data-app-header] .app-tabs button').length === 2);
    assert.deepEqual(await tabs(page), ['Pay runs', 'My pay']);
    await show(page, 'upcoming');
    const listed = page.locator('nav [data-run]');
    await listed.first().waitFor({ state:'attached' });
    assert.deepEqual(await listed.evaluateAll((rows) => rows.map((row) => row.dataset.run)), ['monthly~2026-12-31'], 'the one they were asked about and no other');
    if (phone) await listed.first().click();
    const run = page.getByRole('region', { name:'Pay run', exact:true });
    await run.locator('[data-do="reject"]').waitFor();
    assert.match(await run.innerText(), /Carla Diaz[\s\S]*\$3,550\.00/);
    // Approve and Reject are all there is to do.
    assert.deepEqual((await run.locator('[data-do]').evaluateAll((buttons) => buttons.map((button) => button.dataset.do))).sort(), ['accept', 'reject']);
    assert.equal(await page.locator('[data-payroll-act="attention"], [data-payroll-act="export"], [data-payroll-act="settings"], [data-item], [data-act="more-all"]').count(), 0, 'nothing to manage');
    await run.locator('[data-do="reject"]').click();
    await page.locator('form.pp-form [name="note"]').fill('Carla\u2019s clawback is wrong');
    await shoot(page, `approver-reject-${suffix}`);
    await submit(page, 'Reject');
    await called(page, 'payroll.batch.decide', { decision:'reject', note:'Carla\u2019s clawback is wrong' }, 'run_monthly');
    await run.locator('[data-do]').first().waitFor({ state:'detached' });
    assert.match(await listed.first().getAttribute('aria-label'), /Rejected/);
    assert.deepEqual((await callsOf(page, 'payroll.batch.action')).concat(await callsOf(page, 'payroll.dashboard.read')), [], 'never asks for what they may not see');
    assert.deepEqual(errors, []);
    await close();
  }
}));
