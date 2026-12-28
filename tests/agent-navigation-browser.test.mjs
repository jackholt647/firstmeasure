// The agent navigator (docs/architecture/agent-navigation.md) driving a portal fixture in headless Chrome: the real
// public/libraries/navigation/platform-navigator.js, portal-navigation.js and window-manager.js, around a stand-in
// left column, tab registry, project windows (same-origin frames with the project's tab and tray buttons) and a slot.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FILES = {
  '/window-manager.js': readFileSync(new URL('../public/libraries/window-manager/window-manager.js', import.meta.url)),
  '/portal-navigation.js': readFileSync(new URL('../public/libraries/navigation/portal-navigation.js', import.meta.url)),
  '/platform-navigator.js': readFileSync(new URL('../public/libraries/navigation/platform-navigator.js', import.meta.url))
};

// A project window's document: its tabs and trays, as the project shell draws them.
const PROJECT_DOC = `<!doctype html><html><body style="margin:0;font:14px system-ui">
<div id="rOverlay"><div class="r-window-bar">
<nav class="r-tabbar" id="rProjectViewerTabs">
  <button data-tab="map" aria-selected="true" aria-label="Overview">Overview</button>
  <button data-tab="materials" aria-selected="false" aria-label="Operations">Operations</button>
  <button data-tab="photos" aria-selected="false" aria-label="Photos">Photos</button>
</nav>
<nav class="fm-project-tray-tabs" role="tablist"><button data-tray="notes" aria-selected="false">Notes</button><button data-tray="activity" aria-selected="false">Activity</button></nav>
</div><main id="pane" style="padding:20px">map</main></div>
<script>
  document.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-tab]');
    if (tab) { document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b === tab))); document.getElementById('pane').textContent = tab.dataset.tab; window.parent.__clicks.push({ what: 'tab:' + tab.dataset.tab, at: performance.now() + (window.parent.__offset || 0) }); }
    const tray = event.target.closest('[data-tray]');
    if (tray) { const on = tray.getAttribute('aria-selected') !== 'true'; document.querySelectorAll('[data-tray]').forEach((b) => b.setAttribute('aria-selected', String(on && b === tray))); }
  });
</script></body></html>`;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>
  body{margin:0;font:14px system-ui;--primary:#d93025}
  #mainSidebar{position:fixed;left:0;top:0;bottom:0;width:200px;background:#f2f4f7}
  .fm-link{padding:10px 14px;cursor:pointer}.fm-link.active{background:#fff;font-weight:600}
  main.main{position:fixed;left:200px;top:0;right:0;bottom:0}#mainPanels{position:absolute;inset:0}
  .fm-tabpanel{display:none;padding:20px}.fm-tabpanel.active{display:block}
  .v-row{padding:12px;border:1px solid #ddd;margin:6px 0;cursor:pointer;width:320px}
  app-slot{display:inline-flex;gap:6px;margin:10px 0}
  .fm-project-frame{background:#fff;display:flex;flex-direction:column;border:1px solid #ccc}
  .fm-project-frame header{display:flex;gap:8px;align-items:center;padding:6px;border-bottom:1px solid #eee}
  .fm-project-frame iframe{flex:1;border:0;width:100%}
</style>
<script src="/window-manager.js"></script><script src="/portal-navigation.js"></script></head>
<body>
<aside id="mainSidebar"><div id="sidebarMainLinks">
  <div class="fm-link active" data-tab="viewer"><div class="tx">My Projects</div></div>
  <div class="fm-link" data-tab="scheduling"><div class="tx">Scheduling</div></div>
  <div class="fm-link" data-tab="contacts"><div class="tx">My Contacts</div></div>
</div><div class="sidebar-launchers"><button type="button" class="sidebar-launcher-icon" data-tab="company_settings" aria-label="Settings">⚙</button></div></aside>
<main class="main"><div id="mainPanels">
  <section class="fm-tabpanel active" id="tab_viewer"><h2>My Projects</h2>
    <app-slot data-slot="projects.header.end"><button data-slot-item="views">Views</button><button data-slot-item="manage_view">Manage view</button></app-slot>
    <div class="v-row" data-id="project_1" tabindex="0">12 Oak St</div><div class="v-row" data-id="project_2" tabindex="0">4 Elm Ave</div>
  </section>
  <section class="fm-tabpanel" id="tab_scheduling"><h2>Scheduling</h2></section>
  <section class="fm-tabpanel" id="tab_contacts"><h2>Contacts</h2></section>
  <section class="fm-tabpanel" id="tab_company_settings"></section>
</div></main>
<script>
  window.__clicks = [];
  const tabs = [['viewer','portal.viewer','My Projects'],['scheduling','portal.scheduling','Scheduling'],['contacts','portal.contacts','My Contacts'],['company_settings','portal.company_settings','Settings']];
  let activeId = 'viewer';
  function activateTab(id){
    activeId = id;
    document.querySelectorAll('.fm-link').forEach((el) => el.classList.toggle('active', el.dataset.tab === id));
    document.querySelectorAll('.fm-tabpanel').forEach((el) => el.classList.toggle('active', el.id === 'tab_' + id));
  }
  document.querySelectorAll('.fm-link, .sidebar-launcher-icon').forEach((link) => link.addEventListener('click', () => { window.__clicks.push({ what: 'link:' + link.dataset.tab, at: performance.now() }); activateTab(link.dataset.tab); if (link.dataset.tab === 'company_settings') drawSettings(); }));

  // Settings (GP-627), as company.js draws it: categories in its own column, a category's sub-tabs copied into the
  // sub-tab row, and the settings search's map of both. Drawn when Settings first opens.
  const settingsRoute = { sub: 'my_settings', settingsView: '' };
  Portal.navigation.read = () => ({ tab: activeId, ...settingsRoute });
  function drawSettings(){
    const panel = document.getElementById('tab_company_settings');
    if (panel.dataset.drawn) return;
    panel.dataset.drawn = '1';
    // Configuration sits below the fold of a long, scrolling category column, as many categories do on dev.
    panel.innerHTML = '<div class="cs-wrap"><nav class="cs-tabs" style="display:flex;flex-direction:column;max-height:300px;overflow:auto">' + [['my_settings','My Settings'],['forms','Forms and Workflows'],['lead_import','Lead Import'],['configuration','Configuration']].map(([id, title]) => (id === 'configuration' ? '<div style="flex:none;height:1200px"></div>' : '') + '<button class="cs-tab" data-settings-section="' + id + '">' + title + '</button>').join('') + '</nav>'
      + '<div class="cs-subtabs-slot" data-settings-subtabs-slot hidden></div>'
      + ['my_settings','forms','lead_import','configuration','project_scopes'].map((id) => '<div class="cs-pane" data-settings-pane="' + id + '">' + id + '</div>').join('') + '</div>';
    const pane = (id) => panel.querySelector('[data-settings-pane="' + id + '"]');
    function show(id, view){
      settingsRoute.sub = id; settingsRoute.settingsView = view || '';
      panel.querySelectorAll('[data-settings-pane]').forEach((node) => node.classList.toggle('active', node.dataset.settingsPane === id));
      panel.querySelectorAll('[data-settings-section]').forEach((node) => node.classList.toggle('active', node.dataset.settingsSection === id || (id === 'project_scopes' && node.dataset.settingsSection === 'configuration')));
      const slot = panel.querySelector('[data-settings-subtabs-slot]');
      const nested = id === 'configuration' || id === 'project_scopes';
      slot.hidden = !nested;
      // Sub-tabs draw a moment after the category, as the real ones do.
      slot.innerHTML = '';
      if (nested) setTimeout(() => {
        slot.innerHTML = '<nav class="fm-settings-subtabs"><button data-configuration-view="custom_fields">Custom Fields</button><button data-configuration-view="terminology">Terminology</button><button data-configuration-section="project_scopes">Project Scopes</button></nav>';
        slot.querySelectorAll('button').forEach((button) => {
          button.setAttribute('aria-selected', String(button.dataset.configurationView === settingsRoute.settingsView || button.dataset.configurationSection === id));
          button.addEventListener('click', () => { window.__clicks.push({ what: 'subtab:' + (button.dataset.configurationView || button.dataset.configurationSection), at: performance.now() }); if (button.dataset.configurationSection) show(button.dataset.configurationSection); else show('configuration', button.dataset.configurationView); });
        });
      }, 120);
    }
    panel.querySelectorAll('[data-settings-section]').forEach((button) => button.addEventListener('click', () => { window.__clicks.push({ what: 'section:' + button.dataset.settingsSection, at: performance.now() }); show(button.dataset.settingsSection, button.dataset.settingsSection === 'configuration' ? 'custom_fields' : ''); }));
    show('my_settings');
  }
  window.FirstMateSettingsSearch = { sections: () => [
    { id: 'my_settings', title: 'My Settings', about: 'Personal preferences for your account.', views: [] },
    { id: 'forms', title: 'Forms and Workflows', about: 'Website forms, call scripts and staff workflows.', views: [] },
    { id: 'lead_import', title: 'Lead Import', about: 'The lead inbox and lead services that bring in new leads.', views: [] },
    { id: 'configuration', title: 'Configuration', about: 'Manage shared settings, insights, and app access.', views: [{ id: 'custom_fields', title: 'Custom Fields' }, { id: 'terminology', title: 'Terminology' }] },
    { id: 'project_scopes', title: 'Project Scopes', about: 'Choose project scopes.', parent: 'configuration', views: [] }
  ] };
  Portal.tabs = { activateTab, list: () => tabs.map(([id, app_id, title]) => ({ id, app_id, title, placement: 'sidebar', active: id === activeId })), get activeId(){ return activeId; } };

  // Project windows: the window manager's own controller around a same-origin frame.
  const records = new Map();
  let active = null;
  window.__minimizeAnimations = 0;
  function openWindow(project, options = {}){
    const id = project.id;
    if (records.has(id)) { const r = records.get(id); r.controller.restore(); r.controller.focus(); active = r; return r; }
    const element = document.createElement('section'); element.className = 'fm-project-frame';
    const header = document.createElement('header'); const title = document.createElement('span'); title.textContent = id; header.append(title);
    const frame = document.createElement('iframe'); frame.srcdoc = ${JSON.stringify(PROJECT_DOC).replaceAll('</', '<' + String.fromCharCode(92) + '/')};
    const bar = document.createElement('div'); bar.className = 'fm-project-minimized-bar'; bar.hidden = true;
    bar.innerHTML = '<button class="fm-project-minimized-title">' + id + '</button>';
    element.append(header, frame, bar);
    document.querySelector('main.main').append(element);
    const record = { projectId: id, element, frame };
    const animate = element.animate.bind(element);
    element.animate = (...args) => { if (record.controller?.state.mode === 'minimized') window.__minimizeAnimations += 1; return animate(...args); };
    record.ready = new Promise((resolve) => frame.addEventListener('load', () => resolve(), { once: true }));
    record.controller = FirstMateWindows.attach({ element, header, title, host: document.querySelector('main.main'), contentTarget: document.getElementById('mainPanels'), name: 'project', label: id, mode: 'modal', width: 900, height: 600, animateGeometry: true, minimizedHeight: 32,
      onChange: (state) => { const min = state.mode === 'minimized'; bar.hidden = !min; frame.style.display = min ? 'none' : ''; },
      onClose: () => { records.delete(id); if (active === record) active = null; record.controller.destroy(); element.remove(); } });
    bar.querySelector('button').onclick = () => { active = record; record.controller.restore(); };
    record.ready.then(() => { if (options.tab) frame.contentDocument.querySelector('[data-tab="' + options.tab + '"]')?.click(); });
    records.set(id, record); active = record;
    return record;
  }
  window.FirstMateProjectWindows = {
    open: openWindow,
    list: () => [...records.values()].map((r) => ({ token: r.projectId, projectId: r.projectId, active: active === r, get mode(){ return r.controller.state.mode; }, element: r.element, frame: r.frame, ready: r.ready, minimize(){ r.controller.setMode('minimized'); }, restore(){ active = r; r.controller.restore(); } }))
  };
  Portal.modules = { request: { openProject: (project, options) => openWindow(project, options) } };
  document.querySelectorAll('.v-row').forEach((row) => row.addEventListener('click', () => { window.__clicks.push({ what: 'row:' + row.dataset.id, at: performance.now() }); openWindow({ id: row.dataset.id }); }));
  document.querySelectorAll('[data-slot-item]').forEach((b) => b.addEventListener('click', () => window.__clicks.push({ what: 'slot:' + b.dataset.slotItem, at: performance.now() })));
  window.AppSlots = { declaration: (id) => id === 'projects.header.end' ? { id, app: 'portal.viewer' } : null, items: (slot) => slot === 'projects.header.end' ? [{ id: 'manage_view', label: 'Manage view' }, { id: 'views', label: 'Views' }] : [], text: (v) => String(v || '') };

  // Guided experiences (stand-in): the navigator holds triggered tours while it drives.
  window.__guides = { held: 0, released: [] };
  window.FirstMateGuides = { defer(){ window.__guides.held += 1; return { release(options){ window.__guides.released.push(options); } }; } };
  window.__presses = [];
  addEventListener('fm:navigator:press', (event) => window.__presses.push({ id: event.detail.id, phase: event.detail.phase, hint: event.detail.hint, at: event.detail.at, reduced: !!event.detail.reducedMotion, what: event.detail.element.dataset.tab || event.detail.element.dataset.settingsSection || event.detail.element.dataset.configurationView || event.detail.element.dataset.configurationSection || event.detail.element.dataset.id || event.detail.element.dataset.windowAction || event.detail.element.className }));
</script>
<script src="/platform-navigator.js"></script>
</body></html>`;

async function open(t, { viewport = { width: 1280, height: 800 }, reducedMotion = 'no-preference' } = {}) {
  const server = http.createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (FILES[path]) { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(FILES[path]); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: CHROME });
  t.after(async () => { await browser.close(); await new Promise((resolve) => server.close(resolve)); });
  const page = await browser.newPage({ viewport, reducedMotion });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(`http://localhost:${server.address().port}/`);
  await page.waitForFunction(() => !!window.PlatformNavigator);
  return page;
}

const go = (page, target, opts) => page.evaluate(([value, options]) => window.PlatformNavigator.go(value, options).then((result) => ({ ...result, steps: result.steps })), [target, opts || {}]);

test('opens an app from the left column, highlighting the link before it is clicked', async (t) => {
  const page = await open(t);
  const result = await go(page, { app: 'Scheduling' });
  assert.equal(result.arrived, true, JSON.stringify(result));
  assert.equal(result.where.app, 'scheduling');
  assert.deepEqual(result.steps.map((step) => step.step), ['open_app']);
  assert.equal(result.steps[0].via, 'left_column');
  const { presses, clicks } = await page.evaluate(() => ({ presses: window.__presses, clicks: window.__clicks }));
  const highlight = presses.find((entry) => entry.phase === 'highlight');
  const act = presses.find((entry) => entry.phase === 'act');
  const click = clicks.find((entry) => entry.what === 'link:scheduling');
  // The real click comes after the highlight has played (a 'covers' press waits for the whole ring).
  assert.ok(act.at - highlight.at >= 300, `acted ${act.at - highlight.at} ms after the highlight`);
  assert.ok(click.at >= act.at, 'the link was clicked only once the highlight had played');
  // Tours that the arrival would trigger were held for the drive and released quietly on arrival.
  assert.deepEqual(await page.evaluate(() => window.__guides), { held: 1, released: [{ quiet: true }] });
});

test('an app the person does not have is not opened, and says why', async (t) => {
  const page = await open(t);
  const result = await go(page, { app: 'Payroll' });
  assert.equal(result.arrived, false);
  assert.equal(result.reason, 'app_unavailable');
  assert.equal(result.where.app, 'viewer');
});

test('opens a project from its row, switches its tab inline, then opens a tray', async (t) => {
  const page = await open(t);
  const opened = await go(page, { project_id: 'project_1' });
  assert.equal(opened.arrived, true, JSON.stringify(opened));
  assert.equal(opened.steps.find((step) => step.step === 'open_project').via, 'row');
  assert.equal(opened.where.project.id, 'project_1');
  const clicks = await page.evaluate(() => window.__clicks.map((entry) => entry.what));
  assert.deepEqual(clicks, ['row:project_1']);

  const tab = await go(page, { tab: 'photos' });
  assert.equal(tab.arrived, true, JSON.stringify(tab));
  assert.equal(tab.where.project.tab, 'photos');
  const presses = await page.evaluate(() => window.__presses);
  const tabPress = presses.filter((entry) => entry.what === 'photos');
  assert.equal(tabPress[0].hint, 'inline');
  // A tab beside the clicked one does not cover it: the action fires early, while the ring is still showing.
  assert.ok(tabPress[1].at - tabPress[0].at < 250, `inline acted after ${tabPress[1].at - tabPress[0].at} ms`);

  const tray = await go(page, { tray: 'notes' });
  assert.equal(tray.arrived, true);
  assert.equal(tray.where.project.tray, 'notes');
  const missing = await go(page, { tab: 'payroll' });
  assert.equal(missing.arrived, false);
  assert.equal(missing.reason, 'tab_unavailable');
});

test('going from a project tab to another app minimizes the project (with its animation) and keeps it restorable', async (t) => {
  const page = await open(t);
  await go(page, { project_id: 'project_1', tab: 'materials' });
  const result = await go(page, { app: 'contacts' });
  assert.equal(result.arrived, true, JSON.stringify(result));
  assert.deepEqual(result.steps.map((step) => step.step), ['minimize_project', 'open_app']);
  assert.equal(result.steps[0].via, 'button');
  assert.equal(result.where.app, 'contacts');
  assert.equal(result.where.project, null);
  assert.deepEqual(result.where.minimized_projects, ['project_1']);
  const state = await page.evaluate(() => ({ count: FirstMateProjectWindows.list().length, mode: FirstMateProjectWindows.list()[0].mode, animations: window.__minimizeAnimations, order: window.__presses.filter((p) => p.phase === 'act').map((p) => p.what) }));
  assert.equal(state.count, 1, 'the project window is kept, not closed');
  assert.equal(state.mode, 'minimized');
  assert.ok(state.animations >= 1, 'the window played its minimize animation');
  // The minimize was pressed (and finished) before the app's link.
  assert.deepEqual(state.order.slice(-2), ['minimize', 'contacts']);

  // Back to the project: restored from its bar, still on the tab it was on.
  const back = await go(page, { project_id: 'project_1' });
  assert.equal(back.arrived, true, JSON.stringify(back));
  assert.equal(back.steps[0].step, 'restore_project');
  assert.equal(back.where.project.tab, 'materials');
  assert.equal(await page.evaluate(() => FirstMateProjectWindows.list()[0].mode), 'modal');
});

test('opening a second project minimizes the first', async (t) => {
  const page = await open(t);
  await go(page, { project_id: 'project_1' });
  await page.evaluate(() => { window.FirstMateProjectWindows.list()[0].minimize(); activateTab('viewer'); });
  await page.evaluate(() => window.FirstMateProjectWindows.list()[0].restore());
  const second = await go(page, { project_id: 'project_2' });
  assert.equal(second.arrived, true, JSON.stringify(second));
  assert.ok(second.steps.some((step) => step.step === 'minimize_project' && step.project_id === 'project_1'));
  assert.deepEqual(second.where.minimized_projects, ['project_1']);
});

test('goes to a place inside an app: its own tab is pressed, the rest is its route, and an undeclared key goes nowhere', async (t) => {
  const page = await open(t);
  const result = await page.evaluate(async () => {
    // An app as the manifest declares it, with a tab strip in its header and a route handler (Payroll's shape).
    window.FirstMateAppsManifest = { apps: [{ id: 'portal.scheduling', route: { params: { tab: { history: 'push' }, planView: { values: ['runs', 'sheets'], history: 'push', about: 'the part of the app' }, planWeek: { history: 'replace', about: 'the week it shows' }, planRun: { history: 'push', about: 'a run' }, planTab: { history: 'replace' } } } }] };
    const panel = document.getElementById('tab_scheduling'), route = { planRun: 'run_1' }, applied = [];
    panel.innerHTML = '<header data-app-header="shared"><button data-plan-view="runs">Runs</button><button data-plan-view="sheets">Sheets</button></header>';
    Portal.navigation.read = () => ({ tab: Portal.tabs.activeId, ...route });
    Portal.navigation.navigate = (patch, options) => { for (const [key, value] of Object.entries(patch)) if (value) route[key] = value; else delete route[key]; applied.push({ patch, owned: options.ownedKeys, during: !!Portal.navigation.applying }); };
    panel.addEventListener('click', (event) => { const view = event.target.closest('[data-plan-view]'); if (view) { window.__clicks.push({ what: `view:${view.dataset.planView}`, at: performance.now() }); route.planView = view.dataset.planView; Portal.navigation.applying = true; setTimeout(() => { Portal.navigation.applying = false; }, 700); } });
    const listed = PlatformNavigator.context().apps.find((app) => app.id === 'scheduling').places;
    const there = await PlatformNavigator.go({ app: 'scheduling', place: { planView: 'sheets', planWeek: '2026-12-14' } });
    const again = await PlatformNavigator.go({ app: 'scheduling', place: { planView: 'sheets', planWeek: '2026-12-14' } });
    const nowhere = await PlatformNavigator.go({ app: 'scheduling', place: { planTab: 'x' } });
    return { listed, there, again, nowhere, route, applied, clicks: window.__clicks.map((click) => click.what), said: PlatformNavigator.describe('place_unavailable') };
  });
  assert.deepEqual(result.listed.map((place) => place.key), ['planView', 'planWeek', 'planRun'], 'only keys that say what they open');
  assert.equal(result.there.arrived, true);
  assert.deepEqual(result.clicks, ['link:scheduling', 'view:sheets']);
  assert.deepEqual(result.route, { tab: 'scheduling', planView: 'sheets', planWeek: '2026-12-14' }, 'what else the app had open is not kept');
  assert.equal(result.applied.length, 1, 'already there: nothing to do');
  assert.equal(result.applied[0].during, false, 'the route the tab set is applied first: one given meanwhile reaches no app');
  assert.equal(result.again.arrived, true);
  assert.equal(result.nowhere.reason, 'place_unavailable'); assert.match(result.said, /no such place/);
});

test('spotlights a slot item without clicking it, and go() finds the slot\'s app', async (t) => {
  const page = await open(t);
  await go(page, { app: 'scheduling' });
  const result = await go(page, { focus: { slot: 'projects.header.end', item_id: 'manage_view' } }, { label: 'Your new button' });
  assert.equal(result.arrived, true, JSON.stringify(result));
  assert.equal(result.where.app, 'viewer', 'the slot\'s app opened first');
  assert.equal(result.focus.label, 'Your new button');
  const shown = await page.evaluate(() => ({ ring: !!document.querySelector('.fmnav-spot'), label: document.querySelector('.fmnav-label')?.textContent, clicks: window.__clicks.filter((c) => c.what.startsWith('slot:')) }));
  assert.equal(shown.ring, true);
  assert.equal(shown.label, 'Your new button');
  assert.deepEqual(shown.clicks, [], 'a spotlight never clicks');
  // Its own label is used when none is given; a missing item says so.
  const own = await page.evaluate(() => window.PlatformNavigator.spotlight({ slot: 'projects.header.end', item_id: 'views' }));
  assert.equal(own.label, 'Views');
  const missing = await page.evaluate(() => window.PlatformNavigator.spotlight({ slot: 'projects.header.end', item_id: 'nope' }));
  assert.equal(missing.shown, false);
  // A slot that redraws puts a new element in the button's place: the ring and label follow it.
  const followed = await page.evaluate(async () => {
    await window.PlatformNavigator.spotlight({ slot: 'projects.header.end', item_id: 'manage_view' }, { label: 'Here', duration: 0 });
    const old = document.querySelector('[data-slot-item="manage_view"]');
    const fresh = old.cloneNode(true); fresh.style.marginLeft = '220px';
    old.replaceWith(fresh);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const button = fresh.getBoundingClientRect(), ring = document.querySelector('.fmnav-spot').getBoundingClientRect(), label = document.querySelector('.fmnav-label').getBoundingClientRect();
    return { ringLeft: ring.left, buttonLeft: button.left, labelTop: label.top, buttonBottom: button.bottom };
  });
  assert.ok(Math.abs(followed.ringLeft - (followed.buttonLeft - 4)) < 2, JSON.stringify(followed));
  assert.ok(followed.labelTop > followed.buttonBottom, JSON.stringify(followed));
});

// GP-558: a route walks at least one click per second so the person can watch, holds a step's wait, ends when the
// person takes over, and a jump goes straight through.
const route = (page, steps, opts) => page.evaluate(([list, options]) => window.PlatformNavigator.route(list, options), [steps, opts || {}]);
const acts = (page) => page.evaluate(() => window.__presses.filter((entry) => entry.phase === 'act'));

test('a walking route keeps at least a second between clicks and holds a step\'s wait', async (t) => {
  const page = await open(t);
  const results = await route(page, [{ target: { app: 'scheduling' }, wait_ms: 1600 }, { target: { app: 'contacts' } }, { target: { app: 'viewer' } }], { pace: 'walk' });
  assert.deepEqual(results.map((result) => result.arrived), [true, true, true], JSON.stringify(results));
  assert.equal(results[2].where.app, 'viewer');
  const pressed = await acts(page);
  assert.equal(pressed.length, 3);
  const gaps = pressed.slice(1).map((entry, index) => entry.at - pressed[index].at);
  assert.ok(gaps[0] >= 1600, `the wait on the first step held ${gaps[0]} ms`);
  assert.ok(gaps[1] >= 1000, `walked to the next click after ${gaps[1]} ms`);
  // The page tells the assistant which step the route ended on.
  assert.deepEqual((await page.evaluate(() => window.PlatformNavigator.context().last)).route, { step: 3, of: 3 });
});

// GP-627: Settings is driven as a person would: the gear, the category, the sub-tab, each click a second apart, and the
// assistant's routes walk even for one place.
test('goes to a Settings category and sub-tab, pressing the gear, the category and the sub-tab a second apart', async (t) => {
  const page = await open(t);
  const results = await page.evaluate(() => window.PlatformNavigator.playRenders([{ type: 'platform_navigate', pace: 'jump', steps: [{ target: { settings: { section: 'configuration', view: 'terminology' } } }] }]));
  assert.equal(results[0].arrived, true, JSON.stringify(results));
  assert.deepEqual(results[0].where.settings, { section: 'configuration', view: 'terminology' });
  assert.deepEqual(results[0].steps.map((step) => [step.step, step.via]), [['open_app', 'left_column'], ['settings_section', 'category'], ['settings_view', 'subtab']]);
  const clicks = await page.evaluate(() => window.__clicks.map((click) => click.what));
  assert.deepEqual(clicks, ['link:company_settings', 'section:configuration', 'subtab:terminology']);
  const pressed = await acts(page);
  assert.deepEqual(pressed.map((entry) => entry.what), ['company_settings', 'configuration', 'terminology']);
  pressed.slice(1).forEach((entry, index) => assert.ok(entry.at - pressed[index].at >= 1000, `click ${index + 2} came ${entry.at - pressed[index].at} ms after the one before`));
  // A name the person sees works too; already in Settings, only the category is pressed.
  await page.evaluate(() => { window.__presses.length = 0; window.__clicks.length = 0; });
  const forms = await go(page, { settings: { section: 'Forms and Workflows' } });
  assert.equal(forms.arrived, true);
  assert.deepEqual(await page.evaluate(() => window.__clicks.map((click) => click.what)), ['section:forms']);
  assert.equal(await page.evaluate(() => document.querySelector('[data-settings-pane].active').dataset.settingsPane), 'forms');
});

test('a Settings category drawn inside another is reached through its parent; one the person lacks says why', async (t) => {
  const page = await open(t);
  const nested = await go(page, { settings: { section: 'project_scopes' } });
  assert.equal(nested.arrived, true, JSON.stringify(nested));
  assert.deepEqual(await page.evaluate(() => window.__clicks.map((click) => click.what)), ['link:company_settings', 'section:configuration', 'subtab:project_scopes']);
  const missing = await go(page, { settings: { section: 'payroll' } });
  assert.equal(missing.arrived, false);
  assert.equal(missing.reason, 'settings_unavailable');
  assert.equal(await page.evaluate(() => window.PlatformNavigator.describe('settings_unavailable')), 'That part of Settings is not one you have.');
});

test('a route of several places walks by default; a jump has no gap; renders from before routes play as one walk', async (t) => {
  const page = await open(t);
  await route(page, [{ target: { app: 'scheduling' } }, { target: { app: 'contacts' } }], { pace: 'jump' });
  let pressed = await acts(page);
  assert.ok(pressed[1].at - pressed[0].at < 1000, `jumped after ${pressed[1].at - pressed[0].at} ms`);
  await page.evaluate(() => { window.__presses.length = 0; });
  const results = await page.evaluate(() => window.PlatformNavigator.playRenders([
    { type: 'platform_navigate', target: { app: 'scheduling' } },
    { type: 'platform_navigate', target: { app: 'viewer' } }
  ]));
  assert.equal(results.length, 2);
  pressed = await acts(page);
  assert.ok(pressed[1].at - pressed[0].at >= 1000, `old renders walked after ${pressed[1].at - pressed[0].at} ms`);
});

test('taking over during a route\'s wait ends the route there', async (t) => {
  const page = await open(t);
  const pending = route(page, [{ target: { app: 'scheduling' }, wait_ms: 4000 }, { target: { app: 'contacts' } }], { pace: 'walk' });
  await page.waitForFunction(() => window.__presses.some((entry) => entry.phase === 'act'));
  await page.waitForTimeout(400);
  await page.mouse.click(900, 700);
  const results = await pending;
  assert.equal(results.length, 2);
  assert.equal(results[0].arrived, true);
  assert.equal(results[1].reason, 'interrupted');
  assert.equal(results[1].where.app, 'scheduling');
  assert.equal((await acts(page)).length, 1, 'nothing was pressed after the person took over');
});

test('with reduced motion the highlight only fades, and still plays before the action', async (t) => {
  const page = await open(t, { reducedMotion: 'reduce' });
  const pending = page.evaluate(() => window.PlatformNavigator.go({ app: 'contacts' }));
  await page.waitForSelector('.fmnav-ring');
  const moves = await page.evaluate(() => [...document.querySelectorAll('.fmnav-ring, .fmnav-ripple')].flatMap((node) => node.getAnimations()).flatMap((animation) => animation.effect.getKeyframes()).filter((frame) => frame.transform && frame.transform !== 'none').length);
  assert.equal(moves, 0, 'nothing scales or moves');
  const result = await pending;
  assert.equal(result.arrived, true);
  const presses = await page.evaluate(() => window.__presses);
  assert.equal(presses[0].reduced, true);
  const wait = presses[1].at - presses[0].at;
  assert.ok(wait >= 150 && wait < 330, `reduced-motion press acted after ${wait} ms`);
  const click = await page.evaluate(() => window.__clicks.find((c) => c.what === 'link:contacts').at);
  assert.ok(click >= presses[1].at);
});

test('context() carries where the person is, their apps and the open project\'s tabs', async (t) => {
  const page = await open(t);
  await go(page, { project_id: 'project_1' });
  const context = await page.evaluate(() => window.PlatformNavigator.context());
  assert.equal(context.where.project.id, 'project_1');
  assert.deepEqual(context.apps.map((app) => app.id), ['viewer', 'scheduling', 'contacts', 'company_settings']);
  // The Settings map goes with every turn, so the assistant names categories as they are now (GP-627).
  assert.deepEqual(context.settings.map((section) => section.title), ['My Settings', 'Forms and Workflows', 'Lead Import', 'Configuration', 'Project Scopes']);
  assert.equal(context.settings[1].about, 'Website forms, call scripts and staff workflows.');
  assert.deepEqual(context.settings[3].views, [{ id: 'custom_fields', title: 'Custom Fields' }, { id: 'terminology', title: 'Terminology' }]);
  assert.deepEqual(context.project_tabs.map((tab) => tab.id), ['map', 'materials', 'photos']);
  assert.deepEqual(context.trays, ['notes', 'activity']);
  assert.equal(context.last.arrived, true);
});

test('phone: the left column drawer opens first', async (t) => {
  const page = await open(t, { viewport: { width: 375, height: 760 } });
  await page.addStyleTag({ content: '#mainSidebar{transform:translateX(-100%)}#mainSidebar.mob-open{transform:none}main.main{left:0}#mobMenuBtn{position:fixed;right:8px;top:8px}' });
  await page.evaluate(() => {
    const button = document.createElement('button'); button.id = 'mobMenuBtn'; button.textContent = 'Menu';
    button.onclick = () => document.getElementById('mainSidebar').classList.add('mob-open');
    document.body.append(button);
    window.__mobileSidebar = { close: () => document.getElementById('mainSidebar').classList.remove('mob-open') };
  });
  const result = await go(page, { app: 'scheduling' });
  assert.equal(result.arrived, true, JSON.stringify(result));
  const order = await page.evaluate(() => window.__presses.filter((p) => p.phase === 'act').map((p) => p.what));
  assert.deepEqual(order, ['', 'scheduling']);
  assert.equal(await page.evaluate(() => document.getElementById('mainSidebar').classList.contains('mob-open')), false);
});

test('phone: a project in the way is closed (phones have no minimized windows) and reopens on its tab', async (t) => {
  const page = await open(t, { viewport: { width: 375, height: 760 } });
  await page.addStyleTag({ content: '#mainSidebar{transform:translateX(-100%)}#mainSidebar.mob-open{transform:none}main.main{left:0}#mobMenuBtn{position:fixed;left:8px;bottom:8px;z-index:2147483647}' });
  await page.evaluate(() => {
    const button = document.createElement('button'); button.id = 'mobMenuBtn'; button.textContent = 'Menu';
    button.onclick = () => document.getElementById('mainSidebar').classList.add('mob-open');
    document.body.append(button);
    window.__mobileSidebar = { close: () => document.getElementById('mainSidebar').classList.remove('mob-open') };
  });
  assert.equal((await go(page, { project_id: 'project_1', tab: 'photos' })).arrived, true);
  const away = await go(page, { app: 'contacts' });
  assert.equal(away.arrived, true, JSON.stringify(away));
  const closed = away.steps.find((step) => step.step === 'close_project');
  assert.equal(closed?.ok, true, 'the full-screen project window was closed with its own control');
  assert.equal(away.where.project, null);
  assert.equal(away.where.app, 'contacts');
  const back = await go(page, { project_id: 'project_1' });
  assert.equal(back.arrived, true, JSON.stringify(back));
  await page.waitForFunction(() => window.PlatformNavigator.where().project?.tab === 'photos');
});
