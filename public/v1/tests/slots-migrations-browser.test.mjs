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
import { SLOT_HANDLERS } from '../platform/slots/handlers.ts';
import { compareImages } from '../../../tools/slots/compare-screenshots.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const publicDir = path.join(repo, 'public');
const read = (relative) => readFile(path.join(publicDir, relative), 'utf8');
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const keep = process.env.SLOTS_SCREENSHOTS === '1';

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
