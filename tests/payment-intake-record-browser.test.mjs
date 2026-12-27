// The shared payment form (public/libraries/payment-intake/payment-intake.js) in headless Chrome (GP-481):
// the typed amount survives choosing Card, ACH or Record; Enter takes the amount and opens card entry at once;
// until there is an amount the card pane says only "Enter payment amount to continue." (no save checkbox, refund
// policy or button before the card form); and "Record existing payment" records a payment taken elsewhere with
// kinds as buttons, optional details and the organization's required ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const INTAKE = readFileSync(new URL('../public/libraries/payment-intake/payment-intake.js', import.meta.url));

// A stand-in for Forward's element SDK: mounting draws a field and reports it ready.
const FORWARD = `window.Forward = (() => {
  const element = (kind) => ({ mount(selector, options) {
    document.querySelector(selector).innerHTML = '<div class="fake-' + kind + '">' + kind + ' entry</div>';
    setTimeout(() => options.onReady(async () => {}), 0);
    return () => {};
  } });
  return { createCardElement: async () => element('card'), createBankElement: async () => element('bank') };
})();`;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><script src="/payment-intake.js"></script></head>
<body><div id="host"></div></body></html>`;

async function page(t, width = 1000) {
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/payment-intake.js')) { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(INTAKE); return; }
    if (req.url.startsWith('/forward.js')) { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(FORWARD); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: CHROME });
  t.after(async () => { await browser.close(); await new Promise((resolve) => server.close(resolve)); });
  const tab = await browser.newPage({ viewport: { width, height: 900 } });
  await tab.goto(`http://localhost:${server.address().port}/`);
  return tab;
}

function mountForward(tab) {
  return tab.evaluate(() => {
    window.__checkouts = [];
    window.FirstMatePaymentIntake.mount(document.getElementById('host'), {
      title: 'Take a Payment',
      allowCustomAmount: true,
      methods: ['card', 'ach'],
      refundPolicy: 'Refunds follow your agreement.',
      tokenization: {
        mode: 'forward',
        sdkUrl: '/forward.js',
        publicKey: 'pk_test',
        prepare: async ({ method, amountCents }) => { window.__checkouts.push(`${method}:${amountCents}`); return { id: `co_${amountCents}`, client_secret: `cs_${amountCents}` }; }
      },
      recordExisting: { onSubmit: async () => ({ id: 'payment_1' }) }
    });
  });
}

const visible = (tab, selector) => tab.evaluate((sel) => [...document.querySelectorAll(sel)].some((node) => node.getClientRects().length > 0), selector);

test('card pane waits for an amount, keeps it across methods, and Enter opens card entry', async (t) => {
  const tab = await page(t);
  await mountForward(tab);
  assert.equal(await tab.locator('[data-fmpi-method]').count(), 3, 'Card, ACH and Record existing payment');

  await tab.click('[data-fmpi-method="card"]');
  assert.equal((await tab.textContent('[data-fmpi-forward-element]')).trim(), 'Enter payment amount to continue.');
  assert.equal(await visible(tab, '[data-fmpi-save]'), false, 'no save checkbox before the card form');
  assert.equal(await visible(tab, '[data-fmpi-refund-policy]'), false, 'no refund policy before the card form');
  assert.equal(await visible(tab, '[data-fmpi-submit]'), false, 'no button before the card form');

  await tab.fill('[data-fmpi-custom-amount]', '125.50');
  await tab.waitForSelector('.fake-card', { timeout: 3000 });
  assert.equal(await visible(tab, '[data-fmpi-save]'), true, 'the save checkbox comes with the card form');
  assert.equal(await visible(tab, '[data-fmpi-refund-policy]'), true, 'the refund policy comes with the card form');

  await tab.click('[data-fmpi-method="ach"]');
  assert.equal(await tab.inputValue('[data-fmpi-custom-amount]'), '125.50', 'choosing ACH keeps the amount');
  await tab.waitForSelector('.fake-bank', { timeout: 3000 });
  await tab.click('[data-fmpi-method="card"]');
  assert.equal(await tab.inputValue('[data-fmpi-custom-amount]'), '125.50', 'choosing Card keeps the amount');
  await tab.click('[data-fmpi-method="record"]');
  assert.equal(await tab.inputValue('[data-fmpi-custom-amount]'), '125.50', 'choosing Record keeps the amount');
});

test('Enter on the amount chooses Card and opens card entry without waiting', async (t) => {
  const tab = await page(t);
  await mountForward(tab);
  await tab.focus('[data-fmpi-custom-amount]');
  await tab.keyboard.type('80');
  await tab.keyboard.press('Enter');
  assert.equal(await tab.getAttribute('[data-fmpi-method="card"]', 'aria-pressed'), 'true');
  assert.equal(await tab.inputValue('[data-fmpi-custom-amount]'), '80');
  await tab.waitForSelector('.fake-card', { timeout: 1000 });
  assert.deepEqual(await tab.evaluate(() => window.__checkouts), ['card:8000'], 'one checkout, for the amount entered');
});

test('record existing payment: kinds as buttons, required details from the setting, nothing charged', async (t) => {
  const tab = await page(t, 390);
  await tab.evaluate(() => {
    window.__recorded = [];
    window.FirstMatePaymentIntake.mount(document.getElementById('host'), {
      title: 'Take a Payment',
      allowCustomAmount: true,
      notReadyTitle: 'Set up online payments',
      notReadyActions: [{ label: 'Record a cash or check payment', onClick: () => {} }],
      initialMethod: 'record',
      onClose: () => { window.__closed = (window.__closed || 0) + 1; },
      recordExisting: {
        required: { check: ['check_number', 'payer'], cash: ['nonsense'] },
        onSubmit: async (payment) => { window.__recorded.push({ ...payment, record: { ...payment.record, file: payment.record.file?.name || null } }); return { id: 'payment_1' }; }
      }
    });
  });
  assert.equal(await tab.locator('[data-fmpi-method]').count(), 1, 'without payments set up only recording is offered');
  assert.equal(await tab.locator('[data-fmpi-record-kind]').count(), 5);
  assert.equal(await tab.locator('select').count(), 0, 'no dropdowns');
  assert.equal(await visible(tab, '[data-fmpi-record-field="check_number"]'), false, 'check number only for a check');

  await tab.fill('[data-fmpi-custom-amount]', '1,200');
  assert.equal(await tab.isEnabled('[data-fmpi-submit]'), true, 'every detail is optional by default');
  await tab.click('[data-fmpi-record-kind="check"]');
  assert.equal(await visible(tab, '[data-fmpi-record-field="check_number"]'), true);
  assert.equal(await tab.isEnabled('[data-fmpi-submit]'), false, 'a check needs its number and payer here');
  assert.equal(await visible(tab, '[data-fmpi-required-tag="check_number"]'), true);
  await tab.fill('[data-fmpi-record-input="check_number"]', '1042');
  await tab.fill('[data-fmpi-record-input="payer"]', 'Susan Kelly');
  await tab.fill('[data-fmpi-record-input="description"]', 'Deposit');
  await tab.fill('[data-fmpi-record-input="received_at"]', '2026-12-01');
  await tab.setInputFiles('[data-fmpi-record-file-input]', { name: 'check.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  assert.match(await tab.textContent('[data-fmpi-record-file]'), /check\.pdf/);
  await tab.click('[data-fmpi-submit]');
  await tab.waitForSelector('.fmpi-success');
  assert.match(await tab.textContent('.fmpi-success'), /\$1,200\.00 was recorded\. Nothing was charged\./);
  const [recorded] = await tab.evaluate(() => window.__recorded);
  assert.equal(recorded.amountCents, 120000);
  assert.deepEqual(recorded.record, { kind: 'check', kind_label: 'Check', received_at: '2026-12-01', check_number: '1042', payer: 'Susan Kelly', description: 'Deposit', file: 'check.pdf' });
  const fits = await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  assert.equal(fits, true, 'the record pane fits a phone');
  await tab.click('.fmpi-success [data-fmpi-close]');
  assert.equal(await tab.evaluate(() => window.__closed), 1, 'Done closes the dialog the form sits in, not only the form');
});
