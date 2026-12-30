import test from 'node:test';
import assert from 'node:assert/strict';
import { SIZES, called, callsOf, choose, closePanel, currentTab, openApp, panel, shoot, show, submit, tabs, withBrowser } from './helpers/payroll-app.mjs';

// The Payroll app (libraries/apps/payroll): its tabs and links, and a pay run from coming to paid. Everything runs at
// desktop width and at 390px, where a pay run opens over the list of them. People and what needs a person are in
// payroll-app-people-browser.test.mjs, hours in payroll-app-timesheets-browser.test.mjs, who sees what in
// payroll-app-access-browser.test.mjs; the page they share is helpers/payroll-app.mjs. Screenshots: output/payroll-ui/.

const run = (page) => page.getByRole('region', { name:'Pay run', exact:true });
const listed = (page) => page.getByRole('navigation', { name:'Pay runs', exact:true });
const openRun = async (page, id) => { const back = run(page).getByRole('button', { name:'Pay runs', exact:true }); if (await back.isVisible()) await back.click(); await listed(page).locator(`[data-run="${id}"]`).click(); };
const row = (page, name) => run(page).getByRole('row', { name:new RegExp(`^${name}`) });
/** The button that takes a step, by what it does: draft, approve (it yourself), accept or reject (you were asked), run (submitted), paid, rest. */
const does = (page, act) => run(page).locator(`[data-do="${act}"]`);
// The next step takes no press within 0.8 s of the last one: a double click is one step.
const press = async (page, id) => { await does(page, id).waitFor(); await page.waitForTimeout(850); await does(page, id).click(); };
/** The step after the one just pressed, pressed on purpose: a second press within 0.8 s is an impatient one and is not taken. */
const next = async (page, act) => { await does(page, act).waitFor(); await page.waitForTimeout(850); await does(page, act).click(); };
const step = (page) => run(page).locator('[data-step][aria-current="step"]');
const WEEKLY = 'weekly~2026-12-18', MONTHLY = 'monthly~2026-12-31', PAID = 'weekly~2026-12-11';

test('payroll app: every pay run, coming and past, and who is in the next one', () => withBrowser(async (browser) => {
  for (const [suffix, viewport] of SIZES) {
    const { page, errors, close } = await openApp(browser, 'manager', viewport), phone = suffix === 'phone';
    assert.deepEqual(await tabs(page), ['Pay runs', 'People', 'Timesheets', 'My pay']);
    assert.equal(await page.locator('h1').count(), 1, 'one header');
    assert.equal(await currentTab(page), 'Pay runs');

    // Coming ones and past ones in one list by date, newest first; a pay date with nobody to pay is left out.
    await listed(page).locator(`[data-run="${WEEKLY}"]`).waitFor();
    assert.deepEqual(await listed(page).locator('[data-run]').evaluateAll((rows) => rows.map((entry) => entry.dataset.run)), [MONTHLY, WEEKLY, PAID, 'weekly~2026-12-04']);
    assert.match(await listed(page).innerText(), /Dec 18[\s\S]*Today[\s\S]*Dec 11/);
    assert.match(await listed(page).locator(`[data-run="${MONTHLY}"]`).innerText(), /Waiting for you/);
    assert.match(await listed(page).innerText(), /Next 30 days\s+\$13,075\.00/, 'what is earned for both, never what is only projected');
    await shoot(page, `pay-runs-${suffix}`);

    // An undrafted pay run: who is in it and what each is paid, with what was paid outside a run taken off.
    if (phone) await openRun(page, WEEKLY); // beside the list it is open from the start: the next one not paid
    await row(page, 'Ana Lopez').waitFor();
    const text = await run(page).innerText();
    assert.match(text, /Fri, Dec 18/); assert.match(text, /\$9,525\.00/); assert.match(text, /\+\$1,800 projected/);
    assert.match(text, /Employees[\s\S]*Ana Lopez[\s\S]*Ben Carter[\s\S]*Contractors[\s\S]*Dev Patel[\s\S]*Summit Roofing LLC/);
    assert.match(await row(page, 'Ana Lopez').innerText(), phone ? /\u2212\u2060?\$200[\s\S]*\$1,045\.00/ : /\$1,200\.00[\s\S]*\$45\.00[\s\S]*\u2212\$200\.00[\s\S]*\$1,045\.00/);
    if (!phone) {
      assert.equal(await run(page).getByRole('cell').filter({ hasText:/^\$1,045\.00$/ }).evaluate((cell) => getComputedStyle(cell).textAlign), 'right');
      // Its totals row adds up what the rows say.
      assert.match(await run(page).getByRole('row').last().innerText(), /3 people, 1 company[\s\S]*\$9,525\.00/);
      // Money sorts by money: the most is paid to the company first, within its part.
      await run(page).getByRole('button', { name:'To pay' }).click();
      assert.deepEqual(await run(page).locator('[data-dg-row]').evaluateAll((rows) => rows.map((entry) => entry.dataset.dgRow.split(':')[1])), ['ben', 'ana', 'summit', 'dev']);
    }
    await shoot(page, `pay-run-preview-${suffix}`);

    // Drafting fixes who is in it, once; what could not be worked out is said, not paid as zero.
    await press(page, 'draft');
    await called(page, 'payroll.batch.create', { schedule_id:'weekly', pay_date:'2026-12-18' });
    await does(page, 'approve').waitFor();
    assert.equal((await callsOf(page, 'payroll.batch.create')).length, 1);
    await page.waitForFunction(() => toasts.some((toast) => /could not be worked out/.test(toast[0]) && /not paid as zero/.test(toast[1])));
    assert.equal(await page.locator(`nav [data-run="${WEEKLY}"]`).count(), 1, 'the same row, drafted'); // on a phone the list is under it

    // A paid one: when and how, and what its reimbursements were for.
    await openRun(page, PAID);
    await row(page, 'Ana Lopez').waitFor();
    assert.equal(await run(page).locator('[data-do]').count(), 0, 'nothing is left to do to it');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-dg-row] [data-fm-tooltip]')].some((node) => /GUSTO-4471/.test(node.dataset.fmTooltip)));
    if (!phone) await page.waitForFunction(() => [...document.querySelectorAll('[data-dg-row] [data-fm-tooltip]')].some((node) => /shingles run \$62\.00/.test(node.dataset.fmTooltip)));
    await shoot(page, `history-${suffix}`);
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('payroll app: a pay run waiting for its approvers is approved, exported, submitted and paid', () => withBrowser(async (browser) => {
  for (const [suffix, viewport] of SIZES) {
    const { page, errors, close } = await openApp(browser, 'manager', viewport);
    await openRun(page, MONTHLY);
    await does(page, 'reject').waitFor();
    assert.equal(await step(page).innerText(), 'Approve');
    assert.match(await step(page).getAttribute('data-fm-tooltip'), /Waiting for Olive Owner\./, 'who it waits for, by name');
    // Who did what: one approved, one is still asked.
    await run(page).getByRole('button', { name:/Who did what/ }).click();
    const story = page.getByRole('dialog', { name:'Who did what' });
    assert.match(await story.innerText(), /Olive Owner asked for approval[\s\S]*Waiting for Olive Owner[\s\S]*Maria Chen approved it/);
    await shoot(page, `pay-run-approval-${suffix}`);
    await page.keyboard.press('Escape');
    await story.waitFor({ state:'detached' });

    // The last approval makes it final.
    await press(page, 'accept');
    await called(page, 'payroll.batch.decide', { decision:'approve' }, 'run_monthly');
    await called(page, 'payroll.batch.action', { action:'finalize' }, 'run_monthly');
    await does(page, 'run').waitFor();

    // Its files are in Export, asked for this pay run.
    await run(page).getByRole('button', { name:'More', exact:true }).click();
    await choose(page, 'Export');
    const files = panel(page, 'Export');
    await files.locator('[data-section="run-files"]').getByText('Thu, Dec 31').waitFor();
    await shoot(page, `pay-run-export-${suffix}`);
    await files.getByRole('button', { name:'Download Gusto: employees as CSV' }).click();
    await called(page, 'payroll.artifact.generate', { type:'gusto_employees', batch_id:'run_monthly', format:'csv' });
    await closePanel(page);

    await press(page, 'run');
    await called(page, 'payroll.batch.action', { action:'run' }, 'run_monthly');
    await next(page, 'paid');
    await page.getByRole('textbox', { name:/Payment reference/ }).fill('GUSTO-5000');
    await submit(page, 'Mark paid');
    await called(page, 'payroll.batch.action', { action:'paid', payment_reference:'GUSTO-5000' }, 'run_monthly');
    await run(page).locator('[data-do]').first().waitFor({ state:'detached' });
    assert.equal(await step(page).count(), 0, 'every step is taken');
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('payroll app: a draft is approved by yourself or by who you ask, reopened, worked out again and voided', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, 'manager', { width:1440, height:900 });
  const more = async (name) => { await run(page).getByRole('button', { name:'More', exact:true }).click(); await choose(page, name); };
  await press(page, 'draft');
  await next(page, 'approve');
  await does(page, 'run').waitFor();
  assert.deepEqual((await callsOf(page, 'payroll.batch.action')).map((call) => call.input.action), ['submit_approval', 'approve', 'finalize'], 'approving it yourself is all three');
  assert.deepEqual((await callsOf(page, 'payroll.batch.action'))[0].input.approvers, [{ user_id:'owner' }]);

  await more('Reopen');
  await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name:'Reopen', exact:true }).click();
  await called(page, 'payroll.batch.action', { action:'reopen' });
  await does(page, 'approve').waitFor();

  await more('Ask someone to approve');
  await page.getByRole('button', { name:'Maria Chen' }).click();
  await submit(page, 'Ask');
  await called(page, 'payroll.batch.action', { action:'submit_approval', approvers:[{ user_id:'maria' }] });
  await run(page).getByText('Waiting for Maria Chen', { exact:true }).waitFor();
  assert.equal(await run(page).locator('[data-do="approve"], [data-do="accept"]').count(), 0, 'only who was asked approves it');

  // Nothing is entered or paid by a step the server refuses: the run goes back to where it was, and says why.
  await more('Reopen');
  await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name:'Reopen', exact:true }).click();
  await does(page, 'approve').waitFor();
  await page.evaluate(() => { refuse['payroll.batch.action'] = 'Payroll is locked.'; });
  await press(page, 'approve');
  await page.waitForFunction(() => toasts.some((toast) => toast[1] === 'Payroll is locked.' && toast[2] === false));
  await does(page, 'approve').waitFor();
  assert.equal(await does(page, 'run').count(), 0);
  await page.evaluate(() => { refuse = {}; });

  await more('Work out again');
  await called(page, 'payroll.earnings.refresh');
  await page.waitForFunction(() => calls.some((call) => call.input.action === 'reopen' && call.input.note === 'Worked out again'));
  await more('Void');
  await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name:'Void', exact:true }).click();
  await called(page, 'payroll.batch.action', { action:'void' });
  await run(page).getByText('Voided', { exact:true }).waitFor();
  assert.deepEqual(errors, []);
  await close();
}));

test('payroll app: the next step pressed while the last one is being saved is taken when it is', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, 'manager', { width:1440, height:900 });
  await page.evaluate(() => { const send = PlatformAPI.publication.invoke; PlatformAPI.publication.invoke = async (...args) => { if (args[1] === 'payroll.batch.create') await new Promise((done) => setTimeout(done, 2500)); return send(...args); }; });
  await press(page, 'draft');
  await does(page, 'approve').waitFor();
  await page.waitForTimeout(900);
  const at = await does(page, 'approve').boundingBox();
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  assert.equal(await run(page).locator('[aria-busy="true"]').count(), 1, 'the draft is still being saved');
  await does(page, 'run').waitFor();
  assert.deepEqual((await callsOf(page, 'payroll.batch.action')).map((call) => call.input.action), ['submit_approval', 'approve', 'finalize'], 'once');
  assert.deepEqual(errors, []);
  await close();
}));

test('payroll app: with approval turned off a pay run goes draft, submitted, paid, and the setting saves', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, 'manager', { width:1440, height:900 }, { adjust(data){ data.approvalRequired = false; } });
  await press(page, 'draft');
  await does(page, 'run').waitFor();
  assert.deepEqual(await run(page).locator('[data-step]').evaluateAll((steps) => steps.map((entry) => entry.dataset.step)), ['draft', 'enter', 'paid'], 'no approval step');
  assert.match(await step(page).getAttribute('data-fm-tooltip'), /^Export it, /);
  await shoot(page, 'pay-run-no-approval-desktop');
  await next(page, 'run');
  await run(page).getByRole('button', { name:'Mark Ana Lopez paid' }).click();
  await submit(page, 'Mark paid');
  await called(page, 'payroll.batch.item.update', { item_id:'new_ana', status:'paid' }, 'run_new');
  await does(page, 'rest').waitFor();
  assert.equal(await run(page).getByRole('button', { name:'Mark Ana Lopez paid' }).count(), 0);
  assert.deepEqual((await callsOf(page, 'payroll.batch.action')).map((call) => call.input.action), ['run'], 'never sent for approval');

  // The setting itself. Settings is the header's gear, not a tab: it opens the shared settings window over the view (GP-619).
  const settings = page.getByRole('dialog', { name:'Payroll settings' });
  assert.equal(await page.locator('[data-app-header] [data-payroll-view="settings"]').count(), 0, 'Settings is not a Payroll tab');
  await page.locator('[data-app-header]').getByRole('button', { name:'Payroll settings' }).click();
  await settings.locator('[data-pay-section="days"]').click();
  const toggle = settings.locator('[data-approval-required]');
  await toggle.waitFor({ state:'attached' });
  assert.equal(await toggle.isChecked(), false);
  await toggle.check({ force:true });
  await called(page, 'payroll.settings.save', { approval_required:true, expected_revision:1 });
  await shoot(page, 'settings-approval-desktop');
  await page.keyboard.press('Escape');
  await settings.waitFor({ state:'detached' });
  assert.equal(await currentTab(page), 'Pay runs', 'closing the window leaves the view it opened over');
  assert.deepEqual(errors, []);
  await close();
}));

test('payroll app: links from before open the same things, and Back finds them', () => withBrowser(async (browser) => {
  for (const [suffix, viewport] of SIZES) {
    const { page, errors, close } = await openApp(browser, 'manager', viewport);
    const go = (route) => page.evaluate((next) => window.Portal.navigation.navigate({ tab:'payroll', ...next }), route), where = () => page.evaluate(() => window.Portal.navigation.read());
    await listed(page).locator(`[data-run="${WEEKLY}"]`).waitFor({ state:'attached' });
    // Review is what needs a person, over Pay runs.
    await go({ payrollView:'review' });
    await panel(page, 'Needs attention').waitFor();
    assert.equal(await currentTab(page), 'Pay runs');
    await closePanel(page);
    // Approvals opens what waits for you, Past the last one, Reports the files.
    if (suffix === 'desktop') {
      await go({ payrollView:'approvals' });
      await run(page).getByText('Thu, Dec 31').waitFor();
      await go({ payrollView:'history' });
      await run(page).getByText('Fri, Dec 11').waitFor();
    }
    await go({ payrollView:'exports' });
    const files = panel(page, 'Export').locator('[data-section="reports"]');
    await files.waitFor();
    assert.equal(await files.getByRole('listitem').count(), 4, 'pay run files are the pay run\u2019s, not here');
    await shoot(page, `reports-${suffix}`);
    await files.getByRole('button', { name:'Download Commission report as PDF' }).click();
    await called(page, 'payroll.artifact.generate', { type:'commissions', from:'2026-11-16', through:'2026-12-16', format:'pdf' });
    await closePanel(page);
    // Settings opens its window over Pay runs, and the route names Pay runs again, so Back does not open it twice.
    // A link says what to open there (settingsEntity): a place, or one thing.
    await go({ payrollView:'settings', settingsEntity:'days' });
    const settings = page.getByRole('dialog', { name:'Payroll settings' });
    await settings.locator('[data-select-schedule]').first().waitFor();
    assert.equal((await where()).payrollView, 'upcoming');
    assert.equal(await settings.locator('[data-approval-required]').isChecked(), true, 'approval is on unless turned off');
    assert.equal(await settings.getByRole('heading', { name:'Payroll settings' }).count(), 1, 'Settings inside Payroll has no second header');
    await shoot(page, `settings-${suffix}`);
    await page.keyboard.press('Escape');
    await settings.waitFor({ state:'detached' });
    assert.equal(await listed(page).count() + await run(page).count() > 0, true, 'Pay runs stays under the window');

    // A pay run is a place: opening one changes the route, and a link to one opens it, drafted or not.
    await openRun(page, MONTHLY);
    assert.equal((await where()).payrollRun, 'run_monthly');
    await go({ payrollView:'upcoming', payrollRun:WEEKLY });
    await run(page).getByText('Fri, Dec 18').waitFor();
    // One that is not there is said, and let go of.
    await go({ payrollRun:'run_gone' });
    await page.waitForFunction(() => toasts.some((toast) => /could not be found/.test(toast[0])));
    assert.equal((await where()).payrollRun, undefined);
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('payroll app: coming pay runs that cannot be read say so, and past ones stay', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, 'manager', { width:1440, height:900 });
  await row(page, 'Ana Lopez').waitFor();
  await page.evaluate(() => { refuse['payroll.dashboard.read'] = 'Try later.'; window.dispatchEvent(new Event('fm:payroll:updated')); });
  await listed(page).getByRole('alert').getByText('Coming pay runs could not be loaded.').waitFor();
  assert.equal(await listed(page).locator(`[data-run="${PAID}"]`).count(), 1);
  await page.evaluate(() => { refuse = {}; });
  await listed(page).getByRole('button', { name:'Try again' }).click();
  await listed(page).getByRole('alert').waitFor({ state:'detached' });
  assert.deepEqual(errors, []);
  await close();
}));
