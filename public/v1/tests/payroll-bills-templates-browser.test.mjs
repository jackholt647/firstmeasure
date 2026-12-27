import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { SIZES, ana, at, called, choose, closePanel, day, dev, openApp, panel, shoot, show, summit, withBrowser } from './helpers/payroll-app.mjs';

// Bills (payees paid through payables) and export templates in the Payroll app. The page and its data are
// helpers/payroll-app.mjs; the template catalog is the server's own (payroll/export-templates.ts). Desktop and 390px;
// screenshots go to output/payroll-ui/.
const catalog = JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', "const m=await import('./payroll/export-templates.ts');process.stdout.write(JSON.stringify({templates:m.BUILT_IN_TEMPLATES,sources:m.EXPORT_SOURCES,date_formats:[...m.DATE_FORMATS],pay_item_labels:m.PAY_ITEM_LABELS,people:[{id:'employees',label:'Employees'},{id:'contractors',label:'Contractors'},{id:'bills',label:'Bills'}]}))"], { cwd:new URL('..', import.meta.url), encoding:'utf8' }));

// Bills: a run on December 18 nobody drafted, and one on the 25th that was entered, whose company is partly paid.
const HAUL = { type:'organization_connection', id:'haul', name:'Haul Away Disposal', worker_type:'subcontractor' }, NET_30 = { basis:'net_days', net_days:30 };
function withBills(data){
  const [next, entered] = data.dashboard.upcoming, paidAs = (row, totals, cents, terms, due) => ({ ...row, paid_through:'payables', payment_terms:terms, due_date:due, accrued:{ ...row.accrued, gross_cents:cents, net_cents:cents, deduction_cents:0, off_cycle_cents:0, subgroup_totals:totals }, projected:{ ...row.projected, net_cents:0, entry_count:0 } });
  const [company, contractor] = next.subcontractors;
  next.subcontractors = [contractor, paidAs(company, { piece_rate:420000, reimbursement:5000 }, 425000, NET_30, day(32)), paidAs({ ...company, payee:HAUL }, { piece_rate:30000 }, 30000, { basis:'payroll_schedule', net_days:0 }, next.pay_date)];
  const item = (id, payee, status, net_cents, subgroup_totals, metadata) => ({ id, payee, status, net_cents, subgroup_totals, metadata, entries:[], revision:2 });
  entered.batch = { id:'run_bills', schedule_id:'weekly', pay_date:entered.pay_date, period_start:entered.period_start, period_end:entered.period_end, status:'run', currency:'USD', run_type:'regular', approval:{ status:'finalized' }, metadata:{}, revision:5, run_at:at(-1, 9), paid_at:'',
    items:[item('i_ana', ana, 'paid', 118000, { hourly:118000 }, { paid_through:'payroll' }), item('i_summit', summit, 'run', 632000, { piece_rate:640000, reimbursement:12000, off_cycle:-20000 }, { paid_through:'payables', payment_terms:NET_30, due_date:day(39) })], total_cents:750000 };
  data.batches.push(entered.batch);
  const bill = (payee, status, amount_cents, paid_cents, due_date, more) => ({ id:`bill_${payee.id}`, payee, status, amount_cents, paid_cents, currency:'USD', due_date, needs_settlement:false, item_status:'run', payment_terms:NET_30, ...more });
  data.bills = [
    bill(summit, 'partially_paid', 632000, 200000, day(39), { pay_date:entered.pay_date, batch_id:'run_bills', item_id:'i_summit' }),
    bill(HAUL, 'paid', 30000, 30000, day(-5), { pay_date:day(-5), batch_id:'run_w1', item_id:'i_haul', needs_settlement:true }),
    bill(dev, 'open', 45000, 0, day(-1), { pay_date:day(-16), batch_id:'run_old', item_id:'i_dev', payment_terms:{ basis:'net_days', net_days:15 } })
  ];
  data.directory.connections[0].payment_terms = NET_30;
  data.earnings.dev = { subject:dev, currency:'USD', totals:{ projected_cents:0, accrued_cents:0, in_payroll_cents:45000, owed_cents:45000, paid_cents:90000, earned_cents:135000 }, projects:[], entries:[], off_cycle_payments:[],
    payments:[{ id:'p1', batch_id:'run_old', status:'run', pay_date:day(-16), net_cents:45000, due_date:day(-1) }, { id:'p0', batch_id:'run_older', status:'paid', pay_date:day(-30), net_cents:90000, due_date:day(-15) }].map((payment) => ({ ...payment, amount_cents:payment.net_cents, currency:'USD', schedule:{ id:'weekly', name:'Weekly hourly' }, allocations:[], paid_through:'payables' })) };
}

test('payroll app: bills are their own part of a pay run', () => withBrowser(async (browser) => {
  for (const [suffix, viewport] of SIZES) {
    const { page, errors, close } = await openApp(browser, 'manager', viewport, { adjust:withBills }), phone = suffix === 'phone';
    const run = page.getByRole('region', { name:'Pay run', exact:true }), open = (id) => page.locator(`nav [data-run="${id}"]`).click();

    // An undrafted run: employees, contractors paid with payroll, and bills with when each is due.
    if (phone) await open('weekly~2026-12-18');
    await run.getByText('Haul Away Disposal').waitFor();
    assert.match(await run.innerText(), /Employees[\s\S]*Ana Lopez[\s\S]*Contractors[\s\S]*Dev Patel[\s\S]*Bills[\s\S]*Haul Away Disposal[\s\S]*Due Dec 18[\s\S]*\$300\.00[\s\S]*Summit Roofing LLC[\s\S]*Due Jan 17[\s\S]*\$4,250\.00[\s\S]*3 people, 2 bills/);
    assert.match(await run.locator('[data-step]').nth(2).getAttribute('data-fm-tooltip'), /People paid through payables become bills\./);
    await shoot(page, `bills-pay-run-preview-${suffix}`);

    // An entered run: payroll is paid, the bill is partly paid in payables, and nothing is left to mark for the whole run.
    if (phone) await run.getByRole('button', { name:'Pay runs', exact:true }).click();
    await open('weekly~2026-12-25');
    await run.getByText('$2,000.00 paid').waitFor();
    assert.match(await run.getByRole('row', { name:/^Summit Roofing LLC/ }).innerText(), /\$6,320\.00/);
    assert.match(await run.locator('[data-step][aria-current="step"]').getAttribute('data-fm-tooltip'), /Only bills are left, the last due Jan 24/);
    assert.equal(await run.locator('[data-do]').count(), 0);
    await shoot(page, `bills-pay-run-entered-${suffix}`);
    if (phone) await run.getByRole('button', { name:'Pay runs', exact:true }).click();

    // Every bill that waits, what payables paid of it, and one payables paid that its pay run does not show yet.
    await page.locator('[data-act="more-all"]').click();
    await choose(page, 'Bills');
    const bills = panel(page, 'Bills waiting to be paid'), bill = (name) => bills.getByRole('row', { name:new RegExp(`^${name}`) });
    await bill('Summit Roofing LLC').waitFor();
    assert.match(await bill('Summit Roofing LLC').innerText(), /Net 30[\s\S]*Jan 24[\s\S]*\$4,320\.00/, 'what is left of it');
    assert.equal(await bill('Summit Roofing LLC').locator('[data-fm-tooltip]').filter({ hasText:'$4,320.00' }).last().getAttribute('data-fm-tooltip'), '$2,000.00 of $6,320.00 paid');
    assert.match(await bill('Dev Patel').innerText(), /Overdue, Dec 15/);
    assert.match(await bill('Haul Away Disposal').innerText(), /Paid/);
    await shoot(page, `bills-waiting-${suffix}`);
    await bills.locator('[data-reconcile]').click();
    await called(page, 'payroll.bills.reconcile');
    await bill('Haul Away Disposal').waitFor({ state:'detached' });
    await closePanel(page);

    // People say who is paid through payables, and on what terms.
    await show(page, 'payees');
    await page.locator('[data-dg-row="organization_connection:summit"]').click();
    await panel(page, 'Pay of Summit Roofing LLC').getByText(/Company \u00b7 Net 30/).waitFor();
    assert.deepEqual(errors, []);
    await close();
  }
}));

test('payroll app: a contractor paid through payables sees their bills in My pay', () => withBrowser(async (browser) => {
  for (const [suffix, viewport] of SIZES) {
    const { page, errors, close } = await openApp(browser, 'contractor', viewport, { adjust:withBills });
    const mine = page.locator('[data-my-pay]');
    await mine.locator('[data-section="payments"]').waitFor();
    assert.match(await mine.locator('[data-section="owed"]').innerText(), /Mon, Nov 30[\s\S]*Billed, due Dec 15[\s\S]*\$450\.00/);
    assert.match(await mine.locator('[data-section="payments"]').innerText(), /Paid[\s\S]*Nov 16[\s\S]*\$900\.00/);
    await shoot(page, `bills-my-pay-${suffix}`);
    assert.deepEqual(errors, []);
    await close();
  }
}));

// The company made one file of its own from Gusto's.
const ADP = { id:'pay_export_a1b2c3', name:'ADP import', built_in:false, based_on:'gusto_employees', revision:2, formats:['csv'], definition:{ name:'ADP import', rows:'person', people:['employees'], columns:[{ header:'Co Code', source:'fixed', value:'ACM' }, { header:'File #', source:'person.field', field:'employee_number' }, { header:'Reg Earnings', source:'pay.hourly' }, { header:'Check Date', source:'run.pay_date', format:{ date:'MM/DD/YYYY' } }] } };
const withTemplates = (data) => { withBills(data); data.templates = { ...catalog, templates:[...catalog.templates, ADP] }; };
/** The Export panel, which is about the pay run that is open. */
async function openExport(page, id, phone){
  const listed = page.locator(`nav [data-run="${id}"]`);
  await listed.waitFor();
  if (phone || await listed.getAttribute('aria-current') !== 'true') await listed.click();
  await page.locator('[data-payroll-act="export"]').click();
  await page.locator('[data-section="run-files"]').waitFor();
}

test('payroll export: a pay run\u2019s files are made from export templates, and a company makes its own', () => withBrowser(async (browser) => {
  for (const [suffix, viewport] of SIZES) {
    const { page, errors, close } = await openApp(browser, 'manager', viewport, { adjust:withTemplates });
    await openExport(page, 'weekly~2026-12-25', suffix === 'phone');

    // The built-in files and the company's own.
    await page.locator('[data-file="pay_export_a1b2c3"]').waitFor();
    assert.deepEqual(await page.locator('[data-section="run-files"] [data-file]').evaluateAll((rows) => rows.map((row) => row.dataset.file)), ['pay_run_summary', 'gusto_employees', 'gusto_contractors', 'quickbooks_payroll', 'quickbooks_bills', 'pay_export_a1b2c3']);
    assert.match(await page.locator('[data-file="pay_export_a1b2c3"]').innerText(), /ADP import[\s\S]*Your file, from Gusto: employees/);
    await shoot(page, `templates-copy-out-${suffix}`);
    await page.locator('[data-export-template="pay_export_a1b2c3"]').click();
    await page.waitForFunction(() => calls.some((call) => call.action === 'payroll.artifact.generate' && call.input.template_id === 'pay_export_a1b2c3' && call.input.batch_id === 'run_bills'));
    await page.locator('[data-export="gusto_employees"]').click();
    await page.waitForFunction(() => calls.some((call) => call.action === 'payroll.artifact.generate' && call.input.type === 'gusto_employees'));

    // Change the company's own file: rename a header, add a column of fixed text, move it first; the preview follows.
    await page.locator('[data-template-menu="pay_export_a1b2c3"]').click();
    await page.locator('.pp-menu').getByRole('menuitem', { name:'Change', exact:true }).click();
    const editor = page.locator('[data-template-editor]');
    await editor.waitFor();
    await editor.locator('[data-tpl-preview] table').waitFor();
    await editor.locator('[data-col-header="2"]').fill('Regular');
    await editor.locator('[data-col-add]').click();
    await editor.locator('[data-col-source="4"]').selectOption('fixed');
    await editor.locator('[data-col-value="4"]').fill('WEEKLY');
    for (let i = 0; i < 4; i++) await editor.locator(`[data-col-up="${4 - i}"]`).click();
    await page.waitForFunction(() => { const head = [...document.querySelectorAll('[data-tpl-preview] th')].map((th) => th.textContent); return head[0] === 'Fixed text' && head.includes('Regular'); });
    await editor.locator('[data-tpl="number"]').selectOption('grouped');
    await shoot(page, `templates-editor-${suffix}`);
    await page.waitForFunction(() => /WEEKLY/.test(document.querySelector('[data-tpl-preview]')?.textContent || ''));
    await editor.locator('[data-tpl-preview]').scrollIntoViewIfNeeded();
    await shoot(page, `templates-editor-preview-${suffix}`);
    await page.locator('[data-tpl-save]').click();
    await page.waitForFunction(() => calls.some((call) => call.action === 'payroll.exportTemplate.save' && call.input.id === 'pay_export_a1b2c3' && call.input.expected_revision === 2));
    const saved = await page.evaluate(() => calls.filter((call) => call.action === 'payroll.exportTemplate.save').pop().input.definition);
    assert.deepEqual(saved.columns.map((column) => [column.header, column.source]), [['Fixed text', 'fixed'], ['Co Code', 'fixed'], ['File #', 'person.field'], ['Regular', 'pay.hourly'], ['Check Date', 'run.pay_date']]);
    assert.equal(saved.columns[0].value, 'WEEKLY'); assert.deepEqual(saved.number, { decimals:2, thousands:true });
    await page.locator('[data-file="pay_export_a1b2c3"]').waitFor();

    // Make your own file from a built-in one.
    await page.locator('[data-template-new="pay_run"]').click();
    await page.locator('.pp-menu .pp-menu-item', { hasText:'QuickBooks: contractor bills' }).click();
    await editor.waitFor();
    assert.equal(await editor.locator('[data-tpl="name"]').inputValue(), 'QuickBooks: contractor bills (yours)');
    assert.equal(await editor.locator('[data-tpl="rows"]').inputValue(), 'pay_item');
    assert.equal(await editor.locator('[data-tpl-people="bills"]').getAttribute('aria-pressed'), 'true');
    await editor.locator('[data-tpl="date"]').selectOption('MM/DD/YYYY');
    await shoot(page, `templates-new-from-bills-${suffix}`);
    // The editor fits its panel: only the preview table scrolls sideways, inside its own box.
    assert.ok(await page.evaluate(() => { const editor = document.querySelector('[data-template-editor]'); return editor.scrollWidth <= editor.clientWidth + 1; }), 'the template editor fits its panel');
    await page.locator('[data-tpl-save]').click();
    await page.waitForFunction(() => calls.some((call) => call.action === 'payroll.exportTemplate.save' && !call.input.id && call.input.based_on === 'quickbooks_bills' && call.input.definition.date === 'MM/DD/YYYY'));
    assert.ok(await page.evaluate(() => calls.filter((call) => call.action === 'payroll.exportTemplate.preview').every((call) => call.input.batch_id === 'run_bills')));
    assert.deepEqual(errors, []);
    await close();

    // A pay run nobody drafted has no files yet: they are there to see, and drafting it is one tap.
    const coming = await openApp(browser, 'manager', viewport, { adjust:withTemplates });
    await openExport(coming.page, 'weekly~2026-12-18', suffix === 'phone');
    assert.equal(await coming.page.locator('[data-export="gusto_employees"]').isDisabled(), true);
    await coming.page.locator('[data-export-draft]').click();
    await called(coming.page, 'payroll.batch.create', { schedule_id:'weekly', pay_date:'2026-12-18' });
    assert.deepEqual(coming.errors, []);
    await coming.close();
  }
}));
