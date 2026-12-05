// The batch invoicing sheet in a page (docs/architecture/batch-invoicing.md): choose with checkboxes and filters, the
// review that puts problems first with their fix, per-row sending with a failure and its retry under the same batch id,
// keyboard use, and the phone layout. The server is stubbed: no invoice is made and no email leaves this test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const shots = new URL('../../../output/invoice-batch/', import.meta.url);
const shot = (name) => new URL(name, shots).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const iso = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

const PROJECTS = [
  { project_id: 'p1', project_title: 'Full roof replacement', project_address: '12 Oak St', branch_id: 'default', branch_name: 'Main', stage: 'Install', customer: { name: 'Ada Alpha', email: 'ada@example.test' }, has_email: true, invoiced_today: null,
    obligations: [{ id: 'o1', label: 'Deposit', status: 'overdue', due_at: iso(-12), open_cents: 450000 }, { id: 'o1b', label: 'Final payment', status: 'scheduled', due_at: '', open_cents: 1350000 }], default_obligation_ids: ['o1'] },
  { project_id: 'p2', project_title: 'Gutters and downspouts', project_address: '9 Elm Ave', branch_id: 'default', branch_name: 'Main', stage: 'Install', customer: { name: 'Ben Bravo', email: '' }, has_email: false, invoiced_today: null,
    obligations: [{ id: 'o2', label: 'Progress payment', status: 'due', due_at: iso(0), open_cents: 120000 }], default_obligation_ids: ['o2'] },
  { project_id: 'p3', project_title: 'Siding repair', project_address: '4 Pine Rd', branch_id: 'default', branch_name: 'Main', stage: 'Complete', customer: { name: 'Cy Charlie', email: 'cy@example.test' }, has_email: true, invoiced_today: { id: 'inv_x', invoice_number: 'INV-261204-AB12C' },
    obligations: [{ id: 'o3', label: 'Final payment', status: 'due', due_at: iso(-2), open_cents: 380000 }], default_obligation_ids: ['o3'] },
  { project_id: 'p4', project_title: 'Storm damage roof', project_address: '77 Birch Ln', branch_id: 'default', branch_name: 'Main', stage: 'Install', customer: { name: 'Dee Delta', email: 'dee@example.test' }, has_email: true, invoiced_today: null,
    obligations: [{ id: 'o4', label: 'Deposit', status: 'overdue', due_at: iso(-30), open_cents: 300000 }, { id: 'o4b', label: 'Progress payment', status: 'partially_paid', due_at: iso(-5), open_cents: 95000 }], default_obligation_ids: ['o4', 'o4b'] },
  { project_id: 'p5', project_title: 'Window package', project_address: '3 Cedar Ct', branch_id: 'default', branch_name: 'Main', stage: 'Sold', customer: { name: 'Eve Echo', email: 'eve@example.test' }, has_email: true, invoiced_today: null,
    obligations: [{ id: 'o5', label: 'Deposit', status: 'scheduled', due_at: iso(9), open_cents: 210000 }], default_obligation_ids: [] },
  { project_id: 'p6', project_title: 'Attic insulation', project_address: '18 Maple Dr', branch_id: 'default', branch_name: 'Main', stage: 'Complete', customer: { name: 'Fay Fox', email: 'fay@example.test' }, has_email: true, invoiced_today: null,
    obligations: [{ id: 'o6', label: 'Final payment', status: 'due', due_at: iso(-1), open_cents: 64000 }], default_obligation_ids: ['o6'] }
];

async function open(viewport, { projects = PROJECTS } = {}) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('https://app.test/**', async (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css"><style>body{margin:0;font-family:Inter,Arial,sans-serif;--primary:#d93025;--primary-rgb:217,48,37}#host{height:100vh}</style></head><body><div id="host"><p style="padding:20px">Invoices tab</p></div></body></html>' }));
  await page.goto('https://app.test/');
  await page.addScriptTag({ content: await readFile(new URL('../../libraries/apps/invoices/batch.js', import.meta.url), 'utf8') });
  await page.evaluate((list) => {
    window.__calls = [];
    window.__shown = [];
    const failOnce = new Set(['p4']);
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    window.__sheet = window.FirstMateInvoiceBatch.open({
      orgId: 'org1',
      host: document.getElementById('host'),
      canSetUpPayments: true,
      startPaymentsSetup: () => { window.__setup = true; },
      onShowBatch: (id) => window.__shown.push(id),
      api: {
        candidates: async () => ({ projects: list, online_payments: false, branches: [], settings: { default_due_days: 14 } }),
        batches: async () => ({ batches: [{ id: 'b_old', created_at: '2026-12-01T15:04:00Z', created_by_name: 'Jack Holt', invoice_count: 7, total_cents: 2140000, emailed_count: 6 }] }),
        sendItem: async (orgId, batchId, body) => {
          window.__calls.push({ orgId, batchId, body });
          await wait(120);
          if (failOnce.has(body.project_id)) { failOnce.delete(body.project_id); throw new Error('The invoice email could not be sent.'); }
          const project = list.find((p) => p.project_id === body.project_id);
          const total = project.obligations.filter((o) => body.obligation_ids.includes(o.id)).reduce((s, o) => s + o.open_cents, 0);
          return { ok: true, item: { project_id: body.project_id, invoice_id: `inv_${body.project_id}`, invoice_number: `INV-261204-${body.project_id.toUpperCase()}`, total_cents: total, created: true, sent: body.send, recipient: body.recipient || '', already_sent: false } };
        }
      }
    });
  }, projects);
  await page.locator('.ib-row[data-row]').first().or(page.locator('.ib-state')).first().waitFor();
  await page.waitForTimeout(250);
  return { browser, page, errors };
}
const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && [...document.querySelectorAll('.ib-sheet *')].filter((el) => !el.closest('.ib-scroll')).every((el) => { const r = el.getBoundingClientRect(); return r.width === 0 || (r.right <= window.innerWidth + 1); }));

test('choose, review with problems first, send with a failure and retry it under the same batch', async () => {
  await mkdir(shots, { recursive: true });
  const { browser, page, errors } = await open({ width: 1280, height: 820 });
  try {
    const sheet = page.getByRole('dialog', { name: 'Batch invoice' });
    // Rows with something due are checked; the one with only a later payment is not.
    assert.equal(await page.locator('.ib-row[data-row]').count(), 6);
    assert.equal(await page.locator('.ib-row[data-row].checked').count(), 5);
    assert.equal(await page.locator('.ib-row[data-row="p5"]').getAttribute('aria-selected'), 'false');
    await sheet.getByText('5 of 6 selected').waitFor();
    assert.match(await page.locator('.ib-row[data-row="p1"] .ib-when').innerText(), /12 days late/);
    assert.match(await page.locator('.ib-row[data-row="p2"] .ib-mail').innerText(), /No email/);
    await page.screenshot({ path: shot('choose-1280.png') });

    // Filters only change what is shown; the footer counts every checked row and says when some are hidden.
    await sheet.getByRole('button', { name: /^Overdue/ }).click();
    assert.equal(await page.locator('.ib-row[data-row]').count(), 2);
    await sheet.getByRole('button', { name: /^Not due yet/ }).click();
    await sheet.getByText('5 checked rows are hidden by filters').waitFor();
    await sheet.getByRole('button', { name: 'Clear filters' }).click();
    await page.getByLabel('Search customers, projects, addresses').fill('fox');
    assert.equal(await page.locator('.ib-row[data-row]').count(), 1);
    await page.getByLabel('Search customers, projects, addresses').fill('');

    // Keyboard: down into the rows, Space unchecks, → opens, Space again checks.
    await page.getByLabel('Search customers, projects, addresses').press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.row), 'p1');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.row), 'p5');
    await page.keyboard.press('Space');
    assert.equal(await page.locator('.ib-row[data-row="p5"]').getAttribute('aria-selected'), 'true');
    assert.match(await page.locator('.ib-row[data-row="p5"] .ib-amt').innerText(), /\$2,100/, 'a row with nothing due yet bills its first payment');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('[data-ib-detail="p5"]').count(), 1, '→ opens the row');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('[data-ib-detail="p5"]').count(), 0, '← closes it');
    await page.keyboard.press('Space');
    assert.equal(await page.locator('.ib-row[data-row="p5"]').getAttribute('aria-selected'), 'false');

    // Open Ada's row: bill the final payment too, and write her own message.
    await page.locator('.ib-row[data-row="p1"] [data-ib-open]').click();
    const detail = page.locator('[data-ib-detail="p1"]');
    await detail.getByText('Final payment').click();
    assert.match(await page.locator('.ib-row[data-row="p1"] .ib-amt').innerText(), /\$18,000/);
    await detail.getByRole('button', { name: 'Write one for this customer' }).click();
    await detail.locator('[data-ib-own-message]').fill('Thanks Ada, both payments are on this one.');
    await page.screenshot({ path: shot('choose-open-row-1280.png') });

    await sheet.getByRole('button', { name: 'Review 5 invoices' }).click();
    // Problems first, with their fixes; Send waits for them.
    await sheet.getByText('2 need attention').waitFor();
    await sheet.getByText('No email address').waitFor();
    await sheet.getByText('Already invoiced today (INV-261204-AB12C)').waitFor();
    await sheet.getByText('Customers can’t pay online yet').waitFor();
    const sendAll = sheet.locator('[data-ib-send-all]');
    assert.equal(await sendAll.isDisabled(), true);
    await page.screenshot({ path: shot('review-1280.png'), fullPage: false });

    const ben = page.locator('[data-review="p2"]');
    await ben.locator('[data-ib-fix-email]').fill('not-an-email');
    await ben.getByRole('button', { name: 'Use this address' }).click();
    await sheet.getByText('That email address doesn’t look right').waitFor();
    await page.locator('[data-review="p2"] [data-ib-fix-email]').fill('ben@example.test');
    await page.locator('[data-review="p2"]').getByRole('button', { name: 'Use this address' }).click();
    await page.locator('[data-review="p3"]').getByRole('button', { name: 'Skip' }).click();
    await page.locator('[data-ib-message]').fill('Thank you for choosing us.');
    assert.equal(await sendAll.isDisabled(), false);
    assert.match(await sendAll.innerText(), /Send 4 invoices · \$23,790/);

    await sendAll.click();
    await sheet.getByText('3 done · 1 didn’t go out').waitFor({ timeout: 5000 });
    assert.match(await page.locator('[data-send-row="p4"]').innerText(), /Didn’t go out: The invoice email could not be sent\./);
    await page.screenshot({ path: shot('sent-partial-1280.png') });
    const calls = await page.evaluate(() => window.__calls);
    const batchId = calls[0].batchId;
    assert.ok(/^b_[a-z0-9]+$/.test(batchId));
    assert.ok(calls.every((call) => call.batchId === batchId));
    const ada = calls.find((call) => call.body.project_id === 'p1').body;
    assert.deepEqual(ada.obligation_ids.sort(), ['o1', 'o1b']);
    assert.equal(ada.message, 'Thanks Ada, both payments are on this one.');
    assert.equal(ada.include_portal_link, true);
    const benCall = calls.find((call) => call.body.project_id === 'p2').body;
    assert.equal(benCall.recipient, 'ben@example.test');
    assert.equal(benCall.message, 'Thank you for choosing us.');
    assert.equal(calls.some((call) => call.body.project_id === 'p3'), false, 'the skipped row is not sent');

    await sheet.getByRole('button', { name: 'Retry 1' }).click();
    await sheet.getByText('4 invoices sent').waitFor({ timeout: 5000 });
    const retried = (await page.evaluate(() => window.__calls)).filter((call) => call.body.project_id === 'p4');
    assert.equal(retried.length, 2);
    assert.equal(retried[1].batchId, batchId, 'a retry reuses the batch id, so the server finds the same invoice');
    await page.screenshot({ path: shot('sent-1280.png') });
    await sheet.getByRole('button', { name: 'See these invoices' }).click();
    assert.deepEqual(await page.evaluate(() => window.__shown), [batchId]);
    assert.equal(await page.locator('.ib-sheet').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('phone width: rows are cards, filters scroll, nothing overflows; past batches and Escape', async () => {
  const { browser, page, errors } = await open({ width: 390, height: 844 });
  try {
    assert.ok(await fits(page), 'nothing runs off a phone screen');
    const card = await page.locator('.ib-row[data-row="p1"]').boundingBox();
    assert.ok(card.width > 340, 'a row is a full-width card');
    await page.screenshot({ path: shot('choose-390.png') });
    await page.locator('.ib-row[data-row="p4"] [data-ib-open]').click();
    await page.screenshot({ path: shot('choose-open-row-390.png') });
    await page.getByRole('button', { name: 'Review 5 invoices' }).click();
    await page.getByText('2 need attention').waitFor();
    assert.ok(await fits(page));
    await page.screenshot({ path: shot('review-390.png') });
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('button', { name: 'Past batches' }).click();
    await page.getByText('7 invoices · $21,400').waitFor();
    await page.screenshot({ path: shot('past-390.png') });
    await page.keyboard.press('Escape');
    await page.locator('.ib-row[data-row]').first().waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-ib-detail="p4"]').count(), 0, 'Escape closes the open row first');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.ib-sheet').count(), 0, 'Escape closes the sheet when nothing was reviewed');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('nothing to invoice', async () => {
  const { browser, page } = await open({ width: 900, height: 600 }, { projects: [] });
  try {
    await page.getByText('Nothing to invoice').waitFor();
    await page.screenshot({ path: shot('empty-900.png') });
  } finally { await browser.close(); }
});
