import test from 'node:test';
import assert from 'node:assert/strict';
import { called, day, panel, row, shoot, withBrowser } from './helpers/finance-app.mjs';
import { openOut, receipt } from './helpers/finance-money-out.mjs';

// The panels of money going out (libraries/apps/finance/records-out.js): a receipt with its picture, a bill, an expense.
// Their forms: finance-money-out-forms-browser.test.mjs.

const field = (page, name) => panel(page).locator(`[data-f="${name}"] input`).first();
const chip = (page, name) => panel(page).locator('[data-cost]', { hasText:name });
const title = (page) => panel(page).locator('.fmf-head strong');
const isOpen = (page, id) => page.waitForFunction((wanted) => window.routes.at(-1)?.financeRecord === wanted, id);

test('a receipt: what was read is corrected in place, accepted, and the next one comes', () => withBrowser(async (browser) => {
  for (const size of ['desktop', 'phone']) {
    const { page, data, errors, close } = await openOut(browser, { size, route:{ financeList:'receipts', financeRecord:'receipt:rct_1' } });
    await field(page, 'total').waitFor();
    assert.equal(await field(page, 'total').inputValue(), '231.80');
    assert.equal(await field(page, 'project').inputValue(), '14 Maple St');
    assert.equal(await chip(page, 'Materials').getAttribute('aria-pressed'), 'true', 'what the server suggested is chosen');
    await panel(page).getByText('1 of 4').waitFor();

    await field(page, 'vendor').fill('Home Depot #4417');
    await field(page, 'total').fill('230.5');
    await field(page, 'vendor').focus();
    await called(data, 'PATCH payments:receipts/rct_1', { total_cents:23050 });
    assert.equal(await field(page, 'total').inputValue(), '230.50');
    // The list beside it says the same, without being asked.
    if (size === 'desktop') await row(page, 'receipt:rct_1').getByText('$230.50').waitFor();

    await panel(page).locator('[data-run="review"]').click();
    assert.deepEqual((await called(data, 'POST payments:receipts/rct_1/apply')).body, { target_keys:['expense_category:material_order'], accepted_suggestion:true });
    await isOpen(page, 'receipt:rct_2');
    await panel(page).getByText('1 of 3').waitFor();
    assert.equal(await field(page, 'vendor').inputValue(), 'Shell');

    // It has no project: said at the field, and the place it names is offered.
    await panel(page).locator('[data-run="review"]').click();
    await panel(page).getByText('Choose the project').waitFor();
    await panel(page).getByText('Choose what it was for').waitFor();
    await panel(page).locator('.fmr-offer').click();
    await called(data, 'POST payments:receipts/rct_2/project', { project_id:'prj_elm' });
    await page.waitForFunction(() => document.querySelector('[data-cost="expense_category:material_order"]')?.getAttribute('aria-pressed') === 'true');
    await chip(page, 'Materials').click();
    await chip(page, 'Disposal').click();
    await panel(page).locator('[data-run="review"]').click();
    assert.deepEqual((await called(data, 'POST payments:receipts/rct_2/apply')).body, { target_keys:['expense_category:disposal'], accepted_suggestion:false });
    await isOpen(page, 'receipt:rct_3');
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('a receipt that waits: from one to the next by button and key, and the last one closes the panel', () => withBrowser(async (browser) => {
  const { page, data, errors, close } = await openOut(browser, { route:{ financeList:'receipts', financeRecord:'receipt:rct_1' }, adjust(data){ data.receipts.splice(2); data.records = data.records.filter((one) => !['receipt:rct_3', 'receipt:rct_4'].includes(one.id)); } });
  await panel(page).getByText('1 of 2').waitFor();
  await chip(page, 'Fuel').or(panel(page).locator('[data-more-costs]')).first().click();
  await page.getByRole('menuitemcheckbox', { name:'Fuel' }).click();
  await page.keyboard.press('Escape');
  assert.equal(await chip(page, 'Fuel').getAttribute('aria-pressed'), 'true');
  await panel(page).locator('[data-step="1"]').click();
  await isOpen(page, 'receipt:rct_2');
  await panel(page).getByText('2 of 2').waitFor();
  await page.keyboard.press('ArrowLeft');
  await isOpen(page, 'receipt:rct_1');
  await panel(page).getByText('1 of 2').waitFor();
  assert.equal(await chip(page, 'Fuel').getAttribute('aria-pressed'), 'true', 'what was chosen is still chosen');
  for (const id of ['rct_1', 'rct_2']) { await isOpen(page, `receipt:${id}`); await panel(page).locator('[data-more]').last().click(); await page.getByRole('menuitem', { name:'Void' }).click(); await page.locator('[data-confirm="yes"]').click(); await called(data, `DELETE payments:receipts/${id}`); }
  await page.locator('aside[role="dialog"]').waitFor({ state:'detached' });
  assert.deepEqual(errors, []);
  await close();
}));

test('a correction the server refuses stays in the field with the reason, and accepting says what is wrong', () => withBrowser(async (browser) => {
  const { page, data, errors, close } = await openOut(browser, { route:{ financeRecord:'receipt:rct_1' } });
  await field(page, 'total').waitFor();
  data.refuse['PATCH payments:receipts/rct_1'] = 'This receipt is locked.';
  await field(page, 'vendor').fill('Depot');
  await field(page, 'total').focus();
  await panel(page).getByText('This receipt is locked.').waitFor();
  assert.equal(await field(page, 'vendor').inputValue(), 'Depot');
  delete data.refuse['PATCH payments:receipts/rct_1'];
  data.refuse['POST payments:receipts/rct_1/apply'] = 'The project is closed.';
  await field(page, 'vendor').fill('Home Depot');
  await panel(page).locator('[data-run="review"]').click();
  await panel(page).getByText('The project is closed.').waitFor();
  assert.equal(await page.evaluate(() => Portal.navigation.read().financeRecord), 'receipt:rct_1');
  assert.deepEqual(errors, []);
  await close();
}));

test('a receipt someone wants paid back: approve now or with the pay run, ask, decline', () => withBrowser(async (browser) => {
  for (const [act, sent] of [
    [async (page) => { await panel(page).locator('[data-run="reimburse_approve"]').click(); await page.getByRole('menuitem', { name:'With the next pay run' }).click(); }, { action:'approve', payment_timing:'next_payroll' }],
    [async (page) => { await panel(page).locator('[data-run="reimburse_ask"]').click(); await page.locator('.pp-form input').fill('Which job?'); await page.keyboard.press('Enter'); }, { action:'needs_clarification', note:'Which job?' }],
    [async (page) => { await panel(page).locator('[data-run="reimburse_decline"]').click(); await page.locator('.pp-form input').fill('Company card'); await page.keyboard.press('Enter'); }, { action:'reject', note:'Company card' }],
    [async (page, data) => { await panel(page).locator('[data-run="reimburse_approve"]').click(); await page.getByRole('menuitem', { name:'Now' }).click(); await called(data, 'POST payments:reimbursements/rct_3', { payment_timing:'off_cycle' }); await panel(page).locator('[data-run="reimburse_paid"]').click(); }, { action:'mark_paid' }]
  ]) {
    const { page, data, errors, close } = await openOut(browser, { route:{ financeRecord:'receipt:rct_3' } });
    await panel(page).getByText('Paid with my own card').waitFor();
    await act(page, data);
    await called(data, 'POST payments:reimbursements/rct_3', sent);
    await panel(page).locator('[data-run="reimburse_approve"]').waitFor({ state:'detached' });
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('the same cost twice is said, and the picture zooms, turns and moves', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openOut(browser, { route:{ financeRecord:'receipt:rct_4' } });
  await panel(page).getByText('Already entered: Bill SO-88214').waitFor();
  assert.equal(await chip(page, 'Shingles order').getAttribute('aria-pressed'), 'true', 'the order that costs exactly this is offered');
  await panel(page).getByText('PDF').waitFor();
  await page.evaluate(() => Portal.navigation.open({ ...Portal.navigation.read(), financeRecord:'receipt:rct_1' }));
  const image = panel(page).locator('.fmp-view img.in');
  await image.waitFor();
  const look = () => image.evaluate((node) => node.style.transform);
  const first = await look();
  await panel(page).getByRole('button', { name:'Zoom in' }).click();
  const zoomed = await look();
  assert.notEqual(zoomed, first);
  const box = await panel(page).locator('.fmp-view').boundingBox();
  await page.mouse.move(box.x + 200, box.y + 300); await page.mouse.down(); await page.mouse.move(box.x + 200, box.y + 200, { steps:4 }); await page.mouse.up();
  assert.notEqual(await look(), zoomed);
  await panel(page).getByRole('button', { name:'Rotate' }).click();
  assert.match(await look(), /rotate\(90deg\)/);
  await panel(page).locator('.fmp-view').focus();
  await page.keyboard.press('-');
  assert.deepEqual(errors, []);
  await close();
}));

test('a bill: pay part of it, take that back, add and remove a file, void', () => withBrowser(async (browser) => {
  const { page, data, errors, close } = await openOut(browser, { route:{ financeRecord:'bill:bill_2' } });
  await panel(page).locator('[data-run="pay"]').click();
  await panel(page).getByRole('button', { name:'Record $2,120.00' }).waitFor();
  await field(page, 'amount').fill('3000');
  await panel(page).locator('[data-submit]').click();
  await panel(page).getByText('Only $2,120.00 is owed').waitFor();
  await field(page, 'amount').fill('1000');
  await panel(page).getByRole('radio', { name:'Check' }).waitFor();
  await field(page, 'reference').fill('2231');
  await panel(page).getByRole('button', { name:'Record $1,000.00' }).click();
  const paid = await called(data, 'POST payments:bills/bill_2/payments');
  assert.deepEqual({ ...paid.body, request_id:'' }, { amount_cents:100000, method:'check', paid_date:day(0), reference:'2231', request_id:'' });
  assert.ok(paid.body.request_id);
  await panel(page).getByText('Check \u00b7 2231').waitFor();
  await panel(page).getByText('Part paid').waitFor();
  assert.equal(await panel(page).locator('[data-run="void"]').count(), 0, 'one with a payment cannot be voided');

  await panel(page).locator('[data-take-back]').click();
  await page.locator('[data-confirm="yes"]').click();
  await called(data, 'POST payments:bills/bill_2/payments/pd_1/void');
  await panel(page).getByText('Taken back').first().waitFor();

  const choosing = page.waitForEvent('filechooser');
  await panel(page).locator('[data-file-add]').click();
  await (await choosing).setFiles({ name:'crane.png', mimeType:'image/png', buffer:Buffer.from('89504e47', 'hex') });
  assert.deepEqual((await called(data, 'POST payments:bills/bill_2/attachments')).body, { file_name:'crane.png', content_type:'image/png', data_base64:'data:image/png;base64,iVBORw==' });
  assert.deepEqual(errors, []);
  await close();
}));

test('an expense moves to another project, and back out of one; voiding asks first', () => withBrowser(async (browser) => {
  const { page, data, errors, close } = await openOut(browser, { route:{ financeRecord:'expense:exp_1' } });
  await panel(page).locator('[data-run="move"]').click();
  await page.locator('.fmo-pop input').fill('oak');
  await page.getByRole('option', { name:/22 Oak Rd/ }).waitFor();
  await page.keyboard.press('Enter');
  await called(data, 'PATCH payments:expenses/exp_1', { project_id:'prj_oak' });
  await panel(page).getByRole('button', { name:'22 Oak Rd' }).waitFor();
  await panel(page).locator('[data-run="move"]').click();
  await page.getByRole('option', { name:'No project' }).click();
  await called(data, 'PATCH payments:expenses/exp_1', { project_id:'' });
  await panel(page).locator('[data-run="void"]').click();
  await page.locator('[data-confirm="no"]').click();
  assert.equal(data.calls.filter((call) => call.key.includes('/void')).length, 0);
  assert.deepEqual(errors, []);
  await close();
}));

test('someone who may only look has nothing to change', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openOut(browser, { who:'viewer', route:{ financeRecord:'receipt:rct_1' } });
  await panel(page).getByText('$231.80').first().waitFor();
  assert.equal(await panel(page).locator('[data-fields] input,[data-run],[data-file-add]').count(), 0);
  assert.deepEqual(errors, []);
  await close();
}));

test('every width, light and dark, a failed read and two hundred receipts', () => withBrowser(async (browser) => {
  for (const [width, dark] of [[300, false], [390, true], [760, false], [1180, true], [2000, false]]) {
    const { page, errors, close } = await openOut(browser, { size:{ width, height:900 }, dark, route:{ financeList:'receipts', financeRecord:'receipt:rct_3' }, adjust(data){ const more = Array.from({ length:200 }, (_, at) => receipt(`many_${at}`, { vendor:`Store ${at}`, cents:1000 + at, date:day(-10 - at % 60) })); data.receipts.push(...more); data.records.push(...more.map((one) => ({ ...data.records.find((entry) => entry.id === 'receipt:rct_2'), id:`receipt:${one.id}`, title:one.title, party:{ name:one.title }, amount_cents:one.total_cents, date:one.purchase_date }))); } });
    await panel(page).getByText('3 of 204').waitFor();
    await shoot(page, `out-receipt-${width}${dark ? '-dark' : ''}`);
    assert.ok(await panel(page).evaluate((node) => node.scrollWidth <= node.clientWidth + 1), `the panel fits ${width}`);
    assert.deepEqual(errors, []);
    await close();
  }
  const { page, data, close } = await openOut(browser);
  data.refuse['GET payments:receipts/rct_1'] = 'The receipt could not be read.';
  await page.evaluate(() => Portal.navigation.open({ ...Portal.navigation.read(), financeRecord:'receipt:rct_1' }));
  await panel(page).getByText('The receipt could not be read.').waitFor();
  delete data.refuse['GET payments:receipts/rct_1'];
  await panel(page).getByRole('button', { name:'Try again' }).click();
  await field(page, 'total').waitFor();
  await close();
}));
