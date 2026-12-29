import test from 'node:test';
import assert from 'node:assert/strict';
import { called, openApp, panel, row, shoot, withBrowser } from './helpers/finance-app.mjs';

// What a job makes, beside its money (libraries/apps/finance/profit.js): in the column, over a narrow list, as a widget.

const rail = (page) => page.locator('.fms-view-profit');
const sum = (page) => rail(page).locator('.fmf-profit-sum').innerText();
const words = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ').trim();
const last = (page) => page.evaluate(() => routes.at(-1) || {});
const drop = (page, name, type) => page.evaluate(([file, kind]) => {
  const data = new DataTransfer(), on = document.querySelector('.fms-view-profit');
  data.items.add(new File(['x'], file, { type:kind }));
  for (const event of ['dragenter', 'dragover', 'drop']) on.dispatchEvent(new DragEvent(event, { dataTransfer:data, bubbles:true, cancelable:true }));
}, [name, type]);

test('expected profit and profit to date are two figures with two names, one shown at a time', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, { app:'project' });
  await rail(page).locator('.fmf-profit-sum').waitFor();
  assert.match(await sum(page), /\$10,360\.00\s*39% margin/);
  assert.match(await words(rail(page).locator('[data-key="costs"]').first()), /^Expected costs \$16,480\.00 Materials \$4,862\.00 \/ \$9,120\.00/);
  assert.match(await words(rail(page).locator('[data-key="contract"]').first()), /Contract \$26,840\.00 Collected \$2,500\.00 Owed Overdue \$8,420\.00 To invoice \$15,920\.00$/, 'no retainage or credits where there are none');

  await rail(page).locator('[data-side="expected"]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal((await sum(page)).trim(), '\u2212$2,546.50', 'to date: no margin beside it');
  assert.match(await words(rail(page).locator('[data-key="costs"]').first()), /^Costs to date \$5,046\.50/);
  assert.equal(await page.evaluate(() => document.activeElement.dataset.side), 'to_date');
  await rail(page).locator('[data-side="expected"]').click();
  assert.match(await sum(page), /\$10,360\.00/);
  await shoot(page, 'profit-desktop');
  assert.deepEqual(errors, []);
  await close();
}));

test('each figure opens the records behind it, and what is due next is one press', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, { app:'project' });
  await row(page, 'bill:bill_1').waitFor();
  await rail(page).getByRole('button', { name:/^To invoice/ }).click();
  await panel(page).locator('[data-dg-row="scheduled:sch_maple_2"]').waitFor();
  await rail(page).getByRole('button', { name:/^Owed/ }).click();
  await panel(page).locator('[data-dg-row="invoice:inv_1042"]').waitFor();
  assert.equal(await panel(page).locator('[data-dg-row]').count(), 1, 'what is still open, not what was paid');
  assert.match(await panel(page).innerText(), /Deposit[\s\S]*\$8,420\.00/);
  await row(page, 'bill:bill_1').waitFor();
  await shoot(page, 'profit-owed');
  await panel(page).locator('[data-dg-row="invoice:inv_1042"]').click();
  assert.equal((await last(page)).financeRecord, 'invoice:inv_1042');
  await panel(page).locator('[data-sp-close]').click();
  await panel(page).waitFor({ state:'detached' });
  // A cost that is one record is that record; one that is several is their list.
  await rail(page).getByRole('button', { name:/^Other/ }).click();
  await page.waitForFunction(() => routes.at(-1).financeRecord === 'expense:exp_1');
  await rail(page).getByRole('button', { name:/^Materials/ }).click();
  await panel(page).locator('[data-dg-row="bill:bill_1"]').waitFor();

  await rail(page).locator('[data-next]').click();
  await panel(page).getByText('Work start').first().waitFor();
  assert.equal((await last(page)).financeRecord, 'scheduled:sch_maple_2');
  await panel(page).locator('[data-sp-close]').click();
  await panel(page).waitFor({ state:'detached' });
  assert.equal(await words(rail(page).locator('[data-next-act]')), 'Invoice');

  // Nothing was billed for labor yet: it is planned in Operations.
  await rail(page).getByRole('button', { name:/^Labor/ }).click();
  assert.equal((await last(page)).projectTab, 'materials');
  assert.deepEqual(errors, []);
  await close();
}));

test('over a narrow list it is one row that opens downwards', () => withBrowser(async (browser) => {
  for (const size of [{ width:300, height:700 }, 'phone', 'beside']) {
    const { page, errors, close } = await openApp(browser, { app:'project', size });
    const bar = rail(page).locator('[data-open]'), fold = rail(page).locator('.fmf-profit-fold');
    await bar.getByText('$10.4K').or(bar.getByText('$10,360')).first().waitFor();
    assert.match(await words(bar), /^Expected profit .* Collected .* Owed /);
    assert.ok((await rail(page).boundingBox()).height < 80, 'the list stays the main thing');
    assert.equal(await fold.locator('[data-side]').first().isVisible(), false);
    await bar.click();
    assert.equal(await bar.getAttribute('aria-expanded'), 'true');
    await fold.getByText('To invoice').waitFor();
    await shoot(page, `profit-open-${size.width || size}`);
    await page.keyboard.press('Escape');
    await fold.getByText('To invoice').waitFor({ state:'hidden' });
    // The records of a figure pressed in it come over it.
    await bar.click();
    await fold.getByRole('button', { name:/^Owed/ }).click();
    await panel(page).locator('[data-dg-row="invoice:inv_1042"]').waitFor();
    await shoot(page, `profit-owed-${size.width || size}`);
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('a finished job says what it made; costs with no price are said; an empty job starts with what comes first', () => withBrowser(async (browser) => {
  const chosen = (page) => rail(page).locator('[data-side][aria-checked="true"]').getAttribute('data-side');
  const finished = await openApp(browser, { app:'project', adjust(data){ data.projectFigures.finished = true; } });
  await rail(finished.page).locator('.fmf-profit-sum').waitFor();
  assert.equal(await chosen(finished.page), 'to_date');
  await rail(finished.page).locator('[data-side="expected"]').click();
  assert.equal(await chosen(finished.page), 'expected', 'what the person chose stays');
  await finished.close();

  const { page, errors, close } = await openApp(browser, { app:'project', icons:true, adjust(data){ Object.assign(data.projectFigures, { margin:null, unpriced:[{ key:'material', label:'Materials' }], costs:data.projectFigures.costs.slice(1) }); } });
  await rail(page).locator('.fmf-profit-sum').waitFor();
  assert.match(await sum(page), /Materials not priced/);
  assert.doesNotMatch(await sum(page), /%/);
  assert.match(await words(rail(page).locator('[data-key="costs"]').first()), /Materials Not priced$/);
  await shoot(page, 'profit-unpriced');
  assert.deepEqual(errors, []);
  await close();

  for (const size of ['desktop', 'phone']) {
    const empty = await openApp(browser, { app:'project', size, icons:true, adjust(data){ data.records = []; data.attention = []; data.projectFigures = { contract_cents:0, collected_cents:0, owed_cents:0, overdue_cents:0, invoiced_cents:0, draft_cents:0, to_invoice_cents:0, to_pay_cents:0, retained_cents:0, credited_cents:0, cost_cents:null, cost_to_date_cents:null, profit_cents:null, profit_to_date_cents:null, margin:null, next_due:null, costs:[], unpriced:[] }; } });
    const at = size === 'desktop' ? rail(empty.page).locator('.fmf-profit-start') : empty.page.locator('.fmdg-empty');
    await at.getByText('Send an invoice').waitFor();
    await shoot(empty.page, `profit-empty-${size}`);
    assert.equal(await empty.page.getByText('Send an invoice').filter({ visible:true }).count(), 1, 'said once');
    await at.getByText('Send an invoice').click();
    await empty.page.waitForFunction(() => routes.at(-1)?.financeNew === 'invoice');
    await empty.close();
  }
}));

test('retained money can be let go, once it was asked', () => withBrowser(async (browser) => {
  const held = (data) => { data.projectFigures.retained_cents = 84200; data.projectFigures.credited_cents = 20000; data.answers['POST payments:projects/prj_maple/retainage/release'] = { ok:true, invoice:{ id:'inv_1048' } }; };
  const { page, data, errors, close } = await openApp(browser, { app:'project', adjust:held });
  assert.match(await words(rail(page).locator('.fmf-profit-list')), /Credited \$200\.00 Retained \$842\.00 Release$/);
  await rail(page).locator('[data-release]').click();
  await page.getByText('Send the customer an invoice for the retained $842.00?').waitFor();
  assert.equal(data.calls.length, 0);
  await page.getByRole('button', { name:'Release' }).last().click();
  await called(data, 'POST payments:projects/prj_maple/retainage/release');
  await panel(page).getByText('Final payment').first().waitFor();
  assert.deepEqual(errors, []);
  await close();

  const viewer = await openApp(browser, { app:'project', who:'viewer', adjust:held });
  await rail(viewer.page).getByText('Retained').first().waitFor();
  assert.equal(await rail(viewer.page).locator('[data-release],[data-next-act]').count(), 0);
  await drop(viewer.page, 'receipt.pdf', 'application/pdf');
  assert.equal((await viewer.page.evaluate(() => routes)).length, 0, 'not allowed: nothing happens');
  await viewer.close();
}));

test('a receipt dropped on the job starts a receipt; another kind of file says so', () => withBrowser(async (browser) => {
  const { page, close } = await openApp(browser, { app:'project' });
  await rail(page).locator('.fmf-profit-sum').waitFor();
  await drop(page, 'notes.txt', 'text/plain');
  assert.match(JSON.stringify(await page.evaluate(() => toasts)), /Only pictures and PDFs/);
  await drop(page, 'receipt.pdf', 'application/pdf');
  await page.waitForFunction(() => routes.at(-1)?.financeNew === 'receipt');
  assert.equal(await page.locator('.dropping').count(), 0);
  await close();
}));

test('a figure that is not known is said in words, and one that could not be read can be tried again', () => withBrowser(async (browser) => {
  const none = await openApp(browser, { app:'project', adjust(data){ Object.assign(data.projectFigures, { cost_cents:null, cost_to_date_cents:null, profit_cents:null, profit_to_date_cents:null, margin:null, costs:[], next_due:null }); } });
  await rail(none.page).locator('.fmf-profit-sum').waitFor();
  assert.equal((await sum(none.page)).trim(), 'No costs yet');
  assert.match(await words(rail(none.page).locator('[data-key="costs"]').first()), /^Expected costs None yet$/);
  assert.doesNotMatch(await words(rail(none.page)), /\$0/);
  assert.equal(await rail(none.page).locator('.fmf-next').count(), 0);
  await none.close();

  const { page, data, close } = await openApp(browser, { app:'project', adjust(d){ d.refuse['GET financials:summary'] = 'The project could not be read.'; } });
  await rail(page).getByText('The project could not be read.').waitFor();
  await row(page, 'bill:bill_1').waitFor();
  data.refuse = {};
  await rail(page).locator('[data-act="retry"]').click();
  await rail(page).locator('.fmf-profit-sum').waitFor();
  assert.match(await sum(page), /\$10,360\.00/);
  await close();
}));

test('as a widget it is the whole of it, and a figure opens its records', () => withBrowser(async (browser) => {
  const { page, errors, close } = await openApp(browser, { app:{ view:'profit', project_id:'prj_maple' }, size:{ width:380, height:640 } });
  await page.locator('.fmf-profit-sum').waitFor();
  assert.match(await sum(page), /\$10,360\.00/);
  await page.getByRole('button', { name:/^Collected/ }).click();
  await panel(page).locator('[data-dg-row="payment:pay_2"]').waitFor();
  assert.equal(await panel(page).locator('[data-dg-row]').count(), 1);
  assert.deepEqual(errors, []);
  await close();
}));
