import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// The schedule's day window (docs/architecture/dashboards.md, "The day window") on its own: the dashboard renderer,
// the platform widgets runtime and the day widgets, with a stand-in schedule and availability. No server.
// node --test tests/day-view-browser.test.mjs   (CHROME_PATH, DAY_SCREENSHOTS=<dir> for pictures)

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = process.env.DAY_SCREENSHOTS || '';

const HARNESS = `<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;height:100%;font-family:Arial,sans-serif}</style>
<script>
// A schedule whose days differ: some empty, some with many items, one with all-day work.
const pad = (n) => String(n).padStart(2, '0');
const key = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const at = (day, h, m = 0) => { const d = new Date(day + 'T00:00:00'); d.setHours(h, m); return d; };
window.itemsFor = (day) => {
  const n = Number(day.slice(-2)) % 5;
  const out = [];
  for (let i = 0; i < n * 2; i++) out.push({ id: day + '-' + i, title: 'Visit ' + i, start: at(day, 7 + i), end: at(day, 8 + i, 30), time: '', meta: 'Someone', color: '#16a34a' });
  if (n === 3) out.push({ id: day + '-all', title: 'Roof install', start: at(day, 0), end: at(day, 0), allDay: true, time: 'All day', color: '#d97706' });
  return out;
};
window.people = (day) => Array.from({ length: 6 + (Number(day.slice(-2)) % 7) * 3 }, (_, i) => ({ assignee_id: 'organization_user:' + i, name: 'Person ' + i, kind: 'organization_user', status: i % 5 === 0 ? 'off' : 'on', off: i % 5 === 0 ? [{ source: 'block', reason: 'Day off' }] : [], available: [], hours_defined: false }));
window.saved = [];
// The published schedule the day's first tile reads (schedule-views/source.js), from the same items.
window.scheduleRead = (name, args) => {
  if (name !== 'items') return { status: 'ready', value: { rows: [] } };
  const items = [];
  for (let d = new Date(args.from + 'T00:00:00'); key(d) <= args.until; d.setDate(d.getDate() + 1)) for (const one of window.itemsFor(key(d))) {
    const end = one.allDay ? at(key(d), 24) : one.end;
    items.push({ id: one.id, kind: one.allDay ? 'job' : 'visit', span: false, type_id: '', type: '', title: one.title, project_id: 'p_' + one.id, project_title: one.title, address: '', place: null, department_ids: [], branch_id: 'default', start: one.start.toISOString(), end: end.toISOString(), all_day: !!one.allDay, minutes: (end - one.start) / 60000, parent_id: '', depends_on: [], assignees: [], equipment: [], color: one.color, icon: '', status: 'scheduled', locked: false, done: false, floating: false, repeats: false, confirmation: '', revision: 1, can_edit: true });
  }
  return { status: 'ready', value: { timezone: 'America/New_York', can_edit: true, items, lanes: [], departments: [] } };
};
window.PlatformAPI = { publication: { read: async (orgId, { export: name, args }) => window.scheduleRead(name, args) }, preferences: { get: async () => ({ preferences: {} }), patch: async (body) => { window.saved.push(body); return {}; } } };
window.FirstMateAvailability = { effective: async (orgId, { date }) => ({ rows: window.people(date) }), toggleDay: async () => {}, openWindow() {}, categoryLabel: () => '' };
window.host = {
  items: (day) => window.itemsFor(day),
  openItem(item) { window.openedItem = item.id; },
  statChoices: () => [{ id: 'sales_made', label: 'Sales', icon: 'fa-handshake' }, { id: 'jobs_done', label: 'Jobs done', icon: 'fa-check' }],
  stats: (day) => ({ defs: window.host.statChoices(), format: (id) => id === 'sales_made' ? String(Number(day.slice(-2)) % 4) : '2' }),
  subscribe: () => () => {}
};
</script>
<script src="/libraries/platform-dashboard/dashboard.js"></script>
<script src="/libraries/platform-widgets/runtime.js"></script>
<script src="/libraries/day-view/day-view.js"></script>
</head><body></body></html>`;

// The real availability library and shared time picker against an in-memory stand-in for the publication layer: the
// stand-in turns part of a day into its exact interval the way the server does (the page runs in New York time).
const BLOCK_HARNESS = HARNESS.replace(/window\.FirstMateAvailability = [^\n]*\n/, '').replace('<script src="/libraries/platform-dashboard/dashboard.js"></script>', `<script>
window.store = []; window.invoked = [];
const local = (date, clock) => { const [h, m] = (clock || '00:00').split(':').map(Number); const d = new Date(date + 'T00:00:00'); d.setHours(h, m, 0, 0); return d; };
const nextDay = (date) => { const d = new Date(date + 'T12:00:00'); d.setDate(d.getDate() + 1); return key(d); };
window.PlatformAPI.publication = {
  async read(orgId, { provider, export: name, args }) {
    if (provider === 'schedule') return window.scheduleRead(name, args);
    if (name === 'entries') return { status: 'ready', value: window.store.slice() };
    const dayStart = local(args.date), dayEnd = local(nextDay(args.date));
    const rows = ['ana', 'ben'].map((id) => {
      const k = 'organization_user:' + id, off = [], spans = [];
      for (const e of window.store) {
        if (e.target.id !== k || e.kind !== 'block') continue;
        const from = e.all_day ? local(e.start_date) : new Date(e.from), until = e.all_day ? local(nextDay(e.end_date)) : new Date(e.until);
        if (until <= dayStart || from >= dayEnd) continue;
        off.push({ source: 'block', reason: e.reason, entry_id: e.id }); spans.push([Math.max(from, dayStart), Math.min(until, dayEnd)]);
      }
      const covered = spans.reduce((n, [a, b]) => n + (b - a), 0), whole = dayEnd - dayStart;
      const available = spans.length && covered < whole ? [[dayStart.getTime(), spans[0][0]], [spans[0][1], dayEnd.getTime()]].filter(([a, b]) => b > a).map(([a, b]) => ({ from: new Date(a).toISOString(), until: new Date(b).toISOString() })) : [];
      return { assignee_id: k, name: id.toUpperCase(), kind: 'organization_user', status: !spans.length ? 'on' : covered >= whole ? 'off' : 'partial', off, available, hours_defined: false };
    });
    return { status: 'ready', value: { rows } };
  },
  async invoke(orgId, action, target, input) {
    window.invoked.push({ action, input });
    if (action.endsWith('.remove')) { window.store = window.store.filter((e) => e.id !== input.id); return { status: 'succeeded', value: { id: input.id, removed: true } }; }
    const { date, start, end, expected_revision, ...rest } = input;
    const entry = { ...rest, id: input.id || 'e' + (window.store.length + window.invoked.length), revision: (expected_revision || 0) + 1 };
    if (date) Object.assign(entry, { from: local(date, start).toISOString(), until: (end ? local(date, end) : local(nextDay(date))).toISOString() });
    window.store = window.store.filter((e) => e.id !== entry.id).concat(entry);
    return { status: 'succeeded', value: entry };
  }
};
</script>
<script src="/libraries/availability/firstmate-availability.js"></script>
<script src="/libraries/date-time-picker/date-time-picker.js"></script>
<script src="/libraries/platform-dashboard/dashboard.js"></script>`);

let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(async () => { await browser?.close(); });

async function open(width, height, harness = HARNESS) {
  const page = await browser.newPage({ viewport: { width, height }, timezoneId: 'America/New_York' });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/h.html') return route.fulfill({ status: 200, contentType: 'text/html', body: harness });
    const type = url.pathname.endsWith('.css') ? 'text/css' : url.pathname.endsWith('.json') ? 'application/json' : 'application/javascript';
    try { return route.fulfill({ status: 200, contentType: type, body: await readFile(path.join(PUBLIC, url.pathname)) }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  await page.goto('http://day.test/h.html');
  await page.evaluate(() => window.FirstMateDayView.open({ orgId: 'org_1', date: '2026-12-10', host: window.host }));
  await page.waitForSelector('.fdv-av-row');
  await page.waitForTimeout(400);
  page.errors = errors;
  return page;
}

const measure = (page) => page.evaluate(() => {
  const main = document.querySelector('.fdv-main');
  return {
    tiles: [...document.querySelectorAll('.fdv .fmd-tile')].map((t) => Math.round(t.getBoundingClientRect().height)),
    held: !!document.querySelector('[data-fmd-held]'),
    outerScroll: main.scrollHeight - main.clientHeight,
    drawn: /Visit|Roof/.test(document.querySelector('.fdv .fsw-body')?.innerText || ''),
    own: document.querySelectorAll('.fdv .fsw-head :is([data-fsw-step],[data-fsw-range])').length,
    title: document.querySelector('.fdv-title')?.textContent || ''
  };
});

for (const [width, height] of [[1280, 720], [1280, 800], [1920, 1080]]) {
  test(`day window at ${width}x${height}: flipping through days keeps every tile's height, no outer scroll`, async () => {
    const page = await open(width, height);
    await page.waitForTimeout(600);
    const first = await measure(page);
    assert.equal(first.tiles.length, 3);
    assert.ok(first.outerScroll <= 1, `the three widgets fit the window (outer scroll ${first.outerScroll}px)`);
    const mounts = await page.evaluate(() => document.querySelectorAll('.fdv .fm-widget').length);
    const seen = [];
    for (let i = 0; i < 10; i++) {
      await page.click('.fdv [aria-label="Next day"]');
      await page.waitForTimeout(250);
      const now = await measure(page);
      seen.push(now);
      assert.equal(now.held, false, `no held layout on ${now.title}`);
      assert.ok(now.outerScroll <= 1, `no outer scroll on ${now.title}`);
      assert.ok(now.tiles[2] > 40, `the numbers are shown on ${now.title}`);
      assert.equal(now.own, 0, 'the window moves the day, not its schedule tile');
    }
    // The window's size does not change with the day, so neither do the rows.
    assert.ok(seen.filter((s) => s.drawn).length >= 6, 'the schedule tile follows the day');
    const rows = new Set(seen.map((s) => s.tiles.join(',')));
    assert.ok(rows.size <= 2, `tile heights hold across days (saw ${[...rows].join(' | ')})`);
    const top = seen.map((s) => s.tiles[0]);
    assert.ok(Math.max(...top) - Math.min(...top) <= 20, `the top row never grows from day to day (${top.join(', ')})`);
    // A day change refreshes the widgets in place: same widget roots, none added.
    assert.equal(await page.evaluate(() => document.querySelectorAll('.fdv .fm-widget').length), mounts);
    const sales = await page.evaluate(() => document.querySelector('.fdv-st-cell strong')?.textContent);
    assert.equal(sales, String(20 % 4), 'the numbers follow the day');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `day-view-${width}.png`) });
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}

test('the numbers show the schedule\'s stats, or the standard placeholder when it has none', async () => {
  const page = await open(1280, 800);
  const cells = await page.$$eval('.fdv-st-cell small', (els) => els.map((e) => e.textContent));
  assert.deepEqual(cells, ['Sales', 'Jobs done']);
  await page.evaluate(() => { window.host.statChoices = () => []; window.FirstMateDayView.active()?.refresh?.(); });
  await page.click('.fdv [aria-label="Next day"]');
  await page.waitForSelector('.fdv .fmd-placeholder');
  await page.close();
});

test('a window saved with the old timeline opens with the schedule, and an item opens in the schedule behind it', async () => {
  const page = await open(1280, 800, HARNESS.replace("preferences: {} })", "preferences: { dashboard_layouts: { 'schedule.day': { widgets: [{ id: 'old', kind: 'platform_widget', span: 7, options: { widget: 'schedule.day_timeline@1' } }, { id: 'who', kind: 'platform_widget', span: 5, options: { widget: 'schedule.day_availability@1' } }] } } } })"));
  await page.evaluate(() => window.FirstMateDayView.active().close({ quiet: true }));
  await page.evaluate(() => window.FirstMateDayView.open({ orgId: 'org_1', date: '2026-12-12', host: window.host }));
  await page.waitForSelector('.fdv .fsw-body');
  await page.locator('.fdv .fsw-body').getByText('Visit 0').first().click();
  await page.waitForFunction(() => window.openedItem);
  assert.equal(await page.evaluate(() => window.openedItem), '2026-12-12-0');
  assert.deepEqual(page.errors, []);
  await page.close();
});

async function block(page, name, { allDay, start, end }) {
  await page.click(`.fdv [data-fdv-toggle="organization_user:${name}"]`);
  await page.waitForSelector('.fdv-pop');
  if (allDay !== undefined) await page.setChecked('.fdv-pop [data-all]', allDay);
  if (start) await page.fill('.fdv-pop [data-start]', start);
  if (end) await page.fill('.fdv-pop [data-end]', end);
  await page.click('.fdv-pop [data-save]');
  await page.waitForSelector('.fdv-pop', { state: 'detached' });
  await page.waitForTimeout(200);
  return page.evaluate(() => window.invoked.at(-1).input);
}
const rowOf = (page, name) => page.$eval(`.fdv [data-fdv-toggle="organization_user:${name}"]`, (b) => { const row = b.closest('.fdv-av-row'); return { status: row.querySelector('.fdv-dot').className.replace('fdv-dot', '').trim(), why: row.querySelector('small')?.textContent || '', button: b.textContent.trim() }; });

test('Block opens a popover: all day, start only, end only, start and end; a blocked person can be edited or unblocked', async () => {
  const page = await open(1280, 800, BLOCK_HARNESS);
  // All day.
  const all = await block(page, 'ana', { allDay: true });
  assert.deepEqual([all.all_day, all.start_date, all.end_date], [true, '2026-12-10', '2026-12-10']);
  assert.deepEqual(await rowOf(page, 'ana'), { status: 'off', why: 'Day off', button: 'Blocked' });
  // Clicking the blocked person's button edits that block: start only, from 1 PM to the end of the day.
  const startOnly = await block(page, 'ana', { start: '13:00' });
  assert.deepEqual([startOnly.id, startOnly.all_day, startOnly.date, startOnly.start, startOnly.end], [all.id || startOnly.id, false, '2026-12-10', '13:00', undefined]);
  assert.equal(await page.evaluate(() => window.store.length), 1, 'one entry, edited in place');
  let row = await rowOf(page, 'ana');
  assert.equal(row.status, 'partial');
  assert.match(row.why, /12:00\sAM.1:00\sPM/, 'Part of the day shows their hours');
  // The popover shows what is saved.
  await page.click('.fdv [data-fdv-toggle="organization_user:ana"]');
  await page.waitForSelector('.fdv-pop');
  assert.deepEqual(await page.$eval('.fdv-pop', (el) => [el.querySelector('[data-all]').checked, el.querySelector('[data-start]').value, el.querySelector('[data-end]').value]), [false, '13:00', '']);
  // The shared time picker opens inside the popover and does not close it.
  await page.click('.fdv-pop [data-start]');
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => !!document.querySelector('.fdv-pop fm-date-time-picker')), true, 'the shared picker');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  if (await page.$('.fdv-pop')) await page.keyboard.press('Escape');
  await page.waitForSelector('.fdv-pop', { state: 'detached' });
  // End only: from the start of the day until 10:30.
  const endOnly = await block(page, 'ben', { allDay: false, end: '10:30' });
  assert.deepEqual([endOnly.all_day, endOnly.date, endOnly.start, endOnly.end], [false, '2026-12-10', undefined, '10:30']);
  row = await rowOf(page, 'ben');
  assert.equal(row.status, 'partial');
  assert.match(row.why, /^10:30\sAM/);
  // Start and end; an end before the start cannot be saved.
  await page.click('.fdv [data-fdv-toggle="organization_user:ben"]');
  await page.waitForSelector('.fdv-pop');
  await page.fill('.fdv-pop [data-start]', '15:00');
  await page.fill('.fdv-pop [data-end]', '09:00');
  assert.equal(await page.$eval('.fdv-pop [data-save]', (b) => b.disabled), true);
  await page.fill('.fdv-pop [data-end]', '17:00');
  await page.click('.fdv-pop [data-save]');
  await page.waitForSelector('.fdv-pop', { state: 'detached' });
  await page.waitForTimeout(200);
  const both = await page.evaluate(() => window.invoked.at(-1).input);
  assert.deepEqual([both.id, both.start, both.end], [endOnly.id || both.id, '15:00', '17:00']);
  const saved = await page.evaluate(() => window.store.find((e) => e.target.id === 'organization_user:ben'));
  assert.deepEqual([saved.from, saved.until], ['2026-12-10T20:00:00.000Z', '2026-12-10T22:00:00.000Z'], 'the exact interval in New York time');
  // Remove.
  await page.click('.fdv [data-fdv-toggle="organization_user:ben"]');
  await page.click('.fdv-pop [data-remove]');
  await page.waitForSelector('.fdv-pop', { state: 'detached' });
  await page.waitForTimeout(200);
  assert.deepEqual(await rowOf(page, 'ben'), { status: 'on', why: '', button: 'Block' });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the Block popover fits a phone', async () => {
  const page = await open(375, 740, BLOCK_HARNESS);
  await page.click('.fdv [data-fdv-toggle="organization_user:ana"]');
  await page.waitForSelector('.fdv-pop');
  const box = await page.$eval('.fdv-pop', (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; });
  assert.ok(box.left >= 0 && box.right <= 375 && box.top >= 0 && box.bottom <= 740, JSON.stringify(box));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'day-view-block-phone.png') });
  await page.close();
});
