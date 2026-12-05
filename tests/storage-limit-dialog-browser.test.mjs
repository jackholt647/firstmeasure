// GP-526: an upload the server refuses for the organization's storage opens a dialog that offers more storage, not an
// error toast; the toast the caller shows with the same words is dropped, a batch of refusals opens one dialog, and a
// person who cannot see billing is told to ask an administrator. Run with CHROME_PATH.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ui = readFileSync(new URL('../public/libraries/platform-ui/platform-ui.js', import.meta.url), 'utf8');
const api = readFileSync(new URL('../public/libraries/platform-api/platform-api.js', import.meta.url), 'utf8');

async function page(browser, perms) {
  const tab = await browser.newPage();
  await tab.route('https://fm.test/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/organizations/org_1/media')) {
      const used = route.request().headers()['x-test-grace'] === 'used';
      return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(used
        ? { ok: false, error: 'storage_grace_used', message: 'You have used the extra storage too. Get more storage or remove files to keep adding.' }
        : { ok: false, error: 'billing_storage_allowance', message: 'That would put you over your storage limit. Get more storage or remove files first.' }) });
    }
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><body></body>' });
  });
  await tab.goto('https://fm.test/portal/');
  await tab.evaluate((perms) => {
    window.__APP = { userOrgId: 'org_1' };
    window.navigated = [];
    window.Portal = { util: { hasPerm: (key) => perms.includes(key) }, navigation: { navigate: (route) => window.navigated.push(route) } };
  }, perms);
  await tab.addScriptTag({ content: ui });
  await tab.addScriptTag({ content: api });
  await tab.evaluate(() => window.PlatformAPI.configure({ baseUrl: 'https://fm.test/v1/platform' }));
  return tab;
}

const refuse = (tab, header = {}) => tab.evaluate(async (header) => {
  try { await window.PlatformAPI.request('/organizations/org_1/media', { method: 'POST', body: {}, headers: header }); return null; }
  catch (error) {
    // What an app does with a failed upload.
    window.PlatformUI.showToast('Upload failed', error.message, false);
    return { code: error.code, storageLimit: error.storageLimit === true };
  }
}, header);

test('a refused upload opens one storage dialog with Get more storage, and no error toast', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const tab = await page(browser, ['manage_platform_billing']);
    const [first] = await Promise.all([refuse(tab), refuse(tab), refuse(tab)]);
    assert.deepEqual(first, { code: 'billing_storage_allowance', storageLimit: true });
    const dialog = await tab.evaluate(() => ({
      dialogs: document.querySelectorAll('[data-dialog-ok]').length,
      text: document.body.innerText,
      toast: document.getElementById('fmToast')?.classList.contains('show') === true
    }));
    assert.equal(dialog.dialogs, 1, 'one dialog for the batch');
    assert.match(dialog.text, /Storage limit reached/);
    assert.match(dialog.text, /over your storage limit/);
    assert.match(dialog.text, /Get more storage/);
    assert.equal(dialog.toast, false, 'the error toast with the same words is dropped');
    // Get more storage without the billing library goes to Billing › Storage.
    await tab.click('[data-dialog-ok]');
    await tab.waitForFunction(() => window.navigated.length === 1);
    assert.deepEqual(await tab.evaluate(() => window.navigated[0]), { tab: 'company_settings', sub: 'billing', settingsView: 'storage' });
    // An unrelated toast still shows.
    await tab.evaluate(() => window.PlatformUI.showToast('Saved', 'Your photo was added'));
    assert.equal(await tab.evaluate(() => document.getElementById('fmToast')?.classList.contains('show')), true);
  } finally { await browser.close(); }
});

test('past the extra storage it says so, and someone without billing is told to ask an administrator', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const tab = await page(browser, []);
    assert.equal((await refuse(tab, { 'x-test-grace': 'used' }))?.code, 'storage_grace_used');
    const text = await tab.evaluate(() => document.body.innerText);
    assert.match(text, /You're out of storage/);
    assert.match(text, /Ask a billing administrator to get more storage\./);
    assert.doesNotMatch(text, /Get more storage\n/);
  } finally { await browser.close(); }
});
