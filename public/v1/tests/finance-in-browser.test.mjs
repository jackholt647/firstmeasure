import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { called, panel, shoot, withBrowser } from './helpers/finance-app.mjs';
import { openMoneyIn } from './helpers/finance-in.mjs';

// Money coming in (libraries/apps/finance/records-in.js and forms-in.js): what each record offers, and every form from
// opening it to what it sends. The stand-in server (helpers/finance-in.mjs) keeps every write in `data.calls`.

// One browser for all of them, a page of its own each.
let browser = null, done = null, closed = null;
before(() => new Promise((resolve, reject) => { closed = withBrowser((opened) => { browser = opened; resolve(); return new Promise((end) => { done = end; }); }); closed.catch(reject); }));
after(async () => { done?.(); await closed; });

const submit = (page) => panel(page).locator('[data-submit]');
const field = (page, name) => panel(page).locator(`[data-f="${name}"]`).first();
const amount = (page) => field(page, 'amount').locator('input');
const problem = (page) => panel(page).locator('[data-problem]:not([hidden])');
const pick = (page, name) => panel(page).getByRole('radio', { name, exact:true }).click();
const writes = (data, start) => data.calls.filter((call) => call.key.startsWith(start));
const opened = (page, id) => page.waitForFunction((want) => window.Portal.navigation.read().financeRecord === want && !window.Portal.navigation.read().financeNew, id);
const buttons = (page) => panel(page).locator('[data-foot] [data-run]').evaluateAll((all) => all.map((one) => one.dataset.run).reverse());
/** The server refuses this until what is answered is called. */
function refuse(data, key, message){ data.refuse[key] = message; return () => { delete data.refuse[key]; }; }
/** Each in a page of its own; nothing may be left in the console. */
const run = (name, options, work) => test(name, async () => {
  const app = await openMoneyIn(browser, { ...options, route:{ financeView:'in', ...options.route } });
  await work(app.page, app.data, app);
  assert.deepEqual(app.errors, []);
  await app.close();
});

// ---- The panels --------------------------------------------------------------------------------------------

test('each record offers what its state allows, the likely next thing first', async () => {
  const { page, errors, close } = await openMoneyIn(browser, { route:{ financeView:'in' } });
  const expected = {
    'invoice:inv_1042':['remind', 'charge', 'edit'], 'invoice:inv_1050':['send', 'edit', 'void'], 'invoice:inv_1031':[], 'scheduled:sch_maple_2':['invoice', 'charge', 'edit'],
    'payment:pay_1':['refund', 'apply', 'move'], 'payment:pay_3':['clear', 'void'], 'refund:ref_1':[], 'credit:cr_1':['void'], 'payout:po_1':[], 'dispute:dsp_1':['respond']
  };
  for (const [id, want] of Object.entries(expected)) {
    await page.evaluate((next) => window.Portal.navigation.open({ tab:'financials', financeView:'in', financeRecord:next }), id);
    await panel(page).locator('[data-key="history"]').waitFor();
    await page.waitForFunction(({ id: now, count }) => window.FirstMateFinance.record && document.querySelectorAll('aside[role="dialog"]:not([inert]) [data-foot]:not([hidden]) [data-run]').length === count && window.Portal.navigation.read().financeRecord === now, { id, count:want.length });
    assert.deepEqual(await buttons(page), want, id);
  }
  assert.deepEqual(errors, []);
  await close();
});

test('someone who may only look, or not refund, is not offered it', async () => {
  const viewer = await openMoneyIn(browser, { who:'viewer', route:{ financeView:'in', financeRecord:'invoice:inv_1042' } });
  await panel(viewer.page).getByText('Invoice 1042').first().waitFor();
  assert.deepEqual(await buttons(viewer.page), []);
  assert.deepEqual(viewer.errors, []);
  await viewer.close();
  const office = await openMoneyIn(browser, { who:'office', route:{ financeView:'in', financeRecord:'payment:pay_3' } });
  await panel(office.page).locator('[data-run="clear"]').waitFor();
  assert.deepEqual(await buttons(office.page), ['clear'], 'no Void: that gives money back');
  assert.deepEqual(office.errors, []);
  await office.close();
});

run('voiding asks at its button; clearing is one press', { route:{ financeRecord:'payment:pay_3' } }, async (page, data) => {
  await panel(page).locator('[data-run="void"]').click();
  await page.getByText('Void this payment? What it paid is owed again.').waitFor();
  assert.equal(data.calls.length, 0);
  await page.keyboard.press('Escape');
  await panel(page).locator('[data-run="clear"]').click();
  await called(data, 'POST payments:payments/pay_3/clear');
  await panel(page).locator('[data-run="void"]').click();
  await page.getByRole('button', { name:'Void', exact:true }).last().click();
  await called(data, 'POST payments:payments/pay_3/void');
});

run('a check that was cleared: not cleared after all, moved to its own project, sent back by the bank', { route:{ financeRecord:'payment:pay_2' }, adjust:(data) => { for (const what of ['unclear', 'move', 'void']) data.answers[`POST ${what === 'move' ? 'financials' : 'payments'}:payments/pay_2/${what}`] = { ok:true }; } }, async (page, data) => {
  await panel(page).getByText('Check number').waitFor();
  assert.match(await panel(page).innerText(), /Check number\s*2218/);
  await panel(page).locator('[data-more]').click();
  await page.getByRole('menuitem', { name:'Mark not cleared' }).click();
  await called(data, 'POST payments:payments/pay_2/unclear');
  await panel(page).locator('[data-run="move"]').click();
  await page.getByRole('option', { name:/9 Elm Ave/ }).click();
  await called(data, 'POST financials:payments/pay_2/move', { project_id:'prj_elm' });
  await panel(page).locator('[data-more]').click();
  await page.getByRole('menuitem', { name:'Check bounced' }).click();
  await page.getByText('Did the bank send it back? What it paid is owed again.').waitFor();
  assert.equal(writes(data, 'POST payments:payments/pay_2/void').length, 0);
  await shoot(page, 'in-check-bounced');
  await page.getByRole('button', { name:'Check bounced', exact:true }).last().click();
  await called(data, 'POST payments:payments/pay_2/void', { reason:'returned' });
});

run('production is held with a note and released again', { route:{ financeRecord:'invoice:inv_1046' }, adjust:(data) => { const one = data.records.find((record) => record.id === 'invoice:inv_1046'); one.on_hold = true; one.can.push('unhold'); } }, async (page, data) => {
  await panel(page).getByText('Production is on hold').waitFor();
  await panel(page).getByText('Waiting for the insurance check').waitFor();
  await panel(page).locator('[data-more]').click();
  await page.getByRole('menuitem', { name:'Release production' }).click();
  await called(data, 'POST payments:invoices/inv_1046/production-hold', { enabled:false });
});

// ---- Payment -----------------------------------------------------------------------------------------------

run('a saved card is one press, and a second try is the same payment', { route:{ financeRecord:'invoice:inv_1042', financeNew:'payment' } }, async (page, data) => {
  await submit(page).getByText('Charge $8,420.00').waitFor();
  const answer = refuse(data, 'POST payments:payments', 'The card was declined.');
  await submit(page).click();
  await problem(page).getByText('The card was declined.').waitFor();
  assert.equal(await amount(page).inputValue(), '8,420.00', 'nothing typed is lost');
  answer();
  // Twice at once: one charge.
  await submit(page).evaluate((button) => { button.click(); button.click(); });
  await opened(page, 'payment:pay_chk_card_842000');
  await panel(page).getByText('$8,420.00').first().waitFor();
  const charges = writes(data, 'POST payments:payments').filter((call) => call.key === 'POST payments:payments');
  assert.equal(charges.length, 2);
  assert.equal(charges[0].body.checkout_id, charges[1].body.checkout_id);
  assert.equal(writes(data, 'POST payments:payment-checkouts').length, 1);
  assert.deepEqual(charges[1].body.allocation_obligation_ids, ['obl_maple_1']);
  assert.equal(charges[1].body.saved_method_id, 'pm_visa');
});

run('a new card goes through the processor\'s form, for the amount typed', { route:{ financeRecord:'invoice:inv_1042', financeNew:'payment' }, money:{ saved:[], surcharge:true } }, async (page, data) => {
  await pick(page, 'Card');
  await amount(page).fill('1000');
  await panel(page).getByText('$1,030.00').first().waitFor();
  assert.equal(await submit(page).isVisible(), false, 'the processor\'s own button is the only one');
  const intake = panel(page).locator('[data-intake]');
  await intake.locator('[data-fmpi-field="cardName"]').fill('Teresa Nguyen');
  await intake.locator('[data-fmpi-field="cardNumber"]').fill('4111111111111111');
  await intake.locator('[data-fmpi-field="expMonth"]').fill('12');
  await intake.locator('[data-fmpi-field="expYear"]').fill('2030');
  await intake.locator('[data-fmpi-field="cvc"]').fill('123');
  if (await intake.locator('[data-fmpi-field="zip"]').count()) await intake.locator('[data-fmpi-field="zip"]').fill('78701');
  await intake.getByRole('button', { name:/Charge \$1,030\.00/ }).click();
  await opened(page, 'payment:pay_chk_card_100000');
  const [charge] = writes(data, 'POST payments:payments').filter((call) => call.key === 'POST payments:payments');
  assert.equal(charge.body.payment_method_id, 'pm_new');
  assert.equal(charge.body.amount_cents, 100000);
  assert.doesNotMatch(JSON.stringify(charge.body), /4111/, 'no card number leaves the processor\'s form');
});

run('a check is recorded with its number, and what is missing is said under its field', { route:{ financeRecord:'invoice:inv_1042', financeNew:'payment' } }, async (page, data) => {
  await pick(page, 'Check');
  await amount(page).fill('');
  await submit(page).click();
  await field(page, 'amount').getByText('Enter the amount').waitFor();
  assert.ok(await amount(page).evaluate((input) => document.activeElement === input));
  await amount(page).fill('2,000.50');
  await field(page, 'number').locator('input').fill('5512');
  const answer = refuse(data, 'POST payments:payments', 'The server is busy.');
  await submit(page).click();
  await problem(page).getByText('The server is busy.').waitFor();
  assert.equal(await field(page, 'number').locator('input').inputValue(), '5512');
  answer();
  await submit(page).click();
  await page.waitForFunction(() => /^payment:payment_/.test(window.Portal.navigation.read().financeRecord));
  const [first, second] = writes(data, 'POST payments:payments');
  assert.equal(first.body.id, second.body.id, 'the same payment however often it is sent');
  assert.deepEqual([second.body.amount_cents, second.body.method.type, second.body.method.check_number, second.body.method.recorded, second.body.checkout_id], [200050, 'check', '5512', true, undefined]);
});

run('a payment link is the invoice in an email', { route:{ financeRecord:'invoice:inv_1042', financeNew:'payment' } }, async (page, data) => {
  await pick(page, 'Payment link');
  assert.equal(await amount(page).isDisabled(), true);
  await field(page, 'to').locator('input').fill('not an address');
  await submit(page).click();
  await field(page, 'to').getByText('Check the email address').waitFor();
  await field(page, 'to').locator('input').fill('teresa@example.com');
  await submit(page).click();
  const { body } = await called(data, 'POST payments:invoices/inv_1042/email');
  assert.deepEqual([body.recipient, body.include_portal_link], ['teresa@example.com', true]);
  await opened(page, 'invoice:inv_1042');
});

run('without a merchant account the recorded ways are there, and setting up is one press', { route:{ financeRecord:'invoice:inv_1042', financeNew:'payment' }, money:{ ready:false } }, async (page) => {
  await panel(page).getByRole('button', { name:'Set up card payments' }).waitFor();
  assert.deepEqual(await panel(page).getByRole('radio').allInnerTexts(), ['Check', 'Cash', 'Other']);
  await submit(page).getByText('Record $8,420.00').waitFor();
});

run('a payment started from nothing asks for the project, those that owe first', { route:{ financeNew:'payment' } }, async (page) => {
  await panel(page).getByRole('option').first().waitFor();
  assert.match(await panel(page).getByRole('option').first().innerText(), /14 Maple St/);
  assert.equal(await submit(page).isVisible(), false);
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await panel(page).getByRole('radio', { name:'Visa ending in 4242' }).waitFor();
  assert.equal(await submit(page).isVisible(), true);
});

// ---- Invoice -----------------------------------------------------------------------------------------------

run('an invoice is made once, also when its email fails', { route:{ financeRecord:'scheduled:sch_maple_2', financeNew:'invoice' } }, async (page, data) => {
  const total = panel(page).locator('[data-total]');
  await page.waitForFunction(() => document.querySelector('[data-total]')?.textContent === '$8,420.00');
  await panel(page).locator('.fmi-sheet').waitFor();
  await panel(page).getByRole('button', { name:'Add item' }).click();
  await page.keyboard.type('Extra vent');
  await submit(page).click();
  await problem(page).getByText('Enter an amount for each item').waitFor();
  await panel(page).locator('[data-cents]').fill('150');
  await panel(page).locator('[data-tax]').check();
  await page.waitForFunction(() => document.querySelector('[data-total]')?.textContent === '$8,582.38');
  assert.equal(await total.innerText(), '$8,582.38', 'the server\'s total');
  const answer = refuse(data, 'POST payments:invoices/inv_new/email', 'The mailbox does not exist.');
  await submit(page).click();
  await problem(page).getByText('Saved as a draft, not sent: The mailbox does not exist.').waitFor();
  answer();
  await submit(page).click();
  await opened(page, 'invoice:inv_new');
  const made = writes(data, 'POST payments:projects/prj_maple/invoices').filter((call) => !/\/(draft|preview)$/.test(call.key));
  assert.equal(made.length, 1, 'one invoice');
  assert.deepEqual(made[0].body.obligation_ids, ['sch_maple_2']);
  assert.deepEqual(made[0].body.line_items, [{ type:'payment', obligation_id:'sch_maple_2' }, { type:'manual', description:'Extra vent', amount_cents:15000 }]);
  assert.deepEqual([made[0].body.tax_enabled, made[0].body.tax_percent], [true, 8.25]);
});

run('an invoice can be kept as a draft, and one that was sent has only its due date and note', { route:{ financeRecord:'scheduled:sch_elm_2', financeNew:'invoice' } }, async (page, data) => {
  await panel(page).locator('[data-send]').uncheck();
  await submit(page).getByText('Save draft').waitFor();
  await submit(page).click();
  await opened(page, 'invoice:inv_new');
  assert.equal(writes(data, 'POST payments:invoices/').length, 0, 'nothing was sent');
  await page.evaluate(() => window.Portal.navigation.open({ tab:'financials', financeView:'in', financeRecord:'invoice:inv_1048', financeNew:'invoice' }));
  await panel(page).getByText('Edit invoice').first().waitFor();
  await field(page, 'due_date').locator('input').fill('2027-02-01');
  assert.equal(await panel(page).locator('[data-f]').count(), 2);
  await field(page, 'due_date').locator('input').fill('2020-01-01');
  await submit(page).click();
  await field(page, 'due_date').getByText('Before the invoice\u2019s own date').waitFor();
  await field(page, 'due_date').locator('input').fill('2027-02-01');
  await submit(page).click();
  const { body } = await called(data, 'PATCH payments:invoices/inv_1048');
  assert.deepEqual(body, { due_date:'2027-02-01', notes:'' });
});

run('a draft goes out due when it says', { route:{ financeRecord:'invoice:inv_1050', financeNew:'send' } }, async (page, data) => {
  assert.equal(await field(page, 'message').locator('textarea').inputValue(), 'Your usual words.', 'what would go out is there to read');
  await field(page, 'message').locator('textarea').fill('Thank you!');
  await submit(page).click();
  const { body } = await called(data, 'POST payments:invoices/inv_1050/email');
  assert.deepEqual([body.recipient, body.message], ['office@oakridgehoa.example', 'Thank you!']);
  assert.ok(data.calls.findIndex((call) => call.key.includes('inv_1050/mark-due') || call.key.includes('inv_1050/due')) < data.calls.findIndex((call) => call.key.endsWith('/email')));
  await opened(page, 'invoice:inv_1050');
});

run('what is kept back is said before the invoice is made; what is billed already cannot be billed twice', { route:{ financeRecord:'scheduled:sch_maple_2', financeNew:'invoice' }, adjust:(data) => { data.retainage = 10; } }, async (page, data) => {
  await panel(page).getByText('Retainage held, 10%').waitFor();
  assert.equal(await panel(page).locator('[data-held-cents]').innerText(), '\u2212$842.00');
  assert.equal(await panel(page).locator('[data-due-cents]').innerText(), '$7,578.00');
  const deposit = panel(page).locator('[data-tick="obl_maple_1"]');
  assert.equal(await deposit.isDisabled(), true);
  await panel(page).getByText('On invoice 1042').waitFor();
  assert.equal(await field(page, 'message').locator('textarea').inputValue(), 'Your invoice 1051 is attached.');
  const asked = writes(data, 'POST payments:projects/prj_maple/invoices/preview').at(-1).body;
  await panel(page).locator('[data-send]').uncheck();
  await submit(page).click();
  await opened(page, 'invoice:inv_new');
  const made = writes(data, 'POST payments:projects/prj_maple/invoices').find((call) => call.key.endsWith('/invoices')).body;
  assert.deepEqual(made, asked, 'what was shown is what is made');
});

run('on a narrow screen the preview folds open', { size:'phone', route:{ financeRecord:'scheduled:sch_maple_2', financeNew:'invoice' } }, async (page) => {
  await page.waitForFunction(() => document.querySelector('[data-total]')?.textContent === '$8,420.00');
  assert.equal(await panel(page).locator('.fmi-sheet').count(), 0, 'not drawn until it is wanted');
  await panel(page).getByRole('button', { name:'Preview' }).click();
  await panel(page).locator('.fmi-sheet').waitFor();
  await shoot(page, 'in-invoice-preview-phone');
});

run('a payment says what is over, and asks for what the company needs', { route:{ financeRecord:'invoice:inv_1042', financeNew:'payment' }, adjust:(data) => { data.answers['GET payments:cost-settings'] = { ok:true, categories:[], receipts:{}, record_payment:{ required:{ check:['check_number', 'payer'] } } }; } }, async (page, data) => {
  await pick(page, 'Check');
  await amount(page).fill('9000');
  await panel(page).getByText('$580.00 more than is owed. It stays to be applied.').waitFor();
  await submit(page).click();
  await field(page, 'number').getByText('Enter the check number').waitFor();
  await field(page, 'number').locator('input').fill('77');
  await field(page, 'payer').locator('input').fill('');
  await submit(page).click();
  await field(page, 'payer').getByText('Enter who paid').waitFor();
  assert.equal(writes(data, 'POST payments:payments').length, 0);
  await field(page, 'payer').locator('input').fill('Teresa Nguyen');
  await submit(page).click();
  const { body } = await called(data, 'POST payments:payments');
  assert.deepEqual([body.amount_cents, body.metadata.payer, body.method.check_number], [900000, 'Teresa Nguyen', '77']);
});

run('a half-filled form is not lost by going elsewhere', { route:{ financeRecord:'invoice:inv_1046', financeNew:'credit' } }, async (page) => {
  await amount(page).fill('75');
  await page.evaluate(() => window.Portal.navigation.open({ tab:'financials', financeView:'jobs' }));
  await page.getByText(/Discard/).first().waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await amount(page).inputValue(), '75.00');
});

// ---- Many at once ------------------------------------------------------------------------------------------

run('Remind all: a tick each, what failed stays, nothing is sent twice', { route:{ financeNew:'remind', financeList:'overdue' }, adjust:(data) => { const elm = data.records.find((record) => record.id === 'invoice:inv_1048'); Object.assign(elm, { state:'overdue', days_late:1 }); } }, async (page, data) => {
  await submit(page).getByText('Remind 3 \u00b7 $18,200.00').waitFor();
  await panel(page).locator('[data-row="invoice:inv_1046"]').uncheck();
  await submit(page).getByText('Remind 2 \u00b7 $11,600.00').click();
  await panel(page).getByText('Sent \u00b7 teresa@example.com').waitFor();
  await panel(page).getByText('This customer has no email address.').waitFor();
  await submit(page).getByText('Remind 1 \u00b7 $3,180.00').click();
  await page.waitForFunction(() => document.querySelector('[data-submit]')?.disabled === false);
  const sent = writes(data, 'POST payments:invoices/remind');
  assert.deepEqual(sent.map((call) => call.body.invoice_ids), [['inv_1042'], ['inv_1048'], ['inv_1048']]);
  assert.equal(sent[0].body.request_id, sent[1].body.request_id);
});

run('Remind all with two hundred', { route:{ financeNew:'remind', financeList:'overdue' }, adjust:(data) => { const one = data.records.find((record) => record.id === 'invoice:inv_1042'); for (let at = 0; at < 200; at += 1) data.records.push({ ...one, id:`invoice:many_${at}`, number:String(2000 + at) }); } }, async (page, data) => {
  await submit(page).getByText(/Remind 202/).waitFor();
  await panel(page).locator('[data-all]').uncheck();
  assert.equal(await submit(page).isDisabled(), true);
  await panel(page).locator('[data-all]').check();
  await submit(page).click();
  await submit(page).getByText('Done').waitFor();
  const asked = writes(data, 'POST payments:invoices/remind');
  assert.deepEqual([asked.length, new Set(asked.flatMap((call) => call.body.invoice_ids)).size], [202, 202], 'each once');
  await submit(page).click();
  await panel(page).waitFor({ state:'detached' });
});

run('Invoice all: one invoice a project, a draft as it is, and without an address it cannot be ticked', { route:{ financeNew:'invoice_many' } }, async (page, data) => {
  assert.equal(await panel(page).locator('[data-row="scheduled:sch_elm_2"]').isDisabled(), true);
  await panel(page).getByText('No email address').waitFor();
  await submit(page).getByText('Send 2 \u00b7 $13,220.00').click();
  await called(data, 'POST payments:invoices/inv_1050/email');
  const { body } = await called(data, 'POST payments:invoice-batches/');
  assert.deepEqual([body.project_id, body.obligation_ids, body.send], ['prj_maple', ['sch_maple_2'], true]);
  await submit(page).getByText('Done').waitFor();
});

// ---- Refund, credit, apply, statement, schedule, dispute ---------------------------------------------------

run('a refund goes back the way it came, never more than was paid', { route:{ financeRecord:'payment:pay_1', financeNew:'refund' } }, async (page, data) => {
  await panel(page).getByText('Visa ending in 4242').waitFor();
  await amount(page).fill('9000');
  await submit(page).click();
  await field(page, 'amount').getByText('At most $6,000.00').waitFor();
  await amount(page).fill('500');
  const answer = refuse(data, 'POST payments:payments/pay_1/refunds', 'The processor did not answer.');
  await submit(page).getByText('Refund $500.00').click();
  await problem(page).getByText('The processor did not answer.').waitFor();
  answer();
  await submit(page).click();
  await opened(page, 'payment:pay_1');
  const [first, second] = writes(data, 'POST payments:payments/pay_1/refunds');
  assert.equal(first.body.id, second.body.id);
  assert.equal(second.body.method, undefined);
  assert.equal(second.body.credit_invoices, true, 'what it paid is not owed again');
});

run('a credit and a write-off are one form', { route:{ financeRecord:'invoice:inv_1046', financeNew:'credit' } }, async (page, data) => {
  assert.equal(await amount(page).inputValue(), '', 'a credit is for someone to say');
  await pick(page, 'Write off');
  await submit(page).getByText('Write off $6,600.00').waitFor();
  await amount(page).fill('60');
  await submit(page).getByText('Write off $60.00').click();
  const { body } = await called(data, 'POST payments:credits');
  assert.deepEqual([body.kind, body.invoice_id, body.amount_cents, !!body.request_id], ['writeoff', 'inv_1046', 6000, true]);
});

run('a payment is put on other invoices, no more than each has open', { route:{ financeRecord:'payment:pay_2', financeNew:'apply' } }, async (page, data) => {
  const rows = panel(page).locator('[data-share]');
  await rows.first().waitFor();
  const deposit = panel(page).locator('[data-share="invoice:inv_1042"] input');
  await deposit.fill('3000');
  await submit(page).click();
  await problem(page).getByText('That is more than $2,500.00').waitFor();
  await deposit.fill('2000');
  await panel(page).locator('[data-share="scheduled:sch_maple_2"] input').focus();
  assert.equal(await panel(page).locator('[data-share="scheduled:sch_maple_2"] input').inputValue(), '500.00', 'takes what is left');
  await submit(page).click();
  const call = data.calls.find((one) => one.body?.allocations) || await called(data, 'POST payments:payments/pay_2/reallocate');
  assert.deepEqual(call.body.allocations, [{ invoice_id:'inv_1042', amount_cents:200000 }, { obligation_id:'sch_maple_2', amount_cents:50000 }]);
});

run('a statement is of a customer or a project, and shows its lines before it is sent', { route:{ financeNew:'statement' } }, async (page, data) => {
  assert.equal(await submit(page).isVisible(), false);
  await field(page, 'who').locator('input').fill('teresa');
  await panel(page).getByRole('option', { name:/Teresa Nguyen/ }).first().click();
  await panel(page).getByText('Invoice 1042').waitFor();
  assert.equal(await field(page, 'to').locator('input').inputValue(), 'teresa@example.com');
  await Promise.all([page.waitForResponse((answer) => /statements\?/.test(answer.url())), pick(page, 'Everything')]);
  await submit(page).click();
  const { body } = await called(data, 'POST payments:statements/email');
  assert.deepEqual([body.contact_id, body.from, body.recipient], ['ct_prj_maple', '', 'teresa@example.com']);
});

run('the schedule: what is invoiced stays, the rest is split, renamed and dated, and adds up; autopay needs the customer\'s yes', { route:{ financeRecord:'scheduled:sch_maple_2', financeNew:'schedule' } }, async (page, data) => {
  const own = panel(page).locator('[data-term="sch_maple_2"]'), left = panel(page).locator('[data-left]');
  await panel(page).getByText('Teresa Nguyen').waitFor();
  assert.equal(await panel(page).locator('[data-row="obl_maple_1"] input').count(), 0);
  await left.getByText('Adds up to $24,340.00').waitFor();
  await own.locator('[data-label]').fill('Tear-off');
  await own.locator('[data-cents]').fill('5000');
  await left.getByText('$3,420.00 left').waitFor();
  await submit(page).click();
  await problem(page).getByText('The payments have to add up to $24,340.00').waitFor();
  await panel(page).locator('[data-add-term]').click();
  await page.keyboard.type('Dry-in');
  assert.equal(await panel(page).locator('[data-term=""] [data-cents]').inputValue(), '3,420.00', 'the new one starts with what is left');
  await panel(page).locator('[data-auto]').check();
  await submit(page).click();
  await problem(page).getByText('The customer has to agree first').waitFor();
  assert.equal(data.calls.length, 0);
  await panel(page).locator('[data-consent]').check();
  await submit(page).click();
  const { body:schedule } = await called(data, 'PUT payments:projects/prj_maple/schedule');
  assert.deepEqual(schedule.payments.map((one) => [one.obligation_id, one.label, one.amount_cents]), [['sch_maple_2', 'Tear-off', 500000], ['sch_maple_3', 'Completion', 750000], [undefined, 'Dry-in', 342000]]);
  const { body } = await called(data, 'PUT payments:projects/prj_maple/autopay');
  assert.deepEqual([body.saved_method_id, body.status, body.customer_authorized], ['pm_visa', 'active', true]);
});

run('a dispute is answered with its files, each sent once', { route:{ financeRecord:'dispute:dsp_1', financeNew:'respond' } }, async (page, data) => {
  await submit(page).click();
  await field(page, 'summary').getByText('Say in a sentence or two why the charge is right').waitFor();
  await field(page, 'summary').locator('textarea').fill('The roof was finished on time and the customer signed it off.');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), panel(page).locator('[data-f="files"] [data-add]').click()]);
  await chooser.setFiles({ name:'signed.pdf', mimeType:'application/pdf', buffer:Buffer.from('%PDF-1.4') });
  const answer = refuse(data, 'PUT payments:disputes/dsp_1', 'Try again in a minute.');
  await submit(page).click();
  await problem(page).getByText('Try again in a minute.').waitFor();
  answer();
  await submit(page).click();
  await opened(page, 'dispute:dsp_1');
  await panel(page).getByText('With FirstMate').waitFor();
  assert.equal(writes(data, 'POST payments:disputes/').length, 1);
  assert.deepEqual(writes(data, 'PUT payments:disputes/').at(-1).body.attachments, [{ media_id:'med_signed.pdf', label:'signed.pdf' }]);
});

// ---- How they behave ---------------------------------------------------------------------------------------

run('what could not be read says so and can be tried again; what was typed is asked about', { route:{ financeRecord:'invoice:inv_1046', financeNew:'credit' } }, async (page, data) => {
  await amount(page).fill('75');
  await panel(page).locator('[data-sp-close]').click();
  await page.getByText(/Discard/).first().waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await amount(page).inputValue(), '75.00');
  data.refuse['GET payments:invoices/'] = 'The server is busy.';
  await page.evaluate(() => { window.Portal.navigation.open({ tab:'financials', financeView:'in' }); });
  await page.getByRole('button', { name:/^Discard/ }).last().click();
  await panel(page).waitFor({ state:'detached' });
  await page.evaluate(() => window.Portal.navigation.open({ tab:'financials', financeView:'in', financeRecord:'invoice:inv_1042', financeNew:'send' }));
  await panel(page).getByText('The server is busy.').waitFor();
  data.refuse = {};
  await panel(page).locator('[data-act="retry"]').click();
  await submit(page).waitFor();
});

run('sent with the keyboard', { route:{ financeRecord:'invoice:inv_1046', financeNew:'credit' } }, async (page, data) => {
  await page.waitForFunction(() => document.activeElement?.closest('[data-f="amount"]'));
  await page.keyboard.type('40');
  await page.keyboard.press('Control+Enter');
  assert.equal((await called(data, 'POST payments:credits')).body.amount_cents, 4000);
});

/** What of the open panel is not inside it. */
const outside = (page) => panel(page).evaluate((root) => { const box = root.getBoundingClientRect(); return [...root.querySelectorAll('input,button,select,textarea,b,span')].filter((one) => { const own = one.getBoundingClientRect(); return own.width && !one.closest('.fmi-paper,.fmo-list') && (own.right > box.right + 1 || own.left < box.left - 1); }).map((one) => one.outerHTML.slice(0, 120)); });

test('every width: the buttons under a record', async () => {
  await Promise.all([300, 360, 390, 760].map(async (width) => {
    const { page, errors, close } = await openMoneyIn(browser, { size:{ width, height:860 }, route:{ financeView:'in' } });
    for (const id of ['invoice:inv_1042', 'scheduled:sch_maple_2', 'payment:pay_1', 'payment:pay_3', 'dispute:dsp_1']) {
      await page.evaluate((next) => window.Portal.navigation.open({ tab:'financials', financeView:'in', financeRecord:next }), id);
      await panel(page).locator('[data-foot] [data-run]').first().waitFor();
      await page.waitForTimeout(450);
      assert.deepEqual(await outside(page), [], `${id} at ${width}`);
      const feet = await panel(page).locator('[data-foot]>button').evaluateAll((all) => all.map((one) => { const box = one.getBoundingClientRect(); return [box.left, box.right]; }));
      feet.slice(1).forEach(([left], at) => assert.ok(left >= feet[at][1], `${id} at ${width}: buttons over each other`));
    }
    assert.deepEqual(errors, []);
    await close();
  }));
});

for (const [part, forms] of Object.entries({ 'taking money':['payment', 'invoice', 'send'], 'the rest':['credit', 'remind', 'schedule', 'statement', 'invoice_many'] })) test(`every width, light and dark: ${part}`, async () => {
  await Promise.all([300, 390, 760, 1180, 1440, 2000].map(async (width, at) => {
    const { page, errors, close } = await openMoneyIn(browser, { size:{ width, height:860 }, dark:at % 2 === 1, route:{ financeView:'in' } });
    for (const id of forms) {
      await page.evaluate((next) => window.Portal.navigation.open({ tab:'financials', financeView:'in', financeNew:next, ...(['remind', 'invoice_many', 'statement'].includes(next) ? {} : { financeRecord:next === 'schedule' ? 'scheduled:sch_maple_2' : next === 'invoice' ? 'scheduled:sch_maple_2' : 'invoice:inv_1042' }) }), id);
      await panel(page).locator('[data-submit]:visible,[data-f]:visible').first().waitFor();
      await page.waitForTimeout(500);
      const over = await outside(page);
      assert.deepEqual(over, [], `${id} at ${width}`);
      await shoot(page, `in-${id}-${width}`);
    }
    assert.deepEqual(errors, []);
    await close();
  }));
});
