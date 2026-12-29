import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// The editor of staff workflows (docs/architecture/flows.md, "The editor") in a real browser against the real server:
// the same three views as every workflow (Edit, Map, Preview), a step edited on its own card, saved by itself as a
// draft with expected_version and published on purpose, the server's issues beside the field they name, somebody else's
// version taken, a branch made on the map that is a step in Edit and the reverse, the registry's palette, forms, styles
// and fit warnings, only looking, and what edit mode opens. FLOW_SCREENSHOTS=<dir> keeps screenshots.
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

const EDITOR = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css"><link rel="stylesheet" href="/portal/theme.css">
<style>:root{--primary:#2563eb;--primary-rgb:37,99,235}html,body{margin:0;height:100%;font-family:Inter,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:var(--fm-bg,#fff)}#host{height:100vh}#side{position:fixed;right:0;top:0;width:520px;height:100vh;display:none;background:#fff;z-index:5}</style>
<script>window.__APP={orgId:'__ORG__'};</script>
<script src="/libraries/platform-language/platform-language.js"></script><script src="/libraries/platform-api/platform-api.js"></script>
<script src="/libraries/flows/flow-player.js"></script><script src="/libraries/editor-frame/editor-frame.js"></script><script src="/libraries/flows/flow-editor.js"></script>
</head><body><div id="host"></div><div id="side"></div></body></html>`;

async function openPage(browser, viewport, options = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await context.addCookies([{ name: 'fm_platform_session', value: session.session, url: ORIGIN }, { name: 'fm_platform_session_csrf', value: session.csrf, url: ORIGIN }]);
  const requests = [];
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== ORIGIN) return url.hostname.endsWith('cdnjs.cloudflare.com') ? route.continue().catch(() => route.abort()) : route.abort();
    if (url.pathname === '/harness.html') return route.fulfill({ status: 200, contentType: 'text/html', body: EDITOR.replaceAll('__ORG__', orgId) });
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
  return { context, page, errors, requests };
}
async function shot(page, name) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PANEL = '.fme-panel ';
const flowUrl = (id) => `/v1/flows/organizations/${orgId}/flows/${id}`;
const latest = async (id) => (await inject('GET', `${flowUrl(id)}?latest=1`)).flow;
/** One page with the editor on `flowId`; what it showed is printed when the test fails. */
async function withEditor(options, run) {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  let opened = null;
  try {
    opened = await openPage(browser, options.viewport || { width: 1280, height: 800 }, options);
    const { page } = opened;
    page.setDefaultTimeout(8000);
    if (options.mount) {
      await page.evaluate((mount) => { window.ed = window.FirstMateFlowEditor.mount(document.getElementById('host'), mount); }, options.mount);
      await page.waitForSelector(options.mount.readOnly ? '.fmwm-card' : '.wfc .fms-card');
    }
    await run(opened);
    assert.deepEqual(opened.errors, [], 'no page errors');
  } catch (error) {
    if (opened) console.log('PAGE', opened.errors, JSON.stringify(opened.requests.slice(-4)).slice(0, 1500), (await opened.page.locator('body').innerText().catch(() => '')).slice(0, 1200));
    throw error;
  } finally { await browser.close(); }
}
const NOW = '.wfc .fms-card[data-state=now] ';
/** Goes to a step and waits for its card to have come to rest (a hand on the page stops the slide where it is). */
const step = async (page, name) => { await page.locator('.wfc-tree [data-go]', { hasText: name }).first().click(); await page.waitForFunction((words) => document.querySelector('.wfc .fms-card[data-state=now] .fms-title')?.textContent.includes(words) && !document.querySelector('.fms-view')._glide, name); };
/** Touches a line of the step being worked on and has its settings open. */
const block = async (page, name) => {
  const line = page.locator(`${NOW}.wfc-line`, { hasText: name }).first();
  await line.locator('.fms-q > b, .fms-say, .fms-note, .wfc-chip, .fms-h').first().click();
  if (!await page.locator('.fme-panel[data-about=step]').isVisible()) await line.locator('[data-do=settings]').click();
  await page.locator('.fme-panel[data-about=step]').waitFor();
};
const add = async (page, name) => { await page.locator(`${NOW}[data-add-more]`).click(); await page.locator('.efr-pop button', { hasText: name }).first().click(); };
const state = (page, wanted) => page.waitForFunction((id) => window.ed.state === id, wanted);
const view = (page, name) => page.locator(`[data-editor-mode=${name}]`).first().click();
const newLead = async (id) => { const { newLeadFlow, SUGGESTED_QUESTIONS } = await import('../flows/new-lead.js'); await inject('POST', `/v1/flows/organizations/${orgId}/flows`, { id, definition: newLeadFlow({ contact: 'call', no_answer: ['text', 'retry'], questions: SUGGESTED_QUESTIONS.slice(0, 3) }) }); };

test('a step is edited on its own card, saved by itself as a draft and published on purpose', () => withEditor({ mount: { flowId: 'new_lead_call' } }, async ({ page, requests }) => {
  const flow = await latest('new_lead_call');
  assert.equal(await page.locator('.wfc-tree [data-go]:not(.is-ref):not(.is-end)').count(), flow.definition.steps.length, 'every step is in the list of steps');
  assert.equal(await page.locator(`${NOW}.wfc-line`).count(), flow.definition.steps.find((entry) => entry.id === flow.definition.start).blocks.length, 'the step is its lines, as people see them');
  await shot(page, '01-edit');

  // Words are typed on the card and inserted as words: a first name is saved as {{contact.first_name}}.
  await step(page, 'They answered');
  const say = page.locator(`${NOW}.wfc-line .fms-say [data-f=text]`).first();
  await say.click(); await page.keyboard.press('Control+A'); await page.keyboard.type('Hi, this is Dana with Summit Roofing. ');
  await page.locator('.wfc-line[data-picked] [data-do=value]').click();
  await page.locator('.efr-pop button', { hasText: /first name/i }).first().click();
  await page.keyboard.press('Escape');
  assert.match(await say.innerText(), /Summit Roofing\. first name/i);

  await page.locator(`${NOW}[data-add=ask]`).click();
  await page.waitForFunction(() => document.activeElement?.dataset?.f === 'label');
  await page.keyboard.type('How old is the roof?'); await page.keyboard.press('Enter');
  await page.locator('.wfc-line[data-picked] [data-do=settings]').click();
  await page.locator(`${PANEL}select[data-path$=".input"]`).selectOption('number');
  await state(page, 'draft');
  let saved = await latest('new_lead_call');
  assert.equal(saved.published_version, 1, 'saving by itself never publishes');
  assert.ok(saved.latest_version > 1);
  const greet = () => saved.definition.steps.find((entry) => entry.id === 'greet');
  assert.match(greet().blocks[0].text, /^Hi, this is Dana with Summit Roofing\. \{\{contact\.first_name\}\}/);
  assert.equal(greet().blocks.filter((entry) => entry.label === 'How old is the roof?' && entry.input === 'number').length, 1);
  assert.ok(requests.filter((entry) => entry.method === 'PUT').every((entry) => entry.body.publish === false && entry.body.expected_version > 0));

  // Undo and redo take back what was done, one thing at a time.
  const blocks = () => page.evaluate(() => window.ed.definition.steps.find((entry) => entry.id === 'greet').blocks.length);
  const now = await blocks();
  for (let i = 0; i < 6 && await blocks() === now; i++) await page.locator('[data-fme-undo]').click();
  assert.equal(await blocks(), now - 1, 'undo takes the question out');
  while (await page.locator('[data-fme-redo]').isEnabled()) await page.locator('[data-fme-redo]').click();
  assert.equal(await blocks(), now);

  // The preview plays what is on the screen, whole.
  await view(page, 'preview');
  await page.locator('.fme-stage .fmf-option', { hasText: 'They answered' }).click();
  await page.waitForFunction(() => /Summit Roofing/.test(document.querySelector('.fme-stage')?.innerText || ''));
  await shot(page, '02-preview');
  await view(page, 'edit');

  await page.locator('[data-editor-action=publish]').click();
  await state(page, 'published');
  saved = await latest('new_lead_call');
  assert.equal(saved.published_version, saved.latest_version, 'published');
}));

test("the server's issue is beside its field; somebody else's version is not written over", async () => {
  await newLead('issue_call');
  await withEditor({ mount: { flowId: 'issue_call' } }, async ({ page, requests }) => {
    await step(page, 'Who it is');
    await block(page, 'speaking');
    await page.locator(`${PANEL}.fme-more summary`).click();
    const key = page.locator(`${PANEL}input[data-path$=".key"]`), was = await key.inputValue();
    await key.fill('need');
    await state(page, 'error');
    // The key it clashes with is asked on a later step, which the list of steps marks; the issue is beside the field there.
    await page.locator('.wfc-tree [data-go]', { hasText: 'The job' }).locator('i.bad').waitFor();
    await step(page, 'The job');
    await block(page, 'What do you need done');
    await page.locator('.fme-issue').first().waitFor();
    assert.match(await page.locator('.fme-issue').first().innerText(), /asked twice/);
    await shot(page, '03-issue');
    await step(page, 'Who it is');
    await block(page, 'speaking');
    if (!await key.isVisible()) await page.locator(`${PANEL}.fme-more summary`).click();
    await key.fill(was === 'name' ? 'full_name' : 'name');
    await state(page, 'draft');
    assert.equal(await page.locator('.fme-issue').count(), 0, 'fixed, and nothing says otherwise');

    // Somebody else saves meanwhile: the next save is refused and the person chooses.
    const theirs = await latest('issue_call');
    await inject('PUT', flowUrl('issue_call'), { definition: { ...theirs.definition, name: 'Theirs' }, expected_version: theirs.latest_version });
    await page.locator('.efr-name').fill('Mine');
    await page.keyboard.press('Enter');
    await state(page, 'conflict');
    assert.ok(requests.some((entry) => entry.method === 'PUT' && entry.status === 409));
    assert.equal((await latest('issue_call')).definition.name, 'Theirs', 'nothing written over');
    await shot(page, '04-conflict');
  });
});

test('a branch made on the map is a step in Edit, and a step made in Edit is on the map', async () => {
  await newLead('map_call');
  await withEditor({ mount: { flowId: 'map_call' } }, async ({ page }) => {
    const definition = () => page.evaluate(() => window.ed.definition);
    const before = await definition();
    await view(page, 'map');
    await page.waitForSelector('.fmwm-card');
    assert.equal(await page.locator('.fmwm-card:not([data-node^="outcome:"])').count(), before.steps.length, 'a card for every step');
    assert.equal(await page.locator('.fmwm [data-node^="outcome:"]').count(), before.outcomes.length, 'and one for every outcome');
    await shot(page, '05-map');

    // From "The job": a new question whose first answer goes to a new step.
    await page.locator('[data-map=fit]').click();
    await page.waitForTimeout(400);
    await page.locator('.fmwm [data-node="ask_need"] .fmwm-n').click();
    await page.locator('[data-tool=branch]').click();
    await page.locator('.efr-pop button', { hasText: /new question/i }).click();
    // It asks at once where the first answer goes.
    await page.locator('.efr-pop button', { hasText: /^New step$/ }).click();
    await page.waitForFunction((count) => document.querySelectorAll('.fmwm-card:not([data-node^="outcome:"])').length > count, before.steps.length);
    await page.keyboard.type('Check the address');
    await page.keyboard.press('Enter');
    let after = await definition();
    const made = after.steps.find((entry) => entry.title === 'Check the address');
    assert.ok(made, 'the new step is named where it was made');
    const asked = after.steps.find((entry) => entry.id === 'ask_need').blocks.find((entry) => entry.kind === 'choice' && entry.options.some((option) => option.to === made.id));
    assert.ok(asked, 'its answer goes there');

    await view(page, 'edit');
    await step(page, 'Check the address');
    assert.equal(await page.locator(`${NOW}.fms-title`).innerText(), 'Check the address');
    // The other way round: a step added here is a card there.
    await page.locator(`${NOW}.wfc-out [data-target]`).click();
    await page.locator('.efr-pop button', { hasText: 'A new step' }).click();
    await page.waitForFunction(() => document.activeElement?.dataset?.f === 'title');
    await page.keyboard.type('Say goodbye'); await page.keyboard.press('Enter');
    await view(page, 'map');
    await page.waitForFunction(() => [...document.querySelectorAll('.fmwm-title')].some((title) => title.value === 'Say goodbye'));
    await state(page, 'draft');
    after = (await latest('map_call')).definition;
    assert.ok(after.steps.some((entry) => entry.title === 'Say goodbye') && after.steps.some((entry) => entry.id === made.id), 'both are saved');

    // Removing the card takes every way to it with it.
    await page.locator('[data-map=fit]').click();
    await page.waitForTimeout(400);
    await page.locator(`.fmwm [data-node="${made.id}"] .fmwm-n`).click();
    await page.keyboard.press('Delete');
    await page.waitForFunction((id) => !window.ed.definition.steps.some((entry) => entry.id === id), made.id);
    assert.equal(JSON.stringify(await definition()).includes(`"to":"${made.id}"`), false);
  });
});

test('blocks, their settings, styles and what does not fit come from the registries', async () => {
  const alter = (pathname, body) => {
    if (!/\/flows(\/library)?$/.test(pathname) || !Array.isArray(body.styles)) return null;
    body.styles = body.styles.map((style) => style.id === 'call_script' ? { ...style, offers: { ...style.offers, width: [280, 300] } } : style);
    body.block_kinds = [...body.block_kinds, { kind: 'mystery', family: 'later', title: 'Mystery', description: 'A kind with no form here.', audiences: ['staff'], effects: 'none', needs: {}, collects: false, fields: {} }];
    return body;
  };
  await newLead('registry_call');
  await withEditor({ mount: { flowId: 'registry_call' }, alter }, async ({ page }) => {
    await step(page, 'They answered');
    await page.locator(`${NOW}[data-add-more]`).click();
    const offered = await page.locator('.efr-pop button').allInnerTexts();
    assert.ok(offered.some((label) => /Mystery/.test(label)), 'the menu is the registry');
    await page.keyboard.press('Escape');
    await add(page, /^Widget/);
    await page.locator('.wfc-widgets [data-widget="work.completion"]').first().click();
    await page.locator('.wfc-line[data-picked] [data-do=settings]').click();
    assert.equal(await page.locator(`${PANEL}select[data-widget-pick]`).inputValue(), 'work.completion');
    await page.locator(`${PANEL}select[data-path$=".config.method"]`).selectOption('select_all');
    assert.match(await page.locator(`${PANEL}.fmk-fit`).first().innerText(), /needs 320px/);
    await add(page, /^Mystery/);
    assert.equal(await page.locator(`${PANEL}textarea[data-type="json-block"]`).count(), 1, 'a kind with no form is still editable');
    await page.locator('.wfc-line[data-picked] [data-do=remove]').click();

    await page.locator('.is-more').first().click();
    await page.locator('.efr-pop button', { hasText: 'Style' }).click();
    assert.match(await page.locator('[data-style-form] [data-style-fit]').innerText(), /needs 320px/);
    await page.locator('[data-style-form] select[data-style-id]').selectOption('panel');
    await page.waitForFunction(() => window.ed.definition.style?.id === 'panel');
    await state(page, 'draft');
    const saved = (await latest('registry_call')).definition;
    assert.equal(saved.style.id, 'panel');
    assert.deepEqual(saved.steps.find((entry) => entry.id === 'greet').blocks.find((entry) => entry.kind === 'widget').config, { method: 'select_all' });
    await page.evaluate(() => window.ed.destroy());

    // A public workflow is offered no data or action blocks.
    await page.evaluate(() => { window.ed = window.FirstMateFlowEditor.mount(document.getElementById('host'), { definition: { ...window.FirstMateFlowEditor.blankFlow('workflow'), audience: 'public' } }); });
    await page.locator(`${NOW}[data-add-more]`).click();
    const open = (await page.locator('.efr-pop button').allInnerTexts()).join('\n');
    assert.match(open, /Question/);
    assert.doesNotMatch(open, /Widget|Action|Project|Check/);
  });
});

test('a new workflow is made on its first change; only looking has nothing to edit', () => withEditor({ mount: {} }, async ({ page, requests }) => {
  assert.equal(requests.some((entry) => entry.method === 'POST' && /\/flows$/.test(entry.path)), false, 'opening makes nothing');
  await page.locator('.efr-name').fill('T-shirt order');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.ed.flowId);
  const id = await page.evaluate(() => window.ed.flowId), made = await latest(id);
  assert.deepEqual([made.definition.name, made.definition.kind, made.published_version], ['T-shirt order', 'workflow', 0]);
  await page.evaluate(() => window.ed.destroy());

  // Narrow, and only to look at: the map, and a tap on a card shows what is on it.
  await page.evaluate(() => { const side = document.getElementById('side'); side.style.display = 'block'; window.ed = window.FirstMateFlowEditor.mount(side, { flowId: 'new_lead_call', readOnly: true }); });
  await page.waitForSelector('#side .fmwm-card');
  assert.equal(await page.locator('#side [data-editor-action=publish], #side [data-editor-mode=edit], #side [data-map=add]').count(), 0);
  await page.locator('#side [data-node="greet"]').click();
  await page.waitForSelector('#side .fme-panel [data-pick]');
  const greet = (await latest('new_lead_call')).definition.steps.find((entry) => entry.id === 'greet');
  assert.equal(await page.locator('#side .fme-panel [data-pick]').count(), greet.blocks.length, 'every line of the step is there to read');
  assert.equal(await page.locator('#side .fme-panel :is(textarea,input,select):not([disabled])').count(), 0, 'nothing in it can be typed in');
  await shot(page, '06-read-only');
}));

test('Edit flow opens the editor the flow has, and publishing redraws the flow on the page', async () => {
  await inject('POST', `/v1/flows/organizations/${orgId}/flows`, { id: 'closeout_like', definition: { schema_version: 2, name: 'Close the job', kind: 'workflow', audience: 'staff', start: 's1',
    steps: [{ id: 's1', title: 'Look it over', blocks: [{ id: 'say_1', kind: 'say', text: 'Check the job.' }, { id: 'c1', kind: 'check', check: 'photos' }], next: null }], outcomes: [] } });
  await inject('POST', `/v1/flows/organizations/${orgId}/flows`, { id: 'compiled_call', definition: { schema_version: 2, name: 'Compiled', kind: 'call', audience: 'staff', start: 'a',
    steps: [{ id: 'a', title: 'Hello', blocks: [{ id: 's', kind: 'say', text: 'Hi' }], next: null }], outcomes: [], metadata: { call_script_workflow: { id: 'script_1', version: 1 } } } });
  await withEditor({}, async ({ page, requests }) => {
    // A compiled call opens the script it was compiled from, in the workflow editor.
    const script = await page.evaluate(async () => {
      window.FirstMateEmbeddableApps = { prepare: async (id) => ({ mount: ({ params }) => { window.__embed = { id, ...params.embed }; return { destroy() {} }; } }) };
      const handle = await window.FirstMateFlowEditor.edit('compiled_call'); await handle.ready; handle.close();
      return [handle.which, window.__embed.id, window.__embed.collection, window.__embed.scriptId];
    });
    assert.deepEqual(script, ['call_script', 'documents.studio', 'call_script', 'script_1']);

    await page.evaluate(() => { const side = document.getElementById('side'); side.style.display = 'block'; window.__player = window.FirstMateFlows.mount(side, { flowId: 'closeout_like', surface: 'panel' }); });
    await page.waitForFunction(() => /Check the job\./.test(document.querySelector('#side .fmf')?.textContent || ''));
    assert.equal(await page.evaluate(async () => (window.__edit = await window.FirstMateFlowEditor.edit('closeout_like')).which), 'flow');
    const dialog = page.locator('.fm-flow-editor-modal');
    // A typed [first name] is the value, as everywhere.
    await dialog.locator('.wfc-line .fms-say [data-f=text]').first().click();
    await page.keyboard.press('Control+A'); await page.keyboard.type('Check the whole job, [first name].'); await page.keyboard.press('Escape');
    await dialog.locator('[data-editor-action=publish]').click();
    await page.waitForFunction(() => /Check the whole job/.test(document.querySelector('#side .fmf')?.textContent || ''), null, { timeout: 15000 });
    assert.ok(requests.some((entry) => entry.method === 'POST' && entry.path.endsWith('/flows/closeout_like/push') && entry.status === 200), 'the open run was moved to the published version');
    assert.equal((await latest('closeout_like')).definition.steps[0].blocks[0].text, 'Check the whole job, {{contact.first_name}}.');
  });
});
