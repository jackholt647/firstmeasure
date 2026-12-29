// Apple Pay and Google Pay in the shared payment form (public/libraries/payment-intake/payment-intake.js), in headless
// Chrome with a stand-in for Forward's script: shown only when the checkout names the wallet for this very domain and
// the device has it, paying the same checkout, and never keeping a card (docs/architecture/payments.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const INTAKE = readFileSync(new URL('../public/libraries/payment-intake/payment-intake.js', import.meta.url));
const SDK = `window.__made=[];window.__mounted={};window.__gone=[];
const make=(id)=>async(args)=>{window.__made.push([id,args]);return{mount(selector,options){const spot=document.querySelector(selector);spot.innerHTML='<button type="button" data-'+id+' style="height:44px;border:0;border-radius:6px;background:#000;color:#fff">'+id+'</button>';window.__mounted[id]=options;return()=>window.__gone.push(id);}}};
window.Forward={isApplePaySupported:()=>window.__apple!==false,isGooglePaySupported:async()=>window.__google!==false,createApplePayButton:make('apple'),createGooglePayButton:make('google'),createCardElement:make('card'),createBankElement:make('bank')};`;

let browser, server, origin;
test.before(async () => {
  server = http.createServer((req, res) => {
    const js = { '/payment-intake.js': INTAKE, '/sdk.js': SDK }[req.url];
    res.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html' });
    res.end(js || '<!doctype html><html><head><meta charset="utf-8"><script src="/payment-intake.js"></script></head><body><div id="host"></div></body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://localhost:${server.address().port}/`;
  browser = await chromium.launch({ executablePath: CHROME });
});
test.after(async () => { await browser?.close(); await new Promise((resolve) => server.close(resolve)); });

const BOTH = { label: 'Summit Roofing', apple_pay: { domains: ['localhost'] }, google_pay: { merchant_id: 'BCR2TEST', domains: ['localhost'] } };
async function open(wallets, { method = 'card', apple = true, google = true, refuse = false, viewport = { width: 1000, height: 800 } } = {}) {
  const tab = await browser.newPage({ viewport });
  await tab.goto(origin);
  await tab.evaluate(({ wallets, method, apple, google, refuse }) => {
    Object.assign(window, { __apple: apple, __google: google, __submitted: [] });
    window.FirstMatePaymentIntake.mount(document.getElementById('host'), {
      title: 'Pay', amountCents: 125050, methods: ['card', 'ach'], allowSavePaymentMethod: true, submitLabel: 'Pay $1,250.50',
      tokenization: { mode: 'forward', sdkUrl: '/sdk.js', publicKey: 'pk_test', prepare: async () => ({ id: 'checkout_1', client_secret: 'pi_secret', amount_cents: 125050, currency: 'USD', ...(wallets ? { wallets } : {}) }) },
      onSubmit: async (submitted) => { window.__submitted.push(submitted); if (refuse) throw new Error('The card was declined.'); return { ok: true }; }
    });
    document.querySelector(`[data-fmpi-method="${method}"]`).click();
  }, { wallets, method, apple, google, refuse });
  await tab.waitForFunction((id) => window.__mounted?.[id], method === 'ach' ? 'bank' : 'card');
  await tab.waitForTimeout(100);
  return tab;
}
const shown = (tab) => tab.evaluate(() => [...document.querySelectorAll('[data-fmpi-wallet]')].filter((node) => node.offsetParent).map((node) => node.dataset.fmpiWallet));

test('nothing is offered until a wallet is set up, for this domain, on a device that has it', async () => {
  for (const [wallets, options, expected] of [
    [null, {}, []],
    [{ ...BOTH, apple_pay: { domains: ['pay.example.com'] } }, {}, ['google_pay']],
    [BOTH, { google: false }, ['apple_pay']],
    [BOTH, { method: 'ach' }, []],
    [BOTH, {}, ['apple_pay', 'google_pay']]
  ]) {
    const tab = await open(wallets, options);
    assert.deepEqual(await shown(tab), expected, JSON.stringify([wallets, options]));
    assert.equal(await tab.evaluate(() => { const box = document.querySelector('[data-fmpi-wallets]'); return !!box && !!box.offsetParent; }), expected.length > 0);
    await tab.close();
  }
});

test('a wallet pays the same checkout for the same amount, under the business name, and keeps no card', async () => {
  const tab = await open(BOTH);
  const seen = await tab.evaluate(() => ({ made: Object.fromEntries(window.__made), apple: window.__mounted.apple.applePayPaymentRequest, google: window.__mounted.google.googlePayPaymentDataRequest }));
  assert.deepEqual(seen.made.google, { apiKey: 'pk_test', clientSecret: 'pi_secret', merchantId: 'BCR2TEST' });
  assert.deepEqual(seen.made.apple, { apiKey: 'pk_test', clientSecret: 'pi_secret' });
  assert.deepEqual(seen.apple.total, { label: 'Summit Roofing', type: 'final', amount: '1250.50' });
  assert.equal(seen.google.transactionInfo.totalPrice, '1250.50');
  await tab.check('[data-fmpi-save]');
  const goneBeforeAnswer = await tab.evaluate(async () => { await window.__mounted.apple.onSuccess({ token: 'pm_wallet' }); return window.__gone.length; });
  assert.equal(goneBeforeAnswer, 0, "the wallet's sheet gets its answer before its button goes");
  await tab.waitForSelector('.fmpi-success');
  const [submitted] = await tab.evaluate(() => window.__submitted);
  assert.deepEqual([submitted.payment_method_id, submitted.checkout_id, submitted.save_method, submitted.savePaymentMethod, submitted.wallet], ['pm_wallet', 'checkout_1', false, false, 'apple_pay']);
  await tab.close();
});

test('a refused wallet payment tells the wallet and leaves the form to try again', async () => {
  const tab = await open(BOTH, { refuse: true, viewport: { width: 390, height: 800 } });
  assert.equal(await tab.evaluate(() => window.__mounted.google.onSuccess({ token: 'pm_wallet' }).then(() => 'paid', (error) => error.message)), 'The card was declined.');
  assert.equal(await tab.textContent('[data-fmpi-forward-error]'), 'The card was declined.');
  assert.deepEqual(await shown(tab), ['apple_pay', 'google_pay']);
  if (process.env.SHOT) await tab.screenshot({ path: process.env.SHOT });
  await tab.close();
});
