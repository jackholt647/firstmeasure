// The Operations tab on a phone is its lists alone: no rail and no set of tabs (Measurements, Docs, Photos and Schedule
// are the project window's own tabs), the lists a carousel with a strip of their names. Desktop widths keep the rail
// and the lists side by side (no strip, no carousel).
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {chromium} from 'playwright-core';
const source = await readFile(new URL('../../libraries/apps/materials/project.js', import.meta.url), 'utf8');
const helper = await readFile(new URL('../../libraries/apps/materials/scope-of-work.js', import.meta.url), 'utf8');
const start = source.indexOf('  // Phones (the project window');
const end = source.indexOf('  // Taking work off a work order', start);
assert.ok(start > 0 && end > start, 'the phone block is found');
const block = source.slice(start, end);
const cssStart = source.indexOf('/* Phones: the Operations tab'), cssEnd = source.indexOf('\n    `;', cssStart);
assert.ok(cssStart > 0 && cssEnd > cssStart, 'the phone styles are found');
const phoneCss = source.slice(cssStart, cssEnd);
// The lists' own scrollers, as every width styles them: what they allow decides whether a sideways drag reaches the carousel.
const scrollerCss = ['.mt-resource-scroll{', '.mt-resource-column .mt-resource-scroll{', '.mt-req-tray{', '.mt-req-panel{', '.mt-req-panel-inner{', '.mt-req-scroll{'].map((rule) => {
  const at = source.indexOf(`      ${rule}`);
  assert.ok(at > 0, `${rule} is styled`);
  return source.slice(at, source.indexOf('}', at) + 1).trim();
}).join('\n');

const page = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0">
<div class="r-overlay materials-workspace"><div class="r-tab-layout" style="display:flex"><aside class="r-tab-sidebar mt-widget-sidebar" style="display:flex">rail</aside><button type="button" class="mt-scope-divider" style="width:6px"></button><div class="r-tab-main" style="flex:1;min-width:0">
<div class="mt-app" data-materials-root style="height:600px;display:flex;flex-direction:column"><main class="mt-main" style="flex:1;min-height:0;display:flex;flex-direction:column">
<div class="mt-material-scroll" data-mt-material-scroll style="flex:1;min-height:0"><div class="mt-material-grid" data-mt-material-grid style="display:flex;height:100%">
<section class="mt-resource-column" data-resource-type="material"><h3 class="mt-resource-heading"><input value="Materials"></h3><div class="mt-resource-scroll" style="height:300px;overflow:auto"><div style="height:1200px">rows</div></div></section>
<button type="button" class="mt-column-divider"></button>
<section class="mt-resource-column" data-resource-type="labor"><h3 class="mt-resource-heading"><span class="mt-column-title">Work order</span></h3></section>
<aside class="mt-req-tray" data-mt-req-tray><button class="mt-req-bar"></button><div class="mt-req-panel"><div class="mt-req-panel-inner"><header class="mt-req-title"><strong>Requirements</strong><span class="mt-req-badge is-open">3</span></header><div class="mt-req-scroll"><div style="height:1200px">requirement rows</div></div></div></div></aside>
</div></div></main></div>
</div></div></div>
<script>
  const state = { active: false }, rootWindow = window, draftText = (key, fallback) => fallback;
  const cleanText = (v) => String(v ?? '').trim(), escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  let project = 'p1';
  const orgId = () => 'org', projectId = () => project, materialRoot = () => document.querySelector('[data-materials-root]');
  const resourceCategories = () => [{ id: 'material', name: 'Materials', icon: 'fa-boxes-stacked', color: '#d92d20' }, { id: 'labor', name: 'Labor', icon: 'fa-helmet-safety', color: '#175cd3' }];
  const leftContentRoot = () => null, syncMaterialsGrid = () => false, scopeWorkspace = null;
  // GP-399: the list on screen drives the header (its title, Send, Download); here the header is not drawn.
  const phoneListKeys = new Map(), workOrderMerged = () => true, equipmentListed = () => false, syncResourceHeader = () => {}, closeColumnMenu = () => {};
  ${block.replace(/<\/script/g, '<\\/script')}
  const style = document.createElement('style'); style.textContent = ${JSON.stringify(`${scrollerCss}\n${phoneCss}`)}; document.head.append(style);
  window.t = { state, syncPhoneLists, goPhoneList, setProject: (id) => { project = id; } };
</script></body></html>`;

test('a phone shows the lists alone, as a carousel: one at a time, a strip of names, swipes and taps move between them', async () => {
  const server = createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(page); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true });
    const tab = await context.newPage();
    const errors = []; tab.on('pageerror', (error) => errors.push(error.message));
    await tab.goto(`http://127.0.0.1:${server.address().port}`);
    const current = () => tab.evaluate(() => document.querySelector('[data-mt-carousel-to][aria-current="true"]')?.textContent.trim());
    const view = await tab.evaluate(() => {
      t.syncPhoneLists();
      const items = [...document.querySelectorAll('[data-mt-phone-item]')], shown = (selector) => getComputedStyle(document.querySelector(selector)).display !== 'none';
      return { pills: [...document.querySelectorAll('[data-mt-carousel-to]')].map((pill) => pill.textContent.trim()), inert: items.map((el) => el.inert), widths: items.map((el) => Math.round(el.getBoundingClientRect().width)), grid: Math.round(document.querySelector('[data-mt-material-grid]').getBoundingClientRect().width), rail: shown('.r-tab-sidebar'), divider: shown('.mt-scope-divider'), main: Math.round(document.querySelector('.r-tab-main').getBoundingClientRect().width) };
    });
    assert.deepEqual(view.pills, ['Materials', 'Work order', 'Requirements3'], 'every list and the requirements are in the strip');
    assert.deepEqual(view.inert, [false, true, true], 'only the list on screen can take focus');
    assert.ok(view.widths.every((width) => width === view.grid), `each list fills the width: ${view.widths} of ${view.grid}`);
    assert.deepEqual([view.rail, view.divider, view.main], [false, false, 390], 'no rail: the lists fill the tab');
    // The strip starts at its first pill, with no half-screen inset. Pills that fit sit centred with no fade; pills that
    // don't start at the left edge and fade only on the side with more to scroll to.
    const stripAt = async (width) => {
      await tab.setViewportSize({ width, height: 700 });
      return tab.evaluate(() => {
        t.goPhoneList(document.querySelector('[data-materials-root]'), 0);
        const strip = document.querySelector('[data-mt-phone-strip]'), box = strip.getBoundingClientRect(), style = getComputedStyle(strip);
        const first = strip.firstElementChild.getBoundingClientRect(), last = strip.lastElementChild.getBoundingClientRect();
        return { scrolls: strip.scrollWidth > strip.clientWidth, before: Math.round(first.left - box.left), after: Math.round(box.right - last.right), faded: (style.maskImage || style.webkitMaskImage) !== 'none', fadeBefore: strip.classList.contains('is-more-before'), fadeAfter: strip.classList.contains('is-more-after') };
      });
    };
    const narrow = await stripAt(260);
    assert.ok(narrow.scrolls && narrow.before <= 12, `a crowded strip starts at its first pill: ${JSON.stringify(narrow)}`);
    assert.deepEqual([narrow.faded, narrow.fadeBefore, narrow.fadeAfter], [true, false, true], 'only the side with more fades');
    await tab.evaluate(() => t.goPhoneList(document.querySelector('[data-materials-root]'), 2)); await tab.waitForTimeout(450);
    const end = await tab.evaluate(() => { const strip = document.querySelector('[data-mt-phone-strip]'), box = strip.getBoundingClientRect(), last = strip.lastElementChild.getBoundingClientRect(); return { inView: last.right <= box.right + 1 && last.left >= box.left, fadeBefore: strip.classList.contains('is-more-before'), fadeAfter: strip.classList.contains('is-more-after') }; });
    assert.deepEqual(end, { inView: true, fadeBefore: true, fadeAfter: false }, 'the last pill scrolls fully into view');
    const roomy = await stripAt(700);
    assert.ok(!roomy.scrolls && !roomy.faded && Math.abs(roomy.before - roomy.after) <= 2, `pills that fit are centred, with no scroll or fade: ${JSON.stringify(roomy)}`);
    await tab.setViewportSize({ width: 390, height: 700 });
    await tab.evaluate(() => t.goPhoneList(document.querySelector('[data-materials-root]'), 0));
    // Tapping a name jumps to it.
    await tab.locator('[data-mt-carousel-to="2"]').click(); await tab.waitForTimeout(450);
    assert.equal(await current(), 'Requirements3');
    const offset = await tab.evaluate(() => Math.round(document.querySelector('[data-mt-req-tray]').getBoundingClientRect().left - document.querySelector('[data-mt-material-scroll]').getBoundingClientRect().left));
    assert.ok(Math.abs(offset) <= 12, `the requirements slide into view (${offset})`);
    // A sideways swipe rolls to the neighbour; an upward drag does not change list.
    const cdp = await context.newCDPSession(tab);
    const swipe = async (x0, y0, dx, dy) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
      for (let step = 1; step <= 10; step++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + dx * step / 10, y: y0 + dy * step / 10 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await tab.waitForTimeout(500);
    };
    // Swiping back from the requirements starts over their own scrolling list (FM-372: it used to start, then snap back).
    await swipe(120, 300, 200, 4);
    assert.equal(await current(), 'Work order', 'swiping right goes back one list');
    await swipe(300, 200, -200, 4);
    assert.equal(await current(), 'Requirements3', 'swiping left goes forward one list');
    await swipe(300, 200, -200, 4);
    assert.equal(await current(), 'Requirements3', 'the last list stays put');
    await tab.locator('[data-mt-carousel-to="0"]').click(); await tab.waitForTimeout(450);
    await swipe(200, 400, 3, -200);
    assert.equal(await current(), 'Materials', 'a vertical drag scrolls the list, it does not change list');
    // The list is remembered per project for the session.
    await tab.locator('[data-mt-carousel-to="1"]').click();
    const remembered = await tab.evaluate(() => { t.setProject('p2'); t.syncPhoneLists(); const other = document.querySelector('[data-mt-carousel-to][aria-current="true"]').textContent.trim(); t.setProject('p1'); t.syncPhoneLists(); return { other, back: document.querySelector('[data-mt-carousel-to][aria-current="true"]').textContent.trim() }; });
    assert.deepEqual(remembered, { other: 'Materials', back: 'Work order' });
    // At a desktop width nothing of this remains.
    await tab.setViewportSize({ width: 1200, height: 700 });
    const desktop = await tab.evaluate(() => { t.syncPhoneLists(); return { strip: !!document.querySelector('[data-mt-phone-strip]'), phone: document.querySelector('[data-materials-root]').classList.contains('mt-phone-lists'), inert: [...document.querySelectorAll('.mt-resource-column,[data-mt-req-tray]')].some((el) => el.inert || el.hasAttribute('aria-hidden')), transform: getComputedStyle(document.querySelector('[data-mt-material-grid]')).transform, rail: getComputedStyle(document.querySelector('.r-tab-sidebar')).display }; });
    assert.deepEqual(desktop, { strip: false, phone: false, inert: false, transform: 'none', rail: 'flex' });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.close(); }
});

// GP-437: a sideways drag that starts on a list row follows the finger to the next list. Each list scrolls up and down
// on its own, and a scroller turns sideways panning back on unless it says otherwise: the browser then took the gesture
// after two moves (pointercancel) and the list snapped back. While dragging, only the grid moves (its own translate): an
// inherited custom property on the root restyled every element in the lists on each move.
test('on a phone a sideways touch drag over a list row is never cancelled, moves only the grid, and switches the list', async () => {
  const server = createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(page); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true });
    const tab = await context.newPage();
    const errors = []; tab.on('pageerror', (error) => errors.push(error.message));
    await tab.goto(`http://127.0.0.1:${server.address().port}`);
    const row = await tab.evaluate(() => {
      t.syncPhoneLists();
      const root = document.querySelector('[data-materials-root]');
      window.seen = { move: 0, cancel: 0 };
      root.addEventListener('pointermove', () => { window.seen.move++; });
      root.addEventListener('pointercancel', () => { window.seen.cancel++; });
      const box = document.querySelector('[data-resource-type="material"] .mt-resource-scroll').getBoundingClientRect();
      return { x: Math.round(box.left + box.width * 0.8), y: Math.round(box.top + 60) };
    });
    const cdp = await context.newCDPSession(tab);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: row.x, y: row.y }] });
    for (let step = 1; step <= 20; step++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: row.x - 10 * step, y: row.y + (step % 3) }] });
    await tab.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const mid = await tab.evaluate(() => {
      const root = document.querySelector('[data-materials-root]'), grid = document.querySelector('[data-mt-material-grid]');
      return { ...window.seen, rootDrag: root.style.getPropertyValue('--mt-phone-drag'), translate: grid.style.translate, dragging: root.classList.contains('is-phone-dragging') };
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await tab.waitForTimeout(500);
    const after = await tab.evaluate(() => ({ ...window.seen, current: document.querySelector('[data-mt-carousel-to][aria-current="true"]')?.textContent.trim(), translate: document.querySelector('[data-mt-material-grid]').style.translate }));
    assert.equal(mid.cancel, 0, `the browser did not take the drag: ${JSON.stringify(mid)}`);
    assert.ok(mid.move >= 18, `every move reached the carousel: ${JSON.stringify(mid)}`);
    assert.ok(mid.dragging && /^-\d+(\.\d+)?px/.test(mid.translate), `the grid follows the finger with its own translate: ${JSON.stringify(mid)}`);
    assert.equal(mid.rootDrag, '', 'nothing is written on the root while dragging');
    assert.deepEqual([after.cancel, after.current, after.translate], [0, 'Work order', ''], 'letting go rolls on to the next list');
    // Materials draws no :has() rules: each one is re-checked on changes far from it, and the window's every element was an anchor.
    assert.doesNotMatch(source.slice(source.indexOf('  function css(){'), source.indexOf('\n  }\n', source.indexOf('  function css(){'))), /:has\(/, 'Materials CSS has no :has()');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.close(); }
});

// GP-414: a long list's Add button is pinned to the bottom of the column while the list runs on below it, and sits after
// its last row at the end, so it is always in reach and never covers a row.
test('on a phone a long list keeps its Add button pinned to the bottom of the column, after its last row at the end', async () => {
  const paneCss = source.match(/\.mt-list-pane-inner\{[^}]*\}/)?.[0];
  assert.ok(paneCss, 'the list pane is styled');
  const rows = Array.from({ length: 30 }, (_, i) => `<div class="row" style="height:40px">row ${i + 1}</div>`).join('');
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${scrollerCss}\n${paneCss}\n${phoneCss}</style></head><body style="margin:0">
<div class="mt-app mt-phone-lists" data-materials-root><section class="mt-resource-column" style="height:500px;display:flex;flex-direction:column"><div class="mt-resource-scroll">
<article class="mt-list-pane"><div class="mt-list-pane-inner"><header class="mt-list-head">List</header>${rows}<button type="button" class="mt-resource-add mt-list-add-item">+ Add material</button></div></article>
</div></section></div></body></html>`;
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const tab = await browser.newPage({ viewport: { width: 390, height: 700 } });
    await tab.setContent(html);
    const at = (where) => tab.evaluate((where) => {
      const scroller = document.querySelector('.mt-resource-scroll'), button = document.querySelector('.mt-list-add-item');
      scroller.scrollTop = where === 'top' ? 0 : scroller.scrollHeight;
      const box = scroller.getBoundingClientRect(), b = button.getBoundingClientRect(), last = [...document.querySelectorAll('.row')].pop().getBoundingClientRect();
      return { gap: Math.round(box.bottom - b.bottom), visible: b.top >= box.top && b.bottom <= box.bottom, hit: document.elementFromPoint(b.left + 10, b.top + b.height / 2) === button, afterLastRow: b.top >= last.bottom - 1 };
    }, where);
    const top = await at('top');
    assert.ok(top.visible && top.hit && top.gap <= 8 && !top.afterLastRow, `at the top the button is pinned to the bottom of the column: ${JSON.stringify(top)}`);
    const end = await at('end');
    assert.ok(end.visible && end.hit && end.afterLastRow, `at the end it sits after the last row: ${JSON.stringify(end)}`);
  } finally { await browser.close(); }
});

test('the rail has no Lists view: Measurements, Documents, Photos and Schedule (when scheduling is on)', async () => {
  const server = createServer((req, res) => { res.setHeader('Content-Type', req.url.includes('helper') ? 'text/javascript' : 'text/html'); res.end(req.url.includes('helper') ? helper : '<html><head></head><body><aside></aside></body></html>'); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const tab = await browser.newPage(); const errors = []; tab.on('pageerror', (error) => errors.push(error.message));
    await tab.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await tab.evaluate(async () => {
      const helper = await import('/helper.js'), root = document.querySelector('aside');
      window.FirstMateWidgets = { mount: () => ({ setVisible() {}, destroy() {} }) };
      const tabs = () => [...root.querySelectorAll('[data-scope-view]')].map((button) => button.dataset.scopeView);
      helper.mountSidebar(root, [], '', 'org:a', { scheduling: true, listsView: { label: 'Lists', phone: () => true, setVisible() {} } });
      const order = tabs(), lists = helper.showSidebarView(root, 'lists');
      helper.mountSidebar(root, [], '', 'org:a', { scheduling: false });
      return { order, lists, without: tabs() };
    });
    assert.deepEqual(result.order, ['roof', 'documents', 'aerial', 'schedule']);
    assert.equal(result.lists, false, 'there is no Lists view to show');
    assert.deepEqual(result.without, ['roof', 'documents', 'aerial']);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.close(); }
});

// The pieces of the Operations tab outside the phone block: on a phone the rail is never mounted, the lists' Schedule
// buttons go to the project window's Schedule tab, and coming back to the tab keeps the loaded lists.
test('on a phone the rail is not mounted, scheduling opens the Schedule tab, and a return does not reload the lists', () => {
  const renderLeft = source.slice(source.indexOf('  function renderLeft(){'), source.indexOf('  function renderRailState('));
  assert.ok(renderLeft.indexOf('if (phoneLayout())') > 0 && renderLeft.indexOf('if (phoneLayout())') < renderLeft.indexOf('mountSidebar('), 'renderLeft leaves the rail out on a phone before mounting it');
  const beside = source.slice(source.indexOf('  function showScheduleBesideLists(){'), source.indexOf('  function makeRoomForSchedule(){'));
  assert.match(beside, /if \(phoneLayout\(\)\) return;/);
  assert.doesNotMatch(source.replace(beside, ''), /showSidebarView\?\.\(leftContentRoot\(\), 'schedule'\)/, 'every Schedule button goes through showScheduleBesideLists');
  const setActive = source.slice(source.indexOf('  function setActive(active){'), source.indexOf('  function reset(){', source.indexOf('  function setActive(active){')));
  assert.match(setActive, /if \(listsLoadedHere\(\)\) void refreshWorkspace\(\);\s*else if \(!state\.loading\) loadData\(\);/);
  assert.doesNotMatch(source, /listsView/);
});

// FM-439: on a phone the workspace header fits one row: the projected total is just the figure, and Category, Schedule
// and Closeout are icons that keep their aria-label and tooltip. Desktop keeps every label. A scheduled job shows a
// calendar with a check, not a bare check.
test('on a phone the workspace header is the total and icons; desktop keeps the labels', async () => {
  const header = source.slice(source.indexOf('<header class="mt-workspace-header">'), source.indexOf('</header>`;', source.indexOf('<header class="mt-workspace-header">')));
  // GP-576: New category is a plus alone everywhere (its tooltip and aria-label name it).
  assert.match(header, /data-mt-new-category [^>]*aria-label="New category column"><i class="fas fa-plus" aria-hidden="true"><\/i><\/button>/, 'Category is a plus, with no label');
  const schedule = source.slice(source.indexOf('  function scheduleJobButton(){'), source.indexOf('  function startPlacing('));
  assert.match(schedule, /aria-label="\$\{done \? 'Scheduled' : 'Schedule this job'\}"/, 'the Schedule button names itself without its text');
  assert.match(schedule, /done \? 'fa-calendar-check'/, 'a scheduled job shows a calendar with a check');
  assert.doesNotMatch(schedule, /'fa-check'/);
  const rule = (prefix) => { const at = source.indexOf(`      ${prefix}`); assert.ok(at > 0, `${prefix} is styled`); return source.slice(at, source.indexOf('\n', at)).trim(); };
  const css = [rule('.mt-workspace-header{'), rule('.mt-projected-total{'), rule('.mt-workspace-actions .mt-schedule-job{'), rule('.mt-workspace-actions .mt-closeout{'), phoneCss].join('\n');
  const markup = (phone) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body style="margin:0"><div class="mt-app${phone ? ' mt-phone-lists' : ''}">
    <header class="mt-workspace-header"><div class="mt-projected-total"><span>Projected total</span><strong>$12,345.67</strong></div><div class="mt-collapsed-pills"></div><div class="mt-workspace-actions">
    <button type="button" data-mt-new-category aria-label="New category column"><i class="fas fa-plus" aria-hidden="true"></i></button>
    <button type="button" class="mt-schedule-job is-done" data-mt-schedule-job aria-label="Scheduled"><i class="fas fa-calendar-check" aria-hidden="true"></i><span>Scheduled</span></button>
    <button type="button" class="mt-closeout" data-mt-closeout aria-label="Close out project"><i class="fas fa-flag-checkered" aria-hidden="true"></i><span>Closeout</span></button>
    </div></header></div></body></html>`;
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const read = async (width, phone) => {
      const tab = await browser.newPage({ viewport: { width, height: 400 } });
      await tab.setContent(markup(phone));
      return tab.evaluate(() => {
        const shown = (el) => getComputedStyle(el).display !== 'none';
        return { label: shown(document.querySelector('.mt-projected-total span')), total: shown(document.querySelector('.mt-projected-total strong')), texts: [...document.querySelectorAll('.mt-workspace-actions button>span')].map(shown), widths: [...document.querySelectorAll('.mt-workspace-actions button')].map((b) => Math.round(b.getBoundingClientRect().width)) };
      });
    };
    const phone = await read(433, true);
    assert.deepEqual([phone.label, phone.total, phone.texts], [false, true, [false, false]], 'a phone shows the figure and the icons alone');
    assert.ok(phone.widths.every((width) => width <= 40), `the icon buttons are square: ${phone.widths}`);
    const desktop = await read(1200, false);
    assert.deepEqual([desktop.label, desktop.total, desktop.texts], [true, true, [true, true]], 'desktop keeps every label');
  } finally { await browser.close(); }
});

// GP-235: when the lists are narrow (Activity or the rail open beside them) the header's one row does not fit, and
// fitWorkspaceHeader makes it compact: the total is just its figure, the Labor setup tab and its Setup tag are icons,
// and Category, Schedule and Closeout are icons, each keeping its tooltip and aria-label. Wide, every label shows.
test('a header whose row does not fit turns compact: icons and the figure; wide it keeps every label', async () => {
  const rule = (prefix) => { const at = source.indexOf(`      ${prefix}`); assert.ok(at > 0, `${prefix} is styled`); return source.slice(at, source.indexOf('\n', at)).trim(); };
  const compactAt = source.indexOf('      /* GP-235:');
  assert.ok(compactAt > 0, 'the compact header styles are found');
  const compactCss = source.slice(compactAt, source.indexOf('\n', source.indexOf('.mt-workspace-header.is-compact .mt-projected-total{', compactAt)));
  const fitAt = source.indexOf('  function fitWorkspaceHeader(');
  assert.ok(fitAt > 0, 'fitWorkspaceHeader is found');
  const fit = source.slice(fitAt, source.indexOf('\n  }\n', fitAt) + 4);
  const header = source.slice(source.indexOf('<header class="mt-workspace-header">'), source.indexOf('</header>`;', source.indexOf('<header class="mt-workspace-header">')));
  assert.match(header, /class="mt-projected-total" data-fm-tooltip="Projected total: [^"]+"><span>Projected total<\/span>/, 'the total explains itself in a tooltip, not a title');
  assert.doesNotMatch(header, /mt-projected-total" title=/);
  const css = [rule('.mt-workspace-header{'), rule('.mt-icon-toggles{'), rule('.mt-workspace-header button{padding:4px 8px}'), rule('.mt-projected-total{'), rule('.mt-workspace-actions .mt-schedule-job{'), rule('.mt-workspace-actions .mt-closeout{'), compactCss].join('\n');
  const markup = `<!doctype html><html><head><style>${css}</style></head><body style="margin:0"><div class="mt-app" data-materials-root style="width:1000px">
    <header class="mt-workspace-header"><div class="mt-projected-total"><span>Projected total</span><strong>$12,345.67</strong></div><div class="mt-collapsed-pills">
    <button type="button" class="mt-setup-tab" data-mt-open-setup="labor" aria-label="Set up Labor"><i class="fas fa-helmet-safety"></i><span class="mt-setup-name"> Labor</span><span class="mt-setup-badge" aria-hidden="true"><i class="fas fa-screwdriver-wrench mt-setup-badge-icon"></i><span class="mt-setup-badge-text">Setup</span></span></button>
    <button type="button" data-mt-restore-type="equipment" aria-label="Show Equipment"><i class="fas fa-truck-pickup"></i><span class="mt-pill-name"> Equipment</span></button></div><div class="mt-workspace-actions">
    <button type="button" data-mt-new-category aria-label="New category column"><i class="fas fa-plus" aria-hidden="true"></i></button>
    <button type="button" class="mt-schedule-job" data-mt-schedule-job aria-label="Schedule this job"><i class="fas fa-calendar-days" aria-hidden="true"></i><span>Schedule</span></button>
    <button type="button" class="mt-closeout" data-mt-closeout aria-label="Close out project"><i class="fas fa-flag-checkered" aria-hidden="true"></i><span>Closeout</span></button>
    </div></header></div><script>const materialRoot = () => document.querySelector('[data-materials-root]');\n${fit}</script></body></html>`;
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const tab = await browser.newPage({ viewport: { width: 1200, height: 400 } });
    await tab.setContent(markup);
    const read = (width) => tab.evaluate((width) => {
      materialRoot().style.width = width + 'px';
      fitWorkspaceHeader();
      const header = document.querySelector('.mt-workspace-header'), shown = (el) => getComputedStyle(el).display !== 'none';
      return { compact: header.classList.contains('is-compact'), fits: header.scrollWidth <= header.clientWidth + 1, height: Math.round(header.getBoundingClientRect().height),
        label: shown(document.querySelector('.mt-projected-total span')), names: [...document.querySelectorAll('.mt-setup-name,.mt-pill-name,.mt-setup-badge-text,.mt-workspace-actions button>span')].map(shown),
        badgeIcon: shown(document.querySelector('.mt-setup-badge-icon')), widths: [...document.querySelectorAll('.mt-workspace-actions button,.mt-collapsed-pills button')].map((b) => Math.round(b.getBoundingClientRect().width)) };
    }, width);
    const wide = await read(1000);
    assert.deepEqual([wide.compact, wide.fits, wide.label, wide.badgeIcon], [false, true, true, false], 'a wide header keeps its labels and the Setup tag');
    assert.ok(wide.names.every(Boolean), `every name shows: ${wide.names}`);
    const narrow = await read(430);
    assert.deepEqual([narrow.compact, narrow.fits, narrow.label, narrow.badgeIcon], [true, true, false, true], 'a narrow header is compact and fits');
    assert.ok(narrow.names.every((name) => !name), `no names show: ${narrow.names}`);
    assert.ok(narrow.widths.every((width) => width <= 40), `the buttons are icons: ${narrow.widths}`);
    assert.ok(narrow.height <= wide.height + 2, `the header stays one row: ${narrow.height} vs ${wide.height}`);
    assert.equal((await read(1000)).compact, false, 'widening again brings the labels back');
  } finally { await browser.close(); }
});

// FM-436: on a phone the quick price book is a full-screen modal on a dimmed page, with a header of its title, list and
// two square buttons; typing a search refills it without reopening it, and Esc closes it, not the project window under it.
// Wider screens keep the panel floating over the lists.
test('on a phone the price book is a full-screen modal that Esc closes; desktop keeps the floating panel', async () => {
  const fn = (name) => { const at = source.indexOf(`  function ${name}(`); assert.ok(at > 0, `${name} is found`); return source.slice(at, source.indexOf('\n  }\n', at) + 4); };
  const modalAt = source.indexOf('  let pricebookModal = null;');
  assert.ok(modalAt > 0, 'the price book modal is found');
  const code = [fn('renderPricebookPanel'), fn('syncPricebookPanel'), source.slice(modalAt, source.indexOf('\n  }\n', modalAt) + 4)].join('\n');
  const rule = (prefix) => { const at = source.indexOf(`      ${prefix}`); assert.ok(at > 0, `${prefix} is styled`); return source.slice(at, source.indexOf('\n', at)).trim(); };
  const css = [rule('.mt-btn,.mt-icon-btn{'), rule('.mt-btn{padding'), rule('.mt-search{'), rule('.mt-pricebook-panel{'), rule('.mt-pricebook-head{'), rule('.mt-suggest-list{'), rule('.mt-suggest{'), rule('.mt-suggest strong{'), rule('@media (max-width:620px){.mt-top'), phoneCss].join('\n');
  const page = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body style="margin:0">
<div class="mt-app" data-materials-root style="container-type:inline-size;height:420px;margin-top:90px"><main class="mt-main" style="position:relative;height:100%"><button type="button" data-mt-open-pricebook data-mt-list-id="l1" aria-pressed="false">Price book</button></main></div>
<script>
  const rootWindow = window, state = { pricebookOpen: false, pricebookListId: 'l1', pricebookSearch: '', activeList: { id: 'l1', resource_type: 'material' } };
  const cleanText = (v) => String(v ?? '').trim(), escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const money = (v) => '$' + v, resourceType = (list) => list?.resource_type, materialListById = () => ({ title: 'Roof materials' }), materialRoot = () => document.querySelector('[data-materials-root]');
  const phoneLayout = () => matchMedia('(max-width:760px)').matches, pricesOn = () => true; // materials.prices on (GP-294)
  const items = [{ id: 'i1', name: 'Architectural Shingles', category: 'Shingles', unitPrice: 365, unit: 'sq' }, { id: 'i2', name: 'Ridge Cap', category: 'Shingles', unitPrice: 80, unit: 'bundle' }];
  const suggestedItems = () => items.filter((item) => item.name.toLowerCase().includes(state.pricebookSearch.toLowerCase()));
  const bindMain = (root) => {
    root.querySelector('[data-mt-close-pricebook]')?.addEventListener('click', () => { state.pricebookOpen = false; syncPricebookPanel(); });
    root.querySelector('[data-mt-pricebook-search]')?.addEventListener('input', (event) => { state.pricebookSearch = event.target.value; syncPricebookPanel(); });
  };
  // The portal's modal stack, as core.js runs it: Esc closes the top entry, or else the project window.
  const stack = []; window.projectClosed = false;
  window.Portal = { modals: { register: (el, options) => { const entry = { el, options }; stack.push(entry); return { el, unregister: () => { const i = stack.indexOf(entry); if (i >= 0) stack.splice(i, 1); } }; } } };
  document.addEventListener('keydown', (event) => { if (event.key !== 'Escape') return; const entry = stack.pop(); if (entry) entry.options.onClose('escape'); else window.projectClosed = true; event.preventDefault(); }, true);
  ${code.replace(/<\/script/g, '<\\/script')}
  window.t = { state, open: () => { state.pricebookOpen = true; syncPricebookPanel(); }, stack };
</script></body></html>`;
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    // Reduced motion: the sheet is measured where it lands, not while it slides in.
    const tab = await browser.newPage({ viewport: { width: 433, height: 582 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
    const errors = []; tab.on('pageerror', (error) => errors.push(error.message));
    await tab.setContent(page);
    const read = () => tab.evaluate(() => {
      const panel = document.querySelector('[data-mt-pricebook-panel]');
      if (!panel) return null;
      const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); };
      return { tag: panel.tagName, modal: panel.matches(':modal'), box: box(panel), backdrop: getComputedStyle(panel, '::backdrop').backgroundColor, title: panel.querySelector('.mt-pricebook-title').textContent.trim(), tools: [...panel.querySelectorAll('.mt-pricebook-tools .mt-icon-btn')].map(box), head: box(panel.querySelector('.mt-pricebook-head')), rows: panel.querySelectorAll('.mt-suggest').length, focus: document.activeElement?.matches('[data-mt-pricebook-search]'), pressed: document.querySelector('[data-mt-open-pricebook]').getAttribute('aria-pressed') };
    });
    await tab.evaluate(() => t.open());
    const phone = await read();
    assert.deepEqual([phone.tag, phone.modal, phone.box], ['DIALOG', true, [0, 0, 433, 582]], `a phone opens a full-screen modal: ${JSON.stringify(phone)}`);
    assert.equal(phone.backdrop, 'rgba(15, 23, 42, 0.48)', 'the page behind is dimmed');
    assert.equal(phone.title, 'Price BookRoof materials', 'the header names the price book and the list');
    assert.ok(phone.tools.every(([, top, width, height]) => width <= 44 && height <= 44 && top >= phone.head[1] && top + height <= phone.head[1] + phone.head[3]), `the header's buttons are square and in the header: ${JSON.stringify(phone.tools)}`);
    assert.equal(phone.pressed, 'true');
    const panel = await tab.$('[data-mt-pricebook-panel]');
    await tab.locator('[data-mt-pricebook-search]').tap();
    await tab.keyboard.type('ridge');
    const searched = await read();
    assert.ok(await panel.evaluate((el) => el.isConnected && el.open), 'a search refills the same modal');
    assert.deepEqual([searched.modal, searched.rows, searched.focus], [true, 1, true]);
    await tab.keyboard.press('Escape');
    assert.deepEqual(await tab.evaluate(() => ({ panel: !!document.querySelector('[data-mt-pricebook-panel]'), open: t.state.pricebookOpen, project: window.projectClosed, stack: t.stack.length, pressed: document.querySelector('[data-mt-open-pricebook]').getAttribute('aria-pressed') })), { panel: false, open: false, project: false, stack: 0, pressed: 'false' }, 'Esc closes the price book and leaves the project window open');
    await tab.evaluate(() => t.open());
    await tab.locator('[data-mt-close-pricebook]').tap();
    assert.deepEqual(await tab.evaluate(() => ({ panel: !!document.querySelector('[data-mt-pricebook-panel]'), stack: t.stack.length })), { panel: false, stack: 0 }, 'Close takes it off the modal stack');
    await tab.setViewportSize({ width: 1200, height: 700 });
    await tab.evaluate(() => t.open());
    const desktop = await read();
    assert.ok(desktop.tag === 'DIV' && !desktop.modal && desktop.box[2] <= 392, `desktop keeps the floating panel: ${JSON.stringify(desktop)}`);
    assert.equal(await tab.evaluate(() => t.stack.length), 0, 'the floating panel is not a modal');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// GP-449: a phone swipe changes the header's parts (New sublist names the list on screen). The slot stays mounted and
// takes them with update(); mounting it again cost a full fit and its build on every swipe.
test('the Operations header keeps its slot across changes and updates it; a changed part redraws', () => {
  const sync = source.slice(source.indexOf('  function syncResourceHeader(){'), source.indexOf('  function columnWeights(){'));
  assert.match(sync, /keepSlot=!!slot&&!!actions&&state\.operationsSlot\?\.element===slot/, 'any mounted slot is kept');
  assert.doesNotMatch(sync, /keepSlot=[^;]*operationsPartsKey/, 'the parts changing is no reason to mount again');
  assert.match(sync, /state\.operationsSlot\.update\(/);
  assert.match(source, /function operationsPartState\(id\)\{\s*const html = cleanText\(state\.operationsParts\?\.\[id\]\);\s*return html \? \{ part: html \} : \{ hidden: true \};/, 'a part\'s markup is in its handler state, so the kept slot redraws it when it changes');
  assert.doesNotMatch(source, /state: \(\) => \(operationsPart\(id\) \? \{\} : \{ hidden: true \}\)/);
  const toggles = source.slice(source.indexOf("slots.control('materials.icon_toggles'"), source.indexOf('  /** Puts the slot over the actions row'));
  assert.doesNotMatch(toggles, /update: \(\) => \{\}/, 'the units toggles take their new markup in place');
});

// GP-449: the Requirements skeleton shimmers only where it is seen: not in a collapsed tray, not off screen in the
// phone carousel, not in a project tab that is not shown.
test('the Requirements skeleton shimmers only while it is seen', async () => {
  const line = (needle) => { const at = source.indexOf(needle); assert.ok(at > 0, needle); return source.slice(source.lastIndexOf('\n', at) + 1, source.indexOf('\n', at)); };
  const css = [line('.mt-req-skeleton{'), line('.mt-req-tray:not(.is-open) .mt-req-skeleton span'), line('@keyframes mt-shimmer')].join('\n');
  const request = await readFile(new URL('../../libraries/apps/project-request/app.js', import.meta.url), 'utf8');
  const panelCss = request.slice(request.lastIndexOf('\n', request.indexOf('.r-preview-panel:not(.active) :is(')) + 1, request.indexOf('\n', request.indexOf('.r-preview-panel:not(.active) :is(')));
  const tray = (cls, attrs = '') => `<aside class="mt-req-tray ${cls}" ${attrs}><div class="mt-req-skeleton"><span></span><span></span><span></span></div></aside>`;
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const tab = await browser.newPage();
    await tab.setContent(`<style>${css}\n${panelCss}</style>
      <div id="collapsed">${tray('')}</div><div id="open">${tray('is-open')}</div>
      <div class="mt-phone-lists"><div id="phone-shown">${tray('')}</div><div id="phone-off">${tray('', 'inert')}</div></div>
      <div class="r-preview-panel"><div id="other-tab">${tray('is-open')}</div></div><div class="r-preview-panel active"><div id="this-tab">${tray('is-open')}</div></div>`);
    const states = await tab.evaluate(() => Object.fromEntries([...document.querySelectorAll('[id]')].map((el) => [el.id, [...new Set(el.querySelector('span').getAnimations().map((a) => a.playState))].join()])));
    assert.deepEqual(states, { collapsed: 'paused', open: 'running', 'phone-shown': 'running', 'phone-off': 'paused', 'other-tab': 'paused', 'this-tab': 'running' });
  } finally { await browser.close(); }
});
