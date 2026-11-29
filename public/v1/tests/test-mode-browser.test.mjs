import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// Test mode in a browser (docs/architecture/edit-mode.md "Test mode"): the assistant's tools put a flow and its button
// in the owner's draft; the owner's page draws the button in the project window's Operations header with a Test pill;
// clicking it plays the flow as a test run whose note lists what would happen; nothing is written. Another person's
// page has no such button. At 1280 and 375 wide. TEST_MODE_SCREENSHOTS=<dir> keeps the screenshots.
// node --experimental-sqlite --import tsx --test tests/test-mode-browser.test.mjs

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://testmode.test';
const SHOTS = process.env.TEST_MODE_SCREENSHOTS || '';
const SLOT = 'project.operations.header.end';
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.html': 'text/html' };
const cookieValue = (setCookie, name) => (Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : []).find((v) => v.startsWith(`${name}=`))?.split(';')[0].split('=').slice(1).join('=') || '';
let app = null, storageRoot = '', orgId = '', owner = null, other = null, itemId = '', flowId = '';

async function register(suffix, name, organization) {
  const { nextTestPhone } = await import('./helpers/platform-fixture.js');
  const response = await app.inject({ method: 'POST', url: '/v1/platform/auth/register', payload: {
    phone: nextTestPhone(), email: `${suffix}@example.test`, password: 'correct horse battery staple', name, company: 'Summit Roofing', ...(organization ? { organization_id: organization } : {})
  } });
  assert.ok(response.statusCode < 400, response.body);
  const body = JSON.parse(response.body);
  return { body, session: cookieValue(response.headers['set-cookie'], 'fm_platform_session'), csrf: cookieValue(response.headers['set-cookie'], 'fm_platform_session_csrf') };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), 'firstmate-test-mode-'));
  Object.assign(process.env, {
    NODE_ENV: 'test', PLATFORM_HEARTBEAT_DISABLED: '1', WORK_SCHEDULER_DISABLED: '1', FIRSTMEASURE_JOB_WORKERS: '0',
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, 'platform'), CRM_STORAGE_ROOT: path.join(storageRoot, 'crm'),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, 'firstmeasure'), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, 'firstmeasure', 'projects_index.sqlite'),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, 'pricebook'), EMAIL_OUTBOUND_DISABLED: '1', V1_LOG_LEVEL: 'error', CORS_ALLOWED_ORIGINS: ORIGIN
  });
  const { buildApp } = await import('../src/app.js');
  app = await buildApp();
  await app.ready();
  const suffix = Math.random().toString(36).slice(2, 8);
  owner = await register(`owner-${suffix}`, 'Dana Owner', `org_test_mode_${suffix}`);
  orgId = owner.body.organization.id;
  other = await register(`other-${suffix}`, 'Oscar Other', '');
  const { enableExpandedPlatformFixture } = await import('./helpers/platform-fixture.js');
  await enableExpandedPlatformFixture(orgId, {});

  // What the assistant does, through its own tools, as the owner.
  const ctx = { orgId, userId: owner.body.user.id, role: 'owner', permissions: { '*': true }, branchId: 'default', identity: { email: `owner-${suffix}@example.test` }, user: { name: 'Dana Owner' }, organization: { data: {} } };
  const { flowsTools } = await import('../flows/assistant.js');
  const call = (name, args) => flowsTools.find((entry) => entry.name === name).execute({ agentId: 'assistant', orgId, branchId: 'default', userId: ctx.userId, userName: 'Dana Owner', ctx, settings: {}, subjectId: '', input: {}, changeLog: [], actions: [], trace: [], renders: [], scratch: { userMessage: 'add a roof check workflow with a button in the Ops header' } }, args);
  const saved = await call('flows_save_draft', { definition: JSON.stringify({
    schema_version: 2, name: 'Roof check', description: '', icon: 'fa-clipboard-check', kind: 'workflow', audience: 'staff', start: 'who',
    steps: [
      { id: 'who', title: 'Who is it for', blocks: [
        { id: 'name', kind: 'ask', key: 'name', label: 'Customer name', input: 'text', required: true },
        { id: 'make', kind: 'contact', mode: 'create', from: { name: 'answers.name' } }
      ], next: 'done' },
      { id: 'done', title: 'Wrap up', blocks: [{ id: 'say', kind: 'say', text: 'Thanks, {{answers.name}}.' }, { id: 'end', kind: 'outcome', outcome: 'checked' }], next: null }
    ],
    outcomes: [{ id: 'checked', label: 'Checked', color: '#16a34a', effects: [] }]
  }) });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  flowId = saved.flow_id;
  const added = await call('slots_draft_item', { slot: SLOT, change: 'add', label: 'Roof check', icon: 'fa-clipboard-check', flow_id: flowId });
  assert.equal(added.ok, true, JSON.stringify(added));
  itemId = added.item_id;
});
after(async () => {
  if (app) await app.close();
  await (await import('./helpers/platform-fixture.js')).closePlatformFixtureStores();
  await (await import('../platform/sql_store.js')).closeSqlStoresForTests();
  try { await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (error) { if (!['EBUSY', 'EPERM'].includes(error?.code)) throw error; }
});

const harness = (org) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>:root{--primary:#2563eb;--primary-rgb:37,99,235}html,body{margin:0;font-family:Arial,sans-serif;background:#fff}
.head{display:flex;align-items:center;gap:12px;padding:12px 16px;border-bottom:1px solid #e4e7ec}.head h1{font-size:16px;margin:0}#host{flex:1;display:flex;justify-content:flex-end}</style>
<script>window.__APP={orgId:'${org}',userOrgId:'${org}'};</script>
<script src="/libraries/platform-api/platform-api.js"></script>
<script src="/libraries/conditions/conditions.js"></script>
<script src="/libraries/app-runtime/slot-resolve.js"></script>
<script src="/libraries/app-runtime/app-slots.js"></script>
<script src="/libraries/flows/flow-player.js"></script>
</head><body><div class="head"><h1>Operations</h1><div id="host"></div></div></body></html>`;

async function openPage(browser, viewport, who) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await context.addCookies([{ name: 'fm_platform_session', value: who.session, url: ORIGIN }, { name: 'fm_platform_session_csrf', value: who.csrf, url: ORIGIN }]);
  const writes = [];
  const org = who.body.organization.id;
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === '/harness.html') return route.fulfill({ status: 200, contentType: 'text/html', body: harness(org) });
    if (url.pathname.startsWith('/v1/')) {
      const response = await app.inject({ method: request.method(), url: url.pathname + url.search, payload: request.postData() || undefined, headers: { ...request.headers(), host: 'testmode.test' } });
      if (request.method() !== 'GET') writes.push(`${request.method()} ${url.pathname}`);
      return route.fulfill({ status: response.statusCode, headers: { 'content-type': String(response.headers['content-type'] || 'application/json') }, body: response.body });
    }
    try { return route.fulfill({ status: 200, contentType: TYPES[path.extname(url.pathname)] || 'application/octet-stream', body: await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))) }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${ORIGIN}/harness.html`);
  await page.waitForFunction(() => window.AppSlots && window.FirstMateFlows);
  await page.evaluate(async (slot) => { await window.AppSlots.ready; window.slot = window.AppSlots.mount(document.getElementById('host'), slot, { context: { project: { labor_line_count: 0 } } }); }, SLOT);
  return { context, page, errors, writes };
}
async function shot(page, name) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await writeFile(path.join(SHOTS, `${name}.png`), await page.screenshot({ fullPage: false }));
}

test('the owner sees the Test button, and it plays a test run that writes nothing (1280 and 375)', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const { listAllContacts } = await import('../contacts/records.js');
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 375, height: 812 }]) {
      const { context, page, errors } = await openPage(browser, viewport, owner);
      const button = `[data-slot-item="${itemId}"]`;
      await page.waitForSelector(button, { timeout: 15000 });
      assert.equal(await page.getAttribute(button, 'data-slot-test'), '', 'marked as a test item');
      assert.equal((await page.textContent(`${button} .fm-slot-test-pill`)).trim(), 'Test');
      assert.match(await page.getAttribute(button, 'aria-label'), /only you see it/);
      // Narrow: icon and pill only, so the header keeps its other buttons in view.
      await page.waitForTimeout(300);
      assert.equal(await page.getAttribute(button, 'data-slot-show'), viewport.width < 640 ? 'icon' : null);
      await shot(page, `test-pill-${viewport.width}`);

      const contacts = (await listAllContacts(orgId)).length;
      await page.click(button);
      await page.waitForSelector('[data-flow-test]', { timeout: 15000 });
      assert.match(await page.textContent('[data-flow-test]'), /Test run: nothing is saved/);
      await page.fill('input', 'Pat Doe');
      await shot(page, `test-run-step-${viewport.width}`);
      await page.click('[data-next]');
      await page.waitForFunction(() => /Would create a contact for Pat Doe/.test(document.querySelector('[data-flow-test]')?.textContent || ''), null, { timeout: 15000 });
      await shot(page, `test-run-would-${viewport.width}`);
      // The end of a test run says nothing was saved (never "Everything is saved").
      await page.click('[data-next]');
      await page.waitForSelector('[data-done]', { timeout: 15000 });
      const end = await page.textContent('[data-done]');
      assert.match(end, /Test run finished\. Nothing was saved\./);
      assert.doesNotMatch(end, /Everything is saved/);
      await shot(page, `test-run-done-${viewport.width}`);
      assert.equal((await listAllContacts(orgId)).length, contacts, 'no contact was made');
      assert.deepEqual(errors, []);
      await context.close();
    }
    // Someone else in another organization, and the draft is not theirs: no Test button.
    const { context, page } = await openPage(browser, { width: 1280, height: 800 }, other);
    await page.waitForTimeout(500);
    assert.equal(await page.$(`[data-slot-item="${itemId}"]`), null);
    assert.equal(await page.$('[data-slot-test]'), null);
    await context.close();
  } finally { await browser.close(); }
});
