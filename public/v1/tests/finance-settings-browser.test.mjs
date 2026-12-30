import test from 'node:test';
import assert from 'node:assert/strict';
import { called, openApp, shoot, withBrowser } from './helpers/finance-app.mjs';
import { around, serve } from './helpers/finance-settings.mjs';

// The company's money settings (libraries/apps/finance/settings.js): each change saves itself, by section.

const section = (page, id) => page.locator(`[data-section="${id}"]`);
/** Which page of the settings a part is on (settings-kit: the pages on the left; on a phone, their list first). */
const PAGE = { online:'online', ways:'online', financing:'online', filing:'online', invoices:'invoices', retainage:'invoices', record:'invoices', reminders:'reminders', categories:'costs', receipts:'costs', quickbooks:'accounting', cash:'accounting' };
async function show(page, id){
  const link = page.locator(`.fmst-nav [data-go="${PAGE[id]}"]`);
  if (!await link.isVisible()) await page.locator('.fmst-back').click();
  await link.click();
  return section(page, id);
}
const field = (page, name) => page.locator(`[data-set="${name}"]`);
async function open(browser, { given, ...options } = {}){
  const app = await openApp(browser, { app:'project', ...options, adjust(data){ serve(data, given); options.adjust?.(data); } });
  await around(app.page, app.data);
  // On a phone it is in the menu of what else there is; the assistant opens it the same way.
  if (await app.page.locator('[data-finance-act="settings"]').isVisible()) await app.page.click('[data-finance-act="settings"]'); else await app.page.evaluate(() => handle.openSettings());
  await app.page.locator('.fmst-nav [data-go]').first().waitFor({ state:'attached' });
  await show(app.page, 'invoices');
  await field(app.page, 'invoices.default_due_days').waitFor();
  return app;
}
const said = (page, id, word) => page.locator('.fmst-said.on').getByText(word, { exact:true }).waitFor();

test('a change saves itself, one part at a time, and says so', () => withBrowser(async (browser) => {
  for (const size of ['desktop', 'phone']) {
    const { page, data, errors, close } = await open(browser, { size });
    await field(page, 'invoices.default_due_days').fill('30');
    await said(page, 'invoices', 'Saved');
    assert.deepEqual((await called(data, 'PATCH financials:company-settings')).body, { invoices:{ default_due_days:30 } });
    await field(page, 'invoices.next_number').fill('');
    await field(page, 'invoices.next_number').blur();
    await called(data, 'PATCH financials:company-settings', { invoices:{ next_number:null } });

    await field(page, 'invoices.sales_tax_enabled').click();
    await called(data, 'PATCH financials:company-settings', { invoices:{ sales_tax_enabled:false } });
    await field(page, 'invoices.default_sales_tax_percent').waitFor({ state:'hidden' });

    await field(page, 'retainage.percent').fill('5');
    await field(page, 'retainage.project').fill('7.5');
    await called(data, 'PATCH financials:company-settings', { retainage:{ percent:5 } });
    await called(data, 'PUT payments:projects/prj_maple/retainage', { retainage_percent:7.5 });
    await show(page, 'receipts');
    await field(page, 'receipts.require_date').click();
    await called(data, 'PATCH financials:company-settings', { receipts:{ require_date:true } });
    await show(page, 'record');
    await section(page, 'record').locator('[data-need="check|payer"]').click();
    await called(data, 'PATCH financials:company-settings', { record_payment:{ required:{ check:['check_number', 'payer'] } } });
    await show(page, 'cash');
    await field(page, 'cash.opening_balance_cents').fill('30,000.50');
    await called(data, 'PATCH financials:company-settings', { cash:{ opening_balance_cents:3000050 } });
    await field(page, 'cash.clearing_hours').fill('3');
    await called(data, 'PATCH financials:company-settings', { cash:{ clearing_hours:72 } });
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.fmst-said.bad').count(), 0);
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('what cannot be saved says why at the field, and keeps what was typed', () => withBrowser(async (browser) => {
  const { page, data, errors, close } = await open(browser);
  await field(page, 'invoices.default_sales_tax_percent').fill('abc');
  await field(page, 'invoices.default_sales_tax_percent').blur();
  await section(page, 'invoices').getByText('Between 0 and 99.99').waitFor();
  assert.equal(data.calls.length, 0);
  await field(page, 'invoices.default_sales_tax_percent').fill('8.5');
  await called(data, 'PATCH financials:company-settings', { invoices:{ default_sales_tax_percent:8.5 } });
  await section(page, 'invoices').getByText('Between 0 and 99.99').waitFor({ state:'detached' });

  data.refuse['PATCH financials:company-settings'] = 'Invoice R-1044 exists. Start at 1045 or higher.';
  await field(page, 'invoices.next_number').fill('1000');
  await field(page, 'invoices.next_number').blur();
  await section(page, 'invoices').getByText('Invoice R-1044 exists. Start at 1045 or higher.').waitFor();
  assert.equal(await field(page, 'invoices.next_number').inputValue(), '1000');
  assert.equal(await field(page, 'invoices.next_number').getAttribute('aria-invalid'), 'true');
  await shoot(page, 'settings-refused');
  // On another page it is still said, and can still be sent again.
  await show(page, 'receipts');
  data.refuse = {};
  await page.locator('.fmst-head [data-again]').click();
  await said(page, 'invoices', 'Saved');
  // A switch has no place of its own for the reason: it is under its section.
  data.refuse['PATCH financials:company-settings'] = 'Receipts could not be saved.';
  await field(page, 'receipts.require_time').click();
  await section(page, 'receipts').locator('.fmst-wrong').waitFor();
  assert.equal(await field(page, 'receipts.require_time').isChecked(), true);
  data.refuse = {};
  await page.locator('.fmst-head [data-again]').click();
  await said(page, 'receipts', 'Saved');
  await show(page, 'invoices');
  assert.equal(await section(page, 'invoices').locator('[role="alert"]').count(), 0);
  assert.equal(data.state.settings.invoices.next_number, 1000);
  assert.deepEqual(errors, []);
  await close();
}));

test('what was typed last is saved when the window closes on it', () => withBrowser(async (browser) => {
  const { page, data, close } = await open(browser);
  await field(page, 'invoices.note').fill('Thank you for choosing us.');
  await page.keyboard.press('Escape');
  await page.locator('.fmf-settings').waitFor({ state:'detached' });
  await called(data, 'PATCH financials:company-settings', { invoices:{ note:'Thank you for choosing us.' } });
  await close();
}));

test('expense categories: a name, hidden, added, removed and put back', () => withBrowser(async (browser) => {
  const { page, data, errors, close } = await open(browser);
  await show(page, 'categories');
  const list = section(page, 'categories'), names = () => list.locator('[data-category-name]').evaluateAll((all) => all.map((one) => one.value));
  await list.locator('[data-category="other"] [data-category-hide]').click();
  await page.waitForFunction(() => document.querySelector('[data-category="other"]').classList.contains('hidden'));
  await list.locator('[data-category-add]').click();
  await page.getByLabel('Category name').last().fill('Crane rental');
  await page.keyboard.press('Enter');
  await list.locator('[data-category="custom_crane_rental"]').waitFor();
  await list.locator('[data-category="custom_dump_fees"] [data-category-remove]').click();
  await list.getByText('Dump fees removed').waitFor();
  assert.deepEqual(await names(), ['Labor', 'Materials', 'Reimbursement', 'Other', 'Crane rental']);
  await list.locator('[data-undo]').click();
  assert.deepEqual(await names(), ['Labor', 'Materials', 'Dump fees', 'Reimbursement', 'Other', 'Crane rental']);
  await list.locator('[data-category="custom_crane_rental"] input').fill('');
  await list.locator('[data-category="custom_crane_rental"] input').blur();
  await list.locator('[data-category="custom_crane_rental"]').getByText('Give it a name').waitFor();
  await list.locator('[data-category="custom_crane_rental"] input').fill('materials');
  await list.locator('[data-category="custom_crane_rental"] input').blur();
  await list.locator('[data-category="custom_crane_rental"]').getByText('There is one with that name').waitFor();
  await list.locator('[data-category="custom_crane_rental"] input').fill('Cranes');
  await called(data, 'PATCH financials:company-settings', { categories:[...['labor|Labor', 'material_order|Materials', 'custom_dump_fees|Dump fees', 'reimbursement|Reimbursement', 'other|Other', 'custom_crane_rental|Cranes'].map((one) => one.split('|')).map(([id, label]) => ({ id, label, ...(['reimbursement', 'other'].includes(id) ? { hidden:true } : {}) }))] });
  assert.deepEqual(data.state.settings.categories.map((one) => [one.id, one.label, one.hidden]), [['labor', 'Labor', false], ['material_order', 'Materials', false], ['custom_dump_fees', 'Dump fees', false], ['reimbursement', 'Reimbursement', true], ['other', 'Other', true], ['custom_crane_rental', 'Cranes', false]]);
  assert.deepEqual(errors, []);
  await close();
}));

test('payment reminders are off to start with; each has its day and its words', () => withBrowser(async (browser) => {
  const { page, data, errors, close } = await open(browser);
  await show(page, 'reminders');
  const list = section(page, 'reminders'), late = list.locator('[data-step="late"]');
  assert.equal(await field(page, 'reminders.enabled').isChecked(), false);
  assert.equal(await late.isVisible(), false);
  await field(page, 'reminders.enabled').click();
  assert.deepEqual((await called(data, 'PUT payments:reminders')).body, { enabled:true });
  assert.match(await late.locator('[data-step-open]').innerText(), /7 days after\s*Invoice Invoice number is overdue/, 'no codes in the list');
  await late.locator('[data-step-open]').click();
  await late.locator('[data-step-days]').fill('10');
  await late.locator('[data-step-days]').blur();
  await late.getByText('10 days after').waitFor();
  // The words are written in the platform's message editor, as the email arrives; what is stored keeps {invoice}.
  const words = (name) => late.locator(`[data-mail] [data-field="${name}"]`);
  await words('subject').waitFor();
  assert.match(await words('subject').innerText(), /Invoice INV-1042 is overdue/, 'no codes in the editor');
  await words('subject').click(); await page.keyboard.press('Home'); await page.keyboard.type('Please pay: ');
  await page.waitForTimeout(1100);
  assert.deepEqual([data.state.reminders.steps[1].offset_days, data.state.reminders.steps[1].subject], [10, 'Please pay: Invoice {invoice} is overdue']);
  await words('body').click(); await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace');
  await list.getByText('Fill in the subject and the message').waitFor();
  assert.notEqual(data.state.reminders.steps[1].message, '', 'nothing empty is ever sent to a customer');
  await words('body').click(); await page.keyboard.type('It is late.');
  await page.waitForTimeout(1100);
  await said(page, 'reminders', 'Saved');
  assert.equal(data.state.reminders.steps[1].message, 'It is late.');
  await list.locator('[data-step-add]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-step]').length === 3);
  await shoot(page, 'settings-reminders');
  for (let left = 3; left; left -= 1) { await list.locator('[data-step-remove]').first().click(); await page.waitForFunction((count) => document.querySelectorAll('[data-step]').length === count, left - 1); }
  await called(data, 'PUT payments:reminders', { enabled:false, steps:[] });
  assert.equal(await field(page, 'reminders.enabled').isChecked(), false, 'none left: nothing to send');
  assert.deepEqual(errors, []);
  await close();
}));

test('online payments and QuickBooks say how they are and open their own settings', () => withBrowser(async (browser) => {
  const on = await open(browser);
  await show(on.page, 'online');
  await section(on.page, 'online').getByText('Chase').waitFor();
  assert.match(await section(on.page, 'online').innerText(), /On[\s\S]*Chase[\s\S]*2\.9% \+ \$0\.10[\s\S]*0\.8%, at most \$10\.00/);
  await show(on.page, 'quickbooks');
  await section(on.page, 'quickbooks').getByText('Nguyen Roofing').waitFor();
  assert.match(await section(on.page, 'quickbooks').innerText(), /Nguyen Roofing[\s\S]*Syncing[\s\S]*Not sent\s*2/);
  await section(on.page, 'quickbooks').locator('[data-act="sync"]').click();
  await called(on.data, 'POST quickbooks/sync');
  await section(on.page, 'quickbooks').locator('[data-act="failed"]').click();
  await on.page.locator('.fmf-settings').waitFor({ state:'detached' });
  assert.deepEqual(await on.page.evaluate(() => [routes.at(-1).tab, routes.at(-1).sub]), ['company_settings', 'connections']);
  assert.deepEqual(on.errors, []);
  await on.close();

  const off = await open(browser, { given:{ on:false, qb:false } });
  await off.page.evaluate(() => { window.FirstMatePaymentsSetup = { open:(options) => { window.setup = options; } }; });
  await show(off.page, 'online');
  await section(off.page, 'online').getByRole('button', { name:'Set up' }).click();
  assert.deepEqual(await off.page.evaluate(() => window.setup), { orgId:'org' });
  await show(off.page, 'quickbooks');
  await section(off.page, 'quickbooks').getByText('Not connected').waitFor();
  assert.match(await section(off.page, 'quickbooks').innerText(), /Not connected[\s\S]*Connect/);
  await off.close();
}));

test('what a company does not have is not there, and one part that fails leaves the rest', () => withBrowser(async (browser) => {
  const plain = await open(browser, { flags:{ 'money.merchant_processing':false, 'integrations.quickbooks':false } });
  assert.equal(await plain.page.locator('.fmst-nav [data-go]').count(), 5);
  for (const id of ['online', 'quickbooks']) { await show(plain.page, id); assert.equal(await section(plain.page, id).count(), 0); }
  await plain.close();

  const { page, data, close } = await open(browser, { adjust(d){ d.refuse['GET payments:reminders'] = 'Payment reminders could not be read.'; } });
  await show(page, 'reminders');
  await section(page, 'reminders').getByText('Payment reminders could not be read.').waitFor();
  await show(page, 'cash');
  await field(page, 'cash.opening_balance_cents').waitFor();
  await show(page, 'reminders');
  data.refuse = {};
  await section(page, 'reminders').locator('[data-reload]').click();
  await field(page, 'reminders.enabled').waitFor();
  await close();

  const office = await openApp(browser, { app:'project', who:'office' });
  await office.page.locator('[data-finance-act="export"]').waitFor();
  assert.equal(await office.page.locator('[data-finance-act="settings"]').count(), 0);
  await office.close();
}));

test('FirstMate staff file the answers companies sent; nobody else is shown them', () => withBrowser(async (browser) => {
  const own = await open(browser);
  await show(own.page, 'online');
  await section(own.page, 'ways').waitFor();
  assert.equal(await section(own.page, 'filing').isVisible(), false);
  await own.close();
  const one = { id:'dsp_9', organization_id:'org_b', organization_name:'Hill Country Roofing', amount_cents:600000, currency:'USD', due_date:'2027-01-08', provider_dispute_id:'fd_7781', response:{ status:'submitted', decision:'contest', category:'not_received', summary:'The roof was finished and signed off.', evidence:{ delivery_proof:'Signed on December 2.' }, attachments:[{ media_id:'m_1', file_name:'signoff.pdf', label:'Completion sign-off' }] } };
  let waiting = [one, { ...one, id:'dsp_10', organization_name:'Oak & Sons' }];
  const { page, data, errors, close } = await open(browser, { adjust(d){ d.answers['GET payments:disputes'] = { ok:true, disputes:[], staff:true }; } });
  await page.route('**/v1/payments/staff/**', (route) => {
    const asked = route.request(), path = new URL(asked.url()).pathname;
    if (asked.method() === 'GET') return route.fulfill({ json:{ ok:true, disputes:waiting } });
    data.calls.push({ key:`POST ${path}`, body:asked.postDataJSON() }); waiting = waiting.filter((row) => !path.includes(`/${row.id}/`));
    return route.fulfill({ json:{ ok:true } });
  });
  await show(page, 'filing');
  await page.evaluate(() => window.dispatchEvent(new Event('fm:payments:updated')));
  const row = (id) => page.locator(`[data-filing="org_b/${id}"]`);
  await row('dsp_9').locator('[data-step-open]').click();
  await row('dsp_9').getByText('Signed on December 2.').waitFor();
  await row('dsp_9').scrollIntoViewIfNeeded();
  await shoot(page, 'settings-filing');
  await row('dsp_9').locator('[data-file="filed"]').click();
  await called(data, 'POST /v1/payments/staff/organizations/org_b/disputes/dsp_9/response', { action:'filed' });
  await row('dsp_9').waitFor({ state:'detached' });
  await row('dsp_10').locator('[data-step-open]').click();
  await row('dsp_10').locator('[data-file="return"]').click();
  await page.locator('textarea:visible, input[name="note"]:visible').last().fill('Add the signed contract.');
  await page.getByRole('button', { name:'Send back' }).last().click();
  await called(data, 'POST /v1/payments/staff/organizations/org_b/disputes/dsp_10/response', { action:'return', note:'Add the signed contract.' });
  await page.getByText('Nothing to file').waitFor();
  assert.deepEqual(errors, []);
  await close();
}));
