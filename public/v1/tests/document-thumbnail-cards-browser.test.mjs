import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// Every Template Studio list is the same card: the thing's own picture (a workflow's icon), its name under it, its
// actions behind one button. A picture that is not drawn yet shows a blank sheet, and goes into its card without the list being redrawn.
const pixels = (w, h) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#fff"/><rect width="100%" height="20%" fill="#c2410c"/></svg>`;
const thumb = (key, fit = 'page', pending = false) => ({ key, fit, pending });

async function open(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(8000);
  const errors = [], asked = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('http://studio.test/**', async (route) => {
    const { pathname, search } = new URL(route.request().url());
    if (pathname.includes('/thumbnails/')) { asked.push(pathname + search); return route.fulfill({ contentType: 'image/svg+xml', body: pixels(612, 792) }); }
    if (pathname.startsWith('/photo')) return route.fulfill({ contentType: 'image/svg+xml', body: pixels(640, 420) });
    if (pathname.startsWith('/libraries/')) return route.fulfill({ contentType: pathname.endsWith('.css') ? 'text/css' : 'application/javascript', body: await readFile(new URL(`../..${pathname}`, import.meta.url), 'utf8') });
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><link rel="stylesheet" href="/libraries/apps/documents/documents.css"><body style="margin:0"><main id="studio" style="height:900px"></main>' });
  });
  await page.goto('http://studio.test/');
  await page.addScriptTag({ url: 'http://studio.test/libraries/documents-api/documents-api.js' });
  await page.evaluate(({ rows }) => {
    window.toasts = []; window.lists = { templates: 0 };
    window.FirstMateEmbeddableApps = { registerApp: (app) => { window.studioApp = app; } };
    window.Portal = { ui: { showToast: (...args) => window.toasts.push(args) } };
    window.PlatformRealtime = { subscribe: (_org, topic, fn) => { if (topic === 'documents.thumbnails') window.drawn = (payload) => fn({ payload }); return () => {}; } };
    const copy = (value) => JSON.parse(JSON.stringify(value));
    Object.assign(window.DocumentsAPI, {
      catalog: { get: async () => ({ capabilities: { 'documents.workflow_authoring': true, 'documents.theme_authoring': true } }) },
      templates: { list: async () => { window.lists.templates += 1; return { templates: copy(rows.templates) }; } }, themes: { list: async () => ({ themes: copy(rows.themes) }) }, workflows: { list: async () => ({ workflows: copy(rows.workflows) }) },
      folders: { list: async () => ({ folders: [{ id: 'docfld_marketing', key: 'marketing', label: 'Marketing', system: true }] }), items: { list: async () => ({ items: copy(rows.items) }) } }
    });
    window.PlatformAPI = { orgs: { portalState: async () => ({}) }, branches: { get: async () => ({ data: {} }) }, branchModules: { get: async () => ({ data: {} }) }, brandingMedia: { list: async () => ({ media: [] }) }, baseUrl: () => '/v1/platform', media: { imageUrl: (_org, id, variant) => `/photo-${id}-${variant}`, fileUrl: () => '/photo-original' } };
  }, { rows: {
    templates: [
      { id: 'tpl_a', name: 'Invoice', document_type: 'invoice', status: 'active', current_version: 3, metadata: { default_for_type: true }, thumbnail: thumb('a1') },
      { id: 'tpl_b', name: 'A long template name that does not fit on one line', document_type: 'invoice', status: 'active', current_version: 1, has_draft: true, metadata: { preset: true }, thumbnail: thumb('b1'), draft_thumbnail: thumb('b2') },
      { id: 'tpl_c', name: 'Not drawn yet', document_type: 'invoice', status: 'active', current_version: 1, metadata: {}, thumbnail: thumb('', 'page', true) }
    ],
    themes: [{ id: 'thm_a', name: 'Margin', status: 'active', current_version: 1, thumbnail: thumb('t1') }],
    workflows: [{ id: 'wfl_a', name: 'Invoice workflow', status: 'active', current_version: 1, metadata: {}, icon: 'fa-file-invoice-dollar', icon_source: 'document_type' }, { id: 'wfl_b', name: 'Odd one', status: 'active', current_version: 1, metadata: {}, icon: 'javascript:x' }],
    items: [{ id: 'i1', name: 'Flyer', item_type: 'document', thumbnail: thumb('i1') }, { id: 'i2', name: 'Job photo', item_type: 'media', media_ref: { media_id: 'm1' }, thumbnail: null }, { id: 'i3', name: 'Price list', item_type: 'file', media_ref: { media_id: 'm2', file_name: 'prices.pdf' }, thumbnail: null }]
  } });
  await page.addScriptTag({ url: 'http://studio.test/libraries/brand-kit/brand-kit.js' });
  await page.addScriptTag({ url: 'http://studio.test/libraries/editor-frame/editor-frame.js' });
  await page.addScriptTag({ url: 'http://studio.test/libraries/apps/documents/template-editor.js' });
  await page.addScriptTag({ url: 'http://studio.test/libraries/apps/documents/studio.js' });
  await page.evaluate(() => window.studioApp.mount({ root: document.querySelector('#studio'), orgId: 'org' }));
  await page.waitForSelector('[data-card="template"] img');
  return { page, errors, asked };
}
const shapes = (page) => page.locator('[data-card]').evaluateAll((list) => list.map((card) => { const box = card.getBoundingClientRect(), picture = card.querySelector('.fmdx-thumb').getBoundingClientRect(); return { ratio: box.height / box.width, square: Math.abs(picture.width - picture.height) < 3, left: Math.round(box.left), icons: card.querySelectorAll('.fmdx-thumb i').length, width: Math.round(box.width), picture: Math.round(picture.width) }; }));

for (const width of [1280, 375]) test(`every list in the studio is picture cards at ${width} pixels`, async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const { page, errors, asked } = await open(browser, width);
    const shot = async (name) => { if (process.env.CARDS_SHOT) await page.screenshot({ path: `${process.env.CARDS_SHOT}-${name}-${width}.png` }); };
    for (const { ratio, square, icons } of await shapes(page)) { assert.ok(ratio > 1 && ratio < 1.5, `near-square, ${ratio}`); assert.ok(square); assert.equal(icons, 0, 'no icon'); }
    if (width < 500) assert.equal(new Set((await shapes(page)).map((card) => card.left)).size, 2, 'two columns on a phone');
    await page.waitForFunction(() => document.querySelectorAll('[data-card="template"] img').length === 2);
    assert.deepEqual(asked.filter((path) => path.includes('/template/')).map((path) => path.split('/thumbnails/')[1]).sort(), ['template/tpl_a?v=a1', 'template/tpl_b?v=b2&draft=1'], 'a draft shows as it is being edited');
    assert.equal(await page.locator('[data-card-id="tpl_c"] .fmdx-thumb').getAttribute('class'), 'fmdx-thumb pending');
    await shot('templates');

    // A picture drawn while the list is open goes into its card: nothing else is redrawn or read again.
    const kept = await page.evaluateHandle(() => [...document.querySelectorAll('[data-card]')]);
    const reads = await page.evaluate(() => window.lists.templates);
    await page.evaluate(() => window.drawn({ kind: 'template', id: 'tpl_c', draft: false, thumbnail: { key: 'c1', fit: 'page', pending: false } }));
    await page.waitForSelector('[data-card-id="tpl_c"] img');
    assert.equal(await page.evaluate((cards) => cards.every((card) => card.isConnected), kept), true);
    assert.equal(await page.locator('[data-card-id="tpl_c"] .pending').count(), 0);
    assert.equal(await page.evaluate(() => window.lists.templates), reads);

    await page.locator('[data-card-id="tpl_b"] [data-card-menu]').click();
    assert.deepEqual((await page.locator('.fmdx-menu button, [role="menuitem"]').allInnerTexts()).map((text) => text.trim()), ['Edit', 'Make default', 'Pin for everyone', 'Duplicate', 'Archive']);
    await page.keyboard.press('Escape');

    // A workflow has no picture: it is the short icon tile, its icon in a tinted square left of its name, more to a row.
    const template = (await shapes(page))[0];
    const pictures = asked.length;
    await page.locator('[data-tab="workflows"]').click();
    await page.waitForSelector('[data-card="workflow"] .fmdx-thumb-icon i', { state: 'attached' });
    assert.deepEqual(await page.locator('[data-card="workflow"] .fmdx-thumb i').evaluateAll((list) => list.map((icon) => icon.className)), ['fas fa-file-invoice-dollar', 'fas fa-diagram-project'], 'the icon the list gave, and the neutral one for anything that is not an icon name');
    const tiles = await page.locator('[data-card="workflow"]').evaluateAll((list) => list.map((card) => {
      const box = card.getBoundingClientRect(), icon = card.querySelector('.fmdx-thumb').getBoundingClientRect(), name = card.querySelector('.fmdx-tile-info strong').getBoundingClientRect();
      const menu = card.querySelector('[data-card-menu]').getBoundingClientRect();
      return { height: box.height, width: box.width, left: Math.round(box.left), top: Math.round(box.top), icon: [icon.width, icon.height], iconRight: icon.right, nameLeft: name.left, nameRight: name.right, menuLeft: menu.left, middle: Math.abs((icon.top + icon.height / 2) - (box.top + box.height / 2)) };
    }));
    for (const tile of tiles) {
      assert.ok(tile.height >= 64 && tile.height <= 96, `a short tile, ${tile.height}px tall`);
      assert.ok(tile.icon.every((side) => side >= 38 && side <= 48), `a 40-odd pixel icon square: ${tile.icon}`);
      assert.ok(tile.iconRight <= tile.nameLeft && tile.middle < 3, 'the icon sits left of the name, centred');
      assert.ok(tile.nameRight <= tile.menuLeft + 1, 'the name stops before the menu');
    }
    if (width < 500) {
      assert.equal(new Set(tiles.map((tile) => tile.left)).size, 1, 'one across on a phone');
      assert.ok(tiles[0].width > 300, 'the full width');
    } else {
      assert.equal(new Set(tiles.map((tile) => tile.top)).size, 1, 'side by side on a desktop');
      assert.ok(tiles[0].width >= 240 && tiles[0].width < template.width * 1.8 && tiles[0].width <= 420, `three or four across: ${tiles[0].width}`);
    }
    assert.equal(await page.locator('[data-card="workflow"] img').count(), 0);
    assert.equal(asked.slice(pictures).filter((path) => path.includes('/workflow/')).length, 0, 'no workflow picture is asked for');
    await shot('workflows');
    await page.locator('[data-tab="brand-kit"]').click();
    await page.waitForSelector('[data-card="theme"] img');
    assert.equal(await page.locator('[data-card="theme"] .fmdx-theme-dots i').count(), 3);
    await page.locator('[data-tab="folder:docfld_marketing"]').click();
    await page.waitForSelector('[data-card-id="i1"] img');
    assert.match(await page.locator('[data-card-id="i2"] img').getAttribute('src'), /photo-m1-thumb_640$/, 'a photo is its own picture, never the original');
    assert.equal(await page.locator('[data-card-id="i3"] .fmdx-thumb').innerText(), 'PDF');
    for (const { square } of await shapes(page)) assert.ok(square);
    await shot('marketing');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
