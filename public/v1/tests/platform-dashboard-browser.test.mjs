import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// The shared dashboard renderer (docs/architecture/dashboards.md) on its own: kinds supplied by the page, no server.
// node --test tests/platform-dashboard-browser.test.mjs   (CHROME_PATH, DASH_SCREENSHOTS=<dir> for pictures)

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = process.env.DASH_SCREENSHOTS || '';

const HARNESS = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">
<style>:root{--primary:#d93025;--primary-rgb:217,48,37}html,body{margin:0;height:100%;font-family:Inter,Arial,sans-serif}#frame{height:100vh;overflow:auto}</style>
<script src="/libraries/platform-dashboard/dashboard.js"></script></head><body><div id="frame"><div id="dash"></div></div>
<script>
const D = window.FirstMateDashboard;
const kinds = D.registry();
window.mounts = {}; window.updates = {}; window.resizes = {}; window.mountWidths = {};
const svg = (d) => '<svg viewBox="0 0 120 60"><path d="' + d + '" fill="none" stroke="currentColor" stroke-width="3"/></svg>';
function simple(kind, extra = {}){
  kinds.register(kind, { title: kind[0].toUpperCase() + kind.slice(1), icon: 'fa-chart-line', description: 'A ' + kind, thumbnail: (style) => svg(style === 'b' ? 'M10 50 L60 10 L110 50' : 'M10 30 L110 30'),
    styles: [{ id: 'a', label: 'Plain' }, { id: 'b', label: 'Peaks' }], defaultStyle: 'a', span: 6,
    key: (ctx) => '7 things',
    mount(host, ctx){
      window.mounts[ctx.id] = (window.mounts[ctx.id] || 0) + 1;
      if (!(ctx.id in window.mountWidths)) window.mountWidths[ctx.id] = { host: host.clientWidth, ctx: ctx.width };
      host.innerHTML = '<div class="probe">' + ctx.kind + ' ' + ctx.style + ' ' + JSON.stringify(ctx.options) + '</div>';
      return { update(next){ window.updates[next.id] = (window.updates[next.id] || 0) + 1; host.querySelector('.probe').textContent = next.kind + ' ' + next.style + ' ' + JSON.stringify(next.options); },
               resize(size){ window.resizes[ctx.id] = size.width; } };
    }, ...extra });
}
simple('line', { height: { grow: 1, min: 160 } });
simple('kpi');
simple('table', { height: { grow: 1, min: 120 }, settings: { fields: [
  { key: 'title', type: 'text', label: 'Title' },
  { key: 'format', type: 'select', label: 'Format', options: [{ value: 'number', label: 'Number' }, { value: 'money', label: 'Money' }] },
  { key: 'options.stats', type: 'list', label: 'Show', choices: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }, { value: 'c', label: 'Gamma', default: false }] }
] } });
simple('donut', { unbound: (w) => w.metric ? null : { icon: 'fa-wand-magic-sparkles', title: 'Not set up', text: 'Ask the assistant to set this up.', action: { label: 'Ask the assistant', icon: 'fa-sparkles', run: () => { window.asked = w.id; } } } });
window.widgets = [
  { id: 'w1', kind: 'line', span: 12, metric: 'm1' },
  { id: 'w2', kind: 'kpi', span: 6, metric: 'm2' },
  { id: 'w3', kind: 'table', span: 'half', metric: 'm3', time_preset: 'last_30' },
  { id: 'w4', kind: 'donut', span: 4 }
];
window.changes = [];
window.dash = D.mount(document.getElementById('dash'), { kinds, widgets: () => window.widgets, frame: () => document.getElementById('frame'),
  onChange(next, info){ window.changes.push(info.action); window.widgets = next; window.dash.update(); } });
</script></body></html>`;

let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(async () => { await browser?.close(); });

async function open(width = 1280, height = 900){
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'cdnjs.cloudflare.com') return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    if (url.pathname === '/h.html') return route.fulfill({ status: 200, contentType: 'text/html', body: HARNESS });
    try { return route.fulfill({ status: 200, contentType: 'application/javascript', body: await readFile(path.join(PUBLIC, url.pathname)) }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  await page.goto('http://dash.test/h.html');
  await page.waitForSelector('.fmd-tile[data-fmd-widget="w4"] .fmd-placeholder');
  page.errors = errors;
  return page;
}
const boxes = (page) => page.$$eval('.fmd-tile', (ts) => ts.map((t) => { const r = t.getBoundingClientRect(); return { id: t.dataset.fmdWidget, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; }));
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

test('rows from spans, fill height, unbound state, and updates never remount', async () => {
  const page = await open();
  const b = await boxes(page);
  const by = Object.fromEntries(b.map((x) => [x.id, x]));
  assert.equal(by.w2.y, by.w3.y, 'a 6 and a "half" share a row');
  assert.ok(by.w4.y > by.w2.y, 'the 4 starts the next row');
  assert.ok(Math.abs(by.w4.w - by.w1.w) < 2, 'alone on its row, a part-width widget stretches to fill it');
  assert.deepEqual(page.errors, []);
  await page.waitForSelector('.fmd.is-fill', { timeout: 2000 }); // rows share the height
  const frameH = await page.$eval('#frame', (f) => f.scrollHeight - f.clientHeight);
  assert.ok(frameH <= 1, 'the page does not scroll when it fills');
  // The unbound placeholder and its action.
  await page.click('.fmd-tile[data-fmd-widget="w4"] [data-fmd-placeholder-action]');
  assert.equal(await page.evaluate(() => window.asked), 'w4');
  // Same layout again: no tile or body is rebuilt.
  await page.evaluate(() => { window.tileRef = document.querySelector('[data-fmd-widget="w1"]'); window.bodyRef = window.tileRef.querySelector('.probe'); window.dash.update(); window.dash.update(); });
  assert.deepEqual(await page.evaluate(() => [document.querySelector('[data-fmd-widget="w1"]') === window.tileRef, window.tileRef.contains(window.bodyRef), window.mounts.w1, window.updates.w1 >= 2]), [true, true, 1, true]);
  // A kind's width reaches it.
  assert.ok(await page.evaluate(() => window.resizes.w1 > 1000));
  // Unknown fields survive a style change from the menu.
  await page.click('[data-fmd-widget="w3"] [data-fmd-menu]');
  await page.click('.fmd-menu [data-fmd-style="b"]');
  const w3 = await page.evaluate(() => window.widgets.find((w) => w.id === 'w3'));
  assert.deepEqual([w3.style, w3.metric, w3.time_preset], ['b', 'm3', 'last_30']);
  assert.equal(await page.evaluate(() => window.mounts.w3), 2, 'a new style mounts the kind again (its own drawing)');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a widget mounts at its tile\'s real width, never in a one-column tile first (GP-723)', async () => {
  const page = await open();
  const widths = await page.evaluate(() => window.mountWidths);
  const bodies = Object.fromEntries(await page.$$eval('.fmd-tile', (ts) => ts.map((t) => [t.dataset.fmdWidget, t.querySelector('.fmd-body').clientWidth])));
  for (const id of ['w1', 'w2', 'w3']) {
    assert.ok(widths[id], `${id} mounted`);
    assert.ok(Math.abs(widths[id].host - bodies[id]) <= 2, `${id} mounted ${widths[id].host} px wide, its body is ${bodies[id]} px`);
    assert.ok(Math.abs(widths[id].ctx - bodies[id]) <= 2, `${id}'s ctx.width at mount (${widths[id].ctx}) is its body's width (${bodies[id]})`);
  }
  assert.ok(widths.w1.host > 900, 'the full-width widget is wide at mount');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('destroy is final: a late update() mounts nothing, observes nothing and leaves no listener (no instances pile up)', async () => {
  const page = await open();
  await page.evaluate(() => {
    const live = window.liveRO = new Set();
    const RO = window.ResizeObserver;
    window.ResizeObserver = class extends RO { observe(t){ live.add(this); return super.observe(t); } disconnect(){ live.delete(this); return super.disconnect(); } };
    const add = document.addEventListener.bind(document), rem = document.removeEventListener.bind(document);
    window.docListeners = new Set();
    document.addEventListener = (type, fn, o) => { window.docListeners.add(fn); return add(type, fn, o); };
    document.removeEventListener = (type, fn, o) => { window.docListeners.delete(fn); return rem(type, fn, o); };
  });
  // Mount and destroy 5 times, each time with a host's late answer calling update() after destroy (a fetch that
  // landed after the person left the overview).
  const after = await page.evaluate(async () => {
    const D = window.FirstMateDashboard, kinds = D.registry();
    window.mounts = {};
    kinds.register('late', { title: 'Late', span: 12, mount(host){ window.mounts.late = (window.mounts.late || 0) + 1; const ro = new ResizeObserver(() => {}); ro.observe(host); return { destroy(){ ro.disconnect(); } }; } });
    for (let k = 0; k < 5; k++) {
      const el = document.createElement('div'); document.body.appendChild(el);
      const dash = D.mount(el, { kinds, widgets: () => [{ id: 'x', kind: 'late', span: 12 }] });
      await new Promise((r) => requestAnimationFrame(r));
      dash.destroy();
      dash.update(); dash.relayout(); dash.edit(true); dash.openLibrary(); dash.openSettings('x'); dash.destroy();
      await new Promise((r) => requestAnimationFrame(r));
    }
    return { mounts: window.mounts.late, observers: window.liveRO.size, listeners: window.docListeners.size, layers: document.querySelectorAll('.fmd-layer').length, grids: document.querySelectorAll('.fmd').length };
  });
  assert.equal(after.mounts, 5, 'each mount drew its widget once; update() after destroy mounted nothing');
  assert.equal(after.observers, 0, 'no ResizeObserver is left observing');
  assert.equal(after.listeners, 0, 'no document listener is left behind');
  assert.ok(after.layers <= 1, 'one popover layer at most');
  assert.equal(after.grids, 1, 'only the harness dashboard is on the page');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('edit mode: drag to move, gap insert from the library, resize with snap, remove, Done', async () => {
  const page = await open();
  await page.evaluate(() => window.dash.edit(true));
  await page.waitForSelector('.fmd.is-editing .fmd-gap');
  await page.waitForTimeout(300); // the tiles ease into their edit-mode places
  await shot(page, 'dash-edit');
  // Move: drag w4 (row 3) above w2.
  const grip = await page.$('[data-fmd-widget="w4"] [data-fmd-grip]');
  const g = await grip.boundingBox();
  const w2 = (await boxes(page)).find((x) => x.id === 'w2');
  await page.mouse.move(g.x + 5, g.y + 5); await page.mouse.down();
  await page.mouse.move(g.x + 20, g.y - 40, { steps: 4 });
  await page.mouse.move(w2.x + 20, w2.y + w2.h / 2, { steps: 8 });
  await page.waitForTimeout(80);
  assert.ok(await page.$('.fmd-drop'), 'a drop place shows while dragging');
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => window.widgets.map((w) => w.id)), ['w1', 'w4', 'w2', 'w3']);
  assert.equal(await page.evaluate(() => window.changes.at(-1)), 'move');
  // Insert: the gap after w1's row opens the library; pick two kinds, one with another style.
  const gap = await page.$('.fmd-gap.is-h[data-fmd-gap="1"]');
  await gap.hover(); await page.waitForTimeout(60);
  await shot(page, 'dash-gap');
  await gap.click();
  await page.waitForSelector('.fmd-lib');
  await page.click('.fmd-card[data-fmd-kind="kpi"]');
  await page.click('.fmd-card[data-fmd-kind="line"] [data-fmd-card-style="b"]');
  assert.equal(await page.$eval('[data-fmd-lib-add]', (b) => b.textContent.trim()), 'Add 2 widgets');
  await shot(page, 'dash-library');
  await page.click('[data-fmd-lib-add]');
  const after = await page.evaluate(() => window.widgets.map((w) => [w.kind, w.span, w.style || '']));
  assert.deepEqual(after.slice(1, 3), [['kpi', 6, 'a'], ['line', 6, 'b']], 'two new widgets share a new row at the gap');
  const ids = await page.evaluate(() => window.widgets.map((w) => w.id));
  assert.equal(new Set(ids).size, ids.length, 'new ids are unique');
  // Resize: drag w2's edge left; it snaps and its neighbour takes the room.
  // w4 (4) and w2 (6) share a row since the move.
  const pair = () => page.evaluate(() => ['w4', 'w2'].map((id) => window.widgets.find((w) => w.id === id).span));
  assert.deepEqual(await pair(), [4, 6]);
  const edge = await (await page.$('[data-fmd-widget="w2"] [data-fmd-resize]')).boundingBox();
  const col = await page.$eval('.fmd-grid', (gr) => (gr.clientWidth - 11 * 12) / 12 + 12);
  await page.mouse.move(edge.x + 4, edge.y + edge.height / 2); await page.mouse.down();
  await page.mouse.move(edge.x + 4 - col * 1.6, edge.y + edge.height / 2, { steps: 6 });
  assert.match(await page.$eval('[data-fmd-widget="w2"] .fmd-size', (s) => s.textContent), /^4 \/ 12$/);
  await shot(page, 'dash-resize');
  await page.mouse.up();
  assert.deepEqual(await pair(), [6, 4], 'snapped to 4; the neighbour (w4, to its left) took the room');
  // Keyboard resize on the edge: right arrow goes to the next stop.
  await page.focus('[data-fmd-widget="w2"] [data-fmd-resize]'); await page.keyboard.press('ArrowRight');
  assert.deepEqual(await pair(), [4, 6]);
  // Remove, then Done.
  await page.click('[data-fmd-widget="w4"] [data-fmd-remove]');
  await page.waitForFunction(() => !window.widgets.some((w) => w.id === 'w4'));
  await page.click('[data-fmd-done]');
  assert.equal(await page.$eval('.fmd', (r) => r.classList.contains('is-editing')), false);
  assert.equal(await page.$$eval('.fmd-gap', (g) => g.length), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('edit mode: the + of every gap is whole inside the dashboard, and a removal eases the others to their new size, then stops', async () => {
  const page = await open(1280, 700);
  // One row left, as after removing the others: its gaps are the dashboard's outer edges.
  await page.evaluate(() => { window.widgets = window.widgets.filter((w) => w.id === 'w1' || w.id === 'w3'); window.dash.update(); window.dash.edit(true); });
  await page.waitForSelector('.fmd.is-editing .fmd-gap');
  await page.waitForTimeout(300);
  const cut = await page.evaluate(() => {
    const root = document.querySelector('.fmd').getBoundingClientRect(), frame = document.getElementById('frame').getBoundingClientRect();
    return [...document.querySelectorAll('.fmd-gap')].map((g) => { const r = g.querySelector('span').getBoundingClientRect(); return { gap: g.dataset.fmdGap + g.dataset.fmdGapMode + g.className, r: [r.left, r.top, r.right, r.bottom].map(Math.round), out: r.left < Math.max(root.left, frame.left) - 0.5 || r.top < Math.max(root.top, frame.top) - 0.5 || r.right > Math.min(root.right, frame.right) + 0.5 || r.bottom > Math.min(root.bottom, frame.bottom) + 0.5 }; }).filter((x) => x.out);
  });
  assert.deepEqual(cut, [], 'no + is cut by the dashboard or its scroller');
  assert.equal(await page.$eval('#frame', (f) => f.scrollHeight <= f.clientHeight + 1), true, 'the + never makes the page scroll');
  // Each + is centred on its line and drawn above it: the hit at its centre and on the line inside it is the +.
  const painted = await page.evaluate(() => [...document.querySelectorAll('.fmd-gap')].map((g) => {
    g.querySelector('span').style.transition = 'none'; g.classList.add('is-on'); // shown as on hover, at once
    const sp = g.querySelector('span'), c = sp.getBoundingClientRect(), b = g.getBoundingClientRect();
    // Where the line is drawn: its own box (::before) and its own translate, read from the page.
    const ls = getComputedStyle(g, '::before'), [tx = 0, ty = 0] = ls.translate === 'none' ? [] : ls.translate.split(' ').map(parseFloat);
    const line = { x: b.left + parseFloat(ls.left) + parseFloat(ls.width) / 2 + tx, y: b.top + parseFloat(ls.top) + parseFloat(ls.height) / 2 + (ty || 0) };
    const cx = c.left + c.width / 2, cy = c.top + c.height / 2, h = g.classList.contains('is-h');
    const onLine = h ? [cx + 8, line.y] : [line.x, cy + 8];
    const hit = (x, y) => { const e = document.elementFromPoint(x, y); return !!e && sp.contains(e); };
    const out = { gap: g.dataset.fmdGap + g.dataset.fmdGapMode, centred: Math.abs(cx - line.x) < 1 && Math.abs(cy - line.y) < 1, centre: hit(cx, cy), line: hit(...onLine) };
    g.classList.remove('is-on'); sp.style.transition = '';
    // Hidden, it never takes the pointer from what is under it (a widget's resize edge).
    out.hidden = !hit(cx, cy) || g.contains(document.elementFromPoint(cx, cy)) && !sp.contains(document.elementFromPoint(cx, cy));
    return out;
  }).filter((x) => !(x.centred && x.centre && x.line && x.hidden)));
  assert.deepEqual(painted, [], 'every + sits centred on its line and paints above it');
  // Remove w3: w1 grows into its row, eased (scaled from its old box, its contents scaled back), and then nothing runs.
  const before = await page.$eval('[data-fmd-widget="w1"]', (t) => t.offsetHeight);
  await page.click('[data-fmd-widget="w3"] [data-fmd-remove]');
  await page.waitForFunction(() => document.querySelector('[data-fmd-widget="w1"]').getAnimations().length > 0, null, { timeout: 1000 });
  const mid = await page.$eval('[data-fmd-widget="w1"]', (t) => ({ drawn: t.getBoundingClientRect().height, laid: t.offsetHeight, inner: t.querySelector('.fmd-body').getAnimations().length }));
  assert.ok(mid.laid > before + 50, 'w1 takes the removed row at once');
  assert.ok(mid.drawn < mid.laid - 1, 'and is drawn easing toward it');
  assert.equal(mid.inner, 1, 'its contents are scaled back');
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0, 'nothing keeps running');
  assert.equal(await page.$eval('[data-fmd-widget="w1"]', (t) => Math.round(t.getBoundingClientRect().height) === t.offsetHeight && !t.classList.contains('is-morph')), true);
  // Reduced motion: no easing at all.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => { window.widgets = [...window.widgets, { id: 'w9', kind: 'kpi', span: 12 }]; window.dash.update(); });
  await page.click('[data-fmd-widget="w9"] [data-fmd-remove]');
  await page.waitForFunction(() => !window.widgets.some((w) => w.id === 'w9'));
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the menu: settings fields, minimize and restore, move, size; read-only and a standalone tile', async () => {
  const page = await open();
  await page.click('[data-fmd-widget="w3"] [data-fmd-menu]');
  await page.click('.fmd-menu [data-fmd-settings]');
  await page.waitForSelector('.fmd-settings');
  await page.fill('.fmd-settings input[type=text]', 'Top reps'); await page.press('.fmd-settings input[type=text]', 'Tab');
  await page.selectOption('.fmd-settings select', 'money');
  // Turn Gamma on, then move it to the top.
  await page.click('.fmd-choice[data-value="c"] input');
  await page.waitForFunction(() => document.querySelector('.fmd-choice[data-value="c"] [data-fmd-up]') && !document.querySelector('.fmd-choice[data-value="c"] [data-fmd-up]').disabled);
  await page.click('.fmd-choice[data-value="c"] [data-fmd-up]');
  await page.waitForTimeout(50);
  await page.click('.fmd-choice[data-value="c"] [data-fmd-up]');
  await shot(page, 'dash-settings');
  const w3 = await page.evaluate(() => window.widgets.find((w) => w.id === 'w3'));
  assert.deepEqual([w3.title, w3.format, w3.options.stats, w3.metric, w3.id], ['Top reps', 'money', ['c', 'a', 'b'], 'm3', 'w3']);
  assert.equal(await page.$eval('[data-fmd-widget="w3"] h3', (h) => h.textContent), 'Top reps');
  assert.ok(await page.$('.fmd-settings'), 'the panel stays open while changing');
  await page.keyboard.press('Escape');
  // Minimize and restore.
  await page.click('[data-fmd-widget="w1"] [data-fmd-menu]');
  await page.click('.fmd-menu [data-fmd-minimize="1"]');
  await page.waitForFunction(() => window.widgets[0].minimized === true);
  await page.waitForSelector('[data-fmd-widget="w1"].is-min');
  assert.equal(await page.$eval('[data-fmd-widget="w1"] .fmd-key', (k) => k.textContent), '7 things');
  await page.click('[data-fmd-widget="w1"] [data-fmd-restore]');
  await page.waitForFunction(() => !window.widgets[0].minimized);
  // Move down and a size.
  await page.click('[data-fmd-widget="w1"] [data-fmd-menu]');
  await page.click('.fmd-menu [data-fmd-move="1"]');
  assert.equal(await page.evaluate(() => window.widgets[1].id), 'w1');
  await page.click('[data-fmd-widget="w1"] [data-fmd-menu]');
  await page.click('.fmd-menu [data-fmd-span="9"]');
  assert.equal(await page.evaluate(() => window.widgets[1].span), 9);
  // Read-only: no menu, no edit.
  await page.evaluate(() => { window.dash.destroy(); window.ro = FirstMateDashboard.mount(document.getElementById('dash'), { kinds: FirstMateDashboard.registry(), widgets: () => [], readOnly: true }); window.ro.edit(true); });
  assert.equal(await page.$$eval('.fmd.is-editing, [data-fmd-menu]', (x) => x.length), 0);
  // A standalone tile: same chrome, no menu or edit controls.
  await page.evaluate(() => { const el = document.createElement('div'); el.id = 'solo'; el.style.width = '400px'; document.body.appendChild(el); const k = FirstMateDashboard.registry(); k.register('kpi', { title: 'Revenue', icon: 'fa-dollar-sign', mount(h, c){ h.textContent = 'solo ' + c.width; } }); FirstMateDashboard.tile(el, { kind: k.get('kpi'), widget: { id: 'x', kind: 'kpi', title: 'Closed this month' } }); });
  assert.deepEqual(await page.$eval('#solo', (s) => [s.querySelector('h3').textContent, !!s.querySelector('[data-fmd-menu], [data-fmd-grip]'), /^solo \d+/.test(s.querySelector('.fmd-body').textContent)]), ['Closed this month', false, true]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('single: one widget as the whole page fills it, with no card, size, minimize, move, remove or edit mode (GP-717)', async () => {
  const page = await open();
  await page.evaluate(() => { window.dash.destroy(); window.widgets = [{ id: 'only', kind: 'table', span: 12 }]; window.changes = []; const k = FirstMateDashboard.registry(); k.register('table', { title: 'Table', icon: 'fa-table', styles: [{ id: 'a', label: 'Plain' }, { id: 'b', label: 'Peaks' }], defaultStyle: 'a', height: { grow: 1, min: 120 }, mount(h, c){ h.innerHTML = '<div class="probe">' + c.style + '</div>'; return { update(n){ h.querySelector('.probe').textContent = n.style; } }; } });
    window.dash = FirstMateDashboard.mount(document.getElementById('dash'), { kinds: k, widgets: () => window.widgets, frame: () => document.getElementById('frame'), single: true,
      onChange(next, info){ window.changes.push(info.action); window.widgets = next; window.dash.update(); } }); });
  await page.waitForSelector('.fmd.is-single [data-fmd-widget="only"] .probe');
  await page.waitForSelector('.fmd.is-single.is-fill');
  const look = await page.$eval('[data-fmd-widget="only"]', (t) => { const cs = getComputedStyle(t), r = t.getBoundingClientRect(); return { border: cs.borderTopWidth, title: getComputedStyle(t.querySelector('h3')).display, grip: !!t.querySelector('[data-fmd-grip], [data-fmd-resize], [data-fmd-remove]'), h: Math.round(r.height) }; });
  assert.deepEqual([look.border, look.title, look.grip], ['0px', 'none', false]);
  assert.ok(look.h > 800, `fills the page (${look.h}px)`);
  await page.click('[data-fmd-widget="only"] [data-fmd-menu]');
  const items = await page.$$eval('.fmd-menu .fmd-item', (xs) => xs.map((x) => Object.keys(x.dataset).find((k) => k.startsWith('fmd'))));
  assert.deepEqual(items, ['fmdStyle', 'fmdStyle'], 'only the style: no size, minimize, move, edit layout or remove');
  await page.click('.fmd-menu [data-fmd-style="b"]');
  assert.equal(await page.evaluate(() => window.widgets[0].style), 'b');
  await page.evaluate(() => window.dash.edit(true));
  assert.equal(await page.$$eval('.fmd.is-editing', (x) => x.length), 0, 'no edit mode');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('bands: a narrow panel stacks, a mid one keeps nothing under half; a resize never loops', async () => {
  const page = await open(1280, 900);
  await page.evaluate(() => { window.passes = 0; new MutationObserver(() => window.passes++).observe(document.querySelector('.fmd-grid'), { attributes: true, attributeFilter: ['style'] }); });
  await page.setViewportSize({ width: 800, height: 900 });
  await page.waitForTimeout(150);
  let b = Object.fromEntries((await boxes(page)).map((x) => [x.id, x]));
  assert.equal(await page.$eval('.fmd', (r) => r.classList.contains('is-mid')), true);
  assert.equal(b.w2.y, b.w3.y, 'halves still share a row at 800');
  await page.setViewportSize({ width: 560, height: 900 });
  await page.waitForTimeout(150);
  b = Object.fromEntries((await boxes(page)).map((x) => [x.id, x]));
  assert.ok(b.w3.y > b.w2.y && Math.abs(b.w3.w - b.w2.w) < 2, 'stacked: everything full width');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(400);
  const settled = await page.evaluate(() => window.passes);
  await page.waitForTimeout(800);
  assert.equal(await page.evaluate(() => window.passes), settled, 'nothing changes once settled');
  assert.equal(await page.$eval('.fmd', (r) => r.dataset.fmdHeld || ''), '');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('popovers: always wholly in the window, even against an anchor taller than it, beside the pointer when given', async () => {
  const page = await open(1280, 800);
  const cases = await page.evaluate(() => {
    const vw = innerWidth, vh = innerHeight, out = {};
    const inside = (r) => r.left >= 7.5 && r.top >= 7.5 && r.right <= vw - 7.5 && r.bottom <= vh - 7.5;
    const card = (h, w = 300) => { const el = document.createElement('div'); el.style.cssText = `width:${w}px;background:#fff`; el.innerHTML = `<div style="height:${h}px"></div>`; return el; };
    const tall = (style) => { const a = document.createElement('div'); a.style.cssText = 'position:fixed;' + style; document.body.appendChild(a); return a; };
    const run = (name, a, el, opts) => { const pop = FirstMateDashboard.popover(a, el, opts); const r = el.getBoundingClientRect(); out[name] = { inside: inside(r), side: el.dataset.fmdPlaced, top: Math.round(r.top), left: Math.round(r.left), h: Math.round(r.height), scrolls: el.scrollHeight > el.clientHeight + 1 }; pop.close(); a.remove(); };
    // Taller than the window, reaching above and below it (a stage tile that fills the widget, scrolled).
    run('pointer', tall('left:300px;top:-200px;width:180px;height:1400px'), card(240), { placement: 'below', align: 'center', point: { x: 390, y: 400 } });
    run('no pointer', tall('left:300px;top:60px;width:180px;height:1400px'), card(240), { placement: 'below', align: 'center' });
    run('right edge', tall('right:0;top:20px;width:150px;height:760px'), card(240), { placement: 'below', align: 'center', point: { x: 1200, y: 700 } });
    // Nothing fits on any side: clamped into the window and scrolls inside.
    run('too tall', tall('left:0;top:0;width:1280px;height:800px'), card(2000, 600), { placement: 'below' });
    return out;
  });
  for (const [name, c] of Object.entries(cases)) assert.equal(c.inside, true, `${name}: wholly in the window: ${JSON.stringify(c)}`);
  assert.ok(Math.abs(cases.pointer.top - 412) <= 8, `below the pointer, not off the window: ${JSON.stringify(cases.pointer)}`);
  assert.equal(cases['no pointer'].side, 'below', 'against the tile\'s top, below it');
  assert.equal(cases['too tall'].scrolls, true, 'scrolls inside when it cannot fit');
  // A host inset from the window (a side bar to its left, a docked panel to its right), with a header: an anchor at
  // each of its edges gets a card wholly inside the host's content, below the header; one that cannot fit there may
  // cover the header but never leaves the host.
  const inset = await page.evaluate(() => {
    const hostEl = document.createElement('div'); hostEl.style.cssText = 'position:fixed;left:220px;top:40px;width:760px;height:720px';
    const content = document.createElement('div'); content.style.cssText = 'position:absolute;left:0;right:0;top:64px;bottom:0';
    hostEl.appendChild(content); document.body.appendChild(hostEl);
    const H = hostEl.getBoundingClientRect(), C = content.getBoundingClientRect(), out = {};
    const within = (r, b) => r.left >= b.left + 7.5 && r.top >= b.top + 7.5 && r.right <= b.right - 7.5 && r.bottom <= b.bottom - 7.5;
    const at = (name, style, h, opts = {}) => {
      const a = document.createElement('div'); a.style.cssText = 'position:absolute;' + style; content.appendChild(a);
      const el = document.createElement('div'); el.style.cssText = 'width:300px;background:#fff'; el.innerHTML = `<div style="height:${h}px"></div>`;
      const pop = FirstMateDashboard.popover(a, el, { placement: 'below', align: 'center', bounds: [content, hostEl], ...opts });
      const r = el.getBoundingClientRect();
      out[name] = { content: within(r, C), host: within(r, H), side: el.dataset.fmdPlaced, rect: [r.left, r.top, r.right, r.bottom].map(Math.round) };
      pop.close(); a.remove();
    };
    at('left edge', 'left:4px;top:200px;width:60px;height:60px', 240);
    at('right edge', 'right:4px;top:200px;width:60px;height:60px', 240);
    at('top edge', 'left:300px;top:4px;width:120px;height:40px', 240);
    at('bottom edge', 'left:300px;bottom:4px;width:120px;height:40px', 240);
    at('left, tall', 'left:4px;top:0;width:80px;height:656px', 240, { point: { x: 260, y: 160 } });
    at('right, beside', 'right:4px;top:300px;width:120px;height:30px', 240, { placement: 'left', align: 'start' });
    at('too tall for content', 'left:300px;top:300px;width:120px;height:30px', 680);
    // A bound given as a box: the content's columns over the header; a panel docked over the host's left stays clear.
    at('box bound', 'left:4px;top:300px;width:60px;height:30px', 680, { bounds: [content, () => ({ left: C.left + 200, right: C.right, top: H.top, bottom: C.bottom })] });
    hostEl.remove();
    return out;
  });
  for (const [name, c] of Object.entries(inset)) {
    assert.equal(c.host, true, `${name}: never past the host: ${JSON.stringify(c)}`);
    if (name !== 'too tall for content' && name !== 'box bound') assert.equal(c.content, true, `${name}: in the content, below the header: ${JSON.stringify(c)}`);
  }
  assert.ok(inset['too tall for content'].rect[1] < 104, 'covers the header only when nothing else fits');
  assert.ok(inset['box bound'].rect[0] >= 220 + 200 + 7.5, `a box bound keeps it right of a docked panel: ${JSON.stringify(inset['box bound'])}`);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('popovers: drawn above every tile, flip at the bottom, take the host\'s tokens, and close on Escape, outside and scroll', async () => {
  const page = await open(1280, 900);
  // A drop-down from the bottom of the first widget: in a tile it would be cut off at the tile's edge.
  const placed = await page.evaluate(() => {
    document.getElementById('dash').style.setProperty('--host-ink', 'rgb(1, 2, 3)');
    const probe = document.querySelector('.fmd-tile[data-fmd-widget="w1"] .probe');
    const el = document.createElement('div'); el.className = 'drop'; el.style.cssText = 'width:220px;background:#fff;color:var(--host-ink)'; el.style.height = `${probe.closest('.fmd-tile').offsetHeight}px`;
    window.whyClosed = [];
    window.pop = FirstMateDashboard.popover(probe, el, { from: document.getElementById('dash'), onClose: (why) => window.whyClosed.push(why) });
    const r = el.getBoundingClientRect(), tile = probe.closest('.fmd-tile').getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.bottom - 4);
    return { inLayer: !!el.closest('.fmd-layer'), past: r.bottom > tile.bottom, top: hit === el, ink: getComputedStyle(el).color, open: window.pop.open };
  });
  assert.deepEqual(placed, { inLayer: true, past: true, top: true, ink: 'rgb(1, 2, 3)', open: true }, 'above the next tile, not clipped, with the host\'s tokens');
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(() => [window.pop.open, document.querySelectorAll('.fmd-layer .drop').length, window.whyClosed]), [false, 0, ['escape']]);
  // Near the bottom of the window it opens above its anchor.
  const flipped = await page.evaluate(() => {
    const a = document.createElement('button'); a.textContent = 'x'; a.style.cssText = 'position:fixed;left:40px;bottom:20px'; document.body.appendChild(a);
    const el = document.createElement('div'); el.style.cssText = 'width:200px;height:200px;background:#fff';
    window.pop = FirstMateDashboard.popover(a, el, { onClose: (why) => window.whyClosed.push(why) });
    return [el.dataset.fmdPlaced, Math.round(el.getBoundingClientRect().bottom) <= Math.round(a.getBoundingClientRect().top)];
  });
  assert.deepEqual(flipped, ['above', true]);
  await page.mouse.click(900, 40);
  assert.equal(await page.evaluate(() => window.pop.open), false, 'a press outside closes it');
  // A scroll outside closes a menu; a panel opened with scroll: 'follow' moves with its anchor.
  await page.evaluate(() => {
    document.getElementById('dash').style.minHeight = '2000px';
    const probe = document.querySelector('.fmd-tile[data-fmd-widget="w1"] .probe');
    window.menuPop = FirstMateDashboard.popover(probe, Object.assign(document.createElement('div'), { textContent: 'menu' }), { onClose: (why) => window.whyClosed.push(why) });
    window.panel = FirstMateDashboard.popover(probe, Object.assign(document.createElement('div'), { textContent: 'panel' }), { scroll: 'follow' });
    window.panelTop = window.panel.el.getBoundingClientRect().top;
    document.getElementById('frame').scrollTop = 50;
  });
  await page.waitForTimeout(100);
  const after = await page.evaluate(() => [window.menuPop.open, window.panel.open, Math.round(window.panelTop - window.panel.el.getBoundingClientRect().top)]);
  assert.deepEqual(after, [false, true, 50]);
  // The library's own ⋯ menu is drawn in the layer too.
  await page.evaluate(() => { window.panel.close(); document.getElementById('dash').style.minHeight = ''; document.getElementById('frame').scrollTop = 0; });
  await page.locator('.fmd-tile[data-fmd-widget="w3"] [data-fmd-menu]').click();
  assert.equal(await page.locator('.fmd-layer .fmd-menu').count(), 1, 'the ⋯ menu is in the layer');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.fmd-menu').count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.matches('.fmd-tile[data-fmd-widget="w3"] [data-fmd-menu]')), true, 'Escape returns focus to ⋯');
  assert.deepEqual(page.errors, []);
  await page.close();
});

// ---- The shared pool and scope (docs/architecture/dashboards.md, "The pool and scope") ----------------------------
const POOL = {
  scopes: { organization: { label: 'Organization' }, period: { label: 'Period' }, assignee: { label: 'Assignee' }, crm_view: { label: 'CRM view' }, project: { label: 'Project' } },
  groups: { production: { label: 'Production' }, sales: { label: 'Sales' }, charts: { label: 'Charts' }, content: { label: 'Content' } },
  families: { demo: { files: ['libraries/demo/kinds.js'] }, platform: { files: [] } },
  kinds: {
    day_tasks: { family: 'demo', group: 'production', takes: ['period', 'assignee'], needs: ['period'], own: { period: 'options.period' } },
    chart: { family: 'demo', group: 'charts', takes: ['period'], needs: [], own: { period: 'time_preset' } },
    view_board: { family: 'demo', group: 'sales', takes: ['crm_view'], needs: ['crm_view'], own: { crm_view: 'options.view_id' } },
    platform_widget: { family: 'platform', group: 'content', takes: ['project'], needs: [], own: { project: 'options.project_id' } }
  }
};
const DEMO_KINDS = `window.demoLoads = (window.demoLoads || 0) + 1;
for (const kind of ['day_tasks', 'chart', 'view_board']) FirstMateDashboard.pool.register(kind, { title: kind, icon: 'fa-square', span: 6,
  settings: { fields: [{ key: 'options.view_id', type: 'text', label: 'View' }] },
  mount(host, ctx){ const draw = (c) => { host.innerHTML = '<pre class="scope">' + JSON.stringify({ scope: c.scope, from: c.scopeFrom }) + '</pre>'; }; draw(ctx); return { update: draw }; } });`;
const POOL_HARNESS = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;font-family:Arial}</style>
<script>window.__FM_DASHBOARD_POOL = ${JSON.stringify(POOL)};</script>
<script src="/libraries/platform-dashboard/dashboard.js"></script></head><body><div id="dash"></div><div id="solo"></div>
<script>
const D = window.FirstMateDashboard;
window.widgets = [
  { id: 'a', kind: 'day_tasks', span: 6 },
  { id: 'b', kind: 'chart', span: 6, time_preset: 'last_12_months' },
  { id: 'c', kind: 'view_board', span: 6 },
  { id: 'd', kind: 'view_board', span: 6, options: { view_id: 'v9' } }
];
window.dash = D.mount(document.getElementById('dash'), { scope: () => ({ organization: 'o1', period: { from: '2026-12-21', through: '2026-12-21' } }), widgets: () => window.widgets,
  onChange(next){ window.widgets = next; window.dash.update(); } });
</script></body></html>`;

test("the pool: kinds load lazily, scope resolves with the widget's own winning, the picker filters by scope and groups, and any kind may stay", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/p.html') return route.fulfill({ status: 200, contentType: 'text/html', body: POOL_HARNESS });
    if (url.pathname === '/libraries/demo/kinds.js') return route.fulfill({ status: 200, contentType: 'application/javascript', body: DEMO_KINDS });
    try { return route.fulfill({ status: 200, contentType: 'application/javascript', body: await readFile(path.join(PUBLIC, url.pathname)) }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  await page.goto('http://dash.test/p.html');
  await page.waitForSelector('[data-fmd-widget="a"] .scope');
  const scopeOf = (id) => page.$eval(`[data-fmd-widget="${id}"] .scope`, (el) => JSON.parse(el.textContent));
  assert.equal(await page.evaluate(() => window.demoLoads), 1, 'the family file loads once for every kind in it');
  // The host's day reaches what takes a period; a chart's own period wins; organization always passes.
  assert.deepEqual(await scopeOf('a'), { scope: { organization: 'o1', period: { from: '2026-12-21', through: '2026-12-21' } }, from: { organization: 'host', period: 'host' } });
  assert.deepEqual((await scopeOf('b')).scope.period, 'last_12_months');
  assert.equal((await scopeOf('b')).from.period, 'own');
  // A kind the picker would not offer here still draws: with its own view, and without one its "not connected" state.
  assert.deepEqual(await scopeOf('d'), { scope: { organization: 'o1', crm_view: 'v9' }, from: { organization: 'host', crm_view: 'own' } });
  assert.match(await page.textContent('[data-fmd-widget="c"] .fmd-placeholder'), /Not connected yet.*needs a crm view/is);
  // Its "Choose one" opens its settings; giving it a view draws it.
  await page.click('[data-fmd-widget="c"] [data-fmd-placeholder-action]');
  await page.fill('.fmd-settings input[data-fmd-field="0"]', 'v3');
  await page.dispatchEvent('.fmd-settings input[data-fmd-field="0"]', 'change');
  await page.waitForSelector('[data-fmd-widget="c"] .scope');
  assert.equal((await scopeOf('c')).scope.crm_view, 'v3');
  await page.keyboard.press('Escape');

  // The picker: what takes this dashboard's period, grouped; nothing that needs a CRM view or takes only a project.
  await page.evaluate(() => { window.dash.edit(true); window.dash.openLibrary(); });
  await page.waitForSelector('.fmd-lib .fmd-card');
  assert.deepEqual(await page.$$eval('.fmd-lib .fmd-card', (cs) => cs.map((c) => c.dataset.fmdKind).sort()), ['chart', 'day_tasks']);
  assert.deepEqual(await page.$$eval('.fmd-lib .fmd-group', (gs) => gs.map((g) => g.textContent)), ['Production', 'Charts']);
  await page.click('.fmd-lib [data-fmd-lib-close]');
  // Placement: the unoffered one moves and goes like any other.
  await page.click('[data-fmd-widget="d"] [data-fmd-remove]');
  await page.waitForFunction(() => !window.widgets.some((w) => w.id === 'd'));
  assert.deepEqual(await page.evaluate(() => window.widgets.map((w) => w.id)), ['a', 'b', 'c']);
  assert.equal(await page.evaluate(() => window.widgets.find((w) => w.id === 'c').options.view_id), 'v3', 'its own scope is saved on the widget');

  // One tile on its own (a chat) resolves the same way.
  await page.evaluate(() => { window.solo = FirstMateDashboard.tile(document.getElementById('solo'), { kind: FirstMateDashboard.pool.get('chart'), widget: { id: 's', kind: 'chart' }, scope: { organization: 'o1', period: 'this_week' } }); });
  assert.deepEqual(JSON.parse(await page.textContent('#solo .scope')).scope, { organization: 'o1', period: 'this_week' });
  // The library's helpers say the same as the server's pool.ts.
  assert.deepEqual(await page.evaluate(() => [FirstMateDashboard.offers({ takes: ['period'], needs: [] }, ['organization', 'period']), FirstMateDashboard.offers({ takes: ['organization'], needs: [] }, ['organization']), FirstMateDashboard.SCOPES.length]), [true, false, 7]);
  assert.deepEqual(errors, []);
  await page.close();
});

// A host's id keeps host-bound kinds in its own picker; platform_widget fills a catalog entry's config from the scope
// (a one-day period as its date) and passes the host's context on to the platform widget.
const HOSTED_POOL = {
  ...POOL,
  kinds: {
    chart: POOL.kinds.chart,
    the_day: { family: 'demo', group: 'production', takes: ['period'], needs: ['period'], own: {}, hosts: ['schedule_day'] },
    company: { family: 'demo', group: 'production', takes: ['organization'], needs: [], own: {}, hosts: ['money'] },
    platform_widget: { family: 'platform', group: 'content', takes: ['project', 'period'], needs: [], own: { project: 'options.project_id' } }
  }
};
const CATALOG = [
  { id: 'sched.day', version: '1', title: 'The day', surfaces: ['dashboard'], targets: ['organization'], scopeConfig: { date: 'period.day' }, hosts: ['schedule_day'] },
  { id: 'who.on', version: '1', title: 'Who is on', surfaces: ['dashboard'], targets: ['organization'], scopeConfig: { date: 'period.day' } },
  { id: 'forms.preview', version: '1', title: 'Form', surfaces: ['dashboard'], targets: ['organization'] },
  // It asks for a card of its own in the picker.
  { id: 'next.visits', version: '2', title: 'Next visits', surfaces: ['dashboard'], targets: ['organization'], dashboard: { group: 'production' } },
  // Dates it uses when the dashboard has them, and does without (a path that ends in "?").
  { id: 'pay.shifts', version: '1', title: 'Shifts', surfaces: ['dashboard'], targets: ['organization'], hosts: ['money'], scopeConfig: { from: 'period.from?', through: 'period.through?' } },
  // A full tile from data alone: its icon, a menu item the renderer runs, and settings whose choices the host gives.
  { id: 'day.numbers', version: '1', title: 'Numbers', icon: 'fa-chart-column', surfaces: ['dashboard'], targets: ['organization'], scopeConfig: { date: 'period.day' },
    configSchema: { type: 'object', properties: { date: { type: 'string' }, stats: { type: 'array', items: { type: 'string' } }, look: { type: 'string', enum: ['tiles', 'row'] } } },
    menu: [{ id: 'export', label: 'Export', icon: 'fa-download' }],
    settings: [{ key: 'stats', type: 'multi', label: 'Show', choicesFrom: 'day.statChoices' }, { key: 'look', type: 'select', label: 'Look' }] }
];
const hostedHarness = (host, period, { widget = 'who.on@1', context = "{ day: 'the loaded day' }", frame = false } = {}) => `<!doctype html><html><head><meta charset="utf-8">
<script>window.__FM_DASHBOARD_POOL = ${JSON.stringify(HOSTED_POOL)};
window.mounted = [];
window.FirstMateWidgets = { list: async () => ${JSON.stringify(CATALOG)}, mount(el, ref, context){ window.mounted.push({ ref, day: typeof context.day === 'string' ? context.day : 'day', surface: context.surface }); window.widgetContext = window.widgetContext || context; el.textContent = 'mounted ' + ref.id; return { configure(config, how){ window.configured.push(config); if (how?.inPlace) window.refreshed.push(how.context.day); }, refresh(context){ window.refreshed.push(context.day); }, action(id, detail){ window.actions.push([id, !!detail?.anchor]); }, destroy(){} }; } };
window.configured = []; window.refreshed = []; window.actions = []; window.period = ${JSON.stringify(period)};</script>
<script src="/libraries/platform-dashboard/dashboard.js"></script></head><body style="margin:0">${frame ? '<div id="frame" style="height:600px;overflow:hidden"><div id="dash"></div></div>' : '<div id="dash"></div>'}
<script>
window.widgets = [{ id: 'w', kind: 'platform_widget', span: 12, options: { widget: ${JSON.stringify(widget)} } }];
window.dash = FirstMateDashboard.mount(document.getElementById('dash'), { host: ${JSON.stringify(host)}, scope: () => ({ organization: 'o1', period: window.period }),
  ${frame ? "frame: () => document.getElementById('frame'), " : ''}context: () => (${context}), widgets: () => window.widgets, onChange(next){ window.widgets = next; window.dash.update(); } });
</script></body></html>`;

const openHosted = async (host, period, options) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.errors = []; page.on('pageerror', (e) => page.errors.push(e.message));
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/h.html') return route.fulfill({ status: 200, contentType: 'text/html', body: hostedHarness(host, period, options) });
      try { return route.fulfill({ status: 200, contentType: 'application/javascript', body: await readFile(path.join(PUBLIC, url.pathname)) }); }
      catch { return route.fulfill({ status: 404, body: '' }); }
    });
    await page.goto('http://dash.test/h.html');
    return page;
};

test("hosts: host-bound kinds stay in their host's picker; platform_widget fills config from scope and passes the host's context", async () => {
  const open = async (host, period) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.errors = []; page.on('pageerror', (e) => page.errors.push(e.message));
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/h.html') return route.fulfill({ status: 200, contentType: 'text/html', body: hostedHarness(host, period) });
      try { return route.fulfill({ status: 200, contentType: 'application/javascript', body: await readFile(path.join(PUBLIC, url.pathname)) }); }
      catch { return route.fulfill({ status: 404, body: '' }); }
    });
    await page.goto('http://dash.test/h.html');
    return page;
  };
  const day = await open('schedule_day', { from: '2026-12-21', through: '2026-12-21' });
  await day.waitForFunction(() => window.mounted.length > 0);
  assert.deepEqual(await day.evaluate(() => window.mounted[0]), { ref: { id: 'who.on', version: '1', target: { scope: 'organization', organizationId: 'o1' }, config: { date: '2026-12-21' } }, day: 'the loaded day', surface: 'dashboard' });
  assert.deepEqual(await day.evaluate(() => FirstMateDashboard.pool.offered(['organization', 'period'], 'schedule_day').sort()), ['chart', 'platform_widget', 'the_day']);
  // The next day updates the widget in place (its date, then the host's context), never mounting it again.
  await day.evaluate(() => { window.period = { from: '2026-12-22', through: '2026-12-22' }; window.dash.update(); });
  await day.waitForFunction(() => window.refreshed.length > 0);
  assert.deepEqual(await day.evaluate(() => [window.mounted.length, window.configured, window.refreshed]), [1, [{ date: '2026-12-22' }], ['the loaded day']]);
  // Its settings list every entry that fits this host, the host-bound one included.
  await day.evaluate(() => window.dash.edit(true));
  await day.click('[data-fmd-widget="w"] [data-fmd-menu]');
  await day.click('[data-fmd-settings]');
  assert.deepEqual(await day.$$eval('.fmd-settings select option', (os) => os.map((o) => o.value)), ['', 'sched.day@1', 'who.on@1', 'forms.preview@1', 'next.visits@2', 'day.numbers@1']);
  assert.deepEqual(day.errors, []);
  await day.close();

  // A Stats-like host: a range is no day, and the host-bound kinds and entries stay out.
  const stats = await open('stats', 'this_month');
  await stats.waitForSelector('[data-fmd-widget="w"] .fmd-placeholder');
  assert.match(await stats.textContent('[data-fmd-widget="w"] .fmd-placeholder'), /Not connected yet.*needs a day/is);
  assert.deepEqual(await stats.evaluate(() => window.mounted.length), 0);
  assert.deepEqual(await stats.evaluate(() => FirstMateDashboard.pool.offered(['organization', 'period'], 'stats').sort()), ['chart', 'platform_widget']);
  await stats.evaluate(() => window.dash.edit(true));
  await stats.click('[data-fmd-widget="w"] [data-fmd-menu]');
  await stats.click('[data-fmd-settings]');
  assert.deepEqual(await stats.$$eval('.fmd-settings select option', (os) => os.map((o) => o.value)), ['', 'forms.preview@1', 'next.visits@2']);
  assert.deepEqual(stats.errors, []);
  await stats.close();
});

test('a catalog entry can have a card of its own in the picker, and picking it adds that widget', async () => {
  const page = await openHosted('stats', 'this_month');
  await page.evaluate(() => { window.dash.edit(true); window.dash.openLibrary(); });
  const card = page.locator('.fmd-lib .fmd-card').filter({ hasText: 'Next visits' });
  await card.waitFor();
  assert.equal(await page.locator('.fmd-lib .fmd-card').filter({ hasText: 'Who is on' }).count(), 0, 'the others are chosen in the general card');
  await card.click(); await page.click('[data-fmd-lib-add]');
  const added = await page.evaluate(() => window.widgets.at(-1));
  assert.deepEqual([added.kind, added.options], ['platform_widget', { widget: 'next.visits@2' }]);
  assert.deepEqual(page.errors, []); await page.close();
});

test('platform_widget: the widget sizes its tile with onSize, its entry adds menu items and settings, and titles the tile', async () => {
  const page = await openHosted('schedule_day', { from: '2026-12-21', through: '2026-12-21' }, { widget: 'day.numbers@1', frame: true,
    context: "{ day: { statChoices(){ return this.defs; }, defs: [{ id: 'sales', label: 'Sales' }, { id: 'jobs', label: 'Jobs' }] } }" });
  await page.waitForFunction(() => window.mounted.length > 0);
  // Title and icon are the entry's.
  assert.deepEqual(await page.$eval('[data-fmd-widget="w"]', (t) => [t.querySelector('h3').textContent, t.querySelector('.fmd-icon i').className]), ['Numbers', 'fas fa-chart-column']);
  // Size: beside a row that can use any height, it shares the frame until it says; then it is what its content can use.
  await page.evaluate(() => { window.widgets = [...window.widgets, { id: 'open', kind: 'platform_widget', span: 12, options: { widget: 'who.on@1' } }]; window.dash.update(); });
  await page.waitForFunction(() => window.mounted.length === 2);
  const body = () => page.$eval('[data-fmd-widget="w"] .fmd-body', (b) => Math.round(b.getBoundingClientRect().height));
  await page.waitForTimeout(200);
  assert.ok(await body() > 200, `shares the frame before it reports, got ${await body()}`);
  assert.equal(typeof await page.evaluate(() => typeof window.widgetContext.onSize), 'string');
  await page.evaluate(() => window.widgetContext.onSize({ preferred: 150, min: 90 }));
  await page.waitForFunction(() => document.querySelector('[data-fmd-widget="w"] .fmd-body').getBoundingClientRect().height < 200);
  assert.ok(Math.abs(await body() - 150) <= 2, `150 tall, got ${await body()}`);
  // Menu: the entry's item runs the widget's action with its anchor.
  await page.click('[data-fmd-widget="w"] [data-fmd-menu]');
  const item = await page.locator('.fmd-pop [role="menuitem"]', { hasText: 'Export' });
  await item.click();
  assert.deepEqual(await page.evaluate(() => window.actions), [['export', true]]);
  if (await page.$('.fmd-pop')) await page.keyboard.press('Escape');
  await page.waitForSelector('.fmd-pop', { state: 'detached' });
  // Settings: choices from the host's context (choicesFrom), else the schema's enum; they write options.config.
  await page.evaluate(() => window.dash.edit(true));
  await page.waitForSelector('[data-fmd-widget="w"] [data-fmd-grip]');
  await page.waitForTimeout(300);
  await page.click('[data-fmd-widget="w"] [data-fmd-menu]');
  await page.click('[data-fmd-settings]');
  const text = await page.textContent('.fmd-settings');
  assert.ok(/Show/.test(text) && /Sales/.test(text) && /Jobs/.test(text), text);
  assert.deepEqual(await page.$$eval('.fmd-settings select', (ss) => ss.map((s) => [...s.options].map((o) => o.value))), [['', 'sched.day@1', 'who.on@1', 'forms.preview@1', 'next.visits@2', 'day.numbers@1'], ['', 'tiles', 'row']]);
  await page.selectOption('.fmd-settings select >> nth=1', 'row');
  await page.waitForFunction(() => window.widgets[0].options?.config?.look === 'row');
  // A configuration change updates the widget in place with its scope's date kept.
  await page.waitForFunction(() => window.configured.length > 0);
  assert.deepEqual(await page.evaluate(() => [window.mounted.length, window.configured.at(-1)]), [2, { date: '2026-12-21', look: 'row' }]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a kind about the whole company is offered where it lists the host, unless it has nothing for this person; a scope path ending in "?" is never missing', async () => {
  const range = await openHosted('money', { from: '2026-12-01', through: '2026-12-31' }, { widget: 'pay.shifts@1' });
  await range.waitForFunction(() => window.mounted.length > 0);
  assert.deepEqual(await range.evaluate(() => window.mounted[0].ref.config), { from: '2026-12-01', through: '2026-12-31' });
  assert.deepEqual(range.errors, []);
  await range.close();
  const page = await openHosted('money', 'last_month', { widget: 'pay.shifts@1' });
  await page.waitForFunction(() => window.mounted.length > 0);
  assert.deepEqual(await page.evaluate(() => {
    const now = new Date(), key = (day) => `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    return [window.mounted[0].ref.config, { from: key(new Date(now.getFullYear(), now.getMonth() - 1, 1, 12)), through: key(new Date(now.getFullYear(), now.getMonth(), 0, 12)) }].map((c) => JSON.stringify(c));
  }).then(([config, month]) => config === month), true, 'a preset reaches the widget as its two days');
  const ever = await openHosted('money', 'all_time', { widget: 'pay.shifts@1' });
  await ever.waitForFunction(() => window.mounted.length > 0);
  assert.deepEqual(await ever.evaluate(() => window.mounted[0].ref.config || {}), {}, 'all time has no days: the widget shows its own');
  await ever.close();
  assert.ok((await page.evaluate(() => FirstMateDashboard.pool.offered(['organization', 'period'], 'money'))).includes('company'));
  // The picker leaves out what a kind says this person has nothing in.
  const cards = async () => { await page.evaluate(() => window.dash.edit(true)); await page.locator('[data-fmd-add]').first().click(); await page.waitForSelector('[data-fmd-kind]'); const kinds = await page.$$eval('[data-fmd-kind]', (all) => all.map((card) => card.dataset.fmdKind)); await page.click('.fmd-lib [data-fmd-lib-close]'); await page.waitForSelector('.fmd-lib', { state: 'detached' }); return kinds; };
  await page.evaluate(() => { window.theirs = true; FirstMateDashboard.pool.register('company', { title: 'Company', available: () => window.theirs, mount: () => ({ destroy(){} }) }); });
  assert.ok((await cards()).includes('company'));
  await page.evaluate(() => { window.theirs = false; });
  assert.ok(!(await cards()).includes('company'));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a shared arrangement: a widget with nothing for this person leaves no tile and no gap, and stays in what is saved (GP-774)', async () => {
  const page = await open();
  await page.evaluate(() => {
    window.sees = false; simple('money', { available: () => window.sees });
    window.widgets = [{ id: 'm0', kind: 'money', span: 4 }, { id: 'w1', kind: 'line', span: 12 }, { id: 'm1', kind: 'money', span: 6 }, { id: 'w2', kind: 'kpi', span: 6 }];
    window.dash.destroy();
    window.dash = D.mount(document.getElementById('dash'), { kinds, sharedLayout: true, widgets: () => window.widgets, frame: () => document.getElementById('frame'), onChange(next, info){ window.changes.push(info.action); window.widgets = next; window.dash.update(); } });
  });
  const tiles = () => page.$$eval('.fmd-tile', (els) => els.map((el) => el.dataset.fmdWidget));
  await page.waitForFunction(() => document.querySelectorAll('.fmd-tile').length === 2);
  assert.deepEqual(await tiles(), ['w1', 'w2']);
  // Minimizing one keeps the two not shown where they were.
  await page.click('.fmd-tile[data-fmd-widget="w2"] [data-fmd-menu]');
  await page.click('.fmd-menu [data-fmd-minimize="1"]');
  await page.waitForFunction(() => window.widgets.some((w) => w.minimized));
  assert.deepEqual(await page.evaluate(() => window.widgets.map((w) => [w.id, !!w.minimized])), [['m0', false], ['w1', false], ['m1', false], ['w2', true]]);
  await page.evaluate(() => { window.sees = true; window.dash.update(); });
  await page.waitForFunction(() => document.querySelectorAll('.fmd-tile').length === 4);
  assert.deepEqual(await tiles(), ['m0', 'w1', 'm1', 'w2']);
  assert.deepEqual(page.errors, []); await page.close();
});
