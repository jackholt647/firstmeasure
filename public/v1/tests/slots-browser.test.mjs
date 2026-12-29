// AppSlots in a browser (docs/architecture/slots.md, "The browser library"): mount, dispatch to handlers, handler
// state, redraw by item id keeps focus, fitting by the slot's own width (labels, icons, More), menus by keyboard,
// an overlay arriving on the platform event stream redraws in place, an unknown handler's item is not drawn, the edit
// mode registration contract, and every declared handler registered by its bundle.
//
// Run: node --import tsx --test tests/slots-browser.test.mjs   (in public/v1)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { SLOT_HANDLERS, SLOT_CONTROLS, SLOT_SOURCES } from '../platform/slots/handlers.ts';

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const libraries = await Promise.all(['libraries/conditions/conditions.js', 'libraries/app-runtime/slot-resolve.js', 'libraries/app-runtime/app-slots.js']
  .map((file) => readFile(path.join(publicDir, file), 'utf8')));

const declaration = {
  id: 'demo.toolbar.end', style: 'section_toolbar', side: 'end', app: 'portal.demo', label: { key: 'demo.toolbar', fallback: 'Demo actions' },
  context: ['project'], context_fields: { 'project.labor_line_count': { type: 'number', label: { key: 'demo.l', fallback: 'Lines' } } },
  groups: [{ id: 'actions', overlay_add: true }, { id: 'settings', overlay_add: false }], accepts: ['button', 'segmented', 'menu', 'search', 'control'], overflow: 'more_menu', overlay: 'organization'
};
const defaults = [
  { id: 'regenerate', kind: 'button', group: 'actions', priority: 100, label: 'Regenerate everything', icon: 'fa-rotate', action: { type: 'handler', id: 'demo.regenerate' } },
  { id: 'order', kind: 'button', group: 'actions', priority: 200, label: 'Order materials', icon: 'fa-truck', emphasis: 'primary', action: { type: 'handler', id: 'demo.order' } },
  { id: 'export', kind: 'menu', group: 'actions', priority: 300, label: 'Export', icon: 'fa-file-export', items: [
    { id: 'pdf', kind: 'button', label: 'PDF', action: { type: 'handler', id: 'demo.export' } },
    { id: 'csv', kind: 'button', label: 'CSV', action: { type: 'handler', id: 'demo.export' } },
    { id: 'xlsx', kind: 'button', label: 'Spreadsheet', action: { type: 'handler', id: 'demo.export' } }
  ] },
  { id: 'closeout', kind: 'button', group: 'actions', priority: 900, label: 'Closeout', icon: 'fa-flag-checkered', action: { type: 'handler', id: 'demo.closeout' },
    when: { match: 'all', rules: [{ field: 'project.labor_line_count', operator: 'greater_than', value: 0 }] } },
  { id: 'ghost', kind: 'button', group: 'actions', priority: 950, label: 'Ghost', action: { type: 'handler', id: 'demo.not_registered' } },
  { id: 'settings', kind: 'button', group: 'settings', priority: 1000, label: 'Settings', icon: 'fa-gear', action: { type: 'handler', id: 'demo.settings' } }
];

async function page(){
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
  const tab = await context.newPage();
  const errors = [];
  tab.on('pageerror', (error) => errors.push(error.message));
  await tab.setContent('<!doctype html><style>body{font:14px Arial;margin:20px}#host{display:flex;width:900px;border:1px dashed #ccc}</style><div id="host"></div>');
  await tab.evaluate(() => {
    window.__APP = { userOrgId: 'org_demo' };
    window.clicks = [];
    window.registeredEditables = [];
    // The edit mode registry's contract (docs/architecture/edit-mode.md), as a stub.
    window.FirstMateEditables = { active: false, listeners: [], register(el, spec){ window.registeredEditables.push({ el, spec }); return { changed(){ window.editableChanged = (window.editableChanged || 0) + 1; }, unregister(){} }; },
      on(name, fn){ this.listeners.push(fn); return () => {}; }, draftFor(){ return window.draft || null; } };
    // The platform event stream: a subscription the test can fire.
    window.PlatformRealtime = { subscribe(org, prefix, fn){ window.fireSlotsEvent = fn; return () => {}; } };
    window.slotAnswers = [];
    window.PlatformAPI = { request: async () => window.slotAnswers.shift() };
  });
  return { browser, tab, errors };
}
async function boot(tab, overlays = {}){
  await tab.evaluate(({ declaration, defaults, overlays }) => { window.slotAnswers.push({ declarations: [declaration], defaults: { [declaration.id]: defaults }, library: {}, overlays, version: '1' }); }, { declaration, defaults, overlays });
  for (const content of libraries) await tab.addScriptTag({ content });
  await tab.evaluate(async () => {
    await window.AppSlots.ready;
    let lines = 0;
    window.setLines = (n) => { lines = n; window.slot.update({ project: { labor_line_count: n } }); };
    window.AppSlots.handler('demo.regenerate', { run: () => window.clicks.push('regenerate'), state: () => ({ busy: false }) });
    window.AppSlots.handler('demo.order', { run: () => window.clicks.push('order'), state: () => ({ disabled: window.orderDisabled === true, tooltip: window.orderDisabled ? 'No supplier yet' : undefined }) });
    window.AppSlots.handler('demo.export', { run: (ctx, item) => window.clicks.push(`export:${item.id}`) });
    window.AppSlots.handler('demo.closeout', { run: (ctx) => window.clicks.push(`closeout:${ctx.project.labor_line_count}`), attributes: () => ({ 'data-mt-closeout': '' }) });
    window.AppSlots.handler('demo.settings', { run: () => window.clicks.push('settings') });
    window.slot = window.AppSlots.mount(document.getElementById('host'), 'demo.toolbar.end', { context: { project: { labor_line_count: lines } } });
  });
}
const order = (tab) => tab.evaluate(() => [...document.querySelector('app-slot').children].filter((el) => !el.hidden).map((el) => el.dataset.fmSlotItem || (el.classList.contains('fm-slot-more') ? 'more' : '?')));

test('mount, conditions, dispatch, handler state, and Settings last', async () => {
  const { browser, tab, errors } = await page();
  try {
    await boot(tab);
    assert.deepEqual(await order(tab), ['regenerate', 'order', 'export', 'settings'], 'closeout hidden by its condition; the unregistered handler is not drawn');
    await tab.evaluate(() => window.setLines(3));
    assert.deepEqual(await order(tab), ['regenerate', 'order', 'export', 'closeout', 'settings']);
    assert.equal(await tab.getAttribute('[data-slot-item=closeout]', 'data-mt-closeout'), '', 'attributes() keeps today\'s hooks');
    await tab.click('[data-slot-item=closeout]');
    await tab.click('[data-slot-item=settings]');
    await tab.evaluate(() => { window.orderDisabled = true; window.slot.refresh(); });
    assert.equal(await tab.getAttribute('[data-slot-item=order]', 'aria-disabled'), 'true');
    assert.equal(await tab.getAttribute('[data-slot-item=order]', 'data-fm-tooltip'), 'No supplier yet');
    await tab.click('[data-slot-item=order]', { force: true });
    assert.deepEqual(await tab.evaluate(() => window.clicks), ['closeout:3', 'settings'], 'a disabled item does nothing');
    assert.equal(await tab.getAttribute('app-slot', 'role'), 'group');
    assert.equal(await tab.getAttribute('app-slot', 'aria-label'), 'Demo actions');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// GP-449: an app whose buttons change with what is on screen (Operations on a phone, per swipe) keeps its slot and
// calls update(): a slot mounted again starts with a full fit; a kept one redraws only the item whose state changed.
test('update() on a kept slot redraws only the item whose handler state changed; the slot and its other elements stay', async () => {
  const { browser, tab, errors } = await page();
  try {
    await boot(tab);
    await tab.evaluate(() => {
      window.part = 'a';
      window.AppSlots.handler('demo.order', { run: () => {}, state: () => ({ part: window.part }), content: () => `<span>Order ${window.part}</span>` });
      window.slot.update({});
      window.before = { host: document.querySelector('app-slot'), instance: document.querySelector('app-slot').__appSlot, regenerate: document.querySelector('[data-slot-item=regenerate]'), order: document.querySelector('[data-slot-item=order]') };
      window.part = 'b';
      window.slot.update({ project: { labor_line_count: 0 } });
    });
    const after = await tab.evaluate(() => {
      const host = document.querySelector('app-slot');
      return { host: host === window.before.host, instance: host.__appSlot === window.before.instance, regenerate: document.querySelector('[data-slot-item=regenerate]') === window.before.regenerate,
        order: document.querySelector('[data-slot-item=order]') === window.before.order, text: document.querySelector('[data-slot-item=order]').textContent.trim() };
    });
    assert.deepEqual(after, { host: true, instance: true, regenerate: true, order: false, text: 'Order b' });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('redraw by item id keeps the focused element; a menu works by keyboard', async () => {
  const { browser, tab } = await page();
  try {
    await boot(tab);
    await tab.focus('[data-slot-item=regenerate]');
    const before = await tab.evaluate(() => { window.kept = document.activeElement; return true; });
    assert.ok(before);
    await tab.evaluate(() => window.setLines(5));
    assert.equal(await tab.evaluate(() => document.activeElement === window.kept), true, 'unchanged item keeps its element and focus');
    await tab.focus('[data-slot-item=export]');
    await tab.keyboard.press('ArrowDown');
    assert.equal(await tab.getAttribute('[data-slot-item=export]', 'aria-expanded'), 'true');
    assert.equal(await tab.evaluate(() => document.activeElement.dataset.slotMenuitem), 'pdf');
    await tab.keyboard.press('End');
    assert.equal(await tab.evaluate(() => document.activeElement.dataset.slotMenuitem), 'xlsx');
    await tab.keyboard.press('c');
    assert.equal(await tab.evaluate(() => document.activeElement.dataset.slotMenuitem), 'csv', 'type-ahead');
    // The portal's modal stack listens like this: Escape with a menu open must not reach the window the slot is in.
    await tab.evaluate(() => { window.windowCloses = 0; document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !event.defaultPrevented) window.windowCloses += 1; }, true); });
    await tab.keyboard.press('Escape');
    assert.equal(await tab.evaluate(() => window.windowCloses), 0, 'Escape closes the menu, not what is behind it');
    assert.equal(await tab.evaluate(() => document.activeElement.dataset.slotItem), 'export', 'Escape returns focus to the button');
    await tab.keyboard.press('Escape');
    assert.equal(await tab.evaluate(() => window.windowCloses), 1, 'with nothing open, Escape is the window\'s again');
    await tab.click('[data-slot-item=export]');
    await tab.click('[data-slot-menuitem=csv]');
    assert.deepEqual(await tab.evaluate(() => window.clicks), ['export:csv']);
  } finally { await browser.close(); }
});

test('fitting follows the slot\'s own width: labels, then icons, then More (never Settings, primary items)', async () => {
  const { browser, tab } = await page();
  try {
    await boot(tab);
    await tab.evaluate(() => window.setLines(1));
    // A ResizeObserver schedules the fit for the next frame: wait for the state, then read it.
    const fit = async (expected) => { await tab.waitForFunction((value) => !value || document.querySelector('app-slot').dataset.fit === value, expected, { timeout: 3000 }).catch(() => {}); await tab.waitForTimeout(50); return tab.evaluate(() => document.querySelector('app-slot').dataset.fit); };
    assert.equal(await fit('full'), 'full');
    await tab.evaluate(() => { document.getElementById('host').style.width = '400px'; });
    assert.equal(await fit('icons'), 'icons');
    assert.equal(await tab.getAttribute('[data-slot-item=regenerate]', 'data-fm-tooltip'), 'Regenerate everything', 'icon-only items name themselves');
    await tab.evaluate(() => { document.getElementById('host').style.width = '210px'; });
    await tab.waitForSelector('.fm-slot-more');
    await fit();
    const shown = await order(tab);
    assert.ok(shown.includes('more') && shown.at(-1) === 'settings' && shown.includes('order'), JSON.stringify(shown));
    await tab.click('[data-slot-more]');
    assert.ok(await tab.locator('[data-slot-menuitem]').count() >= 1);
    await tab.evaluate(() => { document.getElementById('host').style.width = '900px'; });
    assert.equal(await fit('full'), 'full');
    assert.deepEqual(await order(tab), ['regenerate', 'order', 'export', 'closeout', 'settings']);
  } finally { await browser.close(); }
});

// GP-439: a fit measured once per item, and fitted again after its own resize, cost a phone ~300 ms per swipe.
test('a fit measures in a few layouts whatever the number of items; a redraw or its own resize that changed nothing writes nothing', async () => {
  const { browser, tab, errors } = await page();
  try {
    const many = Array.from({ length: 14 }, (_, index) => ({ id: `extra_${index}`, kind: 'button', group: 'actions', priority: 400 + index, label: `Extra action ${index}`, icon: 'fa-star', action: { type: 'handler', id: 'demo.regenerate' } }));
    await tab.evaluate(({ declaration, defaults }) => { window.slotAnswers.push({ declarations: [declaration], defaults: { [declaration.id]: defaults }, library: {}, overlays: {}, version: '1' }); }, { declaration, defaults: [...defaults, ...many] });
    await tab.evaluate(() => { document.getElementById('host').style.width = '420px'; });
    for (const content of libraries) await tab.addScriptTag({ content });
    await tab.evaluate(async () => {
      await window.AppSlots.ready;
      for (const id of ['demo.regenerate', 'demo.order', 'demo.export', 'demo.closeout', 'demo.settings']) window.AppSlots.handler(id, { run(){} });
      window.slot = window.AppSlots.mount(document.getElementById('host'), 'demo.toolbar.end', { context: { project: { labor_line_count: 1 } } });
      const slot = window.slot.element.__appSlot, pass = Object.getPrototypeOf(slot).fitPass;
      window.passes = 0;
      Object.getPrototypeOf(slot).fitPass = function(room){ window.passes++; return pass.call(this, room); };
      window.writes = [];
      new MutationObserver((records) => window.writes.push(...records.map((record) => `${record.type}:${record.attributeName || ''}`))).observe(window.slot.element, { subtree: true, childList: true, attributes: true });
      window.frames = (n = 4) => new Promise((resolve) => { const step = () => (n-- ? requestAnimationFrame(step) : resolve()); step(); });
    });
    await tab.evaluate(() => window.frames(6));
    assert.ok(await tab.$('.fm-slot-more'), 'the row overflows into More');
    const cdp = await tab.context().newCDPSession(tab);
    await cdp.send('Performance.enable');
    const layouts = async () => (await cdp.send('Performance.getMetrics')).metrics.find((metric) => metric.name === 'LayoutCount').value;
    // A width change: one fit, a fixed few layouts (it was one per item), and no fit again after its own resize.
    await tab.evaluate(() => { window.passes = 0; window.writes = []; });
    const before = await layouts();
    await tab.evaluate(() => { document.getElementById('host').style.width = '300px'; window.slot.element.__appSlot.fit(); });
    const forced = (await layouts()) - before;
    // Reading the room, the row at labels, at icons and with More, and confirming the count: 7 whatever the items (20 here before GP-439).
    assert.ok(forced <= 8, `one fit forced ${forced} layouts`);
    await tab.evaluate(() => window.frames(6));
    assert.equal(await tab.evaluate(() => window.passes), 1, 'its own resize does not fit again');
    assert.ok(await tab.evaluate(() => window.writes.length) > 0);
    // A redraw that kept every element, and a resize back to the same width: nothing is written.
    await tab.evaluate(() => { window.passes = 0; window.writes = []; window.slot.refresh(); });
    await tab.evaluate(() => window.frames(6));
    assert.deepEqual(await tab.evaluate(() => [window.passes, window.writes]), [0, []]);
    // The same result as fitting from scratch: More before Settings, with the overflowed items in the slot's order.
    const shown = await order(tab);
    assert.equal(shown.at(-1), 'settings');
    assert.equal(shown.at(-2), 'more');
    const [listed, slotOrder] = await tab.evaluate(() => { const slot = window.slot.element.__appSlot; return [slot.overflowed.map((item) => item.id), slot.items.map((item) => item.id)]; });
    assert.ok(listed.length > 1);
    assert.deepEqual(listed, slotOrder.filter((id) => listed.includes(id)));
    // Focus on an item the next fit moves into More goes to More.
    await tab.evaluate(() => { document.getElementById('host').style.width = '900px'; });
    await tab.evaluate(() => window.frames(6));
    const focused = await tab.evaluate(() => { const button = [...document.querySelectorAll('[data-slot-item^="extra_"]')].find((node) => !node.closest('[data-fm-slot-item]').hidden); button.focus(); return button.dataset.slotItem; });
    await tab.evaluate(() => { document.getElementById('host').style.width = '200px'; });
    await tab.evaluate(() => window.frames(6));
    assert.equal(await tab.evaluate((id) => document.querySelector(`[data-fm-slot-item="${id}"]`).hidden, focused), true);
    assert.equal(await tab.evaluate(() => document.activeElement?.hasAttribute('data-slot-more')), true, 'focus moves to More');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('an overlay saved elsewhere redraws the slot in place; a draft previews; the edit mode can describe it', async () => {
  const { browser, tab } = await page();
  try {
    await boot(tab);
    await tab.evaluate(() => { window.notReloaded = true; });
    await tab.evaluate(({ declaration, defaults }) => { window.slotAnswers.push({ declarations: [declaration], defaults: { [declaration.id]: defaults }, library: {},
      overlays: { [declaration.id]: { added: [{ id: 'org:walk', kind: 'button', label: 'Final walkthrough', action: { type: 'route', route: { url: 'https://example.com' } } }], changes: { regenerate: { hidden: true }, settings: { priority: 1 } } } }, version: '2' }); }, { declaration, defaults });
    await tab.evaluate(() => window.fireSlotsEvent({ topic: 'platform.slots.updated' }));
    await tab.waitForFunction(() => window.AppSlots.version === '2');
    assert.deepEqual(await order(tab), ['order', 'export', 'org:walk', 'settings'], 'added before Settings; Settings cannot move');
    assert.equal(await tab.evaluate(() => window.notReloaded), true);
    const registered = await tab.evaluate(() => window.registeredEditables.map(({ el, spec }) => [el.dataset.slot, spec.kind, spec.target, spec.label]));
    assert.deepEqual(registered, [['demo.toolbar.end', 'slot', 'slot:demo.toolbar.end', ['demo.toolbar', 'Demo actions']]]);
    assert.equal(await tab.getAttribute('app-slot', 'data-fm-editable'), 'slot:demo.toolbar.end');
    const described = await tab.evaluate(() => window.registeredEditables[0].spec.describe());
    assert.equal(described.slot_id, 'demo.toolbar.end');
    assert.equal(described.layout, 'toolbar');
    assert.deepEqual(described.items.find((item) => item.id === 'regenerate'), { ...described.items.find((item) => item.id === 'regenerate'), hidden: true, origin: 'library' });
    await tab.evaluate(() => window.registeredEditables[0].spec.preview({ changes: { order: { label: 'Buy' } } }));
    assert.equal(await tab.getAttribute('[data-slot-item=order]', 'aria-label'), 'Buy');
    assert.ok(await tab.evaluate(() => window.editableChanged > 0));
  } finally { await browser.close(); }
});

test('an item its own app hides is not drawn, in edit mode either (GP-333); an item the organization hid is drawn there, faded', async () => {
  const { browser, tab } = await page();
  try {
    await boot(tab, { [declaration.id]: { changes: { regenerate: { hidden: true } } } });
    // As Operations' Reserve Equipment with Equipment off: the app hides it and has nothing of its own to draw.
    await tab.evaluate(() => { window.AppSlots.handler('demo.order', { run: () => {}, state: () => ({ hidden: true }), content: () => '' }); window.slot.update({}); });
    assert.ok(!(await order(tab)).includes('order'), 'not drawn outside edit mode');
    await tab.evaluate(() => { window.FirstMateEditables.active = true; for (const fn of window.FirstMateEditables.listeners) fn({ type: 'change', active: true }); });
    await tab.waitForFunction(() => !!document.querySelector('[data-fm-slot-item="regenerate"]'));
    assert.equal(await tab.$('[data-fm-slot-item="order"]'), null, 'not drawn in edit mode: Show could not bring it back');
    const faded = await tab.$eval('[data-fm-slot-item="regenerate"]', (el) => ({ hidden: el.hasAttribute('data-slot-hidden'), opacity: getComputedStyle(el).opacity }));
    assert.deepEqual(faded, { hidden: true, opacity: '0.4' }, 'hidden by the overlay: drawn faded in edit mode');
  } finally { await browser.close(); }
});

test('every declared handler, control and source is registered by the bundle that declares it', async () => {
  // Bundles register handlers when their slot mounts; tests/slots-migration-<app>-browser.test.mjs mounts each migrated
  // slot and checks its bundle's registrations. Here: every declaration names an existing bundle that registers it.
  for (const entry of [...SLOT_HANDLERS, ...SLOT_CONTROLS, ...SLOT_SOURCES]) {
    const source = await readFile(path.join(publicDir, entry.bundle), 'utf8');
    assert.ok(source.includes(`'${entry.id}'`) || source.includes(`"${entry.id}"`), `${entry.bundle} registers ${entry.id}`);
  }
});

test('the new kinds draw and dispatch (filter chips with counts, select, date range, toggle, status, popover); sources join and redraw; presentation follows the slot width; the style look reaches the CSS', async () => {
  const { browser, tab, errors } = await page();
  try {
    const fill = (bg, fg, border) => ({ bg, fg, border });
    const kindsDeclaration = { ...declaration, id: 'demo.kinds.end', accepts: ['button', 'filter', 'select', 'date_range', 'toggle', 'status', 'popover', 'control'], sources: ['demo.extra'],
      look: { height: 30, radius: 6, font_size: 11, font_weight: 800, padding_x: 9, border_width: 1, gap: 5, icon_size: 12, label: 'both', divider: false, badge: 'count', phone: 'scroll',
        fills: { default: fill('#fff', '#333', '#ccc'), primary: fill('#d93025', '#fff', '#d93025'), quiet: fill('transparent', '#666', 'transparent'), danger: fill('#fff', '#b42318', '#fda29b'), active: fill('#fee', '#d93025', '#ccc'), done: fill('#ecfdf3', '#079455', '#abefc6') } } };
    const value = { type: 'handler', id: 'demo.value' };
    const items = [
      { id: 'status', kind: 'filter', group: 'actions', priority: 100, label: 'Status', action: value, options: [{ id: 'open', label: 'Open' }, { id: 'won', label: 'Won' }] },
      { id: 'sort', kind: 'select', group: 'actions', priority: 200, label: 'Sort', action: value, options: [{ id: 'name', label: 'Name' }, { id: 'recent', label: 'Recent' }] },
      { id: 'dates', kind: 'date_range', group: 'actions', priority: 300, label: 'Dates', action: value },
      { id: 'live', kind: 'toggle', group: 'actions', priority: 400, label: 'Live', icon: 'fa-bolt', action: value },
      { id: 'saved', kind: 'status', group: 'actions', priority: 500, label: 'Saved', handler_state: 'demo.value' },
      { id: 'display', kind: 'popover', group: 'actions', priority: 600, label: 'Display', icon: 'fa-sliders', action: { type: 'handler', id: 'demo.panel' }, presentation: [{ below: 700, show: 'icon' }] },
      { id: 'settings', kind: 'button', group: 'settings', priority: 1000, label: 'Settings', action: { type: 'handler', id: 'demo.settings' } }
    ];
    await tab.evaluate(({ declaration, defaults }) => { window.slotAnswers.push({ declarations: [declaration], defaults: { [declaration.id]: defaults }, library: {}, overlays: {}, version: '1' }); }, { declaration: kindsDeclaration, defaults: items });
    for (const content of libraries) await tab.addScriptTag({ content });
    await tab.evaluate(async () => {
      await window.AppSlots.ready;
      window.values = [];
      window.extra = [{ id: 'extra_one', kind: 'button', priority: 700, label: 'Extra one', action: { type: 'handler', id: 'demo.settings' } }];
      let notify = null;
      window.AppSlots.source('demo.extra', { items: () => window.extra, subscribe: (fn) => { notify = fn; return () => {}; } });
      window.pushExtra = () => { window.extra = [...window.extra, { id: 'extra_two', kind: 'button', priority: 710, label: 'Extra two', action: { type: 'handler', id: 'demo.settings' } }]; notify(); };
      const stateOf = { status: ['won'], sort: 'recent', saved: 'Saved 2 min ago' };
      window.AppSlots.handler('demo.value', { run: (ctx, item, event, chosen) => window.values.push([item.id, chosen?.id ?? chosen]), state: (ctx, item) => ({ value: stateOf[item.id], counts: { open: 4, won: 2 }, pressed: item.id === 'live' }) });
      window.AppSlots.handler('demo.panel', { run: () => window.values.push(['display:run']), popover: (panel) => { panel.innerHTML = '<label>Columns <input id="cols"></label>'; window.values.push(['display:open']); return () => window.values.push(['display:closed']); } });
      window.AppSlots.handler('demo.settings', { run: (ctx, item) => window.values.push([item.id]) });
      window.slot = window.AppSlots.mount(document.getElementById('host'), 'demo.kinds.end', { context: {} });
    });
    const ids = () => tab.evaluate(() => [...document.querySelector('app-slot').children].map((el) => el.dataset.fmSlotItem));
    assert.deepEqual(await ids(), ['status', 'sort', 'dates', 'live', 'saved', 'display', 'extra_one', 'settings'], 'source items join after the defaults, before Settings');
    assert.equal(await tab.getAttribute('[data-slot-option="won"]', 'aria-pressed'), 'true');
    assert.equal(await tab.locator('[data-slot-option="open"] .fm-slot-count').innerText(), '4');
    assert.equal(await tab.inputValue('select[data-slot-item="sort"]'), 'recent');
    assert.equal(await tab.getAttribute('[data-slot-item="live"]', 'aria-pressed'), 'true');
    assert.equal(await tab.locator('[data-slot-item="saved"]').innerText(), 'Saved 2 min ago');
    assert.equal(await tab.getAttribute('[data-slot-item="saved"]', 'role'), 'status');
    await tab.click('[data-slot-option="open"]');
    await tab.selectOption('select[data-slot-item="sort"]', 'name');
    await tab.fill('[data-slot-item="dates"] input[data-slot-edge="from"]', '2026-11-01');
    await tab.click('[data-slot-item="live"]');
    await tab.click('[data-slot-item="saved"]');
    const values = await tab.evaluate(() => window.values);
    assert.deepEqual(values.map(([id]) => id), ['status', 'sort', 'dates', 'live'], 'a status is not clickable');
    assert.deepEqual([values[0][1], values[1][1]], ['open', 'name']);
    assert.equal(await tab.evaluate(() => JSON.stringify(window.values[2][1])), JSON.stringify({ from: '2026-11-01', to: '' }));
    // The popover: the handler fills the panel; Escape closes it, back to its button.
    await tab.click('[data-slot-item="display"]');
    assert.equal(await tab.getAttribute('[data-slot-item="display"]', 'aria-expanded'), 'true');
    assert.equal(await tab.locator('.fm-slot-popover-panel[role=dialog] #cols').count(), 1);
    await tab.keyboard.press('Escape');
    await tab.waitForSelector('.fm-slot-popover-panel', { state: 'detached' });
    assert.equal(await tab.evaluate(() => document.activeElement?.dataset.slotItem), 'display');
    assert.deepEqual((await tab.evaluate(() => window.values)).slice(-2), [['display:open'], ['display:closed']]);
    // The source says it changed: its new item joins in place.
    await tab.evaluate(() => window.pushExtra());
    assert.deepEqual((await ids()).slice(-3), ['extra_one', 'extra_two', 'settings']);
    // Presentation by the slot's own width: under 700 px the popover's button is icon-only.
    await tab.evaluate(() => { document.getElementById('host').style.width = '640px'; });
    await tab.waitForFunction(() => document.querySelector('[data-fm-slot-item="display"]')?.dataset.slotShow === 'icon');
    assert.equal(await tab.locator('[data-slot-item="display"] .fm-slot-label').isVisible(), false);
    // The style's look is custom properties on the slot, read by the library's rules.
    assert.equal(await tab.evaluate(() => getComputedStyle(document.querySelector('[data-slot-item="settings"]')).minHeight), '30px');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

// legacy.group_wrappers (slots.md, "Migrating a template-drawn row"): a group's items inside one element, as an app's
// markup grouped them; one slot for edit mode, a wrapper only while it holds an item, items moving in and out of it.
test('group wrappers: a group drawn in its own element only while it has items; one slot; moves in and out', async () => {
  const { browser, tab, errors } = await page();
  try {
    const wrapped = { ...declaration, id: 'demo.dock', style: 'selection_dock', groups: [{ id: 'status' }, { id: 'host' }, { id: 'danger' }], accepts: ['button', 'control'], overflow: 'none',
      legacy: { group_wrappers: { host: { tag: 'div', class: 'host-group', role: 'group', attributes: { 'aria-label': 'Host actions', 'data-host': '', onclick: 'ignored' } } } } };
    const items = [
      { id: 'count', kind: 'button', group: 'status', priority: 100, label: 'Count', action: { type: 'handler', id: 'demo.regenerate' } },
      { id: 'move', kind: 'button', group: 'host', priority: 100, label: 'Move', action: { type: 'handler', id: 'demo.order' } },
      { id: 'share', kind: 'button', group: 'host', priority: 200, label: 'Share', action: { type: 'handler', id: 'demo.closeout' } },
      { id: 'delete', kind: 'button', group: 'danger', priority: 100, label: 'Delete', action: { type: 'handler', id: 'demo.settings' } }
    ];
    await tab.evaluate(({ wrapped, items }) => { window.slotAnswers.push({ declarations: [wrapped], defaults: { [wrapped.id]: items }, library: {}, overlays: {}, version: '1' }); }, { wrapped, items });
    for (const content of libraries) await tab.addScriptTag({ content });
    const tree = () => tab.evaluate(() => [...document.querySelector('app-slot').children].map((el) => el.dataset.slotGroup ? `${el.tagName.toLowerCase()}.${el.className}[${el.getAttribute('role')}|${el.getAttribute('aria-label')}|${el.hasAttribute('data-host')}|${el.hasAttribute('onclick')}](${[...el.children].map((child) => child.dataset.fmSlotItem).join(',')})` : el.dataset.fmSlotItem));
    await tab.evaluate(async () => {
      await window.AppSlots.ready;
      for (const id of ['demo.regenerate', 'demo.order', 'demo.closeout', 'demo.settings']) window.AppSlots.handler(id, { run: (ctx, item) => window.clicks.push(item.id) });
      window.slot = window.AppSlots.mount(document.getElementById('host'), 'demo.dock', {});
    });
    assert.deepEqual(await tree(), ['count', 'div.host-group[group|Host actions|true|false](move,share)', 'delete']);
    await tab.click('[data-slot-item="share"]');
    assert.deepEqual(await tab.evaluate(() => window.clicks), ['share'], 'a click inside a wrapper reaches its handler');
    // One slot for edit mode, describing every item with its group.
    assert.deepEqual(await tab.evaluate(() => window.registeredEditables.filter((entry) => entry.spec.target === 'slot:demo.dock').map((entry) => entry.spec.describe().items.map((item) => `${item.id}:${item.group}`))),
      [['count:status', 'move:host', 'share:host', 'delete:danger']]);
    // An item moved out of the group (edit mode writes its group) leaves the wrapper; one moved in joins it.
    const overlay = async (changes, version) => { await tab.evaluate(async ({ wrapped, items, changes, version }) => {
      window.slotAnswers.push({ declarations: [wrapped], defaults: { [wrapped.id]: items }, library: {}, overlays: { [wrapped.id]: { changes } }, version });
      window.fireSlotsEvent({ topic: 'platform.slots.updated' });
    }, { wrapped, items, changes, version });
    await tab.waitForFunction((version) => window.AppSlots.version === version, version); };
    await overlay({ share: { group: 'danger', priority: 50 }, count: { group: 'host', priority: 300 } }, '2');
    assert.deepEqual(await tree(), ['div.host-group[group|Host actions|true|false](move,count)', 'share', 'delete']);
    // Every item of the group hidden: no wrapper at all.
    await overlay({ move: { hidden: true }, share: { hidden: true } }, '3');
    assert.deepEqual(await tree(), ['count', 'delete']);
    await overlay({}, '4');
    assert.deepEqual(await tree(), ['count', 'div.host-group[group|Host actions|true|false](move,share)', 'delete']);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('a view pinned to the left column on its own leaves its switch, and its switch is not drawn where it stands alone (GP-474)', async () => {
  const { browser, tab, errors } = await page();
  try {
    const items = [
      { id: 'views', kind: 'segmented', group: 'actions', priority: 100, label: 'View', action: { type: 'handler', id: 'demo.view' }, options: [
        { id: 'list', label: 'List', subview: 'portal.demo:list' },
        { id: 'map', label: 'Map', subview: 'portal.demo:map' }
      ] },
      { id: 'settings', kind: 'button', group: 'settings', priority: 1000, label: 'Settings', action: { type: 'handler', id: 'demo.settings' } }
    ];
    await tab.evaluate(({ declaration, items }) => {
      window.slotAnswers.push({ declarations: [declaration], defaults: { [declaration.id]: items }, library: {}, overlays: {}, version: '1' });
      window.pins = new Set();
      window.alone = '';
      window.FirstMateLeftColumnPins = { isPinned: (key) => window.pins.has(key), standaloneKey: () => window.alone };
      window.setPins = (pins, alone = '') => { window.pins = new Set(pins); window.alone = alone; window.dispatchEvent(new CustomEvent('fm:app-subviews:updated')); };
    }, { declaration, items });
    for (const content of libraries) await tab.addScriptTag({ content });
    await tab.evaluate(async () => {
      await window.AppSlots.ready;
      window.AppSlots.handler('demo.view', { run(){}, state: () => ({ value: 'list' }) });
      window.AppSlots.handler('demo.settings', { run(){} });
      window.slot = window.AppSlots.mount(document.getElementById('host'), 'demo.toolbar.end', { context: {} });
    });
    const shown = () => tab.evaluate(() => [...document.querySelectorAll('[data-slot-option]')].filter((el) => !el.hidden).map((el) => el.dataset.slotOption));
    assert.deepEqual(await shown(), ['list', 'map']);
    await tab.evaluate(() => window.setPins(['portal.demo:map']));
    assert.deepEqual(await shown(), ['list'], 'a pinned view leaves its app\'s switch');
    await tab.evaluate(() => window.setPins(['portal.demo:map'], 'portal.demo:map'));
    assert.equal(await tab.locator('[data-slot-item="views"]').count(), 0, 'opened from its pin, the view has no switch');
    assert.equal(await tab.locator('[data-slot-item="settings"]').count(), 1);
    await tab.evaluate(() => window.setPins(['portal.demo:map', 'portal.demo:list']));
    assert.deepEqual(await shown(), ['list', 'map'], 'every view pinned: the app keeps them all');
    await tab.evaluate(() => window.setPins([]));
    assert.deepEqual(await shown(), ['list', 'map'], 'unpinned, the view is back');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
