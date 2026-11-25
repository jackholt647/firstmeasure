// GP-234: the project Comms tab has one Send button. Its menu lists the channels the person has (Email, Text, Call)
// and each opens that channel's own new-message flow at once: the New email draft, the New text composer, or the
// project's call tray. On a phone it is an icon beside the search, so the header stays one row. Runs the real files
// in Chromium with the comms API stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const file = (name) => readFileSync(new URL(`../public/libraries/apps/comms/${name}`, import.meta.url), 'utf8');
const ORIGIN = 'http://fm.test';
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><script>window.FirstMateEmbeddableApps={registerApp(app){window.__commsApp=app;}};</script>
  <script src="/libraries/apps/comms/communications-ui.js"></script><script src="/libraries/apps/comms/workspace.js"></script><script src="/libraries/apps/comms/project.js"></script></head>
  <body style="margin:0;font-family:Arial"><div id="panel" style="height:700px"></div></body></html>`;

async function open(browser, viewport, off = []) {
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    const name = url.pathname.split('/').pop();
    if (!/\.(js|css)$/.test(name)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: name.endsWith('.css') ? 'text/css' : 'text/javascript', body: file(name) });
  });
  await page.addInitScript((off) => {
    window.__APP = { userOrgId: 'org_1', userId: 'user_1' };
    window.trays = [];
    const overview = { channels: {}, contacts: [{ id: 'c1', name: 'Pat Example', email: 'pat@example.com', phone: '+15555550123', primary: true }] };
    window.CommsAPI = {
      overview: async () => ({ overview }),
      email: { threads: async () => ({ threads: [] }) },
      sms: { conversation: async () => ({ conversations: [] }) },
      chat: { conversations: async () => ({ conversations: [] }) },
      customerUrl: (org, path) => `/v1/comms/organizations/${org}/${path}`,
      customer: async (_org, path) => path.startsWith('calls?') ? { calls: [], next_cursor: '' } : {},
    };
    const status = { channels: { texts: 'ready', calls: 'ready' }, permissions: {} };
    window.Portal = {
      can: (key) => !off.includes(key),
      CustomerPhone: { status, refreshStatus: async () => status, open: async () => true },
      ProjectCallTray: { open: async (input) => { window.trays.push(input); return true; } },
    };
  }, off);
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Portal.CommunicationsUI.cssLoaded());
  await page.evaluate(() => { window.__commsApp.mount({ panelRoot: document.getElementById('panel'), project: { id: 'project_1' }, active: true }); });
  await page.waitForSelector('[data-co-content] .fmco-cards');
  return { page, errors };
}

const menu = (page) => page.locator('[data-co-send-channel]').allInnerTexts();
async function pick(page, channel) {
  await page.locator('[data-co-send-toggle]').click();
  await page.locator(`[data-co-send-channel="${channel}"]`).click();
  assert.equal(await page.locator('[data-co-send-menu]').isHidden(), true, 'a pick closes the menu');
}

test('Send opens a new email, a new text or the call tray from any view', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await open(browser, { width: 1200, height: 800 });
    assert.equal(await page.locator('[data-co-send-menu]').isHidden(), true);
    await page.locator('[data-co-send-toggle]').click();
    assert.deepEqual(await menu(page), ['Email', 'Text', 'Call']);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-co-send-menu]').isHidden(), true, 'Escape closes the menu');

    await pick(page, 'email');
    await page.waitForSelector('[data-co-composer="compose"]');
    assert.equal(await page.locator('.fmco-tab.active').getAttribute('data-co-tab'), 'email');
    assert.equal(await page.locator('[data-co-email-to]').inputValue(), 'pat@example.com', 'to the primary contact');

    await pick(page, 'sms');
    await page.waitForSelector('[data-co-composer="sms-compose"]');
    assert.equal(await page.locator('.fmco-tab.active').getAttribute('data-co-tab'), 'sms');
    assert.equal(await page.locator('[data-co-sms-to]').inputValue(), '+15555550123');

    await pick(page, 'calls');
    await page.waitForFunction(() => window.trays.length === 1);
    assert.equal(await page.locator('.fmco-tab.active').getAttribute('data-co-tab'), 'calls');
    assert.deepEqual(await page.evaluate(() => window.trays), [{ project_id: 'project_1' }]);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('Send lists only the channels the person has, and fits a phone header', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const { page, errors } = await open(browser, { width: 390, height: 844 }, ['comms.sms']);
    await page.locator('[data-co-send-toggle]').click();
    assert.deepEqual(await menu(page), ['Email', 'Call']);
    const middles = await page.evaluate(() => ['.fmco-search', '[data-co-send-toggle]', '[data-co-settings]'].map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return r.top + r.height / 2; }));
    assert.ok(Math.max(...middles) - Math.min(...middles) < 2, `search, Send and settings share one row (${middles})`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing overflows sideways');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
