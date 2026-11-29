// GP-335 (GP-317): the document style picker (libraries/apps/documents/style-picker.js). This document's first page in
// each library style plus Custom, all visible without scrolling, the current one marked; one resolve per style with its
// theme_ref and the page refitted to its margins; a click patches theme_ref and the refitted overrides, as the editor's
// theme switch does, and tells the host (onPicked). Runs the real doc model and renderer in Chromium with a stub
// DocumentsAPI over a library template and the library's themes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const FILES = {
  '/libraries/doc-model/firstmate-doc-model.js': read('../public/libraries/doc-model/firstmate-doc-model.js'),
  '/libraries/doc-renderer/firstmate-doc-renderer.js': read('../public/libraries/doc-renderer/firstmate-doc-renderer.js'),
  '/libraries/apps/documents/style-picker.js': read('../public/libraries/apps/documents/style-picker.js')
};
const ORIGIN = 'http://fm.test';
const entry = (kind, id) => JSON.parse(read(`../public/v1/config-library/snapshot/${kind}/${id}.json`)).data;
const TEMPLATE = entry('document_template', 'tpl_instant_roofing_detailed').definition;
const library = (id, order, name) => ({ id, name, status: 'active', order, metadata: { preset: true, preset_id: id }, definition: entry('document_theme', id).definition });
// The catalog lists the library's copies first (each with its order), then the organization's own.
const THEMES = [
  library('thm_triangles', 10, 'Triangles'), library('thm_margin', 20, 'Margin'), library('thm_clean', 30, 'Clean'),
  { ...library('thm_clean', 40, 'Blank'), id: 'thm_blank', metadata: { preset: true, preset_id: 'thm_blank' } },
  { id: 'thm_ours', name: 'Ours', status: 'active', metadata: {}, definition: entry('document_theme', 'thm_clean').definition }
];
const DOC = { id: 'doc_1', document_type: 'proposal', status: 'draft', title: 'Proposal', template_ref: { template_id: 'tpl_x', version: 3 }, theme_ref: { theme_id: 'thm_margin' }, overrides: [], outputs: {} };

const PAGE = `<!doctype html><html><head><style>body{margin:0;font-family:sans-serif}#host{width:900px;height:560px}</style><script>
  window.__log = { resolves: [], patches: [], picked: [], gets: 0 };
  window.__doc = ${JSON.stringify(DOC)};
  const themes = ${JSON.stringify(THEMES)};
  const template = window.__template = ${JSON.stringify(TEMPLATE)};
  const copy = (value) => JSON.parse(JSON.stringify(value));
  window.DocumentsAPI = {
    catalog: { get: async () => ({ ok: true, themes: copy(themes), types: [{ id: 'proposal', default_theme_id: 'thm_margin' }] }) },
    templates: {
      get: async () => ({ template: { id: 'tpl_x', current_version: 3 } }),
      version: async () => ({ version: { version: 3, definition: copy(template) } })
    },
    documents: {
      get: async () => { window.__log.gets++; return { ok: true, document: copy(window.__doc) }; },
      resolve: async (org, id, body) => {
        window.__log.resolves.push({ org, id, body: copy(body) });
        await new Promise((done) => setTimeout(done, 20));
        const theme = themes.find((entry) => entry.id === body.theme_ref.theme_id);
        return { ok: true, resolved_definition: window.FMDocModel.applyOverrides(copy(template), body.overrides || window.__doc.overrides).document, theme: copy(theme.definition), theme_vars: {}, widget_data: {} };
      },
      patch: async (org, id, patch) => { window.__log.patches.push(copy(patch)); window.__doc = { ...window.__doc, ...copy(patch), revision: 2 }; return { ok: true, document: copy(window.__doc) }; }
    }
  };
</script><script src="/libraries/doc-model/firstmate-doc-model.js"></script><script src="/libraries/doc-renderer/firstmate-doc-renderer.js"></script><script src="/libraries/apps/documents/style-picker.js"></script></head><body><div id="host"></div></body></html>`;

async function withPage(run){
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 }, reducedMotion: 'reduce' });
    await page.route(`${ORIGIN}/**`, async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE });
      if (FILES[pathname]) return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: FILES[pathname] });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    await run(page);
  } finally { await browser.close(); }
}
const tiles = (page) => page.$$eval('.fmsp-tile', (rows) => rows.map((row) => `${row.querySelector('[data-name]').textContent.trim()}${row.getAttribute('aria-pressed') === 'true' ? '*' : ''}`));
const drawn = (page) => page.waitForFunction(() => document.querySelectorAll('.fmsp-tile:not(.fmsp-custom) .fmsp-doc .fmdoc-page, .fmsp-tile:not(.fmsp-custom) .fmsp-doc [data-page-id]').length >= 4 && !document.querySelector('.fmsp-tile:not(.fmsp-custom) [data-state]'));

test('the styles of this document side by side: every one visible, the current marked, a click applies it as the editor does', async () => {
  await withPage(async (page) => {
    await page.evaluate(() => { window.__picker = window.FirstMateDocStylePicker.mount(document.getElementById('host'), { orgId: 'org_1', documentId: 'doc_1', onPicked: (id, label) => window.__log.picked.push([id, label]) }); });
    await drawn(page);
    assert.deepEqual(await tiles(page), ['Triangles', 'Margin*', 'Clean', 'Blank', 'Custom'], 'the library styles in order, then Custom; the current one marked; the organization\'s own theme is not a tile of its own');

    // One resolve per style, each in its style with the page refitted to its margins (the current one moves nothing).
    const resolves = await page.evaluate(() => window.__log.resolves);
    assert.deepEqual(resolves.map((entry) => entry.body.theme_ref.theme_id).sort(), ['thm_blank', 'thm_clean', 'thm_margin', 'thm_triangles']);
    assert.ok(resolves.every((entry) => entry.org === 'org_1' && entry.id === 'doc_1'));
    const expected = await page.evaluate(() => {
      const theme = (id) => window.DocumentsAPI.catalog.get().then((res) => res.themes.find((entry) => entry.id === id).definition);
      return Promise.all(['thm_clean', 'thm_margin'].map(async (id) => window.FMDocModel.pageSetupOverrides(JSON.parse(JSON.stringify(window.__template)), await theme(id))));
    });
    const sent = (id) => resolves.find((entry) => entry.body.theme_ref.theme_id === id).body.overrides;
    assert.ok(expected[0].length > 0, 'Clean has other margins than the template');
    assert.deepEqual(sent('thm_clean'), expected[0]);

    // All of it fits: no scrolling, every page inside the box, first page only.
    const box = await page.evaluate(() => {
      const root = document.querySelector('.fmsp'), rect = root.getBoundingClientRect();
      const pages = [...document.querySelectorAll('.fmsp-page')].map((el) => el.getBoundingClientRect());
      return { scroll: root.scrollHeight - root.clientHeight, inside: pages.every((p) => p.left >= rect.left - 1 && p.right <= rect.right + 1 && p.top >= rect.top - 1 && p.bottom <= rect.bottom + 1),
        width: pages[0].width, perTile: [...document.querySelectorAll('.fmsp-tile:not(.fmsp-custom) .fmsp-doc')].map((doc) => doc.querySelectorAll('.fmdoc-page, [data-page-id]').length) };
    });
    assert.ok(box.scroll <= 0 && box.inside, `every style is visible without scrolling (${JSON.stringify(box)})`);
    assert.ok(box.width > 120, 'thumbnails big enough to tell apart');

    // A resize rescales; nothing is resolved again.
    await page.evaluate(() => { const host = document.getElementById('host'); host.style.width = '520px'; host.style.height = '640px'; });
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => window.__log.resolves.length), 4);
    assert.ok(await page.evaluate(() => { const root = document.querySelector('.fmsp'); return root.scrollHeight <= root.clientHeight; }));

    // A click: theme_ref and the refitted overrides, as the editor's theme switch saves them; the host is told.
    await page.click('.fmsp-tile[data-tile="thm_clean"]');
    await page.waitForFunction(() => window.__log.picked.length === 1);
    const patch = await page.evaluate(() => window.__log.patches[0]);
    assert.deepEqual(patch.theme_ref, { theme_id: 'thm_clean' });
    assert.deepEqual(patch.overrides, expected[0]);
    assert.deepEqual(await page.evaluate(() => window.__log.picked[0]), ['thm_clean', 'Clean']);
    assert.deepEqual(await tiles(page), ['Triangles', 'Margin', 'Clean*', 'Blank', 'Custom']);
    assert.deepEqual(await page.evaluate(() => window.__picker.current()), { id: 'thm_clean', name: 'Clean' });
    // The current one again changes nothing.
    await page.click('.fmsp-tile[data-tile="thm_clean"]');
    assert.equal(await page.evaluate(() => window.__log.patches.length), 1);

    // Custom with no theme editor here: it says to ask.
    await page.click('.fmsp-tile[data-tile="custom"]');
    assert.match(await page.textContent('[data-note]'), /Tell me what you’d like/);
    assert.equal(await page.evaluate(() => window.__log.patches.length), 1);

    // refresh() draws again; destroy() empties the host.
    await page.evaluate(() => window.__picker.refresh());
    await drawn(page);
    assert.equal(await page.evaluate(() => window.__log.resolves.length), 8);
    await page.evaluate(() => window.__picker.destroy());
    assert.equal(await page.evaluate(() => document.getElementById('host').innerHTML), '');
  });
});

test('a document in the organization\'s own style shows it on the Custom tile, marked; onCustom takes the Custom click', async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      window.__doc.theme_ref = { theme_id: 'thm_ours' };
      window.__customs = 0;
      window.__picker = window.FirstMateDocStylePicker.mount(document.getElementById('host'), { orgId: 'org_1', documentId: 'doc_1', onPicked: (id, label) => window.__log.picked.push([id, label]), onCustom: () => { window.__customs++; } });
    });
    await drawn(page);
    await page.waitForFunction(() => window.__log.resolves.length === 5);
    assert.deepEqual(await tiles(page), ['Triangles', 'Margin', 'Clean', 'Blank', 'Ours*']);
    await page.click('.fmsp-tile[data-tile="custom"]');
    assert.equal(await page.evaluate(() => window.__customs), 1);
    assert.equal(await page.evaluate(() => window.__log.patches.length), 0);
  });
});
