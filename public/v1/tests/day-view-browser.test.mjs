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
window.PlatformAPI = { preferences: { get: async () => ({ preferences: {} }), patch: async (body) => { window.saved.push(body); return {}; } } };
window.FirstMateAvailability = { effective: async (orgId, { date }) => ({ rows: window.people(date) }), toggleDay: async () => {}, openWindow() {}, categoryLabel: () => '' };
window.host = {
  items: (day) => window.itemsFor(day),
  openItem() {},
  statChoices: () => [{ id: 'sales_made', label: 'Sales', icon: 'fa-handshake' }, { id: 'jobs_done', label: 'Jobs done', icon: 'fa-check' }],
  stats: (day) => ({ defs: window.host.statChoices(), format: (id) => id === 'sales_made' ? String(Number(day.slice(-2)) % 4) : '2' }),
  subscribe: () => () => {}
};
</script>
<script src="/libraries/platform-dashboard/dashboard.js"></script>
<script src="/libraries/platform-widgets/runtime.js"></script>
<script src="/libraries/day-view/day-view.js"></script>
</head><body></body></html>`;

let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(async () => { await browser?.close(); });

async function open(width, height) {
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/h.html') return route.fulfill({ status: 200, contentType: 'text/html', body: HARNESS });
    const type = url.pathname.endsWith('.json') ? 'application/json' : 'application/javascript';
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
    allDay: [...document.querySelectorAll('.fdv-tl-item.flat')].map((b) => b.scrollHeight - b.clientHeight),
    title: document.querySelector('.fdv-title')?.textContent || ''
  };
});

for (const [width, height] of [[1280, 800], [1600, 1000]]) {
  test(`day window at ${width}x${height}: flipping through days keeps every tile's height, no outer scroll`, async () => {
    const page = await open(width, height);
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
      assert.ok(now.allDay.every((h) => h <= 1), `all-day items are not squashed on ${now.title} (${now.allDay})`);
    }
    // The window's size does not change with the day, so neither do the rows.
    assert.ok(seen.some((s) => s.allDay.length), 'a day with all-day work was seen');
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
