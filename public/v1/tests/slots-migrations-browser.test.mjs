// One block per migrated slot (docs/architecture/slots.md, "The migration recipe", step 7): the real app mounted in a
// stub page twice, with its hand-drawn markup (no AppSlots) and through AppSlots with the slot's defaults entry, at the
// recipe's widths (1440 desktop, a 760 px desktop panel, a 375 phone) and in each state its conditions produce. The
// header is the same markup (ids, classes, labels, order) and the same pixels; the slot resolves to the expected items;
// an organization's added item appears, a hidden one disappears; clicks reach the app's handlers.
//
// Run: node --import tsx --test tests/slots-migrations-browser.test.mjs   (in public/v1; CHROME_PATH optional)
// SLOTS_SCREENSHOTS=1 also writes output/slots/<slot id>/before-*.png and after-*.png and keeps them; then
// `node tools/slots/compare-screenshots.mjs output/slots/<slot id>` writes the diffs. SLOTS_BEFORE_VIEWER=<file> takes
// the "before" from another copy of the app (for example the app as it was before the migration, from git).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { declarationsForClient } from '../platform/slots/registry.ts';
import { SLOT_HANDLERS, SLOT_CONTROLS, SLOT_SOURCES } from '../platform/slots/handlers.ts';
import { compareImages } from '../../../tools/slots/compare-screenshots.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const publicDir = path.join(repo, 'public');
const read = (relative) => readFile(path.join(publicDir, relative), 'utf8');
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const keep = process.env.SLOTS_SCREENSHOTS === '1';
/** The ids a page registered that the bundle declares, and the ids it declares (the library's own are left out). */
const LIBRARY_BUNDLE = 'libraries/app-runtime/app-slots.js';
const declaredBy = (bundle) => [...SLOT_HANDLERS, ...SLOT_CONTROLS, ...SLOT_SOURCES].filter((entry) => entry.bundle === bundle).map((entry) => entry.id).sort();
const registeredBy = (registered, bundle) => {
  const library = new Set(declaredBy(LIBRARY_BUNDLE));
  const declared = new Set(declaredBy(bundle));
  const ids = [...registered.handlers, ...registered.controls, ...registered.sources].filter((id) => !library.has(id));
  assert.deepEqual(ids.filter((id) => !declared.has(id)), [], `${bundle}: every id it registers is declared`);
  return ids.sort();
};
/** A promise made once, on first use. */
const once = (fn) => { let promise = null; return () => (promise ||= fn()); };

let browser;
test.before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
test.after(async () => { await browser?.close(); });

// ---- My Projects: projects.header.end ----------------------------------------------------------------------------
const PROJECTS = 'projects.header.end';
const projectsDefaults = JSON.parse(await readFile(new URL('./fixtures/slots/projects.header.end.json', import.meta.url), 'utf8'));
const viewerSource = await read('libraries/apps/projects/viewer.js');
const beforeViewerSource = process.env.SLOTS_BEFORE_VIEWER ? await readFile(process.env.SLOTS_BEFORE_VIEWER, 'utf8') : viewerSource;
const libraries = await Promise.all(['libraries/conditions/conditions.js', 'libraries/app-runtime/slot-resolve.js', 'libraries/app-runtime/app-slots.js'].map(read));
const mapViewSource = await read('libraries/apps/projects/map-view.js');

const WIDTHS = {
  desktop: { viewport: { width: 1440, height: 900 } },
  panel: { viewport: { width: 1440, height: 900 }, panelWidth: 760 },
  phone: { viewport: { width: 375, height: 812 }, mobile: true }
};
const STATES = {
  list: { view: 'list' },
  tiles: { view: 'tiles' },
  stages: { view: 'stages' },
  map: { view: 'map' },
  map_first: { view: 'map', mapFirst: true },
  features_off: { view: 'tiles', flags: { project_boards: false, project_stages_view: false, project_map: false } }
};

/** The viewer in a stub portal, its header drawn by hand (`slots: false`) or by AppSlots. */
async function mountProjects({ slots, width, state, overlays = {}, source = viewerSource }){
  const size = WIDTHS[width];
  const context = await browser.newContext(size.mobile ? { viewport: size.viewport, userAgent: MOBILE_UA, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } : { viewport: size.viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://fm.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app-kit/v1/icons.css"><style>html,body{margin:0;height:100%;font:14px Arial,sans-serif}.main-panels{height:100%;box-sizing:border-box;padding:12px;overflow:auto}</style><div class="main-panels" id="mainPanels"><div class="fm-tabpanel active" id="tab_viewer" style="height:100%"></div></div>' });
    // The kit's Font Awesome (6.0.0, the portal's version) names its fonts at ../webfonts/; the kit ships the solid one.
    const file = /\/webfonts\/fa-solid-900\.woff2$/.test(url.pathname) ? path.join(publicDir, 'app-kit/v1/fonts/fa-solid-900.woff2') : path.join(publicDir, decodeURIComponent(url.pathname));
    if (!file.startsWith(publicDir)) return route.fulfill({ status: 404 });
    try { return route.fulfill({ body: await readFile(file), contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.woff2') ? 'font/woff2' : 'application/octet-stream' }); }
    catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto('https://fm.test/');
  await page.evaluate(async () => { await document.fonts.load('900 16px "Font Awesome 6 Free"'); await document.fonts.ready; });
  const spec = STATES[state];
  await page.evaluate(({ spec, panelWidth }) => {
    if (panelWidth) document.getElementById('mainPanels').style.width = `${panelWidth}px`;
    const projects = [
      { id: 'p1', address: '1 Main St, Austin, TX 78701', title: '1 Main St', lat: 30.26, lng: -97.74, created_at: '2026-10-01 10:00:00', status: 'project' },
      { id: 'p2', address: '2 Oak Ave, Austin, TX 78702', title: 'Ada Lovelace', lat: 30.27, lng: -97.73, created_at: '2026-10-02 10:00:00', status: 'project' }
    ];
    const board = { id: 'sales', title: 'Sales', color: '#2563eb', columns: [{ id: 'lead', title: 'Lead', color: '#f59e0b', cards: [{ project_id: 'p1' }, { project_id: 'p2' }] }] };
    const off = spec.flags || {};
    const flags = { platform: { project_boards: off.project_boards ?? true, project_stages_view: off.project_stages_view ?? true, expanded_access: true }, apps: { project_map: off.project_map ?? true } };
    window.__APP = { userOrgId: 'org_test', userId: 'user_test' };
    class OverlayView { setMap(){ this.onAdd?.(); } getProjection(){ return null; } getPanes(){ return { overlayMouseTarget: document.querySelector('.pm-canvas') }; } }
    class GoogleMap { addListener(){} getProjection(){ return null; } getZoom(){ return 12; } getCenter(){ return null; } setMapTypeId(){} moveCamera(){} fitBounds(){} }
    window.google = { maps: { Map: GoogleMap, OverlayView, LatLngBounds: class { extend(){} }, LatLng: class {}, event: { trigger(){}, addListenerOnce(){} }, ControlPosition: {} } };
    const css = new Map();
    window.Portal = {
      util: {
        $: (selector, root = document) => root.querySelector(selector),
        escapeHtml: (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
        injectCSS: (id, text) => { if (css.has(id)) return; const style = document.createElement('style'); style.textContent = text; document.head.appendChild(style); css.set(id, style); },
        formatDate: (value) => String(value || ''),
        postAction: async (action) => ({ data: action === 'list_projects' ? { projects: projects.map((p) => ({ ...p })) } : {} }),
        enableSafeBackdropClose(){}, fmJson: async () => ({}), fmPost: async () => ({}), fmUrl: (p) => `/v1/${p}`, googleMapsApiKey: () => '', currentActor: () => ({}), hasPerm: () => false
      },
      apps: { registerPortalApp(app){ window.viewerApp = app; } },
      appFlags: { value: (group, key, fallback) => (flags[group] && key in flags[group] ? flags[group][key] : fallback) },
      navigation: { read: () => ({ projectView: spec.view }) },
      routeState: { set(){} },
      currentUser: { id: 'user_test', permissions: {}, appEntitlements: [{ id: 'portal.viewer', option_values: { map_first: !!spec.mapFirst } }] },
      credits: { refreshCredits(){} },
      ProjectViewer: { renderTabs(){} },
      modules: { request: { openProject(){} } }
    };
    window.PlatformAPI = { work: { boards: async () => ({ boards: [board] }) } };
  }, { spec, panelWidth: WIDTHS[width].panelWidth || 0 });
  if (slots) {
    for (const content of libraries) await page.addScriptTag({ content });
    await page.evaluate((answer) => window.AppSlots.receive(answer), { declarations: declarationsForClient(), defaults: { [PROJECTS]: projectsDefaults.items }, library: {}, overlays, version: 'test' });
  }
  await page.addScriptTag({ content: mapViewSource });
  await page.addScriptTag({ content: source });
  await page.evaluate(() => window.viewerApp.mount(document.querySelector('#tab_viewer')));
  await page.waitForTimeout(250);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return { context, page, errors };
}

/** What a person and the app's CSS and tests see of the header's right side: element by element, visible ones only. */
const headerShape = (page) => page.evaluate(() => {
  const actions = document.querySelector('.v-head').lastElementChild;
  const shape = (el) => [...el.children].filter((child) => child.getClientRects().length && !child.hidden).map((child) => ({
    tag: child.tagName, id: child.id || '', classes: [...child.classList].filter((name) => !name.startsWith('fm-slot')).sort().join(' '),
    label: child.getAttribute('aria-label') || '', subview: child.getAttribute('data-app-subview') || '', expanded: child.getAttribute('aria-expanded') || '',
    text: child.matches('span') ? child.textContent.trim() : '', icon: child.matches('i') ? child.className : '',
    children: child.matches('#vManageViewPanel') ? [] : shape(child)
  }));
  return { classes: [...actions.classList].filter((name) => !name.startsWith('fm-slot')).sort().join(' '), children: shape(actions) };
});
// The header's title and right side, padded (in the map view the header is display: contents, floating on the map).
async function shot(page){
  const measure = () => page.evaluate(() => {
    const head = document.querySelector('.v-head');
    const rects = [head.querySelector('.v-title'), head.lastElementChild].map((el) => el.getBoundingClientRect()).filter((rect) => rect.width && rect.height);
    const left = Math.max(0, Math.floor(Math.min(...rects.map((rect) => rect.left)) - 8)), top = Math.max(0, Math.floor(Math.min(...rects.map((rect) => rect.top)) - 8));
    const right = Math.min(innerWidth, Math.ceil(Math.max(...rects.map((rect) => rect.right)) + 8)), bottom = Math.min(innerHeight, Math.ceil(Math.max(...rects.map((rect) => rect.bottom)) + 8));
    return { x: left, y: top, width: right - left, height: bottom - top };
  });
  // The map view settles its floating header over a few frames: take it once two measures a frame apart agree.
  let clip = await measure();
  for (let tries = 0; tries < 30; tries += 1) {
    await page.waitForTimeout(50);
    const next = await measure();
    if (JSON.stringify(next) === JSON.stringify(clip)) break;
    clip = next;
  }
  return page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
}

test('My Projects header: the slot draws the same markup and pixels as the hand-drawn header, at every width and state', async () => {
  const folder = keep ? path.join(repo, 'output', 'slots', PROJECTS) : path.join(os.tmpdir(), `slots-${process.pid}`);
  await mkdir(folder, { recursive: true });
  const report = [];
  for (const state of Object.keys(STATES)) {
    for (const width of Object.keys(WIDTHS)) {
      const before = await mountProjects({ slots: false, width, state, source: beforeViewerSource });
      const after = await mountProjects({ slots: true, width, state });
      try {
        assert.deepEqual(before.errors, [], `${state}/${width} before`);
        assert.deepEqual(after.errors, [], `${state}/${width} after`);
        assert.equal(await after.page.evaluate(() => document.querySelector('.v-head').lastElementChild.tagName), 'APP-SLOT', `${state}/${width}: the slot is mounted`);
        assert.deepEqual(await headerShape(after.page), await headerShape(before.page), `${state}/${width}: same header markup`);
        const name = `${state}-${width}.png`;
        await writeFile(path.join(folder, `before-${name}`), await shot(before.page));
        await writeFile(path.join(folder, `after-${name}`), await shot(after.page));
        const result = await compareImages(path.join(folder, `before-${name}`), path.join(folder, `after-${name}`), keep ? { diffFile: path.join(folder, `diff-${name}`) } : {});
        report.push(`${name}: ${result.sameSize ? `${result.differing} px` : 'size differs'}`);
        const rects = (page) => page.evaluate(() => [document.querySelector('.v-title'), ...document.querySelector('.v-head').lastElementChild.querySelectorAll('*')].filter((el) => el.matches('.v-title, button, div')).map((el) => { const r = el.getBoundingClientRect(); return `${el.id || el.className}:${r.x},${r.y},${r.width},${r.height}`; }));
        assert.ok(result.sameSize && result.ratio <= 0.001, `${state}/${width}: ${JSON.stringify(result)}
before ${(await rects(before.page)).join(' | ')}
after  ${(await rects(after.page)).join(' | ')}`);
      } finally { await before.context.close(); await after.context.close(); }
    }
  }
  if (keep) console.log(report.join('\n'));
});

test('My Projects header resolves to the expected items in each state, and its handlers are the declared ones', async () => {
  const expected = { list: ['stages', 'list', 'tiles', 'map'], map_first: ['map', 'stages', 'tiles', 'list'], features_off: ['list', 'tiles'] };
  for (const [state, options] of Object.entries(expected)) {
    const { context, page } = await mountProjects({ slots: true, width: 'desktop', state });
    try {
      const items = await page.evaluate(() => [...document.querySelectorAll('app-slot[data-slot="projects.header.end"] [data-slot-option]:not([hidden]), app-slot [data-slot-item="manage_view"]')].map((el) => el.dataset.slotOption || el.dataset.slotItem));
      assert.deepEqual(items, state === 'features_off' ? options : [...options, 'manage_view'], state);
      const registered = await page.evaluate(() => window.AppSlots.registered().handlers);
      const declared = SLOT_HANDLERS.filter((handler) => handler.bundle === 'libraries/apps/projects/viewer.js').map((handler) => handler.id).sort();
      assert.deepEqual(registered, declared, 'every handler the bundle declares is registered, and nothing else');
    } finally { await context.close(); }
  }
});

test('an organization\'s overlay adds, hides and relabels My Projects\' header items; clicks reach the handlers', async () => {
  const overlays = { [PROJECTS]: { slot: PROJECTS, revision: 1, added: [{ id: 'org:help', kind: 'button', label: 'Help', icon: 'fa-circle-question', action: { type: 'route', route: { url: 'https://help.example.com' } } }],
    changes: { manage_view: { label: 'View options' } } } };
  const { context, page, errors } = await mountProjects({ slots: true, width: 'desktop', state: 'list', overlays });
  try {
    const order = () => page.evaluate(() => [...document.querySelector('app-slot').children].map((el) => el.dataset.fmSlotItem));
    assert.deepEqual(await order(), ['views', 'manage_view', 'org:help'], 'an added item goes to the end of the actions');
    assert.equal(await page.getAttribute('#vManageView', 'aria-label'), 'View options');
    await page.click('#vViewTiles');
    assert.equal(await page.getAttribute('#vViewTiles', 'aria-pressed'), 'true');
    assert.match(await page.getAttribute('#vViewTiles', 'class'), /\bactive\b/);
    await page.click('#vManageView');
    await page.locator('#vManageViewPanel').waitFor({ state: 'visible' });
    assert.equal(await page.getAttribute('#vManageView', 'aria-expanded'), 'true');
    assert.equal(await page.evaluate(() => document.querySelector('#vManageViewPanel').parentElement.id), 'vManageViewWrap');
    await page.click('#vManageView');
    assert.equal(await page.locator('#vManageViewPanel').isVisible(), false);
    // The overlay changes while the page is open: the slot redraws in place, no reload.
    await page.evaluate((defaults) => { window.notReloaded = true; window.AppSlots.receive({ declarations: [window.AppSlots.declaration('projects.header.end')], defaults, library: {}, overlays: { 'projects.header.end': { added: [], changes: { manage_view: { hidden: true } } } } }); }, { [PROJECTS]: projectsDefaults.items });
    assert.equal(await page.evaluate(() => window.notReloaded), true);
    assert.deepEqual(await order(), ['views']);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

// ---- Wave 0: AppChrome.header and .tabStrip drawn by AppSlots ------------------------------------------------------
// Partners, Financials, Payroll, Communications and channels' wrapper draw their header through AppChrome. The header,
// its strip and their CSS are now the slot library's `app_header` and `tab_strip` renderers; AppChrome forwards. The
// "before" is app-chrome.js as it was before slots (fixtures/slots/app-chrome-before.js, frozen); each app's header,
// with the arguments the app passes, is drawn by both, at the recipe's widths, and must be the same markup and pixels.
// Files are read inside the tests: a top-level await after the first test() keeps node:test from finishing.
const chromeFiles = once(async () => {
  const [before, after, slots, embeddable] = await Promise.all([readFile(new URL('./fixtures/slots/app-chrome-before.js', import.meta.url), 'utf8'),
    ...['libraries/app-runtime/app-chrome.js', 'libraries/app-runtime/app-slots.js', 'libraries/app-runtime/firstmate-embeddable-apps.js'].map(read)]);
  return { before, after, slots, embeddable };
});
const CHROME_APPS = {
  partners: (C) => C.header({ title: 'Partners', icon: 'fa-handshake', subtitle: 'Your connected organizations',
    tabs: `<nav class="app-tabs" aria-label="Partner workspace">${['Partners', 'Invitations', 'Sharing', 'Work', 'Documents', 'Payments'].map((t, i) => `<button type="button" data-partner-action="view" aria-current="${i ? 'false' : 'page'}">${t}</button>`).join('')}</nav>`,
    actions: '<button type="button" class="btn primary" data-partner-action="invite">Add partner</button><details class="partner-more"><summary class="btn" aria-label="More partner options"><i class="fas fa-ellipsis" aria-hidden="true"></i></summary></details>' }),
  financials: (C) => C.header({ title: 'Financials', icon: 'fa-chart-line', strip: C.tabStrip({ label: 'Financials', attribute: 'data-fn-view', selected: 'projects',
    items: [{ id: 'projects', title: 'Profitability', short: 'Profit', icon: 'fa-chart-line' }, { id: 'receipts', title: 'Receipts', icon: 'fa-receipt' }, { id: 'cashflow', title: 'Cash flow', short: 'Cash', icon: 'fa-money-bill-trend-up' }, { id: 'disputes', title: 'Disputes', icon: 'fa-scale-balanced' }, { id: 'settings', title: 'Settings', icon: 'fa-gear' }] }) }),
  financials_layout: (C) => C.header({ title: 'Financials', icon: 'fa-chart-line', actions: '<button data-app-layout-open="financials">App layout</button>' }),
  payroll: (C) => C.header({ title: 'Payroll', icon: 'fa-money-check-dollar',
    tabs: `<nav class="app-tabs" aria-label="Payroll">${['Pay runs', 'Approvals', 'Earnings', 'Timesheets', 'Reports'].map((t, i) => `<button type="button" data-payroll-view="v${i}" aria-current="${i ? 'false' : 'page'}">${t}</button>`).join('')}</nav>` }),
  communications: (C) => C.header({ title: 'Communications', icon: 'fa-comments', strip: C.tabStrip({ label: 'Communications', attribute: 'data-view', selected: 'inbox',
    items: [{ id: 'inbox', title: 'Inbox', icon: 'fa-inbox' }, { id: 'center', title: 'Call center', short: 'Calls', icon: 'fa-headset' }, { id: 'scripts', title: 'Call scripts', short: 'Scripts', icon: 'fa-file-lines' }, { id: 'lists', title: 'Call lists', short: 'Lists', icon: 'fa-list' }, { id: 'setup', title: 'Settings', icon: 'fa-gear', attribute: 'data-view' }] }) }),
  call_scripts: (C) => C.header({ title: 'Call scripts', icon: 'fa-file-lines', actions: '<button type="button" data-view="setup" aria-label="Communications settings" title="Communications settings"><i class="fas fa-gear" aria-hidden="true"></i></button>' }),
  channels: (C) => C.header({ title: 'Channels', icon: 'fa-hashtag', subtitle: 'Team conversations', row: C.tabStrip({ label: 'Channels', attribute: 'data-channel-view', selected: 'all', items: [{ id: 'all', title: 'All channels', short: 'All', icon: 'fa-hashtag' }, { id: 'mine', title: 'My channels', short: 'Mine', icon: 'fa-user' }] }) })
};
/** A stub page at https://fm.test/ that serves the repository's public files (and the kit's Font Awesome). */
async function routeFixturePage(page, body, css){
  await page.route('https://fm.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app-kit/v1/icons.css"><style>${css}</style>${body}` });
    const file = /\/webfonts\/fa-solid-900\.woff2$/.test(url.pathname) ? path.join(publicDir, 'app-kit/v1/fonts/fa-solid-900.woff2') : path.join(publicDir, decodeURIComponent(url.pathname));
    if (!file.startsWith(publicDir)) return route.fulfill({ status: 404 });
    try { return route.fulfill({ body: await readFile(file), contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.woff2') ? 'font/woff2' : 'application/octet-stream' }); }
    catch { return route.fulfill({ status: 404 }); }
  });
}
/** A fresh browser context at one of the recipe's widths, on the stub page. */
async function fixtureContext(width, body, css){
  const size = WIDTHS[width];
  const context = await browser.newContext(size.mobile ? { viewport: size.viewport, userAgent: MOBILE_UA, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } : { viewport: size.viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await routeFixturePage(page, body, css);
  await page.goto('https://fm.test/');
  await page.evaluate(async () => { await document.fonts.load('900 16px "Font Awesome 6 Free"'); await document.fonts.ready; });
  return { context, page, errors, size };
}
const settle = async (page) => { await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))); await page.waitForTimeout(80); };
async function chromePage({ after, width, app }){
  const { context, page, errors, size } = await fixtureContext(width, '<div id="host"><main id="app"></main></div>', 'html,body{margin:0;font:14px Arial,sans-serif;background:#f0f2f5}#host{box-sizing:border-box}');
  if (size.panelWidth) await page.evaluate((w) => { document.getElementById('host').style.width = `${w}px`; }, size.panelWidth);
  const files = await chromeFiles();
  await page.addScriptTag({ content: files.embeddable });
  await page.addScriptTag({ content: after ? files.after : files.before });
  if (after) await page.addScriptTag({ content: files.slots });
  await page.evaluate((source) => { document.getElementById('app').innerHTML = (0, eval)(`(${source})`)(window.AppChrome); }, CHROME_APPS[app].toString());
  await settle(page);
  return { context, page, errors };
}
/** Screenshots `selector`'s box (padded) before and after into `folder`, compares them; returns the report line. */
async function compareShots({ before, after, selector, folder, name }){
  const clip = async (page) => page.evaluate((sel) => {
    const el = document.querySelector(sel); const r = el.getBoundingClientRect();
    const x = Math.max(0, Math.floor(r.left - 6)), y = Math.max(0, Math.floor(r.top - 6));
    return { x, y, width: Math.min(innerWidth, Math.ceil(r.right + 6)) - x, height: Math.min(innerHeight, Math.ceil(r.bottom + 6)) - y };
  }, selector);
  await writeFile(path.join(folder, `before-${name}`), await before.screenshot({ clip: await clip(before), animations: 'disabled', caret: 'hide' }));
  await writeFile(path.join(folder, `after-${name}`), await after.screenshot({ clip: await clip(after), animations: 'disabled', caret: 'hide' }));
  const result = await compareImages(path.join(folder, `before-${name}`), path.join(folder, `after-${name}`), keep ? { diffFile: path.join(folder, `diff-${name}`) } : {});
  assert.ok(result.sameSize && result.ratio <= 0.001, `${name}: ${JSON.stringify(result)}`);
  return `${name}: ${result.differing} px`;
}
const outFolder = async (slotId) => { const folder = keep ? path.join(repo, 'output', 'slots', slotId) : path.join(os.tmpdir(), `slots-${process.pid}-${slotId}`); await mkdir(folder, { recursive: true }); return folder; };

test('Wave 0: every AppChrome app header and tab strip is the same markup and pixels drawn by AppSlots', async () => {
  const folder = await outFolder('appchrome');
  const report = [];
  for (const app of Object.keys(CHROME_APPS)) {
    for (const width of Object.keys(WIDTHS)) {
      const before = await chromePage({ after: false, width, app });
      const after = await chromePage({ after: true, width, app });
      try {
        assert.deepEqual(after.errors, [], `${app}/${width}`);
        const markup = (page) => page.evaluate(() => document.getElementById('app').innerHTML);
        assert.equal(await markup(after.page), await markup(before.page), `${app}/${width}: same markup`);
        report.push(await compareShots({ before: before.page, after: after.page, selector: '#app', folder, name: `${app}-${width}.png` }));
      } finally { await before.context.close(); await after.context.close(); }
    }
  }
  if (keep) console.log(report.join('\n'));
});

// ---- Shared by the migrations below: markup compared as a person, the app's CSS and tests see it ------------------
/** A canonical form of an element's subtree: tags, attributes (sorted, without the slot library's own) and text. The
 *  slot host (`<app-slot>`) stands in for the element it replaced, so `replaced` names that element's tag. */
const canonical = (page, selector, replaced = 'div') => page.evaluate(({ selector, replaced }) => {
  const own = /^(data-slot|data-fm-slot|data-slot-item|data-slot-origin|data-slot-option|data-fm-slot-item|data-fm-editable|role|aria-label|data-slot-wrap|data-slot-mount|data-slot-context|data-fit|data-slot-tip)$/;
  const ownClass = (name) => name.startsWith('fm-slot');
  const walk = (node) => {
    // Whitespace between elements is not drawn in these flex rows; the template has it, the slot does not.
    if (node.nodeType === 3) return /^\s*$/.test(node.textContent) && node.parentElement && getComputedStyle(node.parentElement).display.includes('flex') ? '' : node.textContent.replace(/\s+/g, ' ');
    if (node.nodeType !== 1) return '';
    const slot = node.tagName === 'APP-SLOT';
    const attributes = [...node.attributes].filter((a) => !(slot && own.test(a.name)) && !/^data-(slot|fm-slot|emphasis$)/.test(a.name) && !(a.name === 'class' && !a.value))
      .map((a) => a.name === 'class' ? `class="${a.value.split(/\s+/).filter((c) => c && !ownClass(c)).sort().join(' ')}"` : `${a.name}="${a.value}"`)
      .filter((a) => a !== 'class=""').sort();
    return `<${slot ? replaced : node.tagName.toLowerCase()}${attributes.length ? ' ' + attributes.join(' ') : ''}>${[...node.childNodes].map(walk).join('')}</>`;
  };
  return walk(document.querySelector(selector));
}, { selector, replaced });

// ---- The project window's Operations header: project.operations.header.end (P25) ----------------------------------
// The real header functions from apps/materials/project.js on a page with fixture lists, drawn by the template alone
// ("before": no slot library) and with the slot mounted over its actions row ("after"), at each width and in each state
// its conditions produce: Closeout absent and present, the work order document to generate, or to open, download and
// update, and the done (green) actions.
const OPERATIONS = 'project.operations.header.end';
const operationsFiles = once(async () => {
  const defaults = JSON.parse(await readFile(new URL('./fixtures/slots/project.operations.header.end.json', import.meta.url), 'utf8'));
  return { defaults, code: materialsCode(await read('libraries/apps/materials/project.js')) };
});
function materialsCode(materialsSource){
const materialsFn = (name) => {
  const start = materialsSource.search(new RegExp(`\\n  (?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return materialsSource.slice(start, materialsSource.indexOf('\n  }', start + 1) + 4);
};
const materialsSlotSection = (() => {
  const start = materialsSource.indexOf("  // ---- The Operations header's actions as a slot");
  const end = materialsSource.indexOf('  // ---- Operations settings (materials/settings.js');
  assert.ok(start > 0 && end > start, 'the slot section of project.js');
  return materialsSource.slice(start, end);
})();
return [materialsFn('css'), materialsFn('renderResourceHeader'), materialsFn('closeoutButton'), materialsFn('materialsSettingsButton'),
  materialsFn('scheduleJobButton'), materialsFn('workOrderActions'), materialsSlotSection].join('\n');
}
const OPERATIONS_STATES = {
  materials_only: { lists: [{ id: 'm1', title: 'Shingles', resource_type: 'material', current_items: [{ id: 'a', name: 'Shingles', quantity: 30 }] }] },
  work_order_to_generate: { lists: [{ id: 'm1', title: 'Shingles', resource_type: 'material', current_items: [{ id: 'a' }] }, { id: 'l1', title: 'Crew', resource_type: 'labor', current_items: [{ id: 'b' }, { id: 'c' }] }] },
  work_order_written: { workOrder: { stale: true }, done: { material: true, labor: true }, scheduled: true,
    lists: [{ id: 'm1', title: 'Shingles', resource_type: 'material', current_items: [{ id: 'a' }] }, { id: 'l1', title: 'Crew', resource_type: 'labor', current_items: [{ id: 'b' }] }, { id: 'e1', title: 'Dumpster', resource_type: 'equipment', current_items: [{ id: 'd' }] }] }
};
async function mountOperations({ slots, width, state, overlays = {} }){
  const files = await operationsFiles();
  const { context, page, errors, size } = await fixtureContext(width, '<div id="root"></div>', 'html,body{margin:0;background:#f7f8fb}');
  await page.evaluate(({ code, spec, phone, panel }) => {
    window.__APP = { userOrgId: 'org_test', userId: 'user_test' };
    const order = []; window.calls = order;
    Object.assign(window, {
      state: { lists: spec.lists, resourceTypes: [{ id: 'material', name: 'Materials', icon: 'fa-boxes-stacked', color: '#2e90fa' }, { id: 'labor', name: 'Labor', icon: 'fa-helmet-safety', color: '#f79009' }, { id: 'equipment', name: 'Equipment', icon: 'fa-truck-pickup', color: '#7a5af8' }],
        visibleListIds: new Set(spec.lists.map((list) => list.id)), minimizedTypes: new Set(), unitsMode: 'measured', headerActions: null },
      cleanText: (value) => String(value ?? '').trim(),
      escapeHtml: (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
      money: (value) => '$' + Number(value || 0).toFixed(2), projectProjected: () => 10474, pricesOn: () => true, orderingOn: () => true, schedulingOn: () => true,
      equipmentOn: () => true, equipmentAssignmentOn: () => true, workOrderMerged: () => false, equipmentListed: () => true, renderSetupTabs: () => '',
      resourceCategories: () => window.state.resourceTypes, resourceType: (list) => list?.resource_type || 'material', listItems: (list) => list?.current_items || [],
      resourceTerms: () => ({ icon: 'fa-list' }), headerDone: () => spec.done || {}, jobSchedule: () => ({ done: !!spec.scheduled }),
      workOrdersAvailable: () => true, workOrderWorthy: () => spec.lists.some((list) => list.resource_type === 'labor'), workOrderFor: () => spec.workOrder || null,
      projectId: () => 'p1', syncResourceHeader: () => {}, materialsSettingsOptions: () => ({}), showToast: (title) => order.push(`toast:${title}`),
      FirstMateMaterialsSettings: { sections: () => [{ id: 'pricebook' }], open: () => order.push('settings') },
      addResourceCategory: () => order.push('new_category'), scheduleJob: () => order.push('schedule_job'), openMaterialsSettings: () => order.push('settings'),
      generateWorkOrder: () => order.push('work_order:generate'), openWorkOrder: () => order.push('work_order:open'), downloadWorkOrder: () => order.push('work_order:download'),
      closeoutModule: async () => ({ openCloseout: () => order.push('closeout'), openCloseoutFlow: () => order.push('closeout:flow') }), closeoutHost: () => null,
      selectMaterialList: async () => {}, initializeOrderComposer: () => {}, materialListOrdered: () => false, syncOrderDialog: () => order.push('order_materials')
    });
    (0, eval)(`${code}\nObject.assign(window,{renderResourceHeader,mountOperationsSlot,css});`);
    const style = document.createElement('style'); style.textContent = window.css(); document.head.appendChild(style);
    const root = document.getElementById('root');
    root.className = `mt-app${phone ? ' mt-phone-lists' : ''}`;
    root.style.width = panel ? `${panel}px` : '';
    root.innerHTML = `<main class="mt-main">${window.renderResourceHeader()}</main>`;
  }, { code: files.code, spec: OPERATIONS_STATES[state], phone: !!size.mobile, panel: size.panelWidth || 0 });
  if (slots) {
    for (const content of libraries) await page.addScriptTag({ content });
    await page.evaluate((answer) => window.AppSlots.receive(answer), { declarations: declarationsForClient(), defaults: { [OPERATIONS]: files.defaults.items }, library: {}, overlays, version: 'test' });
    await page.evaluate(() => window.mountOperationsSlot(document.getElementById('root')));
  }
  await settle(page);
  return { context, page, errors };
}

test('Operations header (P25): the slot draws the same markup and pixels as the template, at every width and state', async () => {
  const folder = await outFolder(OPERATIONS);
  const report = [];
  for (const state of Object.keys(OPERATIONS_STATES)) {
    for (const width of Object.keys(WIDTHS)) {
      const before = await mountOperations({ slots: false, width, state });
      const after = await mountOperations({ slots: true, width, state });
      try {
        assert.deepEqual([...before.errors, ...after.errors], [], `${state}/${width}`);
        assert.equal(await after.page.evaluate(() => document.querySelector('.mt-workspace-header > app-slot')?.dataset.slot), OPERATIONS, `${state}/${width}: mounted`);
        assert.equal(await canonical(after.page, '.mt-workspace-header'), await canonical(before.page, '.mt-workspace-header'), `${state}/${width}: same markup`);
        report.push(await compareShots({ before: before.page, after: after.page, selector: '.mt-workspace-header', folder, name: `${state}-${width}.png` }));
      } finally { await before.context.close(); await after.context.close(); }
    }
  }
  if (keep) console.log(report.join('\n'));
});

test('Operations header (P25): items in each state, Closeout by its condition, overlay items before the gear, clicks reach the app', async () => {
  const ids = (page) => page.evaluate(() => [...document.querySelector('app-slot').children].filter((el) => !el.hidden).map((el) => el.dataset.fmSlotItem));
  const expected = {
    materials_only: ['new_category', 'icon_toggles', 'order_materials', 'schedule_job', 'settings'],
    work_order_to_generate: ['new_category', 'icon_toggles', 'work_order_generate', 'order_materials', 'schedule_job', 'closeout', 'settings'],
    work_order_written: ['new_category', 'icon_toggles', 'work_order_open', 'work_order_download', 'work_order_update', 'reserve_equipment', 'order_materials', 'schedule_job', 'closeout', 'settings']
  };
  for (const [state, items] of Object.entries(expected)) {
    const { context, page, errors } = await mountOperations({ slots: true, width: 'desktop', state });
    try { assert.deepEqual(await ids(page), items, state); assert.deepEqual(errors, []); } finally { await context.close(); }
  }
  const overlays = { [OPERATIONS]: { added: [{ id: 'org:walkthrough', kind: 'button', label: 'Final walkthrough', icon: 'fa-person-walking', action: { type: 'route', route: { url: 'https://example.com/walk' } } }],
    changes: { order_materials: { hidden: true }, closeout: { label: 'Wrap up' }, settings: { priority: 10 } } } };
  const { context, page, errors } = await mountOperations({ slots: true, width: 'desktop', state: 'work_order_to_generate', overlays });
  try {
    assert.deepEqual(await ids(page), ['new_category', 'icon_toggles', 'work_order_generate', 'schedule_job', 'closeout', 'org:walkthrough', 'settings'], 'added before the gear; hidden gone; the gear never moves');
    assert.equal(await page.locator('[data-mt-closeout]').innerText(), 'Wrap up');
    assert.equal(await page.getAttribute('[data-mt-closeout]', 'aria-label'), 'Wrap up');
    for (const selector of ['[data-mt-new-category]', '[data-mt-work-order-generate]', '[data-mt-schedule-job]', '[data-mt-closeout]', '[data-mt-materials-settings]']) await page.click(selector);
    await page.waitForTimeout(50);
    assert.deepEqual(await page.evaluate(() => window.calls), ['new_category', 'work_order:generate', 'schedule_job', 'closeout:flow', 'settings'], 'each click runs once, through the slot (Closeout plays its flow through the page)');
    const registered = await page.evaluate(() => window.AppSlots.registered());
    const bundle = 'libraries/apps/materials/project.js';
    assert.deepEqual(registeredBy(registered, bundle), declaredBy(bundle));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

// ---- Apps that draw a row from a template and adopt it into a slot (AppSlots.adopt) --------------------------------
// Each block names: the app file, the functions it needs from it (copied, real), the part of the file that is its slot
// code (from one marker to another), a page setup with fixture state (a function source run in the page with
// `{ spec, phone, panel }`), a draw (a function source returning nothing: it puts the app's markup in #root), the
// function that adopts the row, and the element compared.
function appCode(source, functions, [from, to]){
  const fn = (name) => {
    const start = source.search(new RegExp(`\\n  (?:async )?function ${name}\\(`));
    assert.ok(start >= 0, name);
    return source.slice(start, source.indexOf('\n  }', start + 1) + 4);
  };
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start > 0 && end > start, `the slot section ${from}`);
  return [...functions.map(fn), source.slice(start, end)].join('\n');
}
async function mountTemplateApp({ app, slots, width, state, overlays = {} }){
  const files = await app.files();
  const { context, page, errors, size } = await fixtureContext(width, '<div id="root"></div>', `html,body{margin:0;background:#f7f8fb;font-family:Inter,system-ui,sans-serif}${app.pageCss || ''}`);
  await page.evaluate(({ code, setup, draw, exports, spec, phone, panel }) => {
    window.__APP = { userOrgId: 'org_test', userId: 'user_test' };
    window.calls = [];
    (0, eval)(`(${setup})`)({ spec, phone, panel });
    (0, eval)(`${code}\nObject.assign(window,{${exports.join(',')}});`);
    (0, eval)(`(${draw})`)({ spec, phone, panel });
  }, { code: files.code, setup: app.setup.toString(), draw: app.draw.toString(), exports: app.exports, spec: app.states[state], phone: !!size.mobile, panel: size.panelWidth || 0 });
  if (slots) {
    for (const content of libraries) await page.addScriptTag({ content });
    await page.evaluate((answer) => window.AppSlots.receive(answer), { declarations: declarationsForClient(), defaults: { [app.slot]: files.defaults.items }, library: {}, overlays, version: 'test' });
    await page.evaluate((name) => window[name](document.getElementById('root')), app.adopt);
  }
  await settle(page);
  return { context, page, errors };
}
const appFiles = (file, functions, section, slotId) => once(async () => ({
  code: appCode(await read(file), functions, section),
  defaults: JSON.parse(await readFile(new URL(`./fixtures/slots/${slotId}.json`, import.meta.url), 'utf8'))
}));
/** The recipe's proof for one adopted slot: every width and state is the same markup and pixels. */
async function provePixels(app){
  const folder = await outFolder(app.slot);
  const report = [];
  for (const state of Object.keys(app.states)) {
    for (const width of Object.keys(WIDTHS)) {
      const before = await mountTemplateApp({ app, slots: false, width, state });
      const after = await mountTemplateApp({ app, slots: true, width, state });
      try {
        assert.deepEqual([...before.errors, ...after.errors], [], `${state}/${width}`);
        assert.equal(await after.page.evaluate((id) => !!document.querySelector(`app-slot[data-slot="${id}"]`), app.slot), true, `${state}/${width}: mounted`);
        assert.equal(await canonical(after.page, app.compare, app.replaced), await canonical(before.page, app.compare, app.replaced), `${state}/${width}: same markup`);
        report.push(await compareShots({ before: before.page, after: after.page, selector: app.compare, folder, name: `${state}-${width}.png` }));
      } finally { await before.context.close(); await after.context.close(); }
    }
  }
  if (keep) console.log(report.join('\n'));
}
const slotIds = (page, slotId) => page.evaluate((id) => [...document.querySelector(`app-slot[data-slot="${id}"]`).children].filter((el) => !el.hidden).map((el) => el.dataset.fmSlotItem), slotId);

// ---- The project window's Money header: project.money.header.end (P37) -------------------------------------------
const MONEY = {
  slot: 'project.money.header.end',
  files: appFiles('libraries/apps/money/project.js', ['cleanText', 'escapeHtml', 'titleText', 'term', 'busyAttr', 'paymentsSetupPending', 'setUpPaymentsText', 'paymentsSetupPillHtml', 'paymentsSetupAlertHtml', 'toolbarHtml', 'css'],
    ['  function takePayment(event){', '  function bindShell(root){'], 'project.money.header.end'),
  exports: ['toolbarHtml', 'css', 'mountMoneySlot'],
  adopt: 'mountMoneySlot',
  compare: '.mn-toolbar',
  replaced: 'div',
  states: {
    manager: { manage: true },
    manager_payments_setup: { manage: true, setup: true },
    viewer: { manage: false }
  },
  setup: ({ spec }) => {
    window.rootWindow = window;
    window.state = { paymentIntakeConfig: spec.setup ? { key: 'org:p1', config: { ready: false, not_ready_reason: 'no_merchant_account' } } : null, receiptUploadInFlight: false };
    Object.assign(window, { canManageMoney: () => spec.manage, moneyMutationBusy: () => false, orgId: () => 'org', projectId: () => 'p1', canSetUpPayments: () => true,
      openModal: ({ type }) => window.calls.push(`modal:${type}`), startPaymentSetup: () => window.calls.push('setup'), rootNode: () => document.getElementById('root') });
  },
  draw: ({ panel }) => {
    const style = document.createElement('style'); style.textContent = window.css(); document.head.appendChild(style);
    const root = document.getElementById('root');
    root.innerHTML = `<div class="mn-app" data-money-root${panel ? ` style="width:${panel}px"` : ''}><div class="mn-shell" data-money-shell>${window.toolbarHtml()}</div></div>`;
  }
};

test('Money header (P37): the slot draws the same markup and pixels as the template, at every width and state', async () => {
  await provePixels(MONEY);
});

test('Money header (P37): who sees what is unchanged; an overlay adds before the gear and relabels; clicks reach the app', async () => {
  // The receipt file input is there and hidden, as before.
  const expected = { manager: ['take_payment', 'upload_receipts', 'invoice', 'separator', 'reports', 'add_menu', 'settings'], viewer: ['reports', 'add_menu'] };
  for (const [state, items] of Object.entries(expected)) {
    const { context, page, errors } = await mountTemplateApp({ app: MONEY, slots: true, width: 'desktop', state });
    try { assert.deepEqual(await slotIds(page, MONEY.slot), items, state); assert.deepEqual(errors, []); } finally { await context.close(); }
  }
  const overlays = { [MONEY.slot]: { added: [{ id: 'org:statement', kind: 'button', label: 'Statement', icon: 'fa-file-lines', action: { type: 'route', route: { url: 'https://example.com/statement' } } }],
    changes: { invoice: { label: 'Bill customer' }, reports: { hidden: true } } } };
  const { context, page, errors } = await mountTemplateApp({ app: MONEY, slots: true, width: 'desktop', state: 'manager', overlays });
  try {
    assert.deepEqual(await slotIds(page, MONEY.slot), ['take_payment', 'upload_receipts', 'invoice', 'separator', 'add_menu', 'org:statement', 'settings']);
    assert.equal(await page.locator('app-slot [data-money-receipt-input][hidden]').count(), 1);
    assert.equal(await page.locator('[data-money-open-modal="invoice"] span').innerText(), 'Bill customer');
    for (const selector of ['[data-money-take-payment]', '[data-money-open-modal="invoice"]', '[data-money-open-modal="settings"]']) await page.click(selector);
    assert.deepEqual(await page.evaluate(() => window.calls), ['modal:take_payment', 'modal:invoice', 'modal:settings'], 'each click runs once, through the slot');
    assert.deepEqual(registeredBy(await page.evaluate(() => window.AppSlots.registered()), 'libraries/apps/money/project.js'), declaredBy('libraries/apps/money/project.js'));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/** A slice of a source file from one marker to the next (both must exist). */
const between = (raw, from, to, { includeTo = false } = {}) => {
  // Checkouts may have CRLF line endings; markers are written with \n.
  const source = raw.replace(/\r\n/g, '\n');
  const start = source.indexOf(from), end = source.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `${from} … ${to}`);
  return source.slice(start, includeTo ? end + to.length : end);
};
/** The overlay test every adopted slot gets: an added item lands where the style puts it, a hidden one goes, a label
 *  changes, the buttons' clicks run once through the slot, and the bundle registers exactly what it declares. */
async function proveBehaviour(app, { state, expected, overlay, after, clicks, calls, bundle }){
  {
    const { context, page, errors } = await mountTemplateApp({ app, slots: true, width: 'desktop', state });
    try { assert.deepEqual(await slotIds(page, app.slot), expected, `${app.slot}: the defaults`); assert.deepEqual(errors, []); } finally { await context.close(); }
  }
  const { context, page, errors } = await mountTemplateApp({ app, slots: true, width: 'desktop', state, overlays: { [app.slot]: overlay } });
  try {
    assert.deepEqual(await slotIds(page, app.slot), after, `${app.slot}: with the overlay`);
    for (const selector of clicks) await page.click(selector);
    await page.waitForTimeout(30);
    assert.deepEqual(await page.evaluate(() => window.calls), calls, 'each click runs once, through the slot');
    assert.deepEqual(registeredBy(await page.evaluate(() => window.AppSlots.registered()), bundle), declaredBy(bundle));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}
const ADDED = { id: 'org:help', kind: 'button', label: 'Help', icon: 'fa-circle-question', action: { type: 'route', route: { url: 'https://example.com/help' } } };

// ---- The project window's Comms head: project.comms.header (P42) --------------------------------------------------
const COMMS = {
  slot: 'project.comms.header',
  files: once(async () => {
    const source = await read('libraries/apps/comms/project.js');
    const fn = (name) => between(source, `\n  function ${name}(`, '\n  }\n', { includeTo: true });
    return { code: [fn('css'), fn('panelHtml'), between(source, '  function openCommsSettings(){', '  function visibleTabs(){')].join('\n'),
      defaults: JSON.parse(await readFile(new URL('./fixtures/slots/project.comms.header.json', import.meta.url), 'utf8')) };
  }),
  exports: ['panelHtml', 'mountCommsSlot'],
  adopt: 'mountCommsSlot',
  compare: '.fmco-head',
  replaced: 'div',
  states: { send_hidden: { send: false }, send_shown: { send: true } },
  setup: () => {
    window.util = {};
    window.state = {};
    Object.assign(window, { mountedProjectId: () => 'p1', renderLeft: () => {},
      Portal: { CommunicationsUI: { dialog: () => window.calls.push('settings') } } });
  },
  draw: ({ spec, panel }) => {
    const root = document.getElementById('root');
    if (panel) root.style.width = `${panel}px`;
    root.style.height = '120px';
    root.innerHTML = window.panelHtml();
    window.state.panelRoot = root;
    root.querySelector('[data-comms-root]').removeAttribute('data-co-pending');
    root.querySelector('[data-co-tabs]').innerHTML = ['Calls', 'Texts', 'Email', 'Notes'].map((label, i) => `<button type="button" class="fmco-tab${i ? '' : ' active'}" data-co-tab="t${i}"><i class="fa-solid fa-comment"></i>${label}</button>`).join('');
    if (spec.send) root.querySelector('[data-co-send]').hidden = false;
  }
};
test('Comms head (P42): the slot draws the same markup and pixels as the template, at every width and state', async () => { await provePixels(COMMS); });
test('Comms head (P42): an overlay adds before the gear and hides; the gear\'s click reaches the app', async () => {
  await proveBehaviour(COMMS, { state: 'send_shown', expected: ['icon', 'channels', 'spacer', 'send', 'search', 'settings'],
    overlay: { added: [ADDED], changes: { search: { hidden: true } } }, after: ['icon', 'channels', 'spacer', 'send', 'org:help', 'settings'],
    clicks: ['[data-co-settings]'], calls: ['settings'], bundle: 'libraries/apps/comms/project.js' });
});

// ---- The project window's Customer Portal head: project.customer_portal.header.end (P43) --------------------------
const PORTAL = {
  slot: 'project.customer_portal.header.end',
  files: once(async () => {
    const source = await read('libraries/apps/customer-portal/project.js');
    const fn = (name) => between(source, `\n  function ${name}(`, '\n  }\n', { includeTo: true });
    return { code: [between(source, '  const escapeHtml = util.escapeHtml', '  const HISTORY_PAGE'), fn('injectStyles'), fn('skeletonHtml'),
      between(source, '  // ---- The Customer Portal head as a slot', "  // The header's preview button is part of the skeleton")].join('\n'),
      defaults: JSON.parse(await readFile(new URL('./fixtures/slots/project.customer_portal.header.end.json', import.meta.url), 'utf8')) };
  }),
  exports: ['skeletonHtml', 'injectStyles', 'mountPortalSlot'],
  adopt: 'mountPortalSlot',
  compare: '.cpo-head',
  replaced: 'div',
  states: { no_link: {}, link_ready: { link: true } },
  setup: () => { window.util = {}; window.Portal = {}; window.projectId = () => 'p1'; window.state = {}; },
  draw: ({ spec, panel }) => {
    window.injectStyles();
    const root = document.getElementById('root');
    if (panel) root.style.width = `${panel}px`;
    root.innerHTML = window.skeletonHtml();
    if (spec.link) { const a = root.querySelector('[data-cpo-preview]'); a.setAttribute('href', 'https://example.com/p'); a.removeAttribute('aria-disabled'); }
  }
};
test('Customer Portal head (P43): the slot draws the same markup and pixels as the template, at every width and state', async () => { await provePixels(PORTAL); });
test('Customer Portal head (P43): an overlay adds after the Preview link and can hide the sync status', async () => {
  await proveBehaviour(PORTAL, { state: 'link_ready', expected: ['sync', 'preview'], overlay: { added: [ADDED], changes: { sync: { hidden: true } } }, after: ['preview', 'org:help'],
    clicks: [], calls: [], bundle: 'libraries/apps/customer-portal/project.js' });
});

// ---- The project window's Checklists head: project.checklists.header.end (P44) ------------------------------------
const CHECKLISTS = {
  slot: 'project.checklists.header.end',
  files: once(async () => {
    const source = await read('libraries/apps/checklists/app.js');
    const head = between(source, '<header class="fmcl-head"><div class="fmcl-head-title"><i class="fas fa-list-check">', '</div></header>', { includeTo: true });
    return { code: [between(source, '  const css = `', '\n  `;', { includeTo: true }), `const headHtml = (lists) => \`${head}\`;`,
      between(source, '    // ---- The Checklists head as a slot', '    const bind = () => {')].join('\n'),
      defaults: JSON.parse(await readFile(new URL('./fixtures/slots/project.checklists.header.end.json', import.meta.url), 'utf8')) };
  }),
  exports: ['css', 'headHtml', 'mountChecklistsSlot'],
  adopt: 'mountChecklistsSlot',
  compare: '.fmcl-head',
  replaced: 'div',
  states: { manager: { manage: true }, manager_departments: { manage: true, departments: true }, member: { manage: false } },
  setup: ({ spec }) => {
    const data = { management: spec.manage, department_context: spec.departments ? { show_selector: true, department_label: 'Department', departments_label: 'departments', departments: [{ id: 'roof', label: 'Roofing' }, { id: 'gut', label: 'Gutters' }] } : null };
    Object.assign(window, { data, departmentId: '', arr: (value) => Array.isArray(value) ? value : [], esc: (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
      canManageDefaults: () => spec.manage, root: document.getElementById('root'),
      openSettings: () => window.calls.push('settings'), createBlankChecklist: async (voice) => window.calls.push(voice ? 'new_audio' : 'new') });
  },
  draw: ({ panel }) => {
    const style = document.createElement('style'); style.textContent = window.css; document.head.appendChild(style);
    const root = document.getElementById('root');
    if (panel) root.style.width = `${panel}px`;
    root.innerHTML = `<div class="fmcl-shell"><div class="fmcl-page">${window.headHtml([{ id: 'a' }, { id: 'b' }])}</div></div>`;
  }
};
test('Checklists head (P44): the slot draws the same markup and pixels as the template, at every width and state', async () => { await provePixels(CHECKLISTS); });
test('Checklists head (P44): the gear stays first; an overlay adds at the end and relabels; clicks reach the app', async () => {
  await proveBehaviour(CHECKLISTS, { state: 'manager', expected: ['settings', 'new_checklist', 'new_audio'],
    overlay: { added: [ADDED], changes: { new_audio: { hidden: true }, settings: { priority: 950 } } }, after: ['settings', 'new_checklist', 'org:help'],
    clicks: ['[data-fmcl-settings-open]', '[data-fmcl-new-toggle]'], calls: ['settings', 'new'], bundle: 'libraries/apps/checklists/app.js' });
});

// ---- My Contacts' list header: contacts.header.end ----------------------------------------------------------------
const CONTACTS = {
  slot: 'contacts.header.end',
  files: once(async () => {
    const source = await read('libraries/apps/contacts/app.js');
    const top = between(source, '<header class="ct-top" data-app-header>', '</header>', { includeTo: true });
    // The tab's styles are a `const css` inside its mount; the harness gets them as a function.
    const css = `function css(){\n${between(source, '    const css = `', '\n    `;', { includeTo: true })}\nreturn css;\n}`;
    return { code: [css, `const topHtml = () => \`${top}\`;`, between(source, "  // ---- My Contacts' list header as a slot", '  function mountSettings(host, tabsHost){')].join('\n'),
      defaults: JSON.parse(await readFile(new URL('./fixtures/slots/contacts.header.end.json', import.meta.url), 'utf8')) };
  }),
  exports: ['css', 'topHtml', 'mountContactsSlot'],
  adopt: 'mountContactsSlot',
  compare: '.ct-top',
  replaced: 'div',
  states: { tiles: { view: 'tiles' }, list: { view: 'list' } },
  setup: ({ spec }) => {
    const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    window.state = { view: spec.view, sort: 'name', projects: [{}, {}, {}], root: null, typeHidden: new Set() };
    Object.assign(window, { escapeHtml, visibleCount: 12, sortedContacts: () => new Array(12), ContactTypes: () => null, sharingView: () => null, TYPE_LIST: 'contacts', typeCatalog: () => [], typeCounts: () => new Map(),
      setWorkspace: (name) => window.calls.push(`workspace:${name}`), newContact: () => window.calls.push('new_contact') });
  },
  draw: ({ panel }) => {
    const style = document.createElement('style'); style.textContent = window.css(); document.head.appendChild(style);
    const root = document.getElementById('root');
    if (panel) root.style.width = `${panel}px`;
    window.state.root = root;
    root.innerHTML = `<div class="ct-shell">${window.topHtml()}<main class="ct-body"></main></div>`;
  }
};
test("My Contacts' header: the slot draws the same markup and pixels as the template, at every width and state", async () => { await provePixels(CONTACTS); });
test("My Contacts' header: an overlay adds at the end and relabels; Import and New contact reach the app", async () => {
  await proveBehaviour(CONTACTS, { state: 'tiles', expected: ['count', 'views', 'import', 'manage_view', 'new_contact'],
    overlay: { added: [ADDED], changes: { import: { label: 'Bring in contacts' } } }, after: ['count', 'views', 'import', 'manage_view', 'new_contact', 'org:help'],
    clicks: ['[data-ct-open-import]', '[data-ct-new-contact]'], calls: ['workspace:import', 'new_contact'], bundle: 'libraries/apps/contacts/app.js' });
});
