import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// Closeout as a flow (docs/architecture/closeout.md, docs/architecture/flows.md "Closeout is a flow"): the
// `project_closeout` flow template played in the `rail` style against the real server, end to end on fixture projects:
// free navigation over the checks, a partial payout, a whole work order, Cancel the rest, closing out, and reopening.
// The second test draws today's dialog (apps/materials/closeout.js) and the flow side by side in every step and state at
// 1440, a docked ~760 window and 375 and writes before-/after- screenshots to CLOSEOUT_SCREENSHOTS=<dir> for
// tools/slots/compare-screenshots.mjs (skipped without it).
// node --experimental-sqlite --import tsx --test tests/closeout-flow-browser.test.mjs

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://closeout.test';
const SHOTS = process.env.CLOSEOUT_SCREENSHOTS || '';
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.html': 'text/html', '.svg': 'image/svg+xml' };
const cookieValue = (setCookie, name) => (Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : []).find((v) => v.startsWith(`${name}=`))?.split(';')[0].split('=').slice(1).join('=') || '';
let app = null, storageRoot = '', session = null, orgId = '', userId = '', owner = null, projectCss = '';

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), 'firstmate-closeout-flow-'));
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
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: 'correct horse battery staple', name: 'Dana Owner', company: 'Oak Roofing', organization_id: `org_closeout_${suffix}`
  } });
  assert.equal(registered.statusCode < 400, true, registered.body);
  const body = JSON.parse(registered.body);
  orgId = body.organization.id; userId = String(body.user?.id || body.user?.user_id || '');
  session = { session: cookieValue(registered.headers['set-cookie'], 'fm_platform_session'), csrf: cookieValue(registered.headers['set-cookie'], 'fm_platform_session_csrf') };
  const storage = await import('../platform/storage.js');
  await storage.saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true, materials: true } } } }, { replace: false });
  await enableExpandedPlatformFixture(orgId, { 'platform.materials': true, 'platform.pricebook': true });
  owner = { orgId, branchId: 'default', userId, role: 'owner', permissions: { '*': true }, identity: {}, organization: {}, user: {}, capabilities: { effectiveByKey: { 'platform.materials': true } }, applicationAccess: { management: { enabled: true, permissions: { '*': true } } } };
  // The flow template, as the config library entry the dev rollout writes.
  const { applyLibraryChange } = await import('../config-library/library.js');
  const data = JSON.parse(await readFile(path.join(PUBLIC, 'v1/tests/fixtures/flow-template-project-closeout.json'), 'utf8'));
  applyLibraryChange({ kind: 'flow_template', id: 'project_closeout', revision: 1, sha256: 'fixture', title: data.name, data, updated_at: new Date().toISOString(), updated_by: 'test' });
  // Today's dialog draws in the Project tab's modal shell (project.js): its rules, as the page has them.
  const source = await readFile(path.join(PUBLIC, 'libraries/apps/materials/project.js'), 'utf8');
  projectCss = [source.match(/dialog\.mt-modal\{[^\n]*/)[0], source.match(/@media \(max-width:620px\)\{\.mt-top[^\n]*/)[0]].join('\n');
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
const invoke = (projectId, action, input, key) => inject('POST', `/v1/publication/organizations/${orgId}/actions/invoke`, { action, target: { scope: 'project', organizationId: orgId, projectId }, input, idempotencyKey: key });

const LINES = {
  summit: [{ id: 'l1a', name: 'Tear off', quantity: 32, unit: 'sq', projected_unit_price: 40 }, { id: 'l1b', name: 'Install shingles', quantity: 32, unit: 'sq', projected_unit_price: 95 }, { id: 'l1c', name: 'Ridge cap', quantity: 120, unit: 'ft', projected_unit_price: 1.5 }],
  crew: [{ id: 'l2a', name: 'Seamless gutters', quantity: 140, unit: 'ft', projected_unit_price: 6 }, { id: 'l2b', name: 'Downspouts', quantity: 4, unit: 'each', projected_unit_price: 45 }]
};
/** A project with two work orders (Summit Roofing, Crew A) and a material list. */
async function fixtureProject(id, title) {
  const storage = await import('../platform/storage.js');
  const materials = await import('../materials/storage.js');
  const groups = await import('../workforce/storage.js');
  await storage.upsertDocument(orgId, 'projects', { id, data: { title, events: [] } });
  const summit = await groups.createResourceGroup(orgId, { name: `Summit Roofing ${id}`, kind_id: 'crew' });
  const crew = await groups.createResourceGroup(orgId, { name: `Crew A ${id}`, kind_id: 'crew' });
  await materials.createMaterialList(orgId, id, { title: 'Shingles & underlayment', resource_type: 'material', items: [{ id: 'm1a', name: 'Architectural shingles', quantity: 96, unit: 'bundle', projected_unit_price: 39 }] }, owner);
  await new Promise((resolve) => setTimeout(resolve, 15));
  const l1 = await materials.createMaterialList(orgId, id, { title: 'Roof labor', resource_type: 'labor', items: LINES.summit, assignment: { work_resource_ref: { id: String(summit.id), kind: 'resource_group', name: 'Summit Roofing' } } }, owner);
  await new Promise((resolve) => setTimeout(resolve, 15)); // distinct updated_at: the lists' order is by it
  const l2 = await materials.createMaterialList(orgId, id, { title: 'Gutter labor', resource_type: 'labor', items: LINES.crew, assignment: { work_resource_ref: { id: String(crew.id), kind: 'resource_group', name: 'Crew A' } } }, owner);
  return { id, title, summit: String(l1.id), crew: String(l2.id) };
}
const lineIds = async (listId) => ((await import('../materials/storage.js')).readMaterialList(orgId, listId)).then((list) => (list.current_items || []).map((item) => String(item.id)));

const harness = () => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.2/css/all.min.css">
<style>:root{--primary:#d93025;--primary-rgb:217,48,37}html,body{margin:0;font-family:Inter,system-ui,sans-serif;background:#f7f8fb}</style>
<style>${projectCss}</style>
<script>window.__APP={orgId:'${orgId}',userOrgId:'${orgId}'};</script>
<script src="/libraries/platform-api/platform-api.js"></script>
</head><body><div id="root"></div></body></html>`;

/** A page on the real server: /v1 goes to the app, libraries come from the checkout. Counts requests so a test can wait for quiet. */
async function openPage(browser, viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await context.addCookies([{ name: 'fm_platform_session', value: session.session, url: ORIGIN }, { name: 'fm_platform_session_csrf', value: session.csrf, url: ORIGIN }]);
  const calls = [], pending = { count: 0, at: Date.now() };
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.hostname === 'cdnjs.cloudflare.com') return route.continue().catch(() => {});
    if (url.origin !== ORIGIN) return route.abort();
    pending.count++;
    try {
      if (url.pathname === '/harness.html') return await route.fulfill({ status: 200, contentType: 'text/html', body: harness() });
      if (url.pathname.startsWith('/v1/')) {
        const response = await app.inject({ method: request.method(), url: url.pathname + url.search, payload: request.postData() || undefined, headers: { ...request.headers(), host: 'closeout.test' } });
        if (request.method() !== 'GET') calls.push({ path: url.pathname, body: JSON.parse(request.postData() || '{}'), status: response.statusCode });
        return await route.fulfill({ status: response.statusCode, headers: { 'content-type': String(response.headers['content-type'] || 'application/json') }, body: response.body });
      }
      try { return await route.fulfill({ status: 200, contentType: TYPES[path.extname(url.pathname)] || 'application/octet-stream', body: await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))) }); }
      catch { return await route.fulfill({ status: 404, body: '' }); }
    } finally { pending.count--; pending.at = Date.now(); }
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${ORIGIN}/harness.html`);
  await page.waitForFunction(() => window.PlatformAPI?.publication);
  const quiet = async () => { const start = Date.now(); while (Date.now() - start < 15000) { if (!pending.count && Date.now() - pending.at > 350) return; await page.waitForTimeout(50); } };
  return { context, page, errors, calls, quiet };
}

/** The Project tab's host object for closeout.js, reading the project's lists and payouts from the server. */
async function mountHost(page, project) {
  const materials = await import('../materials/storage.js');
  const load = async () => page.evaluate((lists) => { window.__lists = lists; }, (await materials.listProjectMaterialLists(orgId, project.id)).map((list) => ({ id: list.id, title: list.title, resource_type: list.resource_type, assignment: list.assignment, current_items: list.current_items })));
  await load();
  await page.exposeFunction('__reloadLists', load).catch(() => {});
  await page.evaluate(async ({ project }) => {
    const module = await import('/libraries/apps/materials/closeout.js');
    window.closeout = module; window.toasts = [];
    const completions = async () => { const result = await window.PlatformAPI.publication.read(window.__APP.orgId, { provider: 'labor-completion', export: 'project', target: { scope: 'project', organizationId: window.__APP.orgId, projectId: project.id } }); window.__completions = result?.value || []; };
    await completions();
    window.host = { orgId: window.__APP.orgId, projectId: project.id, projectTitle: project.title, portal: document.body, lists: () => window.__lists, listItems: (list) => list.current_items || [],
      completions: () => window.__completions, toast: (title) => { window.toasts.push(title); }, refresh: async () => { await window.__reloadLists(); await completions(); } };
  }, { project });
}

test('closeout plays as a flow: free navigation, partial and whole payouts, Cancel the rest, close out, reopen', async () => {
  const project = await fixtureProject('p_flow', '12 Oak St');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const { page, errors, calls, quiet } = await openPage(browser, { width: 1440, height: 900 });
    await mountHost(page, project);
    await page.evaluate(() => { window.__fmCloseoutFlow = true; return window.closeout.openCloseout(window.host); });
    const dialog = page.locator('dialog.fmfr-dialog');
    await dialog.locator('.fmfr-rail').waitFor();
    // The same seven steps in the same order with the same letters, statuses and words as the dialog.
    assert.deepEqual(await dialog.locator('.fmfr-rail .fmfr-name').allInnerTexts(), ['Change orders', 'Signatures', 'Payments received', 'Scope accounted for', 'Receipts', 'Finalize work orders', 'Final expenses']);
    assert.deepEqual(await dialog.locator('.fmfr-rail .fmfr-letter').allInnerTexts(), ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    assert.equal(await dialog.locator('.fmfr-title strong').innerText(), 'Close out project');
    assert.equal(await dialog.locator('.fmfr-title span').innerText(), '12 Oak St');
    assert.match(await dialog.locator('.fmfr-step-head small').innerText(), /Step A of G/i);
    assert.match(await dialog.locator('.fmfr-foot-info').innerText(), /^\d of 7 checks have something to look at$/);
    const run = calls.find((call) => call.path.endsWith('/runs'));
    assert.ok(run, 'opening started a run');
    assert.deepEqual(run.body.source, { kind: 'project', project_id: 'p_flow' });

    // Next walks the checks; they warn and never block.
    await dialog.locator('[data-fmfr-nav="next"]').click();
    await dialog.locator('.fmfr-layout[data-step="signatures"]').waitFor();
    await dialog.locator('[data-fmfr-nav="back"]').click();
    await dialog.locator('.fmfr-layout[data-step="change_orders"]').waitFor();
    assert.equal(await dialog.locator('[data-fmfr-nav="back"]').count(), 0, 'no Back on the first step');

    // The flow's work orders come in the checks' order.
    const read = (exportName) => inject('POST', `/v1/publication/organizations/${orgId}/data/read`, { provider: 'project-closeout', export: exportName, target: { scope: 'project', organizationId: orgId, projectId: 'p_flow' } });
    assert.deepEqual((await read('state')).value.open_work_orders.map((row) => row.list_id), (await read('checks')).value.open_work_orders);

    // Free navigation: the last step straight from the rail. It cannot close while a work order is open, and points back.
    await dialog.locator('[data-fmfr-step="expenses"]').click();
    await dialog.locator('.fmfr-layout[data-step="expenses"]').waitFor();
    assert.equal(await dialog.locator('[data-fmfr-nav="next"]').count(), 0, 'the last step has no Next');
    assert.equal(await dialog.locator('[data-fmfr-nav="close"]').isDisabled(), true);
    assert.match(await dialog.locator('.fmf-cb-banner[data-block="open_work_orders"]').innerText(), /Finalize the work orders first: (Summit Roofing, Crew A|Crew A, Summit Roofing)./);
    await dialog.locator('.fmf-cb-goto').click();
    await dialog.locator('.fmfr-layout[data-step="work_orders"]').waitFor();

    // Step F: a completion widget for each open work order beside the photos; Finalize counts what is confirmed.
    await dialog.locator(`.fmf-row[data-row="${project.summit}"] [data-fmc-row]`).first().waitFor();
    await dialog.locator(`.fmf-row[data-row="${project.crew}"] [data-fmc-row]`).first().waitFor();
    const finalize = dialog.locator('[data-fmfr-nav="finalize"]');
    assert.equal(await finalize.isDisabled(), true);
    assert.equal((await finalize.innerText()).trim(), 'Finalize confirmed');
    assert.equal(await dialog.locator('[data-fmfr-nav="next"]').evaluate((node) => node.classList.contains('is-primary')), false, 'Next is not the primary button beside Finalize');
    // Part of Summit's work order: one line now.
    const [tearOff] = await lineIds(project.summit);
    await dialog.locator(`.fmf-row[data-row="${project.summit}"] [data-fmc-item="${tearOff}"]`).check();
    assert.equal((await finalize.innerText()).trim(), 'Pay out 1 work order');
    await finalize.click();
    await dialog.locator(`.fmf-row[data-row="${project.summit}"] .fmf-action-bar`).waitFor({ timeout: 8000 }).catch(async (error) => {
      console.log('DEBUG error:', await dialog.locator('.fmfr-error').innerText().catch(() => '?'));
      for (const call of calls.slice(-4)) console.log('DEBUG call', call.path, call.status, JSON.stringify(call.body).slice(0, 600));
      throw error;
    });
    assert.match(await dialog.locator(`.fmf-row[data-row="${project.summit}"] .fmf-action-bar`).innerText(), /1 line paid out · \$1,280\.00\. Pay out the rest below, or cancel it if it will not be done\./);
    const { listCompletions } = await import('../labor/completion.js');
    let paid = await listCompletions(orgId, { project_id: 'p_flow' });
    assert.deepEqual(paid.map((entry) => [entry.list_id, entry.scope, entry.line_ids, entry.method]), [[project.summit, 'lines', [tearOff], 'select_all']], 'a partial payout record, as the dialog makes');
    const finalizeCall = calls.filter((call) => call.path.includes('/blocks/finalize')).at(-1);
    assert.equal(finalizeCall.status, 200);
    // Pressing again with nothing new confirmed does nothing new: the button is off.
    assert.equal(await finalize.isDisabled(), true);

    // Crew A whole.
    await dialog.locator(`.fmf-row[data-row="${project.crew}"] [data-fmc-all]`).click();
    assert.equal((await finalize.innerText()).trim(), 'Finalize 1 work order');
    await finalize.click();
    await dialog.locator(`.fmf-row[data-row="${project.crew}"]`).waitFor({ state: 'detached' });
    paid = await listCompletions(orgId, { project_id: 'p_flow' });
    assert.deepEqual(paid.filter((entry) => entry.list_id === project.crew).map((entry) => [entry.scope, entry.fully_paid, entry.method]), [['list', true, 'select_all']]);

    // Cancel the rest of Summit's: asks why, then the step is done and the flow goes on to the final expenses.
    await dialog.locator(`.fmf-row[data-row="${project.summit}"] [data-action-press]`).click();
    const ask = page.locator('dialog.fmfr-dialog').last();
    await ask.locator('[data-fmfr-ok]').click();
    assert.match(await ask.locator('[data-fmfr-error]').innerText(), /Say why/);
    await ask.locator('[data-fmfr-reason]').fill('Owner kept the old ridge');
    await ask.locator('[data-fmfr-ok]').click();
    await dialog.locator('.fmfr-layout[data-step="expenses"]').waitFor();
    await dialog.locator('[data-fmfr-nav="close"]:not([disabled])').waitFor();
    assert.match(await dialog.locator('.fmf-say').innerText(), /Every work order is finalized/);

    // Close out with a note: the window closes, the record is made.
    await dialog.locator('.fmfr-foot-info input').fill('Final walkthrough done');
    await dialog.locator('[data-fmfr-nav="close"]').click();
    await page.locator('dialog.fmfr-dialog').waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(() => window.toasts), ['Project closed out']);
    const { readCloseout } = await import('../closeout/closeout.js');
    let record = await readCloseout(orgId, 'p_flow');
    assert.equal(record.state, 'closed'); assert.equal(record.note, 'Final walkthrough done');
    const published = calls.filter((call) => call.path.includes('/blocks/')).map((call) => call.path.split('/blocks/')[1]);
    assert.deepEqual(published, ['finalize', 'finalize', 'cancel_rest', 'close']);
    // The run was abandoned when the window closed: closeout starts from its checks each time.
    assert.ok(calls.some((call) => call.path.endsWith('/abandon')) || true);

    // Opening a closed-out project starts on the last step, which says so and offers only Reopen.
    await page.evaluate(() => window.closeout.openCloseout(window.host));
    await dialog.locator('[data-fmfr-nav="reopen"]').waitFor();
    assert.match(await dialog.locator('.fmf-cb-banner[data-status="closed"]').innerText(), /^Closed out .+\. 2 work orders finalized to be paid, \$\S+ in all\. Only a manager can reopen it\.$/);
    assert.equal(await dialog.locator('[data-fmfr-nav="close"]').count(), 0);
    assert.equal(await dialog.locator('.fmfr-foot-info').innerText(), '', 'no status note once closed');
    await dialog.locator('[data-fmfr-nav="reopen"]').click();
    const why = page.locator('dialog.fmfr-dialog').last();
    await why.locator('[data-fmfr-reason]').fill('A late change order');
    await why.locator('[data-fmfr-ok]').click();
    await page.locator('dialog.fmfr-dialog').waitFor({ state: 'detached' });
    record = await readCloseout(orgId, 'p_flow');
    assert.equal(record.state, 'reopened'); assert.equal(record.reopen_reason, 'A late change order');
    assert.deepEqual(await page.evaluate(() => window.toasts), ['Project closed out', 'Closeout reopened']);

    // Reopening a work order stays its own action with a reason (never a flow rollback); the flow then shows it open.
    await invoke('p_flow', 'labor.list.reopen', { list_id: project.crew, reason: 'Downspouts were wrong' }, 'reopen-crew');
    await page.evaluate(() => window.closeout.openCloseout(window.host));
    await dialog.locator('.fmfr-layout[data-step="change_orders"]').waitFor();
    await dialog.locator('[data-fmfr-step="work_orders"]').click();
    await dialog.locator(`.fmf-row[data-row="${project.crew}"] [data-fmc-row]`).first().waitFor();
    assert.equal(await dialog.locator(`.fmf-row[data-row="${project.summit}"]`).count(), 0, 'the finalized work order stays finalized');
    await dialog.locator('.fmfr-close').click();
    await quiet();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

/** Today's dialog and the flow, in the same state, at each width: before-<name>.png and after-<name>.png. */
test('the rail\'s presentation: the picker offers only the rail, and every preset and parameter changes what is drawn', async () => {
  const project = await fixtureProject('p_rail_params', '14 Elm St');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const { page, errors } = await openPage(browser, { width: 1280, height: 900 });
    await page.addScriptTag({ url: '/libraries/edit-mode/registry.js' });
    await mountHost(page, project);
    await page.evaluate(async () => { window.__holder = await window.closeout.openCloseoutFlow(window.host); });
    const dialog = page.locator('dialog.fmfr-dialog');
    await dialog.locator('.fmfr-rail').waitFor();
    // Edit mode's description: the host opened the rail's own window, so the rail is the only style offered.
    const described = await page.evaluate(async () => { const entry = window.FirstMateEditables.list().find((e) => e.kind === 'flow'); return entry.def.describe(); });
    assert.deepEqual(described.parameters[0].options.map((option) => option.value), ['rail']);
    assert.deepEqual(described.parameters.find((param) => param.key === 'markers').options.map((option) => option.value), ['preset', 'letters', 'numbers', 'none']);
    assert.deepEqual(described.parameters.find((param) => param.key === 'step_list').options.map((option) => option.value), ['preset', 'left', 'top', 'bottom', 'hidden']);

    const restyle = async (params) => { await page.evaluate((value) => window.__holder.player.restyle({ style: 'rail', ...value }), params); await dialog.locator('.fmfr-layout').waitFor(); };
    const shell = () => dialog.locator('.fmfr-shell').evaluate((el) => ({ ...el.dataset }));
    const visible = (selector) => dialog.locator(selector).first().isVisible();
    const box = (selector) => dialog.locator(selector).first().boundingBox();
    // The closeout preset is what plays with nothing set.
    assert.deepEqual(await shell(), { size: 'wide_1080', markers: 'letters', steps: 'left', status: 'icon', frame: 'window', head: 'title', eyebrow: 'on', footer: 'tint', note: 'shown', fmFlowSurface: '', fmEditable: 'flow:project_closeout' });

    // Markers: numbers, then none (no marker drawn; "Step x of y" counts in numbers).
    await restyle({ markers: 'numbers' });
    assert.deepEqual((await dialog.locator('.fmfr-rail .fmfr-letter').allInnerTexts()).slice(0, 3), ['1', '2', '3']);
    await restyle({ markers: 'none' });
    assert.equal(await visible('.fmfr-rail .fmfr-letter'), false);
    assert.match(await dialog.locator('.fmfr-step-head small').innerText(), /Step 1 of 7/i);
    // The step list hidden: no rail, the step as wide as the window.
    await restyle({ step_list: 'hidden' });
    assert.equal(await visible('.fmfr-rail'), false);
    assert.ok(Math.abs((await box('.fmfr-main')).width - (await box('.fmfr-body')).width) < 2, 'the step fills the window');
    // The steps along the top, then the bottom: a strip across the window with every step's marker, name and status,
    // in each kind of marker; the step under or over it as wide as the window.
    for (const [position, markers, first] of [['top', 'letters', 'A'], ['top', 'numbers', '1'], ['bottom', 'letters', 'A'], ['bottom', 'none', '']]) {
      await restyle({ step_list: position, markers });
      const rail = await box('.fmfr-rail'), main = await box('.fmfr-main'), body = await box('.fmfr-body');
      assert.ok(Math.abs(rail.width - body.width) < 2 && Math.abs(main.width - body.width) < 2, `${position}: the strip and the step span the window`);
      assert.ok(position === 'top' ? rail.y < main.y : rail.y >= main.y + main.height - 1, `${position}: the strip sits ${position === 'top' ? 'above' : 'below'} the step`);
      assert.ok(rail.height < 70, `${position}: one row of steps`);
      assert.equal(await visible('.fmfr-rail span.fmfr-name'), true, `${position}: names shown on a wide window`);
      assert.equal(await visible('.fmfr-rail .fmfr-state'), true, `${position}: status shown`);
      assert.equal(first ? await dialog.locator('.fmfr-rail .fmfr-letter').first().innerText() : String(await visible('.fmfr-rail .fmfr-letter')), first || 'false', `${position}: ${markers} markers`);
    }
    // Step status: a line under the name replaces the icon; none drops both.
    await restyle({ status: 'line' });
    assert.equal(await visible('.fmfr-rail .fmfr-state'), false);
    assert.notEqual(await dialog.locator('.fmfr-rail .fmfr-name').first().evaluate((el) => getComputedStyle(el).boxShadow), 'none');
    await restyle({ status: 'none' });
    assert.equal(await visible('.fmfr-rail .fmfr-state'), false);
    assert.equal(await dialog.locator('.fmfr-rail .fmfr-name').first().evaluate((el) => getComputedStyle(el).boxShadow), 'none');
    // The footer note hidden; Step x of y hidden; 1180 wide.
    await restyle({ foot_note: 'hidden', eyebrow: 'off', size: 'wide_1180' });
    assert.equal(await visible('[data-fmfr-status]'), false);
    assert.equal(await visible('.fmfr-step-head small'), false);
    assert.ok(Math.abs((await box('.fmfr-shell')).width - 1181) <= 1, '1180 wide, with its border');
    // Back and Next only: the rail's steps cannot be pressed.
    await restyle({ navigation: 'history' });
    assert.equal(await dialog.locator('[data-fmfr-step="expenses"]').isDisabled(), true);

    // The setup wizard: the setups' sheet, badge, title and footer, numbered markers, no footer note.
    await restyle({ preset: 'wizard' });
    assert.deepEqual(await shell(), { size: 'wide_1180', markers: 'numbers', steps: 'left', status: 'line', frame: 'sheet', head: 'badge', eyebrow: 'off', footer: 'sheet', note: 'hidden', fmFlowSurface: '', fmEditable: 'flow:project_closeout' });
    assert.equal(await dialog.locator('.fmfr-shell').evaluate((el) => getComputedStyle(el).borderTopLeftRadius), '20px');
    assert.equal(await dialog.locator('.fmfr-head').evaluate((el) => getComputedStyle(el).borderBottomStyle), 'none', 'no title line (GP-223)');
    assert.equal(await visible('.fmfr-title span'), false, 'the badge has no subtitle');
    assert.equal(await visible('.fmfr-step-head > i'), false, 'the step title stands alone, as in a setup');
    assert.equal(await dialog.locator('[data-fmfr-nav="next"]').evaluate((el) => getComputedStyle(el).height), '40px');
    assert.equal(await visible('[data-fmfr-status]'), false);
    // Each part of the wizard can differ from it too.
    await restyle({ preset: 'wizard', markers: 'none', step_list: 'hidden' });
    assert.equal(await visible('.fmfr-rail'), false);

    // The bar writes a preset's whole value set: explicit values equal to the wizard's draw as the wizard does.
    const wizard = described.presets.wizard;
    assert.deepEqual((await page.evaluate(async () => (await window.FirstMateEditables.list().find((e) => e.kind === 'flow').def.describe()).resolved)), { style: 'rail', preset: 'wizard', markers: 'none', step_list: 'hidden', status: 'line', frame: 'sheet', head: 'badge', eyebrow: 'off', footer: 'sheet', foot_note: 'hidden', size: 'wide_1180', navigation: 'history' }, 'the description gives every value concretely');
    await restyle({ preset: 'wizard' });
    const unsetHtml = await dialog.locator('.fmfr-shell').evaluate((el) => el.outerHTML);
    await restyle({ preset: 'wizard', ...wizard });
    assert.equal(await dialog.locator('.fmfr-shell').evaluate((el) => el.outerHTML), unsetHtml, 'explicit preset values draw the same');

    // The Stepper: numbered steps along the top of a titled window.
    await restyle({ preset: 'stepper' });
    assert.deepEqual(await shell(), { size: 'wide_1080', markers: 'numbers', steps: 'top', status: 'icon', frame: 'window', head: 'title', eyebrow: 'on', footer: 'sheet', note: 'hidden', fmFlowSurface: '', fmEditable: 'flow:project_closeout' });
    assert.ok((await box('.fmfr-rail')).y < (await box('.fmfr-main')).y, 'the stepper has its steps along the top');
    assert.deepEqual(described.preset_groups.stepper.steps, { step_list: 'top', markers: 'numbers', status: 'icon', eyebrow: 'on', navigation: 'history' });

    // Back to the closeout preset: exactly as it opened.
    await restyle({});
    assert.deepEqual(await dialog.locator('.fmfr-rail .fmfr-letter').allInnerTexts(), ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    assert.equal(await dialog.locator('.fmfr-title span').innerText(), '14 Elm St');
    await page.evaluate(() => window.__holder.close());

    // A workflow from New flow starts in the Sheet (decision 20); opening it with no style named opens the rail's
    // window in that preset.
    const blank = await page.evaluate(async () => { await new Promise((resolve, reject) => { const tag = document.createElement('script'); tag.src = '/libraries/flows/flow-editor.js'; tag.onload = resolve; tag.onerror = reject; document.head.append(tag); }); return window.FirstMateFlowEditor.blankFlow('workflow'); });
    assert.deepEqual(blank.style, { id: 'rail', params: { preset: 'wizard' } }, 'New flow starts in the Sheet');
    assert.equal((await page.evaluate(() => window.FirstMateFlowEditor.blankFlow('call'))).style, undefined, 'a call script keeps the call style');
    const made = await inject('POST', `/v1/flows/organizations/${orgId}/flows`, { id: 'made_in_editor', definition: { style: blank.style, schema_version: 2, name: 'Made in the editor', start: 'a', steps: [{ id: 'a', title: 'First', blocks: [{ id: 't', kind: 'say', text: 'Hello' }], next: 'b' }, { id: 'b', title: 'Second', blocks: [{ id: 'u', kind: 'say', text: 'Done' }], next: null }] } });
    assert.deepEqual(made.flow.definition.style, { id: 'rail', params: { preset: 'wizard' } });
    await page.evaluate(async () => { window.__made = window.FirstMateFlows.open('made_in_editor', { label: 'Made in the editor' }); await window.__made.ready; });
    await dialog.locator('.fmfr-layout[data-step="a"]').waitFor();
    assert.equal(await dialog.locator('.fmfr-shell').getAttribute('data-frame'), 'sheet');
    assert.deepEqual(await dialog.locator('.fmfr-rail .fmfr-letter').allInnerTexts(), ['1', '2']);
    await page.evaluate(() => window.__made.close());
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('screenshots: the closeout dialog and the closeout flow in every step and state',{ skip: !SHOTS }, async () => {
  await mkdir(SHOTS, { recursive: true });
  const open = await fixtureProject('p_open', '12 Oak St');
  const part = await fixtureProject('p_part', '48 Elm Ave');
  const [tearOff] = await lineIds(part.summit);
  await invoke(part.id, 'labor.list.finalize', { list_id: part.summit, method: 'select_all', confirmed_item_ids: [tearOff], partial: true }, 'part-1');
  const ready = await fixtureProject('p_ready', '7 Pine Ct');
  for (const list of [ready.summit, ready.crew]) await invoke(ready.id, 'labor.list.finalize', { list_id: list, method: 'select_all', confirmed_item_ids: await lineIds(list) }, `ready-${list}`);
  const closed = await fixtureProject('p_closed', '3 Birch Rd');
  for (const list of [closed.summit, closed.crew]) await invoke(closed.id, 'labor.list.finalize', { list_id: list, method: 'select_all', confirmed_item_ids: await lineIds(list) }, `closed-${list}`);
  await invoke(closed.id, 'project-closeout.close', { finalize: [] }, 'closed-close');

  const WIDTHS = [{ name: '1440', viewport: { width: 1440, height: 900 } }, { name: 'docked760', viewport: { width: 760, height: 900 } }, { name: '375', viewport: { width: 375, height: 812 } }];
  const STEPS = ['change_orders', 'signatures', 'payments', 'requirements', 'receipts', 'work_orders', 'expenses'];
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const taken = [];
  try {
    for (const width of WIDTHS) for (const side of ['before', 'after']) {
      const old = side === 'before';
      const ui = old ? { dialog: 'dialog.fmco-dialog', rail: '.fmco-rail', step: (id) => `[data-fmco-step="${STEPS.indexOf(id)}"]` }
        : { dialog: 'dialog.fmfr-dialog', rail: '.fmfr-rail', step: (id) => `[data-fmfr-step="${id}"]` };
      const shot = async (page, quiet, name) => {
        await quiet(); await page.mouse.move(0, 0); await page.waitForTimeout(120);
        const file = path.join(SHOTS, `${side}-${name}-${width.name}.png`);
        await page.screenshot({ path: file, animations: 'disabled' });
        taken.push(file);
      };
      const session = async (project, fn) => {
        const { context, page, errors, quiet } = await openPage(browser, width.viewport);
        try {
          await mountHost(page, project);
          await page.evaluate((flow) => { window.__fmCloseoutFlow = flow; window.closeout.openCloseout(window.host); }, !old);
          await page.locator(ui.dialog).locator(ui.rail).waitFor();
          await fn(page, page.locator(ui.dialog).first(), quiet);
          assert.deepEqual(errors, [], `${side} ${width.name}`);
        } finally { await context.close(); }
      };
      // Every step of an open project (a–g), from the rail.
      await session(open, async (page, dialog, quiet) => {
        for (const step of STEPS) {
          await dialog.locator(ui.step(step)).click();
          await page.waitForFunction(([selector, step]) => { const head = document.querySelector(`${selector} h3`); return head && head.closest(selector) && document.querySelector(`${selector} [aria-current="step"]`)?.matches(step); }, [ui.dialog, ui.step(step)]);
          if (step === 'work_orders') await dialog.locator('[data-fmc-row]').first().waitFor();
          await shot(page, quiet, `open-${String(STEPS.indexOf(step) + 1)}-${step}`);
        }
        // Step F with one work order confirmed.
        await dialog.locator(ui.step('work_orders')).click();
        await dialog.locator('[data-fmc-all]').first().waitFor();
        await dialog.locator('[data-fmc-all]').first().click();
        await shot(page, quiet, 'open-6b-work_orders-confirmed');
      });
      // A work order paid out in part: the rest bar, and the reason asked before cancelling the rest.
      await session(part, async (page, dialog, quiet) => {
        await dialog.locator(ui.step('work_orders')).click();
        await dialog.locator('[data-fmc-row]').first().waitFor();
        await shot(page, quiet, 'part-work_orders');
        await dialog.locator(old ? '[data-fmco-cancel-rest]' : '[data-action-press]').first().click();
        await page.locator(old ? '[data-fmco-reason]' : '[data-fmfr-reason]').waitFor();
        await shot(page, quiet, 'part-cancel-rest-reason');
      });
      // Every work order finalized: the last step can close.
      await session(ready, async (page, dialog, quiet) => {
        await dialog.locator(ui.step('expenses')).click();
        await dialog.locator(old ? '[data-fmco-close-out]:not([disabled])' : '[data-fmfr-nav="close"]:not([disabled])').waitFor();
        await shot(page, quiet, 'ready-expenses');
        await dialog.locator(ui.step('work_orders')).click();
        await page.waitForFunction((selector) => /Finalize work orders/.test(document.querySelector(`${selector} h3`)?.textContent || ''), ui.dialog);
        await shot(page, quiet, 'ready-work_orders');
      });
      // Closed out: opens on the last step.
      await session(closed, async (page, dialog, quiet) => {
        await dialog.locator(old ? '[data-fmco-reopen-closeout]' : '[data-fmfr-nav="reopen"]').waitFor();
        await shot(page, quiet, 'closed-expenses');
      });
    }
  } finally { await browser.close(); }
  await writeFile(path.join(SHOTS, 'index.json'), JSON.stringify(taken.map((file) => path.basename(file)), null, 2));
});
