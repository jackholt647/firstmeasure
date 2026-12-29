import test from 'node:test';
import assert from 'node:assert/strict';
import { called, day, panel, withBrowser } from './helpers/finance-app.mjs';
import { openOut } from './helpers/finance-money-out.mjs';

// The forms of money going out (libraries/apps/finance/forms-out.js): receipts, a bill, an expense. The panels, and
// paying a bill: finance-money-out-browser.test.mjs.

const field = (page, name) => panel(page).locator(`[data-f="${name}"] input`).first();
const chip = (page, name) => panel(page).locator('[data-cost]', { hasText:name });
const submit = (page) => panel(page).locator('[data-submit]');
const png = (name) => ({ name, mimeType:'image/png', buffer:Buffer.from('89504e47', 'hex') });
async function give(page, button, files){ const choosing = page.waitForEvent('filechooser'); await button.click(); await (await choosing).setFiles(files); }

test('a bill: what is missing is said at its field, a new vendor in place, filed under the order it pays for, its file with it', () => withBrowser(async (browser) => {
  for (const size of ['desktop', 'phone']) {
    const { page, data, errors, close } = await openOut(browser, { size, route:{ financeNew:'bill' } });
    await submit(page).click();
    await panel(page).getByText('Enter the amount').waitFor();
    await panel(page).getByText('Enter who it is from').waitFor();
    await field(page, 'amount').fill('4862');
    await panel(page).getByText('Enter the amount').waitFor({ state:'detached' });
    await field(page, 'vendor').fill('Hill Country Roofing Supply');
    await page.getByRole('option', { name:/Add Hill Country/ }).click();
    await field(page, 'project').fill('maple');
    await field(page, 'project').press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-f="project"] input').value === '14 Maple St');
    // The material order that costs exactly this is the answer already: the cost counts once.
    await page.waitForFunction(() => document.querySelector('[data-cost^="scope_resource_list"]')?.getAttribute('aria-pressed') === 'true');
    await field(page, 'due').fill(day(20)); await field(page, 'number').fill('HC-77');
    data.reads = [{ vendor:'Another name', cents:100 }];
    await give(page, panel(page).locator('[data-f="files"] button').first(), [png('bill.png')]);
    await called(data, 'POST payments:receipts');
    // Only what was still empty is filled in from the picture.
    assert.equal(await field(page, 'amount').inputValue(), '4,862.00'); assert.equal(await field(page, 'vendor').inputValue(), 'Hill Country Roofing Supply');
    data.refuse['POST payments:bills'] = 'The server is busy.';
    await submit(page).click();
    await panel(page).getByText('The server is busy.').waitFor();
    assert.equal(await field(page, 'number').inputValue(), 'HC-77', 'nothing typed is lost');
    delete data.refuse['POST payments:bills'];
    await submit(page).click();
    await page.waitForFunction(() => window.routes.at(-1)?.financeRecord === 'bill:bill_9');
    const tries = data.calls.filter((call) => call.key === 'POST payments:bills').map((call) => call.body);
    assert.equal(tries.length, 2); assert.equal(tries[0].request_id, tries[1].request_id, 'trying again is the same request');
    assert.deepEqual({ ...tries[1], request_id:'' }, { vendor:{ name:'Hill Country Roofing Supply' }, amount_cents:486200, category:'material_order', project_id:'prj_maple', expense_target_keys:['scope_resource_list:ml_shingles'], bill_number:'HC-77', bill_date:day(0), due_date:day(20), request_id:'' });
    await called(data, 'POST payments:bills/bill_9/attachments', { file_name:'bill.png' });
    await called(data, 'DELETE payments:receipts/up_1');
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('a bill fills itself in from its picture, and leaving it asks first', () => withBrowser(async (browser) => {
  const { page, data, errors, close } = await openOut(browser, { route:{ financeNew:'bill' } });
  await give(page, panel(page).locator('[data-f="files"] button').first(), [png('bill.png')]);
  await page.waitForFunction(() => document.querySelector('[data-f="amount"] input').value === '129.95');
  assert.equal(await field(page, 'vendor').inputValue(), 'Sherwin-Williams');
  await panel(page).locator('[data-sp-close]').first().click();
  await page.locator('[data-confirm="no"]').click();
  assert.equal(await field(page, 'amount').inputValue(), '129.95');
  await panel(page).locator('[data-sp-close]').first().click();
  await page.locator('[data-confirm="yes"]').click();
  await page.locator('aside[role="dialog"]').waitFor({ state:'detached' });
  await called(data, 'DELETE payments:receipts/up_1');
  assert.deepEqual(errors, []);
  await close();
}));

test('editing sends only what changed; what a payment locks says why', () => withBrowser(async (browser) => {
  const { page, data, errors, close } = await openOut(browser, { route:{ financeRecord:'bill:bill_2' } });
  await panel(page).locator('[data-run="edit"]').click();
  await page.waitForFunction(() => document.querySelector('[data-f="number"] input')?.value === '7781');
  assert.equal(await field(page, 'project').inputValue(), '22 Oak Rd');
  await field(page, 'number').fill('7781-B');
  await submit(page).click();
  assert.deepEqual((await called(data, 'PATCH payments:bills/bill_2')).body, { bill_number:'7781-B' });
  assert.deepEqual(errors, []);
  await close();
  const locked = await openOut(browser, { route:{ financeRecord:'bill:bill_2' }, adjust(data){ data.bills.bill_2.paid_cents = 1000; } });
  await panel(locked.page).locator('[data-run="edit"]').click();
  await field(locked.page, 'amount').waitFor();
  assert.equal(await field(locked.page, 'amount').isDisabled(), true); assert.equal(await field(locked.page, 'number').isDisabled(), false);
  await locked.close();
}));

test('an expense needs no project, and is edited in the same form', () => withBrowser(async (browser) => {
  const { page, data, errors, close } = await openOut(browser, { route:{ financeNew:'expense' } });
  await field(page, 'amount').fill('64.20');
  await field(page, 'vendor').fill('city');
  await page.getByRole('option', { name:/City Landfill/ }).click();
  await chip(page, 'Disposal').click();
  await submit(page).click();
  const { body } = await called(data, 'POST payments:expenses');
  assert.ok(body.request_id);
  assert.deepEqual({ ...body, request_id:'' }, { vendor:{ id:'v_dump', name:'City Landfill' }, amount_cents:6420, category:'disposal', expense_date:day(0), method:'card', request_id:'' });
  await page.waitForFunction(() => window.routes.at(-1)?.financeRecord === 'expense:exp_9');
  await panel(page).locator('[data-run="edit"]').click();
  await page.waitForFunction(() => document.querySelector('[data-f="amount"] input')?.value === '64.20');
  await field(page, 'amount').fill('70');
  await submit(page).click();
  assert.deepEqual((await called(data, 'PATCH payments:expenses/exp_9')).body, { amount_cents:7000 });
  assert.deepEqual(errors, []);
  await close();
}));

test('one receipt goes straight to its review; several are a list, a failed one is tried again', () => withBrowser(async (browser) => {
  const { page, data, errors, close, go } = await openOut(browser, { route:{ financeNew:'receipt' } });
  await give(page, panel(page).locator('[data-choose]'), [png('one.png')]);
  await page.waitForFunction(() => window.routes.at(-1)?.financeRecord === 'receipt:up_1');
  data.refuse['POST payments:receipts'] = 'The picture did not arrive.';
  await go({ financeRecord:'', financeNew:'receipt' });
  await give(page, panel(page).locator('[data-choose]'), [png('two.png'), png('three.png')]);
  await panel(page).getByText('The picture did not arrive.').nth(1).waitFor();
  delete data.refuse['POST payments:receipts'];
  for (let left = 2; left; left -= 1) { await panel(page).locator('[data-again]').first().click(); await page.waitForFunction((count) => document.querySelectorAll('[data-again]').length === count, left - 1); }
  await panel(page).getByText('Missing project').waitFor();
  await submit(page).click();
  await panel(page).getByText('Choose the project').waitFor();
  await field(page, 'project').fill('elm'); await field(page, 'project').press('Enter');
  await chip(page, 'Fuel').or(panel(page).locator('[data-shared] [data-more-costs]')).first().click();
  if (await page.getByRole('menuitemcheckbox', { name:'Fuel' }).count()) { await page.getByRole('menuitemcheckbox', { name:'Fuel' }).click(); await page.keyboard.press('Escape'); }
  await panel(page).getByRole('button', { name:'Accept 2' }).click();
  for (const id of ['up_2', 'up_3']) { await called(data, `POST payments:receipts/${id}/project`, { project_id:'prj_elm' }); assert.deepEqual((await called(data, `POST payments:receipts/${id}/apply`)).body.target_keys, ['expense_category:fuel']); }
  await page.locator('aside[role="dialog"]').waitFor({ state:'detached' });
  assert.deepEqual(errors, []);
  await close();
}));

test('all that wait are accepted together, except what only a person can say', () => withBrowser(async (browser) => {
  const { page, data, errors, close } = await openOut(browser, { route:{ financeList:'receipts' }, adjust(data){ data.receipts[1].total_cents = 0; } });
  await page.getByRole('button', { name:'Accept all' }).click();
  await panel(page).getByText('No total').waitFor();
  assert.equal(await panel(page).locator('[data-on]').nth(1).isDisabled(), true);
  data.refuse['POST payments:receipts/rct_3/apply'] = 'The project is closed.';
  await panel(page).getByRole('button', { name:'Accept 3' }).click();
  await panel(page).getByText('The project is closed.').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.fmr-item').length === 2);
  assert.equal(data.receipts.filter((one) => one.status === 'applied').length, 2);
  assert.deepEqual(errors, []);
  await close();
}));

test('on a phone the tap that asks for a receipt opens the camera, and its pictures go up', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openOut(browser, { size:'phone' });
  await page.evaluate(() => { window.shots = ['shot.svg']; });
  await page.getByRole('button', { name:'New' }).tap();
  await page.getByRole('menuitem', { name:/Receipt/ }).tap();
  await page.waitForFunction(() => window.cameras === 1 && window.routes.at(-1)?.financeRecord === 'receipt:up_1');
  assert.deepEqual(errors, []);
  await close();
}));
