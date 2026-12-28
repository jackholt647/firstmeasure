import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// GP-684: on a phone the Templates studio's sections are an icon-only switcher at the top left, on one row with New
// Folder, New and Settings at the top right, every button the same height; Branding keeps only the Company font and
// Logo ⓘ, and a tap on one shows its tip.
test('Template Studio on a phone: icon-only section switcher beside same-size tools; Branding tips open on tap', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 433, height: 870 }, hasTouch: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('http://studio.test/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.startsWith('/libraries/')) return route.fulfill({ contentType: path.endsWith('.css') ? 'text/css' : 'application/javascript', body: await readFile(new URL(`../..${path}`, import.meta.url), 'utf8') });
      return route.fulfill({ contentType: 'text/html', body: '<html><head><link rel="stylesheet" href="/libraries/apps/documents/documents.css"></head><body style="margin:0;font-family:Arial"><main id="studio" style="height:100vh;display:flex;flex-direction:column"></main></body></html>' });
    });
    await page.goto('http://studio.test/');
    await page.evaluate(() => {
      window.FirstMateEmbeddableApps = { registerApp: app => window.studioApp = app, escapeHtml: (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`) };
      window.Portal = { ui: { showToast: () => {} } };
      window.Portal.capabilities = { current: () => ({ effective_by_key: { 'documents.workflow_authoring': true, 'documents.theme_authoring': true, 'documents.custom_folders': true } }) };
      window.DocumentsAPI = {
        catalog: { get: async () => ({}) }, templates: { list: async () => ({ templates: [] }) },
        themes: { list: async () => ({ themes: [] }) }, workflows: { list: async () => ({ workflows: [] }) },
        folders: { list: async () => ({ folders: [{ id:'docfld_marketing', key:'marketing', label:'Marketing', icon:'fa-bullhorn', system:true }] }) }
      };
      window.PlatformAPI = {
        orgs: { portalState: async () => ({}) }, branches: { get: async () => ({ data: {} }) }, branchModules: { get: async () => ({ data: {} }) },
        brandingMedia: { list: async () => ({ media: [] }) }, baseUrl: () => '/v1/platform', request: async () => ({ tags: [] })
      };
      window.shownTips = [];
      window.PlatformUI = { showTooltip: (element, options) => window.shownTips.push([element.getAttribute('aria-label'), element.getAttribute('data-fm-tooltip'), options?.force === true]) };
    });
    await page.addScriptTag({ url: 'http://studio.test/libraries/app-runtime/app-slots.js' });
    await page.addScriptTag({ url: 'http://studio.test/libraries/brand-kit/brand-kit.js' });
    await page.addScriptTag({ url: 'http://studio.test/libraries/editor-frame/editor-frame.js' });
    await page.addScriptTag({ url: 'http://studio.test/libraries/apps/documents/template-editor.js' });
    await page.addScriptTag({ url: 'http://studio.test/libraries/apps/documents/studio.js' });
    await page.evaluate(() => { window.handle = window.studioApp.mount({ root: document.querySelector('#studio'), orgId: 'org' }); });
    await page.locator('.fmdx-studio app-tab-strip [data-tab="templates"]').waitFor();

    const boxes = await page.evaluate(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
      const tabs = [...document.querySelectorAll('.fmdx-studio app-tab-strip>button')];
      const tools = [...document.querySelectorAll('.fmdx-studio .app-header-tools>button.fmdx-studio-tool:not([data-collapsed])')];
      return {
        strip: box(document.querySelector('.fmdx-studio app-tab-strip')),
        tabs: tabs.map((el) => ({ ...box(el), label: getComputedStyle(el.querySelector('.app-tab-label')).display })),
        tools: tools.map((el) => ({ ...box(el), name: el.getAttribute('aria-label') })),
        scrollWidth: document.documentElement.scrollWidth
      };
    });
    assert.ok(boxes.tabs.length >= 4, 'every section is in the switcher');
    assert.ok(boxes.tabs.every((tab) => tab.label === 'none'), 'the switcher shows icons only');
    assert.deepEqual(boxes.tools.map((tool) => tool.name), ['New Folder', 'New', 'Settings']);
    assert.ok(boxes.strip.x < 40, 'the switcher is at the top left');
    assert.ok(boxes.tools.every((tool) => tool.x > boxes.strip.right), 'the tools are to the right of the switcher');
    const middle = (b) => b.y + b.h / 2;
    for (const tool of boxes.tools) {
      assert.equal(tool.w, 38, `${tool.name} is 38px wide`);
      assert.equal(tool.h, 38, `${tool.name} is 38px tall`);
      assert.ok(Math.abs(middle(tool) - middle(boxes.strip)) < 1.5, `${tool.name} is on the switcher's row`);
    }
    assert.ok(Math.abs(boxes.strip.h - 38) < 1, 'the switcher is the tools\' height');
    assert.ok(boxes.scrollWidth <= 433, 'nothing overflows the phone');

    // Branding: no ⓘ on the section title, Color palette or Alternate logos; Company font and Logo keep theirs.
    await page.locator('[data-tab="brand-kit"]').click();
    await page.locator('#dsLogoStage').waitFor();
    assert.deepEqual(await page.locator('.company-settings-card-help').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label'))), ['About company fonts', 'About company logos']);
    await page.locator('.company-font-card .company-settings-card-help').tap();
    const [shown] = await page.evaluate(() => window.shownTips);
    assert.equal(shown[0], 'About company fonts');
    assert.match(shown[1], /default family/);
    assert.equal(shown[2], true, 'a tap forces the tip open');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
