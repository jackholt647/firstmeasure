import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// The CRM app (docs/architecture/crm.md, "The CRM app") in a real browser against the real
// server: the page loads platform-api.js and the app, and every /v1 request is answered by
// the in-process server. Run with CRM_SCREENSHOTS=<dir> to keep a screenshot of each screen.
// node --experimental-sqlite --import tsx --test tests/crm-app-browser.test.mjs

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://crm.test';
const SHOTS = process.env.CRM_SCREENSHOTS || '';
let app = null, storageRoot = '', session = null, orgId = '', userId = '';

const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.html': 'text/html' };
const cookieValue = (setCookie, name) => (Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : []).find((v) => v.startsWith(`${name}=`))?.split(';')[0].split('=').slice(1).join('=') || '';

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), 'firstmate-crm-app-browser-'));
  Object.assign(process.env, {
    NODE_ENV: 'test', PLATFORM_HEARTBEAT_DISABLED: '1', WORK_SCHEDULER_DISABLED: '1', FIRSTMEASURE_JOB_WORKERS: '0',
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, 'platform'), CRM_STORAGE_ROOT: path.join(storageRoot, 'crm'),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, 'firstmeasure'), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, 'firstmeasure', 'projects_index.sqlite'),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, 'pricebook'), EMAIL_OUTBOUND_DISABLED: '1', V1_LOG_LEVEL: 'error', CORS_ALLOWED_ORIGINS: ORIGIN
  });
  // The platform's list actions are config library data (tools/list-actions/defaults), written as an operator does.
  process.env.CONFIG_LIBRARY_SOURCE = 'store';
  const { buildApp } = await import('../src/app.js');
  app = await buildApp();
  await app.ready();
  const { saveEntry } = await import('../config-library/writes.js');
  const defaults = path.resolve(PUBLIC, '../tools/list-actions/defaults');
  for (const file of (await readdir(defaults)).filter((name) => name.endsWith('.json')).sort()) {
    const data = JSON.parse(await readFile(path.join(defaults, file), 'utf8'));
    await saveEntry({ kind: 'list_action', id: data.id, data }, { kind: 'person', id: 'operator@1m8.test' }, 'create');
  }
  const { nextTestPhone, enableExpandedPlatformFixture } = await import('./helpers/platform-fixture.js');
  const suffix = Math.random().toString(36).slice(2, 8);
  const registered = await app.inject({ method: 'POST', url: '/v1/platform/auth/register', payload: {
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: 'correct horse battery staple', name: 'Dana Owner', company: 'Summit Roofing', organization_id: `org_crm_ui_${suffix}`
  } });
  assert.equal(registered.statusCode < 400, true, registered.body);
  orgId = JSON.parse(registered.body).organization.id;
  userId = JSON.parse(registered.body).user?.id || '';
  session = { session: cookieValue(registered.headers['set-cookie'], 'fm_platform_session'), csrf: cookieValue(registered.headers['set-cookie'], 'fm_platform_session_csrf') };
  await enableExpandedPlatformFixture(orgId, { 'apps.assistant': true });
  await seed();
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

/** A roofing company a few weeks in: leads from every channel, some booked, some sold, some lost. */
async function seed() {
  const base = `/v1/crm/organizations/${orgId}`;
  await inject('POST', `${base}/presets/apply`, { industry: 'roofing', employees: 30, capabilities: true });
  // These tests look at the leads in every layout; the preset views offer only the ones that suit them (GP-735).
  const { crmViewStore } = await import('../crm/views.js');
  for (const [key, layout] of [['new_leads', 'list'], ['pipeline', 'board']]) {
    const row = await crmViewStore().prepare('SELECT definition_json FROM crm_views WHERE organization_id=? AND preset_key=?').get(orgId, key);
    await crmViewStore().prepare('UPDATE crm_views SET definition_json=?,revision=revision+1 WHERE organization_id=? AND preset_key=?')
      .run(JSON.stringify({ ...JSON.parse(row.definition_json), layout, layouts: [layout, ...['overview', 'list', 'board', 'pipeline', 'tiles', 'map'].filter((id) => id !== layout)] }), orgId, key);
  }
  const { receiveLead } = await import('../leads/receive.js');
  const { drainWorkEvents } = await import('../work/engine.js');
  const { updateProjectData } = await import('../platform/project_document_mutation.js');
  const { setOpportunityOutcome } = await import('../work/opportunities.js');
  const day = 86_400_000, now = Date.now();
  const leads = [
    ['Maria Gonzalez', '412 Birch Ln', { kind: 'web_form', page_url: 'https://summit.example.test/storm?utm_source=google&utm_campaign=hail&gclid=g1' }, 'insurance_roof_sale'],
    ['James Whitfield', '88 Ridge Rd', { kind: 'canvassing', provider: 'Canvassing' }, 'insurance_roof_sale'],
    ['Priya Shah', '7 Lakeview Ct', { kind: 'web_form', page_url: 'https://summit.example.test/?utm_source=facebook' }, 'sales_pipeline'],
    ['Tom Becker', '1550 Old Mill Rd', { kind: 'missed_call', provider: 'Phone' }, ''],
    ['Alicia Moreno', '300 Cedar St', { kind: 'referral' }, 'sales_pipeline'],
    ['Greg Olsen', '19 Fox Hollow', { kind: 'web_form' }, ''],
    ['Hannah Lee', '402 Summit Ave', { kind: 'canvassing', provider: 'Canvassing' }, 'insurance_roof_sale'],
    ['Robert King', '75 Harbor Dr', { kind: 'web_form', page_url: 'https://summit.example.test/?utm_source=google' }, 'sales_pipeline'],
    ['Sofia Rossi', '12 Vine St', { kind: 'live_chat', provider: 'Live chat' }, ''],
    ['Derek Chu', '980 Elm Park', { kind: 'missed_call', provider: 'Phone' }, 'sales_pipeline'],
    ['Nina Patel', '61 Meadow Way', { kind: 'web_form', page_url: 'https://summit.example.test/?utm_source=google&gclid=g2' }, 'insurance_roof_sale'],
    ['Carlos Ruiz', '233 Pine Ridge', { kind: 'referral' }, 'sales_pipeline']
  ];
  for (const [index, [name, address, source, scope]] of leads.entries()) {
    const projectId = `crm_ui_${index + 1}`;
    const [first, ...rest] = name.split(' ');
    await receiveLead(orgId, { project_id: projectId, source, address, title: address, contacts: [{ name, first_name: first, last_name: rest.join(' '), phone: `555-01${String(index).padStart(2, '0')}-${1000 + index * 37}`, email: `${first.toLowerCase()}@example.test` }] });
    await drainWorkEvents();
    if (scope && scope !== 'sales_pipeline') await inject('POST', `/v1/scopes/organizations/${orgId}/projects/${projectId}/scopes`, { template_id: scope }).catch(() => null);
    const events = index % 3 === 0 ? [] : [{ id: `ev_${index}`, title: index % 2 ? 'Roof inspection' : 'Sales appointment', start_at: new Date(now + ((index % 5) - 1) * day + 15 * 3600_000).toISOString(), end_at: new Date(now + ((index % 5) - 1) * day + 16.5 * 3600_000).toISOString(), status: 'scheduled', event_type_default_id: 'sales_appointment', appointment_configuration: { id: 'sales' }, confirmation: index % 4 ? 'pending' : 'confirmed', resource_refs: [] }];
    // Booking and holding the appointment are work events, as the scheduling writers record them.
    const { emitWorkEvent } = await import('../work/engine.js');
    for (const event of events) {
      const payload = { event_id: event.id, event_type_default_id: event.event_type_default_id, start_at: event.start_at, event: { ...event, assigned_user_ids: [userId] } };
      await emitWorkEvent({ organization_id: orgId, branch_id: 'default', project_id: projectId, type: 'project.event_scheduled', idempotency_key: `seed:${projectId}:${event.id}:scheduled`, payload, context: { actor_user_id: userId } });
      if (Date.parse(event.end_at) < now) await emitWorkEvent({ organization_id: orgId, branch_id: 'default', project_id: projectId, type: 'project.event.completed', idempotency_key: `seed:${projectId}:${event.id}:completed`, payload, context: {} });
    }
    await updateProjectData(orgId, projectId, (data) => ({
      ...data, events,
      ...(index % 4 === 1 ? { proposals: [{ proposal_id: `prop_${index}`, status: index === 1 ? 'signed' : 'sent', total_cents: 1_480_000 + index * 92_000 }] } : {}),
      ...(scope === 'insurance_roof_sale' ? { custom_field_values: { ...(data.custom_field_values || {}), claim: { status: index % 2 ? 'filed' : 'adjuster_scheduled', carrier: 'State Farm', number: `SF-${2210 + index}` } } } : {})
    }));
  }
  await drainWorkEvents();
  await setOpportunityOutcome(orgId, { project_id: 'crm_ui_2', outcome: 'won', reason: 'Signed' });
  await setOpportunityOutcome(orgId, { project_id: 'crm_ui_10', outcome: 'lost', reason: 'Price' });
  await setOpportunityOutcome(orgId, { project_id: 'crm_ui_12', outcome: 'lost', reason: 'Went with another contractor' });
  await drainWorkEvents();
  const meta = await inject('GET', `${base}/meta`);
  const again = meta.outcomes.find((o) => o.action === 'reschedule');
  for (const id of ['crm_ui_3', 'crm_ui_5', 'crm_ui_8']) await inject('POST', `${base}/results`, { project_id: id, disposition: 'voicemail', outcome_id: again.id, note: 'Left a voicemail about the inspection.' });
  const month = new Date().toISOString().slice(0, 8);
  await inject('PUT', `${base}/spend/new`, { source_id: 'google_ads', period_start: `${month}01`, period_end: `${month}28`, amount_cents: 420000 });
  await inject('PUT', `${base}/spend/new`, { source_id: 'meta_ads', period_start: `${month}01`, period_end: `${month}28`, amount_cents: 150000 });
}

const HARNESS = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">
<style>:root{--primary:#d93025;--primary-rgb:217,48,37}html,body{margin:0;height:100%;font-family:Inter,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:#fff}#main{height:100vh}</style>
<script>window.__APP={orgId:'__ORG__'};window.FirstMateEmbeddableApps={registerApp(def){window.__crm=def;}};</script>
<script src="/libraries/platform-language/platform-language.js"></script>
<script src="/libraries/platform-terminology/platform-terminology.js"></script>
<script src="/libraries/platform-api/platform-api.js"></script>
<script src="/libraries/project-trays/project-trays.js"></script>
<script>
// The shared assistant is on the page (FM-551); the CRM draws no AI chip or bar of its own for it (GP-362).
window.PlatformAssistant={mountSurface(container,options){window.__agent=options;container.innerHTML='<div class="fma-drawer fma-embedded"><div class="fma-head"><span class="fma-head-title"></span><button type="button" data-fma="closeSurface">x</button></div><div class="fma-body"><div class="fma-stage"></div><div class="fma-composer"><textarea data-fma="input" placeholder="Ask"></textarea></div></div></div>';container.querySelector('[data-fma=closeSurface]').onclick=()=>options.onClose?.();return {ready:Promise.resolve(),refresh(){},destroy(){},endVoice(){}};}};
</script>
<script src="/libraries/conditions/conditions.js"></script>
<script src="/libraries/app-runtime/slot-resolve.js"></script>
<script src="/libraries/list-actions/list-actions.js?v=test"></script>
<script src="/libraries/list-actions/handlers-core.js?v=test"></script>
<script src="/libraries/list-actions/list-actions-editor.js?v=test"></script>
<script src="/libraries/apps/crm/actions.js?v=test"></script>
<script src="/libraries/list-actions/list-runner.js?v=test"></script>
<script src="/libraries/list-actions/lists.js?v=test"></script>
<script src="/libraries/stage-board/stage-board.js?v=test"></script>
<script src="/libraries/app-runtime/app-chrome.js"></script>
<script src="/libraries/apps/crm/app.js?v=test"></script>
</head><body><div id="main"><div data-portal-loading>Loading CRM...</div></div><script>window.__mounted=window.__crm.mount({roots:{main:document.getElementById('main')},orgId:'__ORG__'});</script></body></html>`;

async function openPage(browser, viewport, harness = HARNESS) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await context.addCookies([{ name: 'fm_platform_session', value: session.session, url: ORIGIN }, { name: 'fm_platform_session_csrf', value: session.csrf, url: ORIGIN }]);
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== ORIGIN) return url.hostname.endsWith('cdnjs.cloudflare.com') ? route.continue().catch(() => route.abort()) : route.abort();
    if (url.pathname === '/harness.html') return route.fulfill({ status: 200, contentType: 'text/html', body: harness.replaceAll('__ORG__', orgId) });
    if (url.pathname.startsWith('/v1/')) {
      const started = Date.now();
      const response = await app.inject({ method: request.method(), url: url.pathname + url.search, payload: request.postData() || undefined, headers: { ...request.headers(), host: 'crm.test' } });
      if (process.env.CRM_TIMING) console.log('TIMING', request.method(), url.pathname, response.statusCode, Date.now() - started, 'ms');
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
  await page.waitForSelector('.crm-rail', { state: 'attached', timeout: 20000 });
  await page.waitForSelector('.crm-content table, .crm-content .crm-empty, .crm-content .crm-board, .crm-content .crm-ov-mount', { timeout: 20000 });
  return { context, page, errors };
}
async function shot(page, name) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}
/** The views menu (GP-360): it drops down from the header's title; there is no left column. */
async function openMenu(page) {
  if (!(await page.evaluate(() => document.querySelector('.crm').classList.contains('rail-open')))) await page.locator('.crm-view-pick').click();
  await page.waitForFunction(() => document.querySelector('.crm').classList.contains('rail-open') && getComputedStyle(document.querySelector('.crm-rail')).visibility === 'visible');
}
async function pickView(page, name) {
  await openMenu(page);
  await page.locator('.crm-rail').getByText(name, { exact: true }).click();
}
const settle = (page) => page.waitForFunction(() => !document.querySelector('.crm-content .crm-loading'), null, { timeout: 20000 });

test('the CRM tab: views, filters, the board, the drawer, a worklist, reports, sources and setup', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  let current = null;
  try {
    const { page, errors } = await openPage(browser, { width: 1440, height: 900 });
    current = page;
    // No left column: the title, styled as the shared app header, opens the views menu under it (GP-360) with the
    // pinned base views and the roofing pack's views, with live counts.
    assert.equal(await page.locator('[data-portal-loading]').count(), 0, 'the CRM replaces the portal loading placeholder');
    assert.equal(await page.locator('.crm-rail').isVisible(), false, 'the views menu is closed until asked for');
    assert.equal(await page.locator('.crm-head[data-app-header]').count(), 1, 'the header is an app header');
    const mainLeft = await page.locator('.crm-main').evaluate((el) => el.getBoundingClientRect().left - el.closest('.crm').getBoundingClientRect().left);
    assert.ok(mainLeft < 1, `the view starts at the left edge: ${mainLeft}`);
    await openMenu(page);
    const title = await page.locator('.crm-view-pick').boundingBox(), menu = await page.locator('.crm-rail').boundingBox();
    assert.ok(menu.y >= title.y + title.height && menu.y - (title.y + title.height) < 16 && Math.abs(menu.x - title.x) < 16, `the menu drops down from the title: ${JSON.stringify({ title, menu })}`);
    assert.equal(await page.locator('.crm-view-pick').getAttribute('aria-expanded'), 'true');
    assert.ok(await page.evaluate(() => document.activeElement?.matches('.crm-rail .crm-rail-item')), 'focus moves into the menu');
    const rail = await page.locator('.crm-rail').innerText();
    for (const name of ['New leads', 'Pipeline', 'To-dos due', 'Upcoming appointments']) assert.ok(rail.includes(name), `rail shows ${name}`);
    await shot(page, '01-views-menu');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.crm').classList.contains('rail-open'));
    assert.ok(await page.evaluate(() => document.activeElement?.matches('.crm-view-pick')), 'Escape closes the menu and returns to the title');
    await openMenu(page);
    const head = await page.locator('.crm-head').boundingBox();
    await page.mouse.click(head.x + head.width * 0.5, head.y + head.height / 2);
    await page.waitForFunction(() => !document.querySelector('.crm').classList.contains('rail-open'));
    await settle(page);
    await shot(page, '01-new-leads');

    // The pipeline board, grouped by stage.
    await pickView(page, 'Pipeline');
    await page.waitForSelector('.crm-board');
    await settle(page);
    assert.ok(await page.locator('.crm-board .crm-col').count() >= 2, 'stage columns');
    await shot(page, '02-pipeline-board');

    // List actions (docs/architecture/list-actions.md): every column has an action button at the right of its head,
    // stage name on the left; the view has one in the header where the Worklist button was.
    const columns = await page.locator('.crm-board .crm-col').evaluateAll((cols) => cols.map((col) => {
      // The stage name's line (the count sits large under it, as on the overview's stage boards).
      const title = col.querySelector('.fm-stage-name').getBoundingClientRect(), button = col.querySelector('.fm-stage-menu [data-fla-button]')?.getBoundingClientRect(), head = col.querySelector('.crm-col-head').getBoundingClientRect();
      return { has: !!button, right: !!button && button.left > title.left && button.right <= head.right + 1, row: !!button && Math.abs((button.top + button.bottom) / 2 - (title.top + title.bottom) / 2) < 6, cards: col.querySelectorAll('.crm-card').length, disabled: col.querySelector('[data-fla-button]')?.disabled };
    }));
    assert.ok(columns.every((c) => c.has && c.right && c.row), `every column has its action button on the right of the stage name: ${JSON.stringify(columns)}`);
    assert.ok(columns.every((c) => !c.disabled), 'an empty column still opens its menu (coming soon notices, its automations, Edit these actions)');
    assert.equal(await page.locator('.crm-head [data-worklist]').count(), 0, 'the global Worklist button is gone');
    assert.equal(await page.locator('.crm-head [data-crm-actions] [data-fla-button]').count(), 1, 'the view has an action button');
    // A stage's dropdown: bulk actions, lists, then a quiet More with Edit these actions for an admin.
    const stageColumn = page.locator('.crm-board .crm-col[data-col*=":"]').filter({ has: page.locator('.crm-card') }).first();
    const stageValue = await stageColumn.getAttribute('data-col');
    const stageCards = await stageColumn.locator('.crm-card').count();
    await stageColumn.locator('[data-fla-button]').click();
    await page.waitForSelector('.fla-pop [data-fla-run="todo"]');
    assert.deepEqual(await page.locator('.fla-pop h5').evaluateAll((els) => els.filter((el) => !el.closest('[hidden]')).map((el) => el.textContent.trim().toLowerCase())), ['bulk actions', 'lists']);
    assert.equal(await page.locator('.fla-pop [data-fla-run="text"]').isDisabled(), true, 'an action whose handler another library owns shows as unavailable');
    assert.equal(await page.locator('.fla-pop [data-fla-run="worklist"]').isDisabled(), false);
    await shot(page, '02b-stage-actions');
    // Add a to-do about every lead in the stage, through the to-do writer.
    await page.locator('.fla-pop [data-fla-run="todo"]').click();
    await page.waitForSelector('.fla-pop [data-fla-todo-title]');
    await page.evaluate(() => { window.__todoDone = false; document.addEventListener('fm:list-actions:done', () => { window.__todoDone = true; }, { once: true }); });
    await page.locator('.fla-pop [data-fla-todo-title]').fill('Check the stage');
    await shot(page, '02c-stage-todo');
    await page.locator('.fla-pop [data-fla-go]').click();
    // The run goes on after the popup closes; the board redraws when it is done.
    await page.waitForFunction(() => !document.querySelector('.fla-pop') && window.__todoDone === true);
    await settle(page);
    // The popup closes as the run starts and the to-dos are written one after another; the harness has no user, so
    // they are unassigned and the list is read with them.
    const stageTodos = async () => (await inject('GET', `/v1/work/organizations/${orgId}/todos?include_unassigned=1`)).todos.filter((t) => t.title === 'Check the stage');
    let todos = await stageTodos();
    for (let i = 0; i < 50 && todos.length < stageCards; i++) { await new Promise((r) => setTimeout(r, 100)); todos = await stageTodos(); }
    assert.equal(todos.length, stageCards, `one to-do for each lead in the stage: ${todos.length} of ${stageCards}`);
    // Edit these actions: hide Email on this pipeline; its stages lose it, another pipeline's keep it.
    await page.locator(`.crm-board .crm-col[data-col="${stageValue}"] [data-fla-button]`).click();
    await page.waitForSelector('.fla-pop [data-fla-more]');
    await page.locator('.fla-pop [data-fla-more]').click();
    await page.locator('.fla-pop [data-fla-edit]').click();
    await page.waitForSelector('.fla-editor [data-fla-row="email"]');
    await shot(page, '02d-edit-actions');
    await page.locator('.fla-editor [data-fla-row="email"] [data-fla-hide]').click();
    await page.locator('.fla-editor [data-fla-save]').click();
    await page.waitForFunction(() => !document.querySelector('.fla-editor'));
    const savedMenus = (await inject('GET', `/v1/platform/organizations/${orgId}/list-actions`)).menus;
    assert.deepEqual(savedMenus[`crm.stage|p|${stageValue.split(':')[0]}`].changes, { email: { hidden: true } });
    await page.locator(`.crm-board .crm-col[data-col="${stageValue}"] [data-fla-button]`).click();
    await page.waitForSelector('.fla-pop [data-fla-run="todo"]');
    assert.equal(await page.locator('.fla-pop [data-fla-run="email"]').count(), 0, 'Email is hidden on this pipeline');
    await page.keyboard.press('Escape');
    const otherColumn = page.locator(`.crm-board .crm-col[data-col*=":"]:not([data-col^="${stageValue.split(':')[0]}:"])`).filter({ has: page.locator('.crm-card') }).first();
    if (await otherColumn.count()) {
      await otherColumn.locator('[data-fla-button]').click();
      await page.waitForSelector('.fla-pop [data-fla-run="todo"]');
      assert.equal(await page.locator('.fla-pop [data-fla-run="email"]').count(), 1, 'another pipeline keeps Email');
      await page.keyboard.press('Escape');
    }
    // More than one sales pipeline: each has its own board, named after it, beside Pipeline.
    const boards = (await inject('GET', `/v1/crm/organizations/${orgId}/views`)).views.filter((v) => v.id.startsWith('view_pipeline_'));
    assert.ok(boards.length >= 2 && boards.every((v) => v.definition.layout === 'board' && v.definition.group_by === 'stage_id'), `a board per sales pipeline: ${boards.map((v) => v.name)}`);

    // A list with every open lead; a filter changes the view and offers Save.
    await pickView(page, 'Gone quiet').catch(() => null);
    await pickView(page, 'New leads');
    await page.waitForSelector('.crm-content table');
    await page.keyboard.press('f');
    await page.waitForSelector('.crm-pop');
    await shot(page, '03-filter-picker');
    await page.keyboard.press('Escape');

    // The drawer beside the list.
    await pickView(page, 'Pipeline');
    await page.waitForSelector('.crm-board');
    await page.locator('[data-layout="list"]').first().click();
    await page.waitForSelector('.crm-content table', { timeout: 10000 });
    await settle(page);
    await page.locator('.crm-content tbody tr[data-row]').first().click();
    await page.waitForSelector('.crm-drawer:not([hidden]) .crm-drawer-actions');
    // GP-522: the actions are icons named by their tooltips, none spilling out of the tray, then Details, Notes and
    // History tabs; History is the project's own Activity.
    const drawer = await page.evaluate(() => {
      const box = document.querySelector('.crm-drawer').getBoundingClientRect();
      const actions = [...document.querySelectorAll('.crm-drawer .crm-dact')];
      return { labels: actions.map((b) => b.getAttribute('aria-label')), tips: actions.every((b) => b.dataset.fmTooltip === b.getAttribute('aria-label')),
        inside: actions.every((b) => { const r = b.getBoundingClientRect(); return r.left >= box.left && r.right <= box.right && b.scrollWidth <= b.clientWidth + 1; }),
        tabs: [...document.querySelectorAll('.crm-drawer [data-drawer-tab]')].map((b) => b.dataset.drawerTab) };
    });
    assert.ok(drawer.labels.includes('Text') && drawer.labels.includes('Open project') && drawer.tips && drawer.inside, `the drawer's actions are icons with tooltips inside the tray: ${JSON.stringify(drawer)}`);
    assert.ok(drawer.tabs.includes('details') && drawer.tabs.includes('history'), `the drawer has Details and History: ${JSON.stringify(drawer.tabs)}`);
    await shot(page, '04-drawer');
    await page.locator('.crm-drawer [data-drawer-tab="history"]').click();
    await page.waitForSelector('.crm-drawer [data-drawer-pane="history"] .fm-activity-widget', { timeout: 10000 });
    assert.ok(await page.locator('.crm-drawer .crm-drawer-body').isHidden(), 'History replaces Details');
    await page.locator('.crm-drawer [data-drawer-tab="details"]').click();
    await page.keyboard.press('Escape');

    // Work this list: record a result and move on.
    // Checked rows get the bulk bar, drawn from the organization's menu: today's bulk list as registered actions.
    await page.locator('.crm-content tbody tr[data-row] [data-select]').nth(0).check();
    await page.locator('.crm-content tbody tr[data-row] [data-select]').nth(1).check();
    await page.waitForSelector('.crm-bulkbar:not([hidden]) [data-fla-run]');
    assert.match(await page.locator('.crm-bulkbar').innerText(), /2 selected/);
    assert.deepEqual(await page.locator('.crm-bulkbar [data-fla-run]').evaluateAll((els) => els.map((el) => el.dataset.flaRun)), ['worklist', 'assign', 'start_scope', 'follow_up', 'mark_lost']);
    await shot(page, '04b-bulk-bar');
    await page.locator('.crm-bulkbar [data-fla-rest]').click();
    await page.waitForSelector('.fla-pop [data-fla-run="merge"]');
    await page.keyboard.press('Escape');
    await page.locator('.crm-bulkbar [data-fla-clear]').click();
    await page.waitForFunction(() => document.querySelector('.crm-bulkbar').hidden);
    assert.equal(await page.locator('.crm-content [data-select]:checked').count(), 0, 'the selection is cleared');
    // The view's action button: Work this list is an action now.
    await page.locator('.crm-head [data-crm-actions] [data-fla-button]').click();
    await page.waitForSelector('.fla-pop [data-fla-run="worklist"]');
    await shot(page, '04c-view-actions');
    await page.locator('.fla-pop [data-fla-run="worklist"]').click();
    await page.waitForSelector('.crm-worklist:not([hidden]) .crm-wl-body .crm-outcomes');
    await shot(page, '05-worklist');
    const before = await page.locator('.crm-wl-head .crm-dim').innerText();
    await page.locator('.crm-worklist [data-rd="no_answer"]').click();
    await page.locator('.crm-worklist .crm-outcome').first().click();
    await page.locator('.crm-worklist [data-rsave]').click();
    await page.waitForFunction((text) => document.querySelector('.crm-wl-head .crm-dim')?.textContent !== text, before, { timeout: 10000 });
    await page.locator('.crm-worklist [data-wl-close]').first().click();

    // Reports: the funnel by source with spend.
    await openMenu(page);
    await page.locator('[data-open-panel="reports"]').first().click();
    await page.waitForSelector('.crm-bars');
    const report = await page.locator('.crm-content').innerText();
    assert.ok(report.includes('Google Ads') && /spend/i.test(report), 'the funnel groups by source with spend');
    await shot(page, '06-reports');

    // Sources, Duplicates and Settings with the setup.
    await openMenu(page);
    await page.locator('[data-open-panel="sources"]').first().click();
    await page.waitForSelector('.crm-tree');
    await shot(page, '07-sources');
    assert.equal(await page.locator('.crm-intro [data-crm-tip]').isVisible(), true, 'the sources intro is an (i) (FM-493)');
    assert.equal(await page.locator('.crm-intro .crm-hint-tip').isVisible(), false, 'not a paragraph');
    await openMenu(page);
    await page.locator('[data-open-panel="duplicates"]').first().click();
    await page.waitForSelector('.crm-content .crm-empty, .crm-content .crm-dup');
    await shot(page, '08-duplicates');
    // CRM settings is the gear at the right end of the header (GP-508), not an item of the views menu.
    assert.equal(await page.locator('.crm-rail [data-open-panel="settings"]').isVisible(), false, 'no settings in the desktop views menu');
    // GP-617: the gear opens the shared settings window (AppChrome.settingsModal) over the view, never a page in place
    // of it: General / Automations / Flows are the window's tabs, and closing it leaves the CRM as it was.
    const viewBefore = await page.locator('.crm-pick-name').textContent();
    await page.locator('.crm-head [data-open-panel="settings"]').click();
    await page.waitForSelector('.fm-settings-modal [data-setup] .crm-packs');
    assert.deepEqual(await page.locator('.fm-settings-modal [data-settings-modal-tab]').evaluateAll((tabs) => tabs.map((t) => [t.dataset.settingsModalTab, t.getAttribute('aria-selected')])), [['general', 'true'], ['automations', 'false'], ['flows', 'false']], 'the window\'s tabs');
    assert.equal(await page.locator('.crm-content .crm-subtabs, .crm-content [data-setup]').count(), 0, 'settings are not drawn into the view');
    assert.equal(await page.locator('.fm-settings-modal-title').textContent(), 'CRM settings');
    await page.waitForSelector('.fm-settings-modal [data-routing] h3');
    await shot(page, '09-settings');
    // FM-494: each section's explanation is an (i) beside its heading, not a paragraph under it; hover shows it.
    assert.equal(await page.locator('.crm-page p.crm-dim', { hasText: /Adds the views|Who owns each new lead|Points for each rule|Do something when a contact/ }).count(), 0, 'no intro paragraphs under the settings headings');
    const routingTip = page.locator('[data-routing] h3 [data-crm-tip]').first();
    assert.equal(await routingTip.locator('.crm-hint-tip').isVisible(), false, 'the tip is hidden until asked for');
    await routingTip.hover();
    assert.match(await routingTip.locator('.crm-hint-tip').innerText(), /Who owns each new lead/, 'hovering the (i) shows the routing explanation');
    await page.mouse.move(0, 0);
    // Escape closes an open tip first, then the window; the view under it is the one that was open.
    await routingTip.click();
    await page.keyboard.press('Escape');
    assert.equal(await routingTip.getAttribute('aria-expanded'), 'false', 'Escape closes the tip');
    assert.equal(await page.locator('.fm-settings-modal').count(), 1, 'and leaves the window open');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.fm-settings-modal').count(), 0, 'the next Escape closes the window');
    assert.equal(await page.locator('.crm-pick-name').textContent(), viewBefore, 'the view is the one that was open');
    await page.locator('.crm-head [data-open-panel="settings"]').click();
    await page.locator('.fm-settings-modal [data-settings-modal-tab="flows"]').click();
    await page.waitForSelector('.fm-settings-modal .crm-page');
    await page.locator('.fm-settings-modal [data-settings-modal-close]').click();
    assert.equal(await page.locator('.fm-settings-modal').count(), 0, 'the X closes it');
    await page.locator('.crm-head [data-open-panel="settings"]').click();
    await page.locator('.fm-settings-modal [data-settings-modal-tab="general"]').click();
    await page.waitForSelector('.fm-settings-modal [data-routing] h3');

    // Lead routing: by rules, a rule with conditions edited in the filter editor, people, saved as organization rules.
    const routing = page.locator('[data-routing]');
    await routing.locator('[data-rt-enabled]').check();
    await routing.locator('[data-rt-method]').selectOption('rules');
    await routing.locator('[data-rt-radd]').click();
    await routing.locator('[data-rt-rlabel="0"]').fill('Referrals');
    await routing.locator('[data-rt-rcond="0"]').click();
    await page.locator('.crm-pop select[data-ffield]').first().selectOption('source_kind');
    await page.locator('.crm-pop [data-fapply]').click();
    await routing.locator('summary').filter({ hasText: 'Choose people' }).first().click();
    await routing.locator('[data-rt-person="rule:0"]').first().check();
    await routing.locator('summary').filter({ hasText: 'Choose people' }).first().click();
    await routing.locator('[data-rt-person="pool"]').first().check();
    await routing.locator('[data-rt-scoring]').check();
    await routing.locator('[data-rt-sadd]').click();
    await routing.locator('[data-rt-slabel="0"]').fill('Any lead');
    await routing.locator('[data-rt-save]').click();
    await page.waitForFunction(() => !document.querySelector('[data-routing] [data-rt-save]')?.disabled);
    await routing.scrollIntoViewIfNeeded();
    await shot(page, '09b-routing');
    const saved = await inject('GET', `/v1/crm/organizations/${orgId}/routing`);
    assert.equal(saved.routing.routing.method, 'rules');
    assert.equal(saved.routing.routing.rules[0].label, 'Referrals');
    assert.equal(saved.routing.routing.rules[0].conditions.rules[0].field, 'source_kind');
    assert.equal(saved.routing.routing.rules[0].user_ids.length, 1);
    assert.equal(saved.routing.scoring.rules[0].points, 10);
    const orgRules = (await inject('GET', `/v1/work/organizations/${orgId}/branches/default/automation-rules`)).rules.map((r) => r.id);
    assert.ok(orgRules.includes('crm_routing_assign') && orgRules.includes('crm_routing_score_lead_received'), orgRules.join(', '));

    // Contact automations: a birthday call, saved as a rule on the contact date.
    const contactRules = page.locator('[data-contact-rules]');
    await contactRules.locator('[data-cr-add]').click();
    await contactRules.locator('[data-cr-title="0"]').fill('Birthday call');
    await contactRules.locator('[data-cr-trigger="0"]').selectOption('date');
    await contactRules.locator('[data-cr-days="0"]').fill('2');
    await contactRules.locator('[data-cr-dir="0"]').selectOption('before');
    await contactRules.locator('[data-cr-a="0.0.title"]').fill('Call {{contact.first_name}} before their birthday');
    await contactRules.locator('[data-cr-add-action="0"]').selectOption('text');
    await contactRules.locator('[data-cr-save]').click();
    await page.waitForFunction(() => !document.querySelector('[data-contact-rules] [data-cr-save]')?.disabled);
    await contactRules.scrollIntoViewIfNeeded();
    await shot(page, '09c-contact-automations');
    const savedContactRules = await inject('GET', `/v1/crm/organizations/${orgId}/contact-rules`);
    const birthday = savedContactRules.contact_rules.rules[0];
    assert.equal(birthday.trigger.kind, 'date');
    assert.equal(birthday.trigger.date_field, 'birthday');
    assert.equal(birthday.trigger.offset_days, -2);
    assert.deepEqual(birthday.actions.map((a) => a.kind), ['todo', 'text']);
    const contactRuleIds = (await inject('GET', `/v1/work/organizations/${orgId}/branches/default/automation-rules`)).rules.map((r) => r.id);
    assert.ok(contactRuleIds.includes(`contact_rule_${birthday.id}`) && contactRuleIds.includes('crm_routing_assign'), 'contact automations and routing keep the rules of the other');

    await page.locator('.fm-settings-modal [data-settings-modal-close]').click();

    // Appointments as an agenda.
    await pickView(page, 'Upcoming appointments');
    await page.waitForSelector('.crm-agenda, .crm-content .crm-empty');
    await settle(page);
    await shot(page, '10-appointments');
    assert.deepEqual(errors, [], 'no page errors');

    // A phone (FM-478): one row of icon controls under a view picker, the view's own search beneath it,
    // the rail and popovers as sheets from the bottom, the list as cards and the drawer a full sheet.
    const phone = await openPage(browser, { width: 390, height: 844 });
    current = phone.page;
    await settle(phone.page);
    await shot(phone.page, '11-phone-list');
    const box = (selector) => phone.page.locator(selector).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; });
    assert.equal(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing wider than the phone');
    assert.equal(await phone.page.locator('.crm-head [data-display]').isVisible(), false, 'Display is in the View menu');
    assert.equal(await phone.page.locator('.crm-head .crm-seg button span').first().isVisible(), false, 'icons, not words');
    const picker = await box('.crm-view-pick'), more = await box('[data-view-menu]'), search = await box('.crm-search');
    assert.ok(Math.abs(picker.top - more.top) < 2, 'the picker and the controls share one row');
    assert.ok(search.top >= picker.bottom, 'the view search sits under the controls');
    await phone.page.locator('.crm-view-pick').click();
    await phone.page.waitForFunction(() => { const r = document.querySelector('.crm-rail').getBoundingClientRect(); return Math.abs(r.bottom - innerHeight) < 2 && getComputedStyle(document.querySelector('.crm-rail')).visibility === 'visible'; });
    assert.equal(await phone.page.locator('.crm-view-pick').getAttribute('aria-expanded'), 'true');
    await shot(phone.page, '11a-phone-views');
    // New view (FM-492): its sheet takes the rail's place instead of opening underneath it.
    await phone.page.locator('.crm-rail [data-new-view]').click();
    await phone.page.waitForSelector('.crm-pop [data-nvp-scratch]');
    await phone.page.waitForFunction(() => !document.querySelector('.crm').classList.contains('rail-open'));
    await phone.page.waitForTimeout(350);
    assert.equal(await phone.page.locator('.crm-pop [data-nvp-scratch]').evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), true, 'the New view sheet is on top, not under the rail');
    // New view starts from suggestions; "Start from scratch" asks what it lists, then its name, and says filters come next.
    await phone.page.locator('.crm-pop [data-nvp-scratch]').click();
    assert.deepEqual(await phone.page.locator('.crm-pop [name="crm-nvp-kind"]').evaluateAll((els) => els.map((el) => el.value)), ['people', 'projects', 'todos', 'appointments', 'outreach']);
    await phone.page.locator('.crm-pop [type=submit]').click();
    await phone.page.waitForSelector('.crm-pop [data-nv-name]');
    assert.match(await phone.page.locator('.crm-pop .crm-nv-next').innerText(), /filters/i, 'it says filters come next');
    await shot(phone.page, '11a2-phone-new-view');
    await phone.page.locator('.crm-pop [data-nv-create]').click();
    assert.equal(await phone.page.locator('.crm-pop .crm-nv-error').isVisible(), true, 'a view needs a name');
    await phone.page.locator('.crm-pop [data-nv-name]').fill('Homeowners to call back');
    await phone.page.locator('.crm-pop [data-nv-create]').click();
    await phone.page.waitForFunction(() => document.querySelector('.crm-pop h5')?.textContent.includes('Homeowners to call back'));
    assert.equal(await phone.page.locator('.crm-pick-name').innerText(), 'Homeowners to call back', 'the new view is open');
    assert.ok(await phone.page.locator('.crm-pop [data-frow]').count() >= 1, 'the filter editor opens on it');
    const created = (await inject('GET', `/v1/crm/organizations/${orgId}/views`)).views.find((v) => v.name === 'Homeowners to call back');
    assert.equal(created?.collection, 'contacts');
    assert.equal(created?.pinned, true, 'pinned to the rail');
    await phone.page.locator('.crm-pop [data-fcancel]').click();
    await phone.page.waitForFunction(() => !document.querySelector('.crm-pop'));
    await phone.page.locator('.crm-view-pick').click();
    await phone.page.waitForFunction(() => document.querySelector('.crm').classList.contains('rail-open'));
    await phone.page.locator('.crm-rail').getByText('New leads', { exact: true }).click();
    await phone.page.waitForFunction(() => !document.querySelector('.crm').classList.contains('rail-open'));
    await settle(phone.page);
    // The filter count badge (FM-496): the accent's on-colour, not the chip's dark label colour.
    assert.deepEqual(await phone.page.locator('[data-view-pop] .crm-filter-count').evaluate((el) => { const s = getComputedStyle(el); return { display: s.display, color: s.color }; }), { display: 'grid', color: 'rgb(255, 255, 255)' }, 'white count on the red filter badge');
    // View opens its menu; Filters in it opens the filters.
    await phone.page.locator('[data-view-pop]').click();
    await phone.page.locator('.crm-pop [data-vp="filters"]').click();
    await phone.page.waitForSelector('.crm-pop .crm-frow');
    await phone.page.waitForTimeout(350);
    const sheet = await box('.crm-pop');
    assert.ok(Math.abs(sheet.bottom - 844) < 2, `a filter opens as a sheet from the bottom: ${JSON.stringify(sheet)}`);
    assert.notEqual(await phone.page.evaluate(() => document.activeElement?.tagName), 'INPUT', 'no keyboard thrown up over the sheet');
    await shot(phone.page, '11b-phone-filter');
    await phone.page.keyboard.press('Escape');
    await phone.page.locator('.crm-content [data-row]').first().click();
    await phone.page.waitForSelector('.crm-drawer:not([hidden]) .crm-drawer-actions');
    await shot(phone.page, '12-phone-drawer');
    // CRM settings on a phone (FM-494): a tap opens an (i) tip inside the panel and a tap elsewhere closes it.
    await phone.page.keyboard.press('Escape');
    await phone.page.locator('.crm-view-pick').click();
    await phone.page.waitForFunction(() => document.querySelector('.crm').classList.contains('rail-open'));
    await phone.page.locator('.crm-rail [data-open-panel="settings"]').first().click();
    await phone.page.waitForSelector('[data-routing] h3 [data-crm-tip]');
    const phoneTip = phone.page.locator('[data-routing] h3 [data-crm-tip]').first();
    await phoneTip.click();
    assert.equal(await phoneTip.getAttribute('aria-expanded'), 'true', 'a tap opens the tip');
    const tipBox = await phoneTip.locator('.crm-hint-tip').evaluate((el) => { const r = el.getBoundingClientRect(), p = el.closest('.crm-panel').getBoundingClientRect(); return { left: r.left, right: r.right, panelLeft: p.left, panelRight: p.right }; });
    assert.ok(tipBox.left >= tipBox.panelLeft && tipBox.right <= tipBox.panelRight, `the tip stays inside the panel: ${JSON.stringify(tipBox)}`);
    assert.equal(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'an open tip does not widen the page');
    await shot(phone.page, '13-phone-settings-tip');
    const customTip = phone.page.locator('details[data-rt-custom] summary [data-crm-tip]');
    await customTip.click();
    assert.equal(await phoneTip.getAttribute('aria-expanded'), 'false', 'opening another tip closes the first');
    assert.equal(await phone.page.locator('details[data-rt-custom]').evaluate((el) => el.open), false, 'the (i) in Custom code does not open the code');
    await phone.page.locator('[data-routing] h3').first().click({ position: { x: 2, y: 2 } });
    assert.equal(await phone.page.locator('[data-crm-tip][aria-expanded="true"]').count(), 0, 'a tap elsewhere closes it');
    // Settings on a phone (FM-495): every dropdown is drawn with its own chevron at a finger's height, nothing is
    // wider than the phone, and a funnel step stacks its event under its name.
    await phone.page.waitForSelector('[data-funnel] .crm-step');
    if (await phone.page.locator('[data-rs-add]').count()) await phone.page.locator('[data-rs-add]').click();
    const controls = await phone.page.evaluate(() => [...document.querySelectorAll('.crm-page select:not(.crm-btn), .crm-page input[type=text]:not(.crm-btn)')].filter((el) => el.offsetParent).map((el) => { const s = getComputedStyle(el); return { name: el.outerHTML.slice(0, 60), select: el.tagName === 'SELECT', appearance: s.appearance, chevron: s.backgroundImage.includes('svg'), border: s.borderTopWidth, height: el.getBoundingClientRect().height, right: el.getBoundingClientRect().right }; }));
    assert.ok(controls.some((c) => c.select), 'settings has dropdowns');
    for (const c of controls) {
      assert.equal(c.border, '1px', `${c.name} has a border`);
      assert.ok(c.height >= 44, `${c.name} is ${c.height}px high`);
      assert.ok(c.right <= 390, `${c.name} fits the phone`);
      if (c.select) assert.ok(c.appearance === 'none' && c.chevron, `${c.name} is a drawn dropdown`);
    }
    assert.equal(await phone.page.evaluate(() => document.querySelector('.fm-settings-modal .crm-page').scrollWidth <= document.querySelector('.fm-settings-modal .crm-page').clientWidth), true, 'nothing wider than the phone in settings');
    const step = await phone.page.locator('[data-funnel] .crm-step').first().evaluate((row) => { const r = (el) => el.getBoundingClientRect(); return { name: r(row.querySelector('[data-fl]')), event: r(row.querySelector('[data-fe]')), remove: r(row.querySelector('[data-fx]')) }; });
    assert.ok(step.event.top >= step.name.bottom - 1, 'the event sits under the step name');
    assert.ok(Math.abs(step.remove.top + step.remove.height / 2 - (step.name.top + step.name.height / 2)) < 4, 'remove is on the name row');
    await phone.page.locator('[data-funnel]').scrollIntoViewIfNeeded();
    await shot(phone.page, '13b-phone-settings-funnel');
    await phone.page.locator('.fm-settings-modal [data-settings-modal-close]').click();
    // On a phone the Sources intro is an (i) at the right under the picker, beside the toolbar, and its tip hangs from it (FM-493).
    await phone.page.locator('.crm-view-pick').click();
    await phone.page.waitForFunction(() => document.querySelector('.crm').classList.contains('rail-open'));
    await phone.page.locator('.crm-rail [data-open-panel="sources"]').click();
    await phone.page.waitForSelector('.crm-tree');
    const info = phone.page.locator('.crm-intro [data-crm-tip]');
    assert.equal(await phone.page.locator('.crm-intro .crm-hint-tip').isVisible(), false, 'the sources intro is hidden until asked for');
    const pick = await box('.crm-view-pick'), icon = await box('.crm-intro [data-crm-tip]'), add = await box('[data-src-add]');
    assert.ok(icon.top >= pick.bottom && Math.abs(icon.right - pick.right) < 2, `the (i) is under the picker, at its right: ${JSON.stringify({ pick, icon })}`);
    assert.ok(Math.abs(add.top - icon.top) < 2, 'beside the toolbar, taking no row of its own');
    await info.click();
    assert.equal(await info.getAttribute('aria-expanded'), 'true', 'a tap opens the tip');
    const tip = await box('.crm-intro .crm-hint-tip');
    assert.ok(tip.top >= icon.bottom && Math.abs(tip.right - icon.right) < 2 && tip.left >= 0 && tip.right - tip.left > 200, `the tip hangs under the (i), right-aligned, inside the screen: ${JSON.stringify({ icon, tip })}`);
    assert.equal(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'the tip does not widen the page');
    await shot(phone.page, '14-phone-sources-tip');
    await phone.page.mouse.click(20, 800);
    assert.equal(await info.getAttribute('aria-expanded'), 'false', 'a tap elsewhere closes it');
    assert.deepEqual(phone.errors, [], 'no page errors on a phone');
  } catch (error) {
    if (current) await shot(current, 'failure').catch(() => null);
    throw error;
  } finally { await browser.close(); }
});

test('the CRM tab: no AI chip beside Filter, the assistant is the left column; views the AI made keep their tag (GP-362, FM-551)', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  let current = null;
  try {
    const made = (await inject('POST', `/v1/crm/organizations/${orgId}/views`, { name: 'Web form leads from the website and landing pages', collection: 'opportunities', definition: { filter: { match: 'all', rules: [{ field: 'source_kind', operator: 'in', value: ['web_form'] }] }, sort: [{ key: 'created_at', dir: 'desc' }], group_by: '', layout: 'list', columns: [], origin: 'ai' } })).view;
    assert.equal(made.definition.origin, 'ai');
    const phone = await openPage(browser, { width: 433, height: 870 });
    const { page, errors } = phone;
    current = page;
    await page.locator('.crm-view-pick').click();
    await page.waitForFunction(() => document.querySelector('.crm').classList.contains('rail-open'));
    await page.locator(`.crm-rail [data-open-view="${made.id}"]`).click();
    await page.waitForFunction(() => document.querySelector('.crm-pick-name')?.textContent.includes('Web form leads from'));
    await settle(page);
    // The assistant is there (the shared one, stubbed above), but the filter row has no AI chip: search, then Filter.
    assert.equal(await page.locator('[data-ai-open], .crm-ai, .crm-agent-host').count(), 0, 'no AI chip and no CRM bar');
    assert.equal(await page.locator('.crm-head > .crm-search').evaluate((el) => el.nextElementSibling.firstElementChild.matches('[data-view-pop]')), true, 'View (with the filters) right after the search, in the header');
    const box = (selector) => page.locator(selector).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right, bottom: r.bottom }; });
    const search = await box('.crm-search'), filter = await box('[data-view-pop]');
    assert.ok(filter.left >= search.right && Math.abs(search.top - filter.top) < 2 && filter.right <= 433, `search and Filter in one row: ${JSON.stringify({ search, filter })}`);
    // A view the AI made carries the magic tag in the views list and by the title.
    assert.equal(await page.locator(`.crm-rail [data-open-view="${made.id}"] .crm-ai-tag`).count(), 1, 'the magic tag in the views list');
    assert.equal(await page.locator('.crm-rail [data-open-view] .crm-ai-tag').count(), 1, 'only on views the AI made');
    assert.equal(await page.locator('.crm-pick-line .crm-ai-tag').count(), 1, 'and by the title');
    assert.equal(await page.locator('.crm-pick-line .crm-ai-tag').isVisible(), true, 'the tag stays in view beside a long name');
    // A list the assistant made is an ordinary view: it has the view's action button, with the same actions.
    assert.equal(await page.locator('.crm-head [data-crm-actions] [data-fla-button]').count(), 1, 'an AI-made view has the action button');
    if (await page.locator('.crm-head [data-crm-actions] [data-fla-button]').isEnabled()) {
      await page.locator('.crm-head [data-crm-actions] [data-fla-button]').click();
      await page.waitForSelector('.fla-pop [data-fla-run="todo"]');
      await page.keyboard.press('Escape');
    }
    await shot(page, '15-phone-filter-row');
    // On a desktop Filter follows the chips.
    const desk = await openPage(browser, { width: 1440, height: 900 });
    current = desk.page;
    await settle(desk.page);
    assert.equal(await desk.page.locator('[data-ai-open], .crm-ai, .crm-agent-host').count(), 0, 'no AI chip on a desktop');
    const deskRow = await desk.page.evaluate(() => ['.crm-view-pick', '.crm-head > .crm-search', '[data-view-pop]', '[data-view-menu]'].map((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return Math.round(r.top + r.height / 2); }));
    assert.ok(deskRow.every((mid) => Math.abs(mid - deskRow[0]) <= 4), `one header row on a desktop: ${deskRow}`);
    await shot(desk.page, '16-desktop-filter-row');
    assert.deepEqual([...errors, ...desk.errors], [], 'no page errors');
  } catch (error) {
    if (current) await shot(current, 'failure-ai').catch(() => null);
    throw error;
  } finally { await browser.close(); }
});

// GP-508: a view pinned to the left column is its own tab (left-column-pins.js): opened from its pin the CRM shows it
// alone (its icon and name, no settings; its title opens the menu of the other views, GP-720); otherwise the CRM leaves it out of its menu and default view.
// Settings › CRM's styles (settings/crm.js, company.js) never reach the CRM's header: they hid its title.
const PINNED_HARNESS = HARNESS
  .replace("window.FirstMateEmbeddableApps={registerApp(def){window.__crm=def;}};", `window.FirstMateEmbeddableApps={registerApp(def){window.__crm=def;},getApp(id){return id==='portal.crm'?{id:'portal.crm',portalTabId:'crm'}:null;},escapeHtml:(v)=>String(v??'').replace(/[&<>"']/g,(c)=>'&#'+c.charCodeAt(0)+';')};
window.__route={tab:'crm',crmView:'view_pipeline',pinnedView:'portal.crm:view_pipeline'};
window.Portal={currentUser:{identity:{preferences:{left_column_pins:['portal.crm:view_pipeline']}}},navigation:{read:()=>({...window.__route}),push(){},replace(){},registerHandler(){return ()=>{};}}};`)
  .replace('<script src="/libraries/apps/crm/app.js?v=test"></script>', '<script src="/libraries/app-runtime/app-chrome.js"></script><script src="/libraries/left-column-pins/left-column-pins.js"></script><script src="/libraries/apps/settings/crm.js"></script><script src="/libraries/apps/crm/app.js?v=test"></script>');

test('the CRM tab: a view pinned to the left column stands alone; Settings › CRM styles stay out of the header (GP-508)', async () => {
  const company = await readFile(path.join(PUBLIC, 'libraries/apps/settings/company.js'), 'utf8');
  assert.equal(/[,{}]\s*\.crm-head\b/.test(company), false, 'company.js never styles the CRM header unscoped (it hid the view picker)');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  let current = null;
  try {
    const { page, errors } = await openPage(browser, { width: 1440, height: 900 }, PINNED_HARNESS);
    current = page;
    await page.waitForFunction(() => document.querySelector('.crm-pick-name')?.textContent === 'Pipeline');
    await settle(page);
    assert.deepEqual(await page.evaluate(() => window.FirstMateLeftColumnPins.subviews('portal.crm').find((s) => s.id === 'view_pipeline')), { key: 'portal.crm:view_pipeline', appId: 'portal.crm', id: 'view_pipeline', tabId: 'crm', label: 'Pipeline', icon: 'fa-table-columns', route: { crmView: 'view_pipeline' } }, 'each view is a pinnable subview');
    // GP-520: only the views under "Views" in the views menu are subviews, not More views or Insights.
    const { subviewIds, menuIds, allIds } = await page.evaluate(async () => {
      const views = (await window.PlatformAPI.crm.views(window.__APP.orgId)).views.filter((v) => !v.hidden);
      return { subviewIds: window.FirstMateLeftColumnPins.subviews('portal.crm').map((s) => s.id).sort(), menuIds: views.filter((v) => v.pinned).map((v) => v.id.toLowerCase()).sort(), allIds: views.map((v) => v.id) };
    });
    assert.deepEqual(subviewIds, menuIds, 'only the menu\'s pinned views are subviews');
    assert.ok(menuIds.includes('view_new_leads') && allIds.length > menuIds.length, 'More views are left out');
    assert.equal(await page.locator('.crm-head .crm-view-pick .crm-pick-name').textContent(), 'Pipeline', 'the title names the view');
    assert.equal(await page.locator('.crm-head .crm-view-pick').getAttribute('data-app-subview'), null, 'it is on the left column already');
    assert.equal(await page.locator('.crm-head [data-open-panel="settings"]').count(), 0, 'no settings');
    // GP-720: its title is still the views menu, which lists only the views to go to.
    await page.click('.crm-head .crm-view-pick');
    await page.waitForSelector('.crm.rail-open');
    assert.ok(await page.locator('.crm-rail [data-open-view="view_new_leads"]').count(), 'the other views are listed');
    assert.equal(await page.locator('.crm-rail [data-new-view], .crm-rail [data-open-panel]').count(), 0, 'no New view or Insights');
    await shot(page, '17-pinned-view-alone');
    await page.evaluate(() => { window.__navigated = []; window.Portal.navigation.push = (patch) => window.__navigated.push(patch); });
    await page.click('.crm-rail [data-open-view="view_new_leads"]');
    assert.deepEqual(await page.evaluate(() => window.__navigated), [{ tab: 'crm', crmView: 'view_new_leads', crmPanel: null, pinnedView: null }], 'a view not pinned opens in the CRM, leaving the pin');
    assert.equal(await page.locator('.crm.rail-open').count(), 0, 'the menu closes');
    // Leaving the pin for the CRM itself: the pinned view gives way to the default (Dashboard, GP-716). The menu still lists it, its pin on
    // (GP-700), and the other views' pins are off.
    await page.evaluate(() => { window.__route = { tab: 'crm' }; window.dispatchEvent(new CustomEvent('fm:route-state:updated')); });
    await page.waitForFunction(() => document.querySelector('.crm-pick-name')?.textContent === 'Dashboard');
    await settle(page);
    assert.equal(await page.locator('.crm-rail [data-open-view="view_pipeline"] .crm-rail-pin.is-on').count(), 1, 'the pinned view is in the menu with its pin on');
    assert.equal(await page.locator('.crm-rail [data-open-view="view_new_leads"] .crm-rail-pin.is-on').count(), 0, 'a view not on the left column has its pin off');
    const pinClick = () => page.evaluate(() => document.querySelector('.crm-rail [data-open-view="view_new_leads"] .crm-rail-pin').click());
    await pinClick();
    assert.deepEqual(await page.evaluate(() => ({ pinned: window.FirstMateLeftColumnPins.isPinned('portal.crm:view_new_leads'), on: !!document.querySelector('.crm-rail [data-open-view="view_new_leads"] .crm-rail-pin.is-on'), name: document.querySelector('.crm-pick-name')?.textContent })), { pinned: true, on: true, name: 'Dashboard' }, 'its pin puts the view on the left column and the view on screen stays');
    await pinClick();
    assert.equal(await page.evaluate(() => window.FirstMateLeftColumnPins.isPinned('portal.crm:view_new_leads')), false, 'and takes it off');
    assert.equal(await page.locator('.crm-rail [data-open-view="view_new_leads"]').getAttribute('data-app-subview'), 'portal.crm:view_new_leads', 'menu views can be dragged onto the left column');
    assert.equal(await page.locator('.crm-head [data-open-panel="settings"]').isVisible(), true, 'settings is back, at the right');
    // Settings › CRM injects its styles (fmCrmSettingsCss); they apply only inside .crm-settings.
    await page.evaluate(() => { const div = document.createElement('div'); div.hidden = true; document.body.append(div); window.FirstMateCrmSettings.mount(div, { orgId: window.__APP.orgId }); });
    await page.waitForSelector('#fmCrmSettingsCss', { state: 'attached' });
    assert.deepEqual(await page.locator('.crm-head').evaluate((el) => ({ title: getComputedStyle(el.querySelector('.crm-title')).display, align: getComputedStyle(el).alignItems, margin: getComputedStyle(el).marginBottom })), { title: 'flex', align: 'center', margin: '0px' }, 'the CRM header keeps its own styles');
    assert.deepEqual(errors, [], 'no page errors');
  } catch (error) {
    if (current) await shot(current, 'failure-pinned').catch(() => null);
    throw error;
  } finally { await browser.close(); }
});

test('A view offers its own layouts: My Projects is the map, board, tiles and list; Project stages is the board alone (GP-715)', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    // Project stages is no longer installed (GP-720); an organization that had it keeps it.
    const { installPresetViews } = await import('../crm/views.ts');
    const { RETIRED_BASE_VIEWS } = await import('../crm/presets.ts');
    await installPresetViews(orgId, RETIRED_BASE_VIEWS.filter((view) => view.key === 'project_stages'));
    // A view that does not say offers the layout it opens on and the usual ones, not every one (GP-735).
    await inject('POST', `/v1/crm/organizations/${orgId}/views`, { name: 'Says nothing', collection: 'opportunities', definition: { layout: 'overview' } });
    const { page, errors } = await openPage(browser, { width: 1440, height: 900 });
    const switchIds = () => page.locator('.crm-head .crm-seg [data-layout]').evaluateAll((els) => els.map((el) => `${el.dataset.layout}${el.getAttribute('aria-pressed') === 'true' ? '*' : ''}`));
    await pickView(page, 'Lead pipeline');
    await page.waitForFunction(() => document.querySelector('.crm-pick-name')?.textContent === 'Lead pipeline');
    assert.equal(await page.locator('.crm-head .crm-seg').count(), 0, 'the pipeline alone');
    await pickView(page, 'Says nothing');
    await page.waitForFunction(() => document.querySelector('.crm-pick-name')?.textContent === 'Says nothing');
    assert.deepEqual(await switchIds(), ['overview*', 'list', 'board']);
    // Project stages is drawn as a board and has no layout switch.
    await pickView(page, 'Project stages');
    await page.waitForFunction(() => document.querySelector('.crm-pick-name')?.textContent === 'Project stages');
    await page.waitForSelector('.crm-content .crm-board, .crm-content .crm-empty');
    assert.equal(await page.locator('.crm-head .crm-seg').count(), 0, 'one layout: no switch');
    // My Projects opens on the map with the header floating over it, and switches to the board, tiles and list.
    await pickView(page, 'My Projects');
    await page.waitForFunction(() => document.querySelector('.crm-pick-name')?.textContent === 'My Projects');
    await page.waitForSelector('.crm.crm-map-on', { timeout: 20000 });
    assert.deepEqual(await switchIds(), ['map*', 'board', 'tiles', 'list']);
    assert.equal(await page.locator('.crm-head > .crm-search').isVisible(), false, 'no search over the map');
    assert.equal(await page.locator('.crm-head .crm-view-pick i').first().evaluate((el) => el.className.includes('fa-briefcase')), true, 'the My Projects icon');
    await shot(page, '19-my-projects-map');
    await page.locator('.crm-head .crm-seg [data-layout="board"]').click();
    await page.waitForSelector('.crm-content .crm-board');
    await settle(page);
    assert.deepEqual(await switchIds(), ['map', 'board*', 'tiles', 'list']);
    assert.equal(await page.locator('.crm.crm-map-on').count(), 0, 'off the map the header is in place again');
    assert.equal(await page.locator('.crm-savebar').isVisible(), false, 'switching between its own layouts is not a change to save');
    // My Contacts: tiles, then the list (GP-734). Display › Layouts adds the board, an unsaved change; Discard puts it back.
    await pickView(page, 'My Contacts');
    await page.waitForFunction(() => document.querySelector('.crm-pick-name')?.textContent === 'My Contacts');
    await settle(page);
    assert.deepEqual(await switchIds(), ['tiles*', 'list']);
    await page.locator('[data-view-pop]').click();
    await page.locator('.crm-pop [data-vp="display"]').click();
    await page.waitForSelector('.crm-pop [data-dlayouts]');
    assert.deepEqual(await page.locator('.crm-pop [data-dlayout]').evaluateAll((els) => els.map((el) => `${el.dataset.dlayout}${el.checked ? '+' : ''}`)), ['tiles+', 'list+', 'overview', 'board', 'pipeline']);
    await page.locator('.crm-pop [data-dlayout="board"]').check();
    await page.waitForFunction(() => document.querySelectorAll('.crm-head .crm-seg [data-layout]').length === 3);
    assert.deepEqual(await switchIds(), ['tiles*', 'list', 'board']);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.crm-savebar').isVisible(), true, 'a change to the layouts it offers is an unsaved change');
    await page.locator('.crm-savebar [data-save-menu]').click(); await page.locator('.crm-pop [data-sm="discard"]').click();
    await settle(page);
    assert.deepEqual(await switchIds(), ['tiles*', 'list']);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('Only a real edit offers Save, a small pill at the bottom right; switching layouts is looking, not editing (GP-722)', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    // A list with no grouping that offers every layout.
    await inject('POST', `/v1/crm/organizations/${orgId}/views`, { name: 'Leads as a list', collection: 'opportunities', definition: { filter: { match: 'all', rules: [] }, sort: [{ key: 'created_at', dir: 'desc' }], group_by: '', layout: 'list', layouts: ['list', 'overview', 'board', 'pipeline', 'tiles', 'map'], columns: [] } });
    const { page, errors } = await openPage(browser, { width: 1440, height: 900 });
    await pickView(page, 'Leads as a list');
    await page.waitForFunction(() => document.querySelector('.crm-pick-name')?.textContent === 'Leads as a list');
    await settle(page);
    const shown = () => page.locator('.crm-savebar').isVisible();
    for (const layout of ['board', 'pipeline', 'overview', 'tiles', 'list']) {
      await page.locator(`.crm-head .crm-seg [data-layout="${layout}"]`).click();
      await page.waitForFunction((id) => document.querySelector(`.crm-head .crm-seg [data-layout="${id}"]`)?.getAttribute('aria-pressed') === 'true', layout);
      await settle(page);
      assert.equal(await shown(), false, `switching to ${layout} is not a change to save`);
    }
    assert.equal(await page.locator('.crm-content .crm-group-row').count(), 0, 'back on the list, the grouping the board picked is gone');
    // Sorting by a column is an edit: Save floats small at the bottom right of the view, its caret holds the rest.
    await page.locator('.crm-content th [data-sort-by]').first().click();
    await settle(page);
    assert.equal(await shown(), true, 'a real edit offers Save');
    const [bar, main] = await Promise.all([page.locator('.crm-savebar').boundingBox(), page.locator('.crm-main').boundingBox()]);
    assert.ok(bar.width < 260 && bar.height <= 40, `a small pill: ${JSON.stringify(bar)}`);
    assert.ok(main.x + main.width - (bar.x + bar.width) <= 24 && main.y + main.height - (bar.y + bar.height) <= 24, `at the bottom right: ${JSON.stringify({ bar, main })}`);
    await page.locator('.crm-savebar [data-save-menu]').click();
    assert.deepEqual(await page.locator('.crm-pop [data-sm]').evaluateAll((els) => els.map((el) => el.dataset.sm)), ['as', 'discard']);
    await shot(page, '19b-save-pill');
    await page.locator('.crm-pop [data-sm="discard"]').click();
    await settle(page);
    assert.equal(await shown(), false, 'Discard puts the view back');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('A view says whether the assistant opens with it: the Dashboard does, and Display changes it (GP-732)', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const harness = HARNESS.replace('</head>', '<script>window.__views=[];window.PlatformAssistant.dock={setView(...args){window.__views.push(args)}};</script></head>');
    const { page, errors } = await openPage(browser, { width: 1440, height: 900 }, harness);
    const last = () => page.evaluate(() => window.__views.at(-1));
    const named = async (name) => { await pickView(page, name); await page.waitForFunction((name) => document.querySelector('.crm-pick-name')?.textContent === name, name); await settle(page); };
    const saved = async (key) => (await inject('GET', `/v1/crm/organizations/${orgId}/views`)).views.find((v) => v.preset_key === key);
    const setting = async (on) => {
      await page.locator('[data-view-pop]').click();
      await page.locator('.crm-pop [data-vp="display"]').click();
      await page.locator('.crm-pop [data-dassistant]').setChecked(on);
      await page.keyboard.press('Escape');
    };
    await named('Dashboard');
    const dashboard = await saved('dashboard'), contacts = await saved('my_contacts');
    assert.deepEqual(await last(), ['crm', dashboard.id, true, { forget: false }]);
    assert.equal(await page.locator('.crm-savebar').isVisible(), false, 'the setting is not an unsaved change');
    await named('My Contacts');
    assert.deepEqual(await last(), ['crm', contacts.id, false, { forget: false }]);
    // On and off again on a view that never had it is no change at all.
    await setting(true); assert.equal(await page.locator('.crm-savebar').isVisible(), true);
    await setting(false); assert.equal(await page.locator('.crm-savebar').isVisible(), false);
    // Turned off on the Dashboard it is saved as off, so it is not put back as a missing setting.
    await named('Dashboard'); await setting(false);
    await page.locator('.crm-savebar [data-save]').click();
    await page.waitForFunction(() => window.__views.at(-1)[3].forget === true);
    assert.deepEqual(await last(), ['crm', dashboard.id, false, { forget: true }]);
    assert.equal((await saved('dashboard')).definition.assistant_open, false);
    await inject('PUT', `/v1/crm/organizations/${orgId}/views/${dashboard.id}`, { name: dashboard.name, collection: dashboard.collection, definition: dashboard.definition, visibility: 'everyone' });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('New view starts from suggestions, pins one, makes a Projects board; Display changes what a view lists', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  let current = null;
  try {
    const { page, errors } = await openPage(browser, { width: 1440, height: 900 });
    current = page;
    await openMenu(page);
    await page.locator('.crm-rail [data-new-view]').click();
    await page.waitForSelector('.crm-pop [data-nvp-pick]');
    const names = await page.locator('.crm-pop .crm-nvp-pick b').allInnerTexts();
    for (const name of ['Leads', 'Customers (current and past)', 'Everyone I sell to', 'Past customers', 'Projects in production', 'Who sent you leads', 'Upcoming appointments']) assert.ok(names.includes(name), `suggests ${name}: ${names}`);
    assert.ok(names.some((name) => ['To-dos due', 'Follow-ups due'].includes(name)), 'suggests what is due, in the words the terminology entry gives');
    await shot(page, '20-new-view-suggestions');

    // Pinning a suggestion: an admin is asked for whom; "Me" saves it as their own pinned view.
    await page.locator('.crm-pop [data-nvp-pin="past_customers"]').click();
    await page.locator('.crm-pop [data-nvp-pin-me="past_customers"]').click();
    await page.waitForFunction(() => document.querySelector('.crm-pop [data-nvp-pin="past_customers"]')?.getAttribute('aria-pressed') === 'true');
    const pinnedView = (await inject('GET', `/v1/crm/organizations/${orgId}/views`)).views.find((v) => v.definition.suggestion === 'past_customers');
    assert.equal(pinnedView?.pinned, true); assert.equal(pinnedView?.collection, 'contacts'); assert.equal(pinnedView?.visibility, 'private');
    assert.ok((await page.locator('.crm-rail').innerText()).includes('Past customers'), 'it is in the views menu');

    // A suggestion sets what the view lists and its filters; the person names it.
    await page.locator('.crm-pop [data-nvp-pick="production"]').click();
    await page.waitForSelector('.crm-pop [data-nv-name]');
    assert.equal(await page.locator('.crm-pop [data-nv-name]').inputValue(), 'Projects in production');
    assert.equal(await page.locator('.crm-pop [data-nvp-adjust]').count(), 1, 'it can go straight on to its filters');
    await page.locator('.crm-pop [data-nv-name]').fill('Jobs under way');
    await page.locator('.crm-pop [data-nv-create]').click();
    await page.waitForFunction(() => document.querySelector('.crm-pick-name')?.textContent === 'Jobs under way');
    // The seed's jobs are all still selling, so nothing is in production yet: the board is empty, every project is a row.
    await page.waitForSelector('.crm-content .crm-board, .crm-content .crm-empty');
    await settle(page);
    const everyProject = await inject('POST', `/v1/crm/organizations/${orgId}/query`, { collection: 'projects', definition: {} });
    assert.ok(everyProject.total >= 12, `every project is a row: ${everyProject.total}`);
    assert.equal(await page.locator('.crm-seg [data-layout="board"]').getAttribute('aria-pressed'), 'true');
    const made = (await inject('GET', `/v1/crm/organizations/${orgId}/views`)).views.find((v) => v.name === 'Jobs under way');
    assert.equal(made.collection, 'projects'); assert.equal(made.definition.group_by, 'stage_id'); assert.equal(made.definition.suggestion, 'production');
    assert.deepEqual(made.definition.filter.rules.map((r) => r.field), ['phase']);
    await shot(page, '21-projects-board');

    // View › Display › What it lists: switching keeps what applies, drops the rest with a note, and is an unsaved change.
    await page.locator('[data-view-pop]').click();
    await page.locator('.crm-pop [data-vp="display"]').click();
    await page.waitForSelector('.crm-pop [data-dcollection]');
    assert.equal(await page.locator('.crm-pop [data-dcollection]').inputValue(), 'projects');
    await page.locator('.crm-pop [data-dcollection]').selectOption('contacts');
    await page.waitForSelector('.crm-pop .crm-dc-note');
    assert.match(await page.locator('.crm-pop .crm-dc-note').innerText(), /dropped: Where it is/);
    await settle(page);
    assert.equal(await page.locator('.crm-savebar').isVisible(), true, 'changing what it lists is an unsaved change');
    assert.equal((await page.evaluate(() => window.__mounted)) !== undefined, true);
    await shot(page, '22-display-switched');
    await page.keyboard.press('Escape');
    await page.locator('.crm-savebar [data-save-menu]').click(); await page.locator('.crm-pop [data-sm="discard"]').click();
    await settle(page);
    assert.equal(await page.locator('.crm-savebar').isVisible(), false);
    const after = (await inject('GET', `/v1/crm/organizations/${orgId}/views`)).views.find((v) => v.id === made.id);
    assert.equal(after.collection, 'projects', 'discarding keeps the saved collection');

    // Nothing set at the start is final: start over from another suggestion, rename it, give it an icon and a
    // description, move it to Outreach and back, all on the same view, which is never deleted.
    const savedNow = async () => (await inject('GET', `/v1/crm/organizations/${orgId}/views`)).views.find((v) => v.id === made.id);
    const saveIt = async () => { await page.locator('.crm-savebar [data-save]').click(); await page.waitForFunction(() => document.querySelector('.crm-savebar')?.hidden === true); await settle(page); };
    await page.locator('[data-view-pop]').click();
    await page.locator('.crm-pop [data-vp="start_over"]').click();
    await page.waitForSelector('.crm-pop [data-so-pick]');
    assert.equal(await page.locator('.crm-pop [data-so-pick="production"]').getAttribute('aria-current'), 'true', 'it shows the suggestion it started from');
    await shot(page, '23-start-over');
    await page.locator('.crm-pop [data-so-pick="customers"]').click();
    await settle(page);
    assert.equal(await page.locator('.crm-savebar').isVisible(), true, 'starting over is an unsaved change');
    assert.equal(await page.locator('.crm-pick-name').innerText(), 'Jobs under way', 'it keeps its name');
    await page.locator('.crm-savebar [data-save-menu]').click(); await page.locator('.crm-pop [data-sm="discard"]').click();
    await settle(page);
    assert.equal((await savedNow()).definition.suggestion, 'production', 'Discard undoes starting over');
    await page.locator('[data-view-pop]').click();
    await page.locator('.crm-pop [data-vp="start_over"]').click();
    await page.locator('.crm-pop [data-so-pick="customers"]').click();
    await settle(page);
    await saveIt();
    let now = await savedNow();
    assert.equal(now.collection, 'contacts'); assert.equal(now.definition.suggestion, 'customers'); assert.equal(now.definition.icon, 'fa-user-check', 'the icon follows the suggestion');
    assert.ok(now.definition.filter.rules.length > 0, 'the suggestion\'s filters');

    await page.locator('[data-view-pop]').click();
    await page.locator('.crm-pop [data-vp="details"]').click();
    await page.waitForSelector('.crm-pop [data-vd-name]');
    await page.waitForFunction(() => /Customers \(current and past\)/.test(document.querySelector('.crm-pop [data-vd-from]')?.textContent || ''));
    await page.locator('.crm-pop [data-vd-name]').fill('Our customers');
    await page.locator('.crm-pop .crm-vd-icon:has(input[value="fa-star"])').click();
    await page.locator('.crm-pop [data-vd-description]').fill('Everyone we have done work for');
    await shot(page, '24-view-details');
    await page.locator('.crm-pop [data-vd-apply]').click();
    assert.equal(await page.locator('.crm-pick-name').innerText(), 'Our customers');
    await saveIt();
    now = await savedNow();
    assert.equal(now.name, 'Our customers'); assert.equal(now.definition.icon, 'fa-star'); assert.equal(now.definition.description, 'Everyone we have done work for');
    assert.equal(now.definition.suggestion, 'customers', 'saving keeps the suggestion it started from');

    for (const next of ['outreach', 'projects']) {
      await page.locator('[data-view-pop]').click();
      await page.locator('.crm-pop [data-vp="display"]').click();
      await page.locator('.crm-pop [data-dcollection]').selectOption(next);
      await page.waitForSelector('.crm-pop .crm-dc-note');
      await page.keyboard.press('Escape');
      await settle(page);
      await saveIt();
      now = await savedNow();
      assert.equal(now.collection, next, `it now lists ${next}`);
      if (next === 'outreach') assert.equal(now.definition.layout, 'overview', 'outreach shows its overview');
    }
    assert.equal(now.id, made.id); assert.equal(now.name, 'Our customers'); assert.equal(now.definition.icon, 'fa-star');
    assert.deepEqual(errors, []);
  } catch (error) {
    if (current && SHOTS) await current.screenshot({ path: path.join(SHOTS, 'failure-suggestions.png') }).catch(() => {});
    throw error;
  } finally { await browser.close(); }
});

test('Overview ↔ Board morphs the stages the pipeline widget and the board share, both ways; not under reduced motion (GP-698)', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  let current = null;
  try {
    const { page, errors } = await openPage(browser, { width: 1440, height: 900 });
    current = page;
    await pickView(page, 'Pipeline');
    await page.waitForSelector('.crm-board .crm-col');
    await settle(page);
    const columns = await page.locator('.crm-board > .crm-col[data-col]').evaluateAll((cols) => cols.map((c) => c.dataset.col));
    await page.locator('.crm-seg [data-layout="overview"]').click();
    await page.waitForSelector('.crm-ov-pipeline .crm-ov-bd[data-ov-col]');
    await page.waitForFunction(() => !document.querySelector('.crm-morph'));
    const stages = await page.locator('.crm-ov-pipeline').first().locator('.crm-ov-bd[data-ov-col]').evaluateAll((els) => els.map((el) => el.dataset.ovCol));
    const shared = [...new Set(stages)].filter((key) => columns.includes(key));
    assert.ok(shared.length >= 2, `the first pipeline widget's stage boards are keyed like the board's columns: ${JSON.stringify({ stages, columns })}`);
    // Slow the animations down so the transition can be looked at while it plays.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Animation.enable');
    await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.1 });
    const during = async () => {
      await page.waitForSelector('.crm-morph .crm-morph-ghost', { timeout: 5000 });
      return page.evaluate(() => ({ ghosts: [...document.querySelectorAll('.crm-morph .crm-morph-ghost')].map((g) => g.dataset.key), faces: document.querySelectorAll('.crm-morph-ghost > .crm-morph-face').length }));
    };
    const settled = () => page.waitForFunction(() => !document.querySelector('.crm-morph') && !document.querySelector('.crm-content').style.opacity && !document.getAnimations().some((a) => a.playState === 'running'), null, { timeout: 30000 });
    // Overview → Board: a stand-in per shared stage; afterwards every card is there, nothing hidden.
    await page.locator('.crm-seg [data-layout="board"]').click();
    const toBoard = await during();
    assert.deepEqual([...toBoard.ghosts].sort(), [...shared].sort(), 'one stand-in box per shared stage');
    assert.equal(toBoard.faces, toBoard.ghosts.length * 2, 'each box carries the old face over the new one');
    await settled();
    const board = await page.evaluate(() => ({ cols: document.querySelectorAll('.crm-board > .crm-col').length, hidden: [...document.querySelectorAll('.crm-board .crm-col, .crm-board .crm-card')].filter((el) => Number(getComputedStyle(el).opacity) < 1 || getComputedStyle(el).transform !== 'none').length }));
    assert.equal(board.cols, columns.length);
    assert.equal(board.hidden, 0, 'after the transition every column and card is fully shown in place');
    // Board → Overview: the same boxes back.
    await page.locator('.crm-seg [data-layout="overview"]').click();
    const toOverview = await during();
    assert.deepEqual([...toOverview.ghosts].sort(), [...shared].sort());
    await settled();
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.crm-ov-bd, .crm-ov-bd-row')].filter((el) => Number(getComputedStyle(el).opacity) < 1).length), 0, 'the stage boards and their automations are fully shown');
    // Reduced motion: switches at once.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.crm-seg [data-layout="board"]').click();
    await page.waitForSelector('.crm-board .crm-col');
    assert.equal(await page.locator('.crm-morph').count(), 0, 'no transition under reduced motion');
    assert.deepEqual(errors, []);
  } catch (error) {
    if (current && SHOTS) await current.screenshot({ path: path.join(SHOTS, 'failure-morph.png') }).catch(() => {});
    throw error;
  } finally { await browser.close(); }
});
