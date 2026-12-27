import test from 'node:test';
import assert from 'node:assert/strict';
import { SIZES, at, called, callsOf, openApp, shoot, show, tabs, withBrowser } from './helpers/payroll-app.mjs';

// Payroll's Timesheets: a manager's week and list, fixing, rejecting and approving shifts, end times nobody settled,
// and what someone with only the time clock sees. The page and its data are helpers/payroll-app.mjs; the Timesheets app
// alone is crew-timesheets-browser.test.mjs. Screenshots: output/payroll-ui/.

const person = (page, id) => page.locator(`[data-dg-row="${id}"]`);
const beside = (page) => page.locator('aside[role="dialog"]');
/** One shift in the panel: its line, and what it opens to. */
const shift = (page, id) => beside(page).getByRole('listitem').filter({ has:page.locator(`[data-ts-act="toggle"][data-id="${id}"]`) });
const inShift = (page, act, id) => beside(page).locator(`[data-ts-act="${act}"][data-id="${id}"]`);
const closeBeside = async (page) => { await beside(page).locator('[data-sp-close]').click(); await beside(page).waitFor({ state:'detached' }); };
/** Whichever Approve shows: in the tools, or at the foot on a phone. */
const approveAll = (page, count) => page.getByRole('button', { name:`Approve ${count}`, exact:true }).and(page.locator('[data-ts-act="approve-all"]')).filter({ visible:true });
const decisions = async (page) => (await callsOf(page, 'payroll.timesheet.clockOutDecide')).length;

test('payroll timesheets: a manager reads a week, fixes, rejects and approves it', () => withBrowser(async (browser) => {
  for (const [suffix, viewport] of SIZES) {
    const { page, errors, close } = await openApp(browser, 'manager', viewport), phone = suffix === 'phone';
    await show(page, 'timesheets');
    await person(page, 'ana').waitFor();
    assert.equal(await page.locator('[data-dg-row]').count(), 2, 'a line for each person');
    // Hours that count: not the rejected shift, not the one still running.
    assert.match(await person(page, 'ana').innerText(), /18h/);
    assert.match(await person(page, 'ben').innerText(), /10h/);
    // One still waits in the week before, and it is not among these.
    await page.getByRole('button', { name:'The week before: 1 to approve' }).waitFor();
    await approveAll(page, 2).waitFor();
    await shoot(page, `timesheets-${suffix}`);

    // A person's week beside it: how far from the job they clocked in, and why one was rejected.
    await person(page, 'ben').click();
    await inShift(page, 'toggle', 's2').click();
    await shift(page, 's2').getByText('0.8 mi').waitFor();
    await inShift(page, 'toggle', 's4').click();
    await shift(page, 's4').getByText('Clocked in from home').waitFor();
    await inShift(page, 'toggle', 's6').click();
    await shift(page, 's6').getByText('Corrected').waitFor();
    await shoot(page, `timesheets-person-${suffix}`);
    await closeBeside(page);

    // A fix is written against the shift as it was read, and changes only what was typed.
    await person(page, 'ana').click();
    await inShift(page, 'toggle', 's1').click();
    await shift(page, 's1').getByRole('button', { name:'Fix', exact:true }).click();
    const pause = beside(page).locator('[data-ts-field="break"][data-id="s1"]');
    assert.equal(await pause.inputValue(), '30');
    await pause.fill('45');
    await inShift(page, 'save', 's1').click();
    await called(page, 'payroll.timesheet.correct', { break_seconds:2700, expected_revision:2, clocked_in_at:at(-1, 7), clocked_out_at:at(-1, 16) }, 's1');
    await shift(page, 's1').getByText('8h 15m').waitFor();
    // Rejecting says why, or nothing is sent.
    await shift(page, 's1').getByRole('button', { name:'Reject', exact:true }).click();
    await inShift(page, 'reject-now', 's1').click();
    await page.waitForFunction(() => toasts.some((toast) => /Say why/.test(toast[0])));
    assert.deepEqual(await callsOf(page, 'payroll.timesheet.reject'), []);
    if (!phone) {
      await beside(page).locator('[data-ts-field="why"][data-id="s1"]').fill('That was a day off');
      await inShift(page, 'reject-now', 's1').click();
      await called(page, 'payroll.timesheet.reject', { manager_note:'That was a day off', expected_revision:3 }, 's1');
      await shift(page, 's1').locator('[data-fm-tooltip="Rejected"]').waitFor({ state:'attached' });
      await shift(page, 's1').getByText('That was a day off').waitFor();
      // One that was rejected by mistake is approved by itself.
      await inShift(page, 'approve', 's1').click();
      await called(page, 'payroll.timesheet.approve', { expected_revision:4 }, 's1');
    }
    await closeBeside(page);

    // Approve takes everything that waits this week and nothing else.
    await approveAll(page, phone ? 2 : 1).click();
    await page.waitForFunction(() => calls.filter((call) => call.action === 'payroll.timesheet.approve').length === 2);
    assert.deepEqual((await callsOf(page, 'payroll.timesheet.approve')).map((call) => call.target.id).sort(), ['s1', 's2']);
    // Hours are paid from here on: those people's earnings are worked out again.
    await called(page, 'payroll.earnings.refresh');

    // The same week as a list of shifts: all six.
    await page.locator('[data-ts-layout="list"]').click();
    await person(page, 's1').waitFor();
    assert.deepEqual((await page.locator('[data-dg-row]').evaluateAll((rows) => rows.map((row) => row.dataset.dgRow))).sort(), ['s1', 's2', 's3', 's4', 's5', 's6']);
    await shoot(page, `timesheets-list-${suffix}`);

    // The week before, and back.
    await page.locator('[data-ts-act="prev"]').click();
    await person(page, 's0').waitFor();
    assert.equal(await page.evaluate(() => window.Portal.navigation.read().payrollWeek), '2026-12-07');
    await approveAll(page, 1).waitFor();
    await page.locator(`[data-ts-act="${phone ? 'next' : 'now'}"]`).click(); // a phone has no room for This week
    await person(page, 's5').waitFor();
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('payroll timesheets: a shift someone else changed is not written over, and says so', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, 'manager', { width:1440, height:900 });
  await show(page, 'timesheets');
  await person(page, 'ben').click();
  await page.evaluate(() => { data.timesheets.find((row) => row.id === 's2').revision = 9; });
  await approveAll(page, 2).click();
  await page.waitForFunction(() => toasts.some((toast) => /changed by someone else/.test(`${toast[0]} ${toast[1]}`) && toast[2] === false));
  assert.equal(await page.evaluate(() => data.timesheets.find((row) => row.id === 's2').approval_status), 'pending');
  assert.equal(await page.evaluate(() => data.timesheets.find((row) => row.id === 's1').approval_status), 'approved', 'the others are');
  await approveAll(page, 1).waitFor();
  assert.deepEqual(errors, []);
  await close();
}));

// Forgotten clock-outs (docs/architecture/time-clock-edge-cases.md): a claimed stop time and an automatic clock-out can
// not be approved with the week and are settled with clockOutDecide, in the shift itself.
test('payroll timesheets: an end time is settled before a shift can be approved', () => withBrowser(async (browser) => {
  const adjust = (data) => {
    const s1 = data.timesheets.find((row) => row.id === 's1'), s2 = data.timesheets.find((row) => row.id === 's2');
    Object.assign(s1, { approval_status:'clock_out_review', overnight:true, clock_out_review:{ status:'open', reason:'claimed', recorded_out_at:s1.clocked_out_at, claimed_out_at:at(-1, 11), claimed_note:'Left the job, forgot', evidence:{ result:'no_data', reason:'tracking_off' } } });
    Object.assign(s2, { approval_status:'clock_out_review', clock_out_review:{ status:'open', reason:'auto_closed', auto_closed:true, auto_clock_out_hours:16, recorded_out_at:s2.clocked_out_at, claimed_out_at:'' } });
  };
  for (const [suffix, viewport] of SIZES) {
    const { page, errors, close } = await openApp(browser, 'manager', viewport, { adjust });
    await show(page, 'timesheets');
    await person(page, 'ana').waitFor();
    assert.equal(await page.locator('[data-ts-act="approve-all"]').filter({ hasText:/\d/ }).count(), 0, 'neither can be approved while its end is open');
    const next = page.getByRole('button', { name:'End times to decide' });
    assert.match(await next.innerText(), /2/);
    assert.match(await person(page, 'ana').innerText(), /9h 30/, 'hours nobody settled are not counted');

    await next.click();
    await beside(page).locator('[data-ts-claim="claimed"]').waitFor();
    const first = shift(page, 's1');
    assert.match(await first.innerText(), /They said\s+11:00 AM[\s\S]*Clock said\s+4:00 PM[\s\S]*Left the job, forgot/);
    assert.equal(await beside(page).getByRole('button', { name:/^(Approve|Fix)/ }).count(), 0, 'nor by itself, nor changed another way');
    await shoot(page, `timesheets-end-time-${suffix}`);
    await first.locator('[data-ts-claim="claimed"]').click();
    await called(page, 'payroll.timesheet.clockOutDecide', { decision:'approve', expected_revision:2 }, 's1');
    await first.locator('[data-ts-claim]').first().waitFor({ state:'detached' });
    await closeBeside(page);
    // Settled, it waits for approval like any other.
    await approveAll(page, 1).waitFor();

    // The clock closed the other by itself: there is no time to take, and keeping the clock's needs a reason.
    await next.click();
    const second = shift(page, 's2');
    await second.locator('[data-ts-claim="keep"]').waitFor();
    assert.match(await second.locator('[data-ts-claim="keep"]').getAttribute('data-fm-tooltip'), /16 hours after they clocked in/);
    assert.equal(await second.locator('[data-ts-claim="claimed"]').count(), 0, 'nobody said when they stopped');
    await second.locator('[data-ts-claim="keep"]').click();
    await second.getByRole('button', { name:'Keep 3:00 PM' }).click();
    await page.waitForFunction(() => toasts.some((toast) => /Say why/.test(toast[0])));
    assert.equal(await decisions(page), 1, 'nothing is sent without it');
    await second.locator('[data-ts-claim-field="note"]').first().fill('Was on site until then');
    await second.getByRole('button', { name:'Keep 3:00 PM' }).click();
    await called(page, 'payroll.timesheet.clockOutDecide', { decision:'reject', note:'Was on site until then', expected_revision:2 }, 's2');
    await next.waitFor({ state:'detached' });
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('payroll timesheets: someone with only the time clock sees their own weeks and changes nothing', () => withBrowser(async (browser) => {
  for (const [suffix, viewport] of SIZES) {
    const { page, errors, close } = await openApp(browser, 'crew', viewport);
    assert.deepEqual(await tabs(page), ['Timesheets', 'My pay']);
    await show(page, 'timesheets');
    await page.locator('[data-dg-row]').first().waitFor();
    assert.equal(await page.locator('[data-dg-row]').count(), 1, 'one line for each of their weeks');
    await page.locator('[data-dg-row]').first().click();
    await inShift(page, 'toggle', 's1').waitFor();
    assert.deepEqual((await beside(page).locator('[data-ts-act="toggle"]').evaluateAll((rows) => rows.map((row) => row.dataset.id))).sort(), ['s1', 's3', 's5'], 'their own shifts only');
    await inShift(page, 'toggle', 's1').click();
    await shift(page, 's1').getByText('22 Oak Rd').waitFor();
    assert.equal(await page.locator('[data-ts-act="approve"], [data-ts-act="approve-all"], [data-ts-act="fix"], [data-ts-act="reject"], [data-ts-act="paid"], [data-ts-search], [data-ts-layout]').count(), 0, 'no manager controls');
    assert.doesNotMatch(await page.locator('main').innerText(), /Ben Carter/);
    await shoot(page, `my-timesheets-${suffix}`);
    assert.equal(await page.evaluate(() => calls.some((call) => ['payroll.timesheets.list', 'payroll.dashboard.read'].includes(call.action)) || reads.some((ref) => ref.export === 'timesheet_pay')), false, 'never asks for everyone\u2019s data');
    assert.deepEqual(errors, []);
    await close();
  }
}));
