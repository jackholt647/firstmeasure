// GP-243: another tab starts a filled-in email in the project Comms tab (the Customer portal tab's Email):
// Portal.modules.commsTab.composeEmail({ to, subject, body, button }) opens the New email draft with the link shown
// and sent as a button. Without email set up it opens the Overview, whose Set up email card is the way in, and the
// draft opens once the Communications setup turns email on. Runs the real files in Chromium with the API stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ORIGIN = 'http://fm.test';
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><script>window.FirstMateEmbeddableApps={registerApp(app){window.__commsApp=app;}};</script>
  <script src="/libraries/channels-ui/channels-ui.js"></script>
  <script src="/libraries/apps/comms/communications-ui.js"></script><script src="/libraries/apps/comms/workspace.js"></script><script src="/libraries/apps/comms/project.js"></script></head>
  <body style="margin:0;font-family:Arial"><div id="panel" style="height:700px"></div></body></html>`;
const URL_ = 'https://dev.1m8.ai/customer_portal/?id=abc-123';
const DRAFT = { to: 'pat@example.com', subject: 'Your project portal', body: 'Here is your private portal for this project:', button: { label: 'Open your project portal', url: URL_ } };

async function open(browser, off = []) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    if (!/\.(js|css)$/.test(url.pathname)) return route.fulfill({ status: 404, body: '' });
    let body = '';
    try { body = readFileSync(new URL(`../public${url.pathname}`, import.meta.url), 'utf8'); } catch { return route.fulfill({ status: 404, body: '' }); }
    return route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body });
  });
  await page.addInitScript((off) => {
    window.__APP = { userOrgId: 'org_1', userId: 'user_1' };
    window.__off = off;
    window.__sent = [];
    const overview = { channels: {}, contacts: [{ id: 'c1', name: 'Pat Example', email: 'other@example.com', primary: true }] };
    window.CommsAPI = {
      overview: async () => ({ overview }),
      email: { threads: async () => ({ threads: [] }), send: async (_org, _project, body) => { window.__sent.push(body); return new Promise(() => {}); } },
      sms: { conversation: async () => ({ conversations: [] }) },
      chat: { conversations: async () => ({ conversations: [] }) },
      customerUrl: (org, path) => `/v1/comms/organizations/${org}/${path}`,
      customer: async () => ({}),
    };
    window.FirstMateGuides = { play: async () => ({ status: 'completed' }) };
    window.Portal = { can: (key) => !window.__off.includes(key) };
  }, off);
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Portal.CommunicationsUI.cssLoaded() && window.FirstMateChannels?.composerWidgets);
  await page.evaluate(() => { window.__commsApp.mount({ panelRoot: document.getElementById('panel'), project: { id: 'project_1' }, active: true }); });
  await page.waitForSelector('[data-co-content] .fmco-cards');
  return { page, errors };
}

test('composeEmail opens a filled-in new email with the link as a button, and sends it as one', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await open(browser);
    assert.equal(await page.evaluate((draft) => Portal.modules.commsTab.composeEmail(draft), DRAFT), true);
    await page.waitForSelector('[data-co-composer="compose"] [data-co-composer-input] a');
    assert.equal(await page.locator('.fmco-tab.active').getAttribute('data-co-tab'), 'email');
    assert.equal(await page.locator('[data-co-email-to]').inputValue(), 'pat@example.com', 'to the address given, not the primary contact');
    assert.equal(await page.locator('[data-co-email-subject]').inputValue(), 'Your project portal');
    const link = page.locator('[data-co-composer-input] a');
    assert.equal(await link.getAttribute('href'), URL_);
    assert.equal(await link.innerText(), 'Open your project portal');
    assert.match(await link.getAttribute('style'), /display:\s*inline-block/, 'the link is drawn as a button');

    await page.locator('[data-co-email-send]').click();
    await page.waitForFunction(() => window.__sent.length === 1);
    const sent = await page.evaluate(() => window.__sent[0]);
    assert.deepEqual(sent.to, ['pat@example.com']);
    assert.equal(sent.subject, 'Your project portal');
    assert.match(sent.text, /Here is your private portal for this project:/);
    assert.match(sent.html, new RegExp(`<a href="${URL_.replace(/[?.]/g, '\\$&')}"[^>]*style="display:inline-block;[^"]*background:#155eef`), 'the HTML part has the button');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('without email set up, composeEmail shows the Set up email card and opens the draft once email is on', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await open(browser, ['comms.email']);
    assert.equal(await page.evaluate((draft) => Portal.modules.commsTab.composeEmail(draft), DRAFT), false);
    assert.equal(await page.locator('.fmco-tab.active').getAttribute('data-co-tab'), 'overview');
    assert.equal(await page.locator('[data-co-setup="email"]').isVisible(), true, 'the usual Set up email card');

    await page.evaluate(() => { window.__off = []; window.dispatchEvent(new Event('fm:comms:setup-changed')); });
    await page.waitForSelector('[data-co-composer="compose"]');
    assert.equal(await page.locator('[data-co-email-to]').inputValue(), 'pat@example.com');
    assert.equal(await page.locator('[data-co-email-subject]').inputValue(), 'Your project portal');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
