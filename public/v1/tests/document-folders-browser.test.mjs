import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// Folders in a project's Docs tab (GP-272), over the shared gallery with the server stubbed: folders show above the
// documents of the folder you are in, a folder opens with a breadcrumb and Back, New's sheet offers Folder (GP-277), a
// document New makes and a file uploaded in a folder go into it, ticked documents Move, a mouse drags documents onto
// a folder, and with the flag (documents.project_folders) off the tab is flat, as before.

const libraries = new URL('../../libraries/', import.meta.url);
const PHONE = { viewport: { width: 433, height: 870 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36' };
const DESKTOP = { viewport: { width: 1400, height: 900 } };
const launch = () => chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });

async function pageFor(browser, device) {
  const context = await browser.newContext(device);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('http://docs.test/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: await readFile(new URL(pathname.slice('/libraries/'.length), libraries)) });
    if (pathname.startsWith('/files/')) return route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4\n' });
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font-family:Arial,sans-serif;background:#f8fafc}#tab{position:absolute;inset:0}</style><div id="tab"></div>' });
  });
  await page.goto('http://docs.test/');
  return { page, errors };
}

/** The Docs tab with the document engine, the files and the folder routes stubbed in memory. */
async function mountDocsTab(page, { flag = true, newProject = false } = {}) {
  await page.evaluate((flagOn) => {
    const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    window.__APP = { userOrgId: 'org', userId: 'sam' };
    const flags = { current: () => ({ raw: { platform: { documents: true } }, effective: { platform: { documents: true } } }), value: () => true };
    window.flagOn = flagOn;
    const capabilities = { current: () => ({ definitions_by_key: {}, effective_by_key: { 'platform.documents': true, 'documents.project_folders': window.flagOn } }) };
    window.Portal = { cfg: window.__APP, appFlags: flags, capabilities, modules: {}, util: { escapeHtml, injectCSS(id, text) { let el = document.getElementById('css_' + id); if (!el) { el = document.createElement('style'); el.id = 'css_' + id; document.head.append(el); } el.textContent = text; } }, ui: { showToast(...args) { (window.toasts ||= []).push(args); } } };
    // The folder routes, in memory, answering with the whole state as the server does.
    const store = window.store = { folders: [{ id: 'dfo_permits', name: 'Permits', parent_id: null }], placements: { 'engine:d2': 'dfo_permits' }, calls: [] };
    const answer = () => ({ ok: true, folders: store.folders.map((f) => ({ ...f })), placements: { ...store.placements }, revision: store.calls.length + 1 });
    const upload = { id: 'up1', media_id: 'up1', title: 'Survey.pdf', content_type: 'application/pdf', uploaded_at: '2026-11-20T10:00:00Z' };
    window.PlatformAPI = {
      media: { fileUrl: (org, id) => `/files/${id}.pdf`, thumbnailUrl: () => '' },
      projectDocuments: {
        list: async () => ({ documents: [upload], uploaded_documents: [upload] }),
        upload: async (org, pid, file) => { const doc = { id: 'up_new', media_id: 'up_new', title: file.name, content_type: 'application/pdf' }; return { document: doc, documents: [upload, doc], uploaded_documents: [upload, doc] }; }
      },
      projectDocumentFolders: {
        list: async () => { store.calls.push(['list']); return answer(); },
        create: async (org, pid, name, parent) => { store.calls.push(['create', name, parent]); store.folders.push({ id: `dfo_${store.folders.length + 1}`, name, parent_id: parent }); return answer(); },
        rename: async (org, pid, id, name) => { store.calls.push(['rename', id, name]); store.folders.find((f) => f.id === id).name = name; return answer(); },
        remove: async (org, pid, id) => { store.calls.push(['remove', id]); store.folders = store.folders.filter((f) => f.id !== id); Object.keys(store.placements).forEach((k) => { if (store.placements[k] === id) delete store.placements[k]; }); return answer(); },
        move: async (org, pid, { items = [], folders = [], to = null }) => { store.calls.push(['move', items, folders, to]); items.forEach((k) => { if (to) store.placements[k] = to; else delete store.placements[k]; }); folders.forEach((id) => { store.folders.find((f) => f.id === id).parent_id = to; }); return answer(); }
      }
    };
    window.answers = [];
    window.PlatformUI = {
      prompt: async (message, value) => window.answers.length ? window.answers.shift() : value,
      confirm: async () => true,
      choose: async (message, choices) => { window.offered = choices.map((c) => c.label.trim()); return window.answers.shift(); }
    };
    window.created = [];
    const engineApi = { openCreateModal: (prefill, opts) => window.created.push({ prefill, opts }), openDocument() {}, openPreview() {}, getDocs: () => [], refresh() {} };
    window.FirstMateEmbeddableApps = { escapeHtml, registerApp() {}, unregisterApp() {}, mount: async (host, id, context) => {
      window.docsEmbed = context.params.embed;
      context.params.embed.onReady(engineApi);
      context.params.embed.onDocsChanged([
        { id: 'd1', title: 'Proposal 1', document_type: 'proposal', status: 'draft', created_at: '2026-11-21T10:00:00Z' },
        { id: 'd2', title: 'Invoice 7', document_type: 'invoice', status: 'sent', created_at: '2026-11-22T10:00:00Z' }
      ]);
      return { destroy() {}, setActive() {} };
    } };
  }, flag);
  await page.addScriptTag({ url: '/libraries/apps/photos/feed.js' });
  await page.addScriptTag({ url: '/libraries/apps/docs/project.js' });
  // A new project has no id until something needs one (ensureProject, as the project window does).
  await page.evaluate((isNew) => {
    window.projectRecord = isNew ? { name: 'New Project' } : { id: 'p1', name: '6440 El Cajon Blvd' };
    const host = { getProject: () => window.projectRecord, projectOrgId: () => 'org', ensureProject: async () => { window.projectRecord = { id: 'p1', name: 'New Project' }; } };
    window.Portal.ProjectDocsTab.mount({ panelRoot: document.querySelector('#tab'), active: true, host });
  }, newProject);
  await page.waitForSelector('[data-gallery-toolbar-action="new_document"]');
  if (!newProject) await page.waitForFunction(() => document.querySelectorAll('.fm-docs-gallery [data-photo-feed-id]').length > 0);
}

const shown = (page) => page.evaluate(() => ({
  tiles: [...document.querySelectorAll('.fm-docs-gallery [data-photo-feed-id]')].map((el) => el.dataset.photoFeedId.split('::').pop()).sort(),
  folders: [...document.querySelectorAll('.fm-doc-folder strong')].map((el) => el.textContent),
  crumbs: [...document.querySelectorAll('.fm-doc-crumbs li')].map((el) => el.textContent.trim())
}));
const calls = (page) => page.evaluate(() => window.store.calls.filter((call) => call[0] !== 'list'));

test('on a phone: folders above the documents, open one, Back, Folder in the New sheet, and new documents go into the open folder', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await pageFor(browser, PHONE);
    await mountDocsTab(page);
    let view = await shown(page);
    assert.deepEqual(view.folders, ['Permits'], 'the project\'s folder is shown');
    assert.deepEqual(view.tiles, ['engine:d1', 'up1'], 'the invoice in Permits is not at the top');
    assert.deepEqual(view.crumbs, [], 'no breadcrumb at the top');

    await page.locator('.fm-doc-folder').tap();
    await page.waitForSelector('.fm-doc-crumbs');
    view = await shown(page);
    assert.deepEqual(view.tiles, ['engine:d2'], 'inside, only what is in the folder');
    assert.deepEqual(view.crumbs, ['Documents', 'Permits'], 'it says where you are');
    const crumbBox = await page.locator('.fm-doc-crumbs').boundingBox();
    assert.ok(crumbBox.width <= 433 && crumbBox.x >= 0, 'the breadcrumb fits the phone');

    // New opens the one New sheet at once, with Folder in it (GP-277): no menu first. A folder made here is made
    // inside Permits.
    await page.locator('[data-gallery-toolbar-action="new_document"]').tap();
    assert.equal(await page.locator('.fm-doc-menu').count(), 0, 'no Document/Folder menu first');
    assert.equal(await page.evaluate(() => window.created.length), 1, 'the New sheet opened');
    assert.equal(await page.evaluate(() => typeof window.created[0].opts.onCreateFolder), 'function', 'the sheet offers Folder');
    await page.evaluate(() => window.answers.push('Signed'));
    await page.evaluate(() => window.created[0].opts.onCreateFolder());
    await page.waitForFunction(() => document.querySelectorAll('.fm-doc-folder').length === 1);
    assert.deepEqual((await calls(page)).at(-1), ['create', 'Signed', 'dfo_permits']);
    assert.deepEqual((await shown(page)).folders, ['Signed']);

    // A document started from the New sheet is filed here.
    await page.locator('[data-gallery-toolbar-action="new_document"]').tap();
    assert.equal(await page.evaluate(() => window.created.length), 2, 'the New sheet opened');
    await page.evaluate(() => window.docsEmbed.onDocumentCreated({ id: 'd9', title: 'Change order' }));
    await page.waitForFunction(() => window.store.placements['engine:d9'] === 'dfo_permits');

    // An upload in the folder goes into it.
    await page.evaluate(() => window.Portal.ProjectDocsTab.loadDocs);
    await page.setInputFiles('[data-doc-upload-input]', { name: 'Permit.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') });
    await page.waitForFunction(() => window.store.placements.up_new === 'dfo_permits');

    // Back comes out of the folder.
    await page.locator('.fm-doc-crumb-back').tap();
    await page.waitForFunction(() => !document.querySelector('.fm-doc-crumbs'));
    view = await shown(page);
    assert.deepEqual(view.folders, ['Permits']);
    assert.ok(!view.tiles.includes('engine:d2') && !view.tiles.includes('up_new'), 'what is in the folder stays in it');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('a new project (no id until New is pressed) still gets Folder in the New sheet the first time (GP-291)', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await pageFor(browser, PHONE);
    await mountDocsTab(page, { newProject: true });
    assert.deepEqual(await page.evaluate(() => window.store.calls), [], 'no folders to read before the project is saved');
    await page.locator('[data-gallery-toolbar-action="new_document"]').tap();
    await page.waitForFunction(() => window.created.length === 1);
    assert.equal(await page.evaluate(() => window.projectRecord.id), 'p1', 'New saved the project');
    assert.equal(await page.evaluate(() => typeof window.created[0].opts.onCreateFolder), 'function', 'the sheet offers Folder');
    await page.waitForFunction(() => document.querySelector('.fm-doc-folder strong')?.textContent === 'Permits');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('ticked documents Move into a folder; a folder renames, moves and deletes from its menu', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await pageFor(browser, PHONE);
    await mountDocsTab(page);
    // A long press ticks a document; the dock offers Move.
    const tile = page.locator('[data-photo-feed-id$="::engine:d1"]');
    const box = await tile.boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await page.waitForTimeout(650);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForSelector('[data-selection-extra="move"]');
    await page.evaluate(() => window.answers.push('dfo_permits'));
    await page.locator('[data-selection-extra="move"]').tap();
    await page.waitForFunction(() => window.store.placements['engine:d1'] === 'dfo_permits');
    assert.deepEqual(await page.evaluate(() => window.offered), ['Permits', 'Cancel'], 'Move offers every folder but the one they are in');
    await page.waitForFunction(() => !document.querySelector('[data-photo-feed-id$="::engine:d1"]'));
    assert.match(String((await page.evaluate(() => window.toasts.at(-1)))[1]), /Moved to Permits/);

    // The folder's menu: Rename and Delete (its documents go back to the top).
    await page.locator('.fm-doc-folder-more').tap();
    await page.evaluate(() => window.answers.push('Permits 2026'));
    await page.locator('.fm-doc-menu-item', { hasText: 'Rename' }).tap();
    await page.waitForFunction(() => document.querySelector('.fm-doc-folder strong')?.textContent === 'Permits 2026');
    await page.locator('.fm-doc-folder-more').tap();
    await page.locator('.fm-doc-menu-item', { hasText: 'Delete' }).tap();
    await page.waitForFunction(() => !document.querySelector('.fm-doc-folder'));
    assert.deepEqual((await shown(page)).tiles, ['engine:d1', 'engine:d2', 'up1'], 'a deleted folder\'s documents are back at the top');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('on a desktop a document is dragged onto a folder, and the ticked ones go with it', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await pageFor(browser, DESKTOP);
    await mountDocsTab(page);
    assert.equal(await page.locator('[data-photo-feed-id$="::up1"]').getAttribute('draggable'), 'true');
    await page.locator('[data-photo-feed-id$="::up1"]').dragTo(page.locator('.fm-doc-folder'));
    await page.waitForFunction(() => window.store.placements.up1 === 'dfo_permits');
    await page.waitForFunction(() => !document.querySelector('[data-photo-feed-id$="::up1"]'));
    assert.deepEqual((await calls(page)).at(-1), ['move', ['up1'], [], 'dfo_permits']);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.pf-wrap.selection-mode,.pf-thumb.selected').length), 0, 'a drag selects nothing');
    // Inside the folder, its documents drag back out onto the breadcrumb's top.
    await page.locator('.fm-doc-folder').click();
    await page.waitForSelector('.fm-doc-crumbs');
    await page.locator('[data-photo-feed-id$="::up1"]').dragTo(page.locator('.fm-doc-crumb', { hasText: 'Documents' }));
    await page.waitForFunction(() => !window.store.placements.up1);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('with the flag off the tab is flat and New opens the New document sheet at once', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await pageFor(browser, PHONE);
    await mountDocsTab(page, { flag: false });
    const view = await shown(page);
    assert.deepEqual(view.folders, []);
    assert.deepEqual(view.tiles, ['engine:d1', 'engine:d2', 'up1'], 'every document shows, wherever it was filed');
    assert.deepEqual(await page.evaluate(() => window.store.calls), [], 'no folder is read');
    await page.locator('[data-gallery-toolbar-action="new_document"]').tap();
    assert.equal(await page.locator('.fm-doc-menu').count(), 0, 'no menu');
    assert.equal(await page.evaluate(() => window.created.length), 1, 'the New document sheet opened');
    assert.equal(await page.evaluate(() => window.created[0].opts.onCreateFolder), undefined, 'no Folder in it');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
