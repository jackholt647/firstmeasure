import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// The list runner and the Lists actions (docs/architecture/list-actions.md, "Lists") in a real browser against the
// real server: a view worked as a worklist and saved, a saved list reopened from the CRM's views menu where it
// stopped, a call list made from a set and started, a flow list that plays its flow per entry and resumes on its
// run, and the runner over a page that is not the CRM, laid out by its own width.
// Run with LISTS_SCREENSHOTS=<dir> to keep a screenshot of each screen.
// node --experimental-sqlite --import tsx --test tests/list-runner-browser.test.mjs

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://lists.test';
const SHOTS = process.env.LISTS_SCREENSHOTS || '';
let app = null, storageRoot = '', session = null, orgId = '', userId = '';
const LEADS = ['runner_lead_a', 'runner_lead_b', 'runner_lead_c', 'runner_lead_d'];

const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.html': 'text/html' };
const cookieValue = (setCookie, name) => (Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : []).find((v) => v.startsWith(`${name}=`))?.split(';')[0].split('=').slice(1).join('=') || '';

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), 'firstmate-list-runner-browser-'));
  Object.assign(process.env, {
    NODE_ENV: 'test', PLATFORM_HEARTBEAT_DISABLED: '1', WORK_SCHEDULER_DISABLED: '1', FIRSTMEASURE_JOB_WORKERS: '0',
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, 'platform'), CRM_STORAGE_ROOT: path.join(storageRoot, 'crm'),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, 'firstmeasure'), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, 'firstmeasure', 'projects_index.sqlite'),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, 'pricebook'), EMAIL_OUTBOUND_DISABLED: '1', V1_LOG_LEVEL: 'error', CORS_ALLOWED_ORIGINS: ORIGIN
  });
  const { buildApp } = await import('../src/app.js');
  app = await buildApp();
  await app.ready();
  const { nextTestPhone, enableExpandedPlatformFixture } = await import('./helpers/platform-fixture.js');
  const suffix = Math.random().toString(36).slice(2, 8);
  const registered = await app.inject({ method: 'POST', url: '/v1/platform/auth/register', payload: {
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: 'correct horse battery staple', name: 'Dana Owner', company: 'Summit Roofing', organization_id: `org_lists_ui_${suffix}`
  } });
  assert.equal(registered.statusCode < 400, true, registered.body);
  orgId = JSON.parse(registered.body).organization.id;
  userId = JSON.parse(registered.body).user?.id || '';
  session = { session: cookieValue(registered.headers['set-cookie'], 'fm_platform_session'), csrf: cookieValue(registered.headers['set-cookie'], 'fm_platform_session_csrf') };
  await enableExpandedPlatformFixture(orgId);
  const { receiveLead } = await import('../leads/receive.js');
  for (const [i, id] of LEADS.entries()) await receiveLead(orgId, { project_id: id, source: { kind: 'web_form' }, address: `${i + 1} Elm St`, contacts: [{ name: `Person ${'ABCD'[i]}`, phone: `555-073-${1000 + i}`, email: `person${i}@example.test` }] });
  const flowStorage = await import('../flows/storage.js');
  await flowStorage.writeVersion(orgId, 'welcome_call', { name: 'Welcome call', kind: 'workflow', publish: true, authorId: userId,
    definition: { name: 'Welcome call', start: 'hello', steps: [{ id: 'hello', next: 'wrap', blocks: [{ id: 's', kind: 'say', text: 'Welcome aboard.' }] }, { id: 'wrap', blocks: [{ id: 't', kind: 'say', text: 'Thanks for choosing us.' }] }] } });
});
after(async () => {
  if (app) await app.close();
  await (await import('./helpers/platform-fixture.js')).closePlatformFixtureStores();
  await (await import('../platform/sql_store.js')).closeSqlStoresForTests();
  try { await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (error) { if (!['EBUSY', 'EPERM'].includes(error?.code)) throw error; }
});

const inject = async (method, url, payload) => {
  const response = await app.inject({ method, url, payload, headers: { cookie: `fm_platform_session=${session.session}; fm_platform_session_csrf=${session.csrf}`, 'x-platform-csrf': decodeURIComponent(session.csrf) } });
  assert.ok(response.statusCode < 400, `${method} ${url}: ${response.statusCode} ${response.body}`);
  return JSON.parse(response.body || 'null');
};
const lists = () => `/v1/lists/organizations/${orgId}`;

// The page: the libraries the portal loads, in its order, the real list actions library included.
const HEAD = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">
<style>:root{--primary:#d93025;--primary-rgb:217,48,37}html,body{margin:0;height:100%;font-family:Inter,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:#fff}#main{height:100vh}</style>
<script>window.__APP={orgId:'__ORG__'};window.FirstMateEmbeddableApps={registerApp(def){window.__crm=def;}};</script>
<script src="/libraries/platform-language/platform-language.js"></script>
<script src="/libraries/platform-terminology/platform-terminology.js"></script>
<script src="/libraries/platform-api/platform-api.js"></script>
<script src="/libraries/project-trays/project-trays.js"></script>
<script src="/libraries/flows/flow-player.js?v=test"></script>
<script src="/libraries/conditions/conditions.js"></script>
<script src="/libraries/app-runtime/slot-resolve.js"></script>
<script src="/libraries/list-actions/list-actions.js?v=test"></script>
<script src="/libraries/list-actions/handlers-core.js?v=test"></script>
<script src="/libraries/list-actions/list-actions-editor.js?v=test"></script>
<script src="/libraries/list-actions/list-runner.js?v=test"></script>
<script src="/libraries/list-actions/lists.js?v=test"></script>`;
const CRM_PAGE = `${HEAD}<script src="/libraries/apps/crm/actions.js?v=test"></script><script src="/libraries/apps/crm/app.js?v=test"></script>
</head><body><div id="main"><div data-portal-loading>Loading CRM...</div></div><script>window.__mounted=window.__crm.mount({roots:{main:document.getElementById('main')},orgId:'__ORG__'});</script></body></html>`;
const BARE_PAGE = `${HEAD}</head><body><div id="main"><h1>Another app</h1></div></body></html>`;

async function openPage(browser, viewport, html, ready) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await context.addCookies([{ name: 'fm_platform_session', value: session.session, url: ORIGIN }, { name: 'fm_platform_session_csrf', value: session.csrf, url: ORIGIN }]);
  const requests = [];
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== ORIGIN) return url.hostname.endsWith('cdnjs.cloudflare.com') ? route.continue().catch(() => route.abort()) : route.abort();
    if (url.pathname === '/harness.html') return route.fulfill({ status: 200, contentType: 'text/html', body: html.replaceAll('__ORG__', orgId) });
    if (url.pathname.startsWith('/v1/')) {
      requests.push(`${request.method()} ${url.pathname}`);
      const response = await app.inject({ method: request.method(), url: url.pathname + url.search, payload: request.postData() || undefined, headers: { ...request.headers(), host: 'lists.test' } });
      if (response.statusCode >= 400) console.log('API', request.method(), url.pathname + url.search, response.statusCode, response.body.slice(0, 400));
      return route.fulfill({ status: response.statusCode, headers: { 'content-type': String(response.headers['content-type'] || 'application/json') }, body: response.body });
    }
    try { const body = await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))); return route.fulfill({ status: 200, contentType: TYPES[path.extname(url.pathname)] || 'application/octet-stream', body }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${ORIGIN}/harness.html`);
  if (ready) await page.waitForSelector(ready, { timeout: 20000 }).catch(async (error) => { throw new Error(`${error.message}
page errors: ${errors.join(' | ') || 'none'}
page: ${(await page.evaluate(() => document.body.innerText).catch(() => '')).slice(0, 600)}`); });
  return { context, page, errors, requests };
}
async function shot(page, name) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}
const headCount = (page) => page.locator('.crm-wl-head .crm-dim').innerText();
const personName = (page) => page.locator('.crm-wl-person h2').innerText();
async function openMenu(page) {
  if (!(await page.evaluate(() => document.querySelector('.crm').classList.contains('rail-open')))) await page.locator('.crm-view-pick').click();
  await page.waitForFunction(() => document.querySelector('.crm').classList.contains('rail-open'));
}

test('lists: a worklist is worked and saved, a saved list resumes, a call list is made, a flow list plays per entry', async () => {
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }), headless: true });
  try {
    const { page, errors, requests } = await openPage(browser, { width: 1360, height: 860 }, CRM_PAGE, '.crm-content table, .crm-content .crm-empty, .crm-content .crm-board');
    assert.deepEqual(await page.evaluate(() => ['call_list', 'flow', 'worklist'].map((id) => window.FirstMateListActions.hasHandler(id))), [true, true, true], 'the Lists actions are registered');

    // ---- A view worked as a worklist: the runner draws in the CRM, with its look and keys -------------------
    // Work a set through the list actions library, as the view's and a stage's action button do.
    const everyone = LEADS.map((project_id) => ({ type: 'project', project_id }));
    await page.evaluate((s) => { window.__worklist = window.FirstMateListActions.run('worklist', { subjects: s, scope: { kind: 'view', view: { name: 'Estimate follow-ups' } }, orgId: window.__APP.orgId }); }, everyone);
    await page.waitForSelector('.crm-worklist.flr:not([hidden]) .crm-wl-body .crm-outcomes');
    assert.match(await headCount(page), /^1 of 4$/);
    const firstPerson = await personName(page);
    await shot(page, '01-worklist');
    // S skips, Back returns.
    await page.keyboard.press('s');
    await page.waitForFunction((name) => document.querySelector('.crm-wl-person h2') && document.querySelector('.crm-wl-person h2').textContent !== name, firstPerson);
    assert.match(await headCount(page), /^2 of 4$/);
    await page.locator('[data-wl-back]').click();
    await page.waitForFunction((name) => document.querySelector('.crm-wl-person h2')?.textContent === name, firstPerson);
    // A key typed into the note is a letter, not a skip.
    await page.waitForSelector('.crm-worklist [data-rn]');
    await page.locator('.crm-worklist [data-rn]').fill('sss');
    assert.equal(await personName(page), firstPerson);

    // ---- Save it: the same runner carries on as a saved list ----------------------------------------------
    page.once('dialog', (dialog) => dialog.accept('Estimate follow-ups'));
    await page.locator('[data-wl-save]').click();
    await page.waitForFunction(() => window.FirstMateListRunner.current()?.session.saved === true && !!window.FirstMateListRunner.current().session.row);
    await page.waitForSelector('.crm-worklist .crm-outcomes');
    const saved = (await inject('GET', `${lists()}/lists?mine=1`)).lists.find((l) => l.title === 'Estimate follow-ups');
    assert.deepEqual([saved.list_kind, saved.counts.total, saved.owner_user_id], ['mixed', 4, userId]);
    assert.equal(await page.locator('[data-wl-save]').count(), 0, 'a saved list has nothing to save');
    // Text them: the result is recorded and the entry is done.
    const worked = await page.evaluate(() => window.FirstMateListRunner.current().session.row.entry_id);
    await page.locator('.crm-worklist [data-rd="texted"]').click();
    await page.locator('.crm-worklist .crm-outcome').first().click();
    await page.locator('.crm-worklist [data-rsave]').click();
    await page.waitForFunction((id) => window.FirstMateListRunner.current()?.session.row?.entry_id && window.FirstMateListRunner.current().session.row.entry_id !== id, worked);
    let entries = (await inject('GET', `${lists()}/lists/${saved.key}`)).entries;
    assert.deepEqual([entries.find((e) => e.id === worked).state, entries.find((e) => e.id === worked).result.channel], ['done', 'text']);
    assert.match(await headCount(page), /^2 of 4$/);
    // Skip one (remembered on a worklist), then leave with Esc.
    const skipped = await page.evaluate(() => window.FirstMateListRunner.current().session.row.entry_id);
    await page.keyboard.press('s');
    await page.waitForFunction((id) => window.FirstMateListRunner.current()?.session.row?.entry_id !== id, skipped);
    const leftOn = await page.evaluate(() => window.FirstMateListRunner.current().session.row.entry_id);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.crm-worklist', { state: 'hidden' });
    entries = (await inject('GET', `${lists()}/lists/${saved.key}`)).entries;
    assert.equal(entries.find((e) => e.id === skipped).state, 'skipped');
    assert.ok(entries.every((e) => !e.claimed_by_user_id), 'closing lets go of the entry');

    // ---- It is in the views menu, and reopens where it stopped ---------------------------------------------
    await openMenu(page);
    const item = page.locator(`.crm-rail [data-open-list="${saved.key}"]`);
    await item.waitFor();
    assert.equal(await item.locator('.crm-rail-count').innerText(), '2', 'the menu shows how many are left');
    await shot(page, '02-views-menu-lists');
    await item.click();
    await page.waitForFunction(() => !!window.FirstMateListRunner.current()?.session.row);
    assert.equal(await page.evaluate(() => window.FirstMateListRunner.current().session.row.entry_id), leftOn, 'it resumes on the entry it stopped at');
    assert.match(await headCount(page), /^3 of 4$/);
    await page.locator('.crm-worklist [data-wl-close]').first().click();
    await page.waitForSelector('.crm-worklist', { state: 'hidden' });

    // ---- call_list: make a call list from a set, then start working it -------------------------------------
    const subjects = LEADS.slice(0, 3).map((project_id) => ({ type: 'project', project_id }));
    await page.evaluate((s) => { window.__callList = window.FirstMateListActions.run('call_list', { subjects: s, scope: { kind: 'stage', stage_title: 'Estimate sent' }, orgId: window.__APP.orgId, anchor: document.querySelector('.crm-head [data-crm-actions] [data-fla-button]') }); }, subjects);
    await page.waitForSelector('.fla-pop [data-fl-name]');
    assert.match(await page.locator('.fla-pop p').first().innerText(), /^3 to put on a call list\.$/);
    assert.match(await page.locator('.fla-pop [data-fl-name]').inputValue(), /^Estimate sent · /);
    await page.locator('.fla-pop [data-fl-name]').fill('Estimate sent calls');
    await shot(page, '03-call-list-form');
    await page.locator('.fla-pop [data-fl-go]').click();
    await page.waitForSelector('.fla-pop [data-fl-start]');
    assert.match(await page.locator('.fla-pop p').first().innerText(), /^3 added\.$/);
    const callList = (await inject('GET', `${lists()}/lists?kinds=call`)).lists.find((l) => l.title === 'Estimate sent calls');
    assert.deepEqual([callList.list_kind, callList.counts.pending, callList.metadata.origin.kind], ['call', 3, 'stage']);
    assert.ok((await inject('POST', `/v1/call-lists/organizations/${orgId}/call-lists/queue`, {})).columns.some((c) => c.key === callList.key), 'it is in the Calls tab too');
    await page.locator('.fla-pop [data-fl-start]').click();
    await page.waitForFunction((key) => window.FirstMateListRunner.current()?.session.listKey === key && !!window.FirstMateListRunner.current().session.row, callList.key);
    assert.deepEqual(await page.evaluate(() => window.__callList), { list_key: callList.key, added: 3 });
    await page.waitForSelector('.crm-worklist [data-wl-call]');
    // Adding the same people to it again adds nobody twice.
    await page.keyboard.press('Escape');
    await page.waitForSelector('.crm-worklist', { state: 'hidden' });
    await page.evaluate((s) => { window.__callList = window.FirstMateListActions.run('call_list', { subjects: s, scope: { kind: 'selection' }, orgId: window.__APP.orgId, anchor: document.querySelector('.crm-head [data-crm-actions] [data-fla-button]') }); }, [...subjects, { type: 'project', project_id: LEADS[3] }]);
    await page.waitForSelector('.fla-pop [data-fl-target]');
    await page.locator('.fla-pop [data-fl-target]').selectOption('new');
    assert.match(await page.locator('.fla-pop [data-fl-name]').inputValue(), /^Call list · /, 'a new call list with no stage or view is named by its kind');
    assert.deepEqual(await page.locator('.fla-pop .fla-foot button').evaluateAll((els) => els.map((el) => el.className)), ['fla-btn fla-small', 'fla-btn fla-small fla-primary'], 'the popover uses the buttons of the menu');
    await page.locator('.fla-pop [data-fl-target]').selectOption(callList.key);
    assert.equal(await page.locator('.fla-pop [data-fl-name]').count(), 0, 'an existing list needs no name');
    await page.locator('.fla-pop [data-fl-go]').click();
    await page.waitForSelector('.fla-pop [data-fl-start]');
    assert.match(await page.locator('.fla-pop p').first().innerText(), /^1 added\. 3 were already on it\.$/);
    await page.locator('.fla-pop [data-fl-cancel]').click();

    // ---- flow: a list that plays a flow per entry, and resumes on its run ----------------------------------
    page.once('dialog', (dialog) => dialog.accept());
    await page.evaluate((s) => { window.__flowList = window.FirstMateListActions.run({ id: 'flow:welcome_call', label: 'Welcome call', group: 'list', subjects: ['project', 'contact'], run: { kind: 'flow', flow_id: 'welcome_call', per: 'subject' } }, { subjects: s, scope: { kind: 'selection' }, orgId: window.__APP.orgId }); }, subjects.slice(0, 2));
    // The library asks first; yes makes the list and starts it.
    await page.waitForSelector('.crm-worklist [data-wl-flow] .fmf-foot [data-next]');
    assert.match((await inject('GET', `${lists()}/lists?kinds=flow`)).lists[0].title, /^Welcome call · /, 'a flow list is named for its flow');
    assert.equal(await page.locator('.crm-worklist [data-wl-fixed]').count(), 0, 'a flow list plays its flow, not the result form');
    await shot(page, '04-flow-list');
    const flowList = (await inject('GET', `${lists()}/lists?kinds=flow`)).lists[0];
    assert.deepEqual([flowList.list_kind, flowList.flow_id, flowList.counts.total], ['flow', 'welcome_call', 2]);
    const flowEntry = await page.evaluate(() => window.FirstMateListRunner.current().session.row.entry_id);
    const startedRun = (await inject('GET', `${lists()}/lists/${flowList.key}`)).entries.find((e) => e.id === flowEntry).flow_run_id;
    assert.ok(startedRun, 'the entry keeps the run it is worked with');
    // One step in, the person leaves; reopening the list returns to the same entry on the same run, at the same step.
    await page.locator('.crm-worklist .fmf-foot [data-next]').click();
    await page.waitForFunction(() => /Thanks for choosing us/.test(document.querySelector('.crm-worklist [data-wl-flow]')?.textContent || ''));
    await page.keyboard.press('Escape');
    await page.waitForSelector('.crm-worklist', { state: 'hidden' });
    await openMenu(page);
    await page.locator(`.crm-rail [data-open-list="${flowList.key}"]`).click();
    await page.waitForFunction(() => /Thanks for choosing us/.test(document.querySelector('.crm-worklist [data-wl-flow]')?.textContent || ''));
    assert.equal(await page.evaluate(() => window.FirstMateListRunner.current().session.row.entry_id), flowEntry);
    assert.equal(requests.filter((r) => r === `POST /v1/flows/organizations/${orgId}/runs`).length, 1, 'no second run was started for the entry');
    // Finishing the run finishes the entry and moves to the next, which starts a run of its own.
    await page.locator('.crm-worklist .fmf-foot [data-next]').click();
    await page.waitForSelector('.crm-worklist [data-wl-flow] [data-done]');
    await page.locator('.crm-worklist [data-wl-flow] .fmf-foot button').last().click();
    await page.waitForFunction((id) => window.FirstMateListRunner.current()?.session.row?.entry_id && window.FirstMateListRunner.current().session.row.entry_id !== id, flowEntry);
    await page.waitForSelector('.crm-worklist [data-wl-flow] .fmf-foot [data-next]');
    entries = (await inject('GET', `${lists()}/lists/${flowList.key}`)).entries;
    assert.deepEqual([entries.find((e) => e.id === flowEntry).state, entries.find((e) => e.id === flowEntry).result.flow_run_id], ['done', startedRun]);
    assert.equal(requests.filter((r) => r === `POST /v1/flows/organizations/${orgId}/runs`).length, 2);
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, [], errors.join('\n'));

    // ---- Outside the CRM: the runner covers the page, and lays itself out by its own width ----------------
    const bare = await openPage(browser, { width: 620, height: 800 }, BARE_PAGE, '#main h1');
    await bare.page.evaluate((key) => { window.__closed = window.FirstMateLists.openList({ key, title: 'Estimate sent calls' }); }, callList.key);
    await bare.page.waitForSelector('.flr-overlay .crm-wl-body .crm-outcomes');
    const columns = await bare.page.evaluate(() => getComputedStyle(document.querySelector('.flr-overlay .crm-wl-body')).gridTemplateColumns.split(' ').length);
    assert.equal(columns, 1, 'narrow: one column, by the runner\'s own width');
    await shot(bare.page, '05-overlay-narrow');
    await bare.page.setViewportSize({ width: 1300, height: 800 });
    await bare.page.waitForFunction(() => getComputedStyle(document.querySelector('.flr-overlay .crm-wl-body')).gridTemplateColumns.split(' ').length === 2);
    // A second person on the same list (here the same account in another page would hold the same claim, so the
    // server's two-worker behaviour is covered in tests/lists.test.ts); Esc closes and resolves what was done.
    await bare.page.locator('.flr-overlay').press('Escape');
    assert.deepEqual(await bare.page.evaluate(() => window.__closed), { worked: 0, skipped: 0, listKey: callList.key });
    assert.equal(await bare.page.locator('.flr-overlay').count(), 0);
    assert.deepEqual(bare.errors, [], bare.errors.join('\n'));
  } finally { await browser.close(); }
});
