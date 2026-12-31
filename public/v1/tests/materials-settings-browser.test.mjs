// The Operations settings (materials/settings.js) and Settings › Material calculations: the same pages of one settings kit
// app (materials/settings-pages.js, materials/settings-operations.js, settings/pricebook.js), behind the gear on a
// project's Operations tab and in Settings. A page shows only when the organization has its feature on and the person may
// use it; with none allowed there is no gear and no Settings section. There is no conversation in them (GP-782).
// Set MTS_SHOTS to a directory to save screenshots.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile, mkdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import {chromium} from 'playwright-core';

const publicRoot = new URL('../../', import.meta.url);
const types = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ttf': 'font/ttf' };
const FONT_AWESOME = 'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css';
const shots = process.env.MTS_SHOTS || '';

// The page is styled like the portal: fonts.css (which names Montserrat for bare divs, buttons and inputs), the
// platform font on the body, and the Font Awesome version the portal loads.
const PAGE = `<!doctype html><html><head><link rel="stylesheet" href="/fonts.css"><link rel="stylesheet" href="${FONT_AWESOME}" crossorigin="anonymous"><style>body{margin:0;font-family:'Inter',system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#f5f6f8}</style></head><body><div id="rOverlay" class="r-overlay"><div class="r-tab-content" style="display:flex;height:700px"><aside class="r-tab-sidebar" style="width:420px;position:relative"></aside><div class="r-tab-main" id="main" style="flex:1"></div></div></div><div id="settingsPane" style="padding:24px 24px 0"></div></body></html>`;

async function serve(){
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://fixture').pathname;
    if (path === '/fonts.css' || path.startsWith('/fonts/') || path.startsWith('/libraries/')) {
      try {
        const body = await readFile(new URL(path.slice(1), publicRoot));
        res.setHeader('Content-Type', types[path.slice(path.lastIndexOf('.'))] || 'text/plain');
        res.end(body);
      } catch { res.statusCode = 404; res.end(); }
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

// Stubs for what the tab and the panels read and write; every call is recorded in window.calls.
async function stub(page, port, { perms = true, flags = ['platform.pricebook', 'apps.firstmeasure', 'platform.materials'], off = [], guides = false } = {}){
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.evaluate(({ perms, flags, off }) => {
    const calls = window.calls = [];
    const TYPES = window.TYPES = [['material', 'Materials'], ['labor', 'Labor'], ['equipment', 'Equipment']].map(([id, name]) => ({ id, name, icon: 'fa-box', color: '#123456', revision: 1 }));
    window.__APP = { userOrgId: 'org' };
    const files = new Map();
    const file = (path) => { const url = String(path).split('?')[0]; if (!files.has(url)) files.set(url, new Promise((done, failed) => { const tag = document.createElement('script'); tag.src = url; tag.onload = done; tag.onerror = failed; document.head.append(tag); })); return files.get(url); };
    window.FirstMateEmbeddableApps = { registerApp(app){ window.mtApp = app; }, ensureFiles: (list) => list.reduce((before, path) => before.then(() => file(path)), Promise.resolve()) };
    const known = (group, flag) => flags.includes(`${group}.${flag}`) ? true : off.includes(`${group}.${flag}`) ? false : undefined;
    window.Portal = { util: { hasPerm: () => perms }, cfg: { userOrgId: 'org' }, modules: {}, navigation: { registerHandler(){}, read: () => ({}) },
      appFlags: { current: () => ({}), has: (group, flag) => known(group, flag) === true, value: (group, flag, fallback) => known(group, flag) ?? fallback } };
    window.DEFAULTS = () => ({ materials: { enabled: true, waste: { base_percent: 10, per_cut_foot_percent: 0.4, steep_percent: 4, min_percent: 8, max_percent: 20 }, rules: [
      { key: 'shingles', enabled: true, label: 'Shingles', group: 'Roofing', terms: [{ measurement: 'roof.squares', factor: 1 }], waste: 'roof', package: { unit: 'bundle', coverage: 0.3333 }, product_id: 'p1', product_type: '' },
      { key: 'drip', enabled: true, label: 'Drip edge', group: 'Roofing', terms: [{ measurement: 'roof.eaves', factor: 1 }, { measurement: 'roof.rakes', factor: 1 }], waste: 5, product_id: '', product_type: 'drip edge' }] },
      labor: { enabled: true, items: [{ item: 'tear_off', enabled: true }] } });
    window.CATALOG = { measurements: [{ id: 'roof.squares', label: 'Roof squares', unit: 'sq' }, { id: 'roof.eaves', label: 'Eaves', unit: 'lf' }, { id: 'roof.rakes', label: 'Rakes', unit: 'lf' }], work_items: [{ id: 'tear_off', label: 'Tear off', description: 'Remove the old roof.' }, { id: 'install', label: 'Install', description: 'Install the new roof.' }] };
    window.MaterialsAPI = {
      request: async (path, options = {}) => {
        calls.push(['materials-request', path, options.method || 'GET', options.body]);
        if (path.includes('measurement-defaults')) return options.method === 'PUT' ? { settings: options.body.settings, revision: 1 } : { settings: window.DEFAULTS(), industry: window.DEFAULTS(), catalog: window.CATALOG, revision: 0, stored: false };
        return { ledger: { revision: 0, sets: [], orders: [], deliveries: [] } };
      },
      resourceTypes: {
        list: async () => ({ resource_types: TYPES.map((row) => ({ ...row })) }),
        create: async (org, input) => { calls.push(['type-create', input.name, org]); return { resource_type: { ...input, revision: 1 } }; },
        patch: async (org, id, input) => { calls.push(['type-patch', id, input.name, input.line_item_sources, org]); return { resource_type: { ...input, revision: (input.expected_revision || 0) + 1 } }; },
        archive: async (org, id) => { calls.push(['type-archive', id, org]); return {}; }
      },
      suppliers: { list: async (org) => { calls.push(['suppliers-list', org]); return { suppliers: [{ id: 'sup1', name: 'ABC Supply', revision: 1, offerings: [{ item_id: 'p1', sku: '', price_cents: 3200 }], locations: [] }] }; } },
      projects: { list: async () => ({ material_lists: [], resource_types: TYPES }) },
      labor: { requirements: async () => ({ status: 'empty', requirements: [], counts: { open: 0, warning: 0, covered: 0 } }) },
      lists: {}, orders: {}
    };
    window.PlatformAPI = {
      baseUrl: () => `${location.origin}/v1/platform`,
      request: async (path) => {
        return path.includes('calculus') ? { ledger: { sets: [] } } : { documents: [] };
      },
      publication: { list: async () => ({ items: [] }), read: async (org, input) => input?.provider === 'materials-inputs' ? { value: [{ id: 'p1', name: 'Architectural shingles', type: 'Shingles' }, { id: 'p2', name: 'Drip edge 10ft', type: 'Drip edge' }] } : { status: 'missing' } },
      media: { list: async () => ({ media: [] }) }
    };
    // The price book renderer is the shared library; this stands in for it and records mounts.
    window.FirstMatePricebook = { configure(options){ calls.push(['pricebook-configure', options.currentOrganizationId?.()]); }, loadState: async () => {}, getState: () => ({ items: [{ id: 'p1', name: 'Architectural shingles', unit: 'bundle', internal_cost: 32 }] }),
      mount(host){ calls.push(['pricebook-mount']); host.innerHTML = '<div data-stub-pricebook>Price book items</div>'; return { destroy(){ calls.push(['pricebook-destroy']); } }; } };
    window.FirstMateWidgets = { mount: (stage) => { stage.textContent = '3D model'; return { setVisible(){}, destroy(){} }; } };
    window.activeProject = { id: 'p1', title: 'Saved' };
    window.host = { kind: 'project_workspace', getProject: () => window.activeProject, getActivePreviewTab: () => 'materials' };
  }, { perms, flags, off });
  if (guides) await page.addScriptTag({ url: '/libraries/guided-experiences/supplier-columns.js?v=test' });
  await page.addScriptTag({ url: '/libraries/platform-widgets/scope-data.js' });
  await page.addScriptTag({ url: '/libraries/app-runtime/app-chrome.js' });
  await page.addScriptTag({ url: '/libraries/apps/materials/settings.js?v=test' });
  return errors;
}

async function openTab(page){
  await page.addScriptTag({ url: '/libraries/apps/materials/project.js?v=test' });
  await page.evaluate(() => {
    const project = window.activeProject;
    window.handle = window.mtApp.mount({ project, projectId: project.id, entityId: project.id, orgId: 'org', active: true, panelRoot: document.getElementById('main'), sidebarRoot: document.querySelector('aside'), overlayRoot: document.getElementById('rOverlay'), host: window.host, projectWorkspace: window.host });
  });
  // The column's own New sublist (on a phone the column heading is hidden: the header names the list on screen, GP-399).
  await page.locator('.mt-resource-column [data-mt-new-category-list="material"]').waitFor({ state: 'attached' });
}


const pages = (page) => page.locator('.fmst-nav [data-go]').evaluateAll((all) => all.map((one) => one.dataset.go));
const go = (page, id) => page.evaluate((id) => document.querySelector(`.fmst-nav [data-go="${id}"]`).click(), id);
const title = (page) => page.locator('[data-title]').innerText();
const saves = (page) => page.evaluate(() => window.calls.filter((call) => call[0] === 'materials-request' && call[2] === 'PUT').map((call) => call[3]));
const saved = (page, count) => page.waitForFunction((count) => window.calls.filter((call) => call[0] === 'materials-request' && call[2] === 'PUT').length === count, count);
const rule = async (page, key) => (await saves(page)).at(-1).settings.materials.rules.find((one) => one.key === key);

async function withPage(options, run){
  const server = await serve(), browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  const open = async ({ viewport = { width: 1440, height: 900 }, ...more } = {}) => { const page = await browser.newPage({ viewport, hasTouch: viewport.width < 600 }); return { page, errors: await stub(page, server.address().port, more) }; };
  try { const first = await open(options); await run(first.page, { ...first, open }); assert.deepEqual(first.errors, []); } finally { await browser.close(); server.close(); }
}
async function gear(page){
  await openTab(page);
  await page.locator('[data-mt-materials-settings]').evaluate((button) => button.click());
  await page.locator('.fmst-nav [data-go]').first().waitFor({ state: 'attached' });
}
/** The pages as Settings › Material calculations has them. */
async function inSettings(page, options = {}){
  await page.evaluate(async (options) => {
    await window.FirstMateEmbeddableApps.ensureFiles(['/libraries/settings-kit/kit.js']);
    await window.FirstMateSettingsKit.styled();
    await window.FirstMateEmbeddableApps.ensureFiles(['/libraries/apps/materials/settings-pages.js']);
    const host = document.getElementById('settingsPane'); host.style.cssText = 'position:fixed;inset:0;z-index:99;background:#fff';
    window.frame = window.FirstMateSettingsKit.app('materials').mount(host, { orgId: 'org', ...options });
  }, options);
  await page.locator('.fmst-view > *').first().waitFor();
}

async function shot(page, name){
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await page.waitForTimeout(450);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

test('the gear opens every page a person has in the settings window, with settings on it and no conversation', () => withPage({}, async (page, { open }) => {
  await openTab(page);
  const button = page.locator('[data-mt-materials-settings]');
  assert.equal(await button.getAttribute('aria-label'), 'Operations settings');
  await button.evaluate((el) => el.click());
  await page.locator('.fmst-nav [data-go]').first().waitFor({ state: 'attached' });
  assert.deepEqual(await pages(page), ['calculations', 'categories', 'pricebook', 'suppliers', 'workforce']);
  await page.locator('[data-path="materials.enabled"]').waitFor({ state: 'attached' });
  assert.equal(await title(page), 'Calculations');
  assert.equal(await page.locator('.fmaf, .fma-ws-chat, .mts-agent, textarea').count(), 0, 'the assistant is the page’s, not a part of the settings');
  await shot(page, 'gear-calculations');
  await go(page, 'pricebook');
  await page.locator('[data-stub-pricebook]').waitFor();
  await go(page, 'suppliers');
  await page.locator('[data-go="suppliers|sup1"]').waitFor();
  assert.equal((await page.evaluate(() => window.calls)).filter(([kind]) => kind === 'pricebook-destroy').length, 1, 'the price book goes when its page is left');
  assert.equal(await page.evaluate(() => window.FirstMateMaterialsSettings.isOpen()), true);
  await page.evaluate(() => window.FirstMateMaterialsSettings.close());
  await page.locator('.fmst').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.FirstMateMaterialsSettings.isOpen()), false);

  const phone = await open({ viewport: { width: 390, height: 844 } });
  await gear(phone.page);
  await phone.page.locator('.fmst-nav [data-go="calculations"]').click();
  await phone.page.locator('[data-path="materials.enabled"]').waitFor({ state: 'attached' });
  assert.equal(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing runs off a phone');
  await shot(phone.page, 'gear-phone');
  assert.deepEqual(phone.errors, []);
}));

test('calculations: each change saves the whole of what the organization had, with its revision', () => withPage({}, async (page) => {
  await inSettings(page);
  assert.deepEqual(await page.locator('[data-doc] .fmst-group > .fmst-label, [data-doc] h3').allInnerTexts().then((all) => all.length > 0), true);
  await page.locator('[data-path="labor.enabled"]').evaluate((box) => box.click());
  await saved(page, 1);
  let [body] = await saves(page);
  assert.equal(body.expected_revision, 0);
  assert.deepEqual(body.settings, await page.evaluate(() => { const was = window.DEFAULTS(); was.labor.enabled = false; return was; }), 'only that changed');

  await page.locator('[data-go="calculations|roof-waste"]').click();
  await page.locator('[data-path="materials.waste.base_percent"]').fill('12');
  await saved(page, 2);
  assert.equal((await saves(page)).at(-1).settings.materials.waste.base_percent, 12);
  await page.locator('[data-path="materials.waste.min_percent"]').fill('30');
  await page.locator('[data-path="materials.waste.min_percent"]').blur();
  await page.getByText('The lowest waste is above the highest.').waitFor();
  assert.equal((await saves(page)).length, 2, 'what makes no sense is not saved');
  await page.locator('[data-path="materials.waste.min_percent"]').fill('8');
  await page.locator('[data-back]').click();

  await page.locator('[data-go="calculations|shingles"]').click();
  assert.equal(await title(page), 'Shingles');
  await page.locator('[data-path="rules.shingles.label"]').fill('Laminated shingles');
  await page.waitForFunction(() => document.querySelector('[data-title]').textContent === 'Laminated shingles');
  await page.waitForTimeout(900);
  assert.deepEqual([(await rule(page, 'shingles')).label, (await rule(page, 'shingles')).package, (await rule(page, 'shingles')).waste], ['Laminated shingles', { unit: 'bundle', coverage: 0.3333 }, 'roof']);
  await page.locator('[data-act="measure-add"]').click();
  await page.locator('[data-seg="rules.shingles.waste_kind"] [data-value="fixed"]').click().catch(() => page.getByText('The same on every roof').click());
  await page.waitForTimeout(900);
  assert.equal((await rule(page, 'shingles')).waste, 5);
  // Removing asks first.
  await page.locator('[data-act="remove"]').click();
  assert.ok(await rule(page, 'shingles'));
  await page.locator('[data-act="remove"]').click();
  await page.locator('[data-go="calculations|roof-waste"]').waitFor();
  await page.waitForTimeout(900);
  assert.equal(await rule(page, 'shingles'), undefined);
  assert.ok(await rule(page, 'drip'));
  await page.locator('[data-act="add"]').click();
  await page.locator('[data-path$=".label"]').waitFor();
  await page.waitForTimeout(900);
  assert.equal((await saves(page)).at(-1).settings.materials.rules.at(-1).label, 'New material');
  await page.locator('[data-back]').click();
  await page.locator('[data-act="reset"]').click(); await page.locator('[data-act="reset"]').click();
  await page.waitForTimeout(900);
  assert.deepEqual((await saves(page)).at(-1).settings, await page.evaluate(() => window.DEFAULTS()), 'reset is the industry defaults');
}));

test('resource categories: name, sources, a new one and removing one, through the organization’s own writers', () => withPage({}, async (page) => {
  await page.evaluate(() => { window.TYPES.push({ id: 'dumpsters', name: 'Dumpsters', icon: 'fa-box', color: '#123456', revision: 1 }); });
  await inSettings(page, { section: 'categories' });
  const types = () => page.evaluate(() => window.calls.filter(([kind]) => kind.startsWith('type-')));
  await page.locator('[data-cat="material"] [data-name]').fill('Supplies');
  await page.locator('[data-cat="material"] [data-name]').blur();
  await page.locator('[data-cat="labor"] [data-source="pricebook"]').click();
  await page.waitForFunction(() => window.calls.filter(([kind]) => kind === 'type-patch').length === 2);
  assert.deepEqual((await types()).map((call) => call.slice(0, 4)), [['type-patch', 'material', 'Supplies', undefined], ['type-patch', 'labor', 'Labor', ['pricebook']]].map((call) => call.map((one) => one ?? null)).map((call) => call.map((one) => one === null ? undefined : one)));
  await page.locator('[data-new] input').fill('Permits');
  await page.locator('[data-new] input').press('Enter');
  await page.waitForFunction(() => window.calls.some(([kind, name]) => kind === 'type-create' && name === 'Permits'));
  assert.equal(await page.locator('[data-cat="material"] [data-act="off"]').count(), 0, 'the built-in ones stay');
  await page.locator('[data-cat="dumpsters"] [data-act="off"]').click();
  assert.equal((await types()).some(([kind]) => kind === 'type-archive'), false, 'it asks first');
  await page.locator('[data-cat="dumpsters"] [data-act="off"]').click();
  await page.waitForFunction(() => window.calls.some(([kind, id]) => kind === 'type-archive' && id === 'dumpsters'));
  await page.locator('[data-cat="dumpsters"]').waitFor({ state: 'detached' });
}));

test('pages follow the organization’s features and the person; with none allowed there is no gear and no section', () => withPage({ flags: ['platform.materials'] }, async (page, { open }) => {
  await gear(page);
  assert.deepEqual(await pages(page), ['categories', 'workforce'], 'no price book, suppliers or calculations without their features');
  const all = 'const of = (more) => window.FirstMateMaterialsSettings.sections(more);';
  const sections = async (more) => { const { page: one } = await open(more); return one.evaluate(`(() => { ${all} return { gear: of({ categories: {} }), settings: of({ surface: 'settings' }) }; })()`); };
  const every = ['platform.pricebook', 'apps.firstmeasure', 'platform.materials'];
  assert.deepEqual(await sections({ flags: every, off: ['materials.resource_categories'] }), { gear: ['calculations', 'pricebook', 'suppliers'], settings: ['calculations'] });
  assert.deepEqual((await sections({ flags: ['platform.pricebook', 'platform.materials'], off: ['materials.resource_categories', 'apps.firstmeasure'] })).settings, [], 'the price book alone is Settings › Pricebook');
  // FM-394: they are the Materials app's; a FirstMeasure organization without it has none.
  assert.deepEqual(await sections({ flags: ['platform.pricebook', 'apps.firstmeasure'], off: ['platform.materials'] }), { gear: [], settings: [] });
  const denied = await open({ perms: false });
  await openTab(denied.page);
  await denied.page.locator('.mt-workspace-actions').waitFor({ state: 'attached' });
  assert.equal(await denied.page.locator('[data-mt-materials-settings]').count(), 0);
  assert.equal(await denied.page.evaluate(() => window.FirstMateMaterialsSettings.open({ categories: {} })), null);
}));

test('a page plays its setup until it is done, then is its settings; leaving the page ends the setup', () => withPage({ flags: ['platform.pricebook', 'apps.firstmeasure', 'platform.materials', 'apps.equipment', 'apps.crew'], guides: true }, async (page) => {
  await page.evaluate(() => {
    window.STATUS = { suppliers: { complete: false }, equipment: { complete: true }, workforce: { complete: false } };
    window.played = []; window.aborted = []; let suppliers = 0, crews = 0;
    window.FirstMateSupplierColumns = undefined;
    window.FirstMateGuides = { play: async (id, options) => {
      window.played.push({ id, replay: options?.replay, force: options?.force, inside: !!options?.container?.closest('.fmst-view') });
      if (window.hold) return new Promise((resolve) => options.signal.addEventListener('abort', () => { window.aborted.push(id); resolve({ status: 'ended' }); }));
      if (id === 'materials.pricebook_setup.roofing') return { status: 'dismissed' };
      if (id === 'operations.suppliers.setup' && suppliers++) window.STATUS.suppliers = { complete: true };
      if (id === 'operations.workforce.setup' && crews++) window.STATUS.workforce = { complete: true };
      return { status: 'completed' };
    } };
    window.PlatformAPI.publication.invoke = async (org, action, target, input, options) => { window.calls.push(['invoke', action, target.projectId, !!options?.idempotencyKey]); return action === 'operations.setup.status' ? { value: { setup: JSON.parse(JSON.stringify(window.STATUS)) } } : { value: { started: true } }; };
    const read = window.PlatformAPI.publication.read;
    window.PlatformAPI.publication.read = async (org, input) => input?.provider === 'workforce-setup' ? { value: { profile: { services: [{ id: 'roof', label: 'Roofing' }] }, assignees: [{ kind: 'resource_group', ref: { id: 'g1' }, name: 'Alpha crew', service_ids: ['roof'], members: 3, pay: null }] } } : read(org, input);
    window.FirstMateEmbeddableApps.mount = async (host, id, context) => { window.calls.push(['app', id, context.params.routed]); host.innerHTML = '<div data-stub-equipment>Fleet</div>'; return { destroy(){ window.calls.push(['app-gone', id]); } }; };
  });
  await gear(page);
  assert.deepEqual(await pages(page), ['calculations', 'categories', 'pricebook', 'suppliers', 'equipment', 'workforce']);
  // The price book plays its own once, without asking for it again (GP-230).
  await go(page, 'pricebook');
  await page.locator('[data-stub-pricebook]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.played), [{ id: 'materials.pricebook_setup.roofing', replay: undefined, force: undefined, inside: true }]);
  // Suppliers: ended with nothing saved, so it is offered again; finished, it is the list (FM-619).
  await go(page, 'suppliers');
  await page.locator('[data-start]').waitFor();
  await page.locator('[data-start]').click();
  await page.locator('[data-go="suppliers|sup1"]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.played.slice(1)), Array(2).fill({ id: 'operations.suppliers.setup', replay: true, force: true, inside: true }));
  // Equipment is set up already: the app itself, keeping its view to itself.
  await go(page, 'equipment');
  await page.locator('[data-stub-equipment]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.filter(([kind]) => kind === 'app')), [['app', 'portal.equipment', false]]);
  // Crews: the workforce app is turned on first, with a key of its own.
  await go(page, 'workforce');
  await page.locator('[data-start]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.filter(([kind]) => kind === 'app-gone').length), 1);
  assert.ok(await page.evaluate(() => window.calls.some(([kind, action, project, keyed]) => kind === 'invoke' && action === 'operations.workforce.setup.start' && project === 'p1' && keyed)));
  await page.locator('[data-start]').click();
  await page.getByText('Alpha crew').waitFor();
  // Change plays the setup again; leaving ends it, and so does closing the window (GP-254).
  await page.evaluate(() => { window.hold = true; });
  await page.locator('[data-act="setup"]').click();
  await page.waitForFunction(() => window.played.length === 6);
  await go(page, 'calculations');
  await page.waitForFunction(() => window.aborted.length === 1);
  await go(page, 'workforce');
  await page.locator('[data-act="setup"]').click();
  await page.waitForFunction(() => window.played.length === 7);
  await page.evaluate(() => window.FirstMateMaterialsSettings.close());
  await page.waitForFunction(() => window.aborted.length === 2);
}));

// FM-394: Calculations is also Settings › Reports › Default materials and labor (company.js). It belongs to the Materials
// app too: without platform.materials (every customer today) the Reports pane has no such sub-tab and settings search
// finds none of it. This runs company.js's own Reports pane code and the real settings search over the shipped index.
const companySource = (await readFile(new URL('libraries/apps/settings/company.js', publicRoot), 'utf8')).replaceAll('\r\n', '\n');
const reportDefaultsGate = companySource.match(/\n\s*(const canReportDefaults = [^\n]+)/)?.[1];
const reportsPane = companySource.slice(companySource.indexOf('    // **** Reports pane ----'), companySource.indexOf('    // **** Billing pane ----'));

test('Settings › Reports shows Default materials and labor, and search finds it, only with the Materials app', async () => {
  assert.ok(reportDefaultsGate, 'company.js declares canReportDefaults');
  assert.match(reportsPane, /\$\{canReportDefaults \? `[\s\S]*data-rp-subtab="defaults"[\s\S]*` : ''\}/, 'the sub-tab renders only behind canReportDefaults');
  const server = await serve();
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  const open = async (materials) => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate((materials) => {
      const flags = ['apps.firstmeasure', 'platform.pricebook', ...(materials ? ['platform.materials'] : [])];
      window.Portal = { util: { hasPerm: () => true }, navigation: { navigate(){} },
        appFlags: { current: () => ({}), has: (group, flag) => flags.includes(`${group}.${flag}`), value: (group, flag, fallback) => flags.includes(`${group}.${flag}`) || fallback } };
      window.FirstMateSettingsKit = { app:() => ({ async mount(host, options){ host.textContent = `Calculations editor ${options.only}`; } }) };
    }, materials);
    for (const file of ['settings/search-index.js', 'settings/search.js', 'materials/settings.js']) await page.addScriptTag({ url: `/libraries/apps/${file}?v=test` });
    await page.evaluate(({ gate, pane, materials }) => {
      document.getElementById('settingsPane').innerHTML = '<div id="paneReports"></div>';
      const appFlag = (group, flag) => group === 'apps' ? flag === 'firstmeasure' : group === 'platform' && (flag === 'pricebook' || (materials && flag === 'materials'));
      const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      new Function('canReports', 'appFlag', 'paneReports', 'escapeHtml', 'settingsText', 'currentOrgId', 'currentBranchId', 'showToast', `${gate}\n${pane}`)(
        true, appFlag, document.getElementById('paneReports'), escapeHtml, (key, fallback) => fallback, () => 'org', () => '', () => {});
    }, { gate: reportDefaultsGate, pane: reportsPane, materials });
    return { page, errors };
  };
  // What settings search offers in Reports for this text, from the generated index (the Calculations editor's own
  // controls included), for the Settings sidebar and the top bar alike.
  const found = (page, query) => page.evaluate((query) => window.FirstMateSettingsSearch.search(query, { sections: ['reports'] })
    .filter((item) => item.view === 'defaults'
      || [item.title, item.destinationTitle, ...(item.matchLabels || [])].some((label) => /default (materials|labor)/i.test(label)))
    .map((item) => item.destinationTitle || item.title), query);
  try {
    const off = await open(false);
    assert.equal(await off.page.locator('[data-rp-subtab]').count(), 0, 'no Report settings / Default materials and labor tabs');
    assert.equal(await off.page.locator('[data-rp-subpane="defaults"]').count(), 0);
    assert.equal(await off.page.getByText('Default materials and labor').count(), 0);
    assert.equal(await off.page.locator('[data-rp-subpane="report"] #rpToggles').count(), 1, 'the report settings are still there');
    for (const query of ['Default materials and labor', 'Default materials', 'Default labor']) assert.deepEqual(await found(off.page, query), [], `search "${query}" finds nothing`);
    assert.ok((await off.page.evaluate(() => window.FirstMateSettingsSearch.search('Customer info', { sections: ['reports'] }))).length > 0, 'other report settings are still found');
    assert.deepEqual(off.errors, []);

    const on = await open(true);
    assert.deepEqual(await on.page.locator('[data-rp-subtab]').evaluateAll((tabs) => tabs.map((tab) => tab.dataset.rpSubtab)), ['report', 'defaults']);
    await on.page.locator('[data-rp-subtab="defaults"]').click();
    assert.equal(await on.page.locator('[data-rp-subpane="defaults"]').innerText(), 'Calculations editor calculations');
    assert.equal(await on.page.locator('[data-rp-subpane="report"]').isHidden(), true);
    assert.ok((await found(on.page, 'Default materials and labor')).length > 0, 'search finds it with the Materials app');
    // GP-73: Settings search finds Material calculations and its sub-tabs, not the ones only a project's Operations
    // settings show (the price book and suppliers are found in Pricebook).
    const materials = (query) => on.page.evaluate((query) => window.FirstMateSettingsSearch.search(query, { sections: ['materials'] }).map((item) => item.title), query);
    assert.ok((await materials('Material calculations')).includes('Material calculations'), 'the section is found by its name');
    assert.ok((await materials('Resource categories')).includes('Resource categories'));
    for (const query of ['Equipment', 'Crews and Subcontractors', 'Suppliers, locations and delivery', 'Operations settings']) assert.deepEqual(await materials(query), [], `search "${query}" finds nothing in Material calculations`);
    assert.deepEqual(on.errors, []);
  } finally { await browser.close(); server.close(); }
});
