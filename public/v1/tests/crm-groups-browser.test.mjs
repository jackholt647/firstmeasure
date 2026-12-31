import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// The leads list as groups that fold, rows fetched as they are reached, and Lost on the board (GP-772;
// docs/architecture/crm.md, "What a query sends" and "Lost and Cancelled on a leads board"), in a real browser against
// the in-process server. Run with CRM_SCREENSHOTS=<dir> to keep pictures.
// node --experimental-sqlite --import tsx --test tests/crm-groups-browser.test.mjs

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://crm.test', SHOTS = process.env.CRM_SCREENSHOTS || '', LEADS = 48;
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const cookieOf = (header, name) => [header].flat().find((v) => v?.startsWith(`${name}=`))?.split(';')[0].split('=').slice(1).join('=') || '';
let app = null, root = '', session = null, orgId = '', browser = null, first = '', second = '';

const inject = async (method, url, payload) => {
  const response = await app.inject({ method, url, payload, headers: { cookie: `fm_platform_session=${session.session}; fm_platform_session_csrf=${session.csrf}`, 'x-platform-csrf': decodeURIComponent(session.csrf) } });
  assert.ok(response.statusCode < 400, `${method} ${url}: ${response.statusCode} ${response.body}`);
  return JSON.parse(response.body || 'null');
};
const query = (body) => inject('POST', `/v1/crm/organizations/${orgId}/query`, { collection: 'opportunities', ...body });

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'firstmate-crm-groups-'));
  Object.assign(process.env, {
    NODE_ENV: 'test', PLATFORM_HEARTBEAT_DISABLED: '1', WORK_SCHEDULER_DISABLED: '1', FIRSTMEASURE_JOB_WORKERS: '0', EMAIL_OUTBOUND_DISABLED: '1', V1_LOG_LEVEL: 'error', CORS_ALLOWED_ORIGINS: ORIGIN,
    PLATFORM_STORAGE_ROOT: path.join(root, 'platform'), CRM_STORAGE_ROOT: path.join(root, 'crm'), PRICEBOOK_STORAGE_ROOT: path.join(root, 'pricebook'),
    FIRSTMEASURE_STORAGE_ROOT: path.join(root, 'firstmeasure'), FIRSTMEASURE_INDEX_DB_PATH: path.join(root, 'firstmeasure', 'projects_index.sqlite')
  });
  app = await (await import('../src/app.js')).buildApp();
  await app.ready();
  const { nextTestPhone, enableExpandedPlatformFixture } = await import('./helpers/platform-fixture.js');
  const suffix = Math.random().toString(36).slice(2, 8);
  const registered = await app.inject({ method: 'POST', url: '/v1/platform/auth/register', payload: { phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: 'correct horse battery staple', name: 'Dana Owner', company: 'Summit Roofing', organization_id: `org_crm_groups_${suffix}` } });
  assert.ok(registered.statusCode < 400, registered.body);
  orgId = JSON.parse(registered.body).organization.id;
  session = { session: cookieOf(registered.headers['set-cookie'], 'fm_platform_session'), csrf: cookieOf(registered.headers['set-cookie'], 'fm_platform_session_csrf') };
  await enableExpandedPlatformFixture(orgId, { 'platform.manual_project_stage_movement': true });
  const { receiveLead } = await import('../leads/receive.js');
  const { drainWorkEvents } = await import('../work/engine.js');
  const { setOpportunityOutcome } = await import('../work/opportunities.js');
  for (let i = 1; i <= LEADS; i++) await receiveLead(orgId, { project_id: `lead_${i}`, source: { kind: 'web_form' }, address: `${i} Elm St`, title: `${i} Elm St`, contacts: [{ name: `Lead Number ${i}`, email: `lead${i}@example.test` }] });
  await drainWorkEvents();
  const rows = (await query({ definition: { filter: { match: 'all', rules: [] }, group_by: 'stage_id' }, limit: 1000 }));
  const template = rows.rows[0].scope_template_id, stages = rows.groups.filter((g) => g.value.startsWith(`${template}:`)).map((g) => g.value);
  [first, second] = stages;
  for (const row of rows.rows.slice(0, 5)) await inject('PUT', `/v1/work/organizations/${orgId}/plans/${row.plan_id}/manual-stage`, { stage_id: second.split(':')[1] });
  for (const row of rows.rows.slice(-3)) await setOpportunityOutcome(orgId, { project_id: row.project_id, outcome: 'lost', reason: 'Price' });
  await drainWorkEvents();
  await inject('POST', `/v1/crm/organizations/${orgId}/views`, { name: 'All my leads', collection: 'opportunities', definition: { filter: { match: 'all', rules: [{ field: 'state', operator: 'in', value: ['new_lead', 'open'] }] }, sort: [{ key: 'created_at', dir: 'desc' }], group_by: 'stage_id', layout: 'list', layouts: ['list', 'overview', 'board', 'tiles'], columns: [] } });
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
});
after(async () => {
  await browser?.close();
  if (app) await app.close();
  await (await import('./helpers/platform-fixture.js')).closePlatformFixtureStores();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => null);
});

const SCRIPTS = ['platform-language/platform-language', 'platform-terminology/platform-terminology', 'platform-api/platform-api', 'platform-ui/platform-ui', 'conditions/conditions', 'app-runtime/slot-resolve', 'list-actions/list-actions', 'list-actions/handlers-core', 'apps/crm/actions', 'stage-board/stage-board', 'app-runtime/app-chrome', 'apps/crm/app'];
const page$ = () => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{--primary:#d93025;--primary-rgb:217,48,37}html,body{margin:0;height:100%;font-family:Arial,sans-serif}#main{height:100vh}</style>
<script>window.__APP={orgId:'${orgId}'};window.FirstMateEmbeddableApps={registerApp(def){window.__crm=def;}};</script>${SCRIPTS.map((s) => `<script src="/libraries/${s}.js"></script>`).join('')}</head><body><div id="main"></div><script>window.__crm.mount({roots:{main:document.getElementById('main')},orgId:'${orgId}'});</script></body></html>`;

/** The CRM on the view, with every /query it sends. */
async function openView(viewport) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' }), asked = [], errors = [];
  await context.addCookies([{ name: 'fm_platform_session', value: session.session, url: ORIGIN }, { name: 'fm_platform_session_csrf', value: session.csrf, url: ORIGIN }]);
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === '/crm.html') return route.fulfill({ contentType: 'text/html', body: page$() });
    if (url.pathname.startsWith('/v1/')) {
      const response = await app.inject({ method: request.method(), url: url.pathname + url.search, payload: request.postData() || undefined, headers: { ...request.headers(), host: 'crm.test' } });
      if (url.pathname.endsWith('/query')) asked.push({ body: JSON.parse(request.postData()), status: response.statusCode, rows: JSON.parse(response.body).rows });
      return route.fulfill({ status: response.statusCode, headers: { 'content-type': String(response.headers['content-type'] || 'application/json') }, body: response.body });
    }
    try { return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'application/octet-stream', body: await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))) }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${ORIGIN}/crm.html`);
  await page.waitForSelector('.crm-rail', { state: 'attached' });
  await page.locator('.crm-view-pick').click();
  await page.locator('.crm-rail').getByText('All my leads', { exact: true }).click();
  await page.waitForSelector('.crm-grouped');
  return { page, asked, errors };
}
const shot = async (page, name) => { if (!SHOTS) return; await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const head = (value) => `[data-fold-group="${value}"]`, rowsOf = (value) => `[data-rows-of="${value}"] tr[data-row]`;

test('the leads list: groups fold, stay folded, load as they are reached, and a box covers rows not loaded', async () => {
  const { page, asked, errors } = await openView({ width: 1300, height: 700 });
  const open = LEADS - 3, inFirst = open - 5;
  // The view it opens on first is an overview whose widgets may still be reading: this one's own read asks by group.
  const sent = asked.findLast((one) => one.body.per_group);
  assert.deepEqual([sent.body.per_group, sent.body.ends, sent.rows.length], [30, true, 35], 'the first rows of each stage, not every lead');
  assert.ok(sent.body.row_fields.length && !('open_opportunities' in sent.rows[0]), 'only the fields that are drawn');
  assert.equal(await page.locator(`${head(first)} .crm-group-count`).textContent(), String(inFirst), 'a header counts the whole group');
  assert.equal(await page.locator(rowsOf(first)).count(), 30);
  assert.equal(await page.locator(head('end:lost')).getAttribute('aria-expanded'), 'false', 'Lost is there, folded');
  await shot(page, 'groups-1-list');
  // Reached by scrolling, the rest of the group arrives, once, in order.
  await page.locator(rowsOf(first)).nth(22).scrollIntoViewIfNeeded();
  await page.waitForFunction(([s, n]) => document.querySelectorAll(s).length === n, [rowsOf(first), inFirst]);
  assert.deepEqual([asked.at(-1).body.group, asked.at(-1).body.offset], [first, 30]);
  const ids = await page.locator(rowsOf(first)).evaluateAll((els) => els.map((el) => el.dataset.row));
  assert.deepEqual(ids, (await query({ definition: { ...sent.body.definition }, limit: 1000 })).rows.filter((r) => r.stage_id === first).map((r) => r.id), 'the same leads in the same order as the whole list');
  // Folded, it stays folded through a refresh and a reload, and its rows are not asked for.
  await page.locator('.crm-content').evaluate((el) => { el.scrollTop = 0; });
  await page.locator(head(first)).click();
  assert.equal(await page.locator(rowsOf(first)).count(), 0);
  await page.reload();
  await page.waitForSelector('.crm-view-pick');
  await page.locator('.crm-view-pick').click();
  await page.locator('.crm-rail').getByText('All my leads', { exact: true }).click();
  await page.waitForSelector('.crm-grouped');
  assert.equal(await page.locator(head(first)).getAttribute('aria-expanded'), 'false');
  assert.equal(asked.at(-1).body.group_limits[first], 0);
  assert.equal(await page.locator(rowsOf(second)).count(), 5);
  // Its box takes every lead in it, loaded or not; the list's box takes the view's leads, and not the lost ones.
  await page.locator(`[data-select-group="${first}"]`).click();
  await page.waitForFunction((n) => document.querySelector('.crm-bulkbar')?.textContent.includes(`${n} `), inFirst);
  assert.equal(await page.locator('[data-select-all]').evaluate((el) => el.indeterminate), true);
  await page.locator('[data-select-all]').click();
  await page.waitForFunction((n) => document.querySelector('.crm-bulkbar')?.textContent.includes(`${n} `), open);
  assert.equal(await page.locator('[data-select-group="end:lost"]').isChecked(), false);
  await page.locator('[data-select-all]').click();
  // Lost opens and brings its leads into view.
  await page.locator(head('end:lost')).click();
  await page.waitForFunction((s) => document.querySelectorAll(s).length === 3, rowsOf('end:lost'));
  await shot(page, 'groups-2-lost');
  assert.deepEqual(errors, []);
  await page.context().close();
});

test('the board: Lost is a column after the stages; a lead is dropped on it with a reason and dragged out again', async () => {
  const { page, asked, errors } = await openView({ width: 2000, height: 700 });
  await page.locator('.crm-head [data-layout="board"]').click();
  await page.waitForSelector('.crm-board .crm-col[data-col="end:lost"]');
  const count = (value) => page.locator(`.crm-col[data-col="${value}"] .fm-stage-count, .crm-col[data-col="${value}"] .crm-col-count`).first().textContent().then((t) => Number(t.replace(/\D/g, '')));
  assert.equal(await page.locator('.crm-board .crm-col').last().getAttribute('data-col'), 'end:lost');
  assert.deepEqual([await count(first), await count('end:lost')], [LEADS - 8, 3]);
  await page.waitForFunction((v) => document.querySelectorAll(`.crm-col[data-col="${v}"] .crm-card`).length === 3, 'end:lost');
  await shot(page, 'groups-3-board');
  const card = page.locator(`.crm-col[data-col="${second}"] .crm-card`).first(), id = await card.getAttribute('data-row');
  await card.dragTo(page.locator('.crm-col[data-col="end:lost"] .crm-col-body'));
  await page.getByText('Why was it lost?').waitFor();
  await page.keyboard.type('Went with a neighbour');
  await page.keyboard.press('Enter');
  const lead = async () => (await query({ definition: { filter: { match: 'all', rules: [] }, group_by: 'stage_id' }, limit: 1000 })).rows.find((r) => r.id === id);
  const until = async (test) => { for (let i = 0; i < 60; i++) { const row = await lead(); if (test(row)) return row; await page.waitForTimeout(100); } return lead(); };
  const lost = await until((r) => r.state === 'lost');
  assert.deepEqual([lost.state, lost.lost_reason], ['lost', 'Went with a neighbour']);
  await page.waitForFunction((v) => document.querySelector(`.crm-col[data-col="end:lost"] [data-row="${v}"]`), id);
  assert.deepEqual([await count(second), await count('end:lost')], [4, 4]);
  // Out again: its scope starts over, on the stage it is dropped on.
  const before = asked.length;
  await page.locator(`.crm-col[data-col="end:lost"] [data-row="${id}"]`).dragTo(page.locator(`.crm-col[data-col="${second}"] .crm-col-body`));
  const back = await until((r) => r.state === 'open' && r.stage_id === second);
  assert.deepEqual([back.state, back.stage_id], ['open', second]);
  for (let i = 0; i < 50 && asked.length === before; i++) await page.waitForTimeout(100);
  await page.waitForFunction(([v, s]) => document.querySelector(`.crm-col[data-col="${s}"] [data-row="${v}"]`), [id, second]);
  assert.deepEqual([await count(second), await count('end:lost')], [5, 3]);
  assert.deepEqual(errors, []);
  await page.context().close();
});

test('on a phone the groups fold too, their header stays on top, and nothing scrolls sideways', async () => {
  const { page, errors } = await openView({ width: 390, height: 800 });
  await page.locator('.crm-content').evaluate((el) => { el.scrollTop = 900; });
  await page.waitForTimeout(200);
  const at = await page.evaluate((s) => { const c = document.querySelector('.crm-content'), h = document.querySelector(s).getBoundingClientRect(); return { gap: Math.abs(h.top - c.getBoundingClientRect().top), tall: h.height, over: c.scrollWidth - c.clientWidth }; }, head(first));
  assert.ok(at.gap <= 2 && at.tall >= 44 && at.over <= 1, JSON.stringify(at));
  await shot(page, 'groups-4-phone');
  await page.locator(head(first)).click();
  assert.equal(await page.locator(rowsOf(first)).count(), 0);
  assert.deepEqual(errors, []);
  await page.context().close();
});
