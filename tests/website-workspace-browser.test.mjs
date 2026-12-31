// The website and customer portal editor (docs/architecture/visual-editors.md): the real web editor, visual editor and
// editor frame over a stub WebsitesAPI. The two cards; a page's words and settings save by themselves and again after a
// failed save; a section is chosen from drawings; settings are in plain words; a page is published, copied and deleted;
// the portal's look is changed in the tray. Screenshots go to WEBSITE_WORKSPACE_SHOTS when it is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SHOTS = process.env.WEBSITE_WORKSPACE_SHOTS || '';
const ORIGIN = 'http://fm.test';
const PUBLIC = new URL('../public/', import.meta.url);
const SCRIPTS = ['doc-model/firstmate-doc-model.js', 'doc-widgets/firstmate-doc-widgets.js', 'doc-widgets/slide-widgets.js', 'doc-renderer/firstmate-doc-renderer.js', 'web-widgets/firstmate-web-widgets.js',
  'portal-widgets/firstmate-portal-widgets.js', 'editor-frame/editor-frame.js', 'doc-editor/firstmate-doc-editor.js', 'visuals/find.js', 'visuals/library.js', 'visuals/picker.js', 'visual-editor/firstmate-visual-editor.js', 'apps/web-editor/app.js'];

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;font-family:system-ui,sans-serif;--primary:#b42318}#app{position:fixed;inset:0}</style><script>
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const fail = (status) => Object.assign(new Error('HTTP ' + status), { status });
  const page = (id, title, role = 'page', more = {}) => ({ id, title, slug: title.toLowerCase(), role, revision: 1, enabled: true, nav: { header: true, footer: true }, seo: {}, published_version: 1, has_unpublished_changes: false, ...more });
  const server = window.__server = { failDrafts: 0, drafts: 0, definitions: {}, sites: {
    site_1: { id: 'site_1', name: 'Main website', site_kind: 'website', status: 'active', revision: 1, home_page_id: 'pg_home', settings: { chat: {}, seo: {} }, pages: [page('pg_home', 'Home'), page('pg_about', 'About')] },
    site_2: { id: 'site_2', name: 'Portal', site_kind: 'customer_portal', status: 'active', revision: 1, home_page_id: 'pg_sum', settings: {}, pages: [page('pg_sum', 'Summary', 'page', { portal_role: 'summary' }), page('pg_own', 'Warranty')] } } };
  const find = (site, id) => server.sites[site].pages.find((entry) => entry.id === id);
  const siteAnswer = (id) => ({ ok: true, site: copy(server.sites[id]), pages: copy(server.sites[id].pages), system_pages: id === 'site_2' ? [{ id: 'summary', title: 'Summary', icon: 'fa-house' }, { id: 'photos', title: 'Photos', icon: 'fa-image' }] : [] });
  const pageAnswer = (site, id) => ({ ok: true, revision: find(site, id).revision, page: { ...copy(find(site, id)), draft: { definition: copy(server.definitions[id]) } } });
  window.WebsitesAPI = {
    sites: { list: async () => ({ sites: Object.values(server.sites).map(copy) }), get: async (org, id) => siteAnswer(id), catalog: async () => ({ widgets: [], fonts: [], themes: [], capabilities: {} }),
      patch: async (org, id, patch) => { const site = server.sites[id]; Object.assign(site, copy(patch), { settings: { ...site.settings, ...copy(patch.settings || {}) }, revision: site.revision + 1 }); return siteAnswer(id); } },
    pages: {
      get: async (org, site, id) => pageAnswer(site, id), resolve: async () => ({ widget_data: {} }), versions: async () => ({ versions: [{ version: 1, published_at: '2026-12-01T00:00:00Z' }] }),
      create: async (org, site, body) => { const id = 'pg_' + server.sites[site].pages.length; server.sites[site].pages.push(page(id, body.title, 'page', { published_version: 0, has_unpublished_changes: true })); server.definitions[id] = window.__definition('New page'); return pageAnswer(site, id); },
      patch: async (org, site, id, patch) => { const target = find(site, id); Object.assign(target, copy(patch)); target.revision += 1; return pageAnswer(site, id); },
      saveDraft: async (org, site, id, body) => { if (server.failDrafts) { server.failDrafts -= 1; throw fail(503); } const target = find(site, id); server.definitions[id] = copy(body.definition); server.drafts += 1; target.revision += 1; target.has_unpublished_changes = true; return pageAnswer(site, id); },
      publish: async (org, site, id) => { const target = find(site, id); target.published_version += 1; target.has_unpublished_changes = false; target.revision += 1; return pageAnswer(site, id); },
      remove: async (org, site, id) => { server.sites[site].pages = server.sites[site].pages.filter((entry) => entry.id !== id); return { ok: true }; }
    }, baseUrl: () => location.origin
  };
  window.Portal = { capabilities: { value: (key, fallback) => fallback, current: () => ({ effective_by_key: {} }) }, ui: { showToast: (...args) => (window.__toasts ||= []).push(args) } };
  window.__APP = { userOrgId: 'org_1', orgName: 'Sample Roofing' };
  window.FirstMateEmbeddableApps = { registerApp: (app) => { window.webApp = app; }, need: async (name) => window[name] };
</script>${SCRIPTS.map((file) => `<script src="/libraries/${file}"></script>`).join('')}<script>
  window.__definition = (title) => { const M = window.FMDocModel, at = (x, y, w, h) => ({ x, y, w, h, rotation: 0, z: 0 });
    const words = (name, y, content) => M.createNode('text', { name, frame: at(48, y, 500, 40), props: { blocks: [{ id: M.generateId('blk'), type: 'paragraph', style_ref: 'h1', runs: [{ text: content }] }] } });
    const section = (name, content) => { const node = M.createNode('frame', { name, frame: at(0, 0, 720, 180), props: { layout: 'absolute' } }); node.children = [words(name + ' title', 60, content)]; return node; };
    const doc = M.createDocument({ kind: 'view' }); doc.root.children = [section('Hero', title), section('About', 'Who we are')]; return doc; };
  for (const site of Object.values(window.__server.sites)) for (const entry of site.pages) window.__server.definitions[entry.id] = window.__definition(entry.title + ' headline');
</script></head><body><div id="app"></div></body></html>`;

async function withSite(options, run) {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: options.viewport || { width: 1500, height: 900 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/*', async (route) => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin !== ORIGIN) return route.abort();
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
      if (pathname.startsWith('/libraries/')) return route.fulfill({ contentType: pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: await readFile(new URL(`.${pathname}`, PUBLIC), 'utf8').catch(() => '') });
      return route.fulfill({ status: pathname.includes('customer_portal') ? 200 : 404, contentType: 'text/html', body: '' });
    });
    await page.goto(`${ORIGIN}/`);
    await page.evaluate((embed) => { window.handle = window.webApp.mount({ root: document.querySelector('#app'), orgId: 'org_1', embed: { section: 'websites', ...embed } }); }, options.embed || {});
    await page.locator('[data-site-tile]').first().waitFor();
    const open = async (site, id) => {
      await page.locator(`[data-site-tile="${site}"] [data-tile-open]`).click();
      await page.locator(`[data-page-tile="${id}"] [data-tile-open]`).click();
      await page.locator('.fmde-stage .fmdoc-page').waitFor();
      await page.waitForTimeout(500);
    };
    await run(page, { open, shot: (name) => SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : null });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}
const until = (page, check, arg) => page.waitForFunction(check, arg, { timeout: 15000 });

test('the website and the customer portal are two cards, and only what the company has', async () => {
  await withSite({}, async (page) => {
    assert.deepEqual(await page.locator('[data-site-tile]').evaluateAll((tiles) => tiles.map((tile) => tile.dataset.siteTile)), ['site_1', 'site_2']);
    await page.locator('[data-site-tile="site_2"] [data-tile-open]').click();
    assert.equal(await page.locator('[data-system-tile="photos"]').count(), 1, 'the portal shows its built-in pages');
    assert.equal(await page.locator('[data-page-tile="pg_own"]').count(), 1, 'and the company’s own');
  });
  await withSite({ embed: { sites: false, portal: true } }, async (page) => {
    assert.deepEqual(await page.locator('[data-site-tile]').evaluateAll((tiles) => tiles.map((tile) => tile.dataset.siteTile)), ['site_2']);
  });
});

test('a page: words save by themselves and again after a failure, a drawn section is added, it is published', async () => {
  await withSite({}, async (page, { open, shot }) => {
    await open('site_1', 'pg_home');
    await shot('page');
    assert.equal(await page.locator('[data-editor-action="publish"]').isDisabled(), true, 'nothing new to publish');
    await page.evaluate(() => { window.__server.failDrafts = 1; });
    const words = await page.locator('.fmde-stage').getByText('Home headline').first().boundingBox();
    await page.mouse.dblclick(words.x + 30, words.y + words.height / 2);
    await page.keyboard.press('Control+A');
    await page.keyboard.type('Built to last');
    await page.keyboard.press('Escape');
    await until(page, () => JSON.stringify(window.__server.definitions.pg_home).includes('Built to last'));
    assert.equal(await page.evaluate(() => window.__server.failDrafts), 0, 'the first save failed');
    // Adding a section is a choice of drawings; the one taken goes in as one step.
    const names = () => page.evaluate(() => window.__fmweEditor.getDocument().root.children.map((node) => node.name));
    await page.locator('[data-ch-page-new]').click();
    await page.locator('[data-ch-tpl-card="tpl_faq"]').click();
    await until(page, () => window.__fmweEditor.getDocument().root.children.length === 3);
    await page.evaluate(() => window.__fmweEditor.undo());
    assert.deepEqual(await names(), ['Hero', 'About']);
    await page.locator('[data-editor-action="publish"]').click();
    await until(page, () => window.__server.sites.site_1.pages[0].published_version === 2 && !window.__server.sites.site_1.pages[0].has_unpublished_changes);
  });
});

test('what is selected has its settings beside it, in plain words', async () => {
  await withSite({}, async (page, { open, shot }) => {
    await open('site_1', 'pg_home');
    await page.evaluate(() => window.__fmweEditor.select([window.__fmweEditor.getDocument().root.children[0].id]));
    const settings = page.locator('.fmde-inspector');
    await settings.locator('.fmde-section').first().waitFor();
    const said = await settings.innerText();
    assert.match(said, /Section/);
    assert.match(said, /Goes to/);
    assert.doesNotMatch(said, /slug|absolute|Stroke|Frame/i);
    assert.equal(await settings.locator('.fmde-color-text').evaluateAll((fields) => fields.some((field) => /var\(/.test(field.value + field.placeholder))), false);
    const goes = settings.locator('.fmde-field', { hasText: 'Goes to' }).locator('select');
    assert.deepEqual(await goes.locator('option').allInnerTexts(), ['Nowhere', 'Home', 'About', 'Web address']);
    await goes.selectOption({ label: 'About' });
    assert.deepEqual(await page.evaluate(() => window.__fmweEditor.getDocument().root.children[0].props.link), { page: 'about' });
    await shot('settings');
    // Nothing selected: the settings are away, and the page has the room.
    await page.evaluate(() => window.__fmweEditor.select([]));
    await until(page, () => document.querySelector('.fmde-root').classList.contains('fmde-insp-collapsed'));
  });
});

test('the page’s tray saves by itself; a page is copied and deleted from the menu', async () => {
  await withSite({}, async (page, { open }) => {
    await open('site_1', 'pg_about');
    await page.locator('[data-ch-tab="page"]').click();
    await page.locator('[data-tray-input="seo_title"]').fill('About our crew');
    await until(page, () => window.__server.sites.site_1.pages[1].seo.title === 'About our crew');
    const menu = async (name) => { await page.locator('.fmde-open-menu-btn').click(); await page.locator('.fmde-menu-item', { hasText: name }).locator('visible=true').click(); };
    await page.locator('.fmde-open-menu-btn').click();
    const entries = (await page.locator('.fmde-open-menu-list .fmde-menu-label').allInnerTexts()).map((entry) => entry.trim());
    assert.ok(entries.includes('Version history') && !entries.includes('File') && !entries.includes('Tools'), String(entries));
    await page.keyboard.press('Escape');
    await menu('Make a copy');
    await until(page, () => window.__fmweState.ed?.page?.title === 'About copy');
    assert.equal(await page.evaluate(() => JSON.stringify(window.__server.definitions.pg_2).includes('About headline')), true);
    await page.locator('.fmde-stage .fmdoc-page').waitFor();
    await menu('Delete page');
    await page.locator('[data-cd-ok]').click();
    await until(page, () => window.__server.sites.site_1.pages.length === 2);
    await page.locator('[data-page-tile="pg_about"]').waitFor();
  });
});

test('the portal’s look is in the tray and saves as it changes', async () => {
  await withSite({}, async (page, { open, shot }) => {
    await open('site_2', 'pg_own');
    await page.locator('[data-ch-tab="page"]').click();
    await page.locator('[data-page-tray] [role=radio]', { hasText: 'Round' }).click();
    await until(page, () => JSON.stringify(window.__server.sites.site_2.settings).includes('round'));
    assert.equal(await page.locator('[data-tray-input="slug"]').count(), 0, 'a portal page has no address of its own');
    // Tinted is the company's own colour under the page as well, not a stand-in blue.
    await page.evaluate(() => { document.documentElement.style.setProperty('--primary', '#d93025'); delete (window.Portal?.cfg || {}).branding; delete (window.__APP || {}).orgBranding; });
    await page.locator('[data-page-tray] [role=radio]', { hasText: 'Tinted' }).click();
    await until(page, () => JSON.stringify(window.__server.sites.site_2.settings).includes('tinted') && getComputedStyle(document.querySelector('.fmdoc-page')).backgroundColor.startsWith('color('));
    await page.waitForTimeout(400);
    await until(page, () => { const m = getComputedStyle(document.querySelector('.fmdoc-page')).backgroundColor.match(/[\d.]+/g).map(Number); return m[0] > m[2]; });
    await shot('portal');
  });
});

test('on a phone a page opens with its row, its sections and its tray', async () => {
  await withSite({ viewport: { width: 390, height: 844 } }, async (page, { open, shot }) => {
    await open('site_1', 'pg_home');
    assert.equal(await page.locator('[data-editor-action="publish"]').isVisible(), true);
    await page.locator('[data-ch-tab="page"]').click();
    await page.locator('[data-page-tray]').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 391), 'nothing is wider than the phone');
    await shot('phone');
  });
});

test('something added keeps its size at every width, however tall a section has grown, and never lands on what is there', async () => {
  for (const viewport of [{ width: 1500, height: 900 }, { width: 390, height: 844 }]) await withSite({ viewport }, async (page, { open, shot }) => {
    await open('site_1', 'pg_home');
    // The first section has grown, as one does around a long form.
    const hero = await page.evaluate(() => window.__server.definitions.pg_home.root.children[0].id);
    await page.addStyleTag({ content: `.fmde-stage [data-node-id="${hero}"]{min-height:1100px!important}` });
    for (let n = 1; n <= 3; n += 1) {
      const tile = page.locator('[data-fmpk-item="el_lead_form"]').first();
      const sheet = page.locator('.fmde-insp-closable [aria-label="Close"]').first();
      if (viewport.width < 900 && await sheet.isVisible()) await sheet.click();
      if (!await tile.isVisible()) await page.locator('[data-ch-tab="widgets"]').first().click();
      await tile.click();
      await until(page, (count) => JSON.stringify(window.__server.definitions.pg_home).split('"web.lead_form@').length - 1 >= count, n);
    }
    const forms = await page.evaluate(() => { const out = [], walk = (node, top) => { if (String(node.props?.widget).startsWith('web.lead_form')) out.push({ w: node.frame.w, section: top }); (node.children || []).forEach((child) => walk(child, top || child.id)); }; walk(window.__server.definitions.pg_home.root, ''); return out; });
    assert.equal(new Set(forms.map((form) => form.w)).size, 1, `one size at ${viewport.width}: ${JSON.stringify(forms)}`);
    assert.ok(forms[0].w >= 300, `readable on a desktop: ${forms[0].w}`);
    assert.equal(new Set(forms.map((form) => form.section)).size, 3, 'a full section is left as it was');
    await shot(`added-${viewport.width}`);
  });
});
