import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// Stats on the shared dashboard renderer (docs/architecture/dashboards.md): the Stats tab's views drawn by
// platform-dashboard with Stats' own kinds and chart renderers, its Edit layout button, an unbound widget's
// "not set up" state, and layout changes saved through the view. The Stats API is stubbed in the page.
// node --test tests/stats-dashboard-browser.test.mjs   (CHROME_PATH, DASH_SCREENSHOTS=<dir> for pictures)

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = process.env.DASH_SCREENSHOTS || '';

const HARNESS = `<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;height:100%;font-family:Inter,Arial,sans-serif}#root{height:100vh}</style>
<script>
window.registered = null;
window.FirstMateEmbeddableApps = { registerApp(app){ window.registered = app; } };
const sold = { source: 'projects', agg: 'count', filters: [{ field: 'sold_at', op: 'is_set' }], time: { field: 'sold_at' } };
window.view = { id: 'v1', title: 'Sales', icon: 'fa-chart-line', color: '#175cd3', definition: { title: 'Sales', time_default: 'this_month', widgets: [
  { id: 'leads', type: 'kpi', title: 'Leads', span: 3, format: 'number', metric: sold },
  { id: 'sold', type: 'kpi', title: 'Sold', span: 3, format: 'number', metric: sold },
  { id: 'trend', type: 'line', title: 'Trend', span: 6, format: 'number', metric: { ...sold, time: { field: 'sold_at', bucket: 'week' } } },
  { id: 'reps', type: 'leaderboard', title: 'By rep', span: 6, format: 'number', metric: { ...sold, group_by: 'source' } },
  { id: 'table_1', type: 'table', title: '', span: 6 }
] } };
window.saves = []; window.queries = [];
window.StatsAPI = {
  schema: async () => ({ schema: { users: [], templates: [], view_presets: [] }, sync: { backfill_done: true } }),
  views: {
    list: async () => ({ views: [JSON.parse(JSON.stringify(window.view))] }),
    save: async (orgId, id, body) => { window.saves.push(JSON.parse(JSON.stringify(body))); return { view: { ...window.view, definition: body.definition } }; },
    remove: async () => ({})
  },
  query: async (orgId, queries) => {
    window.queries.push(Object.keys(queries));
    const results = {};
    for (const key of Object.keys(queries)) {
      const spec = queries[key];
      results[key] = { rows: spec.time && spec.time.bucket ? [{ bucket: '2026-11-30', value: 3 }, { bucket: '2026-12-07', value: 5 }] : spec.group_by ? [{ group: 'website', value: 4 }, { group: 'referral', value: 2 }] : [{ value: 7 }] };
    }
    return { results, sync: { backfill_done: true } };
  },
  conversation: async () => ({ thread: { id: 't1' } })
};
</script>
<script src="/libraries/platform-dashboard/dashboard.js"></script>
<script src="/libraries/apps/stats/app.js"></script></head><body><div id="root"></div>
<script>
window.toasts = [];
window.app = window.registered.mount({ orgId: 'org_1', root: document.getElementById('root'), host: { showToast: (m) => window.toasts.push(m) } });
</script></body></html>`;

let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(async () => { await browser?.close(); });

async function open(width = 1280, height = 900){
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/h.html') return route.fulfill({ status: 200, contentType: 'text/html', body: HARNESS });
    try { return route.fulfill({ status: 200, contentType: 'application/javascript', body: await readFile(path.join(PUBLIC, url.pathname)) }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  await page.goto('http://stats.test/h.html');
  await page.waitForSelector('.fmd-tile[data-fmd-widget="trend"] svg');
  page.errors = errors;
  return page;
}
const boxes = (page) => page.$$eval('.fmd-tile', (ts) => Object.fromEntries(ts.map((t) => { const r = t.getBoundingClientRect(); return [t.dataset.fmdWidget, { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width) }]; })));
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

test('Stats views draw on the shared dashboard: spans, Stats renderers, period in the header, not set up', async () => {
  const page = await open();
  assert.equal(await page.$('.st-grid'), null, 'the old grid is gone');
  const by = await boxes(page);
  assert.equal(by.leads.y, by.sold.y, 'two 3s and a 6 share a row');
  assert.equal(by.leads.y, by.trend.y);
  assert.ok(Math.abs(by.trend.w - 2 * by.leads.w) < 20, 'a 6 is twice a 3');
  assert.equal(by.reps.y, by.table_1.y);
  assert.match(await page.textContent('.fmd-tile[data-fmd-widget="leads"] .fmd-body'), /7/, 'the KPI is drawn by Stats');
  assert.ok(await page.$('.fmd-tile[data-fmd-widget="leads"] .fmd-head [data-st-period="leads"]'), 'the period button is in the header');
  assert.match(await page.textContent('.fmd-tile[data-fmd-widget="table_1"] .fmd-placeholder'), /Not set up yet[\s\S]*Ask the assistant to set this up/);
  assert.ok(!(await page.evaluate(() => window.queries.flat())).some((key) => key.startsWith('table_1')), 'an unbound widget is never queried');
  // No assistant on this page: the button says how to get one.
  await page.click('.fmd-tile[data-fmd-widget="table_1"] [data-fmd-placeholder-action]');
  assert.match((await page.evaluate(() => window.toasts)).join(' '), /assistant/i);
  // A background refresh keeps every chart's DOM.
  const svgBefore = await page.$('.fmd-tile[data-fmd-widget="trend"] svg');
  await page.evaluate(() => window.app.refresh());
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate((el) => el.isConnected, svgBefore), true, 'an unchanged chart keeps its node');
  await shot(page, 'stats-dash-1280');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('Edit layout: add a table from the library, minimize and change a type, each saved through the view', async () => {
  const page = await open();
  await page.click('[data-st="edit-layout"]');
  await page.waitForSelector('.fmd.is-editing');
  assert.equal(await page.getAttribute('[data-st="edit-layout"]', 'aria-pressed'), 'true');
  await page.click('[data-fmd-add]');
  await page.click('.fmd-card[data-fmd-kind="table"]');
  assert.match(await page.innerHTML('.fmd-card[data-fmd-kind="table"] .fmd-thumb'), /<svg/, 'the library card has its picture');
  await page.click('[data-fmd-lib-add]');
  await page.waitForFunction(() => window.saves.length === 1);
  const added = await page.evaluate(() => window.saves[0].definition.widgets.at(-1));
  assert.equal(added.type, 'table', 'saved with its Stats type');
  assert.equal(added.kind, undefined, 'and no library field');
  assert.equal(added.metric, undefined, 'unbound');
  assert.equal(added.span, 12);
  assert.match(added.id, /^widget_\d+$/);
  await page.waitForSelector(`.fmd-tile[data-fmd-widget="${added.id}"] .fmd-placeholder`);
  await shot(page, 'stats-dash-edit');
  await page.click('[data-fmd-done]');

  // Minimize from the ⋯ menu.
  await page.click('.fmd-tile[data-fmd-widget="reps"] [data-fmd-menu]');
  await page.click('.fmd-pop [data-fmd-minimize="1"]');
  await page.waitForFunction(() => window.saves.length === 2);
  assert.equal(await page.evaluate(() => window.saves[1].definition.widgets.find((w) => w.id === 'reps').minimized), true);

  // Settings: the chart type changes the Stats type and keeps the metric.
  await page.click('.fmd-tile[data-fmd-widget="trend"] [data-fmd-menu]');
  await page.click('.fmd-pop [data-fmd-settings]');
  await page.selectOption('.fmd-settings select >> nth=0', 'bar');
  await page.waitForFunction(() => window.saves.length === 3);
  const trend = await page.evaluate(() => window.saves[2].definition.widgets.find((w) => w.id === 'trend'));
  assert.equal(trend.type, 'bar');
  assert.equal(trend.metric.time.bucket, 'week');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a widget\'s period menu opens above the tiles in the shared popover layer and saves its pick', async () => {
  const page = await open(1280, 700);
  await page.click('.fmd-tile[data-fmd-widget="reps"] [data-st-period="reps"]');
  await page.waitForSelector('.fmd-layer .st-period-pop');
  const placed = await page.evaluate(() => {
    const pop = document.querySelector('.st-period-pop'), tile = document.querySelector('.fmd-tile[data-fmd-widget="reps"]');
    const p = pop.getBoundingClientRect(), t = tile.getBoundingClientRect();
    const top = document.elementFromPoint(p.left + p.width / 2, p.top + Math.min(20, p.height / 2));
    return { inLayer: !!pop.closest('.fmd-layer'), inTile: tile.contains(pop), width: Math.round(p.width), onTop: pop.contains(top), within: p.right <= innerWidth && p.bottom <= innerHeight && p.left >= 0 && p.top >= 0, tileBottom: t.bottom };
  });
  assert.equal(placed.inLayer, true);
  assert.equal(placed.inTile, false, 'never inside the tile that would clip it');
  assert.ok(placed.width > 150, 'it has its own width');
  assert.equal(placed.onTop, true, 'drawn over the widgets');
  assert.equal(placed.within, true, 'inside the window');
  await shot(page, 'stats-dash-period-menu');
  await page.click('.st-period-pop [data-period="last_month"]');
  await page.waitForFunction(() => window.saves.some((save) => save.definition.widgets.find((w) => w.id === 'reps')?.time_preset === 'last_month'));
  assert.equal(await page.$('.st-period-pop'), null, 'the pick closes it');
  // Escape closes it too.
  await page.click('.fmd-tile[data-fmd-widget="leads"] [data-st-period="leads"]');
  await page.waitForSelector('.fmd-layer .st-period-pop');
  await page.keyboard.press('Escape');
  assert.equal(await page.$('.st-period-pop'), null);
  assert.equal(await page.getAttribute('[data-st-period="leads"]', 'aria-expanded'), 'false');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a narrow panel stacks every widget', async () => {
  const page = await open(560, 900);
  const by = await boxes(page);
  assert.ok(by.sold.y > by.leads.y, 'one per row');
  assert.ok(Math.abs(by.sold.w - by.leads.w) < 2);
  await page.close();
});
