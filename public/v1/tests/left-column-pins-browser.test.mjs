// Pinnable app subviews, the apps overlay roll-out, drag-to-pin and the
// collapsed column width (docs/architecture/app-experience.md, "Left-column pins").
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';

const publicRoot = path.resolve(import.meta.dirname, '..', '..');
const read = (relative) => readFile(path.join(publicRoot, relative), 'utf8');
const [core, index, manifestSource, viewer] = await Promise.all([
  read('portal/scripts/core.js'),
  read('portal/index.php'),
  read('libraries/apps/firstmate-apps-manifest.js'),
  read('libraries/apps/projects/viewer.js')
]);
const insertSidebarSubviewLinks = core.slice(core.indexOf('  function insertSidebarSubviewLinks('), core.indexOf('  function renderTabs(){'));
const launchSource = core.slice(core.indexOf('  function portalHomeTab('), core.indexOf('  // --- App catalog'));
const sidebarLinksCss = (() => {
  const start = core.indexOf("injectCSS('sidebar_links', `") + "injectCSS('sidebar_links', `".length;
  return core.slice(start, core.indexOf('`);', start));
})();
const indexStyles = [...index.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]).join('\n');

const launch = () => chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });

const harness = ({ preferences = {}, flags = {}, patchFails = false, orderedSwitch = false } = {}) => `<!doctype html><html><head><meta charset="utf-8">
<style>${indexStyles}\n${sidebarLinksCss}\n:root{--sidebar:250px;--sidebar-compact:48px}.sidebar{position:fixed;left:0;top:0;bottom:0;transition:none!important}.test-main{position:fixed;left:300px;top:20px}</style>
</head><body>
<aside class="sidebar apps-list-enabled" id="mainSidebar"><div class="sidebar-scroll"><div class="sidebar-panel active" id="sidebarAppsPanel"><div id="sidebarLinks"><div id="sidebarMainLinks">
  <div class="fm-link" data-tab="viewer"><button type="button" class="fm-sidebar-app-pin is-pinned" data-sidebar-app-pin="portal.viewer"><i class="fas fa-thumbtack"></i></button><div class="ic"><i class="fas fa-folder-open"></i></div><div class="tx">My Projects</div></div>
  <div class="fm-link" data-tab="contacts"><div class="ic"><i class="fas fa-address-book"></i></div><div class="tx">My Contacts</div></div>
</div></div></div></div></aside>
<main class="test-main">
  <div class="v-view-switch" role="group"${orderedSwitch ? ' data-app-subview-order' : ''} style="display:flex">
    <button class="v-btn" id="vViewStages" data-app-subview="portal.viewer:stages" hidden>Stages</button>
    <button class="v-btn" id="vViewList" data-app-subview="portal.viewer:list">List</button>
    <button class="v-btn" id="vViewTiles" data-app-subview="portal.viewer:tiles">Tiles</button>
    <button class="v-btn" id="vViewMap" data-app-subview="portal.viewer:map">Map</button>
  </div>
  <div id="overlayHost" style="position:relative;margin-top:40px"></div>
</main>
<script>
  window.APP = {};
  window.serverPrefs = ${JSON.stringify(preferences)};
  window.patches = [];
  window.navigations = [];
  window.viewClicks = 0;
  window.flags = ${JSON.stringify(flags)};
  window.Portal = {
    currentUser: { identity: { preferences: JSON.parse(JSON.stringify(window.serverPrefs)) } },
    appFlags: { value: (group, flag, fallback) => window.flags[group + '.' + flag] ?? fallback },
    navigation: {
      read: () => Object.fromEntries(new URLSearchParams(location.search)),
      navigate: (patch, options) => {
        window.navigations.push({ patch, options });
        window.Portal.navigation.write(patch, 'pushState');
      },
      replace: (patch, options) => {
        window.navigations.push({ patch, options, replace: true });
        window.Portal.navigation.write(patch, 'replaceState');
      },
      write: (patch, method) => {
        const url = new URL(location.href);
        Object.entries(patch).forEach(([key, value]) => { if (value == null || value === '') url.searchParams.delete(key); else url.searchParams.set(key, value); });
        history[method]({}, '', url);
        window.dispatchEvent(new CustomEvent('fm:route-state:updated', { detail: { route: Object.fromEntries(url.searchParams) } }));
      }
    }
  };
  window.PlatformAPI = { preferences: { patch: async (patch) => {
    window.patches.push(patch);
    if (${patchFails}) throw new Error('Save failed');
    window.serverPrefs = { ...window.serverPrefs, ...patch };
    return { preferences: window.serverPrefs };
  } } };
  window.PlatformUI = { toasts: [], showToast(message){ this.toasts.push(message); } };
  window.FirstMateEmbeddableApps = { registerManifest(){}, registerApp(){}, getApp(id){ return id === 'portal.demo' ? { id } : null; }, evaluateAccess: () => ({ allowed: true }),
    escapeHtml: (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c])) };
  document.getElementById('vViewList').addEventListener('click', () => { window.viewClicks += 1; });
</script>
<script src="/libraries/apps/firstmate-apps-manifest.js"></script>
<script src="/libraries/left-column-pins/left-column-pins.js"></script>
<script src="/libraries/app-runtime/app-chrome.js"></script>
<script>
  const TabRegistry = { tabs: new Map([
    ['viewer', { id:'viewer', appId:'portal.viewer', title:'My Projects', placement:'sidebar', order:10 }],
    ['contacts', { id:'contacts', appId:'portal.contacts', title:'My Contacts', placement:'sidebar', order:20 }],
    ['crm', { id:'crm', appId:'portal.crm', title:'CRM', placement:'more', order:15 }]
  ]) };
  const advancedAppMenuEnabled = () => true;
  const terminologyLabel = (key, fallback) => fallback;
  const sortPortalTabs = (tabs) => [...tabs].sort((a, b) => a.order - b.order);
  const sidebarPortalTabs = () => sortPortalTabs([...TabRegistry.tabs.values()]);
  const cleanText = (value) => String(value ?? '').trim();
  const routeState = () => window.Portal.navigation.read();
  const setRouteState = (patch, options) => { window.Portal.navigation[options.history === 'replace' ? 'replace' : 'navigate'](patch, options); return routeState(); };
  window.activated = [];
  const activateTab = (id) => { window.activated.push(id); setRouteState({ tab: id }, { history:'replace' }); };
  ${launchSource}
  window.launch = () => { const id = openPortalDefault(sidebarPortalTabs()); setRouteState({ tab: id }, { history:'replace' }); return id; };
  window.settleLaunchedPin = settleLaunchedPin;
  ${insertSidebarSubviewLinks}
  window.insertSidebarSubviewLinks = insertSidebarSubviewLinks;
  window.pinnedApps = [];
  FirstMateLeftColumnPins.configure({
    dragEnabled: () => true,
    describeApp: (appId) => {
      const tab = [...TabRegistry.tabs.values()].find((item) => item.appId === appId);
      return tab ? { tabId: tab.id, label: tab.title, icon: 'fa-filter', pinned: tab.placement === 'sidebar' } : null;
    },
    pinApp: async (appId) => {
      window.pinnedApps.push(appId);
      const tab = [...TabRegistry.tabs.values()].find((item) => item.appId === appId);
      tab.placement = 'sidebar';
      const link = document.createElement('div');
      link.className = 'fm-link';
      link.dataset.tab = tab.id;
      link.innerHTML = '<div class="ic"><i class="fas fa-filter"></i></div><div class="tx">' + tab.title + '</div>';
      document.querySelector('#sidebarMainLinks [data-tab="contacts"]').before(link);
      insertSidebarSubviewLinks();
    },
    landingBefore: (payload) => {
      const order = TabRegistry.tabs.get(payload.tabId)?.order ?? 1000;
      return [...document.getElementById('sidebarMainLinks').children].find((node) => node.dataset?.tab && TabRegistry.tabs.get(node.dataset.tab)?.order > order) || null;
    },
    closeOverlay(){}
  });
  window.addEventListener('fm:left-column-pins:updated', () => insertSidebarSubviewLinks());
  insertSidebarSubviewLinks();
  window.renderOverlay = () => {
    const extras = FirstMateLeftColumnPins.overlayTileExtras({ appId:'portal.viewer', tabId:'viewer', label:'My Projects', pinnable:true });
    const crm = '<article class="fm-advanced-app-tile" data-pin-drag-app="portal.crm" style="position:relative;width:120px;height:120px;margin-top:12px;background:#f2f4f7"><button type="button" class="fm-advanced-app-open">CRM</button></article>';
    document.getElementById('overlayHost').innerHTML = '<div class="fm-advanced-apps-overlay-test"><article class="fm-advanced-app-tile' + extras.className + '" data-pin-drag-app="portal.viewer" style="position:relative;width:120px;height:120px;background:#f2f4f7"><button type="button" class="fm-advanced-app-open" data-advanced-app-open="apps.projects">My Projects</button>' + extras.html + '</article>' + crm + '</div>';
    FirstMateLeftColumnPins.bindOverlay(document.querySelector('.fm-advanced-apps-overlay-test'), {});
  };
</script>
</body></html>`;

async function openPage(browser, options = {}, contextOptions = {}){
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, ...contextOptions });
  await context.route('http://fm.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/portal') return route.fulfill({ contentType: 'text/html', body: harness(options) });
    return route.fulfill({ contentType: 'application/javascript', body: await read(url.pathname.slice(1)) });
  });
  const page = await context.newPage();
  await page.goto('http://fm.test/portal?tab=viewer');
  return { context, page };
}

const sidebarOrder = (page) => page.$$eval('#sidebarMainLinks > *', (nodes) => nodes.map((node) => node.dataset.subviewKey || node.dataset.tab || node.className));

test('My Projects declares its views as pinnable subviews and marks its view buttons', () => {
  assert.match(manifestSource, /id: 'portal\.viewer'[\s\S]{0,700}subviews: \[/);
  for (const [id, param] of [['stages', 'stages'], ['list', 'list'], ['tiles', 'tiles'], ['map', 'map']]) {
    assert.match(manifestSource, new RegExp(`\\{ id: '${id}',[^\\n]+route: \\{ projectView: '${param}' \\}`));
    assert.match(viewer, new RegExp(`data-app-subview="portal\\.viewer:${id}"`));
  }
  assert.match(manifestSource, /id: 'map',[^\n]+requires: \{ appFlags: \[\['apps', 'project_map'\]\] \}/);
  assert.match(manifestSource, /id: 'stages',[^\n]+\['platform', 'project_stages_view'\]/);
  assert.match(index, /left-column-pins\/left-column-pins\.js\?v=<\?= portalAssetVersion\('\.\.\/libraries\/left-column-pins\/left-column-pins\.js'\) \?>"><\/script>\s*<script src="scripts\/core\.js/);
  assert.doesNotMatch(core, /portal\.viewer:|projectView/, 'the shell does not special-case My Projects');
});

test('subview pins are personal, follow their app, survive a reload and open the app in that view', async () => {
  const browser = await launch();
  try {
    const flags = { 'apps.project_map': true };
    let { context, page } = await openPage(browser, { flags });
    assert.deepEqual(await page.evaluate(() => FirstMateLeftColumnPins.subviews('portal.viewer').map((item) => item.id)), ['list', 'tiles', 'map'], 'stages needs its flags');
    await page.evaluate(() => FirstMateLeftColumnPins.setPinned('portal.viewer:map', true));
    assert.deepEqual(await page.evaluate(() => window.patches), [{ left_column_pins: ['portal.viewer:map'] }]);
    assert.deepEqual(await sidebarOrder(page), ['viewer', 'portal.viewer:map', 'contacts']);
    await page.evaluate(() => FirstMateLeftColumnPins.setPinned('portal.viewer:list', true));
    assert.deepEqual(await sidebarOrder(page), ['viewer', 'portal.viewer:list', 'portal.viewer:map', 'contacts'], 'subviews keep their declared order');
    const saved = await page.evaluate(() => window.serverPrefs);
    await context.close();

    ({ context, page } = await openPage(browser, { flags, preferences: saved }));
    assert.deepEqual(await sidebarOrder(page), ['viewer', 'portal.viewer:list', 'portal.viewer:map', 'contacts'], 'pins survive a reload');
    await page.click('.fm-link-subview[data-subview-key="portal.viewer:map"]');
    assert.deepEqual(await page.evaluate(() => window.navigations.at(-1).patch), { tab: 'viewer', projectView: 'map', pinnedView: 'portal.viewer:map' });
    assert.deepEqual(await page.evaluate(() => ({
      map: document.querySelector('[data-subview-key="portal.viewer:map"]').classList.contains('active'),
      list: document.querySelector('[data-subview-key="portal.viewer:list"]').classList.contains('active'),
      parent: document.querySelector('#sidebarMainLinks [data-tab="viewer"]').classList.contains('active')
    })), { map: true, list: false, parent: false });
    await page.evaluate(() => { window.flags['apps.project_map'] = false; insertSidebarSubviewLinks(); });
    assert.deepEqual(await sidebarOrder(page), ['viewer', 'portal.viewer:list', 'contacts'], 'a view whose flag is off is not shown');
    await page.evaluate(() => document.getElementById('mainSidebar').classList.add('sidebar-advanced-apps-open'));
    await page.waitForTimeout(350);
    await page.click('[data-sidebar-subview-pin="portal.viewer:list"]');
    await page.waitForFunction(() => window.serverPrefs.left_column_pins.length === 1);
    assert.deepEqual(await page.evaluate(() => window.serverPrefs.left_column_pins), ['portal.viewer:map'], 'unpinning keeps the hidden view pinned');
    await context.close();

    ({ context, page } = await openPage(browser, { flags, patchFails: true }));
    await assert.rejects(page.evaluate(() => FirstMateLeftColumnPins.setPinned('portal.viewer:tiles', true)));
    assert.deepEqual(await page.evaluate(() => FirstMateLeftColumnPins.pinnedKeys()), [], 'a failed save rolls back');
    assert.deepEqual(await sidebarOrder(page), ['viewer', 'contacts']);
    await context.close();
  } finally {
    await browser.close();
  }
});

test('a pinned view is its own app: opened from its pin it stands alone, and its app leaves it out until it is unpinned (GP-474)', async () => {
  const browser = await launch();
  try {
    const { context, page } = await openPage(browser, { flags: { 'apps.project_map': true } });
    await page.evaluate(() => {
      window.layouts = 0;
      window.addEventListener('fm:app-subviews:updated', () => { window.layouts += 1; });
      // An app group with a route param: its members are the parent's sub-tabs (Communications, Financials, Payroll).
      AppChrome.registerGroup({ id:'demo', parent:'portal.demo', routeParam:'demoView', title:'Demo', default:'inbox', mount(){},
        members:[{ id:'inbox', title:'Inbox' }, { id:'lists', title:'Lists' }, { id:'history', title:'History' }] });
    });
    const state = () => page.evaluate(() => ({
      out: [...FirstMateLeftColumnPins.pinnedOut('portal.viewer')],
      alone: FirstMateLeftColumnPins.standalone('portal.viewer'),
      parent: document.querySelector('#sidebarMainLinks [data-tab="viewer"]').classList.contains('active'),
      map: !!document.querySelector('[data-subview-key="portal.viewer:map"]')?.classList.contains('active')
    }));
    await page.evaluate(() => FirstMateLeftColumnPins.setPinned('portal.viewer:map', true));
    assert.deepEqual((await state()).out, ['map'], 'My Projects leaves the pinned Map out');
    assert.equal((await state()).alone, '');
    assert.equal(await page.evaluate(() => window.layouts), 1, 'apps hear that their views changed');

    await page.click('.fm-link-subview[data-subview-key="portal.viewer:map"]');
    assert.deepEqual(await state(), { out: ['map'], alone: 'map', parent: false, map: true }, 'opened from its pin, Map stands alone');
    assert.equal(await page.evaluate(() => window.layouts), 2);

    await page.click('#sidebarMainLinks .fm-link[data-tab="viewer"] .tx');
    assert.deepEqual(await page.evaluate(() => window.navigations.at(-1).patch), { pinnedView: null, projectView: null }, 'My Projects opens as itself, not on the Map');
    assert.deepEqual(await state(), { out: ['map'], alone: '', parent: true, map: false });

    await page.click('.fm-link-subview[data-subview-key="portal.viewer:map"]');
    await page.evaluate(() => FirstMateLeftColumnPins.setPinned('portal.viewer:map', false));
    assert.deepEqual(await page.evaluate(() => window.navigations.at(-1)), { patch: { pinnedView: null }, options: { source: 'left-column-unpin' }, replace: true }, 'unpinning the view on screen puts it back in its app');
    assert.deepEqual(await page.evaluate(() => Object.fromEntries(new URLSearchParams(location.search))), { tab: 'viewer', projectView: 'map' });
    assert.deepEqual((await state()).out, [], 'unpinned, Map is back in My Projects');

    // Sub-tabs of an app group follow the same rule.
    const group = () => page.evaluate(() => ({ resolved: AppChrome.resolve('demo', 'lists'), tabs: [...AppChrome.tabs('demo', 'inbox', 'data-v').matchAll(/data-v="([a-z]+)"/g)].map((match) => match[1]) }));
    assert.deepEqual(await group(), { resolved: 'lists', tabs: ['inbox', 'lists', 'history'] });
    await page.evaluate(() => FirstMateLeftColumnPins.setPinned('portal.demo:lists', true));
    assert.deepEqual(await group(), { resolved: 'inbox', tabs: ['inbox', 'history'] }, 'a pinned member leaves its group\'s strip and route');
    await page.evaluate(() => FirstMateLeftColumnPins.setPinned('portal.demo:inbox', true));
    assert.deepEqual(await page.evaluate(() => AppChrome.resolve('demo', '')), 'history', 'the default is never a pinned member');
    await page.evaluate(() => FirstMateLeftColumnPins.open('portal.demo:lists'));
    assert.deepEqual(await page.evaluate(() => ({ alone: FirstMateLeftColumnPins.standalone('portal.demo'), resolved: AppChrome.resolve('demo', 'lists'), tabs: AppChrome.tabs('demo', 'lists', 'data-v') })),
      { alone: 'lists', resolved: 'lists', tabs: '' }, 'opened from its pin, the member stands alone with no strip');
    assert.deepEqual(await page.evaluate(() => AppChrome.shownSubtabs('portal.demo', [{ id:'inbox' }, { id:'lists' }])), [], 'an app\'s own strip is not drawn either');
    await page.evaluate(() => FirstMateLeftColumnPins.open('portal.viewer:list'));
    assert.equal(await page.evaluate(() => new URLSearchParams(location.search).get('pinnedView')), null);
    assert.deepEqual(await page.evaluate(() => AppChrome.shownSubtabs('portal.demo', [{ id:'inbox' }, { id:'lists' }, { id:'history' }]).map((item) => item.id)), ['history']);
    await context.close();
  } finally {
    await browser.close();
  }
});

test('with no route the portal opens the first item of the left column, a pinned view included (GP-742)', async () => {
  const browser = await launch();
  const key = 'portal.crm:view_dashboard';
  const start = async (preferences, setup = () => {}) => {
    const { context, page } = await openPage(browser, { flags: { 'apps.project_map': true }, preferences });
    const result = await page.evaluate((source) => {
      history.replaceState({}, '', '/portal');
      window.navigations = [];
      new Function(source)();
      const tab = window.launch();
      return { tab, route: window.Portal.navigation.read(), pushed: window.navigations.filter((entry) => !entry.replace).length };
    }, `(${setup})()`);
    return { context, page, result };
  };
  const declare = `AppChrome.registerSubtabs('portal.crm', { param:'crmView', items: () => window.crmViews || [] });`;
  try {
    const top = { left_column_pins: ['portal.viewer:map'], left_column_pin_places: { 'portal.viewer:map': '' } };
    let run = await start(top);
    assert.deepEqual(run.result, { tab: 'viewer', route: { tab: 'viewer', projectView: 'map', pinnedView: 'portal.viewer:map' }, pushed: 0 }, 'a pin at the top opens, with nothing to go back to');
    await run.context.close();

    run = await start({ left_column_pins: ['portal.viewer:map'] });
    assert.deepEqual(run.result.route, { tab: 'viewer' }, 'a pin under its app does not: the app is first');
    await run.context.close();

    run = await start(top, () => { window.Portal.appExperience = { home: { desktop: 'portal.contacts' } }; window.FirstMateEmbeddableApps.device = () => ({ type: 'desktop' }); });
    assert.deepEqual(run.result.route, { tab: 'contacts' }, 'a home app that was set still wins');
    await run.context.close();

    // A CRM saved view: declared only once the CRM has loaded.
    const crm = { left_column_pins: [key], left_column_pin_places: { [key]: '' } };
    run = await start(crm);
    assert.deepEqual(run.result.route, { tab: 'crm', pinnedView: key }, 'the CRM opens on the pin at once, never the first app');
    assert.deepEqual(await run.page.evaluate((source) => {
      window.addEventListener('fm:left-column-pins:updated', () => window.settleLaunchedPin());
      new Function(source)();
      window.crmViews = [{ id: 'view_dashboard', title: 'Dashboard' }];
      FirstMateLeftColumnPins.refresh();
      FirstMateLeftColumnPins.declared('portal.crm');
      return { route: window.Portal.navigation.read(), active: document.querySelector('.fm-link-subview').classList.contains('active'), activated: window.activated, pushed: window.navigations.filter((entry) => !entry.replace).length };
    }, declare), { route: { tab: 'crm', crmView: 'view_dashboard', pinnedView: key }, active: true, activated: [], pushed: 0 }, 'its route is completed in place');
    await run.context.close();

    // The view was deleted: the next item opens, now and at the next start.
    run = await start(crm);
    assert.deepEqual(await run.page.evaluate((source) => {
      window.addEventListener('fm:left-column-pins:updated', () => window.settleLaunchedPin());
      new Function(source)();
      window.crmViews = [{ id: 'other', title: 'Other' }];
      FirstMateLeftColumnPins.refresh();
      const waiting = window.Portal.navigation.read();
      FirstMateLeftColumnPins.declared('portal.crm');
      const settled = window.Portal.navigation.read();
      history.replaceState({}, '', '/portal');
      window.launch();
      return { waiting, settled, activated: window.activated, next: window.Portal.navigation.read() };
    }, declare), { waiting: { tab: 'crm', pinnedView: key }, settled: { tab: 'viewer' }, activated: ['viewer'], next: { tab: 'viewer' } });
    await run.context.close();

    // Someone who went elsewhere meanwhile stays there.
    run = await start(crm);
    assert.deepEqual(await run.page.evaluate((source) => {
      window.addEventListener('fm:left-column-pins:updated', () => window.settleLaunchedPin());
      window.Portal.navigation.navigate({ tab: 'contacts', pinnedView: null });
      new Function(source)();
      window.crmViews = [{ id: 'view_dashboard', title: 'Dashboard' }];
      FirstMateLeftColumnPins.refresh();
      return window.Portal.navigation.read();
    }, declare), { tab: 'contacts' });
    await run.context.close();
  } finally {
    await browser.close();
  }
});

test('hovering or focusing an app in the apps overlay rolls out its subviews, each with its own pin', async () => {
  const browser = await launch();
  try {
    const { context, page } = await openPage(browser, { flags: { 'apps.project_map': true } });
    await page.evaluate(() => window.renderOverlay());
    const list = page.locator('.fm-advanced-app-subviews');
    assert.equal(await list.evaluate((node) => getComputedStyle(node).visibility), 'hidden');
    await page.hover('.fm-advanced-app-tile.has-subviews');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.fm-advanced-app-subviews')).opacity === '1');
    assert.equal(await page.locator('.fm-advanced-subview').count(), 3);
    assert.match(await list.evaluate((node) => getComputedStyle(node).transitionDuration), /[1-9]/, 'the roll-out is animated');
    await page.click('[data-advanced-subview-pin="portal.viewer:map"]');
    await page.waitForFunction(() => window.serverPrefs.left_column_pins?.includes('portal.viewer:map'));
    assert.equal(await page.getAttribute('[data-advanced-subview-pin="portal.viewer:map"]', 'aria-pressed'), 'true');
    assert.deepEqual(await sidebarOrder(page), ['viewer', 'portal.viewer:map', 'contacts']);

    await page.evaluate(() => document.activeElement?.blur());
    await page.mouse.move(1200, 800);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.fm-advanced-app-subviews')).visibility === 'hidden');
    await page.focus('.fm-advanced-app-open');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.advancedSubviewsToggle), 'portal.viewer');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.advancedSubviewPin), 'portal.viewer:list', 'keyboard focus reaches each pin');
    assert.equal(await list.evaluate((node) => getComputedStyle(node).visibility), 'visible');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.serverPrefs.left_column_pins?.includes('portal.viewer:list'));
    await page.$eval('[data-advanced-subview-open="portal.viewer:tiles"]', (button) => button.click());
    assert.deepEqual(await page.evaluate(() => window.navigations.at(-1).patch), { tab: 'viewer', projectView: 'tiles', pinnedView: null }, 'a view that is not pinned opens in its app');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await list.evaluate((node) => getComputedStyle(node).transitionDuration), '0s', 'reduced motion turns the roll-out off');
    await context.close();
  } finally {
    await browser.close();
  }
});

test('on touch the subviews open with a disclosure tap', async () => {
  const browser = await launch();
  try {
    const { context, page } = await openPage(browser, { flags: { 'apps.project_map': true } }, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await page.evaluate(() => window.renderOverlay());
    await page.tap('.fm-advanced-app-open');
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.fm-advanced-app-subviews').evaluate((node) => getComputedStyle(node).visibility), 'hidden', 'no hover roll-out on touch');
    await page.tap('[data-advanced-subviews-toggle]');
    assert.equal(await page.getAttribute('[data-advanced-subviews-toggle]', 'aria-expanded'), 'true');
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.fm-advanced-app-subviews')).visibility === 'visible');
    await page.tap('[data-advanced-subview-pin="portal.viewer:map"]');
    await page.waitForFunction(() => window.serverPrefs.left_column_pins?.includes('portal.viewer:map'));
    await context.close();
  } finally {
    await browser.close();
  }
});

test('a list of views taller than its room scrolls inside its card, with an arrow and fade at each end with more (GP-711)', async () => {
  const browser = await launch();
  try {
    const { context, page } = await openPage(browser, { flags: { 'apps.project_map': true } }, { viewport: { width: 1280, height: 520 } });
    await page.evaluate(() => {
      const viewer = window.FirstMateAppsManifest.apps.find((app) => app.id === 'portal.viewer');
      for (let index = 1; index <= 18; index += 1) viewer.subviews.push({ id: `extra${index}`, label: `Saved view ${index}`, icon: 'fa-filter', route: { projectView: `extra${index}` } });
      window.renderOverlay();
    });
    await page.click('[data-advanced-subviews-toggle]');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.fm-advanced-app-subviews')).opacity === '1');
    const state = () => page.evaluate(() => {
      const list = document.querySelector('.fm-advanced-app-subviews');
      const card = list.querySelector('.fm-advanced-app-subviews-card');
      const cue = (side) => getComputedStyle(list.querySelector(`.fm-advanced-app-subviews-more.is-${side}`)).visibility;
      return { rows: card.children.length, scrollHeight: card.scrollHeight, clientHeight: card.clientHeight, bottom: list.getBoundingClientRect().bottom,
        page: document.documentElement.scrollHeight, above: list.classList.contains('has-more-above'), below: list.classList.contains('has-more-below'),
        overscroll: getComputedStyle(card).overscrollBehaviorY, upCue: cue('above'), downCue: cue('below') };
    });
    let now = await state();
    assert.equal(now.rows, 21);
    assert.ok(now.scrollHeight > now.clientHeight + 100, 'the card scrolls');
    assert.ok(now.clientHeight >= 150, 'still as tall as the room allows');
    assert.ok(now.bottom <= 520, `the list ends inside the window (${now.bottom})`);
    assert.ok(now.page <= 520, 'the page does not grow for it');
    assert.equal(now.overscroll, 'contain');
    assert.deepEqual([now.above, now.below, now.upCue, now.downCue], [false, true, 'hidden', 'visible'], 'at the top only the lower arrow shows');

    await page.click('.fm-advanced-app-subviews-more.is-below i');
    await page.waitForFunction(() => document.querySelector('.fm-advanced-app-subviews').classList.contains('has-more-above'));
    now = await state();
    assert.equal(now.below, true, 'in the middle both arrows show');
    assert.equal(await page.getAttribute('[data-advanced-subviews-toggle]', 'aria-expanded'), 'true', 'tapping an arrow keeps the list open');

    await page.$eval('.fm-advanced-app-subviews-card', (card) => { card.scrollTop = card.scrollHeight; });
    await page.waitForFunction(() => !document.querySelector('.fm-advanced-app-subviews').classList.contains('has-more-below'));
    now = await state();
    assert.deepEqual([now.above, now.below], [true, false], 'at the end only the upper arrow shows');

    // A row held near the top edge while it is dragged scrolls the list up under it.
    const card = await page.locator('.fm-advanced-app-subviews-card').boundingBox();
    const row = await page.locator('.fm-advanced-subview').last().boundingBox();
    const before = await page.$eval('.fm-advanced-app-subviews-card', (node) => node.scrollTop);
    await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
    await page.mouse.down();
    await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2 - 12, { steps: 2 });
    await page.mouse.move(row.x + row.width / 2, card.y + 6, { steps: 6 });
    await page.waitForFunction((start) => document.querySelector('.fm-advanced-app-subviews-card').scrollTop < start - 60, before);
    await page.mouse.up();

    // Few views: no cap and no arrows.
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.evaluate(() => {
      const viewer = window.FirstMateAppsManifest.apps.find((app) => app.id === 'portal.viewer');
      viewer.subviews = viewer.subviews.filter((subview) => !subview.id.startsWith('extra'));
      window.renderOverlay();
    });
    await page.click('[data-advanced-subviews-toggle]');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.fm-advanced-app-subviews')).opacity === '1');
    now = await state();
    assert.equal(now.scrollHeight, now.clientHeight);
    assert.deepEqual([now.above, now.below], [false, false]);
    await context.close();
  } finally {
    await browser.close();
  }
});

async function dragTo(page, selector, x, y, { release = true } = {}){
  const box = await page.locator(selector).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2, { steps: 2 });
  await page.mouse.move(x, y, { steps: 8 });
  if (release) await page.mouse.up();
}

test('an app\'s views move up and down its More apps list, and its pinned views up and down the left column (GP-474)', async () => {
  const browser = await launch();
  try {
    const { context, page } = await openPage(browser, { flags: { 'apps.project_map': true } });
    await page.evaluate(() => window.renderOverlay());
    await page.hover('.fm-advanced-app-tile.has-subviews');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.fm-advanced-app-subviews')).opacity === '1');
    const rows = () => page.$$eval('.fm-advanced-subview', (nodes) => nodes.map((node) => node.dataset.pinDragSubview.split(':')[1]));
    assert.deepEqual(await rows(), ['list', 'tiles', 'map']);
    const target = await page.locator('[data-pin-drag-subview="portal.viewer:list"]').boundingBox();
    // Rows that change places slide there with a transform (GP-511), never snap.
    await page.evaluate(() => {
      window.slid = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function(keyframes, options){
        if (this.matches('.fm-advanced-subview')) window.slid.push([this.dataset.pinDragSubview.split(':')[1], keyframes[0]?.transform || '']);
        return animate.call(this, keyframes, options);
      };
    });
    await dragTo(page, '[data-pin-drag-subview="portal.viewer:map"] .fm-advanced-subview-open', target.x + target.width / 2, target.y + 4, { release: false });
    assert.equal(await page.locator('.fm-pin-ghost').count(), 0, 'on its list the row moves; it is not pinned');
    assert.deepEqual(await rows(), ['map', 'list', 'tiles'], 'the row moves as it is dragged');
    const slid = await page.evaluate(() => window.slid);
    assert.ok(['list', 'tiles'].every((id) => slid.some(([row, from]) => row === id && /^translateY\(-?\d+px\)$/.test(from))), `the rows it passes slide to their places: ${JSON.stringify(slid)}`);
    assert.ok(!slid.some(([row]) => row === 'map'), 'the dragged row is not animated while it follows the pointer');
    assert.match(await page.getAttribute('[data-pin-drag-subview="portal.viewer:map"]', 'style') || '', /translateY\(/, 'the dragged row stays under the pointer');
    await page.mouse.up();
    await page.waitForFunction(() => window.serverPrefs.app_subview_order);
    assert.doesNotMatch(await page.getAttribute('[data-pin-drag-subview="portal.viewer:map"]', 'style') || '', /transform/, 'the dropped row settles into its place');
    assert.deepEqual(await page.evaluate(() => window.serverPrefs), { app_subview_order: { 'portal.viewer': ['map', 'list', 'tiles'] } });
    assert.deepEqual(await page.evaluate(() => FirstMateLeftColumnPins.subviews('portal.viewer').map((item) => item.id)), ['map', 'list', 'tiles'], 'the app\'s views follow');
    assert.equal(await page.evaluate(() => window.navigations.length), 0, 'a drag does not also open the view');
    await page.focus('[data-advanced-subview-open="portal.viewer:map"]');
    await page.keyboard.press('Alt+ArrowDown');
    await page.waitForFunction(() => window.serverPrefs.app_subview_order['portal.viewer'][0] === 'list');
    assert.deepEqual(await rows(), ['list', 'map', 'tiles'], 'Alt+Down moves the focused view');

    // Pinned views move up and down the left column while More apps is open, and keep their place.
    await page.evaluate(async () => {
      await FirstMateLeftColumnPins.setPinned('portal.viewer:map', true);
      await FirstMateLeftColumnPins.setPinned('portal.viewer:tiles', true);
      document.getElementById('mainSidebar').classList.add('sidebar-advanced-apps-open');
    });
    assert.deepEqual(await sidebarOrder(page), ['viewer', 'portal.viewer:map', 'portal.viewer:tiles', 'contacts'], 'pins follow their app in its view order');
    const contacts = await page.locator('#sidebarMainLinks [data-tab="contacts"]').boundingBox();
    await dragTo(page, '.fm-link-subview[data-subview-key="portal.viewer:map"] .tx', contacts.x + 40, contacts.y + contacts.height - 2);
    await page.waitForFunction(() => window.serverPrefs.left_column_pin_places);
    assert.deepEqual(await page.evaluate(() => [window.serverPrefs.left_column_pins, window.serverPrefs.left_column_pin_places]),
      [['portal.viewer:tiles', 'portal.viewer:map'], { 'portal.viewer:tiles': 'viewer', 'portal.viewer:map': 'contacts' }]);
    await page.evaluate(() => insertSidebarSubviewLinks());
    assert.deepEqual(await sidebarOrder(page), ['viewer', 'portal.viewer:tiles', 'contacts', 'portal.viewer:map'], 'a moved pin keeps its place');
    assert.equal(await page.evaluate(() => window.navigations.length), 0, 'a drag does not also open the view');
    await page.focus('.fm-link-subview[data-subview-key="portal.viewer:tiles"]');
    await page.keyboard.press('Alt+ArrowUp');
    await page.waitForFunction(() => window.serverPrefs.left_column_pin_places['portal.viewer:tiles'] === '');
    await page.evaluate(() => insertSidebarSubviewLinks());
    assert.deepEqual(await sidebarOrder(page), ['portal.viewer:tiles', 'viewer', 'contacts', 'portal.viewer:map'], 'Alt+Up moves the focused pin, to the top too');
    await page.evaluate(() => FirstMateLeftColumnPins.setPinned('portal.viewer:map', false));
    await page.waitForFunction(() => !('portal.viewer:map' in window.serverPrefs.left_column_pin_places));
    await context.close();
  } finally {
    await browser.close();
  }
});

test('dragging a view button or an app tile onto the left column pins it', async () => {
  const browser = await launch();
  try {
    const { context, page } = await openPage(browser, { flags: { 'apps.project_map': true } });
    await dragTo(page, '#vViewList', 60, 200, { release: false });
    assert.equal(await page.locator('.fm-pin-ghost').count(), 1);
    assert.equal(await page.evaluate(() => document.getElementById('mainSidebar').classList.contains('fm-pin-drop-over')), true, 'the left column shows it is a drop target');
    await page.waitForSelector('.fm-pin-drop-slot.is-open');
    assert.deepEqual(await sidebarOrder(page), ['viewer', 'fm-pin-drop-slot is-open', 'contacts'], 'the slot shows where it lands');
    await page.mouse.up();
    await page.waitForFunction(() => window.serverPrefs.left_column_pins?.includes('portal.viewer:list'));
    await page.waitForFunction(() => !document.querySelector('.fm-pin-ghost') && !document.querySelector('.fm-pin-drop-slot'));
    assert.deepEqual(await sidebarOrder(page), ['viewer', 'portal.viewer:list', 'contacts']);
    assert.equal(await page.evaluate(() => window.viewClicks), 0, 'a drag does not also switch the view');
    assert.deepEqual(await page.evaluate(() => window.serverPrefs), { left_column_pins: ['portal.viewer:list'] }, 'the same stored state as pinning from the overlay');

    await page.click('#vViewList');
    assert.equal(await page.evaluate(() => window.viewClicks), 1, 'an ordinary click still switches the view');

    await dragTo(page, '#vViewMap', 900, 500);
    await page.waitForFunction(() => !document.querySelector('.fm-pin-ghost'));
    assert.equal(await page.evaluate(() => window.serverPrefs.left_column_pins.includes('portal.viewer:map')), false, 'dropping elsewhere does not pin');

    await dragTo(page, '#vViewMap', 60, 200, { release: false });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('.fm-pin-ghost'));
    assert.equal(await page.evaluate(() => window.serverPrefs.left_column_pins.includes('portal.viewer:map')), false, 'Escape cancels a drag');

    await page.evaluate(() => window.renderOverlay());
    await dragTo(page, '[data-pin-drag-app="portal.crm"]', 60, 200);
    await page.waitForFunction(() => window.pinnedApps.length === 1);
    assert.deepEqual(await page.evaluate(() => window.pinnedApps), ['portal.crm'], 'an app pins through the shell, like its overlay pin');
    await page.waitForFunction(() => !document.querySelector('.fm-pin-ghost'));
    assert.deepEqual(await sidebarOrder(page), ['viewer', 'portal.viewer:list', 'crm', 'contacts']);
    await context.close();
  } finally {
    await browser.close();
  }
});

test('a view switch that follows the person\'s order reorders sideways in place, and still pins from there (GP-589)', async () => {
  const browser = await launch();
  try {
    const { context, page } = await openPage(browser, { flags: { 'apps.project_map': true }, orderedSwitch: true });
    const buttons = () => page.$$eval('.v-view-switch > [data-app-subview]', (nodes) => nodes.map((node) => node.dataset.appSubview.split(':')[1]));
    await page.evaluate(() => {
      window.slid = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function(keyframes, options){
        if (this.matches('[data-app-subview]')) window.slid.push([this.dataset.appSubview.split(':')[1], keyframes[0]?.transform || '']);
        return animate.call(this, keyframes, options);
      };
    });
    const list = await page.locator('#vViewList').boundingBox();
    await dragTo(page, '#vViewTiles', list.x + 4, list.y + list.height / 2, { release: false });
    assert.equal(await page.locator('.fm-pin-ghost').count(), 0, 'along its switch the button moves; it is not pinned');
    assert.deepEqual(await buttons(), ['stages', 'tiles', 'list', 'map'], 'the button moves as it is dragged; a hidden view keeps its place');
    assert.match(await page.getAttribute('#vViewTiles', 'style') || '', /translateX\(/, 'the dragged button stays under the pointer');
    const slid = await page.evaluate(() => window.slid);
    assert.ok(slid.some(([id, from]) => id === 'list' && /^translateX\(-?\d+px\)$/.test(from)), `the button it passes slides sideways: ${JSON.stringify(slid)}`);
    await page.mouse.up();
    await page.waitForFunction(() => window.serverPrefs.app_subview_order);
    assert.deepEqual(await page.evaluate(() => window.serverPrefs), { app_subview_order: { 'portal.viewer': ['stages', 'tiles', 'list', 'map'] } });
    assert.equal(await page.evaluate(() => window.viewClicks), 0, 'a drag does not also switch the view');

    // Leaving the switch for the left column turns the move into a pin, and the switch goes back as it was.
    await dragTo(page, '#vViewList', 60, 200, { release: false });
    assert.equal(await page.locator('.fm-pin-ghost').count(), 1);
    assert.deepEqual(await buttons(), ['stages', 'tiles', 'list', 'map']);
    await page.mouse.up();
    await page.waitForFunction(() => window.serverPrefs.left_column_pins?.includes('portal.viewer:list'));
    assert.deepEqual(await page.evaluate(() => window.serverPrefs.app_subview_order), { 'portal.viewer': ['stages', 'tiles', 'list', 'map'] });

    // Escape puts a moved button back.
    const map = await page.locator('#vViewTiles').boundingBox();
    await dragTo(page, '#vViewMap', map.x + 4, map.y + map.height / 2, { release: false });
    assert.deepEqual(await buttons(), ['stages', 'map', 'tiles', 'list']);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('.v-view-switch.is-reordering'));
    assert.deepEqual(await buttons(), ['stages', 'tiles', 'list', 'map'], 'Escape cancels the move');
    await context.close();
  } finally {
    await browser.close();
  }
});

test('the collapsed column widens while the apps overlay is open so pins sit beside icons, on their right (GP-700)', async () => {
  const browser = await launch();
  try {
    const { context, page } = await openPage(browser, {});
    const measure = () => page.evaluate(() => {
      const sidebar = document.getElementById('mainSidebar');
      const link = document.querySelector('#sidebarMainLinks [data-tab="viewer"]');
      return {
        width: Math.round(sidebar.getBoundingClientRect().width),
        pinLeft: Math.round(link.querySelector('.fm-sidebar-app-pin').getBoundingClientRect().left),
        pinRight: Math.round(link.querySelector('.fm-sidebar-app-pin').getBoundingClientRect().right),
        iconLeft: Math.round(link.querySelector('.ic').getBoundingClientRect().left),
        iconRight: Math.round(link.querySelector('.ic').getBoundingClientRect().right)
      };
    });
    await page.addStyleTag({ content: '*,*:before,*:after{transition:none!important;animation:none!important}' });
    await page.evaluate(() => document.getElementById('mainSidebar').classList.add('sidebar-compact', 'sidebar-manual'));
    assert.equal((await measure()).width, 48);
    await page.evaluate(() => document.getElementById('mainSidebar').classList.add('sidebar-advanced-apps-open'));
    const open = await measure();
    assert.equal(open.width, 78);
    assert.ok(open.pinLeft >= open.iconRight, `pin (${open.pinLeft}) must not overlap the icon (${open.iconRight})`);
    assert.ok(open.pinRight <= open.width, `the pin stays inside the column (${JSON.stringify(open)})`);
    await page.evaluate(() => document.getElementById('mainSidebar').classList.remove('sidebar-manual'));
    assert.equal((await measure()).width, 250, 'an adaptive column still opens fully');
    await context.close();
    assert.match(indexStyles, /\.sidebar\{[^}]*transition:width \.2s/, 'the width change is animated');
  } finally {
    await browser.close();
  }
});
