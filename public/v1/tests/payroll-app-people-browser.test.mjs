import test from 'node:test';
import assert from 'node:assert/strict';
import { SIZES, called, callsOf, closePanel, openApp, panel, shoot, show, submit, withBrowser } from './helpers/payroll-app.mjs';

// Payroll's people: what everyone is owed, one person's pay and why, what waits for a decision, and payments made
// outside a pay run. The page and its data are helpers/payroll-app.mjs. Screenshots: output/payroll-ui/.

const row = (page, id) => page.locator(`[data-dg-row="${id}"]`);
const waits = (page, id) => panel(page, 'Needs attention').locator(`[data-attention="${id}"]`);
const openAttention = async (page) => { await page.locator('[data-payroll-act="attention"]').click(); await panel(page, 'Needs attention').locator('[data-kind]').first().waitFor(); };

test('payroll people: what each person is owed and can expect, and why', () => withBrowser(async (browser) => {
  for (const [suffix, viewport] of SIZES) {
    const { page, errors, close } = await openApp(browser, 'manager', viewport), phone = suffix === 'phone';
    await show(page, 'payees');
    // Owed is the server's figure, the one on their own page: Ben's back pay and unscheduled reimbursement are in it, though no date pays them.
    await row(page, 'organization_user:ben').getByText('$1,217.00').waitFor();
    await row(page, 'organization_user:ana').getByText('$1,045.00').waitFor();
    await row(page, 'organization_user:carla').getByText('$3,550.00').waitFor();
    // The page says which days it is about, and what each person earned and was paid then.
    const period = page.locator('[data-span="choose"]');
    assert.equal((await period.innerText()).trim(), 'December');
    await row(page, 'organization_user:ana').getByText(phone ? 'Earned $2,487 \u00b7 Paid $1,242' : '$2,487.00').waitFor();
    if (phone) assert.equal(await page.locator('.fmp-people .fmdg').getAttribute('data-figure'), 'Owed now');
    else assert.deepEqual((await page.getByRole('columnheader').allInnerTexts()).slice(-3), ['Earned in Dec', 'Paid in Dec', 'Owed now']);
    assert.equal(await row(page, 'organization_user:gil').count(), 0, 'nobody who earned nothing, is owed nothing and has nothing to look at');
    // Back a month: November's figures and whoever was paid then; what is owed is still today's.
    await page.locator('[data-span="back"]').click();
    await row(page, 'organization_user:gil').getByText(phone ? 'Earned $600 \u00b7 Paid $600' : '$600.00').first().waitFor();
    assert.equal((await period.innerText()).trim(), 'November');
    await row(page, 'organization_user:ana').getByText('$1,045.00').waitFor();
    await row(page, 'organization_user:ana').getByText(phone ? 'Earned $800 \u00b7 Paid $800' : '$800.00').first().waitFor();
    // From the menu: a year; other dates; and this month again.
    await period.click();
    assert.deepEqual((await page.locator('.pp-menu-item').allInnerTexts()).map((text) => text.trim().split(/\n+/)[0].trim()), ['This week', 'Last week', 'This month', 'Last month', 'This quarter', 'This year', 'Other dates']);
    await page.locator('.pp-menu-item').filter({ hasText:'This year' }).click();
    await row(page, 'organization_user:ana').getByText(phone ? 'Earned $3,287 \u00b7 Paid $2,042' : '$3,287.00').waitFor();
    assert.equal((await period.innerText()).trim(), '2026');
    await period.click();
    await page.locator('.pp-menu-item').filter({ hasText:'Other dates' }).click();
    const dates = page.locator('.pp-form');
    await dates.locator('input[type="date"]').first().fill('2026-12-07');
    await dates.locator('input[type="date"]').last().fill('2026-12-01');
    await dates.getByRole('button', { name:'Show' }).click();
    await dates.getByText('The first day is after the last.').waitFor();
    await dates.locator('input[type="date"]').last().fill('2026-12-13');
    await dates.getByRole('button', { name:'Show' }).click();
    await row(page, 'organization_user:ana').getByText(phone ? 'Earned $1,245' : '$1,245.00').waitFor();
    assert.match((await period.innerText()).trim(), /^Dec 7\s*\u2013\s*13$/);
    assert.ok(await page.locator('.fmp-people .fmp-tools').evaluate((tools) => tools.scrollWidth <= tools.clientWidth), 'the tools fit');
    await period.click();
    await page.locator('.pp-menu-item').filter({ hasText:'This month' }).click();
    await row(page, 'organization_user:gil').waitFor({ state:'detached' });
    assert.equal(await page.locator('[data-span="on"]').isDisabled(), true, 'nothing after this month yet');
    await shoot(page, `people-${suffix}`);
    await page.locator('[data-search]').fill('ben');
    await row(page, 'organization_user:ana').waitFor({ state:'detached' });
    assert.equal(await page.locator('[data-dg-row]').count(), 1);
    await page.locator('[data-search]').fill('');

    // One person: what makes it up, with what they already got taken off, and what the rule worked with.
    await row(page, 'organization_user:ana').click();
    const ana = panel(page, 'Pay of Ana Lopez');
    await ana.locator('[data-owed]').getByText('$1,045.00').waitFor();
    assert.equal(await ana.locator('[data-next-pay]').innerText(), 'Fri, Dec 18');
    await ana.locator('[data-part="owed"]').getByText('Already paid').waitFor();
    assert.match(await ana.locator('[data-part="owed"]').first().innerText(), /\u2212\$200\.00/);
    await ana.locator('[data-part="owed"] [data-line]').filter({ hasText:'37.5 hours' }).click();
    await ana.getByText('Hours before overtime').waitFor();
    assert.match(await ana.locator('[data-part="owed"]').first().innerText(), /Hourly from the time clock[\s\S]*Hourly rate\s+\$32\.00/);
    await ana.locator('[data-part="projected"] [data-line]').first().click();
    await ana.getByText('31 Cedar Way').waitFor();
    assert.match(await ana.locator('[data-part="projected"]').innerText(), /\$960\.00[\s\S]*8 Spruce St[\s\S]*Not scheduled/);
    await shoot(page, `person-${suffix}`);
    // How they are paid: the rule, and that it comes from their role.
    await ana.locator('[data-at="setup"]').click();
    await ana.getByText('Hourly from the time clock').first().waitFor();
    assert.match(await ana.innerText(), /Hourly rate \$32\.00[\s\S]*Installer role[\s\S]*Paid when[\s\S]*Weekly hourly/);
    await shoot(page, `person-setup-${suffix}`);
    await closePanel(page);

    // Someone whose pay could not be worked out is told why, in words, where it is fixed.
    await row(page, 'organization_user:ben').click();
    await panel(page, 'Pay of Ben Carter').getByText('rate_cents is not set for this payee.').waitFor();
    await closePanel(page);
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('payroll attention: each thing that waits is settled where it is listed', () => withBrowser(async (browser) => {
  for (const [suffix, viewport] of SIZES) {
    const { page, errors, close } = await openApp(browser, 'manager', viewport);
    await page.locator('[data-payroll-act="attention"]').getByText('7', { exact:true }).waitFor();
    await openAttention(page);
    const list = panel(page, 'Needs attention');
    assert.deepEqual(await list.locator('[data-kind]').evaluateAll((groups) => groups.map((group) => group.dataset.kind)), ['unresolved', 'shifts', 'held', 'back_pay', 'finalized', 'reimbursement']);
    assert.equal(await list.locator('[data-kind="shifts"] [data-attention]').count(), 2, 'one line for each person with shifts to approve');
    assert.match(await waits(page, 'unresolved:ben').innerText(), /rate_cents is not set/);
    assert.match(await waits(page, 'held:held_1').innerText(), /Carla Diaz[\s\S]*\$1,900\.00 \u2192 \$1,780\.00[\s\S]*\u2212\$120\.00/);
    assert.match(await waits(page, 'finalized:lf_c2').innerText(), /Dev Patel[\s\S]*Gutter replacement/);
    assert.match(await waits(page, 'reimbursement:r2').innerText(), /Ben Carter[\s\S]*nails[\s\S]*\$23\.00/);
    await shoot(page, `attention-${suffix}`);

    // Back pay already handed over: the form knows who, what for and how much, and names the earning it settles.
    await waits(page, 'back_pay:back_1').locator('[data-step="record"]').click();
    const form = page.locator('form.pp-form');
    await form.waitFor();
    assert.equal(await form.locator('[name="amount"]').inputValue(), '84.00');
    assert.equal(await form.locator('[name="payee"]').inputValue(), 'organization_user:ben');
    assert.equal(await form.locator('[name="kind"]').inputValue(), 'piece_rate', 'the kind of the earning itself');
    await shoot(page, `record-off-cycle-${suffix}`);
    await form.locator('[name="reference"]').fill('Check 1050');
    await submit(page, 'Record');
    await called(page, 'payroll.offCycle.record', { payee:{ type:'organization_user', id:'ben' }, kind:'piece_rate', amount_cents:8400, paid_on:'2026-12-16', reference:'Check 1050', entry_id:'back_1' });
    await waits(page, 'back_pay:back_1').waitFor({ state:'detached' });

    // A correction the server refuses stays in the list.
    await page.evaluate(() => { refuse['payroll.projection.accrue'] = 'That earning changed.'; });
    await waits(page, 'held:held_1').locator('[data-step="accept"]').click();
    await page.waitForFunction(() => toasts.some((toast) => toast[1] === 'That earning changed.' && toast[2] === false));
    assert.equal(await waits(page, 'held:held_1').count(), 1);
    await page.evaluate(() => { refuse = {}; });
    if (suffix === 'desktop') {
      await waits(page, 'held:held_1').locator('[data-step="accept"]').click();
      await called(page, 'payroll.projection.accrue', {}, 'held_1');
    } else {
      await waits(page, 'held:held_1').locator('[data-step="decline"]').click();
      await form.locator('[name="note"]').fill('Agreed with Carla');
      await submit(page, 'Decline');
      await called(page, 'payroll.correction.decline', { note:'Agreed with Carla' }, 'held_1');
    }
    await waits(page, 'held:held_1').waitFor({ state:'detached' });
    await page.locator('[data-payroll-act="attention"]').getByText('5', { exact:true }).waitFor({ state:'attached' });

    // Finished work that earned nothing is worked out again for that person only.
    await waits(page, 'finalized:lf_c2').locator('[data-step="refresh"]').click();
    await called(page, 'payroll.earnings.refresh', { payees:[{ type:'organization_user', id:'dev' }] });
    // Shifts open that person's week in Timesheets.
    await waits(page, 'shifts:ana').locator('[data-step="shifts"]').click();
    const week = page.locator('aside[role="dialog"]');
    await week.getByText('Mon, Dec 14').waitFor();
    assert.match(await week.innerText(), /Ana Lopez[\s\S]*Tue, Dec 15/);
    assert.match(await week.getAttribute('aria-label'), /Ana Lopez/, 'named for the person, though it opened before their hours were read');
    assert.equal(await page.evaluate(() => window.Portal.navigation.read().payrollView), 'timesheets');
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('payroll attention: back pay recorded with another amount is not settled, so it stays in the list', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, 'manager', { width:1440, height:900 });
  await openAttention(page);
  await waits(page, 'back_pay:back_1').locator('[data-step="record"]').click();
  await page.locator('form.pp-form [name="amount"]').fill('40.00');
  await submit(page, 'Record');
  await called(page, 'payroll.offCycle.record', { amount_cents:4000 });
  assert.equal((await callsOf(page, 'payroll.offCycle.record'))[0].input.entry_id, undefined, 'it does not settle that earning');
  await page.waitForTimeout(1200); // whatever folds away has, and what is left has been read again
  assert.equal(await page.locator('[data-payroll-act="attention"] .fmp-count').innerText(), '7');
  assert.ok(await waits(page, 'back_pay:back_1').evaluate((item) => item.offsetHeight) > 20, 'the line is there to see');
  assert.equal(await waits(page, 'back_pay:back_1').locator('[data-step="record"]').isVisible(), true);
  assert.deepEqual(errors, []);
  await close();
}));

test('payroll people: a payment made outside a pay run is recorded, listed, and removed while no run took it off', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, 'manager', { width:1440, height:900 });
  await show(page, 'payees');
  await row(page, 'organization_user:ana').waitFor();
  await page.locator('[data-record]').first().click();
  const form = page.locator('form.pp-form');
  await form.locator('[name="payee"]').waitFor({ state:'attached' });
  assert.equal(await form.locator('[name="payee"]').inputValue(), '', 'nobody is guessed');
  // Nothing is recorded until it says who and a real amount.
  await form.locator('[name="amount"]').fill('0');
  await submit(page, 'Record');
  await page.waitForTimeout(150);
  assert.deepEqual(await callsOf(page, 'payroll.offCycle.record'), []);
  await page.keyboard.press('Escape');

  await row(page, 'organization_user:ana').click();
  const ana = panel(page, 'Pay of Ana Lopez'), payments = ana.locator('[data-part="payments"]');
  await payments.locator('[data-line]').filter({ hasText:'Check 1042' }).click();
  await payments.getByText('Advance for the truck repair week').waitFor();
  assert.match(await payments.innerText(), /Paid outside a pay run[\s\S]*\$200\.00[\s\S]*Still to take off[\s\S]*Olive Owner/);
  assert.match(await payments.innerText(), /Dec 11[\s\S]*GUSTO-4471[\s\S]*Dec 4/, 'and what pay runs paid');
  await payments.locator('[data-remove]').click();
  assert.deepEqual(await callsOf(page, 'payroll.offCycle.remove'), [], 'it asks first');
  await page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ hasText:'Remove this payment?' }).getByRole('button', { name:'Remove', exact:true }).click();
  await called(page, 'payroll.offCycle.remove', {}, 'oc_1');
  await closePanel(page);

  // One a pay run already took off can not be removed: that run counted on it.
  await row(page, 'organization_connection:summit').click();
  await panel(page, 'Pay of Summit Roofing LLC').locator('[data-part="payments"]').waitFor();
  assert.equal(await page.locator('[data-remove]').count(), 0);
  assert.deepEqual(errors, []);
  await close();
}));

// Which columns People has, and in what order, is data (config library kind `collection_view`, docs/architecture/data-grid.md).
test('payroll people: its columns and first sort follow the view the platform keeps for it', () => withBrowser(async (browser) => {
  const names = (page) => page.getByRole('columnheader').allInnerTexts(), order = (page) => page.locator('[data-dg-row]').evaluateAll((rows) => rows.map((row) => row.dataset.dgRow.split(':')[1]));
  const usual = await openApp(browser, 'manager', { width:1440, height:900 });
  await show(usual.page, 'payees');
  await row(usual.page, 'organization_user:ana').waitFor();
  assert.deepEqual(await names(usual.page), ['Person', 'Paid as', 'Next pay date', 'Earned in Dec', 'Paid in Dec', 'Owed now']);
  assert.equal((await order(usual.page))[0], 'summit', 'most owed first');
  await usual.close();
  const { page, errors, close } = await openApp(browser, 'manager', { width:1440, height:900 }, { adjust(data){ data.views = [{ id:'payroll.people', data:{ title:'People', collection:'payroll.upcoming', columns:[{ id:'person' }, { id:'owed' }, { id:'next_pay' }], sort:{ id:'person', dir:'asc' } } }]; } });
  await show(page, 'payees');
  await row(page, 'organization_user:ana').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('[role="columnheader"]').length === 3);
  assert.deepEqual(await names(page), ['Person', 'Owed now', 'Next pay date']);
  assert.deepEqual(await order(page), ['ana', 'ben', 'carla', 'dev', 'summit']);
  assert.deepEqual(errors, []);
  await close();
}));

test('payroll store: a write is read back once, though the server says it happened as well', () => withBrowser(async (browser) => {
  const { page, close } = await openApp(browser, 'manager', { width:1440, height:900 });
  const reads = await page.evaluate(async () => {
    const wait = (ms) => new Promise((done) => setTimeout(done, ms)), asked = () => calls.filter((call) => call.action === 'payroll.dashboard.read' && call.target.organizationId === 'org_echo').length;
    let echo = null;
    window.PlatformRealtime = { ...window.PlatformRealtime, subscribe:(orgId, topic, fn) => { echo = fn; return () => {}; } };
    const data = FirstMatePayrollCore.store('org_echo'), watch = data.watch(['dashboard'], () => {});
    while (!data.ready(['dashboard'])) await wait(20);
    while (!calls.some((call) => call.action === 'payroll.earnings.refresh')) await wait(20);
    await wait(400);
    const before = asked();
    await FirstMatePayrollCore.perform(async () => { dispatchEvent(new Event('fm:payroll:updated')); return true; }, { data });
    echo();
    await wait(500);
    const own = asked() - before;
    // What somebody else changed is read at once.
    await wait(1200); echo(); await wait(300);
    watch.stop();
    return [own, asked() - before - own];
  });
  assert.deepEqual(reads, [1, 1]);
  await close();
}));
