// Template Studio's list (docs/architecture/document-templates.md, "The list"): one grid in the document types' order
// with the pinned ones first, the search and Shown menu, pins, and a card's earlier versions with rolling back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="612" height="792"><rect width="100%" height="100%" fill="#fff"/><rect width="100%" height="20%" fill="#c2410c"/></svg>';
const tpl = (id, name, document_type, more = {}) => ({ id, name, document_type, status: 'active', current_version: 1, metadata: {}, thumbnail: { key: id, fit: 'page', pending: false }, ...more });
const templates = [
  tpl('shopping', 'Shopping List', 'shopping_list'), tpl('inv', 'Invoice', 'invoice', { metadata: { default_for_type: true } }),
  tpl('roof2', 'Roof replacement · Good / Better / Best', 'proposal', { current_version: 3, tags: ['tag_roof'] }), tpl('roof10', 'Roof 10', 'proposal'), tpl('roof9', 'Roof 9', 'proposal', { has_draft: true }),
  tpl('co', 'Change Order', 'change_order'), tpl('flyer', 'Door hanger', 'marketing', { metadata: { system: true } }) // Marketing's own, never in this list
];
const slot = {
  declaration: { id: 'documents.studio.list', style: 'filter_bar', app: 'documents.studio', label: 'Templates list tools', context: ['app'], groups: [{ id: 'search' }, { id: 'filters' }, { id: 'display' }, { id: 'actions' }], accepts: ['search', 'popover'], overflow: 'none', fills_row: true, overlay: 'organization' },
  items: [
    { id: 'search', kind: 'search', group: 'search', priority: 100, label: 'Search', action: { type: 'handler', id: 'documents.studio_search' } },
    { id: 'shown', kind: 'popover', group: 'display', priority: 100, label: 'Shown', icon: 'fa-sliders', action: { type: 'handler', id: 'documents.studio_shown' } }
  ]
};

async function open(browser, width = 1280, pinned = ['co']) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width < 500 });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (process.env.LIST_LOG) console.log(message.text()); });
  await page.route('http://studio.test/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.includes('/thumbnails/')) return route.fulfill({ contentType: 'image/svg+xml', body: svg });
    if (pathname.startsWith('/libraries/')) return route.fulfill({ contentType: pathname.endsWith('.css') ? 'text/css' : 'application/javascript; charset=utf-8', body: await readFile(new URL(`../..${pathname}`, import.meta.url), 'utf8') });
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/libraries/apps/documents/documents.css"><body style="margin:0"><main id="studio" style="height:900px"></main>' });
  });
  await page.goto('http://studio.test/');
  await page.evaluate(({ templates, slot, pinned }) => {
    const copy = (value) => JSON.parse(JSON.stringify(value));
    window.__APP = { userOrgId: 'org' };
    window.rows = copy(templates); window.pinned = pinned; window.saved = []; window.published = []; window.toasts = []; window.asked = []; window.archived = [{ ...copy(templates[1]), id: 'old', name: 'Old invoice', status: 'archived' }];
    window.FirstMateEmbeddableApps = { registerApp: (app) => { window.studioApp = app; } };
    window.Portal = { ui: { showToast: (...args) => window.toasts.push(args), confirm: async (message, options) => { window.asked.push([message, options.okLabel]); return window.answer !== false; } } };
    window.PlatformRealtime = { subscribe: (_org, topic, fn) => { if (topic === 'documents.thumbnails') window.drawn = (payload) => fn({ payload }); return () => {}; } };
    window.PlatformAPI = { request: async (path) => path.endsWith('/slots') ? { declarations: [slot.declaration], defaults: { [slot.declaration.id]: slot.items }, library: {}, overlays: {}, version: '1' } : {}, orgs: { portalState: async () => ({}) }, branches: { get: async () => ({ data: {} }) }, branchModules: { get: async () => ({ data: {} }) }, brandingMedia: { list: async () => ({ media: [] }) } };
  }, { templates, slot, pinned });
  for (const file of ['conditions/conditions', 'app-runtime/slot-resolve', 'app-runtime/app-slots', 'documents-api/documents-api']) await page.addScriptTag({ url: `http://studio.test/libraries/${file}.js` });
  await page.evaluate(() => {
    const copy = (value) => JSON.parse(JSON.stringify(value)), api = window.DocumentsAPI, row = (id) => window.rows.find((entry) => entry.id === id);
    Object.assign(api, { request: async () => ({ tags: [{ id: 'tag_roof', label: 'Storm' }] }), themes: { list: async () => ({ themes: [] }) }, workflows: { list: async () => ({ workflows: [] }) }, folders: { list: async () => ({ folders: [{ id: 'docfld_marketing', key: 'marketing', label: 'Marketing', system: true }] }) }, catalog: { get: async () => ({ capabilities: {} }) } });
    const kinds = ['proposal', 'invoice', 'change_order', 'shopping_list'];
    api.documents = {
      types: async () => ({ types: kinds.map((kind) => ({ id: `type_${kind}`, kind, label: { proposal: 'Proposal', invoice: 'Invoice', change_order: 'Change order', shopping_list: 'Shopping list' }[kind], icon: 'fa-file' })), assignments: {} }),
      settings: async () => ({ settings: { pinned_template_ids: window.pinned } }),
      pinTemplates: async (_org, ids) => { if (window.refusePins) throw new Error('You cannot pin.'); window.saved.push(ids); window.pinned = ids; }
    };
    api.templates = {
      list: async (_org, options) => ({ templates: copy(options?.status === 'archived' ? window.archived : window.rows) }),
      editing: async (_org, id) => ({ template: copy(row(id)), has_draft: row(id).has_draft === true }),
      versions: async (_org, id) => ({ versions: Array.from({ length: row(id).current_version }, (_, at) => row(id).current_version - at).map((version) => ({ version, current: version === row(id).current_version, published_at: `2026-11-0${version}T10:00:00Z`, published_by_name: 'Sam Roofer', picture_id: `${id}-version-${version}`, thumbnail: { key: version === 1 ? '' : `v${version}`, fit: 'page', pending: version === 1 } })) }),
      version: async (_org, id, version) => ({ version: { version, definition: { from: version } } }),
      versionPages: async () => ({ pages: ['data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="612" height="792"/%3E', 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="612" height="792"/%3E'] }),
      publish: async (_org, id, body) => { window.published.push([id, body]); row(id).current_version += 1; return {}; }
    };
  });
  for (const file of ['brand-kit/brand-kit', 'editor-frame/editor-frame', 'apps/documents/template-editor', 'apps/documents/studio']) await page.addScriptTag({ url: `http://studio.test/libraries/${file}.js` });
  await page.evaluate(() => { window.studio = window.studioApp.mount({ root: document.querySelector('#studio'), orgId: 'org' }); });
  await page.waitForSelector('[data-slot-item="shown"]').catch(async (error) => { throw new Error(`${error.message} ${errors.join()} ${(await page.locator('[data-studio-body]').innerHTML()).slice(0, 700)}`); });
  await page.waitForSelector('[data-card] img');
  return { page, errors };
}
const order = (page, group) => page.locator(`[data-list-group="${group}"] [data-card]`).evaluateAll((cards) => cards.map((card) => card.dataset.cardId));
const shownLabel = (page) => page.locator('[data-slot-item="shown"]').innerText();
async function withBrowser(run) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try { await run(browser); } finally { await browser.close(); }
}
const shot = (page, name) => process.env.LIST_SHOT ? page.screenshot({ path: `${process.env.LIST_SHOT}-${name}.png` }) : null;

test('one grid: pinned, then every type in its order, searched and filtered without a redraw', () => withBrowser(async (browser) => {
  const { page, errors } = await open(browser);
  assert.deepEqual(await order(page, 'pinned'), ['co']);
  assert.deepEqual(await order(page, 'rest'), ['roof9', 'roof10', 'roof2', 'inv', 'shopping'], "the types' order, then names as a person counts them");
  assert.equal(await page.locator('[data-list-divider]').isVisible(), true);
  const info = (id) => page.locator(`[data-card-id="${id}"] [data-card-info]`);
  assert.match(await info('roof9').innerText(), /Proposal · Unpublished changes/);
  assert.doesNotMatch(await page.locator('[data-list]').innerText(), /v\d|active|preset/i);
  assert.equal(await info('inv').locator('.fa-star').count(), 1);
  assert.equal(await page.locator('[data-card-versions]:visible').count(), 1, 'only a card with earlier versions offers them');
  await shot(page, 'default');

  const search = page.locator('[data-slot-item="search"]');
  await search.pressSequentially('storm');
  await page.waitForFunction(() => document.querySelectorAll('[data-card]').length === 1);
  assert.deepEqual(await order(page, 'rest'), ['roof2'], 'found by its tag');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.slotItem), 'search', 'typing goes on');
  await search.fill('nothing like this');
  await page.locator('[data-list-reset]').click();
  assert.equal((await order(page, 'rest')).length, 5);
  assert.equal(await search.inputValue(), '');

  // Shown: everything at first; types on and off, the button says what is shown, and the menu stays open.
  assert.equal((await shownLabel(page)).trim(), 'Shown: Everything');
  await page.locator('[data-slot-item="shown"]').click();
  const option = (id) => page.locator(`.fm-slot-shown [data-shown-option="${id}"]`);
  await shot(page, 'shown');
  await option('type_proposal').click();
  await page.waitForFunction(() => !document.querySelector('[data-card-id="roof2"]'));
  assert.equal((await shownLabel(page)).trim(), 'Shown: 3 of 4 types');
  assert.equal(await option('type_proposal').getAttribute('aria-pressed'), 'false');
  await page.locator('[data-shown-section="types"] [data-shown-all]').click();
  assert.equal((await shownLabel(page)).trim(), 'Shown: Everything');
  await option('archived').click();
  await page.waitForSelector('[data-card-id="old"]');
  assert.equal((await order(page, 'rest')).at(-1), 'old', 'archived ones come last');
  assert.match(await info('old').innerText(), /Archived/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.fm-slot-shown', { state: 'detached' });

  // A re-read that changed one thing writes that one: every card stays the element it was.
  await page.locator('[data-card]').evaluateAll((cards) => cards.forEach((card) => { card.dataset.mark = '1'; }));
  await page.evaluate(() => { window.rows.find((row) => row.id === 'shopping').name = 'Shop list'; window.studio.setActive(true); });
  await page.getByText('Shop list').waitFor();
  assert.equal(await page.locator('[data-mark]').count(), 7);
  assert.deepEqual(errors, []);
}));

test('pins are the organization\'s: pinned, moved and unpinned, and put back when refused', () => withBrowser(async (browser) => {
  const { page, errors } = await open(browser);
  await page.locator('[data-card-id="inv"]').hover();
  await page.locator('[data-card-id="inv"] [data-card-pin]').click();
  assert.deepEqual(await order(page, 'pinned'), ['co', 'inv']);
  assert.deepEqual(await page.evaluate(() => window.saved.at(-1)), ['co', 'inv']);
  await page.waitForTimeout(300);
  await page.locator('[data-card-id="inv"]').dragTo(page.locator('[data-card-id="co"]'));
  await page.waitForFunction(() => window.saved.length === 2);
  assert.deepEqual(await order(page, 'pinned'), ['inv', 'co']);
  await page.locator('[data-card-id="inv"] [data-card-menu]').click();
  await page.getByText('Move later').click();
  assert.deepEqual(await order(page, 'pinned'), ['co', 'inv']);
  await page.evaluate(() => { window.refusePins = true; });
  await page.locator('[data-card-id="inv"] [data-card-pin]').click();
  await page.waitForFunction(() => window.toasts.length === 1);
  assert.deepEqual(await order(page, 'pinned'), ['co', 'inv'], 'a refused change is put back');
  assert.deepEqual(errors, []);
  const none = await open(browser, 1280, []);
  assert.equal(await none.page.locator('[data-list-group="pinned"]').isVisible(), false);
  assert.equal(await none.page.locator('[data-list-divider]').isVisible(), false, 'nothing pinned, no empty area');
}));

for (const width of [1280, 375]) test(`a card's versions open outward and one can be rolled back to at ${width} pixels`, () => withBrowser(async (browser) => {
  const { page, errors } = await open(browser, width);
  const card = page.locator('[data-card-id="roof2"]'), button = card.locator('[data-card-versions]');
  await button.click();
  await page.waitForSelector('.fmdx-version');
  assert.equal(await button.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await page.locator('.fmdx-version').evaluateAll((list) => list.map((entry) => entry.classList.contains('current'))), [true, false, false], 'newest first');
  assert.match(await page.locator('.fmdx-version').nth(1).innerText(), /Nov 2[^]*Sam Roofer/);
  await page.waitForTimeout(350);
  const below = await page.evaluate(() => document.querySelector('.fmdx-versions').getBoundingClientRect().top - document.querySelector('[data-card-id="roof2"]').getBoundingClientRect().bottom);
  assert.ok(below >= 0 && below < 30, `right under its card, ${below}`);
  await shot(page, `versions-${width}`);
  await page.evaluate(() => window.drawn({ kind: 'template', id: 'roof2-version-1', draft: false, thumbnail: { key: 'late', fit: 'page', pending: false } }));
  await page.waitForFunction(() => document.querySelectorAll('.fmdx-version img').length === 3);

  await page.locator('.fmdx-version').nth(1).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-version-pages] img').length === 2);
  await shot(page, `look-${width}`);
  await page.evaluate(() => { window.answer = false; });
  await page.locator('[data-version-rollback]').click();
  await page.waitForFunction(() => window.asked.length === 1);
  assert.deepEqual(await page.evaluate(() => window.published), [], 'nothing without a yes');
  // Somebody started editing it meanwhile: the question says their changes would be lost.
  await page.evaluate(() => { window.answer = true; window.rows.find((row) => row.id === 'roof2').has_draft = true; });
  await page.locator('[data-version-rollback]:not([disabled])').click();
  await page.waitForFunction(() => window.published.length === 1);
  assert.match((await page.evaluate(() => window.asked[1])).join(' '), /unpublished changes[^]*Discard changes and roll back/);
  assert.deepEqual(await page.evaluate(() => window.published[0]), ['roof2', { definition: { from: 2 }, expected_version: 3 }]);
  await page.waitForFunction(() => document.querySelectorAll('.fmdx-version').length === 4);
  await button.click();
  await page.waitForFunction(() => !document.querySelector('.fmdx-versions'));
  if (width < 500) {
    assert.equal(new Set(await page.locator('[data-card]').evaluateAll((list) => list.map((entry) => Math.round(entry.getBoundingClientRect().left)))).size, 2);
    await page.locator('[data-slot-item="shown"]').click();
    await page.waitForTimeout(350);
    const sheet = await page.locator('.fm-slot-shown').boundingBox();
    assert.deepEqual([Math.round(sheet.x), Math.round(sheet.width), Math.round(sheet.y + sheet.height)], [0, width, 900], 'a sheet from the bottom');
    await shot(page, 'shown-phone');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  assert.deepEqual(errors, []);
}));
