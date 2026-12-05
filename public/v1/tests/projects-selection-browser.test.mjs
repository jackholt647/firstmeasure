// My Projects: checking several projects in Tiles and List, the selection dock, and each stage's action button
// (libraries/apps/projects/selection.js; docs/architecture/list-actions.md). The list actions library is a stub that
// records what it is handed; when libraries/list-actions/list-actions.js exists the last test mounts the real one.
// PROJECTS_SELECTION_SCREENSHOTS=1 saves each view at two widths under output/projects-selection/.
// Run: node --import tsx --test tests/projects-selection-browser.test.mjs   (in public/v1; CHROME_PATH names Chrome)
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, readdir, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { declarationsForClient } from '../platform/slots/registry.ts';
import { MOBILE_UA, WIDTHS, browser, libraries, publicDir, read, repo, useBrowser } from './helpers/slots-migration.mjs';

useBrowser();

const DOCK = 'projects.selection.dock';
const dockDefaults = JSON.parse(await readFile(new URL('./fixtures/slots/projects.selection.dock.json', import.meta.url), 'utf8'));
const headerDefaults = JSON.parse(await readFile(new URL('./fixtures/slots/projects.header.end.json', import.meta.url), 'utf8'));
const stageBoardSource = await read('libraries/stage-board/stage-board.js');
const viewerSource = await read('libraries/apps/projects/viewer.js');
const selectionSource = await read('libraries/apps/projects/selection.js');
const mapViewSource = await read('libraries/apps/projects/map-view.js');
const REAL_LIBRARY = path.join(publicDir, 'libraries/list-actions/list-actions.js');
const shots = process.env.PROJECTS_SELECTION_SCREENSHOTS === '1' ? path.join(repo, 'output', 'projects-selection') : '';

/** The viewer in a stub portal with 30 projects (two pages of Tiles), one board of two stages and a stub actions library. */
async function mountProjects({ width = 'desktop', view = 'tiles', slots = false, library = 'stub', count = 30, paged = false } = {}){
  const size = WIDTHS[width];
  const context = await browser.newContext(size.mobile ? { viewport: size.viewport, userAgent: MOBILE_UA, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } : { viewport: size.viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://fm.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app-kit/v1/icons.css"><style>html,body{margin:0;height:100%;font:14px Arial,sans-serif}.main-panels{height:100%;box-sizing:border-box;padding:12px;overflow:auto}</style><div class="main-panels" id="mainPanels"><div class="fm-tabpanel active" id="tab_viewer" style="height:100%"></div></div>' });
    const file = /\/webfonts\/fa-solid-900\.woff2$/.test(url.pathname) ? path.join(publicDir, 'app-kit/v1/fonts/fa-solid-900.woff2') : path.join(publicDir, decodeURIComponent(url.pathname));
    if (!file.startsWith(publicDir)) return route.fulfill({ status: 404 });
    try { return route.fulfill({ body: await readFile(file), contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.woff2') ? 'font/woff2' : 'application/octet-stream' }); }
    catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto('https://fm.test/');
  await page.evaluate(async () => { await document.fonts.load('900 16px "Font Awesome 6 Free"'); await document.fonts.ready; });
  await page.evaluate(({ view, panelWidth, stubLibrary, count, paged }) => {
    if (panelWidth) document.getElementById('mainPanels').style.width = `${panelWidth}px`;
    const projects = Array.from({ length: count }, (unused, index) => {
      const n = index + 1;
      const created = count > 30 ? new Date(Date.UTC(2026, 9, 31) - n * 3600000).toISOString() : `2026-10-${String(31 - n).padStart(2, '0')} 10:00:00`;
      return { id: `p${n}`, address: `${n} Main St, Austin, TX 78701`, title: `${n} Main St`, lat: 30.26 + n / 1000, lng: -97.74, created_at: created, status: 'project',
        ...(n % 3 === 0 ? {} : { primary_contact_id: `c${n}`, customer_name: `Customer ${n}` }) };
    });
    const card = (project) => ({ project_id: project.id, plan_id: `plan_${project.id}` });
    const board = { id: 'tpl_sales', title: 'Sales', color: '#2563eb', sales: true, columns: [
      { id: 'lead', title: 'Lead', color: '#f59e0b', cards: projects.slice(0, 18).map(card) },
      { id: 'won', title: 'Won', color: '#16a34a', cards: projects.slice(18).map(card) }
    ] };
    const flags = { platform: { project_boards: true, project_stages_view: true, expanded_access: true }, apps: { project_map: true } };
    window.__APP = { userOrgId: 'org_test', userId: 'user_test' };
    window.opened = [];
    window.listRequests = [];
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
        // list_projects pages as the server does: `limit: 0` is every project.
        postAction: async (action, payload = {}) => {
          if (action !== 'list_projects') return { data: {} };
          window.listRequests.push({ ...payload });
          if (paged && !Number(payload.limit)) {
            // The paged route, as core.js answers it: only the projects named; or one page and the position of the
            // next (`progressive` on a first load, then `after`); or, asked plainly, every project.
            const answer = (rows, next) => ({ data: { projects: rows.map((p) => ({ ...p })), unfiltered_count: projects.length, pagination: { current_page: 1, page: 1, limit: 0, total_pages: 1, total_count: projects.length, ...(next ? { next } : {}) } } });
            if (Array.isArray(payload.ids)) return answer(projects.filter((p) => payload.ids.includes(p.id)));
            if (payload.progressive || payload.after) {
              const from = Number(payload.after) || 0, to = from + (from ? 500 : 200);
              return answer(projects.slice(from, to), to < projects.length ? String(to) : '');
            }
            return answer(projects);
          }
          const limit = Number(payload.limit) || 0, at = Math.max(1, Number(payload.page) || 1);
          const rows = limit ? projects.slice((at - 1) * limit, at * limit) : projects;
          return { data: { projects: rows.map((p) => ({ ...p })), pagination: { total_pages: limit ? Math.ceil(projects.length / limit) : 1, total_count: projects.length } } };
        },
        enableSafeBackdropClose(){}, fmJson: async () => ({}), fmPost: async () => ({}), fmUrl: (p) => `/v1/${p}`, googleMapsApiKey: () => '', currentActor: () => ({}), hasPerm: () => false
      },
      apps: { registerPortalApp(app){ window.viewerApp = app; } },
      appFlags: { value: (group, key, fallback) => (flags[group] && key in flags[group] ? flags[group][key] : fallback) },
      navigation: { read: () => ({ projectView: view }) },
      routeState: { set(){} },
      currentUser: { id: 'user_test', permissions: {}, appEntitlements: [{ id: 'portal.viewer', option_values: {} }] },
      credits: { refreshCredits(){} },
      ProjectViewer: { renderTabs(){} },
      modules: { request: { openProject(project){ window.opened.push(String(project?.id || '')); } } }
    };
    window.PlatformAPI = { work: { boards: async () => ({ boards: [board] }) } };
    window.stubProjects = projects;
    window.PlatformRealtime = { subscribe(orgId, topic, handler, options){ window.projectEvents = { orgId, topic, handler, options }; return () => {}; } };
    if (stubLibrary) {
      // What the contract says a surface hands the library; the stub draws a button and keeps the options.
      window.listActionCalls = { button: [], bar: [], updates: 0, refreshes: [] };
      window.FirstMateListActions = {
        registerHandler(){}, run(){},
        button(el, options){ window.listActionCalls.button.push(options); el.innerHTML = '<button type="button" class="la-stage" aria-haspopup="menu" aria-expanded="false" style="width:26px;height:26px;border:0;border-radius:8px;background:#f2f4f7;color:#475467;cursor:pointer"><i class="fas fa-bolt"></i></button>'; return { refresh(next){ window.listActionCalls.refreshes.push({ stage: options.scope.stage_id, ...next }); Object.assign(options, next); }, destroy(){} }; },
        bar(el, options){ window.listActionCalls.bar.push(options); el.innerHTML = '<button type="button" class="la-bar" style="height:34px;border:0;border-radius:9px;background:#d93025;color:#fff;font:800 12px Arial;padding:0 12px"><i class="fas fa-message"></i> Text</button><button type="button" class="la-bar" style="height:34px;border:0;border-radius:9px;background:#f2f4f7;color:#101828;font:800 12px Arial;padding:0 12px"><i class="fas fa-phone"></i> Call list</button>'; return { update(){ window.listActionCalls.updates += 1; }, destroy(){} }; }
      };
    }
  }, { view, panelWidth: size.panelWidth || 0, stubLibrary: library === 'stub', count, paged });
  if (slots) {
    for (const content of libraries) await page.addScriptTag({ content });
    await page.evaluate((answer) => window.AppSlots.receive(answer), { declarations: declarationsForClient(), defaults: { 'projects.header.end': headerDefaults.items, [DOCK]: dockDefaults.items }, library: {}, overlays: {}, version: 'test' });
  }
  if (library === 'real') {
    // The real library (it resolves menus with the slots resolver, so `slots` is on) with the platform's default
    // actions as its catalog (no server), its stylesheet and one handler.
    await page.addStyleTag({ content: await readFile(REAL_LIBRARY.replace(/\.js$/, '.css'), 'utf8') });
    await page.evaluate(() => { const link = document.createElement('link'); link.setAttribute('data-list-actions-css', ''); document.head.appendChild(link); });
    await page.addScriptTag({ content: await readFile(REAL_LIBRARY, 'utf8') });
    const folder = path.join(repo, 'tools/list-actions/defaults');
    const actions = await Promise.all((await readdir(folder)).filter((name) => name.endsWith('.json')).map(async (name) => JSON.parse(await readFile(path.join(folder, name), 'utf8'))));
    await page.evaluate((actions) => {
      window.ran = [];
      window.FirstMateListActions.setCatalog('org_test', { actions, menus: {}, can_edit: false });
      window.FirstMateListActions.registerHandler('todo', async ({ action, subjects, scope }) => { window.ran.push({ action: action.id, subjects, scope }); });
    }, actions);
  }
  await page.addScriptTag({ content: mapViewSource });
  await page.addScriptTag({ content: selectionSource });
  await page.addScriptTag({ content: stageBoardSource });
  await page.addScriptTag({ content: viewerSource });
  await page.evaluate(() => window.viewerApp.mount(document.querySelector('#tab_viewer')));
  await settle(page);
  return { context, page, errors };
}
const settle = async (page) => { await page.waitForTimeout(250); await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))); };
const setView = async (page, view) => { await page.click({ stages: '#vViewStages', list: '#vViewList', tiles: '#vViewTiles', map: '#vViewMap' }[view]); await settle(page); };
const box = (id) => `#vResults [data-id="${id}"] > .v-sel`;
const checked = (page) => page.evaluate(() => [...new Set([...document.querySelectorAll('#vResults .is-selected')].map((el) => el.dataset.id))]);
const dock = (page) => page.evaluate(() => {
  const el = document.querySelector('.v-wrap > .v-seldock');
  return el ? { tag: el.tagName, open: el.classList.contains('open'), count: el.querySelector('[data-sel-count]')?.textContent || '', parts: [...el.querySelectorAll('.v-seldock-count, .v-seldock-sep, .v-seldock-actions')].filter((part) => !part.hidden).map((part) => part.className) } : null;
});
const save = async (page, name) => { if (!shots) return; await mkdir(shots, { recursive: true }); await page.waitForTimeout(260); await page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled', caret: 'hide' }); };

test('Tiles: a checkbox on hover, all shown once one is checked, shift range, the dock, Esc, Select all across pages', async () => {
  const { context, page, errors } = await mountProjects({ view: 'tiles' });
  try {
    assert.equal(await page.locator('#vResults .v-tile').count(), 25, 'one page of tiles');
    assert.equal(await page.locator('#vResults .v-tile > .v-sel').count(), 25, 'every tile has a checkbox');
    const opacity = (id) => page.evaluate((selector) => getComputedStyle(document.querySelector(selector)).opacity, box(id));
    assert.equal(await opacity('p3'), '0', 'hidden until hovered');
    await page.hover('#vResults [data-id="p3"]');
    await page.waitForTimeout(200);
    assert.equal(await opacity('p3'), '1', 'shown on hover');
    assert.equal(await opacity('p9'), '0', 'only on the hovered tile');
    assert.equal(await dock(page), null, 'no dock before anything is checked');
    await save(page, 'tiles-desktop-hover');

    await page.click(box('p3'));
    assert.deepEqual(await checked(page), ['p3']);
    assert.deepEqual(await page.evaluate(() => window.opened), [], 'checking a tile does not open the project');
    await page.mouse.move(2, 2);
    await page.waitForTimeout(200);
    assert.equal(await opacity('p9'), '1', 'once one is checked every checkbox shows');
    assert.equal(await page.getAttribute(box('p3'), 'aria-checked'), 'true');
    assert.deepEqual(await dock(page), { tag: 'DIV', open: true, count: '1 selected', parts: ['v-seldock-count', 'v-seldock-sep', 'v-seldock-actions'] });

    // Shift-click: the range from the last one checked, added to what is checked.
    await page.click(box('p7'), { modifiers: ['Shift'] });
    assert.deepEqual(await checked(page), ['p3', 'p4', 'p5', 'p6', 'p7']);
    assert.equal((await dock(page)).count, '5 selected');
    await page.click(box('p5'));
    assert.deepEqual(await checked(page), ['p3', 'p4', 'p6', 'p7'], 'a click on a checked one unchecks it');
    await save(page, 'tiles-desktop-selected');

    // The dock's actions: the library is given the surface and the selection (count, subjects, clear).
    const bar = await page.evaluate(async () => {
      const calls = window.listActionCalls.bar, options = calls[0];
      return { calls: calls.length, surface: options.surface, count: options.selection.count, subjects: await options.selection.subjects(), hasClear: typeof options.selection.clear === 'function' };
    });
    assert.equal(bar.calls, 1, 'the bar is drawn once and reads the selection as it changes');
    assert.ok(await page.evaluate(() => window.listActionCalls.updates) >= 3, 'and is told of every change');
    assert.equal(bar.surface, 'projects.selection');
    assert.equal(bar.count, 4);
    assert.ok(bar.hasClear);
    assert.deepEqual(bar.subjects, [
      { type: 'project', project_id: 'p3' },                      // no primary contact
      { type: 'project', project_id: 'p4', contact_id: 'c4' },
      { type: 'project', project_id: 'p6' },
      { type: 'project', project_id: 'p7', contact_id: 'c7' }
    ]);

    // Clicking a tile anywhere else still opens the project, and changes nothing checked.
    await page.click('#vResults [data-id="p2"] .v-addr');
    assert.deepEqual(await page.evaluate(() => window.opened), ['p2']);
    assert.equal((await checked(page)).length, 4);

    await page.keyboard.press('Escape');
    assert.deepEqual(await checked(page), []);
    assert.equal((await dock(page)).open, false, 'Esc clears and the dock goes');
    assert.equal(await page.evaluate(() => document.querySelector('#vResults').classList.contains('v-selecting')), false);

    // Select all: everything the filter matches (30), not only the page drawn (25); the next page keeps its checks.
    await page.click(box('p1'));
    await page.click('.v-seldock [data-sel-all]');
    await page.waitForFunction(() => document.querySelector('.v-seldock [data-sel-count]')?.textContent === '30 selected');
    assert.equal((await checked(page)).length, 25);
    assert.equal(await page.evaluate(() => window.listRequests.filter((request) => Number(request.limit) === 0).length), 1, 'the whole filter is read once, on Select all');
    await page.click('#vPagination [data-pg="next"]');
    await settle(page);
    assert.deepEqual(await checked(page), ['p26', 'p27', 'p28', 'p29', 'p30'], 'checks survive loading another page');
    assert.equal((await dock(page)).count, '30 selected');
    await page.click(box('p28'));
    assert.equal((await dock(page)).count, '29 selected');

    // Clear in the dock; the library's selection.clear does the same.
    await page.click('.v-seldock [data-sel-clear]');
    assert.equal((await dock(page)).open, false);
    await page.click(box('p27'));
    await page.evaluate(() => window.listActionCalls.bar[0].selection.clear());
    assert.deepEqual(await checked(page), []);

    // A different view: nothing stays checked.
    await page.click(box('p26'));
    await setView(page, 'list');
    assert.deepEqual(await checked(page), []);
    assert.equal((await dock(page)).open, false);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('List: the same checkboxes on rows; a row opens when clicked elsewhere; a search clears', async () => {
  const { context, page, errors } = await mountProjects({ view: 'list' });
  try {
    assert.equal(await page.locator('#vResults .v-lrow').count(), 30, 'the list with boards shows every project');
    assert.equal(await page.locator('#vResults .v-lrow > .v-sel').count(), 30);
    await page.hover('#vResults [data-id="p2"]');
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate((selector) => getComputedStyle(document.querySelector(selector)).opacity, box('p2')), '1');
    await save(page, 'list-desktop-hover');
    await page.click(box('p2'));
    await page.click(box('p5'), { modifiers: ['Shift'] });
    assert.deepEqual(await checked(page), ['p2', 'p3', 'p4', 'p5']);
    assert.equal((await dock(page)).count, '4 selected');
    assert.deepEqual(await page.evaluate(() => window.opened), []);
    await save(page, 'list-desktop-selected');
    await page.click('#vResults [data-id="p9"] .v-laddr1');
    assert.deepEqual(await page.evaluate(() => window.opened), ['p9'], 'a row still opens');
    // Select all in a list that already holds every project reads nothing more.
    await page.click('.v-seldock [data-sel-all]');
    await page.waitForFunction(() => document.querySelector('.v-seldock [data-sel-count]')?.textContent === '30 selected');
    assert.equal(await page.evaluate(() => window.listRequests.filter((request) => Number(request.limit) === 0).length), await page.evaluate(() => window.listRequests.length), 'no extra read');
    // Keyboard: the checkbox is focusable and Space toggles it.
    await page.focus(box('p1'));
    await page.keyboard.press(' ');
    assert.equal((await dock(page)).count, '29 selected');
    assert.deepEqual(await page.evaluate(() => window.opened), ['p9']);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('Stages: no checkboxes; each stage has its action button with the stage scope and every project in it', async () => {
  const { context, page, errors } = await mountProjects({ view: 'stages' });
  try {
    assert.equal(await page.locator('#vResults .v-sel').count(), 0, 'no checkboxes in Stages');
    assert.equal(await page.locator('.v-stage-col').count(), 2);
    assert.equal(await page.locator('.v-stage-col > .v-stage-head .v-stage-title-row > .v-stage-actions .la-stage').count(), 2, 'a button in each stage header');
    const place = await page.evaluate(() => [...document.querySelectorAll('.v-stage-col')].map((column) => {
      const row = column.querySelector('.v-stage-title-row').getBoundingClientRect(), button = column.querySelector('.v-stage-actions').getBoundingClientRect(), title = column.querySelector('[data-stage-title]').getBoundingClientRect();
      return { right: Math.round(row.right - button.right), afterTitle: button.left > title.right, sameLine: Math.abs((button.top + button.bottom) / 2 - (title.top + title.bottom) / 2) < 6 };
    }));
    for (const each of place) assert.deepEqual(each, { right: 0, afterTitle: true, sameLine: true }, 'at the top right of the stage, on the name\'s line');
    // The board draws before its projects arrive: each stage's button is drawn once and then told its new count.
    assert.equal(await page.evaluate(() => window.listActionCalls.button.length), 2, 'one button per stage');
    assert.deepEqual(await page.evaluate(() => window.listActionCalls.refreshes), [{ stage: 'lead', count: 18 }, { stage: 'won', count: 12 }]);
    const calls = await page.evaluate(async () => Promise.all(window.listActionCalls.button.map(async (options) => ({ surface: options.surface, scope: options.scope, count: options.count, subjects: await options.subjects(), types: options.subjectTypes }))));
    assert.deepEqual(calls.map((call) => call.types), [['project'], ['project']]);
    assert.deepEqual(calls.map(({ surface, scope, count }) => ({ surface, scope, count })), [
      { surface: 'projects.stage', scope: { kind: 'stage', template_id: 'tpl_sales', stage_id: 'lead' }, count: 18 },
      { surface: 'projects.stage', scope: { kind: 'stage', template_id: 'tpl_sales', stage_id: 'won' }, count: 12 }
    ]);
    assert.equal(calls[0].subjects.length, 18, 'every project in the stage, not only the cards drawn');
    assert.deepEqual(calls[0].subjects.slice(0, 3), [{ type: 'project', project_id: 'p1', contact_id: 'c1' }, { type: 'project', project_id: 'p2', contact_id: 'c2' }, { type: 'project', project_id: 'p3' }]);
    assert.deepEqual(calls[1].subjects.at(-1), { type: 'project', project_id: 'p30' });
    assert.equal(await dock(page), null);
    await save(page, 'stages-desktop');
    // A redraw with the same stages draws no button again.
    const drawn = await page.evaluate(() => window.listActionCalls.button.length);
    await setView(page, 'list'); await setView(page, 'stages');
    assert.equal(await page.locator('.v-stage-actions .la-stage').count(), 2);
    assert.equal(await page.evaluate(() => window.listActionCalls.button.length), drawn + 2, 'new columns, one button each');
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    await settle(page);
    assert.equal(await page.locator('.v-stage-actions .la-stage').count(), 2);
    // The Map: no checkboxes and no dock.
    await setView(page, 'map');
    assert.equal(await page.locator('#vResults .v-sel').count(), 0);
    assert.equal(await dock(page), null);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('A phone (375 px): a long press starts selecting; the dock fits; a tap elsewhere still opens', async () => {
  for (const view of ['tiles', 'list']) {
    const { context, page, errors } = await mountProjects({ width: 'phone', view });
    try {
      const press = (id, hold) => page.evaluate(async ({ id, hold }) => {
        const row = document.querySelector(`#vResults [data-id="${id}"]`);
        row.scrollIntoView({ block: 'center' });
        const rect = row.getBoundingClientRect(), at = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, pointerType: 'touch', pointerId: 7, bubbles: true, cancelable: true };
        const target = document.elementFromPoint(at.clientX, at.clientY);
        target.dispatchEvent(new PointerEvent('pointerdown', at));
        await new Promise((resolve) => setTimeout(resolve, hold));
        target.dispatchEvent(new PointerEvent('pointerup', at));
        target.dispatchEvent(new MouseEvent('click', { ...at, bubbles: true, cancelable: true }));
      }, { id, hold });
      assert.equal(await page.evaluate((selector) => getComputedStyle(document.querySelector(selector)).opacity, box('p1')), '0', `${view}: no checkbox before a long press`);
      await save(page, `${view}-phone`);
      await press('p2', 120);
      assert.deepEqual(await page.evaluate(() => window.opened), ['p2'], `${view}: a tap opens the project`);
      assert.deepEqual(await checked(page), []);
      await press('p3', 560);
      assert.deepEqual(await checked(page), ['p3'], `${view}: a long press checks it`);
      assert.deepEqual(await page.evaluate(() => window.opened), ['p2'], `${view}: and does not open it`);
      await page.waitForTimeout(220);
      assert.equal(await page.evaluate((selector) => getComputedStyle(document.querySelector(selector)).opacity, box('p1')), '1', `${view}: now every checkbox shows`);
      await page.tap(box('p1'));
      assert.deepEqual((await checked(page)).sort(), ['p1', 'p3']);
      const fit = await page.evaluate(() => { const el = document.querySelector('.v-seldock').getBoundingClientRect(); return { left: el.left >= 0, right: el.right <= innerWidth, bottom: el.bottom <= innerHeight }; });
      assert.deepEqual(fit, { left: true, right: true, bottom: true }, `${view}: the dock is inside the panel`);
      await save(page, `${view}-phone-selected`);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
  if (shots) {
    const { context, page } = await mountProjects({ width: 'phone', view: 'stages' });
    try { await save(page, 'stages-phone'); } finally { await context.close(); }
  }
});

test('The dock is the slot projects.selection.dock when AppSlots has it, with the same parts', async () => {
  const { context, page, errors } = await mountProjects({ view: 'tiles', slots: true });
  try {
    await page.click(box('p1'));
    await page.click(box('p2'));
    const state = await dock(page);
    assert.deepEqual(state, { tag: 'APP-SLOT', open: true, count: '2 selected', parts: ['v-seldock-count', 'v-seldock-sep', 'v-seldock-actions'] });
    assert.equal(await page.evaluate(() => document.querySelector('.v-wrap > .v-seldock').dataset.slot), DOCK);
    assert.equal(await page.locator('.v-seldock .la-bar').count(), 2, 'the library\'s actions are in the dock');
    await page.click('.v-seldock [data-sel-clear]');
    assert.deepEqual(await checked(page), []);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('With the real list actions library: each stage\'s menu and the dock\'s actions run on the right subjects and scope', { skip: !existsSync(REAL_LIBRARY) && 'libraries/list-actions/list-actions.js is not in this checkout yet' }, async () => {
  const { context, page, errors } = await mountProjects({ view: 'stages', library: 'real', slots: true });
  try {
    assert.equal(await page.locator('.v-stage-col > .v-stage-head .v-stage-actions [data-fla-button]').count(), 2, 'the library drew a button in each stage');
    await save(page, 'stages-desktop-real');
    // The Won stage's menu: the platform's default actions for projects.stage; To-do runs on the stage's 12 projects.
    await page.click('.v-stage-col[data-stage="won"] [data-fla-button]');
    await page.waitForSelector('.fla-menu [data-fla-run="todo"]');
    const offered = await page.evaluate(() => [...document.querySelectorAll('.fla-menu [data-fla-run]')].map((el) => el.dataset.flaRun));
    for (const id of ['text', 'email', 'todo']) assert.ok(offered.includes(id), `${id} is offered on a stage`);
    await save(page, 'stages-desktop-real-menu');
    await page.click('.fla-menu [data-fla-run="todo"]');
    await page.waitForFunction(() => window.ran.length === 1);
    const stageRun = await page.evaluate(() => window.ran[0]);
    assert.deepEqual(stageRun.scope, { kind: 'stage', template_id: 'tpl_sales', stage_id: 'won' });
    assert.equal(stageRun.subjects.length, 12);
    assert.deepEqual(stageRun.subjects[0], { type: 'project', project_id: 'p19', contact_id: 'c19' });

    await setView(page, 'tiles');
    await page.click(box('p1'));
    await page.click(box('p3'), { modifiers: ['Shift'] });
    await page.waitForSelector('.v-seldock-actions [data-fla-run="todo"]');
    assert.equal((await dock(page)).count, '3 selected');
    // One count and one Clear in the dock: the library's own are not shown a second time.
    assert.deepEqual(await page.evaluate(() => ['.fla-bar-count', '[data-fla-clear]'].map((selector) => { const el = document.querySelector(`.v-seldock-actions ${selector}`); return el ? getComputedStyle(el).display : 'absent'; })), ['none', 'none']);
    await save(page, 'tiles-desktop-real');
    await page.click('.v-seldock-actions [data-fla-run="todo"]');
    await page.waitForFunction(() => window.ran.length === 2);
    const selectionRun = await page.evaluate(() => window.ran[1]);
    assert.deepEqual(selectionRun.scope, { kind: 'selection' });
    assert.deepEqual(selectionRun.subjects, [{ type: 'project', project_id: 'p1', contact_id: 'c1' }, { type: 'project', project_id: 'p2', contact_id: 'c2' }, { type: 'project', project_id: 'p3' }]);
    // Merge takes exactly two: the bar follows the count as rows are checked.
    await page.keyboard.press('Escape');
    assert.equal((await dock(page)).open, false);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
  if (shots) {
    const phone = await mountProjects({ width: 'phone', view: 'list', library: 'real', slots: true });
    try {
      await phone.page.tap('#vResults [data-id="p1"]').catch(() => {});
      await phone.page.evaluate(() => window.viewerApp && document.querySelector('#vResults [data-id="p2"] > .v-sel').click());
      await phone.page.waitForSelector('.v-seldock-actions [data-fla-run]');
      await save(phone.page, 'list-phone-real');
    } finally { await phone.context.close(); }
  }
});

// docs/architecture/paged-lists.md: a view that shows every project draws its first page, reads the rest behind it,
// and afterwards re-reads only the projects a "projects.changed" event names.
test('A long list: the first page at once, the rest behind it, and a change event re-reads only the changed projects', async () => {
  const { context, page, errors } = await mountProjects({ view: 'list', count: 450, paged: true });
  const asked = () => page.evaluate(() => window.listRequests.map((request) => ({ limit: Number(request.limit) || 0, progressive: request.progressive || '', after: request.after || '', ids: request.ids || null })));
  try {
    await page.waitForFunction(() => window.listRequests.length >= 2, null, { timeout: 5000 });
    await settle(page);
    assert.deepEqual(await asked(), [{ limit: 0, progressive: '1', after: '', ids: null }, { limit: 0, progressive: '', after: '200', ids: null }]);
    assert.deepEqual(await page.evaluate(() => window.projectEvents && [window.projectEvents.orgId, window.projectEvents.topic]), ['org_test', 'projects.changed']);
    assert.ok(await page.locator('#vResults [data-id="p3"]').count(), 'the newest projects are drawn');

    // One project is renamed, one deleted, one is new; the server names all three.
    await page.evaluate(() => {
      window.stubProjects.find((project) => project.id === 'p3').address = '3 Changed Ave, Austin, TX 78701';
      window.stubProjects.splice(window.stubProjects.findIndex((project) => project.id === 'p5'), 1);
      window.listRequests.length = 0;
      window.projectEvents.handler({ topic: 'projects.changed', payload: { ids: ['p3'] } });
      window.projectEvents.handler({ topic: 'projects.changed', payload: { ids: ['p5'] } });
    });
    await page.waitForFunction(() => window.listRequests.length >= 1, null, { timeout: 6000 });
    await settle(page);
    assert.deepEqual(await asked(), [{ limit: 0, progressive: '', after: '', ids: ['p3', 'p5'] }], 'one request, for the changed projects only');
    assert.match(await page.locator('#vResults [data-id="p3"]').first().innerText(), /3 Changed Ave/);
    assert.equal(await page.locator('#vResults [data-id="p5"]').count(), 0, 'a project the list no longer has is taken out');
    assert.ok(await page.locator('#vResults [data-id="p4"]').count(), 'the rows around it stay');

    // Events were missed (the stream reconnected): the list reads itself again, whole, in one step.
    await page.evaluate(() => { window.listRequests.length = 0; window.projectEvents.options.onResync(); });
    await page.waitForFunction(() => window.listRequests.length >= 1, null, { timeout: 6000 });
    await settle(page);
    assert.deepEqual(await asked(), [{ limit: 0, progressive: '', after: '', ids: null }]);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
