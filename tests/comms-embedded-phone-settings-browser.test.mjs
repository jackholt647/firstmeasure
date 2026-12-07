// GP-79: Communications settings show Settings › Phone Settings inside the app, instead of taking the person to the
// organization's Settings: the same page Settings mounts (FirstMatePhoneSettings through sms-registration.js).
// GP-623: they open from a gear at the right end of the header in the shared settings window (AppChrome.settingsModal),
// over the view, which stays as it was; Phone setup and App layout are its tabs, and an older link to the Settings view
// (communicationsView 'setup') opens the window over the default view and names that view in the route again.
// Runs the real comms files, app-chrome.js and sms-registration.js in Chromium; the header, strip and phone page are stubs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FILES = {
  'communications-ui.js': '../public/libraries/apps/comms/communications-ui.js',
  'workspace.js': '../public/libraries/apps/comms/workspace.js',
  'communications.css': '../public/libraries/apps/comms/communications.css',
  'app-chrome.js': '../public/libraries/app-runtime/app-chrome.js',
  'sms-registration.js': '../public/libraries/apps/settings/sms-registration.js',
};
const file = (name) => readFileSync(new URL(FILES[name], import.meta.url), 'utf8');
const ORIGIN = 'http://fm.test';
const STUBS = `
  window.__APP = { userOrgId: 'org_1', userId: 'user_1' };
  window.__route = { tab: 'chat', communicationsView: 'history' };
  window.FirstMateEmbeddableApps = { escapeHtml: (value) => String(value ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';') };
  window.__routes = []; window.__phoneMounts = []; window.__destroyed = 0;
  window.PlatformAPI = { appFlags: { has: (group, flag) => group === 'apps' && flag === 'comms' } };
  window.CommsAPI = { customer: () => new Promise(() => {}) };
  window.Portal = { CustomerPhone: { refreshStatus: () => new Promise(() => {}) }, navigation: {
    read: () => window.__route, registerSchema() {}, registerHandler() {},
    push: (patch) => window.__routes.push(['push', patch]), navigate: (patch) => window.__routes.push(['navigate', patch]),
    replace: (patch) => window.__routes.push(['replace', patch]),
    write: (patch) => window.__routes.push(['write', patch]), applyCurrent() {} } };
  window.FirstMatePhoneSettings = { mount: async (root, options) => {
    window.__phoneMounts.push({ inWindow: !!root.closest('.fm-settings-modal [data-settings-modal-host]'), orgId: options.orgId, initialTab: options.initialTab, registration: typeof options.registration });
    root.innerHTML = '<div class="ph"><nav class="ph-nav"><button type="button" data-tab="personal" aria-current="page">My Phone</button><button type="button" data-tab="numbers" aria-current="false">Numbers &amp; Users</button></nav></div>';
    return { destroy: () => { window.__destroyed += 1; } };
  } };`;
// The real app-chrome.js (its settings window), with the header, strip and group drawn by stubs.
const CHROME_STUBS = `Object.assign(window.AppChrome, {
    header: (options) => '<div data-app-header><div class="app-header-tools">' + (options.actions || '') + '</div></div>',
    tabs: () => '', tabStrip: () => '', resolve: (group, view) => ['inbox', 'lists', 'followups', 'history', 'center'].includes(view) ? view : 'history',
    settings: () => '<form class="app-layout" data-app-layout="communications"><h2>App layout</h2></form>',
  });`;
const PAGE = `<!doctype html><html><head><script>${STUBS}</script>
  <script src="/libraries/app-runtime/app-chrome.js"></script><script>${CHROME_STUBS}</script>
  <script src="/libraries/apps/settings/sms-registration.js"></script>
  <script src="/libraries/apps/comms/communications-ui.js"></script><script src="/libraries/apps/comms/workspace.js"></script></head>
  <body style="margin:0"><div id="app" style="height:800px"></div></body></html>`;

async function open(browser, route) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  await page.route(`${ORIGIN}/**`, (request) => {
    const name = new URL(request.request().url()).pathname.split('/').pop();
    if (!FILES[name]) return request.fulfill({ contentType: 'text/html', body: PAGE });
    return request.fulfill({ contentType: name.endsWith('.css') ? 'text/css' : 'text/javascript', body: file(name) });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.evaluate((value) => { window.__route = value; window.__handle = Portal.CommunicationsWorkspace.mount(document.getElementById('app'), {}); }, route);
  await page.waitForFunction(() => Portal.CommunicationsUI.cssLoaded());
  return page;
}

test('the Communications gear opens Phone Settings in the shared settings window over the view', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await open(browser, { tab: 'chat', communicationsView: 'history' });
    const gear = page.locator('[data-app-header] .app-header-tools > button[data-comms-settings]');
    assert.equal(await gear.getAttribute('aria-label'), 'Communications settings');
    assert.equal(await gear.locator('i.fa-gear').count(), 1, 'a gear icon button');
    assert.equal(await page.locator('[data-view="setup"]').count(), 0, 'Settings is not one of the app\'s tabs');
    await gear.click();
    await page.waitForFunction(() => window.__phoneMounts.length === 1 && document.querySelector('[data-phone-settings] .ph-nav'));

    const mounted = await page.evaluate(() => window.__phoneMounts[0]);
    assert.deepEqual(mounted, { inWindow: true, orgId: 'org_1', initialTab: 'personal', registration: 'function' }, 'the Settings page, in the shared window');
    assert.equal(await page.locator('.fm-settings-modal-title').textContent(), 'Communications settings');
    assert.deepEqual(await page.locator('[data-settings-modal-tab]').allTextContents(), ['Phone setup', 'App layout']);
    const routes = await page.evaluate(() => window.__routes);
    assert.equal(routes.some(([, patch]) => patch.tab === 'company_settings'), false, 'never sent to organization Settings');
    assert.equal(routes.some(([, patch]) => ['setup', 'layout'].includes(patch.communicationsView)), false, 'Settings is not a view in the route');
    assert.equal(await page.locator('.fmcm-view [data-phone-settings]').count(), 0, 'the view under the window stays the view');
    // The app's button styles do not reshape the page's menu (communications.css).
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('[data-phone-settings] .ph-nav button')).justifyContent), 'flex-start');

    await page.click('[data-settings-modal-tab="layout"]');
    await page.waitForFunction(() => window.__destroyed === 1 && document.querySelector('.fm-settings-modal [data-app-layout="communications"]'));
    await page.click('[data-settings-modal-close]');
    assert.equal(await page.locator('.fm-settings-modal').count(), 0, 'X closes the window');

    await gear.click();
    await page.waitForFunction(() => window.__phoneMounts.length === 2);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__destroyed === 2 && !document.querySelector('.fm-settings-modal'));
    await page.evaluate(() => window.__handle.destroy());
    assert.equal(await page.evaluate(() => window.__destroyed), 2, 'taken down once each time the window closes');
  } finally {
    await browser.close();
  }
});

test('an older link to the Settings view opens the window over the default view and puts that view in the route', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await open(browser, { tab: 'chat', communicationsView: 'setup' });
    await page.waitForFunction(() => window.__phoneMounts.length === 1 && document.querySelector('.fm-settings-modal [data-phone-settings]'));
    await page.waitForFunction(() => window.__routes.some(([kind]) => kind === 'replace'));
    assert.deepEqual(await page.evaluate(() => window.__routes.filter(([kind]) => kind === 'replace')), [['replace', { tab: 'chat', communicationsView: 'history' }]]);
    assert.equal(await page.locator('[data-settings-modal-tab="setup"][aria-selected="true"]').count(), 1);
    await page.evaluate(() => window.__handle.destroy());
    assert.equal(await page.locator('.fm-settings-modal').count(), 0, 'the window closes with the app');
    assert.equal(await page.evaluate(() => window.__destroyed), 1);
  } finally {
    await browser.close();
  }
});
