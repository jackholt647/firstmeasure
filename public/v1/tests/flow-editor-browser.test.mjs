import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// The flow editor (docs/architecture/flows.md, "The editor") in a real browser against the real server: CRM settings ›
// Flows lists the organization's flows, the editor draws a whole flow as a map, edits it in place, plays it in the
// preview, saves it with expected_version, shows the server's validation issues next to the field they name, makes a
// new flow and archives one. Read-only is the same map with nothing to edit. FLOW_SCREENSHOTS=<dir> keeps screenshots.
// node --experimental-sqlite --import tsx --test tests/flow-editor-browser.test.mjs

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://flows.test';
const SHOTS = process.env.FLOW_SCREENSHOTS || '';
let app = null, storageRoot = '', session = null, orgId = '';

const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.html': 'text/html' };
const cookieValue = (setCookie, name) => (Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : []).find((v) => v.startsWith(`${name}=`))?.split(';')[0].split('=').slice(1).join('=') || '';

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), 'firstmate-flow-editor-browser-'));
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
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: 'correct horse battery staple', name: 'Dana Owner', company: 'Summit Roofing', organization_id: `org_flow_ui_${suffix}`
  } });
  assert.equal(registered.statusCode < 400, true, registered.body);
  orgId = JSON.parse(registered.body).organization.id;
  session = { session: cookieValue(registered.headers['set-cookie'], 'fm_platform_session'), csrf: cookieValue(registered.headers['set-cookie'], 'fm_platform_session_csrf') };
  await enableExpandedPlatformFixture(orgId, {});
  await inject('POST', `/v1/crm/organizations/${orgId}/presets/apply`, { industry: 'roofing', employees: 30, capabilities: true });
  const { newLeadFlow, SUGGESTED_QUESTIONS } = await import('../flows/new-lead.js');
  await inject('POST', `/v1/flows/organizations/${orgId}/flows`, { id: 'new_lead_call', definition: newLeadFlow({ contact: 'call', no_answer: ['text', 'retry'], questions: SUGGESTED_QUESTIONS.slice(0, 3) }) });
});
after(async () => {
  if (app) await app.close();
  await (await import('./helpers/platform-fixture.js')).closePlatformFixtureStores();
  await (await import('../platform/sql_store.js')).closeSqlStoresForTests();
  try { await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (error) { if (!['EBUSY', 'EPERM'].includes(error?.code)) throw error; }
});

async function inject(method, url, payload) {
  const response = await app.inject({ method, url, payload, headers: { cookie: `fm_platform_session=${session.session}; fm_platform_session_csrf=${session.csrf}`, 'x-platform-csrf': decodeURIComponent(session.csrf) } });
  assert.ok(response.statusCode < 400, `${method} ${url}: ${response.statusCode} ${response.body}`);
  return JSON.parse(response.body || 'null');
}

const HARNESS = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">
<style>:root{--primary:#2563eb;--primary-rgb:37,99,235}html,body{margin:0;height:100%;font-family:Inter,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:#fff}#main{height:100vh}</style>
<script>window.__APP={orgId:'__ORG__'};window.FirstMateEmbeddableApps={registerApp(def){window.__crm=def;}};window.PlatformAssistant={mountSurface(c){return {ready:Promise.resolve(),refresh(){},destroy(){},endVoice(){}};}};</script>
<script src="/libraries/platform-language/platform-language.js"></script>
<script src="/libraries/platform-terminology/platform-terminology.js"></script>
<script src="/libraries/platform-api/platform-api.js"></script>
<script src="/libraries/flows/flow-player.js"></script>
<script src="/libraries/flows/flow-editor.js"></script>
<script src="/libraries/app-runtime/app-chrome.js"></script>
<script src="/libraries/forms-api/forms-api.js"></script>
<script src="/libraries/apps/settings/forms.js"></script>
<script src="/libraries/apps/crm/app.js?v=test"></script>
</head><body><div id="main"><div data-portal-loading>Loading CRM...</div></div><div id="side" style="position:fixed;left:0;top:0;width:520px;height:700px;display:none;background:#fff"></div>
<script>window.__mounted=window.__crm.mount({roots:{main:document.getElementById('main')},orgId:'__ORG__'});</script></body></html>`;

// The editors on their own (no CRM): the map, the script editor and the player, as edit mode and setups load them.
const EDITORS = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">
<style>:root{--primary:#2563eb;--primary-rgb:37,99,235}html,body{margin:0;height:100%;font-family:Inter,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:#fff}#host{height:100vh}#side{position:fixed;right:0;top:0;width:760px;height:100vh;background:#fff;display:none}</style>
<script>window.__APP={orgId:'__ORG__'};</script>
<script src="/libraries/platform-language/platform-language.js"></script><script src="/libraries/platform-api/platform-api.js"></script>
<script src="/libraries/flows/flow-player.js"></script><script src="/libraries/flows/flow-editor.js"></script><script src="/libraries/flows/flow-script-editor.js"></script>
</head><body><div id="host"></div><div id="side"></div></body></html>`;

async function openPage(browser, viewport, options = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await context.addCookies([{ name: 'fm_platform_session', value: session.session, url: ORIGIN }, { name: 'fm_platform_session_csrf', value: session.csrf, url: ORIGIN }]);
  const requests = [];
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== ORIGIN) return url.hostname.endsWith('cdnjs.cloudflare.com') ? route.continue().catch(() => route.abort()) : route.abort();
    if (url.pathname === '/harness.html') return route.fulfill({ status: 200, contentType: 'text/html', body: (options.html || HARNESS).replaceAll('__ORG__', orgId) });
    if (url.pathname.startsWith('/v1/')) {
      const response = await app.inject({ method: request.method(), url: url.pathname + url.search, payload: request.postData() || undefined, headers: { ...request.headers(), host: 'flows.test' } });
      if (options.alter && request.method() === 'GET' && response.statusCode < 400) { const body = options.alter(url.pathname, JSON.parse(response.body)); if (body) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }); }
      if (url.pathname.includes('/v1/flows/')) requests.push({ method: request.method(), path: url.pathname, body: request.postData() ? JSON.parse(request.postData()) : null, status: response.statusCode, ...(response.statusCode >= 400 ? { error: response.body.slice(0, 300) } : {}) });
      return route.fulfill({ status: response.statusCode, headers: { 'content-type': String(response.headers['content-type'] || 'application/json') }, body: response.body });
    }
    try { const body = await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))); return route.fulfill({ status: 200, contentType: TYPES[path.extname(url.pathname)] || 'application/octet-stream', body }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto(`${ORIGIN}/harness.html`);
  if (!options.html) await page.waitForSelector('.crm-rail', { state: 'attached', timeout: 20000 });
  return { context, page, errors, requests };
}
async function shot(page, name) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

test('CRM settings › Forms and Workflows: the map, in-place edits, preview, save, server issues, new flow, archive, read-only', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  let page = null, errors = [], requests = [];
  try {
    ({ page, errors, requests } = await openPage(browser, { width: 1440, height: 900 }));

    // CRM settings has exactly Forms and Workflows (where it opens), General and Automations; the first is the shared library
    // (libraries/apps/settings/forms.js) listing website forms, call scripts and staff workflows with their kind.
    // At this width the rail's settings item is the phone one (hidden); the header's gear is a slot this harness lacks.
    await page.evaluate(() => document.querySelector('[data-open-panel="settings"]').click());
    await page.waitForSelector('[data-settings-modal-tab="forms"]');
    assert.deepEqual(await page.locator('[data-settings-modal-tab]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-settings-modal-tab'))), ['forms', 'general', 'automations']);
    await page.locator('[data-settings-modal-tab="forms"]').click();
    const flowRow = (id) => page.locator(`.fms-row[data-act="flow-open"][data-id="${id}"]`);
    await flowRow('new_lead_call').waitFor();
    assert.match(await flowRow('new_lead_call').innerText(), /New lead call[\s\S]*Call script[\s\S]*Staff only/);
    await shot(page, '01-flows-list');

    // The editor draws the whole flow: every step, the outcomes, and a line from each way out to where it leads.
    // Edit opens the script editor first (the prototype beside the map); its Map view opens this editor.
    await flowRow('new_lead_call').click();
    await page.waitForSelector('.fse-modal .fse-tree .fse-node');
    await page.locator('.fse-modal [data-map]').click();
    await page.waitForSelector('.fm-flow-editor-modal .fme-map');
    const flow = (await inject('GET', `/v1/flows/organizations/${orgId}/flows/new_lead_call?latest=1`)).flow;
    assert.equal(await page.locator('.fme-card[data-step]').count(), flow.definition.steps.length, 'one card per step');
    assert.equal(await page.locator('.fme-outcome-card').count(), flow.definition.outcomes.length, 'one card per outcome');
    await page.waitForFunction(() => document.querySelectorAll('.fme-wires path').length >= 5);
    const dial = page.locator('.fme-card[data-step="dial"]');
    assert.match(await dial.innerText(), /They answered[\s\S]*No answer[\s\S]*Wrong number[\s\S]*Not a lead/, 'the first step shows its choice options and where each goes');
    assert.ok(await page.locator('.fme-wires path[data-wire="dial>outcome:not_a_lead"]').count(), 'a wire from Wrong number to the Not a lead outcome');
    assert.equal(await page.locator('.fme-seg [data-kind-set="call"]').getAttribute('aria-pressed'), 'true', 'it is a call script');
    await shot(page, '02-editor-map');

    // In place: open "They answered", edit the greeting with a template, add a question, send an option to an outcome.
    await page.locator('.fme-card[data-step="greet"]').click();
    const greet = page.locator('.fme-card[data-step="greet"][aria-current="true"]');
    await greet.waitFor();
    const say = greet.locator('[data-block-kind="say"] textarea').first();
    await say.fill('Hi, this is Dana with Summit Roofing. ');
    // Templates read and insert as words, as in the script editor: [first name] is saved as {{contact.first_name}}.
    assert.match(await say.inputValue(), /^Hi, this is Dana/);
    await greet.locator('[data-block-kind="say"] .fme-chip', { hasText: '[first name]' }).click();
    assert.match(await say.inputValue(), /Summit Roofing\. \[first name\]$/, 'a template chip inserts its word at the cursor');
    await greet.locator('[data-add-block="ask"]').click();
    const ask = greet.locator('[data-block-kind="ask"]').last();
    await ask.locator('input[data-path$=".label"]').fill('How old is the roof?');
    await ask.locator('select[data-path$=".input"]').selectOption('number');
    await ask.locator('select[data-saves-to]').selectOption('custom');
    await ask.locator('input[data-path$=".saves_to"]').fill('project.cf.roof_age');
    await page.locator('.fme-card[data-step="next"]').click();
    const next = page.locator('.fme-card[data-step="next"][aria-current="true"]');
    await next.locator('[data-block-kind="choice"] select[data-option-target$=".options.1"]').selectOption('outcome:call_back');
    assert.match(await next.locator('.fme-exits').innerText(), /Call them back later[\s\S]*Call back later/, 'the exit now ends at the outcome');
    assert.equal(await page.locator('.fme-status').innerText(), 'Unsaved changes');
    await shot(page, '03-editing');

    // Play runs the unsaved definition in the flow player's preview.
    await page.locator('[data-play]').click();
    await page.waitForSelector('.fme-play .fmf-preview-tag');
    assert.match(await page.locator('.fme-play .fmf').innerText(), /Did they answer\?/);
    await page.locator('.fme-play .fmf-option', { hasText: 'They answered' }).click();
    await page.waitForSelector('.fme-play .fmf[data-step="greet"]');
    assert.match(await page.locator('.fme-play .fmf-say').first().innerText(), /Summit Roofing/, 'the preview plays the edited greeting');
    assert.ok(await page.locator('.fme-play [data-key^="answer_"]').count(), 'the new question is in the preview');
    await shot(page, '04-preview');
    await page.locator('[data-play-close]').click();

    // A server issue is drawn next to the field it names: the new question reuses an answer key.
    await page.locator('.fme-card[data-step="greet"]').click();
    await page.locator('.fme-card[data-step="greet"] [data-block-kind="ask"]').last().locator('input[data-path$=".key"]').fill('need');
    await page.locator('[data-save]').click();
    // One question per step: the key it clashes with is asked on its own step after this one, where the issue shows.
    const issue = page.locator('.fme-card[data-step="ask_need"] [data-block-kind="ask"] .fme-issue');
    await issue.first().waitFor();
    assert.match(await issue.first().innerText(), /asked twice/);
    assert.match(await page.locator('.fme-banner').innerText(), /Not saved/);
    await shot(page, '05-server-issue');

    // Fixed and saved: PUT with expected_version, a new version with every edit.
    await page.locator('.fme-card[data-step="greet"]').click();
    await page.locator('.fme-card[data-step="greet"] [data-block-kind="ask"]').last().locator('input[data-path$=".key"]').fill('roof_age');
    assert.equal(await page.locator('.fme-card[data-step="greet"] .fme-issue').count(), 0, 'editing the field clears its issue');
    await page.locator('[data-save]').click();
    await page.waitForFunction(() => /version 2/.test(document.querySelector('.fme-status')?.textContent || ''));
    const put = requests.filter((r) => r.method === 'PUT' && r.path.endsWith('/flows/new_lead_call'));
    assert.deepEqual(put.map((r) => [r.status, r.body.expected_version]), [[400, 1], [200, 1]]);
    const saved = (await inject('GET', `/v1/flows/organizations/${orgId}/flows/new_lead_call?latest=1`)).flow;
    const greetStep = saved.definition.steps.find((s) => s.id === 'greet');
    assert.equal(greetStep.blocks[0].text, 'Hi, this is Dana with Summit Roofing. {{contact.first_name}}');
    assert.deepEqual(greetStep.blocks.at(-1), { id: 'ask_1', kind: 'ask', label: 'How old is the roof?', key: 'roof_age', input: 'number', options: [], required: false, placeholder: '', saves_to: 'project.cf.roof_age' });
    assert.equal(saved.definition.steps.find((s) => s.id === 'next').blocks[1].options[1].outcome, 'call_back');

    // Someone else saves meanwhile: the next save is refused as a conflict and offers Reload.
    await inject('PUT', `/v1/flows/organizations/${orgId}/flows/new_lead_call`, { definition: { ...saved.definition, description: 'Changed elsewhere' }, expected_version: 2 });
    await page.locator('.fme-name').fill('New lead call (mine)');
    await page.locator('[data-save]').click();
    await page.waitForSelector('.fme-banner [data-reload]');
    await page.locator('.fme-banner [data-reload]').click();
    await page.waitForFunction(() => /version 3/.test(document.querySelector('.fme-status')?.textContent || ''));
    assert.equal(await page.locator('.fme-name').inputValue(), 'New lead call');
    await page.locator('.fme-top [data-close]').click();
    await page.waitForSelector('.fm-flow-editor-modal', { state: 'detached' });

    // New flow: a blank workflow, named, given a second step and a New menu entry, saved with POST.
    if (await page.locator('[data-act="start-tab"][data-start="flow"]').count()) await page.locator('[data-act="start-tab"][data-start="flow"]').click();
    await page.locator('[data-act="flow-blank"][data-kind="workflow"]').click();
    await page.waitForSelector('.fse-modal .fse-card');
    await page.locator('.fse-modal [data-map]').click();
    await page.waitForSelector('.fm-flow-editor-modal .fme-card[data-step="step_1"]');
    assert.equal(await page.locator('.fme-status').innerText(), 'Not saved yet');
    await page.locator('.fme-name').fill('T-shirt order');
    await page.locator('.fme-card[data-step="step_1"] [data-block-kind="say"] textarea').fill('Take the order.');
    await page.locator('.fme-card[data-step="step_1"] select[data-target="steps.0.next"]').selectOption('new-step');
    assert.equal(await page.locator('.fme-card[data-step]').count(), 2, 'picking "+ A new step" makes one and links it');
    await page.locator('[data-settings]').click();
    await page.locator('input[data-path="entry.new_menu.enabled"]').check();
    await page.locator('input[data-path="entry.new_menu.label"]').fill('T-shirt');
    await shot(page, '06-new-flow');
    await page.locator('[data-save]').click();
    await page.waitForFunction(() => /version 1/.test(document.querySelector('.fme-status')?.textContent || ''));
    const created = requests.find((r) => r.method === 'POST' && /\/flows$/.test(r.path));
    assert.equal(created.status, 201);
    await page.locator('.fme-top [data-close]').click();
    await page.waitForSelector('.fms-row:has-text("T-shirt order")');
    const menu = await inject('GET', `/v1/flows/organizations/${orgId}/flows/new-menu`);
    assert.deepEqual(menu.flows.map((entry) => entry.label), ['T-shirt'], 'the new flow is a New menu item');

    // Archive takes it out of the list and the New menu; Show archived brings it back with Restore.
    const row = page.locator('.fms-row', { hasText: 'T-shirt order' });
    await row.locator('[data-act="flow-archive"]').click();
    await page.waitForSelector('.fms-row:has-text("T-shirt order")', { state: 'detached' });
    assert.deepEqual((await inject('GET', `/v1/flows/organizations/${orgId}/flows/new-menu`)).flows, []);
    await page.locator('[data-flows-archived]').check();
    await page.waitForSelector('.fms-row.archived:has-text("T-shirt order") [data-archived="1"]');

    await page.locator('[data-settings-modal-close]').first().click();
    await page.waitForSelector('[data-settings-modal="crm-settings"]', { state: 'detached' });
    // Read-only (how the automations hub opens a flow): the same map, nothing to edit.
    await page.evaluate(() => { const side = document.getElementById('side'); side.style.display = 'block'; window.__ro = window.FirstMateFlowEditor.mount(side, { flowId: 'new_lead_call', readOnly: true }); });
    await page.waitForSelector('#side .fme[data-readonly] .fme-card[data-step="dial"]');
    assert.equal(await page.locator('#side [data-save]').count(), 0, 'no save button');
    await page.locator('#side .fme-card[data-step="greet"]').click();
    await page.waitForSelector('#side .fme-card[data-step="greet"][aria-current="true"]');
    assert.equal(await page.locator('#side .fme-card[data-step="greet"] textarea:not([disabled]), #side .fme-card[data-step="greet"] input:not([disabled])').count(), 0, 'every field is read-only');
    assert.equal(await page.locator('#side [data-add-block]').first().isVisible(), false, 'no add buttons');
    // The side panel is narrow, so the map stacks its columns and leaves out the lines.
    assert.equal(await page.locator('#side .fme-wires').evaluate((node) => getComputedStyle(node).display), 'none');
    await shot(page, '07-read-only-narrow');

    assert.deepEqual(errors, [], 'no page errors');
  } catch (error) {
    // What the page showed when it failed, so a failure says more than a timeout.
    if (page) console.log('PAGE', errors, requests.slice(-4), (await page.locator('body').innerText().catch(() => '')).slice(0, 1500));
    throw error;
  } finally {
    await browser.close();
  }
});

// The unified library in both editors (docs/architecture/flows.md, "Editing"): the block palette is the registry
// (grouped by family, filtered by audience), every kind's settings form is generated from its registry fields (a JSON
// box for a kind with none), `widget`, `check` and `each` are editable, the style picker previews the step in the
// chosen style, and style-fit warnings sit beside the block they name. The registry and styles are altered on the way
// to the page (a narrower call-script style, a kind with no fields) so a warning and the fallback can be seen.
test('Both editors: registry palette, generated forms, widget/check/each, style picker with preview, fit warnings, edit mode', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  let page = null, errors = [], requests = [];
  await inject('POST', `/v1/flows/organizations/${orgId}/flows`, { id: 'closeout_like', definition: { schema_version: 2, name: 'Close the job', kind: 'workflow', audience: 'staff', start: 's1',
    steps: [{ id: 's1', title: 'Look it over', blocks: [{ id: 'say_1', kind: 'say', text: 'Check the job.' }, { id: 'c1', kind: 'check', check: 'photos' }], next: null }], outcomes: [] } });
  const alter = (pathname, body) => {
    if (!/\/flows(\/library)?$/.test(pathname) || !Array.isArray(body.styles)) return null;
    body.styles = body.styles.map((style) => style.id === 'call_script' ? { ...style, offers: { ...style.offers, width: [280, 300] } } : style);
    body.block_kinds = [...body.block_kinds, { kind: 'mystery', family: 'later', title: 'Mystery', description: 'A kind with no form here.', audiences: ['staff'], effects: 'none', needs: {}, collects: false, fields: {} }];
    return body;
  };
  try {
    ({ page, errors, requests } = await openPage(browser, { width: 1440, height: 900 }, { html: EDITORS, alter }));

    // ── The map editor ──
    await page.evaluate(() => { window.__map = window.FirstMateFlowEditor.mount(document.getElementById('host'), { flowId: 'new_lead_call' }); });
    await page.locator('.fme-card[data-step="greet"]').click();
    const greet = page.locator('.fme-card[data-step="greet"][aria-current="true"]');
    await greet.locator('[data-palette] [data-family="check"] [data-add-block="check"]').waitFor();
    assert.deepEqual(await greet.locator('[data-palette] .fmk-family').evaluateAll((nodes) => nodes.map((node) => node.dataset.family)), ['core', 'records', 'actions', 'widget', 'check', 'module', 'public', 'later'], 'the palette is the registry, by family');
    assert.equal(await greet.locator('[data-add-block="say"]').innerText(), 'Say', 'a call script still says Say');
    // A widget: picked from the catalog, its own settings from its config schema; it needs 320px, so the (narrowed)
    // call-script style warns beside it, and the Style button counts it.
    await greet.locator('[data-add-block="widget"]').click();
    const widget = greet.locator('[data-block-kind="widget"]');
    await widget.locator('select[data-widget-pick] option[value="work.completion"]').waitFor({ state: 'attached' });
    await widget.locator('select[data-widget-pick]').selectOption('work.completion');
    await greet.locator('[data-block-kind="widget"] select[data-path$=".config.method"]').selectOption('select_all');
    assert.match(await greet.locator('[data-block-kind="widget"] .fmk-fit').innerText(), /"Widget" needs 320px; Call script is 300px wide\./);
    assert.equal(await page.locator('[data-style-open] .fme-badge').innerText(), '1');
    // A check: its settings generated from the registry (the read defaults to closeout's checks), shown once per row.
    await greet.locator('[data-add-block="check"]').click();
    const check = greet.locator('[data-block-kind="check"]');
    assert.equal(await check.locator('input[data-path$=".read"]:not([data-each])').inputValue(), 'project-closeout.checks');
    await check.locator('input[data-path$=".check"]').fill('photos');
    await check.locator('.fmk-more summary').click();
    await check.locator('input[data-path$=".each.read"]').fill('work-orders.open');
    await check.locator('input[data-path$=".each.row_key"]').fill('id');
    // A kind with no fields gets the JSON box (and is taken out again: the server does not know it).
    await greet.locator('[data-add-block="mystery"]').click();
    assert.equal(await greet.locator('[data-block-kind="mystery"] textarea[data-type="json-block"]').count(), 1);
    await greet.locator('[data-block-kind="mystery"] [data-block-remove]').click();
    // Closed, the step shows the warning as a mark.
    await page.locator('.fme-card[data-step="dial"]').click();
    assert.equal(await page.locator('.fme-card[data-step="greet"] [data-fit-dot]').count(), 1);
    await shot(page, '08-map-palette-widget-check');

    // The style picker: the call script's style with its warning, the step being edited played in it; Panel fits.
    await page.locator('.fme-card[data-step="greet"]').click();
    await page.locator('[data-style-open]').click();
    await page.waitForSelector('[data-style-preview] .fmk-sheet[data-style="call_script"] .fmf');
    assert.equal(await page.locator('[data-style-form] select[data-style-id]').inputValue(), 'call_script');
    assert.match(await page.locator('[data-style-form] [data-style-fit]').innerText(), /needs 320px/);
    await page.waitForFunction(() => /Summit Roofing/.test(document.querySelector('[data-style-preview] .fmf')?.textContent || ''));
    await shot(page, '09-map-style-call-script');
    await page.locator('[data-style-form] select[data-style-id]').selectOption('panel');
    await page.locator('[data-style-form] select[data-style-param="header"]').selectOption('none');
    await page.waitForSelector('[data-style-preview] .fmk-sheet[data-style="panel"] .fmf');
    assert.match(await page.locator('[data-style-form] [data-style-fit]').innerText(), /Every block fits/);
    assert.equal(await page.locator('[data-style-open] .fme-badge').count(), 1, 'the call surface still plays its own style, so the warning stays counted');
    await shot(page, '10-map-style-panel');
    const before = (await inject('GET', `/v1/flows/organizations/${orgId}/flows/new_lead_call?latest=1`)).flow.latest_version;
    await page.locator('[data-save]').click();
    await page.waitForFunction((n) => new RegExp(`version ${n}`).test(document.querySelector('.fme-status')?.textContent || ''), before + 1);
    const saved = (await inject('GET', `/v1/flows/organizations/${orgId}/flows/new_lead_call?latest=1`)).flow.definition;
    assert.deepEqual(saved.style, { id: 'panel', params: { header: 'none' } });
    const blocks = saved.steps.find((step) => step.id === 'greet').blocks;
    assert.deepEqual(blocks.find((block) => block.kind === 'widget'), { id: 'widget_1', kind: 'widget', label: '', widget: 'work.completion', version: '1', config: { method: 'select_all' }, required: false });
    assert.deepEqual(blocks.find((block) => block.kind === 'check'), { id: 'check_1', kind: 'check', label: '', read: 'project-closeout.checks', args: {}, check: 'photos', display: 'card', each: { read: 'work-orders.open', args: {}, row_key: 'id' } });
    await page.evaluate(() => window.__map.destroy());

    // A public flow is offered no data or action blocks: the public kinds (effects declared, phase 3) and the core ones.
    await page.evaluate(() => { window.__pub = window.FirstMateFlowEditor.mount(document.getElementById('host'), { definition: { ...window.FirstMateFlowEditor.blankFlow('workflow'), audience: 'public' } }); });
    await page.waitForSelector('#host [data-palette]');
    assert.deepEqual((await page.locator('#host [data-palette] [data-add-block]').evaluateAll((nodes) => nodes.map((node) => node.dataset.addBlock))).sort(), ['appointment', 'ask', 'choice', 'consent', 'contact_details', 'group', 'property_measurement', 'say']);
    await page.evaluate(() => { window.__pub.destroy(); document.getElementById('host').innerHTML = ''; });

    // The map in a 760px panel: the columns stack, the style picker stacks above its preview.
    await page.evaluate(() => { const side = document.getElementById('side'); side.style.display = 'block'; window.__narrow = window.FirstMateFlowEditor.mount(side, { flowId: 'new_lead_call' }); });
    await page.locator('#side .fme-card[data-step="greet"]').click();
    await page.locator('#side [data-style-open]').click();
    await page.waitForSelector('#side [data-style-preview] .fmf');
    assert.equal(await page.locator('#side .fme-style').evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(' ').length), 1);
    await shot(page, '11-map-style-760');
    await page.evaluate(() => { window.__narrow.destroy(); const side = document.getElementById('side'); side.innerHTML = ''; side.style.display = 'none'; document.getElementById('host').innerHTML = ''; });

    // ── The script editor ──
    await page.evaluate(() => { window.__script = window.FirstMateFlowScriptEditor.mount(document.getElementById('host'), { flowId: 'closeout_like', tutorial: false, chat: false }); });
    const generic = page.locator('.fse-card[data-dist="0"] .fse-generic[data-generic-kind="check"]');
    await generic.waitFor();
    await generic.click();
    assert.equal(await page.locator('.fse-box input[data-path="b.check"]').inputValue(), 'photos', 'a check is set in the box, from its registry fields');
    await page.locator('.fse-box input[data-path="b.check"]').fill('warranty');
    await page.locator('.fse-card[data-dist="0"] [data-add="more"]').click();
    assert.deepEqual(await page.locator('.fse-box [data-palette] [data-add-kind]').evaluateAll((nodes) => nodes.map((node) => node.dataset.addKind)), ['group', 'contact', 'project', 'widget', 'check', 'module', 'mystery'], '+ More: every other kind the registry holds');
    await page.locator('.fse-box [data-add-kind="widget"]').click();
    await page.locator('.fse-box select[data-widget-pick] option[value="project.photos.review"]').waitFor({ state: 'attached' });
    await page.locator('.fse-box select[data-widget-pick]').selectOption('project.photos.review');
    await page.locator('.fse-box input[data-path="b.config.limit"]').fill('12');
    // As a call script the narrowed call style warns under the widget.
    await page.locator('.fse-top [data-kind="call"]').click();
    await page.waitForSelector('.fse-card[data-dist="0"] .fse-fits .fmk-fit');
    assert.match(await page.locator('.fse-card[data-dist="0"] .fse-fits').innerText(), /"Widget" needs 320px/);
    await shot(page, '12-script-more-widget');
    await page.locator('.fse-top [data-style-open]').click();
    await page.waitForSelector('.fse-stylebox [data-style-preview] .fmk-sheet[data-style="call_script"] .fmf');
    await page.waitForFunction(() => /Check the job/.test(document.querySelector('.fse-stylebox [data-style-preview] .fmf')?.textContent || ''));
    const overlap = await page.evaluate(() => document.querySelector('.fse-card[data-dist="0"]').getBoundingClientRect().right - document.querySelector('.fse-stylebox').getBoundingClientRect().left);
    assert.ok(overlap <= 0, `the style panel sits beside the step, not over it (${overlap}px)`);
    await page.locator('.fse-stylebox select[data-style-id]').selectOption('modal');
    await page.waitForSelector('.fse-stylebox [data-style-preview] .fmk-sheet[data-style="modal"] .fmf');
    await shot(page, '13-script-style');
    await page.locator('.fse-top [data-kind="workflow"]').click();
    await page.locator('.fse-top [data-save]').click();
    await page.waitForFunction(() => /v2/.test(document.querySelector('.fse-state')?.textContent || ''));
    const script = (await inject('GET', `/v1/flows/organizations/${orgId}/flows/closeout_like?latest=1`)).flow.definition;
    assert.equal(script.style.id, 'modal');
    assert.deepEqual(script.steps[0].blocks.map((block) => [block.kind, block.check || block.widget || block.text]), [['say', 'Check the job.'], ['check', 'warranty'], ['widget', 'project.photos.review']]);
    assert.deepEqual(script.steps[0].blocks[2].config, { limit: 12 });
    await page.evaluate(() => { window.__script.destroy(); });

    // ── Edit mode's "Edit flow": the right editor, and saving redraws the flow on the page ──
    const opened = await page.evaluate(async () => { const handle = await window.FirstMateFlowEditor.edit('new_lead_call'); const kind = handle.which; handle.close(); return kind; });
    assert.equal(opened, 'map', 'new_lead_call now holds a widget and a check, so it opens in the map');
    await inject('POST', `/v1/flows/organizations/${orgId}/flows`, { id: 'simple_call', definition: { schema_version: 2, name: 'Simple call', kind: 'call', audience: 'staff', start: 'a',
      steps: [{ id: 'a', title: 'Hello', blocks: [{ id: 's', kind: 'say', text: 'Hi [first name]' }, { id: 'q', kind: 'ask', key: 'need', label: 'Need?' }], next: null }], outcomes: [] } });
    const scripted = await page.evaluate(async () => { const handle = await window.FirstMateFlowEditor.edit('simple_call'); const kind = handle.which; handle.close(); return kind; });
    assert.equal(scripted, 'script', 'a call script of lines and inputs opens as a script');
    await page.evaluate(() => { document.querySelectorAll('.fse-modal,.fm-flow-editor-modal').forEach((node) => node.remove()); const side = document.getElementById('side'); side.style.display = 'block'; window.__player = window.FirstMateFlows.mount(side, { flowId: 'closeout_like', surface: 'panel' }); });
    await page.waitForFunction(() => /Check the job\./.test(document.querySelector('#side .fmf')?.textContent || ''));
    assert.equal(await page.evaluate(async () => (window.__edit = await window.FirstMateFlowEditor.edit('closeout_like')).which), 'map', 'a flow with a widget and a check opens in the map');
    await page.locator('.fm-flow-editor-modal .fme-card[data-step="s1"][aria-current="true"] [data-block-kind="say"] textarea').fill('Check the whole job, [first name].');
    await page.locator('.fm-flow-editor-modal [data-save]').click();
    await page.waitForFunction(() => /Check the whole job/.test(document.querySelector('#side .fmf')?.textContent || ''), null, { timeout: 15000 });
    assert.ok(requests.some((r) => r.method === 'POST' && r.path.endsWith('/flows/closeout_like/push') && r.status === 200), 'the open run was pushed to the saved version');
    const pushed = (await inject('GET', `/v1/flows/organizations/${orgId}/flows/closeout_like?latest=1`)).flow.definition;
    assert.equal(pushed.steps[0].blocks[0].text, 'Check the whole job, {{contact.first_name}}.', 'typed words are saved as templates');
    await shot(page, '14-edit-mode-reload');

    assert.deepEqual(errors, [], 'no page errors');
  } catch (error) {
    if (page) console.log('PAGE', errors, requests.slice(-4), (await page.locator('body').innerText().catch(() => '')).slice(0, 1500));
    throw error;
  } finally {
    await browser.close();
  }
});
