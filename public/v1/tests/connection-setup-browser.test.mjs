// Every connection that is not connected yet shows the one setup screen (connectionPanel.setup in
// apps/settings/connections.js): the service, its Connect button in the same place, then the facts. A sign-in that was
// started and closed shows it again, never a dead end.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
const file = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

const NAMES = {
  google_calendar: 'Google Calendar', google_ads: 'Google Ads', quickbooks: 'QuickBooks Online', facebook_lead_ads: 'Facebook Lead Ads',
  social_facebook: 'Facebook', social_instagram: 'Instagram', social_threads: 'Threads', social_google: 'Google Business Profile',
  social_youtube: 'YouTube', social_linkedin: 'LinkedIn', social_x: 'X', social_tiktok: 'TikTok',
};

/** What each connection's own route answers: never connected, or a sign-in that was started and closed. */
function state(path, kind) {
  const open = kind === 'abandoned', on = kind !== 'unavailable', account = open ? { id: 'a', status: 'authorizing', mode: 'google', revision: 1, pages: [], choices: [], counts: {}, settings: {} } : null;
  if (path.endsWith('/meta')) return { configured: { meta: on, threads: on }, account, threads: open ? { status: 'authorizing' } : null };
  if (path.endsWith('/google-ads')) return { configured: { oauth: on, forms: true }, samplesAllowed: false, connection: open ? { id: 'google_ads', mode: 'google', status: 'authorizing', signedIn: false, accessible: [], accounts: [], counts: {}, forms: { enabled: false, url: '' } } : null };
  if (/\/social\/\w+$/.test(path)) return { configured: on, limits: '', accountNoun: 'account', account };
  return { configured: { oauth: on }, samplesAllowed: false, account };
}

test('every connection that is not connected shows the same setup screen', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  try {
    let kind = 'new';
    for (const width of [1100, 375]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('**/*', (r) => {
        const path = new URL(r.request().url()).pathname;
        if (path === '/') return r.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><body style="margin:24px;font-family:sans-serif"><main class="ic-root" style="display:block"></main>' });
        if (path.startsWith('/libraries/service-icons/')) return r.fulfill({ path: file(path.slice(1)), contentType: path.endsWith('.svg') ? 'image/svg+xml' : 'image/png' });
        if (path.startsWith('/v1/integrations/')) return r.fulfill({ json: state(path, kind) });
        return r.fulfill({ status: 404, json: {} });
      });
      await page.goto('https://portal.test/');
      if (fs.existsSync(file('portal/theme.css'))) await page.addStyleTag({ path: file('portal/theme.css') });
      await page.addScriptTag({ path: file('libraries/apps/settings/connections.js') });
      await page.evaluate(() => {
        window.PlatformAPI = { appFlags: { has: () => true }, publication: { read: async () => ({ result: { status: 'ready', value: { sources: [
          { id: 'facebook_lead_ads', title: 'Facebook Lead Ads', description: '', setup: 'meta_lead_ads', ready: true, requires: [], items: [], status: 'available' }] } } }) } };
      });
      for (kind of ['new', 'abandoned', 'unavailable']) {
        const places = new Set();
        for (const [id, name] of Object.entries(NAMES)) {
          await page.evaluate(async (connection) => {
            window.handle?.destroy?.();
            const main = document.querySelector('main'), host = document.createElement('div');
            main.replaceChildren(host);
            window.handle = await FirstMateConnections.mountConnection(host, { orgId: 'roof', connection });
          }, id);
          const button = page.getByRole('button', { name: `Connect ${name}`, exact: true });
          await button.waitFor();
          const at = `${id} ${kind} ${width}`;
          assert.equal(await button.isEnabled(), kind !== 'unavailable', at);
          assert.equal(await page.locator('.cx-setup dt').count(), 3, at);
          assert.equal(await page.locator('.cx-head:visible').count(), 0, `${at}: one header`);
          assert.equal(await page.getByRole('button', { name: 'Disconnect' }).count(), 0, at);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${at}: fits`);
          const box = await button.boundingBox();
          places.add([box.x, box.y, box.width, box.height].map(Math.round).join(','));
          if (process.env.SHOTS && kind === 'new') await page.screenshot({ path: `${process.env.SHOTS}/${id}-${width}.png` });
        }
        assert.equal(places.size, 1, `the button is in one place (${kind}, ${width}): ${[...places].join(' / ')}`);
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
